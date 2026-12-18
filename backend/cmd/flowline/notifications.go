package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/auxiliaryredis"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	consumermq "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/rabbitmq/consumer"
	publishermq "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/rabbitmq/publisher"
	notificationconsumer "github.com/ddj666/flowline-showcase/backend/internal/notification/consumer"
	outbox "github.com/ddj666/flowline-showcase/backend/internal/notification/publisher"
	"gorm.io/gorm"
)

type notificationLoop struct {
	role string
	run  func(context.Context) error
}

func runNotifications(command string, args []string) int {
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	defaultProfile := ""
	if command == "consume-notifications" {
		defaultProfile = os.Getenv("FLOWLINE_CONSUMER_ENV_FILE")
	}
	envFile := flags.String("env-file", defaultProfile, "explicit notification environment file")
	stopFile := flags.String("stop-file", "", "optional local shutdown request file")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	profile, err := worker.ReadNotificationProfile(*envFile)
	if err != nil {
		slog.Error("notification configuration invalid", "error", err)
		return 2
	}
	publish, consume := command != "consume-notifications", command != "publish-notifications"
	var publisher, consumer worker.Config
	if publish {
		publisher, err = profile.Publisher()
		if err != nil {
			slog.Error("notification configuration invalid", "role", "publisher", "error", err)
			return 2
		}
	}
	if consume {
		consumer, err = profile.Consumer()
		if err != nil {
			slog.Error("notification configuration invalid", "role", "consumer", "error", err)
			return 2
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *stopFile != "" {
		go watchStopRequest(ctx, *stopFile, stop)
	}
	var loops []notificationLoop
	if publish {
		loop, closePublisher, err := prepareNotificationPublisher(ctx, publisher)
		if err != nil {
			slog.Error("notification initialization failed", "role", "publisher", "error", err)
			return 1
		}
		defer closePublisher()
		loops = append(loops, loop)
	}
	if consume {
		consumerLoops, closeConsumer, err := prepareNotificationConsumer(ctx, consumer, profile)
		if err != nil {
			slog.Error("notification initialization failed", "role", "consumer", "error", err)
			if command == "consume-notifications" {
				return 2
			}
			return 1
		}
		defer closeConsumer()
		loops = append(loops, consumerLoops...)
	}
	if err := runNotificationLoops(ctx, loops); err != nil {
		slog.Error("notification worker stopped unexpectedly", "error", err)
		return 1
	}
	return 0
}

func runNotificationLoops(parent context.Context, loops []notificationLoop) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	var running sync.WaitGroup
	var failure sync.Once
	var runErr error
	for _, loop := range loops {
		running.Go(func() {
			if ctx.Err() != nil {
				return
			}
			slog.Info("notification loop started", "role", loop.role)
			err := loop.run(ctx)
			if ctx.Err() == nil {
				failure.Do(func() {
					if err == nil {
						err = errors.New("loop returned before shutdown")
					}
					runErr = fmt.Errorf("%s notification loop: %w", loop.role, err)
					cancel()
				})
			}
			slog.Info("notification loop stopped", "role", loop.role)
		})
	}
	running.Wait()
	return runErr
}

func prepareNotificationPublisher(ctx context.Context, cfg worker.Config) (notificationLoop, func(), error) {
	orm, db, err := openNotificationDatabase(ctx, cfg, nil)
	if err != nil {
		return notificationLoop{}, nil, err
	}
	store, err := outbox.NewStore(orm)
	if err != nil {
		_ = db.Close()
		return notificationLoop{}, nil, err
	}
	transport := publishermq.NewRabbitMQ(cfg)
	loop := notificationLoop{"publisher", func(ctx context.Context) error {
		return outbox.Run(ctx, store, transport, time.Second)
	}}
	return loop, func() { transport.Close(); _ = db.Close() }, nil
}

func prepareNotificationConsumer(ctx context.Context, cfg worker.Config, profile worker.NotificationProfile) ([]notificationLoop, func(), error) {
	orm, db, err := openNotificationDatabase(ctx, cfg, database.CheckNotificationConsumerSchema)
	if err != nil {
		return nil, nil, err
	}
	store, err := notificationconsumer.NewStore(orm)
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	redisConfig, deployment, enabled, err := profile.ConsumerRedis()
	var auxiliary *auxiliaryredis.Store
	if err != nil {
		slog.Warn("notification stream disabled", "role", "consumer", "error", err)
	} else if enabled {
		auxiliary = auxiliaryredis.New(redisConfig)
		channel := auxiliaryredis.NotificationChannel(deployment)
		store = store.WithNotificationHints(func(ctx context.Context, hint notification.Hint) error {
			return auxiliary.PublishNotification(ctx, channel, hint)
		})
	}
	transport := consumermq.NewRabbitMQ(cfg)
	return []notificationLoop{
		{"consumer", func(ctx context.Context) error { return consumermq.Run(ctx, store, transport) }},
		{"retry", func(ctx context.Context) error { store.RunRetries(ctx); return nil }},
	}, func() {
		if auxiliary != nil {
			_ = auxiliary.Close()
		}
		_ = db.Close()
	}, nil
}

func openNotificationDatabase(ctx context.Context, cfg worker.Config, check func(*gorm.DB) error) (*gorm.DB, *sql.DB, error) {
	orm, db, err := database.Open(cfg.DB)
	if err != nil {
		return nil, nil, err
	}
	readyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	readyDB := orm.WithContext(readyCtx)
	if err = checkNotificationSchema(readyDB); err == nil && check != nil {
		err = check(readyDB)
	}
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	return orm, db, nil
}

func checkNotificationSchema(orm *gorm.DB) error {
	var version int64
	var applied bool
	if err := orm.Raw("SELECT version_id,is_applied FROM goose_db_version ORDER BY id DESC LIMIT 1").Row().Scan(&version, &applied); err != nil || !migrations.SupportedSchema(version) || !applied {
		return errors.New("notification migrations are incomplete")
	}
	return nil
}
