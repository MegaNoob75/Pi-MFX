#pragma once

#include "audio/AudioBackend.h"
#include "audio/PolyTuner.h"
#include "audio/MasterOutputSafety.h"
#include "audio/RtPriority.h"
#include "core/Json.h"
#include "core/LatestPointerMailbox.h"
#include "core/PreloadMemory.h"
#include "core/SpscQueue.h"
#include "host/Lv2Host.h"
#include "midi/Mapping.h"
#include "midi/ControllerHardware.h"
#include "midi/MidiInput.h"
#include "model/Storage.h"
#include "transport/MusicalTransport.h"
#include "backing/BackingTrackPlayer.h"
#include "looper/StereoLooper.h"
#include "drums/DrumMachine.h"
#include "recorder/MultitrackRecorder.h"
#include "extensions/ExtensionHost.h"

#include <atomic>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace pimfx {

/// Reading of the input signal's pitch, for the on-screen tuner.
struct TunerReading {
    bool valid = false;
    float frequency = 0.0f;
    float inputLevel = 0.0f;
    float confidence = 0.0f;
    int midiNote = 0;
    float cents = 0.0f;
    std::string noteName;
    poly::Strings polyFrequencies{};
};

/// The whole instrument.
///
/// Engine owns the audio device, the plugin chain, the preset library, and the
/// controller link, and is the only thing the control API talks to. Everything
/// that must not block audio runs on API, MIDI, housekeeping, preparation, or
/// media workers. State mutations use stateMutex_; audio consumes published
/// buffers/atomics and never takes those locks.
class Engine : public AudioProcessor {
public:
    explicit Engine(Paths paths);
    ~Engine() override;

    /// Loads settings, scans plugins, opens the audio device, and connects the
    /// controller. Returns false only for failures that make the engine
    /// useless; a missing audio device is reported through the state instead,
    /// so the user can fix it from the UI.
    bool start(std::string& error, bool recoverStartup = false);
    void stop();

    /// Invoked whenever anything the UI shows has changed. The listener is
    /// called on the control thread, never from audio.
    using StateListener = std::function<void(const Json&)>;
    void setStateListener(StateListener listener);

    // --- state -----------------------------------------------------------
    Json fullState() const;
    Json performanceState() const;   ///< the small, frequent update
    Json meterState() const;
    Json transportState() const;
    Json backingState() const;
    Json looperState(bool includeDetails = true) const;
    Json recorderState(bool includeDetails = true) const;
    bool recorderImport(const std::string& name, const std::string& bytes, const Json& options, std::string& error);
    Json drumState(bool includeDetails = true) const;
    Json catalogState(bool includePorts) const;
    Json audioDevicesState();
    Json midiPortsState() const;
    Json libraryState() const;
    Json diagnosticsState() const;
    bool libraryPathInUse(const std::string& path) const;
    const Paths& storagePaths() const { return storage_.paths(); }
    ExtensionHost& extensions() { return extensions_; }
    bool prepareBackup(bool includeLoop, std::string& error);
    void releaseBackupPreparation() { backupPreparing_.store(false, std::memory_order_release); }
    bool backupPreparing() const { return backupPreparing_.load(std::memory_order_acquire); }

    // --- audio -----------------------------------------------------------
    bool applyAudioSettings(const Json& json, std::string& error);
    void previewAudioSettings(const Json& json);
    bool applySystemSettings(const Json& json, std::string& error);
    void resetMeters();
    bool applyTransportSettings(const Json& json, std::string& error);
    bool transportCues(const Json& json,std::string& error);
    bool transportPlay(bool restart, std::string& error);
    bool transportStop(std::string& error);
    bool transportRestart(std::string& error);
    bool backingImport(const std::string& name, const std::string& bytes, std::string& error);
    bool backingCommand(const std::string& command, const Json& payload, std::string& error);
    bool applyLooperSettings(const Json& json, std::string& error);
    bool looperCommand(const std::string& command, const Json& payload, std::string& error);
    bool looperExport(const std::string& requestedName, std::string& contents,
                      std::string& name, std::string& error) const;
    bool recorderCommand(const std::string& command, const Json& payload, std::string& error);
    bool recorderExport(const std::string& kind, const std::string& trackId,
                        std::string& path, std::string& name, std::string& error, const Json& options = Json::object());
    bool drumImport(unsigned voice, const std::string& name, const std::string& bytes, std::string& error);
    bool drumLibraryImport(const std::string& relative, const std::string& bytes, Json& result, std::string& error);
    bool drumLibraryRead(const std::string& relative, std::string& bytes, std::string& error) const;
    bool drumCommand(const std::string& command, const Json& payload, std::string& error);

    // --- banks and presets -----------------------------------------------
    bool selectPreset(const std::string& bankId, const std::string& presetId, std::string& error);
    bool selectBank(const std::string& bankId, std::string& error);
    bool stepPreset(int delta, std::string& error);
    bool stepBank(int delta, std::string& error);
    bool stepSnapshot(int delta, std::string& error);
    bool reloadStoredPreset(std::string& error);
    bool savePreset(std::string& error);
    bool savePresetAs(const std::string& name, std::string& error);
    bool createPreset(const std::string& name, std::string& error);
    bool createPreset(const std::string& name, const std::string& bankId, std::string& error);
    bool renamePreset(const std::string& presetId, const std::string& name, std::string& error);
    bool deletePreset(const std::string& presetId, std::string& error);
    bool reorderPreset(const std::string& presetId, int newIndex, std::string& error);
    bool movePresetToBank(const std::string& presetId, const std::string& targetBankId, int newIndex, std::string& error);
    bool createBank(const std::string& name, std::string& error);
    bool renameBank(const std::string& bankId, const std::string& name, std::string& error);
    bool deleteBank(const std::string& bankId, std::string& error);
    bool reorderBank(const std::string& bankId, int newIndex, std::string& error);
    Json exportBank(const std::string& bankId) const;
    bool importBank(const Json& json, std::string& error);
    Json exportPreset(const std::string& presetId) const;
    bool importPreset(const Json& json, const std::string& bankId, std::string& error);
    bool exportPresetForCommunity(const std::string& bankId, const std::string& presetId,
                                  Preset& preset, std::string& error);
    bool importCommunityPreset(const Json& manifest, bool incomplete,
                               std::string& bankId, std::string& error);
    bool uninstallCommunityPreset(const std::string& catalogId, int& removed, std::string& error);

    // --- chain -----------------------------------------------------------
    bool addEffect(const std::string& uri, int index, std::string& slotId, std::string& error,
                   const Json& layout = Json());
    bool editRouting(const Json& values, std::string& error);
    bool replaceEffect(const std::string& slotId, const std::string& uri, std::string& newSlotId, std::string& error);
    bool removeEffect(const std::string& slotId, std::string& error);
    bool setEffectEnabled(const std::string& slotId, bool enabled, std::string& error,
                          bool persist = true);
    bool setControlValue(const std::string& slotId, const std::string& portSymbol,
                         float value, std::string& error, bool persist = true);
    bool setControlValues(const std::string& slotId, const Json& controls, std::string& error);
    bool setTempoLink(const std::string& slotId, const std::string& portSymbol,
                      double quarterNoteBeats, std::string& error);
    bool setEffectProperty(const std::string& slotId, const std::string& propertyUri,
                           const std::string& path, std::string& error, bool persist = true);
    bool setBypassAll(bool bypassed);
    bool bypassAll() const;

    // --- snapshots -------------------------------------------------------
    bool captureSnapshot(const std::string& name, int slot, std::string& snapshotId, std::string& error);
    bool selectSnapshot(const std::string& snapshotId, std::string& error);
    bool updateSnapshot(const std::string& snapshotId, std::string& error);
    bool renameSnapshot(const std::string& snapshotId, const std::string& name, std::string& error);
    bool colorSnapshot(const std::string& snapshotId, const std::string& color, std::string& error);
    bool deleteSnapshot(const std::string& snapshotId, std::string& error);
    bool setSnapshotMode(bool enabled);
    /// Puts the live chain back to the stored base preset, discarding a
    /// snapshot that is being auditioned or edited.
    bool restoreLiveFromStoredPreset(std::string& error);
    Json withEditorHistory(const std::string& key, bool finished, bool& ok,
                           const std::function<Json()>& work);
    bool stepEditorHistory(bool redo, std::string& error);
    void resetEditorHistory();

    // --- controller ------------------------------------------------------
    bool applyControllerConfig(const Json& json, std::string& error);
    bool applyPresetAssignments(const Json& json, std::string& error);
    bool connectController(const std::string& port, std::string& error);
    void disconnectController();
    bool beginControlLearn(const std::string& controlId, std::string& error);
    bool controllerHardwareCommand(const std::string& action, const Json& payload, std::string& error);
    void cancelControlLearn();
    /// Presses a control from the browser. This is what makes a tablet a
    /// complete control surface with no hardware attached.
    bool pressVirtualControl(const std::string& controlId, bool pressed, std::string& error);
    bool fireVirtualAction(const std::string& controlId, const std::string& fire, std::string& error,
                           bool immediate = false);
    void cancelVirtualHold(const std::string& controlId);
    /// Sets a pot, slider or expression pedal from the screen. `value` is 0-1
    /// as the on-screen control is pointing.
    bool setVirtualControlValue(const std::string& controlId, float value, std::string& error);
    bool turnVirtualEncoder(const std::string& controlId, int delta, std::string& error);
    /// Binds a physical or virtual control for one preset. ownerBankId and
    /// ownerPresetId are optional and default to the active preset.
    bool bindPresetControl(const Json& json, std::string& error);
    bool applyVirtualControlsConfig(const Json& json, std::string& error);
    bool selectVirtualSurfaceControl(const std::string& controlId, std::string& error);
    bool pressVirtualSurfaceControl(const std::string& controlId, bool pressed, std::string& error);
    bool setVirtualSurfaceControlValue(const std::string& controlId, float value, std::string& error);
    bool turnVirtualSurfaceEncoder(const std::string& controlId, int delta, std::string& error);
    bool turnSelectedVirtualControl(int delta, std::string& error);
    bool toggleVirtualControlFine(std::string& error);
    bool validatePresetEvent(const std::string& expectedPresetId, std::string& error) const;
    /// Session-only switch→preset map used by Performance encoder "session"
    /// mode. Never written to settings, so a reboot restores saved assignments.
    bool applySessionPresets(const Json& json, std::string& error);

    // --- UI preferences --------------------------------------------------
    bool applyUiSettings(const Json& json, std::string& error);

    // --- library ---------------------------------------------------------
    bool storeLibraryFile(const std::string& kind, const std::string& name,
                          const std::string& contents, std::string& storedPath, std::string& error);
    bool storeLibraryFile(const std::string& kind, const std::string& name,
                          const std::string& contents, const std::string& directory,
                          bool overwrite, std::string& storedPath, std::string& error);
    bool deleteLibraryFile(const std::string& kind, const std::string& path, std::string& error);
    Json libraryList(const std::string& kind, const std::string& directory, std::string& error);
    Json libraryTree(const std::string& kind, std::string& error);
    bool libraryMkdir(const std::string& kind, const std::string& directory, std::string& error);
    bool libraryRename(const std::string& kind, const std::string& path,
                       const std::string& newName, std::string& error);
    bool libraryMove(const std::string& path, const std::string& kind, const std::string& directory,
                     std::string& error);
    Json readLibraryFile(const std::string& kind, const std::string& path, std::string& error);

    Storage& storage() { return storage_; }
    Lv2Catalog& catalog() { return catalog_; }
    const Settings& settings() const { return settings_; }

    /// Pushes full state to UI listeners. Used after a catalog rescan so
    /// pluginCount updates without restarting audio.
    void publishState();

    void tapTempo();
    TunerReading tuner() const;
    void setTunerEnabled(bool enabled);
    void setTunerViewState(bool open, bool muted);

    // --- AudioProcessor --------------------------------------------------
    void processAudio(const float* const* inputs, unsigned inputChannels,
                      float* const* outputs, unsigned outputChannels,
                      unsigned frames) override;
    void prepareToPlay(unsigned sampleRate, unsigned maxFrames) override;
    void releaseResources() override;

private:
    struct RoutingEdge {
        size_t source = 0, destination = 0;
        std::atomic<float> levelDb{0}, pan{0};
        std::atomic<bool> mute{false}, solo{false};
        float left = 1, right = 1;
    };
    /// One live plugin plus the flag the audio thread reads to decide whether
    /// to run it.
    struct ChainSlot {
        std::string id;
        // Structural edits keep unaffected processors alive across the
        // chain swap. Ownership changes only on non-audio threads.
        std::shared_ptr<PluginInstance> plugin;
        // Preparation must only run newly created, unpublished processors.
        bool retainedProcessor = false;
        std::atomic<bool> enabled{true};
        std::atomic<int> pendingEnabled{-1};
        std::atomic<float> inputPeak{0.0f};
        std::atomic<float> outputPeak{0.0f};
    };

    /// A whole signal chain. Chains are built on control/preload workers and
    /// handed to audio by pointer swap, never edited in place.
    struct Chain {
        ~Chain() {
            // A plugin may still reference its last connected audio buffers
            // while stopping its workers. Release it before those buffers.
            slots.clear();
        }
        struct Node {
            std::string id;
            ChainSlot* slot = nullptr;
            bool active = false;
            bool mixBypassed = false;
            std::vector<std::vector<float>> input, output;
            std::vector<float*> inputPointers, outputPointers;
            std::vector<RoutingEdge*> incoming;
        };
        std::vector<Node> nodes;
        std::vector<std::unique_ptr<RoutingEdge>> edges;
        std::vector<std::unique_ptr<ChainSlot>> slots;
        std::vector<std::vector<float>> bufferA;
        std::vector<std::vector<float>> bufferB;
        std::vector<float*> pointersA;
        std::vector<float*> pointersB;
        std::string presetId;
        unsigned channels = 2;
        float outputGain = 1.0f;
        uint64_t publicationGeneration = 0;
        bool presetSelection = false; // Immutable control-side notification hint.
        bool rebindOnSwap = false;
    };

    /// Pins retired chains while non-audio threads inspect the current one.
    /// The audio thread remains lock-free; housekeeping simply postpones
    /// deletion while any control-side reader is active.
    class ActiveChainReadGuard {
    public:
        explicit ActiveChainReadGuard(const Engine& engine) noexcept
            : engine_(engine) {
            engine_.chainReaders_.fetch_add(1, std::memory_order_acq_rel);
            chain_ = engine_.activeChain_.load(std::memory_order_acquire);
        }
        ~ActiveChainReadGuard() {
            engine_.chainReaders_.fetch_sub(1, std::memory_order_release);
        }
        Chain* get() const noexcept { return chain_; }

        ActiveChainReadGuard(const ActiveChainReadGuard&) = delete;
        ActiveChainReadGuard& operator=(const ActiveChainReadGuard&) = delete;

    private:
        const Engine& engine_;
        Chain* chain_ = nullptr;
    };

    struct RetiredChain {
        Chain* chain = nullptr;
        uint64_t generation = 0;
    };

    bool restartAudio(std::string& error);
    bool canRestartAudio(unsigned sampleRate, std::string& error) const;
    void publishChain(std::unique_ptr<Chain> chain);
    void publishPreparedChain(std::unique_ptr<Chain> chain);
    bool chainNeedsPreparation(const Chain& chain) const noexcept;
    bool prepareChainForPublication(Chain& chain, uint64_t requestGeneration);
    void chainPreparationThread();
    void startChainPreparationThread();
    void stopChainPreparationThread();
    void cancelChainPreparationsLocked();
    void collectRetiredChains();
    bool swapPendingChainFromAudio();
    bool activeChainReadyForPreset(const Preset& preset) const noexcept;
    bool immediatePresetTapAllowed(const ControllerControl* control = nullptr) const;
    std::vector<std::string> immediatePresetTapControls() const;
    void beginAudioTransitionBlock();
    bool applyDeferredTransitionStateFromAudio();
    bool activeChainTransitionPending() const;
    void applyPresetTransition(float* const* outputs, unsigned outputChannels,
                               unsigned frames);
    void applyMasterOutputSafety(float* const* outputs, unsigned outputChannels,
                                 unsigned frames, const float* dryInput, float dryGain);
    void configureAudioSafety(const AudioSettings& settings);
    struct ChainBuildContext {
        AudioSettings audio;
        unsigned rate = 48000, frames = 64;
        bool tempoEnabled = false;
        double bpm = 120;
        std::function<bool()> canContinue;
    };
    std::unique_ptr<Chain> buildChain(const Preset& preset, std::string& error,
                                    const Chain* retained = nullptr,
                                    const std::string& recreatedSlotId = "",
                                    const ChainBuildContext* background = nullptr);
    bool reampRecorder(const Json& payload, std::string& error);
    void processOfflineChain(Chain& chain, float* left, float* right, unsigned frames, const TransportBlock& transport);
    Preset recalledPresetUnlocked(const Preset& preset) const;
    ChainBuildContext preloadContextUnlocked(const Preset& preset) const;
    std::string preloadKey(const Preset& preset, const ChainBuildContext& context) const;
    void refreshBankPreload();
    void bankPreloadThread();
    void invalidateBankPreload();
    std::unique_ptr<Chain> takePreloadedChain(const Preset& preset);
    Json bankPreloadState() const;
    void publishEmptyChain();
    bool validateGraphEditChain(const Chain* chain, std::string& error) const;
    void applySnapshotToChain(const Snapshot& snapshot);
    Snapshot captureCurrentChain(const std::string& name) const;
    Json captureBackupSession();
    Snapshot* findSnapshotBySlot(Preset& preset, int slot);
    const Snapshot* findSnapshotBySlot(const Preset& preset, int slot) const;
    void restoreStoredPresetToChainUnlocked(Preset& preset);
    void restoreSessionOrStoredPresetToChainUnlocked(Preset& preset);
    void forgetRememberedSnapshot(Preset& preset);
    void rememberSnapshot(Preset& preset, int slot, bool enabled);
    bool toggleRememberedSnapshotUnlocked(Preset& preset, std::string& error);
    bool applyRememberedSnapshotUnlocked(Preset& preset);
    bool pressSnapshotSlotUnlocked(Preset& preset, int slot, std::string& error);

    Preset* activePreset();
    const Preset* activePreset() const;
    Preset* activeSessionDraft(bool create);
    const Preset* activeSessionDraft() const;
    const Preset* effectiveActivePreset() const;
    void captureChainIntoPreset(Preset& preset);
    void captureActiveSessionDraft();
    void clearSessionDraft(const std::string& presetId);
    Bank* activeBank();
    const Bank* activeBank() const;
    Bank* findBank(const std::string& bankId);
    Bank* findBankForPreset(const std::string& presetId);
    Preset* findPresetAnywhere(const std::string& presetId);
    void syncPresetFromChain();
    void persistActiveBankUnlocked();
    void persistBankUnlocked(Bank* bank, bool syncFromChain);
    void flushPendingBasePresetUnlocked();
    void requestBankPersist(const std::string& bankId);
    void requestSettingsPersist();
    void flushPendingPersistence(bool force = false);
    bool persistSettings(std::string* error = nullptr);
    void notify();
    void notifyPresetSelection();
    void notifyPublishedChain();
    void notifyState(bool allowPresetSwitch);
    Json stateSnapshot(bool includeBanks) const;
    void notifyPerformance();
    void notifyUiNav(int delta, bool select, const std::string& virtualControlAction = "");
    void notifyUiView(const std::string& view);

    void handleMidiMessage(const MidiMessage& message);
    void handleSysEx(const std::vector<uint8_t>& sysex);
    void overlayPresetBind(ActionRequest& request);
    void migrateHardwareParameterBinds();
    void runAction(const ActionRequest& request);
    void runVirtualControlProxy(const ActionRequest& request);
    VirtualControlsConfig effectiveVirtualControlsConfig() const;
    std::optional<VirtualControl> findVirtualControl(const std::string& controlId) const;
    bool toggleBoundParameter(const ParameterBinding& binding, std::string& error);
    bool proxyCatchAllows(const ActionRequest& request, const ParameterBinding& binding);
    bool bindingTargetPosition(const ParameterBinding& binding, float& position) const;
    bool nudgeEncoderParameter(const ActionRequest& request, std::string& error);
    void armAnalogCatchUnlocked();
    bool analogCatchAllows(const ActionRequest& request);
    void writeStoredControlUnlocked(const std::string& slotId, const std::string& portSymbol, float value);
    void applyTempoLinksUnlocked(const Preset& preset, bool deferControls = false);
    void refreshLeds();
    Json describeControllerRuntime() const;

    void tunerThread();
    void housekeepingThread();

    Storage storage_;
    ExtensionHost extensions_;
    Settings settings_;
    std::vector<Bank> banks_;
    std::string activeBankId_;
    // Browsing banks must not change the owner of the sounding preset.
    std::string browseBankId_;
    std::string browseBankId() const;
    std::string activePresetId_;
    /// Unsaved, engine-owned working copies. These deliberately never enter
    /// bank serialization; Save promotes one copy and Reload discards it.
    std::unordered_map<std::string, Preset> sessionPresetDrafts_;
    std::string editorHistoryPresetId_, editorGesture_;
    std::vector<Preset> editorUndo_, editorRedo_;
    std::atomic<bool> backupPreparing_{false};
    std::optional<Preset> recoveryLivePreset_;
    std::string activeVirtualControlId_;
    uint64_t virtualControlRevision_ = 0;

    Lv2Catalog catalog_;
    std::unique_ptr<AudioBackend> backend_;
    std::string audioDeviceName_;
    AudioMetrics metrics_;
    std::atomic<float> engineCpuLoad_{0.0f};
    std::atomic<bool> engineCpuLoadAvailable_{false};
    // System-wide RAM snapshot, protected by stateMutex_; sampled by housekeeping.
    int64_t memoryTotalBytes_ = 0;
    int64_t memoryFreeBytes_ = 0;
    // CPU temperature snapshot, protected by stateMutex_; sampled by housekeeping.
    double cpuTemperatureC_ = 0.0;
    bool cpuTemperatureAvailable_ = false;
    std::unique_ptr<rt::CpuLatencyGuard> latencyGuard_;

    std::atomic<Chain*> activeChain_{nullptr};
    LatestPointerMailbox<Chain> pendingChain_;
    SpscQueue<RetiredChain> retiredChainQueue_{128};
    Chain* deferredRetiredChain_ = nullptr; // audio thread only
    std::vector<std::pair<std::unique_ptr<Chain>, uint64_t>> retiredChains_;
    std::atomic<uint64_t> audioGeneration_{0};
    mutable std::atomic<uint32_t> chainReaders_{0};
    std::atomic<uint64_t> chainPublicationGeneration_{0};
    std::atomic<bool> chainStateDirty_{false};
    // Protected by stateMutex_. A general edit during preparation must still
    // publish a full library after the chain swap.
    bool fullStatePending_ = true;
    uint64_t bankLibraryRevision_ = 1;
    std::string deferredPresetReloadId_; // Control-side double tap during chain preparation.
    std::atomic<bool> chainPreparationTimedOut_{false};
    mutable std::mutex chainMutex_;

    std::thread chainPreparationWorker_;
    std::mutex chainPreparationMutex_;
    std::condition_variable chainPreparationWake_;
    std::unique_ptr<Chain> chainAwaitingPreparation_;
    std::atomic<bool> chainPreparationStopping_{false};
    std::atomic<uint64_t> chainPreparationRequestGeneration_{0};

    struct PreloadEntry {
        std::string key;
        std::unique_ptr<Chain> chain;
        int64_t bytes = 0;
    };
    struct BankPreloadRequest {
        std::string bankId, key, activePresetId;
        std::vector<Preset> presets;
        std::vector<ChainBuildContext> contexts;
        std::vector<std::string> keys;
        std::shared_ptr<Lv2Catalog::Impl> catalogWorld;
    };
    // No audio callback touches the cache. Worker builds from immutable copies;
    // selection moves ownership through the existing chain publication path.
    std::thread bankPreloadWorker_;
    mutable std::mutex bankPreloadMutex_;
    BankPreloadRequest bankPreloadRequest_;
    std::unordered_map<std::string, PreloadEntry> bankPreloadedChains_;
    std::atomic<uint64_t> bankPreloadGeneration_{0};
    std::atomic<uint64_t> bankPreloadAssetRevision_{0};
    PreloadMemory bankPreloadBaseline_;
    int64_t bankPreloadBudget_ = 0, bankPreloadBytes_ = 0;
    std::string bankPreloadStatus_ = "Waiting for audio";
    std::string bankPreloadLastSelection_;
    int bankPreloadHits_ = 0;
    bool bankPreloadReady_ = false;
    std::atomic<bool> bankPreloadAllowed_{false};
    std::atomic<bool> bankPreloadForeground_{false};

    std::atomic<bool> bypassAll_{false};
    std::atomic<int> pendingBypassAll_{-1};
    std::atomic<bool> snapshotMode_{false};
    int presetReloadCount_ = 0;
    std::atomic<float> inputGain_{1.0f};
    std::atomic<float> outputGain_{1.0f};
    std::atomic<float> targetOutputGain_{1.0f};
    std::atomic<unsigned> guitarInputChannel_{1};
    std::atomic<float> guitarInputPeak_{0.0f};
    std::atomic<float> guitarInputRms_{0.0f};

    std::atomic<bool> muteOnChangeEnabled_{true};
    std::atomic<bool> transitionRequested_{false};
    std::atomic<bool> chainPublicationExpected_{false};
    MasterOutputSafety outputSafety_;

    MidiInput midi_;
    ControllerRuntime controller_;
    ControllerHardware controllerHardware_;
    bool controllerHardwareCapable_ = false;
    bool controllerGuidedAnalogCapable_ = false;
    bool controllerConnecting_ = false; // stateMutex_; MIDI stop/join runs outside it
    std::string audioError_;
    std::string persistenceError_; // stateMutex_; failed settings are retried by housekeeping
    std::string controllerError_;
    std::string controllerFirmwareVersion_;
    bool controllerFirmwareUpdateRequired_ = false;
    std::vector<std::string> missingPluginFiles_;
    std::vector<std::string> brokenBankFiles_;

    // Tuner: the audio thread copies a decimated mono signal into this ring
    // and a background thread does the analysis, so pitch detection can never
    // affect the audio path.
    std::vector<std::atomic<float>> tunerRing_;
    std::atomic<size_t> tunerWrite_{0};
    std::atomic<bool> tunerEnabled_{true};
    std::atomic<bool> tunerViewOpen_{false};
    std::atomic<bool> tunerOutputMuted_{false};
    float tunerOutputGain_ = 1.0f;
    float tunerDryMix_ = 0.0f;
    std::atomic<float> tunerThreshold_{0.0025f};
    std::atomic<float> tunerAnalysisBoost_{1.0f};
    std::atomic<bool> tunerAutoBoost_{true};
    std::atomic<bool> tunerExtendedRange_{false};
    mutable std::mutex tunerMutex_;
    poly::Strings polyTargets_{};
    void configurePolyTuner(const Json& tuner);
    TunerReading tunerReading_;

    std::thread tunerThread_;
    std::thread housekeepingThread_;
    std::atomic<bool> shuttingDown_{false};
    std::atomic<bool> bankPersistPending_{false};
    std::atomic<int64_t> bankPersistDueMs_{0};
    std::unordered_set<std::string> pendingBankPersistIds_;
    bool settingsPersistPending_ = false;

    std::atomic<unsigned> sampleRate_{48000};
    std::atomic<unsigned> maxFrames_{64};
    MusicalTransport transport_;
    std::atomic<bool> transportEnabled_{false};
    std::unique_ptr<BackingTrackPlayer> backing_;
    std::atomic<bool> backingEnabled_{false};
    std::unique_ptr<StereoLooper> looper_;
    std::unique_ptr<MultitrackRecorder> recorder_;
    std::atomic<bool> recorderEnabled_{false};
    std::atomic<bool> recorderOwnsTransport_{false};
    std::atomic<bool> recorderOwnsBacking_{false};
    std::vector<std::vector<float>> recorderBackingBus_;
    std::vector<float*> recorderBackingPointers_;
    std::unique_ptr<DrumMachine> drums_;
    std::atomic<bool> drumsEnabled_{false};
    std::atomic<bool> drumsOwnTransport_{false};
    std::vector<std::vector<float>> recorderDrumBus_;
    std::vector<float*> recorderDrumPointers_;

    struct AnalogCatch {
        bool waiting = true;
        float lastVisual = -1.0f;
    };
    std::unordered_map<std::string, AnalogCatch> analogCatch_;

    struct ProxyCatch {
        std::string virtualControlId;
        std::string presetId;
        float lastVisual = -1.0f;
        bool acquired = false;
    };
    std::unordered_map<std::string, ProxyCatch> proxyCatch_;
    std::unordered_map<std::string, std::chrono::steady_clock::time_point> proxyEncoderAt_;
    std::unordered_map<std::string, int> proxyEncoderBurst_;
    bool proxyFineMode_ = false;

    struct SessionPreset {
        std::string bankId;
        std::string presetId;
    };
    std::unordered_map<std::string, SessionPreset> sessionPresets_;

    void applyControllerFeel();
    bool sessionPresetForControl(const std::string& controlId, std::string& bankId, std::string& presetId) const;

    StateListener listener_;
    mutable std::mutex listenerMutex_;
    mutable std::recursive_mutex stateMutex_;
    // Lock order: state -> media -> service state; no media operation may
    // acquire engine state. Workers never take the engine media lock.
    mutable std::recursive_mutex mediaMutex_;
    const std::string stateEpoch_ = newId("engine");
    mutable uint64_t stateRevision_ = 0; // stateMutex_, shared by full/performance snapshots
};

} // namespace pimfx
