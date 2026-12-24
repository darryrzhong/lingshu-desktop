export type LingshuApiMode = "responses" | "images";
export type LingshuPromptMode = "original" | "faithful" | "creative";
export type LingshuAspectRatio = "1:1" | "4:5" | "5:4" | "3:4" | "4:3" | "2:3" | "3:2" | "9:16" | "16:9" | "9:21" | "21:9";
export type LingshuStandardResolution = "1K" | "2K" | "4K";
export type LingshuResolution = LingshuStandardResolution | "auto";
export type LingshuQuality = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
export type LingshuOutputFormat = "jpeg" | "png" | "webp" | "gif" | "svg";
export type LingshuComplexity = "" | "low" | "medium" | "high";
export type LingshuModeration = "auto" | "low";

export type LingshuModelOption = {
    id: string;
    label: string;
    isAuto?: boolean;
    availableOnline?: boolean;
    verifiedStatus?: string;
    qualities: string[];
    formats: string[];
    complexities?: string[];
    markup?: boolean;
    maxImages?: number;
    maxInputs?: number;
};

export type LingshuImageSettingsInput = {
    model?: string;
    size?: string;
    quality?: string;
    outputFormat?: string;
    count?: string | number;
    lingshuApiMode?: string;
    lingshuAspectRatio?: string;
    lingshuResolution?: string;
    lingshuPromptMode?: string;
    lingshuComplexity?: string;
    lingshuFrameCount?: string | number;
    lingshuFrameDurationMs?: string | number;
    lingshuMainModel?: string;
    lingshuModeration?: string;
    imageControls?: Record<string, string | number | boolean>;
};

export type NormalizedLingshuImageSettings = {
    apiMode: LingshuApiMode;
    model: string;
    aspectRatio: LingshuAspectRatio;
    resolution: LingshuResolution;
    quality: LingshuQuality;
    promptMode: LingshuPromptMode;
    outputFormat: LingshuOutputFormat;
    complexity: LingshuComplexity;
    frameCount: number;
    frameDurationMs: number;
    count: number;
    mainModel?: string;
    moderation: LingshuModeration;
    isGif: boolean;
    isSvg: boolean;
    resolutionLockedAuto: boolean;
    gifAllowed: boolean;
    svgAllowed: boolean;
    complexityAllowed: boolean;
    allowedQualities: LingshuQuality[];
};

export const LINGSHU_API_MODE_OPTIONS: ReadonlyArray<{ value: LingshuApiMode; label: string; shortLabel: string }> = [
    { value: "responses", label: "Responses（默认）", shortLabel: "Responses" },
    { value: "images", label: "Images", shortLabel: "Images" },
];

export const LINGSHU_ASPECT_RATIOS: ReadonlyArray<LingshuAspectRatio> = [
    "1:1",
    "4:5",
    "5:4",
    "3:4",
    "4:3",
    "2:3",
    "3:2",
    "9:16",
    "16:9",
    "9:21",
    "21:9",
];

export const LINGSHU_STANDARD_RESOLUTIONS: ReadonlyArray<LingshuStandardResolution> = ["1K", "2K", "4K"];

export const LINGSHU_BASE_QUALITIES: ReadonlyArray<LingshuQuality> = ["auto", "low", "medium", "high"];
export const LINGSHU_ALL_QUALITIES: ReadonlyArray<LingshuQuality> = ["auto", "low", "medium", "high", "xhigh", "max"];

export const LINGSHU_QUALITY_LABELS: Readonly<Record<LingshuQuality, string>> = {
    auto: "auto",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
};

export const LINGSHU_PROMPT_MODE_OPTIONS: ReadonlyArray<{ value: LingshuPromptMode; label: string; description: string }> = [
    { value: "original", label: "original（默认）", description: "保留原始提示词正文" },
    { value: "faithful", label: "faithful", description: "强调主体、文字与构图保真" },
    { value: "creative", label: "creative", description: "允许理解意图并适度发挥" },
];

export const LINGSHU_PRIMARY_FORMATS: ReadonlyArray<{ value: "jpeg" | "png" | "webp"; label: string }> = [
    { value: "jpeg", label: "JPEG（默认）" },
    { value: "png", label: "PNG" },
    { value: "webp", label: "WebP" },
];

export const LINGSHU_COMPLEXITY_OPTIONS: ReadonlyArray<{ value: LingshuComplexity; label: string }> = [
    { value: "", label: "默认" },
    { value: "low", label: "low" },
    { value: "medium", label: "medium" },
    { value: "high", label: "high" },
];

export const LINGSHU_FRAME_COUNT_MIN = 2;
export const LINGSHU_FRAME_COUNT_MAX = 16;
export const LINGSHU_DEFAULT_FRAME_COUNT = 9;

export const LINGSHU_FRAME_DURATION_MIN = 20;
export const LINGSHU_FRAME_DURATION_MAX = 2000;
export const LINGSHU_FRAME_DURATION_STEP = 10;
export const LINGSHU_DEFAULT_FRAME_DURATION_MS = 200;

export const LINGSHU_COUNT_MIN = 1;
export const LINGSHU_COUNT_MAX = 4;

export const LINGSHU_DEFAULT_ASPECT_RATIO: LingshuAspectRatio = "9:16";
export const LINGSHU_DEFAULT_RESOLUTION: LingshuStandardResolution = "2K";
export const LINGSHU_DEFAULT_QUALITY: LingshuQuality = "high";
export const LINGSHU_DEFAULT_OUTPUT_FORMAT: LingshuOutputFormat = "jpeg";

export const LINGSHU_PRESET_DIMENSIONS: Readonly<Record<LingshuAspectRatio, Record<LingshuStandardResolution, string>>> = {
    "1:1": { "1K": "1024x1024", "2K": "2048x2048", "4K": "2880x2880" },
    "4:5": { "1K": "1024x1280", "2K": "1600x2000", "4K": "2560x3200" },
    "5:4": { "1K": "1280x1024", "2K": "2000x1600", "4K": "3200x2560" },
    "3:4": { "1K": "1152x1536", "2K": "1536x2048", "4K": "2448x3264" },
    "4:3": { "1K": "1536x1152", "2K": "2048x1536", "4K": "3264x2448" },
    "2:3": { "1K": "1024x1536", "2K": "1344x2016", "4K": "2336x3504" },
    "3:2": { "1K": "1536x1024", "2K": "2016x1344", "4K": "3504x2336" },
    "9:16": { "1K": "864x1536", "2K": "1152x2048", "4K": "2160x3840" },
    "16:9": { "1K": "1536x864", "2K": "2048x1152", "4K": "3840x2160" },
    "9:21": { "1K": "672x1568", "2K": "1152x2688", "4K": "1632x3808" },
    "21:9": { "1K": "1568x672", "2K": "2688x1152", "4K": "3808x1632" },
};

export const LINGSHU_AUTO_MODEL_OPTION: LingshuModelOption = {
    id: "auto",
    label: "Auto 自动选模（默认）",
    isAuto: true,
    qualities: ["auto", "low", "medium", "high", "xhigh", "max"],
    formats: ["jpeg", "png", "webp", "gif", "svg"],
    complexities: ["low", "medium", "high"],
    markup: true,
    maxImages: 4,
    maxInputs: 16,
};

const VALID_ASPECT_RATIO_SET = new Set<string>(LINGSHU_ASPECT_RATIOS);
const VALID_QUALITY_SET = new Set<string>(LINGSHU_ALL_QUALITIES);
const VALID_PROMPT_MODE_SET = new Set<string>(["original", "faithful", "creative"]);
const VALID_COMPLEXITY_SET = new Set<string>(["low", "medium", "high"]);

export function stripChannelModelPrefix(model?: string): string {
    const raw = String(model || "").trim();
    if (!raw) return "auto";
    const sep = raw.indexOf("::");
    const stripped = sep >= 0 ? raw.slice(sep + 2).trim() : raw;
    return stripped || "auto";
}

export function isLingshuAutoModel(model?: string): boolean {
    const normalized = stripChannelModelPrefix(model).toLowerCase();
    return !normalized || normalized === "auto";
}

export function normalizeLingshuApiMode(raw?: string): LingshuApiMode {
    return String(raw || "").trim().toLowerCase() === "images" ? "images" : "responses";
}

export function normalizeLingshuPromptMode(raw?: string): LingshuPromptMode {
    const v = String(raw || "").trim().toLowerCase();
    return VALID_PROMPT_MODE_SET.has(v) ? (v as LingshuPromptMode) : "original";
}

export function normalizeLingshuAspectRatio(raw?: string, fallbackSize?: string): LingshuAspectRatio {
    for (const candidate of [raw, fallbackSize]) {
        const trimmed = String(candidate || "").trim();
        if (VALID_ASPECT_RATIO_SET.has(trimmed)) {
            return trimmed as LingshuAspectRatio;
        }
        // Extract ratio if encoded like "9:16-2k" or "16:9(2k)"
        const match = trimmed.match(/\b(\d+:\d+)\b/);
        if (match && VALID_ASPECT_RATIO_SET.has(match[1])) {
            return match[1] as LingshuAspectRatio;
        }
    }
    return LINGSHU_DEFAULT_ASPECT_RATIO;
}

export function normalizeLingshuStandardResolution(raw?: string): LingshuStandardResolution {
    const upper = String(raw || "").trim().toUpperCase();
    if (upper === "1K" || upper === "2K" || upper === "4K") return upper;
    return LINGSHU_DEFAULT_RESOLUTION;
}

export function findLingshuModelOption(model: string, models?: ReadonlyArray<LingshuModelOption>): LingshuModelOption | undefined {
    const id = stripChannelModelPrefix(model);
    if (id.toLowerCase() === "auto") {
        return models?.find((item) => item.id === "auto" || item.isAuto) ?? LINGSHU_AUTO_MODEL_OPTION;
    }
    return models?.find((item) => item.id === id);
}

export function allowedLingshuQualities(model: string, modelInfo?: LingshuModelOption): LingshuQuality[] {
    if (isLingshuAutoModel(model)) {
        return [...LINGSHU_ALL_QUALITIES];
    }
    if (modelInfo?.qualities?.length) {
        const declared = modelInfo.qualities
            .map((item) => item.trim().toLowerCase())
            .filter((item): item is LingshuQuality => VALID_QUALITY_SET.has(item));
        if (declared.length) return Array.from(new Set(declared));
    }
    if (/flare|sunburst/i.test(stripChannelModelPrefix(model))) {
        return [...LINGSHU_ALL_QUALITIES];
    }
    return [...LINGSHU_BASE_QUALITIES];
}

export function supportsLingshuGif(apiMode: LingshuApiMode, isEditMode: boolean, model: string, modelInfo?: LingshuModelOption): boolean {
    if (apiMode !== "images" || isEditMode) return false;
    if (isLingshuAutoModel(model)) return true;
    if (modelInfo?.formats?.length) {
        return modelInfo.formats.some((f) => f.trim().toLowerCase() === "gif");
    }
    return /2\.6-(?:flare|sunburst)/i.test(stripChannelModelPrefix(model));
}

export function supportsLingshuSvg(apiMode: LingshuApiMode, isEditMode: boolean, model: string, modelInfo?: LingshuModelOption): boolean {
    if (apiMode !== "images" || isEditMode) return false;
    if (isLingshuAutoModel(model)) return true;
    if (modelInfo?.formats?.length) {
        return modelInfo.formats.some((f) => f.trim().toLowerCase() === "svg");
    }
    return /2\.6-(?:flare|sunburst)/i.test(stripChannelModelPrefix(model));
}

export function supportsLingshuComplexity(model: string, modelInfo?: LingshuModelOption): boolean {
    if (isLingshuAutoModel(model)) return true;
    if (modelInfo) {
        return Boolean(modelInfo.complexities && modelInfo.complexities.length > 0);
    }
    return /2\.6-(?:flare|sunburst)/i.test(stripChannelModelPrefix(model));
}

export function normalizeLingshuFrameCount(raw: unknown): number {
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(n) || n <= 0) return LINGSHU_DEFAULT_FRAME_COUNT;
    return Math.max(LINGSHU_FRAME_COUNT_MIN, Math.min(LINGSHU_FRAME_COUNT_MAX, Math.round(n)));
}

export function normalizeLingshuFrameDurationMs(raw: unknown): number {
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(n) || n <= 0) return LINGSHU_DEFAULT_FRAME_DURATION_MS;
    const clamped = Math.max(LINGSHU_FRAME_DURATION_MIN, Math.min(LINGSHU_FRAME_DURATION_MAX, n));
    return Math.round(clamped / LINGSHU_FRAME_DURATION_STEP) * LINGSHU_FRAME_DURATION_STEP;
}

export function normalizeLingshuCount(raw: unknown, maxCount = LINGSHU_COUNT_MAX): number {
    const cap = Math.max(LINGSHU_COUNT_MIN, Math.min(LINGSHU_COUNT_MAX, Math.floor(maxCount) || LINGSHU_COUNT_MAX));
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(n) || n < 1) return LINGSHU_COUNT_MIN;
    return Math.max(LINGSHU_COUNT_MIN, Math.min(cap, Math.floor(n)));
}

export function normalizeLingshuImageSettings(
    input: LingshuImageSettingsInput,
    options?: {
        isEditMode?: boolean;
        models?: ReadonlyArray<LingshuModelOption>;
        maxCount?: number;
    },
): NormalizedLingshuImageSettings {
    const isEditMode = Boolean(options?.isEditMode);
    const apiMode = normalizeLingshuApiMode(input.lingshuApiMode ?? stringControl(input.imageControls, "api_mode"));
    const rawModel = stripChannelModelPrefix(input.model);
    const model = isLingshuAutoModel(rawModel) ? "auto" : rawModel;
    const modelInfo = findLingshuModelOption(model, options?.models);
    const allowedQualities = allowedLingshuQualities(model, modelInfo);
    const rawQuality = String(input.quality || "").trim().toLowerCase();
    const quality: LingshuQuality = allowedQualities.includes(rawQuality as LingshuQuality)
        ? (rawQuality as LingshuQuality)
        : allowedQualities.includes(LINGSHU_DEFAULT_QUALITY)
          ? LINGSHU_DEFAULT_QUALITY
          : allowedQualities[0] || LINGSHU_DEFAULT_QUALITY;

    const gifAllowed = supportsLingshuGif(apiMode, isEditMode, model, modelInfo);
    const svgAllowed = supportsLingshuSvg(apiMode, isEditMode, model, modelInfo);
    const complexityAllowed = supportsLingshuComplexity(model, modelInfo);

    const rawFormat = String(input.outputFormat || "").trim().toLowerCase();
    let outputFormat: LingshuOutputFormat = LINGSHU_DEFAULT_OUTPUT_FORMAT;
    if (rawFormat === "jpeg" || rawFormat === "jpg") outputFormat = "jpeg";
    else if (rawFormat === "png") outputFormat = "png";
    else if (rawFormat === "webp") outputFormat = "webp";
    else if (rawFormat === "gif" && gifAllowed) outputFormat = "gif";
    else if (rawFormat === "svg" && svgAllowed) outputFormat = "svg";

    const isGif = outputFormat === "gif";
    const isSvg = outputFormat === "svg";
    const aspectRatio = normalizeLingshuAspectRatio(input.lingshuAspectRatio, input.size);
    const resolution: LingshuResolution = isGif ? "auto" : normalizeLingshuStandardResolution(input.lingshuResolution);
    const promptMode = normalizeLingshuPromptMode(input.lingshuPromptMode ?? stringControl(input.imageControls, "prompt_mode"));

    const rawComplexity = String(input.lingshuComplexity ?? stringControl(input.imageControls, "complexity") ?? "").trim().toLowerCase();
    const complexity: LingshuComplexity = complexityAllowed && VALID_COMPLEXITY_SET.has(rawComplexity) ? (rawComplexity as LingshuComplexity) : "";

    const frameCount = normalizeLingshuFrameCount(input.lingshuFrameCount ?? input.imageControls?.frame_count);
    const frameDurationMs = normalizeLingshuFrameDurationMs(input.lingshuFrameDurationMs ?? input.imageControls?.frame_duration_ms);
    const modelMaxImages = modelInfo?.maxImages ? Math.min(LINGSHU_COUNT_MAX, modelInfo.maxImages) : LINGSHU_COUNT_MAX;
    const effectiveMaxCount = options?.maxCount ? Math.min(options.maxCount, modelMaxImages) : modelMaxImages;
    const count = normalizeLingshuCount(input.count, effectiveMaxCount);
    const mainModel = String(input.lingshuMainModel || "").trim() || undefined;
    const moderation: LingshuModeration = String(input.lingshuModeration || "").trim().toLowerCase() === "low" ? "low" : "auto";

    return {
        apiMode,
        model,
        aspectRatio,
        resolution,
        quality,
        promptMode,
        outputFormat,
        complexity,
        frameCount,
        frameDurationMs,
        count,
        mainModel,
        moderation,
        isGif,
        isSvg,
        resolutionLockedAuto: isGif,
        gifAllowed,
        svgAllowed,
        complexityAllowed,
        allowedQualities,
    };
}

export function validateLingshuImageSettings(
    settings: NormalizedLingshuImageSettings,
    options?: { isEditMode?: boolean; rawFrameCount?: number; rawFrameDurationMs?: number },
): string[] {
    const errors: string[] = [];
    if (!VALID_ASPECT_RATIO_SET.has(settings.aspectRatio)) {
        errors.push(`不支持的宽高比：${settings.aspectRatio}`);
    }
    if (settings.count < LINGSHU_COUNT_MIN || settings.count > LINGSHU_COUNT_MAX) {
        errors.push(`生成张数必须在 ${LINGSHU_COUNT_MIN}～${LINGSHU_COUNT_MAX} 之间`);
    }
    if (settings.outputFormat === "gif") {
        if (settings.apiMode !== "images") errors.push("GIF 输出仅支持 Images 接口模式");
        if (options?.isEditMode) errors.push("GIF 输出不支持参考图编辑模式");
        if (settings.resolution !== "auto") errors.push("GIF 输出必须使用 auto 分辨率");
        if (options?.rawFrameCount !== undefined && (options.rawFrameCount < LINGSHU_FRAME_COUNT_MIN || options.rawFrameCount > LINGSHU_FRAME_COUNT_MAX)) {
            errors.push(`GIF 帧数必须在 ${LINGSHU_FRAME_COUNT_MIN}～${LINGSHU_FRAME_COUNT_MAX} 之间`);
        }
        if (
            options?.rawFrameDurationMs !== undefined &&
            (options.rawFrameDurationMs < LINGSHU_FRAME_DURATION_MIN ||
                options.rawFrameDurationMs > LINGSHU_FRAME_DURATION_MAX ||
                options.rawFrameDurationMs % LINGSHU_FRAME_DURATION_STEP !== 0)
        ) {
            errors.push(`GIF 帧时长必须在 ${LINGSHU_FRAME_DURATION_MIN}～${LINGSHU_FRAME_DURATION_MAX}ms 之间且为 10ms 倍数`);
        }
    }
    if (settings.outputFormat === "svg") {
        if (settings.apiMode !== "images") errors.push("SVG 输出仅支持 Images 接口模式");
        if (options?.isEditMode) errors.push("SVG 输出不支持参考图编辑模式");
    }
    return errors;
}

export function formatLingshuSettingsSummary(settings: NormalizedLingshuImageSettings, showCount = true): string {
    const parts: string[] = [
        settings.apiMode === "images" ? "Images" : "Responses",
        settings.model === "auto" ? "Auto" : settings.model,
        settings.aspectRatio,
        settings.resolutionLockedAuto ? "auto" : settings.resolution,
        settings.quality,
        settings.outputFormat.toUpperCase(),
    ];
    if (settings.isGif) {
        parts.push(`${settings.frameCount}帧`);
    }
    if (showCount) {
        parts.push(`${settings.count} 张`);
    }
    return parts.join(" · ");
}

function stringControl(controls: Record<string, string | number | boolean> | undefined, key: string): string | undefined {
    const val = controls?.[key];
    return typeof val === "string" ? val : undefined;
}
