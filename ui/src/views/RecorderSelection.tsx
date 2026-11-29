import { useEffect, useRef, useState, type PointerEvent } from "react";

export type TimeRange = [number, number];
export function recorderTime(seconds: number): string {
    const ms = Math.round(Math.max(0, seconds) * 1000);
    return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}
function TimeField({ label, value, disabled, onCommit }: { label: string; value: number; disabled: boolean; onCommit: (time: number) => void }) {
    const [draft, setDraft] = useState(recorderTime(value));
    const active = useRef(false), cancelled = useRef(false);
    useEffect(() => { if (!active.current) setDraft(recorderTime(value)); }, [value]);
    const commit = () => {
        active.current = false;
        if (cancelled.current) { cancelled.current = false; setDraft(recorderTime(value)); return; }
        if (draft === recorderTime(value)) return;
        const parts = draft.trim().split(":");
        const valid = parts.length <= 3 && parts.every((part) => /^\d+(\.\d+)?$/.test(part));
        const time = valid ? parts.reduce((total, part) => total * 60 + Number(part), 0) : NaN;
        if (Number.isFinite(time) && time <= 86400) { setDraft(recorderTime(time)); onCommit(time); }
        else setDraft(recorderTime(value));
    };
    return <label className="recorder-time-field"><span>{label}</span><input aria-label={label} value={draft} disabled={disabled}
        title="Enter minutes:seconds.milliseconds, hours:minutes:seconds, or seconds."
        onFocus={() => { active.current = true; }} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { cancelled.current = true; active.current = false; setDraft(recorderTime(value)); event.currentTarget.blur(); } }} /></label>;
}
export function SelectionReadout({ range, position, rate, disabled, onRange }: { range: TimeRange; position: number; rate: number; disabled: boolean; onRange: (range: TimeRange) => void }) {
    const set = (edge: number, value: number) => {
        const frameTime = Math.round(value * rate) / rate;
        onRange(edge === 0 ? [frameTime, Math.max(frameTime, range[1])] : [Math.min(range[0], frameTime), frameTime]);
    };
    return <div className="recorder-selection-readout">
        <TimeField label="S · Start" value={range[0]} disabled={disabled} onCommit={(time) => set(0, time)} />
        <TimeField label="E · End" value={range[1]} disabled={disabled} onCommit={(time) => set(1, time)} />
        <TimeField label="Length" value={range[1] - range[0]} disabled={disabled} onCommit={(length) => set(1, Math.min(86400, range[0] + length))} />
        <span title={`${Math.round(position * rate)} samples`}>Playhead <output>{recorderTime(position)}</output></span>
    </div>;
}
export function SelectionBand({ range, playhead = 0, extent, rate, snap, desktop, busy, onRange, onCommit, onGesture }: {
    range: TimeRange; playhead?: number; extent: number; rate: number; snap: number; desktop: boolean; busy: boolean;
    onRange: (range: TimeRange) => void; onCommit: (range: TimeRange) => void; onGesture: (active: boolean) => void;
}) {
    const surface = useRef<HTMLDivElement>(null);
    const [activeEdge, setActiveEdge] = useState<0 | 1>(0);
    const [width, setWidth] = useState(800);
    useEffect(() => {
        const element = surface.current; if (!element) return;
        const measure = () => setWidth(element.getBoundingClientRect().width);
        const observer = new ResizeObserver(measure); observer.observe(element); measure();
        return () => observer.disconnect();
    }, []);
    // When heads coincide, stagger only their grips. Their vertical lines and
    // times remain exact, and the white playhead retains its own grab area.
    const near = (a: number, b: number) => Math.abs(a - b) / Math.max(1e-9, extent) * width < (desktop ? 28 : 40);
    const startGrip = near(range[0], playhead) ? 22 : 0;
    let endGrip = near(range[1], playhead) ? 22 : 0;
    if (near(range[0], range[1]) && endGrip === startGrip) endGrip += 22;

    const gesture = useRef<{ pointer: number; edge: number; original: TimeRange; origin: number; offset: number; last: TimeRange; moved: boolean; grip: boolean; x: number }>();
    const onGestureRef = useRef(onGesture);
    onGestureRef.current = onGesture;
    useEffect(() => () => { gesture.current = undefined; onGestureRef.current(false); }, []);
    const timeAt = (x: number) => { const rect = surface.current!.getBoundingClientRect(); return Math.max(0, Math.min(86400, (x - rect.left) / Math.max(1, rect.width) * extent)); };
    const update = (event: PointerEvent<HTMLDivElement>, snapToGrid = false) => {
        const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
        g.moved ||= g.grip ? event.clientX !== g.x : Math.abs(event.clientX - g.x) > 3;
        const q = (value: number) => Math.round(Math.max(0, Math.min(86400, snapToGrid && !event.altKey && snap > 0 ? Math.round(value / snap) * snap : value)) * rate) / rate;
        if (g.grip && !g.moved) { g.last = g.original; return; }
        const time = q(timeAt(event.clientX) - g.offset);
        if (g.edge === 2 && g.moved) {
            const length = g.original[1] - g.original[0];
            const start = Math.max(0, Math.min(86400 - length, q(g.original[0] + timeAt(event.clientX) - g.origin)));
            g.last = [start, start + length];
        } else {
            const edge = g.edge === 2 ? 0 : g.edge;
            g.last = edge === 0 && g.original[0] === g.original[1] && !g.grip ? [time, time] : edge === 0 ? [Math.min(time, g.original[1]), Math.max(time, g.original[1])]
                : [Math.min(g.original[0], time), Math.max(g.original[0], time)];
        }
        onRange(g.last);
    };
    const finish = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
        const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
        if (!cancel && !busy) update(event, true);
        gesture.current = undefined; onGesture(false);
        if (cancel || busy) onRange(g.original); else onCommit(g.last);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    return <div className="recorder-arrange-row recorder-selection-row">
        <div className="recorder-track-header recorder-selection-label">{desktop ? "SELECTION · L: START / R: END" : <>
            <button type="button" aria-pressed={activeEdge === 0} onClick={() => setActiveEdge(0)}>S</button>
            <button type="button" aria-pressed={activeEdge === 1} onClick={() => setActiveEdge(1)}>E</button></>}</div>
        <div ref={surface} className="recorder-selection-band" onContextMenu={(event) => event.preventDefault()}
            title="Left-click sets Start; right-click sets End. Drag S/E handles or the shaded range smoothly; Snap applies on release. Alt bypasses snap."
            onPointerDown={(event) => {
                if (busy || gesture.current || !event.isPrimary || event.button > 2 || event.button === 1) return;
                event.preventDefault();
                const target = (event.target as HTMLElement).closest<HTMLElement>("[data-edge]");
                const edge = event.button === 2 ? 1 : target ? Number(target.dataset.edge) : desktop ? 0 : activeEdge;
                if (target?.getAttribute("role") === "slider") target.focus({ preventScroll: true });
                const origin = timeAt(event.clientX);
                gesture.current = { pointer: event.pointerId, edge, original: [...range], origin, offset: target && edge < 2 && event.button !== 2 ? origin - range[edge] : 0, last: [...range], moved: false, grip: !!target && edge < 2 && event.button !== 2, x: event.clientX };
                event.currentTarget.setPointerCapture(event.pointerId); onGesture(true);
                if (edge !== 2) update(event);
            }} onPointerMove={(event) => update(event)} onPointerUp={(event) => finish(event)} onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={(event) => { if (event.target === event.currentTarget) finish(event, true); }}>
            {range[1] > range[0] && <div data-edge="2" className="recorder-selection-fill" style={{ left: `${range[0] / extent * 100}%`, width: `${(range[1] - range[0]) / extent * 100}%` }} />}
            {range.map((time, edge) => <div key={edge} data-edge={edge} role="slider" tabIndex={busy ? -1 : 0} aria-disabled={busy}
                aria-label={edge === 0 ? "Selection start" : "Selection end"} aria-valuemin={0} aria-valuemax={86400} aria-valuenow={time} aria-valuetext={recorderTime(time)}
                className={`recorder-selection-handle edge-${edge}${edge === 0 && time === 0 ? " at-zero" : ""}`} style={{ left: `${time / extent * 100}%` }} title={`${edge === 0 ? "Start" : "End"} ${recorderTime(time)}`}
                onKeyDown={(event) => {
                    if (busy || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                    event.preventDefault(); event.stopPropagation();
                    const value = Math.max(0, Math.min(86400, time + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : event.altKey ? 1 / rate : .001)));
                    onCommit(edge === 0 ? [Math.min(value, range[1]), range[1]] : [range[0], Math.max(value, range[0])]);
                }}><span aria-hidden="true" className="recorder-selection-grip" style={{ top: edge === 0 ? startGrip : endGrip }} />
                    <b>{edge === 0 ? "S" : "E"}</b><output className="recorder-selection-time" style={{ top: (edge === 0 ? startGrip : endGrip) + 14 }}>{edge === 0 ? "S " : "E "}{recorderTime(time)}</output></div>)}
        </div>
    </div>;
}
