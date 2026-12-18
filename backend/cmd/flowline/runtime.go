package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/bootstrap"
	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/auxiliaryredis"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/lifecycle"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/logging"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/sessionredis"
	notificationlive "github.com/ddj666/flowline-showcase/backend/internal/notification/live"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/application"
	"github.com/ddj666/flowline-showcase/backend/internal/statistics"

	"gorm.io/gorm"
)

func runAPI(args []string) int {
	flags := flag.NewFlagSet("api", flag.ContinueOnError)
	envFile := flags.String("env-file", "", "path to a local ignored environment file")
	stopFile := flags.String("stop-file", "", "optional local shutdown request file")
	workerProfile := flags.String("check-local-targets", "", "report non-secret startup targets using this worker profile")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if *workerProfile != "" {
		if *stopFile != "" {
			fmt.Fprintln(os.Stderr, "--check-local-targets cannot be combined with --stop-file")
			return 2
		}
		if err := writeLocalTargets(os.Stdout, *envFile, *workerProfile); err != nil {
			slog.Error("local target check failed", "error", err.Error())
			return 1
		}
		return 0
	}
	if err := serveAPI(context.Background(), *envFile, *stopFile); err != nil {
		slog.Error("api process failed", "error", err.Error())
		return 1
	}
	return 0
}

// writeLocalTargets uses the same profile loaders as the services and reports only connection targets.
func writeLocalTargets(output io.Writer, apiProfile, workerProfile string) error {
	api, err := loadAPIConfig(apiProfile)
	if err != nil {
		return err
	}
	profile, err := worker.ReadNotificationProfile(workerProfile)
	if err != nil {
		return err
	}
	publisher, err := profile.Publisher()
	if err != nil {
		return err
	}
	if _, err := profile.Consumer(); err != nil {
		return err
	}
	apiAddress := config.DatabaseAddress(api.DBHost, api.DBPort)
	if api.DBName != publisher.DB.DBName || !strings.EqualFold(apiAddress, publisher.DB.Addr) {
		return errors.New("API and notification programs must use the same database target")
	}
	apiHost, _, _ := net.SplitHostPort(apiAddress)
	_, httpPort, err := net.SplitHostPort(api.HTTPAddr)
	if err != nil {
		return errors.New("API listener address is invalid")
	}
	return json.NewEncoder(output).Encode(map[string]any{
		"httpPort":  httpPort,
		"mySqlHost": apiHost,
		"mySqlPort": api.DBPort,
		"amqpHost":  publisher.AMQPHost,
		"amqpPort":  publisher.AMQPPort,
	})
}

func loadAPIConfig(envFile string) (config.Config, error) {
	if envFile == "" {
		return config.Config{}, errors.New("choose the API profile with --env-file")
	}
	cfg, err := config.Load(envFile, "runtime")
	if err != nil || len(cfg.ApprovalSigningKey) != 32 || len(cfg.AccessSigningKey) != 32 {
		return config.Config{}, errors.New("configuration rejected")
	}
	return cfg, nil
}

func serveAPI(ctx context.Context, envFile, stopFile string) error {
	cfg, err := loadAPIConfig(envFile)
	if err != nil {
		return err
	}
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	if stopFile != "" {
		go watchStopRequest(ctx, stopFile, stop)
	}
	if err := os.MkdirAll(filepath.Dir(cfg.LogPath), 0700); err != nil {
		return errors.New("log destination unavailable")
	}
	logFile, err := os.OpenFile(cfg.LogPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return errors.New("log destination unavailable")
	}
	defer logFile.Close()
	logger := slog.New(logging.NewJSONHandler(logFile))
	slog.SetDefault(logger)
	orm, pool, err := database.Open(cfg.MySQLConfig())
	if err != nil {
		return err
	}
	defer pool.Close()
	checkCtx, cancelCheck := context.WithTimeout(ctx, 5*time.Second)
	err = database.CheckReady(checkCtx, pool)
	cancelCheck()
	if err != nil {
		return errors.New("database is not ready; verify the configured database was initialized")
	}
	var resetPool *sql.DB
	if cfg.ResetEnabled {
		_, resetPool, err = database.Open(cfg.ResetMySQLConfig())
		if err != nil {
			logger.Warn("development reset database is unavailable; reset requests will fail", "error", err.Error())
		}
		if resetPool != nil {
			defer resetPool.Close()
		}
	}
	options := bootstrap.Options{
		ApprovalKey: cfg.ApprovalSigningKey, AccessKey: cfg.AccessSigningKey, FrontendOrigin: cfg.FrontendOrigin, ResetEnabled: cfg.ResetEnabled, ResetDB: resetPool, DemoPassword: cfg.DemoPassword,
	}
	if cfg.ResetEnabled {
		options.ResetWriteLock = func(writeCtx context.Context) (*gorm.DB, func(), error) {
			return lifecycle.LockDatabaseWrite(writeCtx, envFile, resetPool)
		}
	}
	var stopStream func()
	if cfg.Redis.Address != "" {
		store := sessionredis.New(cfg.Redis, cfg.DeploymentID)
		defer store.Close()
		options.LoginLimiter, options.RedisPing, options.RefreshStore = store, store.Ping, store
		if cfg.StatisticsCacheEnabled || cfg.PreviewContextEnabled || cfg.NotificationStreamEnabled {
			auxiliary := auxiliaryredis.New(cfg.Redis)
			defer auxiliary.Close()
			if cfg.StatisticsCacheEnabled {
				options.StatisticsCache = statistics.NewOverviewCache(auxiliary, cfg.DeploymentID)
			}
			if cfg.PreviewContextEnabled {
				options.PreviewContexts = application.NewPreviewContexts(auxiliary, cfg.DeploymentID)
			}
			if cfg.NotificationStreamEnabled {
				hub := &notificationlive.Hub{}
				streamCtx, cancel := context.WithCancel(ctx)
				stopStream = func() { hub.Close(); cancel() }
				defer stopStream()
				options.NotificationStream = hub
				go hub.Run(streamCtx, auxiliary, auxiliaryredis.NotificationChannel(cfg.DeploymentID))
			}
		}
	}
	handler, err := bootstrap.NewHTTP(orm, options)
	if err != nil {
		return errors.New("http dependencies could not be assembled")
	}
	return listen(ctx, cfg.HTTPAddr, handler, stopStream)
}

func listen(ctx context.Context, addr string, handler http.Handler, stopStream func()) error {
	server := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return errors.New("http listener could not start")
	}
	slog.Info("http server started", "address", addr)
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	if err := serveHTTP(ctx, server, listener, signals, 10*time.Second, stopStream); err != nil {
		slog.Error("http server stopped", "error", err.Error())
		return err
	}
	return nil
}

func serveHTTP(ctx context.Context, server *http.Server, listener net.Listener, signals <-chan os.Signal, shutdownTimeout time.Duration, stopStream func()) error {
	serveErrors := make(chan error, 1)
	go func() { serveErrors <- server.Serve(listener) }()
	select {
	case <-ctx.Done():
	case <-signals:
	case err := <-serveErrors:
		if !errors.Is(err, http.ErrServerClosed) {
			_ = listener.Close()
			return errors.New("http server stopped unexpectedly")
		}
		return nil
	}
	if stopStream != nil {
		stopStream()
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		_ = server.Close()
		return errors.New("http server graceful shutdown timed out")
	}
	if err := <-serveErrors; !errors.Is(err, http.ErrServerClosed) {
		return errors.New("http server shutdown failed")
	}
	return nil
}

func watchStopRequest(ctx context.Context, path string, stop context.CancelFunc) {
	timer := time.NewTicker(250 * time.Millisecond)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				stop()
				return
			}
		}
	}
}
