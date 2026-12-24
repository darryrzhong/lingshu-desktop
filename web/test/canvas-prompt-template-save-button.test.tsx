import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CanvasPromptPanelSaveTemplateButton,
    CanvasPromptTemplateBridgeProvider,
    type CanvasPromptTemplateBridgeValue,
} from "@/components/canvas/canvas-prompt-template-tray";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeNode(type: CanvasNodeType, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id: `${type}-1`, type, title: "节点", position: { x: 0, y: 0 }, width: 350, height: 350, metadata: { content: "一只橘猫", ...metadata } };
}

function bridge(readOnly = false): CanvasPromptTemplateBridgeValue {
    return {
        readOnly,
        openTrayRequest: null,
        onInsertPromptTemplate: () => {},
        onUsePromptTemplateAsReference: async () => {},
        onOpenPromptTemplateDetail: () => {},
        onSaveNodeAsTemplate: () => {},
    };
}

function render(node: CanvasNodeData, value: CanvasPromptTemplateBridgeValue | null) {
    const button = <CanvasPromptPanelSaveTemplateButton node={node} />;
    return renderToStaticMarkup(value ? <CanvasPromptTemplateBridgeProvider value={value}>{button}</CanvasPromptTemplateBridgeProvider> : button);
}

describe("canvas prompt panel save-as-template button", () => {
    test("renders 存为模板 for an editable Text node", () => {
        const html = render(makeNode(CanvasNodeType.Text), bridge());
        expect(html).toContain("data-canvas-save-as-template");
        expect(html).toContain("存为模板");
    });

    test("hides for image, character/styleboard text, read-only canvas, or missing bridge", () => {
        expect(render(makeNode(CanvasNodeType.Image), bridge())).toBe("");
        expect(render(makeNode(CanvasNodeType.Text, { workflowKind: "character" }), bridge())).toBe("");
        expect(render(makeNode(CanvasNodeType.Text, { workflowKind: "styleboard" }), bridge())).toBe("");
        expect(render(makeNode(CanvasNodeType.Text), bridge(true))).toBe("");
        expect(render(makeNode(CanvasNodeType.Text), null)).toBe("");
    });
});
