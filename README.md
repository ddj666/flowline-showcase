# Flowline · Web 与 Android 采购审批平台

申请人在 Web 提交采购单，主管从 Android 站内消息进入审批。即使服务端已经签批、手机却没收到响应，重启后仍能按原操作编号查询结果。

**[两分钟演示视频](docs/showcase/flowline.mp4)　·　[项目一页介绍](docs/showcase/flowline.pdf)　·　[技术问答与演示索引](docs/showcase/README.md)　·　[模拟器性能报告](docs/mobile-performance.md)**

| 消息进入审批 | 核对明细 | 响应丢失 | 重启后恢复 |
| --- | --- | --- | --- |
| ![消息中心](docs/showcase/messages.png) | ![采购明细](docs/showcase/detail.png) | ![结果待确认](docs/showcase/unknown.png) | ![查到原审批结果](docs/showcase/restored.png) |

前两张来自申请 000027，后两张来自故障注入样本 000036。[查看 000027 的 Web 结果](docs/showcase/web.png)。视频使用隔离环境验收截图，Android 为 API 36 x86_64 模拟器。

## 系统如何协作

```mermaid
flowchart TB
  Core["@flowline/core · 契约、金额、审批回执"] -.-> Web["React Web"]
  Core -.-> App["React Native + Expo"]
  Web -->|HTTPS| API["Go API"]
  App -->|HTTPS| API
  App --> Secure["SecureStore · 凭证与数据库密钥"]
  App --> DB["SQLite + SQLCipher · 待确认操作"]
  API --> MySQL["MySQL · 申请、签批、操作回执"]
  API --> Redis["Redis · 刷新与限流"]
  MySQL -->|待发事件| Publisher["通知发布循环"]
  Publisher --> MQ["RabbitMQ"]
  MQ --> Worker["通知消费循环"]
  Worker --> MySQL
```

- [共享包](packages/flowline-core/src)统一金额换算、契约和回执判断。Web 与 Android 分别处理浏览器会话和原生凭证。
- [移动端恢复逻辑](mobile/src/features/recovery.ts)按原操作编号查询，网络不可用时退避。已取得回执后，详情读取失败只重试读取。
- [GitHub Actions 验收](https://github.com/ddj666/flowline-showcase/actions/workflows/ci.yml)覆盖双端测试、Go、接口契约、schema 8 迁移和 Android 无签名编译。2026-12-18 发布独立展示快照，更新展示材料，保留 ARM64 构建能力，本次验收不含真机测试。

## 按角色使用

| 角色 | 日常操作 |
| --- | --- |
| 申请人 | 在工作台新建采购申请，保存后可从“我的申请”继续填写。提交前核对流程版本和每一步的处理人。 |
| 审批人 | 从审批中心预览申请，或从任务通知进入详情。核对金额和签批记录后确认通过或驳回。 |
| 流程管理员 | 配置审批步骤并发布版本，按流程编号核对启停状态。从统计页可查看组织申请明细。 |

如果提交后没有收到明确结果，先在待确认操作中查询原操作。已确认提交但详情加载失败时，选择“重试读取”，再查看申请详情。

## 从源码启动

在 Windows 中打开 PowerShell 7，进入包含本文件的仓库根目录。先准备 [开发环境](docs/development.md#开发环境) 中的工具、MySQL、RabbitMQ、Redis 和受信任的本地证书。MySQL、Redis 和 RabbitMQ 也可以用 Docker 一次起好，见[用 Docker 准备依赖](docs/development.md#用-docker-准备-mysqlredis-和-rabbitmq)。

### 安装依赖

```powershell
pnpm install --frozen-lockfile
```

### 在 Android 模拟器预览

Web 和 Android 共用根目录的 pnpm 工作区。按[模拟器说明](docs/decisions-mobile.md#41-windows-与-android-模拟器)启动 `Flowline_API_36` 后，在同一终端运行以下命令。已启动的模拟器无需重复打开。

```powershell
./scripts/Use-Android.ps1
pnpm android
```

Expo Go 中打开欢迎页，点“查看示例申请”可核对一笔虚构采购的明细和进度。示例无需启动 Go。首页右上角“服务状态”显示 Go、MySQL 和 Redis 的实时检查结果。

要用隔离数据登录、审批和查看消息，按[签名演示包说明](docs/development.md#独立演示包与-https)构建并安装 x86_64 模拟器包或 arm64-v8a 真机包（2026-12-18 增加分架构构建）。跨端联调见[移动端验收清单](docs/mobile-acceptance.md)，分架构构建与会话优化见[执行计划](docs/optimization-plan.md)。

### 初始化全新环境

```powershell
pwsh -NoProfile -File ./backend/scripts/Initialize-LocalEnvironment.ps1
pwsh -NoProfile -File ./backend/scripts/Initialize-LocalEnvironment.ps1 -Apply
```

第一条命令预览。确认目标是全新环境后运行第二条，在终端输入 MySQL root 和 RabbitMQ 管理员密码。脚本创建 `flowline_dev` 库、三个数据库账号、演示数据及通知拓扑，并生成 `backend/.env` 和 `backend/.env.worker`。MySQL 运行在 Docker 里时，第二条命令加 `-AccountHost '%'`。

已有环境从这里跳到 [配置与启动](#配置与启动)。如果 `backend` 目录里还是 `.env.b02` 等四份旧配置，先按[旧格式配置的转换](docs/development.md#旧格式配置的转换)转换一次。

### 配置与启动

在 `backend/.env` 设置 `FLOWLINE_REDIS_ADDR`，使用默认本地端口时填 `127.0.0.1:6379`。需要实时通知提示时，在 `backend/.env.worker` 也设置同一个地址。Redis 凭证与功能开关见[本机配置](docs/development.md#redishttps-和代理)。

日常从仓库根目录使用 `scripts/Local.ps1`。在 PowerShell 设置证书路径，将示例路径换成实际文件，再启动和查询状态。

```powershell
$env:FLOWLINE_TLS_CERT_FILE = 'C:/path/to/localhost-cert.pem'
$env:FLOWLINE_TLS_KEY_FILE = 'C:/path/to/localhost-key.pem'
pwsh -NoProfile -File ./scripts/Local.ps1 Start -Apply
pwsh -NoProfile -File ./scripts/Local.ps1 Status
```

日常后端运行两个 Go 进程：`api` 处理页面请求，`notifications` 负责通知发布、消费和失败重试。旧布局切换前先执行下方停止命令，再重新启动。

打开[登录页](https://localhost:5189/login)。用 `flow-admin` 登录，密码在本机 `backend/.env` 的 `FLOWLINE_DEMO_PASSWORD` 中。走一遍采购申请和审批时，按任务显示的处理人登录对应账号。账号用途见[演示登录](docs/development.md#演示登录)。

### 停止

```powershell
pwsh -NoProfile -File ./scripts/Local.ps1 Stop -Apply
```

统一入口停止已登记的前后端进程。MySQL、RabbitMQ 和 Redis 由各自的启动入口管理。

## 交付前检查

从独立目录按[开发指南](docs/development.md#独立环境复验)安装依赖、配置专用端口、预览初始化。用申请人提交一笔采购，主管通过后回到申请人页面核对结果、通知与统计，再停止本次启动的服务。

## 项目文档

2026-12-17 更新。统一工作区安装入口，区分 Expo Go 预览和签名演示包，补充跨端优化与验收入口。

| 阅读目的 | 推荐入口 |
| --- | --- |
| 先看系统由什么组成 | [运行架构](docs/architecture.md#业务与服务) · [前后端目录树](docs/architecture.md#项目结构) · [页面与业务分工](docs/architecture.md#页面与业务分工) |
| 按文件找实现 | [逐文件职责](docs/前后端文件结构与职责.md) · [检查与构建](docs/development.md#测试与检查) |
| 跟读一次采购提交 | [从提交按钮到数据库](docs/architecture.md#从提交按钮到数据库) · [两级审批实例](docs/technical-design.md#44-一笔两级审批的完整示例) · [接口示例](docs/technical-design.md#83-一次采购提交的接口示例) |
| 技术评审与答辩 | [技术设计说明](docs/technical-design.md) · [数据关系与约束](docs/technical-design.md#5-数据设计) · [写入恢复](docs/technical-design.md#6-写入恢复) · [通知交付](docs/technical-design.md#7-通知交付) |
| 开发与维护 | [源码导航](docs/architecture.md#源码导航) · [开发指南](docs/development.md) · [数据库迁移](backend/db/migrations/README.md) |

### 采购业务源码入口

- [保存采购草稿](backend/internal/procurement/application/application.go)，含新增、复制和编辑草稿。
- [提交采购申请](backend/internal/procurement/submission/submit.go)，在[提交事务](backend/internal/procurement/submission/execution.go)中固定审批步骤并创建首个待办。
- [处理审批](backend/internal/procurement/approval/decision.go)，按当前任务推进审批或驳回。
