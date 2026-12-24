import { QueryClientContext } from "@tanstack/react-query";
import { Alert, Button, Input, Select, Tag } from "antd";
import {
    AlertTriangle,
    Check,
    CheckCircle2,
    Eye,
    EyeOff,
    KeyRound,
    Loader2,
    Pencil,
    PlugZap,
    Plus,
    RefreshCw,
    Server,
    SlidersHorizontal,
    Sparkles,
    Trash2,
    X,
    XCircle,
} from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { LINGSHU_TEXT_MODELS_QUERY_KEY } from "@/components/canvas/canvas-lingshu-text-model-select";
import { invalidateCachedLingshuImageModels } from "@/components/image-settings-panel";
import { AppModal } from "@/components/ui/product/app-modal";
import { appQueryClient } from "@/lib/query-client";
import { LingshuProviderModelsModal } from "@/pages/settings/lingshu-provider-models-modal";
import {
    activateLingshuProvider,
    createLingshuProvider,
    deleteLingshuProvider,
    getLingshuProviderModels,
    getLingshuStatus,
    revealLingshuProviderSecret,
    testLingshuProvider,
    updateLingshuProvider,
    updateLingshuProviderModels,
    type LingshuProviderInput,
    type LingshuProviderModelsSnapshot,
    type LingshuProviderModelsUpdateInput,
    type LingshuProviderMutationResponse,
    type LingshuProviderSecretResponse,
    type LingshuProviderSummary,
    type LingshuProviderTestInput,
    type LingshuProviderTestResult,
    type LingshuStatus,
} from "@/services/api/lingshu";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";

export type LingshuSettingsPaneProps = {
    initialStatus?: LingshuStatus | null;
    autoFetch?: boolean;
    fetchStatus?: (signal?: AbortSignal) => Promise<LingshuStatus>;
    createProvider?: (input: LingshuProviderInput) => Promise<LingshuProviderMutationResponse>;
    updateProvider?: (providerId: string, input: LingshuProviderInput) => Promise<LingshuProviderMutationResponse>;
    deleteProvider?: (providerId: string) => Promise<LingshuProviderMutationResponse>;
    activateProvider?: (providerId: string) => Promise<LingshuProviderMutationResponse>;
    revealSecret?: (providerId: string) => Promise<LingshuProviderSecretResponse>;
    testProvider?: (input: LingshuProviderTestInput) => Promise<LingshuProviderTestResult>;
    fetchProviderModels?: (providerId: string, signal?: AbortSignal) => Promise<LingshuProviderModelsSnapshot>;
    saveProviderModels?: (
        providerId: string,
        input: LingshuProviderModelsUpdateInput,
        signal?: AbortSignal,
    ) => Promise<LingshuProviderMutationResponse>;
};

export type LingshuProviderFormState = {
    mode: "create" | "edit";
    providerId?: string;
    hasExistingApiKey: boolean;
    name: string;
    adapter: "openai";
    baseUrl: string;
    apiKey: string;
    apiKeyVisible: boolean;
    secretLoaded: boolean;
    secretDirty: boolean;
    secretLoading: boolean;
    secretError: string;
    validationError: string;
};

export type LingshuApiKeyToggleAction =
    | { kind: "fetch_secret"; providerId: string }
    | { kind: "toggle_local"; nextVisible: boolean };

const ADAPTER_OPTIONS = [{ value: "openai" as const, label: "OpenAI 兼容（openai）" }];

export function formatProviderAdapterLabel(adapter?: string): string {
    const normalized = (adapter || "openai").trim().toLowerCase();
    if (normalized === "openai") return "OpenAI 兼容";
    return adapter?.trim() || "OpenAI 兼容";
}

export function formatProviderModelStatusTag(
    kind: "image" | "text",
    enabled?: boolean,
    enabledModels?: string[] | null,
): { text: string; tone: "auto" | "whitelist" | "disabled" } {
    const prefix = kind === "image" ? "生图" : "文本";
    if (enabled === false) {
        return { text: `${prefix}：已关闭`, tone: "disabled" };
    }
    if (Array.isArray(enabledModels)) {
        return { text: `${prefix}：已启用 ${enabledModels.length} 个`, tone: "whitelist" };
    }
    return { text: `${prefix}：自动`, tone: "auto" };
}

export function createInitialProviderFormState(
    provider?: LingshuProviderSummary | null,
): LingshuProviderFormState {
    if (!provider) {
        return {
            mode: "create",
            hasExistingApiKey: false,
            name: "",
            adapter: "openai",
            baseUrl: "",
            apiKey: "",
            apiKeyVisible: false,
            secretLoaded: false,
            secretDirty: false,
            secretLoading: false,
            secretError: "",
            validationError: "",
        };
    }
    return {
        mode: "edit",
        providerId: provider.providerId,
        hasExistingApiKey: Boolean(provider.hasApiKey),
        name: provider.name || "",
        adapter: "openai",
        baseUrl: provider.baseUrl || "",
        apiKey: "",
        apiKeyVisible: false,
        secretLoaded: false,
        secretDirty: false,
        secretLoading: false,
        secretError: "",
        validationError: "",
    };
}

export function applyProviderApiKeyInputChange(
    state: LingshuProviderFormState,
    nextValue: string,
): LingshuProviderFormState {
    const nextDirty =
        state.mode === "edit"
            ? state.secretLoaded
                ? true
                : nextValue.length > 0
            : nextValue.length > 0;
    return {
        ...state,
        apiKey: nextValue,
        secretDirty: nextDirty,
        secretError: "",
        validationError: "",
    };
}

export function resolveProviderApiKeyToggleAction(
    state: LingshuProviderFormState,
): LingshuApiKeyToggleAction {
    if (
        state.mode === "edit" &&
        state.providerId &&
        state.hasExistingApiKey &&
        !state.secretLoaded &&
        !state.secretDirty
    ) {
        return { kind: "fetch_secret", providerId: state.providerId };
    }
    return { kind: "toggle_local", nextVisible: !state.apiKeyVisible };
}

export function applyRevealedProviderSecret(
    state: LingshuProviderFormState,
    plaintextKey: string,
): LingshuProviderFormState {
    return {
        ...state,
        apiKey: plaintextKey,
        apiKeyVisible: true,
        secretLoaded: true,
        secretLoading: false,
        secretError: "",
    };
}

function isValidHttpBaseUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        if (!parsed.host) return false;
        if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
        return true;
    } catch {
        return false;
    }
}

export function validateAndBuildProviderSubmitInput(
    state: LingshuProviderFormState,
): { ok: true; input: LingshuProviderInput } | { ok: false; error: string } {
    const name = state.name.trim();
    if (!name) {
        return { ok: false, error: "请输入服务商名称" };
    }
    if (name.length > 80) {
        return { ok: false, error: "服务商名称不能超过 80 个字符" };
    }
    const baseUrl = state.baseUrl.trim();
    if (!baseUrl) {
        return { ok: false, error: "请输入接口地址 Base URL" };
    }
    if (!isValidHttpBaseUrl(baseUrl)) {
        return { ok: false, error: "接口地址格式无效，请输入标准 http:// 或 https:// 地址（不含查询参数）" };
    }

    if (state.mode === "create") {
        const apiKey = state.apiKey.trim();
        if (!apiKey) {
            return { ok: false, error: "请输入 API Key" };
        }
        if (/[\r\n]/.test(apiKey)) {
            return { ok: false, error: "API Key 不能包含换行符" };
        }
        return {
            ok: true,
            input: {
                name,
                adapter: state.adapter,
                baseUrl,
                apiKey,
            },
        };
    }

    if (state.secretDirty) {
        const apiKey = state.apiKey.trim();
        if (!apiKey) {
            return { ok: false, error: "API Key 不能为空" };
        }
        if (/[\r\n]/.test(apiKey)) {
            return { ok: false, error: "API Key 不能包含换行符" };
        }
        return {
            ok: true,
            input: {
                name,
                adapter: state.adapter,
                baseUrl,
                apiKey,
            },
        };
    }

    return {
        ok: true,
        input: {
            name,
            adapter: state.adapter,
            baseUrl,
        },
    };
}

export function validateAndBuildProviderTestInput(
    state: LingshuProviderFormState,
): { ok: true; input: LingshuProviderTestInput } | { ok: false; error: string } {
    const baseUrl = state.baseUrl.trim();
    if (!baseUrl) {
        return { ok: false, error: "测试连接前请先填写接口地址 Base URL" };
    }
    if (!isValidHttpBaseUrl(baseUrl)) {
        return { ok: false, error: "接口地址格式无效，请输入标准 http:// 或 https:// 地址（不含查询参数）" };
    }

    if (state.mode === "create") {
        const apiKey = state.apiKey.trim();
        if (!apiKey) {
            return { ok: false, error: "测试连接前请先填写 API Key" };
        }
        if (/[\r\n]/.test(apiKey)) {
            return { ok: false, error: "API Key 不能包含换行符" };
        }
        return {
            ok: true,
            input: {
                adapter: state.adapter,
                baseUrl,
                apiKey,
            },
        };
    }

    if (state.secretDirty) {
        const apiKey = state.apiKey.trim();
        if (!apiKey) {
            return { ok: false, error: "已修改 API Key，测试连接前请填写有效密钥" };
        }
        if (/[\r\n]/.test(apiKey)) {
            return { ok: false, error: "API Key 不能包含换行符" };
        }
        return {
            ok: true,
            input: {
                providerId: state.providerId,
                adapter: state.adapter,
                baseUrl,
                apiKey,
            },
        };
    }

    return {
        ok: true,
        input: {
            providerId: state.providerId,
            adapter: state.adapter,
            baseUrl,
        },
    };
}

export function ProviderTestResultPanel({
    result,
    onClose,
}: {
    result: LingshuProviderTestResult;
    onClose?: () => void;
}) {
    const models = result.models ?? [];
    if (!result.ok) {
        return (
            <div
                data-testid="lingshu-provider-test-result"
                data-ok="false"
                role="status"
                className="mt-3 rounded-lg border border-red-500/30 bg-red-500/8 px-3 py-2.5 text-xs dark:border-red-400/30 dark:bg-red-500/12"
            >
                <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                        <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-500 dark:text-red-400" aria-hidden="true" />
                        <div className="min-w-0 space-y-0.5">
                            <div className="font-medium text-red-700 dark:text-red-300">
                                连接测试失败
                                {result.httpStatus ? `（HTTP ${result.httpStatus}）` : ""}
                            </div>
                            <p className="m-0 break-words text-[var(--user-ink-muted,var(--muted-foreground))]">
                                {result.error || "无法连接至该服务商，请检查接口地址与 API Key"}
                            </p>
                        </div>
                    </div>
                    {onClose ? (
                        <button
                            type="button"
                            aria-label="收起测试结果"
                            onClick={onClose}
                            className="shrink-0 rounded p-0.5 text-[var(--user-ink-muted,var(--muted-foreground))] transition-colors hover:text-[var(--user-ink,var(--foreground))]"
                        >
                            <X className="size-3.5" aria-hidden="true" />
                        </button>
                    ) : null}
                </div>
            </div>
        );
    }

    return (
        <div
            data-testid="lingshu-provider-test-result"
            data-ok="true"
            role="status"
            className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2.5 text-xs dark:border-emerald-400/30 dark:bg-emerald-500/10"
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <span className="font-medium text-emerald-800 dark:text-emerald-200">
                        连接正常 · 发现 {models.length} 个可用生图模型
                    </span>
                    {result.filteredCount > 0 ? (
                        <span className="text-[var(--user-ink-muted,var(--muted-foreground))]">
                            （已自动过滤 {result.filteredCount} 个非生图模型）
                        </span>
                    ) : null}
                    {typeof result.latencyMs === "number" && result.latencyMs > 0 ? (
                        <span className="font-mono text-[11px] text-[var(--user-ink-muted,var(--muted-foreground))]">
                            · {result.latencyMs} ms
                        </span>
                    ) : null}
                </div>
                {onClose ? (
                    <button
                        type="button"
                        aria-label="收起测试结果"
                        onClick={onClose}
                        className="shrink-0 rounded p-0.5 text-[var(--user-ink-muted,var(--muted-foreground))] transition-colors hover:text-[var(--user-ink,var(--foreground))]"
                    >
                        <X className="size-3.5" aria-hidden="true" />
                    </button>
                ) : null}
            </div>

            {models.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {models.map((model) => (
                        <Tag key={model.id} className="!m-0 font-mono text-[11px]">
                            {model.id}
                            {model.declaredCapabilities?.markup ? " · markup" : ""}
                        </Tag>
                    ))}
                </div>
            ) : (
                <p className="mt-1.5 mb-0 text-[var(--user-ink-muted,var(--muted-foreground))]">
                    接口连通正常，但暂未发现已声明生图能力的模型。
                </p>
            )}
        </div>
    );
}

export function LingshuProviderFormFields({
    state,
    onChangeName,
    onChangeAdapter,
    onChangeBaseUrl,
    onChangeApiKey,
    onToggleApiKeyVisibility,
    draftTestResult,
    onClearDraftTestResult,
}: {
    state: LingshuProviderFormState;
    onChangeName: (value: string) => void;
    onChangeAdapter: (value: "openai") => void;
    onChangeBaseUrl: (value: string) => void;
    onChangeApiKey: (value: string) => void;
    onToggleApiKeyVisibility: () => void;
    draftTestResult?: LingshuProviderTestResult | null;
    onClearDraftTestResult?: () => void;
}) {
    const apiKeyPlaceholder =
        state.mode === "edit" && state.hasExistingApiKey && !state.secretLoaded && !state.secretDirty
            ? "••••••••（未修改，点击右侧眼睛查看明文）"
            : "请输入 API Key（例如 sk-...）";

    const apiKeyHelperText =
        state.mode === "edit" && state.hasExistingApiKey
            ? state.secretDirty
                ? "保存后将替换为新的 API Key。"
                : state.secretLoaded
                    ? "已展示当前明文密钥，可直接复制或修改；再次点击眼睛可隐藏。"
                    : "留空保存将保留原密钥；点击右侧眼睛可查看或编辑明文密钥。"
            : "仅保存在本机私有目录，可点击右侧眼睛核对输入。";

    return (
        <div className="space-y-4" data-testid="lingshu-provider-form-fields">
            <div className="space-y-1.5">
                <label
                    htmlFor="lingshu-provider-name-input"
                    className="block text-xs font-medium text-[var(--user-ink,var(--foreground))]"
                >
                    服务商名称 <span className="text-red-500">*</span>
                </label>
                <Input
                    id="lingshu-provider-name-input"
                    aria-label="服务商名称"
                    placeholder="例如 Maitang XX、主力生图服务"
                    maxLength={80}
                    value={state.name}
                    onChange={(event) => onChangeName(event.target.value)}
                />
            </div>

            <div className="space-y-1.5">
                <label
                    htmlFor="lingshu-provider-adapter-select"
                    className="block text-xs font-medium text-[var(--user-ink,var(--foreground))]"
                >
                    接口协议
                </label>
                <Select
                    id="lingshu-provider-adapter-select"
                    aria-label="接口协议"
                    className="w-full"
                    value={state.adapter}
                    options={ADAPTER_OPTIONS}
                    onChange={(value) => onChangeAdapter(value)}
                />
            </div>

            <div className="space-y-1.5">
                <label
                    htmlFor="lingshu-provider-baseurl-input"
                    className="block text-xs font-medium text-[var(--user-ink,var(--foreground))]"
                >
                    接口地址 Base URL <span className="text-red-500">*</span>
                </label>
                <Input
                    id="lingshu-provider-baseurl-input"
                    aria-label="接口地址 Base URL"
                    placeholder="https://api.example.com/v1"
                    autoComplete="off"
                    spellCheck={false}
                    value={state.baseUrl}
                    onChange={(event) => onChangeBaseUrl(event.target.value)}
                />
            </div>

            <div className="space-y-1.5">
                <label
                    htmlFor="lingshu-provider-apikey-input"
                    className="block text-xs font-medium text-[var(--user-ink,var(--foreground))]"
                >
                    API Key {state.mode === "create" ? <span className="text-red-500">*</span> : null}
                </label>
                <Input
                    id="lingshu-provider-apikey-input"
                    aria-label="API Key"
                    type={state.apiKeyVisible ? "text" : "password"}
                    placeholder={apiKeyPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    value={state.apiKey}
                    onChange={(event) => onChangeApiKey(event.target.value)}
                    suffix={
                        <button
                            type="button"
                            data-testid="lingshu-apikey-toggle"
                            aria-label={state.apiKeyVisible ? "隐藏 API Key" : "显示明文 API Key"}
                            aria-pressed={state.apiKeyVisible}
                            disabled={state.secretLoading}
                            onClick={onToggleApiKeyVisibility}
                            className="inline-flex size-6 items-center justify-center rounded text-[var(--user-ink-muted,var(--muted-foreground))] transition-colors hover:text-[var(--user-ink,var(--foreground))] disabled:cursor-wait disabled:opacity-60"
                        >
                            {state.secretLoading ? (
                                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                            ) : state.apiKeyVisible ? (
                                <EyeOff className="size-4" aria-hidden="true" />
                            ) : (
                                <Eye className="size-4" aria-hidden="true" />
                            )}
                        </button>
                    }
                />
                <p className="m-0 text-xs leading-relaxed text-[var(--user-ink-muted,var(--muted-foreground))]">
                    {apiKeyHelperText}
                </p>
                {state.secretError ? (
                    <p role="alert" className="m-0 text-xs text-red-600 dark:text-red-400">
                        {state.secretError}
                    </p>
                ) : null}
            </div>

            {state.validationError ? (
                <Alert showIcon type="error" message={state.validationError} />
            ) : null}

            {draftTestResult ? (
                <ProviderTestResultPanel result={draftTestResult} onClose={onClearDraftTestResult} />
            ) : null}
        </div>
    );
}

export function LingshuSettingsPane({
    initialStatus,
    autoFetch = true,
    fetchStatus = getLingshuStatus,
    createProvider = createLingshuProvider,
    updateProvider = updateLingshuProvider,
    deleteProvider = deleteLingshuProvider,
    activateProvider = activateLingshuProvider,
    revealSecret = revealLingshuProviderSecret,
    testProvider = testLingshuProvider,
    fetchProviderModels = getLingshuProviderModels,
    saveProviderModels = updateLingshuProviderModels,
}: LingshuSettingsPaneProps = {}) {
    const queryClient = useContext(QueryClientContext) ?? appQueryClient;
    const storeStatus = useWorkspaceSettingsStore((state) => state.lingshuStatus);
    const setLingshuStatus = useWorkspaceSettingsStore((state) => state.setLingshuStatus);

    const [status, setStatus] = useState<LingshuStatus | null>(() => initialStatus ?? storeStatus);
    const [loadingStatus, setLoadingStatus] = useState(false);
    const [feedback, setFeedback] = useState<{ type: "success" | "error" | "warning" | "info"; text: string } | null>(null);

    const [activatingId, setActivatingId] = useState<string | null>(null);
    const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
    const [cardTestResults, setCardTestResults] = useState<Record<string, LingshuProviderTestResult>>({});

    // 新增 / 编辑弹窗局部状态：明文密钥仅存于此，关闭即清空，绝不写入全局 Store。
    const [formOpen, setFormOpen] = useState(false);
    const [formState, setFormState] = useState<LingshuProviderFormState>(() => createInitialProviderFormState(null));
    const [submittingForm, setSubmittingForm] = useState(false);
    const [testingDraft, setTestingDraft] = useState(false);
    const [draftTestResult, setDraftTestResult] = useState<LingshuProviderTestResult | null>(null);
    const revealSeqRef = useRef(0);

    // 模型启用管理弹窗目标服务商
    const [modelsTarget, setModelsTarget] = useState<LingshuProviderSummary | null>(null);

    // 删除二次确认弹窗状态
    const [deleteTarget, setDeleteTarget] = useState<LingshuProviderSummary | null>(null);
    const [deleting, setDeleting] = useState(false);

    useEffect(() => {
        if (initialStatus !== undefined) {
            setStatus(initialStatus);
        }
    }, [initialStatus]);

    useEffect(() => {
        if (initialStatus === undefined && storeStatus) {
            setStatus(storeStatus);
        }
    }, [initialStatus, storeStatus]);

    const loadStatus = useCallback(async (signal?: AbortSignal) => {
        setLoadingStatus(true);
        try {
            const next = await fetchStatus(signal);
            if (signal?.aborted) return;
            setStatus(next);
            setLingshuStatus(next);
        } catch (error) {
            if (signal?.aborted) return;
            setFeedback({
                type: "error",
                text: error instanceof Error ? error.message : "读取服务商配置状态失败",
            });
        } finally {
            if (!signal?.aborted) setLoadingStatus(false);
        }
    }, [fetchStatus, setLingshuStatus]);

    useEffect(() => {
        if (!autoFetch) return;
        const controller = new AbortController();
        void loadStatus(controller.signal);
        return () => controller.abort();
    }, [autoFetch, loadStatus]);

    // 卸载时主动递增请求序号，防止异步返回写入已销毁的局部状态。
    useEffect(() => {
        return () => {
            revealSeqRef.current += 1;
        };
    }, []);

    const providers = useMemo(() => status?.providers ?? [], [status]);
    const activeProvider = useMemo(() => {
        if (!providers.length) return null;
        return (
            providers.find((item) => item.isActive) ??
            (status?.activeProviderId
                ? providers.find((item) => item.providerId === status.activeProviderId) ?? null
                : null)
        );
    }, [providers, status?.activeProviderId]);

    const configIssues = useMemo(
        () => (status?.issues ?? []).filter((issue) => issue.message?.trim()),
        [status?.issues],
    );
    const hasConfigError = useMemo(
        () => configIssues.some((issue) => issue.scope === "config" || issue.code === "config_corrupt"),
        [configIssues],
    );

    const invalidateLingshuModelCaches = useCallback(() => {
        invalidateCachedLingshuImageModels();
        void queryClient.invalidateQueries({ queryKey: LINGSHU_TEXT_MODELS_QUERY_KEY });
    }, [queryClient]);

    const syncMutationStatus = useCallback(
        (res: LingshuProviderMutationResponse) => {
            if (res.status) {
                setStatus(res.status);
                setLingshuStatus(res.status);
                invalidateLingshuModelCaches();
                return;
            }
            setStatus((prev) => {
                const next: LingshuStatus = {
                    ready: Boolean(res.activeProviderId && res.providers.length > 0),
                    activeProviderId: res.activeProviderId,
                    providers: res.providers,
                    dataDir: prev?.dataDir,
                    issues: [],
                };
                setLingshuStatus(next);
                return next;
            });
            invalidateLingshuModelCaches();
        },
        [invalidateLingshuModelCaches, setLingshuStatus],
    );

    const closeFormModal = useCallback(() => {
        revealSeqRef.current += 1;
        setFormOpen(false);
        setFormState(createInitialProviderFormState(null));
        setDraftTestResult(null);
        setTestingDraft(false);
        setSubmittingForm(false);
    }, []);

    const openCreateModal = useCallback(() => {
        revealSeqRef.current += 1;
        setFormState(createInitialProviderFormState(null));
        setDraftTestResult(null);
        setFormOpen(true);
    }, []);

    const openEditModal = useCallback((provider: LingshuProviderSummary) => {
        revealSeqRef.current += 1;
        setFormState(createInitialProviderFormState(provider));
        setDraftTestResult(null);
        setFormOpen(true);
    }, []);

    const handleToggleApiKeyVisibility = useCallback(async () => {
        if (formState.secretLoading) return;
        const action = resolveProviderApiKeyToggleAction(formState);
        if (action.kind === "toggle_local") {
            setFormState((prev) => ({ ...prev, apiKeyVisible: action.nextVisible, secretError: "" }));
            return;
        }
        const seq = ++revealSeqRef.current;
        setFormState((prev) => ({ ...prev, secretLoading: true, secretError: "" }));
        try {
            const response = await revealSecret(action.providerId);
            if (revealSeqRef.current !== seq) return;
            setFormState((prev) => applyRevealedProviderSecret(prev, response.apiKey));
        } catch (error) {
            if (revealSeqRef.current !== seq) return;
            setFormState((prev) => ({
                ...prev,
                secretLoading: false,
                secretError: error instanceof Error ? error.message : "读取明文 API Key 失败",
            }));
        }
    }, [formState, revealSecret]);

    const handleTestDraft = useCallback(async () => {
        if (testingDraft) return;
        const built = validateAndBuildProviderTestInput(formState);
        if (!built.ok) {
            setFormState((prev) => ({ ...prev, validationError: built.error }));
            return;
        }
        setFormState((prev) => ({ ...prev, validationError: "" }));
        setTestingDraft(true);
        setDraftTestResult(null);
        try {
            const result = await testProvider(built.input);
            setDraftTestResult(result);
        } catch (error) {
            setDraftTestResult({
                ok: false,
                baseUrl: built.input.baseUrl || formState.baseUrl.trim(),
                latencyMs: 0,
                models: [],
                totalDiscovered: 0,
                filteredCount: 0,
                error: error instanceof Error ? error.message : "测试连接失败",
            });
        } finally {
            setTestingDraft(false);
        }
    }, [formState, testProvider, testingDraft]);

    const handleSubmitForm = useCallback(async () => {
        if (submittingForm) return;
        const built = validateAndBuildProviderSubmitInput(formState);
        if (!built.ok) {
            setFormState((prev) => ({ ...prev, validationError: built.error }));
            return;
        }
        setSubmittingForm(true);
        setFormState((prev) => ({ ...prev, validationError: "" }));
        try {
            if (formState.mode === "create") {
                const res = await createProvider(built.input);
                syncMutationStatus(res);
                setFeedback({
                    type: "success",
                    text: `已添加服务商「${res.provider?.name || built.input.name}」。`,
                });
            } else if (formState.providerId) {
                const res = await updateProvider(formState.providerId, built.input);
                syncMutationStatus(res);
                setCardTestResults((prev) => {
                    if (!prev[formState.providerId!]) return prev;
                    const next = { ...prev };
                    delete next[formState.providerId!];
                    return next;
                });
                setFeedback({
                    type: "success",
                    text: `已更新服务商「${res.provider?.name || built.input.name}」。`,
                });
            }
            closeFormModal();
        } catch (error) {
            setFormState((prev) => ({
                ...prev,
                validationError: error instanceof Error ? error.message : "保存服务商失败，请重试",
            }));
            setSubmittingForm(false);
        }
    }, [closeFormModal, createProvider, formState, submittingForm, syncMutationStatus, updateProvider]);

    const handleActivate = useCallback(async (provider: LingshuProviderSummary) => {
        if (activatingId) return;
        setActivatingId(provider.providerId);
        setFeedback(null);
        try {
            const res = await activateProvider(provider.providerId);
            syncMutationStatus(res);
            setFeedback({
                type: "success",
                text: `已将「${provider.name}」设为当前生效服务商。`,
            });
        } catch (error) {
            setFeedback({
                type: "error",
                text: error instanceof Error ? error.message : "切换服务商失败",
            });
        } finally {
            setActivatingId(null);
        }
    }, [activateProvider, activatingId, syncMutationStatus]);

    const handleTestCard = useCallback(async (provider: LingshuProviderSummary) => {
        if (testingProviderId) return;
        setTestingProviderId(provider.providerId);
        try {
            const result = await testProvider({ providerId: provider.providerId });
            setCardTestResults((prev) => ({ ...prev, [provider.providerId]: result }));
        } catch (error) {
            setCardTestResults((prev) => ({
                ...prev,
                [provider.providerId]: {
                    ok: false,
                    providerId: provider.providerId,
                    baseUrl: provider.baseUrl,
                    latencyMs: 0,
                    models: [],
                    totalDiscovered: 0,
                    filteredCount: 0,
                    error: error instanceof Error ? error.message : "连接测试失败",
                },
            }));
        } finally {
            setTestingProviderId(null);
        }
    }, [testProvider, testingProviderId]);

    const handleConfirmDelete = useCallback(async () => {
        if (!deleteTarget || deleting) return;
        setDeleting(true);
        setFeedback(null);
        try {
            const res = await deleteProvider(deleteTarget.providerId);
            syncMutationStatus(res);
            setCardTestResults((prev) => {
                if (!prev[deleteTarget.providerId]) return prev;
                const next = { ...prev };
                delete next[deleteTarget.providerId];
                return next;
            });
            setFeedback({
                type: "success",
                text: `已删除服务商「${deleteTarget.name}」。`,
            });
            setDeleteTarget(null);
        } catch (error) {
            setFeedback({
                type: "error",
                text: error instanceof Error ? error.message : "删除服务商失败",
            });
            setDeleteTarget(null);
        } finally {
            setDeleting(false);
        }
    }, [deleteProvider, deleteTarget, deleting, syncMutationStatus]);

    const statusKind = !status ? "loading" : status.ready && activeProvider ? "ready" : "not-ready";

    return (
        <div className="lingshu-providers-pane space-y-5" data-testid="lingshu-settings-pane">
            {/* 顶部状态条：已就绪 / 未配置 */}
            <section
                aria-label="服务商连接状态"
                data-testid="lingshu-status-bar"
                data-status={statusKind}
                className={
                    statusKind === "ready"
                        ? "rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-4 dark:border-emerald-400/30 dark:bg-emerald-500/10"
                        : statusKind === "not-ready"
                            ? hasConfigError
                                ? "rounded-xl border border-red-500/30 bg-red-500/8 p-4 dark:border-red-400/30 dark:bg-red-500/12"
                                : "rounded-xl border border-amber-500/30 bg-amber-500/8 p-4 dark:border-amber-400/25 dark:bg-amber-500/10"
                            : "rounded-xl border border-[var(--settings-line,var(--border))] bg-[var(--settings-fill,var(--card))] p-4"
                }
            >
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                        {statusKind === "ready" ? (
                            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        ) : statusKind === "not-ready" ? (
                            hasConfigError ? (
                                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                            ) : (
                                <Sparkles className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                            )
                        ) : (
                            <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-[var(--user-ink-muted,var(--muted-foreground))]" aria-hidden="true" />
                        )}

                        <div className="min-w-0 flex-1 space-y-1">
                            {statusKind === "ready" && activeProvider ? (
                                <>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h3 className="m-0 text-sm font-semibold text-[var(--user-ink,var(--foreground))]">
                                            已就绪 · {activeProvider.name}
                                        </h3>
                                        <Tag color="green" className="!m-0">当前生效</Tag>
                                    </div>
                                    <p
                                        className="m-0 truncate font-mono text-xs text-[var(--user-ink-muted,var(--muted-foreground))]"
                                        title={activeProvider.baseUrl}
                                    >
                                        {activeProvider.baseUrl}
                                    </p>
                                </>
                            ) : statusKind === "not-ready" ? (
                                <>
                                    <h3 className="m-0 text-sm font-semibold text-[var(--user-ink,var(--foreground))]">
                                        {hasConfigError ? "服务商配置异常" : "尚未配置生图服务商"}
                                    </h3>
                                    <p className="m-0 text-xs leading-relaxed text-[var(--user-ink-muted,var(--muted-foreground))]">
                                        {hasConfigError
                                            ? configIssues[0]?.message || "本地服务商配置格式有误，请检查后刷新。"
                                            : "添加一个 OpenAI 兼容服务商即可开始创作"}
                                    </p>
                                </>
                            ) : (
                                <>
                                    <h3 className="m-0 text-sm font-semibold text-[var(--user-ink,var(--foreground))]">
                                        正在读取服务商配置…
                                    </h3>
                                    <p className="m-0 text-xs text-[var(--user-ink-muted,var(--muted-foreground))]">
                                        正在检查当前可用的生图服务商连接
                                    </p>
                                </>
                            )}
                        </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {statusKind === "ready" && activeProvider ? (
                            <>
                                <Button
                                    data-testid="lingshu-test-active-btn"
                                    icon={<PlugZap className="size-3.5" />}
                                    loading={testingProviderId === activeProvider.providerId}
                                    onClick={() => void handleTestCard(activeProvider)}
                                >
                                    测试当前连接
                                </Button>
                                <Button
                                    type="primary"
                                    data-testid="lingshu-add-provider-btn"
                                    icon={<Plus className="size-3.5" />}
                                    onClick={openCreateModal}
                                >
                                    新增服务商
                                </Button>
                            </>
                        ) : statusKind === "not-ready" ? (
                            <>
                                {hasConfigError ? (
                                    <Button
                                        icon={<RefreshCw className="size-3.5" />}
                                        loading={loadingStatus}
                                        onClick={() => void loadStatus()}
                                    >
                                        重新读取
                                    </Button>
                                ) : null}
                                <Button
                                    type="primary"
                                    data-testid="lingshu-add-provider-btn"
                                    icon={<Plus className="size-3.5" />}
                                    onClick={openCreateModal}
                                >
                                    添加服务商
                                </Button>
                            </>
                        ) : null}
                    </div>
                </div>
            </section>

            {feedback ? (
                <Alert
                    showIcon
                    type={feedback.type}
                    message={feedback.text}
                    closable
                    onClose={() => setFeedback(null)}
                />
            ) : null}

            {statusKind === "not-ready" && configIssues.length > 0 && !hasConfigError && providers.length > 0 ? (
                <Alert
                    showIcon
                    type="warning"
                    message={configIssues[0]?.message}
                />
            ) : null}

            {/* 服务商卡片列表 */}
            <section aria-label="服务商列表" data-testid="lingshu-provider-list" className="space-y-3">
                {providers.length > 0 ? (
                    <>
                        <div className="flex items-center justify-between px-0.5">
                            <span className="text-xs font-medium text-[var(--user-ink-muted,var(--muted-foreground))]">
                                已配置服务商（{providers.length}）
                            </span>
                        </div>

                        <div className="space-y-3">
                            {providers.map((provider) => {
                                const cardResult = cardTestResults[provider.providerId];
                                return (
                                    <article
                                        key={provider.providerId}
                                        data-testid="lingshu-provider-card"
                                        data-provider-id={provider.providerId}
                                        data-active={provider.isActive ? "true" : "false"}
                                        className={
                                            provider.isActive
                                                ? "rounded-xl border border-emerald-500/35 bg-emerald-500/[0.04] p-4 transition-colors dark:border-emerald-400/35 dark:bg-emerald-500/[0.07]"
                                                : "rounded-xl border border-[var(--settings-line,var(--border))] bg-[var(--settings-fill,var(--card))] p-4 transition-colors"
                                        }
                                    >
                                        <div className="flex flex-wrap items-start justify-between gap-3">
                                            <div className="min-w-0 flex-1 space-y-1.5">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <h4 className="m-0 text-sm font-semibold leading-snug text-[var(--user-ink,var(--foreground))]">
                                                        {provider.name}
                                                    </h4>
                                                    <Tag className="!m-0">{formatProviderAdapterLabel(provider.adapter)}</Tag>
                                                    {provider.isActive ? (
                                                        <Tag color="green" className="!m-0">当前生效</Tag>
                                                    ) : null}
                                                </div>

                                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--user-ink-muted,var(--muted-foreground))]">
                                                    <span className="font-mono break-all">{provider.baseUrl}</span>
                                                    <span aria-hidden="true" className="opacity-45">·</span>
                                                    <span className="inline-flex items-center gap-1 font-mono">
                                                        <KeyRound className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                                                        <span>
                                                            {provider.hasApiKey
                                                                ? provider.apiKeyMasked || "••••••••"
                                                                : "未设置密钥"}
                                                        </span>
                                                    </span>
                                                </div>

                                                {(() => {
                                                    const imageStatus = formatProviderModelStatusTag(
                                                        "image",
                                                        provider.imageEnabled,
                                                        provider.enabledImageModels,
                                                    );
                                                    const textStatus = formatProviderModelStatusTag(
                                                        "text",
                                                        provider.textEnabled,
                                                        provider.enabledTextModels,
                                                    );
                                                    return (
                                                        <div
                                                            data-testid="lingshu-provider-model-summary"
                                                            className="flex flex-wrap items-center gap-1.5 pt-0.5"
                                                        >
                                                            <Tag
                                                                color={
                                                                    imageStatus.tone === "whitelist"
                                                                        ? "green"
                                                                        : imageStatus.tone === "auto"
                                                                          ? "blue"
                                                                          : "default"
                                                                }
                                                                className="!m-0 text-[11px]"
                                                            >
                                                                {imageStatus.text}
                                                            </Tag>
                                                            <Tag
                                                                color={
                                                                    textStatus.tone === "whitelist"
                                                                        ? "green"
                                                                        : textStatus.tone === "auto"
                                                                          ? "blue"
                                                                          : "default"
                                                                }
                                                                className="!m-0 text-[11px]"
                                                            >
                                                                {textStatus.text}
                                                            </Tag>
                                                        </div>
                                                    );
                                                })()}
                                            </div>

                                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                                {!provider.isActive ? (
                                                    <Button
                                                        size="small"
                                                        data-testid="lingshu-activate-provider-btn"
                                                        icon={<Check className="size-3.5" />}
                                                        loading={activatingId === provider.providerId}
                                                        onClick={() => void handleActivate(provider)}
                                                    >
                                                        设为当前
                                                    </Button>
                                                ) : null}
                                                <Button
                                                    size="small"
                                                    data-testid="lingshu-test-provider-btn"
                                                    icon={<PlugZap className="size-3.5" />}
                                                    loading={testingProviderId === provider.providerId}
                                                    onClick={() => void handleTestCard(provider)}
                                                >
                                                    测试
                                                </Button>
                                                <Button
                                                    size="small"
                                                    data-testid="lingshu-manage-models-btn"
                                                    icon={<SlidersHorizontal className="size-3.5" />}
                                                    onClick={() => setModelsTarget(provider)}
                                                >
                                                    管理模型
                                                </Button>
                                                <Button
                                                    size="small"
                                                    data-testid="lingshu-edit-provider-btn"
                                                    icon={<Pencil className="size-3.5" />}
                                                    onClick={() => openEditModal(provider)}
                                                >
                                                    编辑
                                                </Button>
                                                <Button
                                                    size="small"
                                                    danger
                                                    data-testid="lingshu-delete-provider-btn"
                                                    icon={<Trash2 className="size-3.5" />}
                                                    onClick={() => setDeleteTarget(provider)}
                                                >
                                                    删除
                                                </Button>
                                            </div>
                                        </div>

                                        {cardResult ? (
                                            <ProviderTestResultPanel
                                                result={cardResult}
                                                onClose={() =>
                                                    setCardTestResults((prev) => {
                                                        const next = { ...prev };
                                                        delete next[provider.providerId];
                                                        return next;
                                                    })
                                                }
                                            />
                                        ) : null}
                                    </article>
                                );
                            })}
                        </div>
                    </>
                ) : statusKind !== "loading" ? (
                    <div
                        data-testid="lingshu-provider-empty"
                        className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--settings-line,var(--border))] bg-[var(--settings-fill,var(--card))] px-6 py-10 text-center"
                    >
                        <div className="mb-3 flex size-10 items-center justify-center rounded-full border border-[var(--settings-line,var(--border))] bg-[var(--user-surface,var(--background))] text-[var(--user-ink-muted,var(--muted-foreground))]">
                            <Server className="size-5" aria-hidden="true" />
                        </div>
                        <h4 className="m-0 text-sm font-medium text-[var(--user-ink,var(--foreground))]">
                            还没有已配置的服务商
                        </h4>
                        <p className="mt-1.5 mb-0 max-w-md text-xs leading-relaxed text-[var(--user-ink-muted,var(--muted-foreground))]">
                            支持任意 OpenAI 兼容生图接口，填写接口地址与 API Key 后即可在画布中直接生图与编辑，也支持添加多条线路一键切换。
                        </p>
                    </div>
                ) : null}
            </section>

            {/* 新增 / 编辑服务商弹窗 */}
            <AppModal
                variant="form"
                open={formOpen}
                title={formState.mode === "create" ? "新增服务商" : "编辑服务商"}
                onCancel={closeFormModal}
                afterClose={() => {
                    setFormState(createInitialProviderFormState(null));
                    setDraftTestResult(null);
                }}
                footer={
                    <div className="flex w-full flex-wrap items-center justify-between gap-2">
                        <Button
                            data-testid="lingshu-modal-test-btn"
                            icon={<PlugZap className="size-3.5" />}
                            loading={testingDraft}
                            onClick={() => void handleTestDraft()}
                        >
                            测试连接
                        </Button>
                        <div className="flex items-center gap-2">
                            <Button onClick={closeFormModal} disabled={submittingForm}>
                                取消
                            </Button>
                            <Button
                                type="primary"
                                data-testid="lingshu-modal-save-btn"
                                loading={submittingForm}
                                onClick={() => void handleSubmitForm()}
                            >
                                保存
                            </Button>
                        </div>
                    </div>
                }
            >
                <LingshuProviderFormFields
                    state={formState}
                    onChangeName={(name) => setFormState((prev) => ({ ...prev, name, validationError: "" }))}
                    onChangeAdapter={(adapter) => setFormState((prev) => ({ ...prev, adapter, validationError: "" }))}
                    onChangeBaseUrl={(baseUrl) => setFormState((prev) => ({ ...prev, baseUrl, validationError: "" }))}
                    onChangeApiKey={(value) => setFormState((prev) => applyProviderApiKeyInputChange(prev, value))}
                    onToggleApiKeyVisibility={() => void handleToggleApiKeyVisibility()}
                    draftTestResult={draftTestResult}
                    onClearDraftTestResult={() => setDraftTestResult(null)}
                />
            </AppModal>

            {/* 管理模型弹窗 */}
            <LingshuProviderModelsModal
                open={Boolean(modelsTarget)}
                provider={modelsTarget}
                fetchProviderModels={fetchProviderModels}
                saveProviderModels={saveProviderModels}
                onCancel={() => setModelsTarget(null)}
                onSaved={(res) => {
                    const targetName = res.provider?.name || modelsTarget?.name || "";
                    syncMutationStatus(res);
                    setModelsTarget(null);
                    setFeedback({
                        type: "success",
                        text: targetName ? `已更新「${targetName}」的模型启用配置。` : "已更新模型启用配置。",
                    });
                }}
            />

            {/* 删除二次确认弹窗 */}
            <AppModal
                variant="confirm"
                open={Boolean(deleteTarget)}
                title="删除服务商"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true, loading: deleting }}
                cancelButtonProps={{ disabled: deleting }}
                onOk={() => void handleConfirmDelete()}
                onCancel={() => {
                    if (!deleting) setDeleteTarget(null);
                }}
            >
                {deleteTarget ? (
                    <div className="space-y-2 text-sm text-[var(--user-ink,var(--foreground))]">
                        <p className="m-0">
                            确认删除服务商「<strong>{deleteTarget.name}</strong>」？
                        </p>
                        <p className="m-0 font-mono text-xs text-[var(--user-ink-muted,var(--muted-foreground))] break-all">
                            {deleteTarget.baseUrl}
                        </p>
                        {deleteTarget.isActive ? (
                            <p className="m-0 text-xs text-amber-700 dark:text-amber-300">
                                该服务商当前正在生效，删除后会自动切换至其他已配置服务商，若无其他服务商将回到未配置状态。
                            </p>
                        ) : null}
                    </div>
                ) : null}
            </AppModal>
        </div>
    );
}
