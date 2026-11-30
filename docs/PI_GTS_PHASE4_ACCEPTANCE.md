# Pi-GTS Phase 4 acceptance — the practice arcade

Pi-GTS **0.4.0** adds five arcade games to the separate extension. Pi-MFX remains
prepared for **0.8.0** and fallback remains **v0.7.6**. No commit/push/tag was made.
Source implementation and static checks are separate from Pi acceptance. No
compilation, test suite, browser runtime or hardware validation was run on Windows.

## Install and prepare

Update/rebuild through the normal Pi workflow, then explicitly update Pi-GTS in
Settings → Extensions. Confirm version 0.4.0. Existing players, setup and practice
records must survive. Select a player, run/skip guided setup, and open Arcade.
Use the tuning/key/scale/range controls above the games; each game explains its
objective. Invalid ranges should give useful instructions and disable Play.

## Play all five games

| Game | Required hands-on checks |
| --- | --- |
| Note Hunt | Find named notes before each gate expires. Any octave is accepted. The constellation changes target; fresh attacks/changes are needed. A held note must not repeatedly earn points. Hint highlights a suggested fretboard position and makes the run assisted. |
| Scale Runner | Engine metronome and four-beat count-in lead into a scale highway. Play on the beat, early/late, repeated and missing notes. Check ascending/descending/both and different scales, BPM, octaves/subdivisions from the Lab settings. Points follow frame-based scoring, not animation. |
| Interval Jump | Follow root–interval–root prompts between sky islands. Try thirds, fifths and octaves using the Lab's interval setting. The avatar advances with target progress; suggested positions never prove which string was used. |
| Bend Pilot | Choose half/whole-step. Hold the displayed base for 100 ms, bend up smoothly, then hold within the difficulty's cents band. Playing only the target, jumping pitch or reattacking midway must not clear the gate. Watch the pilot, cents offset and hold ring. This verifies a pitch trajectory, not physical hand technique; paired octave courses are excluded. |
| Memory Trail | Watch/hear three growing phrases, then replay from memory. No score during watch/listen; response markers/note names hide. The next level returns to preview. Replay is assisted and must not duplicate already earned points. Verify preview advances when the audio frame origin is zero. |

Explorer/Challenger/Expert use 50/35/25-cent tolerances; untimed gates allow
7/4.5/3 seconds. Bend holds last 200/300/400 ms. Memory starts at 3/4/5 notes and
grows by one for each of three levels. Scale Runner uses the selected Lab tempo
and subdivision; difficulty changes pitch precision, not a hidden tempo multiplier.

Memory audio plays on the viewing device, using its browser synthesizer and the
saved reference pitch. It illustrates the phrase, not a scoring clock or engine
backing track. Test visual-only mode and unavailable browser audio. Hiding the
page stops an active game and scheduled preview voices; no hidden-tab gameplay.

## Scoring, medals and records

- A correct target earns 100 points with combo multipliers rising every five
  consecutive hits, capped at ×4. Wrong attempts/missed gates break the combo;
  points do not go negative. Audible uncertain/clipped input is neutral, earns
  no points and preserves the combo. Silence is a miss. Neither can manufacture
  correct notes. Check these using real noise, muting and deliberate mistakes.
- Gold/silver/bronze require at least 95/80/60% correct versus correct + wrong +
  missed. Eligibility also requires a completed, live, unassisted run with at least
  75% of targets graded. A run dominated by uncertain input cannot medal or set a
  personal best. Hint/replay, manual stop, hidden page, dropout and source/player
  changes retain their musical results but cannot earn medals/bests.
- Personal bests compare the same game/rules, difficulty, bend target where
  applicable, and musical configuration. Quality/motion and random seed do not
  create new categories. Changed tuning, key, range or tempo must not overwrite
  a different category. The selected challenge's best is shown in the HUD.
- Try Play again, New challenge and switching games. Score/combo/result/target
  must reset appropriately. A preview or canvas tap must never award a point.
- Per-player arcade totals retain points, musical counts, time, combo, medals,
  game/family/mode/key/note/setup aggregates. Practice totals remain untouched.
  The UI shows 20 recent runs; 300 detailed runs and 256 comparison/best categories
  are retained with lifetime aggregates. Simulated runs never enter real records.
- Refresh/reopen/restart Pi-MFX and compare results. Change players and check
  isolation. Test disk-write failure/retry without double counting. Test update,
  disable, uninstall preserving data and compatible rollback as in prior phases.

## Timing, controls and performance

Check all five scenes on the intended Pi touchscreen, hardware navigation and a
keyboard. Check contrast, text wrapping, left-handed fretboard, scrolling and
focus at the intended resolution. Try Full/Balanced/Minimal effects and device
reduced-motion settings. Full/Balanced request up to 60 scene frames/sec, Minimal
30, Reduced 20; these are scheduling limits, not measured performance claims.
Effects are bounded to 64 particles and skip hidden scenes. Gameplay and deadlines
run on service audio frames independently of renderer FPS or browser arrival time.

Measure actual CPU/load, graphics FPS, onset/stable-note feedback and dry-input
drops with effects/recorder load. Phase 4 adds no engine audio callback processing,
native detector ABI changes or monitoring buffers. It reuses Phase 2 detection and
Phase 3 musical scoring. Repeat the earlier latency checks; do not infer a hardware
latency guarantee from static code review.

Check mutual exclusion between games/practice/setup/input checks. Stop or seek the
engine transport during Scale Runner; change its BPM externally. Disconnect input
or switch source/player in every game. Mark interruptions clearly and restore
original detector settings. Click ownership/restoration uses the Phase 3 bridge;
it must not disturb a newly active recording/backing player. Try navigating away,
reopening and an authenticated second screen to expose competing-control problems.

## Maintainer-run suites on the Pi

From the repository root, after building the independent detector through the
normal Pi workflow or the commands in `extensions/README.md`:

```sh
python3 -I -B -m unittest discover -s extensions/tests -p 'test_arcade.py'
python3 -I -B -m unittest discover -s extensions/tests -p 'test_practice.py'
PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so python3 -I -B -m unittest discover -s extensions/tests -p 'test_detection.py'
```

Use the real native-library path. Arcade checks cover plans, fresh-note scoring,
neutral/missed gates, combo rules, memory previews/growth, bend trajectories,
eligibility, idempotence, simulation exclusion and separate records. Native service
checks include arcade persistence/restoration, stale commands and mutual exclusion.
All remain unrun until the maintainer executes them. These complement, rather than
replace, the hands-on graphics/audio/lifecycle checks.
