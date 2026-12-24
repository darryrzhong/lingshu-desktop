package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

type localWorkspaceMode interface {
	IsLocalMode() bool
}

type WebPrincipal struct {
	User                *model.User
	EffectiveTeamID     string
	IsAgentHostCallback bool
}

func IsWebModeRequest(_ *gin.Context) bool { return false }

func IsVerifiedWebAgentHostCallback(_ *gin.Context) bool { return false }

func allowWebAuthenticatedRequest(c *gin.Context) bool {
	return isLoopbackRequest(c.Request)
}

func WebPrincipalFromContext(_ *gin.Context) (*WebPrincipal, bool) {
	return nil, false
}

func isAssistantHostRequest(_ *gin.Context, _ ownerCredentialDirs) bool {
	return false
}

func assistantScopeForRequest(_ *gin.Context, _ agentOpsService, _ string, _ bool) (*agentops.AssistantScope, string, error) {
	return nil, "", nil
}

func failAssistantProposal(c *gin.Context, err error) {
	if opErr := operations.AsError(err); opErr != nil {
		status := http.StatusBadRequest
		switch opErr.Code {
		case operations.CodeConflict:
			status = http.StatusConflict
		case operations.CodePreconditionFailed:
			status = http.StatusPreconditionFailed
		case operations.CodeNotFound:
			status = http.StatusNotFound
		case operations.CodePermissionDenied:
			status = http.StatusForbidden
		case operations.CodeInternal:
			status = http.StatusInternalServerError
		}
		if opErr.Code != operations.CodeInternal {
			c.JSON(status, gin.H{"code": status, "reason": opErr.Reason, "msg": opErr.Message, "data": nil})
			return
		}
	}
	var turnErr *app.AssistantTurnError
	if errors.As(err, &turnErr) {
		status := http.StatusBadRequest
		if turnErr.Reason == app.AssistantTurnReasonNotFound {
			status = http.StatusNotFound
		}
		c.JSON(status, gin.H{"code": status, "reason": turnErr.Reason, "msg": turnErr.Message, "data": nil})
		return
	}
	failService(c, err)
}
