import { useRef, useState } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";
import { RecorderTimingTools } from "./RecorderTimingTools";
import { recorderTime } from "./RecorderSelection";

type Props = { recorder: JsonObject; ids: string[]; rate: number; disabled: boolean; compact?: boolean; command: (name: string, payload?: JsonObject) => Promise<void> };
export function RecorderAudioTools({ recorder, ids, rate, disabled, compact = false, command }: Props) {
    const [threshold, setThreshold] = useState(-50), [minimumMs, setMinimumMs] = useState(150), [paddingMs, setPaddingMs] = useState(10);
    const taps = useRef<number[]>([]), [tapBpm, setTapBpm] = useState(0);
    const analysis = obj(obj(recorder.tools).analysis), preview = obj(recorder.audioPreview);
    const [operation, setOperation] = useState("dc"), [ratio, setRatio] = useState(1), [semitones, setSemitones] = useState(0), [bars, setBars] = useState(4), [previewClip, setPreviewClip] = useState("");
    const previewClips = objects(preview.clips), audible = previewClips.find((item) => str(item.id) === previewClip) ?? previewClips[0];
    const previewCurrent = str(preview.projectId) === str(recorder.projectId) && num(preview.revision, -1) === num(recorder.revision);
    const needsStretch = operation === "stretch" || operation === "pitch";

    const selected = objects(recorder.tracks).flatMap((track) => objects(track.clips)).find((clip) => str(clip.id) === ids[0]);
    const valid = ids.length === 1 && str(analysis.id) === ids[0] && num(analysis.revision, -1) === num(recorder.revision);
    const busy = disabled || str(recorder.playbackStatus) === "playing";
    return <details><summary>Audio cleanup &amp; analysis</summary>
        <p className="muted">Select one clip and stop playback. Grouped partners stay aligned. Original media remains available to Undo.</p>
        <div className="recorder-tools-grid">
            <label className="field"><span>SILENCE THRESHOLD (dBFS)</span><input type="number" min="-96" max="-6" value={threshold} onChange={(event) => setThreshold(Number(event.target.value))} /></label>
            <label className="field"><span>MINIMUM SILENCE (ms)</span><input type="number" min="50" max="5000" value={minimumMs} onChange={(event) => setMinimumMs(Number(event.target.value))} /></label>
            <label className="field"><span>EDGE PADDING (ms)</span><input type="number" min="0" max="100" value={paddingMs} onChange={(event) => setPaddingMs(Number(event.target.value))} /></label>
            <button type="button" className="btn" disabled={busy || ids.length !== 1} onClick={() => void command("production/analyze", { id: ids[0], threshold, minimumMs, paddingMs })}>ANALYZE CLIP</button>
            <button type="button" className="btn" disabled={busy || !valid || !objects(analysis.silence).length} onClick={() => void command("production/strip-silence", { id: ids[0] })}>STRIP DETECTED SILENCE</button>
        </div>
        {str(analysis.id) === ids[0] && <div>
            <p className="muted">{valid ? "Analysis matches this version." : "Project changed; analyze again before stripping."} DC: {num(analysis.dcLeft).toFixed(5)} / {num(analysis.dcRight).toFixed(5)} · peak {num(analysis.peak).toFixed(3)}.</p>
            <details><summary>Detected silence · {objects(analysis.silence).length} ranges (up to 256)</summary><ul>{objects(analysis.silence).map((gap, index) => <li key={index}>{recorderTime(num(gap.start) / rate)}–{recorderTime(num(gap.end) / rate)}</li>)}</ul></details>
            {num(analysis.tempoEstimate) > 0 && <>
                <p>Tempo estimate: {num(analysis.tempoEstimate).toFixed(1)} BPM · confidence {Math.round(num(analysis.confidence) * 100)}%. Check against the phrase before applying.</p>
                <button type="button" className="btn" disabled={busy || !valid} onClick={() => void command("project/settings", { bpm: num(analysis.tempoEstimate) })}>USE ESTIMATED TEMPO</button>
            </>}
        </div>}
        <details><summary>Process with preview</summary><div className="recorder-tools-grid">
            <label className="field"><span>PROCESS</span><select value={operation} onChange={(event) => setOperation(event.target.value)}>
                <option value="dc">Remove DC offset</option><option value="noise">Soft noise-gate cleanup</option><option value="click">Repair isolated clicks</option><option value="stretch">Stretch · preserve pitch</option><option value="pitch">Pitch shift · preserve duration</option>
            </select></label>
            {operation === "stretch" && <label className="field"><span>DURATION MULTIPLIER</span><input type="number" min=".5" max="2" step=".01" value={ratio} onChange={(event) => setRatio(Number(event.target.value))} /></label>}
            {operation === "pitch" && <label className="field"><span>SEMITONES</span><input type="number" min="-12" max="12" step=".1" value={semitones} onChange={(event) => setSemitones(Number(event.target.value))} /></label>}
            <button type="button" className="btn" disabled={busy || bool(recorder.exporting) || ids.length !== 1 || (needsStretch && !bool(recorder.stretchAvailable))} onClick={() => void command("production/process-preview", { id: ids[0], operation, ratio, semitones, threshold })}>RENDER PREVIEW</button>
            <label className="field"><span>FIT PHRASE TO BARS</span><input type="number" min="1" max="64" step="1" value={bars} onChange={(event) => setBars(Number(event.target.value))} /></label>
            <button type="button" className="btn" disabled={busy || bool(recorder.exporting) || ids.length !== 1 || !bool(recorder.stretchAvailable)} onClick={() => void command("production/process-preview", { id: ids[0], operation: "stretch", bars })}>PREVIEW FIT TO BARS</button>
        </div>
            <p className="muted">Preview does not change the arrangement. Noise cleanup is a soft gate; click repair targets isolated spikes. Listen before applying. Pitch/stretch needs SoundTouch and currently supports 8–48 kHz projects, clips of 200 ms–10 minutes, duration 0.5–2x and ±12 semitones. Grouped partners are processed together.</p>
        </details>
        {!compact && selected && <RecorderTimingTools key={str(selected.id) + num(recorder.revision)} recorder={recorder} clip={selected} rate={rate} disabled={busy} command={command} />}
        {previewClips.length > 0 && <div className="recorder-processing-preview">
            <strong>Preview: {str(preview.operation)} · {previewClips.length} clip(s)</strong>
            <select aria-label="Preview clip" value={str(audible?.id)} onChange={(event) => setPreviewClip(event.target.value)}>{previewClips.map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name) || str(item.id)}</option>)}</select>
            {audible && <audio key={str(preview.token) + str(audible.id)} controls preload="none" src={`/api/recorder/export?kind=preview&track=${encodeURIComponent(str(audible.id))}&token=${encodeURIComponent(str(preview.token))}`} />}
            <small className="muted">Processed-source audition, before clip/mixer gain and effects. {previewCurrent ? "Ready to apply." : "Project changed; render a fresh preview before applying."}</small>
            <div className="recorder-button-group">
                <button type="button" className="btn btn-accent" disabled={busy || !previewCurrent} onClick={() => void command("production/process-apply")}>APPLY · UNDO AVAILABLE</button>
                <button type="button" className="btn" disabled={disabled} onClick={() => void command("production/process-discard")}>DISCARD PREVIEW</button>
            </div>
        </div>}
        <button type="button" className="btn" onClick={() => {
            const now = performance.now(), last = taps.current[taps.current.length - 1];
            taps.current = last !== undefined && now - last < 2000 ? [...taps.current.slice(-7), now] : [now];
            if (taps.current.length >= 3) setTapBpm(Math.max(30, Math.min(300, 60000 * (taps.current.length - 1) / (now - taps.current[0]))));
        }}>TAP PHRASE TEMPO</button>
        {tapBpm > 0 && <button type="button" className="btn" disabled={busy} onClick={() => void command("project/settings", { bpm: Math.round(tapBpm * 10) / 10 })}>USE {tapBpm.toFixed(1)} BPM</button>}
    </details>;
}
