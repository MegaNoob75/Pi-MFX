import { useCallback, useEffect, useState } from "react";
import type { EngineClient } from "./api";
import type { JsonObject } from "./json";

// Host integration only. Training UI and dependencies live in extensions/pigts.
export function useExtensionStatus(client: EngineClient, connected: boolean, polling = false) {
    const [status, setStatus] = useState<JsonObject>({});
    const [error, setError] = useState("");
    const refresh = useCallback(async () => {
        try { const next = await client.request("extensions/status"); setStatus(next); setError(""); }
        catch (failure) { setStatus({}); setError(failure instanceof Error ? failure.message : String(failure)); }
    }, [client]);
    useEffect(() => {
        if (!connected) { setStatus({}); return; }
        let cancelled = false;
        let timer: number | undefined;
        const poll = async () => {
            if (!cancelled && !document.hidden) await refresh();
            if (!cancelled && polling) timer = window.setTimeout(poll, 3000);
        };
        void poll();
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [connected, refresh, polling]);
    return { status, error, refresh };
}
