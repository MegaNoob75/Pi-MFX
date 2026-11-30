# Pi-GTS delivery phases

Fallback: **v0.7.6**, verified at start of work on 2026-11-29. Pi-MFX version
metadata is prepared for **0.8.0**. The maintainer owns the first commit/push and
release tag. Pi-GTS has its own package version (currently 0.8.0).

Finish each phase before starting the next. Implementation and hardware
acceptance are recorded separately: do not call a phase Pi-validated until the
maintainer has built/run it on the Raspberry Pi 5. No Windows C++ builds.
The maintainer explicitly requested Phase 2 while Phase 1 hardware acceptance
was still pending; that request authorizes implementation, not a claim of validation.

## Status

| Phase | Implementation | Pi acceptance |
| --- | --- | --- |
| 1 | Implemented; static review/syntax checks only | Pending maintainer run |
| 2 | Implemented; static review/syntax checks only | Pending maintainer run |
| 3 | Implemented; static review/syntax checks only | Pending maintainer run |
| 4 | Implemented; static review/syntax checks only | Pending maintainer run |
| 5 | Implemented; static review/syntax checks only | Pending maintainer run |
| 6 | Implemented; static review/syntax checks only | Pending maintainer run |
| 7 | Implemented; static review/syntax checks only | Pending maintainer run |
| 8 | Implemented; static review/syntax checks only | Pending maintainer run |

## 1. Separate extension foundation

- Separate service/frontend, dependencies, settings, data, and curriculum packs.
- Native adapter with bounded dry-input transport; existing monitoring unchanged.
- Install/update/disable/start/stop/uninstall, menu integration, rollback/recovery.
- Reuse existing tuner observations, tuning catalog, musical transport, keyboard,
  and hardware navigation through versioned interfaces.
- Standalone simulated host, profile persistence, exercise-pack validation/import.
- Initial independent dashboard and waveform; latency goals/diagnostics defined.

Gate: lifecycle and failure isolation pass [Pi acceptance](PI_GTS_PI_ACCEPTANCE.md).

## 2. Fast detection and calibration

- Adapt useful tuner pitch analysis, avoiding tuner display smoothing.
- Single/repeated notes, onsets, sustain, continuous pitch, bends/slides/vibrato.
- Input/noise/reference/timing calibration; confidence and discontinuity handling.
- Open strings, note holds, dynamics, play–stop–rest, reference/bend matching.
- Expected-chord experiments; timestamped event delivery and Pi latency measures.

Implementation: shared tuner YIN kernel, separately packaged native detector,
frame-stamped attack/note/release events over subscribed WebSockets, pitch traces,
per-player calibration, noise measurement, and eight guided input checks.
An optional automated setup walkthrough guides first-time players, keeps advanced
controls collapsed, stages suggestions until Save, and supports skip/rerun/cancel.
See [Phase 2 acceptance](PI_GTS_PHASE2_ACCEPTANCE.md).

Gate: representative Pi results establish detector accuracy, latency, and limits.
No claim of guaranteed physical string/fret identification from mixed guitar audio.

## 3. Visual Fretboard Lab and core practice

- Polished reusable fretboard/string/note/pattern graphics, left-handed layouts.
- Instruments, alternate/custom tunings, capo, scales/modes/custom formulas.
- Notes, octaves, roots, intervals, sequences, boxes and horizontal connections.
- Chromatic/spider coordination, theory-to-instrument and key/position transfer.
- Demonstration, wait mode, basic click, tempo ladders, profiles and progress.

Implementation: twelve generated lesson families, 29 built-in scales/modes and
custom formulas; shared host tuning catalog and saved custom tunings; mirrored
SVG fretboard, course/capo/range/label controls and audio/visual demonstrations.
Wait/timed/free modes use the separate service's detector events; timed scoring
uses engine audio frames and a four-beat count-in. The engine metronome is reused
and its previous state restored. Per-player results include interruptions,
uncertain targets, timing, streaks, active time and comparable exercise totals.
See [Phase 3 acceptance](PI_GTS_PHASE3_ACCEPTANCE.md). Chord grading, arcade games,
and imported song playback belong to later phases.

Gate: attractive, usable practice with persistent results and responsive display.

## 4. First polished arcade release

- Note Hunt, Scale Runner, Interval Jump, Bend Pilot, Memory Trail.
- Distinct scenes, animation, effects quality settings, reduced motion.
- Difficulty, combos, medals, personal bests; shared practice/game scoring.
- Uncertain detection receives neutral feedback.

Implementation: five independent canvas scenes and an arcade launcher, all within
the extension. Four games reuse the core frame-based practice scorer; Bend Pilot
adds base-pitch lock, continuous pitch travel and target-hold gates. Memory Trail
has three growing phrases with a server-timed watch/listen phase. Shared tuning,
key, range, scale and engine metronome are reused. Difficulty, bounded effects,
reduced motion, combos, medals, comparable personal bests and per-player arcade
history/totals are implemented. Points and arcade musical totals stay separate
from practice. Simulated runs are excluded; interrupted/assisted runs cannot earn
medals or bests. See [Phase 4 acceptance](PI_GTS_PHASE4_ACCEPTANCE.md).

Gate: first substantial playable release (Phases 1–4), validated on intended display.

## 5. Chords, harmony, and technique pathways

- Chord checks/transitions; open/barre/power/extended chords; CAGED and triads.
- Inversions, arpeggios, guide tones, voice leading; double-stop harmony pathway.
- Synchronization/crossing/skipping/tremolo and advanced picking patterns.
- Fingerstyle: alternation → alternating bass → arpeggios → melody/bass → tremolo.
- Legato, slides, trills, bends, vibrato, tapping, harmonics, original study packs.
- Chord Switch, Chord Builder, String Hopper, Vibrato Wave, Harmony Bridge,
  Arpeggio Weaver.

Gate: clear, validated grading. Hand motion and fingering are guided/self-assessed
where audio cannot establish them.

Implementation: dedicated Harmony & Technique page with 29 original generated
studies in four pathways, 15 chord qualities, bounded voicing search, standard
CAGED/E/A templates, string sets, inversions, guide tones and dyads. Individual
pitch/arpeggio verification is the default. Strummed targets use explicitly
estimated pitch-class evidence, with inconclusive spectra neutral; they never
claim full-string or exact-voicing proof. Existing native pitch/chroma processing
is reused together only when needed, without an ABI/audio-buffer change.
Continuous movement and centred vibrato gates complement note-pattern studies;
hand technique is guided and optional self-assessments are stored separately.
Chord Switch, Chord Builder, String Hopper, Vibrato Wave, Harmony Bridge and
Arpeggio Weaver join the five core games with shared scoring/record rules.
See [Phase 5 acceptance](PI_GTS_PHASE5_ACCEPTANCE.md).

## Page structure for current and future phases

Fretboard Lab, Practice, Harmony & Technique, Arcade, Progress, and Settings &
Setup now have separate routes with only one page visible. Settings contains
players/setup/connection tools. Shared tuning/key/range controls live in the Lab;
other pages link there. Progress has separate Practice/Harmony/Arcade categories.
Rhythm & Groove, Repertoire & Imports, Ear Training, Improvisation, Practice
Coach and Backup & Data each have their own pages. Progress has separate
category views and a subjective Review view. New modules mount on their own
routes instead of appending another dashboard section to Lab or Settings.
See [extension UI structure](../extensions/UI_STRUCTURE.md).

## 6. Rhythm, groove, and accompaniment

- Subdivisions/rests/accents/syncopation/strumming/muted attacks/note lengths.
- Swing/shuffle, odd meters, initial polyrhythms; hear-and-play rhythm.
- Sparse clicks, beats two/four, gap click; drums/bass groove applications.
- Existing Pi-MFX transport/metronome/drums/backing controls, engine-scheduled audio.
- Rhythm Defender, Ghost Beat, Accent Quest, Groove Builder.

Gate: audio/detection/scoring/graphics stay synchronized under realistic load.

Implementation: 17 rhythm families cover subdivision changes, rests, relative
accents, strumming/chucks, envelope lengths, swing/shuffle, grouped odd meters,
3:2/4:3, sparse/two-and-four/gap clicks, listen–reply and groove applications.
Corrected input frames drive scoring; silent-bar moving cues hide by default.
Rhythm Defender, Ghost Beat, Accent Quest and Groove Builder bring the arcade to
15 games. Existing transport, metronome, selected drums and prepared backing are
reused. A generic bounded transient cue schedule adds exact sparse/gap/model/bass
audio to the metronome path, without browser beat scheduling or monitoring buffers.
Ownership tokens, finite schedules, leases and normal-exit restoration protect
other activities. See [Phase 6 acceptance](PI_GTS_PHASE6_ACCEPTANCE.md), including
hard-disconnect limits and required Pi engine/audio/performance checks.

## 7. MIDI/Guitar Pro repertoire

- MIDI and GP3/4/5/GPX/GP imports with compatibility reports and track selection.
- Tuning review, editable fingering suggestions, tab/notation/note highway.
- Wait mode/loops/tempo/count-in/accompaniment; passage-level progress.
- Small/overlapping sections, backward chaining, progressive assembly,
  rhythm-first, memorization, continuous performance, transfer challenges.
- Original/licensed studies; Riff Highway and Passage Challenge.

Gate: supported imports are playable and reopen with settings/progress intact.

Implementation: bounded offline SMF import and pinned alphaTab GP3–GP8 parsing,
compatibility reports, track/tuning review, per-player fingering edits, tab,
treble pitch staff and note highway. Eight passage methods, loops, source tempo
maps/speed and fixed BPM reuse existing pitch/chord and frame/clock rules.
Original MIT-licensed First Light study, Riff Highway and Passage Challenge bring
Arcade to 17 games. Private copies, indexed metadata and passage/bar statistics
persist separately from source files. See [Phase 7 acceptance](PI_GTS_PHASE7_ACCEPTANCE.md).

## 8. Ear training, improvisation, coaching, and polish

- Pitch/interval/chord/scale-degree/progression listening; guitar answers.
- Echo/transcription/missing notes; motifs, space, restricted-note improvisation,
  chord-tone targets, guide-tone lines, phrase application.
- Adaptive workouts, spaced review, stats, optional recording/review.
- Blues/rock, metal, funk, fingerstyle, classical and jazz learning pathways.
- Echo Quest, Interval Detective, Missing Note Detective, Chord-Tone Journey.
- Accessibility/hardware navigation, export/backup, visuals, long-session tuning.

Gate: coherent, independently maintainable training system. Bass curriculum is an
optional later expansion, not a hidden requirement for this phase.

Implementation: eight original ear-training families and six constrained
improvisation families, separate pages, engine-scheduled models/progression and
guitar answers. Echo Quest, Interval Detective, Missing Note Detective and
Chord-Tone Journey bring Arcade to 21 games. A transparent local coach offers
six style pathways, accuracy/due-based priorities and spaced ear review dates.
Subjective reviews and existing Recorder take references stay separate from
measured pitch metrics. Dedicated Backup & Data provides chunked local backup,
restore-as-new-players and progress CSV export. Focus, keyboard, reduced motion
and hidden-page rendering are covered in source; touch, latency, interoperability
and long-session hardware acceptance remain pending. See [Phase 8 acceptance](PI_GTS_PHASE8_ACCEPTANCE.md).

## Performance and progress across phases

No extra monitoring buffers. No locks/allocation/socket operations or heavy
analysis in the audio callback. Bounded queues drop stale analysis work. Score
on audio timestamps, not UI arrival. Target <50 ms onset feedback where practical,
<80 ms stable normal-range notes, and 60 fps; measure before claiming these.
Practice and arcade share musical metrics but keep game points separate.

## Curriculum references

These inform original exercise design; they are not permission to redistribute
lesson text, recordings, modern editions, or paid course materials.

- [JustinGuitar](https://www.justinguitar.com/site-map-and-lesson-structure): fundamentals,
  scales, timed chord changes, rhythm, listening.
- [Berklee](https://online.berklee.edu/courses/guitar-improvisation-techniques): musical
  application, connected fingerings, motifs and variation.
- [Troy Grady](https://troygrady.com/reference/): picking and string-switching concepts.
- [Tomo Fujita](https://www.youtube.com/channel/UCe2OJ09kz2MEl6k4nsCMP6Q): fundamentals,
  triads, dynamics and groove.
- [Jens Larsen](https://jenslarsen.nl/): harmony, voice leading, practical improvisation.
- [Signals Music Studio](https://signalsmusic.studio/): rhythm and applied theory.
- [This Is Classical Guitar](https://www.thisisclassicalguitar.com/classical-guitar-exercises-and-technique-lessons/)
  and [Classical Guitar Shed](https://classicalguitarshed.com/variation/): fingerstyle,
  arpeggios and technique variation.
- [Fretjam](https://www.fretjam.com/guitar-double-stops.html): double-stop harmony.
- [musictheory.net](https://www.musictheory.net/exercises) and
  [Teoria](https://teoria.com/en/exercises/): identification, construction and dictation.
- [StudyBass](https://www.studybass.com/study-guide/): optional later bass pathway.
