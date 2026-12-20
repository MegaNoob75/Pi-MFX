import { useEffect, useMemo, useState } from "react";
import { arr, bool, isObj, num, obj, objects, str, type Json, type JsonObject } from "./json";
import { mergePresetSwitch } from "./presetSwitchState";

export interface EngineSnapshot {
    connected: boolean;
    lastError: string;
    state: JsonObject;
    catalog: JsonObject;
    library: JsonObject;
    meters: JsonObject;
    transport: JsonObject;
    backing: JsonObject;
    looper: JsonObject;
    recorder: JsonObject;
    drums: JsonObject;
    uiSession: JsonObject;
}

const emptySnapshot = (): EngineSnapshot => ({
    connected: false,
    lastError: "",
    state: {},
    catalog: {},
    library: {},
    meters: {},
    transport: {},
    backing: {},
    looper: {},
    recorder: {},
    drums: {},
    uiSession: {}
});

function websocketUrl(): string {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/ws`;
}

export class EngineClient {
    private stateProtocolSent = false;
    private stateResyncPending = false;
    private stateResyncTimer: number | undefined;
    private socket: WebSocket | undefined;
    private reconnectTimer: number | undefined;
    private recoveryReturn: JsonObject | undefined;
    private closed = false;
    private stateEpoch = "";
    private fullStateRevision = 0;
    private latestPerformance: JsonObject | undefined;
    private listeners = new Set<(snapshot: EngineSnapshot) => void>();
    private meterListeners = new Set<(meters: JsonObject) => void>();
    private navListeners = new Set<(message: JsonObject) => boolean | void>();
    private viewListeners = new Set<(message: JsonObject) => void>();
    private extensionVisible = !document.hidden;
    setExtensionActive(active: boolean): void {
        this.extensionVisible = active;
        this.sendSocketCommand("extensions/events", { enabled: active && this.extensionListeners.size > 0 });
    }
    private extensionListeners = new Set<(message: JsonObject) => void>();
    snapshot: EngineSnapshot = emptySnapshot();

    private sendSocketCommand(command: string, payload: JsonObject): void {
        if (this.socket?.readyState === WebSocket.OPEN)
            this.socket.send(JSON.stringify({ command, payload }));
    }

    subscribeExtensionEvents(listener: (message: JsonObject) => void): () => void {
        this.extensionListeners.add(listener);
        this.sendSocketCommand("extensions/events", { enabled: this.extensionVisible });
        return () => {
            this.extensionListeners.delete(listener);
            this.sendSocketCommand("extensions/events", { enabled: this.extensionVisible && this.extensionListeners.size > 0 });
        };
    }

    private requestStateResync(): void {
        if (this.closed || this.stateResyncPending || this.socket?.readyState !== WebSocket.OPEN) return;
        this.stateResyncPending = true;
        this.stateProtocolSent = false;
        this.sendSocketCommand("ui/stateResync", {});
    }

    start(): void {
        if (this.socket) return;
        this.closed = false;
        this.connect();
    }

    stop(): void {
        this.closed = true;
        if (this.stateResyncTimer !== undefined) window.clearTimeout(this.stateResyncTimer);
        this.stateResyncTimer = undefined;
        if (this.reconnectTimer !== undefined) {
            window.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        const socket = this.socket;
        this.socket = undefined;
        if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    }

    subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
        this.listeners.add(listener);
        listener(this.snapshot);
        return () => {
            this.listeners.delete(listener);
        };
    }

    subscribeMeters(listener: (meters: JsonObject) => void): () => void {
        this.meterListeners.add(listener);
        listener(this.snapshot.meters);
        return () => {
            this.meterListeners.delete(listener);
        };
    }

    subscribeUiNav(listener: (message: JsonObject) => boolean | void): () => void {
        this.navListeners.add(listener);
        return () => {
            this.navListeners.delete(listener);
        };
    }

    claimUiNavigation(): void {
        if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({ command: "ui/focus" }));
        }
    }

    updateUiSession(patch: JsonObject): void {
        if (this.socket?.readyState !== WebSocket.OPEN) {
            return;
        }
        const next = { ...this.snapshot.uiSession, ...patch, type: "uiSession" };
        this.patch({ uiSession: next });
        const payload: JsonObject = { ...next };
        delete payload.type;
        delete payload.owner;
        this.socket.send(JSON.stringify({ command: "ui/session", payload }));
    }

    async request(command: string, payload: JsonObject = {}): Promise<JsonObject> {
        const response = await fetch(`/api/${command}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        if (response.status === 401) window.location.replace("/");
        const json: unknown = await response.json();
        if (!isObj(json as Json)) {
            throw new Error(`${command}: the engine did not return JSON`);
        }
        const body = json as JsonObject;
        if (!bool(body.ok, response.ok)) {
            throw new Error(str(body.error, `${command} failed`));
        }
        this.ingest(body);
        return body;
    }

    subscribeUiView(listener: (message: JsonObject) => void): () => void {
        this.viewListeners.add(listener);
        return () => this.viewListeners.delete(listener);
    }

    async uploadRecorderAudio(file: File, placement: string, projectId: string, revision: number): Promise<JsonObject> {
        if (file.size > 64 * 1024 * 1024) throw new Error("Choose an audio file of at most 64 MB.");
        const response = await fetch("/api/recorder/import", {
            method: "POST", headers: { "Content-Type": "application/octet-stream", "X-PiMFX-Filename": encodeURIComponent(file.name),
                "X-PiMFX-Placement": placement, "X-PiMFX-Project": encodeURIComponent(projectId), "X-PiMFX-Revision": String(revision) }, body: file
        });
        const parsed: unknown = await response.json();
        if (!isObj(parsed as Json)) throw new Error("Invalid recorder import response.");
        const result = parsed as JsonObject;
        if (!response.ok || !bool(result.ok, true)) throw new Error(str(result.error, "Audio import failed."));
        this.ingest(result); return result;
    }

    async uploadBackingTrack(file: File, onProgress?: (fraction: number) => void): Promise<JsonObject> {
        if (file.size > 64 * 1024 * 1024) throw new Error("that track is larger than the 64 MB import limit");
        return new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open("POST", "/api/backing/import");
            request.setRequestHeader("Content-Type", "application/octet-stream");
            request.setRequestHeader("X-PiMFX-Filename", encodeURIComponent(file.name));
            request.upload.onprogress = (event) => {
                if (event.lengthComputable) onProgress?.(event.loaded / event.total);
            };
            request.onerror = () => reject(new Error("lost contact with the engine during import"));
            request.onload = () => {
                try {
                    const parsed: unknown = JSON.parse(request.responseText);
                    if (!isObj(parsed as Json)) throw new Error("backing-track import returned invalid JSON");
                    const body = parsed as JsonObject;
                    if (request.status < 200 || request.status >= 300 || !bool(body.ok, true)) {
                        throw new Error(str(body.error, "backing-track import failed"));
                    }
                    this.ingest(body);
                    onProgress?.(1);
                    resolve(body);
                } catch (error) {
                    reject(error);
                }
            };
            request.send(file);
        });
    }

    async uploadDrumSample(voice: number, file: File, onProgress?: (fraction: number) => void): Promise<JsonObject> {
        if (file.size > 32 * 1024 * 1024) throw new Error("that sample is larger than the 32 MB import limit");
        return new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open("POST", "/api/drums/sample/import");
            request.setRequestHeader("Content-Type", "application/octet-stream");
            request.setRequestHeader("X-PiMFX-Filename", encodeURIComponent(file.name));
            request.setRequestHeader("X-PiMFX-Drum-Voice", String(voice));
            request.upload.onprogress = (event) => {
                if (event.lengthComputable) onProgress?.(event.loaded / event.total);
            };
            request.onerror = () => reject(new Error("lost contact with the engine during sample import"));
            request.onload = () => {
                try {
                    const parsed: unknown = JSON.parse(request.responseText);
                    if (!isObj(parsed as Json)) throw new Error("drum sample import returned invalid JSON");
                    const body = parsed as JsonObject;
                    if (request.status < 200 || request.status >= 300 || !bool(body.ok, true)) {
                        throw new Error(str(body.error, "drum sample import failed"));
                    }
                    this.ingest(body); onProgress?.(1); resolve(body);
                } catch (error) { reject(error); }
            };
            request.send(file);
        });
    }

    async importDrumLibrary(file: File, relative: string): Promise<JsonObject> {
        if (file.size > 32 * 1024 * 1024) throw new Error("sample exceeds 32 MB");
        const response = await fetch("/api/drums/library/import", {
            method: "POST", headers: { "Content-Type": "application/octet-stream", "X-PiMFX-Relative": encodeURIComponent(relative) }, body: file
        });
        const result = obj(await response.json());
        if (!response.ok || !bool(result.ok)) throw new Error(str(result.error, "sample import failed"));
        return result;
    }

    private connect(): void {
        if (this.closed || this.socket) return;
        this.reconnectTimer = undefined;
        const socket = new WebSocket(websocketUrl());
        this.socket = socket;
        socket.onopen = () => {
            if (this.socket !== socket || this.closed) return;
            this.stateEpoch = "";
            this.fullStateRevision = 0;
            this.latestPerformance = undefined;
            this.stateProtocolSent = false;
            this.stateResyncPending = false;
            if (this.stateResyncTimer !== undefined) window.clearTimeout(this.stateResyncTimer);
            this.stateResyncTimer = undefined;
            this.patch({ connected: true, lastError: "" });
            if (this.extensionListeners.size) this.sendSocketCommand("extensions/events", { enabled: this.extensionVisible });
        };
        socket.onmessage = (event) => {
            if (this.socket !== socket || this.closed) return;
            try {
                const parsed: unknown = JSON.parse(String(event.data));
                if (isObj(parsed as Json)) {
                    const message = parsed as JsonObject;
                    const stateMessage = str(message.type) === "state" || str(message.type) === "presetSwitch";
                    this.ingest(message, true);
                    const accepted = stateMessage && str(this.snapshot.state.stateEpoch) === str(message.stateEpoch)
                        && num(this.snapshot.state.revision) === num(message.revision);
                    if (accepted && !this.stateProtocolSent && num(message.presetSwitchProtocol) === 1) {
                        this.stateProtocolSent = true;
                        this.sendSocketCommand("ui/stateProtocol", { presetSwitch: 1 });
                    }

                }
            } catch {
                // ignore a single bad frame
            }
        };
        socket.onerror = () => {
            if (this.socket !== socket || this.closed) return;
            this.patch({ lastError: "lost contact with the engine" });
        };
        socket.onclose = () => {
            if (this.socket !== socket) return;
            if (this.snapshot.uiSession.view === "backup") this.recoveryReturn = { ...this.snapshot.uiSession };
            this.socket = undefined;
            this.patch({ connected: false });
            if (!this.closed) {
                // Password changes, logout, and session expiry return remote browsers to login.
                void fetch("/access/status").then((response) => {
                    if (response.status === 401) window.location.replace("/");
                    else return response.json().then((status: unknown) => {
                        if (isObj(status as Json) && !bool((status as JsonObject).authenticated, true)) window.location.replace("/");
                    });
                }).catch(() => { /* The Pi may simply be offline. */ });
                this.reconnectTimer = window.setTimeout(() => this.connect(), 750);
            }
        };
    }

    private ingest(message: JsonObject, fromSocket = false): void {
        const type = str(message.type);
        if (type === "gtsDetection") {
            for (const listener of this.extensionListeners) listener(message);
            return; // High-rate events must not rerender the Pi-MFX application.
        }
        if (type === "presetSwitch") {
            if (str(message.stateEpoch) === this.stateEpoch && num(message.revision) < this.fullStateRevision) return;
            const merged = this.fullStateRevision > 0 ? mergePresetSwitch(this.snapshot.state, message) : undefined;
            if (!merged) { this.requestStateResync(); return; }
            this.ingest(merged, fromSocket);
            return;
        }
        if (type === "state") {
            const epoch = str(message.stateEpoch);
            // Stale HTTP replies must not cancel or restart cache recovery.
            if (epoch && this.stateEpoch && epoch !== this.stateEpoch && !fromSocket) return;
            if ((!epoch || epoch === this.stateEpoch) && num(message.revision) > 0
                && num(message.revision) < this.fullStateRevision) return;
            this.stateResyncPending = false;
            if (this.stateResyncTimer !== undefined) window.clearTimeout(this.stateResyncTimer);
            this.stateResyncTimer = undefined;
            if (num(message.presetSwitchProtocol) === 1 && bool(message.chainPreparing)) {
                // A recovery HTTP/socket read can land during preparation. Wait
                // for a coherent publication rather than exposing an old chain.
                this.stateResyncTimer = window.setTimeout(() => {
                    this.stateResyncTimer = undefined;
                    this.requestStateResync();
                }, 100);
                return;
            }
        }
        if (type === "state" || type === "performance") {
            const epoch = str(message.stateEpoch);
            if (epoch && epoch !== this.stateEpoch) {
                // An old HTTP reply cannot roll back a restarted engine.
                if (this.stateEpoch && (!fromSocket || type !== "state")) return;
                this.stateEpoch = epoch;
                this.fullStateRevision = 0;
                this.latestPerformance = undefined;
            }
            const revision = num(message.revision);
            if (type === "state") {
                if (revision > 0 && revision < this.fullStateRevision) return;
                if (revision > 0) this.fullStateRevision = revision;
            } else {
                if (revision > 0 && revision < Math.max(this.fullStateRevision, num(this.latestPerformance?.revision))) return;
                this.latestPerformance = message;
            }
        }
        if (type === "state") {
            const partial: Partial<EngineSnapshot> = {
                state: message,
                transport: isObj(message.transport as Json) ? message.transport as JsonObject : this.snapshot.transport,
                backing: isObj(message.backing as Json) ? message.backing as JsonObject : this.snapshot.backing,
                looper: isObj(message.looper as Json) ? message.looper as JsonObject : this.snapshot.looper,
                recorder: isObj(message.recorder as Json)
                    ? bool((message.recorder as JsonObject).partial)
                        ? { ...this.snapshot.recorder, ...message.recorder as JsonObject, settings: { ...obj(this.snapshot.recorder.settings), ...obj((message.recorder as JsonObject).settings) } }
                        : message.recorder as JsonObject
                    : this.snapshot.recorder,
                drums: isObj(message.drums as Json) ? message.drums as JsonObject : this.snapshot.drums,
                lastError: str(message.audioError) || str(message.chainPreparationError) || str(message.persistenceError)
            };
            if (this.latestPerformance && num(this.latestPerformance.revision) > num(message.revision)
                && (this.latestPerformance.chainGeneration === undefined
                    || num(this.latestPerformance.chainGeneration) === num(message.chainGeneration))) {
                // A newer partial update must not hide unrelated full-state
                // fields (for example a renamed bank). Overlay it before notifying.
                this.snapshot = { ...this.snapshot, ...partial };
                this.ingest(this.latestPerformance);
            } else this.patch(partial);
            return;
        }
        if (type === "catalog") {
            this.patch({ catalog: message });
            return;
        }
        if (type === "library") {
            this.patch({ library: message });
            return;
        }
        if (type === "meters") {
            this.snapshot = { ...this.snapshot, meters: message };
            for (const listener of this.meterListeners) {
                listener(message);
            }
            return;
        }
        if (type === "transport") {
            this.patch({ transport: message });
            return;
        }
        if (type === "backing") {
            this.patch({ backing: message });
            return;
        }
        if (type === "looper") {
            this.patch({ looper: bool(message.partial) ? { ...this.snapshot.looper, ...message } : message });
            return;
        }
        if (type === "recorder") {
            this.patch({ recorder: bool(message.partial) ? { ...this.snapshot.recorder, ...message, settings: { ...obj(this.snapshot.recorder.settings), ...obj(message.settings) } } : message });
            return;
        }
        if (type === "drums") {
            this.patch({ drums: bool(message.partial) ? { ...this.snapshot.drums, ...message } : message });
            return;
        }
        if (type === "uiNav") {
            if (!bool(message.select)) {
                const raw = Math.trunc(num(message.delta));
                if (raw === 0) {
                    return;
                }
                message.delta = raw > 0 ? 1 : -1;
            }
            for (const listener of this.navListeners) {
                if (listener(message) === true) break;
            }
            return;
        }
        if (type === "uiView") {
            for (const listener of this.viewListeners) listener(message);
            return;
        }
        if (type === "uiSession") {
            // The recovery helper deliberately restarts the engine. Its fresh
            // default page must not navigate away from the running job/report.
            if (this.recoveryReturn && message.view === "performance") {
                const session = this.recoveryReturn;
                this.recoveryReturn = undefined;
                this.updateUiSession(session);
                return;
            }
            this.recoveryReturn = undefined;
            this.patch({ uiSession: message });
            return;
        }
        if (type === "performance") {
            // A parameter update may arrive before its new chain's full/switch
            // message. Retain it above, then overlay it once that chain arrives.
            if (message.chainGeneration !== undefined
                && (num(message.chainGeneration) !== num(this.snapshot.state.chainGeneration)
                    || str(message.stateEpoch) !== str(this.snapshot.state.stateEpoch))) return;
            const nextState: JsonObject = {
                ...this.snapshot.state,
                stateEpoch: message.stateEpoch ?? this.snapshot.state.stateEpoch,
                revision: message.revision ?? this.snapshot.state.revision,
                persistenceError: message.persistenceError ?? this.snapshot.state.persistenceError,
                browseBankId: message.browseBankId ?? this.snapshot.state.browseBankId,
                activeBankId: message.activeBankId ?? this.snapshot.state.activeBankId,
                activePresetId: message.activePresetId ?? this.snapshot.state.activePresetId,
                bypassAll: message.bypassAll ?? this.snapshot.state.bypassAll,
                snapshotMode: message.snapshotMode ?? this.snapshot.state.snapshotMode,
                immediatePresetTapAllowed: message.immediatePresetTapAllowed ?? this.snapshot.state.immediatePresetTapAllowed,
                immediatePresetTapControls: message.immediatePresetTapControls ?? this.snapshot.state.immediatePresetTapControls,
                presetReloadCount: message.presetReloadCount ?? this.snapshot.state.presetReloadCount,
                tempo: message.tempo ?? this.snapshot.state.tempo,
                routing: message.routing ?? this.snapshot.state.routing,
                controlPositions: message.controlPositions ?? this.snapshot.state.controlPositions,
                activeVirtualControlId: message.activeVirtualControlId ?? this.snapshot.state.activeVirtualControlId,
                virtualControlRevision: message.virtualControlRevision ?? this.snapshot.state.virtualControlRevision,
                virtualControlFine: message.virtualControlFine ?? this.snapshot.state.virtualControlFine,
                sessionPresetDirty: message.sessionPresetDirty ?? this.snapshot.state.sessionPresetDirty,
                sessionPresetDirtyCount: message.sessionPresetDirtyCount ?? this.snapshot.state.sessionPresetDirtyCount,
                editorUndoCount: message.editorUndoCount ?? this.snapshot.state.editorUndoCount,
                editorRedoCount: message.editorRedoCount ?? this.snapshot.state.editorRedoCount,
                sessionPresetDirtyIds: message.sessionPresetDirtyIds ?? this.snapshot.state.sessionPresetDirtyIds
            };
            if (typeof message.activeSnapshot === "number") {
                const banks = arr(nextState.banks).map((bank) => {
                    if (!isObj(bank) || str(bank.id) !== str(nextState.activeBankId)) {
                        return bank;
                    }
                    return {
                        ...bank,
                        presets: arr(bank.presets).map((preset) => {
                            if (!isObj(preset) || str(preset.id) !== str(nextState.activePresetId)) {
                                return preset;
                            }
                            return { ...preset, activeSnapshot: message.activeSnapshot };
                        })
                    };
                });
                nextState.banks = banks;
            }
            const liveSlots = objects(message.slots);
            if (liveSlots.length > 0) {
                const mergeLive = (slot: Json): Json => {
                    if (!isObj(slot)) return slot;
                    const live = liveSlots.find((item) => str(item.id) === str(slot.id));
                    return live
                        ? { ...slot, enabled: live.enabled ?? slot.enabled, state: live.state ?? slot.state }
                        : slot;
                };
                nextState.chain = arr(this.snapshot.state.chain).map((slot) => {
                    if (!isObj(slot)) {
                        return slot;
                    }
                    const live = liveSlots.find((item) => str(item.id) === str(slot.id));
                    return live
                        ? { ...slot, enabled: live.enabled ?? slot.enabled, state: live.state ?? slot.state }
                        : slot;
                });
                nextState.chainLayout = arr(this.snapshot.state.chainLayout).map(mergeLive);
            }
            this.patch({ state: nextState, lastError: str(message.persistenceError) || str(nextState.audioError) || str(nextState.chainPreparationError) });
        }
    }

    private patch(partial: Partial<EngineSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...partial };
        for (const listener of this.listeners) {
            listener(this.snapshot);
        }
    }
}

export function useEngine(): EngineSnapshot & { client: EngineClient } {
    const client = useMemo(() => new EngineClient(), []);
    const [snapshot, setSnapshot] = useState(client.snapshot);

    useEffect(() => {
        client.start();
        const unsubscribe = client.subscribe(setSnapshot);
        return () => {
            unsubscribe();
            client.stop();
        };
    }, [client]);

    return { client, ...snapshot };
}

export function useMeters(client: EngineClient): JsonObject {
    const [meters, setMeters] = useState(client.snapshot.meters);

    useEffect(() => client.subscribeMeters(setMeters), [client]);

    return meters;
}

export function findBank(state: JsonObject, bankId = str(state.activeBankId)): JsonObject | undefined {
    return arr(state.banks).find((bank) => isObj(bank) && str(bank.id) === bankId) as JsonObject | undefined;
}

export function findPreset(state: JsonObject): JsonObject | undefined {
    const bank = findBank(state);
    if (!bank) {
        return undefined;
    }
    const presetId = str(state.activePresetId);
    return arr(bank.presets).find((preset) => isObj(preset) && str(preset.id) === presetId) as
        | JsonObject
        | undefined;
}

export function peakDb(linear: number): string {
    if (linear <= 0.00001) {
        return "-inf";
    }
    return `${(20 * Math.log10(linear)).toFixed(1)} dB`;
}

export function formatMs(value: number): string {
    if (!Number.isFinite(value)) {
        return "—";
    }
    return `${value.toFixed(value >= 10 ? 1 : 2)} ms`;
}

export function controlValue(slot: JsonObject, symbol: string, fallback: number): number {
    const controls = obj(obj(slot.state).controls);
    return num(controls[symbol], fallback);
}

export function isAnalogKind(kind: string): boolean {
    return kind === "pot" || kind === "slider" || kind === "expression";
}

export function isEncoderKind(kind: string): boolean {
    return normalizeControlKind(kind) === "encoder";
}

export function isEncoderPushKind(kind: string): boolean {
    return normalizeControlKind(kind) === "encoderPush";
}

export function normalizeControlKind(kind: string): string {
    return !kind || kind === "switch" ? "momentary" : kind;
}

export function isLatchingKind(kind: string): boolean {
    return normalizeControlKind(kind) === "latching";
}

export function clampUnit(value: number): number {
    return Math.min(1, Math.max(0, value));
}
