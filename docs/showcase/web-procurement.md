# 一张采购单如何确定金额和审批人

2026-12-18 · Web 技术说明。沿[两分钟实录](live.mp4)追踪 **CG-20261218-000049**。申请人采购两台投影仪，合计 2,561.00 元，主管审批。**提交前，审批人变化需要重新确认。提交后，历史申请沿用提交时确定的人员和顺序。**

[返回项目首页](../../README.md) · [实录时间表](README.md) · [复验方法](#复验方法)

| 时间 | 申请人或主管看到了什么 | 读代码时追踪什么 |
| --- | --- | --- |
| 00:00 至 00:25 | 填明细、查看审批人 | 原始输入如何变成整数分，已选流程如何解析为具体人员 |
| 00:25 至 00:42 | 提交后出现申请编号，主管收到消息 | 提交使用哪个修订、哪个审批依据，首个任务发给谁 |
| 00:42 至 01:00 | 主管核对金额和审批节点 | 手机和 Web 读取同一份已提交内容 |
| 01:33 起 | 申请人返回 Web 核对签批 | 已固定的审批名单如何与变化中的任务状态组合 |

流程配置发生在录制之前。下文的并发修改和两级复核使用独立测试样例，未改动实录中的申请。

## 1. 两台投影仪为什么合计 2,561.00 元

[明细组件](../../frontend/src/features/applications/purchase-form/components/PurchaseLineItems.tsx)用 Ant Design Form.List 管理行。React 按 field.key 渲染，复制时给新行生成独立标识，撤销删除时按原位置插回。行号会随增删改变，所以复制一行不能沿用原行的业务标识。

[金额分析](../../frontend/src/shared/utils/money.ts)保留输入文字，按十进制拆分元和小数部分。[共享运算](../../packages/flowline-core/src/money.ts)校验单价、数量和小计范围。按实录金额复算，单价 1,280.50 元对应 128050 分，乘 2 得 256100 分，展示时再格式化。输入框内不含千位分隔符。

| 输入 | 表单如何处理 |
| --- | --- |
| 单价留空 | 草稿允许稍后补齐。提交前必须填齐，不能把空值计为零 |
| 单价为 0 | 可识别的零价，页面提示核对 |
| 输入 1280.505 | 超过两位小数，指出单价问题，不能悄悄四舍五入 |
| 每行合法但累加超限 | 报告合计超限，阻止生成提交确认内容 |

[Web 金额测试](../../frontend/src/features/applications/contract.test.ts)覆盖两行累加、零价、空值、精度和上限。[Go 领域测试](../../backend/internal/domain/application/submission_test.go)验证服务端也拒绝不完整的提交。

## 2. 主管审批这一步从哪里来

流程管理员在[顺序设计器](../../frontend/src/features/flows/designer/EditorSections.tsx)编排最多五步。步骤可配置为申请人的直属主管。流程里保存的是选人规则，预览时才能结合申请人确定具体主管。

| 范围 | 哪个操作会改变它 | 如何避免误覆盖 |
| --- | --- | --- |
| [本地编辑历史](../../frontend/src/features/flows/designer/editor-history.ts) | 修改步骤时记录内容和选中节点，最多撤销 50 步 | 撤销后再编辑会清空重做栈。载入草稿清空两栈，撤销不会回滚服务端发布 |
| [共享草稿](../../frontend/src/features/flows/designer/useFlowEditor.ts) | 管理员保存时携带读到的 draftRevision | 读取最新草稿只打开对照内容，显式选择“使用此草稿替换本地输入”才覆盖编辑区 |
| [已发布版本](../../frontend/src/features/flows/designer/flow-editor-write.ts) | 对已有流程确认发布，先保存确认内容，再按保存回执里的修订发布 | 不自行推算修订号。内容未变可能复用版本，发布也不会自动启用流程 |

**如果另一位管理员在保存与发布之间修改了草稿呢？** [发布事务](../../backend/internal/flow/design_write.go)先查该修订的发布回执。已有回执就返回原结果。没有回执时锁定草稿，修订不符返回 409，避免把别人刚写的内容当作自己确认的版本发布。

[编辑器测试](../../frontend/src/features/flows/designer/useFlowEditor.test.tsx)用三个修订说明边界。保存带 1，回执给 2，发布必须带 2。连续确认只发布一次。读取修订 3 后，本地输入仍保留，显式应用后才换成 3。这项测试使用模拟接口。

## 3. 为什么确认前还要再读一次预览

1. [表单控制器](../../frontend/src/features/applications/purchase-form/usePurchaseFormController.ts)首次保存后把新建地址替换为草稿编辑地址。预览失败时，申请人可以回到同一张已保存草稿，不需要重建。
2. [提交编排](../../frontend/src/features/applications/purchase-form/submission-actions.ts)先核对未确认的原操作，再保存并读取审批预览。[确认内容](../../frontend/src/features/applications/purchase-form/submission.ts)要求申请 ID、申请修订、所选流程一致且可提交。它复制并冻结明细、金额、审批步骤和具体人员，保留当前身份、环境代次和审批依据 approvalBasis。
3. 申请人点击确认时，控制器再次检查会话、草稿和最新预览。即使金额没变，主管变更也可能使审批依据失效。此时保留草稿，提示重新核对，不发送提交。
4. 第二次读取与写入之间仍可能发生变化。[Go 提交事务](../../backend/internal/procurement/submission/execution.go)在锁内检查 expectedRevision 并重算审批计划。草稿过期返回 REVISION_CONFLICT，审批依据失效返回 APPROVAL_BASIS_CHANGED。两者都要求重新核对。

[表单编排测试](../../frontend/src/features/applications/purchase-form/purchase-workflow.test.ts)在预览后修改源明细，确认数量仍为 2，再更换审批依据并断言提交调用为零。[写入锁测试](../../frontend/src/features/applications/purchase-form/usePurchaseWriteState.test.ts)检查冲突核对期间表单与确认框仍锁定。[提交 API 测试](../../frontend/src/features/applications/api/submission.test.ts)覆盖响应不明时如何查询原操作。

## 4. 两次 409 分别保护什么

设同一张草稿被两个标签页打开。A 保存后修订从 r 变为 r′，B 仍持有 r。[隔离测试 recovery](../../backend/internal/integrationtest/procurement_test.go#L175-L223)用同一申请 ID 构造这个时序。

| B 的请求 | 服务端结果 | 前端应如何处理 |
| --- | --- | --- |
| 换新操作编号，带 r 保存草稿 | [草稿事务](../../backend/internal/procurement/application/draft_write.go)返回 409 REVISION_CONFLICT，列表仍只有一张草稿 | 回读当前状态。仍是草稿时保留输入，核对最新内容后再编辑 |
| 获取最新有效预览，却带 r 提交 | 提交事务仍返回 409 REVISION_CONFLICT。沿用该提交操作编号重放，仍返回原拒绝结果 | 最新审批依据不能替代最新申请修订。重新读取草稿并预览，不能只换操作编号重试 |

[冲突回读](../../frontend/src/features/applications/purchase-form/draft-write.ts)还区分已离开草稿、无权限和读取失败。[对应测试](../../frontend/src/features/applications/purchase-form/draft-write.test.ts)逐项验证。遇到 409 要看业务错误码和原操作状态。若响应表明原操作已成功，先查回执，避免把成功误报成修订冲突。

## 5. 发布新版本后，旧申请由谁审批

假设这笔投影仪采购提交后，管理员给新版本增加财务复核。旧申请不会凭空多出一道任务。新申请选用已启用的新版本时，才会按新配置预览。

- **提交时固定内容。** [提交事务](../../backend/internal/procurement/submission/execution.go)把申请编号、申请人、流程版本、顺序步骤、具体审批人及采购内容写入 schemaVersion 2 快照，并建立首个待办。浏览器关闭后仍可读取这些事实。
- **签批时推进任务。** [决策事务](../../backend/internal/procurement/approval/execution.go)按已保存步骤校验任务、处理人和顺序。通过且还有下一步时，给快照中的下一位创建待办。最后一步通过才完成申请。
- **读取时合并进度。** [详情服务](../../backend/internal/procurement/application/detail.go)从快照取明细和名单，结合任务补充状态、意见与时间。[Web 解析器](../../frontend/src/features/applications/api/detail.ts)检查步骤与任务是否匹配，[详情页面](../../frontend/src/features/applications/detail/ApplicationDetailPage.tsx)从 active 步骤定位当前审批人。

[两级审批集成测试](../../backend/internal/integrationtest/procurement_test.go#L35-L134)验证“主管处理中、复核等待”到“主管已通过、复核处理中”，再到审批完成。实录验证单笔申请的跨端结果。提交后重新发布流程的推演依据是上述事务读写路径，这两个场景均未在审批中途重新发布流程。

## 复验方法

按[开发指南](../development.md)准备工作区。以下命令从仓库根目录用 PowerShell 执行。最后两项由[隔离脚本](../../backend/scripts/Test-Integration.ps1)创建临时 MySQL 和 Redis，需本机 MySQL、可用的 Docker 和脚本指定的本地 Redis 镜像。

```powershell
pnpm --dir frontend test:run src/features/applications/contract.test.ts src/features/applications/purchase-form src/features/applications/api/submission.test.ts src/features/approvals/decision/parity.test.ts src/features/flows/designer/useFlowEditor.test.tsx
go -C backend test -count=1 ./internal/domain/application
pwsh -NoProfile -File ./backend/scripts/Test-Integration.ps1 -Scenario recovery
pwsh -NoProfile -File ./backend/scripts/Test-Integration.ps1 -Scenario approval
```

2026-12-18 本地复验，Web 7 个文件 31 项通过，Go 采购领域测试通过。recovery 和 approval 均通过，隔离数据一致性检查各为 0 错误、0 警告。
