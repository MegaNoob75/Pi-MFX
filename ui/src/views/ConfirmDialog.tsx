import { useEffect, useId, useRef, type ReactNode } from "react";

export function ConfirmDialog({
    title,
    body,
    children,
    confirmLabel = "OK",
    danger = false,
    showCancel = true,
    className = "",
    contentMaxHeight = "42vh",
    initialFocus = "first-control",
    onCancel,
    onConfirm
}: {
    title: string;
    body?: string;
    children?: ReactNode;
    confirmLabel?: string;
    danger?: boolean;
    showCancel?: boolean;
    className?: string;
    contentMaxHeight?: string;
    initialFocus?: "first-control" | "dialog";
    onCancel: () => void;
    onConfirm: () => void;
}) {
    const titleId = useId();
    const bodyId = useId();
    const card = useRef<HTMLDivElement>(null);
    const cancelRef = useRef(onCancel);
    cancelRef.current = onCancel;
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const focusable = () => Array.from(card.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex='-1'])") ?? []).filter((element) => element.getClientRects().length > 0);
        // Browsing dialogs can take focus without opening the Pi keyboard on
        // their first search field. Tab still enters the normal control order.
        (initialFocus === "dialog" ? card.current : focusable()[0] ?? card.current)?.focus({ preventScroll: true });
        const keydown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault(); event.stopPropagation(); cancelRef.current();
            } else if (event.key === "Tab") {
                const buttons = focusable();
                if (!buttons.length) return;
                const index = buttons.indexOf(document.activeElement as HTMLElement);
                const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
                event.preventDefault(); buttons[next].focus();
            }
        };
        const overlay = card.current?.closest(".mfx-overlay");
        // Nested dialogs own their own keyboard focus.
        const listener = (event: KeyboardEvent) => {
            const overlays = document.querySelectorAll(".mfx-overlay");
            if (overlays[overlays.length - 1] === overlay) keydown(event);
        };
        document.addEventListener("keydown", listener, true);
        return () => {
            document.removeEventListener("keydown", listener, true);
            if (previous?.isConnected) previous.focus();
        };
    }, []);
    return (
        <div className="mfx-overlay">
            <div ref={card} tabIndex={-1} className={`mfx-overlay-card ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={body ? bodyId : undefined}>
                <div id={titleId} className={`mfx-overlay-title${danger ? " danger" : ""}`}>{title}</div>
                {body && <p id={bodyId} className="muted" style={{ margin: 0 }}>{body}</p>}
                {children && <div style={{ maxHeight: contentMaxHeight, overflow: "auto" }}>{children}</div>}
                <div className="row" style={{ justifyContent: "flex-end" }}>
                    {showCancel && <button type="button" className="btn" onClick={onCancel}>CANCEL</button>}
                    <button
                        type="button"
                        className={`btn ${danger ? "btn-danger" : "btn-accent"}`}
                        onClick={onConfirm}
                    >
                        {confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}
