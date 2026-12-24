import type { ReactNode } from "react";
import type { CanvasTheme } from "@/lib/canvas-theme";

export function GenerationSettingsOption({ selected, disabled = false, theme, onClick, title, className = "h-8 px-2", children }: {
    selected: boolean;
    disabled?: boolean;
    theme: CanvasTheme;
    onClick: () => void;
    title?: string;
    className?: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            className={`cursor-pointer rounded-md text-xs transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
            style={{ background: selected ? theme.toolbar.activeBg : "transparent", color: theme.node.text, outlineColor: theme.node.muted }}
            disabled={disabled}
            title={title}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
