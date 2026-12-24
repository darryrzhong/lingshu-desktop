import { useRef } from "react";
import { App } from "antd";
import { CanvasConfigNodePanel } from "@/components/canvas/canvas-config-node-panel";
import { CanvasCharacterReferenceNodeContent } from "@/components/canvas/canvas-character-reference-node";
import { CanvasBatchTableNodeContent } from "@/components/canvas/canvas-batch-table-node";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { getInputSummary } from "@/lib/canvas/canvas-project-domain";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { useCanvasDocumentState } from "./use-canvas-document-state";
import type { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import type { useCanvasRenderModel } from "./use-canvas-render-model";
import type { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import type { useCanvasNodeEditor } from "./use-canvas-node-editor";
import type { useCanvasMediaTools } from "./use-canvas-media-tools";
import type { useCanvasConnectionController } from "./use-canvas-connection-controller";
import type { useCanvasUpload } from "./use-canvas-upload";
import type { useCanvasSelectionController } from "./use-canvas-selection-controller";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { createCanvasMediaOperation } from "./canvas-media-operation";

function visibleGenerationBatch(node: CanvasNodeData) {
    const batches = node.metadata?.generationBatches || [];
    for (let index = batches.length - 1; index >= 0; index -= 1) {
        if (batches[index].status === "queued" || batches[index].status === "running") return batches[index];
    }
    return batches.at(-1);
}

type Props = {
    node: CanvasNodeData;
    projectId: string;
    readOnly: boolean;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    viewportScale: number;
    document: ReturnType<typeof useCanvasDocumentState>;
    dialogs: ReturnType<typeof useCanvasProjectDialogs>;
    renderModel: ReturnType<typeof useCanvasRenderModel>;
    generation: ReturnType<typeof useCanvasGenerationOrchestration>;
    nodeEditor: ReturnType<typeof useCanvasNodeEditor>;
    mediaTools: ReturnType<typeof useCanvasMediaTools>;
    connectionController: ReturnType<typeof useCanvasConnectionController>;
    uploads: ReturnType<typeof useCanvasUpload>;
    pageUi: CanvasPageUiStoreHook;
    nodeDropTargetId?: string | null;
    onFocusImage: (nodeId: string) => void;
    onNodeMouseDown: ReturnType<typeof useCanvasSelectionController>["handleNodeMouseDown"];
};

export function CanvasProjectNodeContent({ node: contentNode, projectId, readOnly: _readOnly, theme: _theme,
    document, renderModel, generation, nodeEditor, connectionController,
    uploads, pageUi,
    onFocusImage: focusCanvasImageNode,
}: Props) {
    const { message } = App.useApp();
    const { nodesRef, connections } = document;
    const { configInputsById } = renderModel;
    const { handleConfigNodeChange } = nodeEditor;
    const { handleConnectStart, handleConnectDrop } = connectionController;
    const { replaceNodeMedia, createFileNode } = uploads;
    const { setDialogNodeId } = pageUi.getState();
    const { addBatchReferenceColumn, addBatchRow, fillRowsFromConnections,
        generateBatchRows, handleGenerateNode, moveBatchReferenceCell, patchBatchTable,
        removeBatchReferenceColumn, removeBatchRow, reorderBatchReferenceColumns,
        retryFailedBatchItems, runningNodeId, updateBatchRow } = generation;
    const workspaceMode = "professional";
    const canvasIdRef = useRef(projectId);
    canvasIdRef.current = projectId;
    const { lifetime, mountedRef } = useCanvasOwnerLifetime(projectId);
    if (contentNode.type === CanvasNodeType.Upscale) {
        return (
            <div className="flex h-full w-full flex-col justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-secondary)]/85 p-4 text-xs text-[var(--text-secondary)]">
                <div className="font-medium text-[var(--text-primary)]">{contentNode.title || "旧超分节点"}</div>
                <div>当前为灵枢纯图片工作台，旧版超分节点仅作只读归档保留。</div>
            </div>
        );
    }
    if (contentNode.type === CanvasNodeType.WorkflowControl || contentNode.metadata?.reusableWorkflow) {
        return (
            <div className="flex h-full w-full flex-col justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-secondary)]/85 p-4 text-xs text-[var(--text-secondary)]">
                <div className="font-medium text-[var(--text-primary)]">{contentNode.title || "旧工作流控制卡"}</div>
                <div>旧版工作流引擎已升级为可折叠画布区域，此控制卡可安全删除，已有成品素材不受影响。</div>
            </div>
        );
    }
    if (contentNode.metadata?.workflowKind === "character" && contentNode.metadata.characterAssetId) {
        return <CanvasCharacterReferenceNodeContent node={contentNode} />;
    }
    if (contentNode.type === CanvasNodeType.BatchTable) {
        return (
            <CanvasBatchTableNodeContent
                node={contentNode}
                nodes={nodesRef.current}
                connections={connections}
                batch={visibleGenerationBatch(contentNode)}
                theme={_theme}
                onPatchTable={(patch) => patchBatchTable(contentNode.id, patch)}
                onAddRow={() => addBatchRow(contentNode.id)}
                onRemoveRow={(rowId) => removeBatchRow(contentNode.id, rowId)}
                onUpdateRow={(rowId, patch) => updateBatchRow(contentNode.id, rowId, patch)}
                onFillRows={() => fillRowsFromConnections(contentNode.id)}
                onGenerate={(rowIds) => void generateBatchRows(contentNode.id, rowIds)}
                onRetryItem={(batchId, itemId) => retryFailedBatchItems(contentNode.id, batchId, itemId)}
                onAddReferenceColumn={() => addBatchReferenceColumn(contentNode.id)}
                onRemoveReferenceColumn={() => removeBatchReferenceColumn(contentNode.id)}
                onFocusOutput={(nodeId) => focusCanvasImageNode(nodeId)}
                onReorderReferenceColumns={(fromColumnId, toColumnId) => reorderBatchReferenceColumns(contentNode.id, fromColumnId, toColumnId)}
                onMoveReferenceCell={(sourceRowId, sourceColumnIndex, targetRowId, targetColumnIndex) => moveBatchReferenceCell(contentNode.id, sourceRowId, sourceColumnIndex, targetRowId, targetColumnIndex)}
                onUploadReference={(rowId, columnIndex, file) => {
                    const row = contentNode.metadata?.batchTable?.rows.find((item) => item.id === rowId);
                    const existingId = row?.inputNodeIds[columnIndex];
                    if (existingId) {
                        void replaceNodeMedia(existingId, file);
                        return;
                    }
                    const operation = createCanvasMediaOperation(lifetime, projectId, () => canvasIdRef.current, () => mountedRef.current);
                    void createFileNode(file, { x: contentNode.position.x - 180, y: contentNode.position.y + columnIndex * 90 }).then((insertedId) => {
                        if (!operation.isCurrent() || !insertedId) return;
                        const currentRow = nodesRef.current.find((item) => item.id === contentNode.id)?.metadata?.batchTable?.rows.find((item) => item.id === rowId);
                        const ids = [...(currentRow?.inputNodeIds || [])];
                        while (ids.length <= columnIndex) ids.push("");
                        ids[columnIndex] = insertedId;
                        updateBatchRow(contentNode.id, rowId, { inputNodeIds: ids });
                    }).catch(error => { if (operation.isCurrent()) void message.error(error instanceof Error ? error.message : "参考素材上传失败"); });
                }}
                onConnectStart={(event, handleId) => handleConnectStart(event, contentNode.id, "target", handleId)}
                onConnectDrop={(event, handleId) => handleConnectDrop(event, contentNode.id, handleId)}
            />
        );
    }
    if (contentNode.type === CanvasNodeType.Script || contentNode.type === CanvasNodeType.Director || contentNode.metadata?.directorSceneId) {
        return (
            <div className="flex h-full w-full flex-col justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-secondary)]/85 p-4 text-xs text-[var(--text-secondary)]">
                <div className="font-medium text-[var(--text-primary)]">{contentNode.title || (contentNode.type === CanvasNodeType.Script ? "旧分镜脚本节点" : "旧 3D 导演台节点")}</div>
                <div>当前为灵枢纯图片工作台，旧版节点仅作只读归档保留。</div>
            </div>
        );
    }
    const configInputs = configInputsById.get(contentNode.id) || [];
    return (
        <CanvasConfigNodePanel
            node={contentNode}
            isRunning={isCanvasNodeGenerating(contentNode, runningNodeId)}
            inputSummary={getInputSummary(configInputs)}
            connectedImageNodeIds={configInputs.filter((item) => item.type === "image").map((item) => item.nodeId)}
            onConfigChange={handleConfigNodeChange}
            onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
            onGenerate={(nodeId) => {
                const target = nodesRef.current.find((item) => item.id === nodeId);
                void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "", { rememberVideoDefaults: true });
            }}
            workspaceMode={workspaceMode}
        />
    );
}
