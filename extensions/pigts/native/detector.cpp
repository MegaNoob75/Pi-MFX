#include "detector.h"
#include "audio/PitchAnalysis.h"
#include <array>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <new>
#include <iterator>

namespace {
constexpr double pi = 3.14159265358979323846;
constexpr size_t capacity = 16384;
struct Detector {
    GtsConfig config{440, 55, 1400, 0.0025, 0.75, 2.6, 1, 0};
    GtsReading reading{};
    std::array<float, capacity> ring{}, window{};
    std::array<double, capacity / 2 + 1> difference{};
    size_t write = 0, available = 0, decimation = 0;
    unsigned rate = 0, factor = 1;
    uint64_t expected = 0, lastPitch = 0, lastChord = 0, lastAttack = 0, lastValid = 0, lastTimbre = 0;
    double fast = 0, slow = 0, filter1 = 0, filter2 = 0, filter3 = 0;
    bool armed = true;
    int pendingMidi = -1, confirmations = 0;
    void reset() {
        const auto onset = reading.onsetSerial, notes = reading.noteSerial;
        reading = {}; reading.onsetSerial = onset; reading.noteSerial = notes;
        write = available = decimation = 0; rate = 0; expected = lastPitch = lastChord = lastAttack = lastValid = lastTimbre = 0;
        fast = slow = filter1 = filter2 = filter3 = 0; armed = true; pendingMidi = -1; confirmations = 0;
    }
    void copy(size_t count) {
        for (size_t i = 0; i < count; ++i) window[i] = ring[(write + capacity - count + i) % capacity];
    }
    void chord(unsigned analysisRate, uint64_t frame) {
        const size_t count = std::min<size_t>(capacity, static_cast<size_t>(std::ceil(analysisRate * (config.minimum < 55 ? .52 : .36))));
        if (!config.chordEnabled || available < count || frame - lastChord < rate / 12) return;
        lastChord = frame;
        reading.chordFrame = frame;
        reading.chordWindowMs = count * 1000.0 / analysisRate;
        copy(count);
        for (size_t i = 0; i < count; ++i)
            window[i] *= static_cast<float>(0.5 - 0.5 * std::cos(2 * pi * i / (count - 1)));
        double chroma[12]{};
        // Original spectral front end. Export register-specific evidence without
        // consulting an expected chord; identity/ambiguity tracking is separate.
        std::fill(std::begin(reading.noteEnergy), std::end(reading.noteEnergy), 0.0);
        for (int midi = 12; midi <= 95; ++midi) {
            const double frequency = config.reference * std::pow(2.0, (midi - 69) / 12.0);
            if (frequency >= analysisRate * 0.45) continue;
            double best = 0;
            for (double detune : {0.994, 1.0, 1.006}) {
                const double coefficient = 2 * std::cos(2 * pi * frequency * detune / analysisRate);
                double a = 0, b = 0;
                for (size_t i = 0; i < count; ++i) {
                    const double sample = window[i];
                    const double next = sample + coefficient * a - b; b = a; a = next;
                }
                best = std::max(best, std::sqrt(std::max(0.0, a * a + b * b - coefficient * a * b)) / count);
            }
            reading.noteEnergy[midi - 12] = best;
            chroma[midi % 12] += best;
        }
        double total = 0;
        for (double value : chroma) total += value;
        for (int i = 0; i < 12; ++i) reading.chroma[i] = total > 1e-9 ? chroma[i] / total : 0;
    }
    void process(const float* samples, unsigned count, unsigned sampleRate, uint64_t frame) {
        if (!samples || !count || sampleRate < 8000 || sampleRate > 384000) return;
        if (sampleRate != rate || (expected && frame != expected)) reset();
        rate = sampleRate; factor = std::max(1u, rate / 12000u);
        const unsigned analysisRate = rate / factor;
        const double fastA = 1 - std::exp(-1.0 / (rate * 0.002));
        const double slowA = 1 - std::exp(-1.0 / (rate * 0.035));
        const double filterA = 1 - std::exp(-2 * pi * std::min(2200.0, analysisRate * 0.22) / rate);
        double squares = 0, peak = 0;
        for (unsigned i = 0; i < count; ++i) {
            const double sample = std::isfinite(samples[i]) ? samples[i] : 0;
            peak = std::max(peak, std::abs(sample)); squares += sample * sample;
            fast += fastA * (sample * sample - fast); slow += slowA * (sample * sample - slow);
            const uint64_t at = frame + i;
            if (fast < std::max(config.gate * config.gate, slow * 1.25)) armed = true;
            if (armed && fast > config.gate * config.gate * 2 && fast > slow * config.onsetRatio
                && (!lastAttack || at - lastAttack > rate * 0.035)) {
                reading.onsetFrame = at; ++reading.onsetSerial; lastAttack = at; armed = false;
            }
            filter1 += filterA * (sample - filter1); filter2 += filterA * (filter1 - filter2);
            filter3 += filterA * (filter2 - filter3);
            if (++decimation >= factor) {
                decimation = 0; ring[write] = static_cast<float>(filter3); write = (write + 1) % capacity;
                available = std::min(capacity, available + 1);
            }
        }
        expected = frame + count; reading.frame = expected;
        reading.rms = std::sqrt(squares / count); reading.peak = peak; reading.clipped = peak >= 0.999;
        if (std::sqrt(fast) < config.gate && (!lastValid || expected - lastValid > rate * 0.045)) {
            reading.valid = 0; reading.noteActive = 0; reading.confidence = 0;
            pendingMidi = -1; confirmations = 0;
            std::fill(std::begin(reading.chroma), std::end(reading.chroma), 0);
            std::fill(std::begin(reading.noteEnergy), std::end(reading.noteEnergy), 0);
            reading.chordFrame = 0;
            reading.timbreFrame = 0;
        }
        if (expected - lastPitch < rate / 125) return;
        lastPitch = expected;
        const auto started = std::chrono::steady_clock::now();
        const size_t countNeeded = std::clamp<size_t>(static_cast<size_t>(analysisRate * std::max(0.040, 2.6 / config.minimum)), 256, capacity);
        reading.windowMs = countNeeded * 1000.0 / analysisRate;
        if (config.pitchEnabled && available >= countNeeded) {
            copy(countNeeded);
            const auto pitch = pimfx::pitch::analyse(window.data(), countNeeded, analysisRate,
                static_cast<float>(config.gate * 0.4), static_cast<float>(config.minimum),
                static_cast<float>(config.maximum), difference.data());
            if (pitch.valid && pitch.confidence >= config.confidence && std::sqrt(fast) >= config.gate) {
                reading.frequency = pitch.frequency;
                reading.midiFloat = 69 + 12 * std::log2(pitch.frequency / config.reference);
                const int midi = static_cast<int>(std::lround(reading.midiFloat));
                reading.cents = (reading.midiFloat - midi) * 100; reading.confidence = pitch.confidence;
                reading.valid = 1; lastValid = expected;
                if (config.timbreEnabled && !reading.clipped && expected-lastTimbre >= rate/20) {
                    lastTimbre=expected; reading.timbreFrame=expected;
                    double total=0;
                    for (size_t i=0; i<countNeeded; ++i)
                        window[i]*=static_cast<float>(.5-.5*std::cos(2*pi*i/(countNeeded-1)));
                    for (size_t h=0; h<8; ++h) {
                        const double hz=pitch.frequency*(h+1);
                        double a=0,b=0;
                        if (hz < analysisRate*.45) {
                            const double coefficient=2*std::cos(2*pi*hz/analysisRate);
                            for (size_t i=0; i<countNeeded; ++i) {
                                const double sample=window[i];
                                const double next=sample+coefficient*a-b; b=a; a=next;
                            }
                            reading.harmonics[h]=std::sqrt(std::max(0.0,a*a+b*b-coefficient*a*b));
                        } else reading.harmonics[h]=0;
                        total+=reading.harmonics[h];
                    }
                    for (double& value:reading.harmonics) value=total>1e-9?value/total:0;
                }
                if (pendingMidi == midi) ++confirmations; else { pendingMidi = midi; confirmations = 1; }
                if (confirmations >= 2 && (!reading.noteActive || reading.midi != midi)) {
                    reading.midi = midi; reading.noteActive = 1; ++reading.noteSerial;
                }
            } else if (!lastValid || expected - lastValid > rate * 0.035) {
                reading.valid = 0; reading.noteActive = 0; reading.confidence = 0;
            }
        }
        if (std::sqrt(fast) >= config.gate) chord(analysisRate, expected);
        reading.analysisMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started).count();
    }
};
}
extern "C" {
int gts_abi() { return 4; }
void* gts_create() { return new(std::nothrow) Detector; }
void gts_destroy(void* value) { delete static_cast<Detector*>(value); }
void gts_reset(void* value) { if (value) static_cast<Detector*>(value)->reset(); }
void gts_configure(void* value, const GtsConfig* config) {
    if (!value || !config) return;
    auto& detector = *static_cast<Detector*>(value);
    detector.config = *config;
    detector.config.reference = std::isfinite(config->reference) ? std::clamp(config->reference, 420.0, 460.0) : 440;
    detector.config.minimum = std::isfinite(config->minimum) ? std::clamp(config->minimum, 20.0, 200.0) : 55;
    detector.config.maximum = std::isfinite(config->maximum) ? std::clamp(config->maximum, 400.0, 2000.0) : 1400;
    detector.config.gate = std::isfinite(config->gate) ? std::clamp(config->gate, 0.00001, 0.2) : 0.0025;
    detector.config.confidence = std::isfinite(config->confidence) ? std::clamp(config->confidence, 0.5, 0.99) : 0.75;
    detector.config.onsetRatio = std::isfinite(config->onsetRatio) ? std::clamp(config->onsetRatio, 1.4, 8.0) : 2.6;
    detector.reset();
}
void gts_process(void* value, const float* samples, uint32_t count, uint32_t rate, uint64_t frame, GtsReading* output) {
    if (!value || !output || count > 4096) return;
    auto& detector = *static_cast<Detector*>(value);
    detector.process(samples, count, rate, frame); *output = detector.reading;
}
}
