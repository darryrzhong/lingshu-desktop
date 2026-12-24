import { useContext } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { Dropdown, type MenuProps } from "antd";
import { ChevronDown, FolderOpen, FolderPlus, HardDrive, History, PencilLine, RefreshCw, Trash2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { AssetsSourceModals } from "./assets-source-modals";
import { useConnectedAssetsSources, type AssetsSourceTab } from "./use-assets-sources";
import "@/styles/local-mounts.css";

type AssetsSourceSwitcherProps = {
    activeTab: AssetsSourceTab;
    activeMountId?: string;
    activeExternalSourceId?: string;
    generationHistoryCount: number;
    libraryTotal: number;
    onSelectHistory: () => void;
    onSelectPersonal: () => void;
    onSelectMount: (mountId: string) => void;
    onSelectExternalSource?: (sourceId: string) => void;
};

function PrimarySourcePills({
    activeTab,
    onSelectHistory,
    onSelectPersonal,
}: Pick<AssetsSourceSwitcherProps, "activeTab" | "onSelectHistory" | "onSelectPersonal">) {
    return (
        <>
            <button
                type="button"
                className={cn("assets-source-pill", activeTab === "personal" && "is-active")}
                aria-current={activeTab === "personal" ? "page" : undefined}
                onClick={onSelectPersonal}
            >
                <FolderOpen className="size-3.5" aria-hidden="true" />
                <span>个人资产库</span>
            </button>
            <button
                type="button"
                className={cn("assets-source-pill", activeTab === "history" && "is-active")}
                aria-current={activeTab === "history" ? "page" : undefined}
                onClick={onSelectHistory}
            >
                <History className="size-3.5" aria-hidden="true" />
                <span>生成历史</span>
            </button>
        </>
    );
}

export function AssetsSourceSwitcher(props: AssetsSourceSwitcherProps) {
    const queryClient = useContext(QueryClientContext);
    if (!queryClient) {
        return (
            <nav className="assets-source-switcher" aria-label="资产来源切换">
                <PrimarySourcePills {...props} />
            </nav>
        );
    }
    return <ConnectedAssetsSourceSwitcher {...props} queryClient={queryClient} />;
}

function ConnectedAssetsSourceSwitcher({
    activeTab,
    activeMountId = "",
    activeExternalSourceId = "",
    onSelectHistory,
    onSelectPersonal,
    onSelectMount,
    onSelectExternalSource,
    queryClient,
}: AssetsSourceSwitcherProps & { queryClient: QueryClient }) {
    const sources = useConnectedAssetsSources({ activeTab, activeMountId, onSelectPersonal, onSelectMount, queryClient });
    const activeMount = activeTab === "mount" ? sources.mounts.find((item) => item.id === activeMountId) ?? null : null;

    const menuItems: NonNullable<MenuProps["items"]> = [];
    if (sources.mounts.length > 0) {
        menuItems.push({
            type: "group",
            label: "已挂载本地目录",
            children: sources.mounts.map((mount) => {
                const statusClass = mount.scanning ? "is-scanning" : mount.online ? "is-online" : "is-offline";
                const statusLabel = mount.scanning ? "扫描中" : mount.online ? "在线" : "离线";
                return {
                    key: `mount:${mount.id}`,
                    icon: <span className={cn("local-mount-status-dot", statusClass)} aria-label={statusLabel} />,
                    label: mount.name,
                    children: [
                        { key: `mount-open:${mount.id}`, icon: <FolderOpen className="size-3.5" />, label: "打开目录", onClick: () => onSelectMount(mount.id) },
                        { key: `mount-rescan:${mount.id}`, icon: <RefreshCw className="size-3.5" />, label: "重新扫描", onClick: () => void sources.handleRescanMount(mount) },
                        {
                            key: `mount-rename:${mount.id}`,
                            icon: <PencilLine className="size-3.5" />,
                            label: "重命名",
                            onClick: () => {
                                sources.modals.setRenamingMount(mount);
                                sources.modals.setRenameDraft(mount.name);
                            },
                        },
                        { type: "divider" as const },
                        { key: `mount-unmount:${mount.id}`, danger: true, icon: <Trash2 className="size-3.5" />, label: "移除挂载", onClick: () => sources.modals.setUnmountingMount(mount) },
                    ],
                };
            }),
        });
    }

    if (menuItems.length > 0) {
        menuItems.push({ type: "divider" });
    }

    menuItems.push({
        key: "mount-add",
        icon: <FolderPlus className="size-3.5" />,
        label: "挂载本地目录或 NAS",
        disabled: sources.pickingMount,
        onClick: () => void sources.handleAddMountClick(),
    });

    return (
        <>
            <nav className="assets-source-switcher" aria-label="资产来源切换">
                <PrimarySourcePills
                    activeTab={activeTab}
                    onSelectHistory={onSelectHistory}
                    onSelectPersonal={onSelectPersonal}
                />
                {activeTab === "mount" ? (
                    <span className="assets-source-pill is-active" aria-current="page">
                        <HardDrive className="size-3.5" aria-hidden="true" />
                        <span className="max-w-36 truncate">{activeMount?.name || "本地目录"}</span>
                    </span>
                ) : null}
                {sources.localAssets ? (
                    <Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "app-menu-popup" }} menu={{ className: "app-menu-surface", items: menuItems }}>
                        <button
                            type="button"
                            className="assets-source-pill assets-source-more-trigger"
                            aria-haspopup="menu"
                            aria-label="本地目录挂载"
                            title="挂载本地图片目录"
                        >
                            <HardDrive className="size-3.5" aria-hidden="true" />
                            <span>本地目录</span>
                            <ChevronDown className="size-3 opacity-70" aria-hidden="true" />
                        </button>
                    </Dropdown>
                ) : null}
            </nav>
            <AssetsSourceModals state={sources.modals} />
        </>
    );
}
