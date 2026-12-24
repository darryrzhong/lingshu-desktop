import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { Skeleton } from "antd";
import { HardDrive, Server, SlidersHorizontal } from "lucide-react";

import { Kbd } from "@/components/ui/base/kbd";
import { AppModal } from "@/components/ui/product/app-modal";
import { getSettingsShortcutLabel } from "@/lib/settings-navigation";
import { LingshuSettingsPane } from "@/pages/settings/lingshu-settings-pane";
import { storagePreviewMode } from "@/pages/settings/storage-desktop-preview";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import {
    useSettingsModalStore,
    type SettingsDiagnosticsContext,
    type SettingsModalSection,
} from "@/stores/use-settings-modal-store";
import { GeneralSettingsPane } from "./general-settings-pane";
import { SettingsTheme } from "./settings-theme";
import "./account-settings.css";

const localPreview = import.meta.env.DEV && typeof window !== "undefined"
    ? storagePreviewMode(new URL(window.location.href)) : null;

const StorageSettingsPane = lazy(() =>
    import("@/pages/settings/storage-settings-pane").then((module) => ({ default: module.StorageSettingsPane })),
);

type SettingsNavItem = {
    id: SettingsModalSection;
    label: string;
    icon: ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean | "true" | "false" }>;
};

type SettingsNavGroup = {
    id: string;
    heading: string;
    items: readonly SettingsNavItem[];
};

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
    {
        id: "lingshu-core",
        heading: "灵枢工作台",
        items: [
            { id: "lingshu", label: "服务商配置", icon: Server },
            { id: "general", label: "外观与画布偏好", icon: SlidersHorizontal },
            { id: "storage", label: "存储与导出", icon: HardDrive },
        ],
    },
] as const;

export const WEB_SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = SETTINGS_NAV_GROUPS;

const ALL_SETTINGS_SECTIONS = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);

function SettingsPaneFallback() {
    return (
        <div className="account-settings-loading">
            <Skeleton active paragraph={{ rows: 4 }} />
        </div>
    );
}

export type AccountSettingsModalProps = {
    open: boolean;
    onClose: () => void;
    initialSection?: SettingsModalSection;
    section?: SettingsModalSection;
    onSectionChange?: (section: SettingsModalSection) => void;
    diagnosticsContext?: SettingsDiagnosticsContext | null;
};

export type SettingsWorkspaceContentProps = {
    active: SettingsModalSection;
    onSelect: (section: SettingsModalSection) => void;
    activeModalOpen?: boolean;
    showShortcut?: boolean;
    diagnosticsContext?: SettingsDiagnosticsContext | null;
};

export function SettingsWorkspaceContent({
    active,
    onSelect,
    activeModalOpen = true,
    showShortcut = true,
}: SettingsWorkspaceContentProps) {
    const activeNavRef = useRef<HTMLButtonElement>(null);
    const contentRef = useRef<HTMLElement>(null);
    const previewMode = localPreview && !getDesktopAppBinding() ? localPreview : null;
    const visibleGroups = SETTINGS_NAV_GROUPS;
    const visibleSections = visibleGroups.flatMap((group) => group.items);
    const resolvedActive: SettingsModalSection = visibleSections.some((item) => item.id === active)
        ? active
        : "lingshu";
    useWorkspaceSwitchFade<HTMLElement>(resolvedActive, { ref: contentRef });

    useEffect(() => {
        contentRef.current?.scrollTo({ top: 0 });
        const entry = activeNavRef.current;
        const nav = entry?.closest("nav");
        if (!entry || !nav) return;
        const reveal = () => entry.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        reveal();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(reveal);
        observer.observe(nav);
        return () => observer.disconnect();
    }, [resolvedActive]);

    const currentSection = visibleSections.find((item) => item.id === resolvedActive) ?? ALL_SETTINGS_SECTIONS[0];
    const shortcutLabel = getSettingsShortcutLabel();

    return (
        <div className="account-settings-layout">
            <aside className="account-settings-sidebar">
                <div className="account-settings-sidebar-header">
                    <span className="account-settings-sidebar-title">设置</span>
                    {showShortcut ? <Kbd className="account-settings-shortcut-kbd">{shortcutLabel}</Kbd> : null}
                </div>
                <nav className="account-settings-nav" aria-label="设置分类">
                    {visibleGroups.map((group) => (
                        <div key={group.id} className="account-settings-nav-group">
                            <span className="account-settings-nav-group-label">{group.heading}</span>
                            <div className="account-settings-nav-items">
                                {group.items.map(({ id, label, icon: Icon }) => (
                                    <button
                                        key={id}
                                        ref={resolvedActive === id ? activeNavRef : undefined}
                                        type="button"
                                        className="account-settings-nav-entry"
                                        aria-current={resolvedActive === id ? "page" : undefined}
                                        onClick={() => onSelect(id)}
                                    >
                                        <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                                        <span>{label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </nav>
            </aside>

            <section
                ref={contentRef}
                className="account-settings-content"
                aria-label={currentSection.label}
                tabIndex={0}
            >
                <header className="account-settings-content-header">
                    <h2>{currentSection.label}</h2>
                    {resolvedActive === "storage" && previewMode && (
                        <small role="note" className="text-foreground/70" title="仅模拟存储设置，刷新后重置">桌面模拟 · 不写入</small>
                    )}
                </header>

                {resolvedActive === "lingshu" ? <LingshuSettingsPane /> : null}

                <div hidden={resolvedActive !== "general"}>
                    <GeneralSettingsPane active={activeModalOpen && resolvedActive === "general"} />
                </div>

                {resolvedActive === "storage" ? (
                    <Suspense fallback={<SettingsPaneFallback />}>
                        <div className="account-settings-embedded-pane">
                            <StorageSettingsPane previewMode={previewMode} />
                        </div>
                    </Suspense>
                ) : null}
            </section>
        </div>
    );
}

export function AccountSettingsModal({
    open,
    onClose,
    initialSection = "lingshu",
    section,
    onSectionChange,
    diagnosticsContext = null,
}: AccountSettingsModalProps) {
    const [uncontrolledActive, setUncontrolledActive] = useState<SettingsModalSection>(initialSection);
    const active = section ?? uncontrolledActive;
    const setActive = (next: SettingsModalSection) => {
        if (onSectionChange) onSectionChange(next);
        else setUncontrolledActive(next);
    };
    const prevOpenRef = useRef(false);

    useEffect(() => {
        if (open && !prevOpenRef.current && !section) {
            setUncontrolledActive(initialSection);
        }
        prevOpenRef.current = open;
    }, [open, initialSection, section]);

    return (
        <SettingsTheme>
            <AppModal
                flush
                open={open}
                aria-label="设置"
                width="min(1040px, calc(100vw - 32px))"
                className="account-settings-modal"
                footer={null}
                onCancel={onClose}
            >
                <SettingsWorkspaceContent
                    active={active}
                    onSelect={setActive}
                    activeModalOpen={open}
                    diagnosticsContext={diagnosticsContext}
                />
            </AppModal>
        </SettingsTheme>
    );
}

export function WorkspaceSettingsModalHost() {
    const open = useSettingsModalStore((state) => state.open);
    const section = useSettingsModalStore((state) => state.section);
    const diagnosticsContext = useSettingsModalStore((state) => state.diagnosticsContext);
    const setSection = useSettingsModalStore((state) => state.setSection);
    const closeSettings = useSettingsModalStore((state) => state.closeSettings);
    const setHostMounted = useSettingsModalStore((state) => state.setHostMounted);

    useEffect(() => {
        setHostMounted(true);
        return () => setHostMounted(false);
    }, [setHostMounted]);

    return (
        <AccountSettingsModal
            open={open}
            section={section}
            onSectionChange={setSection}
            diagnosticsContext={diagnosticsContext}
            onClose={closeSettings}
        />
    );
}
