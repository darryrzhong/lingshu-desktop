import { App, Dropdown, Popconfirm, type MenuProps } from "antd";
import copy from "copy-to-clipboard";
import {
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Copy,
    Download,
    ExternalLink,
    FileText,
    Heart,
    ImagePlus,
    Pencil,
    Plus,
    Sparkles,
    Trash2,
    X,
    ZoomIn,
    ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
    findRelatedPromptTemplates,
    getPromptTemplateCategoryLabel,
} from "@/lib/prompt-templates/catalog-filter";
import {
    resolvePromptTemplateOriginalUrl,
    resolvePromptTemplateThumbUrl,
    type PromptTemplateItem,
} from "@/services/api/prompt-templates";
import "./prompt-templates.css";

export type PromptTemplateRecentProjectOption = {
    id: string;
    title: string;
    updatedAt?: string;
};

export type PromptTemplateDetailModalProps = {
    open: boolean;
    mode?: "workspace" | "in-canvas";
    item: PromptTemplateItem | null;
    items: readonly PromptTemplateItem[];
    packVersion?: string;
    recentProjects?: readonly PromptTemplateRecentProjectOption[];
    busyAction?: "create" | "reference" | null;
    onSelectItem: (item: PromptTemplateItem) => void;
    onClose: () => void;
    onCreateNewProject?: (item: PromptTemplateItem) => void;
    onAddToProject?: (item: PromptTemplateItem, projectId: string) => void;
    onUseAsReferenceInNewProject?: (item: PromptTemplateItem) => void;
    onUseAsReferenceInProject?: (item: PromptTemplateItem, projectId: string) => void;
    onInsertToCanvas?: (item: PromptTemplateItem) => void;
    onUseAsReferenceInCanvas?: (item: PromptTemplateItem) => void;
    onToggleFavorite?: (item: PromptTemplateItem) => void;
    onEditCustom?: (item: PromptTemplateItem) => void;
    onDeleteCustom?: (item: PromptTemplateItem) => void;
};

function isSafeExternalHttpsUrl(raw?: string): boolean {
    if (!raw) return false;
    try {
        const parsed = new URL(raw);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
        return false;
    }
}

export function PromptTemplateDetailModal({
    open,
    mode = "workspace",
    item,
    items,
    packVersion,
    recentProjects = [],
    busyAction = null,
    onSelectItem,
    onClose,
    onCreateNewProject,
    onAddToProject,
    onUseAsReferenceInNewProject,
    onInsertToCanvas,
    onUseAsReferenceInCanvas,
    onToggleFavorite,
    onEditCustom,
    onDeleteCustom,
}: PromptTemplateDetailModalProps) {
    const { message } = App.useApp();
    const [originalLoaded, setOriginalLoaded] = useState(false);
    const [zoomed, setZoomed] = useState(false);
    const [promptExpanded, setPromptExpanded] = useState(false);
    const [copied, setCopied] = useState(false);
    const [downloadingOriginal, setDownloadingOriginal] = useState(false);
    const copyTimerRef = useRef<number | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);

    const currentIndex = useMemo(() => {
        if (!item) return -1;
        return items.findIndex((candidate) => candidate.id === item.id);
    }, [item, items]);

    const relatedItems = useMemo(() => {
        if (!item) return [];
        return findRelatedPromptTemplates(item, items, 6);
    }, [item, items]);

    const thumbUrl = item ? resolvePromptTemplateThumbUrl(item, packVersion) : "";
    const originalUrl = item ? resolvePromptTemplateOriginalUrl(item, packVersion) : "";
    const hasImage = Boolean(thumbUrl || originalUrl);
    const sameImageSource = Boolean(thumbUrl && originalUrl && thumbUrl === originalUrl);

    useEffect(() => {
        setOriginalLoaded(sameImageSource);
        setZoomed(false);
        setPromptExpanded(false);
        if (scrollRef.current) {
            scrollRef.current.scrollTop = 0;
        }
    }, [item?.id, sameImageSource]);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (!open || !item) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            const isEditable =
                target &&
                (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.isContentEditable);

            if (event.key === "Escape") {
                if (target?.closest?.(".ant-modal-wrap, .ant-popover, .ant-dropdown")) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                onClose();
                return;
            }
            if (isEditable || items.length <= 1 || currentIndex < 0) return;

            if (event.key === "ArrowLeft") {
                event.preventDefault();
                const prevIndex = (currentIndex - 1 + items.length) % items.length;
                onSelectItem(items[prevIndex]);
            } else if (event.key === "ArrowRight") {
                event.preventDefault();
                const nextIndex = (currentIndex + 1) % items.length;
                onSelectItem(items[nextIndex]);
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [currentIndex, item, items, onClose, onSelectItem, open]);

    if (!open || !item) return null;

    const handleCopyPrompt = () => {
        copy(item.prompt);
        setCopied(true);
        if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
            setCopied(false);
            copyTimerRef.current = null;
        }, 2000);
    };

    const handleDownloadOriginal = async () => {
        const targetUrl = originalUrl || thumbUrl;
        if (!targetUrl || downloadingOriginal) return;
        setDownloadingOriginal(true);
        try {
            const response = await fetch(targetUrl, { credentials: "same-origin" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const extMatch = (item.originalFile || item.thumbFile || "").match(/\.(webp|png|jpe?g)$/i);
            const ext = extMatch ? extMatch[1].toLowerCase() : blob.type.includes("png") ? "png" : blob.type.includes("jpeg") ? "jpg" : "webp";
            const safeName = (item.title || item.id).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60);
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = objectUrl;
            anchor.download = `${safeName}.${ext}`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
            message.success("已开始下载原图");
        } catch (error) {
            message.error(error instanceof Error ? `下载原图失败：${error.message}` : "下载原图失败");
        } finally {
            setDownloadingOriginal(false);
        }
    };

    const handleNavigateDelta = (delta: -1 | 1) => {
        if (items.length <= 1 || currentIndex < 0) return;
        const nextIndex = (currentIndex + delta + items.length) % items.length;
        onSelectItem(items[nextIndex]);
    };

    const isLongPrompt = item.prompt.length > 220 || item.prompt.split("\n").length > 5;
    const resolutionText =
        item.naturalWidth && item.naturalHeight
            ? `${item.naturalWidth} × ${item.naturalHeight}${item.aspectRatio ? ` · ${item.aspectRatio}` : ""}`
            : item.aspectRatio || "";

    const projectMenuItems: MenuProps["items"] = [
        {
            key: "new-project",
            icon: <Plus className="size-3.5" />,
            label: "新建画布项目（默认）",
            onClick: () => onCreateNewProject?.(item),
        },
        ...(recentProjects.length > 0
            ? [
                  { type: "divider" as const },
                  {
                      type: "group" as const,
                      label: "添加到最近项目",
                      children: recentProjects.slice(0, 8).map((project) => ({
                          key: `proj:${project.id}`,
                          label: project.title,
                          onClick: () => onAddToProject?.(item, project.id),
                      })),
                  },
              ]
            : []),
    ];

    const primaryAction = () => {
        if (mode === "in-canvas") {
            onInsertToCanvas?.(item);
        } else {
            onCreateNewProject?.(item);
        }
    };

    const referenceAction = () => {
        if (!hasImage) return;
        if (mode === "in-canvas") {
            onUseAsReferenceInCanvas?.(item);
        } else {
            onUseAsReferenceInNewProject?.(item);
        }
    };

    const modalNode = (
        <div
            className="pt-detail-backdrop"
            role="presentation"
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            {items.length > 1 ? (
                <>
                    <button
                        type="button"
                        className="pt-detail-nav-btn pt-detail-nav-btn-prev"
                        aria-label="上一个模板"
                        title="上一个（←）"
                        onClick={() => handleNavigateDelta(-1)}
                    >
                        <ChevronLeft className="size-5" />
                    </button>
                    <button
                        type="button"
                        className="pt-detail-nav-btn pt-detail-nav-btn-next"
                        aria-label="下一个模板"
                        title="下一个（→）"
                        onClick={() => handleNavigateDelta(1)}
                    >
                        <ChevronRight className="size-5" />
                    </button>
                </>
            ) : null}

            <div
                className="pt-detail-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={item.title}
                onClick={(event) => event.stopPropagation()}
            >
                {/* 左侧画布预览区：缩略图瞬时占位 -> 本地原图无缝切入 + 1:1 像素查看 */}
                <div className={`pt-detail-preview${zoomed ? " is-zoomed" : ""}`}>
                    <div className="pt-detail-preview-top-actions">
                        {hasImage ? (
                            <>
                                <button
                                    type="button"
                                    className="pt-detail-float-btn"
                                    aria-label={zoomed ? "适应窗口" : "1:1 查看原图像素"}
                                    title={zoomed ? "适应窗口" : "1:1 原图像素"}
                                    onClick={() => setZoomed((prev) => !prev)}
                                >
                                    {zoomed ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
                                    <span>{zoomed ? "适应" : "1:1"}</span>
                                </button>
                                <button
                                    type="button"
                                    className="pt-detail-float-btn"
                                    aria-label="下载高清原图"
                                    title="下载本地原图"
                                    disabled={downloadingOriginal}
                                    onClick={() => void handleDownloadOriginal()}
                                >
                                    <Download className="size-4" />
                                </button>
                            </>
                        ) : null}
                        <button
                            type="button"
                            className="pt-detail-float-btn"
                            aria-label="关闭详情"
                            onClick={onClose}
                        >
                            <X className="size-4" />
                            <span className="pt-detail-esc-pill">esc</span>
                        </button>
                    </div>

                    {hasImage ? (
                        <div
                            className="pt-detail-media-stage"
                            onClick={() => setZoomed((prev) => !prev)}
                            title={zoomed ? "点击恢复适应窗口" : "点击切换 1:1 原始像素细节查看"}
                        >
                            {!zoomed && thumbUrl && !originalLoaded ? (
                                <img
                                    src={thumbUrl}
                                    alt={item.title}
                                    className="pt-detail-img-thumb"
                                    draggable={false}
                                />
                            ) : null}
                            {originalUrl ? (
                                <img
                                    key={originalUrl}
                                    src={originalUrl}
                                    alt={item.title}
                                    className={`pt-detail-img-original${originalLoaded ? " is-loaded" : ""}${zoomed ? " is-zoomed-img" : ""}`}
                                    style={
                                        zoomed && item.naturalWidth && item.naturalHeight
                                            ? { width: item.naturalWidth, height: item.naturalHeight }
                                            : undefined
                                    }
                                    draggable={false}
                                    onLoad={() => setOriginalLoaded(true)}
                                />
                            ) : null}
                        </div>
                    ) : (
                        <div className="pt-detail-no-image">
                            <FileText className="size-10 opacity-45" />
                            <div className="text-sm font-medium">纯文本提示词模板</div>
                            <p className="m-0 text-xs opacity-75">
                                该自定义模板未绑定参考封面，可直接点击「去创作」或「复制提示词」使用。
                            </p>
                        </div>
                    )}

                    {(resolutionText || item.sourceLabel) ? (
                        <div className="pt-detail-preview-bottom-meta">
                            {resolutionText ? (
                                <span className="pt-detail-meta-pill">{resolutionText}</span>
                            ) : null}
                            {item.sourceLabel ? (
                                isSafeExternalHttpsUrl(item.sourceUrl) ? (
                                    <a
                                        href={item.sourceUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="pt-detail-meta-pill pt-detail-meta-pill-link"
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        <span>致谢 {item.sourceLabel}</span>
                                        <ExternalLink className="size-3" />
                                    </a>
                                ) : (
                                    <span className="pt-detail-meta-pill">致谢 {item.sourceLabel}</span>
                                )
                            ) : null}
                        </div>
                    ) : null}
                </div>

                {/* 右侧信息与吸底三按钮栏 */}
                <div className="pt-detail-sidebar">
                    <div className="pt-detail-sidebar-header">
                        <div className="pt-detail-header-row">
                            <h2 className="pt-detail-title">{item.title}</h2>
                            {item.source === "custom" ? (
                                <div className="pt-detail-custom-actions">
                                    {onEditCustom ? (
                                        <button
                                            type="button"
                                            className="pt-detail-mini-btn"
                                            aria-label="编辑模板"
                                            title="编辑模板"
                                            onClick={() => onEditCustom(item)}
                                        >
                                            <Pencil className="size-3.5" />
                                        </button>
                                    ) : null}
                                    {onDeleteCustom ? (
                                        <Popconfirm
                                            title="删除该自定义模板？"
                                            description="删除后无法恢复，不影响已创建的画布。"
                                            okText="删除"
                                            cancelText="取消"
                                            okButtonProps={{ danger: true }}
                                            onConfirm={() => onDeleteCustom(item)}
                                        >
                                            <button
                                                type="button"
                                                className="pt-detail-mini-btn pt-detail-mini-btn-danger"
                                                aria-label="删除模板"
                                                title="删除模板"
                                            >
                                                <Trash2 className="size-3.5" />
                                            </button>
                                        </Popconfirm>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>

                        <div className="pt-detail-tags">
                            <span className="pt-detail-tag">
                                {getPromptTemplateCategoryLabel(item.category)}
                            </span>
                            {item.source === "custom" ? (
                                <span className="pt-detail-tag">我的模板</span>
                            ) : item.caseNumber ? (
                                <span className="pt-detail-tag">#{item.caseNumber}</span>
                            ) : null}
                            {item.aspectRatio ? (
                                <span className="pt-detail-tag">{item.aspectRatio}</span>
                            ) : null}
                            {item.tags.slice(0, 5).map((tag) => (
                                <span key={tag} className="pt-detail-tag">
                                    {tag}
                                </span>
                            ))}
                        </div>
                    </div>

                    <div ref={scrollRef} className="pt-detail-scroll">
                        <div className="pt-detail-quick-row">
                            {onToggleFavorite ? (
                                <button
                                    type="button"
                                    className={`pt-detail-quick-btn${item.favorited ? " is-favorited" : ""}`}
                                    onClick={() => onToggleFavorite(item)}
                                >
                                    <Heart
                                        className="size-3.5"
                                        fill={item.favorited ? "currentColor" : "none"}
                                    />
                                    <span>{item.favorited ? "已收藏" : "收藏"}</span>
                                </button>
                            ) : null}
                            <button
                                type="button"
                                className={`pt-detail-quick-btn${copied ? " is-copied" : ""}`}
                                onClick={handleCopyPrompt}
                            >
                                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                <span>{copied ? "已复制" : "复制提示词"}</span>
                            </button>
                        </div>

                        <div>
                            <h3 className="pt-detail-section-label">提示词</h3>
                            <div className="pt-detail-prompt-card">
                                <p
                                    className={`pt-detail-prompt-text${isLongPrompt && !promptExpanded ? " is-clamped" : ""}`}
                                >
                                    {item.prompt}
                                </p>
                                {isLongPrompt ? (
                                    <button
                                        type="button"
                                        className="pt-detail-prompt-toggle"
                                        onClick={() => setPromptExpanded((prev) => !prev)}
                                    >
                                        {promptExpanded ? (
                                            <>
                                                <ChevronUp className="size-3.5" />
                                                <span>收起</span>
                                            </>
                                        ) : (
                                            <>
                                                <ChevronDown className="size-3.5" />
                                                <span>展开全部</span>
                                            </>
                                        )}
                                    </button>
                                ) : null}
                            </div>
                        </div>

                        {relatedItems.length > 0 ? (
                            <div>
                                <h3 className="pt-detail-section-label">更多相关模板</h3>
                                <div className="pt-detail-related-grid">
                                    {relatedItems.map((rel) => {
                                        const relThumb = resolvePromptTemplateThumbUrl(rel, packVersion);
                                        return (
                                            <button
                                                key={rel.id}
                                                type="button"
                                                className="pt-detail-related-card"
                                                onClick={() => onSelectItem(rel)}
                                            >
                                                {relThumb ? (
                                                    <img
                                                        src={relThumb}
                                                        alt={rel.title}
                                                        loading="lazy"
                                                        decoding="async"
                                                        className="pt-detail-related-img"
                                                    />
                                                ) : (
                                                    <div className="flex h-full w-full items-center justify-center p-2 text-xs opacity-60">
                                                        {rel.title}
                                                    </div>
                                                )}
                                                <span className="pt-detail-related-caption">{rel.title}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        ) : null}
                    </div>

                    {/* 底部吸底三按钮行动区 */}
                    <div className="pt-detail-footer">
                        {mode === "in-canvas" ? (
                            <div className="pt-detail-split-primary">
                                <button
                                    type="button"
                                    className="pt-detail-primary-main"
                                    disabled={busyAction !== null}
                                    onClick={primaryAction}
                                >
                                    <Sparkles className="size-4" />
                                    <span>插入到当前画布</span>
                                </button>
                            </div>
                        ) : (
                            <div className="pt-detail-split-primary">
                                <button
                                    type="button"
                                    className="pt-detail-primary-main"
                                    disabled={busyAction !== null}
                                    onClick={primaryAction}
                                >
                                    <Sparkles className="size-4" />
                                    <span>{busyAction === "create" ? "正在打开画布..." : "去创作"}</span>
                                </button>
                                <Dropdown
                                    trigger={["click"]}
                                    placement="topRight"
                                    menu={{ items: projectMenuItems }}
                                >
                                    <button
                                        type="button"
                                        className="pt-detail-primary-caret"
                                        aria-label="选择目标项目"
                                        title="新建项目或添加到最近项目"
                                        disabled={busyAction !== null}
                                    >
                                        <ChevronDown className="size-4" />
                                    </button>
                                </Dropdown>
                            </div>
                        )}

                        <div className="pt-detail-secondary-row">
                            <button
                                type="button"
                                className="pt-detail-secondary-btn"
                                disabled={!hasImage || busyAction !== null}
                                title={hasImage ? "导入高清原图并生成参考连线" : "纯文本模板暂无参考图"}
                                onClick={referenceAction}
                            >
                                <ImagePlus className="size-3.5" />
                                <span>{busyAction === "reference" ? "准备参考图..." : "用作参考图"}</span>
                            </button>
                            <button
                                type="button"
                                className="pt-detail-secondary-btn"
                                onClick={handleCopyPrompt}
                            >
                                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                <span>{copied ? "已复制" : "复制提示词"}</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === "undefined") return modalNode;
    return createPortal(modalNode, document.body);
}
