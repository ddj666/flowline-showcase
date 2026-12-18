// rabbitmq.go 是 outbox 发布端到 RabbitMQ 的实现：单连接、单通道、单条在途消息，
// 通过 publisher confirm 与 mandatory return 判定投递结果。关键不变量：拓扑由部署侧
// 预先创建，发布端绝不声明；未确认或不可路由都必须返回可重试错误，交给 outbox 重发。
package publishermq

import (
	"context"
	"net"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"

	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	exchangeName = "flowline.notifications"
	routingKey   = "notification.v1"
)

// RabbitMQ reuses one confirmed channel and serializes publications.
type RabbitMQ struct {
	cfg  worker.Config
	mu   sync.Mutex
	link *publisherLink
}

type publisherLink struct {
	socket   net.Conn
	channel  *amqp.Channel
	confirms <-chan amqp.Confirmation
	returns  <-chan amqp.Return
	closed   <-chan *amqp.Error
}

func NewRabbitMQ(cfg worker.Config) *RabbitMQ { return &RabbitMQ{cfg: cfg} }

func (r *RabbitMQ) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closeLink()
}

func (r *RabbitMQ) closeLink() {
	if r.link != nil {
		// Closing the socket also interrupts outstanding AMQP operations.
		_ = r.link.socket.Close()
		r.link = nil
	}
}

func (r *RabbitMQ) connect(ctx context.Context) (*publisherLink, error) {
	u := url.URL{Scheme: "amqp", Host: net.JoinHostPort(r.cfg.AMQPHost, strconv.Itoa(r.cfg.AMQPPort)), Path: r.cfg.AMQPVirtualHost, User: url.UserPassword(r.cfg.AMQPUser, r.cfg.AMQPPassword)}
	var socket net.Conn
	var stop func() bool
	keep := false
	defer func() {
		if stop != nil {
			stop()
		}
		if !keep && socket != nil {
			_ = socket.Close()
		}
	}()
	conn, err := amqp.DialConfig(u.String(), amqp.Config{Heartbeat: 10 * time.Second, Locale: "en_US", Dial: func(network, address string) (net.Conn, error) {
		dialer := net.Dialer{Timeout: 3 * time.Second}
		c, err := dialer.DialContext(ctx, network, address)
		if err == nil {
			socket = c
			stop = context.AfterFunc(ctx, func() { _ = c.Close() })
		}
		return c, err
	}})
	if err != nil {
		return nil, err
	}
	ch, err := conn.Channel()
	if err != nil {
		return nil, err
	}
	if err := ch.Confirm(false); err != nil {
		return nil, err
	}
	keep = true
	return &publisherLink{
		socket: socket, channel: ch,
		confirms: ch.NotifyPublish(make(chan amqp.Confirmation, 1)),
		returns:  ch.NotifyReturn(make(chan amqp.Return, 1)),
		closed:   ch.NotifyClose(make(chan *amqp.Error, 1)),
	}, nil
}

func (r *RabbitMQ) Publish(ctx context.Context, event notification.Event) error {
	body, err := notification.EncodeEvent(event)
	if err != nil {
		return &notification.PublishError{Code: "INTERNAL_ERROR"}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if r.link != nil && r.link.channel.IsClosed() {
		r.closeLink()
	}
	if r.link == nil {
		link, err := r.connect(ctx)
		if err != nil {
			return &notification.PublishError{Code: "CONNECTION_ERROR"}
		}
		r.link = link
	}
	link := r.link
	stop := context.AfterFunc(ctx, func() { _ = link.socket.Close() })
	err = link.publish(ctx, event, body)
	if !stop() || err != nil {
		// A reply from a failed attempt must not be read by the next publish.
		r.closeLink()
	}
	return err
}

func (link *publisherLink) publish(ctx context.Context, event notification.Event, body []byte) error {
	if err := link.channel.PublishWithContext(ctx, exchangeName, routingKey, true, false, amqp.Publishing{
		Headers:     amqp.Table{"schemaVersion": int32(event.SchemaVersion), "generation": event.Generation},
		ContentType: "application/json", DeliveryMode: amqp.Persistent, MessageId: event.EventID, Type: event.EventType, Timestamp: time.Now().UTC(), Body: body,
	}); err != nil {
		return &notification.PublishError{Code: "CONNECTION_ERROR"}
	}
	timer := time.NewTimer(12 * time.Second)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return &notification.PublishError{Code: "CONFIRM_TIMEOUT"}
	case <-timer.C:
		return &notification.PublishError{Code: "CONFIRM_TIMEOUT"}
	case <-link.closed:
		return &notification.PublishError{Code: "CONNECTION_ERROR"}
	case confirmation, ok := <-link.confirms:
		if !ok {
			return &notification.PublishError{Code: "CONNECTION_ERROR"}
		}
		if !confirmation.Ack {
			return &notification.PublishError{Code: "PUBLISH_NACK"}
		}
		// RabbitMQ sends a mandatory return before the corresponding confirm.
		select {
		case _, ok := <-link.returns:
			if ok {
				return &notification.PublishError{Code: "UNROUTABLE"}
			}
		default:
		}
		return nil
	}
}
