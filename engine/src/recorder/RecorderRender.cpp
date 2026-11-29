#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <memory>

namespace pimfx {
bool MultitrackRecorder::renderTrackUnlocked(const std::string& id, const OfflineProcessor& processor,
    const std::string& label, bool freeze, double tail, std::string& error, unsigned leading) {
    Track* source = findTrackUnlocked(id);
    if (!source || source->clips.empty()) { error = "choose a track with audio"; return false; }
    for (const auto& lane : projectSettings_["automation"].items()) if (lane["strip"].asString() == id && lane["mode"].asString("read") != "off" && !lane["bypass"].asBool() && lane["points"].size()) {
        error = "bypass this track's automation before freezing or reamping"; return false;
    }

    if (recording() || playing() || finalizing_.load()) { error = "stop recording and playback before rendering"; return false; }
    rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    if (tracks_.size() >= 16) { error = "leave a free track for the rendered audio"; return false; }
    size_t clips = 0; for (const auto& t : tracks_) clips += t.clips.size();
    if (clips >= 2048) { error = "leave a free clip slot for the rendered audio"; return false; }
    if (!source->options["freezeTarget"].asString().empty() || !source->options["freezeSource"].asString().empty()) { error = "unfreeze this track first"; return false; }
    if (source->options["loopEnabled"].asBool()) { error = "disable the track loop before rendering"; return false; }
    int64_t begin = int64_t(projectSampleRate_) * 86400, end = 0;
    for (const auto& c : source->clips) {
        begin = std::min(begin, c.start); end = std::max(end, c.start + c.length);
        recorder_wave::Reader reader(clipPath(*source, c));
        if (!reader || reader.format.rate != projectSampleRate_ || c.offset + c.length > reader.frames) { error = "restore missing source audio before rendering"; return false; }
    }
    if (!std::isfinite(tail) || tail < 0 || tail > 10) { error = "render tails must be between zero and ten seconds"; return false; }
    end += static_cast<int64_t>(std::llround(tail * projectSampleRate_));
    if (end > int64_t(projectSampleRate_) * 86400 || end - begin > int64_t(projectSampleRate_) * 1800) { error = "render a track shorter than thirty minutes within the timeline"; return false; }
    Track rendered; rendered.id = uniqueId(freeze ? "frozen" : "reamp"); rendered.name = source->name + " · " + label;
    rendered.level = source->level; rendered.pan = source->pan; rendered.source = Source::Processed;
    rendered.muted = !freeze; rendered.solo = freeze && source->solo;
    rendered.options.set("output", source->options["output"].asString("master")); rendered.options.set("sends", source->options["sends"]);
    rendered.options.set("renderSource", id); rendered.options.set("renderLabel", label);
    Track input = *source; input.level = 1; input.pan = 0; input.muted = input.solo = false;
    input.options.set("output", "master"); input.options.set("sends", Json::array());
    if (processor) input.options.set("inserts", Json::array());
    Json settings = Json::object({{"equalPowerFades", projectSettings_["equalPowerFades"]}});
    Clip clip; clip.id = uniqueId("render"); clip.file = uniqueId("audio") + ".wav"; clip.sourceTrack = rendered.id;
    clip.start = begin; clip.length = end - begin; clip.name = rendered.name; clip.locked = freeze;
    const auto directory = std::filesystem::path(root_) / projectId_ / "tracks" / rendered.id / "takes";
    if (!makeDirectories(directory.string())) { error = "cannot create render directory"; return false; }
    const auto path = (directory / clip.file).string();
    recorder_wave::Format format; format.rate = projectSampleRate_; format.bits = 32; format.floating = true;
    if (static_cast<uint64_t>(clip.length) > format.limit()) { error = "render exceeds the WAV limit"; return false; }
    std::ofstream out(path, std::ios::binary); if (!out) { error = "cannot create render audio"; return false; }
    recorder_wave::header(out, format, clip.length); RecorderMixState context;
    std::array<float, 2048> l{}, r{};
    const unsigned chunk = processor ? std::min<unsigned>(l.size(), std::max(1u, maxFrames_)) : unsigned(l.size());
    for (int64_t at = begin; at < end + leading; at += chunk) {
        if (immediateStop_.load()) { out.close(); removeFile(path); error = "render cancelled by Stop"; return false; }
        const unsigned count = static_cast<unsigned>(std::min<int64_t>(chunk, end + leading - at)); l.fill(0); r.fill(0);
        mixTracks({input}, projectId_, at, count, l.data(), r.data(), false, settings["equalPowerFades"].asBool(), false, projectSampleRate_, &settings, &context);
        if (processor) {
            try { processor(l.data(), r.data(), count, at); }
            catch (...) { out.close(); removeFile(path); error = "the reamp processor failed"; return false; }
        }
        const unsigned skip = static_cast<unsigned>(std::min<int64_t>(count, std::max<int64_t>(0, begin + leading - at)));
        for (unsigned f = skip; f < count; ++f) recorder_wave::frame(out, l[f], r[f], format);
        renderProgress_.store(static_cast<unsigned>((at - begin + count) * 950 / (end + leading - begin)));
        if (!out) { out.close(); removeFile(path); error = "render write failed"; return false; }
    }
    out.flush(); const bool written = bool(out); out.close();
    if (!written || !recorder_wave::patch(path, format, clip.length)) { removeFile(path); error = "render finalization failed"; return false; }
    rendered.clips.push_back(clip);
    if (freeze) {
        Json locks = Json::array(); for (auto& c : source->clips) { locks.push(Json::object({{"id", c.id}, {"locked", c.locked}})); c.locked = true; }
        source->options.set("freezeState", Json::object({{"muted", source->muted}, {"solo", source->solo}, {"armed", source->armed}, {"locks", locks}}));
        source->options.set("freezeTarget", rendered.id); rendered.options.set("freezeSource", source->id);
        source->muted = true; source->solo = false; source->armed = false;
    }
    tracks_.push_back(std::move(rendered)); rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); renderProgress_.store(1000); return true;
}

bool MultitrackRecorder::reampTrack(const Json& payload, const OfflineProcessor& processor, const std::string& preset, std::string& error) {
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    std::lock_guard<std::mutex> transaction(commandMutex_); std::lock_guard<std::mutex> lock(stateMutex_);
    if (automationPassActive_.load() || recording() || playing() || finalizing_.load() || calibrationMonitorHold_.load()) { error = "stop the recorder and finish calibration before reamping"; return false; }
    if (payload["projectId"].asString() != projectId_ || (!payload["revision"].isNumber() || payload["revision"].asDouble(-1) != double(revision_))) { error = "the project changed; refresh and retry reamping"; return false; }
    Track* source = findTrackUnlocked(payload["id"].asString());
    if (!source || source->source != Source::Raw) { error = "internal reamping requires a raw-input track"; return false; }
    if (!historyRoomUnlocked(error)) return false;
    const auto before = captureEditUnlocked("Reamp track"); const auto oldHistory = history_; const auto oldHead = historyHead_; const auto revision = revision_;
    const auto latency = payload["latencyMs"].asDouble();
    if (!std::isfinite(latency) || latency < 0 || latency > 2000) { error = "reamp latency must be between zero and 2000 ms"; return false; }
    if (immediateStop_.load()) { error = "reamp cancelled by Stop"; return false; }
    if (!renderTrackUnlocked(source->id, processor, preset, false, payload["tail"].asDouble(2), error, static_cast<unsigned>(std::llround(latency * projectSampleRate_ / 1000)))) { restoreEditUnlocked(before); return false; }
    tracks_.back().options.set("reampPreset", payload["preset"]);
    pushUndoUnlocked(before);
    if (!saveProjectUnlocked()) { restoreEditUnlocked(before); history_ = oldHistory; historyHead_ = oldHead; revision_ = revision; error = lastError_; return false; }
    return true;
}
} // namespace pimfx
