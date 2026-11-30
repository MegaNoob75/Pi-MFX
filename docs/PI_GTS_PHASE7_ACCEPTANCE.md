# Pi-GTS Phase 7 — repertoire acceptance

Source implementation: extension 0.7.0, Pi-MFX 0.8.0, fallback tag v0.7.6.
No compilation, test execution, browser execution or Pi validation was performed
on Windows. These checks belong on the Pi 5. No commit, push or tag was made.

## Installation and licensing

Update the engine for the extension asset CSP worker permission, then explicitly
rebuild/update the Pi-GTS package through the existing extension workflow.
Verify the package contains score_import.py, repertoire.py, repertoire.js/css,
import-worker.js, alphaTab.min.js and both alphaTab license/notice files.
Disable/uninstall/reinstall/rollback must retain private repertoire and player
progress unless the existing explicit Delete Data option is selected.

Only original Pi-GTS graphics and the original MIT-licensed First Light study are added.
The separately bundled, unmodified alphaTab 1.8.4 parser is MPL-2.0, with its
license, integrated MIT/BSD notices and corresponding-source links exposed in
Repertoire. No fonts, SoundFonts, commercial songs, lessons or game assets ship.
Validate these links/files in the installed offline package. Imported files are
private local practice copies; users must have permission for their own imports.

## Import matrix

Use original or permissively licensed fixtures for MIDI format 0 and 1 and
GP3/4/5/GPX/GP7/GP8. Check multiple tracks/staves, percussion exclusion,
simultaneous notes, rolled notes, ties, pickup measures, repeats/endings/directions,
capo, alternate tuning, tempo/meter changes and transposing instruments.
Compare expanded playback bars and sounding pitches to the source application.
Review every compatibility report. Effects and physical technique are not graded;
dead notes are omitted, harmonics use sounding pitches. Tab/staff/highway are
training displays rather than full engraving. Imported chord arpeggios explicitly
change the original attack arrangement.

MIDI sustain, velocity-zero note-off, running status and dangling notes need
fixtures. Format 2 and SMPTE timing must fail with actionable messages. Corrupt,
oversized, encrypted, ZIP64, malformed structure and decompression-bomb inputs must
fail without losing existing copies. GP parsing has a disposable worker and a
15-second timeout and 8 MiB decompression bound; imports are chunked below the existing service line limit.
Cancel, change player, disconnect/retry a chunk, repeat Finish and reload the app.
No partial file should appear as a playable library entry.

Limits: 4 MiB input/normalized copy, 32 staves, 20,000 pitches, 12,000 events,
2048 expanded bars and 64 private copies. Practice runs: 512 targets / 256 quarter
units; click runs 64 quarters; pitch guides 64 cues per voice. Errors request a
shorter passage or fewer loops; they must not start a partial session. The pitch
guide uses the unchanged engine's bounded two sine voices, reduces dense
polyphony and omits instrument effects. Wait mode has no accompaniment schedule.

## Practice, games and persistence

Review/confirm tuning and capo before Start, including after switching track or
piece. MIDI falls back to Lab tuning. Suggestions must have the correct sounding
pitch; edits must reject a wrong pitch and persist per player/tuning/transpose.
Exercise small sections, overlap, backward chaining, progressive assembly,
rhythm-first, memorization with assisted hints, continuous and +2/+5 transfer.
Try loop counts, source tempo maps/speed, fixed BPM, count-in, melody/arpeggio and
wait-mode estimated chord evidence. Timed notes closer than 100 ms must request
slower practice. Timed scoring requires exact octave pitches. Imported sustains/techniques are
guidance; they are not note-length or hand-technique proof. Rhythm-first uses
timed attack-only scoring. Chord estimates
never claim proof of exact strings/voicing.

Verify tab string ordering, treble pitch spelling/ledger lines, highway timing,
touch controls, reduced motion and hardware navigation. Refresh must preserve
player settings. Memory mode must hide note answers until an assisted hint.
Riff Highway and Passage Challenge use the selected Repertoire passage and keep
arcade points/medals separately from repertoire practice. Progress retains 300
recent practice sessions, 256 passage comparison buckets, lifetime totals and
per-bar counts. Simulation never saves real progress.

Stop, close/hide the page, change player, stop/seek transport, unplug audio and
interrupt the bridge. Finite guides, leases and clock restoration must behave as
in Phase 6. Measure input-to-feedback and render latency under large-library and
active-guide load; no extra monitoring buffer or audio callback importer exists.
