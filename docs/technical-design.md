# Flowline 流程审批平台技术设计说明

**更新日期** 2026-12-17（北京时间）。依赖锁定位置随 pnpm 工作区迁至仓库根目录。源码结构见[架构与目录](architecture.md)。数据库模式版本为 7，HTTP 读取修订为 2，采购多流程写入契约为 `go-api-multiflow-v1`。

快速阅读可先看[系统边界](#1-系统边界)、[总体架构](#2-总体架构)和[采购审批](#4-采购审批)。评审数据可靠性时，可直接查[数据设计](#5-数据设计)与[写入恢复](#6-写入恢复)。安装和日常操作从[项目首页](../README.md)或[开发指南](development.md)进入。

## 1. 系统边界

Flowline 处理组织内部的采购申请。管理员先配置并发布审批流程，申请人选择一套已启用且已发布的流程，填写采购内容并确认提交。系统按已确定的步骤分发审批任务，记录每次决定，并提供进度、站内通知和统计。每套已发布流程支持 1 至 5 个顺序步骤，每步指定一名审批人。审批人可由申请人的直属主管关系确定，也可在流程中指定。

| 业务身份 | 可以做什么 | 数据范围 |
| --- | --- | --- |
| 申请人，`applicant` | 新建、保存、提交和查看采购申请。本人申请驳回后，可以另建一份草稿 | 本人的草稿与已提交申请 |
| 审批人，`approver` | 查待办与已办，处理当前分配给自己的任务 | 自己的任务及关联申请。尚未生成任务的后续步骤不额外授予读取权限 |
| 流程管理员，`flow-admin` | 新建、编辑、发布和启停流程，查看组织申请明细 | 组织中已提交的申请。处理任务还需审批资格与任务归属 |
| 已登录且有效的用户 | 查看个人资料、站内通知、工作台和统计汇总 | 通知按本人读取，工作台按资格展示。组织申请明细另行检查管理资格 |

资格可以叠加。前端路由和按钮根据资格提供操作入口，API 根据当前身份、资源归属和状态决定能否读取或执行。项目范围收在采购申请、审批追踪和组织统计，供应商下单、收货、付款和通用并行流程属于其他业务范围。依据见[页面配置](../frontend/src/app/router/page-config.ts)、[身份规则](../backend/internal/domain/account/identity.go)和[申请可见性](../backend/internal/procurement/history/events.go)。

## 2. 总体架构

系统按业务划分 Go 包，采用模块化单体架构。日常部署把 HTTP 服务和异步通知分成两个进程，共享 MySQL。完整的进程图和目录见[架构说明](architecture.md#业务与服务)。下图展示一笔提交的事务范围。

```mermaid
flowchart TB
    B["申请人确认预览"] --> R["登记原操作编号和命令摘要"]
    R --> V
    subgraph TX["同一 MySQL 业务事务"]
        V{"核对版本、权限和审批依据"} -->|满足| S["保存提交内容与步骤快照"]
        S --> T["创建首个待办"]
        T --> O["写入提交事件、步骤激活事件和待发通知"]
        O --> W["按原修订号更新申请，再写成功回执"]
    end
    V -->|不满足| E["返回冲突或业务拒绝，按场景保存拒绝结果"]
    W --> C["事务提交"]
    C --> U["API 返回结果，前端更新页面"]
    C --> N["通知进程领取待发事件"]
```

### 2.1 技术栈与运行边界

| 层次 | 选择 | 在本项目中的用途 |
| --- | --- | --- |
| 浏览器 | React、TypeScript、React Router、Ant Design | 组织页面和表单，管理路由，根据用户资格提供操作入口 |
| 前端状态 | TanStack Query、Zustand、IndexedDB | 分别承担服务端查询缓存、流程编辑状态与待确认写入的持久化记录 |
| 可视化 | ECharts | 展示办理趋势、状态分布和办理耗时。页面及图表可以按需加载 |
| 后端 | Go、Gin、GORM 与 SQL | 启动 HTTP 服务，核验会话及权限，执行业务规则和数据库事务 |
| 持久存储 | MySQL、Goose | 保存申请、任务、历史、流程版本和通知等业务记录，管理数据库结构 |
| 消息与辅助存储 | RabbitMQ、Redis | 异步传递通知。Redis 提供刷新令牌存储和限流，并可提供预览、统计缓存和实时通知提示 |

依赖版本以仓库的[前端依赖声明](../frontend/package.json)、[Go 模块](../backend/go.mod)和[本地依赖配置](../docker-compose.yml)为准。

前端入口 [main.tsx](../frontend/src/main.tsx) 装配 React、路由和查询客户端。页面按业务位于 `frontend/src/features`，公共路由、外壳和会话控制位于 `app` 与 `shared`。采购列表、表单、审批动作及恢复代码在各自的业务目录中。

后端由同一个 [main.go](../backend/cmd/flowline/main.go) 分派命令。日常运行时用同一个可执行文件启动 `api` 和 `notifications` 两个进程。通知后台并行运行发布、消费和数据库失败重试。API 在 [bootstrap/http.go](../backend/internal/bootstrap/http.go) 装配账号、申请、审批等服务，再由 [router.go](../backend/internal/router/router.go) 注册路径。业务处理接收 HTTP 请求并建立事务，数据库访问函数使用调用方传入的连接或事务。前端本地 HTTPS 和 `/api` 转发由 [vite.config.ts](../frontend/vite.config.ts) 配置。目录导航见[架构说明](architecture.md)。

仓库声明的主要版本为 React 19、TypeScript 6、React Router 8、Ant Design 6、TanStack Query 5、Zustand 5、Vite 8 和 ECharts 6。Android 预览采用 Expo 58、Expo Router 和 React Native 0.88。Go 模块声明 Go 1.27.0、Gin 1.12.0、GORM 1.31.2。Compose 选用 MySQL 9.7、Redis 7.4 和 RabbitMQ 4.4.0。前端实际解析版本见 [pnpm 锁文件](../pnpm-lock.yaml)。

### 2.2 关键选择及代价

| 需要解决的问题 | 方案与原因 | 代价及使用边界 |
| --- | --- | --- |
| 申请已提交却没有待办 | 申请、首个任务和快照使用同一 MySQL 事务。各业务包传递同一个事务对象 | 写入集中在同一数据库，持锁时间会影响并发。外部通知放在事务提交后执行 |
| 通知服务暂时不可用 | 业务事务同时保存待发事件，后台随后发布。已完成的审批不需要等待 RabbitMQ | 消息可能晚到或重复，系统需要保存发布和消费状态并去重 |
| 管理员修改已使用的审批流程 | 发布产生版本，提交时固定人员与步骤，历史详情从快照解释当时决定 | 存储了额外数据。账号失效时要核对在途任务的影响 |
| 页面超时后无法判断写入结果 | 浏览器存原操作，后端存命令摘要和回执，重新连接后按原编号查询 | 多了一次登记和恢复存储，需要区分业务失败、结果未知及刷新失败 |
| 不同页面读到同一申请 | 查询缓存按用户、环境和登录轮次隔离，写入按受影响的业务范围刷新 | 缓存可能短时滞后，权限与版本仍以服务端校验为准 |

以采购提交为例，申请和审批任务共享强一致性要求，拆成独立数据库会引入跨库提交与补偿问题。通知允许延迟到达，因此适合作为独立后台工作。当前实现的独立运行单位与源码目录数量没有一一对应关系。

## 3. 登录、会话与权限

1. 浏览器访问同源的 `/api/session/login`。服务端核对配置的请求来源，对账号与来源实施限流，再验证账号及密码。
2. 登录得到最长 5 分钟的 Access JWT，前端只在内存持有。会话编号保存到标签页的 `sessionStorage`，用于页面重新载入时尝试恢复会话。刷新令牌通过 `HttpOnly`、`Secure`、`SameSite=Strict` 的 Cookie 携带，Cookie 路径按会话划分。
3. 刷新操作轮换令牌，Redis 保存刷新令牌摘要与到期信息。会话最长 8 小时，并以 MySQL 中的账号、会话状态和有效期限为依据。共享同一个会话的标签页通过 Web Locks 协调刷新。续期请求使用 fetch keepalive。发出前设置按会话区分的临时 Cookie（flowline_rotating_ 加会话编号），只记录轮换进行中，不含令牌。服务端写入新刷新凭证后清除标记。接手页持锁等待最多 10 秒。若响应永久丢失，仍可能需要重新登录，服务端保留重用检查。
4. 业务请求发送 `Authorization: Bearer …` 和 `X-Environment-Generation`。服务端检查访问令牌后，在事务内复核当前用户资格与资源归属。环境代次用于识别开发环境重置后的旧请求。前端还跟踪登录轮次，防止旧会话的异步响应写入当前账号页面。

这套方案把短期访问凭证、刷新能力与业务权限分开。Redis 不可用时，新登录和刷新受影响。已经签发且有效的 JWT 仍可按 MySQL 状态接受校验。账号、Cookie 或 JWT 的有效性只是访问检查的一部分，采购单和审批任务还要核对归属与状态。

实现见[账号 HTTP 处理](../backend/internal/account/http.go)、[访问令牌](../backend/internal/account/auth/access_tokens.go)、[刷新处理](../backend/internal/account/auth/refresh.go)、[事务内鉴权](../backend/internal/account/auth/transactions.go)和[浏览器会话刷新](../frontend/src/shared/session/session-refresh.ts)。

## 4. 采购审批

### 4.1 配置、发布和启用流程

管理员创建采购流程时保存一份可编辑草稿，初始流程为停用。保存用草稿修订号核对并发修改。发布检查草稿修订、步骤顺序和指定人员资格。内容与最近发布版本相同则返回 `unchanged`，对应发布回执仍可查询。内容有变化时写入新版本并更新流程的最新版本指针。启停是独立的配置写入，使用配置修订号。

采购选项提供已启用且已发布的流程。流程停用、重发版本或账号资料变化有各自的用途。已经提交的申请按提交时固定的版本和审批人员继续推进。实施依据见[流程命令](../backend/internal/flow/commands.go)、[设计写入](../backend/internal/flow/design_write.go)、[启停规则](../backend/internal/flow/status.go)及[可选流程](../backend/internal/procurement/application/selection.go)。

### 4.2 保存和提交采购申请

| 环节 | 主要处理 | 实现依据 |
| --- | --- | --- |
| 保存草稿 | 草稿允许部分字段暂空。新建分配申请编号。编辑核对所有者、草稿状态和修订号。字段、流程或明细发生变化才更新修订号，只有明细内容或顺序改变才替换明细 | [草稿写入](../backend/internal/procurement/application/draft_write.go)、[采购字段规则](../backend/internal/domain/application/submission.go) |
| 复制已驳回申请 | 从本人已驳回的申请创建新草稿。记录来源申请与复制事件，并给新草稿生成新的明细标识 | [创建草稿与复制](../backend/internal/procurement/application/draft_write.go) |
| 计算预览 | 根据草稿所选流程、已发布版本和审批人当前事实计算顺序步骤，返回提交资格、阻塞原因及审批依据 `approvalBasis` | [预览入口](../backend/internal/procurement/application/preview.go)、[审批依据](../backend/internal/procurement/application/preview/approval.go) |
| 确认提交 | 使用原草稿修订号和已确认的审批依据，服务端锁内重算。草稿修订、流程版本或参与者相关事实变化时，要求申请人重新核对 | [前端提交编排](../frontend/src/features/applications/purchase-form/submission-actions.ts)、[提交事务](../backend/internal/procurement/submission/execution.go) |
| 固定事实 | 同一事务中更新申请为 `pending`，保存提交快照及步骤快照，创建第一个待办，并保存提交事件、待发通知与操作回执 | [提交事务](../backend/internal/procurement/submission/execution.go)、[事件登记](../backend/internal/procurement/history/events.go) |

审批依据由服务器对当前事实签名，覆盖环境、申请和修订、业务日期、所选流程和版本以及相应的审批参与者信息。页面确认的是这一份预览。可选的 Redis 预览上下文有效期为 5 分钟，用于恢复确认界面。正式提交始终重新核对。HTTP 金额使用整数分，服务端依据数量及单价计算汇总。业务日期使用北京时间，避免将同一天的业务按本机时区分开。依据见[金额输出转换](../backend/internal/dto/response.go)、[审批依据签名](../backend/internal/procurement/application/preview/approval.go)和[确认界面恢复](../frontend/src/features/applications/purchase-form/confirmation-recovery.ts)。

### 4.3 审批与状态

```mermaid
flowchart LR
    D["草稿 draft"] -->|提交成功并创建首个待办| P["审批中 pending"]
    P -->|当前通过且有下一步| P
    P -->|最后一步通过| A["已通过 approved"]
    P -->|当前步骤驳回| R["已驳回 rejected"]
    R -->|复制产生另一份申请| N["新草稿 draft"]
```

审批请求核对处理人、当前任务、当前步骤和申请状态。驳回要求填写意见。通过且存在后续步骤时，当前任务变为 `done`，下一步才生成 `todo`，申请仍为 `pending`。最后一步通过或任一步驳回时，申请和当前任务一同结束。中间通过通知下一位审批人，终态通知申请人。审批决定、申请修订号、历史事件与需要发送的通知在同一事务中登记。历史详情使用提交快照和已完成任务显示当时的流程与意见。依据见[审批执行](../backend/internal/procurement/approval/execution.go)、[申请详情](../backend/internal/procurement/application/detail.go)和[前端审批操作](../frontend/src/features/approvals/decision/decision.ts)。

### 4.4 一笔两级审批的完整示例

以下用虚构采购单解释各状态，金额仅用于说明计算。流程第 1 步由直属主管处理，第 2 步由流程指定人员处理。申请人购买 3 件单价 125.50 元的物品，另购 2 件单价 49.90 元的物品。接口分别传入 12,550 分和 4,990 分，合计 47,630 分，即 476.30 元。

| 时点 | 申请和任务 | 可从数据库或页面查到什么 |
| --- | --- | --- |
| 保存 | 申请为 `draft`，还没有待办 | 有申请编号、当前修订号和两条明细。申请人可以继续编辑 |
| 打开预览 | 申请仍为 `draft` | 页面显示两步及解析出的人员。查看预览不产生审批任务 |
| 确认成功 | 申请为 `pending`，第 1 步为 `todo` | 产生一份提交快照、两条步骤快照和一个待办。提交操作已经是 `succeeded`，通知可能仍待发布 |
| 主管通过 | 申请仍为 `pending`，第 1 步为 `done`，第 2 步为 `todo` | 已办记录保留主管决定，第二名审批人才获得待办 |
| 第 2 步通过 | 申请为 `approved`，两个任务均为 `done` | 申请人从详情查看两次决定与完成时间，终态通知发给申请人 |

如果第 1 步驳回，申请直接变为 `rejected`，第 2 步保留在步骤快照中，系统不会创建它的待办。申请人可从本人驳回单复制出新单，重新选择流程。旧单保留原审批结论，复制生成独立申请编号与明细标识。

### 4.5 输入规则与金额计算

| 规则 | 处理位置与含义 |
| --- | --- |
| 草稿与提交 | 保存可保留未填完的字段。提交要求标题、用途、需求日期、至少一条明细，每行具备名称、单位、数量和单价。需求日期按上海业务日判断 |
| 明细身份 | `lineId` 标识一行。对名称和单位已填的行，按名称、规格、单位组合查重，去掉两端空白并将 ASCII 大写字母转小写。修改数量不能规避同一物品重复 |
| 数量与金额 | 最多 50 行，每行数量 1 至 9,999，单价 0 至 99,999,999 分，整单最多 9,999,999,999 分。零单价和缺少单价含义不同 |
| 编号和时间 | 申请插入后回读数据库序号，按上海日期和至少六位序号组成 `CG-YYYYMMDD-序号`。编号供人查找，路由与关联记录使用申请 ID |

浏览器保留元的输入文本，在接口边界转换为整数分。后端读取 `unitPriceCents`，转换为采购领域输入，规范化后重算金额。客户端提供的展示小计不参与最终汇总。代码见[表单金额](../frontend/src/features/applications/api/draft.ts)、[输入转换](../backend/internal/procurement/application/http.go)、[采购校验](../backend/internal/domain/application/submission.go)和[申请编号写入](../backend/internal/procurement/store/applications.go)。

## 5. 数据设计

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : owns
    USERS ||--o{ APPLICATIONS : creates
    FLOWS ||--o| FLOW_DRAFTS : edits
    FLOWS ||--o{ FLOW_VERSIONS : publishes
    FLOWS o|--o{ APPLICATIONS : selected_by
    APPLICATIONS ||--o{ APPLICATION_LINES : contains
    APPLICATIONS ||--o| SUBMISSION_SNAPSHOTS : freezes
    FLOW_VERSIONS ||--o{ SUBMISSION_SNAPSHOTS : references
    SUBMISSION_SNAPSHOTS ||--|{ APPLICATION_STEP_SNAPSHOTS : fixes
    APPLICATION_STEP_SNAPSHOTS ||--o| APPROVAL_TASKS : activates
    APPLICATIONS ||--o{ APPLICATION_EVENTS : records
    USERS ||--o{ OPERATIONS : issues
    APPLICATION_EVENTS ||--o{ OUTBOX_EVENTS : produces
    OUTBOX_EVENTS ||--o| NOTIFICATION_CONSUMPTIONS : consumed_as
    NOTIFICATION_CONSUMPTIONS ||--o| NOTIFICATIONS : stores
```

图示为主要业务关系。完整外键、字段、索引和检查约束见[数据库基线](../backend/db/migrations/00006_schema6_baseline.sql)。

| 数据 | 表 | 关键设计与作用 |
| --- | --- | --- |
| 环境和身份 | `environment_meta`、`users`、`sessions` | 环境元数据使用单行约束。用户保存资格、直属主管和相关修订。会话关联用户，持久记录期限与撤销状态 |
| 流程配置与发布 | `flows`、`flow_drafts`、`flow_versions`、`flow_publish_receipts` | 流程标识与启用状态独立于草稿。一个流程只有一份共享草稿，同一流程内版本号唯一，发布回执按流程和草稿修订定位 |
| 申请和明细 | `applications`、`application_lines` | 主表保存展示编号、申请人、当前状态和修订。明细通过申请 ID 关联，同一申请内行标识和排序位置各自唯一。申请状态约束了提交、完成时间的组合 |
| 提交快照 | `submission_snapshots`、`application_step_snapshots` | 每份申请最多有一份提交快照，记录采购内容、金额和发布版本。步骤快照记录执行顺序、审批人及规则来源，后续流程编辑无需改写这些历史事实 |
| 审批任务 | `approval_tasks` | 任务必须引用该申请对应的步骤和审批人。同一申请同一步最多有一个任务。生成列 `active_application_id` 配合唯一索引，限制同一申请最多存在一个 `todo` |
| 操作与审计 | `operations`、`application_events` | 操作按环境代次、用户、操作编号定位，并保存输入摘要、动作、结果或错误。申请事件按申请内序号排序，可关联原操作、任务及来源申请 |
| 通知及投递 | `outbox_events`、`notification_consumptions`、`notifications` | 待发事件追溯到申请事件。消费和通知按环境、事件、接收人建立唯一性。通知保存后供浏览器查询，并以 `read_at` 表示已读 |

**为什么同时有快照和主表。** 主表用于查询当前进度和筛选。快照用于解释当时提交了什么、走了哪一版流程、由谁处理。步骤快照用外键约束后续任务，提供数据库级的归属约束。这样可以在当前目录和人员发生变化后，仍用原记录解释已提交申请。

**为什么同时有修订号和事务。** 修订号用于识别页面持有的旧数据，事务锁用于保护当前读写。唯一约束则在数据库中限制重复任务和重复通知。这三处分别对应旧表单、并发执行和持久数据重复三个问题。

新建环境执行 Goose 基线和后续迁移，当前模式版本为 7。新装包含通知发生时间排序索引，已有环境可按维护指南补充。结构变更时还要看启动就绪检查、账号授权和已有库兼容性。依据见[模式版本](../backend/db/migrations/session_upgrade.go)、[新装流程](../backend/db/migrations/fresh.go)和[迁移说明](../backend/db/migrations/README.md)。

### 5.1 从业务约束定位数据

基线定义 17 张业务表。下面列的是评审最常用的定位字段。数据库迁移工具自己的版本记录单独管理。

| 业务问题 | 表与键 | 约束如何生效 |
| --- | --- | --- |
| 两个人是否能同时处理同一份申请的不同步骤 | `approval_tasks.active_application_id` | 只有待办任务占用申请 ID，唯一索引 `uq_tasks_active_application` 限制同一时刻的待办数。步骤顺序还由审批服务检查 |
| 同一步能否重复创建任务 | `approval_tasks(application_id, node_id)` | 唯一键限制重复创建。任务与步骤快照及审批人的对应关系另由外键保护 |
| 如何定位一次客户端写入 | `operations(generation, user_id, operation_id)` | 三列组成主键。输入摘要识别同号不同命令。状态约束检查成功结果、拒绝错误和 HTTP 状态码的组合 |
| 两条事件时间相同怎么排序 | `application_events(application_id, sequence)` | 同一申请内序号唯一，时间线按业务顺序解释。事件编号另用于关联待发通知 |
| 为什么重复投递只展示一条 | `notification_consumptions` 和 `notifications` 的环境、事件、接收人组合 | 消费登记以组合主键定位，最终通知有对应唯一键。不同接收人仍可各有一条 |

### 5.2 查询路径与索引

[新库安装](../backend/db/migrations/fresh.go)应用迁移后安装专项索引。旧库的实际索引应以相应环境的迁移与维护记录为准。

| 查询 | 索引字段顺序 | 使用理由 |
| --- | --- | --- |
| 区间内提交的申请按状态统计 | `submitted_at, status` | 按提交时间限定样本，读取当前状态 |
| 完结趋势和办理耗时 | `completed_at, status, submitted_at` | 先限定完成区间，再按状态和提交时间计算 |
| 当前接收人的通知 | `generation, recipient_id, occurred_at DESC, id DESC` | 先按环境与接收人缩小范围，再按发生时间倒序。相同时间以 ID 区分 |

申请列表无关键词和部门筛选时，按原条件取本页编号，再读申请人和快照。草稿选择流程使用共享锁，允许其他草稿读取同一流程，发布和启停仍需排他锁。审批耗时先按版本聚合，再用窗口函数计算分组总数和页内顺序。

新装库自动建立[申请排序索引](../backend/db/migrations/applications_order.sql)和[已办排序索引](../backend/db/migrations/approval_tasks_order.sql)。已有 schema7 可继续运行。需要相同查询计划时，在目标库先用 SHOW INDEX 核对列序及升降序，备份后在维护窗口仅执行缺失的 ADD INDEX 子句。核对 EXPLAIN ANALYZE 和写入延迟。回退时仅删除本次新增的索引，保留原索引。

索引声明见[统计索引](../backend/db/migrations/statistics_indexes.sql)和[通知排序索引](../backend/db/migrations/notification_order_index.sql)。例如一份上月提交、今天完成的申请计入今天的办理趋势，但不会进入仅按近七天提交时间选出的状态分布。比较图表和明细时应先核对所用时间列。

## 6. 写入恢复

需要确认结果的写入使用 `operationId`。例如审批事务已经提交，但浏览器在收到响应前断网。此时浏览器应查询原操作编号，再根据服务器结果决定如何显示。申请状态、审批任务和通知都以数据库事务为准。

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant S as Go API
    participant D as MySQL
    B->>B: 按用户与环境保存操作编号和输入
    B->>S: 发送带 operationId 的业务命令
    S->>D: 鉴权并登记待确认操作
    S->>D: 执行业务事务并保存原操作回执
    alt 浏览器收到确认结果
        S-->>B: 返回原操作结果
        B->>B: 刷新相关页面并清理恢复记录
    else 浏览器未收到可确认结果
        B->>S: 查询同一个 operationId
        S->>D: 在当前权限下读取已登记结果
        S-->>B: 返回原操作状态
    end
```

服务端对规范化后的命令计算哈希。同一用户、同一环境下，同一编号带相同命令可以读取已保存的结果，带不同命令则返回冲突。对于申请提交和审批等写入，登记和执行各有事务，最终业务状态与成功回执同事务提交。浏览器在 IndexedDB 按用户和环境存放恢复记录。存储不可用、结果待确认、业务成功后刷新失败，在界面上分别处理。

| 查询状态 | 含义 | 界面处理 |
| --- | --- | --- |
| `unknown` | 未读到已登记记录 | 结果仍待确认，可继续查原编号 |
| `pending` | 原操作已经登记，当前未见终态 | 保留恢复记录，按原操作处理 |
| `succeeded` | 服务端有成功回执 | 依据原回执刷新详情或列表 |
| `rejected` | 服务端有确定的拒绝结果 | 展示原错误，用户按提示修正 |
| `finalized` | 原操作已被显式终结 | 停止等待该编号，必要时由用户重新发起 |

显式终结要求用户确认并提交与原命令相符的内容。服务端复核权限、动作和输入一致性，只为原操作登记终态或返回已存在的结果。此动作有独立接口。依据见[操作登记与回执](../backend/internal/operation/record/record.go)、[原操作查询](../backend/internal/operation/operation.go)、[终结操作](../backend/internal/operation/finalize.go)、[前端写入](../frontend/src/shared/recovery/write-client.ts)和[恢复存储](../frontend/src/shared/recovery/storage.ts)。

### 6.1 五种标识分别解决什么问题

| 标识 | 生效范围 | 典型场景 |
| --- | --- | --- |
| `applicationId` 与 `applicationNo` | 一份申请 | 前者用于系统关联，后者便于用户检索。同一申请可有多次操作 |
| `expectedRevision` | 页面读取到的草稿版本 | 两个标签页编辑同一份草稿，较早读到的版本不能覆盖已保存的修改 |
| `approvalBasis` | 用户确认时的审批事实 | 草稿没变，流程重新发布或参与人相关事实发生变化，也需要重新预览 |
| `operationId` | 某用户在某一环境中的一次写入意图 | 响应丢失后查询同一编号，确认原写入是否已经执行 |
| `generation` | 一代业务数据 | 开发重置后，旧环境的请求、操作记录和通知不能混到新环境 |

审批依据和操作摘要承担不同职责。[预览服务](../backend/internal/procurement/application/preview/approval.go)对审批事实生成 SHA-256 摘要和 HMAC-SHA256 签名，当前多流程依据使用 `v3` 格式。提交时服务端重新读取并核对事实。[命令摘要](../backend/internal/domain/command/canonical.go)对规范化后的命令内容计算 SHA-256，用于发现同一操作编号携带不同输入。两个值的用途不同，不能相互替代。

### 6.2 并发与失败的处理顺序

1. **登记。** 规范化命令，查找相同环境、用户和操作编号下的记录。已有终态时还要核对身份、操作内容和结果可见性。
2. **执行。** 业务事务取得操作锁，重新读取状态。另一请求可能已在登记与加锁之间完成。创建和更新草稿共用 [executeDraftWrite](../backend/internal/procurement/application/draft_write.go)，事务内各自处理创建与更新规则。
3. **提交。** 成功回执随业务变更一同提交。确定拒绝按业务规则保存错误。若无法确定提交是否成功，客户端保留原编号。
4. **恢复。** 查询原操作。明确终结需要复核原命令、权限和用户确认。尚未登记的操作可以写入终结记录，已经成功的提交不会被终结操作撤销。

[公共重试逻辑](../backend/internal/service/shared/transactions.go)最多执行 3 次，两次等待分别为 20 和 40 毫秒。具体调用方决定可重试的错误。已回滚写入可以针对 MySQL 死锁或锁等待超时重试。提交结果未知时改查原操作，不能从网络超时推断事务已经回滚。

### 6.3 采购提交后的页面选择

| 当前证据 | 页面动作 | 核对重点 |
| --- | --- | --- |
| 已保存草稿，尚未发出提交 | 有效预览可恢复确认页，否则重新预览 | 恢复页面仍需用户确认，预览不触发正式提交 |
| 已发出提交，响应丢失 | 按原操作编号查询，结果未明时保留恢复入口 | 查询本身不产生第二次提交 |
| 已明确提交成功，读取详情失败 | 展示提交成功及读取失败，提供“重试读取” | 重试成功后通过“查看申请详情”打开已提交的申请 |
| 已明确成功，本地恢复记录删除失败 | 提供“重试清理” | 清理只处理对应恢复记录 |

[提交结果处理](../frontend/src/features/applications/purchase-form/submission.ts)单独读取详情，按申请编号、修订和首个任务等字段核对回执。[公共缓存刷新](../frontend/src/shared/query/invalidation.ts)负责更新当前身份下的关联列表、工作台和统计，避免重复安排详情读取。提示和按钮见[采购表单反馈](../frontend/src/features/applications/purchase-form/components/PurchaseFormFeedback.tsx)。

## 7. 通知交付

1. 提交及审批事务把需要通知的事件存入 `outbox_events`。步骤激活对应 `task.activated`，申请完结对应 `application.approved` 或 `application.rejected`。
2. 发布循环领取待发记录并取得本次租约，收到 RabbitMQ 发布确认后更新发布状态。失败可以按规则重试，达到上限的记录可从维护入口查看。
3. 消费循环核对事件来源和接收人，按环境代次、事件编号和接收人去重写入数据库。消费结果和通知记录由数据库约束保护。数据库中已保存的可重试记录由数据库失败重试循环分批处理。
4. 站内通知写入后可经 Redis Pub/Sub 给 API 发提示。API 按已认证的接收人及环境转发 SSE。浏览器收到提示后重查 HTTP 接口。铃铛关闭时读未读数，打开时读分页列表。页面可见时每 30 秒补查，覆盖未启用推送和断线的情况。
5. 运维重投先预览原失败记录，再按事件编号、环境代次及预期重投次数确认。重投复用原事件身份，已有唯一约束继续去重。

设计取舍是允许消息重试或重复到达，由数据库去重得到一条可见通知。审批事务完成、消息已发布和浏览器看到通知是三个不同的时间点。数据库中的通知正文可在 SSE 中断后继续读取。依据见[发布流程](../backend/internal/notification/publisher/run.go)、[消费落库](../backend/internal/notification/consumer/store.go)、[存储重试](../backend/internal/notification/consumer/retries.go)、[SSE](../backend/internal/notification/live/stream.go)、[通知读取和补查](../frontend/src/features/notifications/queries.ts)和[重投](../backend/internal/notification/replay/replay.go)。

主管完成中间步骤后，申请仍处于审批中。复核人收到新任务的激活通知，点击时带上该任务编号。最终通过或驳回后，申请人收到结果通知。排查时用申请编号串起整单，用任务编号区分两个步骤。页面进入详情后重新检查访问资格，点击链接与标记已读分别执行。

### 7.1 消息异常时如何定位

| 现场现象 | 先看什么 | 后续处理 |
| --- | --- | --- |
| 申请已提交，审批人尚未收到通知 | 申请的当前任务、关联事件和 `outbox_events` | 若待办已创建，可直接从审批中心办理。根据待发记录判断发布进度 |
| 发布成功后进程在回写前退出 | 待发记录状态、尝试次数和租约到期时间 | 租约到期后可能重新投递。回写要匹配领取凭据，避免旧发布者覆盖新结果 |
| 相同事件再次送达 | 环境代次、事件 ID、接收人 ID | 消费登记和通知唯一键识别重复。发布次数和最终通知条数可以不同 |
| 通知已入库，页面未及时变化 | 当前接收人、环境、未读数和 HTTP 列表 | 实时提示只触发重查，仍可通过定时补查读取已保存的通知 |

[发布存储逻辑](../backend/internal/notification/publisher/store.go)对可重试发布失败采用 1、5、30、120 秒的等待安排，第 5 次失败进入失败状态。该时间表属于发布侧。消费侧的数据库失败重试由[独立循环](../backend/internal/notification/consumer/retries.go)处理。失败重投的参数和预览步骤见[维护指南](development.md#维护与常见问题)。

## 8. 接口与统计口径

### 8.1 HTTP 接口

| 模块 | 路径和用途 |
| --- | --- |
| 探活 | `GET /api/health` 检查进程存活，`GET /api/ready` 检查数据库就绪，`GET /api/status/redis` 查看 Redis 状态 |
| 账号和会话 | `GET /api/session` 读取当前会话。`POST /api/session/login`、`POST /api/session/:sessionId/refresh`、`POST /api/session/:sessionId/logout` 分别登录、刷新和退出。`GET /api/profile` 读取个人资料 |
| 采购申请 | `GET /api/applications` 读取本人或组织列表，`GET /api/applications/departments` 读取组织筛选选项，`GET /api/applications/:applicationId` 读取详情 |
| 采购写入 | `POST /api/applications/draft` 新建或复制，`PUT /api/applications/:applicationId/draft` 更新草稿，`POST /api/applications/:applicationId/submit` 确认提交 |
| 审批预览 | `GET /api/applications/:applicationId/approval-preview` 获取预览，`GET /api/applications/:applicationId/approval-preview-context/:previewContextId` 恢复指定预览。可选采购流程从 `GET /api/procurement-flows/options` 读取 |
| 审批任务 | `GET /api/tasks` 读取待办或已办，`POST /api/tasks/:taskId/decision` 处理任务 |
| 流程管理 | `GET /api/flows` 列出流程，`POST /api/flows` 新建。流程下的具体路径见下表 |
| 通知 | `GET /api/notifications` 分页，`GET /api/notifications/unread-count` 查未读数，`POST /api/notifications/:id/read` 标记已读，启用实时提示时可连接 `GET /api/notifications/stream` |
| 原操作 | `GET /api/operations/:operationId` 查询结果，`POST /api/operations/:operationId/finalize` 显式终结 |
| 汇总与维护 | `GET /api/dashboard` 读个人工作台，`GET /api/statistics` 读统计。开发重置启用时才注册 `POST /api/dev/reset` |

| 流程接口 | 用途 |
| --- | --- |
| `GET /api/flows/:flowId/draft`、`PUT /api/flows/:flowId/draft` | 读取和保存共享草稿 |
| `GET /api/flows/:flowId/versions`、`GET /api/flows/:flowId/versions/:versionId` | 读取版本列表和版本详情 |
| `GET /api/flows/:flowId/approver-candidates`、`GET /api/flow-approver-candidates` | 读取某个流程的审批候选人，或读取通用候选人 |
| `POST /api/flows/:flowId/publish`、`PUT /api/flows/:flowId/status` | 发布指定草稿修订，或更新流程启停状态 |

当前读取修订为 `2`，多流程写入契约为 `go-api-multiflow-v1`。业务错误响应包含 `code`、`message`、`retryable`、`requestId`，按场景补充字段错误或操作状态。读取失败、权限不足、修订冲突和结果待确认的处理依据来自错误码及操作状态。后端保存实际响应样例，2026-12-18 起 Web 与 Android 共用由 Go 生成的契约镜像。路径和字段以[路由](../backend/internal/router/router.go)、[错误渲染](../backend/internal/controller/errors.go)、[契约样例](../backend/internal/integrationtest/testdata/contracts/)和[共享契约](../packages/flowline-core/src/generated/contract.json)为准。

申请摘要的 `currentApproverName` 取自当前待办。`approvers` 按提交快照的步骤顺序返回姓名，重复步骤保留，`approverCount` 由服务端按人员编号去重。名单不返回人员编号。草稿名单为空，历史单人快照按一人处理。保留 `approverNames` 兼容旧客户端。只有文本时完整显示，不按标点推算人数。

组织申请列表使用 `includeDepartments=false`，由流程管理员独立请求 `GET /api/applications/departments`。部门选项取自已提交申请，不受当前分页限制。旧客户端省略参数或显式传入 `true` 时继续随组织列表返回部门。

### 8.2 统计口径

| 指标 | 查询口径 |
| --- | --- |
| 当前状态汇总 | 按所有已提交申请的当前状态计数，含审批中、已通过、已驳回 |
| 区间状态分布 | 按提交时间选出近 7 天或 30 天申请，再按这些申请的当前状态计数 |
| 按日办理趋势 | 按完成日期统计已通过和已驳回数量。北京时间内无记录的日期补零 |
| 平均办理耗时 | 从申请提交到最终完成的时间差，按已发布流程版本分组。仅取所选完成区间内已通过或已驳回的申请，每组同时报告样本量 |
| 组织申请明细 | 仅流程管理员可读。列表和部门候选分开查询，翻页可以复用已读取的部门选项 |

耗时包含等待处理的时间，适合描述该样本的办理时长。若要比较业务改进或做因果解释，还需要另行设计样本和比较方案。概览可复用短时间 Redis 缓存，读取前仍检查用户资格，手动刷新可回源。依据见[统计 SQL 与权限](../backend/internal/statistics/statistics.go)、[统计缓存](../backend/internal/statistics/overview_cache.go)和[组织列表](../backend/internal/procurement/application/list.go)。

### 8.3 一次采购提交的接口示例

以下为字段示意。尖括号表示需要从当前登录、草稿或预览取得的值。请求中的 `operationId` 使用本次提交的 UUID。草稿保存和提交是两个不同操作。

```http
POST /api/applications/<applicationId>/submit HTTP/1.1
Content-Type: application/json
Authorization: Bearer <access-token>
X-Environment-Generation: <generation>
X-Flowline-Write-Contract: go-api-multiflow-v1

{
  "operationId": "69efb692-13e3-4325-b886-79b985adcd70",
  "expectedRevision": 3,
  "approvalBasis": "<本次预览返回的完整依据>"
}
```

[提交入口](../backend/internal/procurement/submission/submit.go)将请求体大小限制为 16 KiB，接收上述三个字段。服务端从已保存的草稿读取采购内容和金额。下面列出[前端提交接口](../frontend/src/features/applications/api/submission.ts)核对的回执字段，示例值仅说明格式。

```json
{
  "applicationId": "9217f22a-9ae5-4dc4-a30e-aee72f174596",
  "applicationNo": "CG-20261212-000042",
  "taskId": "2d2a3e70-6d41-4223-a678-c725abbd3be7",
  "revision": 4,
  "submittedAt": "2026-12-12T02:30:00Z",
  "status": "pending",
  "operationStatus": "succeeded"
}
```

这里 `status` 描述申请还在等人审批，`operationStatus` 表示提交动作已经成功。前端同时核对申请 ID、任务 ID、修订号和提交时间。若回执无法确认，按原编号查结果。

| 服务端信息 | 页面如何处理 |
| --- | --- |
| `REVISION_CONFLICT` | 读回最新草稿，核对本地修改后再保存或重新预览 |
| `APPROVAL_BASIS_CHANGED` | 重新读取步骤和审批人，用户再次确认 |
| `TASK_NOT_ACTIVE` | 重读任务及申请进度，停止按旧任务继续操作 |
| `OPERATION_CONFLICT` | 查原操作。冲突响应可以带有原操作的成功状态，不能据此认定当前新输入已执行 |
| `not_registered` | 仅在明确的写入拒绝响应中表示未登记。前端还要核对操作编号、HTTP 状态和错误码 |
| `unknown` | 查询暂未找到记录，保留原编号继续核对 |

[状态定义](../backend/internal/contract/contract.go)分别约束查询、写入错误、操作冲突和写入成功。数据库操作表持久化四个状态，`unknown` 和 `not_registered` 是接口场景的额外表达。客户端处理见[恢复协议](../frontend/src/shared/recovery/protocol.ts)。

### 8.4 契约的维护位置

[导出命令](../backend/cmd/flowline/contract_export.go)从 Go 读取公开错误码、操作状态、8 个写入动作、采购上限及版本信息。[同步脚本](../frontend/scripts/sync-contract.mjs)生成前端 JSON、TypeScript 定义并同步响应样例。修改规则时更新后端来源，再按[契约同步说明](development.md#接口契约)更新镜像。

读取响应头 `X-Flowline-Read-Revision` 标识读取格式，写入头 `X-Flowline-Write-Contract` 标识相应用途的写入协议。申请的 `revision` 只描述当前业务数据版本。前端还将 `createDraft` 和 `updateDraft` 映射到同一种保存草稿恢复动作，见[恢复接口](../frontend/src/shared/recovery/api.ts)。

## 9. 部署与运行证据

| 事项 | 当前入口或实现 |
| --- | --- |
| 本地运行 | 按[项目首页](../README.md)和[开发指南](development.md)准备依赖、初始化数据库、配置 HTTPS。日常用根目录 [Local.ps1](../scripts/Local.ps1) 启动、查看状态和停止 |
| 最小数据库权限 | `flowline_migrator` 负责建库与维护，`flowline_runtime` 用于 API，`flowline_worker` 用于消息后台。API 和后台各自使用本地配置。[初始化授权](../backend/internal/maintenance/installation/permissions.go) |
| 日志和观测 | 从响应的 `X-Request-ID` 与错误体的 `requestId` 对应服务日志。HTTP 日志记录请求方法、路由模板、状态及耗时。通知故障还可看进程就绪、发布状态和消费记录。[请求日志](../backend/internal/controller/http.go) |
| 数据核对 | `flowline check-consistency` 核对申请、快照、任务、事件和通知来源。通知重投与数据库一致性检查有各自入口。[一致性检查](../backend/internal/maintenance/consistency/check.go) · [维护命令](../backend/cmd/flowline/maintenance.go) |
| 代码与契约验证入口 | CI 包含前端类型、单元测试及构建，后端构建、检查及测试，以及隔离契约核对。仓库提供使用真实 HTTP 的隔离采购场景，也提供浏览器和消息代理验证入口。[CI](../.github/workflows/ci.yml) · [验证命令](development.md#测试与检查) |

评审时可区分三种证据。源码说明当前实现检查了什么。数据库约束说明哪些重复或状态组合会被拒绝。隔离运行的日志、截图和报告用于证明具体环境的实际结果。本文依据源码和数据库结构，具体的通过率、消息延迟、并发容量和生产可用性需要以相应运行记录为依据。

| 评审问题 | 可检查的验证场景 |
| --- | --- |
| 是否按顺序创建待办，驳回后是否停止 | 隔离采购场景分别检查中间通过、末步完结及驳回。[采购集成用例](../backend/internal/integrationtest/procurement_test.go) |
| 原操作丢失响应后如何区分已成功、待确认或终结 | 同一测试入口的恢复场景检查原操作查询、冲突与终结结果。[采购集成用例](../backend/internal/integrationtest/procurement_test.go#L143) |
| 统计数据和详情权限是否各按定义返回 | 报表用例通过 HTTP 读取不同身份可见的数据，核对组织列表与统计响应。[报表集成用例](../backend/internal/integrationtest/reporting_test.go) |
| 通知是否经过实际的消息代理和消费程序 | 消息代理用例验证传输，浏览器主流程验证采购与审批。验证通知入库和跨账号跳转还需接入隔离通知后台，见[检查范围](development.md#浏览器与通知检查)。[消息代理用例](../backend/internal/integrationtest/notification_broker_test.go) · [浏览器用例](../backend/internal/integrationtest/browser_suite_test.go) |

### 9.1 数据维护与运行诊断

| 场景 | 入口 | 数据保护措施 |
| --- | --- | --- |
| 首次安装 | [安装过程](../backend/internal/maintenance/installation/install.go) | 建立环境、授权并写入初始数据。示例申请和正式申请共用编号分配规则 |
| 开发环境重置 | [重置服务](../backend/internal/maintenance/development/reset.go) | 核对确认标志和环境代次，重置事务中重新装载种子数据，旧环境请求由代次隔离 |
| 调整资格或主管 | [用户变更](../backend/internal/maintenance/users/users.go) | 先预览，再核对身份及主管关系修订号。停用或移除审批资格时核对受影响步骤清单的摘要，防止依据过期清单执行 |
| 核对业务数据 | [一致性检查](../backend/internal/maintenance/consistency/check.go) | 在只读、可重复读事务中核对 SQL 规则、回执、提交快照、流程定义与通知来源，输出问题清单 |

排查时先区分范围。单次 HTTP 失败用 `requestId` 找对应请求日志。某次写入跨越多次 HTTP 请求时，用环境、用户和 `operationId` 找原操作。业务已完成但未收到消息时，从申请事件追到待发事件，再用事件与接收人定位消费记录。单看进程存活无法说明三者均已成功。

## 10. 答辩演示建议

| 顺序 | 展示内容 | 看什么 |
| --- | --- | --- |
| 1 | 管理员选择一套已发布流程，展示版本、步骤和人员规则 | 可编辑草稿、已发布版本和启用状态的区别 |
| 2 | 申请人填写采购单、查看审批预览并提交 | 申请编号、修订、首个待办，以及提交后可追溯的版本 |
| 3 | 按步骤切换对应审批账号处理任务 | 中间通过只激活下一步，终态记录最终决定，通知发给对应人员 |
| 4 | 从申请人侧重新查看详情和通知 | 快照、已完成步骤、历史事件与通知能对应同一申请 |
| 5 | 讲解一次请求响应丢失的恢复路径，结合原操作查询与数据库约束 | 区分浏览器暂时收不到回执和后端业务已提交，原操作编号用于确认事实 |

演示账号、访问地址和数据初始化见[开发指南的演示登录](development.md#演示登录)。可通过[项目入口](../README.md)返回本地启动说明。
