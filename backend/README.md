# Flowline 后端

Go API、采购审批事务、通知发布与消费、数据库初始化及维护命令。
参见 [项目启动](../README.md#从源码启动)、[开发指南](../docs/development.md)和[数据库迁移](db/migrations/README.md)。

## 后端入口

在 backend 目录执行 `go run ./cmd/flowline help` 查看子命令。日常通过仓库根目录的 `scripts/Local.ps1` 启停 API 和通知后台。单独运行时，`api` 读取 `.env`，`notifications` 读取 `.env.worker`，内部并行发布、消费和数据库重试。

用 `go test -count=1 ./cmd/flowline` 检查后台停机。用 `pwsh -NoProfile -File ./scripts/Test-Integration.ps1 -Scenario all` 检查隔离业务和契约。人工重投前先按[维护说明](../docs/development.md)核对目标环境及失败记录。

2026-12-15 更新后台进程和回归入口。
