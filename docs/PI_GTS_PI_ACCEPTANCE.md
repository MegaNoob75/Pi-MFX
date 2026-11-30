# Pi-GTS Phase 1 acceptance — maintainer-run Pi 5

Status: **not run**. C++ compilation, UI build, hardware tests, and visual/runtime
validation are left to the maintainer. Windows checks were limited to source
review, Python/JavaScript syntax, JSON parsing, and diff whitespace.

## Build and install

1. Use the usual Pi update/rebuild flow. No separate npm package installation is
   needed for Pi-GTS. Setup/update installs the host plus available bundled package.
2. Confirm About reports Pi-MFX 0.8.0 with the expected source commit/local suffix.
3. Confirm no Pi-GTS menu entry before installing it.
4. Open Settings → Extensions → Install Pi-GTS. Confirm package 0.1.0, Running,
   and the new menu entry. Confirm menu order/shortcuts still work.
5. Open Pi-GTS. Confirm CSS/JS load, no console errors, and usable layout at the
   attached display resolution and from another authenticated browser.

## Player, input, and controls

- Create/select two players; change handedness/focus; reopen and restart Pi-MFX.
  Confirm settings survive and profiles remain separate.
- On touchscreen, player-name input uses the existing Pi-MFX on-screen keyboard.
- With hardware navigation: move through controls, select a dropdown to edit,
  turn to change options, select again to leave editing, and activate buttons.
  Confirm the Pi-MFX menu/Back controls remain usable.
- Play guitar: waveform and peak should respond; sample rate and block counts
  update. Effects changes alter monitoring tone without changing the dry feed.
- Toggle simulator: visibly labeled simulated waveform; disable to restore live.
- Change audio rate/device, stop/restart transport, seek/restart recording:
  no service crash, sensible diagnostics, no claim that timeline frames are a
  free-running clock. Stream gaps are counted.
- Import a valid exercise pack and an invalid MIDI-note value (e.g. 200): valid
  pack persists; invalid content is rejected without replacing saved content.
  Foundation pack intentionally has zero playable exercises in Phase 1.

## Lifecycle and failure isolation

- Stop: service stops, Start/Reconnect is available; enabled state remains.
- Start: live input resumes and profiles remain.
- Disable: menu entry disappears; programs/data remain. Enable restores access.
- Kill only Pi-GTS's service process (identify the `service.py` command first):
  Pi-MFX guitar audio continues, status reports stopped, explicit Start recovers.
- Terminate the extension host: its service must exit when control stdin closes;
  next host request recovers without restarting the engine.
- Uninstall with default options: no menu/programs, data retained; reinstall
  restores players/packs.
- Uninstall with Delete Pi-GTS data: player/packs removed; bank/preset/model/IR
  and other media files unchanged.

## Automated lifecycle checks on Linux

From the repository root, using isolated temporary storage:

```sh
export PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so
python3 -I -B extensions/tests/test_host.py
```

Includes install/disable/start/stop, retention/deletion, updates/rollback, failed
and interrupted activation, crash recovery, package paths/hashes, asset access,
and exercise-pack validation. Does not open an audio device or alter installed data.
Build the native library first as described in [Phase 2 acceptance](PI_GTS_PHASE2_ACCEPTANCE.md).

## Performance and visual acceptance

- Compare XRuns/CPU before install, while idle, while viewing the input monitor,
  and after disable, with the same effects chain and buffer configuration.
- Run backing/drums/recording while the monitor is open; no additional dropouts.
- Confirm returning to other views remains responsive; closing Pi-GTS does not
  stop guitar monitoring. Review `audioBridge` sent/dropped counters in extension
  status and service stream-gap counters.
- Confirm no clipping/wrapping at the intended display size; keyboard and hardware
  focus remain visible, dropdown changes work, and text is readable.
- Onset/pitch latency acceptance belongs to Phase 2; no detector exists yet.

Record actual results here before marking Phase 1 accepted. Do not begin Phase 2
by treating these unchecked items as successful.
