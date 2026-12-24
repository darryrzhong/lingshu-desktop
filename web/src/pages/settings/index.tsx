import { App, Button } from "antd";
import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { SettingsWorkspaceContent } from "@/components/account-settings/account-settings-modal";
import { SettingsTheme } from "@/components/account-settings/settings-theme";
import "@/components/account-settings/account-settings.css";
import { normalizeSettingsModalSection, type SettingsModalSection } from "@/stores/use-settings-modal-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";

type ConfigSectionKey = "lingshu" | "general" | "storage";

export function isConfigSection(value: string | null): value is ConfigSectionKey {
    return value === "lingshu" || value === "general" || value === "storage";
}

function resolveSettingsSection(value: string | null): ConfigSectionKey {
    const normalized = normalizeSettingsModalSection(value);
    if (normalized === "general" || normalized === "storage") return normalized;
    return "lingshu";
}

export default function SettingsPage() {
    return (
        <SettingsTheme>
            <SettingsPageContent />
        </SettingsTheme>
    );
}

function SettingsPageContent() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedSection = searchParams.get("section");
    const [activeSection, setActiveSection] = useState<ConfigSectionKey>(() => resolveSettingsSection(requestedSection));
    const lingshuStatus = useWorkspaceSettingsStore((state) => state.lingshuStatus);
    const shouldPromptContinue = searchParams.get("continue") === "1";

    useLayoutEffect(() => {
        document.body.classList.add("app-user-overlays");
        return () => document.body.classList.remove("app-user-overlays");
    }, []);

    useEffect(() => {
        setActiveSection(resolveSettingsSection(requestedSection));
    }, [requestedSection]);

    const selectSection = (section: SettingsModalSection) => {
        const nextSection = resolveSettingsSection(section);
        setActiveSection(nextSection);
        const next = new URLSearchParams(searchParams);
        next.set("section", nextSection);
        setSearchParams(next, { replace: true });
    };

    const finishConfig = () => {
        if (lingshuStatus && !lingshuStatus.ready) {
            selectSection("lingshu");
            message.error("尚未配置可用生图服务商，请先添加并启用一个服务商");
            return;
        }
        message.success("配置已就绪，正在返回创作画布");
        navigate(-1);
    };

    return (
        <main className="settings-page app-workspace-page app-user-workspace app-section-page flex h-full min-h-0 flex-col text-foreground">
            {shouldPromptContinue ? (
                <div className="settings-topbar shrink-0">
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <Button icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)}>
                            返回创作
                        </Button>
                        <Button type="primary" onClick={finishConfig}>
                            保存并返回
                        </Button>
                    </div>
                </div>
            ) : null}
            <div className="settings-library-frame flex min-h-0 flex-1 overflow-hidden">
                <SettingsWorkspaceContent
                    active={activeSection}
                    onSelect={selectSection}
                    showShortcut={false}
                />
            </div>
        </main>
    );
}
