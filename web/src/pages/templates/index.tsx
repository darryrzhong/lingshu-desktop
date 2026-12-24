import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Select } from "antd";
import { Heart, Plus, Search, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { WorkspaceErrorState, WorkspaceLoadingState } from "@/components/layout/workspace-state";
import {
    PromptTemplateDetailModal,
    type PromptTemplateRecentProjectOption,
} from "@/components/prompt-templates/prompt-template-detail-modal";
import { PromptTemplateMasonry } from "@/components/prompt-templates/prompt-template-masonry";
import {
    PromptTemplatePackManagerPopover,
    PromptTemplatePackOnboardingCard,
    PromptTemplatePackUpdateBanner,
} from "@/components/prompt-templates/prompt-template-pack-banner";
import { SavePromptTemplateModal } from "@/components/prompt-templates/save-prompt-template-modal";
import "@/components/prompt-templates/prompt-templates.css";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import {
    filterPromptTemplates,
    PROMPT_TEMPLATE_CATEGORIES,
    type PromptTemplateCategoryFilter,
    type PromptTemplateOrientationFilter,
    type PromptTemplateSortMode,
} from "@/lib/prompt-templates/catalog-filter";
import type { PendingPromptTemplateIntent } from "@/pages/canvas/canvas-navigation-focus";
import {
    cancelPromptTemplatePackDownload,
    checkPromptTemplatePackUpdate,
    deleteCustomPromptTemplate,
    getPromptTemplatePackStatus,
    importPromptTemplatePack,
    isPromptTemplatePackBusy,
    listPromptTemplates,
    PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY,
    PROMPT_TEMPLATES_QUERY_KEY,
    startPromptTemplatePackDownload,
    togglePromptTemplateFavorite,
    uninstallPromptTemplatePack,
    type PromptTemplateItem,
    type PromptTemplatePackStatus,
    type PromptTemplatesCatalogResponse,
} from "@/services/api/prompt-templates";
import { hydrateLocalCanvasProjectsFromBackend } from "@/services/local-workspace-repository";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";

const EMPTY_PACK_STATUS: PromptTemplatePackStatus = {
    state: "idle",
    installed: false,
    configured: false,
    releaseRepo: "",
    manifestUrl: "",
    installedVersion: "",
    installedAt: "",
    installedSha256: "",
    installedSource: "",
    caseCount: 0,
    diskBytes: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    percent: 0,
    extractProcessed: 0,
    extractTotal: 0,
    targetVersion: "",
    hasPartialDownload: false,
    errorMessage: "",
    latest: null,
    hasUpdate: false,
};

const ORIENTATION_OPTIONS: Array<{ value: PromptTemplateOrientationFilter; label: string }> = [
    { value: "all", label: "全部比例" },
    { value: "portrait", label: "竖图" },
    { value: "square", label: "方图" },
    { value: "landscape", label: "横图" },
];

const SORT_OPTIONS: Array<{ value: PromptTemplateSortMode; label: string }> = [
    { value: "featured", label: "精选优先" },
    { value: "newest", label: "最新编号" },
];

export default function PromptTemplatesPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const searchInputRef = useRef<HTMLInputElement>(null);

    const [category, setCategory] = useState<PromptTemplateCategoryFilter>("all");
    const [orientation, setOrientation] = useState<PromptTemplateOrientationFilter>("all");
    const [sort, setSort] = useState<PromptTemplateSortMode>("featured");
    const [query, setQuery] = useState("");

    const [detailItemId, setDetailItemId] = useState<string | null>(null);
    const [saveModalOpen, setSaveModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<PromptTemplateItem | null>(null);
    const [busyAction, setBusyAction] = useState<"create" | "reference" | null>(null);

    const [checkingUpdate, setCheckingUpdate] = useState(false);
    const [importingPack, setImportingPack] = useState(false);
    const [importUploadPercent, setImportUploadPercent] = useState<number | null>(null);
    const [uninstallingPack, setUninstallingPack] = useState(false);

    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const canvasProjects = useCanvasStore((state) => state.projects);

    useEffect(() => {
        if (!canvasHydrated) return;
        void hydrateLocalCanvasProjectsFromBackend().catch(() => undefined);
    }, [canvasHydrated]);

    const recentProjects = useMemo<PromptTemplateRecentProjectOption[]>(() => {
        return canvasProjects
            .filter((project) => !project.archivedAt)
            .slice()
            .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
            .slice(0, 8)
            .map((project) => ({
                id: project.id,
                title: resolveCanvasProjectDisplayTitle(project, canvasProjects),
                updatedAt: project.updatedAt,
            }));
    }, [canvasProjects]);

    const catalogQuery = useQuery({
        queryKey: PROMPT_TEMPLATES_QUERY_KEY,
        queryFn: ({ signal }) => listPromptTemplates(signal),
        staleTime: 30_000,
    });

    const packStatusQuery = useQuery({
        queryKey: PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY,
        queryFn: ({ signal }) => getPromptTemplatePackStatus(signal),
        initialData: catalogQuery.data?.packStatus,
        refetchInterval: (q) => (isPromptTemplatePackBusy(q.state.data?.state) ? 500 : false),
        staleTime: 5_000,
    });

    const packStatus = packStatusQuery.data ?? catalogQuery.data?.packStatus ?? EMPTY_PACK_STATUS;

    const prevInstalledKeyRef = useRef<string>("");
    const prevPackStateRef = useRef<string>(packStatus.state);

    useEffect(() => {
        const currentKey = `${packStatus.installed}:${packStatus.installedVersion}:${packStatus.installedAt}`;
        const wasBusy = isPromptTemplatePackBusy(prevPackStateRef.current as PromptTemplatePackStatus["state"]);
        const justFinishedInstall =
            packStatus.state === "installed" &&
            (wasBusy || (prevInstalledKeyRef.current !== "" && prevInstalledKeyRef.current !== currentKey));

        prevPackStateRef.current = packStatus.state;
        prevInstalledKeyRef.current = currentKey;

        if (justFinishedInstall) {
            void queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
            message.success(`离线模板包 v${packStatus.installedVersion || "最新版"} 已就绪`);
        } else if (
            packStatus.installed &&
            catalogQuery.data &&
            (!catalogQuery.data.packStatus.installed ||
                catalogQuery.data.packStatus.installedVersion !== packStatus.installedVersion)
        ) {
            void queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
        }
    }, [
        catalogQuery.data,
        message,
        packStatus.installed,
        packStatus.installedAt,
        packStatus.installedVersion,
        packStatus.state,
        queryClient,
    ]);

    const allItems = catalogQuery.data?.items ?? [];

    const filteredItems = useMemo(
        () =>
            filterPromptTemplates(allItems, {
                category,
                orientation,
                sort,
                query,
            }),
        [allItems, category, orientation, query, sort],
    );

    const categoryCounts = useMemo(() => {
        const counts: Record<string, number> = {
            all: allItems.length,
            favorites: 0,
            custom: 0,
        };
        for (const item of allItems) {
            if (item.favorited) counts.favorites += 1;
            if (item.source === "custom") counts.custom += 1;
            counts[item.category] = (counts[item.category] || 0) + 1;
        }
        return counts;
    }, [allItems]);

    const activeDetailItem = useMemo(() => {
        if (!detailItemId) return null;
        return allItems.find((item) => item.id === detailItemId) ?? null;
    }, [allItems, detailItemId]);

    const detailNavItems = useMemo(() => {
        if (!activeDetailItem) return filteredItems;
        if (filteredItems.some((item) => item.id === activeDetailItem.id)) {
            return filteredItems;
        }
        return allItems;
    }, [activeDetailItem, allItems, filteredItems]);

    // `/` 或 `Cmd/Ctrl + K` 聚焦搜索框
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (detailItemId || saveModalOpen) return;
            const target = event.target as HTMLElement | null;
            const isEditable =
                target &&
                (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.isContentEditable);

            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
                return;
            }
            if (!isEditable && event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
                event.preventDefault();
                searchInputRef.current?.focus();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [detailItemId, saveModalOpen]);

    const handleStartDownload = useCallback(
        async (manifestUrl?: string) => {
            try {
                const nextStatus = await startPromptTemplatePackDownload(
                    manifestUrl ? { manifestUrl } : undefined,
                );
                queryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "启动模板包下载失败");
            }
        },
        [message, queryClient],
    );

    const handleCancelDownload = useCallback(async () => {
        try {
            const nextStatus = await cancelPromptTemplatePackDownload();
            queryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
            message.info("已暂停下载，可随时断点续传");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "取消下载失败");
        }
    }, [message, queryClient]);

    const handleCheckUpdate = useCallback(async () => {
        if (checkingUpdate) return;
        setCheckingUpdate(true);
        try {
            const result = await checkPromptTemplatePackUpdate();
            await queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY });
            if (!result.configured) {
                message.info("当前未配置远端模板包地址，可通过本地 .zip 导入更新");
            } else if (result.hasUpdate && result.latest) {
                message.success(`发现新版本 v${result.latest.packVersion}（${result.latest.caseCount} 套模板）`);
            } else {
                message.success("当前已是最新模板包");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "检查更新失败");
        } finally {
            setCheckingUpdate(false);
        }
    }, [checkingUpdate, message, queryClient]);

    const handleImportPackFile = useCallback(
        async (file: File) => {
            if (importingPack) return;
            if (!file.name.toLowerCase().endsWith(".zip")) {
                message.warning("请选择 .zip 格式的模板压缩包");
                return;
            }
            setImportingPack(true);
            setImportUploadPercent(0);
            try {
                const nextStatus = await importPromptTemplatePack(file, {
                    onUploadProgress: (pct) => setImportUploadPercent(pct),
                });
                queryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
                await queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
                message.success(
                    `已导入本地模板包 v${nextStatus.installedVersion || "自定义"}（共 ${nextStatus.caseCount} 套）`,
                );
            } catch (error) {
                message.error(error instanceof Error ? error.message : "导入本地模板包失败");
            } finally {
                setImportingPack(false);
                setImportUploadPercent(null);
            }
        },
        [importingPack, message, queryClient],
    );

    const handleUninstallPack = useCallback(async () => {
        if (uninstallingPack) return;
        setUninstallingPack(true);
        try {
            const nextStatus = await uninstallPromptTemplatePack();
            queryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
            await queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
            setDetailItemId(null);
            message.success("已卸载官方模板包，你的收藏与自定义模板已保留");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "卸载模板包失败");
        } finally {
            setUninstallingPack(false);
        }
    }, [message, queryClient, uninstallingPack]);

    const handleToggleFavorite = useCallback(
        async (item: PromptTemplateItem) => {
            const nextFavorited = !item.favorited;
            const previous = queryClient.getQueryData<PromptTemplatesCatalogResponse>(PROMPT_TEMPLATES_QUERY_KEY);

            queryClient.setQueryData<PromptTemplatesCatalogResponse>(PROMPT_TEMPLATES_QUERY_KEY, (curr) => {
                if (!curr) return curr;
                const nextFavorites = nextFavorited
                    ? Array.from(new Set([...curr.favorites, item.id]))
                    : curr.favorites.filter((id) => id !== item.id);
                return {
                    ...curr,
                    favorites: nextFavorites,
                    items: curr.items.map((entry) =>
                        entry.id === item.id ? { ...entry, favorited: nextFavorited } : entry,
                    ),
                };
            });

            try {
                await togglePromptTemplateFavorite(item.id, nextFavorited);
            } catch (error) {
                if (previous) {
                    queryClient.setQueryData(PROMPT_TEMPLATES_QUERY_KEY, previous);
                }
                message.error(error instanceof Error ? error.message : "更新收藏状态失败");
            }
        },
        [message, queryClient],
    );

    const handleDeleteCustom = useCallback(
        async (item: PromptTemplateItem) => {
            try {
                await deleteCustomPromptTemplate(item.id);
                if (detailItemId === item.id) {
                    setDetailItemId(null);
                }
                await queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
                message.success("已删除自定义模板");
            } catch (error) {
                message.error(error instanceof Error ? error.message : "删除自定义模板失败");
            }
        },
        [detailItemId, message, queryClient],
    );

    const buildTemplateIntent = (
        item: PromptTemplateItem,
        mode: PendingPromptTemplateIntent["mode"],
    ): PendingPromptTemplateIntent => ({
        mode,
        templateId: item.id,
        title: item.title,
        prompt: item.prompt,
        ...(item.aspectRatio ? { aspectRatio: item.aspectRatio } : {}),
        ...(item.coverResourceId ? { coverResourceId: item.coverResourceId } : {}),
        ...(item.naturalWidth ? { naturalWidth: item.naturalWidth } : {}),
        ...(item.naturalHeight ? { naturalHeight: item.naturalHeight } : {}),
    });

    const handleCreateNewProject = useCallback(
        async (item: PromptTemplateItem) => {
            if (busyAction) return;
            setBusyAction("create");
            try {
                const projectTitle = item.title.trim().slice(0, 60) || "模板创作";
                const { id } = await createWorkspaceCanvasProject(projectTitle);
                collapseCanvasSidebarForNewCanvas();
                setDetailItemId(null);
                void navigate(`/canvas/${encodeURIComponent(id)}`, {
                    state: { pendingTemplateIntent: buildTemplateIntent(item, "prompt_create") },
                });
            } catch (error) {
                message.error(error instanceof Error ? error.message : "创建画布项目失败");
            } finally {
                setBusyAction(null);
            }
        },
        [busyAction, message, navigate],
    );

    const handleAddToProject = useCallback(
        (item: PromptTemplateItem, projectId: string) => {
            setDetailItemId(null);
            void navigate(`/canvas/${encodeURIComponent(projectId)}`, {
                state: { pendingTemplateIntent: buildTemplateIntent(item, "prompt_create") },
            });
        },
        [navigate],
    );

    const handleUseAsReferenceInNewProject = useCallback(
        async (item: PromptTemplateItem) => {
            if (busyAction) return;
            setBusyAction("reference");
            try {
                const projectTitle = `${item.title.trim().slice(0, 48) || "模板"} · 参考创作`;
                const { id } = await createWorkspaceCanvasProject(projectTitle);
                collapseCanvasSidebarForNewCanvas();
                setDetailItemId(null);
                void navigate(`/canvas/${encodeURIComponent(id)}`, {
                    state: { pendingTemplateIntent: buildTemplateIntent(item, "reference_create") },
                });
            } catch (error) {
                message.error(error instanceof Error ? error.message : "准备参考图创作失败");
            } finally {
                setBusyAction(null);
            }
        },
        [busyAction, message, navigate],
    );

    const showOnboardingBanner = !packStatus.installed && category !== "custom";

    return (
        <WorkspacePage className="pt-page" fluid sectionPage={false}>
            <div className="pt-page-inner">
                {/* 吸顶工具栏 */}
                <header className="pt-toolbar-sticky">
                    <div className="pt-toolbar-top">
                        <div className="pt-toolbar-title-group">
                            <h1 className="pt-toolbar-title">模板</h1>
                            <span className="pt-toolbar-count">
                                {filteredItems.length === allItems.length
                                    ? `共 ${allItems.length} 套`
                                    : `${filteredItems.length} / ${allItems.length} 套`}
                            </span>
                        </div>

                        <div className="pt-toolbar-controls">
                            <div className="pt-search-box">
                                <Search className="pt-search-icon size-3.5" aria-hidden="true" />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    className="pt-search-input"
                                    value={query}
                                    placeholder="搜索标题、提示词、标签或 #编号..."
                                    aria-label="搜索提示词模板"
                                    onChange={(event) => setQuery(event.target.value)}
                                />
                                {query ? (
                                    <button
                                        type="button"
                                        className="pt-search-clear"
                                        aria-label="清空搜索"
                                        onClick={() => setQuery("")}
                                    >
                                        <X className="size-3.5" />
                                    </button>
                                ) : (
                                    <kbd className="pt-search-kbd">/</kbd>
                                )}
                            </div>

                            <Select
                                size="middle"
                                value={orientation}
                                options={ORIENTATION_OPTIONS}
                                style={{ width: 108 }}
                                aria-label="按比例筛选"
                                onChange={(val) => setOrientation(val as PromptTemplateOrientationFilter)}
                            />

                            <Select
                                size="middle"
                                value={sort}
                                options={SORT_OPTIONS}
                                style={{ width: 108 }}
                                aria-label="排序方式"
                                onChange={(val) => setSort(val as PromptTemplateSortMode)}
                            />

                            <button
                                type="button"
                                className="pt-control-btn pt-control-btn-primary"
                                onClick={() => {
                                    setEditingItem(null);
                                    setSaveModalOpen(true);
                                }}
                            >
                                <Plus className="size-3.5" />
                                <span>新建模板</span>
                            </button>

                            <PromptTemplatePackManagerPopover
                                packStatus={packStatus}
                                checkingUpdate={checkingUpdate}
                                importing={importingPack}
                                uninstalling={uninstallingPack}
                                onCheckUpdate={() => void handleCheckUpdate()}
                                onStartDownload={(url) => void handleStartDownload(url)}
                                onImportFile={(file) => void handleImportPackFile(file)}
                                onUninstallPack={handleUninstallPack}
                            />
                        </div>
                    </div>

                    <nav className="pt-category-strip" aria-label="模板分类">
                        <button
                            type="button"
                            className={`pt-pill${category === "all" ? " is-active" : ""}`}
                            aria-pressed={category === "all"}
                            onClick={() => setCategory("all")}
                        >
                            <span>全部</span>
                            <span className="pt-pill-count">{categoryCounts.all ?? 0}</span>
                        </button>
                        <button
                            type="button"
                            className={`pt-pill${category === "favorites" ? " is-active" : ""}`}
                            aria-pressed={category === "favorites"}
                            onClick={() => setCategory("favorites")}
                        >
                            <Heart className="size-3.5" />
                            <span>我的收藏</span>
                            <span className="pt-pill-count">{categoryCounts.favorites ?? 0}</span>
                        </button>
                        <button
                            type="button"
                            className={`pt-pill${category === "custom" ? " is-active" : ""}`}
                            aria-pressed={category === "custom"}
                            onClick={() => setCategory("custom")}
                        >
                            <Sparkles className="size-3.5" />
                            <span>我的模板</span>
                            <span className="pt-pill-count">{categoryCounts.custom ?? 0}</span>
                        </button>

                        <span className="pt-category-divider" aria-hidden="true" />

                        {PROMPT_TEMPLATE_CATEGORIES.map((cat) => (
                            <button
                                key={cat.id}
                                type="button"
                                className={`pt-pill${category === cat.id ? " is-active" : ""}`}
                                aria-pressed={category === cat.id}
                                onClick={() => setCategory(cat.id)}
                            >
                                <span>{cat.label}</span>
                                {categoryCounts[cat.id] ? (
                                    <span className="pt-pill-count">{categoryCounts[cat.id]}</span>
                                ) : null}
                            </button>
                        ))}
                    </nav>
                </header>

                {/* 已安装态更新 / 进度提醒条 */}
                {packStatus.installed ? (
                    <PromptTemplatePackUpdateBanner
                        packStatus={packStatus}
                        importing={importingPack}
                        uploadPercent={importUploadPercent}
                        onStartDownload={(url) => void handleStartDownload(url)}
                        onCancelDownload={() => void handleCancelDownload()}
                    />
                ) : null}

                {/* 主体区域 */}
                {catalogQuery.isLoading && !catalogQuery.data ? (
                    <WorkspaceLoadingState
                        label="正在读取提示词模板库"
                        detail="加载本地离线模板包与个人模板"
                    />
                ) : catalogQuery.isError && !catalogQuery.data ? (
                    <WorkspaceErrorState
                        title="读取模板库失败"
                        description={
                            catalogQuery.error instanceof Error
                                ? catalogQuery.error.message
                                : "请稍后重试。"
                        }
                        actionLabel="重试"
                        onRetry={() => void catalogQuery.refetch()}
                    />
                ) : (
                    <>
                        {showOnboardingBanner ? (
                            <PromptTemplatePackOnboardingCard
                                packStatus={packStatus}
                                importing={importingPack}
                                uploadPercent={importUploadPercent}
                                checkingUpdate={checkingUpdate}
                                onStartDownload={(url) => void handleStartDownload(url)}
                                onCancelDownload={() => void handleCancelDownload()}
                                onImportFile={(file) => void handleImportPackFile(file)}
                            />
                        ) : null}

                        {filteredItems.length > 0 ? (
                            <PromptTemplateMasonry
                                items={filteredItems}
                                packVersion={packStatus.installedVersion}
                                onOpenDetail={(item) => setDetailItemId(item.id)}
                                onPrimaryAction={(item) => void handleCreateNewProject(item)}
                                onToggleFavorite={(item) => void handleToggleFavorite(item)}
                            />
                        ) : !showOnboardingBanner ? (
                            <div className="pt-empty-state">
                                <Sparkles className="size-8 opacity-40" />
                                <h3 className="pt-empty-title">
                                    {category === "custom"
                                        ? "还没有自定义模板"
                                        : category === "favorites"
                                          ? "还没有收藏的模板"
                                          : "没有找到匹配的模板"}
                                </h3>
                                <p className="pt-empty-desc">
                                    {category === "custom"
                                        ? "点击右上角「新建模板」，或在画布图片／文本节点工具栏点「存为模板」沉淀你的专属提示词。"
                                        : category === "favorites"
                                          ? "浏览模板时点击卡片右上角或弹窗里的收藏按钮，即可在这里快速找回。"
                                          : "尝试更换搜索关键词、重置比例或切换分类。"}
                                </p>
                                {category === "custom" ? (
                                    <button
                                        type="button"
                                        className="pt-control-btn pt-control-btn-primary mt-2"
                                        onClick={() => {
                                            setEditingItem(null);
                                            setSaveModalOpen(true);
                                        }}
                                    >
                                        <Plus className="size-3.5" />
                                        <span>新建自定义模板</span>
                                    </button>
                                ) : query || orientation !== "all" || category !== "all" ? (
                                    <button
                                        type="button"
                                        className="pt-control-btn mt-2"
                                        onClick={() => {
                                            setQuery("");
                                            setOrientation("all");
                                            setCategory("all");
                                        }}
                                    >
                                        重置筛选
                                    </button>
                                ) : null}
                            </div>
                        ) : null}
                    </>
                )}
            </div>

            <PromptTemplateDetailModal
                open={Boolean(activeDetailItem)}
                mode="workspace"
                item={activeDetailItem}
                items={detailNavItems}
                packVersion={packStatus.installedVersion}
                recentProjects={recentProjects}
                busyAction={busyAction}
                onSelectItem={(next) => setDetailItemId(next.id)}
                onClose={() => setDetailItemId(null)}
                onCreateNewProject={(item) => void handleCreateNewProject(item)}
                onAddToProject={handleAddToProject}
                onUseAsReferenceInNewProject={(item) => void handleUseAsReferenceInNewProject(item)}
                onToggleFavorite={(item) => void handleToggleFavorite(item)}
                onEditCustom={(item) => {
                    setEditingItem(item);
                    setSaveModalOpen(true);
                }}
                onDeleteCustom={(item) => void handleDeleteCustom(item)}
            />

            <SavePromptTemplateModal
                open={saveModalOpen}
                mode={editingItem ? "edit" : "create"}
                editingItem={editingItem}
                onClose={() => {
                    setSaveModalOpen(false);
                    setEditingItem(null);
                }}
            />
        </WorkspacePage>
    );
}
