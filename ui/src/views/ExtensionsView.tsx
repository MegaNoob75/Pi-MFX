import { useRef, useState } from "react";
import type { EngineClient } from "../api";
import { bool, obj, str, type JsonObject } from "../json";
import { ConfirmDialog } from "./ConfirmDialog";

export function ExtensionsView({ client, status, error, refresh, onOpen }: {
    client: EngineClient; status: JsonObject; error: string; refresh: () => Promise<void>; onOpen: () => void;
}) {
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [confirm, setConfirm] = useState(false);
    const [deleteData, setDeleteData] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const installed = bool(status.installed), enabled = bool(status.enabled), running = bool(status.running);
    const command = async (action: string, payload: JsonObject = {}) => {
        setBusy(true); setMessage("");
        try { await client.request(`extensions/${action}`, payload); setMessage("Extension updated."); }
        catch (failure) { setMessage(failure instanceof Error ? failure.message : String(failure)); }
        finally { await refresh(); setBusy(false); }
    };
    const upload = async (file: File) => {
        if (file.size > 12 * 1024 * 1024) { setMessage("Select an extension package smaller than 12 MiB."); return; }
        try { const value: unknown = JSON.parse(await file.text());
            if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid extension package.");
            await command("install", { package: value as JsonObject });
        } catch (failure) { setMessage(failure instanceof Error ? failure.message : String(failure)); }
    };
    return <div className="mfx-screen page-scroll" data-mfx-sync-scroll="extensions">
        <div className="mfx-screen-intro"><div className="mfx-screen-intro-title">EXTENSIONS</div><div className="mfx-screen-intro-sub">Optional applications with their own code and saved data</div></div>
        <section className="panel stack">
            <h2>Pi-GTS · GUITAR TRAINING SYSTEM</h2>
            <p>{installed ? `Version ${str(obj(status.manifest).version)} · ${!enabled ? "Disabled" : running ? "Running" : "Stopped"}` : "Not installed"}</p>
            <p className="muted">Start with dedicated pages for practice, harmony, rhythm, imported songs, ear training, improvisation, Arcade, coaching and progress. Optional guided setup helps you connect your guitar. Player data can be backed up locally.</p>
            <div className="row" data-mfx-nav-list="extension-actions">
                <button className="btn btn-active" disabled={busy} onClick={() => void command("install-bundled")}>{installed ? "INSTALL BUNDLED VERSION" : "INSTALL Pi-GTS"}</button>
                <button className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>INSTALL / UPDATE FROM FILE</button>
                {installed && <button className="btn" disabled={busy} onClick={() => void command(enabled ? "disable" : "enable")}>{enabled ? "DISABLE" : "ENABLE"}</button>}
                {installed && enabled && <button className="btn" disabled={busy} onClick={() => void command(running ? "stop" : "start")}>{running ? "STOP" : "START"}</button>}
                {installed && enabled && running && <button className="btn" disabled={busy} onClick={onOpen}>OPEN Pi-GTS</button>}
                {bool(status.canRollback) && <button className="btn" disabled={busy} onClick={() => void command("rollback")}>ROLL BACK</button>}
                {installed && <button className="btn btn-danger" disabled={busy} onClick={() => { setDeleteData(false); setConfirm(true); }}>UNINSTALL</button>}
            </div>
            <input type="file" hidden ref={fileInput} accept=".pimfx-extension,application/json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} />
            {!installed && bool(status.dataRetained) && <p className="muted">Saved Pi-GTS data is available for reinstallation.</p>}
            <p role="status" aria-live="polite">{busy ? "Applying extension change…" : message || error || str(status.error)}</p>
        </section>
        {confirm && <ConfirmDialog title="UNINSTALL Pi-GTS?" body="Remove the training application. Your Pi-MFX presets, models, IRs, and other media stay in place." danger confirmLabel="UNINSTALL" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void command("uninstall", { confirm: "pigts", deleteData }); }}>
            <label className="row"><input type="checkbox" checked={deleteData} onChange={(event) => setDeleteData(event.target.checked)} /> Delete Pi-GTS player settings, progress, exercise packs, and imported practice files</label>
            <p className="muted">Leave unchecked to keep your training data for later reinstallation.</p>
        </ConfirmDialog>}
    </div>;
}
