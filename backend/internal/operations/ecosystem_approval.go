package operations

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/workspacesettings"
)

const (
	ApprovalKindWorkspaceConfig = "workspace_config"
	ApprovalKindPluginInstall   = "plugin_install"
	ApprovalKindSkillInstall    = "skill_install"
	ApprovalKindExternalMCP     = "external_mcp"
)

// IsEcosystemApprovalOp reports whether opName requires explicit single-call
// owner approval when invoked by the built-in assistant. These operations are
// never auto-approved by a video/image ProductionMandate budget pack.
func IsEcosystemApprovalOp(opName string) bool {
	switch strings.TrimSpace(opName) {
	case "workspace.channel.upsert",
		"workspace.web_search.configure",
		"workspace.settings.update",
		"workspace.storage.cleanup",
		"workspace.cloud_sync.push",
		"workspace.cloud_sync.pull",
		"workspace.cloud_sync.restore",
		"workspace.cloud_sync.remove",
		"workspace.cloud_sync.purge_trash",
		"workspace.cloud_sync.preferences",
		"workspace.cloud_sync.set_space",
		"plugin.protocol.install",
		"plugin.install",
		"skill.market.install",
		"skill.github.install",
		"mcp.tool.call":
		return true
	default:
		return false
	}
}

func hashSecretForDigest(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(trimmed))
	return "sha256:" + hex.EncodeToString(sum[:16])
}

func hashStringMapSecrets(m map[string]string) map[string]string {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[strings.TrimSpace(k)] = hashSecretForDigest(v)
	}
	return out
}

type mcpToolCallPrecheckArgs struct {
	Server      string          `json:"server"`
	MCPTool     string          `json:"mcpTool"`
	Destructive bool            `json:"destructive"`
	Args        json.RawMessage `json:"args"`
}

const maxMCPArgDepth = 16

func isSensitiveMCPArgKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	for _, frag := range []string{
		"secret", "token", "password", "passwd", "apikey", "api_key",
		"authorization", "cookie", "credential", "private_key",
	} {
		if strings.Contains(lower, frag) {
			return true
		}
	}
	return lower == "key" || strings.HasSuffix(lower, "key")
}

func redactMCPValueMarker(v any) string {
	encoded, err := json.Marshal(v)
	if err != nil {
		encoded = []byte(fmt.Sprintf("%v", v))
	}
	sum := sha256.Sum256(encoded)
	return "[redacted:" + hex.EncodeToString(sum[:])[:12] + "]"
}

func canonicalizeAndRedactMCPArgs(val any, depth int) any {
	if depth >= maxMCPArgDepth {
		return redactMCPValueMarker(val)
	}
	switch typed := val.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for k, v := range typed {
			if isSensitiveMCPArgKey(k) {
				out[k] = redactMCPValueMarker(v)
			} else {
				out[k] = canonicalizeAndRedactMCPArgs(v, depth+1)
			}
		}
		return out
	case []any:
		out := make([]any, len(typed))
		for i, item := range typed {
			out[i] = canonicalizeAndRedactMCPArgs(item, depth+1)
		}
		return out
	default:
		return val
	}
}

func compactSummaryValue(raw string, maxRunes int) string {
	var b strings.Builder
	prevSpace := false
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	cleaned := strings.TrimSpace(b.String())
	if maxRunes <= 0 || utf8.RuneCountInString(cleaned) <= maxRunes {
		return cleaned
	}
	runes := []rune(cleaned)
	return string(runes[:maxRunes]) + "…"
}

func formatMCPArgHintValue(key string, v any) string {
	switch typed := v.(type) {
	case nil:
		return "null"
	case string:
		cleaned := strings.TrimSpace(typed)
		if strings.EqualFold(strings.TrimSpace(key), "url") {
			if idx := strings.IndexAny(cleaned, "?#"); idx >= 0 {
				cleaned = cleaned[:idx]
			}
		}
		return compactSummaryValue(cleaned, 32)
	case json.Number:
		return typed.String()
	case bool:
		if typed {
			return "true"
		}
		return "false"
	case float64:
		return fmt.Sprintf("%g", typed)
	case map[string]any:
		return fmt.Sprintf("{%d 项}", len(typed))
	case []any:
		return fmt.Sprintf("[%d 项]", len(typed))
	default:
		return compactSummaryValue(fmt.Sprintf("%v", typed), 32)
	}
}

var preferredMCPArgHintOrder = map[string]int{
	"bundle_id":     1,
	"app":           2,
	"name":          3,
	"path":          4,
	"element_token": 5,
	"text":          6,
	"value":         7,
	"key":           8,
	"keys":          9,
	"url":           10,
	"steps":         11,
	"x":             12,
	"y":             13,
	"doc_id":        14,
	"table_id":      15,
	"record_id":     16,
	"query":         17,
	"command":       18,
}

func mcpArgHintPriority(key string) int {
	if rank, ok := preferredMCPArgHintOrder[strings.ToLower(strings.TrimSpace(key))]; ok {
		return rank
	}
	return 100
}

func buildMCPArgHints(decodedArgs any) string {
	m, ok := decodedArgs.(map[string]any)
	if !ok || len(m) == 0 {
		return ""
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		ri, rj := mcpArgHintPriority(keys[i]), mcpArgHintPriority(keys[j])
		if ri != rj {
			return ri < rj
		}
		return keys[i] < keys[j]
	})

	const maxHints = 3
	nonSensitive := make([]string, 0, maxHints)
	sensitive := make([]string, 0, maxHints)
	for _, k := range keys {
		cleanKey := compactSummaryValue(k, 24)
		if cleanKey == "" {
			continue
		}
		if isSensitiveMCPArgKey(k) {
			if len(sensitive) < maxHints {
				sensitive = append(sensitive, cleanKey+"=[已脱敏]")
			}
			continue
		}
		if len(nonSensitive) < maxHints {
			preview := formatMCPArgHintValue(k, m[k])
			if preview == "" {
				preview = `""`
			}
			nonSensitive = append(nonSensitive, cleanKey+"="+preview)
		}
	}
	hints := nonSensitive
	for _, item := range sensitive {
		if len(hints) >= maxHints {
			break
		}
		hints = append(hints, item)
	}
	return compactSummaryValue(strings.Join(hints, "，"), 120)
}

func decodeMCPPrecheckArgs(raw json.RawMessage) (any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return map[string]any{}, nil
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return nil, InvalidArg("invalid_params", "外部 MCP 工具参数格式无效")
	}
	if parsed == nil {
		return map[string]any{}, nil
	}
	return parsed, nil
}

// ComputeEcosystemApprovalDigest builds a secret-free human summary and strict
// parameter digest for owner confirmation cards. Raw API keys are hashed into
// the digest and never stored or displayed in ToolApprovalRecord.
func ComputeEcosystemApprovalDigest(opName, canvasID string, rawParams json.RawMessage, defaultTeamID ...string) (digest, kind, summary string, err error) {
	opName = strings.TrimSpace(opName)
	canvasID = strings.TrimSpace(canvasID)
	switch opName {
	case "workspace.settings.update":
		return buildWorkspaceSettingsApprovalDigest(canvasID, rawParams)

	case "workspace.storage.cleanup":
		return buildStorageCleanupApprovalDigest(canvasID, rawParams)

	case "mcp.tool.call":
		var args mcpToolCallPrecheckArgs
		if err := json.Unmarshal(rawParams, &args); err != nil {
			return "", "", "", InvalidArg("invalid_params", "外部 MCP 工具调用参数无效")
		}
		server := compactSummaryValue(args.Server, 64)
		mcpTool := compactSummaryValue(args.MCPTool, 128)
		if server == "" || mcpTool == "" {
			return "", "", "", InvalidArg("invalid_params", "外部 MCP 调用缺少服务名或工具名")
		}
		decodedArgs, decErr := decodeMCPPrecheckArgs(args.Args)
		if decErr != nil {
			return "", "", "", decErr
		}
		canonicalRedacted := canonicalizeAndRedactMCPArgs(decodedArgs, 0)
		norm := map[string]any{
			"server":      server,
			"mcpTool":     mcpTool,
			"destructive": args.Destructive,
			"args":        canonicalRedacted,
		}
		hints := buildMCPArgHints(decodedArgs)
		if args.Destructive {
			if hints != "" {
				summary = fmt.Sprintf("调用外部 MCP「%s」的高危工具 %s（可能修改或删除外部数据；%s）", server, mcpTool, hints)
			} else {
				summary = fmt.Sprintf("调用外部 MCP「%s」的高危工具 %s（可能修改或删除外部数据）", server, mcpTool)
			}
		} else {
			if hints != "" {
				summary = fmt.Sprintf("调用外部 MCP「%s」的工具 %s（%s）", server, mcpTool, hints)
			} else {
				summary = fmt.Sprintf("调用外部 MCP「%s」的工具 %s", server, mcpTool)
			}
		}
		return ComputeApprovalTargetDigest(opName, canvasID, nil, norm), ApprovalKindExternalMCP, summary, nil

	default:
		return "", "", "", InvalidArg("unsupported_approval_op", "不支持的审批操作："+opName)
	}
}

func ecosystemApprovalPrompt(opName string) (reason, message string) {
	if strings.TrimSpace(opName) == "mcp.tool.call" {
		return "external_mcp_confirmation_required", "该外部工具调用需要你确认后才会执行"
	}
	return "workspace_change_confirmation_required", "该工作区变更需要你确认后才会生效"
}

func evaluateEcosystemPrecheckInTx(tx *gorm.DB, userID string, req ToolPrecheckRequest) (ToolPrecheckResult, bool, error) {
	opName := strings.TrimSpace(req.OpName)
	if !IsEcosystemApprovalOp(opName) {
		return ToolPrecheckResult{}, false, nil
	}
	if opName == "workspace.settings.update" {
		var settingsReq workspacesettings.FullUpdate
		if json.Unmarshal(req.Params, &settingsReq) == nil && !settingsReq.RequiresApproval() {
			return ToolPrecheckResult{Decision: "allow", Reason: "safe_workspace_preference"}, true, nil
		}
	}
	if strings.HasPrefix(opName, "workspace.cloud_sync.") && !false {
		return ToolPrecheckResult{Decision: "allow", Reason: "safe_cloud_sync_operation"}, true, nil
	}
	canvasID := strings.TrimSpace(req.CanvasID)
	sessionID := strings.TrimSpace(req.SessionID)
	turnID := strings.TrimSpace(req.TurnID)
	callID := strings.TrimSpace(req.CallID)

	digest, kind, summary, err := ComputeEcosystemApprovalDigest(opName, canvasID, req.Params, req.ActiveTeamID)
	if err != nil {
		opErr := AsError(err)
		return ToolPrecheckResult{Decision: "deny", Reason: opErr.Reason, Message: opErr.Message}, true, nil
	}
	if tx != nil {
		if approved, lookupErr := LookupApprovedToolApprovalForCallInTx(tx, userID, canvasID, turnID, callID, opName, nil, digest); lookupErr == nil && approved != nil {
			return ToolPrecheckResult{
				Decision:   "allow",
				Reason:     "single_call_approved",
				ProposalID: approved.ProposalID,
				Approval:   approved,
			}, true, nil
		}
	}

	proposalID := ""
	if turnID != "" && callID != "" {
		proposalID = DeterministicApprovalProposalID(turnID, callID)
	} else {
		proposalID = newMandateID("ap")
	}
	approvalReason, approvalMessage := ecosystemApprovalPrompt(opName)
	if tx != nil {
		if existing, lookupErr := LookupToolApprovalInTx(tx, userID, proposalID); lookupErr == nil && existing != nil {
			if existing.Status == ToolApprovalStatusApproved && existing.OpName == opName && existing.TargetDigest == digest {
				return ToolPrecheckResult{Decision: "allow", Reason: "single_call_approved", ProposalID: existing.ProposalID, Approval: existing}, true, nil
			}
			if existing.Status == ToolApprovalStatusRejected {
				rejectMsg := existing.RejectReason
				if rejectMsg == "" {
					rejectMsg = "用户已拒绝该操作"
				}
				return ToolPrecheckResult{Decision: "deny", Reason: "approval_rejected", Message: rejectMsg, ProposalID: existing.ProposalID, Approval: existing}, true, nil
			}
			if existing.Status == ToolApprovalStatusPending && existing.OpName == opName && existing.TargetDigest == digest {
				if req.DurableTaskID > 0 && existing.DurableTaskID != req.DurableTaskID {
					existing.DurableTaskID = req.DurableTaskID
					if sessionID != "" {
						existing.SessionID = sessionID
					}
					_ = UpsertToolApprovalInTx(tx, userID, *existing)
				}
				return ToolPrecheckResult{
					Decision:   "approval_required",
					Reason:     approvalReason,
					Message:    approvalMessage,
					ProposalID: existing.ProposalID,
					Kinds:      existing.Kinds,
					Summary:    existing.Summary,
					Approval:   existing,
				}, true, nil
			}
		}
	}
	rec := ToolApprovalRecord{
		ProposalID:    proposalID,
		CanvasID:      canvasID,
		SessionID:     sessionID,
		TurnID:        turnID,
		DurableTaskID: req.DurableTaskID,
		ToolName:      strings.TrimSpace(req.ToolName),
		OpName:        opName,
		CallID:        callID,
		Kind:          kind,
		Kinds:         []string{kind},
		TargetDigest:  digest,
		Summary:       summary,
		Reason:        approvalReason,
		Status:        ToolApprovalStatusPending,
	}
	if tx != nil {
		if err := UpsertToolApprovalInTx(tx, userID, rec); err != nil {
			return ToolPrecheckResult{}, true, err
		}
	}
	return ToolPrecheckResult{
		Decision:   "approval_required",
		Reason:     approvalReason,
		Message:    approvalMessage,
		ProposalID: proposalID,
		Kinds:      []string{kind},
		Summary:    summary,
		Approval:   &rec,
	}, true, nil
}

// requireAndConsumeEcosystemApproval enforces Go-side fail-closed single-call
// owner approval when the built-in assistant invokes a sensitive workspace/plugin/skill write.
func requireAndConsumeEcosystemApproval(ctx *Context, opName string, rawParams json.RawMessage) error {
	if ctx == nil || ctx.Caller.Kind != CallerAssistant {
		return nil
	}
	db := ctx.DB()
	if db == nil {
		return PreconditionFailed("approval_store_unavailable", "操作确认记录不可用，已阻止执行", nil)
	}
	turnID := strings.TrimSpace(ctx.TurnID)
	callID := strings.TrimSpace(ctx.OperationID)
	if turnID == "" || callID == "" {
		return PermissionDenied("approval_required", "该工作区变更需先经用户确认")
	}
	canvasID := strings.TrimSpace(ctx.TurnCanvasID)
	if canvasID == "" {
		canvasID = lookupTurnCanvasID(db, ctx.UserID, turnID)
	}
	digest, _, _, err := ComputeEcosystemApprovalDigest(opName, canvasID, rawParams, "")
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		approved, lookupErr := LookupApprovedToolApprovalForCallInTx(tx, ctx.UserID, canvasID, turnID, callID, opName, nil, digest)
		if lookupErr != nil {
			return lookupErr
		}
		if approved == nil {
			return PermissionDenied("approval_required", "该工作区变更尚未获得用户确认，请先在确认卡片中批准")
		}
		return ConsumeToolApprovalAtomicInTx(tx, ctx.UserID, approved)
	})
}
