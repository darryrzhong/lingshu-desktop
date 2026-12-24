import { CanvasBackendSubmitPausedError, isCanvasRevisionConflict } from "@/services/canvas-revision-conflict";
import { explainGenerationError } from "@/lib/generation-error";

export class CanvasGenerationDurableAckError extends Error {
    readonly code: "canvas_conflict" | "result_apply_failed" | "result_target_unavailable";
    readonly cause: unknown;

    constructor(cause: unknown) {
        const explanation = explainGenerationError(cause);
        const code = isCanvasRevisionConflict(cause) ? "canvas_conflict" : explanation.category === "result_target_unavailable" ? "result_target_unavailable" : "result_apply_failed";
        super(code === "canvas_conflict" ? "生成结果已保留，画布尚未更新" : code === "result_target_unavailable" ? explanation.message : "生成结果已保留，还没放回画布");
        this.name = "CanvasGenerationDurableAckError";
        this.code = code;
        this.cause = cause;
    }
}

export class CanvasGenerationMaterializationError extends Error {
    readonly code = "download_failed";
    readonly cause: unknown;

    constructor(cause?: unknown) {
        super("生成结果还没取回，可以继续取回");
        this.name = "CanvasGenerationMaterializationError";
        this.cause = cause;
    }
}

function isForbiddenSaveError(cause: unknown): cause is { status?: number; code?: number; message?: unknown } {
    if (!cause || typeof cause !== "object") return false;
    const status = "status" in cause ? (cause as { status?: unknown }).status : undefined;
    const code = "code" in cause ? (cause as { code?: unknown }).code : undefined;
    return status === 403 || code === 403;
}

function formatForbiddenSaveMessage(cause: { message?: unknown }): string {
    const raw = typeof cause.message === "string" ? cause.message.trim() : "";
    if (!raw || raw.toLowerCase().startsWith("request failed with status code")) {
        return "画布保存请求被后端拒绝（403），未开始生成。本地源码调试请确认通过本机回环地址访问并已注入 owner 凭据。";
    }
    return `画布保存被拒绝（403），未开始生成：${raw}`;
}

export class CanvasGenerationTargetSaveError extends Error {
    constructor(cause?: unknown, message?: string) {
        const detail = cause instanceof CanvasBackendSubmitPausedError
            ? "画布正在删除，本次未开始生成。"
            : isCanvasRevisionConflict(cause)
                ? "画布刚刚发生并发更新，本次未开始生成，请稍后重试。"
                : isForbiddenSaveError(cause)
                    ? formatForbiddenSaveMessage(cause)
                    : "画布尚未保存，未开始生成。请先处理画布保存提示后重试。";
        super(message ?? detail, { cause });
        this.name = "CanvasGenerationTargetSaveError";
    }
}

export class CanvasGenerationOutputMissingError extends Error {
    readonly code = "results_missing";
    constructor(index: number) {
        super(`原任务未返回第 ${index + 1} 张图片，已有结果已保留，请查看任务详情`);
        this.name = "CanvasGenerationOutputMissingError";
    }
}
