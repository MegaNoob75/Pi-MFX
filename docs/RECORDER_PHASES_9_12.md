# Final recorder delivery: phases 9–12

The user supplied this detailed final-chunk checklist on 2026-11-29. It replaces
any inferred or reduced scope. Unchecked items are outstanding, not implemented
features. Source work and Raspberry Pi acceptance are separate gates. Windows UI
builds and tests are recorded in the audit below; C++ compilation and hardware
validation remain for the Pi.

## Phase 9: automation and external control

- [x] Authored Read/Off envelopes for volume, pan, mute, sends and numeric effect-slot parameters (source only).
- [x] Desktop envelope graph with draggable/drawn points; ramp, Linear/Hold/Smooth curves, copy/paste, scale and thin (source only).
- [x] Read/Off lanes plus explicit Touch/Latch/Write passes and temporary Override from a dedicated UI performance control or assigned MIDI expression/slider/pot; Finish/Stop creates one undoable pass (source only).
- [ ] Multi-lane simultaneous capture, capture while recording audio/looping, and capture from every ordinary mixer control. Current passes deliberately require non-looping playback, operate one selected lane, and serialize other edits.
- [x] MIDI Touch releases after 300 ms idle; mouse/touch release is immediate. Failed pass saves retain Finish/Cancel controls for retry (source only).
- [x] Fixed song time or clip-relative envelopes, bounded by the anchor clip; user-selectable. Splitting keeps the binding on the original piece (source only).
- [x] Simplified touchscreen Read/bypass controls (source only).
- [x] Touch options include a selected-lane performance control and pass Finish/Cancel; detailed envelope editing stays on desktop (source only).
- [x] Assignable play/stop, record, saved-range punch, loop, retry, controller-track next take, and Undo/Redo including loop layers (source only).
- [x] Existing controller MIDI mapping reaches recorder transport actions; assigned expression/pot/slider performs the selected track/bus/master/send/FX envelope, with active-pass hardware indication (source only).
- [ ] Independent persistent per-track MIDI mappings and parameter-value feedback to external motorized/fader controllers.
- [ ] Optional MIDI clock sync with an explicit clock leader.

## Phase 10: interchange, project management and finishing

- [x] Desktop drop, local file picker and Pi-library picker for supported WAVs (source only).
- [x] Optional system libsndfile decodes supported mono/stereo formats to private float WAV before conversion/import; available codecs depend on the Pi build. Timestamp placement requires a supported Broadcast WAV (source only).
- [x] WAV import sample conversion and playhead/start/Broadcast-WAV time-reference placement (source only).
- [ ] Validate resampling quality, large files, timestamp fixtures and cancellation on Pi.
- [x] Aligned processed/dry batch stems in TAR, track/bus/mix export, local S–E and named-section export (source only).
- [x] Export sample rate/bit depth, TPDF dither, peak normalization and separate headroom (source only).
- [x] Optional system libebur128 integrated loudness/true peak, configurable tails and silent end padding (source only).
- [x] Background export with progress and a separate cancellation command (source only).
- [x] Portable TAR archive with project manifest, retained-history media, snapshots and a project summary; missing required media rejects packaging (source only).
- [x] Duplicate, Save As, reusable empty track/mix templates and New From Template; copies retain history/snapshots, validate required media, and stage before publication (source only).
- [x] Imported WAVs are copied into private project media; named version snapshots already exist.
- [x] JSON project summary with tempo, tuning, track routing and recording notes (source only).
- [x] Project picker search, name/recent/modified/storage sorting, template filter and per-project storage usage; recent order is local to each browser (source only).
- [x] Stereo mix and individual processed stems exist from earlier phases.
- [x] Reviewed unused-media cleanup and named version snapshots exist.

## Phase 11: advanced audio

- [x] Optional system SoundTouch pitch-preserving stretch and pitch/transposition; 8–48 kHz projects, 200 ms–10 minute clips, 0.5–2x duration, ±12 semitones (source only).
- [x] Transient/silence analysis, onset-interval tempo estimate and phrase tap-to-match (source only).
- [x] Transient-to-grid quantize preview, strength control, fixed endpoints and rejection/skipping of unsafe segments (source only).
- [x] Desktop draggable/manual stretch-marker preview with exact source/destination seconds, aligned grouped partners, fixed clip endpoints and 2 ms join tapers (source only).
- [ ] Persistent musical-time clip modes and automatic stretching when project tempo changes. Timing marker drafts are local until rendered; applied audio is retained by project history.
- [x] Silence detection, grouped strip-silence and reversible DC-offset removal (source only).
- [x] Soft noise-gate cleanup and isolated-spike click repair with audition; spectral noise-profile reduction is not implemented (source only).
- [x] Engine-owned preview, raw-source audio audition, Apply/Discard, grouped one-step Undo, progress/cancellation and save-failure retry; preview audio download is separately cancellable and token-checked (source only).
- [x] Touch Edit Controls exposes Fit Phrase to Bars with preview/apply (source only).

## Phase 12: integration and release acceptance

- [ ] Supported track counts across rates/effect loads, measured on Pi.
- [ ] Long capture/overdubs/seamless loops; alignment/latency, measured on Pi.
- [ ] Shutdown/disconnection/full-storage recovery, exercised on Pi.
- [ ] Undo across recording/editing/save; simultaneous touch/PC/footswitch.
- [x] CPU/disk-queue/audio-xrun indicators and freeze/bounce guidance (source only).
- [ ] Responsive transport during peaks/import/export, measured under load on Pi.
- [x] CPU/disk-queue/underrun warnings suggest freezing/bouncing or checking storage (source only).
- [x] Added context explanations for new actions; existing shortcut help, keyboard time inputs, focus-trapped dialogs and user-created templates remain available (source only).
- [ ] Full keyboard/focus/contrast acceptance and curated example templates.

## UI direction accepted alongside this checklist

- [x] Selection actions are always visible; no More Selection Actions disclosure.
- [x] Recording/loop options default expanded.
- [x] Recorder pages move to the top action row with distinct folder tabs.
- [ ] Visual acceptance on desktop and the physical unit.

## Acceptance evidence

`git diff --check` passes. Regression **source**, not executed here, covers
revision validation, import conversion, authored/clip-relative automation,
insert reorder/removal and Undo, pass save-failure retry and temporary Override,
analysis/cleanup, processing preview rollback, range/stem/package export, and
copy/template creation with missing-media rejection. Optional SoundTouch cases
check pitch, duration and stretch-marker preview. C++ compilation, listening,
MIDI hardware and performance tests remain for the Pi. The Windows production UI
build and all 39 UI tests passed; limited deployed-browser checks and their scope
are recorded in [RECORDER_AUDIT_2026_11_29.md](RECORDER_AUDIT_2026_11_29.md).

The complete physical acceptance worksheet is [RECORDER_PI_ACCEPTANCE.md](RECORDER_PI_ACCEPTANCE.md).
