import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
    applyPromptTemplateToImageNode,
    applyPromptTemplateToTextNode,
    createPromptTemplateImageNode,
    createPromptTemplateReferenceChain,
    extractTemplateDraftFromCanvasNode,
    resolveTemplateInsertPosition,
} from "@/lib/prompt-templates/canvas-template-actions";
import {
    filterPromptTemplates,
    findRelatedPromptTemplates,
    getPromptTemplateCategoryLabel,
    getPromptTemplateOrientation,
    matchesPromptTemplateQuery,
} from "@/lib/prompt-templates/catalog-filter";
import {
    CANVAS_PROMPT_TEMPLATE_DND_TYPE,
    hasPromptTemplateDragData,
    parsePromptTemplateDndPayload,
    readPromptTemplateDragData,
    serializePromptTemplateDragPayload,
    writePromptTemplateDragData,
} from "@/lib/prompt-templates/dnd";
import { parseCanvasNavigationState } from "@/pages/canvas/canvas-navigation-focus";
import type { PromptTemplateItem } from "@/services/api/prompt-templates";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeItem(overrides: Partial<PromptTemplateItem> & { id: string }): PromptTemplateItem {
    return {
        source: "builtin",
        caseNumber: 1,
        title: "默认标题",
        prompt: "Minimal studio product lighting",
        category: "product",
        tags: ["Studio"],
        featured: false,
        favorited: false,
        thumbUrl: "/api/workspace/lingshu/prompt-templates/media/thumb/case-1.webp?v=1",
        originalUrl: "/api/workspace/lingshu/prompt-templates/media/original/case-1.webp?v=1",
        thumbWidth: 600,
        thumbHeight: 600,
        naturalWidth: 1024,
        naturalHeight: 1024,
        aspectRatio: "1:1",
        ...overrides,
    };
}

const SAMPLE_ITEMS: PromptTemplateItem[] = [
    makeItem({
        id: "builtin-550",
        caseNumber: 550,
        title: "动漫动作短片设定分镜板",
        prompt: "Anime action storyboard sheet with dynamic speedlines",
        category: "illustration",
        tags: ["Anime", "Storyboard", "Action"],
        featured: true,
        favorited: true,
        thumbWidth: 600,
        thumbHeight: 800,
        aspectRatio: "3:4",
    }),
    makeItem({
        id: "builtin-420",
        caseNumber: 420,
        title: "极简建筑摄影光影",
        prompt: "Brutalist concrete architecture in golden hour",
        category: "scene",
        tags: ["Architecture", "Minimal"],
        featured: true,
        favorited: false,
        thumbWidth: 600,
        thumbHeight: 338,
        aspectRatio: "16:9",
    }),
    makeItem({
        id: "builtin-310",
        caseNumber: 310,
        title: "复古咖啡豆包装海报",
        prompt: "Retro typography poster for specialty coffee beans",
        category: "poster",
        tags: ["Typography", "Retro", "Action"],
        featured: false,
        favorited: true,
        thumbWidth: 600,
        thumbHeight: 900,
        aspectRatio: "2:3",
    }),
    makeItem({
        id: "builtin-551",
        caseNumber: 551,
        title: "赛博朋克动漫角色设定",
        prompt: "Cyberpunk anime character sheet neon rain",
        category: "illustration",
        tags: ["Anime", "Character"],
        featured: false,
        favorited: false,
        thumbWidth: 600,
        thumbHeight: 800,
        aspectRatio: "3:4",
    }),
    makeItem({
        id: "custom-1",
        source: "custom",
        caseNumber: undefined,
        title: "我的品牌电商白底棚拍",
        prompt: "Clean luxury skincare bottle on travertine stone",
        category: "product",
        tags: ["Skincare", "Luxury"],
        featured: false,
        favorited: false,
        thumbUrl: "",
        originalUrl: "",
        thumbWidth: undefined,
        thumbHeight: undefined,
        aspectRatio: "1:1",
        updatedAt: "2026-12-24T12:00:00Z",
    }),
];

describe("prompt-templates catalog-filter", () => {
    test("matchesPromptTemplateQuery matches title, prompt, Chinese category label, tags, and #caseNumber", () => {
        const anime = SAMPLE_ITEMS[0];
        assert.equal(matchesPromptTemplateQuery(anime, "分镜板"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "speedlines"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "插画"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "storyboard"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "#550"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "550"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "anime 550"), true);
        assert.equal(matchesPromptTemplateQuery(anime, "#999"), false);
        assert.equal(matchesPromptTemplateQuery(anime, "coffee"), false);
        assert.equal(getPromptTemplateCategoryLabel("infographic"), "信息图");
    });

    test("getPromptTemplateOrientation derives portrait, square, and landscape from dimensions or aspectRatio", () => {
        assert.equal(getPromptTemplateOrientation(SAMPLE_ITEMS[0]), "portrait");
        assert.equal(getPromptTemplateOrientation(SAMPLE_ITEMS[1]), "landscape");
        assert.equal(getPromptTemplateOrientation(SAMPLE_ITEMS[4]), "square");
        assert.equal(getPromptTemplateOrientation({ aspectRatio: "9:16" }), "portrait");
        assert.equal(getPromptTemplateOrientation({ aspectRatio: "16:9" }), "landscape");
    });

    test("filterPromptTemplates filters by category, favorites, custom, orientation, and query", () => {
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { category: "favorites" }).map((i) => i.id),
            ["builtin-550", "builtin-310"],
        );
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { category: "custom" }).map((i) => i.id),
            ["custom-1"],
        );
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { category: "illustration" }).map((i) => i.id),
            ["builtin-550", "builtin-551"],
        );
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { orientation: "landscape" }).map((i) => i.id),
            ["builtin-420"],
        );
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { query: "skincare" }).map((i) => i.id),
            ["custom-1"],
        );
    });

    test("filterPromptTemplates sorts by featured vs newest deterministically", () => {
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { sort: "featured" }).map((i) => i.id),
            ["custom-1", "builtin-550", "builtin-420", "builtin-551", "builtin-310"],
        );
        assert.deepEqual(
            filterPromptTemplates(SAMPLE_ITEMS, { sort: "newest" }).map((i) => i.id),
            ["custom-1", "builtin-551", "builtin-550", "builtin-420", "builtin-310"],
        );
    });

    test("findRelatedPromptTemplates excludes target and ranks same category + overlapping tags highest", () => {
        const target = SAMPLE_ITEMS[0];
        const related = findRelatedPromptTemplates(target, SAMPLE_ITEMS, 3);
        assert.equal(related.length, 3);
        assert.equal(related.some((item) => item.id === target.id), false);
        assert.equal(related[0].id, "builtin-551");
        assert.equal(related[1].id, "builtin-310");
    });
});

describe("prompt-templates DnD payload", () => {
    test("round-trips valid template drag payload and populates DataTransfer", () => {
        const store = new Map<string, string>();
        const mockDt = {
            effectAllowed: "none" as DataTransfer["effectAllowed"],
            get types() {
                return Array.from(store.keys());
            },
            setData(type: string, value: string) {
                store.set(type, value);
            },
            getData(type: string) {
                return store.get(type) ?? "";
            },
        };

        writePromptTemplateDragData(mockDt, SAMPLE_ITEMS[0]);
        assert.equal(mockDt.effectAllowed, "copy");
        assert.equal(hasPromptTemplateDragData(mockDt), true);
        assert.equal(mockDt.getData("text/plain"), SAMPLE_ITEMS[0].prompt);

        assert.deepEqual(readPromptTemplateDragData(mockDt), {
            templateId: "builtin-550",
            title: "动漫动作短片设定分镜板",
            prompt: SAMPLE_ITEMS[0].prompt,
            aspectRatio: "3:4",
            category: "illustration",
            source: "builtin",
            thumbUrl: SAMPLE_ITEMS[0].thumbUrl,
            naturalWidth: 1024,
            naturalHeight: 1024,
        });

        const serialized = serializePromptTemplateDragPayload({
            templateId: "custom-9",
            title: "自定义",
            prompt: "A minimal logo",
        });
        assert.deepEqual(parsePromptTemplateDndPayload(serialized), {
            templateId: "custom-9",
            title: "自定义",
            prompt: "A minimal logo",
        });
    });

    test("rejects malformed or incomplete drag payloads", () => {
        assert.equal(CANVAS_PROMPT_TEMPLATE_DND_TYPE, "application/x-lingshu-prompt-template");
        assert.equal(parsePromptTemplateDndPayload(""), null);
        assert.equal(parsePromptTemplateDndPayload("{not-json"), null);
        assert.equal(parsePromptTemplateDndPayload(JSON.stringify({ templateId: "x", prompt: "   " })), null);
        assert.equal(parsePromptTemplateDndPayload(JSON.stringify({ prompt: "missing id" })), null);
        assert.equal(hasPromptTemplateDragData({ types: ["Files", "text/plain"] }), false);
    });
});

describe("canvas-template-actions & pendingTemplateIntent", () => {
    test("creates prefilled generation node and reference-chain pair with matching aspect ratio", () => {
        const genNode = createPromptTemplateImageNode({
            title: "竖版人像",
            prompt: "Editorial portrait with soft rim lighting",
            aspectRatio: "3:4",
            position: { x: 400, y: 300 },
        });
        assert.equal(genNode.type, CanvasNodeType.Image);
        assert.equal(genNode.title, "竖版人像");
        assert.equal(genNode.metadata?.prompt, "Editorial portrait with soft rim lighting");
        assert.equal(genNode.metadata?.composerContent, "Editorial portrait with soft rim lighting");
        assert.equal(genNode.metadata?.lingshuAspectRatio, "3:4");
        assert.equal(genNode.metadata?.size, "3:4");
        assert.ok(genNode.height > genNode.width);

        const chain = createPromptTemplateReferenceChain({
            title: "分镜板",
            prompt: "Anime storyboard",
            aspectRatio: "3:4",
            position: { x: 500, y: 300 },
            resource: {
                resourceId: "res-123",
                url: "/api/resources/res-123/file",
                storageKey: "resource:res-123",
                width: 1024,
                height: 1365,
                mimeType: "image/webp",
                deduplicated: false,
            },
        });
        assert.equal(chain.referenceNode.metadata?.storageKey, "resource:res-123");
        assert.equal(chain.referenceNode.metadata?.status, "success");
        assert.equal(chain.generationNode.metadata?.generationType, "edit");
        assert.equal(chain.generationNode.metadata?.prompt, "Anime storyboard");
        assert.equal(chain.connection.fromNodeId, chain.referenceNode.id);
        assert.equal(chain.connection.toNodeId, chain.generationNode.id);
        assert.ok(chain.generationNode.position.x > chain.referenceNode.position.x + chain.referenceNode.width);
    });

    test("resolveTemplateInsertPosition picks safe open area on non-empty canvas", () => {
        const existing: CanvasNodeData[] = [
            {
                id: "n1",
                type: CanvasNodeType.Image,
                title: "Existing",
                position: { x: 0, y: 0 },
                width: 400,
                height: 300,
            },
        ];
        assert.deepEqual(
            resolveTemplateInsertPosition([], { x: 100, y: 200 }, { width: 320, height: 320 }),
            { x: 100, y: 200 },
        );
        const placed = resolveTemplateInsertPosition(existing, { x: 100, y: 200 }, { width: 400, height: 300 });
        assert.ok(placed.x - 200 >= 400 + 100);
    });

    test("applyPromptTemplateToImageNode and applyPromptTemplateToTextNode preserve invariants", () => {
        const blankImg: CanvasNodeData = {
            id: "img-blank",
            type: CanvasNodeType.Image,
            title: "图片",
            position: { x: 0, y: 0 },
            width: 720,
            height: 405,
            metadata: { content: "", status: "idle" },
        };
        const updatedBlank = applyPromptTemplateToImageNode(blankImg, {
            prompt: "Portrait prompt",
            aspectRatio: "3:4",
        });
        assert.equal(updatedBlank.metadata?.prompt, "Portrait prompt");
        assert.equal(updatedBlank.metadata?.composerContent, "Portrait prompt");
        assert.equal(updatedBlank.metadata?.lingshuAspectRatio, "3:4");
        assert.ok(updatedBlank.height > updatedBlank.width);

        const filledImg: CanvasNodeData = {
            id: "img-filled",
            type: CanvasNodeType.Image,
            title: "成品图",
            position: { x: 10, y: 20 },
            width: 500,
            height: 500,
            metadata: { content: "/api/resources/r1/file", storageKey: "resource:r1", status: "success" },
        };
        const updatedFilled = applyPromptTemplateToImageNode(filledImg, {
            prompt: "New edit prompt",
            aspectRatio: "16:9",
        });
        assert.equal(updatedFilled.metadata?.prompt, "New edit prompt");
        assert.equal(updatedFilled.width, 500);
        assert.equal(updatedFilled.height, 500);

        const textNode: CanvasNodeData = {
            id: "txt-1",
            type: CanvasNodeType.Text,
            title: "文本节点",
            position: { x: 0, y: 0 },
            width: 350,
            height: 350,
            metadata: { content: "old", richText: { type: "doc" }, status: "success" },
        };
        const updatedText = applyPromptTemplateToTextNode(textNode, { prompt: "Fresh template text" });
        assert.equal(updatedText.metadata?.content, "Fresh template text");
        assert.equal(updatedText.metadata?.prompt, "Fresh template text");
        assert.equal(updatedText.metadata?.composerContent, "Fresh template text");
        assert.equal(updatedText.metadata?.richText, undefined);
    });

    test("extractTemplateDraftFromCanvasNode falls back to upstream connected text node", () => {
        const textNode: CanvasNodeData = {
            id: "t1",
            type: CanvasNodeType.Text,
            title: "提示词",
            position: { x: 0, y: 0 },
            width: 350,
            height: 350,
            metadata: { content: "Upstream cinematic prompt", status: "success" },
        };
        const imgNode: CanvasNodeData = {
            id: "i1",
            type: CanvasNodeType.Image,
            title: "夜景封面",
            position: { x: 500, y: 0 },
            width: 400,
            height: 533,
            metadata: {
                storageKey: "resource:res-cover-9",
                naturalWidth: 1200,
                naturalHeight: 1600,
                status: "success",
            },
        };
        const draft = extractTemplateDraftFromCanvasNode(
            imgNode,
            [textNode, imgNode],
            [{ id: "c1", fromNodeId: "t1", toNodeId: "i1" }],
        );
        assert.equal(draft.title, "夜景封面");
        assert.equal(draft.prompt, "Upstream cinematic prompt");
        assert.equal(draft.coverResourceId, "res-cover-9");
        assert.equal(draft.aspectRatio, "3:4");
    });

    test("parseCanvasNavigationState validates pendingTemplateIntent", () => {
        const parsed = parseCanvasNavigationState({
            pendingTemplateIntent: {
                mode: "reference_create",
                templateId: "builtin-550",
                title: "测试模板",
                prompt: "High contrast studio portrait",
                aspectRatio: "3:4",
            },
        });
        assert.deepEqual(parsed.pendingTemplateIntent, {
            mode: "reference_create",
            templateId: "builtin-550",
            title: "测试模板",
            prompt: "High contrast studio portrait",
            aspectRatio: "3:4",
        });

        assert.equal(
            parseCanvasNavigationState({
                pendingTemplateIntent: { mode: "invalid", templateId: "x", prompt: "hi" },
            }).pendingTemplateIntent,
            undefined,
        );
        assert.equal(
            parseCanvasNavigationState({
                pendingTemplateIntent: { mode: "prompt_create", templateId: "x", prompt: "   " },
            }).pendingTemplateIntent,
            undefined,
        );
    });
});
