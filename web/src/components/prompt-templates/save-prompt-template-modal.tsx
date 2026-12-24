import { useQueryClient } from "@tanstack/react-query";
import { App, Input, Select } from "antd";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import {
    PROMPT_TEMPLATE_ASPECT_RATIO_OPTIONS,
    PROMPT_TEMPLATE_CATEGORIES,
} from "@/lib/prompt-templates/catalog-filter";
import {
    createCustomPromptTemplate,
    PROMPT_TEMPLATES_QUERY_KEY,
    resolvePromptTemplateThumbUrl,
    updateCustomPromptTemplate,
    type PromptTemplateCategoryId,
    type PromptTemplateItem,
} from "@/services/api/prompt-templates";
import { resourceFileUrl } from "@/services/api/resources";
import "./prompt-templates.css";

export type SavePromptTemplateInitialValues = {
    title?: string;
    prompt?: string;
    category?: string;
    aspectRatio?: string;
    coverResourceId?: string;
    coverPreviewUrl?: string;
    tags?: string[];
};

export type SavePromptTemplateModalProps = {
    open: boolean;
    mode?: "create" | "edit" | "from-canvas";
    editingItem?: PromptTemplateItem | null;
    initialValues?: SavePromptTemplateInitialValues | null;
    onClose: () => void;
    onSaved?: (saved: PromptTemplateItem) => void;
};

const MAX_TITLE_LENGTH = 120;
const MAX_PROMPT_LENGTH = 12000;
const MAX_TAGS = 10;

function isValidCategoryId(value?: string): value is PromptTemplateCategoryId {
    return PROMPT_TEMPLATE_CATEGORIES.some((cat) => cat.id === value);
}

export function SavePromptTemplateModal({
    open,
    mode = "create",
    editingItem = null,
    initialValues = null,
    onClose,
    onSaved,
}: SavePromptTemplateModalProps) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [title, setTitle] = useState("");
    const [prompt, setPrompt] = useState("");
    const [category, setCategory] = useState<PromptTemplateCategoryId>("photography");
    const [aspectRatio, setAspectRatio] = useState("");
    const [coverResourceId, setCoverResourceId] = useState("");
    const [coverPreviewUrl, setCoverPreviewUrl] = useState("");
    const [tags, setTags] = useState<string[]>([]);
    const [tagInput, setTagInput] = useState("");
    const [saving, setSaving] = useState(false);
    const [errorText, setErrorText] = useState("");

    const isEditing = mode === "edit" && Boolean(editingItem);

    useEffect(() => {
        if (!open) return;
        setErrorText("");
        setTagInput("");
        if (isEditing && editingItem) {
            setTitle(editingItem.title || "");
            setPrompt(editingItem.prompt || "");
            setCategory(isValidCategoryId(editingItem.category) ? editingItem.category : "photography");
            setAspectRatio(editingItem.aspectRatio || "");
            setCoverResourceId(editingItem.coverResourceId || "");
            setCoverPreviewUrl(resolvePromptTemplateThumbUrl(editingItem));
            setTags(Array.isArray(editingItem.tags) ? editingItem.tags.slice(0, MAX_TAGS) : []);
            return;
        }
        setTitle(initialValues?.title?.slice(0, MAX_TITLE_LENGTH) || "");
        setPrompt(initialValues?.prompt?.slice(0, MAX_PROMPT_LENGTH) || "");
        setCategory(isValidCategoryId(initialValues?.category) ? initialValues.category : "photography");
        setAspectRatio(initialValues?.aspectRatio || "");
        const nextCoverId = initialValues?.coverResourceId?.trim() || "";
        setCoverResourceId(nextCoverId);
        setCoverPreviewUrl(
            initialValues?.coverPreviewUrl?.trim() || (nextCoverId ? resourceFileUrl(nextCoverId) : ""),
        );
        setTags(
            Array.isArray(initialValues?.tags)
                ? initialValues.tags.map((t) => t.trim()).filter(Boolean).slice(0, MAX_TAGS)
                : [],
        );
    }, [editingItem, initialValues, isEditing, open]);

    const commitTagDraft = (raw: string) => {
        const candidates = raw
            .split(/[,，、\n]+/)
            .map((part) => part.trim())
            .filter(Boolean);
        if (!candidates.length) {
            setTagInput("");
            return;
        }
        setTags((prev) => {
            const next = [...prev];
            for (const candidate of candidates) {
                if (next.length >= MAX_TAGS) break;
                if (!next.some((existing) => existing.toLowerCase() === candidate.toLowerCase())) {
                    next.push(candidate.slice(0, 24));
                }
            }
            return next;
        });
        setTagInput("");
    };

    const removeTag = (target: string) => {
        setTags((prev) => prev.filter((item) => item !== target));
    };

    const handleSubmit = async () => {
        const cleanTitle = title.trim();
        const cleanPrompt = prompt.trim();
        if (!cleanTitle) {
            setErrorText("请输入模板标题");
            return;
        }
        if (cleanTitle.length > MAX_TITLE_LENGTH) {
            setErrorText(`标题不能超过 ${MAX_TITLE_LENGTH} 个字符`);
            return;
        }
        if (!cleanPrompt) {
            setErrorText("请输入提示词内容");
            return;
        }
        if (cleanPrompt.length > MAX_PROMPT_LENGTH) {
            setErrorText(`提示词不能超过 ${MAX_PROMPT_LENGTH} 个字符`);
            return;
        }

        const pendingTags = [...tags];
        if (tagInput.trim() && pendingTags.length < MAX_TAGS) {
            for (const extra of tagInput.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean)) {
                if (pendingTags.length >= MAX_TAGS) break;
                if (!pendingTags.some((t) => t.toLowerCase() === extra.toLowerCase())) {
                    pendingTags.push(extra.slice(0, 24));
                }
            }
        }

        setSaving(true);
        setErrorText("");
        try {
            const payload = {
                title: cleanTitle,
                prompt: cleanPrompt,
                category,
                tags: pendingTags,
                aspectRatio: aspectRatio || undefined,
                coverResourceId: coverResourceId || undefined,
            };
            const result =
                isEditing && editingItem
                    ? await updateCustomPromptTemplate(editingItem.id, payload)
                    : await createCustomPromptTemplate(payload);

            await queryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
            message.success(isEditing ? "已更新自定义模板" : "已保存到我的模板");
            onSaved?.(result.item);
            onClose();
        } catch (error) {
            setErrorText(error instanceof Error ? error.message : "保存模板失败，请稍后重试");
        } finally {
            setSaving(false);
        }
    };

    const modalTitle = isEditing
        ? "编辑自定义模板"
        : mode === "from-canvas"
          ? "存为提示词模板"
          : "新建自定义模板";

    return (
        <AppModal
            variant="form"
            open={open}
            title={modalTitle}
            width={520}
            stageDocked={mode === "from-canvas"}
            closable={!saving}
            keyboard={!saving}
            maskClosable={!saving}
            okText={isEditing ? "保存修改" : "保存模板"}
            cancelText="取消"
            confirmLoading={saving}
            cancelButtonProps={{ disabled: saving }}
            onCancel={() => {
                if (!saving) onClose();
            }}
            onOk={() => void handleSubmit()}
        >
            <div className="pt-save-form">
                {coverPreviewUrl ? (
                    <div className="pt-save-cover-preview">
                        <img
                            src={coverPreviewUrl}
                            alt="模板封面预览"
                            className="pt-save-cover-thumb"
                        />
                        <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium">已关联本地封面图</div>
                            <div className="text-[11px] opacity-60">
                                可在模板库预览并一键用作参考图
                            </div>
                        </div>
                        <button
                            type="button"
                            className="pt-detail-mini-btn"
                            aria-label="移除封面图"
                            title="移除封面图"
                            onClick={() => {
                                setCoverResourceId("");
                                setCoverPreviewUrl("");
                            }}
                        >
                            <X className="size-3.5" />
                        </button>
                    </div>
                ) : null}

                <div className="pt-save-field">
                    <div className="pt-save-label-row">
                        <label htmlFor="pt-save-title">模板标题</label>
                        <span className="pt-save-hint">
                            {title.length}/{MAX_TITLE_LENGTH}
                        </span>
                    </div>
                    <Input
                        id="pt-save-title"
                        value={title}
                        maxLength={MAX_TITLE_LENGTH}
                        placeholder="例如：极简科技产品摄影棚打光"
                        onChange={(event) => setTitle(event.target.value)}
                    />
                </div>

                <div className="pt-save-row-two">
                    <div className="pt-save-field">
                        <label className="pt-save-label-row" htmlFor="pt-save-category">
                            分类
                        </label>
                        <Select
                            id="pt-save-category"
                            value={category}
                            options={PROMPT_TEMPLATE_CATEGORIES.map((cat) => ({
                                value: cat.id,
                                label: cat.label,
                            }))}
                            onChange={(val) => setCategory(val as PromptTemplateCategoryId)}
                        />
                    </div>
                    <div className="pt-save-field">
                        <label className="pt-save-label-row" htmlFor="pt-save-ratio">
                            建议比例
                        </label>
                        <Select
                            id="pt-save-ratio"
                            value={aspectRatio}
                            options={PROMPT_TEMPLATE_ASPECT_RATIO_OPTIONS.map((opt) => ({
                                value: opt.value,
                                label: opt.label,
                            }))}
                            onChange={(val) => setAspectRatio(val)}
                        />
                    </div>
                </div>

                <div className="pt-save-field">
                    <div className="pt-save-label-row">
                        <label htmlFor="pt-save-prompt">提示词正文</label>
                        <span className="pt-save-hint">
                            {prompt.length}/{MAX_PROMPT_LENGTH}
                        </span>
                    </div>
                    <Input.TextArea
                        id="pt-save-prompt"
                        value={prompt}
                        maxLength={MAX_PROMPT_LENGTH}
                        autoSize={{ minRows: 5, maxRows: 10 }}
                        placeholder="输入完整生图提示词，支持中英文..."
                        onChange={(event) => setPrompt(event.target.value)}
                    />
                </div>

                <div className="pt-save-field">
                    <div className="pt-save-label-row">
                        <label htmlFor="pt-save-tags">标签（可选）</label>
                        <span className="pt-save-hint">
                            {tags.length}/{MAX_TAGS}
                        </span>
                    </div>
                    <Input
                        id="pt-save-tags"
                        value={tagInput}
                        disabled={tags.length >= MAX_TAGS}
                        placeholder="输入标签后按回车或逗号添加，例如：棚拍, 赛博朋克"
                        onChange={(event) => setTagInput(event.target.value)}
                        onPressEnter={(event) => {
                            event.preventDefault();
                            commitTagDraft(tagInput);
                        }}
                        onBlur={() => {
                            if (tagInput.trim()) commitTagDraft(tagInput);
                        }}
                    />
                    {tags.length > 0 ? (
                        <div className="pt-save-tags-list">
                            {tags.map((tag) => (
                                <span key={tag} className="pt-save-tag-chip">
                                    <span>{tag}</span>
                                    <button
                                        type="button"
                                        className="pt-save-tag-remove"
                                        aria-label={`移除标签 ${tag}`}
                                        onClick={() => removeTag(tag)}
                                    >
                                        <X className="size-3" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    ) : null}
                </div>

                {errorText ? (
                    <p role="alert" className="m-0 text-xs text-destructive">
                        {errorText}
                    </p>
                ) : null}
            </div>
        </AppModal>
    );
}
