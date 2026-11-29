#include "recorder/MultitrackRecorder.h"
#include "recorder/RecorderAutomation.h"
#include <algorithm>
#include <cmath>
#include <set>

namespace pimfx {
void MultitrackRecorder::mixTracks(const std::vector<Track>& tracks, const std::string& project, int64_t start,
    unsigned frames, float* left, float* right, bool live, bool equalPower, bool smooth, unsigned rate,
    const Json* settings, RecorderMixState* context) {
    const Json& config = settings ? *settings : projectSettings_;
    const unsigned hz = rate ? rate : projectSampleRate_;
    const auto& automation = config["automation"];
    std::unordered_map<std::string, std::unordered_map<std::string, const Json*>> laneIndex;
    size_t laneCount = 0;
    for (const auto& lane : automation.items()) { if (++laneCount > 128) break; if (lane["mode"].asString("read") == "read" && !lane["bypass"].asBool()) laneIndex[lane["strip"].asString()][lane["target"].asString()] = &lane; }
    const auto laneFor = [&](const std::string& id, const std::string& target) -> const Json* {
        const auto strip = laneIndex.find(id); if (strip == laneIndex.end()) return nullptr;
        const auto lane = strip->second.find(target); return lane == strip->second.end() ? nullptr : lane->second;
    };
    std::unordered_map<std::string, std::pair<int64_t, int64_t>> clipTimes;
    for (const auto& track : tracks) for (const auto& clip : track.clips) clipTimes[clip.id] = {clip.start, clip.length};
    const auto curveFor = [&](const std::string& id, const std::string& target, double lo = -96, double hi = 1500) {
        const auto* lane = laneFor(id, target); int64_t origin = 0, length = INT64_MAX;
        if (lane && !(*lane)["clip"].asString().empty()) {
            const auto clip = clipTimes.find((*lane)["clip"].asString());
            if (clip == clipTimes.end()) lane = nullptr;
            else { origin = clip->second.first; length = clip->second.second; }
        }
        return recorder_automation::Curve(lane, start, lo, hi, origin, length);
    };
    const auto automatedInserts = [&](const Json& original, const std::string& id) {
        Json result = Json::array(); size_t index = 0;
        for (auto fx : original.items()) { for (const auto& member : original.at(index).members()) if (member.second.isNumber()) {
            auto curve = curveFor(id, "fx:" + std::to_string(index) + ":" + member.first); fx.set(member.first, curve.value(start, member.second.asDouble()));
        } result.push(fx); ++index; } return result;
    };
    const auto captureBus = config["renderBus"].asString();
    RecorderMixState temporary;
    auto& state = context ? *context : smooth ? playbackMixer_ : temporary;
    struct Bus { Json config; std::vector<float> l, r; bool done = false; };
    std::vector<Bus> buses;
    std::unordered_map<std::string, size_t> indices;
    for (const auto& item : config["buses"].items()) {
        if (buses.size() == 8) break;
        indices[item["id"].asString()] = buses.size(); buses.push_back({item, std::vector<float>(frames), std::vector<float>(frames), false});
    }
    std::vector<float> l(frames), r(frames);
    const bool trackSolo = std::any_of(tracks.begin(), tracks.end(), [](const Track& t) { return t.solo; });
    const bool busSolo = std::any_of(buses.begin(), buses.end(), [](const Bus& b) { return b.config["solo"].asBool(); });
    auto reachesSolo = [&](std::string output) {
        for (size_t depth = 0; depth < buses.size(); ++depth) {
            const auto found = indices.find(output); if (found == indices.end()) break;
            const auto& bus = buses[found->second].config;
            if (bus["solo"].asBool()) return true;
            output = bus["output"].asString();
        }
        return false;
    };
    std::set<std::string> audibleBuses;
    auto includeRoute = [&](std::string id) {
        for (size_t depth = 0; depth < buses.size(); ++depth) {
            const auto found = indices.find(id); if (found == indices.end()) break;
            audibleBuses.insert(id); id = buses[found->second].config["output"].asString();
        }
    };
    for (const auto& bus : buses) if (reachesSolo(bus.config["id"].asString())) includeRoute(bus.config["id"].asString());
    for (const auto& t : tracks) if (t.solo) {
        includeRoute(t.options["output"].asString()); for (const auto& send : t.options["sends"].items()) includeRoute(send["bus"].asString());
    }
    auto route = [&](const std::string& output, const float* a, const float* b, float gain = 1.f, const std::string& strip = "", const std::string& parameter = "") {
        const auto found = indices.find(output);
        if (!captureBus.empty() && found == indices.end()) return;
        float* dl = found == indices.end() ? left : buses[found->second].l.data();
        float* dr = found == indices.end() ? right : buses[found->second].r.data();
        auto sendGain = curveFor(strip, parameter, 0, 1.5), sendMute = curveFor(strip, "mute", 0, 1);
        for (unsigned f = 0; f < frames; ++f) { const auto amount = strip.empty() ? gain : (sendMute.value(start + f, 0) >= .5 ? 0.f : float(sendGain.value(start + f, gain))); dl[f] += a[f] * amount; dr[f] += b[f] * amount; }
    };
    auto fader = [&](const std::string& id, float level, float pan, bool audible, float* a, float* b) {
        const std::array<float, 2> gain{audible ? level * (pan > 0 ? 1 - pan : 1) : 0, audible ? level * (pan < 0 ? 1 + pan : 1) : 0};
        const auto found = state.gains.find(id); const auto previous = found == state.gains.end() ? gain : found->second;
        auto levelCurve = curveFor(id, "level", 0, 1.5), panCurve = curveFor(id, "pan", -1, 1), muteCurve = curveFor(id, "mute", 0, 1);
        float lastLeft = previous[0], lastRight = previous[1];
        for (unsigned f = 0; f < frames; ++f) {
            const float ramp = smooth ? std::min(1.f, (f + 1) / 256.f) : 1;
            const float automatedLevel = float(levelCurve.value(start + f, level)), automatedPan = float(panCurve.value(start + f, pan));
            const float mute = muteCurve.value(start + f, 0) >= .5 ? 0 : 1;
            const float gl = audible ? automatedLevel * (automatedPan > 0 ? 1 - automatedPan : 1) * mute : 0;
            const float gr = audible ? automatedLevel * (automatedPan < 0 ? 1 + automatedPan : 1) * mute : 0;
            lastLeft = previous[0] + (gl - previous[0]) * ramp; lastRight = previous[1] + (gr - previous[1]) * ramp;
            a[f] *= lastLeft; b[f] *= lastRight;
        }
        state.gains[id] = {lastLeft, lastRight};
    };
    for (const auto& track : tracks) {
        const auto previous = state.gains.find(track.id);
        if (track.muted && (!smooth || previous == state.gains.end() || (std::abs(previous->second[0]) < .00001f && std::abs(previous->second[1]) < .00001f))) {
            if (smooth) playbackPeaks_[track.id] = 0;
            continue;
        }
        std::fill(l.begin(), l.end(), 0); std::fill(r.begin(), r.end(), 0);
        mixSourceTracks(tracks, project, start, frames, l.data(), r.data(), live, equalPower, false, hz, &track);
        state.process(track.id, automatedInserts(track.options["inserts"], track.id), hz, frames, l.data(), r.data());
        const auto output = track.options["output"].asString("master");
        bool audible = !track.muted && (!trackSolo || track.solo);
        bool toSolo = reachesSolo(output);
        for (const auto& send : track.options["sends"].items()) toSolo |= reachesSolo(send["bus"].asString());
        audible &= !busSolo || toSolo || track.solo;
        for (const auto& send : track.options["sends"].items()) if (send["preFader"].asBool() && audible && (!busSolo || reachesSolo(send["bus"].asString())))
            route(send["bus"].asString(), l.data(), r.data(), send["level"].asFloat(), track.id, "send:" + send["bus"].asString());
        fader(track.id, track.level, track.pan, audible, l.data(), r.data());
        if (!busSolo || reachesSolo(output) || track.solo) route(output, l.data(), r.data());
        for (const auto& send : track.options["sends"].items()) if (!send["preFader"].asBool() && (!busSolo || reachesSolo(send["bus"].asString())))
            route(send["bus"].asString(), l.data(), r.data(), send["level"].asFloat(), track.id, "send:" + send["bus"].asString());
        if (smooth) {
            float peak = 0; for (unsigned f = 0; f < frames; ++f) peak = std::max(peak, std::max(std::abs(l[f]), std::abs(r[f])));
            playbackPeaks_[track.id] = peak;
        }
    }
    // Process upstream buses before downstream buses. Validation rejects cycles;
    // the bounded loop also keeps a malformed old project from hanging playback.
    for (size_t pass = 0; pass < buses.size(); ++pass) for (auto& bus : buses) {
        if (bus.done) continue;
        const auto id = bus.config["id"].asString(); bool waiting = false;
        for (const auto& upstream : buses) if (!upstream.done && upstream.config["output"].asString() == id) waiting = true;
        if (waiting) continue;
        state.process(id, automatedInserts(bus.config["inserts"], id), hz, frames, bus.l.data(), bus.r.data());
        fader(id, bus.config["level"].asFloat(1), bus.config["pan"].asFloat(), !bus.config["muted"].asBool() && (!busSolo || audibleBuses.count(id)), bus.l.data(), bus.r.data());
        if (smooth) { float peak = 0; for (unsigned f = 0; f < frames; ++f) peak = std::max(peak, std::max(std::abs(bus.l[f]), std::abs(bus.r[f]))); playbackPeaks_[id] = peak; }
        if (id == captureBus) for (unsigned f = 0; f < frames; ++f) { left[f] += bus.l[f]; right[f] += bus.r[f]; }
        else route(bus.config["output"].asString("master"), bus.l.data(), bus.r.data());
        bus.done = true;
    }
    state.process("master", automatedInserts(config["masterInserts"], "master"), hz, frames, left, right);
    const float master = config["masterLevel"].asFloat(1);
    auto masterLevel = curveFor("master", "level", 0, 1.5), masterPan = curveFor("master", "pan", -1, 1), masterMute = curveFor("master", "mute", 0, 1);
    for (unsigned f = 0; f < frames; ++f) {
        const float level = float(masterLevel.value(start + f, master)), pan = float(masterPan.value(start + f, 0));
        const float mute = masterMute.value(start + f, 0) >= .5 ? 0 : 1;
        left[f] *= level * (pan > 0 ? 1 - pan : 1) * mute; right[f] *= level * (pan < 0 ? 1 + pan : 1) * mute;
    }
    if (smooth) { float peak = 0; for (unsigned f = 0; f < frames; ++f) peak = std::max(peak, std::max(std::abs(left[f]), std::abs(right[f]))); playbackPeaks_["master"] = peak; }
}

bool MultitrackRecorder::mixerCommand(const std::string& operation, const Json& payload, std::string& error, bool alreadyLocked) {
    std::unique_lock<std::mutex> lock(stateMutex_, std::defer_lock); if (!alreadyLocked) lock.lock();
    std::unordered_map<std::string, Json> previousInserts;
    previousInserts["master"] = projectSettings_["masterInserts"];
    for (const auto& track : tracks_) previousInserts[track.id] = track.options["inserts"];
    for (const auto& bus : projectSettings_["buses"].items()) previousInserts[bus["id"].asString()] = bus["inserts"];
    Json buses = projectSettings_["buses"].isArray() ? projectSettings_["buses"] : Json::array();
    if (operation == "bus-add") {
        if (buses.size() >= 8) { error = "a project supports eight buses"; return false; }
        buses.push(Json::object({{"id", uniqueId("bus")}, {"name", payload["name"].asString("Group bus").substr(0, 128)}, {"level", 1}, {"output", "master"}}));
    } else if (operation == "bus-remove") {
        Json kept = Json::array(); const auto id = payload["id"].asString(); bool found = false;
        for (auto bus : buses.items()) {
            if (bus["id"].asString() == id) { found = true; continue; }
            if (bus["output"].asString() == id) bus.set("output", "master"); kept.push(bus);
        }
        if (!found) { error = "bus not found"; return false; }
        buses = kept;
        for (auto& t : tracks_) {
            if (t.options["output"].asString() == id) t.options.set("output", "master");
            Json sends = Json::array(); for (const auto& send : t.options["sends"].items()) if (send["bus"].asString() != id) sends.push(send);
            t.options.set("sends", sends);
        }
    } else if (operation == "strip-update") {
        const auto id = payload["id"].asString(); bool found = id == "master";
        auto apply = [&](Json& target) {
            for (const auto& key : {"output", "inserts", "sends", "name", "level", "pan", "muted", "solo"}) if (payload.has(key)) target.set(key, payload[key]);
        };
        if (id == "master") {
            if (payload.has("inserts")) projectSettings_.set("masterInserts", payload["inserts"]);
            if (payload.has("level")) projectSettings_.set("masterLevel", payload["level"]);
            if (payload.has("tail")) projectSettings_.set("exportTail", payload["tail"]);
        } else if (Track* t = findTrackUnlocked(id)) {
            if (!t->options["freezeTarget"].asString().empty() || (!t->options["freezeSource"].asString().empty() && payload.has("inserts"))) { error = "unfreeze the source before changing its inserts"; return false; }
            found = true; Json options = t->options; apply(options);
            for (const auto& key : {"output", "inserts", "sends"}) if (options.has(key)) t->options.set(key, options[key]);
        } else {
            Json updated = Json::array(); for (auto bus : buses.items()) { if (bus["id"].asString() == id) { found = true; apply(bus); } updated.push(bus); } buses = updated;
        }
        if (!found) { error = "mixer strip not found"; return false; }
    } else if (operation != "validate") { error = "unknown mixer command"; return false; }
    std::set<std::string> ids{"master"};
    if (buses.size() > 8) { error = "a project supports eight buses"; return false; }
    for (const auto& bus : buses.items()) if (!ids.insert(bus["id"].asString()).second || bus["id"].asString().empty() || bus["sends"].size()) { error = "invalid bus identifier or unsupported bus send; use the bus output route"; return false; }
    for (const auto& bus : buses.items()) {
        std::set<std::string> visited; std::string id = bus["id"].asString();
        while (id != "master") {
            if (!ids.count(id) || !visited.insert(id).second) { error = "bus outputs must form a cycle-free route to master"; return false; }
            for (const auto& item : buses.items()) if (item["id"].asString() == id) { id = item["output"].asString("master"); break; }
        }
    }
    if (projectSettings_.has("exportTail") && (!projectSettings_["exportTail"].isNumber() || !std::isfinite(projectSettings_["exportTail"].asDouble()) || projectSettings_["exportTail"].asDouble() < 0 || projectSettings_["exportTail"].asDouble() > 10)) { error = "export tail must be between zero and ten seconds"; return false; }
    size_t delayBytes = 0;
    auto validate = [&](const Json& strip) {
        for (const auto& key : {"inserts", "sends"}) if (strip.has(key) && !strip[key].isNull() && !strip[key].isArray()) { error = "inserts and sends must be lists"; return false; }
        if (!ids.count(strip["output"].asString("master"))) { error = "choose an existing output bus"; return false; }
        for (const auto& key : {"level", "pan"}) if (strip.has(key) && (!strip[key].isNumber() || !std::isfinite(strip[key].asDouble())
            || strip[key].asDouble() < (std::string(key) == "pan" ? -1 : 0) || strip[key].asDouble() > (std::string(key) == "pan" ? 1 : 1.5))) { error = "invalid mixer level or pan"; return false; }
        if (strip["inserts"].size() > 4 || strip["sends"].size() > 4) { error = "each strip supports four inserts and four track sends"; return false; }
        for (const auto& fx : strip["inserts"].items()) {
            const auto type = fx["type"].asString();
            if (type != "eq" && type != "compressor" && type != "gate" && type != "drive" && type != "delay" && type != "reverb" && type != "limiter") { error = "unknown recorder insert"; return false; }
            for (const auto& member : fx.members()) if (member.second.isNumber() && (!std::isfinite(member.second.asDouble()) || std::abs(member.second.asDouble()) > 1500)) { error = "invalid insert parameter"; return false; }
            for (const auto& key : {"low", "mid", "high", "drive", "makeup"}) if (fx.has(key) && (!fx[key].isNumber() || fx[key].asDouble() < -24 || fx[key].asDouble() > 24)) { error = "insert gain must be within -24 to +24 dB"; return false; }
            if (fx.has("threshold") && (!fx["threshold"].isNumber() || fx["threshold"].asDouble() < -96 || fx["threshold"].asDouble() > 0)) { error = "threshold must be within -96 to 0 dB"; return false; }
            const auto bounded = [&](const char* key, double lo, double hi) { return !fx.has(key) || (fx[key].isNumber() && std::isfinite(fx[key].asDouble()) && fx[key].asDouble() >= lo && fx[key].asDouble() <= hi); };
            if (!bounded("mix", 0, 1) || !bounded("feedback", 0, .9) || !bounded("ratio", 1, 20) || !bounded("highPass", 10, 1000)
                || !bounded("time", type == "reverb" ? 20 : 1, type == "reverb" ? 200 : 1500)) { error = "insert parameter is outside its supported range"; return false; }
            if (type == "delay" || type == "reverb") {
                delayBytes += size_t(projectSampleRate_) * 3 * sizeof(float);
                if (!projectSettings_.has("exportTail")) projectSettings_.set("exportTail", 2);
            }
        }
        for (const auto& send : strip["sends"].items()) if (send["bus"].asString() == "master" || !ids.count(send["bus"].asString())
            || !send["level"].isNumber() || !std::isfinite(send["level"].asDouble()) || send["level"].asDouble() < 0 || send["level"].asDouble() > 1.5) { error = "invalid send destination or level"; return false; }
        return true;
    };
    for (const auto& t : tracks_) if (!validate(t.options)) return false;
    for (const auto& bus : buses.items()) if (!validate(bus)) return false;
    if (!validate(Json::object({{"inserts", projectSettings_["masterInserts"]}, {"level", projectSettings_["masterLevel"].asDouble(1)}}))) return false;
    if (delayBytes > 128ull * 1024 * 1024) { error = "reduce delay/reverb inserts to stay within the recorder memory limit"; return false; }
    const auto normalize = [&](const Json& inserts, const std::string& strip) {
        Json normalized = Json::array(); std::set<std::string> used;
        for (auto effect : inserts.items()) {
            auto id = effect["id"].asString();
            if (id.empty()) for (const auto& previous : previousInserts[strip].items()) if (previous.dump() == effect.dump() && !used.count(previous["id"].asString())) { id = previous["id"].asString(); break; }
            if (id.empty() || !used.insert(id).second) { id = uniqueId("insert"); used.insert(id); }
            effect.set("id", id); const auto type = effect["type"].asString();
            const auto put = [&](const char* key, double value) { if (!effect.has(key)) effect.set(key, value); };
            put("mix", type == "delay" || type == "reverb" ? .25 : 1);
            if (type == "eq") { put("highPass", 30); put("low", 0); put("mid", 0); put("high", 0); }
            if (type == "compressor" || type == "gate" || type == "limiter") put("threshold", type == "limiter" ? -1 : type == "gate" ? -48 : -18);
            if (type == "compressor") { put("ratio", 4); put("makeup", 0); }
            if (type == "drive") put("drive", 6);
            if (type == "delay" || type == "reverb") { put("time", type == "delay" ? 300 : 73); put("feedback", type == "delay" ? .35 : .65); }
            normalized.push(effect);
        }
        return normalized;
    };
    std::unordered_map<std::string, Json> currentInserts;
    auto master = normalize(projectSettings_["masterInserts"], "master"); projectSettings_.set("masterInserts", master); currentInserts["master"] = master;
    for (auto& track : tracks_) { const auto effects = normalize(track.options["inserts"], track.id); track.options.set("inserts", effects); currentInserts[track.id] = effects; }
    Json normalizedBuses = Json::array(); for (auto bus : buses.items()) { const auto id = bus["id"].asString(); const auto effects = normalize(bus["inserts"], id); bus.set("inserts", effects); currentInserts[id] = effects; normalizedBuses.push(bus); } buses = normalizedBuses;
    Json lanes = Json::array();
    for (auto lane : projectSettings_["automation"].items()) {
        const auto strip = lane["strip"].asString(), target = lane["target"].asString();
        if (!currentInserts.count(strip)) continue; // Removed strip: Undo restores its lanes.
        if (target.rfind("send:", 0) == 0) { const auto* track = findTrackUnlocked(strip); bool found = false; if (track) for (const auto& send : track->options["sends"].items()) if (send["bus"].asString() == target.substr(5)) found = true; if (!found) continue; }
        if (target.rfind("fx:", 0) == 0 && target.size() > 5 && target[3] == ':' && target[2] >= '0' && target[2] <= '3') {
            const auto oldIndex = size_t(target[2] - '0'); const auto oldEffect = previousInserts[strip].at(oldIndex);
            auto effectId = lane["effectId"].asString(oldEffect["id"].asString());
            size_t index = 0; bool found = false;
            for (const auto& effect : currentInserts[strip].items()) {
                bool match = !effectId.empty() && effect["id"].asString() == effectId;
                if (effectId.empty() && index == oldIndex && effect["type"].asString() == oldEffect["type"].asString()) match = true;
                if (match && effect[target.substr(4)].isNumber()) { lane.set("target", "fx:" + std::to_string(index) + ":" + target.substr(4)); lane.set("effectId", effect["id"]); found = true; break; } ++index;
            }
            if (!found) continue;
        }
        lanes.push(lane);
    }
    projectSettings_.set("automation", lanes);
    projectSettings_.set("buses", buses); playbackMixer_.clear(); requestPlaybackReset(playbackPositionFrame_.load());
    return true;
}
} // namespace pimfx
