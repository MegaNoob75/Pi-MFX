# Recorder pre-commit audit — 2026-11-29

This records a focused source and UI review, not certification that every
recorder function or hardware configuration works. No commit or deployment was
made. C++ compilation and engine execution remain for the Pi, following the
repository instructions.

## Fixes in this audit

- Cancel captured playhead drags and pending seek previews when the project or
  edit revision changes. A drag started in one project must not seek another.
- Recreate the selection interaction on project/revision changes and clear its
  active gesture on removal, so stale endpoints cannot commit into another edit.
- Ignore a child grip losing implicit touch capture when the ruler takes over
  the same gesture; continue dragging the white playhead.
- Ignore a failed loop request's range restoration if the user has since opened
  a different project.
- Stage automation gesture changes until the merged envelope passes the point
  limits. Rejection now preserves the previous accepted pass state.
- Preserve the original Hold curve when returning from Touch instead of
  introducing a linear ramp toward the next authored point.

## Automated checks on Windows

- Production UI build (`npm.cmd run build`): passed. Vite still reports its
  existing large JavaScript bundle warning. An output-directory permission error
  on one run was resolved by rerunning the build with approved access.
- Recorder gesture tests: seven passed. They run the actual component handlers
  with controlled hook lifetimes, timers and geometry; they do not simulate a
  complete browser or physical touchscreen.
- Covered: cross-track ghost/drop, preserved timing on a vertical drop, mouse
  edge-scroll activation, stale/rejected drops, touch swipe versus held drag,
  high-zoom ruler positioning, project changes during seek, touch capture
  transfer, smooth selection movement, grab offset and snap on release.
- Full UI suite: 36 passed, two failed. Failures are in unchanged files:
  `themeEngine.test.cjs` (legacy appearance/retired-shape migration) and
  `virtualControls.test.cjs` (momentary/latching graphic source assertion).
  The failing tests and relevant theme/performance-control modules match HEAD.
- Added engine regression cases for rejected full-budget automation gestures
  and Touch returning to a Hold envelope. These were not compiled or run here.
- `git diff --check`: passed.

### Follow-up: the two existing UI failures

Both failures have been addressed. Theme validation incorrectly required the
optional palette metadata; imports now accept either or both fields being absent
while still rejecting missing required fields and unknown fields. Added coverage
for these combinations and preservation of the imported input.

The virtual-control assertions predated the deliberate theme-driven switch
graphics change in commit `a18a4b3`. They now check theme selection, hidden default
graphics and exposed control state instead of requiring graphics by control type.
The follow-up full UI suite passed all 39 tests with zero failures.

## Live browser checks against the currently deployed Pi version

- Projects opened without automatically displaying the on-screen keyboard.
- Save As created a disposable project copy with its arrangement and media.
- Dragging a clip from the first track to the second preserved its time and
  created a correctly named Move history entry. Undo restored the arrangement.
- White and orange arrow grips dragged successfully; orange selection End
  snapped to the selected beat and updated the loop history description.
- Reopened the original `New Recording` project afterward. Its arrangement and
  original loop range were retained. The disposable project remains named
  `New Recording CopyRecorder Audit 2026-11-29` for inspection.

These browser checks exercise the deployed version, not the newly built local
bundle or the source fixes above.

## Required Pi validation before release acceptance

Use [RECORDER_PI_ACCEPTANCE.md](RECORDER_PI_ACCEPTANCE.md), especially the engine
regression suite, physical touch/MIDI/footswitch interaction, simultaneous control
surfaces, long capture/overdubs, alignment and latency, recovery/full storage,
optional decoder/stretch/loudness paths, exports and audio listening checks.
No supported track count, seamless-loop guarantee or complete roadmap acceptance
has been established by this audit.
