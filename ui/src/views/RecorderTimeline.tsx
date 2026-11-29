import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { arr, bool, num, obj, objects, str, type JsonObject } from "../json";

import { SelectionBand, recorderTime } from "./RecorderSelection";

export const MIN_RECORDER_ZOOM = 0.25;
export const MAX_RECORDER_ZOOM = 256;

type MoveItem = { clip: JsonObject; trackIndex: number };
type MovePreview = { items: MoveItem[]; shift: number; delta: number; destination: string; start: number; reason: string };
type ClipGesture = { id: string; pointer: number; element: HTMLElement; touch: boolean; active: boolean; timer?: number;
    x: number; y: number; clientX: number; clientY: number; alt: boolean; shift: boolean;
    width: number; extent: number; grab: number; start: number; offset: number; length: number;
    sourceFrames: number; revision: number; projectId: string; reversed: boolean; fadeIn: number; fadeOut: number;
    ids: string[]; items: MoveItem[]; anchorIndex: number; trackIds: string[];
    kind: string; changed: boolean; extra?: JsonObject; preview?: { start: number; offset: number; length: number }; move?: MovePreview };

type Props = {
    projectId: string;
    tracks: JsonObject[];
    rate: number;
    duration: number;
    position: number;
    bpm: number;
    beats: number;
    beatUnit: number;
    desktop: boolean;
    busy: boolean;
    playing: boolean;
    selected: string;
    zoom: number;
    snap: number;
    revision: number;
    fitRequest: number;
    loop: { enabled: boolean; start: number; end: number };
    selectedIds: string[];
    tool: string;
    range: [number, number];
    dropouts: JsonObject[];
    markers: JsonObject[];
    onRange: (range: [number, number]) => void;
    onRangeCommit: (range: [number, number]) => void;
    onPositionPreview: (position: number) => void;
    onContext: (id: string, x: number, y: number) => void;
    onZoom: (zoom: number) => void;
    onSelect: (id: string, add?: boolean) => void;
    onSelection: (ids: string[]) => void;
    onSeek: (seconds: number) => void;
    onEdit: (operation: string, payload: JsonObject) => void;
    onTrack: (track: JsonObject, patch: JsonObject) => void;
};

export function ClipWaveform({ clip }: { clip: JsonObject }) {
    const peaks = arr(clip.waveform);
    return <svg viewBox="0 0 128 64" preserveAspectRatio="none" aria-hidden="true" className="recorder-clip-wave">
        {peaks.map((peak, index) => <line key={index} x1={index} x2={index}
            y1={32 - num(peak) * 29} y2={32 + num(peak) * 29} />)}
    </svg>;
}

export function RecorderTimeline(props: Props) {
    const { tracks, rate, duration, position, bpm, beats, beatUnit, desktop, busy, selected, zoom, snap, loop,
        onSelect, onSeek, onEdit, onTrack } = props;
    const scroll = useRef<HTMLDivElement>(null);
    const ruler = useRef<HTMLDivElement>(null);
    const bar = 60 / bpm * 4 / beatUnit * beats;
    const extent = Math.max(bar * 4, duration + bar, loop.enabled ? loop.end : 0,
        ...props.markers.map((marker) => num(marker.frame) / rate + bar)) / Math.min(1, zoom);
    const geometry = useRef<{ zoom: number; extent: number; width: number; left: number; header: number; viewport: number; fit: number }>();
    const [preview, setPreview] = useState<{ id: string; start: number; offset: number; length: number }>();
    const gesture = useRef<ClipGesture>();
    const [movePreview, setMovePreview] = useState<MovePreview>();
    const movingIds = new Set(movePreview?.items.map((item) => str(item.clip.id)));
    const dragFrame = useRef<number>();
    const cancelDragRef = useRef<() => void>(() => {});
    const updateMoveRef = useRef<(x: number, y: number, alt: boolean, shift: boolean) => void>(() => {});
    const box = useRef<{ start: number; track: number }>();
    const [takeLanes, setTakeLanes] = useState<Set<string>>(() => new Set());
    const compDrag = useRef<{ pointer: number; start: number }>();
    const seekDrag = useRef<{ pointer: number; projectId: string; revision: number }>();
    const selectionDragging = useRef(false);
    const [seekPreview, setSeekPreview] = useState<number>();
    const visiblePlayhead = useRef(position);
    visiblePlayhead.current = seekPreview ?? position;
    const pendingSeek = useRef<{ seconds: number; timer: number }>();
    const clearPendingSeek = () => {
        if (pendingSeek.current) window.clearTimeout(pendingSeek.current.timer);
        pendingSeek.current = undefined;
    };
    useEffect(() => () => {
        if (pendingSeek.current) window.clearTimeout(pendingSeek.current.timer);
    }, []);
    const [viewport, setViewport] = useState({ left: 0, width: 800, laneWidth: 630 });
    useEffect(() => {
        const element = scroll.current; if (!element) return;
        let frame = 0;
        const measure = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                const content = element.querySelector<HTMLElement>(".recorder-arrange-content");
                const header = element.querySelector<HTMLElement>(".recorder-track-header")?.getBoundingClientRect().width ?? 0;
                const width = Math.max(1, ruler.current?.getBoundingClientRect().width ?? ((content?.offsetWidth ?? element.clientWidth) - header));
                const before = geometry.current;
                // Clip edits can resize the inspector and add/remove a vertical
                // scrollbar. Percentage widths magnify that small change at high
                // zoom, so retain the same time at the same screen coordinate.
                if (before && (Math.abs(before.width - width) > .01 || Math.abs(before.header - header) > .01)) {
                    const headX = before.header + visiblePlayhead.current / before.extent * before.width - before.left;
                    const x = headX >= before.header && headX <= before.viewport ? headX : (before.header + before.viewport) / 2;
                    const seconds = (before.left + x - before.header) / before.width * before.extent;
                    element.scrollLeft = header + seconds / before.extent * width - x;
                }
                if (before) {
                    geometry.current = { ...before, left: element.scrollLeft, header, width, viewport: element.clientWidth };
                }
                const next = { left: element.scrollLeft, width: element.clientWidth - header, laneWidth: width };
                setViewport((old) => old.left === next.left && old.width === next.width && old.laneWidth === next.laneWidth ? old : next);
            });
        };
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        const content = element.querySelector<HTMLElement>(".recorder-arrange-content");
        if (content) observer.observe(content);
        const onScroll = () => {
            if (geometry.current) geometry.current.left = element.scrollLeft;
            measure();
        };
        element.addEventListener("scroll", onScroll, { passive: true }); measure();
        return () => { cancelAnimationFrame(frame); observer.disconnect(); element.removeEventListener("scroll", onScroll); };
    }, [desktop]);
    useEffect(() => {
        if (busy || (pendingSeek.current && (Math.abs(position - pendingSeek.current.seconds) <= 1 / rate || (props.playing && position >= pendingSeek.current.seconds && position - pendingSeek.current.seconds < .15)))) {
            clearPendingSeek(); seekDrag.current = undefined; setSeekPreview(undefined);
        }
    }, [busy, position, props.playing, rate]);
    useEffect(() => {
        clearPendingSeek(); seekDrag.current = undefined; setSeekPreview(undefined);
        box.current = undefined; compDrag.current = undefined;
    }, [props.projectId, props.revision]);
    const wheelAnchor = useRef<{ seconds: number; x: number }>();
    const wheelZoom = useRef(zoom);
    useLayoutEffect(() => {
        wheelZoom.current = zoom;
        const element = scroll.current, surface = ruler.current;
        if (!element || !surface) return;
        const header = element.querySelector<HTMLElement>(".recorder-track-header")?.getBoundingClientRect().width ?? 0;
        const width = surface.getBoundingClientRect().width;
        const before = geometry.current;
        let anchor = wheelAnchor.current;
        if (!anchor && before && before.fit === props.fitRequest
            && (before.zoom !== zoom || before.extent !== extent || Math.abs(before.width - width) > .01 || Math.abs(before.header - header) > .01)) {
            const headX = before.header + (seekPreview ?? position) / before.extent * before.width - before.left;
            // Zoom and clip/layout edits preserve the playhead screen position
            // when visible; otherwise preserve the visible timeline center.
            const x = headX >= before.header && headX <= before.viewport ? headX : (before.header + before.viewport) / 2;
            anchor = { seconds: (before.left + x - before.header) / before.width * before.extent, x };
        }
        if (anchor) element.scrollLeft = header + anchor.seconds / extent * width - anchor.x;
        wheelAnchor.current = undefined;
        geometry.current = { zoom, extent, width: Math.max(1, width), left: element.scrollLeft,
            header, viewport: element.clientWidth, fit: props.fitRequest };
    }, [zoom, extent, props.fitRequest, desktop]);
    useEffect(() => {
        const element = scroll.current; if (!element || !desktop) return;
        const wheel = (event: WheelEvent) => {
            if (gesture.current || box.current || selectionDragging.current || seekDrag.current !== undefined || event.altKey) return;
            if (event.target instanceof Element && event.target.closest("input, select, button, .recorder-track-header")) return;
            if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
                event.preventDefault();
                const delta = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX;
                element.scrollLeft += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1);
                return;
            }
            if (!event.deltaY) return;
            event.preventDefault();
            const current = wheelZoom.current;
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
            const next = Math.max(MIN_RECORDER_ZOOM, Math.min(MAX_RECORDER_ZOOM, current * Math.exp(-Math.max(-100, Math.min(100, delta)) * .003)));
            if (next === current) return;
            const surface = ruler.current, scale = geometry.current;
            const x = event.clientX - element.getBoundingClientRect().left - element.clientLeft;
            if (surface && scale) {
                const rect = surface.getBoundingClientRect();
                // Use the geometry actually on screen, not an accumulated
                // zoom request that React may not have painted yet.
                wheelAnchor.current = {
                    seconds: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))) * scale.extent,
                    x
                };
            }
            wheelZoom.current = next;
            props.onZoom(next);
        };
        element.addEventListener("wheel", wheel, { passive: false }); return () => element.removeEventListener("wheel", wheel);
    }, [desktop, props.onZoom]);
    useEffect(() => {
        if (!props.fitRequest || !scroll.current) return;
        const clip = tracks.flatMap((track) => objects(track.clips)).find((item) => str(item.id) === selected);
        scroll.current.scrollLeft = props.fitRequest > 0 && clip
            ? Math.max(0, num(clip.start) / rate / extent * (scroll.current.scrollWidth - (desktop ? 170 : 100)) - 20) : 0;
    }, [props.fitRequest]);
    const quantize = (seconds: number) => Math.max(0, snap > 0 ? Math.round(seconds / snap) * snap : seconds);
    const timeAt = (event: PointerEvent<HTMLElement>, snapToGrid = false) => {
        const rect = (ruler.current ?? event.currentTarget).getBoundingClientRect();
        const seconds = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))) * (geometry.current?.extent ?? extent);
        return snapToGrid && !event.altKey ? quantize(seconds) : seconds;
    };
    const beginSeek = (event: PointerEvent<HTMLDivElement>) => {
        if (busy || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        clearPendingSeek();
        seekDrag.current = { pointer: event.pointerId, projectId: props.projectId, revision: props.revision };
        event.currentTarget.setPointerCapture(event.pointerId);
        setSeekPreview(timeAt(event));
    };
    const moveSeek = (event: PointerEvent<HTMLDivElement>) => {
        if (seekDrag.current?.pointer !== event.pointerId || busy) return;
        setSeekPreview(timeAt(event));
    };
    const finishSeek = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
        const seeking = seekDrag.current;
        if (seeking?.pointer !== event.pointerId) return;
        seekDrag.current = undefined;
        clearPendingSeek();
        if (!cancel && !busy && seeking.projectId === props.projectId && seeking.revision === props.revision) {
            const seconds = timeAt(event);
            setSeekPreview(seconds);
            pendingSeek.current = { seconds, timer: window.setTimeout(() => {
                pendingSeek.current = undefined; setSeekPreview(undefined);
            }, 1500) };
            onSeek(seconds);
        } else setSeekPreview(undefined);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    const displayPosition = seekPreview ?? position;
    useEffect(() => { props.onPositionPreview(displayPosition); }, [displayPosition, props.onPositionPreview]);
    const clearDrag = () => {
        const g = gesture.current; gesture.current = undefined;
        if (g?.timer !== undefined) window.clearTimeout(g.timer);
        if (dragFrame.current !== undefined) cancelAnimationFrame(dragFrame.current); dragFrame.current = undefined;
        if (g) { g.element.style.touchAction = ""; if (g.element.hasPointerCapture(g.pointer)) g.element.releasePointerCapture(g.pointer); }
        setPreview(undefined); setMovePreview(undefined);
    };
    cancelDragRef.current = clearDrag;
    const updateMove = (clientX: number, clientY: number, alt: boolean, shift: boolean) => {
        const g = gesture.current, element = scroll.current, surface = ruler.current;
        if (!g || !g.active || g.kind !== "move" || !element || !surface) return;
        g.clientX = clientX; g.clientY = clientY; g.alt = alt; g.shift = shift;
        if (!g.changed && !g.touch && Math.hypot(clientX - g.x, clientY - g.y) < 3) return;
        const rect = surface.getBoundingClientRect();
        const rawStart = (clientX - rect.left) / Math.max(1, rect.width) * g.extent - g.grab;
        const horizontalMoved = Math.abs(rawStart - g.start) / g.extent * rect.width >= 3;
        let start = shift || !horizontalMoved ? g.start : rawStart;
        if (horizontalMoved && !shift && !alt && snap > 0) {
            let result = Math.round(start / snap) * snap, distance = 8 / Math.max(1, rect.width) * g.extent;
            for (const track of tracks) for (const clip of objects(track.clips)) if (!g.ids.includes(str(clip.id))) {
                for (const edge of [num(clip.start) / rate, (num(clip.start) + num(clip.length)) / rate]) if (Math.abs(edge - start) < distance) { result = edge; distance = Math.abs(edge - start); }
            }
            for (const marker of props.markers) { const edge = num(marker.frame) / rate; if (Math.abs(edge - start) < distance) { result = edge; distance = Math.abs(edge - start); } }
            start = result;
        }
        const first = Math.min(...g.items.map((item) => num(item.clip.start))), last = Math.max(...g.items.map((item) => num(item.clip.start) + num(item.clip.length)));
        const delta = Math.max(-first, Math.min(86400 * rate - last, Math.round((start - g.start) * rate)));
        // Pointer capture keeps events on the original clip. Resolve the drop
        // row from actual lane rectangles instead of the event/hit-test target,
        // which may still be the captured source or a timeline overlay.
        const viewportRect = element.getBoundingClientRect();
        const headBottom = element.querySelector<HTMLElement>(".recorder-selection-row")?.getBoundingClientRect().bottom ?? viewportRect.top;
        const inside = clientX >= viewportRect.left && clientX < viewportRect.right && clientY >= Math.max(viewportRect.top, headBottom) && clientY < viewportRect.bottom;
        const row = inside ? Array.from(element.querySelectorAll<HTMLElement>("[data-recorder-track]")).find((candidate) => {
            const bounds = candidate.getBoundingClientRect(); return clientY >= bounds.top && clientY < bounds.bottom;
        }) : undefined;
        const lane = row?.querySelector<HTMLElement>(".recorder-arrange-lane"), laneRect = lane?.getBoundingClientRect();
        const index = row ? Number(row.dataset.recorderTrack) : -1;
        const trackShift = index >= 0 ? index - g.anchorIndex : 0;
        let reason = index < 0 || !laneRect || clientX < laneRect.left || clientX > laneRect.right ? "Drop inside a track's timeline" : "";
        const frozen = (track: JsonObject) => !!(str(obj(track.options).freezeTarget) || str(obj(track.options).freezeSource));
        for (const item of g.items) {
            const target = tracks[item.trackIndex + trackShift];
            if (bool(item.clip.locked)) reason = "Unlock all selected/grouped clips first";
            else if (!target) reason = "Not enough tracks to preserve the group's track spacing";
            else if (frozen(tracks[item.trackIndex]) || frozen(target)) reason = "Unfreeze source and destination tracks first";
        }
        g.changed = delta !== 0 || trackShift !== 0;
        g.move = { items: g.items, shift: trackShift, delta, destination: tracks[index] ? str(tracks[index].name) : "No destination", start: (Math.round(g.start * rate) + delta) / rate, reason };
        setMovePreview(g.move);
    };
    updateMoveRef.current = updateMove;
    const autoScroll = () => {
        const g = gesture.current, element = scroll.current;
        if (!g?.active || g.kind !== "move" || !element) { dragFrame.current = undefined; return; }
        const rect = element.getBoundingClientRect(), header = element.querySelector<HTMLElement>(".recorder-track-header")?.getBoundingClientRect().width ?? 0;
        const speed = (at: number, low: number, high: number) => at < low + 32 ? -Math.min(16, (low + 32 - at) / 2) : at > high - 32 ? Math.min(16, (at - high + 32) / 2) : 0;
        if (g.clientX >= rect.left && g.clientX <= rect.right && g.clientY >= rect.top && g.clientY <= rect.bottom) {
            const left = element.scrollLeft, top = element.scrollTop;
            const headBottom = element.querySelector<HTMLElement>(".recorder-selection-row")?.getBoundingClientRect().bottom ?? rect.top;
            element.scrollLeft += speed(g.clientX, rect.left + header, rect.right - 14);
            element.scrollTop += speed(g.clientY, Math.max(rect.top, headBottom), rect.bottom - 14);
            if (left !== element.scrollLeft || top !== element.scrollTop) updateMoveRef.current(g.clientX, g.clientY, g.alt, g.shift);
        }
        dragFrame.current = requestAnimationFrame(autoScroll);
    };
    const startDrag = (event: PointerEvent<HTMLElement>, clip: JsonObject, kind: string) => {
        event.stopPropagation();
        if (event.button !== 0 || !event.isPrimary || gesture.current || compDrag.current) return;
        if (desktop && !busy && kind === "move" && event.shiftKey && (event.ctrlKey || event.metaKey) && event.currentTarget.closest(".recorder-take-lanes")) {
            onSelect(str(clip.id)); compDrag.current = { pointer: event.pointerId, start: timeAt(event) }; event.currentTarget.setPointerCapture(event.pointerId); return;
        }
        if (event.ctrlKey || event.metaKey) { onSelect(str(clip.id), true); return; }
        if (!props.selectedIds.includes(str(clip.id))) onSelect(str(clip.id));
        if (busy || bool(clip.locked) || (!desktop && kind !== "move")) return;
        const lane = event.currentTarget.closest(".recorder-arrange-lane"), surface = ruler.current;
        if (!lane || !surface) return;
        const roots = props.selectedIds.includes(str(clip.id)) ? props.selectedIds : [str(clip.id)];
        const all = tracks.flatMap((track, trackIndex) => objects(track.clips).map((item) => ({ clip: item, trackIndex })));
        const groups = new Set(all.filter((item) => roots.includes(str(item.clip.id))).map((item) => str(item.clip.group)).filter(Boolean));
        const items = all.filter((item) => roots.includes(str(item.clip.id)) || (!!str(item.clip.group) && groups.has(str(item.clip.group))));
        if (!items.length) return;
        const anchorIndex = all.find((item) => str(item.clip.id) === str(clip.id))?.trackIndex ?? 0;
        const rect = surface.getBoundingClientRect(), touch = event.pointerType === "touch";
        const element = event.currentTarget;
        const g: ClipGesture = { id: str(clip.id), pointer: event.pointerId, element, touch, active: !touch,
            x: event.clientX, y: event.clientY, clientX: event.clientX, clientY: event.clientY, alt: event.altKey, shift: event.shiftKey,
            width: lane.getBoundingClientRect().width, extent, grab: (event.clientX - rect.left) / Math.max(1, rect.width) * extent - num(clip.start) / rate,
            start: num(clip.start) / rate, offset: num(clip.offset) / rate, length: num(clip.length) / rate,
            sourceFrames: num(clip.sourceFrames, num(clip.offset) + num(clip.length)), revision: props.revision, projectId: props.projectId,
            reversed: bool(clip.reversed), fadeIn: num(clip.fadeIn) / rate, fadeOut: num(clip.fadeOut) / rate,
            ids: items.map((item) => str(item.clip.id)), items, anchorIndex, trackIds: tracks.map((track) => str(track.id)),
            kind: kind === "move" ? props.tool : kind, changed: false };
        if (g.kind !== "move") g.ids = roots;
        gesture.current = g;
        if (touch) {
            // Native scrolling is allowed until the hold activates. A non-passive
            // touchmove listener below suppresses panning only during a held drag.
            g.timer = window.setTimeout(() => {
                if (gesture.current !== g || !element.isConnected) return;
                try { element.setPointerCapture(g.pointer); } catch { cancelDragRef.current(); return; }
                g.active = true; element.style.touchAction = "none";
                updateMoveRef.current(g.clientX, g.clientY, g.alt, g.shift);
                dragFrame.current = requestAnimationFrame(autoScroll);
            }, 450);
        } else { event.preventDefault(); element.setPointerCapture(event.pointerId); }
    };
    const drag = (event: PointerEvent<HTMLElement>) => {
        if (compDrag.current?.pointer === event.pointerId) {
            const time = timeAt(event); props.onRange([Math.min(time, compDrag.current.start), Math.max(time, compDrag.current.start)]); return;
        }
        const g = gesture.current;
        if (!g || g.pointer !== event.pointerId) return;
        if (!g.active) { g.clientX = event.clientX; g.clientY = event.clientY; if (Math.hypot(event.clientX - g.x, event.clientY - g.y) > 8) clearDrag(); return; }
        if (g.kind === "move") {
            event.preventDefault(); updateMove(event.clientX, event.clientY, event.altKey, event.shiftKey);
            if (g.move && dragFrame.current === undefined) dragFrame.current = requestAnimationFrame(autoScroll);
            return;
        }
        const delta = (event.clientX - g.x) / g.width * g.extent;
        if (Math.abs(event.clientX - g.x) < 3 && !g.changed) return;
        g.changed = true;
        const q = (seconds: number) => {
            if (event.altKey || snap <= 0) return Math.max(0, seconds);
            let result = quantize(seconds), distance = 8 / g.width * extent;
            for (const track of tracks) for (const c of objects(track.clips)) {
                if (g.ids.includes(str(c.id))) continue;
                for (const edge of [num(c.start) / rate, (num(c.start) + num(c.length)) / rate]) if (Math.abs(edge - seconds) < distance) { result = edge; distance = Math.abs(edge - seconds); }
            }
            for (const marker of props.markers) { const edge = num(marker.frame) / rate; if (Math.abs(edge - seconds) < distance) { result = edge; distance = Math.abs(edge - seconds); } }
            return Math.max(0, result);
        };
        let start = g.start, offset = g.offset, length = g.length;
        if (g.kind === "slip") offset = Math.max(0, Math.min(g.sourceFrames / rate - length, g.offset + delta));
        if (g.kind === "left") {
            const edge = Math.max(g.start - g.offset, Math.min(g.start + g.length - 1 / rate, q(g.start + delta)));
            start = edge; offset = g.offset + edge - g.start; length = g.length - edge + g.start;
            if (g.reversed) { offset = g.offset; length = Math.min(length, g.sourceFrames / rate - offset); start = g.start + g.length - length; }
        }
        if (g.kind === "right") length = Math.max(1 / rate, Math.min(g.sourceFrames / rate - g.offset, q(g.start + g.length + delta) - g.start));
        if (g.kind === "right" && g.reversed) { length = Math.max(1 / rate, Math.min(g.offset + g.length, q(g.start + g.length + delta) - g.start)); offset = g.offset + g.length - length; }
        if (g.kind === "fadeIn") g.extra = { fadeIn: Math.round(Math.max(0, Math.min(g.length, g.fadeIn + delta)) * rate) };
        if (g.kind === "fadeOut") g.extra = { fadeOut: Math.round(Math.max(0, Math.min(g.length, g.fadeOut - delta)) * rate) };
        if (g.kind === "repeat") g.extra = { count: Math.max(1, Math.min(128, Math.ceil(Math.max(0, delta) / g.length))), linked: true };
        g.preview = { start, offset, length };
        setPreview({ id: g.id, ...g.preview });
    };
    const finish = (event: PointerEvent<HTMLElement>, cancel = false) => {
        if (compDrag.current?.pointer === event.pointerId) {
            if (!cancel) { const time = timeAt(event); props.onRangeCommit([Math.min(time, compDrag.current.start), Math.max(time, compDrag.current.start)]); }
            compDrag.current = undefined;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            return;
        }
        const g = gesture.current;
        if (!g || g.pointer !== event.pointerId) return;
        if (!cancel && !busy && g.active) drag(event);
        clearDrag();
        if (cancel || busy || !g.active || !g.changed || props.revision !== g.revision || props.projectId !== g.projectId) return;
        if (g.kind === "move" && g.move) {
            if (!g.move.reason) onEdit("selection/move", { ids: g.ids, anchor: g.id, track: g.trackIds[g.anchorIndex + g.move.shift], delta: g.move.delta, revision: g.revision, projectId: g.projectId });
            return;
        }
        if (g.extra) { onEdit(g.kind === "repeat" ? "repeat" : "set", { id: g.id, revision: g.revision, projectId: g.projectId, ...g.extra }); return; }
        if (g.preview) onEdit("set", { id: g.id, revision: g.revision, projectId: g.projectId,
            start: Math.round(g.preview.start * rate), offset: Math.round(g.preview.offset * rate), length: Math.max(1, Math.round(g.preview.length * rate)) });
    };
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (!gesture.current && !compDrag.current) return;
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); compDrag.current = undefined; cancelDragRef.current(); }
            else if ((event.key === "Shift" || event.key === "Alt") && gesture.current?.kind === "move") { const g = gesture.current; updateMoveRef.current(g.clientX, g.clientY, event.altKey, event.shiftKey); }
        };
        const touchMove = (event: TouchEvent) => { if (gesture.current?.active && gesture.current.touch && event.cancelable) event.preventDefault(); };
        const blur = () => { compDrag.current = undefined; cancelDragRef.current(); };
        const element = scroll.current;
        document.addEventListener("keydown", key, true); document.addEventListener("keyup", key, true);
        element?.addEventListener("touchmove", touchMove, { passive: false }); window.addEventListener("blur", blur);
        return () => { document.removeEventListener("keydown", key, true); document.removeEventListener("keyup", key, true); element?.removeEventListener("touchmove", touchMove); window.removeEventListener("blur", blur); cancelDragRef.current(); };
    }, []);
    useEffect(() => { if (busy || (gesture.current && (gesture.current.revision !== props.revision || gesture.current.projectId !== props.projectId))) cancelDragRef.current(); }, [busy, props.revision, props.projectId]);
    // Ruler labels depend on the visible time scale, never the Snap setting.
    // Generate visible ticks instead of hundreds of off-screen bar labels.
    const beat = bar / beats;
    const steps = [beat / 4, beat / 2, beat, bar];
    let coarse = bar * 2;
    while (coarse < extent * 2) { steps.push(coarse); coarse *= 2; }
    const tickStep = steps.find((step) => step / extent * viewport.laneWidth >= 90) ?? coarse;
    const firstTick = Math.max(0, Math.floor(viewport.left / viewport.laneWidth * extent / tickStep));
    const lastTick = Math.min(Math.ceil(extent / tickStep),
        Math.ceil((viewport.left + viewport.width) / viewport.laneWidth * extent / tickStep));
    const ticks = Array.from({ length: Math.max(0, Math.min(512, lastTick - firstTick + 1)) }, (_, index) => {
        const seconds = (firstTick + index) * tickStep;
        const barNumber = Math.floor((seconds + beat * .00001) / bar) + 1;
        const beatNumber = Math.floor((seconds / beat + .00001) % beats) + 1;
        const label = tickStep >= bar ? String(barNumber) : tickStep >= beat
            ? String(barNumber) + "." + String(beatNumber) : seconds.toFixed(2) + "s";
        return { seconds, label };
    });
    return <div className="recorder-arrangement" ref={scroll}>
        {movePreview && <div className="recorder-drag-status" role="status"><output className={movePreview.reason ? "invalid" : ""}>
            {movePreview.reason || `${movePreview.items.length} clip(s) → ${movePreview.destination} · ${recorderTime(movePreview.start)}`}
            <small>{desktop ? "Shift: keep time · Alt: no snap · Escape: cancel" : "Release to move · drag near edges to scroll"}</small>
        </output></div>}
        <div className="recorder-arrange-content" style={{ minWidth: `${Math.max(1, zoom) * 100}%` }}>
            <div className="recorder-arrange-row recorder-ruler-row">
                <div className="recorder-track-header muted">{desktop ? "TRACK / ARM / MUTE / SOLO" : "TRACKS"}</div>
                <div className="recorder-ruler" ref={ruler} data-recorder-help="Click or drag to move the white playhead. The band below sets the blue Start and orange End selection. Wheel zooms; Shift-wheel scrolls sideways."
                    onPointerDown={beginSeek} onPointerMove={moveSeek} onPointerUp={(event) => finishSeek(event)}
                    onPointerCancel={(event) => finishSeek(event, true)} onLostPointerCapture={(event) => { if (event.target === event.currentTarget) finishSeek(event, true); }}
                    title="Drag the white playhead. Set a selection in the band below.">
                    <output className="recorder-head-time" style={{ left: String(Math.max(0, displayPosition) / extent * 100) + "%" }}>{recorderTime(displayPosition)}</output>
                    {ticks.map((tick) => <span key={tick.seconds}
                        style={{ left: String(tick.seconds / extent * 100) + "%" }}>{tick.label}</span>)}
                    {props.markers.map((marker) => <button key={str(marker.id)} type="button" className="recorder-ruler-marker" title={str(marker.name)} aria-label={`Go to ${str(marker.name)}`}
                        disabled={busy} style={{ left: `${num(marker.frame) / rate / extent * 100}%` }} onPointerDown={(event) => event.stopPropagation()} onClick={() => onSeek(num(marker.frame) / rate)}>▾</button>)}
                    <div className="recorder-timeline-cursor" style={{ left: String(Math.max(0, displayPosition) / extent * 100) + "%" }} />
                    <div className="recorder-playhead-grip" role="slider" tabIndex={busy ? -1 : 0}
                        aria-label="Timeline playhead" aria-valuemin={0} aria-valuemax={extent}
                        aria-valuenow={Math.max(0, displayPosition)} aria-valuetext={recorderTime(displayPosition)} aria-disabled={busy}
                        data-recorder-help="Playhead: drag this marker with a mouse or finger. Release to seek to the chosen time. Arrow keys move by 0.01 seconds; Shift-arrow moves by one second."
                        style={{ left: String(Math.max(0, displayPosition) / extent * 100) + "%" }}
                        onKeyDown={(event) => {
                            if (busy || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                            event.preventDefault();
                            event.stopPropagation();
                            onSeek(event.key === "Home" ? 0 : event.key === "End" ? duration
                                : Math.max(0, Math.min(extent, position + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : .01))));
                        }} />

                </div>
            </div>
            <SelectionBand key={`${props.projectId}:${props.revision}`} range={props.range} playhead={displayPosition} extent={extent} rate={rate} snap={snap} desktop={desktop} busy={busy} onRange={props.onRange} onCommit={props.onRangeCommit} onGesture={(active) => { selectionDragging.current = active; }} />
            {tracks.map((track, trackIndex) => {
                const clips = objects(track.clips), expanded = desktop && takeLanes.has(str(track.id));
                const overlapping = new Set<string>(); let lastEnd = -1, lastId = "";
                if (expanded) for (const clip of [...clips].sort((a, b) => num(a.start) - num(b.start))) {
                    if (num(clip.start) < lastEnd) { overlapping.add(str(clip.id)); overlapping.add(lastId); }
                    if (num(clip.start) + num(clip.length) > lastEnd) { lastEnd = num(clip.start) + num(clip.length); lastId = str(clip.id); }
                }
                const laneKey = (clip: JsonObject) => str(clip.takeGroup) ? str(clip.takeGroup) + ":" + num(clip.takeLane)
                    : overlapping.has(str(clip.id)) ? str(clip.id) : "arrangement";
                const lanes = expanded ? [...new Set(clips.map(laneKey))] : [];
                const laneIndices = new Map<string, number>(lanes.map((key, index): [string, number] => [key, index]));
                return <div className={"recorder-arrange-row" + (expanded ? " recorder-take-lanes" : "")} key={str(track.id)} data-recorder-track={trackIndex}
                    style={expanded ? { minHeight: Math.max(78, lanes.length * 46 + 10) } : undefined}>
                <div className="recorder-track-header">
                    <strong title={str(track.name)}>{str(track.name)}{bool(obj(track.options).loopEnabled) ? " ↻" : ""}</strong>
                    {desktop && clips.length > 1 && <button type="button" className="btn" aria-expanded={expanded}
                        title="Show separate take lanes. Ctrl/Cmd+Shift-drag a take to choose a comp range."
                        onClick={() => setTakeLanes((old) => { const next = new Set(old); if (next.has(str(track.id))) next.delete(str(track.id)); else next.add(str(track.id)); return next; })}>{expanded ? "COLLAPSE TAKES" : "TAKE LANES"}</button>}
                    {desktop && <div className="recorder-header-controls">
                        <button type="button" title="Arm track" disabled={busy} aria-pressed={bool(track.armed)}
                            className={`btn${bool(track.armed) ? " btn-danger btn-active" : ""}`}
                            onClick={() => onTrack(track, { armed: !bool(track.armed) })}>R</button>
                        <button type="button" title="Mute track" aria-pressed={bool(track.muted)} className={`btn${bool(track.muted) ? " btn-active" : ""}`}
                            onClick={() => onTrack(track, { muted: !bool(track.muted) })}>M</button>
                        <button type="button" title="Solo track" aria-pressed={bool(track.solo)} className={`btn${bool(track.solo) ? " btn-active" : ""}`}
                            onClick={() => onTrack(track, { solo: !bool(track.solo) })}>S</button>
                    </div>}
                </div>
                <div className={`recorder-arrange-lane${movePreview?.items.some((item) => item.trackIndex + (movePreview?.shift ?? 0) === trackIndex) ? movePreview?.reason ? " drop-invalid" : " drop-target" : ""}`} onPointerDown={(event) => {
                    if (event.target !== event.currentTarget || busy) return;
                    if (desktop && event.shiftKey) { box.current = { start: timeAt(event, true), track: trackIndex }; event.currentTarget.setPointerCapture(event.pointerId); }
                    else onSeek(timeAt(event));
                }} onPointerMove={(event) => { if (box.current) props.onRange([Math.min(box.current.start, timeAt(event, true)), Math.max(box.current.start, timeAt(event, true))]); }}
                    onPointerUp={(event) => {
                        if (!box.current) return;
                        const end = timeAt(event, true), first = box.current;
                        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-recorder-track]");
                        const last = Number(target?.getAttribute("data-recorder-track") ?? trackIndex);
                        box.current = undefined;
                        const chosen = tracks.flatMap((t, i) => i >= Math.min(first.track, last) && i <= Math.max(first.track, last)
                            ? objects(t.clips).filter((c) => num(c.start) / rate < Math.max(first.start, end) && (num(c.start) + num(c.length)) / rate > Math.min(first.start, end)).map((c) => str(c.id)) : []);
                        if (chosen.length) props.onSelection(chosen);
                        props.onRangeCommit([Math.min(first.start, end), Math.max(first.start, end)]);
                    }} onPointerCancel={() => { box.current = undefined; }}>
                    {loop.enabled && <div className="recorder-loop-shade" style={{ left: `${loop.start / extent * 100}%`, width: `${(loop.end - loop.start) / extent * 100}%` }} />}
                    {props.range[1] > props.range[0] && <div className="recorder-range-shade" style={{ left: `${props.range[0] / extent * 100}%`, width: `${(props.range[1] - props.range[0]) / extent * 100}%` }} />}
                    {props.dropouts.map((dropout, i) => <div key={i} title="Recording dropout · silence preserved" className="recorder-dropout-marker" style={{ left: `${num(dropout.start) / rate / extent * 100}%`, width: `${Math.max(.2, num(dropout.length) / rate / extent * 100)}%` }} />)}
                    {clips.map((clip) => {
                        const p = preview?.id === str(clip.id) ? preview : undefined;
                        const start = p?.start ?? num(clip.start) / rate;
                        const length = p?.length ?? num(clip.length) / rate;
                        return <div key={str(clip.id)} role="button" tabIndex={0}
                            aria-label={`${str(clip.name) || str(track.name)}, ${length.toFixed(2)} seconds`}
                            data-recorder-help="Drag to move clips between tracks. Ghosts show the drop position. Shift keeps the time; Alt bypasses snap; Escape cancels. Ctrl/Cmd-click selects more. On touch, hold briefly to drag; swipe immediately to scroll."
                            aria-pressed={selected === str(clip.id)}
                            className={`recorder-audio-clip${selected === str(clip.id) || props.selectedIds.includes(str(clip.id)) ? " selected" : ""}${bool(clip.muted) ? " muted-clip" : ""}${bool(clip.locked) ? " locked" : ""}${movingIds.has(str(clip.id)) ? " moving-source" : ""}`}
                            style={{ left: `${start / extent * 100}%`, width: `${length / extent * 100}%`, ...(expanded ? { top: 5 + (laneIndices.get(laneKey(clip)) ?? 0) * 46, height: 36, bottom: "auto" } : {}) }}
                            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(str(clip.id)); } }}
                            onPointerDown={(event) => startDrag(event, clip, "move")} onPointerMove={drag}
                            onPointerUp={finish} onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={(event) => { if (event.target === gesture.current?.element || (compDrag.current?.pointer === event.pointerId && event.target === event.currentTarget)) finish(event, true); }}
                            onContextMenu={(event) => { event.preventDefault(); if (desktop && !gesture.current?.changed) { clearDrag(); props.onContext(str(clip.id), event.clientX, event.clientY); } }}>
                            <span className="recorder-context-target" />
                            <ClipWaveform clip={clip} />
                            <span className="recorder-clip-title">{bool(clip.locked) ? "🔒 " : ""}{str(clip.name) || `${length.toFixed(1)}s`}</span>
                            {desktop && !bool(clip.locked) && <>
                                <span data-recorder-help="Drag to trim the beginning of this clip. Source audio is retained for undo." className="recorder-trim-handle left" title="Trim start" onPointerDown={(event) => startDrag(event, clip, "left")} />
                                <span data-recorder-help="Drag to trim the end of this clip. Source audio is retained for undo." className="recorder-trim-handle right" title="Trim end" onPointerDown={(event) => startDrag(event, clip, "right")} />
                                <span data-recorder-help="Fade in: drag to make the volume rise gradually at the start. To cut silence, move the playhead by clicking the numbered ruler, then set the blue S and orange E selection and choose Crop." className="recorder-fade-handle fade-in" title="Fade in · volume ramp, not playhead" style={{ left: `${num(clip.fadeIn) / Math.max(1, num(clip.length)) * 100}%` }} onPointerDown={(event) => startDrag(event, clip, "fadeIn")} />
                                <span data-recorder-help="Fade out: drag to make the volume fall gradually at the end. To cut audio, move the playhead by clicking the numbered ruler, then set the blue S and orange E selection and choose Crop." className="recorder-fade-handle fade-out" title="Fade out · volume ramp, not playhead" style={{ right: `${num(clip.fadeOut) / Math.max(1, num(clip.length)) * 100}%` }} onPointerDown={(event) => startDrag(event, clip, "fadeOut")} />
                                <span data-recorder-help="Drag to create linked repeats that share audio edits with the original clip." className="recorder-repeat-handle" title="Drag to create linked repeats" onPointerDown={(event) => startDrag(event, clip, "repeat")}>↻</span>
                            </>}
                        </div>;
                    })}
                    {movePreview?.items.filter((item) => item.trackIndex + (movePreview?.shift ?? 0) === trackIndex).map((item) => <div key={`ghost-${str(item.clip.id)}`} aria-hidden="true"
                        className={`recorder-audio-clip recorder-clip-ghost${movePreview?.reason ? " invalid" : ""}`}
                        style={{ left: `${(num(item.clip.start) + (movePreview?.delta ?? 0)) / rate / extent * 100}%`, width: `${num(item.clip.length) / rate / extent * 100}%` }}>
                        <ClipWaveform clip={item.clip} /><span className="recorder-clip-title">{str(item.clip.name)} · {recorderTime((num(item.clip.start) + (movePreview?.delta ?? 0)) / rate)}</span>
                    </div>)}
                    <div className="recorder-timeline-cursor" style={{ left: `${Math.max(0, displayPosition) / extent * 100}%` }} />
                    {!busy && <div className="recorder-playhead-line-hit" aria-hidden="true"
                        data-recorder-help="Drag the playhead line with a mouse or finger. Release to position it."
                        style={{ left: String(Math.max(0, displayPosition) / extent * 100) + "%" }}
                        onPointerDown={(event) => { event.stopPropagation(); beginSeek(event); }}
                        onPointerMove={moveSeek} onPointerUp={(event) => finishSeek(event)}
                        onPointerCancel={(event) => finishSeek(event, true)} onLostPointerCapture={(event) => finishSeek(event, true)} />}
                </div>
            </div>;
            })}
            {tracks.length === 0 && <div className="recorder-empty muted">Add a track to begin recording.</div>}
        </div>
    </div>;
}
