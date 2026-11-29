#include "recorder/MultitrackRecorder.h"
#include <algorithm>

namespace pimfx {
bool MultitrackRecorder::moveSection(const Json& payload, std::string& error) {
    if (playing()) { error = "pause before reordering song sections"; return false; }
    Json section, settings; std::vector<Track> original;
    int64_t begin = 0, end = 0, destination = 0;
    {
        std::lock_guard<std::mutex> lock(stateMutex_);
        for (const auto& item : projectSettings_["sections"].items()) if (item["id"].asString() == payload["id"].asString()) section = item;
        if (!section.isObject()) { error = "choose a section to move"; return false; }
        begin = section["start"].asInt64(); end = section["end"].asInt64(); destination = payload["position"].asInt64();
        const auto limit = int64_t(projectSampleRate_) * 86400;
        if (begin < 0 || end <= begin || end > limit || destination < 0 || destination > limit - (end - begin)) { error = "invalid section move range"; return false; }
        if (destination >= begin && destination <= end) { error = "choose a destination outside this section"; return false; }
        original = tracks_; settings = projectSettings_;
    }
    const auto length = end - begin, target = destination >= end ? destination - length : destination;
    if (!selectionCommand("ripple-delete", Json::object({{"start", begin}, {"end", end}}), error)
        || !selectionCommand("silence", Json::object({{"start", target}, {"duration", length}}), error)) return false;
    std::lock_guard<std::mutex> lock(stateMutex_);
    std::unordered_map<std::string, std::string> groups;
    for (const auto& t : original) {
        auto* to = findTrackUnlocked(t.id); if (!to) { error = "section destination track was removed"; return false; }
        for (const auto& c : t.clips) {
            const auto a = std::max(begin, c.start), b = std::min(end, c.start + c.length); if (a >= b) continue;
            if (c.locked) { error = "unlock section audio before moving it"; return false; }
            Clip copy = c; copy.id = uniqueId("section-move"); copy.link.clear(); copy.start = target + a - begin; copy.length = b - a;
            copy.offset += c.reversed ? c.start + c.length - b : a - c.start;
            if (!copy.group.empty()) { if (!groups.count(copy.group)) groups[copy.group] = uniqueId("group"); copy.group = groups[copy.group]; }
            copy.fadeIn = std::min(copy.fadeIn, copy.length); copy.fadeOut = std::min(copy.fadeOut, copy.length);
            to->clips.push_back(std::move(copy));
        }
    }
    auto map = [&](int64_t at) {
        if (at >= begin && at < end) return target + at - begin;
        const auto cut = at >= end ? at - length : at;
        return cut >= target ? cut + length : cut;
    };
    Json sections = Json::array();
    auto bounds = [&](int64_t a, int64_t b) {
        std::vector<int64_t> edges{a, b}; for (const auto boundary : {begin, end, destination}) if (boundary > a && boundary < b) edges.push_back(boundary);
        std::sort(edges.begin(), edges.end()); int64_t lo = int64_t(projectSampleRate_) * 86400, hi = 0;
        for (size_t i = 1; i < edges.size(); ++i) { lo = std::min(lo, map(edges[i - 1])); hi = std::max(hi, map(edges[i] - 1) + 1); }
        return std::make_pair(lo, hi);
    };
    for (auto item : settings["sections"].items()) {
        const auto a = item["start"].asInt64(), b = item["end"].asInt64();
        if (a >= begin && b <= end) { item.set("start", target + a - begin); item.set("end", target + b - begin); }
        else { const auto range = bounds(a, b); item.set("start", range.first); item.set("end", range.second); }
        sections.push(std::move(item));
    }
    projectSettings_.set("sections", sections);
    Json markers = Json::array(); for (auto item : settings["markers"].items()) { item.set("frame", map(item["frame"].asInt64())); markers.push(item); }
    projectSettings_.set("markers", markers);
    const auto loopStart = settings["loopStart"].asInt64(), loopEnd = settings["loopEnd"].asInt64();
    if (loopStart >= begin && loopEnd <= end) { projectSettings_.set("loopStart", target + loopStart - begin); projectSettings_.set("loopEnd", target + loopEnd - begin); }
    else { const auto range = bounds(loopStart, loopEnd); projectSettings_.set("loopStart", range.first); projectSettings_.set("loopEnd", range.second); }
    // Split warning ranges at every splice boundary before applying the map.
    Json dropouts = Json::array();
    for (const auto& item : settings["dropouts"].items()) {
        const auto a = item["start"].asInt64(), b = a + item["length"].asInt64();
        std::vector<int64_t> edges{a, b}; for (const auto boundary : {begin, end, destination}) if (boundary > a && boundary < b) edges.push_back(boundary);
        std::sort(edges.begin(), edges.end());
        for (size_t i = 1; i < edges.size(); ++i) { Json moved = item; moved.set("start", map(edges[i - 1])); moved.set("length", edges[i] - edges[i - 1]); dropouts.push(moved); }
    }
    if (dropouts.size() > 256) { error = "move exceeds the dropout marker limit"; return false; }
    projectSettings_.set("dropouts", dropouts);
    size_t count = 0; for (const auto& t : tracks_) for (const auto& c : t.clips)
        if (++count > 2048 || c.start < 0 || c.start + c.length > int64_t(projectSampleRate_) * 86400) { error = "section move exceeds project limits"; return false; }
    publishSettingsUnlocked(); rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}
} // namespace pimfx
