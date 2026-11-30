# Pi-GTS Phase 8 — listening, improvisation, coaching and data

Source implementation: Pi-GTS **0.8.0**, Pi-MFX **0.8.0**, fallback **v0.7.6**.
Python/JavaScript syntax and source-integrity checks are the Windows validation
boundary. No compiler, test suite, browser or hardware execution was performed.
The maintainer explicitly requested Phase 8 after Phase 7 source completion;
both phases still require Pi acceptance. No commit/push/tag was made.

## Dedicated pages and curriculum

Ear Training, Improvisation, Practice Coach and Backup & Data have separate
routes. Progress adds Ear & Improv and Review categories. Verify touch, keyboard,
controller focus, Back/Forward, Return/Finish banner and small screens. Every
canvas suspends work off its page and supports reduced motion. New numeric and
review text fields use the existing Pi-MFX on-screen keyboard when enabled.

Ear Training has eight original generated families: pitch matching, interval
identification, arpeggiated chord quality, scale degree, progression roots,
call-and-response, short phrase transcription and missing notes. Try all levels,
keys, scales, tunings and phrase lengths. It needs a chromatic octave from the
Lab root in the visible range and explains this requirement when unmet. Models
are engine-scheduled sine pitches, aligned to the player's tuning reference;
no copyrighted songs, recordings, lessons or proprietary game assets are used.

Check actual pitches and tempo against a tuner/reference recording. Audio sent
to the output is not treated as guitar input. No hits may occur during count-in
or listening, including deliberate early guitar answers. Identification labels
must be answered after listening, then the guitar supplies the pitch/phrase.
Identification retries are retained separately from pitch errors. Hints reveal
answers and make runs assisted. Replay Model restarts the finite model/clock
without discarding completed answers and also marks the run assisted. Missing-note models play the full phrase, then
the phrase with one silent cell. Listen-phase outputs must match visual state.

Improvisation has six constraints: motif development, space/phrases, three-note
restriction, chord tones, guide tones and phrase application. The displayed
Imaj7–vim7–IVmaj7–V7 progression changes every four engine quarters. The Lab scale
is a separate, explicit palette. Verify changing highlighted tones and suggested
string/fret positions. Pitch classes are detected; exact strings, musical taste,
tension and physical technique are never claimed as measured. Motif-return,
silent-beat and phrase-gap counts are simple aids, not artistic scores.

Echo Quest, Interval Detective, Missing Note Detective and Chord-Tone Journey
bring Arcade to **21 games**. Test all four with native input, unclear input and
simulation. No listening-phase points; hints/identification retries block medal
eligibility. Chord-Tone Journey accepts one scored landing per quarter to prevent
rapid reattack farming and requires coverage of the scheduled beat count.

## Coach and review

Try blues/rock, metal, funk, fingerstyle, classical and jazz pathways. The coach
offers three original exercises, an exact suggested minute total, and an explicit
reason based on saved lifetime accuracy or due reviews. Opening an item selects
its exercise and navigates to its own page; it must never start grading, retune
the instrument or silently change the Lab key. The due-review button explicitly
restores that review's key/scale. Review intervals grow after clean unassisted
runs, fall back to one day otherwise, and cap at 30 days. These are local review
dates, not background notifications or a promise of learning effectiveness.

Subjective clarity, relaxed-hand and expression ratings, notes and an optional
existing Recorder take reference stay separate from detected metrics. Pi-GTS
never starts recording automatically. Use Pi-MFX's existing Recorder after a
practice run, listen back, then attach its take name. Confirm reviews survive
reload and remain bound to the owning player/result.

## Data and long-session checks

Download full local JSON backup and progress CSV. Backups include all players,
settings, totals/history, fingering edits and normalized private scores, up to
32 MiB. Cancel/retry chunks and change players during transfer. Restore only a
trusted Pi-GTS backup: it adds new player copies, preserves existing players,
deduplicates identical scores, and requires tuning confirmation on restored
repertoire settings. Corrupt/schema-invalid/oversized data or exhausted
32-player/64-score capacity must reject without replacing existing data.
Repeat a successful Restore request and verify it does not duplicate players.
Exercise failed disk writes, cancellation and expired transfers. The runtime
transfer files expire after five minutes; unfinished uploads never become data.

Progress has per-category lifetime totals, bounded recent histories and local
review dates; arcade points remain separate. Test profile changes, simulation,
stale state ordering and app/service restarts. Large-library metadata is indexed;
imports, score loading, index rebuilds and backups do not run during grading.

Run at least 30 minutes across all pages with the engine monitoring guitar.
Measure onset/stable-pitch feedback, dropped analysis blocks, CPU, XRUNs and
frame rate under realistic Pi load; no numerical latency claim follows from
source checks. Models/imports add no monitoring buffer or audio callback parser.
Transport stop/seek/tempo/meter changes, lost audio, hidden/closed browser and
service/bridge loss must interrupt cleanly. Verify finite cue schedules, leases
and normal clock restoration using the Phase 6 checklist. After a hard browser
loss, inspect transport state manually as documented there.

Maintainer-run rules checks (not executed on Windows):

```sh
python3 -I -B extensions/tests/test_repertoire.py
python3 -I -B extensions/tests/test_listening_coach.py
python3 -I -B extensions/tests/test_arcade.py
```

Run the existing extension suites/native/host lifecycle acceptance on the Pi too.
GP3–GP8 fixture interoperability, compiled engine/UI, actual audio and graphics
remain mandatory acceptance work, as detailed in Phase 7 and earlier phases.
