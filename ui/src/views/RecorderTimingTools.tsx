import { useRef, useState } from "react";
import { bool, num, obj, str, type JsonObject } from "../json";
import { recorderTime } from "./RecorderSelection";

type Marker = { source: number; target: number };
type Props = { recorder: JsonObject; clip: JsonObject; rate: number; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void> };
export function RecorderTimingTools({ recorder, clip, rate, disabled, command }: Props) {
    const [markers, setMarkers] = useState<Marker[]>([]), [subdivision, setSubdivision] = useState(1), [strength, setStrength] = useState(100);
    const drag = useRef<{ pointer: number; index: number; before: Marker[] }>();
    const analysis = obj(obj(recorder.tools).analysis), length = num(clip.length), start = num(clip.start);
    const current = str(analysis.id) === str(clip.id) && num(analysis.revision, -1) === num(recorder.revision);
    const busy = disabled || !bool(recorder.stretchAvailable) || !str(clip.id) || str(recorder.playbackStatus) === "playing";
    const preview = () => void command("production/process-preview", { id: str(clip.id), operation: "warp", markers: [...markers].sort((a, b) => a.source - b.source) });
    return <details><summary>Timing correction &amp; stretch markers</summary>
        <p className="muted">Clip endpoints stay fixed. Drag a marker to move its sound in time, or enter exact seconds relative to the clip. Render, listen, then Apply below. Grouped partners need matching boundaries. Segments need at least 200 ms and support 0.5–2x stretching; joins use 2 ms tapers.</p>
        <div className="recorder-tools-grid">
            <label className="field"><span>QUANTIZE GRID</span><select value={subdivision} onChange={(event) => setSubdivision(Number(event.target.value))}><option value={1}>Beat</option><option value={2}>Half beat</option><option value={4}>Quarter beat</option></select></label>
            <label className="field"><span>STRENGTH (%)</span><input type="number" min="0" max="100" value={strength} onChange={(event) => setStrength(Number(event.target.value))} /></label>
            <button type="button" className="btn" disabled={busy || !current} onClick={() => void command("production/process-preview", { id: str(clip.id), operation: "quantize", subdivision, strength: strength / 100 })}>PREVIEW QUANTIZE</button>
            <button type="button" className="btn" disabled={busy || !current} onClick={() => { let previous = 0; setMarkers((Array.isArray(analysis.transients) ? analysis.transients : []).filter((frame): frame is number => typeof frame === "number").map((frame) => frame - start).filter((frame) => { if (frame - previous < rate / 5 || length - frame < rate / 5) return false; previous = frame; return true; }).slice(0, 62).map((frame) => ({ source: frame, target: frame }))); }}>LOAD DETECTED ONSETS</button>
        </div>
        <svg className="recorder-timing-graph" viewBox="0 0 600 80" preserveAspectRatio="none" aria-label="Timing markers: blue source ticks and orange draggable destinations"
            onPointerDown={(event) => { const index = (event.target as Element).getAttribute("data-marker"); if (busy || event.button !== 0 || !event.isPrimary || index === null) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { pointer: event.pointerId, index: Number(index), before: markers }; }}
            onPointerMove={(event) => { const active = drag.current; if (!active || active.pointer !== event.pointerId) return; const rect = event.currentTarget.getBoundingClientRect(); const frame = Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * length); setMarkers((items) => items.map((item, index) => index === active.index ? { ...item, target: frame } : item)); }}
            onPointerUp={(event) => { if (drag.current?.pointer !== event.pointerId) return; drag.current = undefined; event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={() => { if (drag.current) setMarkers(drag.current.before); drag.current = undefined; }}
            onLostPointerCapture={() => { if (drag.current) setMarkers(drag.current.before); drag.current = undefined; }}>
            <path d="M 0 15 H 600 M 0 65 H 600" stroke="currentColor" />
            {markers.map((marker, index) => <g key={index}><path d={`M ${marker.source / Math.max(1, length) * 600} 15 L ${marker.target / Math.max(1, length) * 600} 65`} stroke="#8598ac" /><path d={`M ${marker.source / Math.max(1, length) * 600} 5 v 20`} stroke="#5caeff" /><circle data-marker={index} cx={marker.target / Math.max(1, length) * 600} cy="65" r="7" fill="#ffb153" /></g>)}
        </svg>
        <small>Clip: {recorderTime(length / rate)}. Analyze first for detected-onset quantization. Closely spaced or unsafe onsets are skipped.</small>
        <div className="recorder-timing-markers">{markers.map((marker, index) => <div key={index}>
            <input aria-label={`Marker ${index + 1} source seconds`} type="number" min="0" max={length / rate} step=".001" value={marker.source / rate} onChange={(event) => setMarkers(markers.map((item, at) => at === index ? { ...item, source: Math.round(Number(event.target.value) * rate) } : item))} />
            <span>→</span><input aria-label={`Marker ${index + 1} destination seconds`} type="number" min="0" max={length / rate} step=".001" value={marker.target / rate} onChange={(event) => setMarkers(markers.map((item, at) => at === index ? { ...item, target: Math.round(Number(event.target.value) * rate) } : item))} />
            <button type="button" className="btn" aria-label={`Remove marker ${index + 1}`} onClick={() => setMarkers(markers.filter((_, at) => at !== index))}>×</button>
        </div>)}</div>
        <div className="recorder-button-group"><button type="button" className="btn" disabled={busy || markers.length >= 62} onClick={() => { const frame = Math.round(length / 2); setMarkers([...markers, { source: frame, target: frame }]); }}>ADD MARKER</button><button type="button" className="btn" disabled={busy || !markers.length} onClick={preview}>RENDER TIMING PREVIEW</button><button type="button" className="btn" disabled={!markers.length} onClick={() => setMarkers([])}>CLEAR MARKERS</button></div>
    </details>;
}
