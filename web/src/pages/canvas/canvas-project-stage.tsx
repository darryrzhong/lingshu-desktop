import { App } from "antd";
import { useCallback, useMemo, useState } from "react";

import { CanvasActiveTaskPanel } from "@/components/canvas/canvas-active-task-panel";
import { CanvasFileDropOverlay } from "@/components/canvas/canvas-file-drop-overlay";
import { CanvasFocusModeBar } from "@/components/canvas/canvas-focus-mode-bar";
import { CanvasGroupTemplateSaveModal } from "@/components/canvas/canvas-group-template-save-modal";
import { CanvasLeaferGraphicsLayer } from "@/components/canvas/canvas-leafer-graphics-layer";
import { CanvasLodLayer } from "@/components/canvas/canvas-lod-layer";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { CanvasNodeGraphContext, type CanvasNodeGraphContextValue } from "@/components/canvas/canvas-node-graph-context";
import { CanvasNodeOutlinePanel } from "@/components/canvas/canvas-node-outline-panel";
import {
    CanvasPromptTemplateBridgeProvider,
    type CanvasPromptTemplateBridgeValue,
} from "@/components/canvas/canvas-prompt-template-tray";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import { PromptTemplateDetailModal } from "@/components/prompt-templates/prompt-template-detail-modal";
import {
    SavePromptTemplateModal,
    type SavePromptTemplateInitialValues,
} from "@/components/prompt-templates/save-prompt-template-modal";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { resolveRenderedCanvasConnections } from "@/lib/canvas/canvas-connection-policy";
import {
    downloadGroupTemplateFile,
    extractGroupTemplateSnapshot,
    GROUP_TEMPLATE_FILE_EXT,
    instantiateGroupTemplate,
    type CanvasGroupTemplate,
} from "@/lib/canvas/canvas-group-template";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { collectRunnableNodesPlan, collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
import {
    createPromptTemplateImageNode,
    createPromptTemplateReferenceChain,
    extractTemplateDraftFromCanvasNode,
    normalizeTemplateAspectRatio,
    resolveTemplateInsertPosition,
} from "@/lib/prompt-templates/canvas-template-actions";
import { appQueryClient } from "@/lib/query-client";
import { CANVAS_GROUP_TEMPLATES_QUERY_KEY, saveCanvasGroupTemplate } from "@/services/api/canvas-group-templates";
import {
    deleteCustomPromptTemplate,
    materializePromptTemplateResource,
    PROMPT_TEMPLATES_QUERY_KEY,
    togglePromptTemplateFavorite,
    type PromptTemplateItem,
} from "@/services/api/prompt-templates";
import type { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import type { Asset } from "@/stores/use-asset-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasWorkspaceMode } from "@/types/canvas";
import { CanvasProjectContextMenu } from "./canvas-project-context-menu";
import { CanvasProjectStageOverlays } from "./canvas-project-overlays";
import { CanvasProjectWorldLayers } from "./canvas-project-world-layers";
import { CanvasSyncStatus } from "./canvas-sync-status";
import type { useCanvasVersionHistory } from "./canvas-version-history";
import type { useCanvasActiveTasks } from "./use-canvas-active-tasks";
import type { useCanvasDocumentState } from "./use-canvas-document-state";
import type { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import type { useCanvasHistory } from "./use-canvas-history";
import type { useCanvasPreferences } from "./use-canvas-preferences";
import type { useCanvasProjectActions } from "./use-canvas-project-actions";
import type { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import type { useCanvasProjectMediaAndSelection } from "./use-canvas-project-media-and-selection";
import type { useCanvasUpload } from "./use-canvas-upload";
import type { useCanvasViewportController } from "./use-canvas-viewport-controller";
import type { useCanvasViewportState } from "./use-canvas-viewport-state";

export type CanvasProjectStageProps = {
    projectId: string;
    currentProject?: CanvasProject;
    workspaceMode: CanvasWorkspaceMode;
    shortDramaEnabled: boolean;
    readOnly: boolean;
    assets: Asset[];
    effectiveConfig: AiConfig;
    searchParams: URLSearchParams;
    shortcutRequestNonce: number;
    pageUi: ReturnType<typeof createCanvasPageUiStore>;
    versions: ReturnType<typeof useCanvasVersionHistory>;
    activeTaskQuery: ReturnType<typeof useCanvasActiveTasks>;
    historyState: ReturnType<typeof useCanvasHistory>["historyState"];
    undoCanvas: () => void;
    redoCanvas: () => void;
    openVersions: () => void;
    toggleVersions: () => void;
    nodeGraphContext: CanvasNodeGraphContextValue;
    preferences: ReturnType<typeof useCanvasPreferences>;
    viewportState: ReturnType<typeof useCanvasViewportState>;
    viewportController: ReturnType<typeof useCanvasViewportController>;
    document: ReturnType<typeof useCanvasDocumentState>;
    dialogs: ReturnType<typeof useCanvasProjectDialogs>;
    generation: ReturnType<typeof useCanvasGenerationOrchestration>;
    uploads: ReturnType<typeof useCanvasUpload>;
    mediaSelection: ReturnType<typeof useCanvasProjectMediaAndSelection>;
    actions: ReturnType<typeof useCanvasProjectActions>;
    askSelectedNodes: () => void;
    onAskNodeAssistant?: (node: CanvasNodeData, prompt?: string, options?: { autoSend?: boolean }) => void;
    agentSpotlightEdgeIds?: Set<string>;
    outlineOpen?: boolean;
    onOutlineOpenChange?: (open: boolean) => void;
    onReferenceNodesToAssistant?: (nodeIds: string[]) => void;
};

export function CanvasProjectStage(props: CanvasProjectStageProps) {
    const {
        projectId,
        currentProject,
        workspaceMode,
        shortDramaEnabled,
        readOnly,
        effectiveConfig,
        searchParams,
        shortcutRequestNonce,
        pageUi,
        versions,
        activeTaskQuery,
        historyState,
        undoCanvas,
        redoCanvas,
        openVersions,
        toggleVersions,
        nodeGraphContext,
        preferences,
        viewportState,
        viewportController,
        document,
        dialogs,
        generation,
        uploads,
        mediaSelection,
        actions,
        agentSpotlightEdgeIds,
    } = props;
    const { containerRef, viewport } = viewportState;
    const { message } = App.useApp();
    const [frameRenameRequest, setFrameRenameRequest] = useState<{ nodeId: string; seq: number } | null>(null);
    const [saveTemplateGroupId, setSaveTemplateGroupId] = useState<string | null>(null);
    const [savingTemplate, setSavingTemplate] = useState(false);
    const [assetTrayOpenTabRequest, setAssetTrayOpenTabRequest] = useState<{ tab: "library" | "templates" | "localmount" | "external" | "canvas"; seq: number } | null>(null);
    const [promptTemplateTrayRequest, setPromptTemplateTrayRequest] = useState<{ seq: number } | null>(null);
    const [detailModalState, setDetailModalState] = useState<{
        item: PromptTemplateItem;
        items: readonly PromptTemplateItem[];
        packVersion?: string;
    } | null>(null);
    const [detailBusyAction, setDetailBusyAction] = useState<"create" | "reference" | null>(null);
    const [savePromptTemplateState, setSavePromptTemplateState] = useState<{
        mode: "create" | "edit" | "from-canvas";
        editingItem?: PromptTemplateItem | null;
        initialValues?: SavePromptTemplateInitialValues | null;
    } | null>(null);
    const { fitCanvasContent, focusCanvasNode, followCanvasNodes, getCanvasCenter, handleCanvasDoubleClick, handleViewportChange, handleViewportPreviewChange, screenToCanvas, zoomCanvasIn, zoomCanvasOut } = viewportController;
    const { nodes, nodesRef, setNodes, connections: allConnections, connectionsRef, setConnections } = document;
    const selectedNodeIds = pageUi((state) => state.selectedNodeIds);
    const dialogNodeId = pageUi((state) => state.dialogNodeId);
    const selectedConnectionId = pageUi((state) => state.selectedConnectionId);
    const activeMediaNodeId = pageUi((state) => state.activeMediaNodeId);
    const setActiveMediaNodeId = pageUi((state) => state.setActiveMediaNodeId);
    const contextMenu = pageUi((state) => state.contextMenu);
    const setContextMenu = pageUi((state) => state.setContextMenu);
    const scriptScrollTopById = pageUi((state) => state.scriptScrollTopById);
    const {
        applyCanvasAppearance,
        backgroundMode,
        canvasAppearance,
        canvasTool,
        changeWheelBehavior,
        exitFocusMode,
        focusDockRevealed,
        focusMode,
        saveCanvasAppearanceDefault,
        setBackgroundMode,
        setCanvasTool,
        setFocusDockRevealed,
        setShowImageInfo,
        showConnections,
        showImageInfo,
        theme,
        wheelBehavior,
    } = preferences;
    const {
        openTextNodeEditor,
        openDrawingNode,
        setClearConfirmOpen,
        setGenerationHistoryOpen,
        setInfoNodeId,
        setPreviewNodeId,
        setStylePickerOpen,
    } = dialogs;
    const {
        reloadCanvasNodeResource,
        replaceCanvasNodeMedia,
        timelineAssetInsert,
        mediaTools,
        cancelImageCrop,
        cancelAnnotation,
        cancelMaskEdit,
        cancelVideoCrop,
        nodeOperations,
        connectionController,
        batchSourceNodeIds,
        selectionController,
        toolbarHover,
        nodeEditor,
        linkedFolderPreviewNodesById,
        lodPinnedNodeIds,
        renderModel,
        renderedConnections,
        isCanvasNodeMoving,
        canvasNodeActions,
    } = mediaSelection;
    const {
        alignmentGuides,
        deselectCanvas,
        dragPreview,
        frameDropTargetId,
        handleCanvasMouseDown,
        handleNodeMouseDown,
        selectionBoundsElementRef,
        selectionBox,
    } = selectionController;
    const {
        activeNodeId,
        batchChildCountById,
        batchMotionById,
        contextMenuNode,
        frameChildrenById,
        lodActive,
        lodNodes,
        maskEditNode,
        mentionReferencesByNodeId,
        nodeById,
        reduceMediaEffects,
        relatedHighlight,
        resourceReferenceByNodeId,
        selectedNodeBounds,
        visibleNodes,
    } = renderModel;
    const {
        batchConnectionPreview,
        connectionApproach,
        connectionTargetAnchorRatio,
        connectionTargetNodeId,
        connectingParams,
        handleConnectStart,
        mouseWorld,
        startBatchConnection,
    } = connectionController;
    const {
        collapsingBatchIds,
        handleConfigNodeChange,
        handleFrameToggle,
        handleNodeContentChange,
        handleNodeResize,
        handleResetNodeSize,
        handleNodeTitleChange,
        openingBatchIds,
        saveNodeAsset,
        setBatchPrimary,
        toggleBatchExpanded,
        unpackFolder,
    } = nodeEditor;
    const {
        copyNodesToClipboard,
        copySelectedNodes,
        createFolder,
        createNode,
        deleteConnection,
        deleteNodes,
        duplicateNode,
        hasCopiedNodes,
        packSelectedIntoFolder,
        spreadSelectedNodes,
    } = nodeOperations;
    const {
        annotationNodeId,
        cropImageNode,
        cropNodeId,
        cropVideoNode,
        emotionNodeId,
        extractAudioFromVideo,
        inlineTrimRunning,
        maskEditImageNode,
        maskEditNodeId,
        saveAnnotatedImageNode,
        segmentRunningMode,
        splitVideoShotsFromNode,
        videoCropNodeId,
    } = mediaTools;
    const {
        contextMenuHandlers,
        emptyCanvasState,
        handleCancelNodeTask,
        handleLodNodeContextMenu,
        handleLodNodeDoubleClick,
        handleLodNodePointerDown,
        mediaShareActions,
        openCanvasNodeVersions,
        pasteAtPosition,
        renderCanvasNodeContent,
        retryCanvasNode,
        viewCanvasNodeImage,
    } = actions;

    const effectiveRelatedConnectionIds = useMemo(() => {
        if (!agentSpotlightEdgeIds || agentSpotlightEdgeIds.size === 0) return relatedHighlight.connectionIds;
        if (relatedHighlight.connectionIds.size === 0) return agentSpotlightEdgeIds;
        const merged = new Set(relatedHighlight.connectionIds);
        for (const id of agentSpotlightEdgeIds) merged.add(id);
        return merged;
    }, [agentSpotlightEdgeIds, relatedHighlight.connectionIds]);

    const effectiveRenderedConnections = useMemo(() => {
        if (showConnections || !agentSpotlightEdgeIds || agentSpotlightEdgeIds.size === 0) {
            return renderedConnections;
        }
        return resolveRenderedCanvasConnections(
            renderModel.displayConnections,
            false,
            selectedNodeIds,
            selectedConnectionId,
            agentSpotlightEdgeIds,
        );
    }, [agentSpotlightEdgeIds, renderModel.displayConnections, renderedConnections, selectedConnectionId, selectedNodeIds, showConnections]);

    const openGroupTemplatesTray = useCallback(() => {
        setAssetTrayOpenTabRequest((current) => ({ tab: "templates", seq: (current?.seq ?? 0) + 1 }));
    }, []);

    const openPromptTemplatesTray = useCallback(() => {
        setPromptTemplateTrayRequest((current) => ({ seq: (current?.seq ?? 0) + 1 }));
    }, []);

    const handleInsertPromptTemplate = useCallback(
        (item: PromptTemplateItem) => {
            if (readOnly) return;
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const ratio = normalizeTemplateAspectRatio(item.aspectRatio);
            const genSize = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) ?? spec : spec;
            const position = resolveTemplateInsertPosition(nodesRef.current, getCanvasCenter(), genSize);
            const created = createPromptTemplateImageNode({
                title: item.title,
                prompt: item.prompt,
                aspectRatio: item.aspectRatio,
                position,
                config: effectiveConfig,
            });
            const nextNodes = [...nodesRef.current, created];
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            const ui = pageUi.getState();
            ui.setSelectedNodeIds(new Set([created.id]));
            ui.setSelectedConnectionId(null);
            ui.setDialogNodeId(created.id);
            setDetailModalState(null);
            window.requestAnimationFrame(() => {
                focusCanvasNode(created.id, { openPromptPanel: true, openToolbar: false });
            });
            message.success(`已插入模板「${item.title}」生图节点`);
        },
        [effectiveConfig, focusCanvasNode, getCanvasCenter, message, nodesRef, pageUi, readOnly, setNodes],
    );

    const handleUsePromptTemplateAsReference = useCallback(
        async (item: PromptTemplateItem) => {
            if (readOnly) return;
            setDetailBusyAction("reference");
            const hide = message.loading({ content: `正在导入参考原图「${item.title}」…`, duration: 0 });
            try {
                const resource = await materializePromptTemplateResource(item.id);
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const ratio = normalizeTemplateAspectRatio(item.aspectRatio);
                const genSize = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) ?? spec : spec;
                const pairFootprint = {
                    width: spec.width + 120 + genSize.width,
                    height: Math.max(spec.height, genSize.height),
                };
                const position = resolveTemplateInsertPosition(nodesRef.current, getCanvasCenter(), pairFootprint);
                const pair = createPromptTemplateReferenceChain({
                    title: item.title,
                    prompt: item.prompt,
                    aspectRatio: item.aspectRatio,
                    position,
                    config: effectiveConfig,
                    resource,
                });
                const referenceNode: CanvasNodeData = {
                    ...pair.referenceNode,
                    metadata: { ...pair.referenceNode.metadata, skipAutoAssetLibrary: true },
                };
                const nextNodes = [...nodesRef.current, referenceNode, pair.generationNode];
                const nextConnections = [...connectionsRef.current, pair.connection];
                nodesRef.current = nextNodes;
                connectionsRef.current = nextConnections;
                setNodes(nextNodes);
                setConnections(nextConnections);
                const ui = pageUi.getState();
                ui.setSelectedNodeIds(new Set([pair.generationNode.id]));
                ui.setSelectedConnectionId(null);
                ui.setDialogNodeId(pair.generationNode.id);
                setDetailModalState(null);
                window.requestAnimationFrame(() => {
                    followCanvasNodes([referenceNode.id, pair.generationNode.id], {
                        force: true,
                        padding: 96,
                        maxScale: 1,
                    });
                });
                message.success(`已导入模板「${item.title}」为参考图生图链路`);
            } catch (error) {
                message.error(error instanceof Error ? `导入参考图失败：${error.message}` : "导入参考图失败");
            } finally {
                hide();
                setDetailBusyAction(null);
            }
        },
        [connectionsRef, effectiveConfig, followCanvasNodes, getCanvasCenter, message, nodesRef, pageUi, readOnly, setConnections, setNodes],
    );

    const handleOpenPromptTemplateDetail = useCallback(
        (item: PromptTemplateItem, items: readonly PromptTemplateItem[], packVersion?: string) => {
            setDetailModalState({ item, items, packVersion });
        },
        [],
    );

    const handleSaveNodeAsTemplate = useCallback(
        (node: CanvasNodeData) => {
            if (readOnly) return;
            const draft = extractTemplateDraftFromCanvasNode(node, nodesRef.current, connectionsRef.current);
            setSavePromptTemplateState({
                mode: "from-canvas",
                initialValues: draft,
            });
        },
        [connectionsRef, nodesRef, readOnly],
    );

    const handleToggleDetailFavorite = useCallback(
        async (item: PromptTemplateItem) => {
            const nextFavorited = !item.favorited;
            try {
                await togglePromptTemplateFavorite(item.id, nextFavorited);
                setDetailModalState((current) => {
                    if (!current) return null;
                    const updateItem = (entry: PromptTemplateItem) =>
                        entry.id === item.id ? { ...entry, favorited: nextFavorited } : entry;
                    return {
                        ...current,
                        item: updateItem(current.item),
                        items: current.items.map(updateItem),
                    };
                });
                await appQueryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
            } catch (error) {
                message.error(error instanceof Error ? error.message : "收藏操作失败");
            }
        },
        [message],
    );

    const handleDeleteDetailCustom = useCallback(
        async (item: PromptTemplateItem) => {
            try {
                await deleteCustomPromptTemplate(item.id);
                setDetailModalState(null);
                await appQueryClient.invalidateQueries({ queryKey: PROMPT_TEMPLATES_QUERY_KEY });
                message.success("已删除自定义模板");
            } catch (error) {
                message.error(error instanceof Error ? error.message : "删除自定义模板失败");
            }
        },
        [message],
    );

    const promptTemplateBridgeValue = useMemo<CanvasPromptTemplateBridgeValue>(
        () => ({
            readOnly,
            openTrayRequest: promptTemplateTrayRequest,
            onInsertPromptTemplate: handleInsertPromptTemplate,
            onUsePromptTemplateAsReference: handleUsePromptTemplateAsReference,
            onOpenPromptTemplateDetail: handleOpenPromptTemplateDetail,
            onSaveNodeAsTemplate: handleSaveNodeAsTemplate,
        }),
        [
            handleInsertPromptTemplate,
            handleOpenPromptTemplateDetail,
            handleSaveNodeAsTemplate,
            handleUsePromptTemplateAsReference,
            promptTemplateTrayRequest,
            readOnly,
        ],
    );

    const handleInsertGroupTemplate = useCallback((template: CanvasGroupTemplate) => {
        if (readOnly) return;
        const wasEmpty = nodesRef.current.length === 0;
        const center = getCanvasCenter();
        const instantiated = instantiateGroupTemplate(template, center);
        const nextNodes = [...nodesRef.current, ...instantiated.nodes];
        setNodes(nextNodes);
        if (instantiated.connections.length > 0) {
            setConnections([...connectionsRef.current, ...instantiated.connections]);
        }
        pageUi.getState().setSelectedNodeIds(new Set([instantiated.groupId]));
        if (wasEmpty) {
            window.requestAnimationFrame(() => fitCanvasContent());
        }
        message.success(`已插入分组「${template.title}」，选中后可直接点「运行」`);
    }, [connectionsRef, fitCanvasContent, getCanvasCenter, message, nodesRef, pageUi, readOnly, setConnections, setNodes]);

    const handleExportFrameTemplate = useCallback((groupId: string) => {
        const snapshot = extractGroupTemplateSnapshot(groupId, nodesRef.current, connectionsRef.current, {
            clearGeneratedResults: true,
        });
        if (!snapshot) {
            message.warning("当前分组内没有节点，无法导出");
            return;
        }
        downloadGroupTemplateFile(snapshot);
        message.success(`已导出「${snapshot.title}${GROUP_TEMPLATE_FILE_EXT}」`);
    }, [connectionsRef, message, nodesRef]);

    const saveTemplatePreview = useMemo(() => {
        if (!saveTemplateGroupId) return null;
        return extractGroupTemplateSnapshot(saveTemplateGroupId, nodes, allConnections, {
            clearGeneratedResults: true,
        });
    }, [allConnections, nodes, saveTemplateGroupId]);

    const handleConfirmSaveGroupTemplate = useCallback(async (payload: {
        title: string;
        description: string;
        tags: string[];
        clearGeneratedResults: boolean;
    }) => {
        if (!saveTemplateGroupId) return;
        const snapshot = extractGroupTemplateSnapshot(saveTemplateGroupId, nodesRef.current, connectionsRef.current, payload);
        if (!snapshot) {
            message.warning("当前分组内没有节点，无法保存为模板");
            setSaveTemplateGroupId(null);
            return;
        }
        setSavingTemplate(true);
        try {
            await saveCanvasGroupTemplate(snapshot);
            await appQueryClient.invalidateQueries({ queryKey: CANVAS_GROUP_TEMPLATES_QUERY_KEY });
            setSaveTemplateGroupId(null);
            message.success(`已保存分组模板「${snapshot.title}」，可在左下角「资产管理 → 模板」跨项目复用`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存分组模板失败");
        } finally {
            setSavingTemplate(false);
        }
    }, [connectionsRef, message, nodesRef, saveTemplateGroupId]);

    return (
        <>
            <div className="relative flex min-h-0 min-w-0 flex-1">
                {!focusMode && !versions.preview && props.onOutlineOpenChange ? (
                    <CanvasNodeOutlinePanel
                        nodes={nodes}
                        selectedNodeIds={selectedNodeIds}
                        open={Boolean(props.outlineOpen)}
                        onOpenChange={props.onOutlineOpenChange}
                        canReference={!readOnly && Boolean(props.onReferenceNodesToAssistant)}
                        onReferenceNode={props.onReferenceNodesToAssistant}
                        onLocateNode={(nodeId, options) => {
                            if (options?.multi) {
                                const next = new Set(selectedNodeIds);
                                if (next.has(nodeId)) next.delete(nodeId);
                                else next.add(nodeId);
                                pageUi.getState().setSelectedNodeIds(next);
                                return;
                            }
                            mediaSelection.locateCanvasNode(nodeId, { openPromptPanel: false, openToolbar: false });
                        }}
                    />
                ) : null}
                <div className="relative min-w-0 flex-1 overflow-hidden">
                    <InfiniteCanvas
                        interactive={!versions.preview && !readOnly}
                        containerRef={containerRef}
                        viewport={viewport}
                        appearance={canvasAppearance}
                        backgroundMode={backgroundMode}
                        wheelBehavior={wheelBehavior}
                        lodDomHidden={lodActive && !isCanvasNodeMoving}
                        graphicsLayer={
                            <>
                                <CanvasLodLayer
                                    containerRef={containerRef}
                                    active={lodActive}
                                    interactive={!versions.preview && !readOnly}
                                    viewport={viewport}
                                    nodes={lodNodes}
                                    nodeStackOrder={document.nodeStackOrder}
                                    selectedNodeIds={selectedNodeIds}
                                    pinnedNodeIds={lodPinnedNodeIds}
                                    theme={theme}
                                    onNodePointerDown={handleLodNodePointerDown}
                                    onNodeContextMenu={handleLodNodeContextMenu}
                                    onNodeDoubleClick={handleLodNodeDoubleClick}
                                    onHoverNodeChange={pageUi.getState().setLodHoverNodeId}
                                />
                                <CanvasLeaferGraphicsLayer
                                    containerRef={containerRef}
                                    viewport={viewport}
                                    theme={theme}
                                    scriptScrollTopById={scriptScrollTopById}
                                    connectingParams={connectingParams}
                                    batchConnectionPreview={batchConnectionPreview}
                                    mouseWorld={mouseWorld}
                                    connectionTargetNodeId={connectionTargetNodeId}
                                    connectionTargetAnchorRatio={connectionTargetAnchorRatio}
                                    nodeById={nodeById}
                                    selectionBox={selectionBox}
                                    selectedNodeBounds={selectedNodeBounds}
                                    alignmentGuides={alignmentGuides}
                                />
                            </>
                        }
                        onViewportChange={handleViewportChange}
                        onViewportPreviewChange={handleViewportPreviewChange}
                        onCanvasMouseDown={handleCanvasMouseDown}
                        boxSelectEnabled={canvasTool === "box-select"}
                        onCanvasDoubleClick={handleCanvasDoubleClick}
                        onCanvasDeselect={deselectCanvas}
                        onContextMenu={contextMenuHandlers.handleCanvasContextMenu}
                        onDrop={uploads.handleDrop}
                        onFileDragEnter={uploads.handleFileDragEnter}
                        onFileDragLeave={uploads.handleFileDragLeave}
                        onFileDragOver={uploads.handleFileDragOver}
                    >
                        <CanvasNodeActionContext.Provider value={canvasNodeActions}>
                            <CanvasNodeGraphContext.Provider value={nodeGraphContext}>
                                <CanvasProjectWorldLayers
                                    containerRef={containerRef}
                                    connectionApproach={connectionApproach}
                                    projectId={projectId}
                                    readOnly={readOnly}
                                    viewportScale={viewport.k}
                                    displayConnections={effectiveRenderedConnections}
                                    spotlightConnections={!showConnections}
                                    selectedConnectionId={selectedConnectionId}
                                    relatedConnectionIds={effectiveRelatedConnectionIds}
                                    agentSpotlightEdgeIds={agentSpotlightEdgeIds}
                                    allConnections={allConnections}
                                    lodActive={lodActive}
                                    effectiveConfig={effectiveConfig}
                                    suppressedPromptNodeId={dialogNodeId}
                                    scriptScrollTopById={scriptScrollTopById}
                                    connectingParams={connectingParams}
                                    mouseWorld={mouseWorld}
                                    connectionTargetNodeId={connectionTargetNodeId}
                                    nodeById={nodeById}
                                    visibleNodes={visibleNodes}
                                    nodeStackOrder={document.nodeStackOrder}
                                    frameChildrenById={frameChildrenById}
                                    linkedFolderPreviewNodesById={linkedFolderPreviewNodesById}
                                    dragPreview={dragPreview}
                                    selectedNodeIds={selectedNodeIds}
                                    lodPinnedNodeIds={lodPinnedNodeIds}
                                    activeMediaNodeId={activeMediaNodeId}
                                    onActiveMediaNodeChange={setActiveMediaNodeId}
                                    frameDropTargetId={frameDropTargetId}
                                    relatedNodeIds={relatedHighlight.nodeIds}
                                    activeNodeId={activeNodeId}
                                    selectionBox={selectionBox}
                                    batchChildCountById={batchChildCountById}
                                    collapsingBatchIds={collapsingBatchIds}
                                    openingBatchIds={openingBatchIds}
                                    batchMotionById={batchMotionById}
                                    showImageInfo={showImageInfo}
                                    reduceMediaEffects={reduceMediaEffects}
                                    resourceReferenceByNodeId={resourceReferenceByNodeId}
                                    mentionReferencesByNodeId={mentionReferencesByNodeId}
                                    mediaEffectsDisabledNodeId={emotionNodeId}
                                    selectedNodeBounds={selectedNodeBounds}
                                    batchSourceNodeIds={batchSourceNodeIds}
                                    batchConnectionPreview={batchConnectionPreview}
                                    selectionBoundsElementRef={selectionBoundsElementRef}
                                    renderCanvasNodeContent={renderCanvasNodeContent}
                                    onConnectionSelect={contextMenuHandlers.handleConnectionSelect}
                                    onConnectionContextMenu={contextMenuHandlers.handleConnectionContextMenu}
                                    onNodeMouseDown={handleNodeMouseDown}
                                    onNodeHoverStart={toolbarHover.handleCanvasNodeHoverStart}
                                    onNodeHoverEnd={toolbarHover.handleCanvasNodeHoverEnd}
                                    onConnectStart={handleConnectStart}
                                    onNodeResize={handleNodeResize}
                                    onToggleFrame={handleFrameToggle}
                                    onUnpackFolder={unpackFolder}
                                    onRunRegion={readOnly ? undefined : (regionId) => void generation.runRegionNodes(regionId)}
                                    runningRegionId={generation.runningRegionId}
                                    frameRenameRequest={frameRenameRequest}
                                    onNodeTitleChange={handleNodeTitleChange}
                                    onNodeContextMenu={contextMenuHandlers.handleNodeContextMenu}
                                    onNodeContentChange={handleNodeContentChange}
                                    onToggleBatch={toggleBatchExpanded}
                                    onSetBatchPrimary={setBatchPrimary}
                                    onRetry={retryCanvasNode}
                                    onReloadResource={reloadCanvasNodeResource}
                                    onOpenTaskDetails={generation.openNodeTaskDetails}
                                    onCancelTask={handleCancelNodeTask}
                                    onOpenVersions={openCanvasNodeVersions}
                                    onViewImage={viewCanvasNodeImage}
                                    onReplaceMedia={replaceCanvasNodeMedia}
                                    onOpenTextEditor={openTextNodeEditor}
                                    onOpenDrawing={openDrawingNode}
                                    onStartBatchConnection={startBatchConnection}
                                    imageCropNodeId={cropNodeId}
                                    onCancelImageCrop={cancelImageCrop}
                                    onConfirmImageCrop={cropImageNode}
                                    annotationNodeId={annotationNodeId}
                                    onCancelAnnotation={cancelAnnotation}
                                    onConfirmAnnotation={async (node, dataUrl) => { await saveAnnotatedImageNode(node, dataUrl); }}
                                    maskEditNodeId={maskEditNodeId}
                                    maskEditConfig={
                                        maskEditNode
                                            ? {
                                                  ...effectiveConfig,
                                                  model: maskEditNode.metadata?.model || effectiveConfig.imageModel || effectiveConfig.model,
                                                  imageModel: maskEditNode.metadata?.model || effectiveConfig.imageModel,
                                                  size: maskEditNode.metadata?.size || effectiveConfig.size,
                                                  quality: maskEditNode.metadata?.quality || effectiveConfig.quality,
                                                  outputFormat: maskEditNode.metadata?.outputFormat || effectiveConfig.outputFormat,
                                                  lingshuApiMode: "images",
                                                  lingshuAspectRatio: maskEditNode.metadata?.lingshuAspectRatio || effectiveConfig.lingshuAspectRatio,
                                                  lingshuResolution: maskEditNode.metadata?.lingshuResolution || effectiveConfig.lingshuResolution,
                                                  lingshuPromptMode: maskEditNode.metadata?.lingshuPromptMode || effectiveConfig.lingshuPromptMode,
                                                  lingshuComplexity: maskEditNode.metadata?.lingshuComplexity || effectiveConfig.lingshuComplexity,
                                                  count: "1",
                                              }
                                            : { ...effectiveConfig, lingshuApiMode: "images", count: "1" }
                                    }
                                    onCancelMaskEdit={cancelMaskEdit}
                                    onConfirmMaskEdit={maskEditImageNode}
                                    videoCropNodeId={videoCropNodeId}
                                    onCancelVideoCrop={cancelVideoCrop}
                                    onConfirmVideoCrop={cropVideoNode}
                                />
                            </CanvasNodeGraphContext.Provider>
                        </CanvasNodeActionContext.Provider>
                    </InfiniteCanvas>

                    <CanvasActiveTaskPanel
                        tasks={activeTaskQuery.tasks}
                        refreshFailed={activeTaskQuery.refreshFailed}
                        refreshing={activeTaskQuery.refreshing}
                        onRefresh={() => void activeTaskQuery.refetch()}
                        nodes={nodes}
                        onLocateNode={(nodeId) => mediaSelection.locateCanvasNode(nodeId, { openPromptPanel: false, openToolbar: false })}
                        onCancelTask={readOnly ? undefined : generation.cancelCanvasTask}
                        topInset={focusMode ? "var(--space-3)" : "var(--canvas-topbar-offset)"}
                    />

                    {focusMode ? (
                        <CanvasFocusModeBar
                            syncStatus={<CanvasSyncStatus projectId={projectId} onOpenVersions={openVersions} />}
                            versionsOpen={versions.open}
                            onToggleVersions={toggleVersions}
                            dockRevealed={focusDockRevealed}
                            zoomPercent={viewport.k}
                            onToggleDock={() => setFocusDockRevealed((value) => !value)}
                            onExit={exitFocusMode}
                            onZoomIn={zoomCanvasIn}
                            onZoomOut={zoomCanvasOut}
                            onFit={fitCanvasContent}
                        />
                    ) : null}

                    <CanvasFileDropOverlay active={uploads.fileDropActive} theme={theme} />

                    {!readOnly ? emptyCanvasState : null}
                </div>
            </div>

            <CanvasPromptTemplateBridgeProvider value={promptTemplateBridgeValue}>
                <CanvasProjectStageOverlays
                    primaryToolbar={!readOnly && (!focusMode || focusDockRevealed) ? (
                        <CanvasToolbar
                            selectedCount={selectedNodeIds.size}
                            workspaceMode={workspaceMode}
                            canvasTool={canvasTool}
                            onToolChange={setCanvasTool}
                            isProjectLinked={Boolean(shortDramaEnabled && currentProject?.projectId)}
                            canUndo={historyState.canUndo}
                            canRedo={historyState.canRedo}
                            appearance={canvasAppearance}
                            backgroundMode={backgroundMode}
                            showImageInfo={showImageInfo}
                            onAddImage={() => createNode(CanvasNodeType.Image)}
                            onAddVideo={() => createNode(CanvasNodeType.Video)}
                            onAddAudio={() => createNode(CanvasNodeType.Audio)}
                            onAddText={() => createNode(CanvasNodeType.Text)}
                            onChooseStyle={() => setStylePickerOpen(true)}
                            onAddScript={() => createNode(CanvasNodeType.Script)}
                            onAddFolder={createFolder}
                            onAddDrawing={() => createNode(CanvasNodeType.Drawing)}
                            onAddExtensionNode={(type) => createNode(type)}
                            onAddWorkflow={() => createNode(CanvasNodeType.Config)}
                            onOpenDirector={() => undefined}
                            onUndo={undoCanvas}
                            onRedo={redoCanvas}
                            onUpload={() => uploads.handleUploadRequest()}
                            onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                            onClear={() => setClearConfirmOpen(true)}
                            onDeselect={deselectCanvas}
                            onAppearanceChange={applyCanvasAppearance}
                            onSaveAppearanceDefault={saveCanvasAppearanceDefault}
                            onBackgroundModeChange={setBackgroundMode}
                            wheelBehavior={wheelBehavior}
                            onWheelBehaviorChange={changeWheelBehavior}
                            onShowImageInfoChange={setShowImageInfo}
                            onOpenMyAssets={() => timelineAssetInsert.openCanvasAssetLibrary()}
                            onOpenPromptTemplates={openPromptTemplatesTray}
                            onOpenProjectCharacters={() => timelineAssetInsert.openProjectAssets("all", undefined, "canvas", "all", "entity")}
                            onOpenGenerationHistory={() => setGenerationHistoryOpen(true)}
                            shortcutRequestNonce={shortcutRequestNonce}
                        />
                    ) : null}
                    currentProject={currentProject}
                    workspaceMode={workspaceMode}
                    readOnly={readOnly}
                    assets={props.assets}
                    effectiveConfig={effectiveConfig}
                    searchParams={searchParams}
                    pageUi={pageUi}
                    preferences={preferences}
                    viewportState={viewportState}
                    viewportController={viewportController}
                    document={document}
                    dialogs={dialogs}
                    generation={generation}
                    uploads={uploads}
                    mediaSelection={mediaSelection}
                    actions={actions}
                    askSelectedNodes={props.askSelectedNodes}
                    onAskNodeAssistant={props.onAskNodeAssistant}
                    outlineOpen={props.outlineOpen}
                    onOutlineOpenChange={props.onOutlineOpenChange}
                    onInsertGroupTemplate={handleInsertGroupTemplate}
                    assetTrayOpenTabRequest={assetTrayOpenTabRequest}
                />
            </CanvasPromptTemplateBridgeProvider>

            <CanvasProjectContextMenu
                menu={contextMenu}
                node={contextMenuNode}
                workspaceMode={workspaceMode}
                isProjectLinked={Boolean(currentProject?.projectId)}
                canUndo={historyState.canUndo}
                canRedo={historyState.canRedo}
                canPaste={hasCopiedNodes || Boolean(navigator.clipboard)}
                selectedCount={selectedNodeIds.size}
                nodes={nodes}
                selectedNodeIds={selectedNodeIds}
                screenToCanvas={screenToCanvas}
                onClose={() => setContextMenu(null)}
                onAddNode={(type, position) => createNode(type, position)}
                onAddFolder={createFolder}
                onChooseStyle={() => setStylePickerOpen(true)}
                onOpenDirector={() => undefined}
                onUpload={(nodeId, position) => uploads.handleUploadRequest(nodeId, position)}
                onOpenAssets={timelineAssetInsert.openCanvasAssetLibrary}
                onOpenGroupTemplates={readOnly ? undefined : openGroupTemplatesTray}
                onOpenProjectCharacters={(position) => timelineAssetInsert.openProjectAssets("all", position, "canvas", "all", "entity")}
                onOpenGenerationHistory={() => setGenerationHistoryOpen(true)}
                onUndo={undoCanvas}
                onRedo={redoCanvas}
                onPaste={pasteAtPosition}
                onCopyNode={(nodeId) => copyNodesToClipboard(new Set([nodeId]))}
                onCreateGenerationCopy={(nodeId) => duplicateNode(nodeId, "copy")}
                onDuplicate={duplicateNode}
                onResetNodeSize={readOnly ? undefined : handleResetNodeSize}
                onDeleteNode={(nodeId) => deleteNodes(new Set([nodeId]))}
                onDeleteConnection={deleteConnection}
                onSaveAsset={(node) => void saveNodeAsset(node)}
                onViewMedia={(node) => setPreviewNodeId(node.id)}
                onInfoNode={readOnly ? undefined : (node) => setInfoNodeId(node.id)}
                onEditText={openTextNodeEditor}
                onOpenDrawing={openDrawingNode}
                onGenerateImage={generation.generateImageFromTextNode}
                onCopyContent={(node) => void mediaShareActions.copyNodeContentToClipboard(node)}
                onCopyMediaUrl={(node) => void mediaShareActions.copyNodeMediaUrlToClipboard(node)}
                onUploadToArkPrivateAsset={mediaShareActions.confirmUploadNodeImageToArkPrivateAsset}
                onSetAssetCategory={readOnly ? undefined : (nodeId, assetCategory) => handleConfigNodeChange(nodeId, { assetCategory })}
                onToggleFrame={(node) => handleFrameToggle(node.id)}
                onRenameFrame={readOnly ? undefined : (nodeId) => setFrameRenameRequest((current) => ({ nodeId, seq: (current?.seq ?? 0) + 1 }))}
                onRunFrame={readOnly ? undefined : (nodeId) => void generation.runRegionNodes(nodeId)}
                onSaveFrameAsTemplate={readOnly ? undefined : (nodeId) => setSaveTemplateGroupId(nodeId)}
                onExportFrameTemplate={handleExportFrameTemplate}
                frameRunnableCount={contextMenuNode && !readOnly ? collectRunnableRegionPlan(contextMenuNode.id, nodes, document.connections).totalCount : 0}
                onUnpackFolder={unpackFolder}
                onSpreadSelection={spreadSelectedNodes}
                onPackSelectionToFolder={packSelectedIntoFolder}
                runnableSelectionCount={readOnly || selectedNodeIds.size < 2 ? 0 : collectRunnableNodesPlan(selectedNodeIds, nodes, document.connections).totalCount}
                onRunSelection={readOnly ? undefined : () => void generation.runSelectedNodes(selectedNodeIds)}
                onCopySelection={copySelectedNodes}
                onDeleteSelection={() => deleteNodes(selectedNodeIds)}
                onBindStoryboardRows={readOnly ? undefined : generation.updateScriptRows}
                extractingAudio={segmentRunningMode === "audio"}
                extractingAudioNode={Boolean(mediaTools.extractingAudioNodeId)}
                splittingVideoShots={segmentRunningMode === "split_shots"}
                trimmingVideo={inlineTrimRunning}
                onExtractAudioFromVideo={(node) => void extractAudioFromVideo(node)}
                onExtractAudioNodeFromVideo={readOnly ? undefined : (node) => void mediaTools.extractPureAudioNodeFromVideo(node)}
                onSplitVideoShots={readOnly ? undefined : (node) => void splitVideoShotsFromNode(node)}
                onStemSeparation={readOnly ? undefined : mediaTools.openAudioStemSeparation}
                onVideoDubbing={readOnly ? undefined : mediaTools.openVideoDubbing}
                onVideoTranslation={readOnly ? undefined : mediaTools.openVideoTranslation}
                onSendToTimeline={undefined}
                onSaveAsEntityCard={readOnly ? undefined : (node, category) => dialogs.setSaveAsEntityCardTarget({ nodeId: node.id, category })}
            />

            <CanvasGroupTemplateSaveModal
                open={Boolean(saveTemplateGroupId)}
                defaultTitle={saveTemplatePreview?.title || "未命名分组模板"}
                nodeCount={saveTemplatePreview?.nodeCount || 0}
                connectionCount={saveTemplatePreview?.connectionCount || 0}
                runnableCount={saveTemplatePreview?.runnableCount || 0}
                saving={savingTemplate}
                onCancel={() => setSaveTemplateGroupId(null)}
                onConfirm={(payload) => void handleConfirmSaveGroupTemplate(payload)}
            />

            <PromptTemplateDetailModal
                open={Boolean(detailModalState)}
                mode="in-canvas"
                item={detailModalState?.item ?? null}
                items={detailModalState?.items ?? []}
                packVersion={detailModalState?.packVersion}
                busyAction={detailBusyAction}
                onSelectItem={(nextItem) =>
                    setDetailModalState((current) => (current ? { ...current, item: nextItem } : null))
                }
                onClose={() => setDetailModalState(null)}
                onInsertToCanvas={readOnly ? undefined : handleInsertPromptTemplate}
                onUseAsReferenceInCanvas={readOnly ? undefined : (item) => void handleUsePromptTemplateAsReference(item)}
                onToggleFavorite={(item) => void handleToggleDetailFavorite(item)}
                onEditCustom={
                    readOnly
                        ? undefined
                        : (item) => {
                              setSavePromptTemplateState({ mode: "edit", editingItem: item });
                          }
                }
                onDeleteCustom={readOnly ? undefined : (item) => void handleDeleteDetailCustom(item)}
            />

            <SavePromptTemplateModal
                open={Boolean(savePromptTemplateState)}
                mode={savePromptTemplateState?.mode ?? "from-canvas"}
                editingItem={savePromptTemplateState?.editingItem ?? null}
                initialValues={savePromptTemplateState?.initialValues ?? null}
                onClose={() => setSavePromptTemplateState(null)}
                onSaved={(saved) => {
                    setDetailModalState((current) => {
                        if (!current || current.item.id !== saved.id) return current;
                        return {
                            ...current,
                            item: saved,
                            items: current.items.map((entry) => (entry.id === saved.id ? saved : entry)),
                        };
                    });
                }}
            />
        </>
    );
}
