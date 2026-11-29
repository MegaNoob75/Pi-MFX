#pragma once
#include "core/Json.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <unordered_map>
#include <vector>

namespace pimfx {
// Worker/offline DSP state only. No mixer allocation or file IO runs in the
// audio callback. Each export/render owns its own state, separate from playback.
struct RecorderMixState {
    struct Insert {
        std::string signature;
        std::array<float, 2> low{}, high{}, hp{}, previous{};
        float envelope = 0;
        std::vector<float> delay;
        size_t cursor = 0;
        std::array<std::vector<float>, 4> comb;
        std::array<size_t, 4> combCursor{};
        std::array<std::array<float, 2>, 4> damping{};
    };
    std::unordered_map<std::string, std::array<Insert, 4>> strips;
    std::unordered_map<std::string, std::array<float, 2>> gains;
    void clear() { strips.clear(); gains.clear(); }
    void process(const std::string& id, const Json& inserts, unsigned rate, unsigned frames, float* l, float* r) {
        auto& states = strips[id]; size_t index = 0;
        const auto db = [](double value) { return static_cast<float>(std::pow(10., value / 20.)); };
        for (const auto& fx : inserts.items()) {
            if (index >= states.size()) break;
            auto& s = states[index++];
            const auto signature = fx["type"].asString() + ":" + std::to_string(rate);
            if (s.signature != signature) { s = Insert{}; s.signature = signature; }
            if (fx["bypassed"].asBool()) continue;
            const auto type = fx["type"].asString();
            const float wet = std::clamp(fx["mix"].asFloat(type == "delay" || type == "reverb" ? .25f : 1.f), 0.f, 1.f);
            const float threshold = db(fx["threshold"].asDouble(type == "limiter" ? -1 : type == "gate" ? -48 : -18));
            const float ratio = std::clamp(fx["ratio"].asFloat(4), 1.f, 20.f);
            const float attack = std::exp(-1.f / (std::max(1u, rate) * .003f));
            const float release = std::exp(-1.f / (std::max(1u, rate) * .1f));
            const float lowA = 1 - std::exp(-6.2831853f * 250 / std::max(1u, rate));
            const float highA = 1 - std::exp(-6.2831853f * 4000 / std::max(1u, rate));
            const float hpA = std::exp(-6.2831853f * std::clamp(fx["highPass"].asFloat(30), 10.f, 1000.f) / std::max(1u, rate));
            const float lowGain = db(fx["low"].asDouble()), midGain = db(fx["mid"].asDouble()), highGain = db(fx["high"].asDouble());
            const float drive = db(fx["drive"].asDouble(6)), makeup = db(fx["makeup"].asDouble());
            const float feedback = std::clamp(fx["feedback"].asFloat(type == "reverb" ? .65f : .35f), 0.f, .9f);
            size_t delaySamples = 2; std::array<size_t, 4> combDelays{};
            if (type == "delay") {
                const float ms = std::clamp(fx["time"].asFloat(300), 1.f, 1500.f);
                delaySamples = std::max<size_t>(2, static_cast<size_t>(rate * ms / 1000) * 2);
                const size_t size = std::max<size_t>(2, size_t(std::ceil(rate * 1.5)) * 2);
                if (s.delay.size() != size) { s.delay.assign(size, 0); s.cursor = 0; }
            } else if (type == "reverb") {
                constexpr float times[]{.0297f, .0371f, .0411f, .0437f};
                const float room = std::clamp(fx["time"].asFloat(73), 20.f, 200.f) / 73;
                for (unsigned i = 0; i < 4; ++i) {
                    combDelays[i] = std::max<size_t>(2, static_cast<size_t>(rate * times[i] * room) * 2);
                    const auto size = std::max<size_t>(2, static_cast<size_t>(rate * times[i] * (200.f / 73)) * 2);
                    if (s.comb[i].size() != size) { s.comb[i].assign(size, 0); s.combCursor[i] = 0; }
                }
            }
            for (unsigned f = 0; f < frames; ++f) {
                float input[2]{l[f], r[f]}, output[2]{input[0], input[1]};
                float room[2]{};
                if (type == "reverb") for (unsigned i = 0; i < 4; ++i) {
                    for (unsigned c = 0; c < 2; ++c) {
                        const auto read = (s.combCursor[i] + s.comb[i].size() - std::min(s.comb[i].size(), combDelays[i])) % s.comb[i].size();
                        const float delayed = s.comb[i][read + c];
                        s.damping[i][c] += .25f * (delayed - s.damping[i][c]);
                        s.comb[i][s.combCursor[i] + c] = std::clamp(input[(i & 1) ? 1 - c : c] + feedback * s.damping[i][c], -16.f, 16.f);
                        room[c] += .25f * delayed;
                    }
                    s.combCursor[i] = (s.combCursor[i] + 2) % s.comb[i].size();
                }
                const float peak = std::max(std::abs(input[0]), std::abs(input[1]));
                const float coefficient = peak > s.envelope ? attack : release;
                s.envelope = coefficient * s.envelope + (1 - coefficient) * peak;
                for (unsigned c = 0; c < 2; ++c) {
                    if (type == "eq") {
                        const float value = hpA * (s.hp[c] + input[c] - s.previous[c]);
                        s.previous[c] = input[c]; s.hp[c] = value;
                        s.low[c] += lowA * (value - s.low[c]); s.high[c] += highA * (value - s.high[c]);
                        output[c] = s.low[c] * lowGain + (s.high[c] - s.low[c]) * midGain + (value - s.high[c]) * highGain;
                    } else if (type == "compressor") {
                        const float gain = s.envelope > threshold ? std::pow(threshold / s.envelope, 1 - 1 / ratio) : 1;
                        output[c] *= gain * makeup;
                    } else if (type == "gate") output[c] *= s.envelope < threshold ? std::clamp(s.envelope / std::max(.000001f, threshold), 0.f, 1.f) : 1;
                    else if (type == "drive") output[c] = std::tanh(input[c] * drive) / std::max(1.f, drive * .5f);
                    else if (type == "limiter") output[c] = std::clamp(input[c], -threshold, threshold);
                    else if (type == "reverb") output[c] = room[c];
                    else if (type == "delay") {
                        const auto read = (s.cursor + s.delay.size() - std::min(s.delay.size(), delaySamples)) % s.delay.size();
                        const float delayed = s.delay[read + c];
                        const unsigned other = type == "reverb" ? 1 - c : c;
                        s.delay[s.cursor + c] = std::clamp(input[other] + delayed * feedback, -16.f, 16.f);
                        output[c] = delayed;
                    }
                }
                if (!s.delay.empty()) s.cursor = (s.cursor + 2) % s.delay.size();
                l[f] = input[0] * (1 - wet) + output[0] * wet;
                r[f] = input[1] * (1 - wet) + output[1] * wet;
                if (!std::isfinite(l[f])) l[f] = 0;
                if (!std::isfinite(r[f])) r[f] = 0;
            }
        }
    }
};
} // namespace pimfx
