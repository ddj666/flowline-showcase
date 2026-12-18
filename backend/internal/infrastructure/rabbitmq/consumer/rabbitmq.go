package consumermq

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"

	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	queueName            = "flowline.notifications.v1"
	quarantineExchange   = "flowline.notifications.quarantine"
	quarantineRoutingKey = "notification.invalid"
)

type Processor interface {
	Process(context.Context, []byte) (notification.Outcome, error)
}

type RabbitMQ struct{ cfg worker.Config }

func NewRabbitMQ(cfg worker.Config) *RabbitMQ { return &RabbitMQ{cfg: cfg} }

// Run consumes with one in-flight delivery and reconnects with bounded delay.
// It never declares topology; the broker account needs read access to the main
// queue and write access to the quarantine exchange only.
func Run(ctx context.Context, processor Processor, transport *RabbitMQ) error {
	if processor == nil || transport == nil {
		return errors.New("notification consumer is not configured")
	}
	backoff := time.Second
	for {
		var subscribedAt time.Time
		err := transport.consume(ctx, processor, func() {
			subscribedAt = time.Now()
			slog.Info("notification consumer subscribed", "role", "consumer")
		})
		if ctx.Err() != nil {
			return nil
		}
		if !subscribedAt.IsZero() && time.Since(subscribedAt) >= time.Minute {
			backoff = time.Second
		}
		slog.Warn("notification consumer disconnected", "role", "consumer", "reason", err, "retryIn", backoff)
		if !wait(ctx, backoff) {
			return nil
		}
		if backoff < 30*time.Second {
			backoff *= 2
			if backoff > 30*time.Second {
				backoff = 30 * time.Second
			}
		}
	}
}

func (r *RabbitMQ) consume(ctx context.Context, processor Processor, onSubscribed func()) error {
	if processor == nil {
		return errors.New("notification consumer processor is required")
	}
	setupCtx, setupCancel := context.WithTimeout(ctx, 10*time.Second)
	defer setupCancel()
	var rawConn net.Conn
	var conn *amqp.Connection
	var ch *amqp.Channel
	var stopSetup func() bool
	var stopParent func() bool
	closeSocket := func() {
		if rawConn != nil {
			_ = rawConn.Close()
		}
	}
	defer func() {
		if stopSetup != nil {
			stopSetup()
		}
		if stopParent != nil {
			stopParent()
		}
		// Close the socket before AMQP Close RPCs so cleanup cannot hang.
		closeSocket()
		if ch != nil {
			_ = ch.Close()
		}
		if conn != nil {
			_ = conn.Close()
		}
	}()

	u := url.URL{
		Scheme: "amqp",
		Host:   net.JoinHostPort(r.cfg.AMQPHost, strconv.Itoa(r.cfg.AMQPPort)),
		Path:   r.cfg.AMQPVirtualHost,
		User:   url.UserPassword(r.cfg.AMQPUser, r.cfg.AMQPPassword),
	}
	conn, err := amqp.DialConfig(u.String(), amqp.Config{
		Heartbeat: 10 * time.Second,
		Locale:    "en_US",
		Dial: func(network, address string) (net.Conn, error) {
			d := net.Dialer{Timeout: 5 * time.Second}
			c, dialErr := d.DialContext(setupCtx, network, address)
			if dialErr != nil {
				return nil, dialErr
			}
			rawConn = c
			stopSetup = closeOnContext(setupCtx, c)
			if err := setupCtx.Err(); err != nil {
				_ = c.Close()
				return nil, err
			}
			return c, nil
		},
	})
	if err != nil {
		return errors.New("notification broker connection failed")
	}
	ch, err = conn.Channel()
	if err != nil {
		return errors.New("notification broker channel failed")
	}
	if err := ch.Qos(1, 0, false); err != nil {
		return errors.New("notification broker qos failed")
	}
	if err := ch.Confirm(false); err != nil {
		return errors.New("notification broker confirm setup failed")
	}
	confirms := ch.NotifyPublish(make(chan amqp.Confirmation, 1))
	returns := ch.NotifyReturn(make(chan amqp.Return, 1))
	closed := ch.NotifyClose(make(chan *amqp.Error, 1))
	canceled := ch.NotifyCancel(make(chan string, 1))
	deliveries, err := ch.Consume(queueName, "flowline-b13-consumer", false, false, false, false, nil)
	if err != nil {
		return errors.New("notification queue consume failed")
	}
	if stopSetup != nil {
		stopSetup()
		stopSetup = nil
	}
	channelCtx, cancelChannel := monitorSubscription(ctx, closed, canceled)
	defer cancelChannel(nil)
	stopParent = closeOnContext(channelCtx, rawConn)
	onSubscribed()

	for {
		select {
		case <-channelCtx.Done():
			return context.Cause(channelCtx)
		case delivery, ok := <-deliveries:
			if !ok {
				return errors.New("notification delivery stream closed")
			}
			err := consumeDelivery(channelCtx, delivery.Body, processor.Process,
				func() error { return acknowledgeWithDeadline(channelCtx, delivery, rawConn) },
				func(qctx context.Context, code string, body []byte) error {
					return publishQuarantine(qctx, ch, confirms, returns, code, body, closeSocket)
				})
			if err != nil {
				if channelCtx.Err() != nil {
					return context.Cause(channelCtx)
				}
				return err
			}
		}
	}
}

func monitorSubscription(ctx context.Context, closed <-chan *amqp.Error, canceled <-chan string) (context.Context, context.CancelCauseFunc) {
	subscription, cancel := context.WithCancelCause(ctx)
	go func() {
		select {
		case <-subscription.Done():
		case <-closed:
			cancel(errors.New("notification broker channel closed"))
		case _, ok := <-canceled:
			if ok {
				cancel(errors.New("notification broker canceled subscription"))
			} else {
				cancel(errors.New("notification broker channel closed"))
			}
		}
	}()
	return subscription, cancel
}

type deliveryProcessor func(context.Context, []byte) (notification.Outcome, error)
type acknowledgeFunc func() error
type quarantineFunc func(context.Context, string, []byte) error

// consumeDelivery is the settlement seam used by live acceptance tests to
// force an acknowledgement loss after the database transaction has committed.
func consumeDelivery(ctx context.Context, raw []byte, process deliveryProcessor, ack acknowledgeFunc, quarantine quarantineFunc) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	outcome, err := process(ctx, raw)
	if err != nil {
		if errors.Is(err, notification.ErrStorageUnavailable) {
			return notification.ErrStorageUnavailable
		}
		return errors.New("notification processing failed")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	switch outcome.Action {
	case notification.Ack, notification.Retry:
		// Retry 已提交至 MySQL，确认后可立即接受下一条投递。
	case notification.Quarantine:
		if err := quarantine(ctx, outcome.Code, raw); err != nil {
			return errors.New("notification quarantine publish failed")
		}
	default:
		return errors.New("notification processor returned invalid action")
	}
	if err := ack(); err != nil {
		return errors.New("notification acknowledgement failed")
	}
	return nil
}

func acknowledgeWithDeadline(ctx context.Context, delivery amqp.Delivery, conn net.Conn) error {
	ackCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stop := closeOnContext(ackCtx, conn)
	defer stop()
	if err := ackCtx.Err(); err != nil {
		return err
	}
	err := delivery.Ack(false)
	if ackCtx.Err() != nil {
		return ackCtx.Err()
	}
	return err
}

func closeOnContext(ctx context.Context, conn net.Conn) func() bool {
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	if ctx.Err() != nil {
		_ = conn.Close()
	}
	return stop
}

func publishQuarantine(ctx context.Context, ch *amqp.Channel, confirms <-chan amqp.Confirmation, returns <-chan amqp.Return, code string, raw []byte, closeSocket func()) error {
	digest := sha256.Sum256(raw)
	body, err := json.Marshal(map[string]string{
		"errorCode":           code,
		"messageDigestSHA256": hex.EncodeToString(digest[:]),
	})
	if err != nil {
		return errors.New("notification quarantine encoding failed")
	}
	publishCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stopCancel := context.AfterFunc(publishCtx, closeSocket)
	defer stopCancel()
	if err := ch.PublishWithContext(publishCtx, quarantineExchange, quarantineRoutingKey, true, false, amqp.Publishing{
		ContentType:  "application/json",
		DeliveryMode: amqp.Persistent,
		Type:         "notification.quarantined",
		Timestamp:    time.Now().UTC(),
		Body:         body,
	}); err != nil {
		return errors.New("notification quarantine publish failed")
	}
	timer := time.NewTimer(12 * time.Second)
	defer timer.Stop()
	select {
	case <-publishCtx.Done():
		return errors.New("notification quarantine confirmation timeout")
	case <-timer.C:
		return errors.New("notification quarantine confirmation timeout")
	case returned := <-returns:
		if returned.ReplyCode != 0 {
			return errors.New("notification quarantine route unavailable")
		}
		select {
		case confirmation := <-confirms:
			if !confirmation.Ack {
				return errors.New("notification quarantine publish rejected")
			}
			return nil
		case <-publishCtx.Done():
			return errors.New("notification quarantine confirmation timeout")
		}
	case confirmation := <-confirms:
		if !confirmation.Ack {
			return errors.New("notification quarantine publish rejected")
		}
		select {
		case <-returns:
			return errors.New("notification quarantine route unavailable")
		default:
			return nil
		}
	}
}

func wait(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
