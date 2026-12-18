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
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/lifecycle"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/consistency"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/installation"
	maintenance "github.com/ddj666/flowline-showcase/backend/internal/maintenance/users"
	notificationreplay "github.com/ddj666/flowline-showcase/backend/internal/notification/replay"

	"github.com/go-sql-driver/mysql"
)

func runInitialize(args []string) int {
	input, output, stderr := os.Stdin, os.Stdout, os.Stderr
	f := flag.NewFlagSet("initialize", flag.ContinueOnError)
	f.SetOutput(stderr)
	apply := f.Bool("apply", false, "initialize a new environment using private JSON on stdin")
	if code, ok := parseFlags(f, args); !ok {
		return code
	}
	if f.NArg() != 0 {
		return 2
	}
	if !*apply {
		fmt.Fprintln(output, "Preview only: preflight, new database/accounts, Goose migration, complete grants, private configuration, seed, RabbitMQ topology, readiness. Existing resources are never upgraded or overwritten. Use scripts/Initialize-LocalEnvironment.ps1 -Apply for a fresh installation.")
		return 0
	}
	request := installation.Request{HTTPPort: installation.DefaultHTTPPort}
	decoder := json.NewDecoder(io.LimitReader(input, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		fmt.Fprintln(stderr, "Invalid private initialization request.")
		return 2
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		fmt.Fprintln(stderr, "Unexpected extra initialization input.")
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	receipt, err := installation.Run(ctx, request)
	if err != nil {
		fmt.Fprintln(stderr, err.Error())
		return 1
	}
	if err = json.NewEncoder(output).Encode(receipt); err != nil {
		return 1
	}
	return 0
}

func runDemo(args []string) int {
	flags := flag.NewFlagSet("demo", flag.ContinueOnError)
	envFile := flags.String("env-file", "", "path to a local ignored environment file")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if err := maintainDemoUser(*envFile, flags.Args()); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		return 1
	}
	return 0
}

func maintainDemoUser(envFile string, args []string) error {
	if len(args) == 0 || args[0] != "maintain-user" {
		return errors.New("usage: flowline demo [--env-file PATH] maintain-user [options]")
	}
	change, apply, err := parseUserChange(args[1:])
	if err != nil {
		return err
	}
	cfg, err := config.Load(envFile, "migration")
	if err != nil {
		return errors.New("configuration rejected")
	}
	orm, pool, err := database.Open(cfg.MySQLConfig())
	if err != nil {
		return errors.New("database connection setup failed")
	}
	defer pool.Close()
	pool.SetMaxOpenConns(1)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := verifyDatabaseScope(ctx, pool, cfg.DBName, cfg.DBUser); err != nil {
		return err
	}
	if apply {
		locked, unlock, err := lifecycle.LockDatabaseWrite(ctx, envFile, pool)
		if err != nil {
			return err
		}
		defer unlock()
		orm = locked
	}
	result, err := maintenance.ApplyUserChange(ctx, orm, change, apply)
	if err != nil {
		switch {
		case errors.Is(err, maintenance.ErrRevisionConflict):
			return errors.New("account changed since preview; refresh revisions and preview again")
		case errors.Is(err, maintenance.ErrApprovalImpactChanged):
			printUserResult(result)
			return errors.New("审批影响尚未确认或清单已变化。请核对上面的清单，使用最新的 --expected-approval-impact 重试。")
		case errors.Is(err, maintenance.ErrInvalidChange):
			return errors.New("invalid account change or qualification/manager reference")
		default:
			return errors.New("account maintenance failed; transaction was rolled back where possible")
		}
	}
	if apply {
		slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
		slog.Info("demo account maintenance applied", "user_id", result.UserID, "changed", result.Changed, "auth_revision", result.AuthRevision, "manager_relation_revision", result.ManagerRelationRevision)
	} else {
		fmt.Println("PREVIEW only; no database changes were made.")
	}
	printUserResult(result)
	_ = os.Stdout.Sync()
	return nil
}

func printUserResult(result maintenance.UserResult) {
	fmt.Printf("user=%s active=%t qualifications=%s manager=%s auth_revision=%d manager_relation_revision=%d expected_auth_revision=%d expected_manager_relation_revision=%d proposed_auth_revision=%d proposed_manager_relation_revision=%d changed=%s applied=%t\n",
		result.UserID, result.Active, strings.Join(result.Qualifications, ","), result.ManagerID,
		result.AuthRevision, result.ManagerRelationRevision, result.ObservedAuthRevision, result.ObservedManagerRelationRevision,
		result.ProposedAuthRevision, result.ProposedManagerRelationRevision, strings.Join(result.Changed, ","), result.Applied)
	if result.AffectedApprovalSteps != nil {
		fmt.Printf("受影响的审批步骤：%d 个\n", len(result.AffectedApprovalSteps))
		for _, step := range result.AffectedApprovalSteps {
			status := "尚未轮到"
			if step.HasTask {
				status = "当前待办"
			}
			fmt.Printf("- %s %q（申请 ID %s）第 %d 步：%s\n", step.ApplicationNo, step.Title, step.ApplicationID, step.StepOrder, status)
		}
		fmt.Printf("expected_approval_impact=%s\n", result.ApprovalImpact)
	}
}

func parseUserChange(args []string) (maintenance.UserChange, bool, error) {
	flags := flag.NewFlagSet("maintain-user", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	userID := flags.String("user-id", "", "stable target user ID")
	active := flags.String("set-active", "", "set account active state to true or false")
	qualifications := flags.String("qualifications", "", "comma-separated applicant,approver,flow-admin, or none")
	managerID := flags.String("manager-id", "", "new direct manager user ID")
	clearManager := flags.Bool("clear-manager", false, "remove the direct manager")
	authRevision := flags.String("expected-auth-revision", "", "auth_revision observed in preview")
	managerRevision := flags.String("expected-manager-relation-revision", "", "manager_relation_revision observed in preview")
	approvalImpact := flags.String("expected-approval-impact", "", "expected_approval_impact observed in preview")
	apply := flags.Bool("apply", false, "apply the previewed change")
	if err := flags.Parse(args); err != nil {
		return maintenance.UserChange{}, false, errors.New("invalid maintain-user options")
	}
	if flags.NArg() != 0 {
		return maintenance.UserChange{}, false, errors.New("unexpected maintain-user arguments")
	}
	seen := map[string]bool{}
	flags.Visit(func(item *flag.Flag) { seen[item.Name] = true })
	if *userID == "" || seen["manager-id"] && *clearManager || seen["set-active"] && *active != "true" && *active != "false" {
		return maintenance.UserChange{}, false, errors.New("provide a user ID and valid non-conflicting change options")
	}
	change := maintenance.UserChange{UserID: *userID, ExpectedApprovalImpact: *approvalImpact}
	if seen["set-active"] {
		value := *active == "true"
		change.Active = &value
	}
	if seen["qualifications"] {
		items := []string{}
		if *qualifications != "" && *qualifications != "none" {
			for _, item := range strings.Split(*qualifications, ",") {
				items = append(items, strings.TrimSpace(item))
			}
		}
		change.Qualifications = &items
	}
	if seen["manager-id"] || *clearManager {
		value := *managerID
		if *clearManager {
			value = ""
		}
		change.ManagerID = &value
	}
	var err error
	if seen["expected-auth-revision"] {
		value, parseErr := strconv.ParseUint(*authRevision, 10, 64)
		if parseErr != nil {
			err = parseErr
		} else {
			change.ExpectedAuthRevision = &value
		}
	}
	if seen["expected-manager-relation-revision"] {
		value, parseErr := strconv.ParseUint(*managerRevision, 10, 64)
		if parseErr != nil {
			err = parseErr
		} else {
			change.ExpectedManagerRelationRevision = &value
		}
	}
	if err != nil {
		return maintenance.UserChange{}, false, errors.New("revision must be a non-negative integer")
	}
	if !seen["set-active"] && !seen["qualifications"] && !seen["manager-id"] && !*clearManager {
		return maintenance.UserChange{}, false, errors.New("set at least one of active, qualifications, or manager")
	}
	if err := maintenance.ValidateUserChange(change, *apply); err != nil {
		if errors.Is(err, maintenance.ErrInvalidQualifications) {
			return maintenance.UserChange{}, false, err
		}
		return maintenance.UserChange{}, false, errors.New("invalid user ID, manager, qualification, expected revision, or approval impact")
	}
	return change, *apply, nil
}

func verifyDatabaseScope(ctx context.Context, pool *sql.DB, expectedDatabase, expectedUser string) error {
	orm, err := database.FromSQLPool(pool)
	if err != nil {
		return errors.New("database target could not be verified")
	}
	var version, databaseName, currentUser string
	if err := orm.WithContext(ctx).Raw("SELECT VERSION(), DATABASE(), CURRENT_USER()").Row().Scan(&version, &databaseName, &currentUser); err != nil {
		return errors.New("database target could not be verified")
	}
	if !databaseTargetAllowed(version, databaseName, currentUser, expectedDatabase, expectedUser) {
		return errors.New("database or maintenance account does not match the selected profile")
	}
	return nil
}

// databaseTargetAllowed 核对实际连到的库和账号就是配置里写的那一个；端口在容器部署时可能经过映射，所以不比对。
func databaseTargetAllowed(version string, databaseName, currentUser, expectedDatabase, expectedUser string) bool {
	return strings.HasPrefix(version, "9.") && databaseName == expectedDatabase && config.ValidDatabaseName(expectedDatabase) &&
		expectedUser != "" && strings.HasPrefix(currentUser, expectedUser+"@")
}

func runCheckConsistency(args []string) int {
	stdout, stderr := os.Stdout, os.Stderr
	flags := flag.NewFlagSet("check-consistency", flag.ContinueOnError)
	flags.SetOutput(stderr)
	envFile := flags.String("env-file", "", "path to the selected local environment file")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if *envFile == "" || flags.NArg() != 0 {
		fmt.Fprintln(stderr, `usage: flowline check-consistency --env-file <path>`)
		return 2
	}
	cfg, err := config.Load(*envFile, "runtime")
	if err != nil {
		fmt.Fprintln(stderr, "configuration is incomplete or invalid")
		return 2
	}
	connector, err := mysql.NewConnector(cfg.MySQLConfig())
	if err != nil {
		fmt.Fprintln(stderr, "runtime database configuration is invalid")
		return 2
	}
	db := sql.OpenDB(connector)
	defer db.Close()
	db.SetMaxOpenConns(2)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(2 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	report, runErr := consistency.Run(ctx, db)
	if err := json.NewEncoder(stdout).Encode(report); err != nil {
		fmt.Fprintln(stderr, "cannot encode consistency report")
		return 2
	}
	if runErr != nil {
		fmt.Fprintf(stderr, "consistency check incomplete: %s\n", runErr.Error())
		return 2
	}
	if report.ErrorCount > 0 {
		return 1
	}
	return 0
}

func runReplayNotifications(args []string) int {
	flags := flag.NewFlagSet("replay-notifications", flag.ContinueOnError)
	env := flags.String("env-file", "", "explicit dedicated replay environment file")
	apply := flags.Bool("apply", false, "schedule one exact failure after preview")
	kind := flags.String("kind", "", "publication or consumption from preview")
	event := flags.String("event-id", "", "immutable event ID from preview")
	gen := flags.String("generation", "", "current generation from preview")
	count := flags.Int64("expected-replay-count", -1, "replay count from preview")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if flags.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "unexpected replay argument")
		return 2
	}
	req := notificationreplay.Request{Kind: *kind, EventID: *event, Generation: *gen, ExpectedReplayCount: *count}
	if *apply {
		if err := req.Validate(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
	} else if *kind != "" || *event != "" || *gen != "" || *count != -1 {
		fmt.Fprintln(os.Stderr, "preview takes only --env-file; apply requires the exact preview fields")
		return 2
	}
	profile, err := worker.ReadNotificationProfile(*env)
	if err != nil {
		fmt.Fprintln(os.Stderr, "replay configuration invalid")
		return 2
	}
	cfg, err := profile.Replay()
	if err != nil {
		fmt.Fprintln(os.Stderr, "replay configuration invalid")
		return 2
	}
	orm, db, err := database.Open(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, "replay database unavailable")
		return 1
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err = notificationreplay.CheckSchema(ctx, orm); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	store, err := notificationreplay.NewStore(orm)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if *apply {
		locked, unlock, err := lifecycle.LockDatabaseWrite(ctx, *env, db)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		defer unlock()
		store, err := notificationreplay.NewStore(locked)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if err = store.Replay(ctx, req); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Println("Original notification event scheduled; preview again before further action.")
		return 0
	}
	failures, err := store.Preview(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err = json.NewEncoder(os.Stdout).Encode(failures); err != nil {
		return 1
	}
	return 0
}
