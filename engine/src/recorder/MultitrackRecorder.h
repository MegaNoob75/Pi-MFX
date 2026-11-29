#pragma once

#include "core/Json.h"
#include "recorder/RecorderWave.h"
#include "recorder/RecorderMix.h"

#include <array>
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <fstream>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace pimfx {
struct TransportBlock;

/// Bounded, disk-streaming multitrack recorder. All callback-facing storage is
/// allocated by prepare(); the worker owns WAV writes and project persistence.
class MultitrackRecorder {
public:
    enum class Source : uint8_t { Raw = 0, Processed, Backing, Drum, Master, Count };

    explicit MultitrackRecorder(std::string root);
    ~MultitrackRecorder();

    void start();
    void stop();
    void prepare(unsigned sampleRate, unsigned maximumFrames);
    void setSourceAvailable(Source source, bool available) noexcept;

    bool command(const std::string& command, const Json& payload, std::string& error);
    bool automationControl(float normalized, std::string& error);
    Json state(bool includeDetails = true) const;
    bool exportFile(const std::string& kind, const std::string& trackId,
                    std::string& path, std::string& name, std::string& error, const Json& options = Json::object());

    /// Realtime API. One block is reserved, populated in signal-flow order,
    /// then published to the writer. Every method is wait-free and noexcept.
    bool beginCapture(unsigned frames, int64_t timelineFrame) noexcept;
    void captureSource(Source source, const float* const* input,
                       unsigned channels, unsigned frames) noexcept;
    void finishCapture() noexcept;
    void renderPlayback(float* const* output, unsigned channels, unsigned frames) noexcept;
    bool recording() const noexcept { return recording_.load(std::memory_order_acquire); }
    bool playing() const noexcept { return playbackPlaying_.load(std::memory_order_acquire); }
    void synchronizeTransport(TransportBlock& block, unsigned frames = 0) noexcept;
    bool monitorInput() const noexcept { if (calibrationMonitorHold_.load()) return false; if (!playing() && !recording()) return true; const auto mode = monitorMode_.load(); return mode == 2 || (mode == 0 && recording()); }
    float metronomeSample(const TransportBlock& block, unsigned offset, float fallback) const noexcept;
    void observeSource(Source source, const float* const* input, unsigned channels, unsigned frames) noexcept;
    unsigned backingOffset(unsigned frames) const noexcept { return playbackBlockedForCapture_ || !backingReady_.load() ? frames : std::min(frames, captureSkip_); }
    void releaseBacking() noexcept { backingReady_.store(true, std::memory_order_release); }
    bool retryUsesBacking() const noexcept { return retryBacking_.load(); }
    void requestImmediateStop() noexcept;
    bool canReconfigure(unsigned sampleRate, std::string& error) const;
    bool importWave(const std::string& path, const std::string& name, std::string& error, const Json& options = Json::object());
    bool exportClip(const std::string& id, const std::string& path, std::string& error);
    using OfflineProcessor = std::function<void(float*, float*, unsigned, int64_t)>;
    bool reampTrack(const Json& payload, const OfflineProcessor& processor, const std::string& preset, std::string& error);
    void beginOfflineRender() noexcept { immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0); }
    void endOfflineRender() noexcept { rendering_.store(false); }
    void cancelExport() noexcept { exportCancelled_.store(true); }
    bool renderCancelled() const noexcept { return immediateStop_.load(); }

private:
    static constexpr size_t kSourceCount = static_cast<size_t>(Source::Count);
    static constexpr size_t kRingBlocks = 128;
    static constexpr size_t kPlaybackRingBlocks = 4;
    static constexpr size_t kWaveformBuckets = 512;

    struct Clip {
        std::string id;
        std::string file;
        std::string sourceTrack;
        std::string name;
        float gain = 1.0f;
        bool muted = false;
        bool locked = false;
        bool reversed = false;
        std::string group;
        std::string link;
        std::string fadeCurve;
        std::string takeGroup;
        unsigned takeLane = 0;
        std::array<float, 128> peaks{};
        int64_t start = 0;
        int64_t offset = 0;
        int64_t length = 0;
        int64_t fadeIn = 0;
        int64_t fadeOut = 0;
        int64_t sourceFrames = 0;
    };
    struct Track {
        std::string id;
        std::string name;
        Source source = Source::Processed;
        bool armed = false;
        bool muted = false;
        bool solo = false;
        float level = 1.0f;
        float pan = 0.0f;
        std::vector<Clip> clips;
        std::array<float, kWaveformBuckets> waveform{};
        size_t waveformCount = 0;
        Json options = Json::object();
    };
    struct AudioPreviewItem { std::string track, path; Clip original, processed; };
    std::vector<AudioPreviewItem> audioPreviewItems_;
    Json audioPreview_ = Json::object();
    uint64_t audioPreviewRevision_ = 0;
    void discardAudioPreviewUnlocked(bool removeFiles);
    bool renderAudioPreview(const Json& payload, std::string& error);
    bool applyAudioPreview(std::string& error);
    bool exportAudioPreview(const std::string& id, std::string& path, std::string& name, std::string& error, const Json& options);
    struct RingBlock {
        std::vector<float> samples;
        unsigned frames = 0;
        int64_t timelineFrame = 0;
        uint32_t mask = 0;
        uint32_t generation = 0;
        int64_t nextTimelineFrame = 0, loopBegin = 0, loopFinish = 0;
    };
    struct ActiveFile {
        size_t track = 0;
        std::string path;
        std::string relative;
        std::ofstream stream;
        uint64_t frames = 0;
        uint64_t flushedFrames = 0;
        float peak = 0.0f;
        recorder_wave::Format format;
    };

    struct EditState {
        std::vector<Track> tracks;
        Json settings;
        std::string label;
    };
    struct HistoryNode {
        std::string id, parent, preferred, label, checkpoint;
        int64_t created = 0;
        std::shared_ptr<const EditState> state;
    };
    struct AutomationPass {
        std::string token, strip, target, mode, error;
        EditState before;
        Json base, lane, points = Json::array();
        int64_t start = 0, last = 0, began = 0, origin = 0, length = INT64_MAX;
        double value = 0;
        int64_t lastControlMs = 0;
        bool midiTouch = false;
        bool active = false, changed = false;
    };
    std::unique_ptr<AutomationPass> automationPass_;
    std::string completedAutomationToken_;
    std::atomic<bool> automationPassActive_{false};
    std::atomic<int64_t> automationPositionFrame_{0};
    bool automationPerform(const Json& payload, std::string& error);
    bool finishAutomationUnlocked(bool cancel, int64_t frame, std::string& error);
    bool updateAutomationUnlocked(const std::string& phase, double value, int64_t frame, std::string& error);
    void serviceAutomation();
    std::pair<double, double> automationRangeUnlocked(const AutomationPass& pass);
    static constexpr size_t kHistoryLimit = 256;
    std::vector<HistoryNode> history_;
    std::string historyHead_;
    HistoryNode* historyNodeUnlocked(const std::string& id);
    const HistoryNode* historyNodeUnlocked(const std::string& id) const;
    void initializeHistoryUnlocked(const std::string& label);
    bool historyRoomUnlocked(std::string& error) const;
    bool historyTreeCommand(const std::string& operation, const Json& payload, std::string& error);
    bool checkoutHistoryUnlocked(const std::string& id, std::string& error);
    Json serializeHistoryUnlocked() const;
    bool loadHistoryUnlocked(const Json& root, std::string& error);
    std::string describeEditUnlocked(const std::string& label, const std::string& command, const Json& payload) const;
    EditState captureEditUnlocked(const std::string& label) const;
    void restoreEditUnlocked(const EditState& edit);
    void pushUndoUnlocked(EditState edit);
    bool executeCommand(const std::string& command, const Json& payload, std::string& error);
    bool historyCommand(bool redo, std::string& error);
    bool settingsCommand(const Json& payload, std::string& error);
    void publishSettingsUnlocked();
    std::string clipPath(const Track& track, const Clip& clip) const;
    void acknowledgePlayback() noexcept;
    bool servicePlayback();
    void mixTracks(const std::vector<Track>& tracks, const std::string& project, int64_t start,
                   unsigned frames, float* left, float* right, bool live, bool equalPower = false, bool smooth = false, unsigned rate = 0,
                   const Json* settings = nullptr, RecorderMixState* context = nullptr);
    void mixSourceTracks(const std::vector<Track>& tracks, const std::string& project, int64_t start,
                   unsigned frames, float* left, float* right, bool live, bool equalPower, bool smooth, unsigned rate, const Track* isolated = nullptr);
    RecorderMixState playbackMixer_;
    std::atomic<bool> exportCancelled_{false};
    std::atomic<bool> exporting_{false};
    std::atomic<unsigned> exportProgress_{0}, exportBatchIndex_{0}, exportBatchTotal_{0};
    std::atomic<bool> rendering_{false};
    std::atomic<unsigned> renderProgress_{0};
    bool mixerCommand(const std::string& operation, const Json& payload, std::string& error, bool alreadyLocked = false);
    bool renderTrackUnlocked(const std::string& id, const OfflineProcessor& processor, const std::string& label, bool freeze, double tail, std::string& error, unsigned leading = 0);
    Json serializeTracks(const std::vector<Track>& tracks) const;
    bool parseTracks(const Json& json, std::vector<Track>& tracks, std::string& error) const;
    bool projectCommand(const std::string& operation, const Json& payload, std::string& error);
    bool selectionCommand(const std::string& operation, const Json& payload, std::string& error);
    bool analyzeClip(const Json& payload, std::string& error);
    bool cleanClip(const std::string& operation, const Json& payload, std::string& error);
    bool automationCommand(const Json& payload, std::string& error);
    bool productionCommand(const std::string& operation, const Json& payload, std::string& error);
    bool takeAudition(const std::string& operation, const Json& payload, std::string& error);
    unsigned archivePunchRangeUnlocked(Track& track, int64_t begin, int64_t length, const std::string& takeSet);
    bool moveSection(const Json& payload, std::string& error);
    bool liveLayerCommand(bool redo, std::string& error);
    void synchronizeLinksUnlocked();
    void addDropoutUnlocked(int64_t offset, int64_t length);
    void replaceRangeUnlocked(std::vector<Track>& source, Track& track, int64_t start, int64_t length);
    Json projectTools_ = Json::object();
    Json retryPayload_ = Json::object();
    Json pendingLoop_ = Json::object();
    int64_t pendingLoopAt_ = 0;
    bool pendingLoopActive_ = false;
    std::atomic<int64_t> pendingStopFrame_{-1};
    std::string retryProject_;
    std::string recordBatchId_;
    bool preservePunchTakes_ = false;
    std::string recordTakeSet_;

    static const char* sourceName(Source source) noexcept;
    static bool parseSource(const std::string& text, Source& source) noexcept;
    static std::string uniqueId(const char* prefix);

    bool createProject(const std::string& name, std::string& error);
    bool openProject(const std::string& id, std::string& error);
    bool addTrack(const Json& payload, std::string& error);
    bool updateTrack(const Json& payload, std::string& error);
    bool deleteTrack(const Json& payload, std::string& error);
    bool editClip(const std::string& operation, const Json& payload, std::string& error);
    bool startRecording(const Json& payload, std::string& error);
    bool stopRecording(std::string& error, bool force = false);
    bool playbackCommand(const std::string& command, const Json& payload, std::string& error);
    bool duplicateProject(const Json& payload, std::string& error);
    bool projectCatalog(std::string& error);
    Json projectCatalog_ = Json::array();
    bool deleteProject(const Json& payload, std::string& error);
    bool exportPackage(const std::string& kind, std::string& path, std::string& name, std::string& error, const Json& options);
    bool writeExport(const std::string& kind, const std::string& trackId,
                     std::string& path, std::string& name, std::string& error, const Json& options);
    bool saveProjectUnlocked();
    void rebuildWaveformsUnlocked();
    bool saveRecoveryUnlocked();
    void refreshProjectsUnlocked();
    void recoverInterruptedProjects();
    void finalizeRecordingUnlocked();
    int64_t timelineFramesUnlocked() const;
    void requestPlaybackReset(int64_t frame) noexcept;
    unsigned renderTimelineBlock(int64_t start, unsigned frames, float* output);
    void worker();
    Track* findTrackUnlocked(const std::string& id);
    Clip* findClipUnlocked(const std::string& id, Track** owner = nullptr);

    std::string root_;
    std::string projectId_;
    std::string projectName_;
    unsigned projectSampleRate_ = 48000; // The file/timeline clock, independent of device negotiation.
    std::vector<std::string> projects_;
    std::vector<Track> tracks_;
    std::vector<ActiveFile> activeFiles_;
    int64_t recordStartFrame_ = 0;
    Json projectSettings_ = Json::object();
    EditState beforeRecording_;
    std::string recordMode_ = "overdub";
    int64_t recordLoopFrames_ = 0;
    std::atomic<int64_t> captureFrames_{0};
    std::atomic<bool> recordingLimitReached_{false};
    std::atomic<bool> startingPlayback_{false};
    std::atomic<int64_t> loopStart_{0};
    std::atomic<int64_t> loopEnd_{0};
    std::atomic<bool> loopEnabled_{false};
    unsigned captureSkip_ = 0;
    bool playbackBlockedForCapture_ = false; // audio thread only
    bool callbackReadinessValid_ = false, callbackReady_ = false; // one decision for the entire callback
    int64_t recordFrameLimit_ = 0; // published before recording_=true
    uint64_t revision_ = 0;
    std::atomic<uint32_t> projectBpmMilli_{120000};
    std::atomic<int> projectBeats_{4};
    std::atomic<int> projectBeatUnit_{4};
    std::atomic<int> projectCountInBars_{0};
    std::array<std::atomic<uint32_t>, kSourceCount> sourcePeaks_{};
    std::array<bool, 128> hiddenLayers_{};
    std::vector<unsigned> layerRedo_;
    std::atomic<unsigned> monitorMode_{0}; // auto, off, on (live input remains in the engine signal path)
    std::atomic<unsigned> clickLevel_{1000};
    std::atomic<unsigned> clickSubdivision_{1};
    std::atomic<bool> clickRecordingOnly_{false};
    int64_t recordingLatency_ = 0;
    std::atomic<bool> backingReady_{true};
    std::atomic<bool> retryBacking_{false};
    std::atomic<bool> immediateStop_{false};
    std::atomic<bool> resetAfterRecording_{false};
    std::atomic<int64_t> postRollRemaining_{-1};
    unsigned captureInputFrames_ = 0;
    bool finishAtLimit_ = false;
    bool replaceRecording_ = false;
    int64_t replaceFrames_ = 0;
    int64_t countInFrames_ = 0;
    std::vector<float> calibrationInput_;
    std::atomic<bool> calibrating_{false}, calibrationReady_{false};
    std::atomic<bool> calibrationWriting_{false};
    std::atomic<bool> calibrationMonitorHold_{false};
    std::atomic<unsigned> calibrationCursor_{0};
    Json calibrationResult_ = Json::object();
    void finishCalibration();

    std::vector<RingBlock> ring_;
    unsigned maxFrames_ = 0;
    std::atomic<unsigned> sampleRate_{48000};
    std::atomic<size_t> writeBlock_{0};
    std::atomic<size_t> readBlock_{0};
    RingBlock* currentBlock_ = nullptr;
    uint32_t currentMask_ = 0;
    uint32_t currentArmedMask_ = 0;
    std::atomic<bool> captureInProgress_{false};
    std::atomic<uint32_t> armedMask_{0};
    std::atomic<uint32_t> availableMask_{0};
    std::atomic<bool> recording_{false};
    std::atomic<bool> finalizing_{false};
    std::atomic<uint64_t> droppedBlocks_{0};
    std::atomic<uint64_t> writtenFrames_{0};
    std::atomic<uint32_t> queuePermille_{0};
    std::atomic<uint32_t> writeKbps_{0};

    std::vector<RingBlock> playbackRing_;
    unsigned playbackBlockFrames_ = 0;
    std::atomic<size_t> playbackWriteBlock_{0};
    std::atomic<size_t> playbackReadBlock_{0};
    size_t realtimePlaybackOffset_ = 0;
    uint32_t realtimePlaybackGeneration_ = 0;
    uint32_t workerPlaybackGeneration_ = 0;
    int64_t workerPlaybackFrame_ = 0;
    unsigned workerPlaybackPass_ = 0;
    std::atomic<int64_t> requestedPlaybackFrame_{0};
    std::atomic<int64_t> playbackPositionFrame_{0};
    std::atomic<uint32_t> playbackGeneration_{1};
    std::atomic<uint32_t> playbackAcknowledgedGeneration_{0};
    std::atomic<bool> playbackResetting_{false};
    std::atomic<bool> playbackPlaying_{false};
    std::atomic<bool> playbackPaused_{false};
    std::atomic<bool> playbackEof_{false};
    std::atomic<uint64_t> playbackUnderruns_{0};
    std::unordered_map<std::string, std::array<float, 2>> playbackTrackGains_;
    std::unordered_map<std::string, float> playbackPeaks_;
    std::vector<float> mixBeforeLeft_, mixBeforeRight_;
    std::unordered_map<std::string, unsigned> exportLeases_;

    std::thread worker_;
    std::atomic<bool> stopping_{false};
    mutable std::mutex stateMutex_;
    std::mutex commandMutex_; // Commands and recording commits form indivisible edit transactions.
    std::condition_variable wake_;
    std::string lastError_;
    bool writeFailed_ = false;
    std::string warning_;
    // Last disk-space/rate warning; retained between full state publications.
    mutable std::string storageWarning_;
    std::vector<std::string> recoveredFiles_;
};

} // namespace pimfx
