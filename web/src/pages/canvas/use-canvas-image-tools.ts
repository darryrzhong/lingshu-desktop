import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { useAppProps } from "antd/es/app/context";
import { nanoid } from "nanoid";

import type { CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import type { LingshuMarkupSubmitPayload } from "@/components/canvas/canvas-image-annotation-model";
import type { CanvasImageMaskEditPayload } from "@/components/canvas/canvas-node-mask-edit-dialog";
import type { ImageUpscaleParams } from "@/lib/canvas/canvas-image-data";
type CanvasImageUpscaleParams = ImageUpscaleParams;
import { buildAngleLabel, buildAnglePrompt, type CanvasImageAngleParams } from "@/lib/canvas/canvas-angle";
import { buildLightingLabel, type CanvasImageLightingOptions } from "@/lib/canvas/canvas-lighting";
import { clearLiveColorGradePreview, renderColorGradedBlob, type CanvasColorGrade } from "@/lib/canvas/canvas-color-grade";
import type { CanvasEmotionParams } from "@/lib/canvas/canvas-emotion";
type CanvasImageEmotionPayload = CanvasEmotionParams & { label: string; imageWidth: number; imageHeight: number };
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { cropDataUrl, splitDataUrl, upscaleDataUrl, type ImageSplitParams as CanvasImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { isValidGridSplit, layoutGridSplitCells } from "@/lib/canvas/canvas-grid-split";
import { buildGenerationTaskNodeResult, imageMetadata, reuseGeneratedMediaStorageKey } from "@/lib/canvas/canvas-generation-task-sync";
import { projectCanvasGenerationSubmission } from "@/lib/canvas/canvas-generation-live-target";
import { findAvailableGenerationGroupPosition, imageGenerationChildPosition, imageGenerationGroupSize } from "@/lib/canvas/canvas-generation-layout";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { cancelIncompleteImageBatch } from "@/lib/canvas/canvas-image-batch-retry";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { resolveCanvasStyleExecution } from "@/lib/canvas/canvas-style-execution";
import { buildGenerationConfig, buildImageGenerationMetadata, nodeReferenceImage, isGenerationCanceled, runBackendCanvasGenerationTask, runCanvasGenerationTaskToConsumer } from "@/lib/canvas/canvas-project-generation";
import {
    ensureSourceImageResourceId,
    readNodeLingshuTaskId,
    sanitizeLingshuMarkupConfig,
    uploadLingshuMarkupPng,
    validateLingshuMarkupPrompt,
} from "@/lib/canvas/lingshu-markup-edit";
import {
    canvasNodeHasPendingOutcomeResult,
    deliveryPendingTaskOutcome,
    isLingshuUnknownOutcome,
    lingshuUnknownTaskOutcome,
    type TaskOutcome,
} from "@/lib/task-outcome";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { buildFullImageEmotionEdit } from "@/lib/canvas/canvas-emotion";
import { DEFAULT_PORTRAIT_TEXTURE_SETTINGS } from "@/lib/canvas/canvas-portrait-texture";
import { IMAGE_PROMPT_REVERSE, VIDEO_PROMPT_REVERSE } from "@/lib/prompts";
import { createPortraitTextureNode } from "@/lib/canvas/canvas-image-source";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { generationErrorMessage } from "@/lib/generation-error";
import { formatMaskEditPrompt, imageEditOutputGroups, imageEditPlan } from "@/lib/canvas/canvas-image-edit-plan";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { resolveReversePromptModel } from "@/lib/media-review-model";
import { defaultImageParamsForModel, normalizeMaskEditQuality, normalizeMaskEditSize, resolveMaskEditModel } from "@/lib/model-selection";
import { navigateToSettings } from "@/lib/settings-navigation";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { fetchLingshuTextModels, streamLingshuImageReversePrompt } from "@/services/api/lingshu";
import { resolveSelectedLingshuTextModel } from "@/components/canvas/canvas-lingshu-text-model-select";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import type { GenerationTask } from "@/services/api/task-center";
import { defaultConfig, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import { canvasGenerationFailureMetadata, canvasImagePendingResultMessage } from "./canvas-generation-failure";
import { LINGSHU_UNKNOWN_ERROR_MESSAGE, resolveLingshuTaskSlots } from "./canvas-image-generation-executor";
import { findTextPolishChildPosition } from "./canvas-text-generation-executor";
import type { createCanvasMediaOperation } from "./canvas-media-operation";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
const NODE_STATUS_IDLE = "idle" as const;

export function buildReversePromptNodePair(node: CanvasNodeData, textModel?: string) {
    const isVideo = node.type === CanvasNodeType.Video;
    const reverseInstruction = isVideo ? VIDEO_PROMPT_REVERSE : IMAGE_PROMPT_REVERSE;
    const gap = 96;
    const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const resultSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const centerY = node.position.y + node.height / 2;
    const textNode: CanvasNodeData = {
        ...createCanvasNode(CanvasNodeType.Text, { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY }, { content: reverseInstruction, status: NODE_STATUS_SUCCESS, fontSize: 14 }),
        title: isVideo ? "视频反推提示词" : "反推提示词",
    };
    const resultNode: CanvasNodeData = {
        ...createCanvasNode(CanvasNodeType.Text, { x: textNode.position.x + textNode.width + gap + resultSpec.width / 2, y: centerY }, {
            content: "", generationMode: "text", model: textModel || defaultConfig.textModel,
            count: 1, composerContent: isVideo ? "参考视频：@视频1\n任务说明：@文本1" : "参考图片：@图片1\n任务说明：@文本1",
        }),
        title: isVideo ? "视频反推提示词结果" : "反推提示词结果",
    };
    const connections: CanvasConnection[] = [
        { id: nanoid(), fromNodeId: node.id, toNodeId: resultNode.id },
        { id: nanoid(), fromNodeId: textNode.id, toNodeId: resultNode.id },
    ];
    return { textNode, resultNode, connections };
}

export type UseCanvasImageToolsOptions = {
    pageUi: CanvasPageUiStoreHook;
    projectId: string;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setRunningNodeId: Dispatch<SetStateAction<string | null>>;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController) => AbortController;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => void;
    bindGenerationTask: (targetNodeId: string, task: GenerationTask) => void;
    applyGenerationTaskResult?: (targetNodeId: string, task: GenerationTask) => Promise<void>;
    beginMediaOperation: () => ReturnType<typeof createCanvasMediaOperation>;
    persistMediaNodes: (mediaNodes: CanvasNodeData[], mediaConnections?: CanvasConnection[], options?: { signal?: AbortSignal }) => Promise<Map<string, string>>;
    message: useAppProps["message"];
};

export function useCanvasImageTools({
    pageUi, projectId, nodesRef, setNodes, setConnections, setRunningNodeId,
    startGenerationRequest, finishGenerationRequest, bindGenerationTask, applyGenerationTaskResult, beginMediaOperation, persistMediaNodes, message,
}: UseCanvasImageToolsOptions) {
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [annotationNodeId, setAnnotationNodeId] = useState<string | null>(null);
    const [colorGradeNodeId, setColorGradeNodeId] = useState<string | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [lightingNodeId, setLightingNodeId] = useState<string | null>(null);
    const [emotionNodeId, setEmotionNodeId] = useState<string | null>(null);

    const clearDeletedImageNodes = useCallback((removedIds: Set<string>) => {
        const clear = (current: string | null) => (current && removedIds.has(current) ? null : current);
        setCropNodeId(clear);
        setAnnotationNodeId(clear);
        setColorGradeNodeId((current) => {
            if (current && removedIds.has(current)) {
                clearLiveColorGradePreview(current);
                return null;
            }
            return current;
        });
        setMaskEditNodeId(clear);
        setUpscaleNodeId(clear);
        setAngleNodeId(clear);
        setLightingNodeId(clear);
        setEmotionNodeId(clear);
    }, []);

    useEffect(() => {
        setCropNodeId(null);
        setAnnotationNodeId(null);
        setColorGradeNodeId(null);
        clearLiveColorGradePreview();
        setMaskEditNodeId(null);
        setUpscaleNodeId(null);
        setAngleNodeId(null);
        setLightingNodeId(null);
        setEmotionNodeId(null);
    }, [projectId]);

    const resolveImageEditStyle = useCallback((node: CanvasNodeData, prompt: string, config: AiConfig) => {
        try {
            const runtime = resolveCanvasStyleExecution(nodesRef.current, node, prompt, config, "image");
            return {
                prompt: runtime?.prompt || prompt,
                metadata: runtime ? { styleProfileJson: runtime.profileJson, styleExecutionPlan: runtime.plan } : {},
            };
        } catch (error) {
            message.error(generationErrorMessage(error));
            return null;
        }
    }, [message, nodesRef]);

    const runLingshuImageReversePrompt = useCallback(
        async (sourceNode: CanvasNodeData, existingTargetNode?: CanvasNodeData) => {
            const operation = beginMediaOperation();
            if (!operation.isCurrent()) return;
            if (!sourceNode.metadata?.content && !sourceNode.metadata?.storageKey) {
                message.warning("图片节点为空，无法反推提示词");
                return;
            }

            let selection: { providerId: string; model: string } | null = null;
            try {
                const textModelsResp = await operation.wait(fetchLingshuTextModels());
                if (!operation.isCurrent()) return;
                const prefs = useCreationPreferencesStore.getState().preferences;
                const nodeSelection = existingTargetNode
                    ? {
                          providerId: existingTargetNode.metadata?.lingshuTextProviderId,
                          model: existingTargetNode.metadata?.lingshuTextModel,
                      }
                    : null;
                const savedSelection =
                    prefs.textProviderId && prefs.textModel
                        ? { providerId: prefs.textProviderId, model: prefs.textModel }
                        : null;
                selection = resolveSelectedLingshuTextModel(
                    textModelsResp.groups,
                    textModelsResp.activeProviderId,
                    nodeSelection,
                    savedSelection,
                );
            } catch (error) {
                if (!operation.isCurrent()) return;
                message.error(error instanceof Error ? error.message : "加载文本模型列表失败，请检查服务商设置");
                return;
            }

            if (!selection) {
                message.warning("请先在设置中配置并启用至少一个服务商的文本模型，以使用图片反推提示词");
                navigateToSettings({ section: "lingshu", continueCreation: true });
                return;
            }

            useCreationPreferencesStore.getState().rememberTextModel({
                textProviderId: selection.providerId,
                textModel: selection.model,
            });

            let sourceResource;
            try {
                sourceResource = await operation.wait(ensureSourceImageResourceId(sourceNode));
            } catch (error) {
                if (!operation.isCurrent()) return;
                message.error(error instanceof Error ? error.message : "图片尚未就绪，无法反推提示词");
                return;
            }
            if (!operation.isCurrent()) return;

            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const targetNodeId = existingTargetNode?.id || nanoid();
            const isRetry = Boolean(existingTargetNode);

            const persistSnapshot = (nodesSnapshot: CanvasNodeData[], connectionsSnapshot?: CanvasConnection[]) => {
                if (!projectId) return;
                useCanvasStore.getState().updateProject(projectId, {
                    nodes: nodesSnapshot,
                    ...(connectionsSnapshot ? { connections: connectionsSnapshot } : {}),
                });
            };

            if (isRetry) {
                const updatedNodes = nodesRef.current.map((item) =>
                    item.id === targetNodeId
                        ? {
                              ...item,
                              metadata: {
                                  ...item.metadata,
                                  content: "",
                                  status: NODE_STATUS_LOADING,
                                  errorDetails: undefined,
                                  lingshuTextProviderId: selection.providerId,
                                  lingshuTextModel: selection.model,
                              },
                          }
                        : item,
                );
                nodesRef.current = updatedNodes;
                setNodes(updatedNodes);
                persistSnapshot(updatedNodes);
            } else {
                const childPosition = findTextPolishChildPosition(nodesRef.current, sourceNode, textSpec);
                const childNode: CanvasNodeData = {
                    id: targetNodeId,
                    type: CanvasNodeType.Text,
                    title: `${sourceNode.title || "图片"} · 反推提示词`,
                    position: childPosition,
                    width: textSpec.width,
                    height: textSpec.height,
                    metadata: {
                        content: "",
                        status: NODE_STATUS_LOADING,
                        fontSize: 14,
                        generatedFromNodeId: sourceNode.id,
                        lingshuTextProviderId: selection.providerId,
                        lingshuTextModel: selection.model,
                        errorDetails: undefined,
                        workflowOperation: {
                            id: "image.reverse-prompt",
                            version: 1,
                            config: { language: "zh" },
                            inputs: [{ nodeId: sourceNode.id, port: "image" }],
                        },
                    },
                };
                const connection: CanvasConnection = {
                    id: nanoid(),
                    fromNodeId: sourceNode.id,
                    toNodeId: targetNodeId,
                };
                const nextNodes = [...nodesRef.current, childNode];
                const existingConnections =
                    useCanvasStore.getState().projects.find((project) => project.id === projectId)?.connections || [];
                const nextConnections = [...existingConnections, connection];
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
                setConnections((current) => [...current, connection]);
                persistSnapshot(nextNodes, nextConnections);
            }

            pageUi.getState().setSelectedNodeIds(new Set([targetNodeId]));
            pageUi.getState().setSelectedConnectionId(null);
            pageUi.getState().setDialogNodeId(targetNodeId);
            pageUi.getState().setContextMenu(null);

            const controller = startGenerationRequest(targetNodeId, sourceNode.id, targetNodeId);
            let accumulated = "";

            try {
                const done = await operation.wait(
                    streamLingshuImageReversePrompt(
                        {
                            providerId: selection.providerId,
                            model: selection.model,
                            resourceId: sourceResource.resourceId,
                            language: "zh",
                        },
                        {
                            signal: controller.signal,
                            onDelta: (_delta, fullText) => {
                                accumulated = fullText;
                                if (!operation.isCurrent() || controller.signal.aborted) return;
                                setNodes((current) => {
                                    let changed = false;
                                    const mapped = current.map((item) => {
                                        if (item.id !== targetNodeId || item.metadata?.status !== NODE_STATUS_LOADING) {
                                            return item;
                                        }
                                        if (item.metadata.content === fullText) return item;
                                        changed = true;
                                        return {
                                            ...item,
                                            metadata: {
                                                ...item.metadata,
                                                content: fullText,
                                            },
                                        };
                                    });
                                    if (changed) nodesRef.current = mapped;
                                    return changed ? mapped : current;
                                });
                            },
                        },
                    ),
                );
                if (!operation.isCurrent()) return;
                const finalText = done.text || accumulated;
                setNodes((current) => {
                    const updated = current.map((item) =>
                        item.id === targetNodeId
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      content: finalText,
                                      status: NODE_STATUS_SUCCESS,
                                      errorDetails: undefined,
                                      lingshuTextProviderId:
                                          done.providerId || selection.providerId || item.metadata?.lingshuTextProviderId,
                                      lingshuTextModel: done.model || selection.model,
                                  },
                              }
                            : item,
                    );
                    nodesRef.current = updated;
                    persistSnapshot(updated);
                    return updated;
                });
            } catch (error) {
                if (!operation.isCurrent()) return;
                const cancelled = controller.signal.aborted || isGenerationCanceled(error);
                const errorMessage = cancelled
                    ? "已取消反推提示词"
                    : error instanceof Error && error.message.trim()
                      ? error.message.trim()
                      : "图片反推提示词失败";
                setNodes((current) => {
                    const updated = current.map((item) =>
                        item.id === targetNodeId
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: NODE_STATUS_ERROR,
                                      errorDetails: errorMessage,
                                  },
                              }
                            : item,
                    );
                    nodesRef.current = updated;
                    persistSnapshot(updated);
                    return updated;
                });
                if (!cancelled) {
                    message.error(errorMessage);
                }
            } finally {
                if (operation.isCurrent()) {
                    finishGenerationRequest(targetNodeId, controller);
                }
            }
        },
        [beginMediaOperation, finishGenerationRequest, message, nodesRef, pageUi, projectId, setConnections, setNodes, startGenerationRequest],
    );

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            const isVideo = node.type === CanvasNodeType.Video;
            if (isVideo) {
                if (!node.metadata?.content && !node.metadata?.storageKey) {
                    message.warning("视频节点为空，无法反推提示词");
                    return;
                }
                const reverseModel = resolveReversePromptModel(effectiveConfig, "video", defaultConfig.textModel);
                const { textNode, resultNode, connections } = buildReversePromptNodePair(node, reverseModel);
                setNodes((current) => [...current, textNode, resultNode]);
                setConnections((current) => [...current, ...connections]);
                pageUi.getState().setSelectedNodeIds(new Set([resultNode.id]));
                pageUi.getState().setSelectedConnectionId(null);
                pageUi.getState().setDialogNodeId(resultNode.id);
                pageUi.getState().setContextMenu(null);
                return;
            }
            if (node.type !== CanvasNodeType.Image || (!node.metadata?.content && !node.metadata?.storageKey)) {
                message.warning("图片节点为空，无法反推提示词");
                return;
            }
            void runLingshuImageReversePrompt(node);
        },
        [effectiveConfig, message, pageUi, runLingshuImageReversePrompt, setConnections, setNodes],
    );

    const retryImageReversePromptNode = useCallback(
        (targetNode: CanvasNodeData) => {
            const sourceId =
                targetNode.metadata?.workflowOperation?.inputs?.[0]?.nodeId ||
                targetNode.metadata?.generatedFromNodeId;
            const sourceNode = sourceId ? nodesRef.current.find((item) => item.id === sourceId) : undefined;
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Image) {
                message.warning("未找到关联的原图片节点，无法重试反推提示词");
                return;
            }
            void runLingshuImageReversePrompt(sourceNode, targetNode);
        },
        [message, nodesRef, runLingshuImageReversePrompt],
    );

    const openPortraitTextureEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
            message.warning("图片节点为空，无法调节人物质感");
            return;
        }
        const portraitTextureSettings = { ...DEFAULT_PORTRAIT_TEXTURE_SETTINGS, ...node.metadata?.portraitTexture };
        const child = createPortraitTextureNode(node, nanoid());
        child.metadata = { ...child.metadata, portraitTexture: portraitTextureSettings };
        const { setHoveredNodeId, setToolbarNodeId, setSelectedNodeIds, setSelectedConnectionId, setDialogNodeId } = pageUi.getState();
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setNodes((current) => [...current, child]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: child.id }]);
        setSelectedNodeIds(new Set([child.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(child.id);
    }, [pageUi, projectId, message, setConnections, setNodes]);

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect) => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return;
        if (!node.metadata?.content) return;
        try {
            const source = await operation.wait(resolveImageUrl(node.metadata.storageKey, node.metadata.content, { cacheMiss: true }));
            const cropped = await operation.wait(cropDataUrl(source, crop));
            const image = await operation.wait(uploadImage(cropped));
            const size = fitNodeSize(image.width, image.height, node.width, node.height);
            const childId = nanoid();
            const child: CanvasNodeData = { id: childId, type: CanvasNodeType.Image, title: `${node.title || "图片"} · 裁剪`, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: size.width, height: size.height, metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, generatedFromNodeId: node.id,
                workflowOperation: { id: "image.crop", version: 1, config: { x: crop.x, y: crop.y, width: crop.width, height: crop.height }, inputs: [{ nodeId: node.id, port: "image" }] },
            }) };
            const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
            setNodes((current) => [...current, child]);
            setConnections((current) => [...current, connection]);
            pageUi.getState().setSelectedNodeIds(new Set([childId]));
            pageUi.getState().setDialogNodeId(childId);
            setCropNodeId(null);
            await operation.wait(persistMediaNodes([child], [connection], {}));
        } catch (error) {
            if (!operation.isCurrent()) return;
            message.error(error instanceof Error ? `裁切失败：${error.message}` : "裁切失败，请重试");
        }
    }, [beginMediaOperation, pageUi, projectId, message, persistMediaNodes, setConnections, setNodes]);

    const saveAnnotatedImageNode = useCallback(async (node: CanvasNodeData, dataUrl: string): Promise<string | null> => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return null;
        try {
            const image = await operation.wait(uploadImage(dataUrl));
            const size = fitNodeSize(image.width, image.height, node.width, node.height);
            const childId = nanoid();
            const child: CanvasNodeData = { id: childId, type: CanvasNodeType.Image, title: `${node.title || "图片"} · 标注`, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: size.width, height: size.height, metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, generatedFromNodeId: node.id, skipAutoAssetLibrary: true }) };
            const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
            setNodes((current) => [...current, child]);
            setConnections((current) => [...current, connection]);
            pageUi.getState().setSelectedNodeIds(new Set([childId]));
            pageUi.getState().setSelectedConnectionId(null);
            pageUi.getState().setDialogNodeId(null);
            setAnnotationNodeId(null);
            await operation.wait(persistMediaNodes([child], [connection], {}));
            message.success("标注图片已保存为新节点");
            return childId;
        } catch (error) {
            if (!operation.isCurrent()) return null;
            message.error(error instanceof Error ? `保存标注失败：${error.message}` : "保存标注失败，请重试");
            return null;
        }
    }, [beginMediaOperation, pageUi, projectId, message, persistMediaNodes, setConnections, setNodes]);

    const submitLingshuMarkupEdit = useCallback(async (node: CanvasNodeData, payload: LingshuMarkupSubmitPayload): Promise<boolean> => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return false;
        if (canvasNodeHasPendingOutcomeResult(node, nodesRef.current)) {
            const pendingMessage = canvasImagePendingResultMessage(node, nodesRef.current);
            message.error(pendingMessage);
            throw new Error(pendingMessage);
        }
        const promptCheck = validateLingshuMarkupPrompt(payload.prompt);
        if (!promptCheck.ok) {
            message.error(promptCheck.message);
            throw new Error(promptCheck.message);
        }

        // 先确保原图与透明 PNG 标注层都已上传到本地资源库；上传失败时保留标注弹窗避免丢稿。
        const sourceResource = await operation.wait(ensureSourceImageResourceId(node));
        const markupResource = await operation.wait(
            uploadLingshuMarkupPng(payload.markupDataUrl, { width: payload.width, height: payload.height }),
        );
        if (!operation.isCurrent()) return false;

        const baseConfig = buildGenerationConfig(effectiveConfig, node, "image");
        const mergedConfig = payload.configOverrides
            ? {
                  ...baseConfig,
                  ...payload.configOverrides,
                  ...(payload.configOverrides.model ? { imageModel: payload.configOverrides.model } : {}),
              }
            : baseConfig;
        const sanitizedConfig = sanitizeLingshuMarkupConfig(mergedConfig, {
            sourceNode: node,
            naturalWidth: payload.width,
            naturalHeight: payload.height,
            preferConfigOverrides: Boolean(payload.configOverrides),
        });
        const parentTaskId = readNodeLingshuTaskId(node);
        const sourceReference = {
            id: node.id,
            name: node.title || `source-${node.id}.png`,
            type: node.metadata?.mimeType || "image/png",
            dataUrl: "",
            storageKey: sourceResource.storageKey,
            url: sourceResource.url,
        };
        const generationMetadata = buildImageGenerationMetadata("edit", sanitizedConfig, 1, [sourceReference]);
        const childId = nanoid();
        const preferredPosition = { x: node.position.x + node.width + 96, y: node.position.y };
        const childPosition = findAvailableGenerationGroupPosition(
            nodesRef.current,
            preferredPosition,
            { width: node.width, height: node.height },
        );
        const titleSuffix = payload.titleSuffix?.trim() || "标注编辑";
        const editKind = payload.editKind || "lingshu-markup";
        const trimmedTitlePrompt = promptCheck.prompt.slice(0, 28);
        const childNode: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: trimmedTitlePrompt ? `${trimmedTitlePrompt} · ${titleSuffix}` : `${node.title || "图片"} · ${titleSuffix}`,
            position: childPosition,
            width: node.width,
            height: node.height,
            metadata: mediaResultMetadata("generated", {
                ...canvasGenerationPromptMetadata(promptCheck.prompt, promptCheck.prompt),
                status: NODE_STATUS_LOADING,
                taskProvider: "lingshu",
                size: sanitizedConfig.lingshuAspectRatio,
                ...generationMetadata,
                taskOutputIndex: 0,
                generatedFromNodeId: node.id,
                skipAutoAssetLibrary: undefined,
            }),
        };
        const connection: CanvasConnection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
        const nextNodes = [...nodesRef.current, childNode];
        const existingConnections =
            useCanvasStore.getState().projects.find((project) => project.id === projectId)?.connections || [];
        const nextConnections = [...existingConnections, connection];

        setAnnotationNodeId(null);
        setMaskEditNodeId(null);
        setRunningNodeId(childId);
        if (projectId) {
            useCanvasStore.getState().updateProject(projectId, { nodes: nextNodes, connections: nextConnections });
        }
        nodesRef.current = nextNodes;
        setNodes(nextNodes);
        setConnections((current) => [...current, connection]);
        pageUi.getState().setSelectedNodeIds(new Set([childId]));
        pageUi.getState().setSelectedConnectionId(null);
        pageUi.getState().setDialogNodeId(childId);

        const controller = startGenerationRequest(childId, node.id, childId);
        let observedTask: GenerationTask | undefined;
        let completedTask: GenerationTask | undefined;

        const deliverTaskResult = async (task: GenerationTask) => {
            if (applyGenerationTaskResult) {
                await applyGenerationTaskResult(childId, task);
                return;
            }
            const currentNode = nodesRef.current.find((item) => item.id === childId);
            if (!currentNode) return;
            const updatedNode = await buildGenerationTaskNodeResult(currentNode, task, nodesRef.current);
            setNodes((current) => {
                const updated = current.map((item) => (item.id === childId ? updatedNode : item));
                nodesRef.current = updated;
                if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
                return updated;
            });
            await persistMediaNodes([updatedNode], [], {});
        };

        try {
            await operation.wait(
                runCanvasGenerationTaskToConsumer(
                    {
                        projectId,
                        nodeId: childId,
                        mode: "image",
                        prompt: promptCheck.prompt,
                        config: sanitizedConfig,
                        referenceImages: [sourceReference],
                        signal: controller.signal,
                        metadata: {
                            source: "canvas",
                            sourceNodeId: node.id,
                            edit: editKind,
                            outputNodeIds: [childId],
                            markupResourceId: markupResource.resourceId,
                            ...(parentTaskId ? { parentTaskId } : {}),
                        },
                    },
                    {
                        onSubmission: (metadata) => {
                            if (!operation.isCurrent()) return;
                            projectCanvasGenerationSubmission(nodesRef, setNodes, [childId], metadata);
                            if (projectId) {
                                useCanvasStore.getState().updateProject(projectId, { nodes: nodesRef.current });
                            }
                        },
                        bindTask: (task) => {
                            observedTask = task;
                            operation.run(() => bindGenerationTask(childId, task));
                        },
                        consumeTask: async (task) => {
                            observedTask = task;
                            completedTask = task;
                        },
                        isCurrent: () => operation.isCurrent() && !controller.signal.aborted,
                    },
                ),
            );

            if (!operation.isCurrent()) return false;
            if (!completedTask) throw new Error("标注编辑任务缺少成功终态");
            const slotOutcome = resolveLingshuTaskSlots(completedTask, [childId]);
            const shouldDeliver = slotOutcome.succeededTargetIds.includes(childId) || slotOutcome.failedSlots.length === 0;
            if (shouldDeliver) {
                await deliverTaskResult(completedTask);
            }
            if (slotOutcome.isPartial || slotOutcome.failedSlots.length > 0) {
                const slotFailure = slotOutcome.failedSlots[0];
                const detailText = completedTask.error || slotFailure?.message || "标注编辑部分成功或存在诊断异常";
                const warningMessage = shouldDeliver ? `标注编辑部分成功：${detailText}` : detailText;
                setNodes((current) => {
                    const updated = current.map((item) => {
                        if (item.id !== childId) return item;
                        if (shouldDeliver) {
                            return {
                                ...item,
                                metadata: {
                                    ...item.metadata,
                                    lingshuStatus: "partial",
                                    lingshuTaskId: slotOutcome.lingshuTaskId ?? item.metadata?.lingshuTaskId,
                                    lingshuTrace: slotOutcome.lingshuTrace ?? item.metadata?.lingshuTrace,
                                    lingshuPartialWarning: warningMessage,
                                },
                            };
                        }
                        return {
                            ...item,
                            metadata: {
                                ...item.metadata,
                                status: NODE_STATUS_ERROR,
                                taskStatus: "failed",
                                lingshuStatus: "partial",
                                lingshuTaskId: slotOutcome.lingshuTaskId ?? item.metadata?.lingshuTaskId,
                                lingshuTrace: slotOutcome.lingshuTrace ?? item.metadata?.lingshuTrace,
                                generationErrorCode: slotFailure?.code || "lingshu_partial",
                                errorDetails: warningMessage,
                                generationErrorSummary: warningMessage,
                                taskOutcome: { phase: "failed" as const, regenerate: "allowed" as const, reason: "lingshu_partial_slot" },
                            },
                        };
                    });
                    nodesRef.current = updated;
                    if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
                    return updated;
                });
                message.error(warningMessage);
            }
            return true;
        } catch (error) {
            if (!operation.isCurrent()) return false;
            if (isGenerationCanceled(error) || controller.signal.aborted) {
                setNodes((current) => {
                    const target = current.find((item) => item.id === childId);
                    if (target && (target.metadata?.taskId || target.metadata?.taskClientOperationId) && target.metadata?.generationSubmissionState !== "rejected") {
                        const updated = current.map((item) =>
                            item.id === childId
                                ? {
                                      ...item,
                                      metadata: {
                                          ...item.metadata,
                                          status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                          taskOutcome: deliveryPendingTaskOutcome(),
                                          errorDetails: "已停止等待，任务已保留，请查看灵枢任务记录确认结果",
                                      },
                                  }
                                : item,
                        );
                        nodesRef.current = updated;
                        if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
                        return updated;
                    }
                    const remaining = current.filter((item) => item.id !== childId);
                    nodesRef.current = remaining;
                    setConnections((connections) => connections.filter((conn) => conn.fromNodeId !== childId && conn.toNodeId !== childId));
                    if (projectId) {
                        const projectConns = (useCanvasStore.getState().projects.find((project) => project.id === projectId)?.connections || []).filter(
                            (conn) => conn.fromNodeId !== childId && conn.toNodeId !== childId,
                        );
                        useCanvasStore.getState().updateProject(projectId, { nodes: remaining, connections: projectConns });
                    }
                    return remaining;
                });
                return false;
            }

            const errorTask = readTaskFromUnknownError(error) ?? observedTask;
            const slotOutcome = resolveLingshuTaskSlots(errorTask, [childId]);
            if (isLingshuUnknownTaskError(error, errorTask) || slotOutcome.isUnknown) {
                const unknownMessage =
                    errorTask?.error ||
                    (error instanceof Error ? error.message : LINGSHU_UNKNOWN_ERROR_MESSAGE) ||
                    LINGSHU_UNKNOWN_ERROR_MESSAGE;
                let deliveredBeforeUnknown = false;
                if (errorTask && slotOutcome.succeededTargetIds.includes(childId)) {
                    try {
                        await deliverTaskResult({ ...errorTask, status: "succeeded" });
                        deliveredBeforeUnknown = true;
                    } catch {
                        // Fall through to mark node as unknown manual-review state.
                    }
                }
                if (!deliveredBeforeUnknown) {
                    setNodes((current) => {
                        const updated = current.map((item) =>
                            item.id === childId
                                ? {
                                      ...item,
                                      metadata: {
                                          ...item.metadata,
                                          status: NODE_STATUS_ERROR,
                                          taskStatus: "unknown",
                                          taskStage: "待人工核对（结果未知）",
                                          taskProvider: "lingshu",
                                          lingshuStatus: "unknown",
                                          lingshuNoAutoRetry: true,
                                          lingshuTaskId: slotOutcome.lingshuTaskId ?? item.metadata?.lingshuTaskId,
                                          lingshuTrace: slotOutcome.lingshuTrace ?? item.metadata?.lingshuTrace,
                                          generationErrorCode: "lingshu_unknown",
                                          taskErrorCode: "lingshu_unknown",
                                          errorDetails: unknownMessage,
                                          generationErrorSummary: unknownMessage,
                                          taskOutcome: lingshuUnknownTaskOutcome(),
                                      },
                                  }
                                : item,
                        );
                        nodesRef.current = updated;
                        if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
                        return updated;
                    });
                }
                message.error(unknownMessage);
                return false;
            }

            const failure = canvasGenerationFailureMetadata(error, {
                mode: "image",
                prompt: promptCheck.prompt,
                referenceImages: [sourceReference],
            });
            const details = failure.errorDetails || generationErrorMessage(error);
            setNodes((current) => {
                const updated = current.map((item) =>
                    item.id === childId
                        ? {
                              ...item,
                              metadata: {
                                  ...item.metadata,
                                  status: NODE_STATUS_ERROR,
                                  ...(slotOutcome.lingshuTaskId ? { lingshuTaskId: slotOutcome.lingshuTaskId } : {}),
                                  ...(slotOutcome.lingshuTrace ? { lingshuTrace: slotOutcome.lingshuTrace } : {}),
                                  ...(errorTask?.noAutoRetry ? { lingshuNoAutoRetry: true } : {}),
                                  ...failure,
                                  errorDetails: details,
                              },
                          }
                        : item,
                );
                nodesRef.current = updated;
                if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
                return updated;
            });
            message.error(details);
            return false;
        } finally {
            if (operation.isCurrent()) {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        }
    }, [
        applyGenerationTaskResult,
        beginMediaOperation,
        bindGenerationTask,
        effectiveConfig,
        finishGenerationRequest,
        message,
        nodesRef,
        pageUi,
        persistMediaNodes,
        projectId,
        setConnections,
        setNodes,
        setRunningNodeId,
        startGenerationRequest,
    ]);

    const splitImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return;
        try {
            if (!node.metadata?.content || !isValidGridSplit(params)) return;
            const source = await operation.wait(resolveImageUrl(node.metadata.storageKey, node.metadata.content, { cacheMiss: true }));
            const pieces = await operation.wait(splitDataUrl(source, params));
            const sizedPieces = await operation.wait(Promise.all(pieces.map(async (piece) => {
                const image = await operation.wait(uploadImage(piece.dataUrl));
                return { piece, image, size: fitNodeSize(image.width, image.height) };
            })));
            const positions = layoutGridSplitCells(
                { x: node.position.x + node.width + 96, y: node.position.y },
                sizedPieces.map(({ piece, size }) => ({ row: piece.row, column: piece.column, width: size.width, height: size.height })),
            );
            const childNodes = sizedPieces.map(({ piece, image, size }, index) => ({
                id: nanoid(), type: CanvasNodeType.Image, title: `${node.title || "图片"} · 宫格 ${piece.row + 1}-${piece.column + 1}`,
                position: positions[index] || { x: node.position.x + node.width + 96, y: node.position.y }, width: size.width, height: size.height,
                metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, manualSize: true, generatedFromNodeId: node.id }),
            } satisfies CanvasNodeData));
            const connections = childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }));
            setNodes((current) => [...current, ...childNodes]);
            setConnections((current) => [...current, ...connections]);
            pageUi.getState().setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
            pageUi.getState().setSelectedConnectionId(null);
            pageUi.getState().setDialogNodeId(null);
            await operation.wait(persistMediaNodes(childNodes, connections, {}));
            message.success(`已切分为 ${childNodes.length} 个子节点`);
        } catch (error) {
            if (operation.isCurrent()) throw error;
        }
    }, [beginMediaOperation, pageUi, projectId, message, persistMediaNodes, setConnections, setNodes]);

    const saveColorGradedImageNode = useCallback(async (node: CanvasNodeData, grade: CanvasColorGrade) => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return;
        if (!node.metadata?.content && !node.metadata?.storageKey) return;
        try {
            const { blob } = await operation.wait(renderColorGradedBlob({
                url: node.metadata?.content || "",
                storageKey: node.metadata?.storageKey,
            }, grade));
            const image = await operation.wait(uploadImage(blob));
            const size = fitNodeSize(image.width, image.height, node.width, node.height);
            const childId = nanoid();
            const child: CanvasNodeData = {
                id: childId,
                type: CanvasNodeType.Image,
                title: `${node.title || "图片"} · 调色`,
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: size.width,
                height: size.height,
                metadata: mediaResultMetadata("derived", {
                    ...imageMetadata(image),
                    prompt: node.metadata?.prompt,
                    generatedFromNodeId: node.id,
                }),
            };
            const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
            setNodes((current) => [...current, child]);
            setConnections((current) => [...current, connection]);
            pageUi.getState().setSelectedNodeIds(new Set([childId]));
            pageUi.getState().setSelectedConnectionId(null);
            pageUi.getState().setDialogNodeId(null);
            setColorGradeNodeId(null);
            clearLiveColorGradePreview(node.id);
            await operation.wait(persistMediaNodes([child], [connection], {}));
            message.success("调色图片已保存为新节点");
        } catch (error) {
            if (!operation.isCurrent()) return;
            message.error(error instanceof Error ? `调色保存失败：${error.message}` : "调色保存失败，请重试");
        }
    }, [beginMediaOperation, message, pageUi, persistMediaNodes, setConnections, setNodes]);

    const createColorGradeNodeFromImage = useCallback((node: CanvasNodeData, grade: CanvasColorGrade) => {
        if (!node.metadata?.content && !node.metadata?.storageKey) return;
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.ColorGrade];
        const centerX = node.position.x + node.width + 96 + spec.width / 2;
        const centerY = node.position.y + node.height / 2;
        const gradeNode: CanvasNodeData = {
            ...createCanvasNode(CanvasNodeType.ColorGrade, { x: centerX, y: centerY }, { colorGrade: grade }),
            title: `${node.title || "图片"} · 调色节点`,
        };
        const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: gradeNode.id };
        setNodes((current) => [...current, gradeNode]);
        setConnections((current) => [...current, connection]);
        pageUi.getState().setSelectedNodeIds(new Set([gradeNode.id]));
        pageUi.getState().setSelectedConnectionId(null);
        pageUi.getState().setDialogNodeId(null);
        setColorGradeNodeId(null);
        clearLiveColorGradePreview(node.id);
    }, [pageUi, setConnections, setNodes]);

    const generateImageEditNode = useCallback(async (node: CanvasNodeData, payload: Omit<CanvasImageMaskEditPayload, "maskDataUrl" | "width" | "height"> & { maskDataUrl?: string; width?: number; height?: number; title?: string; editType?: "mask" | "angle" | "emotion" | "lighting"; nodeMetadata?: Partial<CanvasNodeMetadata>; onAccepted?: () => void }): Promise<boolean> => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return false;
        try {
            if (!node.metadata?.content && !node.metadata?.storageKey) return false;
            const baseGenerationConfig = buildGenerationConfig(effectiveConfig, node, "image");
            const requestedModel = payload.generationConfig?.model || payload.generationConfig?.imageModel || baseGenerationConfig.model;
            const selectedModel = resolveMaskEditModel(
                { ...effectiveConfig, ...baseGenerationConfig, imageModel: effectiveConfig.imageModel || baseGenerationConfig.imageModel, imageModels: effectiveConfig.imageModels, models: effectiveConfig.models },
                requestedModel,
            );
            const modelDefaults = defaultImageParamsForModel(baseGenerationConfig, selectedModel);
            const selectedImageProfile = modelCapabilityConfigFor(baseGenerationConfig, selectedModel).image;
            if (selectedImageProfile?.references.maxImages === 0) {
                message.error("当前图片模型仅支持文生图，不支持图片重绘");
                return false;
            }
            const editPlan = imageEditPlan(selectedImageProfile!, Number(payload.generationConfig?.count || 1));
            const localComposite = Boolean(payload.maskDataUrl) && editPlan.mode === "local-composite";
            const explicitSize = payload.generationConfig?.size;
            const rawSize = explicitSize || node.metadata?.size || modelDefaults.size;
            const generationConfig = {
                ...baseGenerationConfig,
                ...payload.generationConfig,
                model: selectedModel,
                imageModel: selectedModel,
                quality: normalizeMaskEditQuality(payload.generationConfig?.quality || node.metadata?.quality || baseGenerationConfig.quality || modelDefaults.quality, rawSize, selectedImageProfile?.quality?.supported ? selectedImageProfile.quality.values : [], modelDefaults.quality),
                count: String(editPlan.count),
                // 原图像素尺寸不是模型的输出尺寸合同；非高级设置时使用模型默认尺寸，避免把节点尺寸误发给上游。
                size: normalizeMaskEditSize(rawSize, selectedImageProfile?.size?.values ?? [], modelDefaults.size, Boolean(explicitSize) && Boolean(selectedImageProfile?.size?.allowCustom)),
            };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                navigateToSettings({ continueCreation: true });
                return false;
            }
            const userPrompt = payload.prompt.trim();
            const prompt = payload.maskDataUrl ? formatMaskEditPrompt(userPrompt, localComposite) : userPrompt;
            const source = nodeReferenceImage(node);
            if (!source) return false;
            const styleExecution = resolveImageEditStyle(node, prompt, generationConfig);
            if (!styleExecution) return false;
            const { prompt: effectivePrompt, metadata: styleMetadata } = styleExecution;
            const requestedCount = Math.max(1, Number(generationConfig.count) || 1);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, requestedCount, [source]);
            let uploadedMaskKey: string | undefined;
            if (payload.maskDataUrl && !payload.nodeMetadata?.emotionEdit) {
                try {
                    const uploadedMask = await operation.wait(uploadImage(payload.maskDataUrl));
                    uploadedMaskKey = uploadedMask.storageKey?.trim() || undefined;
                } catch (error) {
                    if (!operation.isCurrent()) return false;
                    message.error(generationErrorMessage(error));
                    return false;
                }
            }
            const extraNodeMetadata: Partial<CanvasNodeMetadata> = payload.nodeMetadata?.emotionEdit
                ? { ...payload.nodeMetadata, emotionEdit: { ...payload.nodeMetadata.emotionEdit, editMode: editPlan.mode, fullImage: true } }
                : payload.maskDataUrl
                    ? { ...payload.nodeMetadata, maskEdit: { sourceNodeId: node.id, editMode: editPlan.mode, ...(uploadedMaskKey ? { maskStorageKey: uploadedMaskKey } : {}) } }
                    : (payload.nodeMetadata || {});
            const maskReference = payload.maskDataUrl
                ? resourceIdFromStorageKey(uploadedMaskKey)
                    ? { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: "", storageKey: uploadedMaskKey }
                    : { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: payload.maskDataUrl, ...(uploadedMaskKey ? { storageKey: uploadedMaskKey } : {}) }
                : undefined;
            if (localComposite) message.info("当前模型使用选区标记与本地蒙版融合，未选区域保留原图");
            if (payload.onAccepted) payload.onAccepted();
            else setMaskEditNodeId(null);
            const rootId = nanoid();
            const childIds = requestedCount > 1 ? Array.from({ length: requestedCount }, () => nanoid()) : [];
            const targetIds = requestedCount > 1 ? childIds : [rootId];
            const imageSize = { width: node.width, height: node.height };
            const preferredPosition = { x: node.position.x + node.width + 96, y: node.position.y };
            const rootPosition = findAvailableGenerationGroupPosition(nodesRef.current, preferredPosition, imageGenerationGroupSize(imageSize, imageSize, childIds.length));
            const baseTitle = payload.title || userPrompt.slice(0, 28) || "局部编辑结果";
            const rootNode: CanvasNodeData = {
                id: rootId, type: CanvasNodeType.Image, title: payload.title || userPrompt.slice(0, 32) || "局部编辑结果",
                position: rootPosition, width: node.width, height: node.height,
                metadata: {
                    ...canvasGenerationPromptMetadata(userPrompt, effectivePrompt), status: NODE_STATUS_LOADING,
                    isBatchRoot: requestedCount > 1, batchChildIds: requestedCount > 1 ? childIds : undefined,
                    batchFailedCount: requestedCount > 1 ? 0 : undefined,
                    imageBatchExpanded: requestedCount > 1 ? true : undefined,
                    ...generationMetadata, ...styleMetadata, ...extraNodeMetadata,
                },
            };
            const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
                id, type: CanvasNodeType.Image, title: `${baseTitle} · ${index + 1}`,
                position: imageGenerationChildPosition(rootNode.position, rootNode.width, imageSize, index),
                width: node.width, height: node.height,
                metadata: {
                    ...canvasGenerationPromptMetadata(userPrompt, effectivePrompt), status: NODE_STATUS_LOADING,
                    batchRootId: rootId, ...generationMetadata, ...styleMetadata, ...extraNodeMetadata, taskOutputIndex: index % editPlan.outputsPerRequest,
                },
            }));
            setRunningNodeId(rootId);
            nodesRef.current = [...nodesRef.current, rootNode, ...childNodes];
            setNodes((current) => [...current, rootNode, ...childNodes]);
            setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: rootId }, ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId }))]);
            pageUi.getState().setSelectedNodeIds(new Set([rootId, ...childIds]));
            pageUi.getState().setSelectedConnectionId(null);
            pageUi.getState().setDialogNodeId(rootId);
            const controller = startGenerationRequest(rootId, node.id, rootId);
            targetIds.forEach((targetId) => startGenerationRequest(targetId, node.id, rootId, controller));
            let hasSuccess = false;
            let failureCount = 0;
            let representativeError: string | undefined;
            const editKind = payload.editType || (payload.maskDataUrl ? "mask" : "angle");
            try {
                await operation.wait(Promise.all(imageEditOutputGroups(targetIds, editPlan.outputsPerRequest).map(async (outputNodeIds) => {
                    const targetId = outputNodeIds[0]!;
                    const completedOutputIds = new Set<string>();
                    try {
                        const result = await operation.wait(runBackendCanvasGenerationTask({
                            projectId, nodeId: targetId, mode: "image", prompt: effectivePrompt,
                            config: { ...generationConfig, count: String(editPlan.outputsPerRequest) }, referenceImages: [source],
                            mask: maskReference,
                            signal: controller.signal, metadata: { sourceNodeId: node.id, edit: editKind, outputNodeIds, ...(localComposite ? { maskEditMode: "local-composite" } : {}), ...(extraNodeMetadata.emotionEdit ? { emotion: extraNodeMetadata.emotionEdit } : {}), ...styleMetadata },
                            onTaskCreated: (task) => operation.run(() => outputNodeIds.forEach((id) => bindGenerationTask(id, task))),
                        }));
                        for (const [outputIndex, targetId] of outputNodeIds.entries()) {
                            const image = result.images?.[outputIndex];
                            const imageSource = image?.dataUrl || image?.url || "";
                            const reuseImageKey = reuseGeneratedMediaStorageKey(image?.storageKey, imageSource);
                            if (!imageSource && !reuseImageKey) throw new Error("后端任务没有返回图片");
                            const uploaded = reuseImageKey
                                ? {
                                      url: await operation.wait(resolveImageUrl(reuseImageKey, imageSource)),
                                      storageKey: reuseImageKey,
                                      width: image?.width || node.metadata?.naturalWidth || node.width,
                                      height: image?.height || node.metadata?.naturalHeight || node.height,
                                      bytes: image?.bytes || 0,
                                      mimeType: image?.mimeType || "image/png",
                                  }
                                : await operation.wait(uploadImage(imageSource));
                            const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                            const currentNode = nodesRef.current.find((item) => item.id === targetId);
                            if (!currentNode) throw new Error("局部编辑节点已被删除");
                            const finalizedNode = { ...currentNode, width: size.width, height: size.height, metadata: { ...currentNode.metadata, ...imageMetadata(uploaded), prompt: effectivePrompt, ...generationMetadata, ...extraNodeMetadata, taskOutputIndex: outputIndex } };
                            setNodes((current) => current.map((item) => {
                                if (item.id === targetId) return finalizedNode;
                                if (item.id !== rootId || requestedCount <= 1 || item.metadata?.primaryImageId) return item;
                                return { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), primaryImageId: targetId, status: NODE_STATUS_SUCCESS } };
                            }));
                            await operation.wait(persistMediaNodes([finalizedNode], [], {}));
                            hasSuccess = true;
                            completedOutputIds.add(targetId);
                        }
                    } catch (error) {
                        if (!operation.isCurrent()) return;
                        if (isGenerationCanceled(error)) return;
                        failureCount += outputNodeIds.filter((id) => !completedOutputIds.has(id)).length;
                        const failure = canvasGenerationFailureMetadata(error, {
                            mode: "image",
                            prompt: effectivePrompt,
                            referenceImages: [source],
                            ...(maskReference ? { mask: maskReference } : {}),
                        });
                        const details = failure.errorDetails || generationErrorMessage(error);
                        representativeError = details;
                        setNodes((current) =>
                            current.map((item) =>
                                outputNodeIds.includes(item.id) && !completedOutputIds.has(item.id)
                                    ? { ...item, metadata: { ...item.metadata, ...failure, status: NODE_STATUS_ERROR, errorDetails: details } }
                                    : item,
                            ),
                        );
                    } finally {
                        if (operation.isCurrent()) outputNodeIds.forEach((id) => finishGenerationRequest(id, controller));
                    }
                })));
                if (controller.signal.aborted) {
                    setNodes((current) => {
                        const cancelled = cancelIncompleteImageBatch(rootId, childIds, current, []);
                        if (cancelled.removedIds.length) {
                            const removed = new Set(cancelled.removedIds);
                            setConnections((connections) => connections.filter((connection) => !removed.has(connection.fromNodeId) && !removed.has(connection.toNodeId)));
                        }
                        return cancelled.nodes.map((item) => {
                            if (item.id !== rootId || item.metadata?.content) return item;
                            return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } };
                        });
                    });
                    return true;
                }
                if (failureCount > 0) message.error(hasSuccess ? "部分局部编辑失败" : representativeError || "局部编辑失败");
                setNodes((current) => current.map((item) => {
                    if (item.id !== rootId) return item;
                    return {
                        ...item,
                        metadata: {
                            ...item.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                            batchFailedCount: requestedCount > 1 ? failureCount : undefined,
                            ...(hasSuccess ? { errorDetails: undefined } : { errorDetails: representativeError || "局部编辑失败" }),
                        },
                    };
                }));
            } finally {
                if (operation.isCurrent()) {
                    if (requestedCount > 1) finishGenerationRequest(rootId, controller);
                    setRunningNodeId(null);
                }
            }
            return true;
        } catch (error) {
            if (operation.isCurrent()) throw error;
            return false;
        }
    }, [beginMediaOperation, pageUi, bindGenerationTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, nodesRef, persistMediaNodes, projectId, resolveImageEditStyle, setConnections, setNodes, setRunningNodeId, startGenerationRequest]);

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        const operation = beginMediaOperation();
        if (!operation.isCurrent()) return;
        try {
            if (!node.metadata?.content) return;
            setUpscaleNodeId(null);
            const source = await operation.wait(resolveImageUrl(node.metadata.storageKey, node.metadata.content, { cacheMiss: true }));
            const upscaled = await operation.wait(upscaleDataUrl(source, params));
            const image = await operation.wait(uploadImage(upscaled));
            const size = fitNodeSize(image.width, image.height);
            const childId = nanoid();
            const child: CanvasNodeData = { id: childId, type: CanvasNodeType.Image, title: `${node.title || "图片"} · 放大`, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: size.width, height: size.height, metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, generatedFromNodeId: node.id,
                workflowOperation: { id: "image.resize", version: 1, config: { longEdge: params.targetLongEdge, algorithm: params.algorithm }, inputs: [{ nodeId: node.id, port: "image" }] },
            }) };
            setNodes((current) => [...current, child]);
            setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            pageUi.getState().setSelectedNodeIds(new Set([childId]));
            pageUi.getState().setDialogNodeId(childId);
            await operation.wait(persistMediaNodes([child], [], {}));
        } catch (error) {
            if (operation.isCurrent()) throw error;
        }
    }, [beginMediaOperation, pageUi, projectId, persistMediaNodes, setConnections, setNodes]);

    const generateAngleNode = useCallback(async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
        return generateImageEditNode(node, {
            prompt: buildAnglePrompt(params),
            title: buildAngleLabel(params),
            generationConfig: { count: "1" },
            onAccepted: () => setAngleNodeId(null),
        });
    }, [generateImageEditNode, setAngleNodeId]);

    const generateLightingNode = useCallback(async (node: CanvasNodeData, options: CanvasImageLightingOptions, prompt: string) => {
        if (!node.metadata?.content && !node.metadata?.storageKey) return false;
        return generateImageEditNode(node, {
            prompt,
            title: buildLightingLabel(options),
            editType: "lighting",
            generationConfig: { count: "1" },
            onAccepted: () => setLightingNodeId(null),
        });
    }, [generateImageEditNode, setLightingNodeId]);

    const generateEmotionNode = useCallback(async (node: CanvasNodeData, payload: CanvasImageEmotionPayload) => {
        if (!node.metadata?.content && !node.metadata?.storageKey) return false;
        const edit = buildFullImageEmotionEdit(payload);
        return generateImageEditNode(node, {
            ...edit,
            title: `${payload.characterName} · ${payload.label}`,
            editType: "emotion",
            onAccepted: () => setEmotionNodeId(null),
            nodeMetadata: {
                emotionEdit: {
                    sourceNodeId: node.id,
                    characterName: payload.characterName,
                    presetId: payload.presetId,
                    intimacy: payload.intimacy,
                    arousal: payload.arousal,
                    label: payload.label,
                    faceBox: payload.faceBox,
                    sourceWidth: payload.imageWidth,
                    sourceHeight: payload.imageHeight,
                    fullImage: true,
                },
            },
            generationConfig: { count: "1" },
        });
    }, [generateImageEditNode, setEmotionNodeId]);

    const maskEditImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload): Promise<boolean> => {
            return submitLingshuMarkupEdit(node, {
                prompt: payload.prompt,
                markupDataUrl: payload.maskDataUrl,
                width: payload.width,
                height: payload.height,
                titleSuffix: "局部重绘",
                editKind: "lingshu-mask-edit",
                configOverrides: payload.generationConfig,
            });
        },
        [submitLingshuMarkupEdit],
    );

    return {
        clearDeletedImageNodes, angleNodeId, lightingNodeId, emotionNodeId, annotationNodeId, colorGradeNodeId,
        createImageReversePromptNodes, retryImageReversePromptNode, openPortraitTextureEditor, cropImageNode, cropNodeId,
        saveColorGradedImageNode, createColorGradeNodeFromImage,
        generateAngleNode, generateLightingNode, maskEditImageNode, maskEditNodeId, saveAnnotatedImageNode, submitLingshuMarkupEdit,
        setAngleNodeId, setLightingNodeId, generateEmotionNode, setEmotionNodeId, setAnnotationNodeId, setColorGradeNodeId,
        setCropNodeId, setMaskEditNodeId, setUpscaleNodeId, splitImageNode, upscaleImageNode, upscaleNodeId,
    };
}

function readTaskFromUnknownError(error: unknown): GenerationTask | undefined {
    if (!error || typeof error !== "object") return undefined;
    const candidate = (error as { task?: unknown }).task;
    if (candidate && typeof candidate === "object" && "id" in candidate) {
        return candidate as GenerationTask;
    }
    return undefined;
}

function isLingshuUnknownTaskError(error: unknown, task?: GenerationTask): boolean {
    if (task?.status === "unknown" || task?.errorCode === "lingshu_unknown" || isLingshuUnknownOutcome(task?.outcome)) {
        return true;
    }
    if (!error || typeof error !== "object") return false;
    const bag = error as { code?: unknown; taskOutcome?: TaskOutcome };
    return bag.code === "lingshu_unknown" || isLingshuUnknownOutcome(bag.taskOutcome);
}
