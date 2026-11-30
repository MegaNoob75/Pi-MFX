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
The adapter bounds messages to 12 MiB and waits at most 12 seconds. The host
bounds service requests to 1 MiB and two seconds. stderr goes to the journal.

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
