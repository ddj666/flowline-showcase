package controller

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/dto"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
)

type WriteAction func(context.Context) (any, error)
type prepareAction func(*gin.Context, string, string) (WriteAction, error)

func BusinessCall(action func(context.Context, *gin.Context, string, string) (any, error)) gin.HandlerFunc {
	return businessHandler(200, func(c *gin.Context, token, generation string) (WriteAction, error) {
		return func(ctx context.Context) (any, error) {
			result, err := action(ctx, c, token, generation)
			if err != nil {
				return nil, err
			}
			response, err := dto.ApplicationMoney(result)
			if err != nil {
				return nil, svcshared.ErrReadStorageUnavailable
			}
			return response, nil
		}, nil
	})
}

// WriteCall 先解析请求，业务超时从解析成功后开始。写入回执按原契约输出。
func WriteCall(status int, prepare prepareAction) gin.HandlerFunc {
	return businessHandler(status, prepare)
}

func businessHandler(status int, prepare prepareAction) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		token, generation, err := SessionHeaders(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		run, err := prepare(c, token, generation)
		if err != nil {
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		result, err := run(ctx)
		if err != nil {
			_ = c.Error(err)
			return
		}
		c.JSON(status, result)
	}
}

//flowline:error-forward stored code|code|errorBody calls
func ErrorBody(c *gin.Context, code, message string, retryable bool) gin.H {
	return gin.H{"code": code, "message": message, "retryable": retryable, "requestId": requestID(c)}
}

const ReadRevision = "2"

// ResponseHeaders 设置统一响应头：读修订号供前端判断列表版本，
// nosniff 阻止浏览器按内容嗅探 MIME 类型。API 只返回 JSON。
func ResponseHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-Flowline-Read-Revision", ReadRevision)
		c.Header("X-Content-Type-Options", "nosniff")
	}
}

const requestIDKey = "flowline.requestId"

func requestID(c *gin.Context) string {
	if value := c.GetString(requestIDKey); value != "" {
		return value
	}
	var raw [16]byte
	value := "request-id-unavailable"
	if _, err := rand.Read(raw[:]); err == nil {
		value = hex.EncodeToString(raw[:])
	}
	c.Set(requestIDKey, value)
	return value
}

func RequestContext() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := requestID(c)
		c.Header("X-Request-ID", id)
		started := time.Now()
		c.Next()
		// Log route templates, never query strings, tokens or request bodies.
		slog.Info("http request completed", "requestId", id, "method", c.Request.Method,
			"route", c.FullPath(), "status", c.Writer.Status(), "duration", time.Since(started))
	}
}
