import { Alert, Button, Checkbox, Input, Switch, Tabs, Tag } from "antd";
import { Loader2, Plus, RefreshCw, RotateCcw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import {
    getLingshuProviderModels,
    updateLingshuProviderModels,
    type LingshuModelItem,
    type LingshuProviderModelsSnapshot,
    type LingshuProviderModelsUpdateInput,
    type LingshuProviderMutationResponse,
    type LingshuProviderSummary,
    type LingshuTextModelItem,
} from "@/services/api/lingshu";

export type ProviderModelKind = "image" | "text";

export type ProviderModelsDraftState = {
    imageEnabled: boolean;
    textEnabled: boolean;
    enabledImageModels: string[] | null;
    enabledTextModels: string[] | null;
};

export type ProviderModelDisplayItem = {
    id: string;
    label: string;
    isCustom: boolean;
    checked: boolean;
    hasMarkup?: boolean;
};

export type LingshuProviderModelsModalProps = {
    open: boolean;
    provider: LingshuProviderSummary | null;
    onCancel: () => void;
    onSaved: (res: LingshuProviderMutationResponse) => void;
    fetchProviderModels?: (providerId: string, signal?: AbortSignal) => Promise<LingshuProviderModelsSnapshot>;
    saveProviderModels?: (
        providerId: string,
        input: LingshuProviderModelsUpdateInput,
        signal?: AbortSignal,
    ) => Promise<LingshuProviderMutationResponse>;
};

const MAX_CUSTOM_MODEL_ID_LENGTH = 200;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f\r\n]/;

function dedupeModelIds(ids: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of ids) {
        const clean = raw.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (key === "auto" || seen.has(key)) continue;
        seen.add(key);
        result.push(clean);
    }
    return result;
}

export function createInitialProviderModelsDraft(
    provider?: LingshuProviderSummary | null,
    snapshot?: LingshuProviderModelsSnapshot | null,
): ProviderModelsDraftState {
    if (snapshot) {
        return {
            imageEnabled: snapshot.imageEnabled !== false,
            textEnabled: snapshot.textEnabled !== false,
            enabledImageModels: Array.isArray(snapshot.enabledImageModels)
                ? dedupeModelIds(snapshot.enabledImageModels)
                : null,
            enabledTextModels: Array.isArray(snapshot.enabledTextModels)
                ? dedupeModelIds(snapshot.enabledTextModels)
                : null,
        };
    }
    return {
        imageEnabled: provider?.imageEnabled !== false,
        textEnabled: provider?.textEnabled !== false,
        enabledImageModels: Array.isArray(provider?.enabledImageModels)
            ? dedupeModelIds(provider.enabledImageModels)
            : null,
        enabledTextModels: Array.isArray(provider?.enabledTextModels)
            ? dedupeModelIds(provider.enabledTextModels)
            : null,
    };
}

export function validateCustomModelId(
    raw: string,
    existingIds: readonly string[],
): { ok: true; id: string } | { ok: false; error: string } {
    const id = raw.trim();
    if (!id) {
        return { ok: false, error: "请输入模型 ID" };
    }
    if (CONTROL_CHAR_PATTERN.test(id)) {
        return { ok: false, error: "模型 ID 不能包含换行符或控制字符" };
    }
    if (id.length > MAX_CUSTOM_MODEL_ID_LENGTH) {
        return { ok: false, error: `模型 ID 长度不能超过 ${MAX_CUSTOM_MODEL_ID_LENGTH} 个字符` };
    }
    if (id.toLowerCase() === "auto") {
        return { ok: false, error: "auto 为系统保留项，无需手动添加" };
    }
    const lower = id.toLowerCase();
    if (existingIds.some((item) => item.trim().toLowerCase() === lower)) {
        return { ok: false, error: "该模型 ID 已存在，请勿重复添加" };
    }
    return { ok: true, id };
}

export function toggleProviderModelSelection(
    currentWhitelist: string[] | null,
    modelId: string,
    discoveredIds: readonly string[],
): string[] {
    const cleanId = modelId.trim();
    const targetLower = cleanId.toLowerCase();
    if (currentWhitelist === null) {
        const base = dedupeModelIds(discoveredIds);
        const exists = base.some((id) => id.toLowerCase() === targetLower);
        if (exists) {
            return base.filter((id) => id.toLowerCase() !== targetLower);
        }
        return [cleanId, ...base];
    }
    const exists = currentWhitelist.some((id) => id.toLowerCase() === targetLower);
    if (exists) {
        return currentWhitelist.filter((id) => id.toLowerCase() !== targetLower);
    }
    return dedupeModelIds([...currentWhitelist, cleanId]);
}

export function addCustomProviderModel(
    currentWhitelist: string[] | null,
    customId: string,
    discoveredIds: readonly string[],
): string[] {
    const cleanId = customId.trim();
    if (currentWhitelist === null) {
        return dedupeModelIds([cleanId, ...discoveredIds]);
    }
    return dedupeModelIds([cleanId, ...currentWhitelist]);
}

export function selectAllVisibleProviderModels(
    currentWhitelist: string[] | null,
    visibleIds: readonly string[],
): string[] {
    if (currentWhitelist === null) {
        return dedupeModelIds(visibleIds);
    }
    return dedupeModelIds([...currentWhitelist, ...visibleIds]);
}

export function buildProviderModelDisplayList(options: {
    discovered: ReadonlyArray<LingshuModelItem | LingshuTextModelItem>;
    enabledWhitelist: string[] | null;
    sessionCustomIds: readonly string[];
    searchQuery: string;
    onlyEnabled: boolean;
}): ProviderModelDisplayItem[] {
    const { discovered, enabledWhitelist, sessionCustomIds, searchQuery, onlyEnabled } = options;

    const discoveredMap = new Map<string, LingshuModelItem | LingshuTextModelItem>();
    const discoveredOrder: Array<LingshuModelItem | LingshuTextModelItem> = [];
    for (const item of discovered) {
        const id = item.id.trim();
        if (!id || id.toLowerCase() === "auto") continue;
        const key = id.toLowerCase();
        if (discoveredMap.has(key)) continue;
        discoveredMap.set(key, item);
        discoveredOrder.push(item);
    }

    const enabledSet =
        enabledWhitelist === null ? null : new Set(enabledWhitelist.map((id) => id.trim().toLowerCase()));

    const seen = new Set<string>();
    const items: ProviderModelDisplayItem[] = [];

    const pushCustom = (rawId: string) => {
        const id = rawId.trim();
        if (!id || id.toLowerCase() === "auto") return;
        const key = id.toLowerCase();
        if (seen.has(key) || discoveredMap.has(key)) return;
        seen.add(key);
        items.push({
            id,
            label: id,
            isCustom: true,
            checked: enabledSet === null ? true : enabledSet.has(key),
        });
    };

    // 1. Newly added custom models stay pinned at the top
    for (const customId of sessionCustomIds) {
        pushCustom(customId);
    }

    // 2. Saved custom models not found in upstream discovered list
    if (enabledWhitelist) {
        for (const enabledId of enabledWhitelist) {
            pushCustom(enabledId);
        }
    }

    // 3. Discovered upstream models
    for (const item of discoveredOrder) {
        const id = item.id.trim();
        const key = id.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const maybeImage = item as LingshuModelItem;
        items.push({
            id,
            label: item.label?.trim() || id,
            isCustom: false,
            checked: enabledSet === null ? true : enabledSet.has(key),
            hasMarkup: Boolean(maybeImage.declaredCapabilities?.markup),
        });
    }

    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
        if (onlyEnabled && !item.checked) return false;
        if (!q) return true;
        return item.id.toLowerCase().includes(q) || item.label.toLowerCase().includes(q);
    });
}

export function formatProviderModelsTabBadge(enabled: boolean, whitelist: string[] | null): string {
    if (!enabled) return "已关闭";
    if (whitelist === null) return "自动";
    return `已选 ${whitelist.length}`;
}

export function formatProviderModelsSummary(draft: ProviderModelsDraftState): string {
    const imagePart = !draft.imageEnabled
        ? "生图：已关闭"
        : draft.enabledImageModels === null
          ? "生图：自动"
          : `生图：精选 ${draft.enabledImageModels.length} 个`;
    const textPart = !draft.textEnabled
        ? "文本：已关闭"
        : draft.enabledTextModels === null
          ? "文本：自动"
          : `文本：精选 ${draft.enabledTextModels.length} 个`;
    return `${imagePart} · ${textPart}`;
}

export function LingshuProviderModelsModal({
    open,
    provider,
    onCancel,
    onSaved,
    fetchProviderModels = getLingshuProviderModels,
    saveProviderModels = updateLingshuProviderModels,
}: LingshuProviderModelsModalProps) {
    const [activeTab, setActiveTab] = useState<ProviderModelKind>("image");
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [fetchError, setFetchError] = useState("");
    const [saveError, setSaveError] = useState("");
    const [snapshot, setSnapshot] = useState<LingshuProviderModelsSnapshot | null>(null);
    const [draft, setDraft] = useState<ProviderModelsDraftState>(() => createInitialProviderModelsDraft(provider));

    const [searchByTab, setSearchByTab] = useState<Record<ProviderModelKind, string>>({ image: "", text: "" });
    const [onlyEnabledByTab, setOnlyEnabledByTab] = useState<Record<ProviderModelKind, boolean>>({
        image: false,
        text: false,
    });
    const [customInputByTab, setCustomInputByTab] = useState<Record<ProviderModelKind, string>>({
        image: "",
        text: "",
    });
    const [customErrorByTab, setCustomErrorByTab] = useState<Record<ProviderModelKind, string>>({
        image: "",
        text: "",
    });
    const [sessionCustomByTab, setSessionCustomByTab] = useState<Record<ProviderModelKind, string[]>>({
        image: [],
        text: [],
    });

    const loadSeqRef = useRef(0);

    const loadModels = useCallback(
        async (targetProvider: LingshuProviderSummary, options?: { preserveDraft?: boolean; signal?: AbortSignal }) => {
            const seq = ++loadSeqRef.current;
            setLoading(true);
            setFetchError("");
            setSaveError("");
            try {
                const res = await fetchProviderModels(targetProvider.providerId, options?.signal);
                if (options?.signal?.aborted || loadSeqRef.current !== seq) return;
                setSnapshot(res);
                if (!options?.preserveDraft) {
                    setDraft(createInitialProviderModelsDraft(targetProvider, res));
                }
            } catch (error) {
                if (options?.signal?.aborted || loadSeqRef.current !== seq) return;
                setFetchError(error instanceof Error ? error.message : "拉取远端模型列表失败");
            } finally {
                if (!options?.signal?.aborted && loadSeqRef.current === seq) {
                    setLoading(false);
                }
            }
        },
        [fetchProviderModels],
    );

    useEffect(() => {
        if (!open || !provider) return;
        setActiveTab("image");
        setSnapshot(null);
        setDraft(createInitialProviderModelsDraft(provider));
        setSearchByTab({ image: "", text: "" });
        setOnlyEnabledByTab({ image: false, text: false });
        setCustomInputByTab({ image: "", text: "" });
        setCustomErrorByTab({ image: "", text: "" });
        setSessionCustomByTab({ image: [], text: [] });
        setFetchError("");
        setSaveError("");

        const controller = new AbortController();
        void loadModels(provider, { preserveDraft: false, signal: controller.signal });
        return () => {
            loadSeqRef.current += 1;
            controller.abort();
        };
    }, [open, provider, loadModels]);

    const discoveredImageModels = useMemo(() => snapshot?.discoveredImageModels ?? [], [snapshot]);
    const discoveredTextModels = useMemo(() => snapshot?.discoveredTextModels ?? [], [snapshot]);
    const discoveredImageIds = useMemo(
        () => discoveredImageModels.map((item) => item.id).filter((id) => id.trim().toLowerCase() !== "auto"),
        [discoveredImageModels],
    );
    const discoveredTextIds = useMemo(
        () => discoveredTextModels.map((item) => item.id).filter((id) => id.trim().toLowerCase() !== "auto"),
        [discoveredTextModels],
    );

    const handleSave = useCallback(async () => {
        if (!provider || saving) return;
        setSaving(true);
        setSaveError("");
        try {
            const res = await saveProviderModels(provider.providerId, {
                imageEnabled: draft.imageEnabled,
                textEnabled: draft.textEnabled,
                enabledImageModels: draft.enabledImageModels,
                enabledTextModels: draft.enabledTextModels,
            });
            onSaved(res);
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : "保存模型配置失败，请重试");
        } finally {
            setSaving(false);
        }
    }, [draft, onSaved, provider, saveProviderModels, saving]);

    const renderTabPane = (kind: ProviderModelKind) => {
        const isImage = kind === "image";
        const enabled = isImage ? draft.imageEnabled : draft.textEnabled;
        const whitelist = isImage ? draft.enabledImageModels : draft.enabledTextModels;
        const discovered = isImage ? discoveredImageModels : discoveredTextModels;
        const discoveredIds = isImage ? discoveredImageIds : discoveredTextIds;
        const searchQuery = searchByTab[kind];
        const onlyEnabled = onlyEnabledByTab[kind];
        const customInput = customInputByTab[kind];
        const customError = customErrorByTab[kind];
        const sessionCustomIds = sessionCustomByTab[kind];

        const displayItems = buildProviderModelDisplayList({
            discovered,
            enabledWhitelist: whitelist,
            sessionCustomIds,
            searchQuery,
            onlyEnabled,
        });

        const setWhitelist = (next: string[] | null) => {
            setDraft((prev) =>
                isImage ? { ...prev, enabledImageModels: next } : { ...prev, enabledTextModels: next },
            );
        };

        const setEnabled = (next: boolean) => {
            setDraft((prev) => (isImage ? { ...prev, imageEnabled: next } : { ...prev, textEnabled: next }));
        };

        const handleAddCustom = () => {
            const existingIds = [
                ...discoveredIds,
                ...sessionCustomIds,
                ...(whitelist ?? []),
            ];
            const validated = validateCustomModelId(customInput, existingIds);
            if (!validated.ok) {
                setCustomErrorByTab((prev) => ({ ...prev, [kind]: validated.error }));
                return;
            }
            setSessionCustomByTab((prev) => ({
                ...prev,
                [kind]: [validated.id, ...prev[kind].filter((item) => item.toLowerCase() !== validated.id.toLowerCase())],
            }));
            setWhitelist(addCustomProviderModel(whitelist, validated.id, discoveredIds));
            setCustomInputByTab((prev) => ({ ...prev, [kind]: "" }));
            setCustomErrorByTab((prev) => ({ ...prev, [kind]: "" }));
        };

        return (
            <div className="space-y-3" data-testid={`lingshu-models-tab-${kind}`}>
                {/* 顶部开关行 + 恢复自动发现 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--settings-line,var(--border))] bg-[var(--settings-fill,var(--card))] px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                        <Switch
                            size="small"
                            checked={enabled}
                            data-testid={`lingshu-models-switch-${kind}`}
                            aria-label={isImage ? "启用生图模型" : "启用文本模型"}
                            onChange={setEnabled}
                        />
                        <span className="text-xs font-medium text-[var(--user-ink,var(--foreground))]">
                            {isImage ? "启用生图模型" : "启用文本模型"}
                        </span>
                    </div>
                    <Button
                        size="small"
                        type="text"
                        data-testid={`lingshu-models-reset-auto-${kind}`}
                        icon={<RotateCcw className="size-3.5" />}
                        disabled={!enabled || whitelist === null}
                        onClick={() => setWhitelist(null)}
                    >
                        恢复自动发现
                    </Button>
                </div>

                {!enabled ? (
                    <div
                        data-testid={`lingshu-models-disabled-placeholder-${kind}`}
                        className="rounded-lg border border-dashed border-[var(--settings-line,var(--border))] px-4 py-8 text-center text-xs leading-relaxed text-[var(--user-ink-muted,var(--muted-foreground))]"
                    >
                        {isImage
                            ? "已关闭此服务商的生图模型。保存后，画布生图设置面板将提示该服务商已关闭生图能力。"
                            : "已关闭此服务商的文本模型。保存后，该服务商将不再出现在画布文本润色模型选择器中。"}
                    </div>
                ) : (
                    <>
                        {/* 模式提示 */}
                        <div
                            data-testid={`lingshu-models-mode-hint-${kind}`}
                            className="rounded-lg bg-[var(--settings-fill,var(--card))] px-3 py-2 text-xs leading-relaxed text-[var(--user-ink-muted,var(--muted-foreground))]"
                        >
                            {whitelist === null ? (
                                <span>
                                    <strong className="text-[var(--user-ink,var(--foreground))]">自动发现模式</strong>：画布将展示上游筛选后的全部可用模型；勾选或取消任意模型将自动切换为精选白名单。
                                </span>
                            ) : (
                                <span>
                                    <strong className="text-[var(--user-ink,var(--foreground))]">
                                        精选白名单模式（已选 {whitelist.length} 个）
                                    </strong>
                                    ：
                                    {isImage
                                        ? "画布生图面板将保留 Auto 自动选模并仅展示已勾选模型。"
                                        : "画布文本下拉框将 0ms 本地直出已勾选模型，不再请求上游列表。"}
                                </span>
                            )}
                        </div>

                        {/* 搜索与批量操作行 */}
                        <div className="flex flex-wrap items-center gap-2">
                            <Input
                                allowClear
                                size="small"
                                className="min-w-[180px] flex-1"
                                prefix={<Search className="size-3.5 opacity-60" aria-hidden="true" />}
                                placeholder="搜索模型 ID…"
                                aria-label={isImage ? "搜索生图模型" : "搜索文本模型"}
                                data-testid={`lingshu-models-search-${kind}`}
                                value={searchQuery}
                                onChange={(event) =>
                                    setSearchByTab((prev) => ({ ...prev, [kind]: event.target.value }))
                                }
                            />
                            <Button
                                size="small"
                                type={onlyEnabled ? "primary" : "default"}
                                ghost={onlyEnabled}
                                aria-pressed={onlyEnabled}
                                data-testid={`lingshu-models-only-enabled-${kind}`}
                                onClick={() =>
                                    setOnlyEnabledByTab((prev) => ({ ...prev, [kind]: !prev[kind] }))
                                }
                            >
                                仅看已启用
                            </Button>
                            <Button
                                size="small"
                                data-testid={`lingshu-models-select-all-${kind}`}
                                disabled={displayItems.length === 0}
                                onClick={() =>
                                    setWhitelist(
                                        selectAllVisibleProviderModels(
                                            whitelist,
                                            displayItems.map((item) => item.id),
                                        ),
                                    )
                                }
                            >
                                全选当前结果
                            </Button>
                            <Button
                                size="small"
                                data-testid={`lingshu-models-clear-all-${kind}`}
                                onClick={() => setWhitelist([])}
                            >
                                清空已选
                            </Button>
                        </div>

                        {/* 手动添加自定义模型 ID */}
                        <div className="space-y-1">
                            <div className="flex items-center gap-2">
                                <Input
                                    size="small"
                                    className="flex-1 font-mono"
                                    placeholder="手动添加自定义模型 ID（如 gpt-4.1-mini），回车确认…"
                                    aria-label={isImage ? "手动添加生图模型 ID" : "手动添加文本模型 ID"}
                                    data-testid={`lingshu-models-custom-input-${kind}`}
                                    value={customInput}
                                    onChange={(event) => {
                                        setCustomInputByTab((prev) => ({ ...prev, [kind]: event.target.value }));
                                        if (customError) {
                                            setCustomErrorByTab((prev) => ({ ...prev, [kind]: "" }));
                                        }
                                    }}
                                    onPressEnter={handleAddCustom}
                                />
                                <Button
                                    size="small"
                                    icon={<Plus className="size-3.5" />}
                                    data-testid={`lingshu-models-custom-add-${kind}`}
                                    onClick={handleAddCustom}
                                >
                                    添加
                                </Button>
                            </div>
                            {customError ? (
                                <p role="alert" className="m-0 text-xs text-red-600 dark:text-red-400">
                                    {customError}
                                </p>
                            ) : null}
                        </div>

                        {/* 可滚动模型列表 */}
                        <div
                            data-testid={`lingshu-models-list-${kind}`}
                            className="thin-scrollbar max-h-[320px] space-y-1 overflow-y-auto rounded-lg border border-[var(--settings-line,var(--border))] p-1.5"
                        >
                            {loading && displayItems.length === 0 ? (
                                <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--user-ink-muted,var(--muted-foreground))]">
                                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                                    <span>正在拉取远端模型列表…</span>
                                </div>
                            ) : displayItems.length === 0 ? (
                                <div className="py-10 text-center text-xs text-[var(--user-ink-muted,var(--muted-foreground))]">
                                    {searchQuery.trim() || onlyEnabled
                                        ? "没有符合当前筛选条件的模型"
                                        : "暂无远端发现模型，可在上方手动添加自定义模型 ID"}
                                </div>
                            ) : (
                                displayItems.map((item) => (
                                    <label
                                        key={item.id}
                                        data-testid={`lingshu-model-row-${kind}`}
                                        data-model-id={item.id}
                                        data-checked={item.checked ? "true" : "false"}
                                        className={
                                            item.checked
                                                ? "flex cursor-pointer items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/[0.06] px-2.5 py-2 transition-colors hover:bg-emerald-500/[0.1] dark:border-emerald-400/30 dark:bg-emerald-500/[0.1]"
                                                : "flex cursor-pointer items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-2 transition-colors hover:bg-[var(--settings-fill,var(--card))]"
                                        }
                                    >
                                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                            <Checkbox
                                                checked={item.checked}
                                                onChange={() =>
                                                    setWhitelist(
                                                        toggleProviderModelSelection(whitelist, item.id, discoveredIds),
                                                    )
                                                }
                                            />
                                            <span
                                                className="truncate font-mono text-xs text-[var(--user-ink,var(--foreground))]"
                                                title={item.id}
                                            >
                                                {item.id}
                                            </span>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            {item.hasMarkup ? (
                                                <Tag className="!m-0 text-[11px]">markup</Tag>
                                            ) : null}
                                            {item.isCustom ? (
                                                <Tag color="blue" className="!m-0 text-[11px]">
                                                    自定义
                                                </Tag>
                                            ) : null}
                                        </div>
                                    </label>
                                ))
                            )}
                        </div>
                    </>
                )}
            </div>
        );
    };

    const showFetchWarning = !loading && (Boolean(fetchError) || Boolean(snapshot && !snapshot.fetchOk));
    const fetchWarningDetail = fetchError || snapshot?.fetchError || "";

    return (
        <AppModal
            variant="form"
            width={640}
            open={open}
            title={provider ? `管理模型 · ${provider.name}` : "管理模型"}
            onCancel={() => {
                if (!saving) onCancel();
            }}
            footer={
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <span
                        data-testid="lingshu-models-footer-summary"
                        className="text-xs text-[var(--user-ink-muted,var(--muted-foreground))]"
                    >
                        {formatProviderModelsSummary(draft)}
                    </span>
                    <div className="flex items-center gap-2">
                        <Button onClick={onCancel} disabled={saving}>
                            取消
                        </Button>
                        <Button
                            type="primary"
                            data-testid="lingshu-models-save-btn"
                            loading={saving}
                            onClick={() => void handleSave()}
                        >
                            保存配置
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="space-y-3" data-testid="lingshu-provider-models-modal">
                {/* 顶部信息与刷新条 */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--user-ink-muted,var(--muted-foreground))]">
                    <span data-testid="lingshu-models-discovery-summary">
                        {loading
                            ? "正在拉取远端模型列表…"
                            : snapshot?.fetchOk
                              ? `远端共发现 ${snapshot.totalDiscovered} 个模型（生图 ${discoveredImageModels.length} · 文本 ${discoveredTextModels.length}）`
                              : showFetchWarning
                                ? "远端拉取失败，仍可编辑开关或手动增删模型"
                                : "模型列表就绪"}
                    </span>
                    <Button
                        size="small"
                        data-testid="lingshu-models-refresh-btn"
                        icon={<RefreshCw className="size-3.5" />}
                        loading={loading}
                        disabled={!provider}
                        onClick={() => {
                            if (provider) {
                                void loadModels(provider, { preserveDraft: true });
                            }
                        }}
                    >
                        重新拉取
                    </Button>
                </div>

                {showFetchWarning ? (
                    <Alert
                        showIcon
                        type="warning"
                        data-testid="lingshu-models-fetch-warning"
                        message="未能拉取远端候选模型，不阻断本地配置编辑与保存"
                        description={fetchWarningDetail || undefined}
                    />
                ) : null}

                {saveError ? (
                    <Alert showIcon type="error" message={saveError} />
                ) : null}

                <Tabs
                    activeKey={activeTab}
                    onChange={(key) => setActiveTab(key as ProviderModelKind)}
                    items={[
                        {
                            key: "image",
                            label: (
                                <span className="inline-flex items-center gap-1.5">
                                    <span>图片生成模型</span>
                                    <Tag
                                        color={
                                            !draft.imageEnabled
                                                ? "default"
                                                : draft.enabledImageModels === null
                                                  ? "blue"
                                                  : "green"
                                        }
                                        className="!m-0 text-[11px]"
                                    >
                                        {formatProviderModelsTabBadge(draft.imageEnabled, draft.enabledImageModels)}
                                    </Tag>
                                </span>
                            ),
                            children: renderTabPane("image"),
                        },
                        {
                            key: "text",
                            label: (
                                <span className="inline-flex items-center gap-1.5">
                                    <span>文本模型</span>
                                    <Tag
                                        color={
                                            !draft.textEnabled
                                                ? "default"
                                                : draft.enabledTextModels === null
                                                  ? "blue"
                                                  : "green"
                                        }
                                        className="!m-0 text-[11px]"
                                    >
                                        {formatProviderModelsTabBadge(draft.textEnabled, draft.enabledTextModels)}
                                    </Tag>
                                </span>
                            ),
                            children: renderTabPane("text"),
                        },
                    ]}
                />
            </div>
        </AppModal>
    );
}
