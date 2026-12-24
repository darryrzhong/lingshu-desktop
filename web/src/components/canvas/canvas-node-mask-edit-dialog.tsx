import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Brush, ChevronDown, Eraser, LoaderCircle, RotateCcw, Settings2, WandSparkles, X } from "lucide-react";

import { ImageSettingsPanel, type LingshuImageSettingKey } from "@/components/image-settings-panel";
import { Tooltip } from "@/components/ui/base/tooltip";
import { CANVAS_VIEWPORT_PREVIEW_EVENT } from "@/lib/canvas/canvas-live-viewport";
import {
    estimateDataUrlByteLength,
    LINGSHU_MARKUP_MAX_BYTES,
    sanitizeLingshuMarkupConfig,
    validateLingshuMarkupDimensions,
    validateLingshuMarkupPrompt,
    type LingshuMarkupValidationErrorCode,
} from "@/lib/canvas/lingshu-markup-edit";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import {
    findLingshuModelOption,
    LINGSHU_AUTO_MODEL_OPTION,
    stripChannelModelPrefix,
    type LingshuModelOption,
} from "@/lib/lingshu-image-settings";
import { listLingshuModels, toLingshuModelOptions } from "@/services/api/lingshu";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";

export type CanvasImageMaskEditPayload = {
    prompt: string;
    maskDataUrl: string;
    width: number;
    height: number;
    generationConfig?: Partial<
        Pick<
            AiConfig,
            | "model"
            | "imageModel"
            | "size"
            | "quality"
            | "count"
            | "transparentBackground"
            | "outputFormat"
            | "imageControls"
            | "lingshuApiMode"
            | "lingshuAspectRatio"
            | "lingshuResolution"
            | "lingshuPromptMode"
            | "lingshuComplexity"
            | "lingshuMainModel"
            | "lingshuModeration"
        >
    >;
};

export type BuildLingshuMarkupMaskResult =
    | {
          ok: true;
          dataUrl: string;
          width: number;
          height: number;
          paintedPixels: number;
          transparentPixels: number;
          estimatedBytes: number;
      }
    | {
          ok: false;
          code: LingshuMarkupValidationErrorCode;
          message: string;
      };

export type BuildLingshuMarkupPixelsResult =
    | {
          ok: true;
          rgba: Uint8ClampedArray;
          paintedPixels: number;
          transparentPixels: number;
      }
    | {
          ok: false;
          code: "invalid_pixel_data" | "empty_markup" | "missing_transparency";
          message: string;
      };

type DrawMode = "paint" | "erase";
const defaultBrushSize = 100;

const PAINT_BRUSH_CURSOR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z" fill="#171717" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7" fill="#ef4444" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ERASER_CURSOR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21" fill="#ffffff" stroke="#171717" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="m5.082 11.09 8.828 8.828" stroke="#171717" stroke-width="2" stroke-linecap="round"/><path d="M12.5 3.6 20.4 11.5 15.5 16.4 7.6 8.5Z" fill="#171717"/></svg>`;

function toSvgCursorUrl(svg: string, hotspotX: number, hotspotY: number, fallback: string): string {
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotspotX} ${hotspotY}, ${fallback}`;
}

export function resolveMaskEditCursor(mode: DrawMode): string {
    return mode === "erase"
        ? toSvgCursorUrl(ERASER_CURSOR_SVG, 6, 20, "cell")
        : toSvgCursorUrl(PAINT_BRUSH_CURSOR_SVG, 3, 21, "crosshair");
}
// 预览与导出统一使用高辨识度半透明红色色块，符合灵枢 markup「透明底 + 可见标记」契约。
const MARKUP_PAINT_R = 239;
const MARKUP_PAINT_G = 68;
const MARKUP_PAINT_B = 68;
const MARKUP_PAINT_ALPHA = 140; // ~0.55
const maskPreviewFillColor = "rgba(239, 68, 68, 0.44)";
const maskBorderColor = "rgba(255, 255, 255, 0.85)";

/**
 * 将用户画笔选区像素转换为灵枢 markup 契约所需的「透明底 + 半透明红色涂抹块」RGBA 数据：
 * - 未涂抹区域（sourceAlpha === 0）保持全透明 (0, 0, 0, 0)
 * - 涂抹区域（sourceAlpha > 0）绘制为半透明高辨识度红色 (239, 68, 68, ~140)
 * - 校验至少存在 1 个涂抹像素与 1 个未涂抹透明像素（防止全图涂满触发后端契约拒绝）
 */
export function buildLingshuMarkupMaskPixels(
    sourceRgba: Uint8ClampedArray | Uint8Array,
    width: number,
    height: number,
): BuildLingshuMarkupPixelsResult {
    const totalPixels = width * height;
    const expectedLen = totalPixels * 4;
    if (!sourceRgba || totalPixels <= 0 || sourceRgba.length < expectedLen) {
        return {
            ok: false,
            code: "invalid_pixel_data",
            message: "局部重绘选区像素数据无效，请重试",
        };
    }

    const out = new Uint8ClampedArray(expectedLen);
    let paintedPixels = 0;
    let transparentPixels = 0;

    for (let offset = 0; offset < expectedLen; offset += 4) {
        const srcAlpha = sourceRgba[offset + 3] ?? 0;
        if (srcAlpha > 0) {
            paintedPixels += 1;
            out[offset] = MARKUP_PAINT_R;
            out[offset + 1] = MARKUP_PAINT_G;
            out[offset + 2] = MARKUP_PAINT_B;
            out[offset + 3] = Math.max(1, Math.round((srcAlpha / 255) * MARKUP_PAINT_ALPHA));
        } else {
            transparentPixels += 1;
            // out initialized to 0 (fully transparent)
        }
    }

    if (paintedPixels === 0) {
        return {
            ok: false,
            code: "empty_markup",
            message: "请先涂抹需要局部修改的区域",
        };
    }
    if (transparentPixels === 0) {
        return {
            ok: false,
            code: "missing_transparency",
            message: "请保留未修改区域，不要涂满整张图",
        };
    }

    return {
        ok: true,
        rgba: out,
        paintedPixels,
        transparentPixels,
    };
}

/**
 * 导出透明底 + 涂抹色块 PNG Data URL（严格遵循灵枢 Images markup 契约）。
 */
export function buildLingshuMarkupMask(
    selectionCanvas: HTMLCanvasElement,
    expectedSize?: { width: number; height: number },
): BuildLingshuMarkupMaskResult {
    const targetWidth = expectedSize?.width ?? selectionCanvas.width;
    const targetHeight = expectedSize?.height ?? selectionCanvas.height;
    const dimCheck = validateLingshuMarkupDimensions(
        selectionCanvas.width,
        selectionCanvas.height,
        targetWidth,
        targetHeight,
    );
    if (!dimCheck.ok) {
        return dimCheck;
    }

    const sourceCtx = selectionCanvas.getContext("2d");
    if (!sourceCtx) {
        return {
            ok: false,
            code: "invalid_pixel_data",
            message: "无法读取局部重绘画布上下文，请重试",
        };
    }

    const selectionData = sourceCtx.getImageData(0, 0, dimCheck.width, dimCheck.height);
    const pixelResult = buildLingshuMarkupMaskPixels(selectionData.data, dimCheck.width, dimCheck.height);
    if (!pixelResult.ok) {
        return pixelResult;
    }

    const outCanvas = document.createElement("canvas");
    outCanvas.width = dimCheck.width;
    outCanvas.height = dimCheck.height;
    const outCtx = outCanvas.getContext("2d");
    if (!outCtx) {
        return {
            ok: false,
            code: "invalid_pixel_data",
            message: "无法创建透明涂抹导出画布，请重试",
        };
    }
    const imageData = outCtx.createImageData(dimCheck.width, dimCheck.height);
    imageData.data.set(pixelResult.rgba);
    outCtx.putImageData(imageData, 0, 0);

    const dataUrl = outCanvas.toDataURL("image/png");
    if (!dataUrl || !dataUrl.startsWith("data:image/png")) {
        return {
            ok: false,
            code: "invalid_png_data_url",
            message: "涂抹蒙版导出失败：仅支持 PNG 格式",
        };
    }
    const estimatedBytes = estimateDataUrlByteLength(dataUrl);
    if (estimatedBytes <= 0) {
        return {
            ok: false,
            code: "invalid_png_data_url",
            message: "涂抹蒙版导出数据为空，请重试",
        };
    }
    if (estimatedBytes > LINGSHU_MARKUP_MAX_BYTES) {
        return {
            ok: false,
            code: "file_size_exceeded",
            message: "涂抹蒙版 PNG 体积超过 50 MB 上限，请简化涂抹后重试",
        };
    }

    return {
        ok: true,
        dataUrl,
        width: dimCheck.width,
        height: dimCheck.height,
        paintedPixels: pixelResult.paintedPixels,
        transparentPixels: pixelResult.transparentPixels,
        estimatedBytes,
    };
}

export function resolveInitialLingshuMaskEditConfig(
    baseConfig: AiConfig,
    rememberedModel: string | undefined,
    imageDimensions: { width: number; height: number },
): AiConfig {
    const cleanRemembered = stripChannelModelPrefix(rememberedModel);
    const preferredModel =
        cleanRemembered && cleanRemembered.toLowerCase() !== "gpt-image-2"
            ? cleanRemembered
            : baseConfig.model || baseConfig.imageModel;
    return sanitizeLingshuMarkupConfig(
        {
            ...baseConfig,
            model: preferredModel || "auto",
            imageModel: preferredModel || "auto",
            lingshuApiMode: "images",
            count: "1",
        },
        {
            naturalWidth: imageDimensions.width,
            naturalHeight: imageDimensions.height,
        },
    );
}

export function isLingshuModelUnsupportedForMarkup(
    modelId: string,
    availableModels: readonly LingshuModelOption[],
): boolean {
    const clean = stripChannelModelPrefix(modelId).toLowerCase();
    if (!clean || clean === "auto") return false;
    if (clean === "gpt-image-2") return true;
    const option = findLingshuModelOption(clean, availableModels);
    if (!option || option.isAuto) return false;
    return option.markup === false;
}

export function CanvasImageMaskEditor({
    imageDimensions,
    scale,
    config,
    onCancel,
    onConfirm,
}: {
    imageDimensions: { width: number; height: number };
    scale: number;
    config: AiConfig;
    onCancel: () => void;
    onConfirm: (payload: CanvasImageMaskEditPayload) => void | Promise<unknown>;
}) {
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const previewCanvasRef = useRef<HTMLCanvasElement>(null);
    const brushPreviewRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const topBarRef = useRef<HTMLDivElement>(null);
    const promptBarRef = useRef<HTMLDivElement>(null);
    const [topShiftPx, setTopShiftPx] = useState(0);
    const [promptShiftPx, setPromptShiftPx] = useState(0);
    const [stageMaxBarWidth, setStageMaxBarWidth] = useState<number | null>(null);
    const drawingRef = useRef<{ active: boolean; last: { x: number; y: number } | null }>({ active: false, last: null });
    const [prompt, setPrompt] = useState("");
    const [brushSize, setBrushSize] = useState(defaultBrushSize);
    const [mode, setMode] = useState<DrawMode>("paint");
    const [error, setError] = useState("");
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [availableModels, setAvailableModels] = useState<LingshuModelOption[]>([LINGSHU_AUTO_MODEL_OPTION]);
    const [imageEnabled, setImageEnabled] = useState(true);
    const [generationConfig, setGenerationConfig] = useState<AiConfig>(() =>
        resolveInitialLingshuMaskEditConfig(
            config,
            useCreationPreferencesStore.getState().preferences.maskEditModel,
            imageDimensions,
        ),
    );
    const [isSubmitting, setIsSubmitting] = useState(false);
    const theme = canvasThemes[useActiveTheme()];
    const isDarkTheme = useMemo(() => isDarkBackground(theme.canvas.background), [theme.canvas.background]);

    useEffect(() => {
        let cancelled = false;
        void listLingshuModels()
            .then((response) => {
                if (cancelled) return;
                const enabled = response.imageEnabled !== false;
                setImageEnabled(enabled);
                if (!enabled) {
                    setAvailableModels([LINGSHU_AUTO_MODEL_OPTION]);
                    return;
                }
                const mapped = toLingshuModelOptions(response);
                setAvailableModels(mapped.length ? mapped : [LINGSHU_AUTO_MODEL_OPTION]);
            })
            .catch(() => {
                if (!cancelled) {
                    setAvailableModels([LINGSHU_AUTO_MODEL_OPTION]);
                }
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const selectedModel = generationConfig.model || "auto";
    const markupUnsupported = useMemo(
        () => isLingshuModelUnsupportedForMarkup(selectedModel, availableModels),
        [availableModels, selectedModel],
    );
    const hasUnknownSelectedModel = useMemo(
        () => selectedModel !== "auto" && !availableModels.some((item) => item.id === selectedModel),
        [availableModels, selectedModel],
    );

    const capabilityNotice = !imageEnabled
        ? "当前服务商已关闭生图模型，请前往设置页启用"
        : markupUnsupported
          ? "当前所选模型未声明支持 markup 局部重绘，建议切换至 Auto 或支持 markup 的模型"
          : "";

    const handleModelChange = (nextModel: string) => {
        useCreationPreferencesStore.getState().rememberMaskEditModel(nextModel);
        setError("");
        setGenerationConfig((current) => ({
            ...current,
            model: nextModel,
            imageModel: nextModel,
            lingshuApiMode: "images",
            count: "1",
        }));
    };

    const handleSettingsConfigChange = (key: LingshuImageSettingKey, value: string) => {
        if (key === "lingshuApiMode" && value !== "images") {
            setError("局部重绘固定使用灵枢 Images Markup 接口");
            return;
        }
        if (key === "outputFormat" && (value === "gif" || value === "svg")) {
            setError("局部重绘仅支持 JPEG / PNG / WebP 输出");
            return;
        }
        if (key === "model") {
            useCreationPreferencesStore.getState().rememberMaskEditModel(value);
        }
        setError("");
        setGenerationConfig((current) => ({
            ...current,
            [key]: value,
            ...(key === "model" ? { imageModel: value } : {}),
            lingshuApiMode: "images",
            count: "1",
        }));
    };

    useEffect(() => {
        setPrompt("");
        setBrushSize(defaultBrushSize);
        setMode("paint");
        setError("");
        setSettingsOpen(false);
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
    }, [imageDimensions.height, imageDimensions.width]);

    useEffect(() => {
        const keydown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented) {
                if (settingsOpen) setSettingsOpen(false);
                else onCancel();
            }
        };
        window.addEventListener("keydown", keydown);
        return () => window.removeEventListener("keydown", keydown);
    }, [onCancel, settingsOpen]);

    const draw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const point = readCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        const context = maskCanvasRef.current?.getContext("2d");
        if (!context) return;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.lineWidth = brushSize;
        context.globalCompositeOperation = mode === "paint" ? "source-over" : "destination-out";
        context.strokeStyle = "#000";
        context.fillStyle = "#000";
        drawMaskStroke(context, drawingRef.current.last || point, point, brushSize);
        if (maskCanvasRef.current) renderMaskPreview(maskCanvasRef.current, previewCanvasRef.current);
        drawingRef.current.last = point;
        if (mode === "paint") setError("");
    };

    const updateBrushPreviewPosition = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const indicator = brushPreviewRef.current;
        if (!indicator) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const xPct = ((event.clientX - rect.left) / rect.width) * 100;
        const yPct = ((event.clientY - rect.top) / rect.height) * 100;
        indicator.style.left = `${xPct}%`;
        indicator.style.top = `${yPct}%`;
        indicator.style.opacity = "1";
    };

    const hideBrushPreview = () => {
        if (brushPreviewRef.current) {
            brushPreviewRef.current.style.opacity = "0";
        }
    };

    const startDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        updateBrushPreviewPosition(event);
        drawingRef.current = { active: true, last: null };
        draw(event);
    };

    const moveDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        updateBrushPreviewPosition(event);
        if (drawingRef.current.active) {
            event.preventDefault();
            draw(event);
        }
    };

    const stopDraw = () => {
        drawingRef.current = { active: false, last: null };
        if (maskCanvasRef.current) {
            renderMaskPreview(maskCanvasRef.current, previewCanvasRef.current, canvasHasPaint(maskCanvasRef.current));
        }
    };

    const resetMask = () => {
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
        setError("");
    };

    const submit = async () => {
        if (!imageEnabled) {
            setError("当前服务商已关闭生图模型，请前往设置页启用");
            return;
        }
        if (markupUnsupported) {
            setError("当前模型不支持 markup 局部重绘，请切换为 Auto 或支持 markup 的模型");
            return;
        }
        const promptCheck = validateLingshuMarkupPrompt(prompt);
        if (!promptCheck.ok) {
            setError(promptCheck.message);
            return;
        }
        const canvas = maskCanvasRef.current;
        if (!canvas) {
            setError("局部重绘画布尚未就绪，请重试");
            return;
        }
        const exported = buildLingshuMarkupMask(canvas, imageDimensions);
        if (!exported.ok) {
            setError(exported.message);
            return;
        }
        if (isSubmitting) return;
        setIsSubmitting(true);
        setError("");
        try {
            await onConfirm({
                prompt: promptCheck.prompt,
                maskDataUrl: exported.dataUrl,
                width: exported.width,
                height: exported.height,
                generationConfig: {
                    model: generationConfig.model,
                    imageModel: generationConfig.imageModel || generationConfig.model,
                    size: generationConfig.lingshuAspectRatio || generationConfig.size,
                    quality: generationConfig.quality,
                    count: "1",
                    outputFormat: generationConfig.outputFormat,
                    lingshuApiMode: "images",
                    lingshuAspectRatio: generationConfig.lingshuAspectRatio,
                    lingshuResolution: generationConfig.lingshuResolution,
                    lingshuPromptMode: generationConfig.lingshuPromptMode,
                    lingshuComplexity: generationConfig.lingshuComplexity,
                    lingshuMainModel: generationConfig.lingshuMainModel,
                    lingshuModeration: generationConfig.lingshuModeration,
                },
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : "提交局部重绘失败，请重试");
        } finally {
            setIsSubmitting(false);
        }
    };

    useLayoutEffect(() => {
        const updateClamp = () => {
            const root = rootRef.current;
            if (!root) return;
            const stage = root.closest<HTMLElement>("[data-canvas-editor]");
            const stageRect = stage ? stage.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
            const pad = 12;
            const availWidth = Math.max(260, Math.floor(stageRect.width - pad * 2));
            setStageMaxBarWidth((prev) => (prev === availWidth ? prev : availWidth));
            const rootRect = root.getBoundingClientRect();
            const naturalCenterX = rootRect.left + rootRect.width / 2;
            const clampShift = (bar: HTMLDivElement | null) => {
                if (!bar) return 0;
                const barWidth = Math.min(bar.offsetWidth || bar.getBoundingClientRect().width, availWidth);
                if (barWidth <= 0) return 0;
                const minCenter = stageRect.left + pad + barWidth / 2;
                const maxCenter = stageRect.right - pad - barWidth / 2;
                if (minCenter > maxCenter) return Math.round((stageRect.left + stageRect.right) / 2 - naturalCenterX);
                const clampedCenter = Math.max(minCenter, Math.min(maxCenter, naturalCenterX));
                return Math.round(clampedCenter - naturalCenterX);
            };
            setTopShiftPx((prev) => {
                const next = clampShift(topBarRef.current);
                return prev === next ? prev : next;
            });
            setPromptShiftPx((prev) => {
                const next = clampShift(promptBarRef.current);
                return prev === next ? prev : next;
            });
        };
        updateClamp();
        const raf = window.requestAnimationFrame(updateClamp);
        const stage = rootRef.current?.closest<HTMLElement>("[data-canvas-editor]");
        const viewportEl = rootRef.current?.closest<HTMLElement>("[data-canvas-viewport]");
        const ro = typeof ResizeObserver === "function" ? new ResizeObserver(updateClamp) : null;
        if (ro) {
            if (stage) ro.observe(stage);
            if (rootRef.current) ro.observe(rootRef.current);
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

    const inverseScale = 1 / Math.max(scale, 0.01);
    const liveInv = `var(--canvas-live-inverse-scale, ${inverseScale})`;
    const topTransform = topShiftPx
        ? `translateX(calc(-50% + ${topShiftPx}px * ${liveInv})) scale(${liveInv})`
        : `translateX(-50%) scale(${liveInv})`;
    const promptTransform = promptShiftPx
        ? `translateX(calc(-50% + ${promptShiftPx}px * ${liveInv})) scale(${liveInv})`
        : `translateX(-50%) scale(${liveInv})`;
    const barStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text };
    const canvasCursor = useMemo(() => resolveMaskEditCursor(mode), [mode]);
    const brushPreviewWidthPct = `${(brushSize / Math.max(1, imageDimensions.width)) * 100}%`;
    const brushPreviewHeightPct = `${(brushSize / Math.max(1, imageDimensions.height)) * 100}%`;

    return (
        <div
            ref={rootRef}
            data-canvas-keyboard-scope
            data-image-mask-edit-inline="true"
            className="absolute inset-0 z-[calc(var(--node-z-overlay)+3)] overflow-visible rounded-[inherit]"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <canvas ref={maskCanvasRef} width={imageDimensions.width} height={imageDimensions.height} className="hidden" />
            <canvas
                ref={previewCanvasRef}
                width={imageDimensions.width}
                height={imageDimensions.height}
                aria-label="局部重绘涂抹蒙版"
                className="absolute inset-0 h-full w-full touch-none rounded-[inherit]"
                style={{ cursor: canvasCursor }}
                onPointerEnter={updateBrushPreviewPosition}
                onPointerDown={startDraw}
                onPointerMove={moveDraw}
                onPointerUp={stopDraw}
                onPointerCancel={stopDraw}
                onPointerLeave={hideBrushPreview}
            />
            <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]" aria-hidden="true">
                <div
                    ref={brushPreviewRef}
                    className="absolute rounded-full"
                    style={{
                        width: brushPreviewWidthPct,
                        height: brushPreviewHeightPct,
                        transform: "translate(-50%, -50%)",
                        opacity: 0,
                        border: mode === "erase" ? "1.5px dashed rgba(255, 255, 255, 0.95)" : "1.5px solid rgba(239, 68, 68, 0.95)",
                        background: mode === "erase" ? "rgba(255, 255, 255, 0.14)" : "rgba(239, 68, 68, 0.18)",
                        boxShadow: mode === "erase" ? "0 0 0 1px rgba(0, 0, 0, 0.55)" : "0 0 0 1px rgba(255, 255, 255, 0.85)",
                    }}
                />
            </div>

            <div
                ref={topBarRef}
                data-canvas-live-scale
                data-canvas-no-zoom="true"
                className="absolute bottom-[calc(100%+14px)] left-1/2 flex h-14 w-max items-center gap-1 whitespace-nowrap rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl"
                style={{ ...barStyle, transform: topTransform, transformOrigin: "center bottom" }}
            >
                <ToolButton title="关闭局部重绘" theme={theme} onClick={onCancel}>
                    <X />
                </ToolButton>
                <Divider theme={theme} />
                <ToolButton title="画笔涂抹" active={mode === "paint"} theme={theme} onClick={() => setMode("paint")}>
                    <Brush />
                </ToolButton>
                <ToolButton title="橡皮擦" active={mode === "erase"} theme={theme} onClick={() => setMode("erase")}>
                    <Eraser />
                </ToolButton>
                <input
                    aria-label="笔刷大小"
                    type="range"
                    min={8}
                    max={160}
                    step={2}
                    value={brushSize}
                    onChange={(event) => setBrushSize(Number(event.target.value))}
                    className="mx-2 w-24 accent-current"
                />
                <span className="w-11 text-center text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {brushSize}px
                </span>
                <Divider theme={theme} />
                <ToolButton title="重置蒙版" theme={theme} onClick={resetMask}>
                    <RotateCcw />
                </ToolButton>
            </div>

            <div
                ref={promptBarRef}
                data-canvas-live-scale
                data-canvas-no-zoom="true"
                className="absolute left-1/2 top-[calc(100%+14px)] flex w-[min(660px,92vw)] items-center gap-1.5 rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl"
                style={{ ...barStyle, maxWidth: stageMaxBarWidth ? `${stageMaxBarWidth}px` : undefined, transform: promptTransform, transformOrigin: "center top" }}
            >
                <div className="relative min-w-0 flex-1">
                    <input
                        aria-label="局部重绘要求"
                        type="text"
                        value={prompt}
                        placeholder="描述涂抹区域需要如何修改（走灵枢 Images Markup）…"
                        onChange={(event) => {
                            setPrompt(event.target.value);
                            setError("");
                        }}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter") void submit();
                        }}
                        className="block h-9 w-full rounded-xl border px-3 text-sm outline-none placeholder:opacity-50"
                        style={{ background: theme.toolbar.itemHover, borderColor: theme.node.stroke, color: theme.node.text }}
                    />
                    {error || capabilityNotice ? (
                        <div
                            role="status"
                            className="absolute left-0 top-[calc(100%+8px)] flex max-w-[min(560px,88vw)] items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-lg"
                            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.accent.danger }}
                        >
                            <span className="min-w-0 break-words">{error || capabilityNotice}</span>
                            {markupUnsupported ? (
                                <button
                                    type="button"
                                    className="shrink-0 cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                                    style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}
                                    onClick={() => handleModelChange("auto")}
                                >
                                    切回 Auto
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>

                <div
                    className="relative w-[min(11.5rem,34vw)] min-w-0 shrink-0"
                    data-mask-edit-model-selector
                    onPointerDownCapture={() => {
                        if (settingsOpen) setSettingsOpen(false);
                    }}
                >
                    <select
                        aria-label="局部重绘模型"
                        data-testid="mask-edit-lingshu-model-select"
                        value={selectedModel}
                        disabled={!imageEnabled}
                        onChange={(event) => handleModelChange(event.target.value)}
                        onMouseDown={(event) => event.stopPropagation()}
                        className="h-9 w-full cursor-pointer appearance-none rounded-xl border pl-2.5 pr-7 text-xs font-medium outline-none transition-colors"
                        style={{
                            appearance: "none",
                            WebkitAppearance: "none",
                            backgroundImage: "none",
                            background: theme.toolbar.itemHover,
                            borderColor: markupUnsupported ? theme.accent.danger : theme.node.stroke,
                            color: theme.node.text,
                            colorScheme: isDarkTheme ? "dark" : "light",
                        }}
                    >
                        {availableModels.map((item) => (
                            <option
                                key={item.id}
                                value={item.id}
                                style={{ background: theme.canvas.background, color: theme.node.text }}
                            >
                                {item.markup === false ? `${item.label}（不支持 markup）` : item.label}
                            </option>
                        ))}
                        {hasUnknownSelectedModel ? (
                            <option
                                value={selectedModel}
                                style={{ background: theme.canvas.background, color: theme.node.text }}
                            >
                                {selectedModel}
                            </option>
                        ) : null}
                    </select>
                    <ChevronDown
                        className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2"
                        style={{ color: theme.node.muted }}
                        aria-hidden="true"
                    />
                </div>

                <div className="relative">
                    <button
                        type="button"
                        aria-label="局部重绘设置"
                        title="局部重绘设置（灵枢 Images Markup）"
                        onClick={() => setSettingsOpen((value) => !value)}
                        className="grid size-9 cursor-pointer place-items-center rounded-xl transition hover:opacity-85"
                        style={{
                            background: settingsOpen ? theme.toolbar.activeBg : "transparent",
                            color: settingsOpen ? theme.toolbar.activeText : theme.toolbar.item,
                        }}
                    >
                        <Settings2 className="size-4" />
                    </button>
                    {settingsOpen ? (
                        <div
                            className="absolute bottom-11 right-0 w-80 space-y-2 rounded-2xl border p-3 shadow-2xl"
                            style={{ background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}
                            onPointerDown={(event) => event.stopPropagation()}
                        >
                            <div
                                className="flex items-center justify-between rounded-lg px-2 py-1 text-[11px]"
                                style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                            >
                                <span>灵枢局部重绘通道</span>
                                <span className="font-medium" style={{ color: theme.node.text }}>
                                    Images · Markup
                                </span>
                            </div>
                            <ImageSettingsPanel
                                config={{ ...generationConfig, lingshuApiMode: "images", count: "1" }}
                                isEditMode
                                models={availableModels}
                                showTitle={false}
                                showCount={false}
                                className="space-y-2.5"
                                theme={theme}
                                onConfigChange={handleSettingsConfigChange}
                            />
                        </div>
                    ) : null}
                </div>

                <button
                    type="button"
                    aria-label={isSubmitting ? "正在重绘" : "AI 局部重绘"}
                    title={isSubmitting ? "正在重绘" : "AI 局部重绘"}
                    disabled={isSubmitting || !imageEnabled || markupUnsupported}
                    onClick={() => void submit()}
                    className={`grid size-9 cursor-pointer place-items-center rounded-xl transition hover:opacity-90 disabled:opacity-60 ${isSubmitting ? "disabled:cursor-wait" : "disabled:cursor-not-allowed"}`}
                    style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}
                >
                    {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}
                </button>
            </div>
        </div>
    );
}

function Divider({ theme }: { theme: CanvasTheme }) {
    return <span className="mx-1 h-7 w-px" style={{ background: theme.toolbar.border }} />;
}

function ToolButton({
    title,
    active,
    theme,
    children,
    onClick,
}: {
    title: string;
    active?: boolean;
    theme: CanvasTheme;
    children: ReactNode;
    onClick: () => void;
}) {
    return (
        <Tooltip title={title}>
            <button
                type="button"
                aria-label={title}
                className="grid size-10 cursor-pointer place-items-center rounded-xl transition hover:opacity-85"
                style={{
                    background: active ? theme.toolbar.activeBg : "transparent",
                    color: active ? theme.toolbar.activeText : theme.toolbar.item,
                }}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}

function readCanvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: ((clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
        y: ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
    const context = canvas?.getContext("2d");
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
}

function drawMaskStroke(
    context: CanvasRenderingContext2D,
    from: { x: number; y: number },
    to: { x: number; y: number },
    size: number,
) {
    context.beginPath();
    if (from.x === to.x && from.y === to.y) {
        context.arc(to.x, to.y, size / 2, 0, Math.PI * 2);
        context.fill();
    } else {
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
    }
}

function canvasHasPaint(canvas: HTMLCanvasElement) {
    const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (!data) return false;
    for (let index = 3; index < data.length; index += 4) if (data[index]! > 0) return true;
    return false;
}

function renderMaskPreview(maskCanvas: HTMLCanvasElement, previewCanvas: HTMLCanvasElement | null, withBorder = false) {
    const context = previewCanvas?.getContext("2d");
    if (!previewCanvas || !context) return;
    context.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    context.fillStyle = maskPreviewFillColor;
    context.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
    context.globalCompositeOperation = "destination-in";
    context.drawImage(maskCanvas, 0, 0);
    context.globalCompositeOperation = "source-over";
    if (withBorder) drawDashedMaskBorder(context, maskCanvas);
}

function drawDashedMaskBorder(context: CanvasRenderingContext2D, maskCanvas: HTMLCanvasElement) {
    const maskContext = maskCanvas.getContext("2d");
    if (!maskContext) return;
    const { width, height } = maskCanvas;
    const data = maskContext.getImageData(0, 0, width, height).data;
    const step = Math.max(1, Math.round(Math.max(width, height) / 1200));
    const dash = step * 8;
    const period = dash + step * 5;
    context.save();
    context.fillStyle = maskBorderColor;
    for (let y = step; y < height - step; y += step) {
        for (let x = step; x < width - step; x += step) {
            const offset = (y * width + x) * 4 + 3;
            if (data[offset] === 0 || !isMaskEdge(data, width, x, y, step) || (x + y) % period > dash) continue;
            context.fillRect(x - step / 2, y - step / 2, Math.max(1.5, step), Math.max(1.5, step));
        }
    }
    context.restore();
}

function isMaskEdge(data: Uint8ClampedArray, width: number, x: number, y: number, step: number) {
    return (
        data[((y - step) * width + x) * 4 + 3] === 0 ||
        data[((y + step) * width + x) * 4 + 3] === 0 ||
        data[(y * width + x - step) * 4 + 3] === 0 ||
        data[(y * width + x + step) * 4 + 3] === 0
    );
}

function isDarkBackground(color: string): boolean {
    const hex = color.trim().replace(/^#/, "");
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return true;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return (r * 299 + g * 587 + b * 114) / 1000 < 128;
}
