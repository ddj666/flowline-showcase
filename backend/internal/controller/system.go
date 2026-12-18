package controller

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"

	"github.com/gin-gonic/gin"
)

func RedisStatus(ping func(context.Context) error) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if ping == nil {
			c.JSON(http.StatusOK, gin.H{"status": "not_configured"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		if ping(ctx) != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "unavailable"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "available"})
	}
}

func Health() gin.HandlerFunc {
	return func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "alive"}) }
}

func Ready(db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
		defer cancel()
		if err := database.CheckReady(ctx, db); err != nil {
			c.JSON(http.StatusServiceUnavailable, ErrorBody(c, "STORAGE_UNAVAILABLE", "Service is not ready", true))
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ready"})
	}
}

func NotFound() gin.HandlerFunc {
	return func(c *gin.Context) { c.JSON(http.StatusNotFound, ErrorBody(c, "NOT_FOUND", "Route not found", false)) }
}

func Recovery() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			if recover() != nil {
				slog.Error("request handler failed", "requestId", requestID(c))
				c.AbortWithStatusJSON(http.StatusInternalServerError, ErrorBody(c, "INTERNAL_ERROR", "Internal server error", false))
			}
		}()
		c.Next()
	}
}

type resetService interface {
	Reset(context.Context, string, string, string, bool) (development.ResetResult, error)
}

func ResetEnvironment(service resetService) gin.HandlerFunc {
	return func(c *gin.Context) {
		markResetScope(c)
		c.Header("Cache-Control", "no-store")
		input, err := decodeResetRequest(c)
		if err != nil {
			_ = c.Error(development.ErrInvalidInput)
			return
		}
		token, generation, err := SessionHeaders(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		result, err := service.Reset(ctx, token, generation, input.OperationID, input.Confirmed)
		if err != nil {
			_ = c.Error(err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
}

func decodeResetRequest(c *gin.Context) (resetRequest, error) {
	var result resetRequest
	fields, err := ReadCommandObject(c, 16*1024, "confirmed", "operationId")
	if err != nil || len(fields) != 2 || fields["confirmed"] == nil || fields["operationId"] == nil {
		return result, auth.ErrInvalidInput
	}
	if json.Unmarshal(fields["confirmed"], &result.Confirmed) != nil || !result.Confirmed ||
		json.Unmarshal(fields["operationId"], &result.OperationID) != nil || !identifier.ValidUUID(result.OperationID) {
		return resetRequest{}, auth.ErrInvalidInput
	}
	return result, nil
}

type resetRequest struct {
	Confirmed   bool   `json:"confirmed"`
	OperationID string `json:"operationId"`
}
