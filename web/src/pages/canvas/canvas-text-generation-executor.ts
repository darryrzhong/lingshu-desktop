import { nanoid } from "nanoid";
import type { Dispatch, SetStateAction } from "react";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CANVAS_TEXT_GENERATION_TIMEOUT_MS, getGenerationCount, isGenerationCanceled, resetGenerationTaskMetadata, runCanvasGenerationTaskToConsumer } from "@/lib/canvas/canvas-project-generation";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { projectCanvasGenerationSubmission } from "@/lib/canvas/canvas-generation-live-target";
import { planTextGenerationTargets, rectanglesOverlap } from "@/lib/canvas/canvas-generation-layout";
import { streamLingshuTextPolish } from "@/services/api/lingshu";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";

import type { CanvasGenerationExecution } from "./canvas-generation-executor-types";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
const POLISH_CHILD_OFFSET_X = 96;
const POLISH_CHILD_GAP_Y = 24;

export type ExecuteLingshuTextPolishInput = {
    projectId: string;
    sourceNodeId: string;
    instruction: string;
    providerId?: string;
    model: string;
    titleSuffix?: string;
    controller?: AbortController;
    isActiveProject?: () => boolean;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController) => AbortController;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => void;
    onChildCreated?: (childNodeId: string) => void;
    showError?: (content: string) => void;
    streamPolish?: typeof streamLingshuTextPolish;
    createId?: () => string;
};

export type ExecuteLingshuTextPolishResult = {
    targetNodeId: string;
    mode: "generate" | "polish";
    text: string;
    createdChild: boolean;
};

/**
 * 在原文本节点右侧（x = source.x + source.width + 96）垂直对齐放置润色子节点，
 * 若同列已有节点重叠，则向下顺移避让。
 */
export function findTextPolishChildPosition(
    existingNodes: readonly CanvasNodeData[],
    sourceNode: Pick<CanvasNodeData, "id" | "position" | "width" | "height">,
    childSize: { width: number; height: number },
): Position {
    const candidate: Position = {
        x: sourceNode.position.x + sourceNode.width + POLISH_CHILD_OFFSET_X,
        y: sourceNode.position.y,
    };
    const obstacles = existingNodes.filter((node) => node.id !== sourceNode.id);
    for (let attempt = 0; attempt <= obstacles.length; attempt += 1) {
        const collisions = obstacles.filter((other) =>
            rectanglesOverlap(candidate, childSize, other.position, other, POLISH_CHILD_GAP_Y),
        );
        if (!collisions.length) return candidate;
        candidate.y = Math.max(...collisions.map((other) => other.position.y + other.height + POLISH_CHILD_GAP_Y));
    }
    return candidate;
}

export function buildPolishChildTitle(sourceTitle: string | undefined, titleSuffix?: string): string {
    const base = sourceTitle?.trim() || "文本";
    const suffix = titleSuffix?.trim() || "润色";
    return `${base} · ${suffix}`;
}

export async function executeLingshuTextPolish({
    projectId,
    sourceNodeId,
    instruction,
    providerId,
    model,
    titleSuffix,
    controller: externalController,
    isActiveProject,
    nodesRef,
    connectionsRef,
    setNodes,
    setConnections,
    startGenerationRequest,
    finishGenerationRequest,
    onChildCreated,
    showError,
    streamPolish = streamLingshuTextPolish,
    createId = nanoid,
}: ExecuteLingshuTextPolishInput): Promise<ExecuteLingshuTextPolishResult | null> {
    const cleanInstruction = instruction.trim();
    const cleanModel = model.trim();
    if (!cleanInstruction || !cleanModel) return null;

    const currentNodes = nodesRef.current;
    const sourceNode = currentNodes.find((node) => node.id === sourceNodeId);
    if (!sourceNode) return null;

    const sourceContent = sourceNode.metadata?.content?.trim() || "";
    const isPolish = Boolean(sourceContent);
    const mode = isPolish ? ("polish" as const) : ("generate" as const);
    const controller = externalController ?? new AbortController();
    const isCanvasActive = () => !isActiveProject || isActiveProject();
    const isCurrent = () => !controller.signal.aborted && isCanvasActive();

    const textDefaults = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const targetNodeId = isPolish ? createId() : sourceNode.id;

    let nextNodes: CanvasNodeData[];
    let nextConnections = connectionsRef.current;

    if (isPolish) {
        const childWidth = sourceNode.width || textDefaults.width;
        const childHeight = sourceNode.height || textDefaults.height;
        const childPosition = findTextPolishChildPosition(currentNodes, sourceNode, {
            width: childWidth,
            height: childHeight,
        });
        const childNode: CanvasNodeData = {
            id: targetNodeId,
            type: CanvasNodeType.Text,
            title: buildPolishChildTitle(sourceNode.title, titleSuffix),
            position: childPosition,
            width: childWidth,
            height: childHeight,
            metadata: {
                content: "",
                prompt: cleanInstruction,
                composerContent: cleanInstruction,
                status: NODE_STATUS_LOADING,
                generatedFromNodeId: sourceNode.id,
                fontSize: sourceNode.metadata?.fontSize ?? 14,
                lingshuTextProviderId: providerId?.trim() || undefined,
                lingshuTextModel: cleanModel,
                errorDetails: undefined,
            },
        };
        const edge: CanvasConnection = {
            id: createId(),
            fromNodeId: sourceNode.id,
            toNodeId: targetNodeId,
        };
        // 严格保持原文本节点正文完全不变
        nextNodes = [...currentNodes, childNode];
        nextConnections = [...connectionsRef.current, edge];
    } else {
        nextNodes = currentNodes.map((node) =>
            node.id === sourceNode.id
                ? {
                      ...node,
                      metadata: {
                          ...node.metadata,
                          content: "",
                          prompt: cleanInstruction,
                          composerContent: cleanInstruction,
                          status: NODE_STATUS_LOADING,
                          lingshuTextProviderId: providerId?.trim() || undefined,
                          lingshuTextModel: cleanModel,
                          errorDetails: undefined,
                      },
                  }
                : node,
        );
    }

    const persistSnapshot = (nodesSnapshot: CanvasNodeData[], connectionsSnapshot?: CanvasConnection[]) => {
        if (!projectId) return;
        const project = useCanvasStore.getState().openProject(projectId);
        if (project) {
            useCanvasStore.getState().updateProject(projectId, {
                nodes: nodesSnapshot,
                ...(connectionsSnapshot ? { connections: connectionsSnapshot } : {}),
            });
        }
    };

    persistSnapshot(nextNodes, isPolish ? nextConnections : undefined);
    if (isCanvasActive()) {
        nodesRef.current = nextNodes;
        setNodes(nextNodes);
        if (isPolish) {
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
            onChildCreated?.(targetNodeId);
        }
    }

    startGenerationRequest(targetNodeId, sourceNode.id, sourceNode.id, controller);

    let accumulated = "";
    try {
        const done = await streamPolish(
            {
                ...(providerId?.trim() ? { providerId: providerId.trim() } : {}),
                model: cleanModel,
                mode,
                currentText: sourceContent,
                instruction: cleanInstruction,
            },
            {
                signal: controller.signal,
                onDelta: (_delta, fullText) => {
                    accumulated = fullText;
                    if (!isCurrent()) return;
                    setNodes((current) => {
                        let changed = false;
                        const mapped = current.map((node) => {
                            if (node.id !== targetNodeId || node.metadata?.status !== NODE_STATUS_LOADING) return node;
                            if (node.metadata.content === fullText) return node;
                            changed = true;
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: fullText,
                                },
                            };
                        });
                        if (changed) nodesRef.current = mapped;
                        return changed ? mapped : current;
                    });
                },
            },
        );

        const finalText = done.text || accumulated;
        if (isCanvasActive()) {
            setNodes((current) => {
                const updated = current.map((node) =>
                    node.id === targetNodeId
                        ? {
                              ...node,
                              metadata: {
                                  ...node.metadata,
                                  content: finalText,
                                  status: NODE_STATUS_SUCCESS,
                                  errorDetails: undefined,
                                  lingshuTextProviderId: done.providerId || providerId?.trim() || node.metadata?.lingshuTextProviderId,
                                  lingshuTextModel: done.model || cleanModel,
                              },
                          }
                        : node,
                );
                nodesRef.current = updated;
                persistSnapshot(updated);
                return updated;
            });
        }
        return {
            targetNodeId,
            mode,
            text: finalText,
            createdChild: isPolish,
        };
    } catch (error) {
        const cancelled = controller.signal.aborted || isGenerationCanceled(error);
        const errorMessage = cancelled
            ? "已取消生成"
            : error instanceof Error && error.message.trim()
              ? error.message.trim()
              : "文本润色失败";

        if (isCanvasActive()) {
            setNodes((current) => {
                const updated = current.map((node) =>
                    node.id === targetNodeId
                        ? {
                              ...node,
                              metadata: {
                                  ...node.metadata,
                                  status: NODE_STATUS_ERROR,
                                  errorDetails: errorMessage,
                              },
                          }
                        : node,
                );
                nodesRef.current = updated;
                persistSnapshot(updated);
                return updated;
            });
            if (!cancelled) {
                showError?.(errorMessage);
            }
        }
        return null;
    } finally {
        finishGenerationRequest(targetNodeId, controller);
    }
}

export async function executeTextGeneration({
    nodeId,
    sourceNode,
    prompt,
    effectivePrompt,
    generationConfig,
    generationContext,
    controller,
    editingTextNode,
    projectId,
    isActiveProject,
    setNodes,
    setConnections,
    startGenerationRequest,
    finishGenerationRequest,
    bindGenerationTask,
    applyGenerationTaskResult,
    registerPendingNodeIds,
    taskContext,
    skillMetadata,
    retryContext,
    clientOperationId,
    nodesRef,
    canvasNodes,
    canvasConnections,
}: CanvasGenerationExecution) {
    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
    // 独立文本份数（textCount），默认 1，不再复用图片数量 count（对齐上游 v0.16 语义）
    const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount ?? 1));
    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
    const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
    const { generateInPlace, childIds, targetIds: textTargetIds } = planTextGenerationTargets({ nodeId, sourceNode, isConfigNode, count: textCount, createId: nanoid });
    registerPendingNodeIds(childIds);
    if (childIds.length || generateInPlace) {
        const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
            id,
            type: CanvasNodeType.Text,
            title: effectivePrompt.slice(0, 32) || "Generated Text",
            position: {
                x: parentPosition.x + parentConfig.width + 96,
                y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 + (index - (childIds.length - 1) / 2) * (textConfig.height + 36),
            },
            width: textConfig.width,
            height: textConfig.height,
            metadata: { ...canvasGenerationPromptMetadata(prompt, effectivePrompt), status: NODE_STATUS_LOADING, generatedFromNodeId: nodeId, fontSize: 14, ...skillMetadata },
        }));
        const project = useCanvasStore.getState().openProject(projectId);
        const currentNodes = nodesRef.current.length ? nodesRef.current : project?.nodes || canvasNodes;
        const nextNodes = [
            ...currentNodes.map((node) => {
                if (node.id !== nodeId || (!isConfigNode && !generateInPlace)) return node;
                const baseMeta = generateInPlace
                    ? (() => {
                        const resetMeta = resetGenerationTaskMetadata(node.metadata, NODE_STATUS_LOADING);
                        delete resetMeta.nodeRole;
                        delete resetMeta.resultOrigin;
                        return resetMeta;
                    })()
                    : node.metadata;
                return {
                    ...node,
                    metadata: {
                        ...baseMeta,
                        ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
                        status: NODE_STATUS_LOADING,
                        errorDetails: undefined,
                    },
                };
            }),
            ...childNodes,
        ];
        const nextConnections = [...(project?.connections || canvasConnections), ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: childId }))];
        if (project) useCanvasStore.getState().updateProject(projectId, { nodes: nextNodes, connections: nextConnections });
        if (!isActiveProject || isActiveProject()) {
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            setConnections(nextConnections);
        }
    }

    textTargetIds.forEach((targetNodeId) => startGenerationRequest(targetNodeId, nodeId, nodeId, controller));
    const isCurrent = () => !controller.signal.aborted && (!isActiveProject || isActiveProject());
    const answers = await Promise.all(
        textTargetIds.map((targetNodeId) =>
            runCanvasGenerationTaskToConsumer(
                {
                    projectId,
                    nodeId: targetNodeId,
                    ...retryContext,
                    clientOperationId: retryContext?.clientOperationId || (clientOperationId ? `${clientOperationId}:${targetNodeId}` : undefined),
                    mode: "text",
                    prompt: effectivePrompt,
                    config: generationConfig,
                    referenceImages: generationContext.referenceImages,
                    referenceVideos: generationContext.referenceVideos,
                    signal: controller.signal,
                    useTextEvents: true,
                    timeoutMs: CANVAS_TEXT_GENERATION_TIMEOUT_MS,
                    onTextDelta: (text) => {
                        if (!isCurrent()) return;
                        setNodes((current) => {
                            let changed = false;
                            const mapped = current.map((node) => {
                                if (node.id !== targetNodeId || node.metadata?.status !== NODE_STATUS_LOADING) return node;
                                if (node.metadata.content === text) return node;
                                changed = true;
                                return { ...node, metadata: { ...node.metadata, content: text } };
                            });
                            if (changed) nodesRef.current = mapped;
                            return changed ? mapped : current;
                        });
                    },
                    metadata: { sourceNodeId: nodeId, ...taskContext, resolvedCharacterVersions: generationContext.resolvedCharacterVersions, ...skillMetadata },
                },
                {
                    isCurrent,
                    onSubmission: (metadata) => {
                        if (!isCurrent()) return;
                        projectCanvasGenerationSubmission(nodesRef, setNodes, [targetNodeId], metadata);
                    },
                    bindTask: (task) => bindGenerationTask(targetNodeId, task),
                    consumeTask: (task) => applyGenerationTaskResult(targetNodeId, task),
                },
            )
                .then(() => ({ nodeId: targetNodeId }))
                .finally(() => finishGenerationRequest(targetNodeId, controller)),
        ),
    );
    if (!isCurrent()) return;
    void answers;
    void editingTextNode;
    if (isConfigNode) {
        setNodes((current) => isCurrent() ? current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined, generationErrorCode: undefined, taskOutcome: undefined, failedPromptFingerprint: undefined } } : node)) : current);
    }
}
