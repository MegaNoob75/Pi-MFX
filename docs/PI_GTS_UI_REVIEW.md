# Pi-GTS Start page and source review

Pi-GTS now opens on Start, with fourteen original illustrated cards including Learning Paths, Practice,
Harmony & Technique, Rhythm & Groove, Fretboard Lab, Repertoire & Imports, Ear
Training, Improvisation, Arcade, Practice Coach, Progress, Settings & Setup and
Backup & Data. Each destination is its own page, with a Start button and compact
page selector. Direct routes and Back/Forward navigation remain supported.
Guided setup remains on Settings until completed or cancelled. The shared active
session banner offers Return and Finish; leaving Arcade retains its existing
run-ending behavior.

Fretboard Lab now offers connected pentatonic and seven-note scale positions,
translucent numbered overlays, full-neck/focused/follow-target views and a
separate open-string lane before the nut. A beginner reading guide explains
strings, frets, roots and shapes; Start offers a C-major-pentatonic shortcut.
Position numbers follow the lowest-string scale degree and may differ from
other teaching systems. They adapt to the tuning rather than claiming fixed
named CAGED fingerings. Selected-position scale runs cover the selected pitches
instead of truncating the shape to a root-to-octave segment.

Settings & Setup has a separate Pi-GTS theme selector, populated from Pi-MFX's
built-in and saved custom palettes. Its device preference lives in extension
data and does not write Pi-MFX settings. Musical/game colours remain consistent.

## Review scope and fixes

Source inspection covered the extension's service and persistence, guided input
checks, core music/practice, harmony, rhythm, arcade, score imports, repertoire,
listening/improvisation, coaching, backups, browser controllers, host bridge and
native detector/transport boundaries. It does not establish runtime correctness,
pitch accuracy or performance on the Pi. The pinned third-party GP parser was
checked for packaging integrity; its internals were not independently audited.

- Startup requests are queued instead of silently dropped by the parent frame's
  concurrency limit. The host keyboard can stay open without blocking controls.
  Old snapshots and player-scoped queued commands are rejected when stale.
- Old clock cleanup and heartbeat failures cannot restore a newer session's
  clock. Guide startup verifies the session still exists before claiming it.
- Large import reports stay out of live datagrams so they cannot exceed the
  receiver's packet bound and cause apparent session timeouts.
- Input-check saves retry after storage failures, roll back in-memory totals on
  failure, and retain their owning player. Profile/configuration changes roll
  back on failed saves. Graceful stop attempts to save interrupted practice.
- Guide-tone and double-stop generation handles the first voicing without a
  previous chord. Fractional source tempos and high fixed repertoire BPM work
  through settings validation. Strum suggestions use one fret per course within
  a bounded hand span; impossible arrangements produce a useful error.
- Normalized simultaneous events form one chord. Supplied bars must have a
  continuous, valid timeline covering the note onsets. MIDI format 0 enforces one
  track, and All Notes Off respects an engaged sustain pedal.
- Repertoire and ear-training guides use the engine's `seconds` field. The host
  also accepts the former `duration` spelling for older installed packages.
- Pitch-matching can use a single visible note. Improvisation waits for a stable
  pitch estimate, counts unresolved attacks neutrally, and opens on its correct
  page when launched by the coach. Ear and improvisation pages preserve their
  shared running session when switching between them.
- Rhythm pitch verification retains a confirmed pitch through its decay and
  counts clear wrong pitches as retries. Revised lesson comparison keys keep
  these results separate from older rules while retaining history and totals.
- Import, backup and lifecycle control deadlines accommodate their existing
  bounded operations. No audio monitoring buffer was added or resized.

## Windows source verification

Only syntax, structural references, package integrity and whitespace checks are
performed here. No CMake compilation, project tests, browser runtime or audio
tests are run on Windows. Regression cases were added in
`extensions/tests/test_regressions.py`, `extensions/tests/test_rhythm.py` and
`engine/tests/MusicalTransportTest.cpp` for maintainer execution on the Pi.

The completed source checks passed: Python AST parsing (32 files), JSON parsing
(two files), JavaScript syntax checking (15 files), resolution of 270 literal UI
element references, entry-page asset existence, guide-cue field checks and
`git diff --check`. The alphaTab JavaScript SHA-256 still matches the pinned
upstream bytes. Dynamic UI behavior and C++ compilation are outside these checks.

## Maintainer checks on the Pi

Rebuild/update Pi-MFX normally, then explicitly update the installed Pi-GTS
package in Extensions. A Pi-MFX rebuild alone does not update that package.
From the repository root, run the Python rule suite:

```sh
python3 -m unittest discover -s extensions/tests -p 'test_*.py'
```

Run the project's existing native test workflow including MusicalTransportTest,
then the phase acceptance documents. In particular:

1. Open Pi-GTS cold and after reconnect: Start appears, every card works, all
   catalogs finish loading, and only one page is visible. Check touch/controller
   navigation and browser Back/Forward on the intended screen size.
2. Create two players. Queue changes while switching players; confirm no settings
   or results cross players. Complete/cancel guided setup and return to Start.
3. Start/finish all training kinds and Arcade. Navigate home and return to the
   session. Rapidly stop/restart clock-controlled exercises; an old cleanup must
   not stop the new guide or leave drums/backing/transport in the wrong state.
4. Listen to repertoire/ear model tones: durations should be audible, not short
   default blips. Try source speed producing fractional BPM, fixed 240 BPM,
   guide-tone/double-stop lessons, single-note pitch matching and coached jams.
5. Import MIDI and GP with dense chords and large warning reports. Confirm live
   updates continue and invalid bars/files have clear errors. Check paired-course
   fingering suggestions and saved edits. Repeat backup/export/restore checks.
6. With disposable test data, simulate a write failure: the service must remain
   running, show a save error, and save once storage is writable without duplicate
   totals. Stop/restart the service during practice and verify interrupted work.
7. Verify clear correct/wrong pitch, clipping, ringing decay, low notes and rapid
   improvisation attacks with real guitar input. Measure response and audio
   dropouts under load; source checks cannot prove these performance targets.
8. Compare open strings and fret 1 in both orientations and with a capo. Select
   pentatonic positions in several keys/tunings; verify notes, overlap, octave
   repetitions, practice targets and recall hiding. Test full/focused/follow
   views and readable touch targets on the intended screen.
9. Select dark/light/custom Pi-MFX palettes in Pi-GTS Settings. Confirm Pi-MFX
   retains its original choice, the training preference survives reopening and
   service restart, missing themes fall back clearly, and all controls remain
   readable. Run `test_scale_positions.py` with the existing Python rule suite.

Native compilation, these regressions, visual acceptance and hardware latency
measurements remain pending maintainer execution.

## Learning tools and adjustable overlays

Start now links to Learning Paths: original first-steps, pentatonic, chords and
timing sequences with short explanations, exercise/game entry points and
self-reported reviewed steps. Favourites and last-saved-exercise reopening keep
settings per player. Trouble-note drills use repeated playable errors from live
practice history; uncertain input does not count. These suggestions do not prove
physical technique or diagnose a player's ability. The glossary and contextual
term explanations remain accessible without an internet connection.

Neighbouring-position practice highlights shared notes and includes both shapes
in core scale/sequence/recall candidates. Overlays are stronger by default (32%
selected, 16% in the full overview), adjustable from 10–65% in Settings with a
live sample. Note size, contrast, colour-blind position colours, reduced motion
and guided/compact explanations are independent Pi-GTS device settings.

Core feedback distinguishes octave mistakes and sharp/flat notes; correct
pitches outside the timing window report early/late attacks. Measured scoring
still uses input frames. A/B playback in Progress → Review compares two local
exports on this browser's device, with approximate-position switching. It does
not align or loudness-match takes. The recorder button opens the existing
Pi-MFX recorder after a training/clock guard; capture and export remain there.

Additional Pi acceptance:

1. Walk each learning path, reopen it after a service restart, and verify that
   reviewed steps remain separate from musical scores. Open the matching games.
2. Save/open/remove favourites for two players, including an imported passage;
   verify player separation, restore through backup, missing-piece errors and
   renewed tuning confirmation. Test write failures and the 24-favourite limit.
3. Complete practice and reopen its settings. Build repeated trouble notes and
   verify exact-pitch drills only include playable pitches. No data should
   produce a misleading drill; simulation must not create learning performance.
4. Compare both shapes and shared-note markers in several tunings and keys.
   Check connected practice targets, capo/open-note layout and recall hiding.
5. Drag overlay intensity, release to save, restart and verify persistence.
   Check both extremes, larger labels, contrast, colour-blind colours and reduced
   motion on all scenes. Check light/dark/custom themes at the same time.
6. Choose two exported recordings, play/switch A/B, change progress category,
   hide the browser and begin training. Hidden/training audio must pause; file
   errors must be readable. Opening Recorder must not start recording or alter
   its current project. Verify playback uses the browser device, not necessarily
   the Pi when remotely connected.

`test_learning.py` and additional service/scoring regressions are authored for
maintainer execution. No project tests, browser runtime or builds ran on Windows.

The [interactive curriculum and playing-screen layout](PI_GTS_INTERACTIVE_CURRICULUM.md) adds 34 original modules and the next maintainer-run acceptance checklist.

## Rhythm transport endpoint correction

The host media-state guard calls `transport/state` before taking the metronome.
ApiRouter advertised this endpoint but lacked its dispatcher branch, producing
`no such API endpoint: transport/state`. It now returns the existing
`Engine::transportState()` snapshot, like the other media state endpoints. Guided
learning commands are also included in both the iframe and service allowlists.
Pi acceptance: rebuild/restart the engine and refresh the UI; start/stop rhythm,
verify count-in/clock restoration and ensure active recorder/looper playback still
blocks conflicting transport ownership. Native compilation remains unverified.

## Follow-up integration audit

Reviewed literal browser service calls against both host command allowlists and
checked host media requests against exact or prefix-dispatched engine routes.
The remaining backing/drum commands use existing generic dispatchers; they are
not missing endpoints.

Corrected additional source defects:
- Lab, Arcade, Harmony and Rhythm reset stream sequence counters when a state
  snapshot reports a new service boot, so subsequent live events are accepted.
- Guided return-point loading has an idle Reload action, stale-response guards
  and player checks across pattern preparation; a failed load no longer leaves
  every recovery control disabled.
- Fretboard live rings expire without fresh input; open-note styling survives
  live updates, and legend/demo colours follow the selected note palette.
- Setup/practice/calibration click startup reads current media state, including
  drums and looper activity, before changing transport controls.
- Lesson answer controls disable after a run stops; daily elapsed time restarts
  when repeating a run.

Added Pi-maintainer regressions for checkpoint isolation/save rollback and guided
result metadata persistence. Source checks cover Python AST, owned JavaScript
syntax, JSON, literal UI IDs, packaging assets, command allowlists and whitespace.
No project tests, native compilation or browser/hardware validation ran on Windows.
Pi acceptance should exercise service restart, disconnected input, failed/retried
checkpoint loads, simultaneous media activity and repeated daily sessions.

## Zoomed fret-number footer

Fret-number baselines now derive from the physical board bottom, with reserved
text ascent and a fixed screen-space gap. Board, open-string lane, pattern fills
and fret lines share the same edge geometry. This prevents zoomed playback from
placing labels over the lower board edge when note radius shrinks in SVG units.
Pi visual acceptance: Hear Pattern in Auto/Focus/Full views, all fret sizes,
left-handed layout and capo; verify OPEN and fret labels stay below the board.
JavaScript syntax and whitespace checks passed; runtime visual testing is pending.

## Shared-pattern fret cells and open strings

All-positions mode now divides overlapping pattern regions into side-by-side
colour slices per string/fret cell (two memberships produce equal halves), rather
than keeping only the closest shape's colour. Actual note-position memberships
also receive segmented pattern-colour outlines, with pattern numbers available
by tapping the note or its accessible description. Note fills retain the user's
root/scale colour choices. A coloured region describes the shape's span; grey
notes inside a span still are not scale notes. The segmented note outline marks
actual membership, not merely overlapping rectangular spans.

Open-string/capo-relative-zero cells participate in the same fills and outlines
when they are members of a displayed shape. The open lane remains separate from
the nut, with its distinct markers. A non-scale open note or an open note outside
the selected shape is not falsely assigned a pattern colour. Single-position and
connected-position filters remain active. Recall hides membership graphics.

Source checks: JavaScript syntax and whitespace. Pi visual acceptance remains:
all positions vs selected/connected, shared notes, open strings, capo, left-handed
orientation, overlay toggle, custom colours and recall/hints.

## Dedicated 3NPS pathway

Learn now lists a three-notes-per-string path with an introduction, seven explicit
position exercises, an ascending/descending return and a shared-note shift step.
Recipes resolve position numbers in the current tuning/key and set the complete
shape's fret bounds. A dedicated core family prompts all three cells on each
string in string order without deduplicating equal pitches across strings.
Incomplete shapes and non-seven-note scales fail with actionable messages.
Fingering, picking and physical string choice remain guidance. The matching game
reuses Scale Runner's pitch-order grading. Added maintainer regressions cover
per-string counts, reversed routes and invalid configurations. Syntax/AST and
whitespace checks only on Windows; Pi execution remains pending.

## Inactive resource isolation

Pi-GTS worker lifetime follows visible subscribed viewers. The last viewer leaving,
closing or hiding its tab disables the dry-audio tap immediately and schedules
worker shutdown/save on the non-realtime control worker. A coalesced lifecycle
request cannot be dropped when the ordinary API queue is full. Multiple viewers
are respected; training stays alive while any viewer remains subscribed. Opening
the page resumes an enabled extension automatically. Disabled extensions are not
enabled by subscription. Helper startup/status queries no longer launch training.
Lifecycle install/enable operations may validate a worker briefly, then stop it
if there is no viewer. The helper can remain resident blocked on stdin; the
training process and its simulation/detection/housekeeping loops are stopped.

The extension sender blocks on a condition variable outside Pi-GTS. General UI
extension-status polling occurs only in Pi-GTS/extension management, not on other
Pi-MFX pages (initial/reconnect status snapshots are still obtained for the menu).
Hidden training tabs unsubscribe and restore clock ownership. No sample copies,
detector work or extra training buffers are added while training is inactive; cheap
atomic enable checks remain. Exact CPU and latency measurements require the Pi.

Acceptance: compare engine xruns/CPU with Pi-GTS never opened, active, left, hidden,
closed and reopened. Verify process termination, saved interrupted results,
startup/menu availability, disabled state, multiple browser viewers and
worker/lifecycle recovery under a full control queue. Source checks
are not hardware performance evidence.

## Visible playing targets

Guided note/root drills now show the playing target rather than suppressing its
marker. Targets use the configured target fill with contrasting text, a solid
ring with white backing, a directional marker, and a PLAY NOW string/fret cue.
Open targets retain their separate open-lane shape. Exact chord targets mark all
required positions together. Beginner filtering and selected-box cropping cannot
hide a requested target, including notes outside the displayed scale. Count-in
and demonstrations use GET READY / LISTEN wording. Recall and memory stages
retain their answer-hiding behavior; hints and memory previews share the same
viewport/target resolution as painting. The cue changes only when its text
changes, avoiding repeated live-region announcements on animation frames.
Harmony diagrams also distinguish the current note or whole strummed voicing,
including open strings, with bold contrast, markers and explicit locations.

Validation: JavaScript syntax and Python AST passed. Five in-memory DOM harness
scenarios passed for guided/out-of-scale/cropped targets, open strings, complete
chord targets, recall hiding and memory previews. This checks rendering state and
attributes, not browser pixel layout or guitar grading. Pi visual acceptance is
still required at full/focused neck sizes, custom colours, left-handed orientation,
capo and lesson quiz-to-playing transitions. Chord detection/grading is unchanged.

## Original chord finder and latest layout audit

The new experimental ABI 2 detector identifies chord-tone sets independently of
the target, rejects harmonic shadows and unresolved evidence, and retains
equivalent chord names. Harmony strummed practice and Chord Switch use this
stable evidence. Physical strings, full voicings and octave doublings remain
unverified. Recognition intentionally waits for a complete post-attack window;
this is not a low-latency or measured-accuracy claim.

The deployed older UI was inspected in Chrome at `http://pimfx.local:8080/`.
Start, Practice and Arcade navigation worked. Practice's always-expanded guided
pattern tools pushed the fretboard below the viewport. Those optional tools now
use a closed disclosure, opened explicitly by the Lab's step-by-step button.
Focus mode folds them with the other options. Help now describes target shapes
instead of assuming fixed colours. Harmony options target the actual workspace.
The deployed Pi has not yet been updated, so these source changes have not been
visually verified there.

Portable validation covers all supported chord qualities in all keys, rich
single-note harmonics, octave doublings, softer adjacent notes, ambiguous names,
clipping/silence/stale evidence, repeated frames, post-attack windows, and
independently synthesized waveform spectra. Native integration includes C, Cm,
G7 and Cmaj7 played against a deliberately different expected chord; it must run
on the Pi. No real-guitar accuracy percentage has been established.

After updating Pi-MFX, explicitly update Pi-GTS in Extensions so its Python code
and native library both use ABI 2. Reload the page. Check full/focused Practice,
open strings, custom palettes and target visibility, then test the live chord
finder and Harmony with clean major/minor/seventh chords, wrong qualities,
single notes, partial/muted chords and fast changes. Record false acceptances,
unclear readings and response times separately. Use only your own recordings
or synthetic signals as fixtures. Repeat on different guitars, pickups, gains,
tunings and interfaces before making general accuracy claims. Verify no detector
activity after leaving/hiding Pi-GTS, and compare Pi xruns/CPU with it disabled.

Latest Windows checks: 211 extension tests completed successfully, with 36
native/Pi tests skipped; all 15 owned web JavaScript files passed syntax checks,
changed Python files passed AST parsing, TypeScript passed without emitting a
build, and Git whitespace checks passed. No CMake/native compilation was run.
These results do not replace the pending deployed visual and guitar checks.

### Requested-chord practice versus free naming

Chord practice now compares stable resolved tones directly with the requested
chord, including unnamed imported tone sets. It does not require choosing one
name from equivalent alternatives. Harmony's run bar offers Practise chord
progressions, which prepares I–vi–IV–V in strum/wait mode. Training displays
LISTENING FOR TARGET, TARGET MATCHES or NOT MATCHED YET with missing/extra tones;
it does not show competing names. Repertoire wait-mode chords use the same
grading and feedback. The free Lab finder continues to report honest naming
ambiguity. Current spectral resolution and recognition delay are unchanged;
this is a target-verification/workflow improvement, not measured accuracy parity
with single-note detection. Native and real-guitar validation remain pending.

### Optional string and chord example setup

Settings & Setup now contains String & chord calibration, with a diagram,
plain-language target, four-attack progress, optional reference notes, explicit
capture/save/cancel and Use saved guitar examples switch. Open targets occupy
the OPEN area before the nut. Each target reserves its fourth attack for checking.
Raw audio is not stored. Saved examples remain unchanged until a successful save.
The note display adds a string/fret when internal evidence is sufficiently
separated, otherwise String uncertain; no unvalidated percentage is displayed.
This is an original timbre classifier, not physical-string proof.

The native library now requires ABI 3. Build/install the matching native library
and update Pi-GTS before testing. On the Pi, use the optional normal input setup
and tuning check first, then Settings & Setup → String & chord calibration.
Try strings, chords and combined runs; verify wrong notes, held notes without new
attacks, clipping, cancelled runs, input disconnects, hidden tabs, save failures,
player changes and tuning changes. Compare held-out results and repeated real
notes on alternate strings, including E4 at high E open and B fret 5. Test changed
pickup/tone settings and disable saved examples as a control. Confirm unknown
or overlapping timbres remain String uncertain. Recheck chord false acceptances
with a wrong third, missing seventh, single notes and partial/muted chords.

Windows checks: 226 extension tests passed with 36 native/Pi tests skipped;
TypeScript no-emit, owned JS syntax and Python AST checks passed. Native feature
normalization assertions were added for Pi execution. Native compilation, browser
pixel layout, physical guitar accuracy and CPU/latency measurements are pending.

### Continuous training, expanded coverage and string lanes

One Start now runs the guitar calibration route automatically. Between targets,
the service waits two seconds, then requires 200 ms of muted input and a fresh
attack. Pause/Resume preserves partial captures. Reference playback is available
while paused. Cancel/hidden-page/input-gap/save-failure safeguards remain.

Add more training is the default. Subsequent string runs rotate through other
frets across the playable neck; subsequent standard-tuning chord runs add E, Em,
A, Dm, sevenths and suspended shapes. Compatible prior examples are retained,
duplicates compacted and varied representatives kept with bounded model size.
Recent held-out examples remain separate from training and contribute to the
rejection threshold. Run counts and string/fret coverage appear in setup. Replace
examples starts fresh for a changed guitar/pickup and preserves the old model
until a successful save. Unlabelled gameplay input never trains its own guesses.

Practice and Harmony now offer Playing view: fretboard/diagram, string lanes, or
both. The same original renderer upgrades Repertoire's highway, Riff Highway and
Scale Runner. Chord Switch, Chord Builder, String Hopper, Harmony Bridge and
Arpeggio Weaver can switch game scene/lane styles. Numbers specify frets, O
marks open strings and brackets link notes played together. Wait targets remain
at the play line; timed targets use the engine's frame-derived quarter position.
Recall, quizzes and continuous technique exercises keep their existing visuals.
No third-party graphics, charts, code or audio were added.

Latest validation: 232 Python extension tests passed, with 36 native/Pi checks
skipped. The owned renderer harness passed target, chord, open marker, count-in,
recall hiding, handedness and nonmutation checks. TypeScript no-emit, owned JS
syntax, Python AST and whitespace checks passed. These are source/logic checks;
the new graphics and detection improvement remain unverified on the physical Pi.

### Named guitars and reported detection regressions

Settings & Setup now has saved guitar names and a selector, also available in
training navigation. Each player retains the last selected guitar. Existing
settings/examples migrate to Guitar 1. Switching isolates tuning/capo, detection
and timing settings, guided checks and the trained model; progress stays with the
player. A new guitar starts untrained. Failed saves preserve the old state, active
training blocks switching, and queued writes with an old guitar ID are rejected.
Backups validate nested setups. Renaming does not restart live detection.

Source findings behind the regression fixes:

- Every detected attack restarted the full-window chord wait, so repeated strums
  could prevent confirmation. Tracking now survives re-strums; exercise grading
  separately rejects windows from before target entry and its first fresh attack.
- A high monophonic confidence value vetoed otherwise verified chords, including
  periodic power chords. That veto is removed; independent multi-tone evidence
  and harmonic rejection still apply.
- Native chord windows were 460/680 ms; they are now 360/520 ms with a 100 ms
  exercise hold. Generated common open/seventh chords pass the shorter-window
  checks. This is not a measured physical response-time claim.
- Fingerprints ran even without a trained string model. ABI 4 makes them optional;
  plain note tracking uses the original pitch path without fingerprint analysis.
- Lab could replace pitch highlights with chord evidence or guessed string
  locations. Notes again show all compatible pitch positions; string information
  is separate. The chord display uses stable results with a brief display-only
  hold, and stale input clears its output. Free chord naming uses the base
  threshold rather than sensitivity learned for a particular exercise chord.

Pi acceptance: rebuild the matching ABI 4 native library and update Pi-GTS, then
reload. Rename Guitar 1, add another guitar, train it, switch back and forth and
restart the service. Verify tuning/gate/model isolation and last-used selection.
Compare single-note response with saved examples enabled and disabled, repeated
strums, slow chord changes, major/minor/seventh confusers, sustained notes and
input silence. Check analysisMs/callbackToAnalysisMs, discontinuities,
timbreEnabled and chordWindowMs in diagnostics. Native compilation, real-guitar
performance and deployed pixel layout remain pending.

Validation for this revision: 244 Python extension tests passed with 36 native/Pi
checks skipped; the lane-renderer harness, TypeScript no-emit, owned JavaScript
syntax, Python AST and Git whitespace checks passed. New checks cover guitar
isolation/migration/restart/failed saves, queued old-guitar writes, note-mode
startup, saved tuning range, optional timbre reconfiguration, repeated strums,
old chord windows and shorter-window generated chords. Native assertions
cover pitch operation with fingerprints disabled, but have not been compiled or
run on this Windows machine.

### Live Practice reading and fading-label retention

The played-note/string text was attached to the movable fretboard header and
disappeared in lane-only Practice. A standalone You played readout now sits below
the run bar in Practice, Harmony and Repertoire, with note/chord, string detail
and repeated-attack indicator. It remains visible in board, lane, combined and
focus views. Incoming pitch updates render directly, without waiting for chord
confirmation. Free Practice listens for notes and chords; note exercises keep
pitch feedback prioritized.

Accepted labels now have a presentation-only decay hold. Weakening partials do
not replace a known string/chord or turn a fading fundamental into its octave.
The original raw readings remain available to grading, and held display labels
cannot award hits. New attacks, clipping, input gaps, configuration changes and
sustained silence clear the hold. The readout says last confirmed when held;
there is no fabricated confidence percentage. No native ABI change was required.

Validation: 251 extension tests passed with 36 native/Pi tests skipped. Live
readout and lane-renderer Node harnesses passed, as did TypeScript no-emit, owned
JS syntax, Python AST and whitespace checks. Tests cover fading uncertainty,
changed tail harmonics, octave jumps, fresh-attack replacement, silence/clipping,
raw-evidence independence, held-label scoring rejection and free-mode analysis.
These do not establish measured physical latency or pixel layout on the Pi.

Pi check: update the installed Pi-GTS package and reload. In Practice, switch
between all Playing views and play isolated notes followed by long decays. Check
that You played remains visible and the correct string stays through the tail.
In Free mode and strummed chord practice, repeat with chords, then change notes/
chords with a fresh attack. Verify the new reading replaces the held one, silence
clears it, and held display output never advances a new exercise target.
