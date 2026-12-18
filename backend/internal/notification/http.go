package notification

import (
	"context"
	"net/http"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/notification/query"

	"github.com/gin-gonic/gin"
)

func Notifications(service *query.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		token, generation, err := controller.SessionHeaders(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		q, err := controller.Parameters(c, "page", "pageSize", "unread")
		if err != nil {
			_ = c.Error(err)
			return
		}
		var unread *bool
		if raw, ok := q["unread"]; ok {
			if raw[0] != "true" && raw[0] != "false" {
				_ = c.Error(auth.ErrInvalidInput)
				return
			}
			value := raw[0] == "true"
			unread = &value
		}
		page, size, err := controller.Pagination(q)
		if err != nil {
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		result, err := service.List(ctx, token, generation, notification.Filter{Page: page, PageSize: size, Unread: unread})
		if err != nil {
			_ = c.Error(err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
}

func UnreadCount(service *query.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		token, generation, err := controller.SessionHeaders(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		if _, err := controller.Parameters(c); err != nil {
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		count, err := service.UnreadCount(ctx, token, generation)
		if err != nil {
			_ = c.Error(err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"unreadCount": count})
	}
}

func ReadNotification(service *query.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		token, generation, err := controller.SessionHeaders(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		if !identifier.ValidUUID(c.Param("id")) {
			_ = c.Error(auth.ErrInvalidInput)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		if err := service.MarkRead(ctx, token, generation, c.Param("id")); err != nil {
			_ = c.Error(err)
			return
		}
		c.Status(http.StatusNoContent)
	}
}
