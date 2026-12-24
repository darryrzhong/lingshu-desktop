import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AlertTriangle, Brush, LoaderCircle, Redo2, Save, Sparkles, Square, Type, Undo2, WandSparkles, X } from "lucide-react";
import { Tooltip } from "@/components/ui/base/tooltip";
import { CANVAS_VIEWPORT_PREVIEW_EVENT } from "@/lib/canvas/canvas-live-viewport";
import {
    exportTransparentMarkupLayer,
    LINGSHU_MARKUP_MAX_PIXELS,
    validateLingshuMarkupPrompt,
    type LingshuMarkupCanvasLike,
} from "@/lib/canvas/lingshu-markup-edit";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { imageToDataUrl } from "@/services/image-storage";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasAssistantReworkBubble } from "./canvas-assistant-rework-bubble";
import {
    annotationHistory,
    normalizeAnnotationRect,
    redrawAnnotationCanvas,
    type AnnotationHistory,
    type AnnotationOperation,
    type AnnotationPoint,
    type LingshuMarkupSubmitPayload,
} from "./canvas-image-annotation-model";

type Tool = "brush" | "rectangle" | "text";
const colors = ["#ef4444", "#f59e0b", "#22c55e", "#14b8a6", "#3b82f6", "#a855f7", "#ffffff", "#111827"];

export type CanvasImageAnnotationEditorProps = {
    image: { url: string; storageKey?: string; naturalWidth?: number; naturalHeight?: number };
    scale: number;
    onCancel: () => void;
    onConfirm: (dataUrl: string) => void | Promise<void>;
    onSubmitMarkupEdit?: (payload: LingshuMarkupSubmitPayload) => void | Promise<unknown>;
    onSendToAssistant?: (dataUrl: string, instruction?: string, options?: { autoSend?: boolean }) => void | Promise<void>;
};

export type ExecuteAnnotationMarkupSubmitResult =
    | { ok: true; payload: LingshuMarkupSubmitPayload }
    | { ok: false; message: string };

/**
 * 标注弹窗主路径提交编排：校验指令 -> 仅导出纯透明 PNG 标注层并做客户端预检 -> 调用提交流程。
 * 绝不合并底图，且任何预检或提交异常都返回可读中文错误文案。
 */
export async function executeAnnotationMarkupSubmit(input: {
    prompt: string;
    canvas: LingshuMarkupCanvasLike | null;
    expectedSize: { width: number; height: number };
    onSubmitMarkupEdit?: (payload: LingshuMarkupSubmitPayload) => void | Promise<unknown>;
}): Promise<ExecuteAnnotationMarkupSubmitResult> {
    const promptCheck = validateLingshuMarkupPrompt(input.prompt);
    if (!promptCheck.ok) {
        return { ok: false, message: promptCheck.message };
    }
    const exported = exportTransparentMarkupLayer(input.canvas, input.expectedSize);
    if (!exported.ok) {
        return { ok: false, message: exported.message };
    }
    if (!input.onSubmitMarkupEdit) {
        return { ok: false, message: "当前画布未连接灵枢标注层编辑处理器" };
    }
    const payload: LingshuMarkupSubmitPayload = {
        prompt: promptCheck.prompt,
        markupDataUrl: exported.dataUrl,
        width: exported.width,
        height: exported.height,
    };
    try {
        await input.onSubmitMarkupEdit(payload);
        return { ok: true, payload };
    } catch (error) {
        return {
            ok: false,
            message: error instanceof Error ? error.message : "提交灵枢标注编辑失败，请重试",
        };
    }
}

export function CanvasImageAnnotationEditor({
    image,
    scale,
    onCancel,
    onConfirm,
    onSubmitMarkupEdit,
    onSendToAssistant,
}: CanvasImageAnnotationEditorProps) {
    const theme = canvasThemes[useActiveTheme()];
    const rootRef = useRef<HTMLDivElement>(null);
    const topBarRef = useRef<HTMLDivElement>(null);
    const markupBarRef = useRef<HTMLDivElement>(null);
    const [topShiftPx, setTopShiftPx] = useState(0);
    const [markupShiftPx, setMarkupShiftPx] = useState(0);
    const [markupShiftYPx, setMarkupShiftYPx] = useState(0);
    const [stageMaxBarWidth, setStageMaxBarWidth] = useState<number | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sourceImageRef = useRef<HTMLImageElement | null>(null);
    const draftRef = useRef<AnnotationOperation | null>(null);
    const rectOriginRef = useRef<AnnotationPoint | null>(null);
    const [size, setSize] = useState(() => ({
        width: image.naturalWidth && image.naturalWidth > 0 ? Math.round(image.naturalWidth) : 0,
        height: image.naturalHeight && image.naturalHeight > 0 ? Math.round(image.naturalHeight) : 0,
    }));
    const [tool, setTool] = useState<Tool>("brush");
    const [color, setColor] = useState(colors[0]);
    const [strokeSize, setStrokeSize] = useState(18);
    const [textSize, setTextSize] = useState(42);
    const [history, setHistory] = useState<AnnotationHistory>(() => annotationHistory.empty());
    const [textDraft, setTextDraft] = useState<{ point: AnnotationPoint; value: string } | null>(null);
    const [editPrompt, setEditPrompt] = useState("");
    const [errorMessage, setErrorMessage] = useState("");
    const [reworkBubbleOpen, setReworkBubbleOpen] = useState(false);
    const [submittingMode, setSubmittingMode] = useState<"lingshu-markup" | "merged" | null>(null);
    const isSubmitting = submittingMode !== null;

    useEffect(() => {
        let cancelled = false;
        void imageToDataUrl(image).then((dataUrl) => {
            if (cancelled || !dataUrl) return;
            const element = new Image();
            element.onload = () => {
                if (!cancelled) {
                    sourceImageRef.current = element;
                    setSize({ width: element.naturalWidth, height: element.naturalHeight });
                    setHistory(annotationHistory.empty());
                    setErrorMessage("");
                }
            };
            element.src = dataUrl;
        });
        return () => {
            cancelled = true;
        };
    }, [image.storageKey, image.url]);

    useEffect(() => redrawAnnotationCanvas(canvasRef.current, history.items), [history, size]);

    useEffect(() => {
        const keydown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (textDraft) setTextDraft(null);
            else if (reworkBubbleOpen) setReworkBubbleOpen(false);
            else onCancel();
        };
        window.addEventListener("keydown", keydown);
        return () => window.removeEventListener("keydown", keydown);
    }, [onCancel, reworkBubbleOpen, textDraft]);

    const pointFor = (event: ReactPointerEvent<HTMLCanvasElement>) => canvasPoint(event.currentTarget, event.clientX, event.clientY);

    const begin = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        event.preventDefault();
        event.stopPropagation();
        setErrorMessage("");
        const point = pointFor(event);
        if (tool === "text") {
            setTextDraft({ point, value: "" });
            return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        rectOriginRef.current = point;
        draftRef.current =
            tool === "brush"
                ? { type: "brush", color, size: strokeSize, points: [point] }
                : { type: "rectangle", color, size: strokeSize, x: point.x, y: point.y, width: 0, height: 0 };
    };

    const move = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const draft = draftRef.current;
        if (!draft) return;
        event.preventDefault();
        event.stopPropagation();
        if (draft.type === "brush") draft.points.push(pointFor(event));
        else if (draft.type === "rectangle" && rectOriginRef.current) Object.assign(draft, normalizeAnnotationRect(rectOriginRef.current, pointFor(event)));
        redrawAnnotationCanvas(canvasRef.current, [...history.items, draft]);
    };

    const finish = () => {
        const draft = draftRef.current;
        draftRef.current = null;
        rectOriginRef.current = null;
        if (!draft || (draft.type === "rectangle" && (!draft.width || !draft.height))) return;
        setHistory((current) => annotationHistory.push(current, draft));
    };

    const flushPendingTextDraft = (): AnnotationOperation[] => {
        if (!textDraft?.value.trim()) {
            if (textDraft) setTextDraft(null);
            return history.items;
        }
        const operation: AnnotationOperation = {
            type: "text",
            color,
            size: textSize,
            ...textDraft.point,
            text: textDraft.value.trim(),
        };
        const nextItems = [...history.items, operation];
        setHistory((current) => annotationHistory.push(current, operation));
        setTextDraft(null);
        redrawAnnotationCanvas(canvasRef.current, nextItems);
        return nextItems;
    };

    const commitText = () => {
        if (!textDraft?.value.trim()) {
            setTextDraft(null);
            return;
        }
        setHistory((current) => annotationHistory.push(current, { type: "text", color, size: textSize, ...textDraft.point, text: textDraft.value.trim() }));
        setTextDraft(null);
    };

    // 兼容模式：合并底图与标注层导出为普通参考图节点。
    const exportAnnotatedDataUrl = (): string | null => {
        if (!sourceImageRef.current || !canvasRef.current) return null;
        const output = document.createElement("canvas");
        output.width = size.width;
        output.height = size.height;
        const context = output.getContext("2d");
        if (!context) return null;
        context.drawImage(sourceImageRef.current, 0, 0, output.width, output.height);
        context.drawImage(canvasRef.current, 0, 0);
        return output.toDataURL("image/png");
    };

    const submitMergedAnnotation = async (handler: (dataUrl: string) => void | Promise<void>) => {
        if (isSubmitting) return;
        const items = flushPendingTextDraft();
        if (!items.length) return;
        setSubmittingMode("merged");
        setErrorMessage("");
        try {
            const dataUrl = exportAnnotatedDataUrl();
            if (!dataUrl) {
                setErrorMessage("原图尚未加载完成，无法合并导出");
                return;
            }
            await handler(dataUrl);
        } catch (error) {
            setErrorMessage(error instanceof Error ? error.message : "合并导出标注失败，请重试");
        } finally {
            setSubmittingMode(null);
        }
    };

    // 默认主路径：仅导出纯透明 PNG 标注层并直通 `lingshu edit --api-mode images --markup`。
    const submitLingshuMarkup = async () => {
        if (isSubmitting) return;
        flushPendingTextDraft();
        setErrorMessage("");
        setSubmittingMode("lingshu-markup");
        try {
            const result = await executeAnnotationMarkupSubmit({
                prompt: editPrompt,
                canvas: canvasRef.current,
                expectedSize: size,
                onSubmitMarkupEdit,
            });
            if (!result.ok) {
                setErrorMessage(result.message);
            }
        } finally {
            setSubmittingMode(null);
        }
    };

    const currentSize = tool === "text" ? textSize : strokeSize;
    const totalPixels = size.width * size.height;
    const exceedsPixelLimit = totalPixels > LINGSHU_MARKUP_MAX_PIXELS;

    useLayoutEffect(() => {
        const updateClamp = () => {
            const root = rootRef.current;
            if (!root) return;
            const stage = root.closest<HTMLElement>("[data-canvas-editor]");
            const stageRect = stage ? stage.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
            const pad = 12;
            const bottomDockReserve = 88;
            const availWidth = Math.max(260, Math.floor(stageRect.width - pad * 2));
            setStageMaxBarWidth((prev) => (prev === availWidth ? prev : availWidth));

            const rootRect = root.getBoundingClientRect();
            const naturalCenterX = rootRect.left + rootRect.width / 2;
            const clampShiftX = (bar: HTMLDivElement | null) => {
                if (!bar) return 0;
                const barWidth = Math.min(bar.offsetWidth || bar.getBoundingClientRect().width, availWidth);
                if (barWidth <= 0) return 0;
                const minCenter = stageRect.left + pad + barWidth / 2;
                const maxCenter = stageRect.right - pad - barWidth / 2;
                if (minCenter > maxCenter) return Math.round((stageRect.left + stageRect.right) / 2 - naturalCenterX);
                const clampedCenter = Math.max(minCenter, Math.min(maxCenter, naturalCenterX));
                return Math.round(clampedCenter - naturalCenterX);
            };
            const clampMarkupShiftY = (bar: HTMLDivElement | null) => {
                if (!bar) return 0;
                const barHeight = bar.offsetHeight || bar.getBoundingClientRect().height;
                if (barHeight <= 0) return 0;
                // 节点较高（例如 9:16）或靠近底部时，把底部「按标注层编辑」输入框抬升至底栏上方，避免被遮挡或出屏。
                const naturalTop = rootRect.bottom + 14;
                const maxTop = Math.max(stageRect.top + pad, stageRect.bottom - bottomDockReserve - barHeight);
                return naturalTop > maxTop ? Math.round(maxTop - naturalTop) : 0;
            };
            setTopShiftPx((prev) => {
                const next = clampShiftX(topBarRef.current);
                return prev === next ? prev : next;
            });
            setMarkupShiftPx((prev) => {
                const next = clampShiftX(markupBarRef.current);
                return prev === next ? prev : next;
            });
            setMarkupShiftYPx((prev) => {
                const next = clampMarkupShiftY(markupBarRef.current);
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
            if (markupBarRef.current) ro.observe(markupBarRef.current);
        }
        viewportEl?.addEventListener(CANVAS_VIEWPORT_PREVIEW_EVENT, updateClamp);
        window.addEventListener("resize", updateClamp);
        return () => {
            window.cancelAnimationFrame(raf);
            ro?.disconnect();
            viewportEl?.removeEventListener(CANVAS_VIEWPORT_PREVIEW_EVENT, updateClamp);
            window.removeEventListener("resize", updateClamp);
        };
    }, [scale, size.width, size.height, errorMessage, exceedsPixelLimit]);

    const inverseScale = 1 / Math.max(scale, 0.01);
    const liveInv = `var(--canvas-live-inverse-scale, ${inverseScale})`;
    const topTransform = topShiftPx
        ? `translateX(calc(-50% + ${topShiftPx}px * ${liveInv})) scale(${liveInv})`
        : `translateX(-50%) scale(${liveInv})`;
    const markupTransform =
        markupShiftPx || markupShiftYPx
            ? `translate(calc(-50% + ${markupShiftPx}px * ${liveInv}), calc(${markupShiftYPx}px * ${liveInv})) scale(${liveInv})`
            : `translateX(-50%) scale(${liveInv})`;

    return (
        <div
            ref={rootRef}
            data-canvas-keyboard-scope
            data-image-annotation-inline="true"
            className="absolute inset-0 z-[calc(var(--node-z-overlay)+3)] overflow-visible rounded-[inherit]"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <canvas
                ref={canvasRef}
                width={size.width || 1}
                height={size.height || 1}
                aria-label="图片标注画布"
                className="absolute inset-0 h-full w-full touch-none cursor-crosshair rounded-[inherit]"
                onPointerDown={begin}
                onPointerMove={move}
                onPointerUp={finish}
                onPointerCancel={finish}
            />
            {textDraft ? (
                <input
                    autoFocus
                    aria-label="标注文字"
                    value={textDraft.value}
                    onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })}
                    onBlur={commitText}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") commitText();
                        if (event.key === "Escape") setTextDraft(null);
                    }}
                    className="absolute z-20 min-w-24 border-b-2 bg-black/55 px-1 py-0.5 text-white outline-none"
                    style={{
                        left: `${(textDraft.point.x / Math.max(1, size.width)) * 100}%`,
                        top: `${(textDraft.point.y / Math.max(1, size.height)) * 100}%`,
                        borderColor: color,
                        fontSize: Math.max(12, textSize * 0.45),
                    }}
                />
            ) : null}

            {/* 顶部绘图工具栏 + 兼容合并导出次要入口 */}
            <div
                ref={topBarRef}
                data-canvas-live-scale
                data-canvas-no-zoom="true"
                className="absolute bottom-[calc(100%+14px)] left-1/2 flex flex-col items-center gap-2"
                style={{ maxWidth: stageMaxBarWidth ? `${stageMaxBarWidth}px` : undefined, transform: topTransform, transformOrigin: "center bottom" }}
            >
                {reworkBubbleOpen && onSendToAssistant ? (
                    <CanvasAssistantReworkBubble
                        title="涂鸦标注原地重做"
                        placeholder="写明要怎么改（可选，回车直接发送）…"
                        busy={isSubmitting}
                        allowEmptySend
                        onClose={() => setReworkBubbleOpen(false)}
                        onSubmit={async (instruction, options) => {
                            await submitMergedAnnotation(async (dataUrl) => {
                                await onSendToAssistant(dataUrl, instruction, options);
                                setReworkBubbleOpen(false);
                            });
                        }}
                    />
                ) : null}
                <div
                    className="flex h-14 items-center gap-1 rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                >
                    <ToolButton title="关闭标注" theme={theme} onClick={onCancel}>
                        <X />
                    </ToolButton>
                    <Divider theme={theme} />
                    <ToolButton title="画笔" active={tool === "brush"} theme={theme} onClick={() => setTool("brush")}>
                        <Brush />
                    </ToolButton>
                    <ToolButton title="矩形" active={tool === "rectangle"} theme={theme} onClick={() => setTool("rectangle")}>
                        <Square />
                    </ToolButton>
                    <ToolButton title="文字" active={tool === "text"} theme={theme} onClick={() => setTool("text")}>
                        <Type />
                    </ToolButton>
                    <Divider theme={theme} />
                    <label className="relative grid size-9 cursor-pointer place-items-center rounded-xl transition hover:opacity-85" title="颜色">
                        <span className="size-5 rounded-full border" style={{ background: color, borderColor: theme.toolbar.border }} />
                        <input
                            aria-label="标注颜色"
                            type="color"
                            value={color}
                            onChange={(event) => setColor(event.target.value)}
                            className="absolute inset-0 cursor-pointer opacity-0"
                        />
                    </label>
                    <input
                        aria-label={tool === "text" ? "文字字号" : "线条粗细"}
                        type="range"
                        min={tool === "text" ? 18 : 3}
                        max={tool === "text" ? 96 : 80}
                        value={currentSize}
                        onChange={(event) => (tool === "text" ? setTextSize(Number(event.target.value)) : setStrokeSize(Number(event.target.value)))}
                        className="mx-2 w-24 accent-current"
                    />
                    <Divider theme={theme} />
                    <ToolButton title="撤销" disabled={!history.items.length || isSubmitting} theme={theme} onClick={() => setHistory(annotationHistory.undo)}>
                        <Undo2 />
                    </ToolButton>
                    <ToolButton title="重做" disabled={!history.redo.length || isSubmitting} theme={theme} onClick={() => setHistory(annotationHistory.redo)}>
                        <Redo2 />
                    </ToolButton>
                    <Divider theme={theme} />
                    {onSendToAssistant ? (
                        <Tooltip title="打开原地修改气泡，写明要求并直接发给助手重修原图">
                            <button
                                type="button"
                                aria-label="发给助手重做"
                                aria-expanded={reworkBubbleOpen}
                                disabled={!history.items.length || isSubmitting}
                                onClick={() => setReworkBubbleOpen((open) => !open)}
                                className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                                style={{
                                    background: reworkBubbleOpen ? theme.toolbar.activeBg : theme.toolbar.itemHover,
                                    borderColor: theme.toolbar.border,
                                    color: theme.node.text,
                                }}
                            >
                                <Sparkles className="size-3.5" aria-hidden="true" />
                                <span>发给助手</span>
                            </button>
                        </Tooltip>
                    ) : null}
                    <Tooltip title="兼容模式：合并底图与标注并另存为参考图节点（不触发灵枢标注编辑）">
                        <button
                            type="button"
                            data-annotation-secondary-export="true"
                            aria-label={submittingMode === "merged" ? "正在合并导出" : "合并保存标注图"}
                            disabled={!history.items.length || isSubmitting}
                            onClick={() => void submitMergedAnnotation(onConfirm)}
                            className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                            style={{
                                background: theme.toolbar.itemHover,
                                borderColor: theme.toolbar.border,
                                color: theme.node.muted,
                            }}
                        >
                            {submittingMode === "merged" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                            <span>合并导出</span>
                        </button>
                    </Tooltip>
                </div>
            </div>

            {/* 底部默认主路径：按标注层编辑（Lingshu Markup） */}
            <div
                ref={markupBarRef}
                data-canvas-live-scale
                data-canvas-no-zoom="true"
                data-lingshu-markup-bar="true"
                className="absolute left-1/2 top-[calc(100%+14px)] flex w-[min(600px,92vw)] flex-col gap-2 rounded-2xl border p-2.5 shadow-2xl backdrop-blur-xl"
                style={{
                    background: theme.toolbar.panel,
                    borderColor: theme.toolbar.border,
                    color: theme.node.text,
                    maxWidth: stageMaxBarWidth ? `${stageMaxBarWidth}px` : undefined,
                    transform: markupTransform,
                    transformOrigin: "center top",
                }}
            >
                <div className="flex items-center justify-between gap-2 px-1 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: theme.node.text }}>
                        <WandSparkles className="size-3.5" style={{ color: theme.accent.primary }} aria-hidden="true" />
                        <span>按标注层编辑（Lingshu Markup）</span>
                    </span>
                    <span className="tabular-nums" style={{ color: exceedsPixelLimit ? theme.accent.danger : theme.node.muted }}>
                        {size.width > 0 && size.height > 0 ? `透明 PNG · ${size.width}×${size.height}` : "正在读取原图尺寸…"}
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    <input
                        aria-label="按标注层编辑指令"
                        type="text"
                        value={editPrompt}
                        disabled={isSubmitting}
                        placeholder="输入修改指令（必填，例如：将红圈标注的杯子改为陶瓷质感）…"
                        onChange={(event) => {
                            setEditPrompt(event.target.value);
                            if (errorMessage) setErrorMessage("");
                        }}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter") {
                                event.preventDefault();
                                void submitLingshuMarkup();
                            }
                        }}
                        className="block h-10 min-w-0 flex-1 rounded-xl border px-3 text-sm outline-none placeholder:opacity-55 disabled:opacity-50"
                        style={{
                            background: theme.toolbar.itemHover,
                            borderColor: theme.node.stroke,
                            color: theme.node.text,
                        }}
                    />
                    <button
                        type="button"
                        data-annotation-primary-submit="true"
                        aria-label={submittingMode === "lingshu-markup" ? "正在提交标注编辑" : "按标注层编辑（Lingshu Markup）"}
                        disabled={isSubmitting}
                        onClick={() => void submitLingshuMarkup()}
                        className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-xs font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        style={{
                            background: theme.accent.primary,
                            color: theme.accent.onPrimary,
                        }}
                    >
                        {submittingMode === "lingshu-markup" ? (
                            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                        ) : (
                            <WandSparkles className="size-4" aria-hidden="true" />
                        )}
                        <span>{submittingMode === "lingshu-markup" ? "提交中…" : "按标注层编辑"}</span>
                    </button>
                </div>
                {exceedsPixelLimit && !errorMessage ? (
                    <div
                        role="status"
                        className="flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs"
                        style={{ borderColor: theme.toolbar.border, color: theme.accent.danger }}
                    >
                        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                            当前图片总像素（{totalPixels.toLocaleString("en-US")}）超过灵枢 16,777,216 像素上限，请先缩小图片后再使用标注层编辑
                        </span>
                    </div>
                ) : null}
                {errorMessage ? (
                    <div
                        role="alert"
                        className="flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium"
                        style={{ borderColor: theme.toolbar.border, color: theme.accent.danger }}
                    >
                        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{errorMessage}</span>
                    </div>
                ) : null}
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
    disabled,
    theme,
    children,
    onClick,
}: {
    title: string;
    active?: boolean;
    disabled?: boolean;
    theme: CanvasTheme;
    children: ReactNode;
    onClick: () => void;
}) {
    return (
        <Tooltip title={title}>
            <button
                type="button"
                aria-label={title}
                disabled={disabled}
                className="grid size-10 place-items-center rounded-xl transition hover:opacity-85 disabled:opacity-25"
                style={{ background: active ? theme.toolbar.activeBg : "transparent", color: active ? theme.toolbar.activeText : theme.toolbar.item }}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}

function canvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number): AnnotationPoint {
    const rect = canvas.getBoundingClientRect();
    return {
        x: ((clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
        y: ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
}
