#include "recorder/MultitrackRecorder.h"
#include <algorithm>
#include <set>

namespace pimfx {
unsigned MultitrackRecorder::archivePunchRangeUnlocked(Track& track, int64_t begin, int64_t length, const std::string& takeSet) {
    std::vector<Clip> archived; unsigned lane = 0;
    for (const auto& c : track.clips) {
        const auto a = std::max(begin, c.start), b = std::min(begin + length, c.start + c.length);
        if (a >= b) continue;
        Clip old = c; old.id = uniqueId("punch-take"); old.start = a; old.length = b - a;
        old.offset += c.reversed ? c.start + c.length - b : a - c.start;
        old.muted = true; old.link.clear(); old.takeGroup = takeSet;
        old.fadeIn = std::min(old.fadeIn, old.length); old.fadeOut = std::min(old.fadeOut, old.length);
        if (!old.group.empty()) old.group += "-archive-" + takeSet;
        lane = std::max(lane, old.takeLane + 1); archived.push_back(std::move(old));
    }
    replaceRangeUnlocked(tracks_, track, begin, length);
    track.clips.insert(track.clips.end(), archived.begin(), archived.end());
    return lane;
}

bool MultitrackRecorder::takeAudition(const std::string& operation, const Json& payload, std::string& error) {
    if (operation == "take-audition") {
        {
            std::lock_guard<std::mutex> lock(stateMutex_);
            Track* owner = nullptr; const Clip* clip = findClipUnlocked(payload["id"].asString(), &owner);
            if (!clip || clip->length < int64_t(std::max(1u, projectSampleRate_ / 20))) { error = "choose a take at least 50 ms long"; return false; }
            if (!owner->options["freezeSource"].asString().empty() || !owner->options["freezeTarget"].asString().empty()) { error = "unfreeze before auditioning takes"; return false; }
            if (!projectSettings_["audition"]["tracks"].isArray()) {
                Json rows = Json::array();
                for (const auto& t : tracks_) {
                    Json clips = Json::array(); for (const auto& c : t.clips) clips.push(Json::object({{"id", c.id}, {"muted", c.muted}}));
                    rows.push(Json::object({{"id", t.id}, {"muted", t.muted}, {"solo", t.solo}, {"clips", clips}}));
                }
                projectSettings_.set("audition", Json::object({{"tracks", rows}, {"loopEnabled", projectSettings_["loopEnabled"]},
                    {"loopStart", projectSettings_["loopStart"]}, {"loopEnd", projectSettings_["loopEnd"]}}));
            }
        }
        if (!productionCommand("take-choose", payload, error)) return false;
        std::lock_guard<std::mutex> lock(stateMutex_);
        Track* owner = nullptr; const Clip* clip = findClipUnlocked(payload["id"].asString(), &owner);
        std::set<std::string> solo{owner->id};
        if (!clip->group.empty()) for (const auto& t : tracks_) for (const auto& c : t.clips) if (c.group == clip->group) solo.insert(t.id);
        for (auto& t : tracks_) { t.solo = solo.count(t.id) != 0; if (t.solo) t.muted = false; }
        projectSettings_.set("loopEnabled", true); projectSettings_.set("loopStart", clip->start); projectSettings_.set("loopEnd", clip->start + clip->length);
        publishSettingsUnlocked(); playbackPositionFrame_.store(clip->start); requestPlaybackReset(clip->start);
    } else {
        std::lock_guard<std::mutex> lock(stateMutex_); const auto audition = projectSettings_["audition"];
        if (!audition["tracks"].isArray()) { error = "take audition is not active"; return false; }
        playbackPlaying_.store(false); playbackPaused_.store(true);
        for (const auto& row : audition["tracks"].items()) if (Track* t = findTrackUnlocked(row["id"].asString())) {
            t->muted = row["muted"].asBool(); t->solo = row["solo"].asBool();
            for (auto& c : t->clips) for (const auto& previous : row["clips"].items()) if (c.id == previous["id"].asString()) c.muted = previous["muted"].asBool();
        }
        for (const auto& key : {"loopEnabled", "loopStart", "loopEnd"}) projectSettings_.set(key, audition[key]);
        projectSettings_.set("audition", Json()); publishSettingsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load());
    }
    return true;
}
} // namespace pimfx
