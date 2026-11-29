import { useEffect, useRef, useState } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";

type Props = { recorder: JsonObject; lane?: JsonObject; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void> };
export function RecorderAutomationCapture({ recorder, lane, disabled, command }: Props) {
    const [mode, setMode] = useState("touch"), [draft, setDraft] = useState(0);
    const queue = useRef(Promise.resolve()), dragging = useRef(false);
    const pass = obj(recorder.automationPass), active = !!str(pass.token), ours = active && str(pass.strip) === str(lane?.strip) && str(pass.target) === str(lane?.target);
    const target = str(lane?.target), parameter = target.startsWith("fx:") ? target.slice(4) : target;
    const settings = obj(recorder.settings), track = objects(recorder.tracks).find((item) => str(item.id) === str(lane?.strip));
    const strip = str(lane?.strip) === "master" ? { inserts: settings.masterInserts } : track ? obj(track.options) : objects(settings.buses).find((item) => str(item.id) === str(lane?.strip));
    const room = str(objects(strip?.inserts)[Number(target[2])]?.type) === "reverb";
    const lo = parameter === "pan" ? -1 : parameter === "threshold" ? -96 : ["low", "mid", "high", "makeup", "drive"].includes(parameter) ? -24 : parameter === "highPass" ? 10 : parameter === "ratio" ? 1 : parameter === "time" ? room ? 20 : 1 : 0;
    const hi = parameter === "pan" || parameter === "mute" || parameter === "mix" ? 1 : parameter === "threshold" ? 0 : parameter === "feedback" ? .9 : parameter === "ratio" ? 20 : parameter === "highPass" ? 1000 : parameter === "time" ? room ? 200 : 1500 : ["low", "mid", "high", "makeup", "drive"].includes(parameter) ? 24 : 1.5;
    const value = Math.max(lo, Math.min(hi, ours ? num(pass.value, lo) : num(objects(lane?.points)[0]?.value, Math.max(lo, parameter === "level" ? 1 : 0))));
    useEffect(() => { if (!dragging.current) setDraft(value); }, [value, lane?.strip, lane?.target]);
    const send = (phase: string, next = draft) => {
        const token = str(pass.token); if (!token) return;
        queue.current = queue.current.then(() => command("automation/perform", { phase, token, value: next }));
    };
    return <div className="recorder-automation-capture">
        <label className="field"><span>PERFORMANCE MODE</span><select value={mode} disabled={active} onChange={(event) => setMode(event.target.value)}><option value="touch">Touch · return on release</option><option value="latch">Latch · hold until Finish</option><option value="write">Write · replace from Start</option><option value="override">Override · do not save</option></select></label>
        <button type="button" className="btn" disabled={disabled || active || !lane || bool(lane.bypass) || str(lane.mode, "read") !== "read" || str(recorder.playbackStatus) !== "playing" || bool(settings.loopEnabled)} onClick={() => {
            const token = "automation-" + Date.now() + "-" + Math.random().toString(36).slice(2);
            void command("automation/perform", { phase: "start", token, mode, strip: str(lane?.strip), target, value, projectId: str(recorder.projectId), revision: num(recorder.revision) });
        }}>{mode === "override" ? "START TEMPORARY OVERRIDE" : "START AUTOMATION PASS"}</button>
        {ours && <>
            <label className="field"><span>{target.toUpperCase()} · {draft.toFixed(3)}</span><input aria-label={`Perform ${target} automation`} type="range" min={lo} max={hi} step={parameter === "mute" ? 1 : (hi - lo) / 1000} value={Math.max(lo, Math.min(hi, draft))} disabled={!!str(pass.error)}
                onPointerDown={(event) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); send("touch", draft); }}
                onChange={(event) => { const next = Number(event.target.value); setDraft(next); send("move", next); }}
                onPointerUp={(event) => { dragging.current = false; send("release"); event.currentTarget.releasePointerCapture(event.pointerId); }}
                onPointerCancel={() => { dragging.current = false; send("release"); }}
                onLostPointerCapture={() => { if (dragging.current) { dragging.current = false; send("release"); } }}
                onKeyUp={() => send("release")} onBlur={() => { dragging.current = false; send("release"); }} /></label>
            <div className="recorder-button-group"><button type="button" className="btn" onClick={() => send("finish")}>FINISH PASS</button><button type="button" className="btn" onClick={() => send("cancel")}>CANCEL PASS</button></div>
            {str(pass.error) && <p role="alert">{str(pass.error)} Retry Finish or Cancel to restore the previous envelope.</p>}
        </>}
        <small className="muted">Start non-looping playback first. This control performs the selected lane. Touch writes while moving; Latch holds after release; Write starts immediately. Finish or Stop commits one undoable pass. Override restores the original envelope. Assign “Recorder perform active automation lane” to a controller expression pedal, slider or pot to record MIDI into this pass. MIDI Touch returns after 300 ms without changes. Other edits wait until the pass ends.</small>
    </div>;
}
