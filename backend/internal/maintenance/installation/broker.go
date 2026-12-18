package installation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

const brokerPublisher = "flowline_notifications_publisher"
const brokerConsumer = "flowline_notifications_consumer"
const vhost = "flowline"

type broker struct {
	request Request
	client  *http.Client
}

func newBroker(r Request) *broker {
	return &broker{request: r, client: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func (b *broker) call(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(b.request.ManagementURL, "/")+"/api/"+path, bytes.NewReader(data))
	if err != nil {
		return 0, nil, err
	}
	req.SetBasicAuth(b.request.BrokerAdminUser, b.request.BrokerAdminPassword)
	req.Header.Set("Content-Type", "application/json")
	response, err := b.client.Do(req)
	if err != nil {
		return 0, nil, errors.New("RabbitMQ management unavailable")
	}
	defer response.Body.Close()
	content, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	return response.StatusCode, content, err
}
func (b *broker) preflight(ctx context.Context) error {
	status, _, err := b.call(ctx, "GET", "overview", nil)
	if err != nil || status != 200 {
		return errors.New("RabbitMQ administrator or management endpoint unavailable")
	}
	for _, path := range []string{"vhosts/" + vhost, "users/" + brokerPublisher, "users/" + brokerConsumer} {
		status, _, err = b.call(ctx, "GET", path, nil)
		if err != nil || status != 404 {
			return errors.New("RabbitMQ target exists or cannot be checked; no installation started")
		}
	}
	return nil
}
func (b *broker) create(ctx context.Context, s *state) error {
	put := func(path string, data any) error {
		status, _, err := b.call(ctx, "PUT", path, data)
		if err != nil || status < 200 || status >= 300 {
			return errors.New("RabbitMQ creation failed; private installation state retained")
		}
		return nil
	}
	if err := b.preflight(ctx); err != nil {
		return err
	}
	if err := put("vhosts/"+vhost, map[string]any{"default_queue_type": "classic"}); err != nil {
		return err
	}
	for name, password := range map[string]string{brokerPublisher: s.BrokerPublisherPassword, brokerConsumer: s.BrokerConsumerPassword} {
		if err := put("users/"+name, map[string]string{"password": password, "tags": ""}); err != nil {
			return err
		}
	}
	permissions := map[string]map[string]string{
		brokerPublisher: {"configure": "^$", "read": "^$", "write": `^flowline\.notifications$`},
		brokerConsumer:  {"configure": "^$", "read": `^flowline\.notifications\.v1$`, "write": `^flowline\.notifications\.quarantine$`},
	}
	for name, p := range permissions {
		if err := put("permissions/"+vhost+"/"+name, p); err != nil {
			return err
		}
	}
	for _, exchange := range []string{"flowline.notifications", "flowline.notifications.quarantine"} {
		if err := put("exchanges/"+vhost+"/"+exchange, map[string]any{"type": "direct", "durable": true, "auto_delete": false, "internal": false, "arguments": map[string]any{}}); err != nil {
			return err
		}
	}
	for _, pair := range [][3]string{{"flowline.notifications", "flowline.notifications.v1", "notification.v1"}, {"flowline.notifications.quarantine", "flowline.notifications.quarantine.v1", "notification.invalid"}} {
		if err := put("queues/"+vhost+"/"+pair[1], map[string]any{"durable": true, "auto_delete": false, "arguments": map[string]any{}}); err != nil {
			return err
		}
		status, _, err := b.call(ctx, "POST", "bindings/"+vhost+"/e/"+pair[0]+"/q/"+pair[1], map[string]any{"routing_key": pair[2], "arguments": map[string]any{}})
		if err != nil || status < 200 || status >= 300 {
			return errors.New("RabbitMQ binding failed")
		}
	}
	for user, password := range map[string]string{brokerPublisher: s.BrokerPublisherPassword, brokerConsumer: s.BrokerConsumerPassword} {
		address := url.URL{Scheme: "amqp", Host: b.request.amqpAddress(), Path: "/" + vhost, User: url.UserPassword(user, password)}
		conn, err := amqp.DialConfig(address.String(), amqp.Config{Dial: amqp.DefaultDial(5 * time.Second), Heartbeat: 10 * time.Second})
		if err != nil {
			return errors.New("RabbitMQ application account login failed")
		}
		_ = conn.Close()
	}
	return nil
}
