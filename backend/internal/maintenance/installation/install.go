// 全新环境安装编排，保留检查点和失败状态，不升级或重置已有资源。
package installation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/lifecycle"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/seed"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
)

type credential struct {
	User     string `json:"user"`
	Password string `json:"password"`
}

type state struct {
	Phase                   string                `json:"phase"`
	Status                  string                `json:"status"`
	ServerUUID              string                `json:"serverUuid"`
	Accounts                map[string]credential `json:"accounts"`
	SigningKey              string                `json:"signingKey"`
	AccessSigningKey        string                `json:"accessSigningKey"`
	DeploymentID            string                `json:"deploymentId"`
	DemoPassword            string                `json:"demoPassword"`
	BrokerPublisherPassword string                `json:"brokerPublisherPassword"`
	BrokerConsumerPassword  string                `json:"brokerConsumerPassword"`
}

// Receipt 是安装成功回执，写入 ready.json 记录这次安装的结果。
type Receipt struct {
	PermissionsApplied bool     `json:"permissionsApplied,omitempty"`
	Completed          bool     `json:"completed"`
	SchemaVersion      int      `json:"schemaVersion"`
	DatabaseName       string   `json:"databaseName"`
	MySQLPort          int      `json:"mysqlPort"`
	ServerUUID         string   `json:"expectedServerUuid"`
	CompletedAt        string   `json:"completedAtUtc"`
	Accounts           []string `json:"accounts"`
	BrokerReady        bool     `json:"brokerReady"`
}

func cleanDir(s string) string { return strings.ToLower(strings.TrimRight(filepath.ToSlash(s), "/")) }

// Run installs only absent resources. It never upgrades, resets, or repairs an existing environment.
func Run(ctx context.Context, r Request) (receipt Receipt, err error) {
	r = r.withDefaults()
	if err = r.Validate(); err != nil {
		return receipt, err
	}
	t := r.target()
	schema := r.DatabaseName
	// 拒绝继承任何应用环境变量：进程环境优先于配置文件，安装必须从干净环境开始，避免误连既有实例。
	for _, entry := range os.Environ() {
		key := strings.SplitN(entry, "=", 2)[0]
		for _, prefix := range []string{"FLOWLINE_DB_", "FLOWLINE_WORKER_DB_", "FLOWLINE_PUBLISHER_", "FLOWLINE_CONSUMER_", "FLOWLINE_REPLAY_", "FLOWLINE_AMQP_", "FLOWLINE_APPROVAL_", "FLOWLINE_DEMO_", "FLOWLINE_DEV_", "FLOWLINE_HTTP_", "FLOWLINE_LOG_"} {
			if strings.HasPrefix(key, prefix) {
				return receipt, errors.New("inherited application settings must be cleared; use the initialization wrapper")
			}
		}
	}
	statePath := filepath.Join(r.OutputRoot, "logs", "installation", "state.json")
	// 任一安装产物已存在即中止：保证只安装缺失资源，且绝不覆盖旧密钥/配置。旧格式的配置文件也算已安装。
	for _, name := range []string{APIProfile, WorkerProfile, ".env.b02", ".env.publisher", ".env.consumer", ".env.replay", "logs/installation/state.json", "logs/notification-enable/ready.json"} {
		if _, e := os.Lstat(filepath.Join(r.OutputRoot, filepath.FromSlash(name))); !errors.Is(e, os.ErrNotExist) {
			return receipt, errors.New("local installation files already exist or cannot be inspected; no resources changed")
		}
	}
	root, pool, e := database.Open(mysqlConfig(r.MySQLPort, "root", r.AdminPassword, ""))
	if e != nil {
		return receipt, errors.New("administrator database initialization failed")
	}
	defer pool.Close()
	var version, dir, uuid, currentUser string
	var port int
	var partial bool
	if e = root.WithContext(ctx).Raw("SELECT VERSION(),@@port,@@datadir,@@server_uuid,CURRENT_USER(),@@partial_revokes").Row().Scan(&version, &port, &dir, &uuid, &currentUser, &partial); e != nil {
		return receipt, errors.New("MySQL administrator preflight failed")
	}
	// 核对 MySQL 大版本、端口、数据目录与 root 身份，确保操作的是目标实例。
	// root 的主机部分不限定：容器里的 MySQL 看到的宿主机地址不是 127.0.0.1。
	if !strings.HasPrefix(version, "9.") || port != r.MySQLPort || !strings.HasPrefix(currentUser, "root@") || (r.ExpectedDataDir != "" && cleanDir(dir) != cleanDir(r.ExpectedDataDir)) {
		return receipt, errors.New("MySQL identity does not match the requested fresh environment")
	}
	unlockDatabase, lockErr := database.AcquireInstallationLock(ctx, pool, schema)
	if lockErr != nil {
		return receipt, lockErr
	}
	defer unlockDatabase()
	// 目标库已存在则中止：安装器绝不覆盖、升级或复用既有数据库。
	var count int
	if e = root.WithContext(ctx).Raw("SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name=?", schema).Row().Scan(&count); e != nil || count != 0 {
		return receipt, errors.New("target database already exists or cannot be inspected; no resources changed")
	}
	// 任一待建账号已存在同样中止，避免生成的密码与既有账号不一致。
	for _, role := range roles {
		if e = root.WithContext(ctx).Raw("SELECT COUNT(*) FROM mysql.user WHERE User=?", users[role]).Row().Scan(&count); e != nil || count != 0 {
			return receipt, errors.New("target account already exists or cannot be inspected; no resources changed")
		}
	}
	b := newBroker(r)
	if e = b.preflight(ctx); e != nil {
		return receipt, e
	}
	if e = os.MkdirAll(r.OutputRoot, 0700); e != nil {
		return receipt, errors.New("installation output unavailable")
	}
	// 输出目录独占锁：并发安装会在这里直接失败，避免互相覆盖产物。
	lockPath := filepath.Join(r.OutputRoot, ".initialize.lock")
	lock, e := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return receipt, errors.New("another installation owns the output directory")
	}
	_ = lock.Close()
	defer os.Remove(lockPath)
	// Windows 上另取本地启停锁，避免安装与启停脚本同时操作；其他平台没有启停脚本，
	// 互斥由上面的 .initialize.lock 和 MySQL 安装锁保证。
	if runtime.GOOS == "windows" {
		unlock, lockErr := lifecycle.Lock(r.OutputRoot)
		if lockErr != nil {
			return receipt, errors.New("another installation operation is active")
		}
		defer unlock()
	}
	// 初始 state 以 O_EXCL 落盘（内含全部随机口令），后续阶段只做原子覆盖。
	s := state{Phase: "configuration", Status: "in-progress", ServerUUID: uuid, Accounts: map[string]credential{}}
	for _, role := range roles {
		password, e := accountSecret()
		if e != nil {
			return receipt, e
		}
		s.Accounts[role] = credential{User: users[role], Password: password}
	}
	for _, dest := range []*string{&s.SigningKey, &s.AccessSigningKey, &s.BrokerPublisherPassword, &s.BrokerConsumerPassword} {
		*dest, e = secret()
		if e != nil {
			return receipt, e
		}
	}
	deploymentSecret, e := secret()
	if e != nil {
		return receipt, e
	}
	s.DeploymentID = "local-" + deploymentSecret[:32]
	s.DemoPassword, e = secret()
	if e != nil {
		return receipt, e
	}
	s.DemoPassword = "Aa1_" + s.DemoPassword[:12]
	data, _ := json.MarshalIndent(s, "", "  ")
	if e = privateWrite(statePath, data, true); e != nil {
		return receipt, errors.New("private installation state could not be saved")
	}
	// 无论成功失败都回写 state：成功 complete、失败 failed，保留现场供人工判断。
	defer func() {
		if err != nil {
			s.Status = "failed"
		} else {
			s.Status = "complete"
		}
		data, _ := json.MarshalIndent(s, "", "  ")
		if e := privateWrite(statePath, data, false); e != nil && err == nil {
			err = errors.New("final installation state could not be saved")
		}
	}()
	// fail 把当前阶段写入 state 并返回统一错误，提示不要盲目重跑或清理。
	fail := func(phase string) error {
		s.Phase = phase
		return fmt.Errorf("initialization stopped at %s; private state retained, do not rerun or clean up blindly", phase)
	}
	// checkpoint 保存最近完成的安装操作，供失败后定位停止位置。
	checkpoint := func(phase string) error {
		s.Phase = phase
		data, _ := json.MarshalIndent(s, "", "  ")
		if e := privateWrite(statePath, data, false); e != nil {
			return fail("state-checkpoint")
		}
		return nil
	}
	if e = writeConfigs(r, s); e != nil {
		return receipt, fail("configuration")
	}
	if e = checkpoint("database-and-accounts"); e != nil {
		return receipt, e
	}
	if e = root.WithContext(ctx).Exec("CREATE DATABASE `" + schema + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci").Error; e != nil {
		return receipt, fail(s.Phase)
	}
	for _, role := range roles {
		if e = root.WithContext(ctx).Exec("CREATE USER " + t.account(role) + " IDENTIFIED BY '" + s.Accounts[role].Password + "'").Error; e != nil {
			return receipt, fail(s.Phase)
		}
	}
	// 先只给迁移账号授权，待迁移建好表后再补齐 runtime 和 worker 的授权。
	for _, statement := range t.migrationGrants(partial) {
		if e = root.WithContext(ctx).Exec(statement).Error; e != nil {
			return receipt, fail(s.Phase)
		}
	}
	if e = checkpoint("migration"); e != nil {
		return receipt, e
	}
	migrator := s.Accounts["migration"]
	_, migrationPool, e := database.Open(mysqlConfig(port, migrator.User, migrator.Password, schema))
	if e != nil {
		return receipt, fail(s.Phase)
	}
	defer migrationPool.Close()
	if e = migrations.InstallFresh(ctx, migrationPool, migrations.SessionUpgradeTarget{ServerUUID: uuid, Database: schema}); e != nil {
		return receipt, fail(s.Phase)
	}
	if e = checkpoint("permissions"); e != nil {
		return receipt, e
	}
	for _, statement := range t.applicationGrants() {
		if e = root.WithContext(ctx).Exec(statement).Error; e != nil {
			return receipt, fail(s.Phase)
		}
	}
	if e = checkpoint("seed"); e != nil {
		return receipt, e
	}
	// 种子数据由迁移账号写入。
	if e = seed.Apply(ctx, migrationPool, s.DemoPassword); e != nil {
		return receipt, fail(s.Phase)
	}
	if e = checkpoint("database-verification"); e != nil {
		return receipt, e
	}
	cfg, e := config.Load(filepath.Join(r.OutputRoot, APIProfile), "runtime")
	if e != nil {
		return receipt, fail(s.Phase)
	}
	_, runtimePool, e := database.Open(cfg.MySQLConfig())
	if e != nil {
		return receipt, fail(s.Phase)
	}
	defer runtimePool.Close()
	// 用与线上完全相同的 CheckReady 自检，确保安装产物可以直接启动。
	if e = database.CheckReady(ctx, runtimePool); e != nil {
		return receipt, fail(s.Phase)
	}
	workerProfile, e := worker.ReadNotificationProfile(filepath.Join(r.OutputRoot, WorkerProfile))
	if e != nil {
		return receipt, fail(s.Phase)
	}
	if _, e = workerProfile.Publisher(); e != nil {
		return receipt, fail(s.Phase)
	}
	if _, e = workerProfile.Consumer(); e != nil {
		return receipt, fail(s.Phase)
	}
	workerDB, e := workerProfile.Replay()
	if e != nil {
		return receipt, fail(s.Phase)
	}
	workerORM, workerPool, e := database.Open(workerDB)
	if e != nil {
		return receipt, fail(s.Phase)
	}
	seen, e := mysqlrepo.ReadEnvironmentGeneration(workerORM.WithContext(ctx))
	_ = workerPool.Close()
	if e != nil || seen == "" {
		return receipt, fail(s.Phase)
	}
	if e = checkpoint("rabbitmq"); e != nil {
		return receipt, e
	}
	if e = b.create(ctx, &s); e != nil {
		return receipt, fail(s.Phase)
	}
	s.Phase = "ready"
	s.Status = "complete"
	data, _ = json.MarshalIndent(s, "", "  ")
	if e = privateWrite(statePath, data, false); e != nil {
		return receipt, fail("completion-state")
	}
	receipt = Receipt{Completed: true, SchemaVersion: migrations.CurrentSchema, PermissionsApplied: true, DatabaseName: schema, MySQLPort: port, ServerUUID: uuid, CompletedAt: time.Now().UTC().Format(time.RFC3339Nano), BrokerReady: true, Accounts: []string{users["migration"], users["runtime"], users["worker"]}}
	data, _ = json.MarshalIndent(receipt, "", "  ")
	// 回执独占写入：已存在即视为安装冲突，防止覆盖历史成功记录。
	if e = privateWrite(filepath.Join(r.OutputRoot, "logs", "notification-enable", "ready.json"), data, true); e != nil {
		return Receipt{}, fail("completion-receipt")
	}
	return receipt, nil
}
