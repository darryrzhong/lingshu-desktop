import assert from "node:assert/strict";
import test from "node:test";

import { streamLingshuImageReversePrompt } from "./lingshu";
import { ApiError } from "./request";

function makeSSEStream(chunks: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
        },
    });
}

test("streamLingshuImageReversePrompt streams deltas and resolves final done payload", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> | null = null;
    const deltas: string[] = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        return new Response(
            makeSSEStream([
                'event: delta\ndata: {"text":"电影级光影，"}\n\n',
                'event: delta\ndata: {"text":"赛博朋克雨夜霓虹街景"}\n\n',
                'event: done\ndata: {"text":"电影级光影，赛博朋克雨夜霓虹街景","model":"gpt-6.2-sol","providerId":"codex-n"}\n\n',
            ]),
            {
                status: 200,
                headers: { "Content-Type": "text/event-stream; charset=utf-8" },
            },
        );
    }) as typeof fetch;

    const done = await streamLingshuImageReversePrompt(
        {
            providerId: "codex-n",
            model: "gpt-6.2-sol",
            resourceId: "res_abc123",
            language: "zh",
        },
        {
            fetchImpl,
            onDelta: (delta) => deltas.push(delta),
        },
    );

    assert.ok(capturedUrl.includes("/workspace/lingshu/image/reverse-prompt"));
    assert.deepEqual(capturedBody, {
        providerId: "codex-n",
        model: "gpt-6.2-sol",
        resourceId: "res_abc123",
        language: "zh",
    });
    assert.deepEqual(deltas, ["电影级光影，", "赛博朋克雨夜霓虹街景"]);
    assert.equal(done.text, "电影级光影，赛博朋克雨夜霓虹街景");
    assert.equal(done.providerId, "codex-n");
    assert.equal(done.model, "gpt-6.2-sol");
});

test("streamLingshuImageReversePrompt throws ApiError when SSE emits vision_not_supported", async () => {
    const fetchImpl = (async () =>
        new Response(
            makeSSEStream([
                'event: error\ndata: {"code":"vision_not_supported","message":"当前所选模型可能不支持识图，请切换支持视觉理解的模型后重试","httpStatus":400}\n\n',
            ]),
            {
                status: 200,
                headers: { "Content-Type": "text/event-stream; charset=utf-8" },
            },
        )) as typeof fetch;

    let caught: unknown;
    try {
        await streamLingshuImageReversePrompt({ model: "text-only", resourceId: "res_1" }, { fetchImpl });
    } catch (err) {
        caught = err;
    }
    assert.ok(caught instanceof ApiError);
    assert.equal(caught.reason, "vision_not_supported");
    assert.ok(caught.message.includes("不支持识图"));
});

test("streamLingshuImageReversePrompt throws ApiError on preflight HTTP 404 responses", async () => {
    const fetchImpl = (async () =>
        new Response(JSON.stringify({ code: 404, msg: "未找到对应的本地图片资源", reason: "not_found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

    let caught: unknown;
    try {
        await streamLingshuImageReversePrompt({ model: "gpt-6.2-sol", resourceId: "res_missing" }, { fetchImpl });
    } catch (err) {
        caught = err;
    }
    assert.ok(caught instanceof ApiError);
    assert.equal(caught.status, 404);
    assert.ok(caught.message.includes("未找到对应的本地图片资源"));
});

test("streamLingshuImageReversePrompt rejects empty model or empty resourceId before issuing request", async () => {
    await assert.rejects(
        () => streamLingshuImageReversePrompt({ model: "  ", resourceId: "res_1" }),
        /模型/,
    );
    await assert.rejects(
        () => streamLingshuImageReversePrompt({ model: "gpt-6.2-sol", resourceId: " " }),
        /资源 ID/,
    );
});
