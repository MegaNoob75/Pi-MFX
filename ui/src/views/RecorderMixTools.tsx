import { useState } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";
import { askText } from "../keyboard/ask";

type Props = { recorder: JsonObject; tracks: JsonObject[]; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void> };
const effectNames: Record<string, string> = { eq: "EQ + high-pass", compressor: "Compressor", gate: "Gate", drive: "Drive", delay: "Delay", reverb: "Room reverb", limiter: "Peak limiter" };

export function RecorderMixTools({ recorder, tracks, disabled, command }: Props) {
    const [stripId, setStripId] = useState("master"), [effectType, setEffectType] = useState("eq");
    const [renderTrack, setRenderTrack] = useState(""), [tail, setTail] = useState(2), [latencyMs, setLatencyMs] = useState(0);
    const settings = obj(recorder.settings), buses = objects(settings.buses);
    const track = tracks.find((t) => str(t.id) === stripId), bus = buses.find((b) => str(b.id) === stripId);
    const strip: JsonObject | undefined = stripId === "master" ? { inserts: settings.masterInserts, level: num(settings.masterLevel, 1) } : track ? obj(track.options) : bus;
    const inserts = objects(strip?.inserts), sends = objects(strip?.sends);
    const busy = disabled || !str(recorder.projectId), stopped = str(recorder.playbackStatus) !== "playing";
    const source = tracks.find((t) => str(t.id) === renderTrack);
    const isFrozen = !!(str(obj(source?.options).freezeTarget) || str(obj(source?.options).freezeSource));
    const lockedStrip = !!str(obj(track?.options).freezeTarget);
    const patch = (value: JsonObject) => command("production/strip-update", { id: stripId, ...value });
    const setInsert = (index: number, value: JsonObject) => patch({ inserts: inserts.map((fx, i) => i === index ? { ...fx, ...value } : fx) });
    const field = (label: string, value: number, min: number, max: number, change: (value: number) => void, step = .1) => <label className="field"><span>{label}</span>
        <input key={label + value} type="number" defaultValue={value} min={min} max={max} step={step} disabled={busy || lockedStrip}
            onBlur={(event) => { const next = Number(event.target.value); if (event.target.value.trim() && Number.isFinite(next) && next >= min && next <= max && next !== value) change(next); }} /></label>;
    return <>
        <details><summary>Buses, sends &amp; inserts</summary>
            <select aria-label="Recorder mixer strip" value={strip ? stripId : "master"} onChange={(event) => setStripId(event.target.value)}>
                <option value="master">Master output</option><optgroup label="Tracks">{tracks.map((t) => <option key={str(t.id)} value={str(t.id)}>{str(t.name)}</option>)}</optgroup>
                <optgroup label="Buses">{buses.map((b) => <option key={str(b.id)} value={str(b.id)}>{str(b.name)}</option>)}</optgroup>
            </select>
            <button className="btn" type="button" disabled={busy || buses.length >= 8} onClick={() => void askText("Bus name", "Guitars").then((name) => name?.trim() ? command("production/bus-add", { name: name.trim() }) : undefined)}>ADD BUS</button>
            {bus && <button className="btn" type="button" disabled={busy} onClick={() => { window.location.href = "/api/recorder/export?kind=bus&track=" + encodeURIComponent(stripId); }}>EXPORT BUS STEM</button>}
            {bus && <button className="btn" type="button" disabled={busy} onClick={() => void command("production/bus-remove", { id: stripId })}>REMOVE BUS · ROUTE TO MASTER</button>}
            {lockedStrip && <p className="muted">This is a frozen source. Use its rendered strip or unfreeze it first.</p>}
            {strip && <>
                {(bus || stripId === "master") && <label className="field"><span>RECORDER OUTPUT PEAK</span><meter min="0" max="1" value={stripId === "master" ? num(recorder.masterPlaybackPeak) : num(obj(recorder.busPeaks)[stripId])} /></label>}
                {stripId !== "master" && <label className="field"><span>OUTPUT</span><select value={str(strip.output, "master")} disabled={busy || lockedStrip}
                    onChange={(event) => void patch({ output: event.target.value })}><option value="master">Master</option>
                    {buses.filter((b) => str(b.id) !== stripId).map((b) => <option key={str(b.id)} value={str(b.id)}>{str(b.name)}</option>)}</select></label>}
                {(bus || stripId === "master") && <div className="recorder-tools-grid">
                    {field("LEVEL", num(bus?.level, num(settings.masterLevel, 1)), 0, 1.5, (level) => void patch({ level }), .01)}
                    {stripId === "master" && field("EXPORT TAIL s", num(settings.exportTail), 0, 10, (tail) => void patch({ tail }))}
                    {bus && field("PAN", num(bus.pan), -1, 1, (pan) => void patch({ pan }), .01)}
                    {bus && <><label><input type="checkbox" checked={bool(bus.muted)} disabled={busy} onChange={(event) => void patch({ muted: event.target.checked })} /> Mute bus</label>
                        <label><input type="checkbox" checked={bool(bus.solo)} disabled={busy} onChange={(event) => void patch({ solo: event.target.checked })} /> Solo bus</label></>}
                </div>}
                <div className="recorder-tool-heading"><strong>INSERTS · IN ORDER</strong><select aria-label="New recorder insert" value={effectType} onChange={(event) => setEffectType(event.target.value)}>
                    {Object.entries(effectNames).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></div>
                <button className="btn" type="button" disabled={busy || lockedStrip || inserts.length >= 4 || !!str(obj(track?.options).freezeSource)}
                    onClick={() => void patch({ inserts: [...inserts, { type: effectType, threshold: effectType === "limiter" ? -1 : effectType === "gate" ? -48 : -18 }] })}>ADD INSERT</button>
                {inserts.map((fx, index) => <details className="recorder-insert" key={index}>
                    <summary>{index + 1}. {effectNames[str(fx.type)]}{bool(fx.bypassed) ? " · bypassed" : ""}</summary>
                    <label><input type="checkbox" disabled={busy || lockedStrip} checked={!bool(fx.bypassed)} onChange={(event) => void setInsert(index, { bypassed: !event.target.checked })} /> Enabled</label>
                    <div className="recorder-tools-grid">
                        {str(fx.type) === "eq" && <>{field("HIGH PASS Hz", num(fx.highPass, 30), 10, 1000, (highPass) => void setInsert(index, { highPass }), 1)}
                            {["low", "mid", "high"].map((band) => <div key={band}>{field(band.toUpperCase() + " dB", num(fx[band]), -24, 24, (value) => void setInsert(index, { [band]: value }))}</div>)}</>}
                        {["compressor", "gate", "limiter"].includes(str(fx.type)) && field("THRESHOLD dB", num(fx.threshold, -18), -96, 0, (threshold) => void setInsert(index, { threshold }))}
                        {str(fx.type) === "compressor" && <>{field("RATIO", num(fx.ratio, 4), 1, 20, (ratio) => void setInsert(index, { ratio }))}{field("MAKEUP dB", num(fx.makeup), -24, 24, (makeup) => void setInsert(index, { makeup }))}</>}
                        {str(fx.type) === "drive" && field("DRIVE dB", num(fx.drive, 6), -24, 24, (drive) => void setInsert(index, { drive }))}
                        {["delay", "reverb"].includes(str(fx.type)) && <>{field(str(fx.type) === "delay" ? "TIME ms" : "ROOM ms", num(fx.time, str(fx.type) === "delay" ? 300 : 73), str(fx.type) === "delay" ? 1 : 20, str(fx.type) === "delay" ? 1500 : 200, (time) => void setInsert(index, { time }), 1)}
                            {field("FEEDBACK", num(fx.feedback, str(fx.type) === "delay" ? .35 : .65), 0, .9, (feedback) => void setInsert(index, { feedback }), .01)}</>}
                        {field("WET MIX", num(fx.mix, ["delay", "reverb"].includes(str(fx.type)) ? .25 : 1), 0, 1, (mix) => void setInsert(index, { mix }), .01)}
                    </div>
                    <button className="btn" type="button" disabled={busy || lockedStrip || index === 0} onClick={() => { const next = [...inserts]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; void patch({ inserts: next }); }}>MOVE UP</button>
                    <button className="btn" type="button" disabled={busy || lockedStrip} onClick={() => void patch({ inserts: inserts.filter((_, i) => i !== index) })}>REMOVE INSERT</button>
                </details>)}
                {track && <details><summary>Track sends</summary>
                    {sends.map((send, index) => <div className="recorder-tools-grid" key={index}>
                        <label className="field"><span>BUS</span><select value={str(send.bus)} disabled={busy || lockedStrip} onChange={(event) => void patch({ sends: sends.map((s, i) => i === index ? { ...s, bus: event.target.value } : s) })}>{buses.map((b) => <option key={str(b.id)} value={str(b.id)}>{str(b.name)}</option>)}</select></label>
                        {field("SEND LEVEL", num(send.level), 0, 1.5, (level) => void patch({ sends: sends.map((s, i) => i === index ? { ...s, level } : s) }), .01)}
                        <label><input type="checkbox" checked={bool(send.preFader)} disabled={busy || lockedStrip} onChange={(event) => void patch({ sends: sends.map((s, i) => i === index ? { ...s, preFader: event.target.checked } : s) })} /> Pre-fader</label>
                        <button className="btn" type="button" disabled={busy || lockedStrip} onClick={() => void patch({ sends: sends.filter((_, i) => i !== index) })}>REMOVE SEND</button>
                    </div>)}
                    <button className="btn" type="button" disabled={busy || lockedStrip || !buses.length || sends.length >= 4} onClick={() => void patch({ sends: [...sends, { bus: str(buses[0]?.id), level: .25, preFader: false }] })}>ADD SEND</button>
                    <p className="muted">For a shared effect, put its insert on a bus, set Wet Mix to 1, and send tracks to it. Mute silences both sends and the main route.</p>
                </details>}
            </>}
        </details>
        <details><summary>Freeze &amp; internal reamp</summary>
            <select aria-label="Track to render" value={source ? renderTrack : ""} onChange={(event) => setRenderTrack(event.target.value)}><option value="">Choose track</option>{tracks.map((t) => <option key={str(t.id)} value={str(t.id)}>{str(t.name)}</option>)}</select>
            <label className="field"><span>TAIL (seconds)</span><input type="number" min="0" max="10" step=".1" value={tail} onChange={(event) => setTail(Math.max(0, Math.min(10, Number(event.target.value))))} /></label>
            <label className="field"><span>REAMP PLUGIN LATENCY (ms)</span><input type="number" min="0" max="2000" step=".1" value={latencyMs} onChange={(event) => setLatencyMs(Math.max(0, Math.min(2000, Number(event.target.value))))} /></label>
            <div className="recorder-button-group">
                <button type="button" className="btn" disabled={busy || !stopped || !source || isFrozen} onClick={() => void command("production/freeze", { id: renderTrack, tail })}>FREEZE INSERTS</button>
                <button type="button" className="btn" disabled={busy || !stopped || !isFrozen} onClick={() => void command("production/unfreeze", { id: renderTrack })}>UNFREEZE</button>
                <button type="button" className="btn" disabled={busy || !stopped || !source || isFrozen || str(source.source) !== "raw"} onClick={() => void command("production/reamp", { id: renderTrack, tail, latencyMs })}>REAMP WITH CURRENT TONE</button>
            </div>
            <p className="muted">Freeze renders the track inserts to a new strip and keeps the locked source muted. Fader, pan, sends, and bus effects remain live. Unfreeze restores the source. A reamp renders a raw track through a separate copy of the current guitar preset; its new track starts muted for comparison. Both need a free track. Stop playback first; Stop cancels a render.</p>
        </details>
    </>;
}
