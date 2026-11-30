# Pi-GTS Phase 5 acceptance — pages, harmony and technique

Pi-GTS **0.5.0**; containing Pi-MFX feature version **0.8.0**; fallback **v0.7.6**.
Implementation and static syntax/structure checks are complete in source. No
compilation, runtime test suite, browser or Pi hardware validation was performed
on Windows. No commit, push or tag was made. Record actual Pi outcomes before
claiming this phase's hardware acceptance.

## Navigation first

Explicitly update Pi-GTS after the normal Pi build/update. Verify each navigation
button opens only its own page: Lab, Practice, Harmony & Technique, Arcade,
Progress, Settings & Setup. Nothing should leave the entire old dashboard visible.

- Settings contains players, optional guided setup, connection/advanced tools and
  diagnostics. Player & connection goes there; setup can still skip/cancel/rerun.
  Active setup keeps navigation on Settings. Confirm wizard focus and completion.
- Tuning/key/scale/range live in the Lab. Edit training pattern links there from
  Practice, Harmony and Arcade; returning should use the saved context. Test page
  scroll restoration, keyboard/hardware focus and Back/Forward inside the Pi-MFX
  frame. Changing page must not remount the service or detector.
- The shared fretboard appears on Lab or Practice; Arcade has a collapsed helper.
  It must not drag live practice controls onto an unrelated page. Hidden waveform,
  pitch, fretboard and arcade renderers should skip drawing work.
- A practice session can continue while viewing another page. Return/Finish in
  the global banner must target the correct session. Leaving Arcade ends its run
  as interrupted; no medal or personal best. After finishing another session,
  Harmony/Arcade previews must become available without requiring a reload.
- Progress offers separate Practice / Harmony & Technique / Arcade categories.
  Check only the selected category is visible and the records belong to the player.
- Rhythm & Groove, Repertoire & Imports, Ear Training & Coach are clearly upcoming
  destinations for Phases 6–8, with no fake controls. Future layout ownership is
  documented in `extensions/UI_STRUCTURE.md`.

## Harmony curriculum

Try every harmony family: chord changes, open vocabulary, E/A barre shapes, power
shifts, CAGED, triads, inversions, arpeggio sweeps, guide tones/shells, voice leading,
double-stops and chord building. Check all 15 chord qualities on One chord studies;
named progressions deliberately choose their diatonic qualities. Use triads with
low/middle/high string sets and major/minor/diminished. Test first/second inversions,
including extended chords whose ninth must not be mistaken for the third in bass.

Verify generated diagrams against actual pitches, omitted/open strings, fret span,
capo and left-handed layout. General voicings use the selected instrument/tuning;
CAGED and E/A templates explicitly require standard 6-string tuning. Expand to
24 frets for all five CAGED shapes. A narrow range may expose only complete shapes
that fit; invalid ranges must give useful guidance. Test Drop D and a custom tuning
with the general trainer. Double-stop thirds/sixths and guide-tone shells must
show the intended pitch classes. Nearby voicings are suggestions, not a proof of
globally optimal fingering or physical finger placement.

## Evidence and progression

**Individual pitches is the default.** Play each arpeggiated target with clean
changes; repeats need fresh attacks and legato pitch changes can score without
picking. Only all successfully graded notes in a voicing unit count as a verified
unit. A partly missed arpeggio must not count as verified. Changes/minute uses
successfully verified units and elapsed time; its label distinguishes arpeggios
from estimated strums. Timed individual-note studies reuse the engine clock and
four-beat count-in. Chord/trajectory targets use wait mode with an optional click.

**Strummed verification is an estimate of expected pitch classes.** Test complete,
missing-tone, muted, wrong, noisy, clipped, single-note and sustained input. A fresh
attack, settling time, all required spectral classes and stable evidence are needed.
Inconclusive spectra remain neutral; a highly periodic single note is rejected as
chord proof. The UI must never claim every physical string, exact voicing, bass
inversion or cleanness was verified from a mixed strum. Harmonic leakage and power/
dyad ambiguity remain important Pi tests; use individual-pitch verification when
chord evidence is unreliable. Record actual false positives/negatives and latency.

The existing detector's pitch and chroma paths can run together in managed training
mode. No native ABI, audio callback processing or monitoring buffers were added.
Existing single-note modes should retain their prior cost/behavior. Measure CPU,
analysis time and feedback with chord evidence enabled under realistic effects
load; no accuracy or low-latency guarantee is implied by source checks.

## Technique pathways

Try all 17 technique families: synchronization, adjacent crossing/alternate picking,
string skipping, crosspicking, tremolo; fingerstyle alternation, alternating bass,
arpeggios, melody/bass preparation, tremolo; legato, slides, trills, bends, vibrato,
tapping, natural harmonics. These are original preparation patterns, not copied
course lessons. Broader simultaneous melody/bass transcription is not claimed.

- Check the requested pitches/attacks for picking/fingerstyle/legato/tapping
  patterns. Finger identity, stroke direction, sweeping, muting and relaxation
  are guided/self-assessed, never inferred as fact from pitch detection.
- Bend/slide targets require a stable start, gradual pitch travel without a new
  attack, then a target hold. Jumping straight to the target cannot pass. Another
  continuous technique can have the same audio envelope; the UI states that limit.
- Vibrato requires centre lock, alternating excursions, at least three cycles,
  sufficient elapsed time and bounded centre bias. A steady note, drift, one-sided
  bend or clipped/unclear pitch must not pass as controlled vibrato.
- Natural harmonic targets at touch frets 12/7/5 correspond to +12/+19/+24
  semitones. Fretting that touch location is not the same pitch. Audio verifies
  pitch, not the physical origin of a harmonic.
- After a live session, save optional clarity/relaxation/muting ratings. These are
  explicitly self-assessed and separate from detected results. Check they persist
  in history; stale/other-player IDs and invalid ratings must be rejected.

## Six new arcade games

Switch between Core and Harmony & technique game categories. Play Chord Switch,
Chord Builder, String Hopper, Vibrato Wave, Harmony Bridge and Arpeggio Weaver.
Each must have its own scene/objective and actual service-owned scoring. Chord
Switch offers individual pitches or an explicitly labelled estimated strum.
Verify other games use the corresponding note/trajectory study, not a generic
mouse score. Check all difficulties, hints, neutral gates, combos, medals, replay,
Play again/New challenge, effects quality and reduced motion. Old five games must
still work. Avoid treating suggested physical strings or fingers as verified.

Arcade results stay in Arcade records, including musical family aggregates; Harmony
practice stays in Harmony records. Practice totals must remain separate. Personal
best keys include the new rules/study and difficulty; assisted, interrupted,
simulated or mostly-uncertain runs cannot qualify. Test all 11 games' start/stop
and detector/click restoration. New-game scoring shares the existing point/medal
rules rather than deriving score from frame rate or canvas animations.

## Failure, persistence and performance

Test profile/source changes, engine seek/stop/BPM changes for timed notes, input
gaps, loss of audio, service restart and navigation while playing. Keep completed
results on handled interruptions, mark interruptions, restore detector/click, and
make controls usable again. A hard service crash can lose its in-memory unfinished
run; do not mistake that for a saved session. Completed records/settings must
survive restart, update and compatible rollback. Test write-error/retry idempotence.

Expensive previews are rejected during active sessions. Fresh starts resynchronise
the analysis stream after generation rather than scoring a stale preview backlog.
Measure worst-case extended-voicing preview/start time (12 courses, large neck,
many repeats), ensure the bounded control timeout is respected, and verify output
audio stays unaffected. Test touch, hardware navigation and graphics at intended
Pi display resolution and effects/recording load. Report measured results separately.

## Maintainer-run Pi suites

After the normal Pi native build, from the repository root:

```sh
python3 -I -B -m unittest discover -s extensions/tests -p 'test_harmony.py'
python3 -I -B -m unittest discover -s extensions/tests -p 'test_arcade.py'
python3 -I -B -m unittest discover -s extensions/tests -p 'test_practice.py'
PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so python3 -I -B -m unittest discover -s extensions/tests -p 'test_detection.py'
PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so python3 -I -B -m unittest discover -s extensions/tests -p 'test_host.py'
```

Use the actual native-library path. The suites were authored/updated and parsed,
not executed on Windows. They cover curriculum/voicing geometry, chord evidence,
vibrato/start-pitch gates, records, reviews, mutual exclusion, dual native analysis,
the expanded arcade factory and version-independent install/rollback checks.
Hands-on navigation, audio accuracy and performance checks remain required.
