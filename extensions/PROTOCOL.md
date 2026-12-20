# Pi-MFX application extension interface, versions 1–2

Pi-GTS owns its application. Pi-MFX owns the audio device, effects, final output,
transport, metronome, backing tracks, drums, and recorder. The host adapter never
loads extension code into the engine. Python 3's standard library is the only
additional runtime requirement and is already installed by Pi-MFX setup.

## Control and lifecycle

The C++ adapter launches `host.py` using `posix_spawn`, with stdin/stdout JSON
lines. No shell or privileged helper is involved. Requests are serialized on the
API work thread, not the socket or audio threads. A request has `action` and
`payload`; a reply has `ok`, `result`, optional `error`, and `audioSocket`.
The adapter bounds messages to 12 MiB. Its deadlines are 120 seconds for package
changes, 30 seconds for worker lifecycle changes, 25 seconds for repertoire and
backup service commands, and 12 seconds otherwise. The host bounds service
requests to 1 MiB, with deadlines of eight seconds for hello, 20 seconds for
repertoire, 15 seconds for backup and two seconds otherwise. stderr goes to the
journal. These control deadlines do not change audio buffers or cue timing.

The browser serializes service requests through a bounded queue of 64 waiting
requests; timeouts begin on dispatch. The interactive host keyboard bypasses
that queue. Player-scoped commands can include `expectedProfile`; the service
rejects the request if the active player changed while it was waiting. Full
state responses include a monotonically increasing `snapshotSequence` scoped
to `bootId`, allowing the client to reject stale snapshots. Live audio/session
datagrams retain their independent sequence and omit large import reports.

On EOF or SIGTERM the service interrupts its session and saves completed work
before closing the detector. The helper allows three seconds for graceful exit;
storage failures are reported in the journal, rather than silently claiming a save.

Authenticated endpoints: POST `/api/extensions/<action>` with actions `status`,
`install-bundled`, `install`, `enable`, `disable`, `start`, `stop`, `rollback`,
`uninstall`, and `service`. GET `status` is also supported. The service payload
has `command` and `payload`. Uninstall requires `confirm: "pigts"`; `deleteData`
defaults to false. Stop preserves enabled state; disable persists a disabled
state. Enabled installations start when the host is next launched. A crashed
service stays stopped until explicitly restarted, avoiding crash loops.

The extension host is restricted to `pigts`, host APIs 1–2, data schema 1.
Pi-GTS 0.2.0 requires host API 2. Older Phase 1 packages remain supported for rollback. A service must answer `hello` with matching `id`, `hostApi`, and
`dataSchema`. Future host versions can add capabilities without exposing Engine
internals. This release does not support data migrations to a new schema.

## Dry audio

The callback copies gain-adjusted, pre-effects mono guitar audio into a fixed
SPSC queue. It never allocates, takes a mutex, uses a socket, or waits. A separate
worker drains the queue every ~1 ms and sends nonblocking Unix datagrams to the
service's private temporary socket. Analysis overflow drops blocks and increments
counters; it never changes guitar output. No extra monitoring buffer is added.

Wire layout is little-endian. Protocol 2 has a 56-byte header followed by `count`
float32 samples. Protocol 1 uses the first 40 bytes and is retained for older packages. The supported Pi OS target is little-endian ARM64 Linux.

| Byte | Type | Field |
| --- | --- | --- |
| 0 | uint32 | Magic `0x31535447` (`GTS1`) |
| 4 | uint32 | Protocol 1 or 2 |
| 8 | uint64 | Monotonic input frame counter, independent of transport seeks |
| 16 | int64 | Transport timeline frame at start of packet |
| 24 | uint32 | Sample rate |
| 28 | uint32 | Sample count, 1–256 |
| 32 | float64 | BPM |
| 40 | uint64 | Protocol 2: callback/frame timestamp estimate in monotonic nanoseconds |
| 48 | uint32 | Protocol 2 flags: bit 0 = transport playing |
| 52 | uint32 | Reserved, zero |
| 56 | float32[] | Protocol 2 mono samples (protocol 1 starts samples at byte 40) |

The queue holds at most 15 packets. The sender and receiver discard queued
packets more than ~20 ms behind the newest packet. The receiver reports frame
discontinuities; future detectors must reset across them. Timeline frames are
observations, not a substitute for the monotonic frame counter when transport
is stopped or jumps. Phase 2 uses separate detection windows and per-player timing calibration.

Initial goals, to be measured on the Pi: no added monitoring buffers; onset to
visible response under 50 ms where practical; stable normal-range notes under
80 ms; 60 fps graphics on the intended display; no additional audio dropouts.
Low notes/chords need longer observation windows. These are targets, not results.

## UI bridge

`host/info` also returns `themes: [{id, colors}]` from the host's built-in and
validated custom theme catalog. This is a read-only palette export. The extension
persists `{theme: string}` through `appearance/settings` in its private
`appearance.json`; empty string selects original colours. Full state includes
`appearance`. No Pi-MFX UI setting is changed, and training marker colours retain
their musical meanings. A missing theme falls back to original colours with a
visible notice. Appearance is shared across players on this Pi, outside backups.

Lab previews include `neck` (all frets for the selected strings) and `positions`
(pitch-derived position cells). `lab.scalePosition` selects an anchor-fret ID;
empty string means all positions. Tuning/key/scale/capo changes clear a stale
selection. Core scale, sequence and recall planning restricts candidate positions
to the selected cells. Physical string/finger verification is not implied.

The host serves installed text assets via authenticated GET
`/api/extensions/asset?path=web/index.html` (also CSS/JS/SVG/JSON). Assets have a
restrictive CSP and no-store caching. No extension data or service source is
served. The separately owned interface is embedded as an iframe.

Requests use `postMessage` with `type: "pigts:request"`, `protocol: 1`, numeric
`id`, `command`, and `payload`. Parent validates both origin and iframe source,
and bounds concurrent requests. Responses are `pigts:result`, matching `id`,
`result` or `error`. Service commands are allowlisted. `keyboard` reuses Pi-MFX's
on-screen keyboard, including numeric entry; `host/info` exposes the existing tuning catalog.
`host/click` explicitly controls the shared engine click/tempo and refuses to start
calibration playback while the recorder or backing player is running. Read-only
`pigts:host` observations contain transport, tuner readings, and tuning settings.
`pigts:nav` carries existing hardware `delta`/`select` navigation.

Host observations and slower diagnostic requests are not the note-event transport.
The authenticated WebSocket command `extensions/events` with `enabled` subscribes
or unsubscribes that client. Capture pauses when the last subscriber closes. The
worker sends JSON detection snapshots/events to the native sender's bound return
socket, `audio.sock.host`, using the same private datagram channel. The native
bridge checks peer path/type, then forwards `gtsDetection` only to subscribers.
Events bypass the API work queue, state polling, and React snapshot updates.
Disconnect removes subscriptions; the browser resubscribes after reconnection.

## Packages, ownership, and recovery

An offline `.pimfx-extension` file is JSON: format `pimfx-extension-v1`, a
manifest, and `files` entries with relative `path`, UTF-8 `content`, and SHA-256. Phase 2
allows `encoding: "base64"` only for `native/libpigts_detector.so`; checksums cover
decoded bytes. The package architecture must match the Pi. Root Python modules
are allowed; other binary install scripts/executables remain rejected.
Limits: 128 files, 2 MiB/file, 8 MiB total decoded content, 12 MiB control message.
Paths cannot traverse directories; archives, links, and privileged install scripts are not accepted. Hashes check integrity; they are not publisher signatures. Install
only packages whose executable Python service you trust. The service runs under
the Pi-MFX account: this is process separation, not a hostile-code sandbox.

Programs: `<dataRoot>/extensions/pigts/versions/<version>-<digest>/`.
Registry: `<dataRoot>/extensions/registry.json`.
Player data and packs: `<dataRoot>/extensions/data/pigts/`.
Current and previous releases are retained. Activation probes the candidate and
commits the registry only after a compatible handshake. A data snapshot and
activation journal restore pre-update data after failed/interrupted activation.
Rollback switches to the previous compatible program version, preserving current
schema-1 progress. Extension updates do not upgrade Pi-MFX or change presets.

Pi-MFX updates refresh the available bundled package but do not overwrite an
installed Pi-GTS release. Install that release explicitly from Extensions.
Uninstall preserves data by default; disable keeps both programs and data.

Exercise packs are schema-1 JSON with an id, name, and exercise list. Exercises
have id/title/skill/difficulty/instructions, ordered beat-based events (duration
and MIDI-note arrays), scoring settings, and game variants. Additional metadata
can carry prerequisites, instrument/tuning limits, demonstrations, and fingering.
Empty note arrays are rests. Pack import validates before atomic replacement.
This phase establishes storage/contracts; it does not implement playable drills.


## Phase 2 detector, calibration, and guided checks

Pi-GTS owns a separately built native shared library, loaded only into its service.
The Pi-MFX tuner and the library call the same `audio/PitchAnalysis.h` YIN kernel.
Tuner smoothing remains tuner-specific. The training detector uses filtered
12–24 kHz analysis, a frequency-dependent window (minimum ~40 ms), an ~8 ms pitch
hop, two-frame note confirmation, and a separate fast envelope onset detector.
It reports continuous fractional MIDI/cents plus attack, pitch-note, and release
events. Note timestamps estimate the analysis-window center; onset timestamps
come from envelope crossings. Physical finger/pick movements are not inferred.

The callback timestamp is an estimate anchored to callback execution with block
frame offsets, shared CLOCK_MONOTONIC on the Linux target. It measures processing
age, not physical ADC/DAC delay or browser paint latency. Transport timestamps
are valid for timing checks only while the playing flag is set. Timing correction
shifts scoring timestamps; it never changes monitored audio or the transport.

Commands: `detection/config`, `calibration/start`, `calibration/cancel`,
`check/start`, `check/stop`, plus the original state/profile/simulator/pack commands.
Detector settings are validated and stored per player. Noise measurement collects
two seconds of muted-input RMS and suggests a threshold; applying it is explicit.
A4 reference and timing offset are also explicit. One-attack-per-beat timing checks
need at least eight attacks to suggest an offset. Player timing bias is included.

Expected-chord mode runs a separate spectral pitch-class experiment only when
requested. It checks coverage of selected target pitch classes, at ~12 Hz after a
longer window. Guitar harmonics can cause false evidence. It does not transcribe
arbitrary chords, verify voicing/octaves, or prove every physical string rang.

Checks cancel on frame gaps, rate changes, stale input, source changes and player
changes. Live results persist with bounded detailed history and lifetime totals;
simulated results are excluded. Simulator sustain/repeated/bend/vibrato/silence
patterns feed actual native analysis when a library is available. UI-only preview
without the library reports detection unavailable instead of fabricating results.


## Optional guided setup (Pi-GTS 0.2.1)

`setup/start` requires a live native detector and active player. It creates a
session id and applies proposed detector settings only in memory. `setup/action`
accepts that id and `noise`, `levels`, `pitch`, `timing`, or `review`. Quiet/playing/
open-note checks must pass before review. `setup/finish` atomically saves detector
settings and completion metadata; optional `applyTiming` defaults false and is
accepted only after a consistent timing sample. `setup/cancel`, input gaps/staleness,
or player/source changes restore the original detector configuration. Setup-only
measurements are not recorded as completed practice sessions. `setup/dismiss`
remembers the optional first-use offer choice without disabling training.

Snapshots and pushed events include a compact `setup` object and `setupNotice`.
Regular snapshots also include `setupOffer`. Advanced calibration/check commands
are rejected during an active setup. The UI can resume the active session on
another authenticated screen; stale session ids cannot mutate a newer session.
`host/setup-click` owns a temporary metronome snapshot, starts an 80 BPM click,
and restores the previous tempo/metronome/stopped state on exit. Restoring it never
stops a currently running recorder/backing player. No guitar gain/output setting
is adjusted by guided setup.

## Fretboard Lab and practice (Pi-GTS 0.3.0)

Capability `fretboard-practice-v1` requires `music.py`, `practice.py`, `web/lab.js`
and `web/lab.css` in the package. No new native ABI or audio callback protocol is
introduced. All curriculum, generation, scoring, graphics and progress remain in
the extension. The host bridge adds only authenticated command forwarding and
temporary ownership of its existing transport/metronome.

- `lab/catalog`: built-in scales, lesson families, defaults and label vocabulary.
- `lab/settings {settings, seed?}`: validate/persist active player's configuration;
  returns configuration, board cells, generated plan or an actionable plan error.
  Rejected during active practice. No player uses an ephemeral preview config.
- `lab/preview {settings, seed?}`: the same generation without saving settings.
- `practice/start {seed?}`: requires a player, native detector and no setup/check.
  Temporarily enables pitch detection with the practice tuning/range; returns a
  session with its full plan. Simulated practice is explicitly marked, never saved.
- `practice/hint {id}`: records a hint for the current active session.
- `practice/stop {id}`: stops only that session, restores detector settings and saves
  an interrupted result. Stale identifiers are rejected.
- `practice/progress`: active player's aggregates and latest 20 session records.

Pushed `practice` state is bounded: id/profile, frame/revision, target, counters,
round/tempo/count-in and feedback. Full plans/results travel in control snapshots,
not per-block events. Clients discard older frame/revision snapshots and retain
the full plan across compact updates. Regular state includes `practiceSaveError`.
Persistence retries do not double count a session. Storage retains 300 detailed
sessions and 256 setup-comparison buckets alongside lifetime aggregates.

Wait mode requires a fresh attack or note change and a stable matching pitch.
Timed mode grades against absolute input frames anchored to the existing engine
transport, applying the player's onset correction. A four-beat count-in starts
each round; tempo ladders pause until the audio header confirms the new BPM.
Low-confidence audible targets are neutral; silent missed targets count as misses.
Free mode records time/attacks without note-error scoring. Transport/input changes
interrupt affected sessions rather than manufacturing completed phrases.

`host/practice-click {enabled,bpm,click}` shares exclusive temporary click ownership
with `host/setup-click`. It snapshots/restores previous BPM/metronome/playing state,
refuses existing recorder/backing playback and avoids stopping newly active media.
The browser demo synthesizer is a learning preview on the viewing device; it is
not used as the grading clock. No string/fret/fingering certainty is inferred from
pitch-only observations. See the Phase 3 acceptance document for runtime checks.

## Arcade (Pi-GTS 0.4.0)

Capability `arcade-v1` requires `arcade.py`, `web/arcade.js` and `web/arcade.css`.
No native ABI, audio wire protocol or engine callback changes are introduced.
The arcade module reuses the core lesson generators and practice scoring class;
Bend Pilot adds a continuous pitch-trajectory gate on the same detector readings.

- `arcade/catalog`: five games, difficulty rules and defaults.
- `arcade/settings {settings}`: validate/persist game, difficulty, half/whole-step
  bend, effects quality, motion preference and Memory Trail sound. Without a player
  these remain ephemeral. Rejected while any practice/game session is active.
- `arcade/preview {seed?}`: generate a bounded plan from the saved arcade settings
  and current Lab tuning/key/scale/range. Never starts gameplay or scores input.
- `arcade/start {seed?}`: use the shared session-start guards, temporary detector
  settings and input clock. Game/practice/setup/check sessions are mutually exclusive.
- `arcade/hint {id}`: mark the active game assisted; Memory Trail replays the
  current level without rewinding already graded targets. Stale IDs are rejected.
- `arcade/progress`: current player's arcade aggregates, comparable bests and
  latest 20 runs. Stop uses the existing `practice/stop {id}` lifecycle.

The shared `practice` state has `kind: "arcade"` and a compact `arcade` object for
score/combo, deadline, memory-preview phase and bend state. Full plans carry arcade
options. Frame/revision freshness handling is unchanged. Memory preview is driven
by audio frames and cannot score; the response phase requires fresh note attempts.
The optional browser preview synth is a listening aid, not a scoring clock.

Untimed gates expire using input frames. Audible uncertain/clipped input is neutral
and preserves combo; silence misses. Scale Runner retains engine-timed grading and
uses the existing temporary metronome bridge. Each scored target awards 100 points
times a combo multiplier increasing every five hits, capped at four. Wrong/missed
attempts reset combo; neutral targets award nothing. Bend gates require base lock,
gradual upward pitch travel, no reattack and a target hold; audio cannot prove a
physical bend versus another continuous pitch technique.

Results are `type: "arcade"`. `arcadeSessions`, `arcadeTotals` and `arcadeBests`
are separate from practice records, using the same musical aggregate definitions.
Only completed, unassisted, non-simulated runs with >=75% graded coverage can medal
or set a best. Gold/silver/bronze require >=95/80/60% correct versus correct + wrong
+ missed. Interrupted/assisted runs retain metrics; simulated runs are never saved.
Best keys include rules version, game, difficulty and musical settings, excluding
visual quality/motion and seed. History retains 300 runs, comparison/best buckets
256, and lifetime totals remain. Persistence remains idempotent and retries disk
failures. Unknown fields stay within data schema 1 for compatible rollback.

Canvas scenes do not grade input or mutate progress. Animation/effects are bounded,
hidden scenes skip rendering, reduced motion is available, and a hidden page ends
an active game. Package/lifecycle and hardware checks are in Phase 4 acceptance.

## Harmony and page ownership (0.5.0 onward)

`harmony/catalog`, `harmony/settings {settings}`, `harmony/preview`,
`harmony/start`, `harmony/progress` and `harmony/review {id,ratings}` serve the
Harmony & Technique page. Reviews contain clean/relaxed/muting integer ratings
1–5, are explicitly self-assessed, and only update the active player's retained
result. Expensive previews/settings/reviews reject active scoring sessions.
`harmonySessions`/`harmonyTotals` are separate from practice/arcade records.
The detector's managed `training` mode enables existing pitch and chroma paths
together; no native ABI change is involved. Strummed results describe estimated
pitch classes, never verified physical strings or exact voicings. See Phase 5
acceptance and `UI_STRUCTURE.md` for the dedicated page/module contracts.

## Rhythm and generic engine cues (0.6.0)

Capability `rhythm-training-v1` requires `rhythm.py`, `web/rhythm.js` and
`web/rhythm.css`. Rhythm rules, patterns, cue generation, scoring, scenes and
records remain extension-owned. The engine exposes only a generic bounded musical
cue schedule on its existing metronome path.

- `rhythm/catalog` returns 17 families, meters, pattern vocabulary and defaults.
- `rhythm/settings {settings}` validates/persists player-specific rhythm choices.
  Without a player, choices are ephemeral. Active sessions reject edits.
- `rhythm/preview` generates at most 256 cells and a bounded cue program. It cannot
  run while another session scores input.
- `rhythm/start` uses shared session guards, starts unarmed and temporarily selects
  onset-only or pitch analysis. It does not begin scoring before the engine is ready.
- `rhythm/arm {id}` accepts only the current unarmed rhythm session, including an
  arcade rhythm session. A matching playing engine clock with sufficient count-in
  must appear within five seconds; otherwise the run is interrupted.
- `rhythm/progress` returns the player's musical totals and latest 20 results.
  Stop uses `practice/stop {id}`. Existing input/source/profile interruptions,
  original detector restoration, simulation exclusion and idempotent persistence
  remain shared.

`practice.kind` is `rhythm` for training, `arcade` for rhythm games; both carry a
compact `rhythm` object with phase, audio quarter position, display cursor, meter,
silent-bar visual state and rest/extra/accent/length counters. Full plans/results
travel via control snapshots. The v2 audio header retains its 56-byte layout;
the formerly reserved final uint32 optionally carries `(numerator << 8) | unit`.
Older services ignore it; zero from an older host means meter metadata unavailable.
Rhythm additionally detects stopped/seeked/changed clocks using input frames,
transport frame continuity and BPM. The parent watches host meter/media changes.

Onset scoring uses `correctedFrame`; envelope assignment/release also applies the
saved timing correction. Listen cells are not graded. Rest occupancy, duplicate/
extra attacks and optional root pitch are handled separately. Pitch uncertainty
can resolve after the initial analysis window; clipped/unresolved slots are
neutral. Relative accent evidence requires normal-level samples. Accent Quest
requires dynamic success as well as timing for records/medals. Length and accent
claims are envelope estimates; stroke direction and physical muting are guided.
Silent-bar cursor/score updates hide by default rather than providing a visual
replacement for gap clicks. Detailed/lifetime records use `rhythmSessions` and
`rhythmTotals`; arcade rhythm metrics stay within arcade records.

### Engine interface

`transport/cues` accepts an authenticated object:

```json
{
  "action": "set",
  "token": "unique-owner-token",
  "startQuarter": 8,
  "endQuarter": 24,
  "cycleQuarters": 8,
  "cues": [
    {"voice": 0, "quarter": 0, "frequency": 1760, "gain": 0.14, "seconds": 0.028}
  ]
}
```

Positions are quarter-note units at engine BPM. Before `startQuarter`, the normal
meter click supplies count-in. Between start/end, the cyclic program replaces it;
an empty part of the cycle is silent. After end it is silent until cleared.
`seconds` is the canonical cue-length field. The engine also accepts `duration`
from older extension packages when `seconds` is absent.

There are three independent monophonic tone lanes, at most 64 events each/192
total; simultaneous same-lane events are rejected. Start/end/cycle/frequency/gain/
duration are finite and bounded. Control threads sort/validate and enqueue a fixed
POD program. Audio blocks consume a bounded queue and sample at most three lanes;
there is no callback allocation, lock, JSON parsing, file/socket access or new
monitoring buffer. This is a generic tone guide, not a second drum machine.

`{action:"renew",token}` maintains a three-second audio-clock lease. Missing
renewals silence even count-in cues; a stale owner can be replaced after its
control lease expires. `{action:"clear",token}` removes only that owner's program.
`transport/state.cues` reports configured owner and audio lease status. No owner
can clear a newer owner's schedule. With audio stopped, no sound is rendered;
lease sample counting resumes with audio processing.

### Host bridge and restoration

`host/rhythm {enabled:true,id,options,guide}` snapshots full transport settings,
claims cues, applies the requested clock, restarts it, and optionally starts the
currently selected drum groove or prepared matching-BPM backing track. Source
patterns/kits/files are not rewritten. The parent renews cues once/second and
watches session/media ownership. Drum applications use 4/4; continuous drums or
backing cannot fill gap-click silent bars. Backing starts from its beginning with
the count-in; it is not time-stretched or sample-aligned to the cue attack.

`host/rhythm {enabled:false,id}` clears owned cues and normally restores transport
settings, owned drum playing state and backing position. Setup/practice clicks
now also snapshot/preserve the full meter/count-in/quantization fields instead
of resetting omitted fields to defaults. If another media activity/owner takes
over, cleanup avoids stopping/reconfiguring that activity. Failed restoration
retains retry state. The Rhythm page exposes retry.

Hard loss of the browser/process can lose its in-memory restoration snapshot.
The lease/finite schedule bounds guide audio, but cannot reconstruct lost client
state or undo unrelated media actions. Check tempo/meter/playback manually after
such a loss. Hardware output, native compilation, exact timing and media takeover
acceptance remain pending the maintainer's Pi run.


## Phase 7/8 extension APIs (Pi-GTS 0.8.0)

`repertoire/catalog|get|settings|preview|start|fingering|progress|delete` owns
private canonical `pigts-score-v1` copies and per-player passage/fingering data.
`repertoire/import/begin|chunk|finish|cancel` uses profile-bound monotonic uploads:
4 MiB maximum, base64 chunks up to 65536 bytes, idempotent identical retries and
idempotent Finish. GP parsing runs in a disposable local worker (15 seconds,
8 MiB decompression, bounded source and expanded events); MIDI is parsed in the
service. Original files are never rewritten. Metadata has a persistent small
index; rebuild and full score loading are gated outside active grading.

`listening/catalog|settings|preview|start|answer|replay|progress` owns engine-scheduled
original models, identification/guitar answers and constrained improvisation.
Its sessions expose `rhythm` clock state so the existing `host/rhythm` /
`rhythm/arm` lifecycle applies to both practice and arcade. Listen/count-in phases
never grade guitar input. Question retries, musical pitch metrics, hints and
subjective reviews remain distinct. No model playback uses browser beat timing.

`coach/plan|settings|apply|review-due|review|results` exposes original style
recipes, explicit local accuracy/review-date priorities and optional self-reviews.
Apply selects settings and returns a route, never starts a session. Due review
explicitly restores its saved key/scale. The optional take reference points to
an existing Pi-MFX Recorder take chosen by the user; it never starts recording.

`backup/export|read|begin|chunk|restore|cancel` transfers a versioned local JSON
backup, capped at 32 MiB with 49152-byte client chunks. Export snapshots all
players and private copies; Restore validates data before adding new players,
leaves current profiles untouched, deduplicates scores and rolls back newly added
files if persistence fails. Restore requires `confirm:"restore-as-new-players"`;
a repeated successful token is idempotent. Tokens expire after five minutes.
Backups/import work are rejected while a session or setup is active. No global
service line/reply limits were enlarged. Only repertoire/backup control deadlines
are extended for bounded disk work; audio processing remains in the separate host.

The worker CSP adds only `worker-src 'self'`. alphaTab 1.8.4 is an unmodified
pinned dependency under `pigts/third_party/alphatab`; the packager maps its explicit
JS/license/notice files to web assets and verifies its upstream SHA-256. Required
components and licenses are checked against manifest capabilities. No external
service, fonts, SoundFonts or commercial study/song/game assets are included.
Phase 7/8 add no native detector ABI or monitoring-buffer changes.

## Guided learning and accessibility

`appearance/settings` also accepts `overlayOpacity` (integer 10–65 percent,
default 32), `noteSize` (integer 12–24), boolean `contrast`, `colourBlind` and
`reducedMotion`, and `density` (`guided` or `compact`). Changes merge into the
previous device preferences and save atomically before taking effect. The
overlay slider previews locally before committing on release.

The `learning-tools-v1` capability requires `learning.py` and `web/learning.js`.
`learning/catalog` returns original pathways, the current player's reviewed
steps/favourites, the last saved exercise and up to three playable trouble notes.
`learning/favorite {page,name}`, `learning/remove {id}` and
`learning/reviewed {id,reviewed}` persist bounded per-player preferences.
`learning/apply` accepts a `{path,step}`, `{favorite}` or `{resume:true}` and
restores exercise settings without starting it; `stage:"game"` on a path step
chooses an appropriate beginner arcade game. `learning/drill` starts a wait-mode
exact-pitch core session for repeated trouble notes. All mutations guard active
training/setup and player ownership; reviewed steps are self-reported, not scores.
Favourites retain musical settings, not engine media or audio recordings.
Large favourite snapshots stay out of full-state profile summaries.

`host/open-recorder` only navigates to Pi-MFX's existing recorder after checking
training/clock ownership; it does not alter projects or start capture. The A/B
comparison UI accepts local audio files up to 128 MiB each, uses browser playback,
pauses when hidden or training begins, and revokes object URLs when closed.

## Original interactive curriculum

`interactive-studies-v1` requires `studies.py`, `web/studies.js` and
`web/training-layout.js`. `studies/catalog`, `studies/settings {settings}`,
`studies/preview`, `studies/start` and `studies/progress` provide the library and
its lifecycle. `studies/answer {id,index,answer}` guards the active player's
current question. `studies/listen {id}` returns bounded model notes and temporarily
suspends note grading during the model. Browser audio is prepared before that
request; clocked models use existing engine cues and `rhythm/arm`.

Settings contain a listed lesson, variant (`guided`, `listen`, `theory`,
`challenge`), mode (`practice`, `game`), BPM 30–160, repetitions 1–4 and a bounded
seed. Timed studies reject requests above 16 bars; all studies cap at 256 cells.
Full plans carry study metadata; compact live state carries the current question,
quiz counts and points without leaking an answer into the visible question UI.

Study sessions use kind `studies` and the shared Practice playing screen.
`studiesSessions`/`studiesTotals` and `studyGameSessions`/`studyGameTotals` retain
separate results. Backups, review, CSV, last-exercise and favourites include them.
`appearance/settings` also accepts boolean `focusOnStart`, default true. This
only changes extension UI layout and never adjusts audio buffer sizes.

### Guided lesson return points

`learning/guidance` returns the current player's musical-setup key, saved section/
stage and recent guided runs. `learning/checkpoint` saves navigation only (up to
12 setups per player); it does not award mastery. `learning/guided` starts an
ordinary graded practice session for chunk, route, recall or connected crossing.
Optional `profile` must match the active player. Checkpoint and start commands
require idle training/setup. Results carry guided metadata and remain in ordinary
practice history. Both host command allowlists include these commands.

## Experimental original chord identification (current detector ABI 4)

The `chord-identity-v1` capability requires `chords.py` and `detector.py`.
Update the installed extension and its independent native detector together.
The host audio wire protocol is unchanged. ABI 2 appends a spectral frame,
window duration and 84 note energies (MIDI 12–95) to `GtsReading`.
An ABI mismatch fails explicitly instead of reading an incompatible structure.

`detection.chord.identification` reports `status` (`unclear`, `candidate`,
`identified`, `ambiguous`), `stable`, `name`, `alternatives`, `pitchClasses`,
estimated `notes`, `reason` and `positionInferred`. Evidence is an internal
measure, not a calibrated probability. Names are chosen independently of the
expected chord. Stable evidence requires three distinct recent spectra; silence,
clipping and stale frames reset it. Re-strumming does not restart spectral
confirmation. Exercises require a complete window after target entry and its
first fresh attack, so old evidence cannot award the next target.
Equivalent pitch sets retain multiple names. Exact string/fret voicings, missing
octave doublings and bass inversions are not verified.

The original Hann/Goertzel front end runs only in enabled chord/training modes,
at at most 12 spectral updates per second, in the extension worker. It uses a
360 ms window (520 ms for configured minimum pitch below 55 Hz), plus stability
and exercise hold time. This affects recognition response, not the audio output
buffer. CPU and recognition timing still require Pi measurements.

Harmony strummed exercises and Chord Switch require stable matching pitch
classes, a fresh settled attack and a hold. Expected chroma coverage alone cannot
award a hit. Unclear results remain neutral; individual-note verification remains
available. Live chord finder highlights compatible pitch-class positions, never
claims the physical strings were detected. No new third-party DSP/model is used.

Target verification is distinct from free chord naming. `identification.resolved`
and `tonesStable` describe three fresh, consistent spectra of distinct tones,
even when no dictionary name exists. `chords.verify` compares those measured
classes with the requested chart and reports `match`, `different` or `listening`,
plus expected/heard/missing/extra classes. It never fills missing evidence from
the target. Equivalent names are irrelevant to acceptance. Harmony, Chord Switch
and repertoire wait-mode strums share this verifier; timed repertoire strums
remain unsupported. `harmony.chordCheck` exposes this comparison for training UI.
The detector's standalone `chord.match` uses the same verifier with expectedChord.
This change does not alter the native ABI, spectral windows or audio buffers.

## Guided guitar examples (current detector ABI 4)

`instrument-calibration-v1` requires `instrument.py` and `web/instrument.js`.
ABI 3 appends `timbreFrame` and eight normalized harmonic amplitudes to
`GtsReading`. The independent detector computes these at most 20 times/second
after a valid pitch analysis. No new engine audio route or output buffer is used.
ABI 4 adds `timbreEnabled` to GtsConfig so optional fingerprints run only when
needed. Update the extension and native detector together; older ABIs are rejected
explicitly. The ordinary pitch-analysis algorithm is unchanged.

`instrument/start {mode:"strings"|"chords"|"both",training:"add"|"replace"}` requires a player, live
native input and idle training/setup. It uses current Lab tuning/capo. The string
sequence covers open, fifth and twelfth frets where playable; single strings per
course are required. Standard tuning uses simple C, Am, G and D shapes, transposed
by capo. Altered tunings use generated playable progression voicings.
Start arms capture automatically. `instrument/pause {id}` pauses and
`instrument/capture {id}` resumes without losing partial samples. Four distinct attacks with
the requested pitch/chord and fresh post-attack features are required. Three
examples train; one is held out. Targets advance automatically through a two-second transition and at least
200 ms of muted input; a fresh attack after that boundary is required. Raw
recordings are never saved. Reference playback is available while paused and
blocks resuming until it finishes.

`instrument/save {id}` atomically saves per-player bounded feature examples,
held-out-derived string separation thresholds and a chord evidence threshold
limited to 0.04–0.12 of the spectral peak. Chord captures first require the actual
target classes at the 0.04 floor; expected tones are never fabricated. Saving
strings-only/chords-only in add mode retains the other compatible examples.
Add mode merges previous training with new examples. Repeated runs cycle through
other fret positions and chord shapes. Replace mode starts a fresh guitar model
and leaves the previous one intact until Save. The model retains up to six
distinct examples per labelled target, up to 1,800 note and 256 chord examples,
plus 128 separate held-out checks. Duplicate and redundant examples are compacted
so training can continue without unbounded memory/CPU growth. String comparison
uses nearby-pitch nearest examples; no unlabelled gameplay guesses become labels.
`instrumentSummary` provides run counts and fret coverage without large models.
`instrument/cancel {id}` restores previous detection configuration and keeps
saved examples; changing players/training/config is blocked until it finishes.
Input gaps, stale input and leaving/hiding setup cancel capture safely. Failed
writes keep the old model and captured examples for retry. `instrument/enable
{enabled}` toggles use of examples while idle. Backups validate calibration data;
large models stay out of ordinary profile snapshots.

Live `stringDetection` contains `certain:false` with `reason:"String uncertain"`,
or a selected `string` and `fret` after three distinct fresh consistent timbre
frames and sufficient separation from all compatible candidates. These are
internal rejection thresholds, not a calibrated 99% probability. String labels
come from the player during capture; the signal cannot validate those labels.
Ambiguity, absent examples, pitch changes, clipping and stale input abstain.
Chord input does not select an individual string. Fretboard highlighting uses a
selected position when available, otherwise retains compatible pitch positions.
Exercise grading remains pitch/chord based, not proof of physical fingering.

Calibration applies only with matching player, tuning and reference pitch. Repeat
after changing guitar, pickup, tone settings or input. Its held-out check describes
recent calibration checks only; cross-guitar accuracy, CPU, responsiveness and
real-playing rejection rates require Pi tests.

## Original string-lane visuals

`string-lanes-v1` requires `web/highway.js`. `appearance/settings` accepts
`trainingVisual` (`board`, `lanes`, `both`), default `board`. Practice and Harmony
run bars expose the view selector. Recall/quiz, free exploration and continuous
pitch-trajectory exercises retain their existing graphics rather than revealing
hidden answers or misrepresenting their controls. Supported arcade harmony games
can switch between their game scene and string lanes. Scale Runner and Riff
Highway use the lane renderer; Repertoire's existing highway view uses it too.

The original canvas renderer provides perspective string lanes, fret numerals,
distinct open markers, chord brackets, upcoming targets and a play line, with
left-handed layout and colour-blind palette support. Timed repertoire uses the
existing engine quarter position. Core timed practice exports `visualQuarter`
from audio frames relative to round origin, including negative count-in quarters.
Wait mode anchors the target at the play line. Visuals never advance an exercise,
score notes or change detection/audio settings. All artwork is code-generated;
no Rocksmith/Guitar Hero artwork, charts, code or audio is bundled.

## Named guitar setups and responsiveness corrections

`guitar-setups-v1` requires `guitars.py` and `web/guitars.js`. Each player has up
to 16 named `guitars` and `activeGuitar`. The active settings are the persisted
working copy; switching stashes it before loading another guitar. Setups retain
detection, Lab tuning/capo, setup checks, example model and enabled preference.
Existing data becomes Guitar 1 without removing progress or examples. The last
selected guitar survives restart. Large setup snapshots stay out of normal state;
`guitarSetups` carries summaries and `activeGuitar` identifies the selection.

`guitar/create {name}` adds/selects an untrained setup, `guitar/select {id}` loads
one, and `guitar/rename {name}` renames the selection. Training/setup or pending
save errors block switching. Writes are atomic; a failed save retains both the
old working settings and native configuration. Input checks/timing and models
are isolated between guitars; player practice/game progress stays shared.
Backups validate all nested guitar settings and identifiers. `expectedGuitar`
joins the existing expectedProfile guard to reject queued writes after a switch.
On startup/switch, note tracking is selected and its tuning follows the saved Lab
tuning/capo, with the minimum pitch range extended down when required.

ABI 4 adds optional native timbre control. Fingerprints are disabled without a
compatible enabled string model or string-calibration capture. Free chord naming
uses the base spectral threshold; calibrated sensitivity applies only to known
exercise targets with corresponding recorded chord classes. Repeated strums no
longer clear stable evidence. Exercise grading waits for a complete window after
target entry/first attack, then a 100 ms hold; a high monophonic confidence score
does not veto independently verified chord evidence. Harmonic-rich single notes
still cannot supply multiple resolved chord tones.

Lab presents stable chord results with a short 300 ms display hold, never using
held display results for grading. Note tracking again marks all pitch-compatible
positions independently of optional string classification. Stale input clears
chord/string output. CPU, speed and real-guitar accuracy still require Pi checks.

## Live played-note/chord feedback and decay hold

`live-playing-v1` requires `web/live-reading.js`. Practice, Harmony and Repertoire
mount a separate You played readout outside board/lane containers and collapsed
options. It renders on incoming detection events; pitch display does not wait for
chord stability or the stale-input refresh timer. The attack indicator changes
even when successive attacks have the same note name. Note exercises prioritize
the played pitch; chord exercises show stable chord tones/names. Free Practice
enables both analyses across the instrument's open-string range. Chord mode also
keeps single-note pitch analysis available. ABI remains 4.

`detection.display` holds presentation-only `note`, `string`, `chord`, `held` and
`fading` fields. A smoothed level envelope and hysteresis identify decay. Accepted
string/chord labels remain when fading partials become ambiguous or resemble a
different label. A large fading octave jump cannot replace the displayed
fundamental; continuous smaller pitch moves remain available. Fresh attacks,
configuration/guitar changes, input gaps and clipping reset the hold. After
250 ms below gate it clears. Stale input clears display output separately.

Raw note validity, pitch, string classifier and chord identity are unchanged by
the display hold. Grading and calibration use raw evidence, never held labels.
The UI marks held output as the last confirmed reading and respects explicit
cleared fields. Lab rings and string text share the held presentation so that a
fading accepted sound does not immediately return to String uncertain. Runtime
response and decay behavior still require actual Pi/guitar acceptance.
