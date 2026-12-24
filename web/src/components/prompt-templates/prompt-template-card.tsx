import copy from "copy-to-clipboard";
import { Check, Copy, Heart, Sparkles } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { getPromptTemplateCategoryLabel } from "@/lib/prompt-templates/catalog-filter";
import { writePromptTemplateDragData } from "@/lib/prompt-templates/dnd";
import {
    resolvePromptTemplateThumbUrl,
    type PromptTemplateItem,
} from "@/services/api/prompt-templates";
import "./prompt-templates.css";

export type PromptTemplateCardProps = {
    item: PromptTemplateItem;
    packVersion?: string;
    primaryActionLabel?: string;
    compact?: boolean;
    onOpenDetail: (item: PromptTemplateItem) => void;
    onPrimaryAction: (item: PromptTemplateItem) => void;
    onToggleFavorite?: (item: PromptTemplateItem) => void;
};

export const PromptTemplateCard = memo(function PromptTemplateCard({
    item,
    packVersion,
    primaryActionLabel = "去创作",
    compact = false,
    onOpenDetail,
    onPrimaryAction,
    onToggleFavorite,
}: PromptTemplateCardProps) {
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<number | null>(null);
    const thumbUrl = resolvePromptTemplateThumbUrl(item, packVersion);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    const handleCopy = (event: React.MouseEvent) => {
        event.stopPropagation();
        copy(item.prompt);
        setCopied(true);
        if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
            setCopied(false);
            copyTimerRef.current = null;
        }, 1800);
    };

    const handleFavorite = (event: React.MouseEvent) => {
        event.stopPropagation();
        onToggleFavorite?.(item);
    };

    const handlePrimary = (event: React.MouseEvent) => {
        event.stopPropagation();
        onPrimaryAction(item);
    };

    return (
        <article
            className="pt-card"
            role="button"
            tabIndex={0}
            draggable
            aria-label={item.title}
            data-template-id={item.id}
            onClick={() => onOpenDetail(item)}
            onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpenDetail(item);
                }
            }}
            onDragStart={(event) => {
                writePromptTemplateDragData(event.dataTransfer, item);
            }}
        >
            {thumbUrl ? (
                <img
                    src={thumbUrl}
                    alt={item.title}
                    width={item.thumbWidth || undefined}
                    height={item.thumbHeight || undefined}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="pt-card-media"
                />
            ) : (
                <div className="pt-card-text-fallback">
                    <div>
                        <div className="pt-card-text-fallback-badges">
                            {item.source === "custom" ? (
                                <span className="pt-card-text-fallback-badge is-custom">我的模板</span>
                            ) : null}
                            <span className="pt-card-text-fallback-badge">
                                {getPromptTemplateCategoryLabel(item.category)}
                            </span>
                        </div>
                        <h3 className="pt-card-text-fallback-title">{item.title}</h3>
                        <p className="pt-card-text-fallback-prompt">{item.prompt}</p>
                    </div>
                </div>
            )}

            {thumbUrl && item.source === "custom" ? (
                <span className="pt-card-corner-badge">我的模板</span>
            ) : null}

            {item.favorited ? (
                <span className="pt-card-fav-indicator" aria-label="已收藏">
                    <Heart className="size-3.5" fill="currentColor" />
                </span>
            ) : null}

            <div className="pt-card-overlay">
                <p className="pt-card-overlay-title" title={item.title}>
                    {item.title}
                </p>
                <div className="pt-card-overlay-actions">
                    <button
                        type="button"
                        className="pt-card-cta-pill"
                        onClick={handlePrimary}
                    >
                        <Sparkles className="size-3" />
                        <span>{primaryActionLabel}</span>
                    </button>

                    <div className="pt-card-quick-group">
                        {!compact ? (
                            <button
                                type="button"
                                className={`pt-card-icon-btn${copied ? " is-copied" : ""}`}
                                aria-label="复制提示词"
                                title={copied ? "已复制" : "复制提示词"}
                                onClick={handleCopy}
                            >
                                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            </button>
                        ) : null}
                        {onToggleFavorite ? (
                            <button
                                type="button"
                                className={`pt-card-icon-btn${item.favorited ? " is-favorited" : ""}`}
                                aria-label={item.favorited ? "取消收藏" : "收藏模板"}
                                title={item.favorited ? "取消收藏" : "收藏"}
                                onClick={handleFavorite}
                            >
                                <Heart
                                    className="size-3.5"
                                    fill={item.favorited ? "currentColor" : "none"}
                                />
                            </button>
                        ) : null}
                    </div>
                </div>
            </div>
        </article>
    );
});
