# Pi-GTS application extension

Pi-GTS is an optional application, not an LV2 effect. Training implementation,
assets, dependencies, and content belong here. Pi-MFX contains only the host
adapter, authenticated API integration, menu/launcher, and extension management.

## Install on the Pi

Update/rebuild Pi-MFX through its normal Pi workflow, then open **Settings →
Extensions → Install Pi-GTS**. Installation checks the bundled package, starts
its independent service, and adds Pi-GTS to the menu. It is not auto-installed
or auto-updated by a Pi-MFX rebuild. Disabled/uninstalled extensions have no menu
entry. A stopped enabled extension offers Start/Reconnect.

Pi-GTS 0.8.0 includes the Fretboard Lab and twelve core practice families, alongside
Phase 2's optional guided setup and detection tools. Explore scales, alternate
and custom tunings, capo and connected positions; watch/hear a demonstration;
then use wait, timed or free practice. Timed exercises reuse the Pi-MFX clock and
metronome. Profiles retain exercise settings, session history and lifetime stats.
Each area has its own page: Lab, Practice, Harmony & Technique, Arcade, Progress
and Settings & Setup. Rhythm & Groove, Repertoire/Imports, Ear Training,
Improvisation, Practice Coach and Backup & Data each have their own pages.
Progress has separate musical categories, Arcade records and subjective Review.
Start is the default landing page, with illustrated cards for every area.
Interactive Lessons adds 34 original modules with identify-and-play tasks,
original notation/TAB cards, held-note/release exercises and engine-clocked
performance charts. Practice and lesson-game records are separate. Exercise
options collapse and playing graphics occupy the foreground; Auto fretboard
view focuses during play. See [the curriculum and acceptance notes](../docs/PI_GTS_INTERACTIVE_CURRICULUM.md).
Learning Paths offers original first-steps, pentatonic, chord and timing lessons,
reviewed-step checklists, per-player favourites, last-exercise reopening and
history-based trouble-note drills. Progress → Review includes local A/B audio
comparison and an explicit handoff to the existing Pi-MFX Recorder. No recording
starts automatically. Settings & Setup holds the independent Pi-GTS theme and
accessibility preferences, including adjustable position-overlay intensity.
Each subpage offers a Start button and page selector. Returning to Start keeps
the shared session banner available; Arcade retains its existing exit rules.
See [the UI and source review](../docs/PI_GTS_UI_REVIEW.md) for fixes and the
remaining maintainer-run Pi checks. Apply both the Pi-MFX host update and an
explicit Pi-GTS package update to receive all of these fixes.
Harmony & Technique adds 29 studies across harmony, picking, fingerstyle and
articulation, with voicing diagrams, default individual-pitch verification,
optional estimated chord evidence and separately saved self-assessments.
The Arcade includes Note Hunt, Scale Runner, Interval Jump, Bend Pilot, Memory
Trail, Chord Switch, Chord Builder, String Hopper, Vibrato Wave, Harmony Bridge
and Arpeggio Weaver, plus Rhythm Defender, Ghost Beat, Accent Quest and Groove
Builder: 15 games with distinct scenes, difficulty, combos, medals and records.
Rhythm adds 17 timing families, engine-scheduled click/model/bass cues, current
drum/backing applications and its own progress category. Phase 6 requires rebuilding
the Pi-MFX engine as well as explicitly updating the extension package.
Game points and musical totals stay separate from practice; assisted/interrupted
runs cannot claim medals/bests, and simulated results are never saved.
Strummed-chord matching remains a pitch-class estimate, never full-string or
physical-voicing proof. MIDI and GP3–GP8 imports use private normalized copies and compatibility reports.
Passage methods, editable fingerings, tab/staff/highway, two repertoire games,
eight ear-training and six improvisation families, four listening games, local
coaching, reviews and backup/restore are implemented. Arcade now has 21 games.
The sole new third-party code is an unmodified, pinned alphaTab parser under
`pigts/third_party/alphatab/`, with MPL-2.0/MIT/BSD notices and source links.
All new study content and graphics are original, MIT-licensed Pi-GTS work.
Pi runtime acceptance,
including accuracy and latency, is still pending.
Pi-MFX's containing feature release is 0.8.0; fallback tag is v0.7.6.

Optional **Settings & Setup → String & chord calibration** collects original
per-player guitar fingerprints, with diagrams, reference notes and a held-out
check. Use the matching **ABI 4 native detector** and update the extension package
together. The UI shows the note and a string/fret when sufficiently separated;
otherwise it says String uncertain. These rejection thresholds are not a tested
99% confidence claim. Repeat after changing guitar, pickup, tone or input. Saved
examples can be disabled. Raw audio is not saved, and chord/string accuracy still
requires real-guitar Pi validation.

Calibration advances automatically after Start, with Pause/Resume. **Add more
training** covers different fret positions and chord shapes while retaining useful
examples from previous runs; repeat as often as desired. Models keep a bounded
set of distinct examples and separate recent check samples. Choose **Replace
examples** for a different guitar or changed pickup/tone setup.

Use **Settings & Setup → Saved guitar setups** to name each guitar and switch
between them. A quick Guitar dropdown also appears in training navigation. Each
guitar keeps its tuning, connection setup and training; the last selection loads
automatically for the player. Existing examples are retained as Guitar 1. Add a
new guitar to keep its examples separate; Replace examples retrains the selected
setup. This revision requires the matching ABI 4 native detector.

**Playing view → String lanes** is available in Practice and Harmony. Choose
lanes plus fretboard to see both. Repertoire's Note highway, Arcade's Scale Runner
and Riff Highway use the same original renderer. Supported harmony arcade games
also offer the lane style. Chord strums in repertoire remain wait-mode practice.

Practice, Harmony and Repertoire include a **You played** live note/chord readout
in every playing view. It keeps the last confirmed label through a fading tail
and clears on a new attack or sustained silence. This display hold cannot award
practice credit. Free Practice listens for both notes and chords. These changes
use the existing ABI 4 detector; update the installed Pi-GTS package and reload.

**Install/update from file** accepts `.pimfx-extension` JSON packages. Produce an
offline package after building only the independent detector on the Pi:

```sh
cmake -S extensions/pigts/native -B /tmp/pigts-native -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
cmake --build /tmp/pigts-native -j 2
python3 -I -B extensions/pack.py /tmp/pigts.pimfx-extension --native /tmp/pigts-native/libpigts_detector.so
```

Only trusted packages should be installed: a package contains executable Python
running under the Pi-MFX service account. Hash checks detect damaged content,
not publisher identity. See [protocol and recovery](PROTOCOL.md).

Disable preserves everything. Uninstall keeps player progress, settings, and
imported exercise packs by default. The explicit Delete Pi-GTS data checkbox
removes that application's data too. No presets, models, IRs, or other Pi-MFX
media are removed. Updates retain the previous compatible program for rollback.

## Optional guided setup

Choose **Start guided setup** on the Pi-GTS home screen. It is optional: **Not
now** dismisses the first-use suggestion for the selected player, and **Run setup
again** remains available later. Advanced settings are collapsed by default.

The walkthrough creates/selects a player, chooses a tuning (including sharing
Pi-MFX's tuner setting), measures two seconds of muted-string noise, checks four
seconds of normal playing, and verifies one open-string pitch. Plain-language
feedback explains weak/loud input and incorrect tuning without asking the player
to understand MIDI numbers, detector thresholds, or confidence controls.

An optional timing step briefly uses an 80 BPM Pi-MFX click. The previous click,
tempo, and stopped/running state are restored afterward; recorder/backing playback
must be stopped before starting this step. Timing adjustment is unchecked by
default because the estimate includes player timing bias. The note example plays
on the device showing the browser, rather than changing Pi-MFX's guitar signal.

Settings are temporary until **Save my guitar setup**. Cancel, player/source
changes, or input interruption restore the original detector settings. Completion
is saved per player; setup measurements do not award practice/game progress.

## Independent UI development

The UI preview needs no audio hardware, Pi-MFX build, or npm dependencies:

```sh
python3 -I -B extensions/dev.py
```

On Windows use `python` instead of `python3`. Open `http://127.0.0.1:8091`.
It binds only to loopback and uses simulated input. Without a native library,
it previews the interface/waveform and reports detection unavailable. To exercise
the real detector with synthetic audio on Linux, build it above and set
`PIGTS_NATIVE_LIBRARY=/tmp/pigts-native/libpigts_detector.so` before launching. Preview player data stays
under the OS temporary directory in `pigts-preview-data`, separate from your
installed players. Use `--data <directory>` or `--port <number>` if needed.
Ctrl+C stops the server. This is a development preview, not a second audio engine.

## Source boundaries

| Path | Owner/purpose |
| --- | --- |
| `extensions/host.py` | Package lifecycle, process supervision, recovery, asset access |
| `extensions/pigts/service.py` | Independent training service and persistence |
| `extensions/pigts/detector.py`, `checks.py`, `native/` | Detection, calibration, and guided input checks |
| `extensions/pigts/web/` | Independent UI and graphics |
| `extensions/pigts/content/` | Built-in curriculum packs |
| `extensions/pack.py` | Offline release packaging |
| `extensions/dev.py` | Standalone simulated host |
| `engine/src/extensions/` | Small native host/audio adapter |
| `ui/src/views/ExtensionView.tsx` | Host iframe, keyboard/catalog/navigation bridge |
| `ui/src/views/ExtensionsView.tsx` | Install/lifecycle controls |

Reuse existing audio/transport/media/tuner functionality through this boundary.
Do not copy the effects engine, own a second sound device, add training logic
to Engine.cpp, or put exercise/game dependencies in the Pi-MFX UI package.

See [roadmap](../docs/PI_GTS_ROADMAP.md), [Phase 1 acceptance](../docs/PI_GTS_PI_ACCEPTANCE.md),
and [Phase 2 acceptance](../docs/PI_GTS_PHASE2_ACCEPTANCE.md), plus
[Phase 3 acceptance](../docs/PI_GTS_PHASE3_ACCEPTANCE.md) and
[Phase 4 acceptance](../docs/PI_GTS_PHASE4_ACCEPTANCE.md).

See [page/module organization](UI_STRUCTURE.md) and
[Phase 5 acceptance](../docs/PI_GTS_PHASE5_ACCEPTANCE.md) for navigation,
harmonic/technique evidence and hardware validation.

[Phase 6 acceptance](../docs/PI_GTS_PHASE6_ACCEPTANCE.md) covers rhythm scoring,
engine cues/accompaniment, restoration and hard-disconnect limits.


Phase 7/8 source and Pi validation boundaries are detailed in
[Phase 7 acceptance](../docs/PI_GTS_PHASE7_ACCEPTANCE.md) and
[Phase 8 acceptance](../docs/PI_GTS_PHASE8_ACCEPTANCE.md). No Windows compilation
or project tests were run. Import/backup work is gated outside grading; the
monitoring path and native detector ABI are unchanged by these two phases.
