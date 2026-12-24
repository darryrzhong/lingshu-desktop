import { create } from "zustand";

export type SettingsModalSection =
    | "lingshu"
    | "general"
    | "storage"
    | "account"
    | "shortcuts"
    | "models"
    | "prompts"
    | "mcp"
    | "diagnostics";

export type SettingsDiagnosticsContext = {
    taskId?: string;
    projectId?: string;
};

export function normalizeSettingsModalSection(value?: string | null): SettingsModalSection {
    switch (value) {
        case "general":
        case "appearance":
        case "canvas":
            return "general";
        case "storage":
        case "export":
            return "storage";
        case "lingshu":
        case "channels":
        case "models":
        default:
            return "lingshu";
    }
}

type SettingsModalState = {
    open: boolean;
    section: SettingsModalSection;
    lastSection: SettingsModalSection;
    diagnosticsContext: SettingsDiagnosticsContext | null;
    hostMounted: boolean;
    openSettings: (section?: SettingsModalSection | string, diagnosticsContext?: SettingsDiagnosticsContext | null) => void;
    setSection: (section: SettingsModalSection) => void;
    closeSettings: () => void;
    setHostMounted: (mounted: boolean) => void;
};

export const useSettingsModalStore = create<SettingsModalState>((set) => ({
    open: false,
    section: "lingshu",
    lastSection: "lingshu",
    diagnosticsContext: null,
    hostMounted: false,
    openSettings: (requestedSection, diagnosticsContext = null) =>
        set((state) => {
            const nextSection = requestedSection ? normalizeSettingsModalSection(requestedSection) : state.lastSection;
            return {
                open: true,
                section: nextSection,
                lastSection: nextSection,
                diagnosticsContext,
            };
        }),
    setSection: (section) =>
        set(() => {
            const normalized = normalizeSettingsModalSection(section);
            return {
                section: normalized,
                lastSection: normalized,
                diagnosticsContext: null,
            };
        }),
    closeSettings: () => set({ open: false, diagnosticsContext: null }),
    setHostMounted: (hostMounted) => set({ hostMounted }),
}));
