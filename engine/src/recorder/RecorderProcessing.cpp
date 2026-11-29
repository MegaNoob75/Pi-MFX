#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <memory>
#include <set>
#include <type_traits>
#ifdef PIMFX_HAVE_SOUNDTOUCH
#include <SoundTouch.h>
#endif

namespace pimfx {
void MultitrackRecorder::discardAudioPreviewUnlocked(bool removeFiles) {
    for (const auto& item : audioPreviewItems_) {
        const auto key = std::filesystem::weakly_canonical(item.path).string(); const auto found = exportLeases_.find(key);
        if (found != exportLeases_.end() && --found->second == 0) exportLeases_.erase(found);
        if (removeFiles && !exportLeases_.count(key)) removeFile(item.path);
    }
    audioPreviewItems_.clear(); audioPreview_ = Json::object();
}

bool MultitrackRecorder::renderAudioPreview(const Json& payload, std::string& error) {
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (recording() || playing() || finalizing_.load() || exporting_.load()) { error = "stop playback/recording and finish export before processing"; return false; }
    Track* owner = nullptr; const auto* selected = findClipUnlocked(payload["id"].asString(), &owner);
    if (!selected || !owner) { error = "select a clip to process"; return false; }
    const auto chosen = *selected; const auto rate = projectSampleRate_; const auto project = projectId_; const auto revision = revision_;
    const auto operation = payload["operation"].asString();
    if (operation != "warp" && operation != "quantize" && operation != "stretch" && operation != "pitch" && operation != "dc" && operation != "noise" && operation != "click") { error = "choose a supported audio process"; return false; }
    const bool timing = operation == "warp" || operation == "quantize";
    const bool pitchProcessing = timing || operation == "stretch" || operation == "pitch";
    double ratio = operation == "stretch" ? payload["ratio"].asDouble(1) : 1;
    const double semitones = payload["semitones"].asDouble(), thresholdDb = payload["threshold"].asDouble(-50);
    if (operation == "stretch" && payload.has("bars")) {
        const double bars = payload["bars"].asDouble();
        if (!std::isfinite(bars) || bars < 1 || bars > 64 || bars != std::floor(bars)) { error = "fit between one and 64 bars"; return false; }
        ratio = (bars * rate * 60 / projectSettings_["bpm"].asDouble(120) * 4 / projectSettings_["beatUnit"].asInt(4) * projectSettings_["beatsPerBar"].asInt(4)) / chosen.length;
    }
    if (!std::isfinite(ratio) || ratio < .5 || ratio > 2 || !std::isfinite(semitones) || semitones < -12 || semitones > 12 || !std::isfinite(thresholdDb) || thresholdDb < -96 || thresholdDb > -6) { error = "use stretch 0.5–2x, pitch ±12 semitones and a threshold between -96 and -6 dBFS"; return false; }
    if (pitchProcessing) {
#ifndef PIMFX_HAVE_SOUNDTOUCH
        error = "pitch/stretch processing needs SoundTouch in the Pi build"; return false;
#else
        if (rate < 8000 || rate > 48000) { error = "pitch/stretch processing currently supports project rates from 8 to 48 kHz"; return false; }
#endif
    }
    Json markers = Json::array();
    if (timing) {
        markers.push(Json::object({{"source", 0}, {"target", 0}}));
        if (operation == "quantize") {
            const auto analysis = projectTools_["analysis"];
            const double subdivision = payload["subdivision"].asDouble(1), strength = payload["strength"].asDouble(1);
            if (analysis["id"].asString() != chosen.id || analysis["revision"].asDouble(-1) != double(revision_)) { error = "analyze this clip before quantizing"; return false; }
            if (!std::isfinite(subdivision) || (subdivision != 1 && subdivision != 2 && subdivision != 4) || !std::isfinite(strength) || strength < 0 || strength > 1) { error = "choose beat, half-beat or quarter-beat quantization and strength 0–100%"; return false; }
            const double grid = rate * 60. / projectSettings_["bpm"].asDouble(120) * 4 / projectSettings_["beatUnit"].asInt(4) / subdivision;
            int64_t previousSource = 0, previousTarget = 0;
            for (const auto& onset : analysis["transients"].items()) {
                const auto source = onset.asInt64() - chosen.start;
                const auto target = source + int64_t(std::llround((std::round(onset.asDouble() / grid) * grid - onset.asDouble()) * strength));
                const auto ds = source - previousSource, dt = target - previousTarget;
                if (ds < int64_t(rate) / 5 || dt < int64_t(rate) / 5 || dt < ds * .5 || dt > ds * 2. || chosen.length - source < int64_t(rate) / 5 || chosen.length - target < int64_t(rate) / 5 || markers.size() >= 63) continue;
                const double tailRatio = double(chosen.length - target) / (chosen.length - source);
                if (tailRatio < .5 || tailRatio > 2) continue;
                markers.push(Json::object({{"source", source}, {"target", target}})); previousSource = source; previousTarget = target;
            }
            if (markers.size() == 1) { error = "no onsets can move safely at this grid; use manual timing markers"; return false; }
        } else {
            if (!payload["markers"].isArray() || payload["markers"].size() > 62) { error = "use up to 62 interior stretch markers"; return false; }
            for (const auto& marker : payload["markers"].items()) markers.push(marker);
        }
        markers.push(Json::object({{"source", chosen.length}, {"target", chosen.length}}));
        int64_t source = 0, target = 0;
        for (size_t i = 1; i < markers.size(); ++i) {
            const auto marker = markers.at(i); const double a = marker["source"].asDouble(-1), b = marker["target"].asDouble(-1);
            if (!marker["source"].isNumber() || !marker["target"].isNumber() || !std::isfinite(a) || !std::isfinite(b) || a != std::floor(a) || b != std::floor(b) || a <= source || b <= target || a > chosen.length || b > chosen.length || a - source < rate / 5 || b - target < rate / 5 || (b - target) / (a - source) < .5 || (b - target) / (a - source) > 2) { error = "ordered stretch markers need segments of at least 200 ms, within the clip, stretching 0.5–2x"; return false; }
            source = int64_t(a); target = int64_t(b);
        }
    }
    std::vector<AudioPreviewItem> jobs; uint64_t needed = 0;
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (c.id == chosen.id || (!chosen.group.empty() && c.group == chosen.group)) {
        if (c.locked || !t.options["freezeTarget"].asString().empty() || !t.options["freezeSource"].asString().empty()) { error = "unlock and unfreeze grouped clips first"; return false; }
        if (pitchProcessing && c.length < int64_t(rate) / 5) { error = "pitch/stretch needs clips of at least 200 ms"; return false; }
        if (jobs.size() >= 32 || c.length > int64_t(rate) * 600) { error = "process at most 32 grouped clips of up to ten minutes"; return false; }
        if (timing && (c.start != chosen.start || c.length != chosen.length)) { error = "timing correction needs grouped clips with identical start and length"; return false; }
        auto processed = c; processed.length = std::max<int64_t>(1, std::llround(c.length * ratio));
        processed.start = chosen.start + std::llround((c.start - chosen.start) * ratio);
        if (processed.start < 0 || processed.start > int64_t(rate) * 86400 - processed.length) { error = "processed group exceeds the timeline"; return false; }
        processed.offset = 0; processed.sourceTrack = t.id; processed.reversed = false; processed.link.clear(); processed.sourceFrames = processed.length;
        processed.fadeIn = std::min(processed.length, int64_t(std::llround(c.fadeIn * ratio))); processed.fadeOut = std::min(processed.length, int64_t(std::llround(c.fadeOut * ratio)));
        processed.file = uniqueId("processed") + ".wav";
        const auto directory = std::filesystem::path(root_) / project / "tracks" / t.id / "takes";
        if (!makeDirectories(directory.string())) { error = "cannot create processed audio directory"; return false; }
        jobs.push_back({t.id, (directory / processed.file).string(), c, processed}); needed += uint64_t(processed.length) * 8 + 44;
    }
    std::error_code ec; const auto space = std::filesystem::space(root_, ec);
    if (!ec && space.available < needed + 64u * 1024 * 1024) { error = "leave more free space for the processing preview"; return false; }
    discardAudioPreviewUnlocked(true); immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!retained) for (const auto& job : jobs) removeFile(job.path); });
    std::vector<std::string> inputs;
    for (const auto& job : jobs) { const auto* track = findTrackUnlocked(job.track); inputs.push_back(clipPath(*track, job.original)); }
    lock.unlock();
    try {
        for (size_t index = 0; index < jobs.size(); ++index) {
            const auto& job = jobs[index]; recorder_wave::Reader reader(inputs[index]);
            if (!reader || reader.format.rate != rate || job.original.offset + job.original.length > reader.frames) { error = "restore missing source audio first"; return false; }
            auto format = reader.format; format.bits = 32; format.floating = true;
            if (uint64_t(job.processed.length) > format.limit()) { error = "processed audio exceeds the WAV limit"; return false; }
            const auto input = [&](int64_t frame, float& l, float& r) {
                frame = std::max<int64_t>(0, std::min(job.original.length - 1, frame));
                return reader.at(job.original.offset + (job.original.reversed ? job.original.length - 1 - frame : frame), l, r);
            };
            double meanL = 0, meanR = 0;
            if (operation == "dc") {
                for (int64_t f = 0; f < job.original.length; ++f) {
                    if ((f % 1024) == 0 && immediateStop_.load()) { error = "processing cancelled"; return false; }
                    float l = 0, r = 0; if (!input(f, l, r)) { error = "source read failed"; return false; } meanL += l; meanR += r;
                } meanL /= job.original.length; meanR /= job.original.length;
            }
            std::ofstream out(job.path, std::ios::binary); if (!out) { error = "cannot create processing preview"; return false; } recorder_wave::header(out, format, job.processed.length);
            int64_t written = 0;
#ifdef PIMFX_HAVE_SOUNDTOUCH
            if (pitchProcessing) {
                const auto sections = timing ? markers : Json::array({Json::object({{"source", 0}, {"target", 0}}), Json::object({{"source", job.original.length}, {"target", job.processed.length}})});
                for (size_t segment = 1; segment < sections.size(); ++segment) {
                    const auto first = sections.at(segment - 1), last = sections.at(segment);
                    const auto sourceStart = first["source"].asInt64(), sourceEnd = last["source"].asInt64();
                    const auto targetStart = first["target"].asInt64(), targetEnd = last["target"].asInt64();
                    soundtouch::SoundTouch processor; processor.setSampleRate(rate); processor.setChannels(2); processor.setTempo(double(sourceEnd - sourceStart) / (targetEnd - targetStart)); processor.setPitchSemiTones(operation == "pitch" ? semitones : 0.);
                    std::array<soundtouch::SAMPLETYPE, 4096> source{}, output{};
                    const auto encode = [](float value) { if constexpr (std::is_integral<soundtouch::SAMPLETYPE>::value) return soundtouch::SAMPLETYPE(std::clamp(value, -1.f, 1.f) * 32767); else return soundtouch::SAMPLETYPE(value); };
                    const auto decode = [](soundtouch::SAMPLETYPE value) { if constexpr (std::is_integral<soundtouch::SAMPLETYPE>::value) return float(value) / 32768; else return float(value); };
                    const auto receive = [&]() { unsigned count = 0; while ((count = processor.receiveSamples(output.data(), unsigned(output.size() / 2))) > 0) {
                        for (unsigned f = 0; f < count && written < targetEnd; ++f, ++written) {
                            double gain = 1;
                            if (timing) { const auto fade = std::max<int64_t>(1, rate / 500); if (segment > 1) gain = std::min(gain, double(written - targetStart) / fade); if (segment + 1 < sections.size()) gain = std::min(gain, double(targetEnd - 1 - written) / fade); }
                            recorder_wave::frame(out, float(decode(output[f * 2]) * gain), float(decode(output[f * 2 + 1]) * gain), format);
                        }
                    } };
                    for (int64_t at = sourceStart; at < sourceEnd; at += source.size() / 2) {
                        if (immediateStop_.load()) { error = "processing cancelled"; return false; }
                        const auto count = unsigned(std::min<int64_t>(source.size() / 2, sourceEnd - at));
                        for (unsigned f = 0; f < count; ++f) { float l = 0, r = 0; if (!input(at + f, l, r)) { error = "source read failed"; return false; } source[f * 2] = encode(l); source[f * 2 + 1] = encode(r); }
                        processor.putSamples(source.data(), count); receive(); if (!out) { error = "processing write failed"; return false; }
                        renderProgress_.store(float(1000.0 * (index + double(at + count) / job.original.length) / jobs.size()));
                    }
                    processor.flush(); receive();
                    if (written == targetStart || targetEnd - written > int64_t(rate) / 20) { error = "processing returned an incomplete timing segment"; return false; }
                    while (written < targetEnd) { recorder_wave::frame(out, 0, 0, format); ++written; }
                }
            } else
#endif
            {
                double envelope = 0; const double threshold = std::pow(10., thresholdDb / 20), attack = std::exp(-1. / (rate * .003)), release = std::exp(-1. / (rate * .05));
                for (int64_t f = 0; f < job.original.length; ++f) {
                    if ((f % 1024) == 0) { if (immediateStop_.load()) { error = "processing cancelled"; return false; } renderProgress_.store(float(1000.0 * (index + double(f) / job.original.length) / jobs.size())); }
                    float l = 0, r = 0; if (!input(f, l, r)) { error = "source read failed"; return false; }
                    if (operation == "dc") { l -= float(meanL); r -= float(meanR); }
                    if (operation == "noise") { const auto peak = std::max(std::abs(l), std::abs(r)); const auto coefficient = peak > envelope ? attack : release; envelope = coefficient * envelope + (1 - coefficient) * peak;
                        const float gain = float(std::min(1., envelope / std::max(1e-9, threshold))); l *= gain; r *= gain;
                    }
                    if (operation == "click" && f > 0 && f + 1 < job.original.length) {
                        float beforeL = 0, beforeR = 0, afterL = 0, afterR = 0;
                        if (!input(f - 1, beforeL, beforeR) || !input(f + 1, afterL, afterR)) { error = "source read failed"; return false; }
                        const auto repair = [&](float value, float before, float after) { const auto average = (before + after) * .5f; return std::abs(value - average) > threshold && std::abs(before - after) < threshold * .5 ? average : value; };
                        l = repair(l, beforeL, afterL); r = repair(r, beforeR, afterR);
                    }
                    recorder_wave::frame(out, l, r, format); if (!out) { error = "processing write failed"; return false; }
                }
            }
            out.flush(); const bool success = bool(out); out.close(); if (!success || !recorder_wave::patch(job.path, format, job.processed.length)) { error = "cannot finalize processed audio"; return false; }
        }
    } catch (const std::exception&) { error = "audio processing failed; try a shorter clip or smaller adjustment"; return false; }
    lock.lock(); audioPreviewItems_ = jobs; audioPreviewRevision_ = revision;
    Json clips = Json::array();
    for (const auto& job : jobs) { ++exportLeases_[std::filesystem::weakly_canonical(job.path).string()]; clips.push(Json::object({{"id", job.original.id}, {"track", job.track}, {"name", job.original.name}, {"frames", job.processed.length}, {"start", job.processed.start}})); }
    audioPreview_ = Json::object({{"token", uniqueId("preview")}, {"projectId", project}, {"revision", int64_t(revision)}, {"operation", operation}, {"ratio", ratio}, {"semitones", semitones}, {"markers", markers}, {"clips", clips}});
    retained = true; renderProgress_.store(1000); return true;
}

bool MultitrackRecorder::applyAudioPreview(std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (recording() || playing() || finalizing_.load() || audioPreviewItems_.empty() || audioPreview_["projectId"].asString() != projectId_ || audioPreviewRevision_ != revision_) { error = "the project changed or is playing; create a fresh processing preview"; return false; }
    std::set<std::string> ids;
    for (const auto& item : audioPreviewItems_) { const auto* clip = findClipUnlocked(item.original.id); if (!clip || clip->locked) { error = "a preview clip is unavailable or locked"; return false; } ids.insert(clip->id); }
    for (auto& track : tracks_) for (auto& clip : track.clips) {
        if (ids.count(clip.link)) clip.link.clear();
        for (const auto& item : audioPreviewItems_) if (clip.id == item.original.id) clip = item.processed;
    }
    rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}

bool MultitrackRecorder::exportAudioPreview(const std::string& id, std::string& path, std::string& name, std::string& error, const Json& options) {
    bool expected = false; if (!exporting_.compare_exchange_strong(expected, true)) { error = "another export is in progress"; return false; }
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { exporting_.store(false); });
    exportCancelled_.store(false); exportProgress_.store(0); exportBatchTotal_.store(0); exportBatchIndex_.store(0);
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (automationPassActive_.load() || recording() || finalizing_.load() || rendering_.load()) { error = "finish recording and processing before auditioning a preview"; return false; }
    if (options.has("token") && options["token"].asString() != audioPreview_["token"].asString()) { error = "this processing preview has been replaced"; return false; }
    const AudioPreviewItem* chosen = nullptr;
    for (const auto& item : audioPreviewItems_) if (item.original.id == id) { chosen = &item; break; }
    if (!chosen) { error = "processing preview is no longer available"; return false; }
    const auto source = chosen->path, key = std::filesystem::weakly_canonical(source).string(); ++exportLeases_[key];
    [[maybe_unused]] const auto lease = std::shared_ptr<void>(nullptr, [&](void*) { std::unique_lock<std::mutex> guard(stateMutex_, std::defer_lock); if (!lock.owns_lock()) guard.lock(); const auto found = exportLeases_.find(key); if (found != exportLeases_.end() && --found->second == 0) exportLeases_.erase(found); });
    const auto directory = std::filesystem::path(root_) / audioPreview_["projectId"].asString() / "exports";
    if (!makeDirectories(directory.string())) { error = "cannot create preview export"; lock.unlock(); return false; }
    path = (directory / (uniqueId("preview-audio") + ".wav")).string(); name = "processed-preview.wav"; lock.unlock();
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!retained) removeFile(path); });
    std::ifstream input(source, std::ios::binary); std::ofstream output(path, std::ios::binary); std::array<char, 65536> buffer{};
    if (!input || !output) { error = "preview media is unavailable"; return false; }
    const auto bytes = std::filesystem::file_size(source); uint64_t copied = 0;
    while (input) {
        if (exportCancelled_.load()) { error = "preview export cancelled"; return false; }
        input.read(buffer.data(), buffer.size()); output.write(buffer.data(), input.gcount()); copied += uint64_t(input.gcount()); exportProgress_.store(unsigned(1000.0 * copied / std::max<uint64_t>(1, bytes)));
        if (!output) { error = "preview copy failed"; output.close(); removeFile(path); return false; }
    }
    output.flush(); if (!input.eof() || !output) { error = "preview copy failed"; output.close(); removeFile(path); return false; } retained = true; return true;
}
} // namespace pimfx
