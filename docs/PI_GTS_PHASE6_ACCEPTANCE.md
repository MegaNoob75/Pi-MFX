# Pi-GTS Phase 6 acceptance — rhythm, groove and accompaniment

Pi-GTS **0.6.0**, containing Pi-MFX **0.8.0**, fallback **v0.7.6**. Source
implementation and static checks are complete; no C++/TypeScript build, test suite,
browser runtime or Pi hardware validation ran on Windows. No commit/push/tag was
made. **Rebuild the Pi engine as well as explicitly updating Pi-GTS:** this phase
adds generic engine metronome cues, not just extension assets.

## Page, controls and curriculum

Rhythm & Groove replaces its upcoming page; Progress has a separate Rhythm
category. Repertoire/Imports and Ear Training/Coach remain upcoming. Try touch,
hardware navigation, numeric keyboard, Back/Forward, switching pages, profile
changes and the global Return/Finish banner. No page should become a long combined
dashboard. Leaving Arcade stops its game. Hiding the browser stops active rhythm
training/games; ordinary page changes may keep a rhythm practice session running.

Complete at least one run in each of the 17 families:

- Subdivision lock and per-bar quarter/eighth/triplet/sixteenth changes.
- Play/rest, relative accents, syncopation, D/U charts, muted X attacks and releases.
- Swing ratios, triplet shuffle, grouped 5/7/9 counts and initial 3:2 / 4:3.
- Sparse clicks, counts two/four, audible/silent gap bars, listen–reply and grooves.

Check quarter-note BPM versus meter-count unit: a 7/8 bar is 3.5 quarters, not
seven quarter notes. Grouped 7/8 cues use 3+2+2; 5 uses 3+2 and 9 uses 3+3+3.
Use 3/4 for 4:3 and a compatible even-quarter bar for 3:2. Verify labels and actual
onsets with the engine click. Invalid combinations, too many cells (>256) or cue
events must explain how to reduce the study, not partially start it.

Compare swing/shuffle offsets and hear-and-play models against the visual chart.
Listen bars must never score, including when the user plays early. Answer bars
contain the model pattern. D/U/X are guidance; audio must not claim physical pick
direction or exact muting technique. With pitch verification enabled, pitched
targets require the Lab root class; X chucks still accept percussive attacks.

## Input-frame scoring

- Play on time, early/late, repeated and extra attacks. Hold a note through a
  required repeat; it must not create fresh attacks. Replay duplicate detector
  events and ensure no double score.
- Timing windows are capped relative to neighboring cells. Inject browser/network
  delay and change scene FPS; grades must stay tied to corrected input timestamps.
- Test positive/negative timing offsets, including an early first attack before
  the output count-in ends. Release/envelope placement should use the same input
  correction. Confirm a startup pitch window can resolve into a correct root
  instead of permanently flagging that target uncertain.
- Silence misses hit targets but passes quiet rests. Ringing tails/extra attacks
  break rests. Clipped or unresolved pitch evidence is neutral. Confirm cues or
  backing output are not looped into the selected dry guitar input; a silent guitar
  must not score from the guide itself.
- Establish a normal level before accents. Compare softer/stronger attacks at
  similar timing and verify accent hit/miss/ungraded counts separately from timing.
  Confirm clipping cannot inflate an accent success. These are relative envelope
  estimates, not calibrated loudness or physical strumming-force measurements.
- In release studies, hold for half the cell then mute. Test short/long tails and
  record envelope-estimate limits, especially at fast sixteenths. No false claim
  of sample-exact physical note length should appear.

## Sparse clicks, gaps and model/bass cues

Metronome cue audio is scheduled in the engine at sample positions. No browser
timer toggles the click on beats/bars. Verify audible/silent bar boundaries with
recorded output/loopback, multiple BPMs/meters and effects load. Test full silent
gap bars with bass enabled: the preceding bass tail must end before the gap,
including short odd-meter bars. Subdivision, two/four and sparse schedules must
remain steady when the UI is busy.

Silent-bar moving guides, live scores/counters and global banner count updates
hide by default. Ghost Beat must not show another visual metronome through the
gap. Static pattern instructions remain. Disable that preference for guided
learning, then re-enable for internal timekeeping. Other Pi-MFX clock LEDs/views
can still give timing cues; avoid watching those during an internal-time test.

Check count-in, the first target and the final guide boundary against captured
audio. A run starts unarmed; the service accepts only a matching playing clock
with sufficient lead. Slow preparation must fail clearly rather than grade a
half-started pattern. External stop/seek/BPM/meter changes and input gaps must
interrupt without manufacturing misses for a discontinuous timeline.

## Accompaniment and ownership

- Cue-only and engine bass pulse work without sample files. Bass root/fifth/octave
  and scale-tone walks follow the Lab root/scale. They are simple synthesized
  guides, not realistic bass instruments or a new audio engine.
- Prepare a kit/pattern in Pi-MFX, stop it, then choose current drums/drums+bass.
  Verify 4/4 playback reuses that exact groove and kit without replacing/editing
  its pattern/settings. Missing kits produce useful guidance.
- Prepare a backing track and explicitly set matching BPM in Pi-MFX. Verify it
  starts at its beginning with count-in and remains the selected source. This
  does not time-stretch music or guarantee its first recorded transient aligns to
  a bar; use a prepared track with a known downbeat. Listen/model gaps cannot use
  continuous drums/backing as a substitute for silent gap training.
- Existing recorder/looper/drums/backing activity blocks a new clock takeover.
  Finish, cancel, navigate away, change player/source, lose input, fail preparation
  and disconnect normally. Check full prior BPM/meter/count-in/quantization/click
  settings and prior stopped/playing state restore when still owned. Check owned
  backing position and drum playing state restore without library writes.
- Start new recording/backing/drum activity or change track/project while training.
  Cleanup must not stop/reconfigure the new activity or clear another cue owner.
  Test a second authenticated screen. Retry engine restoration after a temporary
  request failure; retain a visible error instead of claiming restoration.
- Close/crash the browser or lose its connection. Missing heartbeats silence the
  guide after at most three seconds of audio processing, and schedules are finite.
  A fresh client can take over an expired owner. A hard browser/process loss can
  lose its original client-side snapshot: **manually check tempo, meter and media
  after that loss**. The lease does not reconstruct lost state. If audio processing
  itself pauses, no audio renders; lease sample counting resumes with callbacks.

## Four new games and records

Play Rhythm Defender, Ghost Beat, Accent Quest and Groove Builder in the Rhythm
arcade category (15 games total). Check distinct scenes, difficulty/BPM selection,
engine preparation, hints, neutral feedback, combos, medals and personal bests.
Accent Quest must require successful dynamic contrast, not just timed normal hits.
Ghost Beat uses cue/bass gaps even if another accompaniment was selected globally.
Verify no canvas tap/animation advances scoring. Old 11 games must still start,
finish and restore their clicks correctly after the full-setting snapshot change.

Rhythm practice records stay separate from Practice/Harmony/Arcade. Totals retain
correct/missed/wrong/neutral, time, extras, rests, accents and length metrics; history
shows timing bias/spread and study settings. Arcade stores rhythm-game metrics in
its game buckets/history. Simulated runs never save; assisted/interrupted/mostly
uncertain games cannot qualify for medals/bests. Confirm idempotent write retry,
player isolation, 300-run history, lifetime totals and comparable setup keys.

## Pi verification commands and measurements

After the normal Pi build/update, from the repository root:

```sh
python3 -I -B -m unittest discover -s extensions/tests -p 'test_rhythm.py'
python3 -I -B -m unittest discover -s extensions/tests -p 'test_arcade.py'
python3 -I -B -m unittest discover -s extensions/tests -p 'test_practice.py'
PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so python3 -I -B -m unittest discover -s extensions/tests -p 'test_detection.py'
ctest --test-dir engine/build -R musical_transport --output-on-failure
```

Use actual build/library paths. New native transport checks cover cue sample
positions, silent cycles, finite ends, ownership, renewal/expiry and invalid data.
Python checks cover patterns, corrected timing, duplicates, rests, accents,
releases, clock/meter interruption, input confirmation, persistence and factories.
These suites are authored and source-parsed, **not run on Windows**.

Measure onset feedback, cue timing error/jitter, UI FPS, CPU/xruns and analysis
drops on the Pi under effects/recorder load. The generic cue mixer uses bounded
preallocated programs and at most three oscillator lanes; no callback locks,
allocation, JSON/file/socket access or added monitoring buffers. The normal
metronome path must retain its previous sound when no cue program is active.
Static review cannot establish actual timing accuracy, compilation or performance.
