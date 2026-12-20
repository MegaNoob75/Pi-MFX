import { useEffect, useRef, useState } from "react";
import type { EngineClient, EngineSnapshot } from "../api";
import { arr, bool, obj, str, type JsonObject } from "../json";
import { BUILT_IN_THEMES, validateMultiFXTheme } from "../theme/theme";
import { askText } from "../keyboard/ask";
import { shouldUseOnScreenKeyboard } from "../keyboard/mode";
import { INSTRUMENTS } from "../tunerCatalog";

const commands = new Set(["state", "studies/catalog", "studies/settings", "studies/preview", "studies/start", "studies/answer", "studies/listen", "studies/progress", "learning/catalog", "learning/guidance", "learning/checkpoint", "learning/guided", "learning/favorite", "learning/remove", "learning/reviewed", "learning/apply", "learning/drill", "appearance/settings", "profile/create", "profile/select", "profile/update", "simulate", "pack/install",
    "detection/config", "calibration/start", "calibration/cancel", "check/start", "check/stop",
    "guitar/create", "guitar/select", "guitar/rename", "instrument/enable", "instrument/start", "instrument/capture", "instrument/pause", "instrument/save", "instrument/cancel", "setup/start", "setup/action", "setup/cancel", "setup/finish", "setup/dismiss",
    "lab/catalog", "lab/settings", "lab/preview", "practice/start", "practice/stop", "practice/hint", "practice/progress",
    "arcade/catalog", "arcade/settings", "arcade/preview", "arcade/start", "arcade/hint", "arcade/progress",
    "harmony/catalog", "harmony/settings", "harmony/preview", "harmony/start", "harmony/progress", "harmony/review",
    "rhythm/catalog", "rhythm/settings", "rhythm/preview", "rhythm/start", "rhythm/arm", "rhythm/progress", "repertoire/catalog", "repertoire/get", "repertoire/settings", "repertoire/preview", "repertoire/start", "repertoire/fingering", "repertoire/progress", "repertoire/delete", "repertoire/import/begin", "repertoire/import/chunk", "repertoire/import/finish", "repertoire/import/cancel", "listening/catalog", "listening/settings", "listening/preview", "listening/start", "listening/answer", "listening/replay", "listening/progress", "coach/plan", "coach/settings", "coach/apply", "coach/review-due", "coach/review", "coach/results", "backup/export", "backup/read", "backup/begin", "backup/chunk", "backup/restore", "backup/cancel"]);

export function ExtensionView({ engine, status, refresh, onManage, onRecorder }: {
    engine: EngineSnapshot & { client: EngineClient }; status: JsonObject; refresh: () => Promise<void>; onManage: () => void; onRecorder: () => void;
}) {
    const frame = useRef<HTMLIFrameElement>(null);
    const [message, setMessage] = useState("");
    const [reloading, setReloading] = useState(0);
    const observation = useRef(engine);
    observation.current = engine;
    const recorderNavigation = useRef(onRecorder);
    recorderNavigation.current = onRecorder;
    useEffect(() => {
        let active = true, inFlight = 0;
        const visibility = () => engine.client.setExtensionActive(!document.hidden);
        visibility();document.addEventListener("visibilitychange", visibility);
        let setupClick: JsonObject | null = null;
        let clickOwner = "";
        let clickBusy = false;
        let rhythm: { id: string; options: JsonObject; backing: JsonObject; drums: JsonObject; backingStarted: boolean; drumsStarted: boolean; seen: number; startedAt: number } | null = null;
        let rhythmRestore: Promise<void> | null = null;
        let renewing = false, renewed = 0;
        const transportSettings = (value: JsonObject): JsonObject => ({ bpm: value.bpm ?? 120, beatsPerBar: value.beatsPerBar ?? 4,
            beatUnit: value.beatUnit ?? 4, countInBars: value.countInBars ?? 0, metronomeEnabled: bool(value.metronomeEnabled), quantizationEnabled: bool(value.quantizationEnabled) });
        const mediaState = async () => {
            const [transport, backing, drums, recorder, looper] = await Promise.all(["transport/state", "backing/state", "drums/state", "recorder/state", "looper/state"].map(command => engine.client.request(command)));
            return { transport, backing, drums, recorder, looper, busy: bool(backing.playing) || bool(drums.playing) || bool(recorder.playing) || bool(recorder.recording) || bool(looper.playing) || bool(looper.recording) };
        };
        const restoreSetupClick = async () => {
            if (!setupClick) return;
            const original = setupClick;
            const current = await mediaState();
            if (!current.busy) {
                await engine.client.request("transport/settings", transportSettings(original));
                if (!bool(original.playing)) await engine.client.request("transport/stop");
            }
            setupClick = null;
            clickOwner = "";
        };
        const restoreRhythm = async (): Promise<void> => {
            if (rhythmRestore) return rhythmRestore;
            if (!rhythm) return;
            const owned = rhythm;
            rhythmRestore = (async () => {
                const current = await mediaState();
                const cue = obj(current.transport.cues);
                if (bool(cue.configured) && str(cue.token) !== owned.id) {
                    rhythm = null; setupClick = null; clickOwner = ""; return;
                }
                await engine.client.request("transport/cues", { action: "clear", token: owned.id });
                if (!bool(current.recorder.recording) && !bool(current.recorder.playing)) {
                    if (owned.backingStarted && bool(current.backing.playing) && str(current.backing.path) === str(owned.backing.path)) {
                        await engine.client.request("backing/pause");
                        await engine.client.request("backing/seek", { seconds: owned.backing.position ?? 0 });
                    }
                    if (owned.drumsStarted && bool(current.drums.playing) && str(current.drums.projectId) === str(owned.drums.projectId) && str(current.drums.kitName) === str(owned.drums.kitName)) await engine.client.request("drums/stop");
                }
                await restoreSetupClick(); rhythm = null;
            })().finally(() => { rhythmRestore = null; });
            return rhythmRestore;
        };
        const unsubscribe = engine.client.subscribeExtensionEvents(event => {
            frame.current?.contentWindow?.postMessage({ type: "pigts:detection", event }, window.location.origin);
            const practice = obj(event.practice);
            if (rhythm && str(practice.id) === rhythm.id) {
                rhythm.seen = Date.now();
                if (practice.active === false && !clickBusy) void restoreRhythm().catch(() => undefined);
            }
        });
        const listener = async (event: MessageEvent) => {
            if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
            const request = event.data;
            if (request?.type !== "pigts:request" || request.protocol !== 1 || !Number.isSafeInteger(request.id)) return;
            if (!commands.has(request.command) && !["keyboard", "host/info", "host/open-recorder", "host/click", "host/setup-click", "host/practice-click", "host/rhythm"].includes(request.command)) return;
            if (inFlight >= 4) {
                frame.current?.contentWindow?.postMessage({ type: "pigts:result", id: request.id, error: "Pi-GTS is busy. Please try again in a moment." }, window.location.origin);
                return;
            }
            inFlight++;
            try {
                let result: JsonObject;
                if (request.command === "keyboard") {
                    const payload = obj(request.payload);
                    const value = await askText(str(payload.label, "Pi-GTS").slice(0, 80), str(payload.value).slice(0, 256), payload.layout === "numeric" ? "numeric" : "text");
                    result = { value };
                } else if (request.command === "host/rhythm") {
                    if (clickBusy || rhythmRestore) throw new Error("The musical guide is still changing; try again.");
                    const payload = obj(request.payload);
                    if (payload.enabled === true && (setupClick || rhythm)) throw new Error("Finish the other clock-controlled activity first.");
                    if (payload.enabled !== true && rhythm && str(payload.id) !== rhythm.id) throw new Error("This rhythm guide belongs to another session.");
                    clickBusy = true;
                    try {
                        if (payload.enabled === true) {
                            const training = await engine.client.request("extensions/service", { command: "state", payload: {} });
                            const session = obj(training.practice);
                            if (!bool(session.active) || str(session.id) !== str(payload.id)) throw new Error("This training session has ended or changed. Start it again.");
                            const current = await mediaState();
                            if (current.busy) throw new Error("Stop recorder, looper, drums and backing playback before starting a rhythm run.");
                            const id = str(payload.id), options = obj(payload.options), guide = obj(payload.guide);
                            if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid rhythm session token.");
                            const bpm = Number(options.bpm), beats = Number(options.beats), unit = Number(options.unit);
                            if (!Number.isFinite(bpm) || bpm < 30 || bpm > 240 || !Number.isInteger(beats) || beats < 2 || beats > 12 || ![4, 8].includes(unit)) throw new Error("Invalid rhythm clock settings.");
                            setupClick = { ...transportSettings(current.transport), playing: current.transport.playing };
                            clickOwner = "rhythm";
                            rhythm = { id, options, backing: current.backing, drums: current.drums, backingStarted: false, drumsStarted: false, seen: Date.now(), startedAt: Date.now() };
                            await engine.client.request("transport/cues", { ...guide, token: id, action: "set" });
                            await engine.client.request("transport/settings", { ...transportSettings(current.transport), bpm, beatsPerBar: beats, beatUnit: unit, countInBars: 0, metronomeEnabled: true });
                            await engine.client.request("transport/play", { restart: true });
                            const accompaniment = str(options.accompaniment);
                            if (["drums", "drumsBass"].includes(accompaniment)) {
                                const voices = Array.isArray(current.drums.voices) ? current.drums.voices : [];
                                if (!voices.some(voice => bool(obj(voice).loaded))) throw new Error("Load a drum kit/pattern in Pi-MFX first, then retry.");
                                await engine.client.request("drums/start", { restart: false }); rhythm.drumsStarted = true;
                            }
                            if (accompaniment === "backing") {
                                const trackBpm = Number(current.backing.manualBpm || current.backing.detectedBpm || current.backing.bpm);
                                if (!bool(current.backing.loaded) || !Number.isFinite(trackBpm) || Math.abs(trackBpm - bpm) > .1) throw new Error("Load a backing track and set its BPM to this exercise's BPM in Pi-MFX first.");
                                await engine.client.request("backing/restart"); rhythm.backingStarted = true;
                            }
                            if (!active) await restoreRhythm();
                        } else await restoreRhythm();
                        result = { ready: payload.enabled === true };
                    } catch (failure) { try { await restoreRhythm(); } catch { /* retain restoration state for retry */ } throw failure; }
                    finally { clickBusy = false; if (!active) await restoreRhythm(); }
                } else if (request.command === "host/setup-click" || request.command === "host/practice-click") {
                    if (clickBusy) throw new Error("The setup click is still changing; try again in a moment.");
                    const owner = request.command === "host/practice-click" ? "practice" : "setup";
                    if (setupClick && clickOwner !== owner) throw new Error("Finish the other click-controlled activity first.");
                    clickBusy = true;
                    try {
                        if (obj(request.payload).enabled === true) {
                            const current = await mediaState();
                            if (current.busy)
                                throw new Error("Stop media playback/recording before trying the training click.");
                            if (!setupClick) {
                                setupClick = { ...transportSettings(current.transport), playing: bool(current.transport.playing) };
                                clickOwner = owner;
                            }
                            const payload = obj(request.payload);
                            const bpm = owner === "setup" ? 80 : Math.max(30, Math.min(240, Number(payload.bpm) || 80));
                            await engine.client.request("transport/settings", { ...transportSettings(current.transport), bpm, metronomeEnabled: owner === "setup" || payload.click === true });
                            await engine.client.request("transport/play", { restart: false });
                            if (!active) await restoreSetupClick();
                        } else await restoreSetupClick();
                        result = { restored: obj(request.payload).enabled !== true };
                    } catch (failure) {
                        try { await restoreSetupClick(); } catch { /* retain snapshot for retry */ }
                        throw failure;
                    } finally {
                        clickBusy = false;
                        if (!active) await restoreSetupClick();
                    }
                } else if (request.command === "host/click") {
                    if (setupClick || rhythm || clickBusy || rhythmRestore) throw new Error("Finish the clock-controlled training first.");
                    const payload = obj(request.payload);
                    if (payload.enabled === true) {
                        const current = await mediaState();
                        if (current.busy)
                            throw new Error("Stop recording/backing playback before starting the calibration click.");
                        const bpm = Math.max(30, Math.min(240, Number(payload.bpm) || 120));
                        await engine.client.request("transport/settings", { ...transportSettings(current.transport), bpm, metronomeEnabled: true });
                        result = await engine.client.request("transport/play", { restart: !bool(current.transport.playing) });
                    } else result = await engine.client.request("transport/settings", { ...transportSettings(observation.current.transport), metronomeEnabled: false });
                } else if (request.command === "host/open-recorder") {
                    const training = await engine.client.request("extensions/service", { command: "state", payload: {} });
                    if (bool(obj(training.practice).active) || training.setup || setupClick || rhythm || clickBusy || rhythmRestore) throw new Error("Finish training and clock restoration before opening the recorder.");
                    result = { opened: true };
                    window.setTimeout(() => { if (active) recorderNavigation.current(); }, 0);
                } else if (request.command === "host/info") {
                    const custom = arr(obj(observation.current.state.ui).customThemes).map(validateMultiFXTheme).filter(theme => theme !== null);
                    const themes = new Map(BUILT_IN_THEMES.map(theme => [theme.name, theme]));
                    for (const theme of custom) if (theme) themes.set(theme.name, theme);
                    result = { protocol: 1, tunings: JSON.parse(JSON.stringify(INSTRUMENTS)), themes: [...themes.values()].map(theme => ({ id: theme.name, colors: { ...theme.colors } })),
                        capabilities: ["dry-audio-v1", "host-observation-v1", "keyboard-v1", "tuning-catalog-v1", "musical-cues-v1"] };
                } else {
                    result = await engine.client.request("extensions/service", { command: request.command, payload: obj(request.payload) });
                }
                if (active) frame.current?.contentWindow?.postMessage({ type: "pigts:result", id: request.id, result }, window.location.origin);
            } catch (failure) {
                if (active) frame.current?.contentWindow?.postMessage({ type: "pigts:result", id: request.id, error: failure instanceof Error ? failure.message : String(failure) }, window.location.origin);
            } finally { inFlight--; }
        };
        const nav = (event: Event) => frame.current?.contentWindow?.postMessage({ type: "pigts:nav", message: (event as CustomEvent).detail }, window.location.origin);
        const timer = window.setInterval(() => {
            const host = observation.current;
            if (rhythm && !clickBusy && !rhythmRestore && !renewing && Date.now() - renewed >= 1000) {
                const owned = rhythm;
                renewed = Date.now(); renewing = true;
                void (async () => {
                    const changed = Date.now() - owned.startedAt > 1500 && (Number(host.transport.bpm) !== Number(owned.options.bpm) || Number(host.transport.beatsPerBar) !== Number(owned.options.beats) || Number(host.transport.beatUnit) !== Number(owned.options.unit));
                    if (Date.now() - owned.seen > 4000 || changed || bool(host.recorder.recording) || bool(host.recorder.playing) || (owned.backingStarted && (!bool(host.backing.playing) || str(host.backing.path) !== str(owned.backing.path))) || (owned.drumsStarted && (!bool(host.drums.playing) || str(host.drums.projectId) !== str(owned.drums.projectId)))) throw new Error("Rhythm clock/media ownership changed.");
                    await engine.client.request("transport/cues", { action: "renew", token: owned.id });
                })().catch(async () => {
                    if (rhythm !== owned) return;
                    try { await engine.client.request("extensions/service", { command: "practice/stop", payload: { id: owned.id } }); } catch { /* disconnected or already stopped */ }
                    if (rhythm !== owned) return;
                    try { await restoreRhythm(); } catch { /* lease safely expires in the engine */ }
                }).finally(() => { renewing = false; });
            }
            frame.current?.contentWindow?.postMessage({ type: "pigts:host", protocol: 1, connected: host.connected,
                transport: host.transport, tuner: obj(host.meters.tuner), tuning: obj(obj(host.state.ui).tuner),
                onScreenKeyboard: shouldUseOnScreenKeyboard() }, window.location.origin);
        }, 250);
        const hideClock = () => { if (document.hidden && !clickBusy) void (rhythm ? restoreRhythm() : restoreSetupClick()).catch(() => undefined); };
        document.addEventListener("visibilitychange", hideClock);
        window.addEventListener("message", listener);
        window.addEventListener("pimfx-extension-nav", nav);
        return () => { active = false; document.removeEventListener("visibilitychange", visibility); document.removeEventListener("visibilitychange", hideClock); unsubscribe(); if (!clickBusy) void (rhythm ? restoreRhythm() : restoreSetupClick()).catch(() => undefined); window.removeEventListener("message", listener); window.removeEventListener("pimfx-extension-nav", nav); window.clearInterval(timer); };
    }, [engine.client]);
    const start = async () => {
        try { await engine.client.request("extensions/start"); await refresh(); setReloading(value => value + 1); setMessage(""); }
        catch (failure) { setMessage(failure instanceof Error ? failure.message : String(failure)); }
    };
    if (!bool(status.enabled) || !bool(status.running)) return <div className="mfx-screen"><section className="panel stack"><h2>Pi-GTS {bool(status.enabled) ? "STOPPED" : "UNAVAILABLE"}</h2><p>{message || str(status.error) || "Manage the optional training extension in Settings."}</p><div className="row">{bool(status.enabled) && <button className="btn" onClick={() => void start()}>START / RECONNECT</button>}<button className="btn" onClick={onManage}>MANAGE EXTENSIONS</button></div></section></div>;
    return <iframe key={`${str(obj(status.manifest).version)}-${reloading}`} ref={frame} title="Pi-GTS guitar training system" src="/api/extensions/asset?path=web/index.html" onPointerEnter={() => engine.client.claimUiNavigation()}
        style={{ width: "100%", height: "100%", minHeight: 300, border: 0, flex: 1, background: "#0c111c" }} />;
}
