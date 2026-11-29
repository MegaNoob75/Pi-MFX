const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');

// Run the actual component handlers with controlled geometry and hook lifetimes.
// This checks timing/commands rather than matching implementation source text.
function harness(componentName) {
    let cursor = 0, pending = [], tree;
    const slots = [], modules = new Map(), timers = new Map(), frames = new Map();
    let sequence = 0;
    const effect = (fn, deps) => {
        const index = cursor++, old = slots[index];
        if (!old || !deps || deps.some((value, i) => value !== old.deps[i])) {
            slots[index] = { deps, cleanup: old?.cleanup };
            pending.push(() => { slots[index].cleanup?.(); slots[index].cleanup = fn(); });
        }
    };
    const react = {
        useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
            return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
        useEffect: effect, useLayoutEffect: effect
    };
    class Element {
        constructor(rect = {}, kind = '') { this.rect = { left: 170, top: 100, width: 1000, height: 78, ...rect }; this.kind = kind;
            this.style = {}; this.isConnected = true; this.scrollLeft = this.scrollTop = this.clientLeft = 0; this.clientWidth = 1170; this.clientHeight = 500; }
        getBoundingClientRect() { return { ...this.rect, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height }; }
        setPointerCapture(id) { this.pointer = id; }
        hasPointerCapture(id) { return this.pointer === id; }
        releasePointerCapture() { this.pointer = undefined; }
        addEventListener() {} removeEventListener() {} focus() {}
        closest(selector) { return selector === '.recorder-arrange-lane' ? lane : selector === '[data-edge]' ? this.edge : null; }
        getAttribute(key) { return key === 'role' ? this.role : null; }
        querySelector(selector) { return selector === '.recorder-track-header' ? header : selector === '.recorder-selection-row' ? selectionRow : selector === '.recorder-arrange-lane' ? lane : null; }
        querySelectorAll() { return rows; }
    }
    const ruler = new Element(), lane = new Element({ top: 220 });
    const header = new Element({ left: 0, width: 170 });
    const selectionRow = new Element({ top: 172, height: 48 });
    const rows = [0, 1].map(i => { const row = new Element({ top: 220 + i * 78 }); row.dataset = { recorderTrack: String(i) }; return row; });
    const scroll = new Element({ left: 0, top: 100, width: 1170, height: 500 });
    const environment = { console, Element, HTMLElement: Element,
        window: { setTimeout(fn) { const id = ++sequence; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {} },
        document: { addEventListener() {}, removeEventListener() {} },
        requestAnimationFrame(fn) { const id = ++sequence; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); },
        ResizeObserver: class { observe() {} disconnect() {} }
    };
    function load(name) {
        if (name === 'react') return react;
        if (name === 'react/jsx-runtime') return { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
        if (modules.has(name)) return modules.get(name);
        const filename = path.join(__dirname, '../src', name + (name === 'json' ? '.ts' : '.tsx'));
        const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(compiled, { ...environment, module, exports: module.exports, require: dep => load(dep.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(name), dep)) : dep) });
        modules.set(name, module.exports); return module.exports;
    }
    const component = load('views/' + (componentName === 'SelectionBand' ? 'RecorderSelection' : componentName))[componentName];
    const walk = node => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(walk)];
    return {
        Element, ruler, lane, frames, timers,
        render(props) { cursor = 0; pending = []; tree = component(props);
            for (const node of walk(tree)) if (node.props?.ref) node.props.ref.current = node.props.className === 'recorder-arrangement' ? scroll : node.props.className === 'recorder-ruler' ? ruler : lane;
            pending.forEach(fn => fn()); return tree; },
        find(className) { return walk(tree).find(n => n.props?.className?.split(' ').includes(className)); },
        unmount() { for (const slot of slots) slot?.cleanup?.(); }
    };
}
function event(target, x, y = 250, extra = {}) {
    return { currentTarget: target, target, clientX: x, clientY: y, pointerId: 7, isPrimary: true, pointerType: 'mouse', button: 0,
        altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, ...extra };
}
function timelineProps(overrides = {}) {
    return { projectId: 'one', tracks: [{ id: 'a', name: 'A', clips: [{ id: 'clip', start: 250, offset: 0, length: 100, sourceFrames: 100 }] }, { id: 'b', name: 'B', clips: [] }],
        rate: 100, duration: 10, position: 0, bpm: 120, beats: 4, beatUnit: 4, desktop: true, busy: false, playing: false, selected: 'clip', zoom: 1, snap: .5, revision: 1, fitRequest: 0,
        loop: { enabled: false, start: 0, end: 0 }, selectedIds: ['clip'], tool: 'move', range: [0, 1], dropouts: [], markers: [],
        onRange() {}, onRangeCommit() {}, onPositionPreview() {}, onContext() {}, onZoom() {}, onSelect() {}, onSelection() {}, onSeek() {}, onEdit() {}, onTrack() {}, ...overrides };
}
test('clip drag routes to another row and preserves off-grid time on a vertical drop', () => {
    const h = harness('RecorderTimeline'), commands = [], props = timelineProps({ onEdit: (...args) => commands.push(args) });
    h.render(props); const initialFrames = h.frames.size;
    const clip = h.find('recorder-audio-clip'), target = new h.Element();
    clip.props.onPointerDown(event(target, 420));
    clip.props.onPointerMove(event(target, 420, 330));
    assert.ok(h.frames.size > initialFrames, 'mouse drag starts edge scrolling');
    h.render(props); assert.ok(h.find('recorder-clip-ghost'), 'a ghost is visible');
    h.find('recorder-audio-clip').props.onPointerUp(event(target, 420, 330));
    assert.equal(commands.length, 1); assert.equal(commands[0][0], 'selection/move');
    assert.equal(commands[0][1].track, 'b'); assert.equal(commands[0][1].delta, 0);
    assert.equal(h.frames.size, initialFrames); h.unmount();
});
test('project changes cancel captured playhead drags and pending seek previews', () => {
    const h = harness('RecorderTimeline'), seeks = [], props = timelineProps({ onSeek: value => seeks.push(value) });
    h.render(props); h.find('recorder-ruler').props.onPointerDown(event(h.ruler, 700));
    h.render({ ...props, projectId: 'two' });
    h.find('recorder-ruler').props.onPointerUp(event(h.ruler, 750));
    assert.equal(seeks.length, 0, 'old drag cannot seek the new project');
    h.find('recorder-ruler').props.onPointerDown(event(h.ruler, 500));
    h.find('recorder-ruler').props.onPointerUp(event(h.ruler, 500));
    assert.equal(h.timers.size, 1);
    h.render({ ...props, projectId: 'three' }); assert.equal(h.timers.size, 0); h.unmount();
});
test('stale clip drags and drops outside a track never submit an edit', () => {
    const h = harness('RecorderTimeline'), commands = [], props = timelineProps({ onEdit: (...args) => commands.push(args) });
    h.render(props); const target = new h.Element();
    h.find('recorder-audio-clip').props.onPointerDown(event(target, 420));
    h.find('recorder-audio-clip').props.onPointerMove(event(target, 500, 330));
    h.render({ ...props, revision: 2 });
    h.find('recorder-audio-clip').props.onPointerUp(event(target, 500, 330));
    assert.equal(commands.length, 0);
    h.find('recorder-audio-clip').props.onPointerDown(event(target, 420));
    h.find('recorder-audio-clip').props.onPointerUp(event(target, 500, 500));
    assert.equal(commands.length, 0); h.unmount();
});
test('touch swipes scroll without moving clips, while a held drag can change tracks', () => {
    const h = harness('RecorderTimeline'), commands = [], props = timelineProps({ desktop: false, onEdit: (...args) => commands.push(args) });
    h.render(props); const target = new h.Element(), touch = { pointerType: 'touch' };
    h.find('recorder-audio-clip').props.onPointerDown(event(target, 420, 250, touch));
    h.find('recorder-audio-clip').props.onPointerMove(event(target, 430, 250, touch));
    assert.equal(h.timers.size, 0, 'moving before the hold cancels the drag');
    h.find('recorder-audio-clip').props.onPointerUp(event(target, 430, 330, touch));
    assert.equal(commands.length, 0);
    h.find('recorder-audio-clip').props.onPointerDown(event(target, 420, 250, touch));
    for (const [id, callback] of [...h.timers]) { h.timers.delete(id); callback(); }
    h.find('recorder-audio-clip').props.onPointerMove(event(target, 420, 330, touch));
    h.find('recorder-audio-clip').props.onPointerUp(event(target, 420, 330, touch));
    assert.equal(commands.length, 1); assert.equal(commands[0][1].track, 'b'); h.unmount();
});
test('playhead seeking uses the full ruler geometry at high zoom and ignores snap', () => {
    const h = harness('RecorderTimeline'), seeks = [], props = timelineProps({ zoom: 128, snap: 2, onSeek: time => seeks.push(time) });
    h.ruler.rect = { left: -12000, top: 100, width: 128000, height: 72 };
    h.render(props); const ruler = h.find('recorder-ruler');
    ruler.props.onPointerDown(event(h.ruler, 351));
    ruler.props.onPointerMove(event(h.ruler, 375));
    ruler.props.onPointerUp(event(h.ruler, 375));
    assert.equal(seeks.length, 1); assert.equal(seeks[0], (375 + 12000) / 128000 * 12);
    h.unmount();
});
test('transferring implicit touch capture from the white grip to its ruler keeps the drag active', () => {
    const h = harness('RecorderTimeline'), seeks = [], props = timelineProps({ onSeek: value => seeks.push(value) });
    h.render(props); const ruler = h.find('recorder-ruler'), child = new h.Element();
    ruler.props.onPointerDown(event(h.ruler, 200, 110, { target: child, pointerType: 'touch' }));
    ruler.props.onLostPointerCapture(event(h.ruler, 200, 110, { target: child, pointerType: 'touch' }));
    ruler.props.onPointerUp(event(h.ruler, 500, 110, { pointerType: 'touch' }));
    assert.equal(seeks.length, 1); h.unmount();
});
test('selection grips move smoothly, keep their grab offset and snap only on release', () => {
    const h = harness('SelectionBand'), ranges = [], commits = [], gestures = [];
    h.render({ range: [2, 8], playhead: 0, extent: 10, rate: 1000, snap: 1, desktop: true, busy: false,
        onRange: value => ranges.push([...value]), onCommit: value => commits.push([...value]), onGesture: value => gestures.push(value) });
    const band = h.find('recorder-selection-band'), target = new h.Element(), grip = new h.Element();
    grip.dataset = { edge: '0' }; grip.role = 'slider'; target.edge = grip;
    band.props.onPointerDown(event(target, 375)); // 5px away from the exact head.
    band.props.onPointerMove(event(target, 429));
    assert.equal(ranges.at(-1)[0], 2.54);
    band.props.onPointerUp(event(target, 429)); assert.equal(commits[0][0], 3);
    assert.equal(gestures.at(-1), false);
    band.props.onPointerDown(event(target, 375)); h.unmount();
    assert.equal(gestures.at(-1), false, 'removing the selection clears its active gesture');
});
