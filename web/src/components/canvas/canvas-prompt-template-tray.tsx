import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import { App } from "antd";
import {
    ArrowUpRight,
    BookmarkPlus,
    Download,
    FileText,
    Heart,
    LoaderCircle,
    Plus,
    Search,
    Sparkles,
    X,
} from "lucide-react";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type DragEvent,
    type ReactNode,
} from "react";
import { useNavigate } from "react-router";

import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    filterPromptTemplates,
    getPromptTemplateAspectValue,
    PROMPT_TEMPLATE_CATEGORIES,
    type PromptTemplateCategoryFilter,
} from "@/lib/prompt-templates/catalog-filter";
import { writePromptTemplateDragData } from "@/lib/prompt-templates/dnd";
import { cn } from "@/lib/utils";
import {
    cancelPromptTemplatePackDownload,
    getPromptTemplatePackStatus,
    isPromptTemplatePackBusy,
    listPromptTemplates,
    PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY,
    PROMPT_TEMPLATES_QUERY_KEY,
    resolvePromptTemplateThumbUrl,
    startPromptTemplatePackDownload,
    type PromptTemplateItem,
} from "@/services/api/prompt-templates";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type CanvasPromptTemplateBridgeValue = {
    readOnly: boolean;
    openTrayRequest: { seq: number } | null;
    onInsertPromptTemplate: (item: PromptTemplateItem) => void;
    onUsePromptTemplateAsReference: (item: PromptTemplateItem) => Promise<void>;
    onOpenPromptTemplateDetail: (
        item: PromptTemplateItem,
        items: readonly PromptTemplateItem[],
        packVersion?: string,
    ) => void;
    onSaveNodeAsTemplate: (node: CanvasNodeData) => void;
};

const CanvasPromptTemplateBridgeContext = createContext<CanvasPromptTemplateBridgeValue | null>(null);

export function CanvasPromptTemplateBridgeProvider({
    value,
    children,
}: {
    value: CanvasPromptTemplateBridgeValue;
    children: ReactNode;
}) {
    return (
        <CanvasPromptTemplateBridgeContext.Provider value={value}>
            {children}
        </CanvasPromptTemplateBridgeContext.Provider>
    );
}

export function useCanvasPromptTemplateBridge() {
    return useContext(CanvasPromptTemplateBridgeContext);
}

/** Text nodes always open their prompt panel on selection, so "存为模板" lives in the panel header. */
export function canSaveCanvasNodeAsTemplate(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Text
        && node.metadata?.workflowKind !== "character"
        && node.metadata?.workflowKind !== "styleboard";
}

export function CanvasPromptPanelSaveTemplateButton({ node, className }: { node: CanvasNodeData; className?: string }) {
    const bridge = useCanvasPromptTemplateBridge();
    if (!bridge || bridge.readOnly || !canSaveCanvasNodeAsTemplate(node)) return null;
    return (
        <button
            type="button"
            data-canvas-save-as-template
            className={cn("canvas-node-composer-header-action inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5", className)}
            aria-label="存为模板"
            title="将当前文本保存为可复用的提示词模板"
            onClick={() => bridge.onSaveNodeAsTemplate(node)}
        >
            <BookmarkPlus className="size-3" />
            <span className="font-medium">存为模板</span>
        </button>
    );
}

type CanvasPromptTemplateTrayProps = {
    open: boolean;
    theme: CanvasTheme;
    readOnly?: boolean;
    onInsertTemplate?: (item: PromptTemplateItem) => void;
    onOpenDetail?: (
        item: PromptTemplateItem,
        items: readonly PromptTemplateItem[],
        packVersion?: string,
    ) => void;
};

const fallbackQueryClient = new QueryClient();
const PAGE_STEP = 60;

function formatSpeedBytes(bytesPerSec: number): string {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
    if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
    if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
    return `${Math.round(bytesPerSec)} B/s`;
}

function packBusyLabel(state?: string): string {
    if (state === "checking") return "正在检查模板包…";
    if (state === "verifying") return "正在校验 SHA-256…";
    if (state === "extracting") return "正在解压模板包…";
    return "正在下载模板包…";
}

export function CanvasPromptTemplateTray({
    open,
    theme,
    readOnly = false,
    onInsertTemplate,
    onOpenDetail,
}: CanvasPromptTemplateTrayProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const injectedQueryClient = useContext(QueryClientContext);
    const activeQueryClient = injectedQueryClient ?? fallbackQueryClient;
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    const [searchQuery, setSearchQuery] = useState("");
    const [category, setCategory] = useState<PromptTemplateCategoryFilter>("all");
    const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
    const [columnCount, setColumnCount] = useState(3);
    const [startingDownload, setStartingDownload] = useState(false);
    const [cancellingDownload, setCancellingDownload] = useState(false);
    const wasBusyRef = useRef(false);

    const catalogQuery = useQuery(
        {
            queryKey: PROMPT_TEMPLATES_QUERY_KEY,
            queryFn: ({ signal }) => listPromptTemplates(signal),
            enabled: open && Boolean(injectedQueryClient),
            staleTime: 15_000,
            retry: false,
        },
        activeQueryClient,
    );

    const packStatusQuery = useQuery(
        {
            queryKey: PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY,
            queryFn: ({ signal }) => getPromptTemplatePackStatus(signal),
            enabled: open && Boolean(injectedQueryClient),
            staleTime: 2_000,
            retry: false,
            refetchInterval: (query) => (isPromptTemplatePackBusy(query.state.data?.state) ? 500 : false),
        },
        activeQueryClient,
    );

    const packStatus = packStatusQuery.data ?? catalogQuery.data?.packStatus ?? null;
    const isBusy = isPromptTemplatePackBusy(packStatus?.state);
    const isInstalled = Boolean(packStatus?.installed);
    const packVersion = packStatus?.installedVersion || undefined;

    useEffect(() => {
        if (wasBusyRef.current && !isBusy && isInstalled) {
            void activeQueryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
        }
        wasBusyRef.current = isBusy;
    }, [activeQueryClient, isBusy, isInstalled]);

    useEffect(() => {
        setVisibleLimit(PAGE_STEP);
        if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = 0;
        }
    }, [category, searchQuery]);

    useEffect(() => {
        const element = scrollContainerRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const updateColumns = () => {
            const width = element.clientWidth;
            setColumnCount(width >= 480 ? 4 : 3);
        };
        updateColumns();
        const observer = new ResizeObserver(updateColumns);
        observer.observe(element);
        return () => observer.disconnect();
    }, [open]);

    const allItems = catalogQuery.data?.items ?? [];
    const filteredItems = useMemo(
        () =>
            filterPromptTemplates(allItems, {
                query: searchQuery,
                category,
                sort: "featured",
            }),
        [allItems, category, searchQuery],
    );

    const visibleItems = useMemo(
        () => filteredItems.slice(0, visibleLimit),
        [filteredItems, visibleLimit],
    );

    const columns = useMemo(() => {
        const count = Math.max(1, columnCount);
        const buckets: PromptTemplateItem[][] = Array.from({ length: count }, () => []);
        const heights = new Array<number>(count).fill(0);
        for (const item of visibleItems) {
            let shortestIdx = 0;
            for (let i = 1; i < count; i += 1) {
                if (heights[i] < heights[shortestIdx]) {
                    shortestIdx = i;
                }
            }
            buckets[shortestIdx].push(item);
            const aspect = Math.min(2.2, Math.max(0.45, getPromptTemplateAspectValue(item)));
            heights[shortestIdx] += 1 / aspect + 0.12;
        }
        return buckets;
    }, [columnCount, visibleItems]);

    const handleScroll = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el || visibleLimit >= filteredItems.length) return;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 260) {
            setVisibleLimit((current) => Math.min(filteredItems.length, current + PAGE_STEP));
        }
    }, [filteredItems.length, visibleLimit]);

    const handleStartDownload = async () => {
        if (startingDownload || isBusy) return;
        setStartingDownload(true);
        try {
            const nextStatus = await startPromptTemplatePackDownload();
            activeQueryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
            void activeQueryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "启动模板包下载失败，可前往模板库导入本地压缩包");
        } finally {
            setStartingDownload(false);
        }
    };

    const handleCancelDownload = async () => {
        if (cancellingDownload) return;
        setCancellingDownload(true);
        try {
            const nextStatus = await cancelPromptTemplatePackDownload();
            activeQueryClient.setQueryData(PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY, nextStatus);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "取消下载失败");
        } finally {
            setCancellingDownload(false);
        }
    };

    const handleCardDragStart = (event: DragEvent<HTMLElement>, item: PromptTemplateItem) => {
        if (readOnly) {
            event.preventDefault();
            return;
        }
        writePromptTemplateDragData(event.dataTransfer, item);
    };

    const categoryPills: ReadonlyArray<{ id: PromptTemplateCategoryFilter; label: string }> = [
        { id: "all", label: "全部" },
        { id: "favorites", label: "收藏" },
        { id: "custom", label: "我的" },
        ...PROMPT_TEMPLATE_CATEGORIES,
    ];

    const percent = Math.max(0, Math.min(100, Math.round(packStatus?.percent ?? 0)));
    const speedText = formatSpeedBytes(packStatus?.speedBytesPerSec ?? 0);

    return (
        <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" data-canvas-prompt-template-tray>
            <div className="flex items-center gap-1.5">
                <label
                    className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[11px] px-2.5 focus-within:ring-2"
                    style={{ background: theme.spatial.surface }}
                >
                    <Search className="size-3.5 shrink-0" style={{ color: theme.node.muted }} />
                    <input
                        type="search"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        placeholder="搜索提示词、标签或 #编号..."
                        className="min-w-0 flex-1 bg-transparent text-[var(--fs-tiny)] outline-none placeholder:opacity-55"
                        aria-label="搜索提示词模板"
                    />
                    {searchQuery ? (
                        <button
                            type="button"
                            className="grid size-5 shrink-0 place-items-center rounded-full opacity-55 hover:opacity-100"
                            onClick={() => setSearchQuery("")}
                            aria-label="清空搜索"
                        >
                            <X className="size-3" />
                        </button>
                    ) : null}
                </label>

                <button
                    type="button"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[11px] border px-2.5 text-[var(--fs-label)] font-medium transition hover:opacity-90"
                    style={{
                        background: theme.spatial.surface,
                        borderColor: theme.toolbar.border,
                        color: theme.node.text,
                    }}
                    title="打开完整提示词模板库页面"
                    onClick={() => navigate("/templates")}
                >
                    <span>模板库</span>
                    <ArrowUpRight className="size-3 opacity-70" />
                </button>
            </div>

            {!isInstalled ? (
                <div
                    className="flex flex-col gap-2 rounded-xl border p-2.5"
                    style={{
                        background: theme.spatial.surface,
                        borderColor: theme.toolbar.border,
                        color: theme.node.text,
                    }}
                >
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-semibold">
                                <Sparkles className="size-3.5 shrink-0" style={{ color: theme.accent.primary }} />
                                <span>离线高清提示词模板包</span>
                            </div>
                            <p className="m-0 mt-0.5 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                                {isBusy
                                    ? `${packBusyLabel(packStatus?.state)} ${percent}%${speedText ? ` · ${speedText}` : ""}`
                                    : "下载后可离线浏览 546 套高清模板并拖入画布；个人模板可直接使用。"}
                            </p>
                        </div>
                        {isBusy ? (
                            <button
                                type="button"
                                disabled={cancellingDownload}
                                className="h-7 shrink-0 rounded-lg border px-2.5 text-[11px] font-medium transition hover:opacity-90 disabled:opacity-50"
                                style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                                onClick={() => void handleCancelDownload()}
                            >
                                取消
                            </button>
                        ) : (
                            <div className="flex shrink-0 items-center gap-1.5">
                                {packStatus?.configured !== false ? (
                                    <button
                                        type="button"
                                        disabled={startingDownload}
                                        className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-50"
                                        style={{
                                            background: "var(--ui-accent)",
                                            color: "var(--ui-accent-fg)",
                                        }}
                                        onClick={() => void handleStartDownload()}
                                    >
                                        {startingDownload ? (
                                            <LoaderCircle className="size-3 animate-spin" />
                                        ) : (
                                            <Download className="size-3" />
                                        )}
                                        <span>立即下载</span>
                                    </button>
                                ) : null}
                                <button
                                    type="button"
                                    className="inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition hover:opacity-90"
                                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                                    onClick={() => navigate("/templates")}
                                >
                                    <span>导入 / 管理</span>
                                </button>
                            </div>
                        )}
                    </div>

                    {isBusy ? (
                        <div
                            className="h-1.5 w-full overflow-hidden rounded-full"
                            style={{ background: "var(--ui-control)" }}
                        >
                            <div
                                className="h-full rounded-full transition-[width] duration-200"
                                style={{ width: `${Math.max(4, percent)}%`, background: "var(--ui-accent)" }}
                            />
                        </div>
                    ) : null}

                    {packStatus?.state === "error" && packStatus.errorMessage ? (
                        <div className="text-[11px] text-destructive">{packStatus.errorMessage}</div>
                    ) : null}
                </div>
            ) : null}

            <div
                className="thin-scrollbar flex shrink-0 gap-1 overflow-x-auto pb-0.5"
                role="tablist"
                aria-label="筛选提示词模板分类"
            >
                {categoryPills.map((pill) => {
                    const active = category === pill.id;
                    return (
                        <button
                            key={pill.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            className={cn(
                                "shrink-0 rounded-md px-2 py-1 text-[var(--fs-label)] transition-colors",
                                active ? "font-semibold" : "opacity-65 hover:opacity-95",
                            )}
                            style={{
                                background: active ? theme.accent.primarySoft : theme.spatial.surface,
                                color: active ? theme.node.text : theme.node.muted,
                            }}
                            onClick={() => setCategory(pill.id)}
                        >
                            {pill.label}
                        </button>
                    );
                })}
            </div>

            <div
                ref={scrollContainerRef}
                onScroll={handleScroll}
                className="thin-scrollbar min-h-0 flex-1 overflow-y-auto pr-0.5"
            >
                {catalogQuery.isLoading ? (
                    <div
                        className="grid h-full min-h-[180px] place-items-center rounded-[var(--dock-radius)] text-center"
                        style={{ background: theme.spatial.surface, color: theme.node.muted }}
                    >
                        <span>
                            <LoaderCircle className="mx-auto size-5 animate-spin opacity-60" />
                            <span className="mt-2 block text-xs opacity-65">正在加载提示词模板…</span>
                        </span>
                    </div>
                ) : filteredItems.length === 0 ? (
                    <div
                        className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 rounded-[var(--dock-radius)] px-4 text-center"
                        style={{ background: theme.spatial.surface, color: theme.node.muted }}
                    >
                        <Sparkles className="size-5 opacity-40" />
                        <div className="text-xs font-medium" style={{ color: theme.node.text }}>
                            {searchQuery.trim()
                                ? "没有匹配的提示词模板"
                                : !isInstalled
                                  ? "暂无个人自定义模板"
                                  : category === "favorites"
                                    ? "还没有收藏的模板"
                                    : category === "custom"
                                      ? "还没有保存的自定义模板"
                                      : "当前分类暂无模板"}
                        </div>
                        <p className="m-0 text-[11px] opacity-65">
                            {!isInstalled
                                ? "可先点击上方下载离线模板包，或在画布节点工具栏点「存为模板」沉淀个人提示词。"
                                : "试试换个关键词，或切换其他分类查看。"}
                        </p>
                    </div>
                ) : (
                    <div className="flex items-start gap-1.5 pb-1">
                        {columns.map((colItems, colIdx) => (
                            <div key={colIdx} className="flex min-w-0 flex-1 flex-col gap-1.5">
                                {colItems.map((item) => {
                                    const thumbUrl = resolvePromptTemplateThumbUrl(item, packVersion);
                                    const aspectValue = Math.min(2.2, Math.max(0.5, getPromptTemplateAspectValue(item)));
                                    return (
                                        <div
                                            key={item.id}
                                            data-canvas-prompt-template-card={item.id}
                                            role="button"
                                            tabIndex={0}
                                            draggable={!readOnly}
                                            onDragStart={(event) => handleCardDragStart(event, item)}
                                            onClick={() => onOpenDetail?.(item, filteredItems, packVersion)}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter" || event.key === " ") {
                                                    event.preventDefault();
                                                    onOpenDetail?.(item, filteredItems, packVersion);
                                                }
                                            }}
                                            title={`${item.title}${readOnly ? "" : "（点击预览原图，拖入画布创建或填充节点，按住 Alt 拖放建参考图）"}`}
                                            className="group relative overflow-hidden rounded-lg outline-none transition-transform focus-visible:ring-2"
                                            style={{
                                                background: theme.spatial.surface,
                                                border: `1px solid ${theme.toolbar.border}`,
                                                cursor: readOnly ? "pointer" : "grab",
                                            }}
                                        >
                                            {thumbUrl ? (
                                                <div
                                                    className="relative w-full overflow-hidden"
                                                    style={{ aspectRatio: String(aspectValue) }}
                                                >
                                                    <img
                                                        src={thumbUrl}
                                                        alt={item.title}
                                                        loading="lazy"
                                                        decoding="async"
                                                        draggable={false}
                                                        className="block size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                                                    />
                                                </div>
                                            ) : (
                                                <div className="flex min-h-[88px] flex-col gap-1 p-2 text-left">
                                                    <div className="flex items-center gap-1 text-[11px] font-semibold">
                                                        <FileText className="size-3 shrink-0 opacity-60" />
                                                        <span className="truncate">{item.title}</span>
                                                    </div>
                                                    <p
                                                        className="m-0 line-clamp-3 text-[10px] leading-relaxed"
                                                        style={{ color: theme.node.muted }}
                                                    >
                                                        {item.prompt}
                                                    </p>
                                                </div>
                                            )}

                                            {item.favorited ? (
                                                <span
                                                    className="pointer-events-none absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm"
                                                    aria-label="已收藏"
                                                >
                                                    <Heart className="size-2.5" fill="currentColor" />
                                                </span>
                                            ) : null}

                                            <div
                                                className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1 p-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
                                                style={{
                                                    background:
                                                        "linear-gradient(to top, rgba(0, 0, 0, 0.82) 0%, rgba(0, 0, 0, 0.42) 55%, rgba(0, 0, 0, 0) 100%)",
                                                }}
                                            >
                                                <span className="truncate text-[10px] font-medium text-white">
                                                    {item.title}
                                                </span>
                                                {!readOnly && onInsertTemplate ? (
                                                    <button
                                                        type="button"
                                                        className="pointer-events-auto inline-flex h-6 w-full items-center justify-center gap-1 rounded-md bg-white text-[10px] font-semibold text-black transition hover:opacity-90"
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            onInsertTemplate(item);
                                                        }}
                                                    >
                                                        <Plus className="size-3" />
                                                        <span>插入</span>
                                                    </button>
                                                ) : null}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {!readOnly ? (
                <div
                    className="flex shrink-0 items-center justify-between gap-2 px-0.5 text-[10px]"
                    style={{ color: theme.node.muted }}
                >
                    <span className="truncate">拖入画布建节点 · 拖到已有节点填词 · 按住 Alt 建参考图</span>
                    {filteredItems.length > 0 ? (
                        <span className="shrink-0 tabular-nums opacity-75">{filteredItems.length} 条</span>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
