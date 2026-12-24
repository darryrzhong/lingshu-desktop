import { nanoid } from "nanoid";
import { projectCanvasGenerationSubmission, rebaseCanvasGenerationTarget } from "@/lib/canvas/canvas-generation-live-target";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import {
    canGenerateImageInPlace,
    findAvailableGenerationGroupPosition,
    generationFailureNodeStatus,
    imageGenerationChildPosition,
    imageGenerationGroupSize,
} from "@/lib/canvas/canvas-generation-layout";
import { snapshotNodeImageHistoryBeforeRegenerate } from "@/lib/canvas/canvas-image-history";
import { cancelIncompleteImageBatch, retireImageBatchChildren } from "@/lib/canvas/canvas-image-batch-retry";
import { buildImageGenerationNodeTitle, promptNodeTitle } from "@/lib/canvas/canvas-generation-title";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import {
    buildImageGenerationMetadata,
    clearInPlaceMediaOutputMetadata,
    isGenerationCanceled,
    resetGenerationTaskMetadata,
    runCanvasGenerationTaskToConsumer,
} from "@/lib/canvas/canvas-project-generation";
import { imageGenerationReferenceConnections } from "@/lib/canvas/canvas-resource-references";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { normalizeLingshuImageSettings } from "@/lib/lingshu-image-settings";
import { CONTENT_MODERATION_ERROR_CODE, type GenerationFailureMetadata } from "@/lib/generation-error";
import {
    buildLingshuTaskTraceFromResult,
    parseLingshuTaskResult,
    type LingshuFailureItem,
    type LingshuTaskResultPayload,
    type LingshuTaskTrace,
} from "@/services/api/lingshu";
import type { GenerationTask } from "@/services/api/task-center";
import { CanvasGenerationTargetSaveError } from "@/services/canvas-generation-errors";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

import { isCanvasLeaveAbort, type CanvasGenerationExecution } from "./canvas-generation-executor-types";
import { canvasGenerationFailureMetadata, canvasImagePendingResultMessage } from "./canvas-generation-failure";
import {
    canvasNodeHasPendingOutcomeResult,
    deliveryPendingTaskOutcome,
    isLingshuUnknownOutcome,
    lingshuUnknownTaskOutcome,
    readNodeTaskOutcome,
    type TaskOutcome,
} from "@/lib/task-outcome";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
const NODE_STATUS_IDLE = "idle" as const;

export const LINGSHU_UNKNOWN_ERROR_MESSAGE =
    "远端请求可能已处理，但本地无法确认结果；严禁自动重试，请查看灵枢任务记录人工核对。";

/**
 * 仅在参考图编辑模式（referenceImages.length > 0）下自动收集上游节点的 lingshuTaskId 作为 parentTaskId。
 * 纯文生图（0 张参考图）不得传 parentTaskId，避免违反 lingshu --parent-task 契约。
 */
export function collectLingshuParentTaskId(
    referenceImages: ReadonlyArray<Pick<ReferenceImage, "id" | "sourceNodeId">>,
    canvasNodes: ReadonlyArray<CanvasNodeData>,
    canvasConnections: ReadonlyArray<CanvasConnection> = [],
    targetNodeId?: string,
): string | undefined {
    if (!referenceImages.length) return undefined;
    const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
    const readNodeLingshuTaskId = (node?: CanvasNodeData): string | undefined => {
        if (!node?.metadata) return undefined;
        const explicit = node.metadata.lingshuTaskId?.trim();
        if (explicit) return explicit;
        const traceId = node.metadata.lingshuTrace?.taskId?.trim();
        if (traceId) return traceId;
        if (node.metadata.taskProvider === "lingshu" && node.metadata.taskProviderRequestId?.trim()) {
            return node.metadata.taskProviderRequestId.trim();
        }
        return undefined;
    };

    for (const ref of referenceImages) {
        const directNode = nodeById.get(ref.id) || (ref.sourceNodeId ? nodeById.get(ref.sourceNodeId) : undefined);
        const taskId = readNodeLingshuTaskId(directNode);
        if (taskId) return taskId;
    }

    if (targetNodeId) {
        for (const conn of canvasConnections) {
            if (conn.toNodeId !== targetNodeId) continue;
            const upstream = nodeById.get(conn.fromNodeId);
            if (upstream?.type !== CanvasNodeType.Image) continue;
            const taskId = readNodeLingshuTaskId(upstream);
            if (taskId) return taskId;
        }
    }
    return undefined;
}

export type LingshuSlotOutcome = {
    isPartial: boolean;
    isUnknown: boolean;
    lingshuTaskId?: string;
    lingshuTrace?: LingshuTaskTrace;
    payload: LingshuTaskResultPayload | null;
    succeededTargetIds: string[];
    failedSlots: Array<{
        targetId: string;
        slotNumber: number;
        code: string;
        message: string;
        failure?: LingshuFailureItem;
    }>;
};

export function resolveLingshuTaskSlots(task: GenerationTask | undefined, targetIds: readonly string[]): LingshuSlotOutcome {
    const payload = parseLingshuTaskResult(task?.resultJson);
    const lingshuTaskId =
        payload?.lingshuTaskId?.trim() ||
        (task?.provider === "lingshu" ? task.providerRequestId?.trim() : undefined) ||
        undefined;
    const lingshuTrace = payload
        ? buildLingshuTaskTraceFromResult(payload, { taskId: lingshuTaskId })
        : lingshuTaskId
          ? { taskId: lingshuTaskId }
          : undefined;
    const isUnknown =
        task?.status === "unknown" ||
        payload?.lingshuStatus === "unknown" ||
        task?.errorCode === "lingshu_unknown" ||
        isLingshuUnknownOutcome(task?.outcome);
    const images = payload?.images ?? [];
    const hasExplicitIndices = images.some((item) => typeof item?.index === "number" && item.index > 0);
    const succeededIndexSet = new Set<number>();
    images.forEach((item, idx) => {
        if (!item) return;
        const slot = hasExplicitIndices && typeof item.index === "number" && item.index > 0 ? item.index : idx + 1;
        succeededIndexSet.add(slot);
    });
    if (succeededIndexSet.size === 0 && Array.isArray(task?.outputs)) {
        for (const output of task.outputs) {
            if (output.mediaType === "image" && (output.resourceId || output.materializedAssetId)) {
                succeededIndexSet.add((output.outputIndex ?? 0) + 1);
            }
        }
    }

    const failures = payload?.failures ?? [];
    const failureByIndex = new Map<number, LingshuFailureItem>();
    for (const failure of failures) {
        if (typeof failure?.index === "number" && failure.index > 0) {
            failureByIndex.set(failure.index, failure);
        }
    }

    const succeededTargetIds: string[] = [];
    const failedSlots: LingshuSlotOutcome["failedSlots"] = [];
    targetIds.forEach((targetId, idx) => {
        const slotNumber = idx + 1;
        if (succeededIndexSet.has(slotNumber)) {
            succeededTargetIds.push(targetId);
        } else {
            const matchedFailure = failureByIndex.get(slotNumber);
            const code = matchedFailure?.error?.code || (succeededIndexSet.size > 0 ? "batch_stopped" : task?.errorCode || "lingshu_failed");
            const rejectedPath = matchedFailure?.receivedImage?.path;
            const baseMsg =
                matchedFailure?.error?.message ||
                (code === "batch_stopped"
                    ? `第 ${slotNumber} 张已停止生成（上游批量在较前槽位失败）`
                    : task?.error || `第 ${slotNumber} 张生成失败`);
            const message = rejectedPath ? `${baseMsg}（拒收原件：${rejectedPath}）` : baseMsg;
            failedSlots.push({
                targetId,
                slotNumber,
                code,
                message,
                failure: matchedFailure,
            });
        }
    });

    const isPartial =
        !isUnknown &&
        (payload?.lingshuStatus === "partial" ||
            task?.errorCode === "lingshu_partial" ||
            task?.outcome?.reason === "partial_ready" ||
            (succeededTargetIds.length > 0 && failedSlots.length > 0));

    return {
        isPartial,
        isUnknown,
        lingshuTaskId,
        lingshuTrace,
        payload,
        succeededTargetIds,
        failedSlots,
    };
}

function readTaskFromError(error: unknown): GenerationTask | undefined {
    if (!error || typeof error !== "object") return undefined;
    const candidate = (error as { task?: unknown }).task;
    if (candidate && typeof candidate === "object" && "id" in candidate) {
        return candidate as GenerationTask;
    }
    return undefined;
}

function isUnknownError(error: unknown, task?: GenerationTask): boolean {
    if (task?.status === "unknown" || task?.errorCode === "lingshu_unknown" || isLingshuUnknownOutcome(task?.outcome)) {
        return true;
    }
    if (!error || typeof error !== "object") return false;
    const bag = error as { code?: unknown; taskOutcome?: TaskOutcome };
    return bag.code === "lingshu_unknown" || isLingshuUnknownOutcome(bag.taskOutcome);
}

export async function executeImageGeneration({
    pageUi,
    resolveReferenceLinks,
    nodeId,
    sourceNode,
    canvasNodes,
    canvasConnections,
    prompt,
    effectivePrompt,
    generationConfig,
    generationContext,
    controller,
    projectId,
    isActiveProject,
    nodesRef,
    setNodes,
    setConnections,
    startGenerationRequest,
    finishGenerationRequest,
    bindGenerationTask,
    applyGenerationTaskResult,
    styleMetadata,
    skillMetadata,
    taskContext,
    retryContext,
    clientOperationId,
    onSubmissionPlan,
    showError,
    registerPendingNodeIds,
}: CanvasGenerationExecution) {
    if (canvasNodeHasPendingOutcomeResult(sourceNode, canvasNodes)) {
        showError(canvasImagePendingResultMessage(sourceNode, canvasNodes));
        return;
    }
    const isCanvasActive = () => !isActiveProject || isActiveProject();
    const isCurrent = () => !controller.signal.aborted && isCanvasActive();

    // 已有图片生成新结果并保留旧版本；参考图只来自入边，避免把旧结果误当成自身输入。
    const referenceImages = generationContext.referenceImages;
    const isEditMode = referenceImages.length > 0;
    const lingshuSettings = normalizeLingshuImageSettings(generationConfig, { isEditMode });
    const count = lingshuSettings.count;
    const normalizedGenerationConfig = {
        ...generationConfig,
        model: lingshuSettings.model,
        size: lingshuSettings.aspectRatio,
        quality: lingshuSettings.quality,
        outputFormat: lingshuSettings.outputFormat,
        count: String(count),
        transparentBackground: "false",
        lingshuApiMode: lingshuSettings.apiMode,
        lingshuAspectRatio: lingshuSettings.aspectRatio,
        lingshuResolution: lingshuSettings.resolution,
        lingshuPromptMode: lingshuSettings.promptMode,
        lingshuComplexity: lingshuSettings.complexity,
        lingshuFrameCount: lingshuSettings.frameCount,
        lingshuFrameDurationMs: lingshuSettings.frameDurationMs,
        lingshuMainModel: lingshuSettings.mainModel,
        lingshuModeration: lingshuSettings.moderation,
    };

    const parentTaskId = collectLingshuParentTaskId(referenceImages, canvasNodes, canvasConnections, nodeId);
    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
    const isExistingImageNode = isImageNode && Boolean(sourceNode?.metadata?.content || sourceNode?.metadata?.storageKey);
    const reuseSourceNode = canGenerateImageInPlace(sourceNode);
    const generationType = isEditMode ? ("edit" as const) : ("generation" as const);
    const generationMetadata = buildImageGenerationMetadata(generationType, normalizedGenerationConfig, count, referenceImages);
    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
    const imageDefaults = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const requestedImageSize = nodeSizeFromRatio(lingshuSettings.aspectRatio, imageDefaults.width, imageDefaults.height);
    const imageConfig = requestedImageSize || imageDefaults;
    const referenceNode = referenceImages.length === 1 ? canvasNodes.find((node) => node.id === referenceImages[0].id && node.type === CanvasNodeType.Image) : undefined;
    const imageSizeSource = requestedImageSize ? undefined : isImageNode && sourceNode?.metadata?.content ? sourceNode : referenceNode;
    const outputNodeSize = imageSizeSource ? { width: imageSizeSource.width, height: imageSizeSource.height } : imageConfig;
    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
    const parentWidth = sourceNode?.width || parentConfig.width;
    const parentHeight = sourceNode?.height || parentConfig.height;
    const rootId = reuseSourceNode ? nodeId : nanoid();
    const childIds = count > 1 ? Array.from({ length: count }, () => nanoid()) : [];
    const targetIds = count > 1 ? childIds : [rootId];
    const baseOperationId = clientOperationId || retryContext?.clientOperationId;
    // 灵枢批量 n=1..4 在单次 CLI 任务中顺序执行，确保单任务 SSE 进度、partial 与 unknown 语义一致。
    const submissions = [
        {
            operationId: baseOperationId,
            outputNodeIds: targetIds,
        },
    ];
    if (onSubmissionPlan) {
        if (!clientOperationId) throw new Error("生成提交缺少确认标识");
        await onSubmissionPlan({
            sourceNodeId: nodeId,
            submissions: submissions.map((submission) => ({ ...submission, operationId: submission.operationId! })),
        });
        controller.signal.throwIfAborted();
        if (!isCanvasActive()) throw new DOMException("The canvas operation was abandoned", "AbortError");
        canvasNodes = nodesRef?.current || canvasNodes;
        canvasConnections = useCanvasStore.getState().projects.find((project) => project.id === projectId)?.connections || canvasConnections;
        if (!canvasNodes.some((node) => node.id === nodeId)) throw new Error("原节点已删除，未开始生成");
    }

    const retired = reuseSourceNode && sourceNode ? retireImageBatchChildren(sourceNode, canvasNodes, canvasConnections) : { nodes: canvasNodes, connections: canvasConnections, removedIds: [] as string[] };
    const workingNodes = retired.nodes;
    const workingConnections = retired.connections;
    registerPendingNodeIds(reuseSourceNode && count > 1 ? childIds : [rootId, ...childIds]);
    const rootWidth = outputNodeSize.width;
    const rootHeight = outputNodeSize.height;
    const preferredPosition = {
        x: parentPosition.x + parentWidth + 96,
        y: parentPosition.y + parentHeight / 2 - rootHeight / 2,
    };
    const rootPosition = findAvailableGenerationGroupPosition(
        workingNodes.filter((node) => node.id !== rootId),
        reuseSourceNode ? parentPosition : preferredPosition,
        imageGenerationGroupSize({ width: rootWidth, height: rootHeight }, outputNodeSize, childIds.length),
    );

    const liveSourceNode = canvasNodes.find((node) => node.id === nodeId) || sourceNode;
    const preservedImageHistory = reuseSourceNode && count === 1
        ? snapshotNodeImageHistoryBeforeRegenerate(liveSourceNode)
        : undefined;
    const reusableRootMetadata = reuseSourceNode
        ? count > 1
            ? resetGenerationTaskMetadata(liveSourceNode?.metadata, NODE_STATUS_LOADING)
            : clearInPlaceMediaOutputMetadata(liveSourceNode?.metadata)
        : {};
    const rootNode: CanvasNodeData = {
        id: rootId,
        type: CanvasNodeType.Image,
        title: reuseSourceNode && !effectivePrompt.trim() && sourceNode?.title?.trim()
            ? sourceNode.title
            : buildImageGenerationNodeTitle(effectivePrompt, sourceNode),
        position: rootPosition,
        width: rootWidth,
        height: rootHeight,
        metadata: mediaResultMetadata("generated", {
            ...reusableRootMetadata,
            ...(preservedImageHistory?.length ? { imageHistory: preservedImageHistory } : {}),
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            status: NODE_STATUS_LOADING,
            taskProvider: "lingshu",
            size: lingshuSettings.aspectRatio,
            isBatchRoot: count > 1,
            batchChildIds: count > 1 ? childIds : undefined,
            generationOutputNodeIds: count > 1 ? [...targetIds] : undefined,
            batchFailedCount: count > 1 ? 0 : undefined,
            batchUsesReferenceImages: isEditMode,
            primaryImageId: undefined,
            ...(reuseSourceNode && count > 1 && sourceNode?.metadata?.content ? { content: sourceNode.metadata.content } : {}),
            ...generationMetadata,
            taskOutputIndex: count === 1 ? 0 : undefined,
            ...styleMetadata,
            ...skillMetadata,
            imageBatchExpanded: count > 1 ? true : undefined,
            generationErrorCode: undefined,
            generationErrorSummary: undefined,
            generationProviderCode: undefined,
            taskFailureDiagnostics: undefined,
            taskOutcome: undefined,
            failedPromptFingerprint: undefined,
            failedInputFingerprint: undefined,
            generatedFromNodeId: nodeId,
            skipAutoAssetLibrary: undefined,
        }),
    };
    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
        id,
        type: CanvasNodeType.Image,
        title: buildImageGenerationNodeTitle(effectivePrompt, sourceNode, index, count),
        position: imageGenerationChildPosition(rootNode.position, rootNode.width, outputNodeSize, index),
        width: outputNodeSize.width,
        height: outputNodeSize.height,
        metadata: mediaResultMetadata("generated", {
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            status: NODE_STATUS_LOADING,
            taskProvider: "lingshu",
            size: lingshuSettings.aspectRatio,
            batchRootId: rootId,
            ...generationMetadata,
            taskOutputIndex: index,
            ...styleMetadata,
            ...skillMetadata,
            generationErrorCode: undefined,
            generationErrorSummary: undefined,
            generationProviderCode: undefined,
            taskFailureDiagnostics: undefined,
            taskOutcome: undefined,
            failedPromptFingerprint: undefined,
            failedInputFingerprint: undefined,
            generatedFromNodeId: nodeId,
            skipAutoAssetLibrary: undefined,
        }),
    }));
    const connectsSelf = !isExistingImageNode || referenceImages.some((img) => img.id === nodeId);
    const batchConnections = [
        ...(reuseSourceNode ? [] : imageGenerationReferenceConnections(nodeId, rootId, workingNodes, workingConnections, nanoid)),
        ...(reuseSourceNode || !connectsSelf ? [] : [{ id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]),
        ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId })),
    ];

    const nextNodes: CanvasNodeData[] = [
        ...workingNodes.map((node) => {
            if (node.id !== nodeId) return node;
            if (isConfigNode) return { ...node, metadata: { ...node.metadata, ...canvasGenerationPromptMetadata(prompt, effectivePrompt), status: NODE_STATUS_LOADING, errorDetails: undefined } };
            if (reuseSourceNode) return rebaseCanvasGenerationTarget(node, rootNode, sourceNode);
            if (isImageNode) return node.metadata?.content ? node : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } };
            return {
                ...node,
                type: CanvasNodeType.Text,
                title: promptNodeTitle(node, prompt),
                width: parentConfig.width,
                height: parentConfig.height,
                metadata: { ...node.metadata, content: prompt, richText: undefined, prompt, composerContent: prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
            };
        }),
        ...(reuseSourceNode ? [] : [rootNode]),
        ...childNodes,
    ];

    // 任务提交前的保存屏障读取 store；不能等 React updater 执行后才发布新节点。
    const removed = new Set(retired.removedIds);
    const nextConnections = [...canvasConnections.filter((connection) => !removed.has(connection.fromNodeId) && !removed.has(connection.toNodeId)), ...batchConnections];
    if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: nextNodes, connections: nextConnections });
    if (isCanvasActive()) {
        nodesRef.current = nextNodes;
        setNodes(nextNodes);
        setConnections(nextConnections);
        pageUi.getState().setSelectedNodeIds(new Set([nodeId]));
        pageUi.getState().setSelectedConnectionId(null);
        pageUi.getState().setDialogNodeId(nodeId);
    }

    const allTrackedIds = count > 1 ? [rootId, ...targetIds] : [...targetIds];
    allTrackedIds.forEach((trackedId) => startGenerationRequest(trackedId, nodeId, nodeId, controller));

    const promoteChildToBatchRoot = (childId: string) => {
        if (childId === rootId) return;
        setNodes((current) => {
            if (!isCanvasActive()) return current;
            const child = current.find((node) => node.id === childId);
            const root = current.find((node) => node.id === rootId);
            if (!child?.metadata?.content || !root || root.metadata?.primaryImageId) return current;
            const center = { x: root.position.x + root.width / 2, y: root.position.y + root.height / 2 };
            const geometry = root.metadata?.locked
                ? {}
                : {
                      width: child.width,
                      height: child.height,
                      position: { x: center.x - child.width / 2, y: center.y - child.height / 2 },
                  };
            const updated = current.map((node) =>
                node.id === rootId
                    ? {
                          ...node,
                          ...geometry,
                          metadata: {
                              ...node.metadata,
                              content: child.metadata?.content,
                              storageKey: child.metadata?.storageKey,
                              mimeType: child.metadata?.mimeType,
                              bytes: child.metadata?.bytes,
                              naturalWidth: child.metadata?.naturalWidth,
                              naturalHeight: child.metadata?.naturalHeight,
                              assetId: child.metadata?.assetId,
                              lingshuTaskId: child.metadata?.lingshuTaskId ?? node.metadata?.lingshuTaskId,
                              lingshuTrace: child.metadata?.lingshuTrace ?? node.metadata?.lingshuTrace,
                              primaryImageId: childId,
                              status: NODE_STATUS_SUCCESS,
                          },
                      }
                    : node,
            );
            if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: updated });
            return updated;
        });
    };

    let hasSuccess = false;
    let hasFailure = false;
    let hasUnknown = false;
    let failureCount = 0;
    let partialWarningMessage = "";
    let unknownMessage = "";
    let representativeFailure: GenerationFailureMetadata | undefined;
    let abandoned = false;
    let saveFailureMessage: string | undefined;
    let observedTask: GenerationTask | undefined;

    try {
        if (isCurrent()) {
            let completedTask: GenerationTask | undefined;
            await runCanvasGenerationTaskToConsumer(
                {
                    projectId,
                    nodeId: targetIds[0],
                    ...retryContext,
                    ...(baseOperationId ? { clientOperationId: baseOperationId } : {}),
                    mode: "image",
                    resolveReferenceLinks,
                    prompt: effectivePrompt,
                    config: normalizedGenerationConfig,
                    referenceImages,
                    signal: controller.signal,
                    metadata: {
                        source: "canvas",
                        sourceNodeId: nodeId,
                        ...taskContext,
                        outputNodeIds: targetIds,
                        ...(parentTaskId ? { parentTaskId } : {}),
                        resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                        promptTemplateOperation: sourceNode?.metadata?.promptTemplateOperation,
                        promptTemplateVariables: sourceNode?.metadata?.promptTemplateVariables,
                        ...styleMetadata,
                        ...skillMetadata,
                    },
                },
                {
                    onSubmission: (metadata) => {
                        if (!isCurrent()) return;
                        projectCanvasGenerationSubmission(nodesRef, setNodes, allTrackedIds, metadata);
                        if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: nodesRef.current });
                    },
                    bindTask: (task) => {
                        observedTask = task;
                        allTrackedIds.forEach((id) => bindGenerationTask(id, task));
                    },
                    consumeTask: async (task) => {
                        observedTask = task;
                        completedTask = task;
                    },
                    isCurrent,
                },
            );

            if (!completedTask) throw new Error("生成任务缺少成功终态");
            const slotOutcome = resolveLingshuTaskSlots(completedTask, targetIds);
            const deliverIds = slotOutcome.succeededTargetIds.length > 0 ? slotOutcome.succeededTargetIds : targetIds;

            for (const targetId of deliverIds) {
                if (!isCurrent()) break;
                try {
                    await applyGenerationTaskResult(targetId, completedTask);
                    promoteChildToBatchRoot(targetId);
                    hasSuccess = true;
                } catch (applyErr) {
                    if (!isCurrent() || isGenerationCanceled(applyErr)) break;
                    if (applyErr instanceof CanvasGenerationTargetSaveError) saveFailureMessage = applyErr.message;
                    const failure = canvasGenerationFailureMetadata(applyErr, { prompt: effectivePrompt, referenceImages });
                    if (!representativeFailure) representativeFailure = failure;
                    hasFailure = true;
                    failureCount += 1;
                    setNodes((current) => {
                        if (!isCanvasActive()) return current;
                        const next = current.map((node) =>
                            node.id === targetId
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          status: targetId === nodeId ? generationFailureNodeStatus(Boolean(node.metadata?.content || node.metadata?.storageKey)) : NODE_STATUS_ERROR,
                                          ...failure,
                                      },
                                  }
                                : node,
                        );
                        if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
                        return next;
                    });
                }
            }

            // partial（部分成功）：已有成品已交付，剩余未执行/失败槽位标记诊断并给出明确警告。
            if (slotOutcome.isPartial || slotOutcome.failedSlots.length > 0) {
                hasFailure = true;
                failureCount += slotOutcome.failedSlots.length;
                const deliveredCount = deliverIds.length;
                const detailText = completedTask.error || slotOutcome.failedSlots[0]?.message || "剩余槽位已停止生成";
                partialWarningMessage = `部分成功（已交付 ${deliveredCount}/${count} 张）：${detailText}`;
                setNodes((current) => {
                    if (!isCanvasActive()) return current;
                    const failedMap = new Map(slotOutcome.failedSlots.map((slot) => [slot.targetId, slot]));
                    const next = current.map((node) => {
                        const slotFailure = failedMap.get(node.id);
                        if (slotFailure) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    status: NODE_STATUS_ERROR,
                                    taskStatus: "failed",
                                    lingshuStatus: "partial",
                                    lingshuTaskId: slotOutcome.lingshuTaskId ?? node.metadata?.lingshuTaskId,
                                    lingshuTrace: slotOutcome.lingshuTrace ?? node.metadata?.lingshuTrace,
                                    generationErrorCode: slotFailure.code,
                                    errorDetails: slotFailure.message,
                                    generationErrorSummary: slotFailure.message,
                                    taskOutcome: { phase: "failed" as const, regenerate: "allowed" as const, reason: "lingshu_partial_slot" },
                                },
                            };
                        }
                        if (node.id === rootId) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    lingshuStatus: "partial",
                                    lingshuTaskId: slotOutcome.lingshuTaskId ?? node.metadata?.lingshuTaskId,
                                    lingshuTrace: slotOutcome.lingshuTrace ?? node.metadata?.lingshuTrace,
                                    lingshuPartialWarning: partialWarningMessage,
                                    batchFailedCount: count > 1 ? failureCount : undefined,
                                },
                            };
                        }
                        return node;
                    });
                    if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
                    return next;
                });
            }

            if (hasSuccess && isConfigNode && isCanvasActive()) {
                setNodes((current) =>
                    isCanvasActive()
                        ? current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node))
                        : current,
                );
            }
        }
    } catch (error) {
        if (!controller.signal.aborted && isGenerationCanceled(error)) {
            abandoned = true;
        } else if (isCurrent() && !isGenerationCanceled(error)) {
            const errorTask = readTaskFromError(error) ?? observedTask;
            const slotOutcome = resolveLingshuTaskSlots(errorTask, targetIds);
            if (isUnknownError(error, errorTask) || slotOutcome.isUnknown) {
                hasUnknown = true;
                unknownMessage = errorTask?.error || (error instanceof Error ? error.message : LINGSHU_UNKNOWN_ERROR_MESSAGE) || LINGSHU_UNKNOWN_ERROR_MESSAGE;
                // 若在 unknown 前已落盘部分槽位成品，保留这些成品不丢弃。
                const deliveredSet = new Set<string>();
                if (errorTask && slotOutcome.succeededTargetIds.length > 0) {
                    const syntheticDeliveredTask: GenerationTask = { ...errorTask, status: "succeeded" };
                    for (const targetId of slotOutcome.succeededTargetIds) {
                        try {
                            await applyGenerationTaskResult(targetId, syntheticDeliveredTask);
                            promoteChildToBatchRoot(targetId);
                            deliveredSet.add(targetId);
                            hasSuccess = true;
                        } catch {
                            // Fall through to mark slot as unknown.
                        }
                    }
                }
                const unresolvedIds = new Set(targetIds.filter((id) => !deliveredSet.has(id)));
                failureCount = unresolvedIds.size;
                setNodes((current) => {
                    if (!isCanvasActive()) return current;
                    const next = current.map((node) => {
                        if (unresolvedIds.has(node.id) || (node.id === rootId && !hasSuccess)) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    status: NODE_STATUS_ERROR,
                                    taskStatus: "unknown",
                                    taskStage: "待人工核对（结果未知）",
                                    taskProvider: "lingshu",
                                    lingshuStatus: "unknown",
                                    lingshuNoAutoRetry: true,
                                    lingshuTaskId: slotOutcome.lingshuTaskId ?? node.metadata?.lingshuTaskId,
                                    lingshuTrace: slotOutcome.lingshuTrace ?? node.metadata?.lingshuTrace,
                                    generationErrorCode: "lingshu_unknown",
                                    taskErrorCode: "lingshu_unknown",
                                    errorDetails: unknownMessage,
                                    generationErrorSummary: unknownMessage,
                                    taskOutcome: lingshuUnknownTaskOutcome(),
                                },
                            };
                        }
                        if (node.id === rootId) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    lingshuStatus: "unknown",
                                    lingshuNoAutoRetry: true,
                                    lingshuTaskId: slotOutcome.lingshuTaskId ?? node.metadata?.lingshuTaskId,
                                    lingshuTrace: slotOutcome.lingshuTrace ?? node.metadata?.lingshuTrace,
                                    batchFailedCount: count > 1 ? failureCount : undefined,
                                },
                            };
                        }
                        return node;
                    });
                    if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
                    return next;
                });
            } else {
                if (error instanceof CanvasGenerationTargetSaveError) saveFailureMessage = error.message;
                const failure = canvasGenerationFailureMetadata(error, { prompt: effectivePrompt, referenceImages });
                if (!representativeFailure || failure.generationErrorCode === CONTENT_MODERATION_ERROR_CODE) {
                    representativeFailure = failure;
                }
                hasFailure = true;
                failureCount = targetIds.length;
                setNodes((current) => {
                    if (!isCanvasActive()) return current;
                    const targetSet = new Set(targetIds);
                    const next = current.map((node) => {
                        if (!targetSet.has(node.id)) return node;
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                status: node.id === nodeId ? generationFailureNodeStatus(Boolean(node.metadata?.content || node.metadata?.storageKey)) : NODE_STATUS_ERROR,
                                ...(slotOutcome.lingshuTaskId ? { lingshuTaskId: slotOutcome.lingshuTaskId } : {}),
                                ...(slotOutcome.lingshuTrace ? { lingshuTrace: slotOutcome.lingshuTrace } : {}),
                                ...(errorTask?.noAutoRetry ? { lingshuNoAutoRetry: true } : {}),
                                ...failure,
                            },
                        };
                    });
                    if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
                    return next;
                });
            }
        }
    } finally {
        allTrackedIds.forEach((trackedId) => finishGenerationRequest(trackedId, controller));
    }

    if (abandoned) return;
    if (controller.signal.aborted) {
        if (isCanvasLeaveAbort(controller.signal) || !isCanvasActive()) return;
        setNodes((current) => {
            if (!isCanvasActive()) return current;
            const ids = new Set([rootId, ...childIds]);
            if (current.some((node) => ids.has(node.id) && (node.metadata?.taskId || node.metadata?.taskClientOperationId) && node.metadata?.generationSubmissionState !== "rejected")) {
                const next = current.map((node) =>
                    ids.has(node.id) && (node.id === rootId || !node.metadata?.content)
                        ? {
                              ...node,
                              metadata: {
                                  ...node.metadata,
                                  status: node.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                  taskOutcome: deliveryPendingTaskOutcome(),
                                  errorDetails: "已停止等待，任务已保留，请查看灵枢任务记录确认结果",
                              },
                          }
                        : node,
                );
                if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
                return next;
            }
            const cancelled = cancelIncompleteImageBatch(rootId, childIds, current, []);
            if (cancelled.removedIds.length) {
                const removedIds = new Set(cancelled.removedIds);
                setConnections((connections) => connections.filter((connection) => !removedIds.has(connection.fromNodeId) && !removedIds.has(connection.toNodeId)));
            }
            const next = cancelled.nodes.map((node) =>
                node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING
                    ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } }
                    : node,
            );
            if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
            return next;
        });
        return;
    }

    if (!isCanvasActive()) return;
    if (hasUnknown) {
        showError(unknownMessage || LINGSHU_UNKNOWN_ERROR_MESSAGE);
    } else if (partialWarningMessage) {
        showError(partialWarningMessage);
    } else if (hasFailure) {
        const representativeOutcome = readNodeTaskOutcome(representativeFailure);
        showError(
            representativeOutcome?.phase === "retrievable" || representativeOutcome?.reason === "result_target_unavailable"
                ? representativeFailure?.errorDetails || "生成结果已保留，请查看任务记录"
                : saveFailureMessage || (hasSuccess ? "部分图片生成失败" : representativeFailure?.errorDetails || "全部图片生成失败"),
        );
    }

    if (!hasUnknown) {
        setNodes((current) => {
            if (!isCanvasActive()) return current;
            const next = current.map((node) => {
                if (node.id === nodeId && isConfigNode) {
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            status: hasSuccess ? NODE_STATUS_SUCCESS : generationFailureNodeStatus(isExistingImageNode),
                            ...(hasSuccess
                                ? { errorDetails: undefined, generationErrorCode: undefined, generationErrorSummary: undefined, generationProviderCode: undefined, failedPromptFingerprint: undefined, failedInputFingerprint: undefined }
                                : representativeFailure || { errorDetails: "全部图片生成失败" }),
                        },
                    };
                }
                if (node.id === rootId) {
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                            batchFailedCount: count > 1 ? failureCount : undefined,
                            ...(hasSuccess
                                ? { errorDetails: undefined, generationErrorCode: undefined, generationErrorSummary: undefined, generationProviderCode: undefined, failedPromptFingerprint: undefined, failedInputFingerprint: undefined }
                                : representativeFailure || { errorDetails: "全部图片生成失败" }),
                        },
                    };
                }
                return node;
            });
            if (projectId) useCanvasStore.getState().updateProject(projectId, { nodes: next });
            return next;
        });
    }
}
