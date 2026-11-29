# Multitrack recorder delivery roadmap

Phases 1–8 are implemented in source within the scope below. Compilation,
automated test execution, visual checks, and audio/performance acceptance on
Raspberry Pi remain pending. No Windows compilation or test execution was
performed. This is not a hardware-validated production release.

One Pi-owned project serves two control surfaces: Touch for quickly recording
a few parts and making basic edits, Desktop for precise mouse/keyboard work.
Closing a browser does not stop the engine's recording or playback.

## Delivery groups

1. **Phases 1–5:** engine/reliability, recording, touch/desktop workspaces,
   nondestructive editing, and looping. Source implementation below.
2. **Phases 6–8:** expanded punch workflows, take lanes/comping, full song
   arrangement, buses/sends/inserts, mix snapshots, freezing, and reamping.
3. **Phases 9–12:** automation/control expansion, general interchange,
   advanced audio processing, and full workstation acceptance. See the [detailed scope and completion state](RECORDER_PHASES_9_12.md).

## Phase 1: engine and reliability

- Disk-streamed capture/playback, preallocated callback buffers, and bounded
  recording admission/finalization. Audio callbacks do no filesystem work.
- Shared start gate for playback, count-in, recording, and backing restart.
  Click/drums/looper use the recorder transport block, including loop boundaries
  and queued region jumps. Transport state and beat indicators follow that clock.
- Per-project latency compensation, manual adjustment, and pulse/correlation
  loopback measurement. Additional effect-plugin delay can require clip nudging.
- Mono/stereo WAV recording and 16-bit PCM, 24-bit PCM, or 32-bit float encoding.
  One WAV reader serves playback, peaks, recovery, and export; old files retain
  their own encoding when the recording preference changes.
- Project format 5, version 1/2/3/4 loading, atomic manifests with rollback,
  interrupted-take journals, and recovery of loop/replacement/latency metadata.
- Up to 256 branching history states persist in the project manifest, with checkpoints, preferred redo branches and explicit pruning. Source recordings
  survive clip/track removal. Reviewed cleanup protects current clips, history,
  snapshots, pending recovery, and active exports.
- Named snapshots/restore, missing-media detection and project-local relinking.
- Source/track/master peaks, clipping indicators, space/rate estimates, persistent
  dropout markers, and silence padding instead of shortened/shifted takes.
- Playback starvation during capture stops/finalizes the take. Global Stop
  bypasses long media operations and still protects an admitted final callback.

Back up projects before upgrading. Older engines must not rewrite format 5 files. Legacy undo/redo stacks migrate to a history branch.

## Phase 2: recording workflow

- Independent arming and simultaneous raw, processed, backing, drums, and master
  capture where those sources are available; actual mono/stereo files per track.
- Overdub from playhead, song start/end, or a selected one-shot replacement range.
  Replacement preserves original audio outside the range and keeps undo history.
- Dry/wet guitar template, with corresponding clips grouped per recording/pass.
- Saved tempo/meter, count-in, pre-roll, post-roll, click level/subdivisions,
  recording-only click, and sample boundaries inside partial callbacks.
- Auto/On/Off monitoring while the recorder transport is active. Idle guitar
  operation remains audible; Off supports hardware monitoring during capture.
- Immediate Keep/Retry workflow, preserving original start/backing behavior.
- Stereo mix and stem export with selectable WAV encoding.

## Phase 3: workspaces and controls

- Auto Desktop requires a fine pointer and at least 1100 px width; kiosk stays
  Touch. Manual layout and workspace/panel preferences are per browser.
- Touch keeps Record/Mix/Edit/Files separate, with persistent transport, large
  quick edits, Focus Clip waveform, and collapsed additional controls.
- Desktop **Hover explanations** shows descriptions when the mouse rests over
  recorder controls, tools, clips, and edit handles. Enabled by default; the
  toggle is saved in this browser. Touch layout keeps its existing controls.
- Drag the playhead ruler handle or vertical line with mouse/touch; release to
  seek. Ruler labels follow the visible viewport independently of Snap.
- Zoom spans 0.25×–256× with buttons, shortcuts, and wheel.
- Wheel over the timeline zooms around the pointer (Ctrl/Cmd-wheel also works).
  Shift-wheel scrolls horizontally; Alt-wheel allows normal page scrolling.
- Desktop has compact tracks/mixer strips, clip inspector, resizable tools docked
  left/right/below, track-height adjustment, context menus, and command search.
- A separate mixer window shares project data without publishing the main
  shell's navigation/focus to the touchscreen.
- Zoom, fit clip/song, pointer-centered wheel zoom, Shift-wheel navigation, grid/clip-edge/
  marker snapping, multiple selection, and Shift-drag box/range selection.
- Shortcuts: Space transport; R record; S split; Home start; Ctrl/Cmd+A select all;
  C/X/V clipboard; D duplicate; G/Shift+G group/ungroup; Z/Shift+Z or Y undo/redo;
  K tool search; Delete/Backspace removal; +/- zoom. Fields/dialogs suppress them.
- Project/revision checks reject stale edits from another browser.
- Hardware actions: record/stop, play/pause, undo/redo including live layers,
  loop toggle, retry, and open recorder, with corresponding LED states.

## Phase 4: editing

- Clip waveforms; drag trim/restore; crop to range; split; move within/between
  tracks; source slip; nudge; duplicate/delete; grouped timing edits.
- Project-local multi-clip cut/copy/paste, grouping, linked repeats, and unlink.
  Linked audio/range edits update the anchor and instances; positions and local
  mute/lock remain independent. Selection processing can detach an instance.
- Names, gain in dB, mute/lock, fade dragging, linear/equal-power curves,
  automatic overlap crossfades, and zero-crossing assistance.
- Reversible reverse and peak normalization to 95% full scale within the gain range.
- Ripple range deletion and silence insertion; locked clips prevent structural
  changes and failed grouped operations roll back together.
- Basic named markers with seeking, time adjustment, rename/remove, and snapping.
  Full song sections and arrangement remain in the next delivery group.

## Phase 5: looping

- Global A/B loops, loop clip/range, 1/2/4/8-bar shortcuts, repeat copies,
  drag-to-create linked repeats, and independent playback loops per track.
- Rehearsal, quantized region switching, scheduled stop at loop end/next available
  bar, and short boundary fades.
- Disk-backed sound-on-sound replay of prior passes during capture, separate
  layer/take slices, live completed-layer undo/redo, and overdub feedback.
- Layers keeps visible passes audible. Takes keeps the latest pass audible and
  retains earlier passes; partial final passes survive. After Stop, normal Undo
  reverses the recording batch and individual clips remain editable.
- Render a range/loop to a regular track, initially muted to preserve the mix.
- Import a saved looper phrase; send a recorder clip up to 120 seconds into the
  looper library/current buffer after confirmation. Save unsaved looper work first.

## Phase 6: takes, comping, and punch recording

- Expand **Take Lanes** on a desktop track to separate overlapping takes; muted
  alternatives remain visible. Ctrl/Cmd-click selects clips; Shift-drag a take
  selects its comp range. Collapse returns to the compact arrangement.
- Retained loop passes have explicit take families and lane indices. Punch
  recording optionally archives the previous range as muted alternatives,
  across repeated punch passes and interrupted-take recovery. Outside audio
  remains in place. There are at most 128 takes per family.
- Whole-take choice follows paired dry/wet recordings, restores source-track
  playback and mutes its comp. Locked takes block changes to their mute state.
- **Audition Take** isolates the selected take/pair and loops it. **End Audition**
  restores the previous track/clip mutes, solos and loop. The restoration state
  survives project save/reopen. End audition before recording or structural
  editing; ordinary Stop pauses audio without discarding restoration state.
- Comp selected ranges into separate comp tracks, preserving originals.
  Replacement ranges, short edge fades, paired timing, locks, sample rates,
  clip/track limits, undo/redo and save/reopen are supported.
- Punch range uses armed tracks and project count-in/pre-roll. Punch-out is
  bounded; configured post-roll is retained as extra source handles without
  extending the audible replacement region. Recorded latency is compensated.
  Global and armed-track independent loops must be disabled.

## Phase 7: song arrangement

- Up to 128 named sections with rename/range update, selection and seeking.
- Duplicate-and-insert opens room and copies the section across all tracks.
  Ripple removal closes the gap. Move To Playhead relocates a section across
  the arrangement; pause before these structural operations.
- Splices preserve source offsets, reversed audio, grouping, alternate takes
  and locks. Cues, loops and dropout ranges move with the affected time.
  A label spanning a moved discontinuous region becomes its enclosing range.
- Persistent atomic undo/redo covers audio layout and section metadata together.
  Removing a section label alone preserves the audio.

## Phase 8: mixing, freezing, and internal reamping

- Eight named group/return buses, directed bus-to-bus outputs and cycle rejection.
  Tracks route to Master or a bus; four pre/post-fader sends per track.
  Track mute silences both the main route and sends.
- Four ordered built-in inserts per track, bus and Master: three-band EQ with
  high-pass, compressor, gate, drive, delay, damped-comb room reverb and digital
  peak limiter. Parameters, wet mix, bypass and order are editable and saved.
  Delay/reverb feedback and memory are bounded; aggregate delay-buffer allowance
  is 128 MB for configured edits. These bounds are not DSP throughput guarantees.
- Desktop mixer includes track/bus/Master strips and peaks. Bus solo preserves
  its upstream contributors and downstream routing; unrelated returns are muted.
- Playback, stereo mixes, track stems, bus stems and frozen audio share the
  recorder mixer. Offline jobs have separate DSP state. Track stems include
  track processing; bus stems include contributing routes and bus processing,
  excluding Master inserts. Exports start at project zero for alignment.
- Set export tails from 0–10 seconds on Master. Adding delay/reverb initially
  supplies a two-second tail when no preference exists.
- Thirty-two mix snapshots retain levels, pan, mute/solo, outputs, sends,
  inserts, buses and Master processing. Frozen-source rows retain the audible render mix;
  unfreeze before recalling different baked inserts. Recall matches track IDs; new tracks
  keep their mix, with missing destinations redirected to Master.
- Freeze bakes track inserts into a new float WAV/render strip. Original audio
  remains on its locked, muted source track and cannot be removed while frozen.
  Fader/pan, sends and bus processing remain live on the render strip.
  Unfreeze restores source locks/arming and transfers current render faders and
  routing back. Freeze/unfreeze support undo/reopen and source-safe cleanup.
- Internal reamp renders a raw-input track through independently instantiated
  copies of the current guitar-preset graph, including routing, parameters,
  model/IR state, tempo and input/output gains. It does not process the live
  plugin instances. Missing plugins/files or model-preparation timeout reject
  the render. The resulting float track starts muted for comparison and retains
  its preset provenance.
- Render/freeze/reamp requires a free track and clip slot, a matching project
  rate, playback stopped and a track without an independent loop. Rendered
  ranges are capped at thirty minutes, with 0–10 seconds of tail. Reamp has
  manual 0–2000 ms plugin-latency correction; arbitrary plugins do not provide
  automatic latency compensation through the current host.
- Progress is reported; Stop requests cancellation during preparation/rendering.
  Rendering and project/DSP setup remain outside the audio callback.
- Recorder inserts are the built-in processors above. Arbitrary live LV2
  instances on every recorder strip, external hardware reamp loops and general
  file/project import/resampling are not part of this release.

Additional source audit fixes:

- One global playhead is drawn across all tracks; an independent track loop no
  longer displays its local loop phase as the main draggable head.
- Cancelled position-slider gestures do not seek; commits use the latest value.
- Range splits detach affected repeat links and separate right-hand groups so
  later synchronization cannot undo the cut or move both halves unexpectedly.
- Linear recording batches stream flushes at up to roughly 100 ms intervals
  (or one block if larger), and flushes at recovery checkpoints/finalization.
  Loop capture keeps block-level flushes for latency-compensated layer replay.
  This is a throughput change requiring Pi measurements, not a verified cure
  for recording dropouts.

## Bounds and operating rules

- 16 tracks, 2048 clips, 256 retained history states, 256 named/dropout markers,
  128 passes per loop recording, and a 24-hour timeline. These are storage bounds,
  not measured simultaneous DSP/IO guarantees.
- Playback loops require 50 ms. Live loops must also exceed recording latency
  plus four audio blocks for disk lookahead. Phrase rendering is capped at ten minutes.
- Disable an independent loop on an armed track before recording it; other tracks
  can keep looping. Global Layers/Takes handles loop capture. Turn global looping
  off for linear/range recording.
- Quantized changes use the next unbuffered boundary, preserving queued audio.
  Global Stop is immediate; scheduled rehearsal stop is a separate tool.
- Project audio, retained history, and snapshots keep their sample rate. Use a
  new empty project before changing device rate. Loop interchange requires a
  matching rate; general resampling belongs to later interchange work.
- Classic RIFF WAV size limits apply. Float files cannot recover ADC clipping.
- Loopback measurement emits a quiet test pulse. Monitoring remains muted after
  completion/cancellation until the cable is disconnected and Restore Input is
  selected. Restore is available on both layouts.
- Review the exact unused-media list before deleting. Recovery-owned media is
  excluded until recovery is resolved. Snapshots/history/exports can retain files.

## Source review fixes awaiting Pi validation

- Compact desktop command rows with prerequisites and hover explanations.
- Tools resize from the dock frame edge; per-position dimensions survive
  docking changes and reopening. Preferences load before the first save;
  the separate mixer window no longer overwrites the main workspace.
- Track-height controls reflect saved values; removed clips leave selection.
- Quick Record stops on project-creation failure; opening a project enters Edit.
- High-zoom trim/layout changes retain the playhead screen anchor; stable
  scrollbar gutters prevent width changes when the inspector grows. UI seeks
  and trim boundaries use the same integer-frame coordinates. Added an
  unexecuted trim/playhead acknowledgment regression.
- Reverse trim/split/zero-cross offsets preserve the intended source range.
- Multi-clip moves clamp as one selection, preserving relative timing at zero.
- Crossfades reject locked overlapping neighbors; range edits ignore locked
  clips entirely before the affected range. Shared clip edits protect locks
  on linked repeats.
- Ordinary duplicates detach their repeat link; splitting produces independent
  source ranges. An enabled independent track loop can be disabled without
  first selecting a new range.
- Added unexecuted regressions for reverse trim/split, range locks, crossfade
  rollback, and multi-clip movement. Dropout throughput still needs Pi profiling.

## Pi acceptance checklist

Build/typecheck with the normal Pi workflow. Relevant CTest names:
`multitrack_recorder`, `musical_transport`, `drum_sequencer`, `drum_machine`,
`stereo_looper`, and `backing_track_player` (when decoder libraries are built).

Added regression cases cover encoding/mono/float headroom, durable history,
rollback, stale revisions, source retention, looping/passes, snapshots/cleanup,
calibration correlation, grouped-edit rollback, partial callback boundaries,
replacement ranges, and recorder clock reporting. They have not been run here.

1. Check Touch at 1024×600 and Desktop at laptop/1080p sizes. Record and edit a
   few parts on Touch without opening advanced panels.
2. Exercise selection, trim/fades/repeats, slip, clipboard, groups, range edits,
   reverse/normalize, snapping, markers, and workspace restoration.
3. Run both layouts and the mixer window together; check independent navigation,
   shared data, stale edits, reconnect, and recording after closing a browser.
4. Test all encodings/channel modes, dry/wet, backing/drums/master, pre/post-roll,
   count-in, replacement, Keep/Retry, and hardware actions at several buffer sizes.
5. Measure actual alignment/round-trip latency, disconnect the loopback cable,
   restore input, and check extra wet plugin delay separately.
6. Test long layering, short/non-bar loops, feedback, live undo/redo, independent
   loops, queued transitions/stops, partial takes, rendering, and looper exchange.
7. Reopen projects/snapshots, undo after reopening, relink media in a test copy,
   export mixed-format projects, and verify the cleanup retention list.
8. Verify phases 6–8: choose loop takes, comp adjacent and overlapping
   ranges, test dry/wet pairing and destination locks, then Undo/Redo/reopen.
   Duplicate and remove sections with clips crossing both boundaries, reversed
   audio, later cues, loops and dropout markers. Recall mixes after adding and
   removing tracks. Check stale revisions and failed-save rollback.
9. Validate bus cycles, pre/post sends, bus solos, effect order/bypass,
   block-continuous delay/reverb and peak ceilings. Compare playback with
   mix/track/bus exports, including tails and missing-media errors.
10. Freeze/reopen/unfreeze; check original locks, mute/arming restoration,
   post-freeze routing, Undo and cleanup. Reamp DI audio through presets with
   NAM/IR assets and parallel routes; compare tone/gain, adjust plugin latency,
   test tails, cancellation, missing assets, save failure and sample-rate guards.
11. Recheck linear and loop capture throughput, recovery, and compensated loop
   tails with the changed flush behavior. These checks have not been run here.
12. Exercise storage exhaustion, interruptions, atomic-save failure, starvation,
   Stop during media work, sample-rate guards, and loop/replacement recovery.

Timing, maximum throughput, power-loss behavior, and touchscreen usability remain
unvalidated until these hardware checks pass. Phases 9–12 are in progress; the original detailed scope and exact outstanding work are tracked in [the final-chunk checklist](RECORDER_PHASES_9_12.md).

### Selection and branching history refinement

- Separate white playback cursor from blue Start/orange End selection handles.
  Precise millisecond readouts, editable boundaries, and sample-frame engine edits.
- Separate ruler/selection bands preserve seek and clip context menus; mouse
  left/right placement, draggable range, keyboard handles and touch S/E selector.
- Common S–E crop, copy/cut, paste at S, duplicate at E, gap delete, selected-clip
  ripple, loop following on release, armed-track punch, and selected-take comp.
- Persistent history tree preserves alternate futures; named checkpoints,
  explicit branch pruning/current-only reset, atomic rollback and retained-media
  protection. Legacy undo/redo migrates without discarding its forward states.
- Added source regression cases for branching/reopen, preferred redo, range
  deletion with reversed audio, save rollback and alternate-branch media retention.
  Not compiled or executed on Windows; Raspberry Pi validation remains required.
