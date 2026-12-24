package operations

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
	"gorm.io/gorm"
)

type MediaDeriver interface {
	SplitImageGrid(ctx context.Context, userID, resourceID string, opts mediatools.ImageGridSplitOptions, idempotencyKey string) (*localasset.SplitImageGridResult, error)
}

func newDerivedNodeID(prefix string) string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "node-" + prefix + "-" + hex.EncodeToString(b[:])
}

func resolveOwnedMediaNodeAtRevision(ctx *Context, canvasID, nodeID string, expectedRevision int64, expectedType, notFoundMsg, mismatchMsg string) (map[string]any, map[string]any, string, error) {
	docRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return nil, nil, "", mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(docRaw, &doc); err != nil {
		return nil, nil, "", AsError(err)
	}
	if rev := canvasRevision(doc); rev != expectedRevision {
		return nil, nil, "", Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": rev})
	}
	sourceNode := findDocNode(doc, nodeID)
	if sourceNode == nil {
		return nil, nil, "", NotFound("node_not_found", notFoundMsg)
	}
	if sourceNode["type"] != expectedType {
		return nil, nil, "", InvalidArg("node_kind_mismatch", mismatchMsg)
	}
	ids := map[string]bool{}
	collectMediaResourceIDs(sourceNode, ids)
	resourceID := ""
	for cand := range ids {
		resourceID = cand
		break
	}
	if resourceID == "" {
		return nil, nil, "", InvalidArg("invalid_media_reference", "找不到有效的本地媒体资源")
	}
	return doc, sourceNode, resourceID, nil
}

func IsWebMode() bool { return false }

func IsOpDisabledInWebMode(_ string) bool { return false }

type CanvasDrawingReader interface {
	UserCanvasDrawing(userID, canvasID, drawingID string) (canvas.CanvasDrawingDocument, error)
	UserCanvasDrawings(userID, canvasID string) ([]canvas.CanvasDrawingDocument, error)
}

type MediaSourceOpener interface {
	OpenMediaResource(context.Context, string, string) (io.ReadCloser, error)
}

func drawingDocumentResourceIDs(doc canvas.CanvasDrawingDocument) (primary string, all []string) {
	add := func(raw string) {
		id := assets.ResourceID(raw)
		if id == "" {
			id = assets.ValidID(raw)
		}
		if id == "" {
			return
		}
		if primary == "" {
			primary = id
		}
		if !slices.Contains(all, id) {
			all = append(all, id)
		}
	}
	if doc.Render != nil {
		add(doc.Render.ResourceID)
		add(doc.Render.StorageKey)
	}
	add(doc.PreviewResourceID)
	return primary, all
}

func callerMayReadAsset(ctx *Context, assetID string) bool {
	if ctx == nil || ctx.Domain == nil || strings.TrimSpace(assetID) == "" {
		return false
	}
	if ctx.Caller.Scope == nil {
		return true
	}
	readParams, _ := json.Marshal(map[string]string{"assetId": strings.TrimSpace(assetID)})
	read := assetGetOperation()
	return ctx.Caller.Scope.Allows(&read, readParams) == nil
}

func collectMediaResourceIDs(value any, ids map[string]bool) {
	switch v := value.(type) {
	case string:
		if id := assets.ResourceID(v); id != "" {
			ids[id] = true
		}
	case []any:
		for _, item := range v {
			collectMediaResourceIDs(item, ids)
		}
	case map[string]any:
		for key, item := range v {
			if s, ok := item.(string); ok {
				if key == "resourceId" || key == "previewResourceId" || key == "posterResourceId" || key == "storageKey" {
					if id := assets.ResourceID(s); id != "" {
						ids[id] = true
						continue
					}
					if key != "storageKey" {
						if id := assets.ValidID(s); id != "" {
							ids[id] = true
							continue
						}
					}
				}
			}
			collectMediaResourceIDs(item, ids)
		}
	}
}

func ReferencedMediaResourceIDs(raw json.RawMessage) ([]string, error) {
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, err
	}
	ids := map[string]bool{}
	collectMediaResourceIDs(value, ids)
	result := make([]string, 0, len(ids))
	for id := range ids {
		result = append(result, id)
	}
	sort.Strings(result)
	return result, nil
}

func ValidateMediaReference(domain Domain, userID, canvasID, nodeID, assetID, resourceID string) (string, error) {
	if domain == nil {
		return "", PreconditionFailed("domain_unavailable", "工作区领域未就绪", nil)
	}
	id := strings.TrimSpace(resourceID)
	if id == "" && strings.TrimSpace(assetID) != "" {
		rawAsset, err := domain.UserAsset(userID, strings.TrimSpace(assetID))
		if err != nil {
			return "", mapDomainError(err)
		}
		var item struct {
			StorageKey string `json:"storageKey"`
			Content    string `json:"content"`
		}
		if json.Unmarshal(rawAsset, &item) == nil {
			id = assets.ResourceID(item.StorageKey)
			if id == "" {
				id = assets.ResourceID(item.Content)
			}
		}
	}
	if id == "" && strings.TrimSpace(nodeID) != "" && strings.TrimSpace(canvasID) != "" {
		raw, err := domain.UserCanvasProject(userID, strings.TrimSpace(canvasID))
		if err != nil {
			return "", mapDomainError(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(raw, &doc); err != nil {
			return "", err
		}
		for _, n := range canvasNodes(doc) {
			node, _ := n.(map[string]any)
			nid, _ := node["id"].(string)
			if node == nil || strings.TrimSpace(nid) != strings.TrimSpace(nodeID) {
				continue
			}
			ids := map[string]bool{}
			collectMediaResourceIDs(node, ids)
			for cand := range ids {
				id = cand
				break
			}
			break
		}
	}
	if id == "" {
		return "", InvalidArg("invalid_media_reference", "找不到有效的本地媒体资源")
	}
	resource, err := domain.OwnedReadyResource(userID, id)
	if err != nil {
		return "", mapDomainError(err)
	}
	return resource.MimeType, nil
}

func canvasConnections(doc map[string]any) []any {
	if doc == nil {
		return nil
	}
	items, _ := doc["connections"].([]any)
	return items
}

func canvasDeliveryTitle(doc map[string]any, requested string) string {
	requested = canvas.NormalizeNodeTitle(requested)
	if requested == "" {
		requested = "导出结果"
	}
	names := map[string]bool{}
	for _, raw := range canvasNodes(doc) {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if title, _ := node["title"].(string); canvas.NormalizeNodeTitle(title) != "" {
			names[canvas.NormalizeNodeTitle(title)] = true
		}
	}
	title := requested
	for index := 2; names[title]; index++ {
		suffix := " · " + strconv.Itoa(index)
		limit := 120 - utf8.RuneCountInString(suffix)
		if limit < 1 {
			limit = 1
		}
		runes := []rune(requested)
		if len(runes) > limit {
			title = string(runes[:limit]) + suffix
		} else {
			title = requested + suffix
		}
	}
	return title
}


func verifyTurnOpenBeforeDeriveCommit(ctx *Context, canvasID string) error {
	if strings.TrimSpace(ctx.TurnID) == "" || ctx.Tx == nil {
		return nil
	}
	guard, ok := ctx.Binder.(TurnGuard)
	if !ok {
		return nil
	}
	return guard.VerifyOpenAssistantTurnInTx(ctx.Tx, ctx.UserID, ctx.TurnID, canvasID)
}

func derivedMediaNodeSize(nodeType string, res model.Resource) (float64, float64) {
	desc, ok := capability.BuiltinRegistry().Resolve(nodeType)
	w, h := 720.0, 405.0
	if ok && desc.DefaultWidth > 0 && desc.DefaultHeight > 0 {
		w, h = float64(desc.DefaultWidth), float64(desc.DefaultHeight)
	}
	if (nodeType == "image" || nodeType == "video") && res.Width > 0 && res.Height > 0 {
		ratio := float64(res.Height) / float64(res.Width)
		fitted := math.Round(w * ratio)
		if fitted < 180 {
			fitted = 180
		}
		if fitted > 960 {
			fitted = 960
		}
		h = fitted
	}
	return w, h
}

func buildDerivedMediaNode(id, nodeType, title string, x, y, width, height float64, res model.Resource, sourceNodeID string, extra map[string]any) map[string]any {
	now := time.Now().UTC().Format(time.RFC3339)
	meta := map[string]any{
		"storageKey":        "resource:" + res.ID,
		"content":           "/api/resources/" + res.ID + "/file",
		"nodeRole":          "result",
		"resultOrigin":      "derived",
		"status":            "success",
		"mimeType":          res.MimeType,
		"bytes":             res.Size,
		"derivedFromNodeId": sourceNodeID,
	}
	if res.Width > 0 {
		meta["width"] = res.Width
		meta["naturalWidth"] = res.Width
	}
	if res.Height > 0 {
		meta["height"] = res.Height
		meta["naturalHeight"] = res.Height
	}
	if res.DurationMs > 0 {
		meta["durationMs"] = res.DurationMs
	}
	for k, v := range extra {
		meta[k] = v
	}
	return map[string]any{
		"id":        id,
		"type":      nodeType,
		"title":     title,
		"position":  map[string]any{"x": x, "y": y},
		"width":     width,
		"height":    height,
		"metadata":  meta,
		"createdAt": now,
		"updatedAt": now,
	}
}

func nodeGeometry(node map[string]any, fallbackType string) (x, y, w, h float64) {
	pos, _ := node["position"].(map[string]any)
	x, _ = pos["x"].(float64)
	y, _ = pos["y"].(float64)
	w, _ = node["width"].(float64)
	h, _ = node["height"].(float64)
	if w <= 0 || h <= 0 {
		desc, ok := capability.BuiltinRegistry().Resolve(fallbackType)
		if ok && desc.DefaultWidth > 0 && desc.DefaultHeight > 0 {
			if w <= 0 {
				w = float64(desc.DefaultWidth)
			}
			if h <= 0 {
				h = float64(desc.DefaultHeight)
			}
		} else {
			if w <= 0 {
				w = 720
			}
			if h <= 0 {
				h = 405
			}
		}
	}
	return x, y, w, h
}

func lookupTurnSessionID(db *gorm.DB, userID, turnID string) string {
	if db == nil || strings.TrimSpace(turnID) == "" {
		return ""
	}
	var row model.AssistantTurn
	if err := db.Select("durable_session_id").Where("turn_id = ? AND user_id = ?", strings.TrimSpace(turnID), userID).First(&row).Error; err != nil {
		return ""
	}
	return strings.TrimSpace(row.DurableSessionID)
}
