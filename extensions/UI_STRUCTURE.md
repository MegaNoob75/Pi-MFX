# Pi-GTS page and module organization

Pi-GTS is one authenticated extension connection with dedicated page views, not
a long scrolling dashboard. `pages.js` owns navigation, hash history, page focus,
per-page scroll, a shared active-session banner and progress categories. Each
area is hidden when inactive. Controllers remain mounted so navigating does not
recreate detectors or silently lose a practice session. Hidden renderers skip
canvas/fretboard work. Leaving Arcade ends its run; practice can continue with
Return to session / Finish session available globally. Active guided setup stays
on Settings until completed/cancelled.

Opening Pi-GTS without a route shows Start (`#home`). Its fourteen illustrated
cards lead to the dedicated training, game, review and system pages. Subpages
have a Start button and compact page selector. Legacy controller tab IDs remain
hidden for compatibility; they are not a second visible navigation bar.

Start also offers a beginner explanation and a C-major-pentatonic entry point.
The shared fretboard now has All positions / numbered positions, Full neck /
Focus / Follow target views, translucent position bands and a separate OPEN
lane before the nut. `music.py` derives two-note-per-string pentatonic and
three-note-per-string seven-note positions from the current tuning. Numbering
starts with the lowest-string scale degree; these are not named CAGED shapes
or a fingering guarantee. Selecting a position constrains scale/sequence/recall
targets; other exercise families retain their own rules. Full neck shows context
outside the practice range; the selected shape is emphasized. Recall hides bands.

Settings includes an independent training theme. The parent exposes validated
built-in and saved custom Pi-MFX palettes read-only; the extension applies the
palette to its own chrome and saves the choice in its own `appearance.json`.
It never invokes the Pi-MFX theme setter. Original colours remain available.
Musical markers and game artwork preserve their teaching meanings. Reopen
Pi-GTS after changing the custom-theme catalog in Pi-MFX. The appearance choice
is a device preference, separate from player backups.

| Route | Owner | Content |
| --- | --- | --- |
| `#home` | `pages.js`, `pages.css` | Start cards, current player, setup link and save/connection notices |
| `#learn` | `learning.js`, `learning.py` | Guided paths, reviewed steps, favourites, last exercise, trouble-note practice and glossary |
| `#lessons` | `studies.js`, `studies.py` | Original interactive curriculum, levels, approaches, practice/game settings |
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

`learning.js` supplies short explanations beside theory controls and the local
A/B player in Progress → Review. Progress-category changes emit `pigts:progress`
so hidden audio stops. The recorder button only navigates to the existing recorder
after a host-side training/clock guard; no recording or project change is issued.
Appearance, motion, density and overlay preferences are device-wide extension
settings; favourites and reviewed learning steps belong to individual players.

`training-layout.js` runs last, wrapping existing controls in disclosures and
moving start/finish controls and stages to the foreground. Controllers and IDs
stay mounted. The shared fretboard supports Auto (full idle/focused playing),
Full neck, Focus and Follow. Focus-on-start is an independent device setting;
Escape or the visible Exit focus control restores chrome. Native disclosure
changes emit `pigts:layout` so fretboard geometry is recalculated.

### Guitar previews and fretboard appearance

Appearance independently stores the Pi-GTS note palette, fret-number size and
guitar preview instrument/volume/sustain. Browser previews share the original
MIDI-note-driven `web/guitar-voice.js` synthesizer (acoustic, clean electric or
reference tone); no downloaded sample bank is used. Pattern fills partition
overlaps and use brighter contrasting colours. Note lettering automatically
chooses black or white. Large fret numbers reserve footer space and are capped
to available column width. Live effects and engine-clocked cues are unchanged.
