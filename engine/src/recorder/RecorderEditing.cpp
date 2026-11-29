#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <set>
#include <memory>
#ifdef PIMFX_HAVE_SNDFILE
#include <sndfile.h>
#endif

namespace pimfx {
namespace fs = std::filesystem;

void MultitrackRecorder::replaceRangeUnlocked(std::vector<Track>& source, Track& track, int64_t start, int64_t length) {
    std::set<std::string> affected;
    const int64_t end = start + length;
    for (const auto& c : track.clips) if (c.start < end && c.start + c.length > start) affected.insert(c.id);
    for (auto& t : source) for (auto& c : t.clips) if (affected.count(c.link)) c.link.clear();
    std::vector<Clip> kept;
    for (const auto& old : track.clips) {
        const auto oldEnd = old.start + old.length;
        if (oldEnd <= start || old.start >= end) { kept.push_back(old); continue; }
        if (old.start < start) {
            Clip left = old; left.link.clear(); left.length = start - old.start; left.fadeOut = 0; left.fadeIn = std::min(left.fadeIn, left.length);
            if (old.reversed) left.offset += old.length - left.length;
            kept.push_back(left);
        }
        if (oldEnd > end) {
            Clip right = old; right.link.clear(); right.id = uniqueId("clip"); right.start = end; right.length = oldEnd - end;
            right.fadeIn = 0; right.fadeOut = std::min(right.fadeOut, right.length);
            if (!right.group.empty()) right.group += "-after-" + std::to_string(end);
            if (!old.reversed) right.offset += end - old.start;
            kept.push_back(right);
        }
    }
    track.clips = std::move(kept);
}

void MultitrackRecorder::addDropoutUnlocked(int64_t offset, int64_t length) {
    if (length <= 0) return;
    Json markers = projectSettings_["dropouts"].isArray() ? projectSettings_["dropouts"] : Json::array();
    auto add = [&](int64_t start, int64_t frames) { if (markers.size() < 256 && frames > 0) markers.push(Json::object({{"start", start}, {"length", frames}, {"captureOffset", offset}})); };
    if (recordLoopFrames_ <= 0) add(recordStartFrame_ + offset, length);
    else if (length >= recordLoopFrames_) add(recordStartFrame_, recordLoopFrames_);
    else {
        const auto at = offset % recordLoopFrames_, first = std::min(length, recordLoopFrames_ - at);
        add(recordStartFrame_ + at, first); add(recordStartFrame_, length - first);
    }
    projectSettings_.set("dropouts", std::move(markers));
}

void MultitrackRecorder::synchronizeLinksUnlocked() {
    std::unordered_map<std::string, Clip> anchors;
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (c.link.empty()) anchors.emplace(c.id, c);
    for (auto& t : tracks_) for (auto& c : t.clips) if (!c.link.empty()) {
        const auto found = anchors.find(c.link); if (found == anchors.end()) { c.link.clear(); continue; }
        const auto id = c.id, link = c.link, group = c.group; const auto at = c.start; const bool muted = c.muted, locked = c.locked;
        c = found->second; c.id = id; c.link = link; c.group = group; c.start = at; c.muted = muted; c.locked = locked;
    }
}

void MultitrackRecorder::finishCalibration() {
    std::lock_guard<std::mutex> transaction(commandMutex_);
    if (!calibrationReady_.load(std::memory_order_acquire)) return;
    unsigned best = 0; double confidence = 0;
    const unsigned limit = static_cast<unsigned>(calibrationInput_.size() > 64 ? calibrationInput_.size() - 64 : 0);
    for (unsigned at = 0; at < limit; ++at) {
        double sum = 0, energy = 0;
        for (unsigned i = 0; i < 64; ++i) {
            uint32_t n = (i + 1) * 2654435761u; n ^= n >> 13; n *= 2246822519u;
            const double reference = n & 1 ? .05 : -.05;
            const double sample = calibrationInput_[at + i]; sum += sample * reference; energy += sample * sample;
        }
        const double score = energy > 1e-8 ? std::abs(sum) / std::sqrt(energy * .0025 * 64) : 0;
        if (score > confidence) { confidence = score; best = at; }
    }
    std::lock_guard<std::mutex> lock(stateMutex_);
    const bool valid = confidence >= .65;
    calibrationResult_ = Json::object({{"confidence", confidence}, {"frames", best}, {"milliseconds", best * 1000.0 / sampleRate_.load()}, {"valid", valid}});
    if (valid && !projectId_.empty()) {
        std::string historyError;
        if (!historyRoomUnlocked(historyError)) { calibrationResult_.set("error", historyError); calibrationReady_.store(false); return; }
        const auto before = captureEditUnlocked("Latency calibration"); const auto previousHistory = history_; const auto previousHead = historyHead_;
        const auto previousRevision = revision_;
        projectSettings_.set("latencyFrames", best); pushUndoUnlocked(before);
        if (!saveProjectUnlocked()) { restoreEditUnlocked(before); history_ = previousHistory; historyHead_ = previousHead; revision_ = previousRevision; calibrationResult_.set("error", lastError_); }
    } else if (!valid) calibrationResult_.set("error", "No clear loopback pulse detected. Check the selected input and cable, then retry.");
    calibrationReady_.store(false, std::memory_order_release);
}

bool MultitrackRecorder::selectionCommand(const std::string& operation, const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (operation == "paste") {
        if (payload["project"].asString() != projectId_) { error = "clipboard audio belongs to a different project"; return false; }
        int64_t first = int64_t(projectSampleRate_) * 86400;
        for (const auto& item : payload["items"].items()) first = std::min(first, item["clip"]["start"].asInt64());
        if (payload.has("sourceStart")) first = payload["sourceStart"].asInt64();
        std::unordered_map<std::string, std::string> groups;
        for (const auto& item : payload["items"].items()) {
            Track* target = findTrackUnlocked(item["track"].asString());
            if (!target) { error = "clipboard destination track was removed"; return false; }
            std::vector<Track> parsed;
            const Json candidate = Json::array({Json::object({{"id", target->id}, {"source", sourceName(target->source)}, {"clips", Json::array({item["clip"]})}})});
            if (!parseTracks(candidate, parsed, error) || parsed.empty() || parsed.front().clips.empty()) return false;
            Clip c = parsed.front().clips.front(); c.id = uniqueId("clip"); c.link.clear();
            c.start += payload["position"].asInt64() - first;
            recorder_wave::Reader reader(clipPath(*target, c));
            if (!reader || c.offset + c.length > reader.frames || c.start < 0 || c.start + c.length > int64_t(projectSampleRate_) * 86400) { error = "clipboard media is missing or outside the project timeline"; return false; }
            if (!c.group.empty()) { if (!groups.count(c.group)) groups[c.group] = uniqueId("group"); c.group = groups[c.group]; }
            target->clips.push_back(c);
        }
        size_t total = 0; for (const auto& t : tracks_) total += t.clips.size();
        if (total > 2048) { error = "project clip limit reached"; return false; }
        rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
    }
    std::set<std::string> ids, groups;
    for (const auto& id : payload["ids"].items()) ids.insert(id.asString());
    if (payload.has("id")) ids.insert(payload["id"].asString());
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (ids.count(c.id) && !c.group.empty()) groups.insert(c.group);
    if (payload["grouped"].asBool(true)) for (const auto& t : tracks_) for (const auto& c : t.clips) if (groups.count(c.group)) ids.insert(c.id);
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (ids.count(c.id) && c.locked) { error = "unlock selected clips first"; return false; }
    if (operation == "move") {
        if (ids.empty()) { error = "select one or more clips to move"; return false; }
        for (const auto& id : ids) if (!findClipUnlocked(id)) { error = "a selected clip no longer exists; retry the move"; return false; }
        const int64_t limit = int64_t(projectSampleRate_) * 86400;
        int64_t delta = payload["delta"].asInt64(); int shift = 0;
        if (payload.has("track")) {
            const auto anchorId = payload["anchor"].asString(ids.size() == 1 ? *ids.begin() : "");
            Track* owner = nullptr; const auto* anchor = findClipUnlocked(anchorId, &owner);
            const auto* destination = findTrackUnlocked(payload["track"].asString());
            if (!anchor || !owner || !destination || !ids.count(anchorId)) { error = "choose an existing anchor clip and destination track"; return false; }
            shift = int(destination - tracks_.data()) - int(owner - tracks_.data());
        } else {
            // Keep the existing nudge API's clamp at song zero. Drag/drop
            // supplies an anchor/destination and validates the exact preview.
            int64_t first = limit; for (const auto& track : tracks_) for (const auto& clip : track.clips) if (ids.count(clip.id)) first = std::min(first, clip.start);
            delta = std::max(-first, delta);
        }
        const auto frozen = [](const Track& track) { return !track.options["freezeTarget"].asString().empty() || !track.options["freezeSource"].asString().empty(); };
        for (size_t index = 0; index < tracks_.size(); ++index) for (const auto& clip : tracks_[index].clips) if (ids.count(clip.id)) {
            const int target = int(index) + shift;
            if (target < 0 || target >= int(tracks_.size())) { error = "leave enough destination tracks to preserve the group's track spacing"; return false; }
            if (frozen(tracks_[index]) || frozen(tracks_[size_t(target)])) { error = "unfreeze source and destination tracks before moving clips"; return false; }
            if (clip.start + delta < 0 || clip.start + delta > limit - clip.length) { error = "the moved clips exceed the project timeline"; return false; }
        }
        // Rebuild into a staged arrangement so moves into another selected
        // source row cannot be visited twice or collapse paired tracks.
        auto moved = tracks_; for (auto& track : moved) track.clips.clear();
        for (size_t index = 0; index < tracks_.size(); ++index) for (auto clip : tracks_[index].clips) {
            size_t target = index;
            if (ids.count(clip.id)) {
                target = size_t(int(index) + shift); clip.start += delta;
                if (target != index && clip.sourceTrack.empty()) clip.sourceTrack = tracks_[index].id;
            }
            moved[target].clips.push_back(std::move(clip));
        }
        tracks_ = std::move(moved); rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
    }
    const int64_t begin = payload["start"].asInt64(), end = payload["end"].asInt64();
    const int64_t amount = payload["duration"].asInt64(end - begin);
    if ((operation == "crop" || operation == "ripple-delete" || operation == "delete-range") && end <= begin) { error = "select a nonempty time range"; return false; }
    if (operation == "silence" && amount <= 0) { error = "silence length must be positive"; return false; }
    if (operation == "silence" || operation == "ripple-delete" || operation == "delete-range" || operation == "crop") {
        std::set<std::string> changedAudio;
        for (const auto& t : tracks_) for (const auto& c : t.clips) if ((ids.empty() && operation != "delete-range") || ids.count(c.id)) {
            const auto finish = c.start + c.length;
            if (operation == "silence" ? c.start < begin && finish > begin : c.start < end && finish > begin) changedAudio.insert(c.id);
        }
        // Splitting a range must not let link synchronization replace its new
        // source bounds with an untouched repeat's old bounds (or vice versa).
        for (auto& t : tracks_) for (auto& c : t.clips)
            if (changedAudio.count(c.id) || changedAudio.count(c.link)) c.link.clear();
    }
    const std::string group = uniqueId("group");
    std::unordered_map<std::string, std::string> duplicateGroups;
    size_t edited = 0;
    for (auto& t : tracks_) {
        std::vector<Clip> result;
        for (auto c : t.clips) {
            const bool selected = ids.count(c.id) != 0;
            if ((operation == "ripple-delete" || operation == "silence" || operation == "delete-range") && ((ids.empty() && operation != "delete-range") || selected)) {
                const int64_t ce = c.start + c.length;
                if (ce <= begin) { result.push_back(c); continue; }
                if (c.locked) { error = "a locked clip intersects the edit"; return false; }
                if (operation == "silence") {
                    if (c.start >= begin) c.start += amount;
                    else if (ce > begin) {
                        Clip right = c; right.id = uniqueId("clip"); right.start = begin + amount;
                        if (!right.group.empty()) right.group += "-after-" + std::to_string(begin);
                        right.length = ce - begin; right.offset += c.reversed ? 0 : begin - c.start;
                        if (c.reversed) c.offset += right.length;
                        c.length = begin - c.start; c.fadeOut = 0; right.fadeIn = 0;
                        result.push_back(right);
                    }
                    result.push_back(c); ++edited; continue;
                }
                if (c.start >= end) { if (operation == "delete-range") { result.push_back(c); continue; } c.start -= end - begin; result.push_back(c); ++edited; continue; }
                if (c.start < begin) {
                    Clip left = c; left.length = begin - c.start; left.fadeOut = 0;
                    if (c.reversed) left.offset += c.length - left.length;
                    result.push_back(left);
                }
                if (ce > end) {
                    Clip right = c; right.id = uniqueId("clip"); right.start = operation == "delete-range" ? end : begin; right.length = ce - end; right.fadeIn = 0;
                    if (!right.group.empty()) right.group += "-after-" + std::to_string(end);
                    if (!c.reversed) right.offset += end - c.start;
                    result.push_back(right);
                }
                ++edited; continue;
            }
            if (!selected) { result.push_back(c); continue; }
            if (operation == "reverse" || operation == "normalize" || operation == "crop" || operation == "zero-cross" || operation == "crossfade") c.link.clear();
            ++edited;
            if (operation == "delete") continue;
            if (operation == "crop") {
                const auto b = std::max(begin, c.start), e = std::min(end, c.start + c.length);
                if (b >= e) continue;
                c.offset += c.reversed ? c.start + c.length - e : b - c.start;
                c.fadeIn = std::max<int64_t>(0, c.fadeIn - (b - c.start)); c.fadeOut = std::max<int64_t>(0, c.fadeOut - (c.start + c.length - e));
                c.start = b; c.length = e - b; c.fadeIn = std::min(c.fadeIn, c.length); c.fadeOut = std::min(c.fadeOut, c.length);
            } else if (operation == "group") c.group = group;
            else if (operation == "ungroup") c.group.clear();
            else if (operation == "reverse") c.reversed = !c.reversed;
            else if (operation == "unlink") c.link.clear();
            else if (operation == "normalize") {
                recorder_wave::Reader reader(clipPath(t, c)); float peak = 0;
                if (!reader || reader.format.rate != projectSampleRate_) { error = "restore source audio at the project sample rate first"; return false; }
                for (int64_t i = 0; i < c.length; ++i) { float l = 0, r = 0; if (!reader.at(c.offset + i, l, r)) break; peak = std::max(peak, std::max(std::abs(l), std::abs(r))); }
                if (peak > 0) c.gain = std::min(1000000.f, .95f / peak);
            } else if (operation == "zero-cross") {
                recorder_wave::Reader reader(clipPath(t, c));
                if (!reader || reader.format.rate != projectSampleRate_) { error = "restore source audio at the project sample rate first"; return false; }
                auto nearest = [&](int64_t wanted) {
                    int64_t best = std::max<int64_t>(0, std::min(reader.frames - 1, wanted)); float l0 = 0, r0 = 0;
                    reader.at(best, l0, r0); float score = std::abs(l0) + std::abs(r0);
                    for (int64_t i = std::max<int64_t>(0, wanted - 128); i < std::min(reader.frames, wanted + 129); ++i) {
                        float l = 0, r = 0; if (reader.at(i, l, r) && std::abs(l) + std::abs(r) < score) { score = std::abs(l) + std::abs(r); best = i; }
                    }
                    return best;
                };
                const auto b = nearest(c.offset), e = nearest(c.offset + c.length - 1) + 1;
                if (e > b) { c.start = std::max<int64_t>(0, c.start + (c.reversed ? c.offset + c.length - e : b - c.offset)); c.offset = b; c.length = e - b; }
            } else if (operation == "duplicate" || operation == "link") {
                result.push_back(c); Clip copy = c; copy.id = uniqueId("clip"); copy.start += payload["delta"].asInt64(c.length);
                if (!c.group.empty()) {
                    if (!duplicateGroups.count(c.group)) duplicateGroups[c.group] = uniqueId("group");
                    copy.group = duplicateGroups[c.group];
                }
                copy.link = operation == "link" ? (c.link.empty() ? c.id : c.link) : "";
                c = copy;
            } else if (operation != "crossfade") { error = "unknown selection edit"; return false; }
            result.push_back(std::move(c));
        }
        t.clips = std::move(result);
        if (operation == "crossfade") {
            std::sort(t.clips.begin(), t.clips.end(), [](const Clip& a, const Clip& b) { return a.start < b.start; });
            for (size_t i = 1; i < t.clips.size(); ++i) {
                auto& a = t.clips[i - 1]; auto& b = t.clips[i];
                const auto overlap = a.start + a.length - b.start;
                if (overlap > 0 && (ids.count(a.id) || ids.count(b.id))) {
                    if (a.locked || b.locked) { error = "unlock overlapping clips before crossfading"; return false; }
                    a.fadeOut = std::min(overlap, a.length); b.fadeIn = std::min(overlap, b.length); a.fadeCurve = b.fadeCurve = "equal-power";
                }
            }
        }
    }
    if (!edited && operation != "silence" && !(operation == "ripple-delete" && ids.empty())) { error = "select one or more clips"; return false; }
    size_t total = 0;
    for (auto& t : tracks_) for (auto& c : t.clips) {
        c.fadeIn = std::min(c.fadeIn, c.length); c.fadeOut = std::min(c.fadeOut, c.length);
        if (++total > 2048 || c.start < 0 || c.start + c.length > int64_t(projectSampleRate_) * 86400) { error = "the edit exceeds project limits"; return false; }
    }
    synchronizeLinksUnlocked(); rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}

bool MultitrackRecorder::projectCommand(const std::string& operation, const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_.empty()) { error = "open a project first"; return false; }
    const auto project = fs::weakly_canonical(fs::path(root_) / projectId_);
    const auto snapshots = project / "snapshots";
    if (operation == "render-loop") {
        if (playing()) { error = "stop playback before rendering a phrase"; return false; }
        const int64_t begin = payload["start"].asInt64(loopStart_.load()), end = payload["end"].asInt64(loopEnd_.load());
        if (end <= begin || end - begin > int64_t(projectSampleRate_) * 600 || tracks_.size() >= 16) { error = "choose a phrase under ten minutes and leave a free track"; return false; }
        Track t; t.id = uniqueId("track"); t.name = payload["name"].asString("Rendered phrase"); t.muted = true;
        const auto directory = project / "tracks" / t.id / "takes"; makeDirectories(directory.string());
        Clip c; c.id = uniqueId("clip"); c.file = uniqueId("render") + ".wav"; c.sourceTrack = t.id; c.start = begin; c.length = end - begin; c.name = t.name;
        recorder_wave::Format format; format.rate = projectSampleRate_; format.bits = 32; format.floating = true;
        std::ofstream out(directory / c.file, std::ios::binary); if (!out) { error = "cannot create rendered phrase"; return false; }
        recorder_wave::header(out, format, c.length); std::array<float, 2048> left{}, right{}; RecorderMixState renderMixer;
        for (int64_t at = begin; at < end; at += left.size()) {
            left.fill(0); right.fill(0); const auto count = unsigned(std::min<int64_t>(left.size(), end - at));
            mixTracks(tracks_, projectId_, at, count, left.data(), right.data(), false, projectSettings_["equalPowerFades"].asBool(), false, projectSampleRate_, &projectSettings_, &renderMixer);
            for (unsigned f = 0; f < count; ++f) recorder_wave::frame(out, left[f], right[f], format);
        }
        out.flush(); if (!out) { error = "phrase render failed"; return false; }
        out.close(); t.clips.push_back(c); tracks_.push_back(t); rebuildWaveformsUnlocked(); return true;
    } else if (operation == "snapshot") {
        if (!makeDirectories(snapshots.string())) { error = "cannot create snapshot directory"; return false; }
        const auto name = sanitizeFileName(payload["name"].asString("Snapshot"));
        const auto target = snapshots / (name + ".json");
        if (fs::exists(target) && !payload["confirmed"].asBool()) { error = "choose a new snapshot name or confirm replacement"; return false; }
        const Json snapshot = Json::object({{"format", "pimfx-recorder-snapshot"}, {"sampleRate", projectSampleRate_}, {"settings", projectSettings_}, {"tracks", serializeTracks(tracks_)}});
        if (!writeFileAtomic(target.string(), snapshot.dump(2), true)) { error = "snapshot save failed"; return false; }
    } else if (operation == "restore") {
        const auto name = payload["name"].asString();
        if (name != sanitizeFileName(name)) { error = "invalid snapshot name"; return false; }
        std::string contents; if (!readFile((snapshots / (name + ".json")).string(), contents)) { error = "snapshot not found"; return false; }
        std::string parseError; const Json snapshot = Json::parse(contents, &parseError);
        std::vector<Track> restored;
        if (!parseError.empty() || snapshot["format"].asString() != "pimfx-recorder-snapshot" || snapshot["sampleRate"].asDouble(-1) != projectSampleRate_ || !parseTracks(snapshot["tracks"], restored, error)) { error = "snapshot is invalid or uses a different sample rate"; return false; }
        tracks_ = std::move(restored); projectSettings_ = snapshot["settings"]; publishSettingsUnlocked(); rebuildWaveformsUnlocked(); requestPlaybackReset(0);
    } else if (operation == "relink") {
        Track* owner = nullptr; Clip* clip = findClipUnlocked(payload["id"].asString(), &owner);
        const auto sourceTrack = payload["sourceTrack"].asString(), file = payload["file"].asString();
        if (!clip || sourceTrack != sanitizeFileName(sourceTrack) || file != sanitizeFileName(file)) { error = "choose a clip and valid project source"; return false; }
        const auto candidate = fs::weakly_canonical(project / "tracks" / sourceTrack / "takes" / file);
        if (candidate.parent_path().parent_path().parent_path() != project / "tracks") { error = "source must be inside this project"; return false; }
        recorder_wave::Reader reader(candidate.string());
        if (!reader || reader.format.rate != projectSampleRate_ || reader.frames < clip->offset + clip->length) { error = "replacement source has the wrong format, rate, or length"; return false; }
        const std::string oldTrack = clip->sourceTrack.empty() ? owner->id : clip->sourceTrack, oldFile = clip->file;
        for (auto& t : tracks_) for (auto& c : t.clips) if (c.id == clip->id || (payload["allCopies"].asBool(true) && c.file == oldFile && (c.sourceTrack.empty() ? t.id : c.sourceTrack) == oldTrack)) { c.sourceTrack = sourceTrack; c.file = file; }
        rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load());
    } else if (operation != "scan" && operation != "cleanup") { error = "unknown project operation"; return false; }
    std::set<std::string> used;
    auto retain = [&](const std::vector<Track>& source) { for (const auto& t : source) for (const auto& c : t.clips) used.insert(fs::weakly_canonical(fs::path(clipPath(t, c))).string()); };
    retain(tracks_); for (const auto& node : history_) if (node.state) retain(node.state->tracks);
    for (const auto& lease : exportLeases_) used.insert(lease.first);
    Json names = Json::array(); std::error_code ec;
    if (fs::exists(snapshots, ec)) for (const auto& entry : fs::directory_iterator(snapshots, ec)) {
        if (entry.path().extension() != ".json" || fs::is_symlink(entry.symlink_status(ec))) continue;
        names.push(entry.path().stem().string()); std::string contents, parseError;
        if (!readFile(entry.path().string(), contents)) { error = "cannot inspect snapshot; cleanup cancelled"; return false; }
        const Json snapshot = Json::parse(contents, &parseError); std::vector<Track> source;
        if (!parseError.empty() || !parseTracks(snapshot["tracks"], source, error)) { error = "cannot inspect snapshot; cleanup cancelled"; return false; }
        retain(source);
    }
    // Recovery journals own failed/incomplete takes; never clean while recovery is pending.
    const bool pendingRecovery = fs::exists(project / "recovery.json") || fs::exists(project / "recovered.json");
    Json media = Json::array(), unused = Json::array(); uint64_t reclaimable = 0;
    if (fs::exists(project / "tracks", ec)) for (const auto& dir : fs::directory_iterator(project / "tracks", ec)) {
        if (!dir.is_directory(ec) || fs::is_symlink(dir.symlink_status(ec))) continue;
        const auto takes = fs::weakly_canonical(dir.path() / "takes");
        if (takes.parent_path().parent_path() != project / "tracks" || !fs::is_directory(takes, ec)) continue;
        for (const auto& entry : fs::directory_iterator(takes, ec)) {
            if (!entry.is_regular_file(ec) || fs::is_symlink(entry.symlink_status(ec)) || entry.path().extension() != ".wav") continue;
            const auto path = fs::weakly_canonical(entry.path());
            if (path.parent_path() != takes) continue;
            const Json item = Json::object({{"sourceTrack", dir.path().filename().string()}, {"file", path.filename().string()}});
            media.push(item);
            if (!used.count(path.string()) && !pendingRecovery) {
                unused.push(item); reclaimable += entry.file_size(ec);
                if (operation == "cleanup") {
                    if (!payload["confirmed"].asBool()) { error = "confirm unused media cleanup"; return false; }
                    fs::remove(path, ec); if (ec) { error = "could not remove unused source"; return false; }
                }
            }
        }
    }
    projectTools_ = Json::object({{"snapshots", names}, {"media", media}, {"unused", unused}, {"reclaimableBytes", int64_t(reclaimable)}, {"recoveryPending", pendingRecovery}});
    return true;
}

bool MultitrackRecorder::importWave(const std::string& path, const std::string& name, std::string& error, const Json& options) {
    std::lock_guard<std::mutex> transaction(commandMutex_); std::unique_lock<std::mutex> lock(stateMutex_);
    if (automationPassActive_.load() || recording() || playing() || finalizing_.load() || projectId_.empty() || tracks_.size() >= 16) { error = "stop playback/recording, open a project, and leave a free track"; return false; }
    if (options.has("projectId") && options["projectId"].asString() != projectId_) { error = "the project changed before import"; return false; }
    if (options.has("revision") && (!options["revision"].isNumber() || options["revision"].asDouble(-1) != double(revision_))) { error = "the project changed; retry import"; return false; }
    std::string decodedPath;
    [[maybe_unused]] const auto decodeCleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!decodedPath.empty()) removeFile(decodedPath); });
    recorder_wave::Reader reader(path);
#ifdef PIMFX_HAVE_SNDFILE
    if (!reader && options["resample"].asBool()) {
        if (options["placement"].asString() == "timestamp") { error = "timestamp placement requires a supported Broadcast WAV"; return false; }
        immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
        [[maybe_unused]] const auto decoding = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
        decodedPath = (fs::path(root_) / (".decode-" + uniqueId("audio") + ".wav")).string();
        lock.unlock();
        SF_INFO info{}; std::shared_ptr<SNDFILE> decoder(sf_open(path.c_str(), SFM_READ, &info), [](SNDFILE* file) { if (file) sf_close(file); });
        if (!decoder || info.channels < 1 || info.channels > 2 || info.samplerate < 1 || info.samplerate > 768000 || info.frames <= 0 || info.frames > int64_t(info.samplerate) * 7200) { error = "choose a supported mono/stereo audio file of at most two hours"; return false; }
        recorder_wave::Format decoded; decoded.rate = unsigned(info.samplerate); decoded.channels = unsigned(info.channels); decoded.bits = 32; decoded.floating = true;
        if (uint64_t(info.frames) > decoded.limit()) { error = "decoded audio exceeds the WAV size limit"; return false; }
        std::error_code spaceError; const auto space = fs::space(root_, spaceError);
        if (!spaceError && space.available < uint64_t(info.frames) * decoded.stride() + 64u * 1024 * 1024) { error = "leave more free space for decoded audio"; return false; }
        std::ofstream output(decodedPath, std::ios::binary); if (!output) { error = "cannot create decoded audio"; return false; } recorder_wave::header(output, decoded, info.frames);
        std::array<float, 8192> samples{}; int64_t processed = 0;
        while (processed < info.frames) {
            if (immediateStop_.load()) { error = "audio decode cancelled"; return false; }
            const auto count = sf_readf_float(decoder.get(), samples.data(), std::min<sf_count_t>(samples.size() / info.channels, info.frames - processed));
            if (count <= 0) { error = "audio decoding stopped before the end of the file"; return false; }
            for (sf_count_t frame = 0; frame < count; ++frame) { const auto a = samples[size_t(frame) * info.channels], b = info.channels == 2 ? samples[size_t(frame) * 2 + 1] : a; recorder_wave::frame(output, a, b, decoded); }
            if (!output) { error = "decoded audio write failed"; return false; }
            processed += count; renderProgress_.store(unsigned(1000.0 * processed / info.frames));
        }
        output.flush(); if (!output) { error = "cannot finish decoded audio"; return false; } output.close();
        reader = recorder_wave::Reader(decodedPath); lock.lock();
    }
#endif
    if (!reader || reader.frames <= 0 || reader.format.rate > 768000) { error = "choose a supported mono/stereo WAV, or install decoder support for other audio formats"; return false; }
    if (!options["resample"].asBool() && reader.format.rate != projectSampleRate_) { error = "the loop must match the project sample rate"; return false; }
    if (reader.frames > int64_t(reader.format.rate) * 7200) { error = "import files of at most two hours"; return false; }
    if (!historyRoomUnlocked(error)) return false;
    const double ratio = double(reader.format.rate) / projectSampleRate_;
    const auto frames = int64_t(std::llround(reader.frames / ratio));
    const auto placement = options["placement"].asString("start");
    if (placement != "start" && placement != "playhead" && placement != "timestamp") { error = "choose start, playhead or timestamp placement"; return false; }
    if (options.has("position") && (!options["position"].isNumber() || !std::isfinite(options["position"].asDouble()) || options["position"].asDouble() < 0 || options["position"].asDouble() > double(projectSampleRate_) * 86400)) { error = "invalid import position"; return false; }
    int64_t position = options["position"].asInt64();
    if (options["placement"].asString() == "playhead") position = playbackPositionFrame_.load();
    else if (options["placement"].asString() == "timestamp") {
        if (reader.timestamp < 0 || reader.timestamp > int64_t(reader.format.rate) * 86400) { error = "this WAV has no usable Broadcast WAV time reference within 24 hours"; return false; }
        position = int64_t(std::llround(reader.timestamp / ratio));
    }
    if (position < 0 || frames <= 0 || position > int64_t(projectSampleRate_) * 86400 - frames) { error = "import exceeds the project timeline"; return false; }
    auto format = reader.format; format.rate = projectSampleRate_;
    if (uint64_t(frames) > format.limit()) { error = "import exceeds the WAV size limit"; return false; }
    immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    const auto before = captureEditUnlocked(options["resample"].asBool() ? "Import audio: " + name.substr(0, 64) : "Import loop");
    const auto oldHistory = history_; const auto oldHead = historyHead_; const auto oldRevision = revision_;
    Track t; t.id = uniqueId("track"); t.name = name.substr(0, 128);
    Clip c; c.id = uniqueId("clip"); c.file = uniqueId("import") + ".wav"; c.sourceTrack = t.id; c.name = t.name; c.length = frames; c.start = position;
    t.options.set("importRate", reader.format.rate); t.options.set("importName", name.substr(0, 256));
    const auto directory = fs::path(root_) / projectId_ / "tracks" / t.id / "takes";
    if (!makeDirectories(directory.string())) { error = "cannot create import directory"; return false; }
    const auto destination = directory / c.file;
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!retained) { std::error_code ignored; fs::remove(destination, ignored); } });
    std::ofstream out(destination, std::ios::binary);
    if (!out) { error = "cannot write imported audio"; return false; }
    recorder_wave::header(out, format, frames);
    lock.unlock();
    const double cutoff = std::min(1.0, 1.0 / ratio) * .95, pi = 3.14159265358979323846;
    for (int64_t f = 0; f < frames; ++f) {
        if ((f % 1024) == 0) { if (immediateStop_.load()) { error = "audio import cancelled"; return false; } renderProgress_.store(float(1000.0 * f / frames)); }
        double l = 0, r = 0;
        if (reader.format.rate == format.rate) { float a = 0, b = 0; if (!reader.at(f, a, b)) { error = "source read failed"; return false; } l = a; r = b; }
        else {
            const double at = f * ratio; const auto center = int64_t(std::floor(at)); double weights = 0;
            for (int tap = -31; tap <= 32; ++tap) {
                const auto index = center + tap; if (index < 0 || index >= reader.frames) continue;
                const double x = at - index, v = pi * x * cutoff;
                const double weight = cutoff * (std::abs(v) < 1e-12 ? 1 : std::sin(v) / v) * (.5 + .5 * std::cos(pi * x / 32));
                float a = 0, b = 0; if (!reader.at(index, a, b)) { error = "source read failed"; return false; }
                l += weight * a; r += weight * b; weights += weight;
            }
            if (std::abs(weights) > 1e-12) { l /= weights; r /= weights; }
        }
        recorder_wave::frame(out, float(l), float(r), format);
        if (!out) { error = "import write failed; check free space"; return false; }
    }
    out.flush(); if (!out) { error = "import write failed"; return false; } out.close();
    if (!recorder_wave::patch(destination.string(), format, frames)) { error = "cannot finalize imported audio"; return false; }
    lock.lock();
    t.clips.push_back(c); tracks_.push_back(t); rebuildWaveformsUnlocked(); pushUndoUnlocked(before);
    if (!saveProjectUnlocked()) { restoreEditUnlocked(before); history_ = oldHistory; historyHead_ = oldHead; revision_ = oldRevision; error = lastError_; return false; }
    retained = true; renderProgress_.store(1000); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}

bool MultitrackRecorder::exportClip(const std::string& id, const std::string& path, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (recording() || playing() || finalizing_.load()) { error = "stop playback and recording first"; return false; }
    Track* owner = nullptr; const Clip* selected = findClipUnlocked(id, &owner);
    if (!selected || selected->length > int64_t(projectSampleRate_) * 120) { error = "select a clip of at most 120 seconds"; return false; }
    recorder_wave::Reader source(clipPath(*owner, *selected));
    if (!source || source.format.rate != projectSampleRate_ || selected->offset + selected->length > source.frames) { error = "restore the selected clip's source audio at the project sample rate first"; return false; }
    Track t = *owner; Clip c = *selected; c.start = 0; c.muted = false; t.clips = {c}; t.muted = t.solo = false; t.options.set("loopEnabled", false);
    recorder_wave::Format format; format.rate = projectSampleRate_;
    std::ofstream out(path, std::ios::binary); if (!out) { error = "cannot create saved loop"; return false; }
    recorder_wave::header(out, format, c.length); std::array<float, 2048> left{}, right{}; RecorderMixState renderMixer;
    for (int64_t at = 0; at < c.length; at += left.size()) {
        left.fill(0); right.fill(0); const auto count = unsigned(std::min<int64_t>(left.size(), c.length - at));
        mixTracks({t}, projectId_, at, count, left.data(), right.data(), false, projectSettings_["equalPowerFades"].asBool(), false, projectSampleRate_, &projectSettings_, &renderMixer);
        for (unsigned f = 0; f < count; ++f) recorder_wave::frame(out, left[f], right[f], format);
    }
    out.flush(); if (!out) { error = "saved loop write failed"; return false; } return true;
}

bool MultitrackRecorder::liveLayerCommand(bool redo, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!recording() || recordLoopFrames_ <= 0 || activeFiles_.empty()) { error = "loop recording is not active"; return false; }
    const unsigned passes = static_cast<unsigned>(std::min<uint64_t>(128, activeFiles_.front().frames / recordLoopFrames_));
    if (redo) {
        if (layerRedo_.empty()) { error = "no layer to redo"; return false; }
        hiddenLayers_[layerRedo_.back()] = false; layerRedo_.pop_back();
    } else {
        unsigned pass = passes; while (pass > 0 && hiddenLayers_[pass - 1]) --pass;
        if (pass == 0) { error = "no completed layer to undo"; return false; }
        hiddenLayers_[pass - 1] = true; layerRedo_.push_back(pass - 1);
    }
    return true;
}
} // namespace pimfx
