import { useEffect, useRef, useState } from "react";
import { num, obj, objects, str, type JsonObject } from "../json";
import { askText } from "../keyboard/ask";
import { ConfirmDialog } from "./ConfirmDialog";

export function RecorderHistoryPanel({ recorder, disabled, command }: { recorder: JsonObject; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void> }) {
    const history = obj(recorder.history), nodes = objects(history.nodes), head = str(history.head);
    const [actionId, setActionId] = useState("");
    const actionPanel = useRef<HTMLDivElement>(null);
    useEffect(() => { actionPanel.current?.scrollIntoView({ block: "nearest" }); }, [actionId]);
    const [confirm, setConfirm] = useState<"prune" | "reset">();
    const chosen = nodes.find((node) => str(node.id) === actionId) ?? nodes.find((node) => str(node.id) === head);
    const ancestors = new Set<string>(); let cursor = head;
    while (cursor && !ancestors.has(cursor)) { ancestors.add(cursor); cursor = str(nodes.find((node) => str(node.id) === cursor)?.parent); }
    const descendants = new Set<string>(chosen ? [str(chosen.id)] : []);
    for (let pass = 0; pass < nodes.length; ++pass) for (const node of nodes) if (descendants.has(str(node.parent))) descendants.add(str(node.id));
    const nameCheckpoint = async () => {
        if (!chosen) return;
        const name = await askText("Name this history checkpoint (blank removes the name)", str(chosen.checkpoint));
        if (name !== null && name !== undefined) await command("history/checkpoint", { id: str(chosen.id), name: name.trim() });
    };
    const rows: { node: JsonObject; depth: number }[] = [];
    const visit = (parent: string, depth: number) => { for (const node of nodes.filter((item) => str(item.parent) === parent)) { rows.push({ node, depth }); visit(str(node.id), depth + 1); } };
    visit("", 0);
    return <div className="recorder-history-panel">
        <p className="muted">Choose a state to restore it. New edits keep alternate branches. Restoring pauses playback.</p>
        <small>{nodes.length} / {num(history.limit, 256)} states · audio is shared between states</small>
        <ol className="recorder-history-tree" aria-label="Project edit history">
            {rows.map(({ node, depth }) => <li key={str(node.id)} style={{ paddingLeft: `${Math.min(depth, 12) * 12}px` }} className={str(node.id) === head ? "current" : ancestors.has(str(node.id)) ? "ancestor" : "alternate"}>
                <button type="button" disabled={disabled || str(node.id) === head} aria-current={str(node.id) === head ? "step" : undefined}
                    title={num(node.created) ? new Date(num(node.created)).toLocaleString() : "Imported project history"}
                    onClick={() => void command("history/checkout", { id: str(node.id) })}>
                    <span aria-hidden="true">{str(node.id) === head ? "●" : "├"}</span> {str(node.checkpoint) ? `★ ${str(node.checkpoint)} · ` : ""}{str(node.label, "Edit")}
                </button>
                <button type="button" disabled={disabled} aria-label={`Actions for ${str(node.label)}`} aria-expanded={actionId === str(node.id)} aria-controls={`history-actions-${str(node.id)}`} title="Show actions for this history state" onClick={() => setActionId(actionId === str(node.id) ? "" : str(node.id))}>⋯</button>
                {actionId === str(node.id) && <div ref={actionPanel} id={`history-actions-${str(node.id)}`} className="recorder-history-row-actions" aria-label={`Actions for ${str(node.label)}`}>
                    <strong>{str(node.checkpoint) || str(node.label)}</strong>
                    <button type="button" className="btn" disabled={disabled || str(node.id) === head} onClick={() => void command("history/checkout", { id: str(node.id) })}>RESTORE STATE</button>
                    <button type="button" className="btn" disabled={disabled} onClick={() => void nameCheckpoint()}>NAME CHECKPOINT</button>
                    <button type="button" className="btn" disabled={disabled || ancestors.has(str(node.id))} title={ancestors.has(str(node.id)) ? "The current state and its ancestors must be kept. Only alternate branches can be removed." : "Remove this state and its descendants after confirmation."} onClick={() => setConfirm("prune")}>REMOVE BRANCH</button>
                    <button type="button" className="btn" onClick={() => setActionId("")}>CLOSE ACTIONS</button>
                    {ancestors.has(str(node.id)) && <small className="muted">Current state or ancestor · branch removal is unavailable.</small>}
                </div>}
            </li>)}
        </ol>
        <small className="recorder-history-target">Actions for: {str(chosen?.checkpoint) || str(chosen?.label, "Current state")}</small>
        <div className="recorder-history-actions">
            <button type="button" className="btn" disabled={disabled || !chosen} onClick={() => void nameCheckpoint()}>NAME CHECKPOINT</button>
            <button type="button" className="btn" disabled={disabled || !chosen || ancestors.has(str(chosen.id))} onClick={() => setConfirm("prune")}>REMOVE BRANCH</button>
            <button type="button" className="btn" disabled={disabled || nodes.length < 2} onClick={() => setConfirm("reset")}>KEEP CURRENT ONLY</button>
        </div>
        {confirm && <ConfirmDialog title={confirm === "prune" ? "Remove history branch?" : "Keep only the current state?"} danger
            body={confirm === "prune" ? `Remove ${descendants.size} history states, including any named checkpoints in this branch? The current arrangement is kept.` : `Remove all ${Math.max(0, nodes.length - 1)} other history states and checkpoints? You will no longer be able to undo to them.`}
            confirmLabel="REMOVE HISTORY" onCancel={() => setConfirm(undefined)} onConfirm={() => {
                setConfirm(undefined); void command(`history/${confirm}`, { id: str(chosen?.id), confirmed: true });
            }} />}
    </div>;
}
