import assert from "node:assert/strict";
import test from "node:test";

import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import {
    buildImageToolbarTools,
    LINGSHU_IMAGE_TOOLBAR_TOOL_IDS,
    type ImageToolHandlers,
} from "./canvas-image-toolbar-tools";

function sampleImageNode(): CanvasNodeData {
    return {
        id: "img-1",
        type: CanvasNodeType.Image,
        title: "示例图片",
        position: { x: 0, y: 0 },
        width: 320,
        height: 320,
        metadata: {
            content: "data:image/png;base64,iVBORw0KGgo=",
            storageKey: "resource:res_123",
            naturalWidth: 1024,
            naturalHeight: 1024,
        },
    };
}

test("canvas-image-toolbar-tools exports all 12 image toolbar tool IDs including split, colorGrade, maskEdit, reversePrompt, and saveAsTemplate", () => {
    assert.deepEqual(LINGSHU_IMAGE_TOOLBAR_TOOL_IDS, [
        "view",
        "annotation",
        "maskEdit",
        "crop",
        "split",
        "colorGrade",
        "reversePrompt",
        "copyPrompt",
        "saveAsTemplate",
        "replace",
        "resize",
        "export",
    ]);
});

test("canvas-image-toolbar-tools builds all 12 tools and invokes the restored and template callbacks", () => {
    const node = sampleImageNode();
    let maskEditCount = 0;
    let colorGradeCount = 0;
    let reversePromptCount = 0;
    let saveAsTemplateCount = 0;
    let splitArgs: { node: CanvasNodeData; params: { rows: number; columns: number } } | null = null;

    const handlers: ImageToolHandlers = {
        onUpload: () => {},
        onToggleFreeResize: () => {},
        onAnnotate: () => {},
        onCrop: () => {},
        onViewImage: () => {},
        onCopyPrompt: () => {},
        onSaveAsTemplate: () => {
            saveAsTemplateCount += 1;
        },
        onExport: () => {},
        onMaskEdit: () => {
            maskEditCount += 1;
        },
        onSplit: (target, params) => {
            splitArgs = { node: target, params };
        },
        onColorGrade: () => {
            colorGradeCount += 1;
        },
        onReversePrompt: () => {
            reversePromptCount += 1;
        },
    };

    const tools = buildImageToolbarTools(node, handlers);
    const ids = tools.map((tool) => tool.id);
    assert.deepEqual(ids, [
        "annotation",
        "maskEdit",
        "crop",
        "colorGrade",
        "split",
        "reversePrompt",
        "copyPrompt",
        "saveAsTemplate",
        "replace",
        "resize",
        "view",
        "export",
    ]);

    tools.find((t) => t.id === "maskEdit")!.onClick();
    tools.find((t) => t.id === "colorGrade")!.onClick();
    tools.find((t) => t.id === "split")!.onClick();
    tools.find((t) => t.id === "reversePrompt")!.onClick();
    tools.find((t) => t.id === "saveAsTemplate")!.onClick();

    assert.equal(maskEditCount, 1);
    assert.equal(colorGradeCount, 1);
    assert.equal(reversePromptCount, 1);
    assert.equal(saveAsTemplateCount, 1);
    assert.deepEqual(splitArgs, { node, params: { rows: 2, columns: 2 } });
});

test("canvas-image-toolbar-tools omits optional tools when handlers are not provided", () => {
    const node = sampleImageNode();
    const tools = buildImageToolbarTools(node, {
        onUpload: () => {},
        onToggleFreeResize: () => {},
        onAnnotate: () => {},
        onCrop: () => {},
        onViewImage: () => {},
        onCopyPrompt: () => {},
    });
    const ids = tools.map((tool) => tool.id);
    assert.equal(ids.includes("colorGrade"), false);
    assert.equal(ids.includes("maskEdit"), false);
    assert.equal(ids.includes("split"), false);
    assert.equal(ids.includes("reversePrompt"), false);
    assert.equal(ids.includes("saveAsTemplate"), false);
    assert.equal(ids.includes("export"), false);
});
