# Pi-GTS page and module organization

Pi-GTS is one authenticated extension connection with dedicated page views, not
a long scrolling dashboard. `pages.js` owns navigation, hash history, page focus,
per-page scroll, a shared active-session banner and progress categories. Each
area is hidden when inactive. Controllers remain mounted so navigating does not
recreate detectors or silently lose a practice session. Hidden renderers skip
canvas/fretboard work. Leaving Arcade ends its run; practice can continue with
Return to session / Finish session available globally. Active guided setup stays
on Settings until completed/cancelled.

| Route | Owner | Content |
| --- | --- | --- |
| `#lab` | `lab.js`, `music.py` | Shared tuning/key/scale/range, exploration, custom patterns |
| `#practice` | `lab.js`, `practice.py` | Core note practice, options, live feedback and fretboard |
| `#harmony` | `harmony.js`, `harmony.py` | Harmony, picking, fingerstyle and articulation pathways |
| `#arcade` | `arcade.js`, `arcade.py` | Core, harmony/technique, rhythm, repertoire and listening game categories, optional fretboard helper |
| `#progress` | page shell + each training module | Practice / Harmony / Rhythm / Repertoire / Ear & Improv / Arcade / Review categories, one visible |
| `#settings` | `app.js`, `setup.js`, `setup.py` | Players, guided setup, connection, advanced checks, diagnostics and JSON content packs |
| `#rhythm` | `rhythm.js`, `rhythm.py` | Rhythm/groove, strumming, subdivisions, gap clicks and accompaniment |
| `#repertoire` | `repertoire.js`, `repertoire.py`, `score_import.py` | MIDI/GP import, repertoire, track selection, notation/tab and passage practice |
| `#listening` | `listening.js`, `listening.py` | Ear training and guitar call-and-response |
| `#improvisation` | shared listening controller, separate page | Chord/scale-tone, motif and space constraints |
| `#coach` | `coaching.js`, `coach.py` | Local style workouts, spaced review and recorder review workflow |
| `#data` | `coaching.js`, `backup.py` | Private JSON backup/restore and progress CSV |

The ear/improvisation workspace has one controller mounted on the selected one
of its two pages; it retains the single shared session. No upcoming placeholders
remain. Routing occurs inside the Pi-MFX extension frame. The
parent still owns authentication, physical navigation and host transport access.

## Adding future work

- Implement each phase's UI and music rules in extension-owned modules. Mount
  the UI using `pigtsPages.page(route).replaceChildren(...)`; replace that route's
  upcoming card, not the whole application. Add assets to package capability
  validation and the explicit standalone-preview allowlist.
- Use `pigtsPages.go(route)` for navigation. Listen to `pigts:page` to stop preview
  audio, suspend rendering, refresh visible records and apply session exit rules.
- Use the shared Lab config for musical context instead of copying tuning forms
  into every page. Provide an Edit training pattern link and a readable context
  summary. A one-off repertoire tuning override belongs with that imported piece.
- Put records into `registerProgress(id, node, label)` and navigate with
  `showProgress(id)`. Keep musical results, game points and self-assessment distinct.
- Add explicit service command prefixes with matching host/UI allowlists. Reuse
  the active-session guard, audio-frame clock, detector restoration, simulation
  exclusion, idempotent persistence and interruption handling. Expensive previews
  must not run while another session is scoring input.
- Keep engine work limited to stable host capabilities. No curriculum, game rules,
  page layouts or import parsers belong in Pi-MFX engine/menu code. Future rhythm
  audio must use engine scheduling rather than browser animation timing.

`pigtsSetupBridge` is the service/host bridge. `pigtsLabBridge` shares temporary
clock ownership and preparation. `pigtsRhythmBridge` owns leased engine cues and
selected accompaniment for both rhythm practice and rhythm games. `pigts:state` carries control snapshots;
`pigts:practice` carries compact frame-ordered live session state. New modules must
ignore another player's/session's state and stale frame/revision updates.

UI changes here were checked statically on Windows. Actual touch navigation,
joint browser/frame Back/Forward behavior, session recovery and graphics remain
part of Pi acceptance; no runtime or latency guarantee follows from this layout.
