import { useRef, useState, type PointerEvent } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";
import { RecorderAutomationCapture } from "./RecorderAutomationCapture";
import { recorderTime } from "./RecorderSelection";

const effectParameters: Record<string, string[]> = { eq: ["highPass", "low", "mid", "high"], compressor: ["threshold", "ratio", "makeup"], gate: ["threshold"], drive: ["drive"], delay: ["time", "feedback"], reverb: ["time", "feedback"], limiter: ["threshold"] };

type Props = { recorder: JsonObject; tracks: JsonObject[]; rate: number; position: number; range: [number, number]; disabled: boolean; compact?: boolean; command: (name: string, payload?: JsonObject) => Promise<void> };
export function RecorderAutomationTools({ recorder, tracks, rate, position, range, disabled, compact = false, command }: Props) {
    const settings = obj(recorder.settings), lanes = objects(settings.automation);
    const strips: JsonObject[] = [...tracks, ...objects(settings.buses), { id: "master", name: "Master", level: num(settings.masterLevel, 1), inserts: settings.masterInserts ?? [] }];
    const [stripId, setStripId] = useState("master"), [target, setTarget] = useState("level"), [curve, setCurve] = useState("linear");
    const [draft, setDraft] = useState<JsonObject[]>(), [factor, setFactor] = useState(1), [rampFrom, setRampFrom] = useState(0), [rampTo, setRampTo] = useState(1);
    const [drawing, setDrawing] = useState(false), [copied, setCopied] = useState<JsonObject[]>([]);
    const [captureKey, setCaptureKey] = useState("");
    const graph = useRef<SVGSVGElement>(null);
    const gesture = useRef<{ pointer: number; points: JsonObject[]; index: number; original: JsonObject[]; extent: number; revision: number }>();
    const strip = strips.find((item) => str(item.id) === stripId) ?? strips[strips.length - 1];
    const actualId = str(strip.id), options = tracks.some((item) => str(item.id) === actualId) ? obj(strip.options) : strip;
    const parameters = [{ id: "level", name: "Volume (gain)", lo: 0, hi: 1.5 }, { id: "pan", name: "Pan", lo: -1, hi: 1 }, { id: "mute", name: "Mute", lo: 0, hi: 1 },
        ...objects(options.sends).map((send) => ({ id: "send:" + str(send.bus), name: "Send · " + str(send.bus), lo: 0, hi: 1.5 })),
        ...objects(options.inserts).flatMap((fx, index) => Object.entries(fx).filter(([key, value]) => typeof value === "number" && (key === "mix" || (effectParameters[str(fx.type)] ?? []).includes(key))).map(([key]) => ({
            id: `fx:${index}:${key}`, name: `${index + 1}. ${str(fx.type)} · ${key}`,
            lo: key === "threshold" ? -96 : ["low", "mid", "high", "makeup", "drive"].includes(key) ? -24 : key === "highPass" ? 10 : key === "ratio" || key === "time" ? key === "time" && str(fx.type) === "reverb" ? 20 : 1 : 0,
            hi: key === "mix" ? 1 : key === "feedback" ? .9 : key === "threshold" ? 0 : key === "ratio" ? 20 : key === "highPass" ? 1000 : key === "time" ? str(fx.type) === "reverb" ? 200 : 1500 : 24
        })))];
    const parameter = parameters.find((item) => item.id === target) ?? parameters[0];
    const lane = lanes.find((item) => str(item.strip) === actualId && str(item.target) === parameter.id);
    const points = draft ?? objects(lane?.points);
    const anchors: JsonObject[] = tracks.flatMap((track) => objects(track.clips).map((clip) => ({ ...clip, trackName: str(track.name) })));
    const anchor = anchors.find((clip) => str(clip.id) === str(lane?.clip));
    const origin = anchor ? num(anchor.start) / rate : 0;
    const localRange = [Math.max(0, range[0] - origin), Math.max(0, range[1] - origin)];
    const limit = Math.round(rate * 86400), extent = gesture.current?.extent ?? Math.min(limit, Math.max(rate * 10, anchor ? num(anchor.length) : num(recorder.duration) * rate, ...points.map((point) => num(point.frame))) * 1.05);
    const clamp = (value: number) => Math.max(parameter.lo, Math.min(parameter.hi, parameter.id === "mute" ? Math.round(value) : value));
    const commit = (next: JsonObject[], patch: JsonObject = {}, revision = num(recorder.revision)) => {
        const unique = new Map<number, JsonObject>();
        for (const point of next) unique.set(num(point.frame), { ...point, value: clamp(num(point.value)) });
        const updated: JsonObject = { strip: actualId, target: parameter.id, mode: "read", ...lane, ...patch, points: [...unique.values()].sort((a, b) => num(a.frame) - num(b.frame)) };
        setDraft(undefined);
        void command("production/automation-set", { lanes: [...lanes.filter((item) => item !== lane), updated], revision });
    };
    const pointAt = (event: PointerEvent<SVGSVGElement>) => {
        const rect = graph.current!.getBoundingClientRect();
        return { frame: Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * extent), value: clamp(parameter.hi - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * (parameter.hi - parameter.lo)), curve };
    };
    const finish = (event: PointerEvent<SVGSVGElement>, cancel = false) => {
        const active = gesture.current; if (!active || active.pointer !== event.pointerId) return;
        gesture.current = undefined;
        if (cancel) setDraft(undefined); else commit(active.points, {}, active.revision);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    const ordered = [...points].sort((a, b) => num(a.frame) - num(b.frame));
    const x = (point: JsonObject) => num(point.frame) / extent * 600;
    const y = (value: number) => (parameter.hi - value) / (parameter.hi - parameter.lo) * 140;
    let path = "";
    ordered.forEach((point, index) => {
        if (!index) { path = `M ${x(point)} ${y(num(point.value))}`; return; }
        const first = ordered[index - 1], kind = parameter.id === "mute" ? "hold" : str(first.curve, "linear");
        if (kind === "hold") path += ` L ${x(point)} ${y(num(first.value))} L ${x(point)} ${y(num(point.value))}`;
        else for (let step = 1; step <= (kind === "smooth" ? 12 : 1); ++step) {
            const t = step / (kind === "smooth" ? 12 : 1), shaped = kind === "smooth" ? t * t * (3 - 2 * t) : t;
            path += ` L ${x(first) + (x(point) - x(first)) * t} ${y(num(first.value) + (num(point.value) - num(first.value)) * shaped)}`;
        }
    });
    return <details className="recorder-automation-tools"><summary>Automation &amp; foot control</summary>
        <label className="field"><span>FOOTSWITCH NEXT-TAKE TRACK</span><select value={str(settings.controlTrack)} disabled={disabled} onChange={(event) => void command("project/settings", { controlTrack: event.target.value })}>
            <option value="">First armed track</option>{tracks.map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name)}</option>)}
        </select></label>
        <button type="button" className="btn" disabled={disabled || range[1] <= range[0]} onClick={() => void command("project/settings", { punchStart: Math.round(range[0] * rate), punchEnd: Math.round(range[1] * rate) })}>SAVE S–E FOR PUNCH FOOTSWITCH</button>
        <small>Punch: {recorderTime(num(settings.punchStart) / rate)}–{recorderTime(num(settings.punchEnd) / rate)}. Assign Recorder Punch/Next Take in Controller settings.</small>
        {compact ? <>
            {!lanes.length && <p className="muted">Create automation lanes in the desktop workspace.</p>}
            <select aria-label="Lane to perform" value={captureKey} onChange={(event) => setCaptureKey(event.target.value)}><option value="">Choose a lane to perform</option>{lanes.map((item) => <option key={str(item.strip) + "/" + str(item.target)} value={str(item.strip) + "/" + str(item.target)}>{str(strips.find((strip) => str(strip.id) === str(item.strip))?.name)} · {str(item.target)}</option>)}</select>
            {captureKey && <RecorderAutomationCapture recorder={recorder} lane={lanes.find((item) => str(item.strip) + "/" + str(item.target) === captureKey)} disabled={disabled} command={command} />}
            {lanes.map((item) => <label key={str(item.strip) + str(item.target)} className="field"><span>{str(strips.find((candidate) => str(candidate.id) === str(item.strip))?.name)} · {str(item.target)}</span>
                <input type="checkbox" checked={!bool(item.bypass) && str(item.mode, "read") === "read"} disabled={disabled} onChange={(event) => void command("production/automation-set", { lanes: lanes.map((candidate) => candidate === item ? { ...candidate, mode: "read", bypass: !event.target.checked } : candidate) })} /> Read automation</label>)}
        </> : <>
            <label className="field"><span>STRIP</span><select value={actualId} disabled={!!gesture.current} onChange={(event) => { setStripId(event.target.value); setDraft(undefined); }}>{strips.map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name)}</option>)}</select></label>
            <label className="field"><span>PARAMETER</span><select value={parameter.id} disabled={!!gesture.current} onChange={(event) => { setTarget(event.target.value); setDraft(undefined); }}>{parameters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <RecorderAutomationCapture recorder={recorder} lane={lane} disabled={disabled} command={command} />
            <label className="field"><span>AUTOMATION TIME</span><select disabled={disabled || !!gesture.current} value={str(lane?.clip)} onChange={(event) => {
                const nextAnchor = anchors.find((clip) => str(clip.id) === event.target.value), nextOrigin = nextAnchor ? num(nextAnchor.start) : 0;
                commit(points.map((point) => ({ ...point, frame: Math.max(0, Math.round(num(point.frame) + origin * rate - nextOrigin)) })), { clip: event.target.value });
            }}><option value="">Fixed song position</option>{anchors.map((clip) => <option key={str(clip.id)} value={str(clip.id)}>Follow clip · {str(clip.trackName)} · {str(clip.name)}</option>)}</select></label>
            {anchor && <small>Point times are relative to this clip’s start. The lane is active within its boundaries and follows its position. Splitting keeps the lane on the original piece.</small>}
            <div className="recorder-tools-grid">
                <label className="field"><span>MODE</span><select disabled={disabled} value={str(lane?.mode, "read")} onChange={(event) => commit(points, { mode: event.target.value })}><option value="read">Read</option><option value="off">Off</option></select></label>
                <label className="field"><span>NEW POINT CURVE</span><select value={curve} onChange={(event) => setCurve(event.target.value)}><option value="linear">Linear</option><option value="hold">Hold</option><option value="smooth">Smooth</option></select></label>
            </div>
            <label><input type="checkbox" checked={drawing} onChange={(event) => setDrawing(event.target.checked)} /> Draw envelope</label>
            <label><input type="checkbox" checked={bool(lane?.bypass)} disabled={disabled} onChange={(event) => commit(points, { bypass: event.target.checked })} /> Bypass this lane</label>
            <svg ref={graph} className="recorder-automation-graph" viewBox="0 0 600 140" preserveAspectRatio="none" aria-label={`${str(strip.name)} ${parameter.name} automation. Drag points or click to add.`}
                onPointerDown={(event) => {
                    if (disabled || event.button !== 0 || !event.isPrimary) return;
                    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
                    const indexText = (event.target as Element).getAttribute("data-point");
                    const next = [...points]; const index = indexText === null ? next.length : Number(indexText);
                    if (indexText === null) next.push(pointAt(event));
                    gesture.current = { pointer: event.pointerId, points: next, index, original: points, extent, revision: num(recorder.revision) }; setDraft(next);
                }} onPointerMove={(event) => {
                    const active = gesture.current; if (!active || active.pointer !== event.pointerId) return;
                    const next = [...active.points], point = pointAt(event);
                    if (drawing && Math.abs(num(next[active.index]?.frame) - num(point.frame)) > extent / 300 && next.length < 1024) { active.index = next.length; next.push(point); }
                    else next[active.index] = { ...next[active.index], ...point, curve: next[active.index]?.curve ?? curve };
                    active.points = next; setDraft(next);
                }} onPointerUp={(event) => finish(event)} onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={(event) => finish(event, true)}>
                <path fill="none" d={path} />
                {points.map((point, index) => <circle key={index} data-point={index} cx={num(point.frame) / extent * 600} cy={(parameter.hi - num(point.value)) / (parameter.hi - parameter.lo) * 140} r="6" />)}
            </svg>
            <small>{parameter.lo}…{parameter.hi} · 0:00–{recorderTime(extent / rate)} · {points.length}/1024 points</small>
            <div className="recorder-tools-grid">
                <label className="field"><span>RAMP START VALUE</span><input type="number" min={parameter.lo} max={parameter.hi} step="any" value={rampFrom} onChange={(event) => setRampFrom(Number(event.target.value))} /></label>
                <label className="field"><span>RAMP END VALUE</span><input type="number" min={parameter.lo} max={parameter.hi} step="any" value={rampTo} onChange={(event) => setRampTo(Number(event.target.value))} /></label>
                <button type="button" className="btn" disabled={disabled || range[1] <= range[0]} onClick={() => commit([...points.filter((point) => num(point.frame) < localRange[0] * rate || num(point.frame) > localRange[1] * rate), { frame: Math.round(localRange[0] * rate), value: rampFrom, curve }, { frame: Math.round(localRange[1] * rate), value: rampTo, curve }])}>RAMP S–E</button>
                <label className="field"><span>SCALE VALUES</span><input type="number" step=".1" value={factor} onChange={(event) => setFactor(Number(event.target.value))} /></label>
                <button type="button" className="btn" disabled={disabled || !Number.isFinite(factor)} onClick={() => commit(points.map((point) => ({ ...point, value: num(point.value) * factor })))}>SCALE</button>
                <button type="button" className="btn" disabled={disabled} onClick={() => {
                    const kept: JsonObject[] = [];
                    for (let i = 0; i < points.length; ++i) { const first = kept[kept.length - 1], next = points[i + 1], point = points[i];
                        if (first && next && str(first.curve, "linear") === "linear" && str(point.curve, "linear") === "linear") {
                            const span = num(next.frame) - num(first.frame), expected = num(first.value) + (num(next.value) - num(first.value)) * (num(point.frame) - num(first.frame)) / Math.max(1, span);
                            if (Math.abs(expected - num(point.value)) < (parameter.hi - parameter.lo) * .005) continue;
                        } kept.push(point);
                    } commit(kept);
                }}>THIN POINTS</button>
                <button type="button" className="btn" disabled={!points.length} onClick={() => setCopied(points.map((point) => ({ ...point })))}>COPY LANE</button>
                <button type="button" className="btn" disabled={disabled || !copied.length} onClick={() => { const offset = Math.round((position - origin) * rate) - num(copied[0]?.frame); commit([...points, ...copied.map((point) => ({ ...point, frame: Math.min(limit, Math.max(0, num(point.frame) + offset)) }))]); }}>PASTE AT PLAYHEAD</button>
            </div>
            <details><summary>Exact points</summary>{points.map((point, index) => <div className="recorder-tools-grid" key={`${index}-${num(point.frame)}-${num(point.value)}`}>
                <input aria-label={`Point ${index + 1} time in seconds`} type="number" min="0" max="86400" step=".001" defaultValue={num(point.frame) / rate} disabled={disabled} onBlur={(event) => { const value = Number(event.target.value); if (event.target.value.trim() && Number.isFinite(value) && Math.round(value * rate) !== num(point.frame)) commit(points.map((p, i) => i === index ? { ...p, frame: Math.round(value * rate) } : p)); }} />
                <input aria-label={`Point ${index + 1} value`} type="number" min={parameter.lo} max={parameter.hi} step="any" defaultValue={num(point.value)} disabled={disabled} onBlur={(event) => { const value = Number(event.target.value); if (event.target.value.trim() && Number.isFinite(value) && value !== num(point.value)) commit(points.map((p, i) => i === index ? { ...p, value } : p)); }} />
                <button type="button" className="btn" disabled={disabled} onClick={() => commit(points.filter((_, i) => i !== index))}>REMOVE POINT</button>
            </div>)}</details>
            <button type="button" className="btn" disabled={disabled || !lane} onClick={() => void command("production/automation-set", { lanes: lanes.filter((item) => item !== lane) })}>REMOVE LANE</button>
            <p className="muted">Envelopes can use fixed song times or follow a clip’s start and boundaries. Volume, pan and sends interpolate per sample; effect parameters update per playback block. Manual track/bus mute still silences the strip. Use the performance control above to record Touch/Latch/Write or audition a temporary override. Controller expression pedals, sliders and pots can perform the active lane through the Recorder automation assignment.</p>
        </>}
    </details>;
}
