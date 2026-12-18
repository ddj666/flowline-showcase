// 升级已备份的 schema7 测试库。预览只读取实例标识与版本。
package main

import (
	"context"
	"database/sql"
	"flag"
	"fmt"
	"log"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/go-sql-driver/mysql"
)

func main() {
	target := flag.String("apply", "", "确认已备份，填入预览的 server_uuid/database")
	flag.Parse()
	cfg, err := config.Load(".env", "migration")
	if err != nil {
		log.Fatal("无法加载迁移配置")
	}
	connector, err := mysql.NewConnector(cfg.MySQLConfig())
	if err != nil {
		log.Fatal(err)
	}
	db := sql.OpenDB(connector)
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var uuid, name string
	var version int
	var applied bool
	if err := db.QueryRowContext(ctx, "SELECT @@server_uuid,DATABASE(),version_id,is_applied FROM goose_db_version ORDER BY id DESC LIMIT 1").Scan(&uuid, &name, &version, &applied); err != nil {
		log.Fatal(err)
	}
	id := uuid + "/" + name
	fmt.Println(id, version)
	if *target == "" {
		return
	}
	if !applied || version != 7 || name != cfg.DBName || *target != id {
		log.Fatal("目标或版本不匹配")
	}
	if err := migrations.UpgradeSessionChannel(ctx, db, migrations.SessionUpgradeTarget{ServerUUID: uuid, Database: name}); err != nil {
		log.Fatal(err)
	}
	fmt.Println("schema8")
}
