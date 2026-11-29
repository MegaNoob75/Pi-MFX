#include "recorder/MultitrackRecorder.h"

#include "core/Paths.h"
#include "transport/MusicalTransport.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <limits>
#include <memory>

namespace fs = std::filesystem;

namespace pimfx {
namespace {

uint32_t sourceBit(MultitrackRecorder::Source source) {
    return 1u << static_cast<unsigned>(source);
}

float calibrationPulse(unsigned index) {
    uint32_t n = (index + 1) * 2654435761u; n ^= n >> 13; n *= 2246822519u;
    return n & 1 ? .05f : -.05f;
}

} // namespace

MultitrackRecorder::MultitrackRecorder(std::string root) : root_(std::move(root)) {
    for (auto& peak : sourcePeaks_) peak.store(0);
    availableMask_.store(sourceBit(Source::Raw) | sourceBit(Source::Processed)
        | sourceBit(Source::Master), std::memory_order_relaxed);
}

MultitrackRecorder::~MultitrackRecorder() { stop(); }

const char* MultitrackRecorder::sourceName(Source source) noexcept {
    switch (source) {
    case Source::Raw: return "raw";
    case Source::Processed: return "processed";
    case Source::Backing: return "backing";
    case Source::Drum: return "drum";
    case Source::Master: return "master";
    default: return "unknown";
    }
}

bool MultitrackRecorder::parseSource(const std::string& text, Source& source) noexcept {
    for (unsigned i = 0; i < static_cast<unsigned>(Source::Count); ++i) {
        const Source candidate = static_cast<Source>(i);
        if (text == sourceName(candidate)) { source = candidate; return true; }
    }
    return false;
}

std::string MultitrackRecorder::uniqueId(const char* prefix) {
    static std::atomic<uint64_t> counter{0};
    const auto now = std::chrono::steady_clock::now().time_since_epoch().count();
    return std::string(prefix) + "-" + std::to_string(now) + "-" + std::to_string(counter.fetch_add(1));
}

void MultitrackRecorder::start() {
    if (worker_.joinable()) return;
    makeDirectories(root_);
    {
        std::lock_guard<std::mutex> lock(stateMutex_);
        recoveredFiles_.clear();
        recoverInterruptedProjects();
        refreshProjectsUnlocked();
    }
    stopping_.store(false, std::memory_order_release);
    worker_ = std::thread(&MultitrackRecorder::worker, this);
}

void MultitrackRecorder::stop() {
    playbackPlaying_.store(false, std::memory_order_release);
    recording_.store(false, std::memory_order_seq_cst);
    finalizing_.store(true, std::memory_order_release);
    stopping_.store(true, std::memory_order_release);
    wake_.notify_all();
    if (worker_.joinable()) worker_.join();
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!activeFiles_.empty()) finalizeRecordingUnlocked();
}

void MultitrackRecorder::prepare(unsigned sampleRate, unsigned maximumFrames) {
    // Both callback and worker must be stopped before ring storage changes.
    std::lock_guard<std::mutex> lock(stateMutex_);
    const auto resumeFrame = playbackPositionFrame_.load(std::memory_order_acquire);
    sampleRate_.store(std::max(1u, sampleRate), std::memory_order_release);
    bool hasAudio = false;
    for (const auto& track : tracks_) hasAudio |= !track.clips.empty();
    if (!hasAudio && projectSampleRate_ != sampleRate_.load()) {
        const double ratio = double(sampleRate_.load()) / std::max(1u, projectSampleRate_);
        for (const auto& key : {"loopStart", "loopEnd"}) if (projectSettings_.has(key)) projectSettings_.set(key, int64_t(std::llround(projectSettings_[key].asDouble() * ratio)));
        Json markers = Json::array();
        for (const auto& marker : projectSettings_["markers"].items()) { Json next = marker; next.set("frame", int64_t(std::llround(marker["frame"].asDouble() * ratio))); markers.push(next); }
        projectSettings_.set("markers", markers); projectSettings_.set("latencyFrames", 0);
        projectSampleRate_ = sampleRate_.load(); history_.clear(); historyHead_.clear(); calibrationResult_ = Json::object();
        publishSettingsUnlocked(); saveProjectUnlocked();
    }
    maxFrames_ = std::max(1u, maximumFrames);
    calibrationInput_.assign(static_cast<size_t>(sampleRate_.load()) * 2, 0);
    calibrating_.store(false); calibrationReady_.store(false); calibrationCursor_.store(0);
    ring_.clear();
    ring_.resize(kRingBlocks);
    for (RingBlock& block : ring_) block.samples.assign(kSourceCount * 2 * maxFrames_, 0.0f);
    writeBlock_.store(0, std::memory_order_relaxed);
    readBlock_.store(0, std::memory_order_relaxed);
    playbackBlockFrames_ = std::max(4096u, maxFrames_);
    mixBeforeLeft_.assign(playbackBlockFrames_, 0); mixBeforeRight_.assign(playbackBlockFrames_, 0);
    playbackRing_.clear();
    playbackRing_.resize(kPlaybackRingBlocks);
    for (RingBlock& block : playbackRing_) block.samples.assign(2 * playbackBlockFrames_, 0.0f);
    requestPlaybackReset(resumeFrame);
    currentBlock_ = nullptr;
    captureInProgress_.store(false, std::memory_order_seq_cst);
    callbackReadinessValid_ = false;
    if (projectSampleRate_ != sampleRate) playbackPlaying_.store(false, std::memory_order_release);
}

bool MultitrackRecorder::canReconfigure(unsigned sampleRate, std::string& error) const {
    if (automationPassActive_.load()) { error = "finish or cancel the automation pass before changing audio settings"; return false; }
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (rendering_.load()) { error = "finish or cancel the recorder render before changing audio settings"; return false; }
    if (recording() || finalizing_.load(std::memory_order_acquire)) {
        error = "finish recording and file finalization before changing audio settings";
        return false;
    }
    if (calibrating_.load() || calibrationReady_.load() || calibrationMonitorHold_.load()) {
        error = "finish calibration, disconnect the loopback cable, and restore monitoring before changing audio settings"; return false;
    }
    if (sampleRate != projectSampleRate_) {
        for (const auto& track : tracks_) if (!track.clips.empty()) {
            error = "the recording project uses " + std::to_string(projectSampleRate_)
                + " Hz; open a new empty project before changing sample rate";
            return false;
        }
        for (const auto& node : history_) if (node.state) for (const auto& track : node.state->tracks) if (!track.clips.empty()) {
            error = "retained recording history uses the old sample rate; create a new empty recording project first"; return false;
        }
        std::error_code ec;
        const auto snapshots = fs::path(root_) / projectId_ / "snapshots";
        if (!projectId_.empty() && fs::is_directory(snapshots, ec) && !fs::is_empty(snapshots, ec)) {
            error = "project snapshots retain the old sample rate; create a new empty recording project first"; return false;
        }
    }
    return true;
}

void MultitrackRecorder::setSourceAvailable(Source source, bool available) noexcept {
    const uint32_t bit = sourceBit(source);
    if (available) availableMask_.fetch_or(bit, std::memory_order_release);
    else availableMask_.fetch_and(~bit, std::memory_order_release);
}

void MultitrackRecorder::requestImmediateStop() noexcept {
    if (automationPassActive_.load()) automationPositionFrame_.store(playbackPositionFrame_.load());
    exportCancelled_.store(true, std::memory_order_release);
    resetAfterRecording_.store(true);
    calibrating_.store(false); calibrationReady_.store(false);
    immediateStop_.store(true, std::memory_order_release);
    if (recording_.exchange(false, std::memory_order_seq_cst)) finalizing_.store(true, std::memory_order_release);
    playbackPlaying_.store(false, std::memory_order_release); playbackPaused_.store(false, std::memory_order_release);
    pendingStopFrame_.store(-1); requestPlaybackReset(0); wake_.notify_one();
}

bool MultitrackRecorder::beginCapture(unsigned frames, int64_t timelineFrame) noexcept {
    static_cast<void>(timelineFrame);
    acknowledgePlayback();
    // Seq-cst pairs admission with stopRecording; finalization also rechecks
    // the ring after observing this flag clear, preserving the last block.
    captureInProgress_.store(true, std::memory_order_seq_cst);
    currentBlock_ = nullptr;
    currentMask_ = 0;
    playbackBlockedForCapture_ = false;
    if (!recording_.load(std::memory_order_seq_cst) || ring_.empty() || frames > maxFrames_) {
        captureInProgress_.store(false, std::memory_order_seq_cst);
        return false;
    }
    if (immediateStop_.load(std::memory_order_acquire)) {
        recording_.store(false, std::memory_order_seq_cst); finalizing_.store(true, std::memory_order_release);
        captureInProgress_.store(false, std::memory_order_seq_cst); return false;
    }
    // Start publishes this mask before recording=true. Stop leaves it intact
    // until the admitted block and writer have both drained.
    currentArmedMask_ = armedMask_.load(std::memory_order_acquire);
    // Wait for the same prebuffer as playback; recording must not run ahead
    // while the disk worker prepares an overdub's accompaniment.
    if ((callbackReadinessValid_ && !callbackReady_) || !backingReady_.load(std::memory_order_acquire) || startingPlayback_.load(std::memory_order_acquire)
        || (playbackPlaying_.load(std::memory_order_acquire) && playbackResetting_.load(std::memory_order_acquire))) {
        playbackBlockedForCapture_ = true;
        if (callbackReadinessValid_ && !callbackReady_ && captureFrames_.load() > 0
            && !playbackResetting_.load() && !startingPlayback_.load() && backingReady_.load()) {
            playbackUnderruns_.fetch_add(1); recording_.store(false, std::memory_order_seq_cst);
            finalizing_.store(true, std::memory_order_release); playbackPlaying_.store(false, std::memory_order_release);
        }
        captureInProgress_.store(false, std::memory_order_seq_cst);
        return false;
    }
    if (playbackPlaying_.load(std::memory_order_acquire)) {
        const size_t read = playbackReadBlock_.load(std::memory_order_relaxed);
        if (read == playbackWriteBlock_.load(std::memory_order_acquire)
            || playbackRing_[read].generation != realtimePlaybackGeneration_) {
            playbackBlockedForCapture_ = true;
            if (captureFrames_.load(std::memory_order_relaxed) > 0) {
                playbackUnderruns_.fetch_add(1, std::memory_order_relaxed);
                recording_.store(false, std::memory_order_seq_cst);
                finalizing_.store(true, std::memory_order_release);
                playbackPlaying_.store(false, std::memory_order_release);
            }
            captureInProgress_.store(false, std::memory_order_seq_cst); return false;
        }
    }
    const int64_t captured = captureFrames_.fetch_add(frames, std::memory_order_relaxed);
    captureSkip_ = captured < 0 ? static_cast<unsigned>(std::min<int64_t>(frames, -captured)) : 0;
    if (captureSkip_ == frames) {
        captureInProgress_.store(false, std::memory_order_seq_cst); return false;
    }
    finishAtLimit_ = captured + frames >= recordFrameLimit_;
    const unsigned tail = captured + frames > recordFrameLimit_ ? static_cast<unsigned>(captured + frames - recordFrameLimit_) : 0;
    if (captured >= recordFrameLimit_) {
        captureFrames_.store(recordFrameLimit_); recording_.store(false); finalizing_.store(true);
        captureInProgress_.store(false, std::memory_order_seq_cst); return false;
    }
    if (finishAtLimit_) { recordingLimitReached_.store(!replaceRecording_); captureFrames_.store(recordFrameLimit_); }
    if (!playbackPlaying_.load(std::memory_order_relaxed))
        playbackPositionFrame_.store(recordStartFrame_ + std::min<int64_t>(recordFrameLimit_, captured + frames), std::memory_order_relaxed);
    const size_t write = writeBlock_.load(std::memory_order_relaxed);
    const size_t next = (write + 1) % ring_.size();
    if (next == readBlock_.load(std::memory_order_acquire)) {
        droppedBlocks_.fetch_add(1, std::memory_order_relaxed);
        captureInProgress_.store(false, std::memory_order_seq_cst);
        return false;
    }
    currentBlock_ = &ring_[write];
    currentBlock_->frames = frames - captureSkip_ - tail;
    captureInputFrames_ = frames;
    const auto remaining = postRollRemaining_.load(std::memory_order_acquire);
    if (remaining >= 0) {
        const unsigned count = static_cast<unsigned>(std::min<int64_t>(currentBlock_->frames, remaining));
        captureFrames_.fetch_sub(currentBlock_->frames - count);
        currentBlock_->frames = count; postRollRemaining_.store(remaining - count, std::memory_order_release);
    }
    currentBlock_->timelineFrame = std::max<int64_t>(0, captured);
    currentBlock_->mask = 0;
    return true;
}

void MultitrackRecorder::observeSource(Source source, const float* const* input, unsigned channels, unsigned frames) noexcept {
    if (source == Source::Raw) calibrationWriting_.store(true, std::memory_order_seq_cst);
    if (source == Source::Raw && calibrating_.load(std::memory_order_seq_cst) && input && channels > 0) {
        const unsigned at = calibrationCursor_.load(std::memory_order_relaxed);
        const unsigned count = static_cast<unsigned>(std::min<size_t>(frames, calibrationInput_.size() - std::min<size_t>(at, calibrationInput_.size())));
        for (unsigned f = 0; f < count; ++f) calibrationInput_[at + f] = input[0][f];
        calibrationCursor_.store(at + count, std::memory_order_release);
        if (at + count >= calibrationInput_.size()) { calibrating_.store(false, std::memory_order_release); calibrationReady_.store(true, std::memory_order_release); }
    }
    float peak = 0;
    if (input && channels > 0) for (unsigned c = 0; c < std::min(2u, channels); ++c)
        for (unsigned f = 0; f < frames; ++f) peak = std::max(peak, std::abs(input[c][f]));
    sourcePeaks_[static_cast<size_t>(source)].store(static_cast<uint32_t>(std::min(1000.f, peak) * 1000000));
    if (source == Source::Raw) calibrationWriting_.store(false, std::memory_order_seq_cst);
}
float MultitrackRecorder::metronomeSample(const TransportBlock& block, unsigned offset, float fallback) const noexcept {
    if (calibrating_.load()) return 0;
    if (!playing() && !recording()) return fallback;
    if (!block.playing || !block.metronomeEnabled || (clickRecordingOnly_.load() && !recording())) return 0;
    const unsigned divisions = clickSubdivision_.load();
    const double interval = block.framesPerBeat / std::max(1u, divisions);
    const int64_t at = block.timelineAt(offset);
    double phase = std::fmod(double(at), interval); if (phase < 0) phase += interval;
    const double length = std::min(interval * .18, block.framesPerSecond * .025);
    if (phase >= length || length <= 0) return 0;
    const int64_t beat = static_cast<int64_t>(std::floor(double(at) / block.framesPerBeat));
    const bool accent = beat % std::max(1, int(block.beatsPerBar)) == 0;
    const double envelope = 1 - phase / length;
    return float(.16 * clickLevel_.load() / 1000.0 * envelope * envelope *
        std::sin(6.283185307179586 * (accent ? 1760 : 1320) * phase / block.framesPerSecond));
}

void MultitrackRecorder::captureSource(Source source, const float* const* input,
                                       unsigned channels, unsigned frames) noexcept {
    observeSource(source, input, channels, frames);
    const uint32_t bit = sourceBit(source);
    if (!currentBlock_ || !(currentArmedMask_ & bit)
        || !input || channels == 0 || frames != captureInputFrames_) return;
    const size_t base = static_cast<size_t>(source) * 2 * maxFrames_;
    for (unsigned frame = 0; frame < currentBlock_->frames; ++frame) {
        currentBlock_->samples[base + frame] = input[0][frame + captureSkip_];
        currentBlock_->samples[base + maxFrames_ + frame] = input[std::min(1u, channels - 1)][frame + captureSkip_];
    }
    currentMask_ |= bit;
}

void MultitrackRecorder::finishCapture() noexcept {
    if (!currentBlock_) return;
    currentBlock_->mask = currentMask_;
    const size_t write = writeBlock_.load(std::memory_order_relaxed);
    writeBlock_.store((write + 1) % ring_.size(), std::memory_order_release);
    currentBlock_ = nullptr;
    if (finishAtLimit_ || postRollRemaining_.load(std::memory_order_acquire) == 0) {
        recording_.store(false, std::memory_order_seq_cst); finalizing_.store(true, std::memory_order_release);
        playbackPlaying_.store(false, std::memory_order_release);
        if (!resetAfterRecording_.load()) playbackPositionFrame_.store(recordStartFrame_ + captureFrames_.load());
    }
    captureInProgress_.store(false, std::memory_order_seq_cst);
}

void MultitrackRecorder::requestPlaybackReset(int64_t frame) noexcept {
    playbackResetting_.store(true, std::memory_order_release);
    requestedPlaybackFrame_.store(frame, std::memory_order_relaxed);
    playbackEof_.store(false, std::memory_order_relaxed);
    playbackGeneration_.fetch_add(1, std::memory_order_release);
}

void MultitrackRecorder::acknowledgePlayback() noexcept {
    const uint32_t generation = playbackGeneration_.load(std::memory_order_acquire);
    if (generation != realtimePlaybackGeneration_) {
        realtimePlaybackGeneration_ = generation;
        realtimePlaybackOffset_ = 0;
        playbackReadBlock_.store(0, std::memory_order_relaxed);
        playbackPositionFrame_.store(requestedPlaybackFrame_.load(std::memory_order_relaxed), std::memory_order_relaxed);
        playbackAcknowledgedGeneration_.store(generation, std::memory_order_release);
    }
}

void MultitrackRecorder::synchronizeTransport(TransportBlock& block, unsigned frames) noexcept {
    callbackReadinessValid_ = true; callbackReady_ = false;
    if (!playing() && !recording()) return;
    acknowledgePlayback();
    block.timelineFrame = playbackPositionFrame_.load(std::memory_order_relaxed);
    block.frame = std::max<int64_t>(0, block.timelineFrame);
    block.bpm = projectBpmMilli_.load(std::memory_order_relaxed) / 1000.0;
    block.beatsPerBar = projectBeats_.load(std::memory_order_relaxed);
    block.beatUnit = projectBeatUnit_.load(std::memory_order_relaxed);
    block.countInBars = projectCountInBars_.load();
    block.framesPerSecond = sampleRate_.load(std::memory_order_relaxed);
    block.framesPerBeat = block.framesPerSecond * 60.0 / block.bpm * 4.0 / block.beatUnit;
    callbackReady_ = !playbackResetting_.load(std::memory_order_acquire) && !startingPlayback_.load() && backingReady_.load() && !immediateStop_.load();
    const auto readyRead = playbackReadBlock_.load(), readyWrite = playbackWriteBlock_.load(std::memory_order_acquire);
    if (playing()) callbackReady_ = callbackReady_ && readyRead != readyWrite && playbackRing_[readyRead].generation == realtimePlaybackGeneration_;
    if (callbackReady_ && recording() && frames > 0) {
        unsigned available = 0;
        for (size_t index = readyRead; index != readyWrite; index = (index + 1) % playbackRing_.size()) {
            if (playbackRing_[index].generation != realtimePlaybackGeneration_) break;
            available += playbackRing_[index].frames - (index == readyRead ? static_cast<unsigned>(realtimePlaybackOffset_) : 0);
        }
        callbackReady_ = available >= frames;
    }
    block.playing = callbackReady_;
    block.speed = block.playing ? 1.0 : 0.0;
    const auto capture = captureFrames_.load(std::memory_order_relaxed);
    block.countingIn = recording() && countInFrames_ > 0 && capture < 0 && capture >= -countInFrames_;
    block.suppressBeforeFrame = 0;
    block.looping = loopEnabled_.load(); block.loopStart = loopStart_.load(); block.loopEnd = loopEnd_.load();
    const auto read = playbackReadBlock_.load(); const auto write = playbackWriteBlock_.load(std::memory_order_acquire);
    if (read != write && playbackRing_[read].generation == realtimePlaybackGeneration_) {
        const auto& current = playbackRing_[read];
        block.timelineFrame = current.timelineFrame + static_cast<int64_t>(realtimePlaybackOffset_);
        block.frame = std::max<int64_t>(0, block.timelineFrame);
        block.loopStart = current.loopBegin; block.loopEnd = current.loopFinish; block.looping = current.loopFinish > current.loopBegin;
        const unsigned available = current.frames - static_cast<unsigned>(realtimePlaybackOffset_);
        const auto next = (read + 1) % playbackRing_.size();
        if (available < frames && next != write && playbackRing_[next].generation == realtimePlaybackGeneration_) {
            block.jumpAt = available; block.jumpTo = playbackRing_[next].timelineFrame;
            block.jumpLoopStart = playbackRing_[next].loopBegin; block.jumpLoopEnd = playbackRing_[next].loopFinish;
        }
    }
    block.metronomeEnabled = block.metronomeEnabled || block.countingIn;
    block.beat = static_cast<double>(block.timelineFrame) / block.framesPerBeat;
    block.bar = static_cast<int64_t>(std::floor(block.beat / block.beatsPerBar));
    block.barBeat = block.beat - block.bar * block.beatsPerBar;
}

void MultitrackRecorder::renderPlayback(float* const* output, unsigned channels, unsigned frames) noexcept {
    if (calibrating_.load(std::memory_order_acquire)) {
        const unsigned cursor = calibrationCursor_.load(std::memory_order_acquire);
        const unsigned at = cursor >= frames ? cursor - frames : 0;
        for (unsigned f = 0; f < frames && at + f < 64; ++f)
            for (unsigned c = 0; c < std::min(2u, channels); ++c) output[c][f] += calibrationPulse(at + f);
    }
    acknowledgePlayback();
    if (playbackResetting_.load(std::memory_order_acquire)
        || (callbackReadinessValid_ && !callbackReady_)
        || immediateStop_.load(std::memory_order_acquire)
        || startingPlayback_.load(std::memory_order_acquire) || playbackBlockedForCapture_
        || !playbackPlaying_.load(std::memory_order_relaxed) || channels == 0) return;

    unsigned rendered = 0;
    while (rendered < frames) {
        size_t read = playbackReadBlock_.load(std::memory_order_relaxed);
        if (read == playbackWriteBlock_.load(std::memory_order_acquire)) {
            if (playbackEof_.load(std::memory_order_acquire)) {
                playbackPlaying_.store(false, std::memory_order_release);
                playbackPaused_.store(false, std::memory_order_release);
            } else {
                playbackUnderruns_.fetch_add(1, std::memory_order_relaxed);
                // Continuing capture against stalled accompaniment would silently
                // misalign takes. Preserve the take and report the underrun instead.
                if (recording()) {
                    recording_.store(false, std::memory_order_seq_cst);
                    finalizing_.store(true, std::memory_order_release);
                    playbackPlaying_.store(false, std::memory_order_release);
                }
            }
            return;
        }
        RingBlock& block = playbackRing_[read];
        if (block.generation != realtimePlaybackGeneration_) return;
        const unsigned available = block.frames - static_cast<unsigned>(realtimePlaybackOffset_);
        const unsigned count = std::min(frames - rendered, available);
        for (unsigned frame = 0; frame < count; ++frame) {
            const size_t source = realtimePlaybackOffset_ + frame;
            output[0][rendered + frame] += block.samples[source];
            if (channels > 1) output[1][rendered + frame] += block.samples[playbackBlockFrames_ + source];
        }
        rendered += count;
        realtimePlaybackOffset_ += count;
        playbackPositionFrame_.store(block.timelineFrame + static_cast<int64_t>(realtimePlaybackOffset_), std::memory_order_relaxed);
        if (realtimePlaybackOffset_ == block.frames) playbackPositionFrame_.store(block.nextTimelineFrame, std::memory_order_relaxed);
        if (automationPassActive_.load()) automationPositionFrame_.store(playbackPositionFrame_.load());
        if (realtimePlaybackOffset_ >= block.frames) {
            realtimePlaybackOffset_ = 0;
            playbackReadBlock_.store((read + 1) % playbackRing_.size(), std::memory_order_release);
        }
    }
}

bool MultitrackRecorder::createProject(const std::string& requested, std::string& error) {
    if (recording() || finalizing_.load()) { error = "stop recording before changing projects"; return false; }
    const std::string name = sanitizeFileName(requested.empty() ? "Recording" : requested);
    if (name.empty() || name == "." || name == ".." || name.size() > 128) { error = "choose a project name of at most 128 bytes"; return false; }
    std::string id = name;
    for (int copy = 2; fs::exists(joinPath(root_, id)); ++copy) id = name + "-" + std::to_string(copy);
    if (!makeDirectories(joinPath(joinPath(root_, id), "tracks"))
        || !makeDirectories(joinPath(joinPath(root_, id), "exports"))
        || !makeDirectories(joinPath(joinPath(joinPath(root_, id), "exports"), "stems"))) {
        error = "could not create the recording project"; return false;
    }
    playbackPlaying_.store(false, std::memory_order_release);
    playbackPaused_.store(false, std::memory_order_release);
    requestPlaybackReset(0);
    std::lock_guard<std::mutex> lock(stateMutex_);
    projectId_ = id; projectName_ = name; tracks_.clear(); lastError_.clear(); warning_.clear();
    storageWarning_.clear(); droppedBlocks_.store(0); playbackUnderruns_.store(0);
    recordingLimitReached_.store(false); queuePermille_.store(0); writeKbps_.store(0); writtenFrames_.store(0);
    projectSampleRate_ = sampleRate_.load();
    history_.clear(); historyHead_.clear(); pendingLoopActive_ = false; pendingStopFrame_.store(-1); retryProject_.clear(); calibrationResult_ = Json::object(); retryBacking_.store(false); ++revision_; projectSettings_ = Json::object(); publishSettingsUnlocked();
    writeFailed_ = false;
    Track input;
    input.id = uniqueId("track");
    input.name = "Processed Input";
    input.source = Source::Processed;
    input.armed = true;
    tracks_.push_back(std::move(input));
    makeDirectories(joinPath(joinPath(joinPath(joinPath(root_, id), "tracks"), tracks_.back().id), "takes"));
    initializeHistoryUnlocked("Project created");
    if (!saveProjectUnlocked()) { error = lastError_; return false; }
    refreshProjectsUnlocked();
    return true;
}

bool MultitrackRecorder::openProject(const std::string& id, std::string& error) {
    if (recording() || finalizing_.load()) { error = "stop recording before changing projects"; return false; }
    const std::string safe = sanitizeFileName(id);
    if (safe != id || safe.empty() || safe == "." || safe == ".." || fs::weakly_canonical(fs::path(root_) / safe).parent_path() != fs::weakly_canonical(fs::path(root_))) { error = "invalid project name"; return false; }
    std::string contents;
    if (!readFile(joinPath(joinPath(root_, safe), "project.json"), contents)) {
        error = "recording project was not found"; return false;
    }
    std::string parseError;
    const Json json = Json::parse(contents, &parseError);
    if (!parseError.empty() || json["format"].asString() != "pimfx-recording-project") {
        error = "recording project is invalid"; return false;
    }
    if (json["version"].asInt(1) > 6) { error = "this project needs a newer Pi-MFX recorder"; return false; }
    const double savedRate = json["sampleRate"].asDouble(-1);
    if (!std::isfinite(savedRate) || savedRate < 1 || savedRate > 1000000 || savedRate != sampleRate_.load(std::memory_order_acquire)) {
        error = "set the audio device to this project's sample rate before opening it";
        return false;
    }
    std::vector<Track> loaded;
    if (!parseTracks(json["tracks"], loaded, error)) return false;
    bool importedRecovery = false;
    std::string recoveredText;
    const std::string recoveredPath = joinPath(joinPath(root_, safe), "recovered.json");
    if (readFile(recoveredPath, recoveredText)) {
        std::string recoveredError;
        const Json recovered = Json::parse(recoveredText, &recoveredError);
        if (recoveredError.empty() && recovered["format"].asString() == "pimfx-recorder-recovery") {
            for (const Json& item : recovered["files"].items()) {
                const std::string trackId = item["trackId"].asString();
                for (Track& track : loaded) if (track.id == trackId) {
                    if (std::any_of(track.clips.begin(), track.clips.end(), [&](const Clip& clip) {
                        return clip.file == sanitizeFileName(item["file"].asString());
                    })) continue;
                    const int64_t frames = std::max<int64_t>(0, item["frames"].asInt64());
                    const int64_t loopFrames = recovered["loopFrames"].asInt64();
                    const int64_t step = loopFrames > 0 ? loopFrames : frames;
                    for (int64_t offset = 0; step > 0 && offset < frames; offset += step) {
                        Clip clip; clip.id = uniqueId("recovered"); clip.sourceTrack = track.id;
                        clip.file = sanitizeFileName(item["file"].asString());
                        clip.name = "Recovered recording";
                        clip.start = std::max<int64_t>(0, item["start"].asInt64()); clip.offset = offset;
                        clip.length = std::min(step, frames - offset);
                        clip.muted = recovered["mode"].asString() == "takes" && offset + step < frames;
                        const auto pair = track.options["group"].asString();
                        clip.group = pair.empty() ? "" : recovered["batch"].asString("recovered") + "-" + pair + "-" + std::to_string(offset / step);
                        if (track.source == Source::Raw || track.source == Source::Processed) {
                            const auto latency = recovered["latencyFrames"].asInt64();
                            if (loopFrames > 0) { clip.offset += latency; clip.length = std::max<int64_t>(0, std::min(clip.length, frames - clip.offset)); }
                            else if (recovered["mode"].asString() == "replace") {
                                clip.offset += std::min(latency, clip.length);
                                clip.length = std::max<int64_t>(0, std::min(recovered["replaceFrames"].asInt64(), clip.length - latency));
                            } else if (loopFrames == 0) {
                                const auto trim = std::max<int64_t>(0, latency - clip.start);
                                clip.start = std::max<int64_t>(0, clip.start - latency); clip.offset += std::min(trim, clip.length); clip.length -= std::min(trim, clip.length);
                            }
                        }
                        if (recovered["mode"].asString() == "replace") clip.length = std::min(clip.length, recovered["replaceFrames"].asInt64(clip.length));
                        if (loopFrames > 0 && recovered["mode"].asString() == "takes") {
                            clip.takeGroup = recovered["batch"].asString(); clip.takeLane = static_cast<unsigned>(offset / step);
                        }
                        if (recovered["mode"].asString() == "replace" && clip.length > 0) {
                            // Recovery stages into a local track vector; keep old
                            // ranges as muted take clips without touching tracks_.
                            if (recovered["keepTakes"].asBool()) {
                                std::vector<Clip> archived; unsigned lane = 0;
                                const auto set = recovered["takeSet"].asString(recovered["batch"].asString());
                                for (const auto& c : track.clips) {
                                    const auto a = std::max(c.start, clip.start), b = std::min(c.start + c.length, clip.start + clip.length);
                                    if (a >= b) continue;
                                    Clip old = c; old.id = uniqueId("recovered-take"); old.start = a; old.length = b - a;
                                    old.offset += c.reversed ? c.start + c.length - b : a - c.start;
                                    old.muted = true; old.link.clear(); old.takeGroup = set; lane = std::max(lane, old.takeLane + 1); archived.push_back(old);
                                }
                                replaceRangeUnlocked(loaded, track, clip.start, clip.length);
                                track.clips.insert(track.clips.end(), archived.begin(), archived.end()); clip.takeGroup = set; clip.takeLane = lane;
                            } else replaceRangeUnlocked(loaded, track, clip.start, clip.length);
                        }
                        if (clip.length > 0) track.clips.push_back(std::move(clip)); importedRecovery = true;
                    }
                }
            }
        }
    }
    playbackPlaying_.store(false, std::memory_order_release);
    playbackPaused_.store(false, std::memory_order_release);
    requestPlaybackReset(0);
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_ != safe) {
        droppedBlocks_.store(0); playbackUnderruns_.store(0); recordingLimitReached_.store(false);
        queuePermille_.store(0); writeKbps_.store(0); writtenFrames_.store(0);
    }
    storageWarning_.clear();
    const auto previousState = captureEditUnlocked("Project before open");
    const auto previousTree = history_; const auto previousHead = historyHead_; const auto previousRevision = revision_;
    const auto previousProject = projectId_, previousName = projectName_; const auto previousRate = projectSampleRate_;
    projectId_ = safe; projectName_ = json["name"].asString(safe); tracks_ = std::move(loaded);
    projectSampleRate_ = static_cast<unsigned>(json["sampleRate"].asInt());
    history_.clear(); historyHead_.clear(); pendingLoopActive_ = false; pendingStopFrame_.store(-1); retryProject_.clear(); calibrationResult_ = Json::object(); retryBacking_.store(false); ++revision_; projectSettings_ = json["settings"].isObject() ? json["settings"] : Json::object();
    publishSettingsUnlocked();
    if (!loadHistoryUnlocked(json, error)) {
        projectId_ = previousProject; projectName_ = previousName; projectSampleRate_ = previousRate;
        history_ = previousTree; historyHead_ = previousHead; revision_ = previousRevision; restoreEditUnlocked(previousState); return false;
    }
    lastError_.clear(); warning_.clear();
    rebuildWaveformsUnlocked();
    if (importedRecovery) {
        if (!saveProjectUnlocked()) { error = lastError_; return false; }
        removeFile(recoveredPath);
        recoveredFiles_.erase(std::remove_if(recoveredFiles_.begin(), recoveredFiles_.end(),
            [&](const std::string& item) { return item.rfind(safe + "/", 0) == 0; }), recoveredFiles_.end());
    }
    writeFailed_ = false;
    return true;
}

MultitrackRecorder::Track* MultitrackRecorder::findTrackUnlocked(const std::string& id) {
    for (Track& track : tracks_) if (track.id == id) return &track;
    return nullptr;
}

MultitrackRecorder::Clip* MultitrackRecorder::findClipUnlocked(const std::string& id, Track** owner) {
    for (Track& track : tracks_) for (Clip& clip : track.clips) if (clip.id == id) {
        if (owner) *owner = &track; return &clip;
    }
    return nullptr;
}

bool MultitrackRecorder::addTrack(const Json& payload, std::string& error) {
    if (recording() || finalizing_.load()) { error = "stop recording before adding tracks"; return false; }
    Source source;
    if (!parseSource(payload["source"].asString("processed"), source)) { error = "unknown recorder source"; return false; }
    if (!(availableMask_.load(std::memory_order_acquire) & sourceBit(source))) {
        error = std::string(sourceName(source)) + " source is not available"; return false;
    }
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_.empty()) { error = "create a recording project first"; return false; }
    if (tracks_.size() >= 16) { error = "a project can contain at most 16 tracks"; return false; }
    Track track; track.id = uniqueId("track"); track.source = source; track.armed = true;
    track.name = sanitizeFileName(payload["name"].asString(sourceName(source)));
    const std::string trackId = track.id;
    if (!makeDirectories(joinPath(joinPath(joinPath(joinPath(root_, projectId_), "tracks"), trackId), "takes"))) {
        error = "could not create the recorder track folder";
        return false;
    }
    tracks_.push_back(std::move(track));
    return true;
}

bool MultitrackRecorder::updateTrack(const Json& payload, std::string& error) {
    if (finalizing_.load()) { error = "wait for recording files to finish"; return false; }
    if (recording() && (payload.has("name") || payload.has("armed"))) {
        error = "stop recording before changing track names or arming";
        return false;
    }
    std::lock_guard<std::mutex> lock(stateMutex_);
    Track* track = findTrackUnlocked(payload["id"].asString());
    if (!track) { error = "recorder track was not found"; return false; }
    if (payload.has("name")) track->name = sanitizeFileName(payload["name"].asString());
    if (payload.has("armed")) track->armed = payload["armed"].asBool();
    if (payload.has("muted")) track->muted = payload["muted"].asBool();
    if (payload.has("solo")) track->solo = payload["solo"].asBool();
    if (!track->options["freezeTarget"].asString().empty()) {
        for (const auto& key : {"level", "pan", "muted", "solo", "armed", "source", "loopEnabled"})
            if (payload.has(key)) { error = "edit the frozen render strip or unfreeze the source"; return false; }
    }
    if (!track->options["freezeSource"].asString().empty() && payload["armed"].asBool()) { error = "unfreeze before recording on this track"; return false; }
    if (payload.has("level")) track->level = std::max(0.0f, std::min(1.5f, payload["level"].asFloat(1.0f)));
    if (payload.has("pan")) track->pan = std::max(-1.0f, std::min(1.0f, payload["pan"].asFloat()));
    for (const auto& key : {"mono", "group", "loopEnabled", "loopStart", "loopEnd"})
        if (payload.has(key)) track->options.set(key, payload[key]);
    if (track->options["loopEnabled"].asBool() && track->options["loopEnd"].asInt64() - track->options["loopStart"].asInt64() < std::max(1u, projectSampleRate_ / 20)) { error = "track loop must be at least 50 ms"; return false; }

    return true;
}

bool MultitrackRecorder::deleteTrack(const Json& payload, std::string& error) {
    if (!payload["confirmed"].asBool()) { error = "track deletion requires confirmation"; return false; }
    if (recording() || finalizing_.load()) { error = "stop recording before deleting tracks"; return false; }
    std::lock_guard<std::mutex> lock(stateMutex_);
    const std::string id = payload["id"].asString();
    const auto found = std::find_if(tracks_.begin(), tracks_.end(), [&](const Track& t) { return t.id == id; });
    if (found == tracks_.end()) { error = "recorder track was not found"; return false; }
    const fs::path projectTracks = fs::weakly_canonical(fs::path(joinPath(joinPath(root_, projectId_), "tracks")));
    const fs::path trackFolder = fs::weakly_canonical(projectTracks / id);
    if (trackFolder.parent_path() != projectTracks) { error = "invalid recorder track folder"; return false; }
    // Source audio can still be referenced by another track or undo history.
    // Removing a track changes the arrangement only; project deletion owns media cleanup.
    if (!found->options["freezeTarget"].asString().empty() || !found->options["freezeSource"].asString().empty()) {
        error = "unfreeze this track before removing it"; return false;
    }
    tracks_.erase(found);
    requestPlaybackReset(playbackPositionFrame_.load(std::memory_order_relaxed));
    return true;
}

bool MultitrackRecorder::editClip(const std::string& operation, const Json& payload, std::string& error) {
    if (recording() || finalizing_.load()) { error = "stop recording before editing clips"; return false; }
    std::lock_guard<std::mutex> lock(stateMutex_);
    Track* owner = nullptr;
    Clip* clip = findClipUnlocked(payload["id"].asString(), &owner);
    if (!clip || !owner) { error = "recording clip was not found"; return false; }
    if (!owner->options["freezeTarget"].asString().empty() || !owner->options["freezeSource"].asString().empty()) {
        error = "unfreeze this track before editing its audio"; return false;
    }
    if (clip->locked) {
        bool unlockOnly = operation == "set" && payload.has("locked") && !payload["locked"].asBool();
        for (const auto& member : payload.members()) if (member.first != "id" && member.first != "revision" && member.first != "projectId" && member.first != "locked") unlockOnly = false;
        if (!unlockOnly) { error = "unlock the clip before editing it"; return false; }
    }
    const bool sharedAudioEdit = operation == "trim" || operation == "fades" || (operation == "set"
        && (payload.has("offset") || payload.has("length") || payload.has("fadeIn") || payload.has("fadeOut")
            || payload.has("fadeCurve") || payload.has("gain") || payload.has("name")));
    if (sharedAudioEdit) {
        const auto anchor = clip->link.empty() ? clip->id : clip->link;
        for (const auto& t : tracks_) for (const auto& c : t.clips)
            if ((c.id == anchor || c.link == anchor) && c.locked) {
                error = "unlock linked clips before changing shared audio"; return false;
            }
    }
    if (operation == "delete") {
        if (!payload["confirmed"].asBool()) { error = "clip deletion requires confirmation"; return false; }
        const std::string id = clip->id;
        owner->clips.erase(std::remove_if(owner->clips.begin(), owner->clips.end(),
            [&](const Clip& candidate) { return candidate.id == id; }), owner->clips.end());
    } else if (operation == "set") {
        recorder_wave::Reader source(clipPath(*owner, *clip));
        const int64_t fileFrames = source ? source.frames : 0;
        const int64_t offset = std::max<int64_t>(0, payload["offset"].asInt64(clip->offset));
        const int64_t length = std::max<int64_t>(1, payload["length"].asInt64(clip->length));
        if ((payload.has("offset") || payload.has("length") || payload.has("start"))
            && (fileFrames <= 0 || offset > fileFrames || length > fileFrames - offset)) {
            error = "clip range exceeds its recorded take"; return false;
        }
        clip->start = std::max<int64_t>(0, payload["start"].asInt64(clip->start));
        clip->offset = offset; clip->length = length;
        clip->fadeIn = std::max<int64_t>(0, std::min(length, payload["fadeIn"].asInt64(clip->fadeIn)));
        clip->fadeOut = std::max<int64_t>(0, std::min(length, payload["fadeOut"].asInt64(clip->fadeOut)));
        if (payload.has("fadeCurve")) clip->fadeCurve = payload["fadeCurve"].asString() == "equal-power" ? "equal-power" : "linear";
        if (payload.has("name")) clip->name = payload["name"].asString().substr(0, 128);
        if (payload.has("gain")) clip->gain = std::max(0.0f, std::min(1000000.0f, payload["gain"].asFloat(1.0f)));
        if (payload.has("muted")) clip->muted = payload["muted"].asBool();
        if (payload.has("locked")) clip->locked = payload["locked"].asBool();
    } else if (operation == "move") {
        clip->start = std::max<int64_t>(0, payload["start"].asInt64(clip->start));
        if (payload.has("track")) {
            Track* target = findTrackUnlocked(payload["track"].asString());
            if (!target) { error = "destination track was not found"; return false; }
            if (!target->options["freezeTarget"].asString().empty() || !target->options["freezeSource"].asString().empty()) { error = "unfreeze the destination track before moving audio into it"; return false; }
            if (target != owner) {
                Clip moved = *clip;
                if (moved.sourceTrack.empty()) moved.sourceTrack = owner->id;
                const std::string id = clip->id;
                owner->clips.erase(std::remove_if(owner->clips.begin(), owner->clips.end(),
                    [&](const Clip& c) { return c.id == id; }), owner->clips.end());
                target->clips.push_back(std::move(moved));
            }
        }
    } else if (operation == "duplicate" || operation == "repeat") {
        const int count = operation == "repeat" ? std::max(1, std::min(128, payload["count"].asInt(1))) : 1;
        size_t clipCount = 0; for (const auto& track : tracks_) clipCount += track.clips.size();
        if (clipCount + count > 2048) { error = "project clip limit reached (2048)"; return false; }
        const Clip original = *clip;
        const int64_t first = std::max<int64_t>(0, payload["start"].asInt64(original.start + original.length));
        for (int i = 0; i < count; ++i) {
            Clip copy = original; copy.id = uniqueId("clip"); copy.start = first + original.length * i;
            copy.link = payload["linked"].asBool() ? (original.link.empty() ? original.id : original.link) : "";
            owner->clips.push_back(std::move(copy));
        }
    } else if (operation == "trim") {
        const int64_t trimStart = std::max<int64_t>(0, payload["trimStart"].asInt64());
        const int64_t trimEnd = std::max<int64_t>(0, payload["trimEnd"].asInt64());
        if (trimStart + trimEnd >= clip->length) { error = "trim would remove the whole clip"; return false; }
        clip->start += trimStart; clip->offset += clip->reversed ? trimEnd : trimStart; clip->length -= trimStart + trimEnd;
        clip->fadeIn = std::min(clip->fadeIn, clip->length); clip->fadeOut = std::min(clip->fadeOut, clip->length);
    } else if (operation == "fades") {
        clip->fadeIn = std::max<int64_t>(0, std::min(clip->length, payload["fadeIn"].asInt64()));
        clip->fadeOut = std::max<int64_t>(0, std::min(clip->length, payload["fadeOut"].asInt64()));
    } else if (operation == "split") {
        const int64_t position = payload["position"].asInt64();
        if (position <= clip->start || position >= clip->start + clip->length) {
            error = "split position must be inside the clip"; return false;
        }
        const int64_t left = position - clip->start;
        Clip right = *clip; right.id = uniqueId("clip"); right.start = position;
        right.length -= left;
        if (clip->reversed) clip->offset += right.length;
        else right.offset += left;
        right.fadeIn = 0; right.fadeOut = std::min(right.fadeOut, right.length);
        clip->length = left; clip->fadeOut = 0; clip->fadeIn = std::min(clip->fadeIn, left);
        // A split creates independent ranges; unchanged repeats keep their
        // existing audio rather than inheriting only the shortened left half.
        right.link.clear(); clip->link.clear();
        for (auto& t : tracks_) for (auto& c : t.clips) if (c.link == clip->id) c.link.clear();
        owner->clips.push_back(std::move(right));
    } else { error = "unknown clip edit"; return false; }
    if (!(operation == "set" && (payload.has("muted") || payload.has("locked"))) && operation != "delete" && operation != "duplicate" && operation != "repeat" && operation != "split") {
        const Clip* current = findClipUnlocked(payload["id"].asString());
        if (current) {
            Clip master = *current;
            if (!master.link.empty()) {
                Clip* anchor = findClipUnlocked(master.link);
                if (anchor) {
                    const auto at = anchor->start; const auto id = anchor->id; const auto group = anchor->group; const bool muted = anchor->muted, locked = anchor->locked;
                    *anchor = master; anchor->start = at; anchor->id = id; anchor->group = group; anchor->muted = muted; anchor->locked = locked; anchor->link.clear(); master = *anchor;
                }
            }
            for (auto& t : tracks_) for (auto& linked : t.clips) if (linked.link == master.id) {
                const auto id = linked.id, link = linked.link; const auto at = linked.start; const auto group = linked.group; const bool muted = linked.muted, locked = linked.locked;
                linked = master; linked.id = id; linked.link = link; linked.start = at; linked.group = group; linked.muted = muted; linked.locked = locked;
            }
        }
    }
    size_t totalClips = 0;
    for (const Track& track : tracks_) for (const Clip& candidate : track.clips) {
        if (++totalClips > 2048) { error = "project clip limit reached (2048)"; return false; }
        if (candidate.start > static_cast<int64_t>(projectSampleRate_) * 86400 - candidate.length) {
            error = "the recorder timeline is limited to 24 hours"; return false;
        }
    }
    rebuildWaveformsUnlocked();
    requestPlaybackReset(playbackPositionFrame_.load(std::memory_order_relaxed));
    return true;
}

bool MultitrackRecorder::startRecording(const Json& payload, std::string& error) {
    if (recording() || finalizing_.load()) { error = "recorder is already active"; return false; }
    if (ring_.empty()) { error = "recorder audio buffers are not ready"; return false; }
    immediateStop_.store(false, std::memory_order_release);
    resetAfterRecording_.store(false);
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectSampleRate_ != sampleRate_.load()) {
        for (const auto& track : tracks_) if (!track.clips.empty()) {
            error = "the recording project sample rate does not match the audio device";
            return false;
        }
        projectSampleRate_ = sampleRate_.load();
    }
    if (projectSettings_["isTemplate"].asBool()) { error = "use Save As or New From Template before recording into this template"; return false; }
    if (exporting_.load()) { error = "finish or cancel export before recording"; return false; }
    if (!historyRoomUnlocked(error)) return false;
    if (writeFailed_ || fileExists(joinPath(joinPath(root_, projectId_), "recovered.json"))) {
        error = "recording recovery data is pending; restart Pi-MFX to recover the failed take before recording again";
        return false;
    }
    if (projectSettings_["audition"]["tracks"].isArray()) { error = "end take audition before recording"; return false; }
    lastError_.clear();
    if (projectId_.empty()) { error = "create a recording project first"; return false; }
    pendingLoopActive_ = false; publishSettingsUnlocked();
    beforeRecording_ = captureEditUnlocked("Recording"); pendingStopFrame_.store(-1);
    hiddenLayers_.fill(false); layerRedo_.clear(); recordBatchId_ = uniqueId("recording");
    postRollRemaining_.store(-1);
    recordingLatency_ = std::max<int64_t>(0, projectSettings_["latencyFrames"].asInt64());
    recordMode_ = payload["mode"].asString(loopEnabled_.load() ? projectSettings_["loopRecordMode"].asString("layers") : "overdub");
    if (recordMode_ != "overdub" && recordMode_ != "layers" && recordMode_ != "takes" && recordMode_ != "replace") {
        error = "unknown recording mode"; return false;
    }
    if ((recordMode_ == "layers" || recordMode_ == "takes") && !loopEnabled_.load()) {
        error = "enable a loop region before loop recording"; return false;
    }
    if (payload["playBacking"].asBool()) {
        if (!(availableMask_.load(std::memory_order_acquire) & sourceBit(Source::Backing))) {
            error = "backing-track capture is not available";
            return false;
        }
        Track* inputTrack = nullptr;
        for (Track& track : tracks_) if (track.source == Source::Processed) { inputTrack = &track; break; }
        if (!inputTrack) for (Track& track : tracks_) if (track.source == Source::Raw) { inputTrack = &track; break; }
        if (!inputTrack) {
            if (tracks_.size() >= 16) { error = "a project can contain at most 16 tracks"; return false; }
            Track track;
            track.id = uniqueId("track");
            track.name = "Processed Input";
            track.source = Source::Processed;
            track.armed = true;
            tracks_.push_back(std::move(track));
        } else {
            inputTrack->armed = true;
        }
        Track* backingTrack = nullptr;
        for (Track& track : tracks_) if (track.source == Source::Backing) { backingTrack = &track; break; }
        if (!backingTrack) {
            if (tracks_.size() >= 16) { error = "a project can contain at most 16 tracks"; return false; }
            Track track;
            track.id = uniqueId("track");
            track.name = "Backing Track";
            track.source = Source::Backing;
            track.armed = true;
            tracks_.push_back(std::move(track));
        } else {
            backingTrack->armed = true;
        }
        if (!saveProjectUnlocked()) { error = lastError_; return false; }
    }
    uint32_t mask = 0;
    for (const Track& track : tracks_) if (track.armed) mask |= sourceBit(track.source);
    mask &= availableMask_.load(std::memory_order_acquire);
    if (mask == 0) { error = "arm at least one available track"; return false; }
    if (!saveProjectUnlocked()) { error = lastError_; return false; }
    const std::string tracksRoot = joinPath(joinPath(root_, projectId_), "tracks");
    makeDirectories(tracksRoot); activeFiles_.clear();
    const std::string from = payload["from"].asString("playhead");
    recordStartFrame_ = from == "start" || payload["playBacking"].asBool() ? 0
        : from == "end" ? timelineFramesUnlocked()
        : playbackPositionFrame_.load(std::memory_order_relaxed);
    if (payload.has("recordFrame")) recordStartFrame_ = std::max<int64_t>(0, payload["recordFrame"].asInt64());
    replaceRecording_ = recordMode_ == "replace";
    recordLoopFrames_ = recordMode_ == "overdub" || replaceRecording_ ? 0 : loopEnd_.load() - loopStart_.load();
    if (recordLoopFrames_ > 0) recordStartFrame_ = loopStart_.load();
    replaceFrames_ = 0; preservePunchTakes_ = replaceRecording_ && payload["keepTakes"].asBool(); recordTakeSet_ = recordBatchId_;
    if (replaceRecording_) {
        recordStartFrame_ = payload["rangeStart"].asInt64(); replaceFrames_ = payload["rangeEnd"].asInt64() - recordStartFrame_;
        if (replaceFrames_ <= 0 || recordStartFrame_ + replaceFrames_ > int64_t(projectSampleRate_) * 86400) { error = "choose a nonempty replacement range"; return false; }
    }
    if (preservePunchTakes_) {
        for (const auto& t : tracks_) if (t.armed) for (const auto& c : t.clips)
            if (!c.takeGroup.empty() && c.start == recordStartFrame_ && c.length == replaceFrames_) recordTakeSet_ = c.takeGroup;
    }
    if (recordLoopFrames_ > 0 && recordLoopFrames_ <= recordingLatency_ + 4 * int64_t(maxFrames_)) { error = "the loop must be longer than recording latency plus four audio blocks"; return false; }
    size_t replacementClips = 0;
    for (const auto& track : tracks_) {
        if (track.armed && track.options["loopEnabled"].asBool()) { error = "turn off the independent loop on armed tracks before recording; other tracks can keep looping"; return false; }
        for (const auto& clip : track.clips) {
            if (!replaceRecording_ || !track.armed || clip.start + clip.length <= recordStartFrame_ || clip.start >= recordStartFrame_ + replaceFrames_) { ++replacementClips; continue; }
            if (clip.locked) { error = "unlock clips in the replacement range first"; return false; }
            replacementClips += (clip.start < recordStartFrame_ ? 1 : 0) + (clip.start + clip.length > recordStartFrame_ + replaceFrames_ ? 1 : 0) + (preservePunchTakes_ ? 1 : 0);
            if (preservePunchTakes_ && clip.takeLane >= 127) { error = "punch take limit reached (128)"; return false; }
        }
        if (replaceRecording_ && track.armed) ++replacementClips;
    }
    if (replacementClips > 2048) { error = "replacement would exceed the project clip limit"; return false; }

    // A regular overdub has a linear timeline. Loop recording is explicit.
    if (recordLoopFrames_ == 0 && loopEnabled_.load()) {
        error = "choose loop layers/takes, or turn looping off for a linear overdub"; return false;
    }
    size_t clips = 0, armed = 0;
    for (const Track& track : tracks_) { clips += track.clips.size(); if (track.armed && (mask & sourceBit(track.source))) ++armed; }
    const size_t passes = replaceRecording_ ? 1 : std::min<size_t>(128, clips < 2048 && armed > 0 ? (2048 - clips) / armed : 0);
    if (passes == 0) { error = "project clip limit reached (2048)"; return false; }
    recordFrameLimit_ = std::min<int64_t>(std::numeric_limits<uint32_t>::max() - 128u,
        static_cast<int64_t>(projectSampleRate_) * 86400 - recordStartFrame_);
    if (recordLoopFrames_ > 0) recordFrameLimit_ = std::min(recordFrameLimit_, recordLoopFrames_ * static_cast<int64_t>(passes));
    if (replaceRecording_) recordFrameLimit_ = std::min(recordFrameLimit_, replaceFrames_ + recordingLatency_ + static_cast<int64_t>(projectSettings_["postRollSeconds"].asDouble() * projectSampleRate_));
    if (recordFrameLimit_ <= 0) { error = "there is no recording time left at this timeline position"; return false; }
    for (size_t i = 0; i < tracks_.size(); ++i) {
        if (!tracks_[i].armed || !(mask & sourceBit(tracks_[i].source))) continue;
        ActiveFile file; file.track = i;
        file.relative = uniqueId("take") + ".wav";
        const std::string takesRoot = joinPath(joinPath(tracksRoot, tracks_[i].id), "takes");
        if (!makeDirectories(takesRoot)) { error = "could not create the recorder take folder"; activeFiles_.clear(); return false; }
        file.path = joinPath(takesRoot, file.relative);
        file.stream.open(file.path, std::ios::binary | std::ios::trunc);
        if (!file.stream) { error = "could not create recorder take"; activeFiles_.clear(); return false; }
        file.format.rate = projectSampleRate_;
        const std::string encoding = projectSettings_["recordingFormat"].asString("pcm16");
        file.format.bits = encoding == "float32" ? 32 : encoding == "pcm24" ? 24 : 16;
        file.format.floating = encoding == "float32";
        file.format.channels = tracks_[i].options["mono"].asBool(tracks_[i].source == Source::Raw) ? 1 : 2;
        recordFrameLimit_ = std::min<int64_t>(recordFrameLimit_, file.format.limit());
        recorder_wave::header(file.stream, file.format, 0); activeFiles_.push_back(std::move(file));
    }
    writtenFrames_.store(0); droppedBlocks_.store(0); writeKbps_.store(0); queuePermille_.store(0);
    storageWarning_.clear();
    recordingLimitReached_.store(false, std::memory_order_relaxed);
    const int64_t countIn = payload["overdub"].asBool() ? static_cast<int64_t>(std::llround(
        projectSettings_["countInBars"].asInt() * projectSettings_["beatsPerBar"].asInt(4)
        * 60.0 * projectSampleRate_ / projectSettings_["bpm"].asDouble(120)
        * 4.0 / projectSettings_["beatUnit"].asInt(4))) : 0;
    const int64_t preRoll = payload["overdub"].asBool() ? static_cast<int64_t>(projectSettings_["preRollBars"].asInt() * projectSettings_["beatsPerBar"].asInt(4) * 60.0 * projectSampleRate_ / projectSettings_["bpm"].asDouble(120) * 4.0 / projectSettings_["beatUnit"].asInt(4)) : 0;
    const int64_t leadIn = std::max(countIn, preRoll);
    countInFrames_ = countIn;
    captureFrames_.store(-leadIn, std::memory_order_relaxed);
    armedMask_.store(mask, std::memory_order_release);
    finalizing_.store(false, std::memory_order_release);
    if (!saveRecoveryUnlocked()) {
        activeFiles_.clear();
        armedMask_.store(0, std::memory_order_release);
        error = lastError_;
        return false;
    }
    if (immediateStop_.load(std::memory_order_acquire)) {
        for (auto& file : activeFiles_) { file.stream.close(); removeFile(file.path); }
        activeFiles_.clear(); armedMask_.store(0); removeFile(joinPath(joinPath(root_, projectId_), "recovery.json"));
        error = "recording start was cancelled by Stop"; return false;
    }
    retryPayload_ = payload; retryPayload_.set("recordFrame", recordStartFrame_); retryProject_ = projectId_; retryBacking_.store(payload["playBacking"].asBool());
    if (payload["overdub"].asBool() || recordLoopFrames_ > 0) {
        startingPlayback_.store(true, std::memory_order_release);
        playbackPaused_.store(false, std::memory_order_release);
        requestPlaybackReset(recordStartFrame_ - leadIn);
        playbackPlaying_.store(true, std::memory_order_release);
    }
    backingReady_.store(!payload["playBacking"].asBool(), std::memory_order_release);
    recording_.store(true, std::memory_order_release);
    startingPlayback_.store(false, std::memory_order_release);
    wake_.notify_one();
    return true;
}

bool MultitrackRecorder::stopRecording(std::string& error, bool force) {
    if (!recording()) { error = "recorder is not recording"; return false; }
    const auto tail = static_cast<int64_t>(std::llround(projectSettings_["postRollSeconds"].asDouble() * sampleRate_.load()));
    if (!force && tail > 0 && postRollRemaining_.load() < 0) { postRollRemaining_.store(tail, std::memory_order_release); return true; }
    recording_.store(false, std::memory_order_seq_cst);
    playbackPlaying_.store(false, std::memory_order_release);
    finalizing_.store(true, std::memory_order_release);
    wake_.notify_one(); return true;
}

bool MultitrackRecorder::deleteProject(const Json& payload, std::string& error) {
    if (!payload["confirmed"].asBool()) { error = "project deletion requires confirmation"; return false; }
    if (recording() || finalizing_.load()) { error = "stop recording before deleting a project"; return false; }
    const std::string id = sanitizeFileName(payload["id"].asString());
    const fs::path target = fs::weakly_canonical(fs::path(joinPath(root_, id)));
    const fs::path base = fs::weakly_canonical(fs::path(root_));
    if (target.parent_path() != base || !fs::is_directory(target)) { error = "recording project was not found"; return false; }
    {
        std::lock_guard<std::mutex> lock(stateMutex_);
        for (const auto& lease : exportLeases_) {
            const auto relative = fs::path(lease.first).lexically_relative(target);
            if (!relative.empty() && *relative.begin() != "..") { error = "wait for this project's export to finish before deleting it"; return false; }
        }
    }
    playbackPlaying_.store(false, std::memory_order_release);
    playbackPaused_.store(false, std::memory_order_release);
    requestPlaybackReset(0);
    std::error_code ec; fs::remove_all(target, ec);
    if (ec) { error = "could not delete the recording project"; return false; }
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_ == id) {
        projectId_.clear(); projectName_.clear(); tracks_.clear(); history_.clear(); historyHead_.clear();
        projectSettings_ = Json::object(); publishSettingsUnlocked(); ++revision_;
    }
    refreshProjectsUnlocked(); return true;
}

std::string MultitrackRecorder::clipPath(const Track& track, const Clip& clip) const {
    return joinPath(joinPath(joinPath(joinPath(joinPath(root_, projectId_), "tracks"),
        clip.sourceTrack.empty() ? track.id : clip.sourceTrack), "takes"), clip.file);
}

MultitrackRecorder::EditState MultitrackRecorder::captureEditUnlocked(const std::string& label) const {
    return {tracks_, projectSettings_, label};
}

void MultitrackRecorder::restoreEditUnlocked(const EditState& edit) {
    tracks_ = edit.tracks; projectSettings_ = edit.settings; pendingLoopActive_ = false; publishSettingsUnlocked();
}

void MultitrackRecorder::publishSettingsUnlocked() {
    const double bpm = projectSettings_["bpm"].asDouble(120);
    projectSettings_.set("bpm", std::isfinite(bpm) ? std::max(30.0, std::min(300.0, bpm)) : 120.0);
    projectSettings_.set("beatsPerBar", std::max(1, std::min(32, projectSettings_["beatsPerBar"].asInt(4))));
    const int unit = projectSettings_["beatUnit"].asInt(4);
    projectSettings_.set("beatUnit", unit == 2 || unit == 4 || unit == 8 || unit == 16 ? unit : 4);
    projectBpmMilli_.store(static_cast<uint32_t>(projectSettings_["bpm"].asDouble() * 1000), std::memory_order_relaxed);
    projectBeats_.store(projectSettings_["beatsPerBar"].asInt(), std::memory_order_relaxed);
    projectBeatUnit_.store(projectSettings_["beatUnit"].asInt(), std::memory_order_relaxed);
    projectSettings_.set("countInBars", std::max(0, std::min(4, projectSettings_["countInBars"].asInt())));
    projectCountInBars_.store(projectSettings_["countInBars"].asInt());
    projectSettings_.set("loopRecordMode", projectSettings_["loopRecordMode"].asString() == "takes" ? "takes" : "layers");
    const int64_t limit = static_cast<int64_t>(projectSampleRate_) * 86400;
    const int64_t minimumLoop = std::max(1u, projectSampleRate_ / 20);
    const int64_t start = std::max<int64_t>(0, std::min(limit - minimumLoop, projectSettings_["loopStart"].asInt64()));
    const int64_t end = std::max<int64_t>(start + minimumLoop, std::min(limit, projectSettings_["loopEnd"].asInt64(projectSampleRate_ * 8)));
    const std::string monitor = projectSettings_["monitor"].asString("auto");
    monitorMode_.store(monitor == "off" ? 1 : monitor == "on" ? 2 : 0);
    clickLevel_.store(static_cast<unsigned>(std::max(0., std::min(2., projectSettings_["clickLevel"].asDouble(1))) * 1000));
    const int division = projectSettings_["clickSubdivision"].asInt(1);
    clickSubdivision_.store(division == 2 || division == 4 ? division : 1);
    clickRecordingOnly_.store(projectSettings_["clickRecordingOnly"].asBool());
    projectSettings_.set("preRollBars", std::max(0, std::min(4, projectSettings_["preRollBars"].asInt())));
    projectSettings_.set("postRollSeconds", std::max(0., std::min(10., projectSettings_["postRollSeconds"].asDouble())));
    projectSettings_.set("latencyFrames", std::max<int64_t>(0, std::min<int64_t>(projectSampleRate_ * 2, projectSettings_["latencyFrames"].asInt64())));
    projectSettings_.set("loopStart", start); projectSettings_.set("loopEnd", end);
    loopStart_.store(start, std::memory_order_relaxed); loopEnd_.store(end, std::memory_order_relaxed);
    loopEnabled_.store(projectSettings_["loopEnabled"].asBool(), std::memory_order_release);
}

bool MultitrackRecorder::settingsCommand(const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (projectId_.empty()) { error = "open a recording project first"; return false; }
    const auto oldStart = loopStart_.load(), oldEnd = loopEnd_.load(); const bool oldEnabled = loopEnabled_.load();
    for (const auto& key : {"bpm", "beatsPerBar", "beatUnit", "countInBars", "loopEnabled", "loopStart", "loopEnd", "loopRecordMode", "recordingFormat", "exportFormat", "latencyFrames", "preRollBars", "postRollSeconds", "monitor", "clickLevel", "clickSubdivision", "clickRecordingOnly", "overdubFeedback", "equalPowerFades", "quantizedLoop", "punchStart", "punchEnd", "controlTrack", "tuning", "notes"})
        if (payload.has(key)) projectSettings_.set(key, payload[key]);
    if ((payload.has("notes") && (!payload["notes"].isString() || payload["notes"].asString().size() > 4096)) || (payload.has("tuning") && (!payload["tuning"].isString() || payload["tuning"].asString().size() > 128))) { error = "recording notes support 4096 bytes and tuning 128 bytes"; return false; }
    if ((payload.has("punchStart") || payload.has("punchEnd")) && projectSettings_["punchEnd"].asInt64() <= projectSettings_["punchStart"].asInt64()) { error = "punch end must follow punch start"; return false; }
    if (payload.has("controlTrack") && !payload["controlTrack"].asString().empty() && !findTrackUnlocked(payload["controlTrack"].asString())) { error = "controller track not found"; return false; }
    if (projectSettings_["loopEnd"].asInt64() <= projectSettings_["loopStart"].asInt64()) {
        error = "loop end must be after loop start"; return false;
    }
    if (projectSettings_["loopEnabled"].asBool()
        && projectSettings_["loopEnd"].asInt64() - projectSettings_["loopStart"].asInt64() < std::max(1u, projectSampleRate_ / 20)) {
        error = "a loop must be at least 50 milliseconds long"; return false;
    }
    if (payload.has("markers")) {
        if (!payload["markers"].isArray() || payload["markers"].size() > 256) { error = "a project supports up to 256 markers"; return false; }
        Json markers = Json::array(); std::vector<Json> sorted;
        for (const auto& marker : payload["markers"].items()) {
            const double frame = marker["frame"].asDouble(-1);
            if (!std::isfinite(frame) || frame < 0 || frame > double(projectSampleRate_) * 86400) { error = "invalid marker position"; return false; }
            Json next = marker;
            next.set("id", marker["id"].asString().empty() ? uniqueId("marker") : marker["id"].asString());
            next.set("name", marker["name"].asString("Marker").substr(0, 128)); sorted.push_back(next);
        }
        std::sort(sorted.begin(), sorted.end(), [](const Json& a, const Json& b) { return a["frame"].asDouble() < b["frame"].asDouble(); });
        for (auto& marker : sorted) markers.push(marker); projectSettings_.set("markers", markers);
    }
    publishSettingsUnlocked();
    if (playing() && projectSettings_["quantizedLoop"].asBool() && (payload.has("loopStart") || payload.has("loopEnd") || payload.has("loopEnabled"))) {
        const double bar = 60.0 * projectSampleRate_ / projectSettings_["bpm"].asDouble(120) * 4 / projectSettings_["beatUnit"].asInt(4) * projectSettings_["beatsPerBar"].asInt(4);
        pendingLoopAt_ = static_cast<int64_t>((std::floor(std::max(playbackPositionFrame_.load(), workerPlaybackFrame_) / bar) + 1) * bar);
        if (oldEnabled) pendingLoopAt_ = std::min(pendingLoopAt_, oldEnd);
        pendingLoop_ = projectSettings_; pendingLoopActive_ = true;
        loopStart_.store(oldStart); loopEnd_.store(oldEnd); loopEnabled_.store(oldEnabled); return true;
    }
    requestPlaybackReset(playbackPositionFrame_.load(std::memory_order_relaxed));
    return true;
}

bool MultitrackRecorder::command(const std::string& name, const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> transaction(commandMutex_);
    if (name == "automation/perform") return automationPerform(payload, error);
    if (automationPassActive_.load() && name != "playback/stop" && name != "playback/pause" && name != "record/stop") { error = "finish or cancel the automation pass before other edits"; return false; }
    if (name == "project/open" || name == "project/new" || name == "project/delete") { std::lock_guard<std::mutex> lock(stateMutex_); discardAudioPreviewUnlocked(true); }
    if (name == "calibration/cancel") { calibrating_.store(false); calibrationReady_.store(false); return true; }
    if (name == "calibration/release") {
        if (calibrating_.load() || calibrationReady_.load()) { error = "finish or cancel the measurement first"; return false; }
        calibrationMonitorHold_.store(false); return true;
    }
    if (name == "calibration/start") {
        if (recording() || playing() || finalizing_.load() || calibrating_.load() || calibrationReady_.load() || calibrationInput_.empty()) { error = "stop playback and recording before measuring latency"; return false; }
        if (calibrationWriting_.load(std::memory_order_seq_cst)) { error = "input is still finishing; retry measurement"; return false; }
        std::lock_guard<std::mutex> lock(stateMutex_);
        std::fill(calibrationInput_.begin(), calibrationInput_.end(), 0); calibrationCursor_.store(0);
        calibrationResult_ = Json::object(); calibrationMonitorHold_.store(true); calibrating_.store(true, std::memory_order_release); return true;
    }
    if ((recording() || finalizing_.load()) && name.rfind("project/", 0) == 0 && name != "project/settings") { error = "finish recording before project operations"; return false; }
    if (calibrating_.load() || calibrationReady_.load()) { error = "finish or cancel latency measurement first"; return false; }
    if (calibrationMonitorHold_.load() && (name == "record/start" || name == "record/retry" || name == "playback/play")) { error = "disconnect the loopback cable and restore input monitoring in Latency measurement first"; return false; }
    if ((name == "undo" || name == "record/layer-undo") && recording()) return liveLayerCommand(false, error);
    if ((name == "redo" || name == "record/layer-redo") && recording()) return liveLayerCommand(true, error);
    if (name == "record/keep") { std::lock_guard<std::mutex> lock(stateMutex_); retryProject_.clear(); retryBacking_.store(false); return true; }
    if (name == "record/retry") {
        if (recording() || finalizing_.load() || retryProject_ != projectId_ || (historyNodeUnlocked(historyHead_) == nullptr || historyNodeUnlocked(historyHead_)->parent.empty() || historyNodeUnlocked(historyHead_)->label != "Recording")) { error = "retry is available immediately after a completed recording"; return false; }
        { std::lock_guard<std::mutex> lock(stateMutex_); if (!historyRoomUnlocked(error)) return false; }
        if (!historyCommand(false, error)) return false;
        return startRecording(retryPayload_, error);
    }
    for (const auto& key : {"start", "offset", "length", "position", "frame", "trimStart", "trimEnd", "fadeIn", "fadeOut", "loopStart", "loopEnd", "end", "duration", "latencyFrames", "recordFrame", "rangeStart", "rangeEnd", "sourceStart", "punchStart", "punchEnd"}) {
        if (!payload.has(key)) continue;
        const double value = payload[key].asDouble(-1);
        if (!payload[key].isNumber() || !std::isfinite(value) || value < 0
            || value > static_cast<double>(sampleRate_.load()) * 86400) {
            error = std::string("invalid recorder frame range: ") + key; return false;
        }
    }
    for (const auto& key : {"bpm", "beatsPerBar", "beatUnit", "countInBars", "count", "gain", "level", "pan", "seconds", "preRollBars", "postRollSeconds", "clickLevel", "clickSubdivision", "overdubFeedback"}) {
        if (!payload.has(key)) continue;
        const double value = payload[key].asDouble();
        const double maximum = std::string(key) == "seconds" ? 86400.0 : std::string(key) == "gain" ? 1000000.0 : 1000.0;
        if (!payload[key].isNumber() || !std::isfinite(value) || value < -1 || value > maximum) {
            error = std::string("invalid recorder value: ") + key; return false;
        }
    }
    if (payload.has("delta") && (!payload["delta"].isNumber() || !std::isfinite(payload["delta"].asDouble()) || std::abs(payload["delta"].asDouble()) > double(sampleRate_.load()) * 86400)) { error = "invalid timeline movement"; return false; }
    const bool analysis = name == "production/analyze" || name == "production/process-preview" || name == "production/process-discard";
    const bool editing = !analysis && (name.rfind("clip/", 0) == 0 || name.rfind("track/", 0) == 0
        || name == "project/settings" || name.rfind("selection/", 0) == 0 || name.rfind("production/", 0) == 0 || name == "project/restore" || name == "project/relink" || name == "project/render-loop");
    const bool history = name == "undo" || name == "redo" || name.rfind("history/", 0) == 0;
    if (editing && name != "production/take-audition" && name != "production/take-audition-end" && name != "production/take-choose") {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (projectSettings_["audition"]["tracks"].isArray()) { error = "end take audition before editing the arrangement or mixer"; return false; }
    }
    if ((editing || history) && finalizing_.load()) {
        error = "wait for recording files to finish"; return false;
    }
    if ((editing || history) && (recording() || finalizing_.load())) {
        // Mixer controls remain usable during capture; structural edits do not.
        bool mixerOnly = name == "track/update";
        for (const auto& member : payload.members()) if (member.first != "id" && member.first != "projectId" && member.first != "revision" && member.first != "level" && member.first != "pan" && member.first != "muted" && member.first != "solo") mixerOnly = false;
        if (!mixerOnly) {
            error = "finish recording before editing the arrangement"; return false;
        }
    }
    EditState before;
    uint64_t beforeRevision = 0;
    std::vector<HistoryNode> previousHistory; std::string previousHead;
    if (editing || history || analysis) {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (payload.has("revision") && (!payload["revision"].isNumber() || payload["revision"].asDouble(-1) != double(revision_))) {
            error = "the project changed on another screen; refresh and retry the edit"; return false;
        }
        if (payload.has("projectId") && payload["projectId"].asString() != projectId_) {
            error = "the open recording project changed; retry the edit"; return false;
        }
        if (editing) {
            beforeRevision = revision_;
            if (!recording() && !historyRoomUnlocked(error)) return false;
            std::string label = "Edit clip";
            if (name == "track/add") label = "Add track";
            else if (name == "track/delete") label = "Remove track";
            else if (name == "track/update") label = "Track settings";
            else if (name == "project/settings") label = "Project settings";
            else if (name.rfind("selection/", 0) == 0) {
                const std::unordered_map<std::string, std::string> labels{{"crop", "Crop to selection"}, {"delete-range", "Delete selected range"}, {"paste", "Paste selection"}, {"ripple-delete", "Ripple delete range"}, {"silence", "Insert silence"}, {"move", "Move selection"}, {"duplicate", "Duplicate clips"}, {"group", "Group clips"}, {"ungroup", "Ungroup clips"}};
                const auto found = labels.find(name.substr(10)); label = found == labels.end() ? "Selection " + name.substr(10) : found->second;
            }
            else if (name == "clip/duplicate") label = "Duplicate clip";
            else if (name == "clip/repeat") label = "Repeat phrase";
            else if (name == "clip/split") label = "Split clip";
            else if (name == "clip/delete") label = "Delete clip";
            else if (name == "clip/move") label = "Move clip";
            else if (name.rfind("production/", 0) == 0) {
                const std::unordered_map<std::string, std::string> labels{
                    {"process-apply", "Apply processed audio"}, {"analyze", "Analyze audio"}, {"dc-remove", "Remove DC offset"}, {"strip-silence", "Strip silence"}, {"automation-set", "Edit automation"}, {"strip-update", "Mixer change"}, {"bus-add", "Add bus"}, {"bus-remove", "Remove bus"},
                    {"freeze", "Freeze track"}, {"unfreeze", "Unfreeze track"}, {"take-choose", "Choose take"},
                    {"take-comp", "Comp range"}, {"take-audition", "Audition take"}, {"take-audition-end", "Restore audition mix"},
                    {"section-save", "Save song section"}, {"section-duplicate", "Duplicate song section"},
                    {"section-remove", "Remove song section"}, {"section-forget", "Remove section label"}, {"section-move", "Move song section"},
                    {"mix-save", "Save mix snapshot"}, {"mix-recall", "Recall mix snapshot"}, {"mix-delete", "Remove mix snapshot"}};
                const auto found = labels.find(name.substr(11)); label = found == labels.end() ? "Production edit" : found->second;
            }
            before = captureEditUnlocked(describeEditUnlocked(label, name, payload)); previousHistory = history_; previousHead = historyHead_;
        }
    }
    if (history) return name.rfind("history/", 0) == 0 ? historyTreeCommand(name.substr(8), payload, error) : historyCommand(name == "redo", error);
    const bool ok = name == "project/settings" ? settingsCommand(payload, error) : executeCommand(name, payload, error);
    if (editing) {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (ok && recording() && name == "track/update") {
            // Treat live mixer moves as part of this recording transaction.
            for (Track& original : beforeRecording_.tracks) for (const Track& current : tracks_)
                if (original.id == current.id) {
                    original.level = current.level; original.pan = current.pan;
                    original.muted = current.muted; original.solo = current.solo;
                }
            ++revision_;
        } else if (ok) pushUndoUnlocked(before);
        if (ok && !recording() && !saveProjectUnlocked()) {
            restoreEditUnlocked(before); history_ = std::move(previousHistory); historyHead_ = previousHead;
            revision_ = beforeRevision;
            requestPlaybackReset(playbackPositionFrame_.load()); error = lastError_; return false;
        }
        if (ok && name == "production/process-apply") discardAudioPreviewUnlocked(false);
        if (!ok) { restoreEditUnlocked(before); history_ = previousHistory; historyHead_ = previousHead; revision_ = beforeRevision; requestPlaybackReset(playbackPositionFrame_.load()); }
    }
    return ok;
}

bool MultitrackRecorder::executeCommand(const std::string& command, const Json& payload, std::string& error) {
    if (command.rfind("production/", 0) == 0) return productionCommand(command.substr(11), payload, error);
    if (command == "project/new") return createProject(payload["name"].asString(), error);
    if (command == "project/open") return openProject(payload["id"].asString(), error);
    if (command == "project/duplicate") return duplicateProject(payload, error);
    if (command == "project/catalog") return projectCatalog(error);
    if (command == "project/delete") return deleteProject(payload, error);
    if (command.rfind("selection/", 0) == 0) return selectionCommand(command.substr(10), payload, error);
    if (command.rfind("project/", 0) == 0) return projectCommand(command.substr(8), payload, error);
    if (command == "track/template") {
        if (tracks_.size() > 14) { error = "the dry/wet pair needs two free tracks"; return false; }
        if (!addTrack(Json::object({{"source", "raw"}, {"name", "Dry guitar"}}), error) ||
            !addTrack(Json::object({{"source", "processed"}, {"name", "Processed guitar"}}), error)) return false;
        std::lock_guard<std::mutex> lock(stateMutex_); const auto group = uniqueId("pair");
        for (auto& t : tracks_) t.armed = false;
        tracks_[tracks_.size() - 2].armed = tracks_.back().armed = true;
        tracks_[tracks_.size() - 2].options.set("group", group); tracks_.back().options.set("group", group);
        tracks_[tracks_.size() - 2].options.set("mono", true); return true;
    }
    if (command == "track/add") return addTrack(payload, error);
    if (command == "track/update") return updateTrack(payload, error);
    if (command == "track/delete") return deleteTrack(payload, error);
    if (command == "record/start") return startRecording(payload, error);
    if (command == "record/stop") return stopRecording(error);
    if (command.rfind("playback/", 0) == 0) return playbackCommand(command.substr(9), payload, error);
    if (command.rfind("clip/", 0) == 0) {
        const auto operation = command.substr(5);
        std::vector<std::pair<std::string, int64_t>> grouped;
        std::string group;
        int64_t originalStart = 0;
        const bool timing = operation != "set" || payload.has("start") || payload.has("offset") || payload.has("length") || payload.has("fadeIn") || payload.has("fadeOut") || payload.has("fadeCurve");
        if (timing && payload["grouped"].asBool(true)) {
            std::lock_guard<std::mutex> lock(stateMutex_);
            if (const Clip* selected = findClipUnlocked(payload["id"].asString())) {
                group = selected->group; originalStart = selected->start;
                if (!group.empty()) for (const auto& t : tracks_) for (const auto& c : t.clips)
                    if (c.group == group && (operation != "split" || (payload["position"].asInt64() > c.start && payload["position"].asInt64() < c.start + c.length))) grouped.emplace_back(c.id, c.start);
            }
        }
        if (grouped.size() < 2) return editClip(operation, payload, error);
        for (const auto& item : grouped) {
            Json patch = payload; patch.set("id", item.first);
            if (payload.has("start")) patch.set("start", item.second + payload["start"].asInt64() - originalStart);
            if (!editClip(operation, patch, error)) return false;
        }
        if (operation == "split" || operation == "duplicate" || operation == "repeat") {
            std::lock_guard<std::mutex> lock(stateMutex_); const auto prefix = uniqueId("group");
            for (auto& t : tracks_) for (auto& c : t.clips) if (c.group == group && std::none_of(grouped.begin(), grouped.end(), [&](const auto& item) { return item.first == c.id; })) c.group = prefix + "-" + std::to_string(c.start);
        }
        return true;
    }
    error = "unknown recorder command"; return false;
}

int64_t MultitrackRecorder::timelineFramesUnlocked() const {
    int64_t total = 0;
    for (const Track& track : tracks_) for (const Clip& clip : track.clips)
        total = std::max(total, clip.start + clip.length);
    return total;
}

bool MultitrackRecorder::playbackCommand(const std::string& command, const Json& payload, std::string& error) {
    if (command == "stop-quantized") {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (!playing() || recording()) { error = "start rehearsal playback before scheduling a stop"; return false; }
        const double bar = 60.0 * projectSampleRate_ / projectSettings_["bpm"].asDouble(120) * 4 / projectSettings_["beatUnit"].asInt(4) * projectSettings_["beatsPerBar"].asInt(4);
        pendingStopFrame_.store(loopEnabled_.load() ? loopEnd_.load() : int64_t((std::floor(std::max(playbackPositionFrame_.load(), workerPlaybackFrame_) / bar) + 1) * bar));
        return true;
    }
    // Stop and Pause must remain available while the writer finalizes files.
    if (command == "pause" || command == "stop") {
        if (command == "stop") resetAfterRecording_.store(true);
        pendingStopFrame_.store(-1);
        if (recording()) { std::string ignored; stopRecording(ignored, true); }
        playbackPlaying_.store(false, std::memory_order_release);
        playbackPaused_.store(command == "pause", std::memory_order_release);
        if (command == "stop") requestPlaybackReset(0);
        wake_.notify_one();
        return true;
    }
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (recording()) { error = "stop recording before seeking or starting playback"; return false; }
    if (command == "play" && projectSampleRate_ != sampleRate_.load()) {
        error = "the recording project sample rate does not match the audio device";
        return false;
    }
    if (playbackRing_.empty()) { error = "recorder playback buffers are not ready"; return false; }
    const int64_t total = timelineFramesUnlocked();
    if (total <= 0 && command == "play" && !loopEnabled_.load()) { error = "there is no recorded audio to play"; return false; }
    if (command == "play") {
        pendingLoopActive_ = false; publishSettingsUnlocked();
        immediateStop_.store(false, std::memory_order_release);
        pendingStopFrame_.store(-1);
        int64_t frame = playbackPositionFrame_.load(std::memory_order_relaxed);
        if (frame >= total || playbackEof_.load(std::memory_order_acquire)) frame = 0;
        if (loopEnabled_.load() && (frame < loopStart_.load() || frame >= loopEnd_.load())) frame = loopStart_.load();
        playbackPaused_.store(false, std::memory_order_release);
        playbackUnderruns_.store(0, std::memory_order_relaxed);
        startingPlayback_.store(true, std::memory_order_release);
        requestPlaybackReset(frame);
        playbackPlaying_.store(true, std::memory_order_release);
        startingPlayback_.store(false, std::memory_order_release);
    } else if (command == "seek") {
        int64_t frame = payload.has("frame") ? payload["frame"].asInt64()
            : static_cast<int64_t>(payload["seconds"].asDouble() * sampleRate_.load());
        frame = std::max<int64_t>(0, std::min(static_cast<int64_t>(projectSampleRate_) * 86400, frame));
        playbackPositionFrame_.store(frame, std::memory_order_relaxed);
        requestPlaybackReset(frame);
    } else {
        error = "unknown recorder playback command";
        return false;
    }
    wake_.notify_one();
    return true;
}

void MultitrackRecorder::mixSourceTracks(const std::vector<Track>& tracks, const std::string& project, int64_t start,
                                  unsigned frames, float* left, float* right, bool live, bool equalPower, bool smooth, unsigned rate, const Track* isolated) {
    const unsigned expectedRate = rate ? rate : projectSampleRate_;
    const bool anySolo = std::any_of(tracks.begin(), tracks.end(), [](const Track& t) { return t.solo; });
    for (const Track& t : tracks) {
        if (isolated && isolated != &t) continue;
        const bool audible = isolated || (!t.muted && (!anySolo || t.solo));
        const float lg = isolated ? 1 : audible ? t.level * (t.pan > 0 ? 1 - t.pan : 1) : 0;
        const float rg = isolated ? 1 : audible ? t.level * (t.pan < 0 ? 1 + t.pan : 1) : 0;
        float previousLeft = lg, previousRight = rg, peak = 0;
        if (smooth) {
            std::copy(left, left + frames, mixBeforeLeft_.begin()); std::copy(right, right + frames, mixBeforeRight_.begin());
            const auto previous = playbackTrackGains_.find(t.id);
            if (previous != playbackTrackGains_.end()) { previousLeft = previous->second[0]; previousRight = previous->second[1]; }
            const float ramp = std::min(1.f, frames / 256.f);
            playbackTrackGains_[t.id] = {previousLeft + (lg - previousLeft) * ramp, previousRight + (rg - previousRight) * ramp};
            playbackPeaks_[t.id] = 0;
        }
        if (!audible && (!smooth || (previousLeft == 0 && previousRight == 0))) continue;
        const bool looping = t.options["loopEnabled"].asBool();
        const int64_t ls = std::max<int64_t>(0, t.options["loopStart"].asInt64());
        const int64_t le = t.options["loopEnd"].asInt64();
        auto mix = [&](const Clip& c, const std::string& path, bool unfinished, float extra) {
            if (c.muted || c.length <= 0) return;
            recorder_wave::Reader reader(path, unfinished); if (!reader || reader.format.rate != expectedRate) return;
            for (unsigned f = 0; f < frames; ++f) {
                int64_t at = start + f;
                if (looping && le > ls && at >= ls) at = ls + (at - ls) % (le - ls);
                const int64_t local = at - c.start; if (local < 0 || local >= c.length) continue;
                if (live && replaceRecording_ && t.armed && at >= recordStartFrame_ && at < recordStartFrame_ + replaceFrames_) continue;
                float l = 0, r = 0;
                if (!reader.at(c.offset + (c.reversed ? c.length - 1 - local : local), l, r)) continue;
                float fade = 1;
                if (c.fadeIn > 0 && local < c.fadeIn) fade *= float(local) / c.fadeIn;
                if (c.fadeOut > 0 && c.length - local <= c.fadeOut) fade *= float(c.length - local - 1) / c.fadeOut;
                if (c.fadeCurve == "equal-power" || (c.fadeCurve.empty() && equalPower)) fade = std::sqrt(std::max(0.f, fade));
                const float ramp = smooth ? std::min(1.f, (f + 1) / 256.f) : 1;
                const float ml = l * (previousLeft + (lg - previousLeft) * ramp) * c.gain * fade * extra;
                const float mr = r * (previousRight + (rg - previousRight) * ramp) * c.gain * fade * extra;
                left[f] += ml; right[f] += mr;
            }
        };
        for (const Clip& c : t.clips) {
            const auto path = joinPath(joinPath(joinPath(joinPath(joinPath(root_, project), "tracks"),
                c.sourceTrack.empty() ? t.id : c.sourceTrack), "takes"), c.file);
            mix(c, path, false, 1);
        }
        if (live && recordLoopFrames_ > 0) {
            for (const ActiveFile& file : activeFiles_) {
                if (tracks_[file.track].id != t.id) continue;
                const unsigned passes = static_cast<unsigned>(std::min<uint64_t>(workerPlaybackPass_, std::min<uint64_t>(128, (file.frames + recordLoopFrames_ - 1) / recordLoopFrames_)));
                int latestVisible = static_cast<int>(passes) - 1;
                while (latestVisible >= 0 && hiddenLayers_[latestVisible]) --latestVisible;
                for (unsigned pass = 0; pass < passes; ++pass) {
                    if (hiddenLayers_[pass] || (recordMode_ == "takes" && static_cast<int>(pass) != latestVisible)) continue;
                    Clip c; c.start = recordStartFrame_; c.offset = int64_t(pass) * recordLoopFrames_; c.length = recordLoopFrames_;
                    if (t.source == Source::Raw || t.source == Source::Processed) c.offset += recordingLatency_;
                    const float feedback = std::max(0.f, std::min(1.f, projectSettings_["overdubFeedback"].asFloat(1)));
                    mix(c, file.path, true, std::pow(feedback, float(passes - pass - 1)));
                }
            }
        }
        if (smooth) {
            for (unsigned f = 0; f < frames; ++f) peak = std::max(peak, std::max(std::abs(left[f] - mixBeforeLeft_[f]), std::abs(right[f] - mixBeforeRight_[f])));
            playbackPeaks_[t.id] = peak;
        }
    }
}

unsigned MultitrackRecorder::renderTimelineBlock(int64_t start, unsigned frames, float* output) {
    std::fill(output, output + playbackBlockFrames_ * 2, 0);
    std::lock_guard<std::mutex> lock(stateMutex_);
    const bool trackLoops = std::any_of(tracks_.begin(), tracks_.end(), [](const Track& t) { return t.options["loopEnabled"].asBool(); });
    const int64_t total = recording() || trackLoops ? std::max(timelineFramesUnlocked(), start + frames)
        : loopEnabled_.load() ? std::max(timelineFramesUnlocked(), loopEnd_.load()) : timelineFramesUnlocked();
    if (start >= total) return 0;
    const unsigned count = static_cast<unsigned>(std::min<int64_t>(std::min(frames, playbackBlockFrames_), total - start));
    mixTracks(tracks_, projectId_, start, count, output, output + playbackBlockFrames_, recording(), projectSettings_["equalPowerFades"].asBool(), true);
    for (unsigned f = 0; f < count; ++f) {
        if (loopEnabled_.load()) {
            const int64_t begin = loopStart_.load(), end = loopEnd_.load(), at = start + f;
            if (at >= begin && at < end) {
                const int64_t fadeFrames = std::max<int64_t>(1, std::min<int64_t>(64, (end - begin) / 4));
                const float fade = std::min(1.f, float(std::min(at - begin, end - 1 - at)) / fadeFrames);
                output[f] *= fade; output[playbackBlockFrames_ + f] *= fade;
            }
        }
    }
    return count;
}

Json MultitrackRecorder::serializeTracks(const std::vector<Track>& source) const {
    Json tracks = Json::array();
    for (const Track& track : source) {
        Json item = Json::object({{"id", track.id}, {"name", track.name}, {"source", sourceName(track.source)},
            {"armed", track.armed}, {"muted", track.muted}, {"solo", track.solo},
            {"level", track.level}, {"pan", track.pan}, {"options", track.options}});
        Json clips = Json::array();
        for (const Clip& clip : track.clips) {
            clips.push(Json::object({{"id", clip.id}, {"file", clip.file}, {"sourceTrack", clip.sourceTrack},
                {"name", clip.name}, {"start", clip.start}, {"offset", clip.offset}, {"length", clip.length},
                {"fadeIn", clip.fadeIn}, {"fadeOut", clip.fadeOut}, {"gain", clip.gain},
                {"muted", clip.muted}, {"locked", clip.locked}, {"reversed", clip.reversed},
                {"group", clip.group}, {"link", clip.link}, {"fadeCurve", clip.fadeCurve}, {"takeGroup", clip.takeGroup}, {"takeLane", clip.takeLane}}));
        }
        item.set("clips", std::move(clips)); tracks.push(std::move(item));
    }
    return tracks;
}

bool MultitrackRecorder::parseTracks(const Json& json, std::vector<Track>& loaded, std::string& error) const {
    if (!json.isArray()) { error = "project tracks must be a list"; return false; }
    size_t count = 0; std::unordered_map<std::string, bool> ids;
    const int64_t limit = static_cast<int64_t>(sampleRate_.load()) * 86400;
    for (const Json& item : json.items()) {
        Track t; if (loaded.size() >= 16 || !parseSource(item["source"].asString(), t.source)) { error = "invalid project track count or source"; return false; }
        t.id = item["id"].asString(); t.name = item["name"].asString();
        if (t.id.empty() || t.id == "." || t.id == ".." || sanitizeFileName(t.id) != t.id || ids[t.id]) { error = "invalid or duplicate track ID"; return false; } ids[t.id] = true;
        t.armed = item["armed"].asBool(); t.muted = item["muted"].asBool(); t.solo = item["solo"].asBool();
        t.level = std::max(0.f, std::min(1.5f, item["level"].asFloat(1)));
        t.pan = std::max(-1.f, std::min(1.f, item["pan"].asFloat()));
        t.options = item["options"].isObject() ? item["options"] : Json::object();
        for (const Json& raw : item["clips"].items()) {
            for (const auto& key : {"start", "offset", "length", "fadeIn", "fadeOut"}) if (raw.has(key)) {
                const double value = raw[key].asDouble(-1);
                if (!raw[key].isNumber() || !std::isfinite(value) || value < 0 || value > double(limit)) { error = "invalid clip sample range"; return false; }
            }
            Clip c; c.id = raw["id"].asString(); c.file = raw["file"].asString();
            c.sourceTrack = raw["sourceTrack"].asString(t.id); if (c.sourceTrack.empty()) c.sourceTrack = t.id;
            c.name = raw["name"].asString(); c.start = raw["start"].asInt64(); c.offset = raw["offset"].asInt64(); c.length = raw["length"].asInt64();
            if (++count > 2048 || c.id.empty() || ids[c.id] || c.file.empty() || c.file == "." || c.file == ".." || c.sourceTrack == "." || c.sourceTrack == ".." || sanitizeFileName(c.file) != c.file ||
                sanitizeFileName(c.sourceTrack) != c.sourceTrack || c.start < 0 || c.offset < 0 || c.offset > limit || c.length <= 0 ||
                c.length > limit || c.start > limit - c.length) { error = "invalid clip metadata or project limits"; return false; }
            ids[c.id] = true;
            c.fadeIn = std::max<int64_t>(0, std::min(c.length, raw["fadeIn"].asInt64()));
            c.fadeOut = std::max<int64_t>(0, std::min(c.length, raw["fadeOut"].asInt64()));
            c.gain = std::max(0.f, std::min(1000000.f, raw["gain"].asFloat(1)));
            c.muted = raw["muted"].asBool(); c.locked = raw["locked"].asBool(); c.reversed = raw["reversed"].asBool();
            c.takeGroup = raw["takeGroup"].asString(); c.takeLane = static_cast<unsigned>(std::clamp(raw["takeLane"].asInt(), 0, 127));
            c.group = raw["group"].asString(); c.link = raw["link"].asString(); c.fadeCurve = raw["fadeCurve"].asString();
            t.clips.push_back(std::move(c));
        }
        loaded.push_back(std::move(t));
    }
    return true;
}

bool MultitrackRecorder::saveProjectUnlocked() {
    if (projectId_.empty()) return true;
    Json root = Json::object({{"format", "pimfx-recording-project"}, {"version", 6},
        {"id", projectId_}, {"name", projectName_}, {"sampleRate", projectSampleRate_},
        {"settings", projectSettings_}, {"tracks", serializeTracks(tracks_)}});
    if (history_.empty()) initializeHistoryUnlocked("Project start");
    if (auto* node = historyNodeUnlocked(historyHead_)) node->state = std::make_shared<EditState>(captureEditUnlocked(node->label));
    root.set("history", serializeHistoryUnlocked());
    if (writeFileAtomic(joinPath(joinPath(root_, projectId_), "project.json"), root.dump(2), true)) return true;
    lastError_ = "could not save the recording project; recovery data was retained"; return false;
}

void MultitrackRecorder::rebuildWaveformsUnlocked() {
    const int64_t duration = std::max<int64_t>(1, timelineFramesUnlocked()); warning_.clear();
    for (Track& t : tracks_) {
        t.waveform.fill(0); t.waveformCount = t.clips.empty() ? 0 : kWaveformBuckets;
        for (Clip& c : t.clips) {
            c.peaks.fill(0); recorder_wave::Reader reader(clipPath(t, c));
            c.sourceFrames = reader ? reader.frames : 0;
            if (!reader || reader.format.rate != projectSampleRate_ || c.offset + c.length > reader.frames) { warning_ = "Some source audio is missing or incomplete. Use Relink in project tools."; continue; }
            for (int64_t f = 0; f < c.length; ++f) {
                float l = 0, r = 0; if (!reader.at(c.offset + (c.reversed ? c.length - 1 - f : f), l, r)) break;
                const float peak = std::max(std::abs(l), std::abs(r));
                const size_t bucket = std::min(kWaveformBuckets - 1, static_cast<size_t>((c.start + f) * kWaveformBuckets / duration));
                t.waveform[bucket] = std::max(t.waveform[bucket], peak);
                const size_t local = std::min(c.peaks.size() - 1, static_cast<size_t>(f * c.peaks.size() / c.length));
                c.peaks[local] = std::max(c.peaks[local], peak);
            }
        }
    }
}

bool MultitrackRecorder::saveRecoveryUnlocked() {
    if (projectId_.empty() || activeFiles_.empty()) return true;
    Json root = Json::object(); root.set("format", "pimfx-recorder-recovery"); root.set("version", 1);
    root.set("keepTakes", preservePunchTakes_); root.set("takeSet", recordTakeSet_);
    root.set("mode", recordMode_); root.set("loopFrames", recordLoopFrames_); root.set("latencyFrames", recordingLatency_); root.set("batch", recordBatchId_); root.set("replaceFrames", replaceFrames_);
    root.set("sampleRate", projectSampleRate_); Json files = Json::array();
    for (ActiveFile& file : activeFiles_) {
        file.stream.flush();
        if (!file.stream) { lastError_ = "could not flush audio before the recovery checkpoint"; return false; }
        file.flushedFrames = file.frames;
        Json item = Json::object(); item.set("file", file.relative);
        item.set("trackId", tracks_[file.track].id); item.set("start", recordStartFrame_);
        item.set("frames", static_cast<int64_t>(file.frames));
        files.push(std::move(item));
    }
    root.set("files", std::move(files));
    if (writeFileAtomic(joinPath(joinPath(root_, projectId_), "recovery.json"), root.dump(2), true)) return true;
    lastError_ = "could not write recording recovery data; recording stopped";
    return false;
}

void MultitrackRecorder::refreshProjectsUnlocked() {
    projects_.clear(); std::error_code ec;
    for (const fs::directory_entry& entry : fs::directory_iterator(root_, ec)) {
        if (!entry.is_symlink(ec) && entry.is_directory(ec) && fileExists(joinPath(entry.path().string(), "project.json")))
            projects_.push_back(entry.path().filename().string());
    }
    std::sort(projects_.begin(), projects_.end());
}

void MultitrackRecorder::recoverInterruptedProjects() {
    std::error_code ec;
    for (const fs::directory_entry& entry : fs::directory_iterator(root_, ec)) {
        if (entry.is_symlink(ec) || !entry.is_directory(ec) || entry.path().filename().string().rfind(".", 0) == 0) continue;
        const std::string recovery = joinPath(entry.path().string(), "recovery.json");
        const std::string retained = joinPath(entry.path().string(), "recovered.json");
        std::string text;
        const bool interrupted = readFile(recovery, text);
        if (!interrupted && !readFile(retained, text)) continue;
        std::string parseError; const Json json = Json::parse(text, &parseError);
        if (!parseError.empty() || json["format"].asString() != "pimfx-recorder-recovery") continue;
        const double rateValue = json["sampleRate"].asDouble(48000);
        if (!std::isfinite(rateValue) || rateValue < 1 || rateValue > 1000000) { warning_ = "Invalid recovery metadata was retained for inspection."; continue; }
        const unsigned rate = static_cast<unsigned>(rateValue);
        bool repaired = true;
        Json files = Json::array();
        for (const Json& item : json["files"].items()) {
            const std::string name = sanitizeFileName(item["file"].asString());
            const std::string trackId = sanitizeFileName(item["trackId"].asString());
            const auto path = joinPath(joinPath(joinPath(joinPath(entry.path().string(), "tracks"), trackId), "takes"), name);
            recorder_wave::Reader reader(path, true);
            const uint64_t frames = reader ? reader.frames : 0;
            const auto format = reader.format; reader.stream.close();
            repaired = reader && format.rate == rate && recorder_wave::patch(path, format, frames) && repaired;
            Json record = item;
            record.set("frames", static_cast<int64_t>(frames));
            files.push(std::move(record));
        }
        Json recovered = json;
        recovered.set("files", std::move(files));
        repaired = repaired && writeFileAtomic(retained, recovered.dump(2), true);
        if (repaired) {
            for (const Json& item : json["files"].items()) {
                recoveredFiles_.push_back(entry.path().filename().string() + "/"
                    + sanitizeFileName(item["file"].asString()));
            }
            if (interrupted) {
                removeFile(recovery, true);
            }
        }
    }
}

void MultitrackRecorder::finalizeRecordingUnlocked() {
    if (activeFiles_.empty()) { finalizing_.store(false, std::memory_order_release); return; }
    const auto previousTracks = tracks_;
    bool complete = !writeFailed_;
    if (!activeFiles_.empty() && captureFrames_.load() > static_cast<int64_t>(activeFiles_.front().frames))
        addDropoutUnlocked(static_cast<int64_t>(activeFiles_.front().frames), captureFrames_.load() - static_cast<int64_t>(activeFiles_.front().frames));
    for (ActiveFile& file : activeFiles_) {
        const auto captured = static_cast<uint64_t>(std::max<int64_t>(0, captureFrames_.load()));
        while (!writeFailed_ && file.frames < captured && file.stream) { recorder_wave::frame(file.stream, 0, 0, file.format); ++file.frames; }
        file.stream.flush();
        const bool flushed = static_cast<bool>(file.stream);
        file.stream.close();
        if (!flushed || file.stream.fail()) {
            lastError_ = "could not flush the recording audio; recovery data was retained";
            complete = false;
        }
        // Never advertise samples past the bytes present in the file, even
        // after a short/failed write. Keep the journal on any failure.
        std::error_code sizeError;
        const auto bytes = fs::file_size(file.path, sizeError);
        const uint64_t frames = sizeError || bytes < 44 ? 0 : std::min<uint64_t>(file.frames, (bytes - 44) / file.format.stride());
        if (frames != file.frames) complete = false;
        if (!recorder_wave::patch(file.path, file.format, frames)) {
            lastError_ = "could not finalize a recorder WAV header; recovery data was retained";
            complete = false;
            continue;
        }
        Track& track = tracks_[file.track];
        const int64_t length = recordLoopFrames_ > 0 ? recordLoopFrames_ : static_cast<int64_t>(frames);
        int latestVisible = length > 0 && frames > 0 ? static_cast<int>(std::min<uint64_t>(127, (frames - 1) / length)) : -1;
        while (latestVisible >= 0 && hiddenLayers_[latestVisible]) --latestVisible;
        for (int64_t offset = 0; length > 0 && offset < static_cast<int64_t>(frames); offset += length) {
            Clip clip; clip.id = uniqueId("clip"); clip.file = file.relative; clip.sourceTrack = track.id;
            clip.name = track.name + (recordLoopFrames_ > 0 ? " · Pass " + std::to_string(offset / length + 1) : " · Recording");
            clip.start = recordStartFrame_; clip.offset = offset;
            clip.length = std::min(length, static_cast<int64_t>(frames) - offset);
            const size_t pass = recordLoopFrames_ > 0 ? static_cast<size_t>(offset / length) : 0;
            if (recordMode_ == "takes" || preservePunchTakes_) { clip.takeGroup = recordTakeSet_; clip.takeLane = static_cast<unsigned>(pass); }
            clip.muted = hiddenLayers_[std::min<size_t>(127, pass)] || (recordMode_ == "takes" && static_cast<int>(pass) != latestVisible);
            if (recordLoopFrames_ > 0) clip.gain = std::pow(std::max(0.f, std::min(1.f, projectSettings_["overdubFeedback"].asFloat(1))), float((frames - 1) / length - pass));
            const auto pair = track.options["group"].asString();
            clip.group = pair.empty() ? "" : recordBatchId_ + "-" + pair + "-" + std::to_string(pass);
            if (recordLoopFrames_ > 0 && (track.source == Source::Raw || track.source == Source::Processed)) {
                clip.offset += recordingLatency_; clip.length = std::max<int64_t>(0, std::min(clip.length, int64_t(frames) - clip.offset));
            }
            if (replaceRecording_) {
                const auto trim = track.source == Source::Raw || track.source == Source::Processed ? recordingLatency_ : 0;
                clip.offset += std::min<int64_t>(trim, clip.length); clip.length = std::max<int64_t>(0, std::min(replaceFrames_, clip.length - trim));
                if (clip.length > 0) {
                    if (preservePunchTakes_) clip.takeLane = archivePunchRangeUnlocked(track, clip.start, clip.length, recordTakeSet_);
                    else replaceRangeUnlocked(tracks_, track, clip.start, clip.length);
                }
            } else if (recordLoopFrames_ == 0 && (track.source == Source::Raw || track.source == Source::Processed)) {
                const auto trim = std::max<int64_t>(0, recordingLatency_ - clip.start);
                clip.start = std::max<int64_t>(0, clip.start - recordingLatency_);
                clip.offset += trim; clip.length -= std::min(trim, clip.length);
            }
            if (clip.length > 0) track.clips.push_back(std::move(clip));
        }
    }
    if (!complete) tracks_ = previousTracks;
    rebuildWaveformsUnlocked();
    const auto oldHistory = history_; const auto oldHead = historyHead_; const auto oldRevision = revision_;
    if (complete) pushUndoUnlocked(beforeRecording_);
    const bool saved = complete && saveProjectUnlocked();
    if (!saved) { history_ = oldHistory; historyHead_ = oldHead; revision_ = oldRevision; }
    if (!saved) tracks_ = previousTracks;
    // Failed takes remain journal-owned. Do not also commit partial clips and
    // import them a second time on recovery.
    if (complete && saved) {
        removeFile(joinPath(joinPath(root_, projectId_), "recovery.json"));

    }
    else writeFailed_ = true;
    activeFiles_.clear();
    armedMask_.store(0, std::memory_order_release);
    finalizing_.store(false, std::memory_order_release);
    if (!resetAfterRecording_.load() && !playing()) {
        const auto captured = std::max<int64_t>(0, captureFrames_.load());
        playbackPositionFrame_.store(recordStartFrame_ + (recordLoopFrames_ > 0 ? captured % recordLoopFrames_ : captured));
    }
    if (playbackPlaying_.load(std::memory_order_acquire)) {
        requestPlaybackReset(playbackPositionFrame_.load(std::memory_order_relaxed));
    }
}

bool MultitrackRecorder::servicePlayback() {
    std::unique_lock<std::mutex> transaction(commandMutex_, std::try_to_lock);
    if (!transaction.owns_lock()) return false;
    if (startingPlayback_.load(std::memory_order_acquire)) return false;
    const uint32_t generation = playbackGeneration_.load(std::memory_order_acquire);
    if (generation != workerPlaybackGeneration_) {
        workerPlaybackGeneration_ = generation;
        playbackMixer_.clear();
        workerPlaybackFrame_ = requestedPlaybackFrame_.load(std::memory_order_relaxed);
        workerPlaybackPass_ = 0;
        playbackWriteBlock_.store(0, std::memory_order_relaxed);
        playbackEof_.store(false, std::memory_order_release);
    }
    if (playbackAcknowledgedGeneration_.load(std::memory_order_acquire) != generation) return false;
    if (!playbackPlaying_.load(std::memory_order_acquire) || playbackRing_.empty()) {
        playbackResetting_.store(false, std::memory_order_release); return false;
    }
    const size_t write = playbackWriteBlock_.load(std::memory_order_relaxed);
    const size_t next = (write + 1) % playbackRing_.size();
    if (next == playbackReadBlock_.load(std::memory_order_acquire)) return false;
    {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (pendingLoopActive_ && workerPlaybackFrame_ >= pendingLoopAt_) {
            loopStart_.store(pendingLoop_["loopStart"].asInt64()); loopEnd_.store(pendingLoop_["loopEnd"].asInt64());
            loopEnabled_.store(pendingLoop_["loopEnabled"].asBool()); workerPlaybackFrame_ = loopEnabled_.load() ? loopStart_.load() : pendingLoopAt_;
            pendingLoopActive_ = false;
        }
    }
    unsigned wanted = playbackBlockFrames_;
    const auto stopAt = pendingStopFrame_.load();
    if (stopAt >= 0) {
        if (workerPlaybackFrame_ >= stopAt) { playbackEof_.store(true); playbackResetting_.store(false); return false; }
        wanted = static_cast<unsigned>(std::min<int64_t>(wanted, stopAt - workerPlaybackFrame_));
    }
    if (recording() && recordLoopFrames_ > 0) wanted = std::min(wanted, maxFrames_);
    if (loopEnabled_.load(std::memory_order_acquire)) {
        const int64_t begin = loopStart_.load(), end = loopEnd_.load();
        if (end <= begin) return false;
        if (workerPlaybackFrame_ >= end) { workerPlaybackFrame_ = begin; if (recording() && recordLoopFrames_ > 0) ++workerPlaybackPass_; }
        wanted = static_cast<unsigned>(std::min<int64_t>(wanted, end - workerPlaybackFrame_));
    }
    {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (pendingLoopActive_ && pendingLoopAt_ > workerPlaybackFrame_) wanted = static_cast<unsigned>(std::min<int64_t>(wanted, pendingLoopAt_ - workerPlaybackFrame_));
    }
    RingBlock& block = playbackRing_[write];
    const unsigned count = renderTimelineBlock(workerPlaybackFrame_, wanted, block.samples.data());
    // A control edit can invalidate this render while disk IO was in progress.
    if (playbackGeneration_.load(std::memory_order_acquire) != generation) return false;
    if (count > 0) {
        playbackEof_.store(false, std::memory_order_release);
        block.frames = count; block.timelineFrame = workerPlaybackFrame_; block.generation = generation;
        workerPlaybackFrame_ += count;
        block.loopBegin = loopEnabled_.load() ? loopStart_.load() : 0; block.loopFinish = loopEnabled_.load() ? loopEnd_.load() : 0;
        block.nextTimelineFrame = block.loopFinish > block.loopBegin && workerPlaybackFrame_ >= block.loopFinish ? block.loopBegin : workerPlaybackFrame_;
        playbackWriteBlock_.store(next, std::memory_order_release);
    } else playbackEof_.store(true, std::memory_order_release);
    playbackResetting_.store(false, std::memory_order_release);
    return count > 0;
}

void MultitrackRecorder::worker() {
    auto speedStart = std::chrono::steady_clock::now(); uint64_t speedBytes = 0; unsigned journalBlocks = 0;
    while (true) {
        if (calibrationReady_.load(std::memory_order_acquire)) finishCalibration();
        serviceAutomation();
        const bool buffered = servicePlayback(); // Service playback even with capture writes queued.
        size_t read = readBlock_.load(std::memory_order_relaxed);
        const size_t write = writeBlock_.load(std::memory_order_acquire);
        if (read == write) {
            if (finalizing_.load(std::memory_order_acquire)
                && !captureInProgress_.load(std::memory_order_seq_cst)
                && readBlock_.load(std::memory_order_acquire) == writeBlock_.load(std::memory_order_acquire)) {
                std::lock_guard<std::mutex> transaction(commandMutex_);
                std::lock_guard<std::mutex> lock(stateMutex_);
                finalizeRecordingUnlocked();
            }
            if (stopping_.load(std::memory_order_acquire) && !captureInProgress_.load(std::memory_order_seq_cst)
                && readBlock_.load(std::memory_order_acquire) == writeBlock_.load(std::memory_order_acquire)) break;
            if (buffered) continue;
            std::unique_lock<std::mutex> lock(stateMutex_);
            wake_.wait_for(lock, std::chrono::milliseconds(2));
            continue;
        }
        RingBlock& block = ring_[read];
        bool wroteBlock = true;
        {
            std::lock_guard<std::mutex> lock(stateMutex_);
            if (!activeFiles_.empty() && activeFiles_.front().frames < static_cast<uint64_t>(block.timelineFrame)) {
                addDropoutUnlocked(static_cast<int64_t>(activeFiles_.front().frames), block.timelineFrame - static_cast<int64_t>(activeFiles_.front().frames));
            }
            for (ActiveFile& file : activeFiles_) {
                if (writeFailed_) { wroteBlock = false; break; }
                const Source source = tracks_[file.track].source; const uint32_t bit = sourceBit(source);
                const size_t base = static_cast<size_t>(source) * 2 * maxFrames_;
                // Preserve elapsed time when the capture ring overflows. Missing
                // blocks become silence rather than shifting the rest of the take.
                while (file.frames < static_cast<uint64_t>(block.timelineFrame) && file.stream) {
                    recorder_wave::frame(file.stream, 0, 0, file.format); ++file.frames;
                }
                for (unsigned frame = 0; frame < block.frames; ++frame) {
                    const float left = block.mask & bit ? block.samples[base + frame] : 0.0f;
                    const float right = block.mask & bit ? block.samples[base + maxFrames_ + frame] : 0.0f;
                    recorder_wave::frame(file.stream, left, right, file.format);
                    file.peak = std::max(file.peak, std::max(std::abs(left), std::abs(right)));
                }
                // Batch ordinary linear capture writes. Loop replay can read
                // latency-compensated samples from the following pass, so it
                // still needs every captured block visible to its disk reader.
                const uint64_t nextFrames = file.frames + block.frames;
                if (recordLoopFrames_ > 0 || nextFrames - file.flushedFrames >= std::max<uint64_t>(maxFrames_, sampleRate_.load() / 10)) {
                    file.stream.flush(); file.flushedFrames = nextFrames;
                }
                if (!file.stream) {
                    lastError_ = "recording audio write failed; check free space and storage permissions";
                    writeFailed_ = true;
                    wroteBlock = false;
                    recording_.store(false, std::memory_order_seq_cst);
                    finalizing_.store(true, std::memory_order_release);
                    continue;
                }
                file.frames += block.frames; speedBytes += block.frames * file.format.stride();
                const size_t bucket = static_cast<size_t>(file.frames / std::max(1u, sampleRate_.load() / 2));
                Track& track = tracks_[file.track];
                if (bucket < kWaveformBuckets) {
                    track.waveform[bucket] = std::max(track.waveform[bucket], file.peak);
                    track.waveformCount = std::max(track.waveformCount, bucket + 1); file.peak = 0.0f;
                }
            }
            if (++journalBlocks % 128 == 0 && !saveRecoveryUnlocked()) {
                writeFailed_ = true;
                recording_.store(false, std::memory_order_seq_cst);
                finalizing_.store(true, std::memory_order_release);
            }
        }
        if (wroteBlock) writtenFrames_.store(static_cast<uint64_t>(block.timelineFrame + block.frames), std::memory_order_relaxed);
        readBlock_.store((read + 1) % ring_.size(), std::memory_order_release);
        const size_t queued = (write + ring_.size() - read) % ring_.size();
        queuePermille_.store(static_cast<uint32_t>(queued * 1000 / ring_.size()), std::memory_order_relaxed);
        const auto now = std::chrono::steady_clock::now();
        const auto millis = std::chrono::duration_cast<std::chrono::milliseconds>(now - speedStart).count();
        if (millis >= 1000) {
            writeKbps_.store(static_cast<uint32_t>(speedBytes * 1000 / static_cast<uint64_t>(millis) / 1024));
            speedBytes = 0; speedStart = now;
        }
    }
}

Json MultitrackRecorder::state(bool includeDetails) const {
    std::unique_lock<std::mutex> lock(stateMutex_, std::defer_lock);
    if (includeDetails) lock.lock(); else static_cast<void>(lock.try_lock()); // Checked by owns_lock() below.
    Json out = Json::object(); out.set("type", "recorder");
    out.set("calibrating", calibrating_.load() || calibrationReady_.load());
    out.set("calibrationMonitorHeld", calibrationMonitorHold_.load());
    out.set("status", recording() ? "recording" : finalizing_.load() ? "finalizing" : rendering_.load() ? "rendering" : "stopped");
    out.set("renderProgress", renderProgress_.load() / 10.0);
    out.set("exporting", exporting_.load()); out.set("exportProgress", exportProgress_.load() / 10.0);
    out.set("exportBatchIndex", exportBatchIndex_.load()); out.set("exportBatchTotal", exportBatchTotal_.load());
#ifdef PIMFX_HAVE_EBUR128
    out.set("loudnessAvailable", true);
#else
    out.set("loudnessAvailable", false);
#endif
#ifdef PIMFX_HAVE_SNDFILE
    out.set("audioDecoderAvailable", true);
#else
    out.set("audioDecoderAvailable", false);
#endif
#ifdef PIMFX_HAVE_SOUNDTOUCH
    out.set("stretchAvailable", true);
#else
    out.set("stretchAvailable", false);
#endif
    out.set("sampleRate", sampleRate_.load());
    out.set("recordedFrames", static_cast<int64_t>(writtenFrames_.load()));
    out.set("postRollRemaining", std::max<int64_t>(0, postRollRemaining_.load()) / static_cast<double>(std::max(1u, sampleRate_.load())));
    out.set("preRollRemaining", recording() ? std::max<int64_t>(0, -captureFrames_.load() - countInFrames_)
        / static_cast<double>(std::max(1u, sampleRate_.load())) : 0.0);
    out.set("countInRemaining", recording() && countInFrames_ > 0 && captureFrames_.load() >= -countInFrames_ ? std::max<int64_t>(0, -captureFrames_.load())
        / static_cast<double>(std::max(1u, sampleRate_.load())) : 0.0);
    out.set("playbackFrame", playbackPositionFrame_.load(std::memory_order_relaxed));
    out.set("position", playbackPositionFrame_.load(std::memory_order_relaxed)
        / static_cast<double>(std::max(1u, sampleRate_.load())));
    out.set("playbackStatus", playbackPlaying_.load(std::memory_order_acquire) ? "playing"
        : playbackPaused_.load(std::memory_order_acquire) ? "paused" : "stopped");
    out.set("playbackUnderruns", static_cast<int64_t>(playbackUnderruns_.load(std::memory_order_relaxed)));
    out.set("droppedBlocks", static_cast<int64_t>(droppedBlocks_.load()));
    out.set("queueLevel", queuePermille_.load() / 1000.0); out.set("writeKbps", static_cast<int>(writeKbps_.load()));
    // Finalization may scan long takes. Send atomic status immediately and let
    // the next details publication carry metadata instead of blocking polling.
    if (!lock.owns_lock()) { out.set("partial", true); return out; }
    out.set("projectId", projectId_); out.set("projectName", projectName_);
    out.set("pendingLoop", pendingLoopActive_); out.set("pendingStop", pendingStopFrame_.load() >= 0 && playing());
    if (includeDetails) { out.set("tools", projectTools_); out.set("audioPreview", audioPreview_); }
    Json busPeaks = Json::object();
    for (const auto& bus : projectSettings_["buses"].items()) {
        const auto id = bus["id"].asString(); const auto found = playbackPeaks_.find(id);
        busPeaks.set(id, found == playbackPeaks_.end() ? 0.f : found->second);
    }
    out.set("busPeaks", busPeaks);
    const auto masterPeak = playbackPeaks_.find("master");
    out.set("masterPlaybackPeak", masterPeak == playbackPeaks_.end() ? 0.f : masterPeak->second);

    out.set("calibration", calibrationResult_);
    out.set("canRetry", retryProject_ == projectId_ && historyNodeUnlocked(historyHead_) && !historyNodeUnlocked(historyHead_)->parent.empty() && historyNodeUnlocked(historyHead_)->label == "Recording");
    Json meters = Json::object();
    for (unsigned source = 0; source < kSourceCount; ++source) meters.set(sourceName(static_cast<Source>(source)), sourcePeaks_[source].load() / 1000000.0);
    out.set("meters", std::move(meters));
    bool canLayerUndo = false;
    if (!activeFiles_.empty() && recordLoopFrames_ > 0) {
        const auto passes = std::min<uint64_t>(128, activeFiles_.front().frames / recordLoopFrames_);
        for (unsigned pass = 0; pass < passes; ++pass) canLayerUndo = canLayerUndo || !hiddenLayers_[pass];
    }
    out.set("canLayerUndo", canLayerUndo); out.set("canLayerRedo", !layerRedo_.empty());
    out.set("liveLayers", activeFiles_.empty() || recordLoopFrames_ <= 0 ? 0 : int(std::min<uint64_t>(128, activeFiles_.front().frames / recordLoopFrames_)));
    Json visibleSettings = Json::object();
    for (const auto& member : projectSettings_.members()) if (includeDetails || (member.first != "automation" && member.first != "notes")) visibleSettings.set(member.first, member.second);
    out.set("settings", visibleSettings); out.set("revision", static_cast<int64_t>(revision_));
    const auto* currentHistory = historyNodeUnlocked(historyHead_);
    const auto* redoHistory = currentHistory ? historyNodeUnlocked(currentHistory->preferred) : nullptr;
    if (currentHistory && !redoHistory) for (const auto& node : history_) if (node.parent == currentHistory->id) redoHistory = &node;
    out.set("canUndo", currentHistory && !currentHistory->parent.empty()); out.set("canRedo", redoHistory != nullptr);
    out.set("undoLabel", currentHistory && !currentHistory->parent.empty() ? currentHistory->label : "");
    out.set("redoLabel", redoHistory ? redoHistory->label : "");
    if (includeDetails) {
    Json historyRows = Json::array();
    for (const auto& node : history_) historyRows.push(Json::object({{"id", node.id}, {"parent", node.parent}, {"preferred", node.preferred},
        {"label", node.label}, {"checkpoint", node.checkpoint}, {"created", node.created}}));
    out.set("history", Json::object({{"head", historyHead_}, {"limit", unsigned(kHistoryLimit)}, {"nodes", historyRows}}));
    }
    out.set("projectSampleRate", projectSampleRate_);
    const int64_t timelineFrames = std::max(timelineFramesUnlocked(), recording()
        ? recordStartFrame_ + std::max<int64_t>(0, captureFrames_.load()) : int64_t{0});
    out.set("timelineFrames", timelineFrames);
    out.set("duration", timelineFrames / static_cast<double>(std::max(1u, projectSampleRate_)));
    // Fast and full updates must agree, otherwise the UI alternates warnings
    // at the polling cadence even after the recording has stopped.
    std::string warning = warning_;
    if (recordingLimitReached_.load(std::memory_order_relaxed)) warning = "Recording reached the WAV, timeline, or loop-pass limit and was saved.";
    const auto dropped = droppedBlocks_.load(std::memory_order_relaxed);
    if (dropped > 0) warning = std::to_string(dropped) + " recording blocks were dropped. The take may contain silent gaps; live guitar processing continued.";
    else if (playbackUnderruns_.load() > 0) warning = "Recorder playback storage could not keep up; audio was protected.";
    else if (queuePermille_.load() >= 750) warning = "Recorder write queue is nearly full.";
    if (!includeDetails) {
        out.set("error", lastError_); out.set("warning", warning.empty() ? storageWarning_ : warning);
        out.set("partial", true); return out;
    }
    std::error_code ec; const fs::space_info space = fs::space(root_, ec);
    const uint64_t freeBytes = ec ? 0 : static_cast<uint64_t>(space.available);
    uint64_t requiredBytesPerSecond = 0;
    const auto encoding = projectSettings_["recordingFormat"].asString("pcm16");
    for (const Track& track : tracks_) if (track.armed) requiredBytesPerSecond += uint64_t(sampleRate_.load()) *
        (track.options["mono"].asBool(track.source == Source::Raw) ? 1 : 2) * (encoding == "float32" ? 4 : encoding == "pcm24" ? 3 : 2);
    const uint64_t remainingSeconds = requiredBytesPerSecond > 0 ? freeBytes / requiredBytesPerSecond : 0;
    storageWarning_.clear();
    if (freeBytes > 0 && freeBytes < 512ull * 1024 * 1024) storageWarning_ = "Recording storage is running low.";
    else if (recording() && writeKbps_.load() > 0 && requiredBytesPerSecond > 0
        && static_cast<uint64_t>(writeKbps_.load()) * 1024 * 10 < requiredBytesPerSecond * 9) {
        storageWarning_ = "Storage write speed is below the current armed-track rate.";
    }
    out.set("error", lastError_); out.set("warning", warning.empty() ? storageWarning_ : warning);
    out.set("freeBytes", static_cast<int64_t>(std::min<uint64_t>(freeBytes,
        static_cast<uint64_t>(std::numeric_limits<int64_t>::max()))));
    out.set("remainingSeconds", static_cast<int64_t>(std::min<uint64_t>(remainingSeconds,
        static_cast<uint64_t>(std::numeric_limits<int64_t>::max()))));
    Json sources = Json::array(); const uint32_t available = availableMask_.load();
    for (unsigned i = 0; i < static_cast<unsigned>(Source::Count); ++i) {
        Json item = Json::object(); item.set("id", sourceName(static_cast<Source>(i)));
        item.set("available", (available & (1u << i)) != 0); sources.push(std::move(item));
    }
    out.set("sources", std::move(sources));
    Json projects = Json::array(); for (const std::string& id : projects_) projects.push(id); out.set("projects", std::move(projects));
    if (includeDetails) out.set("projectCatalog", projectCatalog_);
    out.set("automationPass", automationPass_ ? Json::object({{"token", automationPass_->token}, {"strip", automationPass_->strip}, {"target", automationPass_->target}, {"mode", automationPass_->mode}, {"value", automationPass_->value}, {"touching", automationPass_->active}, {"error", automationPass_->error}}) : Json::object());
    Json recovered = Json::array(); for (const std::string& file : recoveredFiles_) recovered.push(file); out.set("recoveredFiles", std::move(recovered));
    Json tracks = Json::array();
    for (const Track& track : tracks_) {
        Json item = Json::object(); item.set("id", track.id); item.set("name", track.name);
        item.set("source", sourceName(track.source)); item.set("armed", track.armed);
        item.set("muted", track.muted); item.set("solo", track.solo); item.set("level", track.level); item.set("pan", track.pan);
        const auto peak = playbackPeaks_.find(track.id);
        item.set("peak", recording() && track.armed ? sourcePeaks_[static_cast<size_t>(track.source)].load() / 1000000.0
            : playing() && peak != playbackPeaks_.end() ? peak->second : 0.0);
        Json peaks = Json::array(); for (size_t i = 0; i < track.waveformCount; ++i) peaks.push(track.waveform[i]);
        item.set("options", track.options); item.set("waveform", std::move(peaks)); Json clips = Json::array();
        for (const Clip& clip : track.clips) {
            Json raw = Json::object(); raw.set("id", clip.id); raw.set("start", clip.start);
            raw.set("offset", clip.offset); raw.set("length", clip.length); raw.set("fadeIn", clip.fadeIn);
            raw.set("fadeOut", clip.fadeOut); raw.set("file", clip.file);
            raw.set("sourceTrack", clip.sourceTrack); raw.set("name", clip.name);
            raw.set("gain", clip.gain); raw.set("muted", clip.muted); raw.set("locked", clip.locked);
            Json clipPeaks = Json::array(); for (float peak : clip.peaks) clipPeaks.push(peak);
            raw.set("sourceFrames", clip.sourceFrames); raw.set("reversed", clip.reversed);
            raw.set("takeGroup", clip.takeGroup); raw.set("takeLane", clip.takeLane);
            raw.set("group", clip.group); raw.set("link", clip.link); raw.set("fadeCurve", clip.fadeCurve);
            raw.set("waveform", std::move(clipPeaks)); clips.push(std::move(raw));
        }
        item.set("clips", std::move(clips)); tracks.push(std::move(item));
    }
    out.set("tracks", std::move(tracks)); return out;
}


} // namespace pimfx
