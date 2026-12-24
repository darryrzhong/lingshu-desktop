package task

import (
	"context"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/model"
)

const (
	LingshuProviderName                 = "lingshu"
	LingshuErrorCodeUnknown             = "lingshu_unknown"
	LingshuErrorCodePreflight           = "lingshu_preflight"
	LingshuErrorCodePartial             = "lingshu_partial"
	LingshuUnknownRetryBlockedMessage   = "任务结果未知（待人工核对），严禁自动重试或重发；请先查看灵枢任务记录确认结果"
	LingshuUnknownRecoverBlockedMessage = "灵枢未知态任务禁止自动取回或重发，请通过灵枢任务详情离线核对"
	LingshuPreflightRetryBlockedMessage = "灵枢预检失败任务不可直接重试，请修正参数或配置后重新发起"
)

// LingshuAdmissionResult returns normalized metadata resolved during lingshu
// preflight admission.
type LingshuAdmissionResult struct {
	Operation string
	Model     string
}

// LingshuPort is the task-domain seam for validating lingshu image tasks
// without importing internal/app or requiring BeefTV channels config.
type LingshuPort interface {
	ValidateAdmission(ctx context.Context, userID string, prompt string, input map[string]any) (LingshuAdmissionResult, error)
}

// LingshuExecutionOutcome is the result returned by WorkerExecuteDeps.RunLingshu.
type LingshuExecutionOutcome struct {
	Kind          string // "succeeded" | "partial" | "failed" | "preflight_failed" | "unknown" | "cancelled"
	LingshuTaskID string
	RequestModel  string
	Stage         string
	ErrorCode     string
	ErrorMessage  string
	ResultJSON    []byte
}

// IsLingshuImageTask reports whether a canvas_image task should be routed to
// the local lingshu CLI engine instead of legacy BeefTV channels.
//
// Rules:
//   - Only applies to `canvas_image` tasks.
//   - Explicit `provider == "lingshu"` or `input["provider"] == "lingshu"` or
//     presence of `input["lingshu"]` ALWAYS routes to lingshu.
//   - Otherwise, when no legacy BeefTV routing fields (`logicalModelId`,
//     `upscale`, or `config.{channelId,baseUrl,apiKey,credentialRef}`) are set,
//     Stage 1 routes `canvas_image` to lingshu by default.
func IsLingshuImageTask(taskType, provider, logicalModelID string, input map[string]any) bool {
	if strings.TrimSpace(taskType) != "canvas_image" {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(provider), LingshuProviderName) {
		return true
	}
	if input != nil {
		if p, ok := input["provider"].(string); ok && strings.EqualFold(strings.TrimSpace(p), LingshuProviderName) {
			return true
		}
		if _, hasLingshu := input["lingshu"]; hasLingshu && input["lingshu"] != nil {
			return true
		}
		if input["upscale"] != nil {
			return false
		}
		if cfg, ok := input["config"].(map[string]any); ok && cfg != nil {
			for _, legacyKey := range []string{"channelId", "baseUrl", "apiKey", "credentialRef"} {
				if v, ok := cfg[legacyKey].(string); ok && strings.TrimSpace(v) != "" {
					return false
				}
			}
		}
	}
	if strings.TrimSpace(logicalModelID) != "" {
		return false
	}
	return true
}

// IsNoAutoRetryTask reports whether persisted task fields prohibit automatic
// retry or recovery (e.g. lingshu exit 3 `unknown` or exit 2 preflight).
func IsNoAutoRetryTask(task model.Task) bool {
	if task.NoAutoRetry || task.Status == model.TaskStatusUnknown {
		return true
	}
	if task.ErrorCode == LingshuErrorCodeUnknown || task.ErrorCode == LingshuErrorCodePreflight {
		return true
	}
	return resultJSONHasNoAutoRetry(task.ResultJSON)
}

// IsLingshuUnknownTask reports whether a task is in the strict manual-review
// unknown state (exit 3) where both retry and recover must be blocked.
func IsLingshuUnknownTask(task model.Task) bool {
	if task.Status == model.TaskStatusUnknown || task.ErrorCode == LingshuErrorCodeUnknown {
		return true
	}
	if strings.TrimSpace(task.ResultJSON) == "" {
		return false
	}
	var payload struct {
		LingshuStatus string `json:"lingshuStatus"`
	}
	if json.Unmarshal([]byte(task.ResultJSON), &payload) == nil {
		return strings.EqualFold(strings.TrimSpace(payload.LingshuStatus), "unknown")
	}
	return false
}

func resultJSONHasNoAutoRetry(raw string) bool {
	if strings.TrimSpace(raw) == "" {
		return false
	}
	var payload struct {
		NoAutoRetry bool `json:"noAutoRetry"`
	}
	if json.Unmarshal([]byte(raw), &payload) == nil {
		return payload.NoAutoRetry
	}
	return false
}
