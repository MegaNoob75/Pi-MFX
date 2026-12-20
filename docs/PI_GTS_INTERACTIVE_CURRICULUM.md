# Pi-GTS original interactive curriculum

This adds 34 interactive modules from the proposed 35-topic backlog. The
explanation-only holding-the-guitar/pick topic is omitted. Clean-note technique
remains because it has measurable pitch-hold and release tasks. All module text,
questions, diagrams and generated note studies are original repository content;
no third-party lesson text, songs, videos or diagrams are bundled.

## How the lessons work

Open **Start → Interactive lessons**, choose a level/module, an approach and
Practice or Game. Start opens the shared playing screen. Lesson settings use
Lab tuning, capo and root; each study supplies the scale/chord formula it needs.
Prerequisites are recommendations, not locked progression.

- **Guided:** explanation, identify-and-play tasks or an original timed chart.
- **Listen:** browser-device models for note/knowledge tasks; engine-scheduled
  listen/reply bars for clocked work. Pitched study models use the shared cue
  engine. Clocked model-assisted runs are marked assisted.
- **Theory:** identify original questions/diagrams, then play their pitches.
- **Challenge:** less displayed guidance, with the same service-side scoring.
- **Practice:** playing accuracy, quiet cells and knowledge results.
- **Game:** the same verified tasks with playing points and note streaks.
  Incorrect choices are tracked separately; repeat submissions of the same
  wrong option count once per question. There is no online ranking or medal claim.

Answer-and-play modules require guitar input after the answer; clicking choices
alone cannot complete them. Timed charts advance continuously and report missed
cells. They use the existing Pi-MFX audio-frame clock.
Questions and diagram tasks wait at the player's pace. Silent input does not
complete note targets, and clipped input cannot satisfy quiet targets.

## Modules

| Level | Module | Interactive work |
| --- | --- | --- |
| 1 | Clean notes and deliberate release (`cleanNotes`) | Hold a clear pitch, then silence the strings. Finger pressure is self-checked. |
| 1 | String and open-note navigation (`strings`) | Read a string/open-note cue, identify its pitch and play it. Physical string choice is guided. |
| 1 | Read a diagram, then play it (`diagrams`) | Decode original TAB and fret-position cards into sounding notes. |
| 1 | The musical alphabet (`alphabet`) | Name the next pitch, including sharps/flats, then play it. |
| 1 | Count, then play the beat (`counting`) | Count the model and place clear guitar attacks on the clock. |
| 1 | Prepare a chord change (`changes`) | Identify a shared tone and play an original chord-tone transition. |
| 2 | Your first complete study (`firstPiece`) | Perform an original beginning, middle and ending on the engine clock. |
| 2 | Keep the pulse through changes (`strumChanges`) | Follow changing chord cues without stopping the strumming pulse; timing is measured. |
| 2 | Sound and silence (`muting`) | Separate intentional notes from silent gaps; physical muting method is guided. |
| 2 | Capo and sounding pitch (`capo`) | Calculate a sounding pitch and play it in the selected tuning/capo. |
| 2 | Major and minor home notes (`majorMinor`) | Compare parallel and relative keys, identify the relationship and play its tones. |
| 2 | Read notes, ties and rests (`rhythmRead`) | Read a rhythmic chart and perform its attacks and quiet cells. |
| 2 | Listen and match a reference (`tuningEar`) | Hear an original reference and settle your guitar pitch inside the target band. |
| 3 | Build the chords in a key (`diatonic`) | Identify chord quality from scale degrees, then arpeggiate the chord. |
| 3 | Numbers to chords in another key (`transpose`) | Translate Roman/Nashville-style scale-degree numbers into pitches and play them. |
| 3 | Follow a twelve-bar blues (`bluesForm`) | Choose the chord at a bar in the form, then play an original response/turnaround. |
| 3 | One melody, different positions (`melodyPositions`) | Play the same original phrase at different suggested fret positions. |
| 3 | Add and resolve chord colour (`embellish`) | Identify suspended/added tones and play their resolution. |
| 3 | Chords with melodic answers (`fills`) | Play an original chord-tone figure followed by a short melodic fill. |
| 3 | Hear and reconstruct a bass line (`earBass`) | Listen to an original line, identify its movement and play it back. |
| 4 | Hear a mode's characteristic note (`modes`) | Identify and play the note that distinguishes two modal colours. |
| 4 | Major/minor pentatonic colour (`pentBlend`) | Distinguish the thirds and apply an original major/minor answer phrase. |
| 4 | Approach a chord tone (`targetNotes`) | Identify the landing note and approach it chromatically in an original line. |
| 4 | Home, movement and resolution (`function`) | Identify harmonic function and play a cadence's chord tones. |
| 4 | Three beats or two groups of three? (`meter`) | Count and perform a compound-meter chart; compare with the theory variant. |
| 4 | Move a phrase off the beat (`displacement`) | Perform syncopated attack cells without moving the underlying pulse. |
| 4 | Build an eight-bar answer (`compose`) | Choose phrase endings and perform your original generated melody; musical taste is self-reviewed. |
| 5 | Secondary dominants and borrowed colour (`secondary`) | Identify the temporary destination and play a resolving progression fragment. |
| 5 | Open up a seventh chord (`dropVoicings`) | Identify a drop-2/drop-3 operation and play the resulting tones separately. |
| 5 | Bass and melody independence (`bassMelody`) | Practise the two voices separately and interleaved; review simultaneous playing by recording. |
| 5 | Tension with a destination (`tensions`) | Choose a resolving tension and play the approach and landing. |
| 5 | Make space for another part (`comping`) | Listen to the model bar, then answer in its gaps on the engine clock. |
| 5 | Read through position changes (`reading`) | Decode pitches, accidentals and octave/position cues in original notation cards. |
| 5 | Keep going and finish together (`performance`) | Perform a continuous original chart; missed cells pass so you can recover on the next beat. |

## Evidence and limits

Clean-note/muting modules measure sustained pitch and gated silence, not hand
pressure or muting technique. Tuning-reference practice uses an 8-cent target
band; it does not verify tuning-peg use. Virtual-capo questions are transposition
problems played on the currently configured guitar, not instructions to move a
physical capo mid-session. Reading covers TAB, pitch/position cues, accidentals,
a G-major key signature and cancellation; rhythm knowledge includes ties/rests.
Clocked rhythm work grades attacks/rests/envelope estimates as stated on screen.

Chord movement, drop voicings and harmony lessons practise chord tones separately.
Bass/melody work grades component/interleaved notes; simultaneous independence,
physical finger choices, musical expression and comping quality use recording
review rather than fabricated automatic grades. Narrow tunings/ranges can reject
voicings or repeated-position work with a useful message. No new polyphonic
string detector is claimed.

## Integration and records

`studies.py` contains deterministic generators, bounded settings, original
questions and state machines built on existing practice/rhythm classes.
`web/studies.js` owns the lesson library, answer UI, notation/TAB cards and timed
chart. Package capability `interactive-studies-v1` requires these plus the layout
module. Both the host and extension package must be updated.

Practice uses `studiesSessions` / `studiesTotals`; games use `studyGameSessions`
/ `studyGameTotals`. Histories retain 300 entries per mode with lifetime totals.
Simulation is excluded. Progress → Lessons & study games shows both, and the
existing CSV, review, favourites, last-exercise and backup flows include lessons.
Native detector configuration and clock ownership follow the existing lifecycle.

## Playing-screen layout

`training-layout.js` moves the existing mounted controls rather than duplicating
controllers. Exercise options and display tools are native disclosures. Start /
Finish and feedback remain outside them; options close when a session starts.
Practice, Lab, Harmony, Rhythm, Arcade, Repertoire and Ear/Improv foreground their
playing graphics. The Lab's tuning/key/range controls also collapse.

The fretboard uses available width and viewport-dependent string spacing. Auto
view shows the full neck while idle and focuses the target/selected position
while playing; Full neck, Focus and Follow remain selectable. Label sizes adjust
to the available geometry. Focus view hides secondary chrome and can be exited
with its button or Escape. **Settings → Focus on training when a session starts**
controls automatic focus; it defaults on. Focus ends when the run finishes.

## Validation boundary

Windows validation is source-only: Python AST, JavaScript syntax, JSON, literal
UI references, entry assets, package/bridge allowlists and whitespace. No CMake,
project tests or browser runtime was run here. `extensions/tests/test_studies.py`
and the added service regressions are intended for maintainer execution on Pi.

On the Pi, run the existing extension rule suite and phase acceptance checks.
Also check every module/approach with standard tuning, representative other keys
and supported alternate tunings; both practice/game histories; choice gates,
hold/release, uncertain input, model playback, clock restoration and interruption.
Verify that unsupported ranges fail clearly instead of starting another exercise.

At the intended screen sizes (especially 800×480/800×600), verify the playing
area is immediately visible, disclosures open/close without losing settings,
Auto/Full/Focus views work, note labels remain readable, and Start/Finish/Exit
focus are reachable by touch and physical navigation. Check light/dark/custom
themes, accessibility settings, reconnect and Back/Forward. Visual fit and actual
latency remain hardware/runtime acceptance, not source-check results.

The latest source pass covered 32 Python ASTs, two JSON files and 17 JavaScript/
CommonJS syntax checks. `git diff --check` passed. These are not executed
regression results.

## Fretboard appearance and guitar previews

Patterns use a brighter contrasting palette and partition overlapping fills to
avoid muddy blends. Settings → Appearance provides root, scale, background,
target and detected-note colours, automatic black/white note lettering, a reset
button and larger fret numbers (14–28, capped to fit narrow full-neck columns).
The fretboard footer reserves room for the larger labels.

Guitar preview sound offers Acoustic, Clean electric and Reference tone voices,
volume (including mute) and sustain controls. Fretboard clicks, pattern playback,
browser study/harmony examples and reference-note previews share the setting.
These are original synthesized plucked-string voices driven by MIDI note
numbers; no sampled instruments, SoundFonts or external MIDI device are required.
Playback uses the browser device. Live guitar effects and engine-clocked exercise
cues retain their existing audio paths.

The synthesis uses a fractional-delay plucked-string model; conceptual background:
[Stanford Karplus–Strong overview](https://theory.stanford.edu/~blynn/sound/karplusstrong.html).
The implementation is original and includes bounded voices and cached buffers.

Additional Pi acceptance: compare adjacent patterns in full/focus and left/right
views; verify light/dark and colour-blind palettes, colour-picker previews,
persistence and reset. Check large fret labels with capo and full-neck views.
Audition all three voices from clicks, patterns, harmony and reference controls;
check pitch, sustain, mute, rapid repeated clicks, Stop/page exit and actual latency.
Run `node extensions/tests/test_guitar_voice.cjs` for the offline waveform checks
and the extension Python regression suite on Pi. Neither was executed on Windows.

## Guided practice and daily workflow

Fretboard Lab now opens a guided pattern player on Practice. Watch/play four-note
sections, practise the complete route, recall it with hints removed, then cross
connected positions. These use ordinary Pi-side pitch grading and saved practice
results, with distinct lesson identifiers. Section selection, slower model
playback, optional loops, a visual four-beat count-in and picking suggestions are
available. Existing note/finger/degree label choices remain separate. Finger and
picking choices are suggestions; only pitch is verified.

Weak-note suggestions prefer the last five practice runs once a note has three
recent graded attempts; otherwise they use lifetime results. This allows an
improved note to leave the trouble list. Existing local ear-review scheduling
continues separately. The guided panel links directly to weak-note drills and
the local A/B recording player. Harmony examples offer picked or gently staggered
strummed previews. No recording starts automatically.

Daily workouts now include a slow warm-up and a short Note Hunt game around the
three ranked skill tasks. Minutes sum to the selected budget. Opening a task shows
a return-to-workout banner and elapsed time once a live run starts. Users finish
runs themselves; timers do not grade or interrupt playing. The input status near
the target distinguishes stale input, clipping, input below gate, uncertain pitch
and valid detected pitch. Existing grading excludes uncertain timed targets;
physical string, pick direction and muting are not inferred from pitch alone.

Pi acceptance additions: step through all guided sections, stop/retry, recall and
connect, reset/change player and reconnect; confirm saved result titles and
ordinary practice behaviour. Check loop/speed/count-in and Stop/page-exit cleanup,
reading at 800×480, strum/picked previews, recent-note recovery, and all daily
workout budgets/pathways. The added guided-plan regression is authored for Pi.
Windows checks remain source-only; no native build or runtime tests were run.

## Completion polish

Guided learning now has a prominent Continue action with a suggested next step.
A clean, unassisted, non-simulated run recommends advancement; otherwise it
recommends repetition. Manual stage selection remains available. Per-player
return points store section and stage for up to 12 musical setups. They record
navigation, not mastery. Graded guided metadata is retained in ordinary practice
history, with completed/accurate counts drawn from bounded recent history.
Summaries compare the previous attempt at the same stage/section and recommend
one next action. Recall hides the target in the guided prompt as well as on the
fretboard. Playing results continue through the existing save/retry mechanism.

Connected practice explicitly plays shared landmark → neighbouring pattern note
→ return. It honours selected strings and fret bounds. The four-beat demonstration
count-in has optional original click audio; preview mute, Stop, page exit and
visibility cleanup apply. It is a browser listening aid, not a timing-grading
clock. Beginner display selects larger labels and hides non-scale notes; Settings
can restore Guided or Compact display density.

Added maintainer tests cover return-point validation, chunk boundaries and
connected landmarks. Pi acceptance must additionally verify restart/resume,
multiple players, save failure, retry vs advancement, recall without leaked
hints, alternate tunings, count-in cancellation/mute and small-screen fit. No
Windows native build, project test execution or hardware validation was performed.
This completes the planned feature implementation; Pi acceptance remains pending.
