package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
	localtask "infinite-canvas/backend/internal/task"
)

// LingshuService returns the in-process lingshu SDK service backed by
// <dataDir>/lingshu-providers.json and <dataDir>/lingshu/.
func (s *Service) LingshuService() *lingshu.Service {
	if s == nil {
		return nil
	}
	s.lingshuMu.Lock()
	defer s.lingshuMu.Unlock()
	if s.lingshuSvc == nil {
		s.lingshuSvc = lingshu.NewService(s.dataDir, nil)
	}
	return s.lingshuSvc
}

// SetLingshuService overrides the lingshu service (primarily for tests injecting
// a custom HTTP transport or isolated service).
func (s *Service) SetLingshuService(svc *lingshu.Service) {
	if s == nil {
		return
	}
	s.lingshuMu.Lock()
	s.lingshuSvc = svc
	s.lingshuMu.Unlock()
}

type taskLingshuAdapter struct{ s *Service }

func (a taskLingshuAdapter) ValidateAdmission(ctx context.Context, userID string, prompt string, input map[string]any) (localtask.LingshuAdmissionResult, error) {
	if a.s == nil {
		return localtask.LingshuAdmissionResult{}, kernel.NewAppError(kernel.CodeInternal, "灵枢任务服务未初始化")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	// 1. Pre-check native provider readiness from <dataDir>/lingshu-providers.json.
	lsSvc := a.s.LingshuService()
	status := lsSvc.Status()
	if !status.Ready {
		msg := "尚未配置可用生图服务商，请先在设置中添加服务商"
		for _, issue := range status.Issues {
			if strings.TrimSpace(issue.Message) != "" {
				msg = strings.TrimSpace(issue.Message)
				break
			}
		}
		return localtask.LingshuAdmissionResult{}, kernel.BadAuthRequest(msg)
	}

	// 2. Strictly validate parameters (rejects pixel size/width/height/--size, enforces GIF/SVG/ref limits).
	parsed, err := lingshu.ParseTaskInput(prompt, input)
	if err != nil {
		return localtask.LingshuAdmissionResult{}, kernel.BadAuthRequest(err.Error())
	}

	// 3. Verify referenced local assets exist, belong to userID, and are ready.
	for _, refID := range parsed.ReferenceResourceIDs {
		if _, _, pathErr := a.s.resourceDomain().LocalFilePath(userID, refID); pathErr != nil {
			return localtask.LingshuAdmissionResult{}, kernel.BadAuthRequest(fmt.Sprintf("参考图资源不可用（%s）：%v", refID, pathErr))
		}
	}
	if parsed.MarkupResourceID != "" {
		if _, _, pathErr := a.s.resourceDomain().LocalFilePath(userID, parsed.MarkupResourceID); pathErr != nil {
			return localtask.LingshuAdmissionResult{}, kernel.BadAuthRequest(fmt.Sprintf("透明标注层资源不可用（%s）：%v", parsed.MarkupResourceID, pathErr))
		}
	}

	return localtask.LingshuAdmissionResult{
		Operation: parsed.Request.Operation,
		Model:     parsed.Request.Model,
	}, nil
}

func (s *Service) runLingshuImageTask(ctx context.Context, task *model.Task) (localtask.LingshuExecutionOutcome, error) {
	if s == nil || task == nil {
		return localtask.LingshuExecutionOutcome{}, fmt.Errorf("灵枢执行上下文无效")
	}

	decryptedInput, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return localtask.LingshuExecutionOutcome{}, err
	}
	var inputMap map[string]any
	if strings.TrimSpace(decryptedInput) != "" {
		if err := json.Unmarshal([]byte(decryptedInput), &inputMap); err != nil {
			return localtask.LingshuExecutionOutcome{}, fmt.Errorf("解析灵枢任务输入失败：%w", err)
		}
	}

	parsed, err := lingshu.ParseTaskInput(task.Prompt, inputMap)
	if err != nil {
		return localtask.LingshuExecutionOutcome{
			Kind:         lingshu.OutcomePreflightFailed,
			Stage:        "请求尚未提交",
			ErrorCode:    localtask.LingshuErrorCodePreflight,
			ErrorMessage: err.Error(),
			ResultJSON:   mustMarshalLingshuErrorResult("failed", true, err.Error()),
		}, nil
	}

	req := parsed.Request
	for _, refID := range parsed.ReferenceResourceIDs {
		_, filePath, pathErr := s.resourceDomain().LocalFilePath(task.UserID, refID)
		if pathErr != nil {
			msg := fmt.Sprintf("读取参考图本地路径失败（%s）：%v", refID, pathErr)
			return localtask.LingshuExecutionOutcome{
				Kind:         lingshu.OutcomePreflightFailed,
				Stage:        "请求尚未提交",
				ErrorCode:    localtask.LingshuErrorCodePreflight,
				ErrorMessage: msg,
				ResultJSON:   mustMarshalLingshuErrorResult("failed", true, msg),
			}, nil
		}
		req.ReferencePaths = append(req.ReferencePaths, filePath)
	}
	if parsed.MarkupResourceID != "" {
		_, filePath, pathErr := s.resourceDomain().LocalFilePath(task.UserID, parsed.MarkupResourceID)
		if pathErr != nil {
			msg := fmt.Sprintf("读取透明标注层本地路径失败（%s）：%v", parsed.MarkupResourceID, pathErr)
			return localtask.LingshuExecutionOutcome{
				Kind:         lingshu.OutcomePreflightFailed,
				Stage:        "请求尚未提交",
				ErrorCode:    localtask.LingshuErrorCodePreflight,
				ErrorMessage: msg,
				ResultJSON:   mustMarshalLingshuErrorResult("failed", true, msg),
			}, nil
		}
		req.MarkupPath = filePath
	}

	stagePort := appTaskStagePort{service: s, task: *task}
	deliveryPort := appTaskDeliveryPort{service: s, taskID: task.ID}
	defer deliveryPort.ClearDelivery()

	onProgress := func(update lingshu.ProgressUpdate) {
		if strings.TrimSpace(update.LingshuTaskID) != "" && strings.TrimSpace(task.ProviderRequestID) == "" {
			task.ProviderRequestID = strings.TrimSpace(update.LingshuTaskID)
			if s.repo != nil {
				_ = s.repo.UpdateTaskProviderState(task.ID, task.ProviderRequestID, "", nil)
			}
		}
		if strings.TrimSpace(update.Stage) != "" {
			_ = stagePort.SetStage(ctx, update.Stage)
			if s.repo != nil && update.Progress > 0 {
				_ = s.repo.UpdateTaskProgressForLease(task.ID, task.LeaseOwner, update.Stage, update.Progress)
			}
		}
		if update.TotalOutputs > 0 {
			deliveryPort.ReportDelivery(outbound.ResumableProgress{
				DownloadedBytes: int64(update.CompletedOutputs),
				TotalBytes:      int64(update.TotalOutputs),
				State:           "downloading",
			})
		}
	}

	runOut, err := s.LingshuService().Execute(ctx, req, onProgress)
	if err != nil {
		return localtask.LingshuExecutionOutcome{}, err
	}

	// If explicitly canceled before lingshu produced an unknown state, mark cancelled.
	if runOut.Canceled && runOut.ExitCode != 3 && !strings.EqualFold(runOut.Output.Result.Status, "unknown") {
		return localtask.LingshuExecutionOutcome{
			Kind:          "cancelled",
			LingshuTaskID: runOut.LingshuTaskID,
		}, nil
	}

	ingestFn := func(_ context.Context, srcPath string, fileName string, mimeType string, width int, height int) (lingshu.StoredAsset, error) {
		res, _, storeErr := s.resourceDomain().StoreRawFile(task.UserID, "image", fileName, mimeType, srcPath, width, height, nil)
		if storeErr != nil {
			return lingshu.StoredAsset{}, storeErr
		}
		return lingshu.StoredAsset{
			ResourceID: res.ID,
			StorageKey: "resource:" + res.ID,
			URL:        assets.FileURL(res.ID),
			MimeType:   res.MimeType,
			Size:       res.Size,
			Width:      res.Width,
			Height:     res.Height,
		}, nil
	}

	mapped, err := lingshu.MapExecutionResult(ctx, runOut, req, ingestFn)
	if err != nil {
		return localtask.LingshuExecutionOutcome{}, err
	}

	resultJSON, err := json.Marshal(mapped.ResultMap)
	if err != nil {
		return localtask.LingshuExecutionOutcome{}, fmt.Errorf("序列化灵枢任务结果失败：%w", err)
	}

	return localtask.LingshuExecutionOutcome{
		Kind:          mapped.Kind,
		LingshuTaskID: mapped.LingshuTaskID,
		RequestModel:  mapped.RequestModel,
		Stage:         mapped.Stage,
		ErrorCode:     mapped.ErrorCode,
		ErrorMessage:  mapped.ErrorMessage,
		ResultJSON:    resultJSON,
	}, nil
}

func mustMarshalLingshuErrorResult(status string, noAutoRetry bool, message string) []byte {
	data, _ := json.Marshal(map[string]any{
		"provider":      "lingshu",
		"lingshuStatus": status,
		"noAutoRetry":   noAutoRetry,
		"images":        []any{},
		"failures":      []any{},
		"error": map[string]any{
			"code":    "input",
			"message": message,
		},
	})
	return data
}
