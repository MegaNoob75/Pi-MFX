# Pi-GTS Phase 3 acceptance — Fretboard Lab and core practice

Source implementation: Pi-GTS **0.3.0**, in Pi-MFX **0.8.0**. Static syntax and
structure checks were performed on Windows. No compilation, test suite, browser
runtime or Pi hardware validation was performed there. The checks below remain
for the maintainer on the Raspberry Pi 5; record outcomes before claiming acceptance.
Fallback remains **v0.7.6**. No commit, push or release tag was created by this work.

## Install and open

1. Rebuild/update Pi-MFX using the normal Pi workflow. The extension packaging
   step includes the Phase 3 service, lab assets and independent native detector.
2. In Settings → Extensions, install/update Pi-GTS explicitly. Verify **0.3.0**
   and open it from the menu. Existing profiles/setup should survive the update.
3. Choose a player using Manage player. Run or skip optional guided setup. Check
   that setup and practice cannot run together. A saved setup is reused.

## Fretboard and demonstrations

- Check standard, Drop D, DADGAD, an extended-range instrument and a paired-course
  instrument from the shared Pi-MFX catalog. Use Pi-MFX tuning copies courses and
  capo. Physical course identification is not claimed.
- Save a custom tuning (low string first, e.g. `D2 A2 D3 G3 A3 D4`); reopen it.
  Save a custom scale (`0 2 3 5 7 8 10`). Rename by saving under a new name, replace
  an existing name, and forget a selected saved item. Up to 16 of each per player.
- Browse all 29 scale/mode entries. Verify roots, degrees, interval labels,
  finger suggestions, hidden labels and scale tones against a known pattern.
- Check capo fret numbers are relative to the capo. Change fret count/range,
  selected strings, full neck, five-fret box, horizontal shifts and one-string view.
  Impossible patterns should explain how to expand the range instead of starting.
- Mirror the layout for left-handed use. Check standard high-string-on-top order,
  paired-course labels, SVG scrolling and touch targets on the actual Pi display.
- Tap notes for browser audio; Watch/hear follows the suggested phrase. Disable
  audio for visual-only rehearsal; Stop demonstration and hidden-page cancellation
  should silence scheduled notes. Preview audio plays on the viewing device and
  is for learning, not a latency-calibrated engine backing track.
- Try touchscreen, keyboard Enter/Space and hardware next/previous/select on SVG
  notes and controls. Check reduced-motion preferences. Report real display/FPS
  observations; source checks do not establish graphics performance.

## Twelve exercise families

Play at least one phrase of each: Note finder, Note locations, Root awareness,
Octave connections, Scale run, Scale sequences, Interval jumps, Chromatic
coordination, Spider coordination, Theory → guitar, Key transfer, Pattern recall.

Check ascending/descending/both directions, 1–3 octaves with sufficient range,
thirds/groups of three/four, different intervals and 1234 finger permutations.
Triad/formula work is single-note arpeggiation; full chord grading is Phase 5.
Preview recall first, then start: labels/markers hide until a four-second hint.
Hints are recorded in each session. Fingering and hand technique are suggestions.
Equal pitches at other positions are accepted; inferred string/fret is not proof.

## Modes, clock and interruption

- **Wait:** play targets, intentionally play a wrong note, then retry. One held
  note must not advance multiple targets; a repeated pitch needs another attack.
  Legato pitch changes may advance without a separately measured attack.
- **Timed:** use four-beat count-in, quarters/eighths, then intentionally play
  early/late and skip targets. Onset timing uses corrected audio frames, not
  browser message arrival. Low-confidence audible slots are ungraded; silence is
  a missed target. Estimated legato note times do not add onset timing metrics.
- **Tempo ladder:** use several rounds. A good complete round can increase BPM;
  a weak round can reduce it. Grading waits for matching engine tempo. Test an
  engine-control error and Retry tempo. A clean BPM requires a graded timed round.
- **Free:** explore the pattern with and without a time goal. Active time and
  attacks accumulate without wrong-note scoring. Zero time limit requires Finish.
- Check click off still supports timed clock; click on uses the existing Pi-MFX
  metronome. Finish/cancel/navigation should restore previous tempo/click and
  transport state. Existing recording/backing playback blocks click ownership;
  restoration must not stop newly started recording/backing playback.
- Switch player/input source, stop/seek transport, change external tempo, unplug
  input, or introduce a frame gap. End the affected session clearly; keep completed
  notes and mark interruptions, then restore the original detector configuration.
- Check detection remains responsive while changing pages and monitoring/effects
  continue normally. No new engine audio callback work is added in Phase 3.
  Measure latency, load and FPS under actual effects/recorder load before acceptance.

## Progress and persistence

Finish and interrupt sessions in each mode. Refresh/reopen/restart: player-specific
settings, history, family/mode/key/note/setup totals, streak, timing and active
playing time should survive. Another player's totals must stay separate. History
retains 300 sessions (UI shows latest 20); lifetime aggregates remain. Detailed
setup comparison buckets retain 256 configurations. Simulated input must never
enter real progress. Full setup keys are stored so different tuning/range/mode
results are not presented as equivalent. Family clean BPM is an aggregate best;
compare records only with the same exercise settings. Check disk-write failure
reports an error and retries without double counting.

Check disable/re-enable, uninstall keeping data, update and rollback. Older
compatible versions retain unknown Phase 3 profile fields; do not delete player
data when trying a rollback. Arcade points/medals and MIDI/GP playback are later
phases, not implemented controls in this phase.

## Maintainer-run source and native checks

Run on the Pi from the repository root after building the independent detector
through the normal workflow or the commands in `extensions/README.md`:

```sh
python3 -I -B -m unittest discover -s extensions/tests -p 'test_practice.py'
PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so python3 -I -B -m unittest discover -s extensions/tests -p 'test_detection.py'
```

Use the actual native-library path if it differs. The first suite covers theory,
generators, wait/timed/free scoring, timing correction, ladder synchronization,
interruption, idempotence and simulated-result exclusion. The native suite also
covers service persistence, detector restoration, stale session commands and
player changes. Neither replaces the hands-on audio/graphics checks above.
