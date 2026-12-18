# 新增数据库迁移

从当前版本继续分配 Goose 编号。同一编号只用于一个迁移文件。已应用的迁移保留原编号和内容。

1. 在本目录新增迁移。SQL 文件使用 Goose 的 `Up` 与 `Down` 段，并在 [fresh.go](fresh.go) 的嵌入列表中登记。Go 迁移注册方式见[会话表迁移](00007_sessions_token_hash_nullable.go)。
2. 更新 [CurrentSchema](session_upgrade.go) 及[结构就绪检查](../../internal/infrastructure/database/schema_checks.go)。需要新表或列时，同步更新[安装器授权](../../internal/maintenance/installation/permissions.go)，已有环境另外手工补授权。
3. 在一次性空库验证初始化，再按迁移内容验证已有数据副本。MySQL DDL 可能独立提交，涉及结构和数据的步骤应能识别已完成的变更。无法安全逆转的迁移应明确要求从已验证的备份恢复。

隔离验证的运行入口见[开发指南](../../../docs/development.md#测试与检查)。


## 通知排序索引

新安装包含 [通知排序索引](notification_order_index.sql)。已有库可在维护时补充这个索引，程序仍可读取现有结构。索引按环境、接收人和通知发生时间排序，已有未读索引继续用于未读计数。

在管理连接上执行 `SELECT DATABASE(), @@server_uuid;` 核对目标，再执行 `SHOW INDEX FROM notifications WHERE Key_name = 'ix_notifications_recipient_occurred';`。未找到索引时执行上述 SQL，完成后用同一个 `SHOW INDEX` 核对索引列。SQL 使用在线加索引方式，耗时取决于通知表大小。

2026-12-05 更新。记录隔离测量支持的通知排序索引及已有库启用方式。

## schema7 列表索引

新库安装时应用[申请排序](applications_order.sql)和[已办排序](approval_tasks_order.sql)。已有库无需重新初始化。先核对实例和备份，再用 SHOW INDEX 检查 applications 和 approval_tasks 的列序与排序方向。仅在维护窗口添加缺失项。申请脚本有两个 ADD INDEX，已有其中之一时单独执行另一项。用 EXPLAIN ANALYZE 和写入延迟复核，回退只删除本次新增项。

2026-12-15 补充已有库按需安装排序索引的步骤。

## schema8 双端会话

2026-12-17 更新。00008_session_channel.go 添加 sessions.channel，既有行默认 web。现有授权为整表 SELECT 和 INSERT，更新仅限 revoked_at，无需扩大权限。新安装自动执行。

已有 schema7 环境先停止写入并验证备份可以还原，在 backend 执行 `go run ./cmd/session-upgrade`，核对实例 UUID、数据库名和版本。执行 `go run ./cmd/session-upgrade -apply "预览返回的UUID/库名"`，确认版本 8 后部署相同版本的 API 和通知进程。DDL 已成功而登记中断时重跑会核对列定义。回退须恢复升级前备份。

2026-12-18 补充 schema8 复验。正式升级在执行 Goose 前核对目标实例、已登记的 schema7、旧会话结构与已存在的 channel 列。枚举值及顺序、大小写、默认值、非空和 EXTRA 必须匹配。已有列定义错误时停止并检查备份，不手工补写版本号。

在 backend 目录运行 `pwsh -NoProfile -File ./scripts/Test-Integration.ps1 -Scenario schema8`。用例只在新建的隔离实例内复制会话与版本表，覆盖空库、历史行默认 web、登记中断重试、异常定义、目标不符与版本错误。该检查不能代替目标库的备份恢复演练。
