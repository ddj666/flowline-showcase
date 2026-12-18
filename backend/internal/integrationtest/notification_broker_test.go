//go:build brokeracceptance

package integrationtest

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	brokerconsumer "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/rabbitmq/consumer"
	brokerpublisher "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/rabbitmq/publisher"
	amqp "github.com/rabbitmq/amqp091-go"
)

type receivedNotification chan notification.Event

func (p receivedNotification) Process(_ context.Context, content []byte) (notification.Outcome, error) {
	event, err := notification.ParseEvent(content)
	if err != nil {
		return notification.Outcome{}, err
	}
	p <- event
	return notification.Outcome{Action: notification.Ack}, nil
}

func TestIsolatedNotificationBroker(t *testing.T) {
	t.Setenv("FLOWLINE_DB_RUNTIME_USER", "")
	port := os.Getenv("FLOWLINE_CODE_BROKER_PORT")
	portNumber, portErr := strconv.Atoi(port)
	user := os.Getenv("FLOWLINE_CODE_BROKER_USER")
	password := os.Getenv("FLOWLINE_CODE_BROKER_PASSWORD")
	if portErr != nil || portNumber < 1024 || portNumber > 65535 || portNumber == 5672 ||
		!strings.HasPrefix(user, "flowline_code_") || len(password) < 30 {
		t.Fatal("run this test only against its disposable RabbitMQ fixture")
	}
	address := url.URL{Scheme: "amqp", Host: net.JoinHostPort("127.0.0.1", port), Path: "/", User: url.UserPassword(user, password)}
	control, err := amqp.Dial(address.String())
	if err != nil {
		t.Fatal("cannot connect to the disposable RabbitMQ fixture")
	}
	defer control.Close()
	channel, err := control.Channel()
	if err != nil {
		t.Fatalf("open topology channel: %v", err)
	}
	defer channel.Close()
	const exchange = "flowline.notifications"
	const queue = "flowline.notifications.v1"
	if err := channel.ExchangeDeclare(exchange, "direct", true, false, false, false, nil); err != nil {
		t.Fatalf("declare fixture exchange: %v", err)
	}
	if _, err := channel.QueueDeclare(queue, true, false, false, false, nil); err != nil {
		t.Fatalf("declare fixture queue: %v", err)
	}
	if err := channel.QueueBind(queue, "notification.v1", exchange, false, nil); err != nil {
		t.Fatalf("bind fixture queue: %v", err)
	}

	profile := filepath.Join(t.TempDir(), ".env.worker")
	env := "FLOWLINE_WORKER_DB_HOST=127.0.0.1\nFLOWLINE_WORKER_DB_PORT=3306\nFLOWLINE_WORKER_DB_NAME=flowline_dev\n" +
		"FLOWLINE_WORKER_DB_USER=flowline_worker\nFLOWLINE_WORKER_DB_PASSWORD=fixture-only\n" +
		fmt.Sprintf("FLOWLINE_AMQP_HOST=127.0.0.1\nFLOWLINE_AMQP_PORT=%s\n", port) +
		fmt.Sprintf("FLOWLINE_PUBLISHER_AMQP_USER=%s\nFLOWLINE_PUBLISHER_AMQP_PASSWORD=%s\n", user, password) +
		fmt.Sprintf("FLOWLINE_CONSUMER_AMQP_USER=%s\nFLOWLINE_CONSUMER_AMQP_PASSWORD=%s\n", user, password)
	if err := os.WriteFile(profile, []byte(env), 0600); err != nil {
		t.Fatal("could not write temporary worker profile")
	}
	workerProfile, err := worker.ReadNotificationProfile(profile)
	if err != nil {
		t.Fatal(err)
	}
	publisherConfig, err := workerProfile.Publisher()
	if err != nil {
		t.Fatalf("load publisher profile: %v", err)
	}
	consumerConfig, err := workerProfile.Consumer()
	if err != nil {
		t.Fatalf("load consumer profile: %v", err)
	}

	publisher := brokerpublisher.NewRabbitMQ(publisherConfig)
	defer publisher.Close()
	ctx, stop := context.WithTimeout(t.Context(), 20*time.Second)
	defer stop()
	received := make(receivedNotification, 2)
	done := make(chan error, 1)
	go func() { done <- brokerconsumer.Run(ctx, received, brokerconsumer.NewRabbitMQ(consumerConfig)) }()
	minute := time.Now().UTC().Truncate(time.Second).Format(time.RFC3339)
	first := notification.Event{
		SchemaVersion: 2, EventID: "00000000-0000-4000-8000-000000000001",
		Generation: "00000000-0000-4000-8000-000000000002", EventType: "task.activated",
		ApplicationID: "00000000-0000-4000-8000-000000000003", TaskID: "00000000-0000-4000-8000-000000000004",
		RecipientID: "user-manager", OccurredAt: minute, SourceApplicationEventID: "00000000-0000-4000-8000-000000000005",
	}
	second := first
	second.EventID = "00000000-0000-4000-8000-000000000006"
	for _, event := range []notification.Event{first, second} {
		if err := publisher.Publish(ctx, event); err != nil {
			t.Fatalf("publish confirmed fixture message: %v", err)
		}
	}
	for _, want := range []notification.Event{first, second} {
		select {
		case got := <-received:
			if got != want {
				t.Fatalf("broker delivered wrong event: got %s want %s", got.EventID, want.EventID)
			}
		case err := <-done:
			t.Fatalf("consumer stopped before delivery: %v", err)
		case <-ctx.Done():
			t.Fatal("timed out awaiting fixture delivery")
		}
	}
	// With prefetch=1, delivery of the second message proves the first was acknowledged.
	stop()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("stop isolated consumer: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("consumer did not stop by the deadline")
	}
	delivery, present, err := channel.Get(queue, true)
	if err != nil || present && delivery.MessageId == first.EventID {
		t.Fatal("first confirmed message was not removed from the queue")
	}
}
