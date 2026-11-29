import { useEffect, useState } from "react";
import { bool, num, objects, str, type JsonObject } from "../json";
import { ConfirmDialog } from "./ConfirmDialog";

type Props = { recorder: JsonObject; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void>; onTemplate: (id: string) => void; onOpen: (id: string) => void; onDelete: (id: string) => void; onNew: () => void; onClose: () => void };
export function RecorderProjects({ recorder, disabled, command, onTemplate, onOpen, onDelete, onNew, onClose }: Props) {
    const [search, setSearch] = useState(""), [sort, setSort] = useState("recent"), [filter, setFilter] = useState("all");
    const [recent] = useState<string[]>(() => { try { const value: unknown = JSON.parse(localStorage.getItem("pimfx.recorder.recent") || "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; } catch { return []; } });
    useEffect(() => { void command("project/catalog"); }, []);
    const items = objects(recorder.projectCatalog).filter((item) => (str(item.name) + " " + str(item.id)).toLowerCase().includes(search.toLowerCase()) && (filter === "all" || bool(item.template) === (filter === "templates")));
    items.sort((a, b) => sort === "name" ? str(a.name).localeCompare(str(b.name)) : sort === "size" ? num(b.bytes) - num(a.bytes) : sort === "recent" ? ((recent.indexOf(str(a.id)) < 0 ? 1000 : recent.indexOf(str(a.id))) - (recent.indexOf(str(b.id)) < 0 ? 1000 : recent.indexOf(str(b.id)))) || num(b.modified) - num(a.modified) : num(b.modified) - num(a.modified));
    return <ConfirmDialog title="Recording projects" className="recorder-projects-dialog" initialFocus="dialog" contentMaxHeight="calc(100dvh - 180px)" showCancel={false} confirmLabel="CLOSE" onCancel={onClose} onConfirm={onClose}>
        <div className="recorder-project-controls">
            <input aria-label="Search recording projects" placeholder="Search projects…" value={search} onChange={(event) => setSearch(event.target.value)} />
            <select aria-label="Sort projects" value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">Recent</option><option value="modified">Last modified</option><option value="name">Name</option><option value="size">Storage used</option></select>
            <select aria-label="Project type" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">All projects</option><option value="recordings">Recordings</option><option value="templates">Templates</option></select>
            <button type="button" className="btn" disabled={disabled} onClick={onNew}>NEW PROJECT</button>
            <button type="button" className="btn" disabled={disabled} onClick={() => void command("project/catalog")}>REFRESH</button>
        </div>
        <ul className="recorder-project-catalog">{items.map((item) => <li key={str(item.id)}>
            <div><strong>{str(item.name) || str(item.id)}{str(item.id) === str(recorder.projectId) ? " · current" : ""}</strong><small className="muted">{bool(item.template) ? "Template · " : ""}{num(item.sampleRate)} Hz · {bool(item.usageComplete) ? "" : "at least "}{(num(item.bytes) / 1048576).toFixed(1)} MB{num(item.modified) ? " · " + new Date(num(item.modified)).toLocaleString() : ""}</small></div>
            {bool(item.template) ? <button type="button" className="btn" disabled={disabled} onClick={() => onTemplate(str(item.id))}>NEW FROM TEMPLATE</button> : <button type="button" className="btn" disabled={disabled} onClick={() => onOpen(str(item.id))}>OPEN</button>}
            <button type="button" className="btn btn-danger" disabled={disabled} onClick={() => onDelete(str(item.id))}>DELETE</button>
        </li>)}</ul>
        {!items.length && <p className="muted">No matching projects. Refresh to read the recordings library.</p>}
    </ConfirmDialog>;
}
