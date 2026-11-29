#include "recorder/MultitrackRecorder.h"
#include <algorithm>
#include <cmath>
#include <set>

namespace pimfx {

// Production edits share command()'s revision checks, rollback, persistence,
// and undo transaction. Helpers below never call command() recursively.
bool MultitrackRecorder::productionCommand(const std::string& operation, const Json& payload, std::string& error) {
    if (operation == "process-preview") return renderAudioPreview(payload, error);
    if (operation == "process-apply") return applyAudioPreview(error);
    if (operation == "process-discard") { std::lock_guard<std::mutex> lock(stateMutex_); discardAudioPreviewUnlocked(true); return true; }
    if (operation == "analyze") return analyzeClip(payload, error);
    if (operation == "dc-remove" || operation == "strip-silence") return cleanClip(operation, payload, error);
    if (operation == "automation-set") return automationCommand(payload, error);
    if (operation == "take-audition" || operation == "take-audition-end") return takeAudition(operation, payload, error);
    if (operation == "section-move") return moveSection(payload, error);
    if (operation == "bus-add" || operation == "bus-remove" || operation == "strip-update") return mixerCommand(operation, payload, error);
    if (playing() && (operation == "take-comp" || operation == "section-duplicate" || operation == "section-remove")) {
        error = "pause playback before comping or rearranging song sections"; return false;
    }
    Json section;
    int64_t sectionLimit = 0;
    if (operation == "section-duplicate" || operation == "section-remove") {
        {
            std::lock_guard<std::mutex> lock(stateMutex_);
            sectionLimit = int64_t(projectSampleRate_) * 86400;
            for (const auto& item : projectSettings_["sections"].items()) if (item["id"].asString() == payload["id"].asString()) section = item;
        }
        if (!section.isObject()) { error = "choose a song section"; return false; }
        const auto begin = section["start"].asInt64(), end = section["end"].asInt64();
        if (begin < 0 || end <= begin || end > sectionLimit) { error = "invalid song section range"; return false; }
        // Duplicate inserts room immediately after the original section. Remove
        // closes the gap across the entire arrangement, respecting clip locks.
        if (!selectionCommand(operation == "section-remove" ? "ripple-delete" : "silence",
                Json::object({{"start", operation == "section-remove" ? begin : end}, {"end", end}, {"duration", end - begin}}), error)) return false;
    }
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_.empty()) { error = "open a project first"; return false; }
    const auto limit = int64_t(projectSampleRate_) * 86400;
    const auto begin = payload["start"].asInt64(), end = payload["end"].asInt64();
    const auto name = payload["name"].asString().substr(0, 128);
    auto validRange = [&] { return begin >= 0 && end > begin && end <= limit; };
    auto checkLimits = [&] {
        size_t clips = 0;
        for (const auto& t : tracks_) for (const auto& c : t.clips)
            if (++clips > 2048 || c.start < 0 || c.length <= 0 || c.start > limit - c.length) {
                error = "production edit exceeds the clip or timeline limit"; return false;
            }
        return true;
    };
    if (operation == "freeze") {
        immediateStop_.store(false);
        return renderTrackUnlocked(payload["id"].asString(), {}, "Frozen", true, payload["tail"].asDouble(2), error);
    } else if (operation == "unfreeze") {
        if (playing()) { error = "pause before unfreezing"; return false; }
        Track* source = findTrackUnlocked(payload["id"].asString());
        if (source && !source->options["freezeSource"].asString().empty()) source = findTrackUnlocked(source->options["freezeSource"].asString());
        if (!source) { error = "frozen source not found"; return false; }
        const auto targetId = source->options["freezeTarget"].asString();
        Track* target = findTrackUnlocked(targetId);
        if (!target || target->options["freezeSource"].asString() != source->id) { error = "this track is not frozen"; return false; }
        const auto state = source->options["freezeState"];
        source->muted = state["muted"].asBool(); source->solo = target->solo || state["solo"].asBool(); source->armed = state["armed"].asBool();
        source->level = target->level; source->pan = target->pan;
        source->options.set("output", target->options["output"]); source->options.set("sends", target->options["sends"]);
        for (auto& c : source->clips) for (const auto& row : state["locks"].items()) if (c.id == row["id"].asString()) c.locked = row["locked"].asBool();
        source->options.set("freezeTarget", ""); source->options.set("freezeState", Json::object());
        Json lanes = Json::array(); std::set<std::string> renderedParameters;
        for (const auto& lane : projectSettings_["automation"].items()) if (lane["strip"].asString() == targetId) renderedParameters.insert(lane["target"].asString());
        for (auto lane : projectSettings_["automation"].items()) {
            if (lane["strip"].asString() == source->id && renderedParameters.count(lane["target"].asString())) continue;
            if (lane["strip"].asString() == targetId) lane.set("strip", source->id);
            lanes.push(lane);
        }
        projectSettings_.set("automation", lanes);

        tracks_.erase(std::remove_if(tracks_.begin(), tracks_.end(), [&](const Track& t) { return t.id == targetId; }), tracks_.end());
    } else if (operation == "take-choose" || operation == "take-comp") {
        Track* owner = nullptr; const Clip* selected = findClipUnlocked(payload["id"].asString(), &owner);
        if (!selected || !owner) { error = "choose a recorded take"; return false; }
        const Clip chosen = *selected;
        std::vector<std::pair<std::string, Clip>> pairs{{owner->id, chosen}};
        std::set<std::string> pairedTracks{owner->id};
        if (!chosen.group.empty()) for (const auto& t : tracks_) for (const auto& c : t.clips)
            if (t.id != owner->id && c.group == chosen.group && c.start < chosen.start + chosen.length && c.start + c.length > chosen.start) {
                if (!pairedTracks.insert(t.id).second) { error = "choose a group with one overlapping take per track"; return false; }
                pairs.emplace_back(t.id, c);
            }
        for (const auto& pair : pairs) {
            const auto* t = findTrackUnlocked(pair.first);
            if (!t->options["freezeTarget"].asString().empty() || !t->options["freezeSource"].asString().empty()) { error = "unfreeze paired tracks before choosing or comping takes"; return false; }
        }
        if (operation == "take-choose") {
            for (const auto& pair : pairs) {
                Track* track = findTrackUnlocked(pair.first); const auto& take = pair.second;
                for (const auto& c : track->clips) {
                    const bool family = (!take.takeGroup.empty() ? c.takeGroup == take.takeGroup : c.file == take.file && c.sourceTrack == take.sourceTrack)
                        && c.start < take.start + take.length && c.start + c.length > take.start;
                    if (family && c.locked && c.muted != (c.id != take.id)) { error = "unlock the affected takes first"; return false; }
                }
                for (auto& c : track->clips) if ((!take.takeGroup.empty() ? c.takeGroup == take.takeGroup : c.file == take.file && c.sourceTrack == take.sourceTrack)
                    && c.start < take.start + take.length && c.start + c.length > take.start) c.muted = c.id != take.id;
                track->muted = false;
                if (Track* comp = findTrackUnlocked(track->options["compTrack"].asString())) {
                    comp->muted = true;
                    if (comp->solo) { comp->solo = false; track->solo = true; }
                }
            }
        } else {
            if (!validRange()) { error = "select a nonempty comp range"; return false; }
            const auto compGroup = pairs.size() > 1 ? uniqueId("comp-group") : "";
            for (const auto& pair : pairs) {
                const Clip& take = pair.second;
                if (begin < take.start || end > take.start + take.length) { error = "the comp range must fit inside every paired take"; return false; }
                Track* source = findTrackUnlocked(pair.first);
                if (source->options["loopEnabled"].asBool()) { error = "disable the source track loop before comping"; return false; }
                recorder_wave::Reader reader(clipPath(*source, take));
                if (!reader || reader.format.rate != projectSampleRate_ || take.offset + take.length > reader.frames) { error = "restore missing take audio before comping"; return false; }
                auto targetId = source->options["compTrack"].asString();
                Track* target = findTrackUnlocked(targetId);
                if (!target) {
                    if (tracks_.size() >= 16) { error = "leave a free track for the comp"; return false; }
                    Track comp; comp.id = uniqueId("comp"); comp.name = source->name + " · Comp";
                    comp.source = source->source; comp.level = source->level; comp.pan = source->pan; comp.solo = source->solo;
                    comp.options.set("compSource", source->id); comp.options.set("mono", source->options["mono"]);
                    targetId = comp.id; source->options.set("compTrack", targetId); tracks_.push_back(std::move(comp));
                    source = findTrackUnlocked(pair.first); target = findTrackUnlocked(targetId);
                }
                if (target == source || target->options["compSource"].asString() != source->id) { error = "the comp destination no longer belongs to this source track"; return false; }
                for (const auto& c : target->clips) if (c.locked && c.start < end && c.start + c.length > begin) { error = "unlock the destination comp range first"; return false; }
                replaceRangeUnlocked(tracks_, *target, begin, end - begin);
                Clip part = take; part.id = uniqueId("comp-clip"); part.start = begin; part.length = end - begin;
                part.offset += take.reversed ? take.start + take.length - end : begin - take.start;
                part.sourceTrack = take.sourceTrack.empty() ? source->id : take.sourceTrack;
                part.takeGroup.clear(); part.takeLane = 0; part.muted = false; part.locked = false; part.link.clear(); part.group = compGroup;
                part.fadeIn = part.fadeOut = std::min<int64_t>(part.length / 2, std::max(1u, projectSampleRate_ / 200));
                target->clips.push_back(std::move(part)); target->muted = false;
                if (source->solo) target->solo = true;
                source->muted = true; source->solo = false;
            }
        }
    } else if (operation == "section-save") {
        if (!validRange() || name.empty()) { error = "name the section and select a valid time range"; return false; }
        Json sections = Json::array(); bool updated = false;
        for (const auto& item : projectSettings_["sections"].items()) {
            if (item["id"].asString() == payload["id"].asString() && !payload["id"].asString().empty()) {
                sections.push(Json::object({{"id", item["id"]}, {"name", name}, {"start", begin}, {"end", end}})); updated = true;
            } else sections.push(item);
        }
        if (!updated) {
            if (sections.size() >= 128) { error = "a project supports 128 song sections"; return false; }
            sections.push(Json::object({{"id", uniqueId("section")}, {"name", name}, {"start", begin}, {"end", end}}));
        }
        projectSettings_.set("sections", std::move(sections));
    } else if (operation == "section-forget") {
        Json sections = Json::array(); bool found = false;
        for (const auto& item : projectSettings_["sections"].items()) {
            if (item["id"].asString() == payload["id"].asString()) found = true; else sections.push(item);
        }
        if (!found) { error = "song section no longer exists"; return false; }
        projectSettings_.set("sections", std::move(sections));
    } else if (operation == "section-duplicate" || operation == "section-remove") {
        const auto a = section["start"].asInt64(), b = section["end"].asInt64(), length = b - a;
        const bool duplicate = operation == "section-duplicate";
        if (duplicate) {
            std::unordered_map<std::string, std::string> groups;
            for (auto& t : tracks_) {
                std::vector<Clip> copies;
                for (const auto& c : t.clips) {
                    const auto l = std::max(a, c.start), r = std::min(b, c.start + c.length);
                    if (l >= r) continue;
                    if (c.locked) { error = "unlock section clips before duplicating"; return false; }
                    Clip copy = c; copy.id = uniqueId("section-clip"); copy.start = b + l - a; copy.length = r - l;
                    copy.offset += c.reversed ? c.start + c.length - r : l - c.start;
                    copy.link.clear(); copy.fadeIn = std::min(copy.fadeIn, copy.length); copy.fadeOut = std::min(copy.fadeOut, copy.length);
                    if (!copy.group.empty()) { if (!groups.count(copy.group)) groups[copy.group] = uniqueId("group"); copy.group = groups[copy.group]; }
                    copies.push_back(std::move(copy));
                }
                t.clips.insert(t.clips.end(), copies.begin(), copies.end());
            }
        }
        Json sections = Json::array();
        for (const auto& item : projectSettings_["sections"].items()) {
            if (!duplicate && item["id"].asString() == section["id"].asString()) continue;
            Json moved = item; auto l = item["start"].asInt64(), r = item["end"].asInt64();
            if (duplicate) {
                if (l >= b) { l += length; r += length; }
                else if (r > b) r += length;
            } else {
                auto shift = [&](int64_t at) { return at <= a ? at : at >= b ? at - length : a; };
                l = shift(l); r = shift(r);
            }
            if (r <= l) continue;
            moved.set("start", l); moved.set("end", r); sections.push(std::move(moved));
        }
        if (duplicate) {
            if (sections.size() >= 128) { error = "song section limit reached"; return false; }
            sections.push(Json::object({{"id", uniqueId("section")}, {"name", section["name"].asString() + " copy"}, {"start", b}, {"end", b + length}}));
        }
        for (const auto& item : sections.items()) if (item["end"].asInt64() > limit) { error = "section exceeds timeline limit"; return false; }
        projectSettings_.set("sections", std::move(sections));
        Json markers = Json::array();
        for (const auto& item : projectSettings_["markers"].items()) {
            Json moved = item; auto at = item["frame"].asInt64();
            if (duplicate && at >= a && at < b) {
                Json copy = item; copy.set("id", uniqueId("marker")); copy.set("frame", at + length); markers.push(std::move(copy));
            }
            if (!duplicate && at >= a && at < b) continue;
            if (at >= b) at += duplicate ? length : -length;
            if (at > limit) { error = "marker exceeds timeline limit"; return false; }
            moved.set("frame", at); markers.push(std::move(moved));
        }
        if (markers.size() > 256) { error = "section edit exceeds the marker limit"; return false; }
        projectSettings_.set("markers", std::move(markers));
        Json dropouts = Json::array();
        auto addDropout = [&](const Json& original, int64_t start, int64_t frames) {
            if (frames <= 0) return;
            Json moved = original; moved.set("start", start); moved.set("length", frames); dropouts.push(std::move(moved));
        };
        for (const auto& item : projectSettings_["dropouts"].items()) {
            const auto l = item["start"].asInt64(), r = l + item["length"].asInt64();
            if (duplicate) {
                if (r <= b) addDropout(item, l, r - l);
                else if (l >= b) addDropout(item, l + length, r - l);
                else { addDropout(item, l, b - l); addDropout(item, b + length, r - b); }
                const auto x = std::max(a, l), y = std::min(b, r);
                addDropout(item, b + x - a, y - x);
            } else {
                if (r <= a) addDropout(item, l, r - l);
                else if (l >= b) addDropout(item, l - length, r - l);
                else { addDropout(item, l, a - l); addDropout(item, a, r - b); }
            }
        }
        if (dropouts.size() > 256) { error = "section edit exceeds the dropout marker limit"; return false; }
        for (const auto& item : dropouts.items()) if (item["start"].asInt64() > limit - item["length"].asInt64()) { error = "dropout marker exceeds the timeline limit"; return false; }
        projectSettings_.set("dropouts", std::move(dropouts));
        auto shiftBoundary = [&](int64_t at) { return duplicate ? (at >= b ? at + length : at) : at <= a ? at : at >= b ? at - length : a; };
        const auto oldLoopStart = projectSettings_["loopStart"].asInt64(), oldLoopEnd = projectSettings_["loopEnd"].asInt64();
        const auto loopStart = shiftBoundary(oldLoopStart);
        const auto loopEnd = duplicate && oldLoopStart < b && oldLoopEnd == b ? oldLoopEnd : shiftBoundary(oldLoopEnd);
        if (loopStart > limit || loopEnd > limit) { error = "section edit exceeds the loop timeline limit"; return false; }
        projectSettings_.set("loopStart", loopStart); projectSettings_.set("loopEnd", loopEnd);
        if (loopEnd <= loopStart) projectSettings_.set("loopEnabled", false);
    } else if (operation == "mix-save" || operation == "mix-recall" || operation == "mix-delete") {
        Json mixes = Json::array(); bool found = false;
        if (operation == "mix-save" && name.empty()) { error = "name the mix snapshot"; return false; }
        for (const auto& mix : projectSettings_["mixSnapshots"].items()) {
            if (mix["id"].asString() != payload["id"].asString()) { mixes.push(mix); continue; }
            found = true;
            if (operation == "mix-recall") {
                size_t matched = 0;
                for (const auto& row : mix["tracks"].items()) if (Track* t = findTrackUnlocked(row["id"].asString())) {
                    Track* frozen = findTrackUnlocked(t->options["freezeTarget"].asString());
                    if (frozen && row["routing"].has("inserts") && row["routing"]["inserts"].dump() != t->options["inserts"].dump()) { error = "unfreeze before recalling a snapshot with different baked inserts"; return false; }
                    const auto level = row["level"].asDouble(1), pan = row["pan"].asDouble();
                    if (!std::isfinite(level) || !std::isfinite(pan) || level < 0 || level > 1.5 || pan < -1 || pan > 1) { error = "mix snapshot has invalid levels"; return false; }
                    t->level = static_cast<float>(level); t->pan = static_cast<float>(pan);
                    t->muted = row["muted"].asBool(); t->solo = row["solo"].asBool();
                    if (row["routing"].isObject()) for (const auto& key : {"output", "sends", "inserts"}) if (row["routing"].has(key)) t->options.set(key, row["routing"][key]);
                    if (frozen) {
                        frozen->level = t->level; frozen->pan = t->pan; frozen->muted = t->muted; frozen->solo = t->solo;
                        for (const auto& key : {"output", "sends"}) if (row["routing"].has(key)) frozen->options.set(key, row["routing"][key]);
                    }
                    if (!t->options["freezeTarget"].asString().empty()) { t->muted = true; t->solo = false; }
                    ++matched;
                }
                if (!matched) { error = "snapshot has no tracks remaining in this project"; return false; }
                if (mix.has("buses")) projectSettings_.set("buses", mix["buses"]);
                if (mix.has("masterInserts")) projectSettings_.set("masterInserts", mix["masterInserts"]);
                if (mix.has("masterLevel")) projectSettings_.set("masterLevel", mix["masterLevel"]);
                std::set<std::string> destinations{"master"}; for (const auto& bus : projectSettings_["buses"].items()) destinations.insert(bus["id"].asString());
                for (auto& t : tracks_) {
                    if (!destinations.count(t.options["output"].asString("master"))) t.options.set("output", "master");
                    Json sends = Json::array(); for (const auto& send : t.options["sends"].items()) if (destinations.count(send["bus"].asString())) sends.push(send);
                    t.options.set("sends", sends);
                }
                if (!mixerCommand("validate", Json::object(), error, true)) return false;
                mixes.push(mix);
            }
        }
        if (operation == "mix-save") {
            if (mixes.size() >= 32) { error = "a project supports 32 mix snapshots"; return false; }
            Json rows = Json::array();
            for (const auto& t : tracks_) {
                const Track* audible = findTrackUnlocked(t.options["freezeTarget"].asString()); if (!audible) audible = &t;
                rows.push(Json::object({{"id", t.id}, {"level", audible->level}, {"pan", audible->pan}, {"muted", audible->muted}, {"solo", audible->solo},
                    {"routing", Json::object({{"output", audible->options["output"].asString("master")}, {"sends", audible->options["sends"]}, {"inserts", t.options["inserts"]}})}}));
            }
            mixes.push(Json::object({{"id", found ? payload["id"].asString() : uniqueId("mix")}, {"name", name}, {"tracks", rows}, {"buses", projectSettings_["buses"]},
                {"masterInserts", projectSettings_["masterInserts"]}, {"masterLevel", projectSettings_["masterLevel"].asDouble(1)}}));
        } else if (!found) { error = "choose a mix snapshot"; return false; }
        projectSettings_.set("mixSnapshots", std::move(mixes));
    } else { error = "unknown production command"; return false; }
    if (!checkLimits()) return false;
    publishSettingsUnlocked();
    if (operation.rfind("mix-", 0) != 0) {
        if (operation != "take-choose") rebuildWaveformsUnlocked();
        requestPlaybackReset(playbackPositionFrame_.load());
    }
    return true;
}
} // namespace pimfx
