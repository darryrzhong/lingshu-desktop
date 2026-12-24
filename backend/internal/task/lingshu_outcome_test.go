package task

import (
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestComputeOutcomeLingshuStates(t *testing.T) {
	cases := []struct {
		name        string
		task        model.Task
		resultState string
		want        Outcome
	}{
		{
			name: "exit 1 failed with providerRequestId must be failed/confirm/task_failed",
			task: model.Task{
				Type:              "canvas_image",
				Provider:          LingshuProviderName,
				Status:            model.TaskStatusFailed,
				ErrorCode:         "lingshu_authentication",
				ProviderRequestID: "task-smoke-fail-004",
			},
			want: Outcome{Phase: "failed", Regenerate: "confirm", Reason: "task_failed"},
		},
		{
			name: "exit 2 preflight failed must be failed/allowed/not_charged",
			task: model.Task{
				Type:      "canvas_image",
				Provider:  LingshuProviderName,
				Status:    model.TaskStatusFailed,
				ErrorCode: LingshuErrorCodePreflight,
			},
			want: Outcome{Phase: "failed", Regenerate: "allowed", Reason: ReasonNotCharged},
		},
		{
			name: "exit 3 unknown must be retrievable/blocked/unknown_manual_review",
			task: model.Task{
				Type:              "canvas_image",
				Provider:          LingshuProviderName,
				Status:            model.TaskStatusUnknown,
				ErrorCode:         LingshuErrorCodeUnknown,
				ProviderRequestID: "task-unk-001",
			},
			want: Outcome{Phase: "retrievable", Regenerate: "blocked", Reason: "unknown_manual_review"},
		},
		{
			name: "exit 1 partial succeeded must be ready/allowed/partial_ready",
			task: model.Task{
				Type:              "canvas_image",
				Provider:          LingshuProviderName,
				Status:            model.TaskStatusSucceeded,
				ErrorCode:         LingshuErrorCodePartial,
				ProviderRequestID: "task-partial-001",
			},
			resultState: ResultStateReady,
			want:        Outcome{Phase: "ready", Regenerate: "allowed", Reason: "partial_ready"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ComputeOutcome(tc.task, tc.resultState, OutcomeFacts{})
			if got != tc.want {
				t.Fatalf("ComputeOutcome() = %+v, want %+v", got, tc.want)
			}
		})
	}
}
