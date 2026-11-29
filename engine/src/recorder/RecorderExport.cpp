#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <memory>
#ifdef PIMFX_HAVE_EBUR128
#include <ebur128.h>
#endif

namespace pimfx {
namespace fs = std::filesystem;
bool MultitrackRecorder::writeExport(const std::string& kind, const std::string& trackId,
                                    std::string& path, std::string& name, std::string& error, const Json& options) {
    const bool batch = options["_batch"].asBool();
    bool expected = false;
    if (!batch && !exporting_.compare_exchange_strong(expected, true)) { error = "another recorder export is in progress"; return false; }
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this, batch](void*) { if (!batch) exporting_.store(false); });
    exportProgress_.store(0);
    if (!batch) { exportBatchTotal_.store(0); exportBatchIndex_.store(0); exportCancelled_.store(false); immediateStop_.store(false); }
    std::unique_lock<std::mutex> transaction(commandMutex_);
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (automationPassActive_.load() || recording() || finalizing_.load()) { error = "stop recording before exporting"; return false; }
    if (projectId_.empty()) { error = "open a recording project first"; return false; }
    if (options.has("projectId") && options["projectId"].asString() != projectId_) { error = "the export project changed"; return false; }
    if (options.has("revision") && (!options["revision"].isNumber() || options["revision"].asDouble(-1) != double(revision_))) { error = "the project changed before export; retry"; return false; }
    int64_t projectEnd = 0; for (const auto& t : tracks_) for (const auto& c : t.clips) projectEnd = std::max(projectEnd, c.start + c.length);
    auto selectedTracks = tracks_; const std::string project = projectId_, projectName = projectName_;
    const unsigned rate = projectSampleRate_; Json settings = projectSettings_;
    std::vector<std::string> leased;
    for (const auto& t : selectedTracks) for (const auto& c : t.clips) {
        const auto source = fs::weakly_canonical(fs::path(clipPath(t, c))).string();
        ++exportLeases_[source]; leased.push_back(source);
    }
    [[maybe_unused]] const auto lease = std::shared_ptr<void>(nullptr, [this, leased](void*) {
        std::lock_guard<std::mutex> guard(stateMutex_);
        for (const auto& source : leased) {
            const auto found = exportLeases_.find(source);
            if (found != exportLeases_.end() && --found->second == 0) exportLeases_.erase(found);
        }
    });
    lock.unlock();
    transaction.unlock();
    std::string trackName;
    if (kind == "stem" || kind == "dry") {
        auto found = std::find_if(selectedTracks.begin(), selectedTracks.end(), [&](const Track& t) { return t.id == trackId; });
        if (found == selectedTracks.end()) { error = "track not found"; return false; }
        Track stem = *found; trackName = stem.name; stem.muted = false; stem.solo = false;
        stem.options.set("output", "master"); stem.options.set("sends", Json::array()); selectedTracks = {stem};
        if (kind == "dry") { selectedTracks.front().level = 1; selectedTracks.front().pan = 0; selectedTracks.front().options.set("inserts", Json::array()); settings.set("automation", Json::array()); }
        settings.set("buses", Json::array()); settings.set("masterInserts", Json::array()); settings.set("masterLevel", 1);
    }
    if (kind == "bus") {
        Json buses = Json::array(); bool found = false;
        for (auto bus : settings["buses"].items()) {
            bus.set("solo", false);
            if (bus["id"].asString() == trackId) { found = true; trackName = bus["name"].asString(); bus.set("muted", false); }
            buses.push(bus);
        }
        if (!found) { error = "bus not found"; return false; }
        for (auto& t : selectedTracks) t.solo = false;
        settings.set("buses", buses); settings.set("renderBus", trackId); settings.set("masterInserts", Json::array()); settings.set("masterLevel", 1);
    }
    const auto frameLimit = int64_t(rate) * 86400;
    for (const auto& key : {"start", "end", "rate", "tail", "padding", "headroom"}) if (options.has(key) && (!options[key].isNumber() || !std::isfinite(options[key].asDouble()) || std::abs(options[key].asDouble()) > 1e12)) { error = "invalid export option"; return false; }
    for (const auto& key : {"start", "end", "rate"}) if (options.has(key) && options[key].asDouble() != std::floor(options[key].asDouble())) { error = "export frames and rate must be integers"; return false; }
    if (options.has("rate") && (options["rate"].asDouble() < 1 || options["rate"].asDouble() > 384000)) { error = "invalid export sample rate"; return false; }
    const auto start = options["start"].asInt64(), end = options["end"].asInt64(projectEnd);
    const auto targetRate = options["rate"].asInt(int(rate));
    const double tailSeconds = options["tail"].asDouble(settings["exportTail"].asDouble()), padding = options["padding"].asDouble();
    const double headroom = options["headroom"].asDouble();
    if (start < 0 || end <= start || end > frameLimit || targetRate < 1 || targetRate > 384000 || tailSeconds < 0 || tailSeconds > 10 || padding < 0 || padding > 60 || headroom < -24 || headroom > 0) { error = "export range/rate/tail/padding/headroom is outside supported bounds"; return false; }
    const auto extra = int64_t(std::llround((tailSeconds + padding) * rate)), total = end - start + extra;
    if (total <= 0 || total > frameLimit || end > frameLimit - extra) { error = "export exceeds the timeline"; return false; }
    for (auto& t : selectedTracks) for (auto& c : t.clips) {
        if (c.start >= end) { c.muted = true; continue; }
        if (c.start + c.length > end) { const auto kept = end - c.start; if (c.reversed) c.offset += c.length - kept; c.length = kept; c.fadeOut = 0; }
        if (c.muted) continue;
        const auto source = joinPath(joinPath(joinPath(joinPath(joinPath(root_, project), "tracks"), c.sourceTrack.empty() ? t.id : c.sourceTrack), "takes"), c.file);
        recorder_wave::Reader reader(source);
        if (!reader || reader.format.rate != rate || c.offset + c.length > reader.frames) { error = "source media is missing or incomplete; relink it before exporting"; return false; }
    }
    recorder_wave::Format format; format.rate = unsigned(targetRate);
    const auto encoding = options["format"].asString(settings["exportFormat"].asString(settings["recordingFormat"].asString("pcm16")));
    if (encoding != "pcm16" && encoding != "pcm24" && encoding != "float32") { error = "choose PCM16, PCM24 or float32 export"; return false; }
    format.bits = encoding == "float32" ? 32 : encoding == "pcm24" ? 24 : 16; format.floating = encoding == "float32";
    const auto outputFrames = int64_t(std::llround(double(total) * targetRate / rate));
    recorder_wave::Format scratchFormat; scratchFormat.rate = rate; scratchFormat.bits = 32; scratchFormat.floating = true;
    if (outputFrames <= 0 || uint64_t(outputFrames) > format.limit() || uint64_t(total) > scratchFormat.limit()) { error = "export exceeds the WAV size limit"; return false; }
    const auto directory = joinPath(joinPath(root_, project), "exports");
    if (!makeDirectories(directory)) { error = "cannot create export directory"; return false; }
    name = sanitizeFileName(kind == "stem" || kind == "dry" || kind == "bus" ? trackName : projectName) + (kind == "dry" ? "-dry.wav" : kind == "mix" ? "-mix.wav" : "-stem.wav");
    const auto scratch = joinPath(directory, uniqueId("mix-scratch") + ".wav"); path = joinPath(directory, uniqueId("export") + ".wav");
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { removeFile(scratch); if (!retained) removeFile(path); });
    std::ofstream mixed(scratch, std::ios::binary); if (!mixed) { error = "cannot create export scratch audio"; return false; }
    recorder_wave::header(mixed, scratchFormat, total);
    RecorderMixState exportMixer; std::array<float, 2048> left{}, right{}; double peak = 0;
    // Feed the mixer from song zero so a selected-range export retains preceding
    // delay/reverb state. Only the requested range and tail are written.
    for (int64_t at = 0; at < end + extra; at += left.size()) {
        if (immediateStop_.load() || exportCancelled_.load()) { error = "export cancelled"; return false; }
        const auto count = unsigned(std::min<int64_t>(left.size(), end + extra - at)); left.fill(0); right.fill(0);
        const auto soundEnd = end + int64_t(std::llround(tailSeconds * rate));
        const auto sounding = unsigned(std::max<int64_t>(0, std::min<int64_t>(count, soundEnd - at)));
        if (sounding) mixTracks(selectedTracks, project, at, sounding, left.data(), right.data(), false, settings["equalPowerFades"].asBool(), false, rate, &settings, &exportMixer);
        for (unsigned f = 0; f < count; ++f) if (at + f >= start) {
            if (!std::isfinite(left[f]) || !std::isfinite(right[f])) { error = "mix overflow; reduce clip or mixer gain before exporting"; return false; }
            peak = std::max(peak, double(std::max(std::abs(left[f]), std::abs(right[f])))); recorder_wave::frame(mixed, left[f], right[f], scratchFormat);
        }
        if (!mixed) { error = "export write failed; check free space"; return false; }
        exportProgress_.store(unsigned(600.0 * (at + count) / (end + extra)));
    }
    mixed.flush(); const bool mixedOk = bool(mixed); mixed.close();
    if (!mixedOk || !recorder_wave::patch(scratch, scratchFormat, total)) { error = "cannot finalize export scratch audio"; return false; }
    recorder_wave::Reader reader(scratch); if (!reader) { error = "cannot read export scratch audio"; return false; }
    const double gain = std::pow(10., headroom / 20) / (options["normalize"].asBool() && peak > 0 ? peak : 1);
    const bool dither = options["dither"].asBool() && !format.floating;
    uint32_t noiseState = uint32_t(total) ^ uint32_t(targetRate) ^ 0x9e3779b9u;
    const auto random = [&]() { noiseState ^= noiseState << 13; noiseState ^= noiseState >> 17; noiseState ^= noiseState << 5; return double(noiseState) / UINT32_MAX; };
    const double scale = format.bits == 24 ? 8388607. : 32767.;
#ifdef PIMFX_HAVE_EBUR128
    ebur128_state* meter = ebur128_init(2, unsigned(targetRate), EBUR128_MODE_I | EBUR128_MODE_TRUE_PEAK);
    [[maybe_unused]] const auto meterCleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (meter) ebur128_destroy(&meter); });
#endif
    double outputPeak = 0; uint64_t clipped = 0; std::array<float, 4096> meterFrames{}; size_t metered = 0;
    const double ratio = double(rate) / targetRate, cutoff = std::min(1., 1 / ratio) * .95, pi = 3.14159265358979323846;
    std::ofstream out(path, std::ios::binary); if (!out) { error = "cannot create export"; return false; } recorder_wave::header(out, format, outputFrames);
    for (int64_t frame = 0; frame < outputFrames; ++frame) {
        if ((frame % 1024) == 0) { if (immediateStop_.load() || exportCancelled_.load()) { error = "export cancelled"; return false; } exportProgress_.store(600 + unsigned(400.0 * frame / outputFrames)); }
        double l = 0, r = 0;
        if (rate == unsigned(targetRate)) { float a = 0, b = 0; if (!reader.at(frame, a, b)) { error = "export read failed"; return false; } l = a; r = b; }
        else {
            const auto at = frame * ratio; const auto center = int64_t(std::floor(at)); double weights = 0;
            for (int tap = -31; tap <= 32; ++tap) { const auto source = center + tap; if (source < 0 || source >= total) continue;
                const double x = at - source, v = pi * x * cutoff, weight = cutoff * (std::abs(v) < 1e-12 ? 1 : std::sin(v) / v) * (.5 + .5 * std::cos(pi * x / 32));
                float a = 0, b = 0; if (!reader.at(source, a, b)) { error = "export read failed"; return false; } l += weight * a; r += weight * b; weights += weight;
            }
            if (std::abs(weights) > 1e-12) { l /= weights; r /= weights; }
        }
        l *= gain; r *= gain;
        if (dither) { l += (random() - random()) / scale; r += (random() - random()) / scale; }
        if (!format.floating && (std::abs(l) > 1 || std::abs(r) > 1)) ++clipped;
        recorder_wave::frame(out, float(l), float(r), format);
        const auto quantized = [&](double value) { return format.floating ? float(value) : float(std::llround(std::clamp(value, -1., 1.) * scale) / (scale + 1)); };
        const float actualL = quantized(l), actualR = quantized(r); outputPeak = std::max(outputPeak, double(std::max(std::abs(actualL), std::abs(actualR))));
        meterFrames[metered * 2] = actualL; meterFrames[metered * 2 + 1] = actualR; ++metered;
        if (metered == meterFrames.size() / 2 || frame + 1 == outputFrames) {
#ifdef PIMFX_HAVE_EBUR128
            if (meter && ebur128_add_frames_float(meter, meterFrames.data(), metered) != EBUR128_SUCCESS) { ebur128_destroy(&meter); }
#endif
            metered = 0;
        }
        if (!out) { error = "export write failed; check free space"; return false; }
    }
    out.flush(); const bool written = bool(out); out.close();
    if (!written || !recorder_wave::patch(path, format, outputFrames)) { error = "cannot finalize export"; return false; }
    Json result = Json::object({{"projectId", project}, {"name", name}, {"rate", targetRate}, {"frames", outputFrames}, {"samplePeak", outputPeak}, {"clippedFrames", int64_t(clipped)}, {"dither", dither}, {"loudnessAvailable", false}});
#ifdef PIMFX_HAVE_EBUR128
    if (meter) { double loudness = 0, a = 0, b = 0;
        if (ebur128_loudness_global(meter, &loudness) == EBUR128_SUCCESS && ebur128_true_peak(meter, 0, &a) == EBUR128_SUCCESS && ebur128_true_peak(meter, 1, &b) == EBUR128_SUCCESS) {
            result.set("loudnessAvailable", true); if (std::isfinite(loudness)) result.set("lufs", loudness); result.set("truePeak", std::max(a, b));
        }
    }
#endif
    { std::lock_guard<std::mutex> guard(stateMutex_); if (projectId_ == project) projectTools_.set("exportAnalysis", result); }
    retained = true; exportProgress_.store(1000); return true;
}

bool MultitrackRecorder::exportFile(const std::string& kind, const std::string& trackId,
    std::string& path, std::string& name, std::string& error, const Json& options) {
    if (kind == "preview") return exportAudioPreview(trackId, path, name, error, options);
    if (kind == "archive" || kind == "summary" || kind == "batch" || kind == "batch-dry") return exportPackage(kind, path, name, error, options);
    if (kind != "mix" && kind != "stem" && kind != "bus" && kind != "dry") { error = "unknown recorder export kind"; return false; }
    return writeExport(kind, trackId, path, name, error, options);
}
} // namespace pimfx
