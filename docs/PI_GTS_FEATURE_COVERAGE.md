# Pi-GTS feature coverage

Source audit: 2026-12-01. This records implementation coverage, not Pi runtime
acceptance. Compared the original requested areas, eight delivery phases and
subsequent learning/UI requests with current service catalogs and frontend paths.

| Requested area | Implementation evidence | Scope |
| --- | --- | --- |
| Separate installable extension and Pi-MFX menu | `extensions/host.py`, `pigts/manifest.json`, `ui/src/views/ExtensionView.tsx` | Package lifecycle, isolated service/data and versioned host bridge |
| Input and optional setup walkthrough | `pigts/detector.py`, `pigts/setup.py`, `web/setup.js` | Pitch/onset/chroma, calibration and connection guidance |
| Notes, scales, intervals and fretboard training | `pigts/music.py`, `practice.py`, `web/lab.js` | 13 core families (including explicit string-by-string 3NPS), built-in/custom scales and tunings, capo, orientation and positions |
| Harmony and technique | `pigts/harmony.py`, `web/harmony.js` | 29 study families and 15 chord qualities; CAGED, triads, inversions, transitions, picking and pitch movement |
| Rhythm | `pigts/rhythm.py`, `web/rhythm.js`, host transport/cue bridge | 17 families including subdivisions, strumming, rests, accents, gaps and accompaniment |
| Arcade | `pigts/arcade.py`, `web/arcade.js` | 21 named games, separate game scores, difficulty and progress |
| Ear training and improvisation | `pigts/listening.py`, `web/listening.js` | 14 families: eight ear-training and six improvisation activities |
| Interactive lesson library | `pigts/studies.py`, `web/studies.js` | 34 original modules, five levels and four approaches; practice/game sessions |
| MIDI and Guitar Pro practice | `pigts/score_import.py`, `repertoire.py`, `web/import-worker.js`, `web/repertoire.js` | Track/tuning review, tab/staff/highway, loops, wait/timed modes, eight passage strategies and fingering edits |
| Guided pattern learning | `pigts/learning.py`, service learning commands, `web/learning.js` | Sections, whole route, recall, explicit shared-note crossings, Continue recommendations and saved player return points |
| Coaching and retention | `pigts/coach.py`, `learning.py`, `web/coaching.js` | Six style pathways, daily warm-up/skills/game, recent weak notes and spaced ear reviews |
| Progress and portability | Practice/game record functions, `pigts/backup.py`, coaching/learning APIs | Separate histories/totals, saved setups, favourites, reviews, JSON backup/restore and CSV |
| UI and appearance | `web/pages.js`, `training-layout.js`, `lab.js`, appearance settings | Start hub, separate pages, collapsible options, focus, beginner display, contrasting patterns, editable note colours, larger fret numbers and independent host themes |
| Listening and recording comparison | `web/guitar-voice.js`, `learning.js`, `harmony.js` | Original acoustic/clean previews, loops/speed/count-in, picked/strummed models and locally selected A/B recordings |

## Deliberate limits

- Standard mixed guitar input confirms pitch, not the physical string/fret,
  finger, picking direction or complete chord cleanliness. Keeping all matching
  pitch positions highlighted was explicitly accepted by the maintainer.
- Strummed chord verification is estimated pitch-class evidence, not guaranteed
  full polyphonic transcription or exact voicing recognition.
- Imports have compatibility limits and reports. Training tab/staff graphics are
  not a full engraving editor. Imported technique markings do not prove hand motion.
- Built-in plus custom tuning/scale support does not mean an infinite preset
  library of every named tuning or scale.
- A/B comparison uses user-selected recordings and existing Recorder integration;
  automatic recording capture or audio-quality ranking is not implemented.
- The standalone host is for exploration/simulation. Live grading needs the Pi
  detector; engine-clocked activities need the Pi-MFX host.
- Low-latency architecture is implemented; numeric latency and visual/audio
  quality targets remain unmeasured until Pi acceptance.

No missing major feature module was identified in this source coverage pass.
No additional feature phase is required for the agreed scope. These observations
must not be treated as proof that every runtime path is correct. Maintainer Pi
acceptance documents remain the separate functional/performance test checklist.

Dedicated 3NPS path: Learn → 3NPS · three notes per string. Covers seven major-scale
positions, three-note-per-string routes, descending returns, picking guidance and
shared-note shifts. Practice also exposes the 3NPS family for seven-note scales.
