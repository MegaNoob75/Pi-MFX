import { useState } from "react";
import { useEngine } from "../api";
import { bool, obj } from "../json";
import { KeyboardProvider } from "../keyboard/KeyboardProvider";
import { ThemeRoot } from "../theme/ThemeRoot";
import { RecorderView } from "./RecorderView";

// A second control surface shares engine/project state, but does not subscribe
// to the main shell's shared navigation or publish hardware focus changes.
export function RecorderMixerWindow() {
    const engine = useEngine();
    const [error, setError] = useState("");
    const run = async (work: () => Promise<unknown>) => {
        try { setError(""); await work(); }
        catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    };
    return <div className="app mfx-app-root recorder-mixer-window">
        <ThemeRoot ui={obj(engine.state.ui)} />
        {(error || engine.lastError) && <div className="error-banner">{error || engine.lastError}</div>}
        {!engine.connected ? <p>Connecting to Pi-MFX…</p> : !bool(engine.state.recorderFeatureEnabled) ? <p>Enable the recorder in Pi-MFX settings.</p>
            : <RecorderView engine={engine} run={run} />}
        <KeyboardProvider />
    </div>;
}
