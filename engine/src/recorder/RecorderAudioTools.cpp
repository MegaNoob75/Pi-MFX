#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <memory>
#include <set>

namespace pimfx {
bool MultitrackRecorder::analyzeClip(const Json& payload, std::string& error) {
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (recording() || playing() || finalizing_.load()) { error = "stop playback and recording before analysis"; return false; }
    Track* owner = nullptr; const auto* selected = findClipUnlocked(payload["id"].asString(), &owner);
    if (!selected || !owner || selected->length > int64_t(projectSampleRate_) * 600) { error = "select a clip of at most ten minutes"; return false; }
    const auto clip = *selected; const auto revision = revision_; const auto rate = projectSampleRate_; const auto path = clipPath(*owner, clip);
    const double db = payload["threshold"].asDouble(-50), minimumMs = payload["minimumMs"].asDouble(150), paddingMs = payload["paddingMs"].asDouble(10);
    if (!std::isfinite(db) || db < -96 || db > -6 || !std::isfinite(minimumMs) || minimumMs < 50 || minimumMs > 5000 || !std::isfinite(paddingMs) || paddingMs < 0 || paddingMs > 100) { error = "invalid silence detection settings"; return false; }
    immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    lock.unlock(); recorder_wave::Reader reader(path);
    if (!reader || reader.format.rate != rate || clip.offset + clip.length > reader.frames) { error = "restore missing source media first"; return false; }
    const auto window = std::max<int64_t>(1, rate / 100), minimum = int64_t(rate * minimumMs / 1000), padding = int64_t(rate * paddingMs / 1000);
    const double threshold = std::pow(10., db / 20); double sumL = 0, sumR = 0, previousPeak = 0; float peak = 0;
    int64_t silentStart = -1, lastTransient = -int64_t(rate); Json silence = Json::array(), transients = Json::array();
    auto gap = [&](int64_t end) {
        if (silentStart < 0 || end - silentStart < minimum) return;
        const auto a = silentStart == 0 ? 0 : std::min(end, silentStart + padding), b = end == clip.length ? end : std::max(a, end - padding);
        if (b > a && silence.size() < 256) silence.push(Json::object({{"start", clip.start + a}, {"end", clip.start + b}}));
    };
    for (int64_t at = 0; at < clip.length; at += window) {
        if (immediateStop_.load()) { error = "analysis cancelled"; return false; }
        const auto count = std::min(window, clip.length - at); double block = 0;
        for (int64_t f = 0; f < count; ++f) {
            float l = 0, r = 0; const auto source = clip.offset + (clip.reversed ? clip.length - 1 - at - f : at + f);
            if (!reader.at(source, l, r)) { error = "source read failed"; return false; }
            sumL += l; sumR += r; block = std::max(block, double(std::max(std::abs(l), std::abs(r))));
        }
        peak = std::max(peak, float(block));
        if (block < threshold) { if (silentStart < 0) silentStart = at; }
        else { gap(at); silentStart = -1; }
        if (block >= threshold && block > previousPeak * 2 && at - lastTransient > int64_t(rate) / 20 && transients.size() < 256) { transients.push(clip.start + at); lastTransient = at; }
        previousPeak = block; renderProgress_.store(float(1000.0 * (at + count) / clip.length));
    }
    gap(clip.length); std::vector<double> intervals;
    for (size_t i = 1; i < transients.size(); ++i) { const double interval = double(transients.at(i).asInt64() - transients.at(i - 1).asInt64()) / rate; if (interval >= .25 && interval <= 2) intervals.push_back(interval); }
    double bpm = 0, confidence = 0;
    if (intervals.size() >= 4) { std::sort(intervals.begin(), intervals.end()); const auto median = intervals[intervals.size() / 2]; bpm = 60 / median;
        while (bpm < 60) bpm *= 2; while (bpm > 180) bpm /= 2;
        double deviation = 0; for (auto interval : intervals) deviation += std::abs(interval - median) / median;
        confidence = std::max(0., 1 - deviation / intervals.size());
    }
    lock.lock(); projectTools_.set("analysis", Json::object({{"id", clip.id}, {"revision", int64_t(revision)}, {"silence", silence}, {"transients", transients}, {"tempoEstimate", bpm}, {"confidence", confidence}, {"dcLeft", sumL / clip.length}, {"dcRight", sumR / clip.length}, {"peak", peak}}));
    return true;
}

bool MultitrackRecorder::cleanClip(const std::string& operation, const Json& payload, std::string& error) {
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (recording() || playing() || finalizing_.load()) { error = "stop playback and recording before cleanup"; return false; }
    Track* owner = nullptr; const auto* selected = findClipUnlocked(payload["id"].asString(), &owner);
    if (!selected || !owner) { error = "select a clip"; return false; }
    const auto chosen = *selected;
    std::set<std::string> ids;
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (c.id == chosen.id || (!chosen.group.empty() && c.group == chosen.group)) {
        if (c.locked || !t.options["freezeTarget"].asString().empty() || !t.options["freezeSource"].asString().empty()) { error = "unlock and unfreeze grouped clips first"; return false; }
        ids.insert(c.id);
    }
    if (operation == "strip-silence") {
        const auto analysis = projectTools_["analysis"];
        if (analysis["id"].asString() != chosen.id || analysis["revision"].asInt64(-1) != int64_t(revision_)) { error = "analyze this clip again before stripping silence"; return false; }
        if (!analysis["silence"].size()) { error = "no silent ranges found with these settings"; return false; }
        std::vector<std::pair<int64_t, int64_t>> kept; auto cursor = chosen.start;
        for (const auto& gap : analysis["silence"].items()) { if (gap["start"].asInt64() > cursor) kept.emplace_back(cursor, gap["start"].asInt64()); cursor = gap["end"].asInt64(); }
        if (cursor < chosen.start + chosen.length) kept.emplace_back(cursor, chosen.start + chosen.length);
        for (auto& t : tracks_) { std::vector<Clip> result;
            for (const auto& c : t.clips) {
                if (!ids.count(c.id)) { auto copy = c; if (ids.count(copy.link)) copy.link.clear(); result.push_back(copy); continue; }
                if (c.start + c.length <= chosen.start || c.start >= chosen.start + chosen.length) { result.push_back(c); continue; }
                auto spans = kept;
                spans.emplace_back(c.start, std::min(c.start + c.length, chosen.start));
                spans.emplace_back(std::max(c.start, chosen.start + chosen.length), c.start + c.length);
                for (size_t i = 0; i < spans.size(); ++i) {
                    const auto a = std::max(c.start, spans[i].first), b = std::min(c.start + c.length, spans[i].second); if (a >= b) continue;
                    auto copy = c; copy.id = uniqueId("strip"); copy.start = a; copy.offset += c.reversed ? c.start + c.length - b : a - c.start; copy.length = b - a; copy.link.clear();
                    if (!copy.group.empty()) copy.group += "-strip-" + std::to_string(i);
                    copy.fadeIn = std::min<int64_t>(copy.length / 2, std::max<int64_t>(copy.fadeIn - (a - c.start), projectSampleRate_ / 200));
                    copy.fadeOut = std::min<int64_t>(copy.length / 2, std::max<int64_t>(copy.fadeOut - (c.start + c.length - b), projectSampleRate_ / 200)); result.push_back(copy);
                }
            } t.clips = std::move(result);
        }
        size_t count = 0; for (const auto& t : tracks_) count += t.clips.size(); if (count > 2048) { error = "strip silence exceeds the clip limit"; return false; }
        rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
    }
    struct Item { std::string track; Clip clip; std::string input, output, file; };
    std::vector<Item> jobs; const auto rate = projectSampleRate_;
    for (const auto& t : tracks_) for (const auto& c : t.clips) if (ids.count(c.id)) {
        if (jobs.size() >= 32 || c.length > int64_t(rate) * 600) { error = "clean at most 32 grouped clips of up to ten minutes"; return false; }
        const auto file = uniqueId("dc") + ".wav", directory = joinPath(joinPath(joinPath(joinPath(root_, projectId_), "tracks"), t.id), "takes");
        if (!makeDirectories(directory)) { error = "cannot create processed media directory"; return false; }
        jobs.push_back({t.id, c, clipPath(t, c), joinPath(directory, file), file});
    }
    immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!retained) for (const auto& job : jobs) { std::error_code ignored; std::filesystem::remove(job.output, ignored); } });
    lock.unlock();
    for (size_t index = 0; index < jobs.size(); ++index) { const auto& job = jobs[index]; recorder_wave::Reader reader(job.input);
        if (!reader || reader.format.rate != rate || job.clip.offset + job.clip.length > reader.frames) { error = "restore missing source media first"; return false; }
        double meanL = 0, meanR = 0;
        for (int64_t f = 0; f < job.clip.length; ++f) { if ((f % 1024) == 0 && immediateStop_.load()) { error = "DC removal cancelled"; return false; } float l = 0, r = 0;
            if (!reader.at(job.clip.offset + f, l, r)) { error = "source read failed"; return false; } meanL += l; meanR += r;
        }
        meanL /= job.clip.length; meanR /= job.clip.length;
        auto format = reader.format; format.bits = 32; format.floating = true;
        if (uint64_t(job.clip.length) > format.limit()) { error = "processed clip exceeds WAV limit"; return false; }
        std::ofstream out(job.output, std::ios::binary); if (!out) { error = "cannot write processed audio"; return false; } recorder_wave::header(out, format, job.clip.length);
        for (int64_t f = 0; f < job.clip.length; ++f) {
            if ((f % 1024) == 0) { if (immediateStop_.load()) { error = "DC removal cancelled"; return false; } renderProgress_.store(float(1000.0 * (index + double(f) / job.clip.length) / jobs.size())); }
            float l = 0, r = 0; if (!reader.at(job.clip.offset + (job.clip.reversed ? job.clip.length - 1 - f : f), l, r)) { error = "source read failed"; return false; }
            recorder_wave::frame(out, float(l - meanL), float(r - meanR), format); if (!out) { error = "processed audio write failed"; return false; }
        }
        out.flush(); const bool written = bool(out); out.close(); if (!written || !recorder_wave::patch(job.output, format, job.clip.length)) { error = "cannot finalize processed audio"; return false; }
    }
    lock.lock();
    for (auto& t : tracks_) for (auto& c : t.clips) { if (ids.count(c.link)) c.link.clear();
        for (const auto& job : jobs) if (job.clip.id == c.id) { c.sourceTrack = job.track; c.file = job.file; c.offset = 0; c.reversed = false; c.link.clear(); }
    }
    retained = true; rebuildWaveformsUnlocked(); requestPlaybackReset(playbackPositionFrame_.load()); renderProgress_.store(1000); return true;
}
} // namespace pimfx
