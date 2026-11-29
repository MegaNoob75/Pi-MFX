import { useEffect, useMemo, useRef, useState } from "react";
import type { EngineSnapshot } from "../api";
import { arr, bool, num, obj, objects, str, type JsonObject } from "../json";
import { askText } from "../keyboard/ask";
import { ConfirmDialog } from "./ConfirmDialog";
import { LibraryItemPicker } from "./LibraryManager";
import { RecorderTimeline, MIN_RECORDER_ZOOM, MAX_RECORDER_ZOOM } from "./RecorderTimeline";
import { SelectionReadout, recorderTime } from "./RecorderSelection";
import { RecorderHistoryPanel } from "./RecorderHistoryPanel";
import { RecorderProjects } from "./RecorderProjects";
import { RecorderExportTools } from "./RecorderExportTools";
import { RecorderAudioTools } from "./RecorderAudioTools";
import { RecorderAutomationTools } from "./RecorderAutomationTools";
import { RecorderTools } from "./RecorderTools";
import { WaveformTimeline } from "./WaveformTimeline";
import { useRecorderHelp } from "./recorderHelp";
import { readRecorderWorkspace, recorderWorkspaceKey } from "./recorderWorkspace";

type Props = {
    engine: EngineSnapshot & { client: import("../api").EngineClient };
    run: (work: () => Promise<unknown>) => Promise<void>;
};

const sourceLabels: Record<string, string> = {
    raw: "RAW INPUT", processed: "PROCESSED INPUT", backing: "BACKING TRACK",
    drum: "DRUMS", master: "MASTER"
};

const newTrackLabels: Record<string, string> = {
    raw: "RAW TRACK", processed: "PROCESSED TRACK", backing: "BACKING TRACK",
    drum: "DRUM TRACK", master: "MASTER TRACK"
};

type CommitRangeProps = {
    label: string;
    min: number;
    max: number;
    step: number;
    value: number;
    disabled?: boolean;
    onCommit: (value: number) => void;
};

function CommitRange({ label, min, max, step, value, disabled, onCommit }: CommitRangeProps) {
    const [draft, setDraft] = useState(value);
    const latest = useRef(value), active = useRef(false), sent = useRef(value);
    useEffect(() => {
        if (!active.current) { latest.current = value; setDraft(value); }
        sent.current = value;
    }, [value]);
    const commit = () => {
        active.current = false;
        if (latest.current !== sent.current) {
            sent.current = latest.current; onCommit(latest.current);
        }
    };
    const cancel = () => { active.current = false; latest.current = sent.current; setDraft(sent.current); };
    return <input aria-label={label} type="range" min={min} max={max} step={step} value={draft} disabled={disabled}
        onPointerDown={(event) => { active.current = true; event.currentTarget.setPointerCapture(event.pointerId); }}
        onChange={(event) => { active.current = true; latest.current = Number(event.target.value); setDraft(latest.current); }}
        onPointerUp={commit} onPointerCancel={cancel} onLostPointerCapture={() => { if (active.current) cancel(); }}
        onBlur={commit} onKeyUp={commit} />;
}

function bytes(value: number): string {
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
    if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(0)} MB`;
    return `${Math.max(0, value / 1024).toFixed(0)} KB`;
}

export function RecorderView({ engine, run }: Props) {
    const recorder = engine.recorder;
    const mixerWindow = new URLSearchParams(window.location.search).get("recorderWindow") === "mix";
    const [page, setPage] = useState<"record" | "mix" | "edit" | "files">(mixerWindow ? "mix" : "record");
    const [deleteTrack, setDeleteTrack] = useState("");
    const [deleteProject, setDeleteProject] = useState("");
    const [deleteClip, setDeleteClip] = useState("");
    const [clipPropertiesOpen, setClipPropertiesOpen] = useState(false);
    const [keepPunchTakes, setKeepPunchTakes] = useState(true);
    const [selectedClip, setSelectedClip] = useState("");
    const [selectedClips, setSelectedClips] = useState<string[]>([]);
    const [touchEditOpen, setTouchEditOpen] = useState(false);
    const [touchOptionsOpen, setTouchOptionsOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [loopUpdating, setLoopUpdating] = useState(false);
    const loopRequestPending = useRef(false);
    const [previewPosition, setPreviewPosition] = useState(0);
    const [clipboardCount, setClipboardCount] = useState(0);
    const [range, setRange] = useState<[number, number]>([0, 0]);
    const [savedWorkspace] = useState(() => readRecorderWorkspace(mixerWindow));
    const [toolsDock, setToolsDock] = useState(savedWorkspace.dock);
    const [toolsOpen, setToolsOpen] = useState(savedWorkspace.toolsOpen);
    const [trackHeight, setTrackHeight] = useState(savedWorkspace.height);
    const [tool, setTool] = useState("move");
    const [focusClip, setFocusClip] = useState(false);
    const contextTrigger = useRef<HTMLElement | null>(null);
    const [context, setContext] = useState<{ id: string; x: number; y: number }>();
    const uploadInput = useRef<HTMLInputElement>(null);
    const [importingAudio, setImportingAudio] = useState(false);
    const [audioPicker, setAudioPicker] = useState(false);
    const [importPlacement, setImportPlacement] = useState("playhead");
    const [projectPicker, setProjectPicker] = useState(false);
    const [layout, setLayout] = useState<"auto" | "touch" | "desktop">(() => {
        try { const saved = localStorage.getItem("pimfx.recorder.layout"); return saved === "touch" || saved === "desktop" ? saved : "auto"; }
        catch { return "auto"; }
    });
    const [hoverHelp, setHoverHelp] = useState(() => {
        try { return localStorage.getItem("pimfx.recorder.hoverHelp") !== "off"; }
        catch { return true; }
    });
    const [widePointer, setWidePointer] = useState(false);
    const desktop = mixerWindow || layout === "desktop" || (layout === "auto" && widePointer);
    const helpRef = useRecorderHelp(desktop && hoverHelp);
    const [zoom, setZoom] = useState(1);
    const [fitRequest, setFitRequest] = useState(0);
    const [snap, setSnap] = useState("beat");
    const [recordFrom, setRecordFrom] = useState("playhead");
    const [repeatCount, setRepeatCount] = useState(3);
    const clipboard = useRef<{ project: string; items: JsonObject[]; origin: number; duration: number }>({ project: "", items: [], origin: 0, duration: 0 });
    useEffect(() => {
        try { localStorage.setItem(recorderWorkspaceKey(mixerWindow), JSON.stringify({ dock: toolsDock, toolsOpen, height: trackHeight })); } catch { /* Keep session preferences. */ }
    }, [toolsDock, toolsOpen, trackHeight, mixerWindow]);
    useEffect(() => {
        if (!context) return;
        const close = (event: PointerEvent) => { if (!(event.target as Element).closest(".recorder-context-menu")) setContext(undefined); };
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        contextTrigger.current = previous;
        document.querySelector<HTMLButtonElement>(".recorder-context-menu button:not(:disabled)")?.focus();
        const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setContext(undefined); contextTrigger.current?.focus(); } };
        document.addEventListener("pointerdown", close); document.addEventListener("keydown", keydown);
        return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", keydown); if (previous?.isConnected && document.activeElement?.closest(".recorder-context-menu")) previous.focus(); };
    }, [context]);
    const settings = obj(recorder.settings);
    const recordMode = str(settings.loopRecordMode, "layers");
    const bpm = num(settings.bpm, 120);
    const beats = num(settings.beatsPerBar, 4);
    const beatUnit = num(settings.beatUnit, 4);
    const beatSeconds = 60 / bpm * 4 / beatUnit;
    const snapSeconds = snap === "bar" ? beatSeconds * beats : snap === "beat" ? beatSeconds : snap === "quarter" ? beatSeconds / 4 : 0;
    const loop = { enabled: bool(settings.loopEnabled), start: num(settings.loopStart) / Math.max(1, num(recorder.projectSampleRate, 48000)),
        end: num(settings.loopEnd) / Math.max(1, num(recorder.projectSampleRate, 48000)) };
    useEffect(() => {
        const query = window.matchMedia("(min-width: 1100px) and (pointer: fine)");
        const update = () => setWidePointer(query.matches && !new URLSearchParams(window.location.search).has("kiosk"));
        update(); query.addEventListener("change", update); return () => query.removeEventListener("change", update);
    }, []);
    useEffect(() => { setPage(mixerWindow ? "mix" : desktop ? "edit" : "record"); setTouchEditOpen(false); setTouchOptionsOpen(false); }, [desktop, mixerWindow]);
    useEffect(() => { setSelectedClip(""); setSelectedClips([]); clipboard.current = { project: "", items: [], origin: 0, duration: 0 }; setClipboardCount(0); setContext(undefined); setClipPropertiesOpen(false); setZoom(1); setRange([0, 0]); }, [recorder.projectId]);
    useEffect(() => {
        const id = str(recorder.projectId); if (!id) return;
        try { const raw: unknown = JSON.parse(localStorage.getItem("pimfx.recorder.recent") || "[]"); const previous = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
            localStorage.setItem("pimfx.recorder.recent", JSON.stringify([id, ...previous.filter((item) => item !== id)].slice(0, 24)));
        } catch { /* Recent projects remain optional. */ }
    }, [recorder.projectId]);
    const tracks = objects(recorder.tracks);
    const availableClipIds = new Set(tracks.flatMap((track) => objects(track.clips).map((clip) => str(clip.id))));
    const validSelection = selectedClips.filter((id) => availableClipIds.has(id));
    useEffect(() => {
        if (validSelection.length !== selectedClips.length) setSelectedClips(validSelection);
        if (selectedClip && !availableClipIds.has(selectedClip)) setSelectedClip(validSelection[0] ?? "");
    }, [recorder.revision, recorder.projectId, selectedClip, selectedClips]);
    const sources = objects(recorder.sources);
    const sampleRate = Math.max(1, num(recorder.projectSampleRate, num(recorder.sampleRate, 48000)));
    const recording = str(recorder.status) === "recording";
    const busy = recording || ["finalizing", "rendering"].includes(str(recorder.status));
    const loopBusy = busy || loopUpdating;
    const sharedLoop = useRef({ projectId: str(recorder.projectId), ...loop });
    sharedLoop.current = { projectId: str(recorder.projectId), ...loop };
    // Loop state belongs to the Pi. A new range, undo, reconnect or another
    // control surface must update these selection heads without another write.
    useEffect(() => {
        setRange([loop.start, loop.end]);
    }, [recorder.projectId, loop.enabled, loop.start, loop.end]);
    const playbackStatus = str(recorder.playbackStatus, "stopped");
    const backingLoaded = bool(recorder.backingLoaded);
    const duration = num(recorder.duration);
    const position = num(recorder.playbackFrame, num(recorder.position) * sampleRate) / sampleRate;
    const selected = useMemo(() => {
        for (const track of tracks) for (const clip of objects(track.clips)) {
            if (str(clip.id) === selectedClip) return { track, clip };
        }
        return undefined;
    }, [tracks, selectedClip]);
    const gainDb = (20 * Math.log10(Math.max(0.000015849, num(selected?.clip.gain, 1)))).toFixed(1);
    const chooseClips = (ids: string[]) => {
        setSelectedClips(ids); setSelectedClip(ids[0] ?? "");
        if (range[1] <= range[0]) {
            const clips = tracks.flatMap((track) => objects(track.clips)).filter((clip) => ids.includes(str(clip.id)));
            if (clips.length) setRange([Math.min(...clips.map((clip) => num(clip.start))) / sampleRate, Math.max(...clips.map((clip) => num(clip.start) + num(clip.length))) / sampleRate]);
        }
    };
    const chooseClip = (id: string, add = false) => {
        const next = add ? selectedClips.includes(id) ? selectedClips.filter((item) => item !== id) : [...selectedClips, id] : [id];
        chooseClips(next);
    };
    const command = (name: string, payload: JsonObject = {}) => {
        return run(() => engine.client.request(`recorder/${name}`, {
            ...(name.startsWith("clip/") || name.startsWith("track/") || name.startsWith("selection/") || name.startsWith("production/") || name.startsWith("history/") || ["project/settings", "project/restore", "project/relink", "project/render-loop", "project/duplicate", "import-audio", "undo", "redo"].includes(name)
                ? { revision: num(recorder.revision), projectId: str(recorder.projectId) } : {}), ...payload
        }));
    };
    const uploadAudio = (file: File) => {
        if (busy || importingAudio || !str(recorder.projectId) || playbackStatus === "playing") return;
        setImportingAudio(true);
        void run(() => engine.client.uploadRecorderAudio(file, importPlacement, str(recorder.projectId), num(recorder.revision))).finally(() => setImportingAudio(false));
    };
    const addTrack = (source: string) => {
        const base = (newTrackLabels[source] ?? source).replace(/\b\w/g, (letter) => letter.toUpperCase());
        const count = tracks.filter((track) => str(track.source) === source).length + 1;
        void command("track/add", { source, name: `${base} ${count}` });
    };
    const renameTrack = async (track: JsonObject) => {
        const name = await askText("Rename track", str(track.name));
        if (name?.trim()) await command("track/update", { id: str(track.id), name: name.trim() });
    };
    const updateTrack = (track: JsonObject, patch: JsonObject) =>
        command("track/update", { id: str(track.id), ...patch });
    const edit = (name: string, payload: JsonObject) => command(`clip/${name}`, payload);
    const commitClipTime = (field: string, text: string) => {
        if (!selected || bool(selected.clip.locked) || text.trim() === "" || text === (num(selected.clip[field]) / sampleRate).toFixed(3)) return;
        const value = Math.round(Number(text) * sampleRate);
        if (Number.isFinite(value) && value !== num(selected.clip[field])) void edit("set", { id: selectedClip, [field]: value });
    };
    const updateSettings = (patch: JsonObject) => command("project/settings", patch);
    const startRecord = (playBacking = false) => command("record/start", {
        from: recordFrom, mode: loop.enabled ? recordMode : "overdub", overdub: true, playBacking
    });
    const record = () => run(async () => {
        // Keep creation and capture in one error boundary: a failed create
        // must not fall through to recording into the previous project.
        if (!str(recorder.projectId)) await engine.client.request("recorder/project/new", { name: "Quick Recording" });
        await engine.client.request("recorder/record/start", {
            from: recordFrom, mode: loop.enabled ? recordMode : "overdub", overdub: true
        });
    });
    const stop = () => command("playback/stop");
    const split = () => selected && edit("split", { id: selectedClip, position: Math.round(position * sampleRate) });
    const playheadFrame = Math.round(position * sampleRate);
    const inside = !!selected && playheadFrame > num(selected.clip.start)
        && playheadFrame < num(selected.clip.start) + num(selected.clip.length);
    const rangeFrames = { start: Math.round(range[0] * sampleRate), end: Math.round(range[1] * sampleRate) };
    const rangeValid = rangeFrames.end > rangeFrames.start;
    const rangeIds = validSelection.length ? validSelection : selected ? [selectedClip] : [];
    const selectionPayload = { ids: rangeIds, ...rangeFrames };
    const scopedClips = () => {
        const all = tracks.flatMap((track) => objects(track.clips).map((clip) => ({ track: str(track.id), clip })));
        const groups = new Set(all.filter(({ clip }) => rangeIds.includes(str(clip.id))).map(({ clip }) => str(clip.group)).filter(Boolean));
        return all.filter(({ clip }) => rangeIds.includes(str(clip.id)) || groups.has(str(clip.group)));
    };
    const copyItems = () => scopedClips().flatMap(({ track, clip }) => {
        const start = Math.max(rangeFrames.start, num(clip.start)), end = Math.min(rangeFrames.end, num(clip.start) + num(clip.length));
        if (end <= start) return [];
        const item: JsonObject = { ...clip, start, length: end - start,
            offset: num(clip.offset) + (bool(clip.reversed) ? num(clip.start) + num(clip.length) - end : start - num(clip.start)),
            fadeIn: Math.min(end - start, Math.max(0, num(clip.fadeIn) - (start - num(clip.start)))),
            fadeOut: Math.min(end - start, Math.max(0, num(clip.fadeOut) - (num(clip.start) + num(clip.length) - end))) };
        delete item.waveform;
        return [{ track, clip: item }];
    });
    const copyRange = (cut = false) => {
        if (!rangeValid || (cut && busy)) return;
        const items = copyItems(); if (!items.length) return;
        const captured = { project: str(recorder.projectId), items, origin: rangeFrames.start, duration: rangeFrames.end - rangeFrames.start };
        if (!cut) { clipboard.current = captured; setClipboardCount(items.length); return; }
        void run(async () => {
            await engine.client.request("recorder/selection/delete-range", { ...selectionPayload, clipboardCut: true, revision: num(recorder.revision), projectId: str(recorder.projectId) });
            clipboard.current = captured; setClipboardCount(items.length);
        });
    };
    const pasteRange = (duplicate = false) => {
        if (busy) return;
        const data = duplicate ? { project: str(recorder.projectId), items: copyItems(), origin: rangeFrames.start, duration: rangeFrames.end - rangeFrames.start } : clipboard.current;
        if (!data.items.length || (duplicate && !rangeValid)) return;
        const at = duplicate ? rangeFrames.end : rangeFrames.start;
        void run(async () => {
            const result = await engine.client.request("recorder/selection/paste", { project: data.project, items: data.items, sourceStart: data.origin, position: at, projectId: str(recorder.projectId), revision: num(recorder.revision) });
            const pastedRange: [number, number] = [at / sampleRate, (at + data.duration) / sampleRate];
            if (loop.enabled) await applyLoop(pastedRange, undefined, num(result.revision));
            else setRange(pastedRange);
        });
    };
    const applyLoop = (next?: [number, number], enabled?: boolean, revision = num(recorder.revision)) => {
        if (busy || loopRequestPending.current || !str(recorder.projectId)) return;
        const projectId = str(recorder.projectId);
        loopRequestPending.current = true; setLoopUpdating(true);
        if (next) setRange(next);
        return run(async () => {
            try {
                await engine.client.request("recorder/project/settings", {
                    projectId, revision,
                    ...(next ? { loopStart: Math.round(next[0] * sampleRate), loopEnd: Math.round(next[1] * sampleRate) } : {}),
                    ...(enabled === undefined ? {} : { loopEnabled: enabled })
                });
            } catch (error) {
                // A rejected/stale edit must not leave heads at an unsaved loop.
                let current = sharedLoop.current;
                try {
                    const latest = await engine.client.request("recorder/state");
                    const latestSettings = obj(latest.settings), rate = Math.max(1, num(latest.projectSampleRate, sampleRate));
                    current = { projectId: str(latest.projectId), enabled: bool(latestSettings.loopEnabled), start: num(latestSettings.loopStart) / rate, end: num(latestSettings.loopEnd) / rate };
                } catch { /* Keep the last received loop if the Pi is offline. */ }
                if (sharedLoop.current.projectId === projectId && current.projectId === projectId) setRange([current.start, current.end]);
                throw error;
            } finally {
                loopRequestPending.current = false; setLoopUpdating(false);
            }
        });
    };
    const commitRange = (next: [number, number]) => {
        if (busy || loopRequestPending.current || !next.every(Number.isFinite)) return;
        const start = Math.max(0, Math.min(86400, Math.round(Math.min(...next) * sampleRate) / sampleRate));
        const end = Math.max(start, Math.min(86400, Math.round(Math.max(...next) * sampleRate) / sampleRate));
        if (loop.enabled && (Math.round(start * sampleRate) !== num(settings.loopStart) || Math.round(end * sampleRate) !== num(settings.loopEnd))) applyLoop([start, end]);
        else setRange([start, end]);
    };
    const setLoop = (start: number, end: number) => {
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) applyLoop([start, end], true);
    };
    const loopRange = () => {
        if (loopBusy) return;
        if (loop.enabled) applyLoop(undefined, false); // Preserve the saved range.
        else if (rangeValid) applyLoop(range, true);
    };
    const commitLoopTime = (edge: 0 | 1, text: string) => {
        const seconds = Number(text);
        if (!text.trim() || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400 || seconds === range[edge]) return;
        commitRange(edge === 0 ? [seconds, Math.max(seconds, range[1])] : [Math.min(range[0], seconds), seconds]);
    };
    useEffect(() => {
        if (!desktop) return;
        const keydown = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (target.closest("input, textarea, select, [contenteditable=true], [role=dialog]")
                || document.querySelector("[role=dialog]") || event.repeat || event.altKey) return;
            const modifier = event.ctrlKey || event.metaKey;
            const key = event.key.toLowerCase();
            if (modifier && key === "z") { event.preventDefault(); if (!busy || (recording && loop.enabled)) void command(event.shiftKey ? "redo" : "undo"); }
            else if (modifier && key === "y") { event.preventDefault(); if (!busy || (recording && loop.enabled)) void command("redo"); }
            else if (modifier && (key === "c" || key === "x") && selected) { event.preventDefault(); copyRange(key === "x"); }
            else if (modifier && key === "v" && clipboard.current.items.length && !busy) { event.preventDefault(); pasteRange(); }
            else if (modifier && key === "a") { event.preventDefault(); chooseClips(tracks.flatMap((track) => objects(track.clips).map((clip) => str(clip.id)))); }
            else if (modifier && key === "g" && !busy) { event.preventDefault(); void command(event.shiftKey ? "selection/ungroup" : "selection/group", { ids: selectedClips.length ? selectedClips : [selectedClip] }); }
            else if (modifier && key === "d" && selected && !busy) { event.preventDefault(); pasteRange(true); }
            else if (!modifier && key === " ") { event.preventDefault(); void (recording ? stop() : command(playbackStatus === "playing" ? "playback/pause" : "playback/play")); }
            else if (!modifier && key === "r" && !busy) { event.preventDefault(); void record(); }
            else if (!modifier && (key === "+" || key === "=")) { event.preventDefault(); setZoom(Math.min(MAX_RECORDER_ZOOM, zoom * 2)); }
            else if (!modifier && key === "-") { event.preventDefault(); setZoom(Math.max(MIN_RECORDER_ZOOM, zoom / 2)); }
            else if (!modifier && key === "s" && inside && !busy) { event.preventDefault(); void split(); }
            else if (!modifier && (key === "delete" || key === "backspace") && selected && !busy) { event.preventDefault(); if (rangeValid) void command("selection/delete-range", selectionPayload); }
            else if (!modifier && key === "home" && !busy) { event.preventDefault(); void command("playback/seek", { frame: 0 }); }
        };
        window.addEventListener("keydown", keydown); return () => window.removeEventListener("keydown", keydown);
    });
    const toggleMetronome = () => run(() => engine.client.request("transport/settings", {
        bpm: num(engine.transport.bpm, 120),
        beatsPerBar: num(engine.transport.beatsPerBar, 4),
        beatUnit: num(engine.transport.beatUnit, 4),
        countInBars: num(engine.transport.countInBars, 0),
        metronomeEnabled: !bool(engine.transport.metronomeEnabled),
        quantizationEnabled: bool(engine.transport.quantizationEnabled)
    }));

    const editorControls = <>
                <div className="recorder-editor-toolbar">
                    <select aria-label="Select recorded clip or loop pass" value={selected ? selectedClip : ""} onChange={(e) => chooseClips(e.target.value ? [e.target.value] : [])}>
                        <option value="">Select a clip…</option>
                        {tracks.map((track) => <optgroup key={str(track.id)} label={str(track.name)}>
                            {objects(track.clips).map((clip, index) => <option key={str(clip.id)} value={str(clip.id)}>
                                {str(clip.name) || `Clip ${index + 1}`}{bool(clip.muted) ? " (muted)" : ""}
                            </option>)}
                        </optgroup>)}
                    </select>
                    <label className="field"><span>SNAP</span><select value={snap} onChange={(e) => setSnap(e.target.value)}>
                        <option value="off">Off</option><option value="bar">Bar</option><option value="beat">Beat</option><option value="quarter">¼ beat</option></select></label>
                    <button type="button" className="btn" disabled={busy || !inside || bool(selected?.clip.locked)} onClick={() => void split()}
                        data-recorder-help="Split the selected clip at the white playhead (S). The blue/orange range is separate.">SPLIT</button>
                    <button type="button" className="btn" disabled={!selected} aria-haspopup="menu" aria-expanded={!!context} onClick={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        setTouchEditOpen(false); setContext({ id: selectedClip, x: desktop ? rect.left : 12, y: desktop ? rect.bottom + 4 : 90 });
                    }}>CLIP ACTIONS ▾</button>
                    {desktop && <>
                    <button type="button" className="btn" disabled={zoom <= MIN_RECORDER_ZOOM} onClick={() => setZoom(Math.max(MIN_RECORDER_ZOOM, zoom / 2))}>ZOOM −</button>
                    <button type="button" className="btn" disabled={zoom >= MAX_RECORDER_ZOOM} onClick={() => setZoom(Math.min(MAX_RECORDER_ZOOM, zoom * 2))}>ZOOM +</button>
                    </>}
                    {!desktop && selected && <button type="button" className="btn" onClick={() => setFocusClip(!focusClip)}>{focusClip ? "ALL TRACKS" : "FOCUS CLIP"}</button>}
                    {desktop && <>
                        <select aria-label="Mouse editing tool" value={tool} onChange={(event) => setTool(event.target.value)}><option value="move">Move</option><option value="slip">Slip source</option></select>
                        <button type="button" className="btn" onClick={() => setToolsOpen(!toolsOpen)}>TOOLS {toolsOpen ? "ON" : "OFF"}</button>
                        {selected && <button type="button" className="btn" onClick={() => {
                            if (selected) { setZoom(Math.min(MAX_RECORDER_ZOOM, Math.max(1, duration * sampleRate / num(selected.clip.length)))); }
                            else setZoom(1);
                            setFitRequest((previous) => Math.abs(previous) + 1);
                        }}>FIT CLIP</button>}
                        <button type="button" className="btn" onClick={() => { setZoom(1); setFitRequest((previous) => -Math.abs(previous) - 1); }}>FIT SONG</button>
                    </>}
                    {desktop && <select aria-label="Add recording track" value="" disabled={busy || !str(recorder.projectId)} onChange={(event) => {
                        if (event.target.value === "import") setAudioPicker(true); else if (event.target.value) addTrack(event.target.value);
                    }}><option value="">+ Recording track…</option>
                        <option value="import">Import audio from library…</option>
                        {sources.map((item) => <option key={str(item.id)} value={str(item.id)} disabled={!bool(item.available)}>{sourceLabels[str(item.id)]}</option>)}
                    </select>}
                </div>
                <div className="recorder-range-workspace">
                    <SelectionReadout range={range} position={page === "edit" && !(focusClip && !desktop) ? previewPosition : position} rate={sampleRate} disabled={loopBusy} onRange={commitRange} />
                    <small className="muted">{rangeIds.length ? `${rangeIds.length} selected clip(s) · grouped partners follow` : "Select clips for editing"}</small>
                    <div className="recorder-range-actions">
                        <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} onClick={() => void command("selection/crop", selectionPayload)}>CROP TO S–E</button>
                        <button type="button" className={`btn${loop.enabled ? " btn-active" : ""}`} aria-pressed={loop.enabled} disabled={loopBusy || !str(recorder.projectId) || (!loop.enabled && !rangeValid)} onClick={loopRange}>LOOP S–E {loop.enabled ? "ON" : "OFF"}</button>
                        <div className="recorder-selection-actions">
                            <button type="button" className="btn" disabled={!rangeValid || !rangeIds.length} onClick={() => copyRange()}>COPY</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} onClick={() => copyRange(true)}>CUT</button>
                            <button type="button" className="btn" disabled={busy || !clipboardCount} onClick={() => pasteRange()}>PASTE AT S</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} onClick={() => pasteRange(true)}>DUPLICATE AT E</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} onClick={() => void command("selection/delete-range", selectionPayload)}>DELETE S–E</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} title="Remove S–E and close the gap in selected clips and grouped partners." onClick={() => void command("selection/ripple-delete", selectionPayload)}>RIPPLE DELETE</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || loop.enabled || !tracks.some((track) => bool(track.armed))} title="Record S–E on armed tracks. Turn looping off first; use Keep punch takes to retain previous audio." onClick={() => void command("record/start", { mode: "replace", keepTakes: keepPunchTakes, overdub: true, rangeStart: rangeFrames.start, rangeEnd: rangeFrames.end })}>PUNCH RECORD</button>
                            <button type="button" className="btn" disabled={busy || !rangeValid || !selected || playbackStatus === "playing"} title="Add S–E from the selected take to its comp track." onClick={() => void command("production/take-comp", { id: selectedClip, ...rangeFrames })}>COMP RANGE</button>
                            <label className="recorder-punch-option"><input type="checkbox" checked={keepPunchTakes} disabled={busy} onChange={(event) => setKeepPunchTakes(event.target.checked)} /> Keep punch takes</label>
                        </div>
                    </div>
                </div>
    </>;
    const clipInspector = selected && <div className="recorder-clip-inspector" key={selectedClip}>
                    <details className="recorder-advanced-edit" open={clipPropertiesOpen} onToggle={(event) => setClipPropertiesOpen(event.currentTarget.open)}>
                        <summary>Clip properties <span className="muted">· {str(selected.clip.name) || str(selected.track.name)}</span></summary>
                        <fieldset className="recorder-edit-controls" key={num(recorder.revision)} disabled={busy}>
                    <strong>{str(selected.track.name)} · {(num(selected.clip.length) / sampleRate).toFixed(2)}s</strong>
                    <label className="field"><span>POSITION (s)</span><input aria-label="Clip timeline position in seconds" type="number" min="0" step="0.01" disabled={bool(selected.clip.locked)} defaultValue={(num(selected.clip.start) / sampleRate).toFixed(3)}
                        onBlur={(event) => commitClipTime("start", event.target.value)} /></label>
                    <label className="field"><span>SOURCE OFFSET (s)</span><input aria-label="Clip source offset in seconds" type="number" min="0" step="0.01" disabled={bool(selected.clip.locked)} defaultValue={(num(selected.clip.offset) / sampleRate).toFixed(3)}
                        onBlur={(event) => commitClipTime("offset", event.target.value)} /></label>
                    <label className="field"><span>DURATION (s)</span><input aria-label="Clip duration in seconds" type="number" min="0.01" step="0.01" disabled={bool(selected.clip.locked)} defaultValue={(num(selected.clip.length) / sampleRate).toFixed(3)}
                        onBlur={(event) => commitClipTime("length", event.target.value)} /></label>
                    <label className="field"><span>FADE IN</span><input type="number" min="0" step="0.01" disabled={bool(selected.clip.locked)} defaultValue={(num(selected.clip.fadeIn) / sampleRate).toFixed(3)}
                        onBlur={(event) => commitClipTime("fadeIn", event.target.value)} /></label>
                    <label className="field"><span>FADE OUT</span><input type="number" min="0" step="0.01" disabled={bool(selected.clip.locked)} defaultValue={(num(selected.clip.fadeOut) / sampleRate).toFixed(3)}
                        onBlur={(event) => commitClipTime("fadeOut", event.target.value)} /></label>
                    <label className="field"><span>CLIP GAIN (dB)</span><input aria-label="Clip gain in decibels" type="number" min="-96" max="120" step=".1"
                        defaultValue={gainDb} disabled={bool(selected.clip.locked)}
                        onBlur={(event) => { if (!event.target.value.trim() || event.target.value === gainDb) return; const db = Number(event.target.value); if (Number.isFinite(db) && db >= -96 && db <= 120) { const gain = Math.pow(10, db / 20); if (Math.abs(gain - num(selected.clip.gain, 1)) > .001) void edit("set", { id: selectedClip, gain }); } }} /></label>
                    <label className="field"><span>FADE CURVE</span><select value={str(selected.clip.fadeCurve) || (bool(settings.equalPowerFades) ? "equal-power" : "linear")} disabled={bool(selected.clip.locked)} onChange={(event) => void edit("set", { id: selectedClip, fadeCurve: event.target.value })}>
                        <option value="linear">Linear</option><option value="equal-power">Equal power</option></select></label>
                    <label className="field"><span>REPEAT COPIES</span><input type="number" min="1" max="128" value={repeatCount} onChange={(e) => setRepeatCount(Math.max(1, Math.min(128, Number(e.target.value))))} /></label>
                    <button type="button" className="btn" disabled={bool(selected.clip.locked)} onClick={() => void edit("repeat", { id: selectedClip, count: repeatCount })}>REPEAT</button>
                    <label className="field"><span>MOVE TO TRACK</span><select value={str(selected.track.id)} disabled={bool(selected.clip.locked)}
                        onChange={(e) => void command("selection/move", { ids: rangeIds, anchor: selectedClip, track: e.target.value, delta: 0 })}>
                        {tracks.map((track) => <option key={str(track.id)} value={str(track.id)} disabled={!!(str(obj(track.options).freezeTarget) || str(obj(track.options).freezeSource))}>{str(track.name)}</option>)}
                    </select></label>
                    <button type="button" className={`btn${bool(selected.clip.muted) ? " btn-active" : ""}`} disabled={bool(selected.clip.locked)}
                        onClick={() => void edit("set", { id: selectedClip, muted: !bool(selected.clip.muted) })}>{bool(selected.clip.muted) ? "UNMUTE CLIP" : "MUTE CLIP"}</button>
                    <button type="button" className="btn" onClick={() => void edit("set", { id: selectedClip, locked: !bool(selected.clip.locked) })}>{bool(selected.clip.locked) ? "UNLOCK" : "LOCK"}</button>
                    <button type="button" className="btn" disabled={bool(selected.clip.locked)} onClick={async () => {
                        const name = await askText("Clip name", str(selected.clip.name) || str(selected.track.name));
                        if (name?.trim()) await edit("set", { id: selectedClip, name: name.trim() });
                    }}>RENAME CLIP</button>
                    <div className="recorder-button-group">
                        <button type="button" className="btn" disabled={bool(selected.clip.locked)} onClick={() => void edit("move", { id: selectedClip,
                            start: Math.max(0, num(selected.clip.start) - Math.round((snapSeconds || .01) * sampleRate)) })}>NUDGE −</button>
                        <button type="button" className="btn" disabled={bool(selected.clip.locked)} onClick={() => void edit("move", { id: selectedClip,
                            start: num(selected.clip.start) + Math.round((snapSeconds || .01) * sampleRate) })}>NUDGE +</button>
                    </div>
                        </fieldset>
                    </details>
                </div>;
    const recordingOptions = (
            <details className="recorder-options panel" key={desktop ? "desktop-options" : "touch-options"} open>
                <summary>Recording &amp; loop options{loop.enabled ? " · LOOP ON" : ""}{bool(recorder.pendingLoop) ? " · LOOP CHANGE QUEUED" : ""}{bool(recorder.pendingStop) ? " · STOP QUEUED" : ""}</summary>
                <div className="recorder-options-grid">
                    <label className="field"><span>RECORD FROM</span><select value={recordFrom} disabled={busy} onChange={(e) => setRecordFrom(e.target.value)}>
                        <option value="playhead">Playhead</option><option value="start">Song start</option><option value="end">Song end</option></select></label>
                    <label className="field"><span>TEMPO</span><input key={`bpm-${bpm}`} type="number" min="30" max="300" defaultValue={bpm} disabled={busy}
                        onBlur={(e) => { const value = Number(e.target.value); if (Number.isFinite(value) && value !== bpm) void updateSettings({ bpm: value }); }} /></label>
                    <label className="field"><span>BEATS / BAR</span><input key={`beats-${beats}`} type="number" min="1" max="32" defaultValue={beats} disabled={busy}
                        onBlur={(e) => { const value = Number(e.target.value); if (value !== beats) void updateSettings({ beatsPerBar: value }); }} /></label>
                    <label className="field"><span>BEAT UNIT</span><select value={beatUnit} disabled={busy} onChange={(e) => void updateSettings({ beatUnit: Number(e.target.value) })}>
                        {[2, 4, 8, 16].map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
                    <label className="field"><span>COUNT-IN</span><select value={num(settings.countInBars)} disabled={busy} onChange={(e) => void updateSettings({ countInBars: Number(e.target.value) })}>
                        {[0, 1, 2, 4].map((bars) => <option key={bars} value={bars}>{bars === 0 ? "Off" : `${bars} bar${bars === 1 ? "" : "s"}`}</option>)}</select></label>
                    {!desktop && <>
                        <label className="field"><span>RECORDING FORMAT</span><select disabled={busy} value={str(settings.recordingFormat, "pcm16")} onChange={(event) => void updateSettings({ recordingFormat: event.target.value })}>
                            <option value="pcm16">16-bit PCM</option><option value="pcm24">24-bit PCM</option><option value="float32">32-bit float</option></select></label>
                        <label className="field"><span>MONITOR</span><select disabled={busy} value={str(settings.monitor, "auto")} onChange={(event) => void updateSettings({ monitor: event.target.value })}>
                            <option value="auto">Auto</option><option value="on">On</option><option value="off">Off · hardware</option></select></label>
                    </>}
                    <label className="field"><span>LOOP RECORDING</span><select value={recordMode} disabled={busy} onChange={(e) => void updateSettings({ loopRecordMode: e.target.value })}>
                        <option value="layers">Keep all layers</option><option value="takes">Keep passes · latest audible</option></select></label>
                    <div className="recorder-button-group recorder-bar-shortcuts"><span className="muted">SET S–E FROM PLAYHEAD</span>{[1, 2, 4, 8].map((bars) => <button type="button" className="btn" key={bars} disabled={loopBusy || !str(recorder.projectId) || Math.max(0, position) + bars * beatSeconds * beats > 86400}
                        title={`Set S–E to ${bars} bar${bars === 1 ? "" : "s"} from the playhead. Updates the active loop; otherwise leaves looping off.`}
                        onClick={() => commitRange([Math.max(0, position), Math.max(0, position) + bars * beatSeconds * beats])}>{bars} BAR{bars === 1 ? "" : "S"}</button>)}</div>
                    <details className="recorder-loop-advanced"><summary>Advanced loop settings</summary>
                        <div className="recorder-loop-fields">
                            <label className="field"><span>LOOP START · S (s)</span><input aria-label="Loop start in seconds" key={`loop-start-${range[0]}`} type="number" min="0" max="86400" step="0.001" defaultValue={range[0].toFixed(3)} disabled={loopBusy}
                                onBlur={(event) => { commitLoopTime(0, event.target.value); event.currentTarget.value = range[0].toFixed(3); }} onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.value = range[0].toFixed(3); if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur(); }} /></label>
                            <label className="field"><span>LOOP END · E (s)</span><input aria-label="Loop end in seconds" key={`loop-end-${range[1]}`} type="number" min="0" max="86400" step="0.001" defaultValue={range[1].toFixed(3)} disabled={loopBusy}
                                onBlur={(event) => { commitLoopTime(1, event.target.value); event.currentTarget.value = range[1].toFixed(3); }} onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.value = range[1].toFixed(3); if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur(); }} /></label>
                        </div>
                        <small className="muted">These are the same S/E boundaries shown in Edit. Changing them updates the active loop; when looping is off, they prepare the next selection.</small>
                    </details>
                </div>
            </details>

    );

    return (
        <div className={`page-scroll recorder-view recorder-${desktop ? "desktop" : "touch"}`} data-mfx-nav-list="recorder" ref={helpRef}
            onDragOver={(event) => { if (desktop && event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = busy || importingAudio ? "none" : "copy"; } }}
            onDrop={(event) => { if (!desktop || !event.dataTransfer.files.length) return; event.preventDefault(); if (event.dataTransfer.files.length !== 1) { void run(async () => { throw new Error("Import one audio file at a time."); }); return; } uploadAudio(event.dataTransfer.files[0]); }}>
            <input ref={uploadInput} type="file" accept={bool(recorder.audioDecoderAvailable) ? ".wav,.flac,.ogg,.aif,.aiff,.mp3,audio/*" : ".wav,audio/wav"} hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) uploadAudio(file); }} />
            {importingAudio && str(recorder.status) !== "rendering" && <div className="error-banner" role="status">Uploading audio… Processing can be cancelled with Stop once the upload finishes.</div>}
            <div className="recorder-workspace-bar">
                <div className="recorder-workspace-actions">
                <button type="button" className="btn" disabled={busy} onClick={() => setProjectPicker(true)}>PROJECTS</button>
                <button type="button" className="btn" disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !(recording ? bool(recorder.canLayerUndo) : bool(recorder.canUndo))} title={str(recorder.undoLabel)} onClick={() => void command("undo")}>UNDO</button>
                <button type="button" className="btn" disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !(recording ? bool(recorder.canLayerRedo) : bool(recorder.canRedo))} title={str(recorder.redoLabel)} onClick={() => void command("redo")}>REDO</button>
                {desktop ? <button type="button" className="btn" disabled={busy || !str(recorder.projectId)} onClick={() => setHistoryOpen(true)}>HISTORY</button> : <button type="button" className="btn" onClick={() => setTouchOptionsOpen(true)}>MORE</button>}
                </div>
                <nav className="recorder-tabs recorder-folder-tabs" aria-label="Recorder pages">
                {(["record", "mix", "edit", "files"] as const).map((tab) => (
                    <button type="button" key={tab} className={`recorder-folder-tab${page === tab ? " active" : ""}`} aria-current={page === tab ? "page" : undefined}
                        data-recorder-help={{ record: "Open the recording workspace to arm inputs and capture tracks.", mix: "Open track levels, pan, mute, and solo controls.", edit: "Open the arrangement timeline and clip editing tools.", files: "Open project files and audio export options." }[tab]}
                        onClick={() => setPage(tab)}>{tab.toUpperCase()}</button>
                ))}
            </nav>
                <div className="recorder-workspace-preferences">
                {desktop && !mixerWindow && <select aria-label="Recorder layout" value={layout} onChange={(event) => {
                    const next = event.target.value as typeof layout; setLayout(next);
                    try { localStorage.setItem("pimfx.recorder.layout", next); } catch { /* Keep the choice for this session. */ }
                }}><option value="auto">Auto layout</option><option value="touch">Touch layout</option><option value="desktop">Desktop layout</option></select>}
                {desktop && <label className="recorder-hover-help" title="Show explanations when you hold the mouse over recorder controls.">
                    <input type="checkbox" checked={hoverHelp} onChange={(event) => {
                        setHoverHelp(event.target.checked);
                        try { localStorage.setItem("pimfx.recorder.hoverHelp", event.target.checked ? "on" : "off"); } catch { /* Keep this session's choice. */ }
                    }} /> Hover explanations
                </label>}
                </div>
            </div>
            {!desktop && touchOptionsOpen && <ConfirmDialog title="Recorder options" className="recorder-touch-sheet" contentMaxHeight="calc(100dvh - 155px)" showCancel={false} confirmLabel="DONE" onCancel={() => setTouchOptionsOpen(false)} onConfirm={() => setTouchOptionsOpen(false)}>
                <div className="recorder-touch-sheet-content">
                    <div className="recorder-button-group">
                        <button type="button" className="btn" disabled={busy || !str(recorder.projectId)} onClick={() => { setTouchOptionsOpen(false); setHistoryOpen(true); }}>HISTORY</button>
                        <button type="button" className={`btn${bool(engine.transport.metronomeEnabled) ? " btn-active" : ""}`} onClick={() => void toggleMetronome()}>CLICK {bool(engine.transport.metronomeEnabled) ? "ON" : "OFF"}</button>
                    </div>
                    <label className="field"><span>SCREEN LAYOUT</span><select aria-label="Recorder layout" value={layout} onChange={(event) => {
                        const next = event.target.value as typeof layout; setLayout(next);
                        try { localStorage.setItem("pimfx.recorder.layout", next); } catch { /* Keep session preference. */ }
                    }}><option value="auto">Auto layout</option><option value="touch">Touch layout</option><option value="desktop">Desktop layout</option></select></label>
                    <RecorderAutomationTools recorder={recorder} tracks={tracks} range={range} rate={sampleRate} position={position} disabled={busy} command={command} compact />
                    <small className="muted">CPU {bool(recorder.engineCpuAvailable) ? `${Math.round(num(recorder.engineCpuLoad) * 100)}%` : "unavailable"} · Audio xruns {num(recorder.audioXruns)} · Disk queue {Math.round(num(recorder.queueLevel) * 100)}%</small>
                    <small className="muted">{bytes(num(recorder.freeBytes))} free · {Math.floor(num(recorder.remainingSeconds) / 60)} minutes recording remaining</small>
                </div>
            </ConfirmDialog>}
            {!desktop && touchEditOpen && <ConfirmDialog title="Edit controls · S–E selection" className="recorder-touch-sheet" contentMaxHeight="calc(100dvh - 155px)" showCancel={false} confirmLabel="DONE" onCancel={() => setTouchEditOpen(false)} onConfirm={() => setTouchEditOpen(false)}>
                <div className="recorder-touch-sheet-content">{editorControls}{clipInspector}<RecorderAudioTools compact recorder={recorder} ids={rangeIds} rate={sampleRate} disabled={busy} command={command} /></div>
            </ConfirmDialog>}
            {historyOpen && <ConfirmDialog title="Project history" className="recorder-history-dialog" contentMaxHeight="calc(100dvh - 170px)" showCancel={false} confirmLabel="CLOSE" onCancel={() => setHistoryOpen(false)} onConfirm={() => setHistoryOpen(false)}>
                <RecorderHistoryPanel recorder={recorder} disabled={busy} command={command} />
            </ConfirmDialog>}
            <section className={`panel recorder-status ${recording ? "recording" : ""}`}>
                <div><span className="muted">MULTITRACK</span><strong>{num(recorder.postRollRemaining) > 0 ? "POST-ROLL" : num(recorder.preRollRemaining) > 0 ? "PRE-ROLL" : num(recorder.countInRemaining) > 0 ? `COUNT-IN ${Math.ceil(num(recorder.countInRemaining))}` : str(recorder.status, "stopped").toUpperCase()}</strong></div>
                <div><span className="muted">PROJECT</span><strong>{str(recorder.projectName, "NONE")}</strong></div>
                <div><span className="muted">PLAYHEAD</span><strong>{recorderTime(position)} / {recorderTime(duration)}</strong></div>
                <div><span className="muted">FREE</span><strong>{bytes(num(recorder.freeBytes))}</strong></div>
                <div><span className="muted">REMAINING</span><strong>{num(recorder.remainingSeconds) > 0 ? `${Math.floor(num(recorder.remainingSeconds) / 60)}m` : "—"}</strong></div>
                <div><span className="muted">WRITE</span><strong>{Math.trunc(num(recorder.writeKbps))} KB/s</strong></div>
            </section>

            {(str(recorder.error) || str(recorder.warning) || num(recorder.droppedBlocks) > 0) && (
                <div className="error-banner" role="status">{str(recorder.error) || (num(recorder.droppedBlocks) > 0
                    ? `${Math.trunc(num(recorder.droppedBlocks))} recording blocks were dropped. The take may contain silent gaps; live guitar processing continued.`
                    : str(recorder.warning))}</div>
            )}
            {arr(recorder.recoveredFiles).length > 0 && (
                <div className="error-banner">Recovered interrupted WAV data: {arr(recorder.recoveredFiles).map(String).join(", ")}</div>
            )}
            {str(recorder.status) === "rendering" && <div className="error-banner" role="status">
                Preparing/rendering audio · {num(recorder.renderProgress).toFixed(0)}%. STOP cancels.
                <button type="button" className="btn" onClick={() => void stop()}>CANCEL RENDER</button>
            </div>}
            {(num(recorder.engineCpuLoad) > .85 || num(recorder.queueLevel) >= .75 || num(recorder.playbackUnderruns) > 0) && <div className="error-banner" role="status">
                Recorder resources are tight. Stop recording before changing the mix; consider freezing insert-heavy tracks or bouncing finished parts, and check storage speed.
            </div>}
            {bool(recorder.exporting) && <div className="error-banner" role="status">Exporting {num(recorder.exportBatchTotal) > 0 ? `track ${num(recorder.exportBatchIndex)} / ${num(recorder.exportBatchTotal)}` : "audio / project"} · {num(recorder.exportProgress).toFixed(0)}%
                <button type="button" className="btn" onClick={() => void command("export/cancel")}>CANCEL EXPORT</button>
            </div>}
            {Array.isArray(obj(settings.audition).tracks) && <div className="error-banner" role="status">
                Take audition is active. End it to restore the previous mix and loop.
                <button type="button" className="btn" onClick={() => void command("production/take-audition-end")}>END AUDITION</button>
            </div>}
            {bool(recorder.calibrationMonitorHeld) && !bool(recorder.calibrating) && <div className="error-banner">
                Disconnect the loopback cable before restoring guitar monitoring.
                <button type="button" className="btn" onClick={() => void command("calibration/release")}>RESTORE INPUT</button>
            </div>}

            <section className={`recorder-playback${page === "edit" ? " recorder-playback-compact" : ""}`}>
                <button type="button" className={`btn btn-danger${recording ? " btn-active" : ""}`} disabled={!recording && (busy || bool(recorder.exporting) || importingAudio || bool(settings.isTemplate))}
                    onClick={() => void (recording ? command("record/stop") : record())}>{recording ? "STOP + SAVE" : str(recorder.projectId) ? "RECORD" : "QUICK RECORD"}</button>
                <button type="button" className={`btn btn-accent${playbackStatus === "playing" ? " btn-active" : ""}`}
                    disabled={busy || (duration <= 0 && !loop.enabled)}
                    onClick={() => void command(playbackStatus === "playing" ? "playback/pause" : "playback/play")}>
                    {playbackStatus === "playing" ? "PAUSE" : playbackStatus === "paused" ? "RESUME" : "PLAY"}
                </button>
                <button type="button" className="btn" onClick={() => void stop()}>STOP</button>
                {page !== "edit" && <><CommitRange label="Recorder playhead" min={0} max={Math.max(beatSeconds * beats * 4, duration, position)} step={0.01} value={Math.max(0, position)}
                    disabled={busy} onCommit={(seconds) => void command("playback/seek", { frame: Math.round(seconds * sampleRate) })} />
                <span>{recorderTime(position)}</span></>}
                {desktop && <button type="button" className={`btn${bool(engine.transport.metronomeEnabled) ? " btn-active" : ""}`}
                    onClick={() => void toggleMetronome()}>CLICK {bool(engine.transport.metronomeEnabled) ? "ON" : "OFF"}</button>}
            </section>
            {bool(recorder.canRetry) && !busy && <div className="recorder-button-group recorder-take-review">
                <span className="muted">Recording saved.</span><button type="button" className="btn" onClick={() => void command("record/keep")}>KEEP</button>
                <button type="button" className="btn" onClick={() => void command("record/retry")}>RETRY</button>
            </div>}

            {recordingOptions}

            {page === "record" && <section className="recorder-tab panel stack">
                {!str(recorder.projectId) ? (
                    <div className="recorder-empty">
                        <strong>CREATE OR OPEN A PROJECT</strong>
                        <span className="muted">A project holds your tracks, takes and non-destructive edits.</span>
                        <button type="button" className="btn btn-accent" onClick={() => setProjectPicker(true)}>PROJECT FILES</button>
                    </div>
                ) : <>
                    {(desktop || backingLoaded) && <div className="recorder-main-actions">
                        <button type="button" className="btn btn-accent" disabled={busy || !backingLoaded || loop.enabled}
                            onClick={() => void startRecord(true)}>RECORD WITH BACKING</button>
                        <span className="muted">{backingLoaded
                            ? `Backing ready: ${str(recorder.backingName, "loaded track")}. This starts it from the beginning and saves guitar plus backing as separate stems.`
                            : "Load a song in BACKING TRACKS to enable synchronized recording. Processed Input records an instrument or microphone after the effects chain."}</span>
                    </div>}
                    {desktop ? <><div className="recorder-add-row">
                        {sources.map((source) => <button type="button" className="btn" key={str(source.id)} disabled={busy || !bool(source.available)}
                            onClick={() => addTrack(str(source.id))}>+ {newTrackLabels[str(source.id)] ?? str(source.id).toUpperCase()}</button>)}
                    </div>
                    <button type="button" className="btn" disabled={busy || tracks.length > 14} onClick={() => void command("track/template")}>+ DRY / WET GUITAR PAIR</button></> : <select className="recorder-touch-add-track" aria-label="Add recording track" value="" disabled={busy || tracks.length >= 16} onChange={(event) => {
                        if (event.target.value === "pair") void command("track/template");
                        else if (event.target.value) addTrack(event.target.value);
                    }}><option value="">+ Add a recording track…</option>
                        {sources.map((item) => <option key={str(item.id)} value={str(item.id)} disabled={!bool(item.available)}>{sourceLabels[str(item.id)]}</option>)}
                        <option value="pair" disabled={tracks.length > 14}>Paired dry / wet guitar</option>
                    </select>}
                    <div className="recorder-source-meters">{["raw", "processed", "master"].map((source) => <label key={source}>
                        <span>{sourceLabels[source]}</span><meter min={0} max={1} value={num(obj(recorder.meters)[source])} />
                        {num(obj(recorder.meters)[source]) >= 1 && <strong>CLIP</strong>}
                    </label>)}</div>
                    <div className="recorder-track-list">
                        {tracks.length === 0 && <span className="muted">Add a source track, then arm it to record.</span>}
                        {tracks.map((track) => <div className="recorder-track" key={str(track.id)}>
                            <button type="button" className={`btn recorder-arm${bool(track.armed) ? " btn-danger btn-active" : ""}`} disabled={busy}
                                onClick={() => void updateTrack(track, { armed: !bool(track.armed) })}>{bool(track.armed) ? "ARMED" : "ARM"}</button>
                            <div><strong>{str(track.name)}</strong><small className="muted">{sourceLabels[str(track.source)] ?? str(track.source)}</small></div>
                            <span className="muted">{objects(track.clips).length} CLIP{objects(track.clips).length === 1 ? "" : "S"}</span>
                            {desktop ? <>
                            <button type="button" className="btn" disabled={busy} onClick={() => void renameTrack(track)}>RENAME</button>
                            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setDeleteTrack(str(track.id))}>DELETE</button>
                            </> : <details className="recorder-touch-track-actions"><summary>Track</summary><div>
                                <button type="button" className="btn" disabled={busy} onClick={() => void renameTrack(track)}>RENAME</button>
                                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setDeleteTrack(str(track.id))}>DELETE</button>
                            </div></details>}
                        </div>)}
                    </div>
                </>}
            </section>}

            {page === "mix" && <section className="recorder-tab panel recorder-mixer">
                {desktop && !mixerWindow && <button type="button" className="btn" onClick={() => {
                    const url = new URL(window.location.pathname, window.location.origin); url.searchParams.set("recorderWindow", "mix");
                    window.open(url.toString(), "pimfx-recorder-mixer", "popup,width=1100,height=750");
                }}>OPEN MIXER WINDOW</button>}
                {tracks.length === 0 && <span className="muted">Add tracks on the RECORD page first.</span>}
                {tracks.map((track) => <div className="recorder-strip" key={str(track.id)}>
                    <strong>{str(track.name)}</strong><small className="muted">{str(obj(track.options).freezeTarget) ? "FROZEN SOURCE · USE RENDER STRIP" : sourceLabels[str(track.source)]}</small>
                    <meter aria-label={`${str(track.name)} peak`} min={0} max={1} value={num(track.peak)} />
                    {num(track.peak) >= 1 && <small className="recorder-clip-alert">CLIPPING</small>}
                    <div className="recorder-strip-buttons">
                        <button type="button" className={`btn${bool(track.muted) ? " btn-active" : ""}`} disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !!str(obj(track.options).freezeTarget)}
                            onClick={() => void updateTrack(track, { muted: !bool(track.muted) })}>MUTE</button>
                        <button type="button" className={`btn${bool(track.solo) ? " btn-active" : ""}`} disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !!str(obj(track.options).freezeTarget)}
                            onClick={() => void updateTrack(track, { solo: !bool(track.solo) })}>SOLO</button>
                    </div>
                    <label className="field"><span>LEVEL</span><CommitRange label={`${str(track.name)} level`} min={0} max={1.5} step={0.01}
                        value={num(track.level, 1)} disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !!str(obj(track.options).freezeTarget)}
                        onCommit={(level) => void updateTrack(track, { level })} /></label>
                    <label className="field"><span>PAN</span><CommitRange label={`${str(track.name)} pan`} min={-1} max={1} step={0.01}
                        value={num(track.pan)} disabled={["finalizing", "rendering"].includes(str(recorder.status)) || !!str(obj(track.options).freezeTarget)}
                        onCommit={(pan) => void updateTrack(track, { pan })} /></label>
                    <button type="button" className="btn" disabled={busy || objects(track.clips).length === 0}
                        onClick={() => { window.location.href = `/api/recorder/export?kind=stem&track=${encodeURIComponent(str(track.id))}`; }}>EXPORT STEM</button>
                </div>)}
                {desktop && [...objects(settings.buses), ({ id: "master", name: "Recorder master", level: num(settings.masterLevel, 1) } as JsonObject)].map((bus) => <div className="recorder-strip recorder-bus-strip" key={str(bus.id)}>
                    <strong>{str(bus.name)}</strong><small className="muted">{str(bus.id) === "master" ? "MASTER" : "GROUP / RETURN BUS"}</small>
                    <meter min="0" max="1" value={str(bus.id) === "master" ? num(recorder.masterPlaybackPeak) : num(obj(recorder.busPeaks)[str(bus.id)])} />
                    {(str(bus.id) === "master" ? num(recorder.masterPlaybackPeak) : num(obj(recorder.busPeaks)[str(bus.id)])) >= 1 && <small className="recorder-clip-alert">CLIPPING</small>}
                    <CommitRange label={str(bus.name) + " level"} min={0} max={1.5} step={.01} value={num(bus.level, 1)} disabled={busy}
                        onCommit={(level) => void command("production/strip-update", { id: str(bus.id), level })} />
                    {str(bus.id) !== "master" && <div className="recorder-strip-buttons">
                        <button type="button" className={"btn" + (bool(bus.muted) ? " btn-active" : "")} disabled={busy} onClick={() => void command("production/strip-update", { id: str(bus.id), muted: !bool(bus.muted) })}>MUTE</button>
                        <button type="button" className={"btn" + (bool(bus.solo) ? " btn-active" : "")} disabled={busy} onClick={() => void command("production/strip-update", { id: str(bus.id), solo: !bool(bus.solo) })}>SOLO</button>
                    </div>}
                </div>)}
            </section>}

            {page === "edit" && <section className={`recorder-tab panel recorder-editor tools-${desktop && toolsOpen ? toolsDock : "closed"}`}
                style={{ "--recorder-track-height": `${trackHeight}px` } as import("react").CSSProperties}>
                {desktop ? editorControls : <>
                    <div className="recorder-touch-edit-bar">
                        <button type="button" className="btn" onClick={() => setTouchEditOpen(true)}>EDIT CONTROLS</button>
                        <button type="button" className="btn" aria-label="Zoom out" disabled={zoom <= MIN_RECORDER_ZOOM} onClick={() => setZoom(Math.max(MIN_RECORDER_ZOOM, zoom / 2))}>−</button>
                        <button type="button" className="btn" aria-label="Zoom in" disabled={zoom >= MAX_RECORDER_ZOOM} onClick={() => setZoom(Math.min(MAX_RECORDER_ZOOM, zoom * 2))}>+</button>
                        <button type="button" className="btn" disabled={busy || !rangeValid || !rangeIds.length} onClick={() => void command("selection/crop", selectionPayload)}>CROP</button>
                        <button type="button" className={`btn${loop.enabled ? " btn-active" : ""}`} aria-label="Loop S–E" aria-pressed={loop.enabled} disabled={loopBusy || !str(recorder.projectId) || (!loop.enabled && !rangeValid)} onClick={loopRange}>LOOP {loop.enabled ? "ON" : "OFF"}</button>
                    </div>
                    <div className="recorder-touch-selection-summary"><span>{selected ? str(selected.clip.name) || str(selected.track.name) : "Tap a clip to edit"}</span><output>S {recorderTime(range[0])} · E {recorderTime(range[1])}</output></div>
                    <small className="muted recorder-touch-drag-help">Hold a clip to drag it between tracks · swipe to scroll</small>
                </>}
                {!desktop && focusClip && selected ? <div className="recorder-focused-wave"><WaveformTimeline peaks={arr(selected.clip.waveform)}
                    duration={num(selected.clip.length) / sampleRate} position={Math.max(0, position - num(selected.clip.start) / sampleRate)}
                    onSeek={busy ? undefined : (seconds) => void command("playback/seek", { frame: num(selected.clip.start) + Math.round(seconds * sampleRate) })} /></div>
                    : <RecorderTimeline projectId={str(recorder.projectId)} tracks={tracks} rate={sampleRate} duration={duration} position={position}
                    bpm={bpm} beats={beats} beatUnit={beatUnit} desktop={desktop} busy={loopBusy} playing={playbackStatus === "playing"} selected={selectedClip} zoom={zoom} snap={snapSeconds}
                    revision={num(recorder.revision)} fitRequest={fitRequest}
                    onRangeCommit={commitRange} onPositionPreview={setPreviewPosition}
                    loop={loop} onSelect={chooseClip} onSelection={chooseClips} selectedIds={selectedClips} tool={tool} range={range} onRange={setRange}
                    onContext={(id, x, y) => { chooseClip(id); setContext({ id, x, y }); }} onZoom={setZoom}
                    dropouts={objects(settings.dropouts)} markers={objects(settings.markers)} onSeek={(seconds) => void command("playback/seek", { frame: Math.round(seconds * sampleRate) })}
                    onEdit={(operation, payload) => void (operation.startsWith("selection/") ? command(operation, payload) : edit(operation, payload))} onTrack={(track, patch) => void updateTrack(track, patch)} />}
                {desktop && toolsOpen && <RecorderTools recorder={recorder} tracks={tracks} ids={selectedClips.length ? selectedClips : selected ? [selectedClip] : []}
                    onIds={chooseClips} range={range} onRange={commitRange} rate={sampleRate} position={position} disabled={loopBusy}
                    dock={toolsDock} onDock={setToolsDock} trackHeight={trackHeight} onHeight={setTrackHeight} mixerWindow={mixerWindow} command={command} />}
                {desktop && clipInspector}
                {desktop && <details className="recorder-shortcuts"><summary>Keyboard &amp; mouse help</summary>
                    <small className="muted">Wheel: zoom · Shift-wheel: scroll · Space: play/pause · R: record · S: split at playhead · Ctrl/Cmd Z: undo · Ctrl/Cmd Shift Z: redo · Ctrl/Cmd D: duplicate S–E at E · Ctrl/Cmd C/X/V: copy/cut/paste S–E at S · Delete: remove S–E · Shift-drag clip: keep time · Alt-drag: bypass snap · Escape: cancel drag · Ctrl/Cmd+Shift-drag take: comp range</small>
                </details>}
            </section>}

            {page === "files" && <section className="recorder-tab panel stack">
                <div className="row recorder-file-actions">
                    <button type="button" className="btn" disabled={busy || importingAudio || !str(recorder.projectId) || tracks.length >= 16 || playbackStatus === "playing"} onClick={() => uploadInput.current?.click()}>IMPORT AUDIO FILE</button>
                    <button type="button" className="btn" disabled={busy || importingAudio || !str(recorder.projectId) || tracks.length >= 16 || playbackStatus === "playing"} onClick={() => setAudioPicker(true)}>IMPORT FROM PI LIBRARY</button>
                    <label className="field"><span>IMPORT AT</span><select value={importPlacement} onChange={(event) => setImportPlacement(event.target.value)}>
                        <option value="playhead">Playhead</option><option value="start">Project start</option><option value="timestamp">Broadcast WAV timestamp</option>
                    </select></label>
                    <button type="button" className="btn btn-accent" disabled={busy} onClick={() => setProjectPicker(true)}>PROJECT FILES</button>
                </div>
                <div className="recorder-button-group">{[{ label: "SAVE AS…", open: true, asTemplate: false }, { label: "DUPLICATE PROJECT…", open: false, asTemplate: false }, { label: "SAVE TEMPLATE…", open: false, asTemplate: true }].map((action) => <button key={action.label} type="button" className="btn" disabled={busy || bool(recorder.exporting) || !str(recorder.projectId)} onClick={async () => {
                    const name = await askText(action.asTemplate ? "Template name" : "New project name", str(recorder.projectName) + (action.asTemplate ? " Template" : " Copy"));
                    if (name?.trim()) await command("project/duplicate", { name: name.trim(), open: action.open, asTemplate: action.asTemplate });
                }}>{action.label}</button>)}</div>
                <details><summary>Project notes &amp; tuning</summary>
                    <label className="field"><span>TUNING</span><input key={`tuning-${str(settings.tuning)}`} maxLength={128} defaultValue={str(settings.tuning)} disabled={busy} onBlur={(event) => { if (event.target.value !== str(settings.tuning)) void updateSettings({ tuning: event.target.value }); }} /></label>
                    <label className="field"><span>RECORDING NOTES</span><textarea key={`notes-${str(settings.notes)}`} maxLength={4096} rows={4} defaultValue={str(settings.notes)} disabled={busy} onBlur={(event) => { if (event.target.value !== str(settings.notes)) void updateSettings({ notes: event.target.value }); }} /></label>
                </details>
                <RecorderExportTools recorder={recorder} tracks={tracks} rate={sampleRate} range={range} disabled={busy} />
                <span className="muted">Projects keep their tracks, takes and project file together in separate folders under recordings/.</span>
            </section>}

            {str(obj(recorder.automationPass).token) && <div className="recorder-automation-pass-banner" role="status">
                Automation {str(obj(recorder.automationPass).mode)} · {str(obj(recorder.automationPass).target)}. Finish or Cancel before other edits.
                <button type="button" className="btn" onClick={() => void command("automation/perform", { phase: "finish", token: str(obj(recorder.automationPass).token) })}>FINISH PASS</button>
                <button type="button" className="btn" onClick={() => void command("automation/perform", { phase: "cancel", token: str(obj(recorder.automationPass).token) })}>CANCEL PASS</button>
                {str(obj(recorder.automationPass).error) && <strong role="alert">{str(obj(recorder.automationPass).error)}</strong>}
            </div>}
            {audioPicker && <LibraryItemPicker engine={engine} run={run} kind="recording" itemType="file"
                title="IMPORT AUDIO · WAV" useLabel="IMPORT TO PROJECT" onClose={() => setAudioPicker(false)} onUse={(item) => {
                    setAudioPicker(false); void command("import-audio", { path: str(item.path), name: str(item.name), placement: importPlacement });
                }} />}
            {projectPicker && <RecorderProjects recorder={recorder} disabled={busy || bool(recorder.exporting)} command={command}
                onTemplate={(source) => { void (async () => {
                    const name = await askText("New project from template", "New Recording"); if (!name?.trim()) return;
                    await run(async () => { await engine.client.request("recorder/project/duplicate", { source, name: name.trim(), open: true, projectId: str(recorder.projectId), revision: num(recorder.revision) }); setProjectPicker(false); setPage("edit"); });
                })(); }}
                onClose={() => setProjectPicker(false)} onNew={() => { void (async () => {
                    const name = await askText("Recording project name", "New Recording"); if (!name?.trim()) return;
                    await run(async () => { await engine.client.request("recorder/project/new", { name: name.trim() }); setProjectPicker(false); setPage("record"); });
                })(); }}
                onOpen={(id) => { void run(async () => { await engine.client.request("recorder/project/open", { id }); setProjectPicker(false); setPage("edit"); }); }}
                onDelete={(id) => { setProjectPicker(false); setDeleteProject(id); }} />}

            {deleteTrack && <ConfirmDialog title="REMOVE TRACK?" body="Remove this track from the arrangement? Undo can restore it. Source recordings stay in the project."
                confirmLabel="DELETE" danger onCancel={() => setDeleteTrack("")} onConfirm={() => {
                    const id = deleteTrack; setDeleteTrack(""); void command("track/delete", { id, confirmed: true });
                }} />}
            {deleteProject && <ConfirmDialog title="DELETE RECORDING PROJECT?" body={`Delete “${deleteProject}” and all of its recorded audio from this Pi?`}
                confirmLabel="DELETE" danger onCancel={() => setDeleteProject("")} onConfirm={() => {
                    const id = deleteProject; setDeleteProject(""); void command("project/delete", { id, confirmed: true });
                }} />}
            {deleteClip && <ConfirmDialog title="DELETE CLIP?" body="Remove this whole clip and its grouped partners from the timeline? Source takes remain on disk."
                confirmLabel="DELETE" danger onCancel={() => setDeleteClip("")} onConfirm={() => {
                    const id = deleteClip; setDeleteClip(""); chooseClips([]); void command("selection/delete", { ids: [id] });
                }} />}
            {context && selected && <div role="menu" aria-label="Whole clip actions" className="recorder-context-menu" tabIndex={-1}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Escape") { event.preventDefault(); setContext(undefined); contextTrigger.current?.focus(); return; }
                    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
                    buttons[next]?.focus();
                }}
                style={{ left: Math.max(8, Math.min(context.x, window.innerWidth - 230)), top: Math.max(8, Math.min(context.y, window.innerHeight - (desktop ? 330 : 460))) }}>
                <button role="menuitem" className="btn" type="button" onClick={() => { setClipPropertiesOpen(true); if (!desktop) setTouchEditOpen(true); setContext(undefined); }}>Clip properties</button>
                <button role="menuitem" className="btn" type="button" disabled={busy} onClick={() => {
                    setLoop(num(selected.clip.start) / sampleRate, (num(selected.clip.start) + num(selected.clip.length)) / sampleRate); setContext(undefined);
                }}>Loop whole clip</button>
                {["duplicate", "reverse", "normalize", "link", "unlink", "crossfade"].map((operation) => <button role="menuitem" className="btn" type="button" key={operation} disabled={busy || bool(selected.clip.locked)}
                    onClick={() => { setContext(undefined); void command(`selection/${operation}`, { ids: [context.id] }); }}>{({ duplicate: "Duplicate whole clip", link: "Create linked repeat", unlink: "Unlink repeat", crossfade: "Crossfade overlaps", reverse: "Reverse clip", normalize: "Normalize clip" } as Record<string, string>)[operation]}</button>)}
                <button role="menuitem" className="btn btn-danger" type="button" disabled={busy || bool(selected.clip.locked)} onClick={() => { setDeleteClip(context.id); setContext(undefined); }}>Delete whole clip</button>
            </div>}
        </div>
    );
}
