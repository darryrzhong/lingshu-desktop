import { QueryClientContext } from "@tanstack/react-query";
import { lazy, Suspense, useContext, useEffect, useMemo, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { buildEntityCardDraftFromNode, getLiveEntityCardsSnapshot, publishLiveEntityCards, refreshCanvasEntityReferenceNodes } from "@/lib/entity-card";
import type { MediaRegionQuotePayload } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import type { AssetPickerMediaKind } from "@/components/assets/asset-library-picker-modal";
import { useAssetStore } from "@/stores/use-asset-store";
import { parseStyleProfile } from "@/lib/canvas/style-profile";
import { CanvasNodeType } from "@/types/canvas";
import type { useCanvasDocumentState } from "./use-canvas-document-state";
import type { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import type { useCanvasRenderModel } from "./use-canvas-render-model";
import type { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import type { useCanvasNodeEditor } from "./use-canvas-node-editor";
import type { useCanvasMediaTools } from "./use-canvas-media-tools";
import type { useCanvasStyleWorkflow } from "./use-canvas-style-workflow";

import type { InsertAssetPayload } from "@/lib/canvas/asset-insert-payload";
import { CanvasNodeInfoModal } from "@/components/canvas/canvas-node-toolbar";
import { WorkspaceState } from "@/components/layout/workspace-state";
import type { CanvasDrawingEngine } from "@/lib/canvas/canvas-drawing-engine";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { ProjectDetail } from "@/services/api/projects";
import type { AiConfig } from "@/stores/use-config-store";
import { type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

import { CanvasProjectStatusDialogs } from "./canvas-project-status-dialogs";

const AssetPickerModal = lazy(() => import("@/components/canvas/asset-picker-modal").then((module) => ({ default: module.AssetPickerModal })));
const CanvasEntityReferenceDialog = lazy(() => import("@/components/canvas/canvas-character-reference-modal").then((module) => ({ default: module.CanvasEntityReferenceDialog })));
const EntityCardModal = lazy(() => import("@/components/assets/entity-card-modal").then((module) => ({ default: module.EntityCardModal })));
const CanvasFolderBrowserModal = lazy(() => import("@/components/canvas/canvas-folder-browser-modal").then((module) => ({ default: module.CanvasFolderBrowserModal })));
const CanvasGenerationHistoryPicker = lazy(() => import("@/components/canvas/canvas-generation-history-picker").then((module) => ({ default: module.CanvasGenerationHistoryPicker })));
const CanvasNodeSearchModal = lazy(() => import("@/components/canvas/canvas-node-search-modal").then((module) => ({ default: module.CanvasNodeSearchModal })));
const CanvasProjectAssetModal = lazy(() => import("@/components/canvas/canvas-project-asset-modal").then((module) => ({ default: module.CanvasProjectAssetModal })));
const CanvasStylePickerModal = lazy(() => import("@/components/canvas/canvas-style-picker-modal").then((module) => ({ default: module.CanvasStylePickerModal })));
const CanvasTextEditorModal = lazy(() => import("@/components/canvas/canvas-text-editor-modal").then((module) => ({ default: module.CanvasTextEditorModal })));
const CanvasVersionCompareModal = lazy(() => import("@/components/canvas/canvas-version-compare-modal").then((module) => ({ default: module.CanvasVersionCompareModal })));
const CanvasDrawingEditorModal = lazy(() => import("@/components/canvas/canvas-drawing-editor-modal").then((module) => ({ default: module.CanvasDrawingEditorModal })));

export type CanvasProjectEditorDialogsProps = {
    projectId: string;
    readOnly?: boolean;
    theme: CanvasTheme;
    config: AiConfig;
    document: ReturnType<typeof useCanvasDocumentState>;
    dialogs: ReturnType<typeof useCanvasProjectDialogs>;
    renderModel: ReturnType<typeof useCanvasRenderModel>;
    generation: ReturnType<typeof useCanvasGenerationOrchestration>;
    nodeEditor: ReturnType<typeof useCanvasNodeEditor>;
    mediaTools: ReturnType<typeof useCanvasMediaTools>;
    styles: ReturnType<typeof useCanvasStyleWorkflow>;
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    onFocusNode: (nodeId: string) => void;
    onSearchFocusNode: (nodeId: string) => void;
    onOpenNodePromptPanel?: (nodeId: string) => void;
    onQuoteMediaRegion?: (payload: MediaRegionQuotePayload) => void;
    onDeleteNodes: (nodeIds: Set<string>) => void;
    onFlush: () => void | Promise<void>;
    onClearCanvas: () => void;
    onSetPrimaryVersion: (nodeId: string) => void;
    assets: {
        pickerOpen: boolean;
        multiple: boolean;
        onInsertLibrary: (payloads: InsertAssetPayload[]) => void | Promise<void>;
        onClosePicker: () => void;
        projectOpen: boolean;
        detail?: ProjectDetail;
        initialCategory?: string;
        initialMediaKind?: AssetPickerMediaKind | "all";
        initialFolderId?: string;
        onCloseProject: () => void;
        onInsertProject: (payloads: InsertAssetPayload[]) => void | Promise<void>;
        onInsertFolder?: (folderId: string) => Promise<void> | void;
    };
};

function CanvasEntityReferenceSync({ nodes, setNodes }: { nodes: CanvasNodeData[]; setNodes: Dispatch<SetStateAction<CanvasNodeData[]>> }) {
    const storeAssets = useAssetStore((state) => state.assets);
    const personalAssets = usePersonalAssetLibrary(true);
    useEffect(() => {
        const merged = [...personalAssets, ...storeAssets];
        publishLiveEntityCards(merged, nodes);
        if (!merged.length) return;
        setNodes((current) => refreshCanvasEntityReferenceNodes(current, merged));
    }, [personalAssets, storeAssets, nodes, setNodes]);
    return null;
}

export function CanvasProjectEditorDialogs({
    projectId, readOnly = false, theme, document, dialogs, renderModel, generation,
    nodeEditor, styles, onFocusNode, onSearchFocusNode, onOpenNodePromptPanel, onQuoteMediaRegion,
    onDeleteNodes, onClearCanvas, onSetPrimaryVersion, assets,
}: CanvasProjectEditorDialogsProps) {
    const { message } = App.useApp();
    const { nodes, setNodes } = document;
    const queryClient = useContext(QueryClientContext);
    const hasUnpinnedEntityNode = Boolean(queryClient) && nodes.some(
        (node) =>
            (!readOnly && node.metadata?.workflowKind === "character" && Boolean(node.metadata.characterAssetId) && node.metadata.characterVersionPolicy !== "pinned") ||
            Boolean(node.metadata?.boundEntityVersions?.length),
    );
    const { nodeById, infoNode, previewNode, versionCompareNodes } = renderModel;
    const activeStyleProfileJson = nodes.find((node) => node.metadata?.workflowKind === "styleboard")?.metadata?.styleProfileJson;
    const activeStyleProfile = useMemo(() => parseStyleProfile(activeStyleProfileJson), [activeStyleProfileJson]);
    const findNode = (id: string | null) => id ? nodeById.get(id) || null : null;
    const folderBrowserNode = findNode(nodeEditor.folderBrowserNodeId);
    const folderBrowserChildren = folderBrowserNode ? renderModel.frameChildrenById.get(folderBrowserNode.id) || [] : [];
    const characterNode = findNode(dialogs.characterReferenceNodeId);
    const textNode = findNode(dialogs.textEditorNodeId);
    const drawingNode = findNode(dialogs.drawingNodeId);
    const saveText = (nodeId: string, title: string, content: string, richText?: Record<string, unknown>) => {
        setNodes(current => current.map(node => node.id === nodeId ? { ...node, title, metadata: { ...node.metadata, content, richText } } : node));
    };
    const saveDrawing = (nodeId: string, summary: { engine: CanvasDrawingEngine; revision: number; updatedAt: string; shapeCount: number; pageCount: number }) => {
        setNodes(current => current.map(node => node.id === nodeId ? { ...node, metadata: { ...node.metadata,
            drawingEngine: summary.engine, drawingRevision: summary.revision, drawingUpdatedAt: summary.updatedAt,
            drawingShapeCount: summary.shapeCount, drawingPageCount: summary.pageCount,
        } } : node));
        message.success("绘图已保存");
    };
    return (
        <>
            {hasUnpinnedEntityNode ? <CanvasEntityReferenceSync nodes={nodes} setNodes={setNodes} /> : null}
            {dialogs.nodeSearchOpen ? (
                <Suspense fallback={null}>
                    <CanvasNodeSearchModal open nodes={nodes} onClose={() => dialogs.setNodeSearchOpen(false)} onFocus={onSearchFocusNode} />
                </Suspense>
            ) : null}
            {folderBrowserNode ? (
                <Suspense fallback={null}>
                    <CanvasFolderBrowserModal
                        folder={folderBrowserNode}
                        childNodes={folderBrowserChildren}
                        readOnly={readOnly}
                        onClose={() => nodeEditor.setFolderBrowserNodeId(null)}
                        onRenameNode={(nodeId, title) => { if (!readOnly) nodeEditor.handleNodeTitleChange(nodeId, title); }}
                        onOpenNode={(node) => {
                            nodeEditor.setFolderBrowserNodeId(null);
                            if (node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.previewContent)) {
                                dialogs.setPreviewNodeId(node.id);
                                return;
                            }
                            if (!readOnly && node.type === CanvasNodeType.Text) {
                                dialogs.openTextNodeEditor(node);
                                return;
                            }
                            if (!readOnly && node.type === CanvasNodeType.Drawing) {
                                dialogs.openDrawingNode(node);
                                return;
                            }
                            dialogs.setInfoNodeId(node.id);
                        }}
                        onExtractNode={(nodeId) => { if (!readOnly) nodeEditor.removeNodeFromFolder(nodeId); }}
                        onUnpackFolder={(folderId) => { if (!readOnly) nodeEditor.unpackFolder(folderId); }}
                        onDeleteNode={(nodeId) => { if (!readOnly) onDeleteNodes(new Set([nodeId])); }}
                    />
                </Suspense>
            ) : null}
            {dialogs.generationHistoryOpen ? (
                <Suspense fallback={null}>
                    <CanvasGenerationHistoryPicker projectId={projectId} open onClose={() => dialogs.setGenerationHistoryOpen(false)} onSelect={task => void generation.insertGenerationHistoryTask(task)} />
                </Suspense>
            ) : null}
            {dialogs.stylePickerOpen ? (
                <Suspense fallback={null}>
                    <CanvasStylePickerModal
                        open
                        value={renderModel.activeStylePresetId}
                        currentProfile={activeStyleProfile}
                        applying={styles.styleApplying}
                        onClose={() => dialogs.setStylePickerOpen(false)}
                        onSelect={styles.selectCanvasStyle}
                    />
                </Suspense>
            ) : null}
            <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} readOnly={readOnly} onClose={() => dialogs.setInfoNodeId(null)} onMetadataChange={readOnly ? undefined : nodeEditor.handleConfigNodeChange} />
            {characterNode ? (
                <Suspense fallback={null}>
                    <CanvasEntityReferenceDialog
                        node={characterNode}
                        open
                        readOnly={readOnly}
                        canvasId={projectId}
                        canvasNodes={nodes}
                        onClose={() => dialogs.setCharacterReferenceNodeId(null)}
                        onSaved={(saved) => {
                            const existingLive = getLiveEntityCardsSnapshot().filter((item) => item.id !== saved.id);
                            publishLiveEntityCards([saved, ...existingLive]);
                            setNodes((current) => refreshCanvasEntityReferenceNodes(current, [saved]));
                        }}
                    />
                </Suspense>
            ) : null}
            {textNode ? (
                <Suspense fallback={null}>
                    <CanvasTextEditorModal node={textNode} open onClose={() => dialogs.setTextEditorNodeId(null)} onSave={saveText} />
                </Suspense>
            ) : null}
            {drawingNode ? (
                <Suspense
                    fallback={
                        <div className="fixed inset-0 z-[var(--z-toast)] grid place-items-center px-5" style={{ background: theme.canvas.background, color: theme.node.text }}>
                            <WorkspaceState icon="loading" title="正在加载绘图编辑器" description="正在准备绘图画布。" />
                        </div>
                    }
                >
                    <CanvasDrawingEditorModal node={drawingNode} projectId={projectId} open={Boolean(drawingNode)} onClose={() => dialogs.setDrawingNodeId(null)} onSaved={saveDrawing} />
                </Suspense>
            ) : null}
            {dialogs.versionCompareRootId ? (
                <Suspense fallback={null}>
                    <CanvasVersionCompareModal open versions={versionCompareNodes} onClose={() => dialogs.setVersionCompareRootId(null)} onSetPrimary={onSetPrimaryVersion} onFocus={nodeId => { dialogs.setVersionCompareRootId(null); onFocusNode(nodeId); }} />
                </Suspense>
            ) : null}
            <CanvasProjectStatusDialogs
                projectId={projectId}
                readOnly={readOnly}
                theme={theme}
                task={generation.taskDetail}
                taskLogs={generation.taskDetailLogs}
                taskLoading={generation.taskDetailLoading}
                taskError={generation.taskDetailError}
                onCloseTask={() => generation.setTaskDetail(null)}
                onCancelTask={generation.cancelCanvasTask}
                onRetrieveTask={task => void generation.retrieveTaskResult(task)}
                retrievingTaskId={generation.retrievingTaskId}
                previewNode={previewNode}
                previewVideoNodes={nodes}
                onSelectPreviewNode={(nodeId) => dialogs.setPreviewNodeId(nodeId)}
                onClosePreview={() => dialogs.setPreviewNodeId(null)}
                onSelectPrimaryImage={(nodeId, item) => nodeEditor.switchNodePrimaryHistoryImage(nodeId, item)}
                onSetBatchPrimary={readOnly ? undefined : nodeEditor.setBatchPrimary}
                onRemoveHistoryItem={(nodeId, itemId, discoveredItems) => nodeEditor.removeNodeHistoryImage(nodeId, itemId, discoveredItems)}
                onSyncDiscoveredHistory={(nodeId, discoveredItems) => nodeEditor.syncDiscoveredNodeHistory(nodeId, discoveredItems)}
                onApplyImageParameters={(nodeId, patch) => {
                    nodeEditor.handleConfigNodeChange(nodeId, { ...patch, generationResultPlacement: "replace-node" });
                    onOpenNodePromptPanel?.(nodeId);
                }}
                onOpenNodeInfo={(nodeId) => dialogs.setInfoNodeId(nodeId)}
                onQuoteMediaRegion={onQuoteMediaRegion}
                clearConfirmOpen={dialogs.clearConfirmOpen}
                onCancelClear={() => dialogs.setClearConfirmOpen(false)}
                onConfirmClear={onClearCanvas}
            />
            {assets.pickerOpen ? (
                <Suspense fallback={null}>
                    <AssetPickerModal open multiple={assets.multiple} onInsert={assets.onInsertLibrary} onClose={assets.onClosePicker} />
                </Suspense>
            ) : null}
            {assets.projectOpen ? (
                <Suspense fallback={null}>
                    <CanvasProjectAssetModal
                        open
                        detail={assets.detail}
                        canvasId={projectId}
                        canvasNodes={nodes}
                        initialCategory={assets.initialCategory}
                        initialMediaKind={assets.initialMediaKind}
                        initialFolderId={assets.initialFolderId}
                        onClose={assets.onCloseProject}
                        onInsert={assets.onInsertProject}
                        onInsertFolder={assets.onInsertFolder}
                    />
                </Suspense>
            ) : null}
            {dialogs.saveAsEntityCardTarget ? (() => {
                const sourceNode = nodes.find((item) => item.id === dialogs.saveAsEntityCardTarget?.nodeId);
                if (!sourceNode) return null;
                return (
                    <Suspense fallback={null}>
                        <EntityCardModal
                            open
                            mode="create"
                            initialCategory={dialogs.saveAsEntityCardTarget.category}
                            initialDraft={buildEntityCardDraftFromNode(sourceNode, dialogs.saveAsEntityCardTarget.category)}
                            defaultCanvasId={projectId}
                            canvasNodes={nodes}
                            onClose={() => dialogs.setSaveAsEntityCardTarget(null)}
                        />
                    </Suspense>
                );
            })() : null}
        </>
    );
}
