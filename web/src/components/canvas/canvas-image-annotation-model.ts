import type { AiConfig } from "@/stores/use-config-store";

export type AnnotationPoint = { x: number; y: number };
export type AnnotationOperation =
    | { type: "brush"; color: string; size: number; points: AnnotationPoint[] }
    | { type: "rectangle"; color: string; size: number; x: number; y: number; width: number; height: number }
    | { type: "text"; color: string; size: number; x: number; y: number; text: string };

export type AnnotationHistory = { items: AnnotationOperation[]; redo: AnnotationOperation[] };

export type AnnotationExportMode = "lingshu-markup" | "merged";

export type LingshuMarkupConfigOverrides = Partial<
    Pick<
        AiConfig,
        | "model"
        | "imageModel"
        | "size"
        | "quality"
        | "outputFormat"
        | "lingshuApiMode"
        | "lingshuAspectRatio"
        | "lingshuResolution"
        | "lingshuPromptMode"
        | "lingshuComplexity"
        | "lingshuMainModel"
        | "lingshuModeration"
    >
>;

export type LingshuMarkupSubmitPayload = {
    prompt: string;
    markupDataUrl: string;
    width: number;
    height: number;
    titleSuffix?: string;
    editKind?: "lingshu-markup" | "lingshu-mask-edit";
    configOverrides?: LingshuMarkupConfigOverrides;
};

export function normalizeAnnotationRect(start: AnnotationPoint, end: AnnotationPoint) {
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
}

export function hasAnnotationContent(history: AnnotationHistory): boolean {
    return history.items.length > 0;
}

export function drawAnnotationOperation(context: CanvasRenderingContext2D, operation: AnnotationOperation) {
    context.save();
    context.strokeStyle = operation.color;
    context.fillStyle = operation.color;
    context.lineWidth = operation.size;
    context.lineCap = "round";
    context.lineJoin = "round";
    if (operation.type === "brush") {
        const first = operation.points[0];
        if (first) {
            context.beginPath();
            if (operation.points.length === 1) {
                context.arc(first.x, first.y, operation.size / 2, 0, Math.PI * 2);
                context.fill();
            } else {
                context.moveTo(first.x, first.y);
                operation.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
                context.stroke();
            }
        }
    }
    if (operation.type === "rectangle") context.strokeRect(operation.x, operation.y, operation.width, operation.height);
    if (operation.type === "text") {
        context.font = `600 ${operation.size}px sans-serif`;
        context.textBaseline = "top";
        context.fillText(operation.text, operation.x, operation.y);
    }
    context.restore();
}

export function redrawAnnotationCanvas(canvas: HTMLCanvasElement | null, operations: ReadonlyArray<AnnotationOperation>) {
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    operations.forEach((operation) => drawAnnotationOperation(context, operation));
}

export const annotationHistory = {
    empty: (): AnnotationHistory => ({ items: [], redo: [] }),
    push: (history: AnnotationHistory, operation: AnnotationOperation): AnnotationHistory => ({ items: [...history.items, operation], redo: [] }),
    undo: (history: AnnotationHistory): AnnotationHistory => (history.items.length ? { items: history.items.slice(0, -1), redo: [...history.redo, history.items[history.items.length - 1]] } : history),
    redo: (history: AnnotationHistory): AnnotationHistory => (history.redo.length ? { items: [...history.items, history.redo[history.redo.length - 1]], redo: history.redo.slice(0, -1) } : history),
};
