package app

import (
	"context"
	"encoding/json"
	"errors"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

func (s *Service) processTask(ctx context.Context, task model.Task) (map[string]interface{}, []map[string]interface{}, error) {
	if task.Type == "canvas_image" && task.Provider == localtask.LingshuProviderName {
		outcome, err := s.runLingshuImageTask(ctx, &task)
		if err != nil {
			return nil, nil, err
		}
		if outcome.Kind == "succeeded" || outcome.Kind == "partial" {
			var result map[string]interface{}
			if len(outcome.ResultJSON) > 0 {
				_ = json.Unmarshal(outcome.ResultJSON, &result)
			}
			return result, nil, nil
		}
		if outcome.Kind == "cancelled" {
			return nil, nil, context.Canceled
		}
		return nil, nil, errors.New(outcome.ErrorMessage)
	}
	return localtask.ProcessGenerationTask(
		ctx, task,
		func(parent context.Context, t model.Task) (context.Context, func(string)) {
			return s.SupportTrace().Start(taskSupportContext(parent, t), "generation.execute", taskSupportFields(t))
		},
		supportFailureReason,
		s.decryptTaskInputJSON,
		func(parent context.Context, t model.Task) (context.Context, func()) {
			execCtx := withTaskExecutionID(parent, t.ID)
			execCtx = withProviderAnalytics(execCtx, s, t)
			runtime, _ := generation.RuntimeFromContext(execCtx)
			runtime.Stages = appTaskStagePort{service: s, task: t}
			runtime.Delivery = appTaskDeliveryPort{service: s, taskID: t.ID}
			refPort := s.newReferenceProgressPort(t.ID)
			runtime.ReferenceProgress = refPort
			execCtx = generation.WithRuntime(execCtx, runtime)
			execCtx = context.WithValue(execCtx, imageTaskContext{}, t)
			return execCtx, refPort.ClearReference
		},
		s.recoverImageSubmission,
		s.processCanvasGenerationTask,
	)
}
