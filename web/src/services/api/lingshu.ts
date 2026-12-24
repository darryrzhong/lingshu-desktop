import { ApiError, apiBaseURL, apiClient, http, type BackendEnvelope, type HttpRequestConfig } from "./request";
import {
    LINGSHU_AUTO_MODEL_OPTION,
    type LingshuModelOption,
} from "@/lib/lingshu-image-settings";

export type LingshuIssue = {
    code: string;
    scope: "provider" | "config" | "dataDir" | string;
    severity: "error" | "warning" | string;
    message: string;
};

export type LingshuProviderAdapter = "openai";

export type LingshuProviderSummary = {
    providerId: string;
    name: string;
    adapter: LingshuProviderAdapter | string;
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyMasked: string;
    isActive: boolean;
    imageEnabled?: boolean;
    textEnabled?: boolean;
    enabledImageModels?: string[] | null;
    enabledTextModels?: string[] | null;
};

export type LingshuStatus = {
    ready: boolean;
    activeProviderId: string;
    providers: LingshuProviderSummary[];
    dataDir?: string;
    issues?: LingshuIssue[];
};

export type LingshuProvidersResponse = {
    activeProviderId: string;
    providers: LingshuProviderSummary[];
};

export type LingshuProviderInput = {
    providerId?: string;
    name: string;
    adapter?: LingshuProviderAdapter | string;
    baseUrl: string;
    apiKey?: string | null;
};

export type LingshuProviderMutationResponse = {
    provider?: LingshuProviderSummary;
    deletedProviderId?: string;
    activeProviderId: string;
    providers: LingshuProviderSummary[];
    status: LingshuStatus;
};

export type LingshuProviderSecretResponse = {
    providerId: string;
    apiKey: string;
};

export type LingshuProviderTestInput = {
    providerId?: string;
    adapter?: LingshuProviderAdapter | string;
    baseUrl?: string;
    apiKey?: string | null;
    timeout?: string;
};

export type LingshuProviderTestResult = {
    ok: boolean;
    providerId?: string;
    baseUrl: string;
    latencyMs: number;
    models: LingshuModelItem[];
    totalDiscovered: number;
    filteredCount: number;
    error?: string;
    errorCode?: string;
    httpStatus?: number;
};

export type LingshuDeclaredCapabilities = {
    generate?: boolean;
    edit?: boolean;
    qualities?: string[];
    formats?: string[];
    backgrounds?: string[];
    complexities?: string[];
    markup?: boolean;
    maxImages?: number;
    maxInputs?: number;
    customSize?: boolean;
    mask?: boolean;
    verified?: string[];
};

export type LingshuModelItem = {
    id: string;
    label?: string;
    isAuto?: boolean;
    verification?: string;
    declaredCapabilities?: LingshuDeclaredCapabilities;
};

export type LingshuModelsResponse = {
    schemaVersion: number;
    providerId?: string;
    defaultModel?: string;
    imageEnabled?: boolean;
    models: LingshuModelItem[];
    totalDiscovered?: number;
    filteredCount?: number;
};

export type LingshuTextModelItem = {
    id: string;
    label?: string;
};

export type LingshuProviderModelsSnapshot = {
    providerId: string;
    providerName: string;
    imageEnabled: boolean;
    textEnabled: boolean;
    enabledImageModels?: string[] | null;
    enabledTextModels?: string[] | null;
    discoveredImageModels: LingshuModelItem[];
    discoveredTextModels: LingshuTextModelItem[];
    totalDiscovered: number;
    fetchOk: boolean;
    fetchError?: string;
};

export type LingshuProviderModelsUpdateInput = {
    imageEnabled: boolean;
    textEnabled: boolean;
    enabledImageModels: string[] | null;
    enabledTextModels: string[] | null;
};

export type LingshuTextModelGroup = {
    providerId: string;
    providerName: string;
    isActive: boolean;
    ok: boolean;
    models: LingshuTextModelItem[];
    totalDiscovered?: number;
    filteredCount?: number;
    error?: string;
};

export type LingshuTextModelsResponse = {
    activeProviderId: string;
    groups: LingshuTextModelGroup[];
};

export type LingshuTextPolishMode = "generate" | "polish";

export type LingshuTextPolishPayload = {
    providerId?: string;
    model: string;
    mode?: LingshuTextPolishMode;
    currentText?: string;
    instruction: string;
};

export type LingshuImageReversePromptLanguage = "zh" | "en";

export type LingshuImageReversePromptPayload = {
    providerId?: string;
    model: string;
    resourceId: string;
    language?: LingshuImageReversePromptLanguage;
    instruction?: string;
};

export type LingshuTextPolishUsage = {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
};

export type LingshuTextPolishDoneEvent = {
    text: string;
    model?: string;
    providerId?: string;
    usage?: LingshuTextPolishUsage;
};

export type StreamLingshuTextPolishOptions = {
    signal?: AbortSignal;
    onDelta?: (delta: string, accumulated: string) => void;
    fetchImpl?: typeof fetch;
};

export type LingshuTokenUsage = {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    totalTokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    reasoning_tokens?: number;
    total_tokens?: number;
    inputTokensDetails?: Record<string, unknown> | null;
    outputTokensDetails?: Record<string, unknown> | null;
};

export type LingshuErrorInfo = {
    code?: string;
    message?: string;
    httpStatus?: number;
    requestId?: string;
};

export type LingshuDiagnostic = {
    code?: string;
    message?: string;
    httpStatus?: number;
    requestId?: string;
};

export type LingshuModelSelection = {
    status?: string;
    scene?: string;
    model?: string;
    mainModel?: string;
    main_model?: string;
    responseModel?: string;
    response_model?: string;
    requestId?: string;
    request_id?: string;
    upstreamId?: string;
    upstream_id?: string;
    usage?: LingshuTokenUsage | null;
    error?: LingshuErrorInfo | null;
};

export type LingshuSvgUsage = {
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    totalTokens?: number;
};

export type LingshuServiceSettings = {
    size?: string;
    quality?: string;
    outputFormat?: string;
    complexity?: string;
    frameCount?: number;
    frameDurationMs?: number;
    svgUsage?: LingshuSvgUsage;
};

export type LingshuAnimationInfo = {
    frameCount?: number;
    delaysMs?: number[];
    durationMs?: number;
    loopCount?: number;
    disposal?: number[];
};

export type LingshuVectorCanvas = {
    width?: number;
    height?: number;
    viewBox?: number[];
};

export type LingshuTaskOutputItem = {
    index: number;
    path?: string;
    sha256?: string;
    format?: string;
    width?: number;
    height?: number;
    bytes?: number;
    resourceId?: string;
    storageKey?: string;
    url?: string;
    mimeType?: string;
    lingshuTaskId?: string;
    serviceSettings?: LingshuServiceSettings;
    animation?: LingshuAnimationInfo;
    vectorCanvas?: LingshuVectorCanvas;
};

export type LingshuAttempt = {
    index: number;
    requestN?: number;
    status?: string;
    completionBasis?: string;
    completion_basis?: string;
    diagnostics?: LingshuDiagnostic[];
    requestId?: string;
    request_id?: string;
    responseModel?: string;
    response_model?: string;
    mainResponseModel?: string;
    main_response_model?: string;
    upstreamId?: string;
    revisedPrompts?: string[];
    revised_prompts?: string[];
    usage?: LingshuTokenUsage | null;
    imageToolUsage?: LingshuTokenUsage | null;
    image_tool_usage?: LingshuTokenUsage | null;
    toolSettings?: Array<Record<string, unknown>>;
    error?: LingshuErrorInfo | null;
};

export type LingshuReceivedImage = {
    index?: number;
    path?: string;
    format?: string;
    width?: number;
    height?: number;
    sha256?: string;
};

export type LingshuFailureItem = {
    index: number;
    error?: LingshuErrorInfo | null;
    receivedImage?: LingshuReceivedImage | null;
};

export type LingshuTaskParameters = {
    apiMode?: string;
    mainModel?: string;
    model?: string;
    promptMode?: string;
    aspectRatio?: string;
    orientation?: string;
    resolution?: string;
    size?: string;
    quality?: string;
    n?: number;
    outputFormat?: string;
    background?: string;
    moderation?: string;
    complexity?: string;
    frameCount?: number;
    frameDurationMs?: number;
    timeout?: string;
};

export type LingshuTaskRecord = {
    schemaVersion?: number;
    taskId?: string;
    createdAt?: string;
    updatedAt?: string;
    operation?: string;
    status?: string;
    providerId?: string;
    provider?: {
        baseUrl?: string;
        adapter?: string;
    };
    requestModel?: string;
    responseModel?: string;
    mainResponseModel?: string;
    prompt?: string;
    submittedPrompt?: string;
    instructions?: string;
    explicitParameters?: Record<string, unknown>;
    parameters?: LingshuTaskParameters;
    modelSelection?: LingshuModelSelection | null;
    inputs?: Array<Record<string, unknown>>;
    markup?: Record<string, unknown> | null;
    outputs?: LingshuTaskOutputItem[];
    parentTask?: string;
    requestId?: string;
    upstreamId?: string;
    usage?: LingshuTokenUsage | null;
    imageToolUsage?: LingshuTokenUsage | null;
    attempts?: LingshuAttempt[];
    failures?: LingshuFailureItem[];
    error?: LingshuErrorInfo | null;
    notice?: string;
};

export type LingshuTaskShowResponse = {
    schemaVersion: number;
    command: string;
    status: string;
    taskId: string;
    notice?: string;
    outputs?: LingshuTaskOutputItem[];
    task?: LingshuTaskRecord;
};

export type LingshuTaskExportOutput = {
    index: number;
    path: string;
    sha256?: string;
    format?: string;
    width?: number;
    height?: number;
};

export type LingshuTaskExportResponse = {
    schemaVersion: number;
    command: string;
    status: string;
    taskId: string;
    outputs: LingshuTaskExportOutput[];
};

export type LingshuTaskResultPayload = {
    provider?: string;
    lingshuStatus?: "succeeded" | "partial" | "failed" | "unknown" | string;
    lingshuTaskId?: string;
    providerId?: string;
    operation?: string;
    requestModel?: string;
    responseModel?: string;
    mainResponseModel?: string;
    modelSelection?: LingshuModelSelection | null;
    revisedPrompts?: string[];
    usage?: LingshuTokenUsage | null;
    imageToolUsage?: LingshuTokenUsage | null;
    attempts?: LingshuAttempt[];
    failures?: LingshuFailureItem[];
    notice?: string;
    noAutoRetry?: boolean;
    error?: LingshuErrorInfo | string | null;
    images?: LingshuTaskOutputItem[];
};

export type LingshuTaskTrace = {
    taskId: string;
    status?: string;
    providerId?: string;
    operation?: string;
    requestModel?: string;
    responseModel?: string;
    mainResponseModel?: string;
    modelSelection?: LingshuModelSelection | null;
    revisedPrompts?: string[];
    usage?: LingshuTokenUsage | null;
    imageToolUsage?: LingshuTokenUsage | null;
    completionBasis?: string[];
    diagnostics?: LingshuDiagnostic[];
    attempts?: LingshuAttempt[];
    failures?: LingshuFailureItem[];
    notice?: string;
    noAutoRetry?: boolean;
    outputIndex?: number;
};

const LINGSHU_STATUS_TIMEOUT_MS = 15_000;
const LINGSHU_PROVIDERS_TIMEOUT_MS = 15_000;
const LINGSHU_MODELS_TIMEOUT_MS = 35_000;
const LINGSHU_TASK_DETAIL_TIMEOUT_MS = 15_000;
const LINGSHU_EXPORT_TIMEOUT_MS = 30_000;

export async function getLingshuStatus(signal?: AbortSignal): Promise<LingshuStatus> {
    return http.get<LingshuStatus>("/workspace/lingshu/status", {
        signal,
        timeout: LINGSHU_STATUS_TIMEOUT_MS,
    });
}

export async function listLingshuProviders(signal?: AbortSignal): Promise<LingshuProvidersResponse> {
    return http.get<LingshuProvidersResponse>("/workspace/lingshu/providers", {
        signal,
        timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
    });
}

export async function createLingshuProvider(
    input: LingshuProviderInput,
    signal?: AbortSignal,
): Promise<LingshuProviderMutationResponse> {
    const payload: Record<string, unknown> = {
        name: input.name.trim(),
        adapter: (input.adapter || "openai").trim() || "openai",
        baseUrl: input.baseUrl.trim(),
        apiKey: typeof input.apiKey === "string" ? input.apiKey.trim() : "",
    };
    if (input.providerId?.trim()) {
        payload.providerId = input.providerId.trim();
    }
    return http.post<LingshuProviderMutationResponse>("/workspace/lingshu/providers", payload, {
        signal,
        timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
    });
}

export async function updateLingshuProvider(
    providerId: string,
    input: LingshuProviderInput,
    signal?: AbortSignal,
): Promise<LingshuProviderMutationResponse> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    const payload: Record<string, unknown> = {
        name: input.name.trim(),
        adapter: (input.adapter || "openai").trim() || "openai",
        baseUrl: input.baseUrl.trim(),
    };
    if (input.apiKey !== undefined && input.apiKey !== null) {
        payload.apiKey = input.apiKey.trim();
    }
    return http.put<LingshuProviderMutationResponse>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}`,
        payload,
        {
            signal,
            timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
        },
    );
}

export async function deleteLingshuProvider(
    providerId: string,
    signal?: AbortSignal,
): Promise<LingshuProviderMutationResponse> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    return http.delete<LingshuProviderMutationResponse>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}`,
        {
            signal,
            timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
        },
    );
}

export async function activateLingshuProvider(
    providerId: string,
    signal?: AbortSignal,
): Promise<LingshuProviderMutationResponse> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    return http.post<LingshuProviderMutationResponse>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}/activate`,
        undefined,
        {
            signal,
            timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
        },
    );
}

export async function revealLingshuProviderSecret(
    providerId: string,
    signal?: AbortSignal,
): Promise<LingshuProviderSecretResponse> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    return http.get<LingshuProviderSecretResponse>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}/secret`,
        {
            signal,
            timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
        },
    );
}

export async function getLingshuProviderModels(
    providerId: string,
    signal?: AbortSignal,
): Promise<LingshuProviderModelsSnapshot> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    return http.get<LingshuProviderModelsSnapshot>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}/models`,
        {
            signal,
            timeout: LINGSHU_MODELS_TIMEOUT_MS,
        },
    );
}

export async function updateLingshuProviderModels(
    providerId: string,
    input: LingshuProviderModelsUpdateInput,
    signal?: AbortSignal,
): Promise<LingshuProviderMutationResponse> {
    const cleanId = providerId.trim();
    if (!cleanId) throw new Error("缺少服务商 ID");
    return http.put<LingshuProviderMutationResponse>(
        `/workspace/lingshu/providers/${encodeURIComponent(cleanId)}/models`,
        {
            imageEnabled: input.imageEnabled,
            textEnabled: input.textEnabled,
            enabledImageModels: input.enabledImageModels,
            enabledTextModels: input.enabledTextModels,
        },
        {
            signal,
            timeout: LINGSHU_PROVIDERS_TIMEOUT_MS,
        },
    );
}

export async function testLingshuProvider(
    input: LingshuProviderTestInput,
    signal?: AbortSignal,
): Promise<LingshuProviderTestResult> {
    const payload: Record<string, unknown> = {};
    if (input.providerId?.trim()) payload.providerId = input.providerId.trim();
    if (input.adapter?.trim()) payload.adapter = input.adapter.trim();
    if (input.baseUrl?.trim()) payload.baseUrl = input.baseUrl.trim();
    if (typeof input.apiKey === "string" && input.apiKey.trim()) {
        payload.apiKey = input.apiKey.trim();
    }
    if (input.timeout?.trim()) payload.timeout = input.timeout.trim();
    return http.post<LingshuProviderTestResult>("/workspace/lingshu/providers/test", payload, {
        signal,
        timeout: LINGSHU_MODELS_TIMEOUT_MS,
    });
}

export async function listLingshuModels(
    options?: { providerId?: string; timeout?: string },
    signal?: AbortSignal,
): Promise<LingshuModelsResponse> {
    const params: Record<string, string> = {};
    if (options?.providerId?.trim()) params.providerId = options.providerId.trim();
    if (options?.timeout?.trim()) params.timeout = options.timeout.trim();
    const config: HttpRequestConfig = {
        signal,
        timeout: LINGSHU_MODELS_TIMEOUT_MS,
        ...(Object.keys(params).length ? { params } : {}),
    };
    return http.get<LingshuModelsResponse>("/workspace/lingshu/models", config);
}

export async function fetchLingshuTextModels(
    providerId?: string,
    signal?: AbortSignal,
): Promise<LingshuTextModelsResponse> {
    const cleanId = providerId?.trim();
    const config: HttpRequestConfig = {
        signal,
        timeout: LINGSHU_MODELS_TIMEOUT_MS,
        ...(cleanId ? { params: { providerId: cleanId } } : {}),
    };
    return http.get<LingshuTextModelsResponse>("/workspace/lingshu/text-models", config);
}

function buildDesktopFetchHeaders(extra: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    const desktopToken = apiClient.defaults.headers.common["X-Desktop-Token"];
    if (typeof desktopToken === "string" && desktopToken.trim()) {
        headers["X-Desktop-Token"] = desktopToken;
    }
    const uiBootstrapToken = apiClient.defaults.headers.common["X-Beeftv-UI-Bootstrap"];
    if (typeof uiBootstrapToken === "string" && uiBootstrapToken.trim()) {
        headers["X-Beeftv-UI-Bootstrap"] = uiBootstrapToken;
    }
    return headers;
}

async function parseStreamHttpError(response: Response, actionLabel = "文本润色"): Promise<ApiError> {
    const fallbackMessage =
        response.status === 400
            ? "请求参数无效"
            : response.status === 404
              ? "所选服务商或本地图片资源不存在"
              : response.status === 409
                ? "服务商配置文件损坏，请前往设置页修复"
                : `${actionLabel}请求失败（HTTP ${response.status}）`;
    try {
        const text = await response.text();
        if (!text.trim()) {
            return new ApiError(fallbackMessage, { status: response.status });
        }
        const parsed = JSON.parse(text) as Partial<BackendEnvelope<unknown>> & {
            message?: string;
            error?: string | { message?: string; code?: string };
        };
        const msg =
            (typeof parsed.msg === "string" && parsed.msg.trim()) ||
            (typeof parsed.message === "string" && parsed.message.trim()) ||
            (typeof parsed.error === "string" && parsed.error.trim()) ||
            (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string" && parsed.error.message.trim()) ||
            fallbackMessage;
        const reason =
            (typeof parsed.reason === "string" && parsed.reason) ||
            (parsed.error && typeof parsed.error === "object" && typeof parsed.error.code === "string" ? parsed.error.code : undefined);
        return new ApiError(msg, {
            status: response.status,
            code: typeof parsed.code === "number" ? parsed.code : undefined,
            reason,
        });
    } catch {
        return new ApiError(fallbackMessage, { status: response.status });
    }
}

async function streamLingshuPromptSSE(
    endpointPath: string,
    body: Record<string, unknown>,
    meta: { model: string; providerId?: string; actionLabel: string },
    options?: StreamLingshuTextPolishOptions,
): Promise<LingshuTextPolishDoneEvent> {
    const base = String(apiBaseURL || "/api").replace(/\/+$/u, "");
    const url = `${base}${endpointPath}`;
    const fetchFn = options?.fetchImpl ?? fetch;

    const response = await fetchFn(url, {
        method: "POST",
        headers: buildDesktopFetchHeaders({
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        }),
        body: JSON.stringify(body),
        credentials: "include",
        signal: options?.signal,
    });

    if (!response.ok) {
        throw await parseStreamHttpError(response, meta.actionLabel);
    }
    if (!response.body) {
        throw new Error("服务端未返回可读的流式响应");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let accumulated = "";
    let doneResult: LingshuTextPolishDoneEvent | null = null;

    const processFrame = (rawFrame: string) => {
        const trimmed = rawFrame.trim();
        if (!trimmed) return;
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of rawFrame.split("\n")) {
            if (!line || line.startsWith(":")) continue;
            if (line.startsWith("event:")) {
                eventName = line.slice("event:".length).trim() || "message";
            } else if (line.startsWith("data:")) {
                const rawVal = line.slice("data:".length);
                dataLines.push(rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal);
            }
        }
        if (!dataLines.length) return;
        const dataStr = dataLines.join("\n");
        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(dataStr) as Record<string, unknown>;
        } catch {
            if (eventName === "delta") {
                accumulated += dataStr;
                options?.onDelta?.(dataStr, accumulated);
            }
            return;
        }
        if (eventName === "delta") {
            const chunk = typeof parsed.text === "string" ? parsed.text : "";
            if (chunk) {
                accumulated += chunk;
                options?.onDelta?.(chunk, accumulated);
            }
            return;
        }
        if (eventName === "done") {
            const finalText = typeof parsed.text === "string" && parsed.text ? parsed.text : accumulated;
            doneResult = {
                text: finalText,
                model: typeof parsed.model === "string" ? parsed.model : meta.model,
                providerId: typeof parsed.providerId === "string" ? parsed.providerId : meta.providerId,
                usage:
                    parsed.usage && typeof parsed.usage === "object" && !Array.isArray(parsed.usage)
                        ? (parsed.usage as LingshuTextPolishUsage)
                        : undefined,
            };
            return;
        }
        if (eventName === "error") {
            const message =
                (typeof parsed.message === "string" && parsed.message.trim()) ||
                (typeof parsed.error === "string" && parsed.error.trim()) ||
                `${meta.actionLabel}失败`;
            const code = typeof parsed.code === "string" ? parsed.code : undefined;
            const httpStatus = typeof parsed.httpStatus === "number" ? parsed.httpStatus : undefined;
            throw new ApiError(message, { status: httpStatus, reason: code });
        }
    };

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
                buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
                let separatorIndex = buffer.indexOf("\n\n");
                while (separatorIndex !== -1) {
                    const frame = buffer.slice(0, separatorIndex);
                    buffer = buffer.slice(separatorIndex + 2);
                    processFrame(frame);
                    separatorIndex = buffer.indexOf("\n\n");
                }
            }
        }
        buffer += decoder.decode().replace(/\r\n/g, "\n");
        if (buffer.trim()) {
            for (const frame of buffer.split("\n\n")) {
                processFrame(frame);
            }
        }
    } finally {
        reader.releaseLock();
    }

    if (doneResult) return doneResult;
    if (options?.signal?.aborted) {
        throw new DOMException("请求已取消", "AbortError");
    }
    if (accumulated) {
        return {
            text: accumulated,
            model: meta.model,
            providerId: meta.providerId,
        };
    }
    throw new Error(`${meta.actionLabel}流异常中断，未收到完整结果`);
}

export async function streamLingshuTextPolish(
    payload: LingshuTextPolishPayload,
    options?: StreamLingshuTextPolishOptions,
): Promise<LingshuTextPolishDoneEvent> {
    const cleanModel = payload.model.trim();
    const cleanInstruction = payload.instruction.trim();
    if (!cleanModel) {
        throw new Error("请先选择可用的文本模型");
    }
    if (!cleanInstruction) {
        throw new Error("请输入生成或润色指令");
    }
    const cleanProviderId = payload.providerId?.trim() || undefined;
    const body: Record<string, unknown> = {
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        model: cleanModel,
        mode: payload.mode ?? (payload.currentText?.trim() ? "polish" : "generate"),
        currentText: payload.currentText ?? "",
        instruction: cleanInstruction,
    };
    return streamLingshuPromptSSE(
        "/workspace/lingshu/text/polish",
        body,
        { model: cleanModel, providerId: cleanProviderId, actionLabel: "文本润色" },
        options,
    );
}

export async function streamLingshuImageReversePrompt(
    payload: LingshuImageReversePromptPayload,
    options?: StreamLingshuTextPolishOptions,
): Promise<LingshuTextPolishDoneEvent> {
    const cleanModel = payload.model.trim();
    const cleanResourceId = payload.resourceId.trim();
    if (!cleanModel) {
        throw new Error("请先选择可用于识图的模型");
    }
    if (!cleanResourceId) {
        throw new Error("缺少图片本地资源 ID，无法反推提示词");
    }
    const cleanProviderId = payload.providerId?.trim() || undefined;
    const cleanInstruction = payload.instruction?.trim() || undefined;
    const body: Record<string, unknown> = {
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        model: cleanModel,
        resourceId: cleanResourceId,
        language: payload.language || "zh",
        ...(cleanInstruction ? { instruction: cleanInstruction } : {}),
    };
    return streamLingshuPromptSSE(
        "/workspace/lingshu/image/reverse-prompt",
        body,
        { model: cleanModel, providerId: cleanProviderId, actionLabel: "图片反推提示词" },
        options,
    );
}

export async function getLingshuTaskDetail(
    taskId: string,
    signal?: AbortSignal,
): Promise<LingshuTaskShowResponse> {
    const cleanId = taskId.trim();
    if (!cleanId) throw new Error("缺少灵枢任务 ID");
    return http.get<LingshuTaskShowResponse>(
        `/workspace/lingshu/tasks/${encodeURIComponent(cleanId)}`,
        {
            signal,
            timeout: LINGSHU_TASK_DETAIL_TIMEOUT_MS,
        },
    );
}

export async function exportLingshuTask(
    taskId: string,
    index: number | undefined,
    targetDir: string,
    signal?: AbortSignal,
): Promise<LingshuTaskExportResponse> {
    const cleanId = taskId.trim();
    const cleanDir = targetDir.trim();
    if (!cleanId) throw new Error("缺少灵枢任务 ID");
    if (!cleanDir) throw new Error("请指定导出目标目录");
    const body: { targetDir: string; index?: number } = { targetDir: cleanDir };
    if (typeof index === "number" && Number.isInteger(index) && index > 0) {
        body.index = index;
    }
    return http.post<LingshuTaskExportResponse>(
        `/workspace/lingshu/tasks/${encodeURIComponent(cleanId)}/export`,
        body,
        {
            signal,
            timeout: LINGSHU_EXPORT_TIMEOUT_MS,
        },
    );
}

function isDeclaredImageModelItem(item?: LingshuModelItem | null): boolean {
    const caps = item?.declaredCapabilities;
    if (!caps) return false;
    if (caps.generate === true || caps.edit === true) return true;
    if (caps.generate === false && caps.edit === false) return false;
    return Boolean((caps.qualities && caps.qualities.length > 0) || (caps.formats && caps.formats.length > 0));
}

function lingshuModelSortRank(id: string): number {
    switch (id.trim().toLowerCase()) {
        case "auto":
            return 0;
        case "gpt-image-2.6-flare":
            return 10;
        case "gpt-image-2.6-sunburst":
            return 20;
        case "gpt-image-2.5-flare":
            return 30;
        case "gpt-image-2.5-sunburst":
            return 40;
        case "gpt-image-2":
            return 50;
        default:
            return 100;
    }
}

export function toLingshuModelOptions(response?: LingshuModelsResponse | null): LingshuModelOption[] {
    const raw = response?.models ?? [];
    const seen = new Set<string>();
    const options: LingshuModelOption[] = [];
    for (const item of raw) {
        const id = String(item?.id || "").trim();
        if (!id) continue;
        const isAuto = Boolean(item.isAuto || id.toLowerCase() === "auto");
        const normalizedKey = isAuto ? "auto" : id.toLowerCase();
        if (seen.has(normalizedKey)) continue;
        if (!isAuto && !isDeclaredImageModelItem(item) && item.verification !== "unverified") continue;
        seen.add(normalizedKey);
        const caps = item.declaredCapabilities;
        options.push({
            id: isAuto ? "auto" : id,
            label: isAuto ? "Auto 自动选模（默认）" : item.label?.trim() || id,
            isAuto,
            availableOnline: !isAuto,
            verifiedStatus: item.verification,
            qualities: caps?.qualities?.length ? caps.qualities : isAuto ? LINGSHU_AUTO_MODEL_OPTION.qualities : [],
            formats: caps?.formats?.length ? caps.formats : isAuto ? LINGSHU_AUTO_MODEL_OPTION.formats : [],
            complexities: caps?.complexities,
            markup: caps?.markup,
            maxImages: caps?.maxImages,
            maxInputs: caps?.maxInputs,
        });
    }
    if (!seen.has("auto")) {
        options.unshift(LINGSHU_AUTO_MODEL_OPTION);
    }
    return options
        .map((option, index) => ({ option, index, rank: lingshuModelSortRank(option.id) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map((entry) => entry.option);
}

export function parseLingshuTaskResult(resultJson?: string | null): LingshuTaskResultPayload | null {
    const raw = typeof resultJson === "string" ? resultJson.trim() : "";
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as LingshuTaskResultPayload;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        if (parsed.provider === "lingshu" || typeof parsed.lingshuTaskId === "string" || typeof parsed.lingshuStatus === "string") {
            return parsed;
        }
        return null;
    } catch {
        return null;
    }
}

export function buildLingshuTaskTraceFromResult(
    payload: LingshuTaskResultPayload | null | undefined,
    fallback?: { taskId?: string; outputIndex?: number },
): LingshuTaskTrace | undefined {
    const taskId = payload?.lingshuTaskId?.trim() || fallback?.taskId?.trim() || "";
    if (!taskId) return undefined;
    const attempts = Array.isArray(payload?.attempts) ? payload!.attempts : [];
    const completionBasis = Array.from(
        new Set(
            attempts
                .map((item) => item.completionBasis || item.completion_basis)
                .filter((value): value is string => Boolean(value && value.trim())),
        ),
    );
    const diagnostics: LingshuDiagnostic[] = [];
    const revisedPrompts = new Set<string>(
        (payload?.revisedPrompts || []).map((item) => item.trim()).filter(Boolean),
    );
    for (const attempt of attempts) {
        for (const diag of attempt.diagnostics || []) {
            if (diag && (diag.code || diag.message)) diagnostics.push(diag);
        }
        for (const rp of attempt.revisedPrompts || attempt.revised_prompts || []) {
            if (rp && rp.trim()) revisedPrompts.add(rp.trim());
        }
    }
    return {
        taskId,
        status: payload?.lingshuStatus,
        providerId: payload?.providerId,
        operation: payload?.operation,
        requestModel: payload?.requestModel,
        responseModel: payload?.responseModel,
        mainResponseModel: payload?.mainResponseModel,
        modelSelection: payload?.modelSelection,
        revisedPrompts: revisedPrompts.size ? Array.from(revisedPrompts) : undefined,
        usage: payload?.usage,
        imageToolUsage: payload?.imageToolUsage,
        completionBasis: completionBasis.length ? completionBasis : undefined,
        diagnostics: diagnostics.length ? diagnostics : undefined,
        attempts: attempts.length ? attempts : undefined,
        failures: payload?.failures?.length ? payload.failures : undefined,
        notice: payload?.notice,
        noAutoRetry: payload?.noAutoRetry,
        ...(fallback?.outputIndex !== undefined ? { outputIndex: fallback.outputIndex } : {}),
    };
}

export function buildLingshuTaskTraceFromShow(detail: LingshuTaskShowResponse): LingshuTaskTrace {
    const task = detail.task;
    const attempts = Array.isArray(task?.attempts) ? task!.attempts : [];
    const completionBasis = Array.from(
        new Set(
            attempts
                .map((item) => item.completionBasis || item.completion_basis)
                .filter((value): value is string => Boolean(value && value.trim())),
        ),
    );
    const diagnostics: LingshuDiagnostic[] = [];
    const revisedPrompts = new Set<string>();
    for (const attempt of attempts) {
        for (const diag of attempt.diagnostics || []) {
            if (diag && (diag.code || diag.message)) diagnostics.push(diag);
        }
        for (const rp of attempt.revisedPrompts || attempt.revised_prompts || []) {
            if (rp && rp.trim()) revisedPrompts.add(rp.trim());
        }
    }
    return {
        taskId: detail.taskId || task?.taskId || "",
        status: task?.status || detail.status,
        providerId: task?.providerId,
        operation: task?.operation,
        requestModel: task?.requestModel,
        responseModel: task?.responseModel,
        mainResponseModel: task?.mainResponseModel,
        modelSelection: task?.modelSelection,
        revisedPrompts: revisedPrompts.size ? Array.from(revisedPrompts) : undefined,
        usage: task?.usage,
        imageToolUsage: task?.imageToolUsage,
        completionBasis: completionBasis.length ? completionBasis : undefined,
        diagnostics: diagnostics.length ? diagnostics : undefined,
        attempts: attempts.length ? attempts : undefined,
        failures: task?.failures?.length ? task.failures : undefined,
        notice: detail.notice || task?.notice,
        noAutoRetry: (task?.status || detail.status) === "unknown",
    };
}
