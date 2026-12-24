import { describe, expect, it } from "bun:test";

import { CanvasGenerationTargetSaveError } from "@/services/canvas-generation-errors";
import { CanvasBackendSubmitPausedError } from "@/services/canvas-revision-conflict";
import { ApiError } from "@/services/api/request";

describe("CanvasGenerationTargetSaveError", () => {
    it("surfaces backend 403 reason instead of generic unsaved canvas copy", () => {
        const err = new CanvasGenerationTargetSaveError(
            new ApiError("操作层只接受本机或已登录网页会话请求", { status: 403, code: 403 }),
        );
        expect(err.message).toBe("画布保存被拒绝（403），未开始生成：操作层只接受本机或已登录网页会话请求");
    });

    it("falls back to actionable 403 hint when cause only has generic HTTP status message", () => {
        const err = new CanvasGenerationTargetSaveError({ status: 403, message: "Request failed with status code 403" });
        expect(err.message).toContain("403");
        expect(err.message).toContain("owner");
    });

    it("preserves deleting, conflict, custom message, and generic save error semantics", () => {
        expect(new CanvasGenerationTargetSaveError(new CanvasBackendSubmitPausedError("deleting")).message).toBe(
            "画布正在删除，本次未开始生成。",
        );
        expect(new CanvasGenerationTargetSaveError(new ApiError("conflict", { status: 409, code: 409 })).message).toBe(
            "画布刚刚发生并发更新，本次未开始生成，请稍后重试。",
        );
        expect(new CanvasGenerationTargetSaveError(new Error("disk busy")).message).toBe(
            "画布尚未保存，未开始生成。请先处理画布保存提示后重试。",
        );
        expect(new CanvasGenerationTargetSaveError(new ApiError("forbidden", { status: 403 }), "生成节点已不存在，未开始生成").message).toBe(
            "生成节点已不存在，未开始生成",
        );
    });
});
