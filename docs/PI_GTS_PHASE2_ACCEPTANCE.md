# Pi-GTS Phase 2 acceptance — maintainer-run Pi 5

Status: **not run**. Source implementation is present; no C++/UI build, native
tests, runtime/visual verification, guitar accuracy measurement, or performance
benchmark was run on Windows. Phases 1 and 2 both still need Pi acceptance.

## Install the current package

1. Use the usual Pi-MFX rebuild/update flow. It now separately builds the
   Pi-GTS native detector and packages it with the independent Python/UI files.
2. Open **Settings → Extensions → Install bundled version**. A Pi-MFX update
   refreshes the available package; it does not overwrite your installed Pi-GTS.
3. Confirm installed Pi-GTS **0.2.1**, Running. Open it and confirm **Native
   detector ready**, live waveform, pitch display, and calibration controls.
4. Confirm existing Phase 1 player profiles and settings survive. The containing
   Pi-MFX version remains **0.8.0**; fallback tag remains **v0.7.6**.

## Automated checks on the Pi

These build/test only the independent detector and use temporary player data.
They do not open an audio device. From the repository root:

```sh
cmake -S extensions/pigts/native -B /tmp/pigts-native -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON
cmake --build /tmp/pigts-native -j 2
ctest --test-dir /tmp/pigts-native --output-on-failure
export PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so
python3 -I -B extensions/tests/test_detection.py
python3 -I -B extensions/tests/test_setup.py
python3 -I -B extensions/tests/test_host.py
```

Also run the normal Pi UI typecheck/build. Native checks cover pitch ranges,
harmonics, repeated attacks, silence/release, clipping, 44.1 kHz input and stream
gaps. Python checks cover settings bounds, noise measurement, timing corrections,
ambiguous open pitches, per-player isolation, gap cancellation, simulated-result
exclusion, and existing install/update/rollback/recovery behavior. Do not accept
skipped native checks as a successful native test run.

## Beginner walkthrough

- Confirm the first-use **Start guided setup** offer and **Not now** choice.
  Dismissal is remembered per player; rerunning setup stays available. No modal
  starts automatically. Advanced controls should be collapsed by default.
- Create/select a player inside setup using touchscreen keyboard or hardware
  controls. Select Standard or another tuning, or import the Pi-MFX tuner choice.
- Follow Quiet → Play → Note. Confirm the progress bars move automatically and
  results offer clear instructions and Retry. Deliberately play during the quiet
  step, play too softly, clip the input, play the wrong note, and disconnect input.
  The walkthrough must not falsely report a successful connection check.
- Confirm required checks cannot be skipped by jumping directly to Save.
- Skip optional timing and save. Compare player settings before/after: only the
  reviewed detector settings and setup-completion metadata should change.
- Cancel at each step, change players, switch to simulated input, leave the view,
  or restart the service. Previous saved detector settings must remain intact.
- During optional timing, listen to a few clicks before pressing Ready. Confirm
  previous tempo, metronome state, and stopped/running state are restored after
  completion, retry, skipping, Cancel, and leaving the view. Test a transport that
  was already running too. Setup must not stop newly started media playback.
- Timing recommendations must stay optional and unchecked by default; an
  inconsistent sample must not offer a timing correction.
- Confirm the setup can be continued from another authenticated screen, obsolete
  session actions are rejected, and advanced controls cannot overwrite an active
  setup. Closing the last view/input dropout must discard temporary settings.
- Without the native detector or with simulated input, show clear instructions
  rather than pretending to calibrate. Check long names, narrow screens, keyboard
  focus after step changes, hardware navigation, and reduced-motion preferences.

## Real-guitar detection matrix

- Play every open string and fretted notes across the neck. Include standard,
  drop D and a lower tuning. Choose **Use Pi-MFX tuning** after changing the
  tuner configuration; confirm capo/reference settings and possible positions.
- Confirm the existing Pi-MFX tuner still works normally after shared-kernel
  extraction, including extended-range settings and output mute/passthrough.
- Play repeated same-pitch notes at slow/medium/fast rates. Count attacks against
  actual playing. Sustaining a note should not repeatedly trigger attacks.
- Stop the strings: pitch/active indication should clear without a long hang.
- Try soft and loud playing, pickup positions, gain settings and realistic
  background noise. Noise calibration needs two seconds of muted strings.
  Apply the suggested threshold explicitly; verify output gain never changes.
- Hammer-on, pull-off, slide, bend and use vibrato. Inspect pitch trace continuity
  and confidence. The system evaluates sound, not which hand motion caused it.
- Try half/whole-step bends with target MIDI/cents controls. Compare against the
  audible reference and a trusted tuner. Browser reference playback is local to
  that browser and is for matching pitch, never timing calibration.
- In experimental chord mode select an expected chord, then play correct,
  incorrect, incomplete and noisy voicings. Record false matches/misses. Harmonics
  can imitate missing chord tones; this is not complete voicing verification.

## Guided checks and calibration

- Create/select a player. Run open-string pitches, stable hold, repeated attacks,
  play–stop–rest, soft/medium/loud, reference matching, bends, and timing checks.
- Pitch checks require single-note mode; onset-only mode supports attacks,
  dynamics and timing. Chord mode is a separate experiment.
- Timing: start the Pi-MFX click, play one attack per beat, and collect at least
  eight attacks. Confirm early/late bias and spread use engine timeline frames.
  Apply a suggested correction explicitly and repeat. These estimates include
  player timing bias; physical loopback is needed to isolate actual I/O delay.
- Starting the calibration click should be rejected during recorder/backing
  playback; it changes the shared tempo and enables the engine metronome.
  Click Off disables the metronome without stopping another transport user.
- Switch players and restart Pi-GTS; confirm calibration settings remain local
  to each player and default settings do not inherit the previous player's values.
- Toggle simulator and choose sustain/repeated/bend/vibrato/silence. Synthetic
  input is labeled and never contributes to saved live progress.
- Interrupt audio, change device/rate, or close the last training view during a
  check: it should cancel with an input-gap/pause reason rather than score misses.
- Reopen: recent checks and lifetime counters persist. Detailed history retains
  500 entries/player while lifetime aggregates remain. Simulated data is excluded.

## Stream, responsiveness, and isolation

- Open Pi-GTS in two authenticated browsers. Both should receive pushed feedback.
  Close one: the other keeps receiving. Close the last: dry-audio capture pauses.
- Disconnect/reconnect a browser: subscriptions restore and fresh feedback returns.
  Training events must not rerender the Pi-MFX shell on every pitch update.
- Repeat with effects, metronome, drums/backing and recording load. Compare XRuns
  and CPU against the same setup with the extension disabled.
- Inspect **window**, **analysis p95**, and **callback-to-analysis p95** diagnostics.
  Callback timestamps estimate frame time at the host callback; this is not an
  end-to-end measurement of guitar-to-screen or the sound device's physical delay.
- Measure onset-to-visible response separately (e.g. synchronized recording).
  Initial goals: under 50 ms onset feedback where practical, under 80 ms stable
  normal-range notes, 60 fps graphics, and no additional monitoring buffers or
  audio dropouts. Low notes/chord experiments require longer windows.
- Verify narrow-screen layout, pitch trace, clipping indicator, keyboard numeric
  entry, dropdown hardware editing, menu/Back, service crash recovery, and rollback.

Record actual results before calling Phase 2 hardware-accepted. Phase 3 has not
started; no full practice curriculum or arcade game completion is claimed here.
