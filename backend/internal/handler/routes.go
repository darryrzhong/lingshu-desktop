package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/textreplay"

	"github.com/gin-gonic/gin"
)

type taskRouteService interface {
	workspaceOwners
	runtimePolicies
	serviceRuntimeSource
	TaskByClientOperation(userID, projectID, operationID string) (*model.Task, error)
	Task(userID string, id string) (*model.Task, error)
	TextReplay() *textreplay.Service
	RetryTask(userID string, id string) (*model.Task, error)
	CancelTask(ctx context.Context, userID string, id string) (*model.Task, error)
	TaskLogs(userID string, id string) ([]model.TaskLog, error)
}

func RegisterTaskRoutes(r *gin.RouterGroup, svc taskRouteService, hostedProfile ...bool) {
	r.POST("/tasks", func(c *gin.Context) {
		if !requireTrustedDesktopWritePrincipal(c, "任务只能由当前桌面界面创建") {
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforcePolicyRateLimit(c, policy, "tasks:"+user.ID, policy.Request.TaskCreatePerMinute, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<20)
		var req localtask.CreateRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		req.TraceID = TraceID(c)
		req.RequestID = RequestID(c)
		req.Context = c.Request.Context()
		task, err := requestGenerationPort(c, svc).CreateTask(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, task)
	})
	r.POST("/timeline/transcriptions", func(c *gin.Context) {
		fail(c, http.StatusGone, errors.New("字幕转写功能已下线"))
	})
	r.POST("/timeline/renders", func(c *gin.Context) {
		fail(c, http.StatusGone, errors.New("时间线渲染功能已下线"))
	})
	r.POST("/timeline/render-plan", func(c *gin.Context) {
		fail(c, http.StatusGone, errors.New("时间线渲染功能已下线"))
	})
	r.POST("/depth-captures", func(c *gin.Context) {
		fail(c, http.StatusGone, errors.New("深度动作捕捉功能已下线"))
	})
	r.GET("/tasks", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		pageSize, err := parsePositiveQueryInt(c.Query("pageSize"), 50)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		var taskIDs []string
		if rawIDs, hasIDs := c.GetQueryArray("ids"); hasIDs {
			seen := make(map[string]struct{})
			for _, item := range rawIDs {
				for _, part := range strings.Split(item, ",") {
					id := strings.TrimSpace(part)
					if id == "" {
						continue
					}
					if _, ok := seen[id]; ok {
						continue
					}
					seen[id] = struct{}{}
					taskIDs = append(taskIDs, id)
				}
			}
			if len(taskIDs) == 0 {
				ok(c, []localtask.Summary{})
				return
			}
			if len(taskIDs) > localtask.MaxBatchTaskIDs {
				fail(c, http.StatusBadRequest, errors.New("单次最多查询 100 个任务"))
				return
			}
		}
		projectID := c.Query("projectId")
		tasks, err := requestTaskPort(c, svc).TasksWithOptions(user.ID, localtask.ListOptions{
			Limit:      pageSize,
			ProjectID:  projectID,
			AllActive:  projectID != "" && c.Query("allActive") == "true",
			ActiveOnly: c.Query("activeOnly") == "true",
			IDs:        taskIDs,
		})
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, tasks)
	})
	r.GET("/tasks/by-operation/:operationId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		task, err := svc.TaskByClientOperation(user.ID, c.Query("projectId"), c.Param("operationId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, task)
	})
	r.GET("/tasks/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		task, err := svc.Task(user.ID, c.Param("id"))
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return
		}
		ok(c, task)
	})
	var replay *textreplay.Service
	if !isNilService(svc) {
		replay = svc.TextReplay()
	}
	registerTaskTextReplayRoutes(r, svc, replay)
	r.POST("/tasks/:id/retry", func(c *gin.Context) {
		if !requireTrustedDesktopWritePrincipal(c, "任务只能由当前桌面界面重试") {
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		taskID := c.Param("id")
		if existing, lookupErr := svc.Task(user.ID, taskID); lookupErr == nil && existing != nil {
			if existing.Status == model.TaskStatusUnknown || localtask.IsLingshuUnknownTask(*existing) {
				fail(c, http.StatusConflict, errors.New(localtask.LingshuUnknownRetryBlockedMessage))
				return
			}
			if existing.Provider == localtask.LingshuProviderName && (existing.NoAutoRetry || localtask.IsNoAutoRetryTask(*existing)) {
				fail(c, http.StatusConflict, errors.New(localtask.LingshuPreflightRetryBlockedMessage))
				return
			}
		}
		var (
			task    *model.Task
			retryFn func() (*model.Task, error)
		)
		if ctxRetry, ok := any(svc).(interface {
			RetryTaskContext(context.Context, string, string) (*model.Task, error)
		}); ok {
			retryFn = func() (*model.Task, error) { return ctxRetry.RetryTaskContext(c.Request.Context(), user.ID, taskID) }
		} else {
			retryFn = func() (*model.Task, error) { return svc.RetryTask(user.ID, taskID) }
		}
		task, err = retryFn()
		if err != nil {
			var appErr *app.AppError
			if errors.As(err, &appErr) {
				failService(c, err)
			} else {
				fail(c, http.StatusBadRequest, err)
			}
			return
		}
		ok(c, task)
	})
	r.POST("/tasks/:id/recover", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		taskID := c.Param("id")
		if existing, lookupErr := svc.Task(user.ID, taskID); lookupErr == nil && existing != nil {
			if existing.Status == model.TaskStatusUnknown || localtask.IsLingshuUnknownTask(*existing) || (existing.Provider == localtask.LingshuProviderName && (existing.NoAutoRetry || localtask.IsNoAutoRetryTask(*existing))) {
				fail(c, http.StatusConflict, errors.New(localtask.LingshuUnknownRecoverBlockedMessage))
				return
			}
		}
		// 用户点「继续取回」：只有这个入口允许把 BeefTV 没收到的托管原请求按原编号补交一次。
		task, err := requestTaskPort(c, svc).RecoverTask(localtask.WithManualRecovery(c.Request.Context()), user.ID, taskID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, task)
	})
	r.POST("/tasks/:id/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		task, err := svc.CancelTask(c.Request.Context(), user.ID, c.Param("id"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		ok(c, task)
	})
	r.GET("/tasks/:id/logs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		logs, err := svc.TaskLogs(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, logs)
	})
}
