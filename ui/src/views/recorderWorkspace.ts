export type RecorderDock = "left" | "right" | "bottom";
export type RecorderPanelSizes = Record<RecorderDock, number>;

export const recorderWorkspaceKey = (mixer: boolean) => "pimfx.recorder.workspace" + (mixer ? ".mixer" : "");

export function readRecorderWorkspace(mixer: boolean) {
    const defaults = { dock: "right" as RecorderDock, toolsOpen: false, height: 78 };
    try {
        const saved = JSON.parse(localStorage.getItem(recorderWorkspaceKey(mixer)) || "{}");
        return {
            dock: ["left", "right", "bottom"].includes(saved?.dock) ? saved.dock as RecorderDock : defaults.dock,
            toolsOpen: typeof saved?.toolsOpen === "boolean" ? saved.toolsOpen : defaults.toolsOpen,
            height: Number.isFinite(saved?.height) ? Math.max(48, Math.min(160, saved.height)) : defaults.height,
        };
    } catch { return defaults; }
}

export function readRecorderPanelSizes(mixer: boolean): RecorderPanelSizes {
    const defaults = { left: 290, right: 290, bottom: 220 };
    try {
        const saved = JSON.parse(localStorage.getItem(recorderWorkspaceKey(mixer) + ".panelSizes") || "{}");
        for (const dock of ["left", "right", "bottom"] as const) {
            if (Number.isFinite(saved?.[dock])) defaults[dock] = Math.max(dock === "bottom" ? 120 : 240, Math.min(640, saved[dock]));
        }
    } catch { /* Use defaults when storage is unavailable or corrupt. */ }
    return defaults;
}
