import { useEffect, useMemo, useRef, useState } from "react";

import { getPromptTemplateAspectValue } from "@/lib/prompt-templates/catalog-filter";
import type { PromptTemplateItem } from "@/services/api/prompt-templates";
import { PromptTemplateCard } from "./prompt-template-card";
import "./prompt-templates.css";

export type PromptTemplateMasonryProps = {
    items: readonly PromptTemplateItem[];
    packVersion?: string;
    gap?: number;
    minColumnWidth?: number;
    maxColumns?: number;
    overscanPx?: number;
    compact?: boolean;
    primaryActionLabel?: string;
    onOpenDetail: (item: PromptTemplateItem) => void;
    onPrimaryAction: (item: PromptTemplateItem) => void;
    onToggleFavorite?: (item: PromptTemplateItem) => void;
};

type MasonryPlacement = {
    item: PromptTemplateItem;
    left: number;
    top: number;
    width: number;
    height: number;
};

function findScrollContainer(element: HTMLElement | null): HTMLElement | Window {
    let cursor = element?.parentElement ?? null;
    while (cursor) {
        const style = window.getComputedStyle(cursor);
        const overflowY = style.overflowY;
        if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
            return cursor;
        }
        cursor = cursor.parentElement;
    }
    return window;
}

export function PromptTemplateMasonry({
    items,
    packVersion,
    gap = 14,
    minColumnWidth = 232,
    maxColumns = 6,
    overscanPx = 900,
    compact = false,
    primaryActionLabel = "去创作",
    onOpenDetail,
    onPrimaryAction,
    onToggleFavorite,
}: PromptTemplateMasonryProps) {
    const stageRef = useRef<HTMLDivElement>(null);
    const [stageWidth, setStageWidth] = useState(1120);
    const [viewportWindow, setViewportWindow] = useState({ top: 0, bottom: 2400 });

    useEffect(() => {
        const el = stageRef.current;
        if (!el) return;

        const updateWidth = () => {
            const next = el.clientWidth;
            if (next > 0) setStageWidth(next);
        };
        updateWidth();

        if (typeof ResizeObserver === "undefined") {
            window.addEventListener("resize", updateWidth);
            return () => window.removeEventListener("resize", updateWidth);
        }

        const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect.width;
            if (width && width > 0) {
                setStageWidth(width);
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const el = stageRef.current;
        if (!el) return;
        const scroller = findScrollContainer(el);
        let rafId: number | null = null;

        const measureWindow = () => {
            rafId = null;
            const stageRect = el.getBoundingClientRect();
            const viewportRect =
                scroller === window
                    ? { top: 0, bottom: window.innerHeight }
                    : (scroller as HTMLElement).getBoundingClientRect();

            const relTop = Math.max(0, viewportRect.top - stageRect.top - overscanPx);
            const relBottom = Math.max(0, viewportRect.bottom - stageRect.top + overscanPx);
            setViewportWindow((prev) => {
                if (Math.abs(prev.top - relTop) < 80 && Math.abs(prev.bottom - relBottom) < 80) {
                    return prev;
                }
                return { top: relTop, bottom: relBottom };
            });
        };

        const scheduleMeasure = () => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(measureWindow);
        };

        measureWindow();
        scroller.addEventListener("scroll", scheduleMeasure, { passive: true });
        window.addEventListener("resize", scheduleMeasure, { passive: true });
        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            scroller.removeEventListener("scroll", scheduleMeasure);
            window.removeEventListener("resize", scheduleMeasure);
        };
    }, [overscanPx, items.length, stageWidth]);

    const layout = useMemo(() => {
        const safeWidth = Math.max(240, stageWidth);
        const columns = Math.max(
            2,
            Math.min(maxColumns, Math.floor((safeWidth + gap) / (minColumnWidth + gap))),
        );
        const colWidth = (safeWidth - gap * (columns - 1)) / columns;
        const colHeights = new Array<number>(columns).fill(0);
        const placements: MasonryPlacement[] = [];

        for (const item of items) {
            let shortestCol = 0;
            for (let i = 1; i < columns; i += 1) {
                if (colHeights[i] < colHeights[shortestCol]) {
                    shortestCol = i;
                }
            }

            const hasMedia = Boolean(item.thumbUrl || item.thumbFile || item.coverResourceId);
            const rawAspect = hasMedia ? getPromptTemplateAspectValue(item) : 0.92;
            const clampedAspect = Math.max(0.45, Math.min(2.1, rawAspect));
            const height = hasMedia
                ? Math.max(120, Math.round(colWidth / clampedAspect))
                : Math.max(188, Math.min(248, Math.round(colWidth * 1.05)));

            const left = Math.round(shortestCol * (colWidth + gap));
            const top = Math.round(colHeights[shortestCol]);
            placements.push({
                item,
                left,
                top,
                width: Math.round(colWidth),
                height,
            });
            colHeights[shortestCol] = top + height + gap;
        }

        const totalHeight = Math.max(0, ...colHeights) - (items.length > 0 ? gap : 0);
        return { placements, totalHeight: Math.max(0, totalHeight) };
    }, [gap, items, maxColumns, minColumnWidth, stageWidth]);

    const visiblePlacements = useMemo(() => {
        if (layout.placements.length <= 48) {
            return layout.placements;
        }
        return layout.placements.filter(
            (slot) => slot.top + slot.height >= viewportWindow.top && slot.top <= viewportWindow.bottom,
        );
    }, [layout.placements, viewportWindow.bottom, viewportWindow.top]);

    return (
        <div
            ref={stageRef}
            className="pt-masonry-stage"
            style={{ height: layout.totalHeight }}
            data-testid="prompt-template-masonry"
        >
            {visiblePlacements.map((slot) => (
                <div
                    key={slot.item.id}
                    className="pt-masonry-slot"
                    style={{
                        width: slot.width,
                        height: slot.height,
                        transform: `translate3d(${slot.left}px, ${slot.top}px, 0)`,
                    }}
                >
                    <PromptTemplateCard
                        item={slot.item}
                        packVersion={packVersion}
                        compact={compact}
                        primaryActionLabel={primaryActionLabel}
                        onOpenDetail={onOpenDetail}
                        onPrimaryAction={onPrimaryAction}
                        onToggleFavorite={onToggleFavorite}
                    />
                </div>
            ))}
        </div>
    );
}
