import { useEffect, useRef } from "react";

const explanations: Record<string, string> = {
    "add bus": "Create a group or effect-return bus. Route tracks to it directly or feed it with track sends.",
    "add send": "Send an additional copy of this track to a bus. Pre-fader ignores the track fader; post-fader follows it. Track mute silences both.",
    "add insert": "Add the selected built-in processor to the end of this strip's effect chain. Inserts run in the displayed order.",
    "freeze inserts": "Render track inserts to a new audio strip and keep the locked source muted. Faders, sends, and bus effects remain editable on the rendered strip.",
    unfreeze: "Restore the retained source track, its original audio locks and arming. Current render-strip levels and routing transfer back.",
    "reamp with current tone": "Render a raw DI track through an independent copy of the current guitar preset. The new audio track starts muted for comparison.",
    "export bus stem": "Export this bus and its contributing routes, including bus inserts but excluding Master inserts. The file begins at project zero.",
    "audition take": "Solo and loop this take or paired dry/wet parts while retaining the prior mix and loop for End Audition.",
    "end audition": "Stop audition playback and restore the saved track/clip mutes, solos and loop.",
    "end audition · restore mix": "Stop audition playback and restore the saved track/clip mutes, solos and loop.",
    "punch record range": "Record the selected range on armed tracks. Optional retained takes keep the earlier range as muted alternatives.",
    "move to playhead": "Remove this song section and insert it at the playhead across all tracks, preserving cues, source ranges and Undo.",
    "take lanes": "Expand overlapping recordings into separate lanes. Ctrl/Cmd+Shift-drag a take to choose a comp range.",
    "collapse takes": "Return this track to the compact arrangement view without changing its audio or selected takes.",
    "threshold db": "Set the level where compression, gating, or peak limiting begins. Lower thresholds affect quieter signals.",
    ratio: "Set how strongly the compressor reduces signal above its threshold. Higher values apply more compression.",
    "makeup db": "Adjust output gain after compression.",
    feedback: "Set how much delayed or reverberant signal feeds back into its effect. Higher values create longer decay.",
    "wet mix": "Blend dry input with processed output. Use 1 on a shared effect return bus.",
    "time ms": "Set delay time in milliseconds.",
    "room ms": "Set the size of the room reverb's delay network.",
    "export tail s": "Include this much extra time after the arrangement for delay and reverb decay.",
    "reamp plugin latency (ms)": "Advance the reamped audio to compensate for known plugin processing delay. Leave at zero for zero-latency processors; intentional delay effects are not latency.",
    projects: "Search, sort and open projects, create a project from a template, or review storage use in the Pi recordings library.",
    "save as…": "Create a self-contained copy with source audio, history and saved versions, then open it. The original project remains available.",
    "save template…": "Save track setup, routing and mixer effects as a reusable empty project. Recorded clips and song-specific cues are removed.",
    "preview quantize": "Move eligible detected onsets toward the beat grid while preserving pitch and fixed clip endpoints. Listen to the preview before applying it.",
    "render timing preview": "Render the marker timing map to private audio without changing the arrangement. Apply creates one undoable edit.",
    "apply · undo available": "Replace the selected grouped clips with the preview audio in one undoable edit. Original source files stay available.",
    "export + download": "Render the chosen mix or aligned stems with these export settings. Progress and Cancel Export remain available while the Pi renders.",
    undo: "Reverse the last edit. During loop recording, hide the newest completed layer.",
    redo: "Restore the last undone edit or hidden recording layer.",
    record: "Record the armed tracks from the chosen starting position. Shortcut: R.",
    stop: "Stop playback and recording immediately. The recorded audio is finalized on the Pi.",
    play: "Play the arrangement from the playhead. Space toggles playback and pause.",
    pause: "Pause playback at the current position. Space resumes playback.",
    keep: "Accept this recording and clear the Retry action.",
    retry: "Discard the latest recording batch and record again from its original starting position.",
    snap: "Align edits to bars or beats. Hold Alt while dragging to bypass snapping.",
    "mouse editing tool": "Move repositions a clip. Slip source changes which part of the source recording plays without moving the clip.",
    "recorder layout": "Auto chooses a layout for this browser. Desktop provides detailed mouse controls; Touch uses larger, simpler controls.",
    "select recorded clip or loop pass": "Choose a clip for selection edits or Clip Actions. Each recorded loop pass is a separate clip.",
    "clip actions": "Open whole-clip operations, including loop, duplicate, reverse, and delete. These act on the full clip and grouped partners; selection actions use S–E.",
    "add recording track": "Choose a source to create an empty recording track. This does not import audio.",
    "move to track": "Move selected clips and grouped partners while preserving time and relative track spacing. You can also drag clips between tracks; ghost waveforms preview the result.",
    "clip timeline position in seconds": "Move the clip on the song timeline. This is separate from the blue Start selection boundary.",
    "clip source offset in seconds": "Choose where this clip begins reading its source recording. This does not move the clip on the timeline.",
    "clip duration in seconds": "Set the clip length within the available source recording. This is separate from the S–E selection length.",
    "new track source": "Choose the signal recorded by a new track: dry input, processed guitar, backing, drums, or the master mix.",
    "arm track": "Arm this track to capture its selected source on the next recording.",
    "mute track": "Silence this track during playback without removing its audio.",
    "solo track": "Listen only to soloed tracks. Multiple tracks can be soloed together.",
    "crop to range": "Keep only the portion of selected clips inside the selected time range. Source files are retained for undo.",
    "ripple delete range": "Remove the selected time range and close the gap by shifting later audio earlier.",
    "insert silence at range start": "Shift later audio forward by the range duration to create an empty section.",
    reverse: "Play the selected audio backwards without rewriting its source file.",
    normalize: "Adjust selected clip gains so their peaks reach the normalization target. This does not compress the audio.",
    "find zero crossings": "Move clip boundaries toward nearby zero crossings to help reduce clicks.",
    "crossfade overlaps": "Apply complementary fades to overlapping selected clips for a smoother transition.",
    group: "Group selected clips so timing edits move their parts together, such as paired dry and wet recordings.",
    ungroup: "Allow the selected clips to be edited independently again.",
    "duplicate selection": "Create independent copies of the selected clips after the selection.",
    "create linked repeat": "Create a repeat that shares audio edits with its original clip.",
    "unlink repeats": "Detach the selected repeats so future audio edits can be made independently.",
    unlink: "Detach selected repeats from their shared audio edits.",
    link: "Create a repeat that shares audio edits with its original clip.",
    duplicate: "Create a copy of the selected clip without rewriting the source recording.",
    "render loop to muted track": "Mix the loop or selected range into a new audio track. It starts muted to avoid doubling the original mix.",
    "record replacement over selected range": "Record over the selected range on armed tracks, preserving audio outside the range. Undo restores the previous arrangement.",
    "add paired dry/wet tracks": "Add linked dry-input and processed-guitar tracks and arm them together.",
    "save project snapshot": "Save a named arrangement and settings checkpoint that can be restored later.",
    "restore snapshot": "Restore the selected checkpoint. The current arrangement can be recovered with Undo.",
    "clean unused media": "Review and remove audio files unused by the arrangement, undo history, snapshots, recovery, or active exports.",
    "relink selected clip": "Reconnect a missing source recording to the chosen project audio file.",
    "import saved looper phrase": "Copy a saved looper phrase into this recording project as editable audio.",
    "send selected clip to looper": "Save the selected clip as a looper phrase and load it into the looper. Save any existing unsaved loop first.",
    "recording format": "Choose the format for new recordings. 24-bit PCM offers extra resolution; float preserves digital headroom but cannot repair hardware input clipping.",
    "export format": "Choose the sample encoding used when exporting audio.",
    "input monitor": "Auto monitors during recording, On keeps software input monitoring enabled, and Off is intended for hardware monitoring.",
    "pre-roll (bars)": "Play this many bars before the recording start so you can hear the lead-in before capture begins.",
    "post-roll (seconds)": "Continue capturing for this long after Record Stop to preserve ringing notes and effect tails. Global Stop ends immediately.",
    "latency compensation (ms)": "Offset new input recordings to compensate for measured round-trip audio delay.",
    "overdub feedback": "Set how much earlier loop layers are retained on each new pass. One retains their full level; lower values fade older layers.",
    "measure latency": "Measure round-trip delay with an output-to-input cable. Monitoring stays muted until you disconnect the cable and restore input.",
    "loop range": "Use the selected start and end times as the playback and recording loop.",
    "find recorder command": "Search the available editing and project tools by name. Shortcut: Ctrl/Cmd K.",
    "dock tools panel": "Place the tools beside or below the timeline. Drag the panel corner to resize it.",
    "configure track": "Choose a track to set its recording channel format and independent playback loop.",
    "click subdivision": "Choose how many metronome clicks sound per beat.",
    "click level": "Adjust the metronome volume.",
    "quick record": "Create a project automatically and start recording the armed input track.",
    "stop + save": "Finish this recording, including any configured post-roll, and save it to the project.",
    resume: "Resume playback from the paused position. Shortcut: Space.",
    "record from": "Start capture at the playhead, song start, or end of the existing arrangement.",
    tempo: "Set the song tempo in beats per minute for the grid, metronome, and musical timing. Existing audio is not time-stretched.",
    "beats / bar": "Set the number of beats in each bar, such as 3 for 3/4 or 6 for 6/8.",
    "beat unit": "Set the time-signature denominator: 4 for quarter-note beats, 8 for eighth-note beats.",
    "count-in": "Hear this many bars of clicks before the recording starts. Count-in audio is excluded from the take.",
    "loop recording": "Layers plays all recorded passes together. Takes retains every pass but makes only the latest visible take audible.",
    split: "Cut the selected clip at the playhead into two editable clips. Shortcut: S.",
    "crop to s–e": "Keep only audio between the blue Start and orange End in selected clips and grouped partners. Moving selection alone does not trim audio.",
    "history": "Restore earlier versions or alternate branches, name checkpoints, and manage retained history.",
    "loop s–e": "Loop the blue Start to orange End range. While active, release a boundary drag to update the loop.",
    "paste at s": "Paste the copied range into its original tracks at the blue Start boundary, preserving gaps.",

    start: "Set where this clip begins on the song timeline, in seconds.",
    in: "Set where playback begins inside the source audio file, in seconds.",
    length: "Set the duration of this clip in seconds, within the available source audio.",
    "clip gain in decibels": "Adjust the clip's playback level. Zero dB is unchanged; negative values reduce its volume.",
    "repeat copies": "Choose how many copies to create with Repeat.",
    repeat: "Create the chosen number of consecutive copies after this clip.",
    lock: "Prevent accidental changes to this clip until it is unlocked.",
    unlock: "Allow editing of this clip again.",
    "mute clip": "Silence this clip without deleting it or muting other clips on the track.",
    "unmute clip": "Make this clip audible again.",
    "open mixer window": "Open a separate desktop mixer window controlling the same project on the Pi.",
    level: "Adjust the track's playback volume without modifying its source recordings.",
    pan: "Position this track between the left and right outputs.",
};

function explanation(element: HTMLElement): string | undefined {
    if (element.dataset.recorderHelp) return element.dataset.recorderHelp;
    const label = element.closest("label");
    const names = [element.getAttribute("aria-label"), label?.querySelector("span")?.textContent,
        label?.textContent, element.textContent, element.getAttribute("title")]
        .filter((name): name is string => !!name).map((name) => name.trim().toLowerCase().replace(/\s+/g, " "));
    for (const name of names) if (explanations[name]) return explanations[name];
    const name = names[0] ?? "";
    if (name.startsWith("zoom")) return "Change the timeline magnification. Mouse wheel zooms around the pointer; Shift-wheel scrolls sideways; Alt-wheel scrolls the page.";
    if (name.startsWith("tools ")) return "Show or hide the desktop tools dock for selection editing, recording settings, markers, snapshots, and media management.";
    if (name.startsWith("fit ")) return "Adjust the timeline view to fit the selected clip or the whole song.";
    if (name.startsWith("+ track")) return "Add a new track using the chosen recording source.";
    if (name.startsWith("range start") || name.startsWith("range end")) return "Set the time range in seconds for cropping, looping, replacement recording, or range edits.";
    if (name.startsWith("independent track loop")) return "Repeat this track's selected range independently of the main timeline. Disable its loop before recording onto it.";
    if (name.startsWith("record mono")) return "Record this source as a single-channel WAV to use less disk space.";
    if (name.startsWith("gain")) return "Adjust this clip's playback level in decibels without changing its source audio.";
    if (name.startsWith("fade")) return "Fade the clip in or out at its boundaries. The curve controls how the level changes through the fade.";
    if (name.startsWith("loop s–e")) return "Toggle the shared project loop. On uses S/E and follows committed boundary changes; Off remembers the loop range. Desktop, touch and footswitches share the state.";
    if (name.startsWith("loop start") || name.startsWith("loop end")) return "Edit the same S/E boundary in seconds. Changes adjust the active loop; when looping is off, they prepare the next selection.";
    if (name.startsWith("loop ")) return "Repeat the chosen time region for rehearsal or recording multiple passes.";
    if (name.startsWith("click on") || name.startsWith("click off")) return "Turn the metronome on or off for timing while playing and recording.";
    if (name.startsWith("nudge")) return "Move the clip by one snap-grid step, or 10 milliseconds when snapping is off.";
    return undefined;
}

// Native browser tooltips also work on disabled controls. Only the hovered
// control is changed, and its original short title is restored on exit.
export function useRecorderHelp(enabled: boolean) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const container = root.current;
        if (!container || !enabled) return;
        let active: HTMLElement | undefined;
        let original: string | null = null;
        const clear = () => {
            if (active) {
                if (original === null) active.removeAttribute("title");
                else active.setAttribute("title", original);
            }
            active = undefined;
        };
        const over = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-recorder-help], button, input, select, summary, [role=button]") : null;
            if (target === active) return;
            clear();
            if (!target || !container.contains(target)) return;
            const text = explanation(target);
            if (!text) return;
            active = target; original = target.getAttribute("title");
            target.setAttribute("title", target.matches(":disabled") && original ? original + " " + text : text);
        };
        const out = (event: MouseEvent) => {
            if (active && (!(event.relatedTarget instanceof Node) || !active.contains(event.relatedTarget))) clear();
        };
        container.addEventListener("mouseover", over);
        container.addEventListener("mouseout", out);
        return () => {
            clear(); container.removeEventListener("mouseover", over); container.removeEventListener("mouseout", out);
        };
    }, [enabled]);
    return root;
}
