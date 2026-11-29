# Recorder Pi acceptance worksheet

Windows UI build/test and limited browser results are recorded in
[RECORDER_AUDIT_2026_11_29.md](RECORDER_AUDIT_2026_11_29.md). C++ compilation,
engine regression tests and hardware/listening checks remain unverified.
This worksheet is for validation on the Raspberry Pi 5 using the project's normal
build/install workflow. Source completion is tracked separately in
[RECORDER_PHASES_9_12.md](RECORDER_PHASES_9_12.md). Record actual results before
claiming a supported track count or a production-ready release.

## Record the configuration

- Pi model/RAM, OS, Pi-MFX revision:
- Audio interface, input/output devices, buffer size and sample rate:
- Recording storage/device/filesystem/free space:
- Browser/device and screen size; attached MIDI/footswitch:
- Optional dependencies detected: libsndfile, SoundTouch, libebur128:

## Source regression suite on Pi

Run the normal Pi build, UI typecheck and relevant existing regression targets:
`multitrack_recorder`, `musical_transport`, `drum_sequencer`, `drum_machine`,
`stereo_looper`, and `backing_track_player` when decoder support is enabled.
Record failures verbatim with the configuration. Optional SoundTouch tests must
run in a build that reports stretch support; a build without the dependency does
not exercise that code path.

Result / revision / failures:

## Desktop and physical touchscreen

1. Check the folder tabs on the top Projects/Undo/Redo row at desktop widths.
   Recording options starts expanded. Selection actions remain visible. Record,
   Play and Stop remain distinct from page navigation.
2. On the physical touchscreen, capture several tracks and crop leading silence
   using S/E without opening advanced tools. Check the expanded options at the
   unit's actual resolution, vertical scrolling and transport reachability.
   Check LOOP S–E ON/OFF against the other browser and footswitch. Bar shortcuts
   must set S/E without enabling an off loop, and adjust an on loop. Check that
   Off preserves the saved range and Advanced numeric fields match the heads.
3. At maximum zoom and after horizontal scrolling, place/drag all heads, compare
   displayed sample times with the waveform, crop, loop, split, copy/paste, Undo,
   Redo and reopen. Test Snap Off/Beat/Bar, pointer cancellation and wheel zoom.
   Drag single, multiple and grouped dry/wet clips between tracks. Compare every
   ghost's time/row with the committed result. Test Shift time lock, Alt snap
   bypass, a purely vertical move, edge scrolling, occupied and empty rows,
   insufficient destination rows, frozen/locked partners, Escape, pointer loss,
   remote edits, Undo/Redo/reopen and save failure. On touch, compare immediate
   swipe scrolling with hold-to-drag, hold-without-move and finger cancellation.
   Expanded take comp selection now uses Ctrl/Cmd+Shift-drag.
   With mouse capture active, drag vertically from a filled lane into an empty
   lane: destination highlighting must follow the actual row beneath the pointer.
   At zero and with all heads coincident, grab each white/blue/orange arrow,
   compare live readouts, and verify keyboard focus and touch capture survive
   the transfer from an arrow child to the selection band.
4. Resize and redock Workspace Tools repeatedly, reload, and open the mixer
   window. Confirm each browser retains its layout while project edits propagate.
5. Use PC, touch and footswitch at the same time. Deliberately submit a stale edit,
   disconnect/reconnect the browser, close the recording browser and reopen it.
6. Navigate dialogs, time fields, marker tables, history actions and docks by
   keyboard. Verify focus return, readable contrast and hover explanations.

Result / screen sizes / screenshots or reproduction notes:

## Automation and external control

1. Draw volume, pan, mute, send and every insert parameter. Verify Linear/Hold/
   Smooth, ramp, copy/paste, scaling, thinning, Read/Off and bypass by listening.
2. Move/reorder/remove automated inserts; compare envelopes and Undo/Redo/reopen.
   Check fixed versus clip-bound envelopes before, inside and after the clip.
3. During non-looping playback, record Touch, Latch and Write with the dedicated
   performance slider. Verify Touch returns on release, Latch/Write continue to
   Finish, Stop/EOF commits once, Cancel restores, and Override creates no history.
4. Force a project-save failure in a disposable copy. Finish must retain retry/
   cancel state; restoring storage then Finish must produce exactly one edit.
   Also run the full-point-budget regression: a rejected gesture must leave its
   value/touch state and project envelope unchanged. After releasing Touch in a
   Hold envelope, the original held value must remain held until its next point.
5. Map a MIDI expression/pot/slider to Recorder perform active automation lane.
   Check full parameter travel and MIDI Touch's 300 ms idle return. Test hardware
   Record/Play/Stop/Punch/Loop/Retry/Next Take and layer Undo/Redo indicators.
6. Close all browsers during a pass; return and Finish/Cancel. Confirm other edits
   cannot change the pass's project, and capture cannot start while recording or
   looping. Multi-lane/looping capture and MIDI clock remain outstanding features.

Result / controller / audible discontinuities or timing errors:

## Import, export and project management

1. Import mono/stereo PCM16/24/float32 WAV at matched/mismatched rates. Also test
   available FLAC/AIFF/Ogg/MP3 decoder formats. Check duration, level and channel
   layout. Test browser drop/picker and Pi-library import independently.
2. Use start/playhead/Broadcast-WAV timestamp placement. Include known timestamp
   fixtures, absent/invalid timestamps, truncated media and large files within
   supported limits. Cancel decoding/conversion, then import again.
3. Export mix, individual track/bus, dry and processed batch stems, whole song,
   S–E and named sections. Check identical stem lengths, alignment, tails, padding,
   mute/solo, routing, inserts, automation, rate/depth/dither and normalization.
4. Compare known LUFS/true-peak reference material against an independent meter.
   Check short/silent files, clipping reports, unavailable-meter builds and PCM
   versus float exports. Measure sample conversion quality with tone sweeps.
5. Continue playback while exporting. Cancel each export stage, including batch
   stems and preview-audio copies. Verify no incomplete downloads are presented.
6. Save As/Duplicate a project containing alternate history branches and saved
   versions. Compare media, edits and reopen/Undo on the copy. The original must
   remain independent. Missing required media must reject copying/packaging.
7. Save an empty template from ordinary/frozen/comped tracks; instantiate it with
   no project open and at another device rate. Verify routing/effects and arming.
8. Download a portable TAR, extract into a new recordings project directory on
   a compatible installation, refresh/open and exercise history/snapshots. Check
   required files, TAR checksums, names, sizes and sample-rate guards.
9. Check search/filter/recent/name/date/storage sorting and notes/tuning summary.
   Review cleanup retention while exports/previews and alternate history exist.

Result / formats / independent measurement tools:

## Advanced processing

1. Preview DC removal, noise gate and isolated-click repair on known fixtures.
   Discard must preserve the project; Apply must be one Undo step across groups.
2. Check ±12 semitone pitch shifts and 0.5–2x stretch on single notes, chords,
   attacks and long sustained phrases; verify duration and retained pitch.
3. Fit phrases to bars, quantize detected onsets at each strength/grid, and drag
   manual timing markers. Inspect endpoints and listen closely at segment joins.
4. Check grouped dry/wet alignment, reversed/trimmed sources, locked/frozen clips,
   stale previews, missing media, cancellation, storage exhaustion and save retry.
5. Switch project during a discarded/stale preview, restart, and inspect unused
   media. Automatic tempo-following musical-time clips are not implemented yet.

Result / audible quality / segment timing measurements:

## Capacity, endurance and recovery

Measure each relevant combination rather than assuming a 16-track project means
16 simultaneous inputs are supported. Test 44.1/48/96 kHz as appropriate for the
interface; detailed stretch processing currently supports only 8–48 kHz.

| Rate / buffer | Armed inputs | Playback tracks | Inserts/buses | Duration | CPU max | Disk queue max | Xruns / drops | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | |

- Long recordings, repeated overdubs, short/non-bar loops, loop boundary clicks
  and drift; record source timing and sustained storage rates.
- Measured input/output alignment and latency compensation with known loopback
  signals; verify dry/wet/plugin latency separately.
- Shutdown/power-loss recovery in a disposable project; disconnect interface,
  MIDI/browser/storage, exhaust storage, interrupt finalization and restart.
- Undo across capture, editing, processing, saved/reopened projects and branches.
- Waveform generation/import/export under load; transport response and engine
  audio-health indicators; verify freeze/bounce suggestions against measurements.

Result / supported configurations / unresolved release blockers:
