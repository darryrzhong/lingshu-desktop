import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
    buildNodeGenerationContext,
    hasConnectedNonEmptyTextNode,
} from "@/components/canvas/canvas-node-generation";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import { promptPlaceholder } from "@/components/canvas/canvas-node-prompt-sections";
import { defaultConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function makeTextNode(id: string, content: string, title = "提示词节点"): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Text,
        title,
        position: { x: 0, y: 0 },
        width: 280,
        height: 160,
        metadata: { content, status: "success" },
    };
}

function makeImageNode(id: string, prompt = "", content?: string): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Image,
        title: "图片节点",
        position: { x: 400, y: 0 },
        width: 320,
        height: 320,
        metadata: {
            prompt,
            composerContent: prompt,
            ...(content ? { content } : {}),
            status: "idle",
        },
    };
}

function renderPanelHtml(props: {
    node: CanvasNodeData;
    referenceNodes: CanvasNodeData[];
    referenceConnections: CanvasConnection[];
}) {
    return renderToStaticMarkup(
        createElement(
            QueryClientProvider,
            { client: new QueryClient() },
            createElement(CanvasNodePromptPanel, {
                config: defaultConfig,
                projectId: "proj-stage2",
                node: props.node,
                referenceNodes: props.referenceNodes,
                referenceConnections: props.referenceConnections,
                isRunning: false,
                onPromptChange: () => {},
                onConfigChange: () => {},
                onGenerate: () => {},
            }),
        ),
    );
}

describe("Stage 2: pure text node -> image node direct generation", () => {
    test("hasConnectedNonEmptyTextNode detects connected non-empty text nodes only", () => {
        const textWithContent = makeTextNode("text-1", "一只橘猫坐在窗台晒太阳");
        const textEmpty = makeTextNode("text-empty", "   \n  ");
        const img = makeImageNode("img-1");

        expect(
            hasConnectedNonEmptyTextNode("img-1", [textWithContent, img], [
                { id: "c1", fromNodeId: "text-1", toNodeId: "img-1" },
            ]),
        ).toBe(true);

        expect(
            hasConnectedNonEmptyTextNode("img-1", [textEmpty, img], [
                { id: "c2", fromNodeId: "text-empty", toNodeId: "img-1" },
            ]),
        ).toBe(false);

        expect(hasConnectedNonEmptyTextNode("img-1", [textWithContent, img], [])).toBe(false);
    });

    test("buildNodeGenerationContext composes [upstreamText, basePrompt] without leading blank lines", () => {
        const textNode = makeTextNode("text-1", "一只橘猫坐在窗台晒太阳");
        const imgEmptyPrompt = makeImageNode("img-1", "");
        const connections: CanvasConnection[] = [{ id: "c1", fromNodeId: "text-1", toNodeId: "img-1" }];

        const ctxEmpty = buildNodeGenerationContext("img-1", [textNode, imgEmptyPrompt], connections, "", []);
        expect(ctxEmpty.prompt).toBe("一只橘猫坐在窗台晒太阳");

        const ctxWhitespace = buildNodeGenerationContext("img-1", [textNode, imgEmptyPrompt], connections, "   ", []);
        expect(ctxWhitespace.prompt).toBe("一只橘猫坐在窗台晒太阳");

        const ctxSupplement = buildNodeGenerationContext(
            "img-1",
            [textNode, imgEmptyPrompt],
            connections,
            "补充电影感暖光与浅景深",
            [],
        );
        expect(ctxSupplement.prompt).toBe("一只橘猫坐在窗台晒太阳\n\n补充电影感暖光与浅景深");
    });

    test("promptPlaceholder returns upstream text hint when image node has connected text", () => {
        expect(promptPlaceholder("image", false, false, false, true)).toBe(
            "已接入上游文本提示词，可直接生成或补充指令",
        );
        expect(promptPlaceholder("image", false, false, false, false)).toBe("描述要生成的图片内容");
    });

    test("image prompt panel enables submit button and shows upstream placeholder when connected to non-empty text node", () => {
        const textNode = makeTextNode("text-1", "赛博朋克雨夜霓虹街道");
        const imgNode = makeImageNode("img-1", "");
        const html = renderPanelHtml({
            node: imgNode,
            referenceNodes: [textNode, imgNode],
            referenceConnections: [{ id: "c1", fromNodeId: "text-1", toNodeId: "img-1" }],
        });

        expect(html).toContain("已接入上游文本提示词，可直接生成或补充指令");
        const submitMatch = html.match(/<button[^>]*canvas-node-composer-submit[^>]*>/);
        expect(submitMatch).not.toBeNull();
        expect(submitMatch![0]).not.toContain("disabled");
    });

    test("image prompt panel keeps submit button disabled when connected text node is empty", () => {
        const emptyTextNode = makeTextNode("text-empty", "   ");
        const imgNode = makeImageNode("img-1", "");
        const html = renderPanelHtml({
            node: imgNode,
            referenceNodes: [emptyTextNode, imgNode],
            referenceConnections: [{ id: "c1", fromNodeId: "text-empty", toNodeId: "img-1" }],
        });

        expect(html).not.toContain("已接入上游文本提示词，可直接生成或补充指令");
        const submitMatch = html.match(/<button[^>]*canvas-node-composer-submit[^>]*>/);
        expect(submitMatch).not.toBeNull();
        expect(submitMatch![0]).toContain("disabled");
    });
});
