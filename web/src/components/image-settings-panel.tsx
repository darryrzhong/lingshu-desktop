import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ConfigProvider } from "antd";
import { ChevronDown, Settings } from "lucide-react";
import { GenerationSettingsOption as OptionPill } from "@/components/generation/generation-settings-option";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { buildImageResolutionOptions, formatImageResolutionSize } from "@/lib/image-resolution-tiers";
import { type ImageCapabilityConfig } from "@/lib/model-capabilities";
import { navigateToSettings } from "@/lib/settings-navigation";
import { type AiConfig } from "@/stores/use-config-store";
import {
    allowedLingshuQualities,
    findLingshuModelOption,
    LINGSHU_API_MODE_OPTIONS,
    LINGSHU_AUTO_MODEL_OPTION,
    LINGSHU_COMPLEXITY_OPTIONS,
    LINGSHU_COUNT_MAX,
    LINGSHU_COUNT_MIN,
    LINGSHU_DEFAULT_RESOLUTION,
    LINGSHU_FRAME_COUNT_MAX,
    LINGSHU_FRAME_COUNT_MIN,
    LINGSHU_FRAME_DURATION_MAX,
    LINGSHU_FRAME_DURATION_MIN,
    LINGSHU_FRAME_DURATION_STEP,
    LINGSHU_PRESET_DIMENSIONS,
    LINGSHU_PRIMARY_FORMATS,
    LINGSHU_PROMPT_MODE_OPTIONS,
    LINGSHU_QUALITY_LABELS,
    LINGSHU_STANDARD_RESOLUTIONS,
    normalizeLingshuFrameCount,
    normalizeLingshuFrameDurationMs,
    normalizeLingshuImageSettings,
    supportsLingshuComplexity,
    supportsLingshuGif,
    supportsLingshuSvg,
    type LingshuApiMode,
    type LingshuAspectRatio,
    type LingshuComplexity,
    type LingshuModelOption,
    type LingshuOutputFormat,
    type LingshuPromptMode,
    type LingshuQuality,
    type LingshuStandardResolution,
} from "@/lib/lingshu-image-settings";
import { listLingshuModels, toLingshuModelOptions } from "@/services/api/lingshu";

export type LingshuImageSettingKey =
    | "model"
    | "quality"
    | "size"
    | "transparentBackground"
    | "count"
    | "outputFormat"
    | "lingshuApiMode"
    | "lingshuAspectRatio"
    | "lingshuResolution"
    | "lingshuPromptMode"
    | "lingshuComplexity"
    | "lingshuFrameCount"
    | "lingshuFrameDurationMs"
    | "lingshuMainModel"
    | "lingshuModeration"
    | "seedreamMode"
    | "seedreamMaxImages"
    | "seedreamOutputFormat"
    | "seedreamOptimize"
    | "seedreamWatermark";

type ImageSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: LingshuImageSettingKey, value: string) => void;
    onImageControlsChange?: (controls: Record<string, string | number | boolean>) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    showQuality?: boolean;
    showTransparent?: boolean;
    showSize?: boolean;
    showCount?: boolean;
    isEditMode?: boolean;
    models?: LingshuModelOption[];
    className?: string;
    maxCount?: number;
    quickCount?: number;
};

// 按高频常用与横竖直觉排布 11 组预设比例
const DISPLAY_ASPECT_RATIOS: ReadonlyArray<LingshuAspectRatio> = [
    "1:1",
    "9:16",
    "16:9",
    "3:4",
    "4:3",
    "2:3",
    "3:2",
    "4:5",
    "5:4",
    "9:21",
    "21:9",
];

let cachedLingshuModels: LingshuModelOption[] | null = null;
let cachedLingshuImageEnabled = true;
let cachedLingshuModelsVersion = 0;
const cachedLingshuModelsListeners = new Set<() => void>();

function subscribeLingshuModelsVersion(listener: () => void) {
    cachedLingshuModelsListeners.add(listener);
    return () => {
        cachedLingshuModelsListeners.delete(listener);
    };
}

function getLingshuModelsVersion() {
    return cachedLingshuModelsVersion;
}

export function invalidateCachedLingshuImageModels() {
    cachedLingshuModels = null;
    cachedLingshuImageEnabled = true;
    cachedLingshuModelsVersion += 1;
    for (const listener of cachedLingshuModelsListeners) {
        listener();
    }
}

export function resetCachedLingshuModelsForTest() {
    cachedLingshuModels = null;
    cachedLingshuImageEnabled = true;
}

export function ImageSettingsPanel({
    config,
    onConfigChange,
    theme,
    showTitle = true,
    showQuality = true,
    showSize = true,
    showCount = true,
    isEditMode = false,
    models: injectedModels,
    className = "w-[320px] space-y-2.5 rounded-2xl px-1 py-0.5",
    maxCount = LINGSHU_COUNT_MAX,
}: ImageSettingsPanelProps) {
    const modelsCacheVersion = useSyncExternalStore(
        subscribeLingshuModelsVersion,
        getLingshuModelsVersion,
        getLingshuModelsVersion,
    );
    const [loadedModels, setLoadedModels] = useState<LingshuModelOption[]>(
        () => injectedModels ?? cachedLingshuModels ?? [LINGSHU_AUTO_MODEL_OPTION],
    );
    const [imageEnabled, setImageEnabled] = useState<boolean>(() =>
        injectedModels ? true : cachedLingshuImageEnabled,
    );
    const [modelsLoading, setModelsLoading] = useState(false);
    const [modelsError, setModelsError] = useState("");

    useEffect(() => {
        if (injectedModels) {
            setLoadedModels(injectedModels);
            setImageEnabled(true);
            return;
        }
        let cancelled = false;
        setModelsLoading(true);
        setModelsError("");
        void listLingshuModels()
            .then((response) => {
                if (cancelled) return;
                const nextImageEnabled = response.imageEnabled !== false;
                cachedLingshuImageEnabled = nextImageEnabled;
                setImageEnabled(nextImageEnabled);
                if (!nextImageEnabled) {
                    cachedLingshuModels = [LINGSHU_AUTO_MODEL_OPTION];
                    setLoadedModels([LINGSHU_AUTO_MODEL_OPTION]);
                    return;
                }
                const mapped = toLingshuModelOptions(response);
                cachedLingshuModels = mapped;
                setLoadedModels(mapped);
            })
            .catch((error) => {
                if (cancelled) return;
                setModelsError(error instanceof Error ? error.message : "未能加载灵枢在线模型列表，已回退 Auto 自动选模");
            })
            .finally(() => {
                if (!cancelled) setModelsLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [injectedModels, modelsCacheVersion]);

    const availableModels = useMemo(() => {
        const list = injectedModels ?? loadedModels;
        return list.length ? list : [LINGSHU_AUTO_MODEL_OPTION];
    }, [injectedModels, loadedModels]);

    const effectiveMaxCount = Math.max(LINGSHU_COUNT_MIN, Math.min(LINGSHU_COUNT_MAX, maxCount));
    const settings = useMemo(
        () =>
            normalizeLingshuImageSettings(config, {
                isEditMode,
                models: availableModels,
                maxCount: effectiveMaxCount,
            }),
        [availableModels, config, effectiveMaxCount, isEditMode],
    );

    const activeModelOption = useMemo(
        () => findLingshuModelOption(settings.model, availableModels) ?? LINGSHU_AUTO_MODEL_OPTION,
        [availableModels, settings.model],
    );

    const hasUnknownSelectedModel = useMemo(
        () => settings.model !== "auto" && !availableModels.some((item) => item.id === settings.model),
        [availableModels, settings.model],
    );

    const presetDimensionHint = settings.resolutionLockedAuto
        ? "auto（GIF）"
        : LINGSHU_PRESET_DIMENSIONS[settings.aspectRatio][settings.resolution as LingshuStandardResolution].replace("x", " × ");

    const activeHasExtendedQuality =
        activeModelOption.qualities.includes("xhigh") || activeModelOption.qualities.includes("max");
    const activeFormatBadge = useMemo(() => {
        const lower = new Set(activeModelOption.formats.map((f) => f.trim().toLowerCase()));
        const extras: string[] = [];
        if (lower.has("gif")) extras.push("GIF");
        if (lower.has("svg")) extras.push("SVG");
        if (extras.length > 0) return `含 ${extras.join("/")}`;
        return activeModelOption.formats.map((f) => f.toUpperCase()).join("/");
    }, [activeModelOption.formats]);

    const hasNonDefaultAdvanced =
        settings.apiMode !== "responses" ||
        settings.promptMode !== "original" ||
        settings.outputFormat !== "jpeg" ||
        Boolean(settings.complexity);

    const advancedSummary = useMemo(() => {
        const parts = [
            settings.apiMode === "images" ? "Images" : "Responses",
            settings.promptMode,
            settings.outputFormat.toUpperCase(),
        ];
        if (settings.complexity) parts.push(`复杂度 ${settings.complexity}`);
        return parts.join(" · ");
    }, [settings.apiMode, settings.complexity, settings.outputFormat, settings.promptMode]);

    const isDarkTheme = useMemo(() => isDarkBackground(theme.canvas.background), [theme.canvas.background]);

    const handleApiModeChange = (nextMode: LingshuApiMode) => {
        onConfigChange("lingshuApiMode", nextMode);
        if (nextMode !== "images" && (settings.outputFormat === "gif" || settings.outputFormat === "svg")) {
            onConfigChange("outputFormat", "jpeg");
            if (settings.resolution === "auto") {
                onConfigChange("lingshuResolution", LINGSHU_DEFAULT_RESOLUTION);
            }
        }
    };

    const handleModelChange = (nextModel: string) => {
        onConfigChange("model", nextModel);
        const nextInfo = findLingshuModelOption(nextModel, availableModels);
        const nextQualities = allowedLingshuQualities(nextModel, nextInfo);
        if (!nextQualities.includes(settings.quality)) {
            onConfigChange("quality", nextQualities.includes("high") ? "high" : nextQualities[0] || "high");
        }
        if (settings.outputFormat === "gif" && !supportsLingshuGif(settings.apiMode, isEditMode, nextModel, nextInfo)) {
            onConfigChange("outputFormat", "jpeg");
            onConfigChange("lingshuResolution", LINGSHU_DEFAULT_RESOLUTION);
        }
        if (settings.outputFormat === "svg" && !supportsLingshuSvg(settings.apiMode, isEditMode, nextModel, nextInfo)) {
            onConfigChange("outputFormat", "jpeg");
        }
        if (settings.complexity && !supportsLingshuComplexity(nextModel, nextInfo)) {
            onConfigChange("lingshuComplexity", "");
        }
    };

    const handleAspectRatioChange = (nextRatio: LingshuAspectRatio) => {
        onConfigChange("lingshuAspectRatio", nextRatio);
        onConfigChange("size", nextRatio);
    };

    const handleResolutionChange = (nextResolution: LingshuStandardResolution) => {
        if (settings.resolutionLockedAuto) return;
        onConfigChange("lingshuResolution", nextResolution);
    };

    const handleOutputFormatChange = (nextFormat: LingshuOutputFormat) => {
        if (nextFormat === "gif" && !settings.gifAllowed) return;
        if (nextFormat === "svg" && !settings.svgAllowed) return;
        onConfigChange("outputFormat", nextFormat);
        if (nextFormat === "gif") {
            onConfigChange("lingshuResolution", "auto");
        } else if (settings.resolution === "auto") {
            onConfigChange("lingshuResolution", LINGSHU_DEFAULT_RESOLUTION);
        }
    };

    const handlePromptModeChange = (nextPromptMode: LingshuPromptMode) => {
        onConfigChange("lingshuPromptMode", nextPromptMode);
    };

    const handleQualityChange = (nextQuality: LingshuQuality) => {
        if (!settings.allowedQualities.includes(nextQuality)) return;
        onConfigChange("quality", nextQuality);
    };

    const handleComplexityChange = (nextComplexity: LingshuComplexity) => {
        onConfigChange("lingshuComplexity", nextComplexity);
    };

    return (
        <ImageSettingsTheme theme={theme}>
            <div
                className={`image-settings-panel generation-settings-typography ${className}`}
                style={
                    {
                        color: theme.node.text,
                        "--image-active": theme.toolbar.activeBg,
                        "--image-hover": theme.toolbar.itemHover,
                        "--image-muted": theme.node.muted,
                    } as CSSProperties
                }
                onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
                    if (
                        document.activeElement instanceof HTMLInputElement &&
                        event.currentTarget.contains(document.activeElement)
                    ) {
                        document.activeElement.blur();
                    }
                }}
            >
                {showTitle ? <div className="text-base font-semibold">灵枢生图设置</div> : null}

                {/* 模型选择（紧凑下拉 + 当前模型能力摘要） */}
                <section className="space-y-1.5" aria-label="模型选择">
                    <div className="flex items-center justify-between gap-2">
                        <SettingTitle color={theme.node.muted}>模型</SettingTitle>
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {modelsLoading ? "加载中…" : !imageEnabled ? "已关闭" : `${availableModels.length} 个可用`}
                        </span>
                    </div>
                    <div className="relative">
                        <select
                            aria-label="生图模型"
                            data-testid="lingshu-model-select"
                            value={settings.model}
                            disabled={!imageEnabled}
                            onChange={(event) => handleModelChange(event.target.value)}
                            onMouseDown={(event) => event.stopPropagation()}
                            className="h-9 w-full cursor-pointer appearance-none rounded-lg border pl-2.5 pr-8 text-xs font-medium outline-none transition-colors"
                            style={{
                                appearance: "none",
                                WebkitAppearance: "none",
                                backgroundImage: "none",
                                background: theme.toolbar.itemHover,
                                borderColor: theme.node.stroke,
                                color: theme.node.text,
                                colorScheme: isDarkTheme ? "dark" : "light",
                            }}
                        >
                            {availableModels.map((item) => (
                                <option
                                    key={item.id}
                                    value={item.id}
                                    style={{
                                        background: theme.canvas.background,
                                        color: theme.node.text,
                                    }}
                                >
                                    {item.label}
                                </option>
                            ))}
                            {hasUnknownSelectedModel ? (
                                <option
                                    value={settings.model}
                                    style={{
                                        background: theme.canvas.background,
                                        color: theme.node.text,
                                    }}
                                >
                                    {settings.model}（当前配置）
                                </option>
                            ) : null}
                        </select>
                        <ChevronDown
                            className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2"
                            style={{ color: theme.node.muted }}
                            aria-hidden="true"
                        />
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[10px]" style={{ color: theme.node.muted }}>
                        {activeModelOption.isAuto ? (
                            <span className="rounded px-1.5 py-0.5" style={{ background: theme.toolbar.itemHover }}>
                                六场景路由
                            </span>
                        ) : null}
                        {activeHasExtendedQuality ? (
                            <span className="rounded px-1.5 py-0.5" style={{ background: theme.toolbar.itemHover }}>
                                含 xhigh/max
                            </span>
                        ) : activeModelOption.qualities.length ? (
                            <span className="rounded px-1.5 py-0.5" style={{ background: theme.toolbar.itemHover }}>
                                {activeModelOption.qualities.join("/")}
                            </span>
                        ) : null}
                        {activeFormatBadge ? (
                            <span className="rounded px-1.5 py-0.5" style={{ background: theme.toolbar.itemHover }}>
                                {activeFormatBadge}
                            </span>
                        ) : null}
                        {activeModelOption.markup ? (
                            <span className="rounded px-1.5 py-0.5" style={{ background: theme.toolbar.itemHover }}>
                                markup
                            </span>
                        ) : null}
                    </div>
                    {!imageEnabled ? (
                        <div
                            data-testid="lingshu-image-disabled-notice"
                            className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px]"
                            style={{
                                borderColor: theme.node.stroke,
                                background: theme.toolbar.itemHover,
                                color: theme.node.text,
                            }}
                        >
                            <span>当前服务商已关闭生图模型</span>
                            <button
                                type="button"
                                data-testid="lingshu-image-disabled-settings-btn"
                                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium underline-offset-2 hover:underline"
                                style={{ color: theme.node.activeStroke }}
                                onClick={() => navigateToSettings({ section: "lingshu", continueCreation: true })}
                            >
                                <Settings className="size-3" aria-hidden="true" />
                                <span>前往设置</span>
                            </button>
                        </div>
                    ) : null}
                    {modelsError ? (
                        <p className="m-0 text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                            {modelsError}
                        </p>
                    ) : null}
                </section>

                {/* 宽高比（11 组预设 + 比例线框 + 实时像素） */}
                {showSize ? (
                    <section className="space-y-1.5" aria-label="宽高比与分辨率">
                        <div className="flex items-center justify-between gap-2">
                            <SettingTitle color={theme.node.muted}>宽高比</SettingTitle>
                            <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                {presetDimensionHint}
                            </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                            {DISPLAY_ASPECT_RATIOS.map((ratio) => {
                                const selected = settings.aspectRatio === ratio;
                                return (
                                    <button
                                        key={ratio}
                                        type="button"
                                        aria-pressed={selected}
                                        className="flex h-7 cursor-pointer items-center justify-center gap-1 rounded-md border px-1.5 text-xs tabular-nums transition-colors hover:brightness-110"
                                        style={{
                                            background: selected ? theme.toolbar.activeBg : "transparent",
                                            borderColor: selected ? theme.node.activeStroke : theme.node.stroke,
                                            color: theme.node.text,
                                        }}
                                        onMouseDown={(event) => event.stopPropagation()}
                                        onClick={() => handleAspectRatioChange(ratio)}
                                    >
                                        <AspectRatioThumb ratio={ratio} color={selected ? theme.node.text : theme.node.muted} />
                                        <span>{ratio}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </section>
                ) : null}

                {/* 分辨率档位 + 生成张数（同屏并排紧凑展示） */}
                {showSize || showCount ? (
                    <section
                        className={showSize && showCount ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-2" : "space-y-1.5"}
                        aria-label="分辨率与张数"
                    >
                        {showSize ? (
                            <div className="space-y-1">
                                <div className="flex items-center justify-between gap-1">
                                    <SettingTitle color={theme.node.muted}>分辨率</SettingTitle>
                                    {settings.resolutionLockedAuto ? (
                                        <span className="text-[10px]" style={{ color: theme.node.muted }}>
                                            GIF 锁定 auto
                                        </span>
                                    ) : null}
                                </div>
                                <div
                                    className="grid grid-cols-3 gap-0.5 rounded-lg border p-0.5"
                                    style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                                >
                                    {LINGSHU_STANDARD_RESOLUTIONS.map((tier) => (
                                        <OptionPill
                                            key={tier}
                                            className="h-7 px-1"
                                            selected={!settings.resolutionLockedAuto && settings.resolution === tier}
                                            disabled={settings.resolutionLockedAuto}
                                            theme={theme}
                                            onClick={() => handleResolutionChange(tier)}
                                        >
                                            {tier}
                                        </OptionPill>
                                    ))}
                                </div>
                            </div>
                        ) : null}

                        {showCount ? (
                            <div className="space-y-1">
                                <SettingTitle color={theme.node.muted}>张数（1～4）</SettingTitle>
                                <div
                                    className="grid grid-cols-4 gap-0.5 rounded-lg border p-0.5"
                                    style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                                >
                                    {Array.from({ length: effectiveMaxCount }, (_, index) => index + 1).map((value) => (
                                        <OptionPill
                                            key={value}
                                            className="h-7 px-1 tabular-nums"
                                            selected={settings.count === value}
                                            theme={theme}
                                            onClick={() => onConfigChange("count", String(value))}
                                        >
                                            {value}
                                        </OptionPill>
                                    ))}
                                </div>
                            </div>
                        ) : null}
                    </section>
                ) : null}

                {/* 质量 */}
                {showQuality ? (
                    <section className="space-y-1" aria-label="质量">
                        <SettingTitle color={theme.node.muted}>质量</SettingTitle>
                        <div
                            className={
                                settings.allowedQualities.length <= 4
                                    ? "grid grid-cols-4 gap-0.5 rounded-lg border p-0.5"
                                    : "grid grid-cols-3 gap-0.5 rounded-lg border p-0.5"
                            }
                            style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                        >
                            {settings.allowedQualities.map((q) => (
                                <OptionPill
                                    key={q}
                                    className="h-7 px-1.5"
                                    selected={settings.quality === q}
                                    theme={theme}
                                    onClick={() => handleQualityChange(q)}
                                >
                                    {LINGSHU_QUALITY_LABELS[q]}
                                </OptionPill>
                            ))}
                        </div>
                    </section>
                ) : null}

                {/* 高级设置（低频参数折叠，启用非默认项时自动展开） */}
                <details
                    open={hasNonDefaultAdvanced}
                    data-testid="lingshu-advanced-settings"
                    className="group rounded-lg border px-2.5 py-2 text-xs"
                    style={{ borderColor: theme.node.stroke }}
                >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 select-none">
                        <span className="font-medium" style={{ color: theme.node.text }}>
                            高级设置
                        </span>
                        <span className="flex min-w-0 items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                            <span className="truncate">{advancedSummary}</span>
                            <ChevronDown
                                className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
                                aria-hidden="true"
                            />
                        </span>
                    </summary>

                    <div className="mt-2.5 space-y-2.5 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                        {/* 接口模式 */}
                        <section className="space-y-1" aria-label="接口模式">
                            <SettingTitle color={theme.node.muted}>接口模式</SettingTitle>
                            <div
                                className="grid grid-cols-2 gap-0.5 rounded-lg border p-0.5"
                                style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                            >
                                {LINGSHU_API_MODE_OPTIONS.map((item) => (
                                    <OptionPill
                                        key={item.value}
                                        className="h-7 px-1.5"
                                        selected={settings.apiMode === item.value}
                                        theme={theme}
                                        onClick={() => handleApiModeChange(item.value)}
                                    >
                                        {item.label}
                                    </OptionPill>
                                ))}
                            </div>
                        </section>

                        {/* 提示词模式 */}
                        <section className="space-y-1" aria-label="提示词模式">
                            <SettingTitle color={theme.node.muted}>提示词模式</SettingTitle>
                            <div
                                className="grid grid-cols-3 gap-0.5 rounded-lg border p-0.5"
                                style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                            >
                                {LINGSHU_PROMPT_MODE_OPTIONS.map((item) => (
                                    <OptionPill
                                        key={item.value}
                                        className="h-7 px-1"
                                        selected={settings.promptMode === item.value}
                                        title={item.description}
                                        theme={theme}
                                        onClick={() => handlePromptModeChange(item.value)}
                                    >
                                        {item.label}
                                    </OptionPill>
                                ))}
                            </div>
                        </section>

                        {/* 输出格式 */}
                        <section className="space-y-1.5" aria-label="输出格式">
                            <div className="flex items-center justify-between gap-2">
                                <SettingTitle color={theme.node.muted}>输出格式</SettingTitle>
                                <span className="text-[10px]" style={{ color: theme.node.muted }}>
                                    默认 JPEG
                                </span>
                            </div>
                            <div
                                className={
                                    settings.gifAllowed
                                        ? "grid grid-cols-4 gap-0.5 rounded-lg border p-0.5"
                                        : "grid grid-cols-3 gap-0.5 rounded-lg border p-0.5"
                                }
                                style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                            >
                                {LINGSHU_PRIMARY_FORMATS.map((item) => (
                                    <OptionPill
                                        key={item.value}
                                        className="h-7 whitespace-nowrap px-1"
                                        selected={settings.outputFormat === item.value}
                                        theme={theme}
                                        onClick={() => handleOutputFormatChange(item.value)}
                                    >
                                        {item.value === "jpeg" ? "JPEG" : item.label}
                                    </OptionPill>
                                ))}
                                {settings.gifAllowed ? (
                                    <OptionPill
                                        className="h-7 whitespace-nowrap px-1"
                                        selected={settings.outputFormat === "gif"}
                                        theme={theme}
                                        onClick={() => handleOutputFormatChange("gif")}
                                    >
                                        GIF
                                    </OptionPill>
                                ) : null}
                            </div>

                            {!settings.gifAllowed ? (
                                <p className="m-0 text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                                    {isEditMode
                                        ? "参考图编辑模式仅支持 JPEG / PNG / WebP。"
                                        : settings.apiMode !== "images"
                                          ? "切换到 Images 接口模式（非编辑）可启用 GIF / SVG。"
                                          : `当前模型（${activeModelOption.label}）未声明支持 GIF。`}
                                </p>
                            ) : null}

                            {/* GIF 动图参数 */}
                            {settings.isGif ? (
                                <div
                                    className="space-y-2 rounded-lg border p-2"
                                    style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                                >
                                    <div className="flex items-center justify-between text-xs">
                                        <span style={{ color: theme.node.muted }}>GIF 动画参数</span>
                                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                            resolution=auto
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <label className="block space-y-1 text-xs">
                                            <span style={{ color: theme.node.muted }}>
                                                帧数（{LINGSHU_FRAME_COUNT_MIN}～{LINGSHU_FRAME_COUNT_MAX}）
                                            </span>
                                            <input
                                                aria-label="GIF 帧数"
                                                type="number"
                                                min={LINGSHU_FRAME_COUNT_MIN}
                                                max={LINGSHU_FRAME_COUNT_MAX}
                                                step={1}
                                                className="h-7 w-full rounded-md border px-2 text-xs tabular-nums"
                                                style={{
                                                    background: theme.canvas.background,
                                                    color: theme.node.text,
                                                    borderColor: theme.node.stroke,
                                                }}
                                                value={settings.frameCount}
                                                onChange={(event) => {
                                                    const next = normalizeLingshuFrameCount(event.target.value);
                                                    onConfigChange("lingshuFrameCount", String(next));
                                                }}
                                            />
                                        </label>
                                        <label className="block space-y-1 text-xs">
                                            <span style={{ color: theme.node.muted }}>
                                                帧时长（{LINGSHU_FRAME_DURATION_MIN}～{LINGSHU_FRAME_DURATION_MAX}ms）
                                            </span>
                                            <input
                                                aria-label="GIF 帧时长"
                                                type="number"
                                                min={LINGSHU_FRAME_DURATION_MIN}
                                                max={LINGSHU_FRAME_DURATION_MAX}
                                                step={LINGSHU_FRAME_DURATION_STEP}
                                                className="h-7 w-full rounded-md border px-2 text-xs tabular-nums"
                                                style={{
                                                    background: theme.canvas.background,
                                                    color: theme.node.text,
                                                    borderColor: theme.node.stroke,
                                                }}
                                                value={settings.frameDurationMs}
                                                onChange={(event) => {
                                                    const next = normalizeLingshuFrameDurationMs(event.target.value);
                                                    onConfigChange("lingshuFrameDurationMs", String(next));
                                                }}
                                            />
                                        </label>
                                    </div>
                                </div>
                            ) : null}

                            {/* SVG 矢量（标注已知限制） */}
                            <div
                                className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <div className="min-w-0 space-y-0.5">
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-xs font-medium" style={{ color: theme.node.text }}>
                                            SVG 矢量
                                        </span>
                                        <span
                                            className="rounded px-1 py-0.5 text-[10px]"
                                            style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                                        >
                                            受代理服务已知限制
                                        </span>
                                    </div>
                                    <p className="m-0 text-[10px] leading-snug" style={{ color: theme.node.muted }}>
                                        仅 Images 非编辑生成（保留 1K/2K/4K）。
                                    </p>
                                </div>
                                <OptionPill
                                    className="h-7 shrink-0 px-2.5"
                                    selected={settings.outputFormat === "svg"}
                                    disabled={!settings.svgAllowed}
                                    theme={theme}
                                    onClick={() => handleOutputFormatChange("svg")}
                                >
                                    SVG
                                </OptionPill>
                            </div>
                        </section>

                        {/* 复杂度（可选） */}
                        {settings.complexityAllowed ? (
                            <section className="space-y-1" aria-label="复杂度">
                                <SettingTitle color={theme.node.muted}>复杂度（complexity，可选）</SettingTitle>
                                <div
                                    className="grid grid-cols-4 gap-0.5 rounded-lg border p-0.5"
                                    style={{ borderColor: theme.node.stroke, background: theme.toolbar.itemHover }}
                                >
                                    {LINGSHU_COMPLEXITY_OPTIONS.map((item) => (
                                        <OptionPill
                                            key={item.value || "default"}
                                            className="h-7 px-1"
                                            selected={settings.complexity === item.value}
                                            theme={theme}
                                            onClick={() => handleComplexityChange(item.value)}
                                        >
                                            {item.label}
                                        </OptionPill>
                                    ))}
                                </div>
                            </section>
                        ) : null}
                    </div>
                </details>
            </div>
        </ImageSettingsTheme>
    );
}

export function applyImageSizeSelection(
    onConfigChange: ImageSettingsPanelProps["onConfigChange"],
    size: string,
    quality?: string,
) {
    onConfigChange("size", size);
    if (quality) onConfigChange("quality", quality);
}

export function ImageSettingsTheme({ theme, children }: { theme: CanvasTheme; children: ReactNode }) {
    return (
        <ConfigProvider
            theme={{
                token: {
                    colorBgContainer: theme.canvas.background,
                    colorBgElevated: theme.canvas.background,
                    colorBorder: theme.node.stroke,
                    colorPrimary: theme.node.activeStroke,
                    colorText: theme.node.text,
                    colorTextLightSolid: theme.node.panel,
                },
                components: {
                    Button: {
                        defaultBg: theme.canvas.background,
                        defaultBorderColor: theme.node.stroke,
                        defaultColor: theme.node.text,
                    },
                },
            }}
        >
            {children}
        </ConfigProvider>
    );
}

export function imageQualityLabel(value: string) {
    return (
        ({
            auto: "自动",
            standard: "标准",
            high: "高",
            xhigh: "超高",
            max: "最高",
            medium: "中",
            low: "低",
            "1k": "1K",
            "2k": "2K",
            "4k": "4K",
            "8k": "8K",
        } as Record<string, string>)[value.toLowerCase()] ||
        value ||
        "默认"
    );
}

export function imageCountDisplay(_config: AiConfig, _profile?: ImageCapabilityConfig, _seedream?: string) {
    return { title: "生成张数", unit: "张", supportsGroups: false as const, groupLimit: undefined as string | undefined };
}

export function imageSizeLabel(size: string, profile?: ImageCapabilityConfig) {
    const resolutionLabel = formatImageResolutionSize(size, profile?.size.presets || buildImageResolutionOptions([size]));
    return resolutionLabel !== size ? resolutionLabel : size;
}

function SettingTitle({ children, color }: { children: string; color: string }) {
    return (
        <div className="text-xs font-medium" style={{ color }}>
            {children}
        </div>
    );
}

function AspectRatioThumb({ ratio, color }: { ratio: LingshuAspectRatio; color: string }) {
    const [wRaw, hRaw] = ratio.split(":").map(Number);
    const w = Number.isFinite(wRaw) && wRaw > 0 ? wRaw : 1;
    const h = Number.isFinite(hRaw) && hRaw > 0 ? hRaw : 1;
    const maxEdge = 11;
    const minEdge = 4;
    const width = w >= h ? maxEdge : Math.max(minEdge, Math.round((w / h) * maxEdge));
    const height = h >= w ? maxEdge : Math.max(minEdge, Math.round((h / w) * maxEdge));
    return (
        <span
            aria-hidden="true"
            className="inline-block shrink-0 rounded-[2px] border"
            style={{ width, height, borderColor: color }}
        />
    );
}

function isDarkBackground(color: string): boolean {
    const hex = color.trim().replace(/^#/, "");
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return true;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return (r * 299 + g * 587 + b * 114) / 1000 < 128;
}
