import { useState } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";

type Props = { recorder: JsonObject; tracks: JsonObject[]; rate: number; range: [number, number]; disabled: boolean };
export function RecorderExportTools({ recorder, tracks, rate, range, disabled }: Props) {
    const settings = obj(recorder.settings), result = obj(obj(recorder.tools).exportAnalysis);
    const [kind, setKind] = useState("mix"), [track, setTrack] = useState(""), [scope, setScope] = useState("song");
    const [format, setFormat] = useState("pcm24"), [outputRate, setOutputRate] = useState(0), [tail, setTail] = useState(num(settings.exportTail)), [padding, setPadding] = useState(0);
    const [headroom, setHeadroom] = useState(-1), [normalize, setNormalize] = useState(false), [dither, setDither] = useState(true);
    const section = objects(settings.sections).find((item) => str(item.id) === scope);
    const bounds = scope === "range" ? [Math.round(range[0] * rate), Math.round(range[1] * rate)] : section ? [num(section.start), num(section.end)] : undefined;
    const destinations = kind === "bus" ? objects(settings.buses) : tracks;
    const chosen = destinations.find((item) => str(item.id) === track);
    const unavailable = disabled || bool(recorder.exporting) || !str(recorder.projectId) || num(recorder.duration) <= 0 || (["stem", "dry", "bus"].includes(kind) && !chosen) || (scope !== "song" && (!bounds || bounds[1] <= bounds[0]));
    return <details className="recorder-export-tools" open><summary>Export audio</summary>
        <div className="recorder-export-grid">
            <label className="field"><span>OUTPUT</span><select value={kind} onChange={(event) => { setKind(event.target.value); setTrack(""); }}><option value="mix">Stereo mix</option><option value="stem">Processed track stem</option><option value="dry">Dry edited track stem</option><option value="bus">Bus stem</option><option value="batch">All processed stems · TAR</option><option value="batch-dry">All dry stems · TAR</option></select></label>
            {["stem", "dry", "bus"].includes(kind) && <label className="field"><span>TRACK / BUS</span><select value={chosen ? track : ""} onChange={(event) => setTrack(event.target.value)}><option value="">Choose…</option>{destinations.map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name)}</option>)}</select></label>}
            <label className="field"><span>RANGE</span><select value={scope} onChange={(event) => setScope(event.target.value)}><option value="song">Whole song · aligned from zero</option><option value="range">Current S–E selection</option>{objects(settings.sections).map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name)}</option>)}</select></label>
            <label className="field"><span>FORMAT</span><select value={format} onChange={(event) => setFormat(event.target.value)}><option value="pcm16">16-bit PCM</option><option value="pcm24">24-bit PCM</option><option value="float32">32-bit float</option></select></label>
            <label className="field"><span>SAMPLE RATE</span><select value={outputRate} onChange={(event) => setOutputRate(Number(event.target.value))}><option value="0">Project rate · {rate} Hz</option>{[44100, 48000, 88200, 96000, 192000].filter((hz) => hz !== rate).map((hz) => <option key={hz} value={hz}>{hz} Hz</option>)}</select></label>
            <label className="field"><span>EFFECT TAIL (s)</span><input type="number" min="0" max="10" step=".1" value={tail} onChange={(event) => setTail(Number(event.target.value))} /></label>
            <label className="field"><span>END PADDING (s)</span><input type="number" min="0" max="60" step=".1" value={padding} onChange={(event) => setPadding(Number(event.target.value))} /></label>
            <label className="field"><span>HEADROOM / NORMALIZED PEAK (dBFS)</span><input type="number" min="-24" max="0" step=".1" value={headroom} onChange={(event) => setHeadroom(Number(event.target.value))} /></label>
            <label><input type="checkbox" checked={normalize} onChange={(event) => setNormalize(event.target.checked)} /> Peak normalize each output before headroom</label>
            <label><input type="checkbox" checked={dither} disabled={format === "float32"} onChange={(event) => setDither(event.target.checked)} /> TPDF dither for PCM output</label>
            <button type="button" className="btn btn-accent" disabled={unavailable || ![tail, padding, headroom].every(Number.isFinite)} onClick={() => {
                const query = new URLSearchParams({ kind, track, format, projectId: str(recorder.projectId), revision: String(num(recorder.revision)), rate: String(outputRate || rate), tail: String(tail), padding: String(padding), headroom: String(headroom), normalize: normalize ? "1" : "0", dither: dither ? "1" : "0" });
                if (bounds) { query.set("start", String(bounds[0])); query.set("end", String(bounds[1])); }
                const link = document.createElement("a"); link.href = "/api/recorder/export?" + query; link.download = ""; link.click();
            }}>EXPORT + DOWNLOAD</button>
        </div>
        <div className="recorder-button-group">{[{ kind: "archive", name: "DOWNLOAD PORTABLE PROJECT" }, { kind: "summary", name: "DOWNLOAD PROJECT SUMMARY" }].map((action) => <button key={action.kind} type="button" className="btn" disabled={disabled || bool(recorder.exporting) || !str(recorder.projectId)} onClick={() => {
            const query = new URLSearchParams({ kind: action.kind, projectId: str(recorder.projectId), revision: String(num(recorder.revision)) });
            const link = document.createElement("a"); link.href = "/api/recorder/export?" + query; link.download = ""; link.click();
        }}>{action.name}</button>)}</div>
        <p className="muted">Stems share the song end and begin at zero unless a range/section is selected. Dry stems retain clip edits but bypass track effects, faders, pan, sends and automation. Processed stems include the track mix; bus stems include their contributing routes. Individual stem normalization changes relative levels. Headroom is gain attenuation; peak normalization is separate from loudness normalization.</p>
        {!bool(recorder.loudnessAvailable) && <small className="muted">LUFS/true-peak analysis needs libebur128 in the Pi build. Sample-peak and clipping statistics remain available.</small>}
        {str(result.projectId) === str(recorder.projectId) && str(result.name) && <p className="muted">
            Last export: {str(result.name)} · {num(result.rate)} Hz · sample peak {num(result.samplePeak) > 0 ? (20 * Math.log10(num(result.samplePeak))).toFixed(2) + " dBFS" : "silence"} · {num(result.clippedFrames)} clipped frames.
            {bool(result.loudnessAvailable) && <> Integrated: {typeof result.lufs === "number" ? num(result.lufs).toFixed(2) + " LUFS" : "silence / below gate"} · true peak {num(result.truePeak) > 0 ? (20 * Math.log10(num(result.truePeak))).toFixed(2) + " dBTP" : "silence"}.</>}
        </p>}
    </details>;
}
