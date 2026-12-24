import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUp, LoaderCircle, X } from "lucide-react";

import { CANVAS_VIEWPORT_PREVIEW_EVENT } from "@/lib/canvas/canvas-live-viewport";
import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";

export type CanvasImageCropRect = { x: number; y: number; width: number; height: number };
type ResizeHandle = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";

const handles: ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const minSize = 0.06;
const defaultCrop: CanvasImageCropRect = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
const CROP_BAR_GAP_PX = 12;
const CROP_STAGE_PAD_PX = 12;
const CROP_BOTTOM_DOCK_RESERVE_PX = 88;

export function computeCropBarViewportShift({
    stageRect,
    rootRect,
    barWidth,
    barHeight,
    gapPx = CROP_BAR_GAP_PX,
    padPx = CROP_STAGE_PAD_PX,
    bottomDockReservePx = CROP_BOTTOM_DOCK_RESERVE_PX,
}: {
    stageRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    rootRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    barWidth: number;
    barHeight: number;
    gapPx?: number;
    padPx?: number;
    bottomDockReservePx?: number;
}) {
    let shiftX = 0;
    const availWidth = Math.max(0, stageRect.width - padPx * 2);
    const effectiveWidth = Math.min(barWidth, availWidth);
    if (effectiveWidth > 0) {
        const naturalCenterX = rootRect.left + rootRect.width / 2;
        const minCenter = stageRect.left + padPx + effectiveWidth / 2;
        const maxCenter = stageRect.right - padPx - effectiveWidth / 2;
        if (minCenter > maxCenter) {
            shiftX = Math.round((stageRect.left + stageRect.right) / 2 - naturalCenterX);
        } else {
            const clampedCenter = Math.max(minCenter, Math.min(maxCenter, naturalCenterX));
            shiftX = Math.round(clampedCenter - naturalCenterX);
        }
    }

    let shiftY = 0;
    if (barHeight > 0) {
        const naturalTop = rootRect.bottom + gapPx;
        const maxTop = Math.max(stageRect.top + padPx, stageRect.bottom - bottomDockReservePx - barHeight);
        if (naturalTop > maxTop) {
            shiftY = Math.round(maxTop - naturalTop);
        }
    }

    return { shiftX, shiftY };
}

type CanvasImageCropEditorProps = {
    imageUrl: string;
    imageDimensions: { width: number; height: number };
    scale?: number;
    onCancel: () => void;
    onConfirm: (crop: CanvasImageCropRect) => void | Promise<void>;
};

export function CanvasImageCropEditor({ imageUrl, imageDimensions, scale, onCancel, onConfirm }: CanvasImageCropEditorProps) {
    const theme = canvasThemes[useActiveTheme()];
    const frameRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    const [crop, setCrop] = useState<CanvasImageCropRect>(defaultCrop);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [barShiftPx, setBarShiftPx] = useState({ x: 0, y: 0 });

    useEffect(() => setCrop(defaultCrop), [imageDimensions.height, imageDimensions.width, imageUrl]);
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onCancel();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onCancel]);

    useLayoutEffect(() => {
        const updateClamp = () => {
            const root = frameRef.current;
            const bar = barRef.current;
            if (!root || !bar) return;
            const stage = root.closest<HTMLElement>("[data-canvas-editor]");
            const stageRect = stage
                ? stage.getBoundingClientRect()
                : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
            const rootRect = root.getBoundingClientRect();
            const barRect = bar.getBoundingClientRect();
            const barWidth = bar.offsetWidth || barRect.width;
            const barHeight = bar.offsetHeight || barRect.height;
            const { shiftX, shiftY } = computeCropBarViewportShift({
                stageRect,
                rootRect,
                barWidth,
                barHeight,
            });
            setBarShiftPx((prev) => (prev.x === shiftX && prev.y === shiftY ? prev : { x: shiftX, y: shiftY }));
        };
        updateClamp();
        const raf = window.requestAnimationFrame(updateClamp);
        const stage = frameRef.current?.closest<HTMLElement>("[data-canvas-editor]");
        const viewportEl = frameRef.current?.closest<HTMLElement>("[data-canvas-viewport]");
        const ro = typeof ResizeObserver === "function" ? new ResizeObserver(updateClamp) : null;
        if (ro) {
            if (stage) ro.observe(stage);
            if (frameRef.current) ro.observe(frameRef.current);
            if (barRef.current) ro.observe(barRef.current);
        }
        viewportEl?.addEventListener(CANVAS_VIEWPORT_PREVIEW_EVENT, updateClamp);
        window.addEventListener("resize", updateClamp);
        return () => {
            window.cancelAnimationFrame(raf);
            ro?.disconnect();
            viewportEl?.removeEventListener(CANVAS_VIEWPORT_PREVIEW_EVENT, updateClamp);
            window.removeEventListener("resize", updateClamp);
        };
    }, [scale, imageDimensions.width, imageDimensions.height]);

    const beginDrag = (event: ReactPointerEvent, handle?: ResizeHandle) => {
        const frame = frameRef.current?.getBoundingClientRect();
        if (!frame?.width || !frame.height) return;
        event.preventDefault();
        event.stopPropagation();
        const startPointer = { x: event.clientX, y: event.clientY };
        const startCrop = crop;
        const onMove = (moveEvent: PointerEvent) => {
            const dx = (moveEvent.clientX - startPointer.x) / frame.width;
            const dy = (moveEvent.clientY - startPointer.y) / frame.height;
            setCrop(handle ? resizeImageCrop(startCrop, dx, dy, handle) : moveImageCrop(startCrop, dx, dy));
        };
        const onUp = () => {
            document.removeEventListener("pointermove", onMove);
            document.removeEventListener("pointerup", onUp);
        };
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
    };

    const sizeLabel = `${Math.max(1, Math.round(crop.width * imageDimensions.width))} × ${Math.max(1, Math.round(crop.height * imageDimensions.height))}`;
    const liveInv = scale !== undefined ? `var(--canvas-live-inverse-scale, ${1 / Math.max(scale, 0.01)})` : "var(--canvas-live-inverse-scale, 1)";
    const screenScale = `scale(${liveInv})`;
    const barTransform =
        barShiftPx.x || barShiftPx.y
            ? `translate(calc(-50% + ${barShiftPx.x}px * ${liveInv}), calc(${barShiftPx.y}px * ${liveInv})) ${screenScale}`
            : `translateX(-50%) ${screenScale}`;
    const confirmCrop = async () => {
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            await onConfirm(crop);
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div
            ref={frameRef}
            data-canvas-keyboard-scope data-image-crop-inline="true"
            aria-label="图片裁切选区"
            className="absolute inset-0 z-[calc(var(--node-z-overlay)+2)] overflow-visible rounded-[inherit] select-none"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="absolute inset-0 overflow-hidden rounded-[inherit] bg-black/10">
                <div className="pointer-events-none absolute inset-0 bg-black/16" />
                <div
                    className="absolute cursor-move border border-white shadow-[0_0_0_9999px_rgba(0,0,0,.58)]"
                    style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}
                    onPointerDown={(event) => beginDrag(event)}
                >
                    <span data-canvas-live-scale data-canvas-no-zoom className="pointer-events-none absolute left-1.5 top-1.5 whitespace-nowrap rounded-md bg-black/72 px-1.5 py-0.5 text-xs font-medium tabular-nums text-white shadow-sm" style={{ transform: screenScale, transformOrigin: "left top" }}>{sizeLabel}</span>
                    <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-50" aria-hidden>
                        <i className="border-b border-r border-white/60" />
                        <i className="border-b border-r border-white/60" />
                        <i className="border-b border-white/60" />
                        <i className="border-b border-r border-white/60" />
                        <i className="border-b border-r border-white/60" />
                        <i className="border-b border-white/60" />
                        <i className="border-r border-white/60" />
                        <i className="border-r border-white/60" />
                        <i />
                    </div>
                    {handles.map((handle) => (
                        <button key={handle} type="button" aria-label={`resize-${handle}`} data-canvas-live-scale data-canvas-no-zoom className="absolute z-10 grid size-5 place-items-center rounded-full" style={{ ...handlePosition(handle), transform: `translate(-50%, -50%) ${screenScale}`, transformOrigin: "center" }} onPointerDown={(event) => beginDrag(event, handle)}>
                            <span className="pointer-events-none size-3 rounded-full border-2 border-white bg-neutral-900 shadow-sm" />
                        </button>
                    ))}
                </div>
            </div>
            <div ref={barRef} data-canvas-live-scale data-canvas-no-zoom className="absolute left-1/2 z-20 flex h-11 w-max items-center gap-1.5 whitespace-nowrap rounded-2xl border p-1.5 shadow-xl backdrop-blur-xl" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, top: `calc(100% + ${CROP_BAR_GAP_PX}px * ${liveInv})`, transform: barTransform, transformOrigin: "center top" }}>
                <button type="button" aria-label="取消裁切" title="取消裁切" onClick={onCancel} className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-xl transition hover:opacity-85" style={{ color: theme.toolbar.item }}>
                    <X className="size-4" />
                </button>
                <span className="h-4 w-px shrink-0" style={{ background: theme.toolbar.border }} aria-hidden="true" />
                <span className="shrink-0 whitespace-nowrap px-2.5 text-xs font-medium tabular-nums" style={{ color: theme.node.text }}>{sizeLabel}</span>
                <button
                    type="button"
                    aria-label={isSubmitting ? "正在裁切" : "确认裁切"}
                    title={isSubmitting ? "正在裁切" : "确认裁切"}
                    disabled={isSubmitting}
                    onClick={() => void confirmCrop()}
                    className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-xl transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:opacity-80"
                    style={{ background: theme.accent.primary, color: theme.accent.onPrimary, outlineColor: theme.accent.primary }}
                >
                    {isSubmitting ? <LoaderCircle className="size-4 animate-spin" strokeWidth={2.25} /> : <ArrowUp className="size-4" strokeWidth={2.25} />}
                </button>
            </div>
        </div>
    );
}

export function moveImageCrop(crop: CanvasImageCropRect, dx: number, dy: number): CanvasImageCropRect {
    return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
}

export function resizeImageCrop(crop: CanvasImageCropRect, dx: number, dy: number, handle: ResizeHandle): CanvasImageCropRect {
    let next = { ...crop };
    if (handle.includes("e")) next.width = crop.width + dx;
    if (handle.includes("s")) next.height = crop.height + dy;
    if (handle.includes("w")) {
        next.x = crop.x + dx;
        next.width = crop.width - dx;
    }
    if (handle.includes("n")) {
        next.y = crop.y + dy;
        next.height = crop.height - dy;
    }
    next.width = clamp(next.width, minSize, 1);
    next.height = clamp(next.height, minSize, 1);
    next.x = clamp(next.x, 0, 1 - next.width);
    next.y = clamp(next.y, 0, 1 - next.height);
    return next;
}

function handlePosition(handle: ResizeHandle) {
    return { left: handle.includes("w") ? "0%" : handle.includes("e") ? "100%" : "50%", top: handle.includes("n") ? "0%" : handle.includes("s") ? "100%" : "50%", cursor: `${handle}-resize` };
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}
