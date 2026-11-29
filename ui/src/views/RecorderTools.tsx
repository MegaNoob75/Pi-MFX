import { useEffect, useRef, useState, type PointerEvent } from "react";
import { arr, bool, num, obj, objects, str, type JsonObject } from "../json";
import { askText } from "../keyboard/ask";
import { ConfirmDialog } from "./ConfirmDialog";
import { RecorderProduction } from "./RecorderProduction";
import { RecorderAudioTools } from "./RecorderAudioTools";
import { RecorderAutomationTools } from "./RecorderAutomationTools";
import { RecorderMixTools } from "./RecorderMixTools";
import { readRecorderPanelSizes, recorderWorkspaceKey, type RecorderDock } from "./recorderWorkspace";

type Props = {
    recorder: JsonObject; tracks: JsonObject[]; ids: string[]; onIds: (ids: string[]) => void;
    range: [number, number]; onRange: (range: [number, number]) => void;
    rate: number; position: number; disabled: boolean; dock: RecorderDock; onDock: (dock: RecorderDock) => void;
    trackHeight: number; onHeight: (height: number) => void; mixerWindow: boolean;
    command: (name: string, payload?: JsonObject) => Promise<void>;
};

export function RecorderTools({ recorder, tracks, ids, onIds, range, onRange, rate, position, disabled, dock, onDock, trackHeight, onHeight, mixerWindow, command }: Props) {
    const settings = obj(recorder.settings), tools = obj(recorder.tools);
    const [query, setQuery] = useState("");
    const [clean, setClean] = useState(false);
    const [snapshot, setSnapshot] = useState("");
    const [media, setMedia] = useState("");
    const [markerId, setMarkerId] = useState("");
    const [trackId, setTrackId] = useState("");
    const [sendLoop, setSendLoop] = useState<{ id: string; name: string }>();
    const search = useRef<HTMLInputElement>(null);
    const panel = useRef<HTMLElement>(null);
    const [panelSizes, setPanelSizes] = useState(() => readRecorderPanelSizes(mixerWindow));
    const latestPanelSizes = useRef(panelSizes);
    latestPanelSizes.current = panelSizes;
    const resize = useRef<{ pointer: number; origin: number; size: number; dock: RecorderDock }>();
    useEffect(() => {
        const timer = window.setTimeout(() => {
            try { localStorage.setItem(recorderWorkspaceKey(mixerWindow) + ".panelSizes", JSON.stringify(panelSizes)); } catch { /* Keep session sizes. */ }
        }, 150);
        return () => window.clearTimeout(timer);
    }, [panelSizes, mixerWindow]);
    useEffect(() => () => {
        try { localStorage.setItem(recorderWorkspaceKey(mixerWindow) + ".panelSizes", JSON.stringify(latestPanelSizes.current)); } catch { /* Keep session sizes. */ }
    }, [mixerWindow]);
    const setPanelSize = (value: number, edge = dock) => setPanelSizes((sizes) => ({
        ...sizes, [edge]: Math.max(edge === "bottom" ? 120 : 240, Math.min(640, value))
    }));
    const beginResize = (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !event.isPrimary || !panel.current) return;
        event.preventDefault();
        const rect = panel.current.getBoundingClientRect();
        resize.current = { pointer: event.pointerId, origin: dock === "bottom" ? event.clientY : event.clientX,
            size: dock === "bottom" ? rect.height : rect.width, dock };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveResize = (event: PointerEvent<HTMLDivElement>) => {
        const drag = resize.current; if (!drag || drag.pointer !== event.pointerId) return;
        const delta = (drag.dock === "bottom" ? event.clientY : event.clientX) - drag.origin;
        setPanelSize(drag.size + (drag.dock === "left" ? delta : -delta), drag.dock);
    };
    const endResize = (event: PointerEvent<HTMLDivElement>) => {
        if (resize.current?.pointer !== event.pointerId) return;
        resize.current = undefined;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    const project = str(recorder.projectId);
    useEffect(() => { setSnapshot(""); setMedia(""); setTrackId(""); setMarkerId(""); setClean(false); setSendLoop(undefined); }, [project]);
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !document.querySelector("[role=dialog]")) {
                event.preventDefault(); search.current?.focus();
            }
        };
        window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
    }, []);
    const setting = (patch: JsonObject) => command("project/settings", patch);
    const selected = tracks.flatMap((track) => objects(track.clips).filter((clip) => ids.includes(str(clip.id))));
    const edit = (operation: string, patch: JsonObject = {}) => command(`selection/${operation}`, {
        ids, start: Math.round(range[0] * rate), end: Math.round(range[1] * rate), ...patch
    });
    const numeric = (label: string, key: string, fallback: number, min: number, max: number, scale = 1) => <label className="field" key={key}>
        <span>{label}</span><input key={`${key}-${num(settings[key], fallback)}`} type="number" min={min} max={max} step="any"
            defaultValue={num(settings[key], fallback) / scale} disabled={disabled}
            onBlur={(event) => { const value = Number(event.target.value) * scale; if (event.target.value.trim() && Number.isFinite(value) && value !== num(settings[key], fallback)) void setting({ [key]: value }); }} />
    </label>;
    const actions: { name: string; run: () => void; needsClips?: boolean; needsRange?: boolean; oneClip?: boolean }[] = [
        ...["group", "ungroup", "reverse", "normalize", "zero-cross", "crossfade", "unlink"].map((operation) => ({
            name: ({ group: "Group clips", ungroup: "Ungroup clips", reverse: "Reverse clips", normalize: "Normalize clips", "zero-cross": "Find zero crossings", crossfade: "Crossfade overlaps", unlink: "Unlink repeats" } as Record<string, string>)[operation] ?? operation,
            run: () => { void edit(operation); }, needsClips: true
        })),
        { name: "Duplicate whole selected clips", needsClips: true, run: () => { void edit("duplicate", { delta: range[1] > range[0] ? Math.round((range[1] - range[0]) * rate) : Math.max(...selected.map((c) => num(c.start) + num(c.length))) - Math.min(...selected.map((c) => num(c.start))) }); } },
        { name: "Create linked repeat", needsClips: true, run: () => { void edit("link"); } },
        { name: "Ripple range · ALL tracks", needsRange: true, run: () => { void edit("ripple-delete", { ids: [] }); } },
        { name: "Insert silence · ALL tracks", needsRange: true, run: () => { void edit("silence", { ids: [], duration: Math.round((range[1] - range[0]) * rate) }); } },
        { name: "Render loop to muted track", run: () => { void command("project/render-loop", range[1] > range[0] ? { start: Math.round(range[0] * rate), end: Math.round(range[1] * rate) } : {}); } },
        { name: "Stop rehearsal at loop end / next bar", run: () => { void command("playback/stop-quantized"); } },
        { name: "Add paired dry/wet tracks", run: () => { void command("track/template"); } },
        { name: "Add named marker at playhead", run: () => { void askText("Marker name", "New marker").then((name) => name?.trim() ? setting({ markers: [...objects(settings.markers), { name: name.trim(), frame: Math.round(Math.max(0, position) * rate) }] }) : undefined); } },
        { name: "Import saved looper phrase", run: () => { void askText("Saved loop filename", "").then((name) => name?.trim() ? command("import-looper", { name: name.trim() }) : undefined); } },
        { name: "Send selected clip to looper", needsClips: true, oneClip: true, run: () => { void askText("New saved loop name", "Recorder phrase").then((name) => { if (name?.trim()) setSendLoop({ id: ids[0], name: name.trim() }); }); } }
    ];
    const rangeValid = Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] >= 0 && range[1] > range[0];
    return <aside className={"recorder-tools dock-" + dock} ref={panel}
        style={dock === "bottom" ? { height: panelSizes.bottom } : { width: panelSizes[dock] }}>
        <div className="recorder-tools-resize-edge" role="separator" tabIndex={0}
            aria-label="Resize workspace tools" aria-orientation={dock === "bottom" ? "horizontal" : "vertical"}
            aria-valuemin={dock === "bottom" ? 120 : 240} aria-valuemax={640} aria-valuenow={panelSizes[dock]}
            data-recorder-help="Drag this frame edge to resize the tools dock. Arrow keys resize it too. Each docking position remembers its own size."
            onPointerDown={beginResize} onPointerMove={moveResize} onPointerUp={endResize}
            onPointerCancel={endResize} onLostPointerCapture={endResize} onKeyDown={(event) => {
                const horizontal = dock !== "bottom";
                if (!(horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]).includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                const positive = dock === "left" ? event.key === "ArrowRight" : horizontal ? event.key === "ArrowLeft" : event.key === "ArrowUp";
                setPanelSize(panelSizes[dock] + (positive ? 16 : -16));
            }} />
        <div className="recorder-tools-content">
        <div className="recorder-tool-heading"><strong>WORKSPACE TOOLS</strong>
            <select aria-label="Dock tools panel" value={dock} onChange={(event) => onDock(event.target.value as RecorderDock)}>
                <option value="right">Dock right</option><option value="left">Dock left</option><option value="bottom">Dock below</option>
            </select>
        </div>
        <input ref={search} aria-label="Find recorder command" placeholder="Find a tool… Ctrl/Cmd K" value={query} onChange={(event) => setQuery(event.target.value)} />
        <ul className="recorder-tool-actions" aria-label="Recorder commands">{actions.filter((action) => action.name.toLowerCase().includes(query.toLowerCase())).map((action) => {
            const unavailable = disabled ? "Finish recording first." : !project ? "Open or create a project."
                : action.needsClips && !selected.length ? "Select a clip first."
                : action.oneClip && selected.length !== 1 ? "Select exactly one clip."
                : action.needsRange && !rangeValid ? "Select a nonempty time range." : "";
            return <li key={action.name}><button className="recorder-tool-command" type="button" disabled={!!unavailable}
                title={unavailable || undefined} onClick={action.run}>{action.name}</button></li>;
        })}</ul>
        {query && !actions.some((action) => action.name.toLowerCase().includes(query.toLowerCase())) && <p className="muted">No matching commands.</p>}
        {!query && <>
            <RecorderProduction recorder={recorder} tracks={tracks} ids={ids} onIds={onIds}
                range={range} onRange={onRange} rate={rate} position={position} disabled={disabled} command={command} />
            <RecorderAudioTools recorder={recorder} ids={ids} rate={rate} disabled={disabled} command={command} />
            <RecorderAutomationTools recorder={recorder} tracks={tracks} range={range} rate={rate} position={position} disabled={disabled} command={command} />
            <RecorderMixTools recorder={recorder} tracks={tracks} disabled={disabled} command={command} />
            <details><summary>Select multiple clips</summary>
                <label className="field"><span>CLIPS · CTRL/CMD CLICK TO SELECT MORE</span><select multiple size={4} value={ids}
                    onChange={(event) => onIds(Array.from(event.target.selectedOptions, (option) => option.value))}>
                    {tracks.map((track) => <optgroup key={str(track.id)} label={str(track.name)}>{objects(track.clips).map((clip) => <option key={str(clip.id)} value={str(clip.id)}>{str(clip.name) || str(clip.id)}</option>)}</optgroup>)}
                </select></label>
                <p className="muted">Use the blue S and orange E handles or the precise Start/End fields above the timeline. Range actions share those boundaries.</p>
            </details>
            <details><summary>Recording &amp; monitoring</summary><div className="recorder-tools-grid">
                <label className="field"><span>RECORDING FORMAT</span><select disabled={disabled} value={str(settings.recordingFormat, "pcm16")} onChange={(event) => void setting({ recordingFormat: event.target.value })}>
                    <option value="pcm16">16-bit PCM</option><option value="pcm24">24-bit PCM</option><option value="float32">32-bit float</option></select></label>
                <label className="field"><span>EXPORT FORMAT</span><select disabled={disabled} value={str(settings.exportFormat, str(settings.recordingFormat, "pcm16"))} onChange={(event) => void setting({ exportFormat: event.target.value })}>
                    <option value="pcm16">16-bit PCM</option><option value="pcm24">24-bit PCM</option><option value="float32">32-bit float</option></select></label>
                <label className="field"><span>INPUT MONITOR</span><select disabled={disabled} value={str(settings.monitor, "auto")} onChange={(event) => void setting({ monitor: event.target.value })}>
                    <option value="auto">Auto</option><option value="on">On</option><option value="off">Off · hardware monitoring</option></select></label>
                {numeric("PRE-ROLL (bars)", "preRollBars", 0, 0, 4)}
                {numeric("POST-ROLL (seconds)", "postRollSeconds", 0, 0, 10)}
                {numeric("LATENCY COMPENSATION (ms)", "latencyFrames", 0, 0, 2000, rate / 1000)}
                {numeric("CLICK LEVEL", "clickLevel", 1, 0, 2)}
                {numeric("OVERDUB FEEDBACK", "overdubFeedback", 1, 0, 1)}
                <label className="field"><span>CLICK SUBDIVISION</span><select disabled={disabled} value={num(settings.clickSubdivision, 1)} onChange={(event) => void setting({ clickSubdivision: Number(event.target.value) })}>
                    {[1, 2, 4].map((n) => <option key={n} value={n}>{n} per beat</option>)}</select></label>
                <label><input type="checkbox" checked={bool(settings.clickRecordingOnly)} disabled={disabled} onChange={(event) => void setting({ clickRecordingOnly: event.target.checked })} /> Click only while recording</label>
                <label><input type="checkbox" checked={bool(settings.quantizedLoop)} disabled={disabled} onChange={(event) => void setting({ quantizedLoop: event.target.checked })} /> Switch loops at next bar</label>
            </div></details>
            <details><summary>Latency measurement</summary>
                <p className="muted">Stop backing, drums, and looper. Connect a line output to the selected line input and mute the strings. A quiet test pulse measures the round-trip delay; input monitoring is muted during measurement. Float recording cannot recover clipping at the hardware input.</p>
                <button className="btn" type="button" disabled={disabled || !project || bool(recorder.calibrating)} onClick={() => void command("calibration/start")}>MEASURE LATENCY</button>
                {bool(recorder.calibrating) && <button className="btn" type="button" onClick={() => void command("calibration/cancel")}>CANCEL</button>}
                <output>{bool(obj(recorder.calibration).valid) ? `${num(obj(recorder.calibration).milliseconds).toFixed(2)} ms measured` : str(obj(recorder.calibration).error)}</output>
                {bool(recorder.calibrationMonitorHeld) && !bool(recorder.calibrating) && <>
                    <p className="muted">Input monitoring remains muted. Disconnect the loopback cable before restoring it.</p>
                    <button className="btn" type="button" onClick={() => void command("calibration/release")}>CABLE DISCONNECTED · RESTORE INPUT</button>
                </>}
            </details>
            <details><summary>Track configuration</summary>
                <select aria-label="Configure track" value={trackId} onChange={(event) => setTrackId(event.target.value)}><option value="">Choose track</option>{tracks.map((track) => <option key={str(track.id)} value={str(track.id)}>{str(track.name)}</option>)}</select>
                {tracks.filter((track) => str(track.id) === trackId).map((track) => <div key={trackId} className="recorder-tools-grid">
                    <label><input type="checkbox" checked={bool(obj(track.options).mono, str(track.source) === "raw")} disabled={disabled} onChange={(event) => void command("track/update", { id: trackId, mono: event.target.checked })} /> Record mono</label>
                    <label><input type="checkbox" checked={bool(obj(track.options).loopEnabled)} disabled={disabled || (!bool(obj(track.options).loopEnabled) && !rangeValid)} onChange={(event) => void command("track/update", {
                        id: trackId, loopEnabled: event.target.checked, ...(event.target.checked ? { loopStart: Math.round(range[0] * rate), loopEnd: Math.round(range[1] * rate) } : {})
                    })} /> Independent track loop · use selected range</label>
                </div>)}
            </details>
            <details><summary>Markers</summary>
                <select aria-label="Project marker" value={markerId} onChange={(event) => setMarkerId(event.target.value)}><option value="">Choose marker</option>{objects(settings.markers).map((marker) => <option key={str(marker.id)} value={str(marker.id)}>{str(marker.name)}</option>)}</select>
                {objects(settings.markers).filter((marker) => str(marker.id) === markerId).map((marker) => <div className="recorder-tools-grid" key={markerId}>
                    <button className="btn" type="button" disabled={disabled} onClick={() => void command("playback/seek", { frame: num(marker.frame) })}>GO TO MARKER</button>
                    <button className="btn" type="button" disabled={disabled} onClick={() => void setting({ markers: objects(settings.markers).filter((item) => str(item.id) !== markerId) })}>REMOVE MARKER</button>
                    <label className="field"><span>TIME (seconds)</span><input key={num(marker.frame)} type="number" min="0" step=".01" defaultValue={num(marker.frame) / rate} disabled={disabled}
                        onBlur={(event) => { const frame = Math.round(Number(event.target.value) * rate); if (Number.isFinite(frame) && frame !== num(marker.frame)) void setting({ markers: objects(settings.markers).map((item) => str(item.id) === markerId ? { ...item, frame } : item) }); }} /></label>
                    <button className="btn" type="button" disabled={disabled} onClick={() => void askText("Marker name", str(marker.name)).then((name) => name?.trim() ? setting({ markers: objects(settings.markers).map((item) => str(item.id) === markerId ? { ...item, name: name.trim() } : item) }) : undefined)}>RENAME</button>
                </div>)}
            </details>
            <details><summary>Snapshots &amp; media</summary>
                <button className="btn" type="button" disabled={disabled || !project} onClick={() => void askText("Snapshot name", "Before edits").then((name) => name?.trim() ? command("project/snapshot", { name: name.trim() }) : undefined)}>SAVE PROJECT SNAPSHOT</button>
                <button className="btn" type="button" disabled={disabled} onClick={() => void command("project/scan")}>REFRESH PROJECT FILES</button>
                <select aria-label="Project snapshot" value={snapshot} onChange={(event) => setSnapshot(event.target.value)}><option value="">Choose snapshot</option>{arr(tools.snapshots).map((name) => <option key={str(name)} value={str(name)}>{str(name)}</option>)}</select>
                <button className="btn" type="button" disabled={disabled || !snapshot} onClick={() => void command("project/restore", { name: snapshot })}>RESTORE SNAPSHOT</button>
                <select aria-label="Replacement source media" value={media} onChange={(event) => setMedia(event.target.value)}><option value="">Choose replacement source</option>{objects(tools.media).map((item) => {
                    const key = `${str(item.sourceTrack)}/${str(item.file)}`; return <option key={key} value={key}>{key}</option>;
                })}</select>
                <button className="btn" type="button" disabled={disabled || ids.length !== 1 || !media} onClick={() => {
                    const [sourceTrack, file] = media.split("/"); void command("project/relink", { id: ids[0], sourceTrack, file, allCopies: true });
                }}>RELINK SELECTED CLIP</button>
                <p className="muted">{objects(tools.unused).length} unused files · {(num(tools.reclaimableBytes) / 1048576).toFixed(1)} MB. Undo history and snapshots retain their sources.</p>
                <ul className="recorder-unused-media">{objects(tools.unused).map((item) => <li key={`${str(item.sourceTrack)}/${str(item.file)}`}>{str(item.sourceTrack)}/{str(item.file)}</li>)}</ul>
                <button className="btn btn-danger" type="button" disabled={disabled || !objects(tools.unused).length} onClick={() => setClean(true)}>CLEAN UNUSED MEDIA</button>
            </details>
            <details><summary>Recorder health</summary><p className="muted">
                Engine CPU: {bool(recorder.engineCpuAvailable) ? `${Math.round(num(recorder.engineCpuLoad) * 100)}%` : "unavailable"} · audio xruns: {num(recorder.audioXruns)}.<br />
                Disk queue: {Math.round(num(recorder.queueLevel) * 100)}% · write: {num(recorder.writeKbps)} KB/s · playback underruns: {num(recorder.playbackUnderruns)}.<br />
                Source dropouts: {num(recorder.droppedBlocks)}. Track capacity depends on the Pi's sample rate, effect load and storage; no capacity is assumed from these indicators.
            </p></details>
            <details><summary>Workspace appearance</summary><label className="field"><span>TRACK HEIGHT</span><input aria-label="Track height" type="range" min="48" max="160" value={trackHeight} onChange={(event) => onHeight(Number(event.target.value))} /></label></details>
        </>}
        {clean && <ConfirmDialog title="REMOVE UNUSED RECORDINGS?" body={`Permanently remove ${objects(tools.unused).length} files not used by the current project, retained undo history, or snapshots?`}
            confirmLabel="REMOVE UNUSED" danger onCancel={() => setClean(false)} onConfirm={() => { setClean(false); void command("project/cleanup", { confirmed: true }); }} />}
        {sendLoop && <ConfirmDialog title="LOAD PHRASE INTO LOOPER?" body="This saves the selected phrase in the loop library and replaces the looper's current buffer. Save any current looper performance first, and stop the looper before continuing."
            confirmLabel="SAVE + LOAD PHRASE" onCancel={() => setSendLoop(undefined)} onConfirm={() => {
                const next = sendLoop; setSendLoop(undefined); void command("export-looper", { ...next, confirmed: true });
            }} />}
        </div>
    </aside>;
}
