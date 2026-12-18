import { centsToYuan, purchaseCents } from '@flowline/core/money'
import { parseApplicationStatus } from '@/shared/adapters/application-summary'
import { parseApprovalSteps, parseStepProgress } from '@/shared/adapters/approval-steps'
import { parseFlowSelection } from '@/shared/adapters/flow-selection'
import { formatTaskDuration, parseTaskResult } from '@/shared/adapters/task-summary'
import { http } from '@/shared/http/client'
import { isUuid } from '@/shared/http/fields'
import { applicationQueryKeys } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import { getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import type { ReadApplication, ReadApplicationDetail, ReadEvent, ReadSnapshot } from '@/shared/types/application'
import type { ApprovalStepProgress, ReadTask } from '@/shared/types/approval'
import { errorResponse } from '@/shared/utils/errors'
import {
  calculateLineAmountCents,
  MAX_PURCHASE_AMOUNT_CENTS,
  MAX_PURCHASE_QUANTITY,
  MAX_UNIT_PRICE_CENTS,
} from '@/shared/utils/money'
import { useQuery } from '@tanstack/react-query'

/**
 * 将 Go 申请详情转换为页面展示模型。保留后端快照、任务和事件事实，不由页面补造审批结果。
 * 字段结构、金额与状态一致性问题在映射层直接抛错，避免页面展示看似完整但不真实的数据。
 */

type Row = Record<string, unknown>

const object = (v: unknown, label: string): Row => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${label}格式无效。`)
  return v as Row
}

const text = (r: Row, k: string, nullable = false): string | undefined => {
  const v = r[k]
  if (nullable && v === null) return undefined
  if (typeof v !== 'string') throw new Error(`后端详情字段${k}无效。`)
  return v
}

const date = (r: Row, k: string, nullable = false): string | undefined => {
  const v = text(r, k, nullable)
  if (v !== undefined && !Number.isFinite(Date.parse(v))) throw new Error(`后端详情时间${k}无效。`)
  return v
}

const int = (r: Row, k: string, nullable = false): number | undefined => {
  const v = r[k]
  if (nullable && v === null) return undefined
  if (!Number.isSafeInteger(v) || Number(v) < 0) throw new Error(`后端详情字段${k}无效。`)
  return Number(v)
}

function person(value: unknown) {
  const r = object(value, '申请人')
  return { id: text(r, 'id')!, name: text(r, 'name')!, department: text(r, 'department')! }
}

function lines(value: unknown, submitted: boolean) {
  if (!Array.isArray(value)) throw new Error('后端申请明细无效。')
  let amountCents = 0
  const items = value.map((entry) => {
    const r = object(entry, '申请明细')
    const key = text(r, 'lineId')!
    const quantity = int(r, 'quantity', true)
    const priceCents = int(r, 'unitPriceCents', true)
    if (priceCents !== undefined && priceCents > MAX_UNIT_PRICE_CENTS) throw new Error('申请明细单价超出范围。')
    if (quantity !== undefined && (quantity < 1 || quantity > MAX_PURCHASE_QUANTITY))
      throw new Error('申请明细数量超出范围。')
    const subtotal = int(r, 'subtotalCents', true)
    const expected =
      quantity === undefined || priceCents === undefined
        ? undefined
        : (calculateLineAmountCents(priceCents, quantity) ?? undefined)
    // 小计必须等于数量 × 单价，防止页面金额与后端事实不一致。
    if (subtotal !== expected || (subtotal !== undefined && subtotal > MAX_PURCHASE_AMOUNT_CENTS))
      throw new Error('申请明细小计与数量、单价不一致。')
    amountCents += subtotal ?? 0
    if (submitted && (quantity === undefined || priceCents === undefined || !text(r, 'name') || !text(r, 'unit')))
      throw new Error('已提交申请明细缺少必填项。')
    if (
      (r.name !== null && typeof r.name !== 'string') ||
      (r.spec !== null && typeof r.spec !== 'string') ||
      (r.unit !== null && typeof r.unit !== 'string')
    )
      throw new Error('后端明细文本字段无效。')
    return {
      key,
      ...(typeof r.name === 'string' ? { name: r.name } : {}),
      ...(typeof r.spec === 'string' ? { spec: r.spec } : {}),
      ...(typeof r.unit === 'string' ? { unit: r.unit } : {}),
      ...(quantity === undefined ? {} : { quantity }),
      ...(priceCents === undefined ? {} : { price: centsToYuan(priceCents) }),
    }
  })
  return { items, amountCents }
}

function mapTask(value: unknown, app: ReadApplication, steps: ApprovalStepProgress[]): ReadTask {
  const r = object(value, '审批任务')
  const taskStatus = r.status === 'todo' ? 'todo' : r.status === 'done' ? 'done' : undefined
  if (!taskStatus) throw new Error('后端任务状态无效。')
  const result = parseTaskResult(r.result, '后端任务结果无效。')
  const completed = date(r, 'completedAt', true)
  const created = date(r, 'createdAt')!
  const duration = completed ? formatTaskDuration(created, Date.parse(completed)) : '处理中'
  const approverId = text(r, 'approverId')!
  const fixed = steps.find((step) => step.stepId === r.stepId && step.taskId === r.id)
  // 任务必须与快照步骤的审批人、顺序和时间逐一对应，任何不一致都拒绝渲染。
  if (
    !fixed ||
    fixed.approver.id !== approverId ||
    fixed.order !== r.stepOrder ||
    fixed.name !== r.stepName ||
    fixed.activatedAt !== created ||
    fixed.completedAt !== (completed ?? null) ||
    (taskStatus === 'todo' ? fixed.state !== 'active' : fixed.state !== r.result)
  )
    throw new Error('任务与步骤事实不一致。')
  return {
    taskId: text(r, 'id')!,
    applicationId: text(r, 'applicationId')!,
    node: fixed.name,
    stepId: fixed.stepId,
    stepOrder: fixed.order,
    title: app.title,
    applicant: app.applicantName,
    department: app.department,
    amountCents: app.amountCents ?? 0,
    flow: app.flow,
    version: app.version,
    flowId: app.flowId,
    flowVersionId: app.flowVersionId,
    approverName: fixed.approver.name,
    approverId,
    status: taskStatus,
    created,
    ...(completed ? { completed } : {}),
    duration,
    ...(result ? { result } : {}),
    ...(r.opinion === null ? {} : { opinion: text(r, 'opinion')! }),
  }
}

function mapSnapshot(value: unknown): ReadSnapshot {
  const r = object(value, '提交快照')
  const applicant = person(r.applicant),
    flow = object(r.flow, '流程快照'),
    values = object(r.values, '表单快照')
  // 顺序审批快照必须使用 schemaVersion 2，并解析实际处理人清单；其他形态不猜测。
  if (r.schemaVersion !== 2 || !['applicantDirectManager', 'sequential'].includes(String(flow.assigneeRule)))
    throw new Error('后端快照审批规则无效。')
  const steps = parseApprovalSteps(r.steps)
  if (!steps.length || steps.some((step) => !step.approver.id)) throw new Error('提交快照缺少实际处理人。')
  const snapshotLines = lines(values.lines, true)
  const amountCents = purchaseCents(values.amountCents)
  if (!snapshotLines.items.length || snapshotLines.amountCents !== amountCents)
    throw new Error('提交快照总金额与明细不一致。')
  const submittedAt = date(r, 'submittedAt')!
  text(flow, 'description')
  return {
    submittedAt,
    title: text(values, 'title')!,
    purpose: text(values, 'purpose')!,
    needDate: text(values, 'needDate')!,
    remarks: text(values, 'remarks', true) ?? '',
    lines: snapshotLines.items,
    amountCents,
    applicantName: applicant.name,
    applicantDepartment: applicant.department,
    flowId: text(flow, 'flowId')!,
    flowName: text(flow, 'name')!,
    version: `v${int(flow, 'versionNo')}`,
    versionId: text(flow, 'id')!,
    steps,
  }
}

/**
 * 将服务端原始详情映射成页面通用模型。
 * HTTP金额使用整数分；展示字段再按页面需要生成。
 * 提交快照、实际任务和事件分别映射，不能把当前组织配置冒充提交时历史事实。
 * 结构或必需字段不合法时停止读取，避免页面拼出看似完整但不真实的详情。
 */
function mapGoApplicationDetail(value: unknown): ReadApplicationDetail {
  const root = object(value, '申请详情'),
    summary = object(root.application, '申请摘要'),
    applicant = person(summary.applicant),
    form = object(root.values, '申请表单')
  const id = text(summary, 'id')!,
    cents = form.amountCents === null ? null : purchaseCents(form.amountCents)
  const state = parseApplicationStatus(summary.status, '后端申请状态无效。'),
    submittedAt = date(summary, 'submittedAt', true)
  const formLines = lines(form.lines, state !== '草稿')
  const mapped: ReadApplication = {
    id,
    applicantId: applicant.id,
    applicantName: applicant.name,
    department: applicant.department,
    title: text(form, 'title', true) ?? '',
    amountCents: cents,
    status: state,
    flow: '采购审批',
    version: '',
    currentNode: '—',
    updatedAt: date(summary, 'updatedAt')!,
    createdAt: date(summary, 'createdAt')!,
    submittedAt,
    purpose: text(form, 'purpose', true) ?? '',
    needDate: text(form, 'needDate', true) ?? '',
    remarks: text(form, 'remarks', true) ?? '',
    lines: formLines.items,
    revision: int(summary, 'revision')!,
    applicationNo: text(summary, 'applicationNo')!,
    completedAt: date(summary, 'completedAt', true),
  }
  if (Object.hasOwn(summary, 'selectedFlowId')) {
    Object.assign(mapped, parseFlowSelection(summary))
    if (state === '草稿') {
      mapped.flow = mapped.selectedFlow?.name ?? (mapped.selectedFlowId ? '所选流程不可用' : '未选择流程')
      mapped.version = mapped.selectedFlow?.version ? `v${mapped.selectedFlow.version.versionNo}（尚未固定）` : ''
    }
  }
  if (!Array.isArray(root.tasks) || !Array.isArray(root.events)) throw new Error('后端详情任务或事件无效。')
  const snapshot = root.sequentialSnapshot == null ? undefined : mapSnapshot(root.sequentialSnapshot)
  if (state === '草稿' ? Boolean(snapshot) || root.tasks.length !== 0 : !snapshot || cents === null) {
    throw new Error('申请详情与任务或提交快照不一致。')
  }
  const approvalSteps = snapshot ? parseStepProgress(root.approvalSteps, snapshot.steps) : undefined
  if (snapshot) {
    // 流程摘要、发布版本与提交快照必须一致，避免详情展示错误的流程版本。
    if (
      mapped.selectedFlow &&
      (mapped.selectedFlow.id !== snapshot.flowId ||
        mapped.selectedFlow.version?.id !== snapshot.versionId ||
        mapped.selectedFlow.name !== snapshot.flowName)
    )
      throw new Error('流程摘要与提交快照不一致。')
    mapped.flowId = snapshot.flowId
    mapped.flowVersionId = snapshot.versionId
    mapped.flow = snapshot.flowName
    mapped.version = snapshot.version
    mapped.approvers = snapshot.steps.map(({ approver }) => ({ name: approver.name }))
    mapped.approverCount = new Set(snapshot.steps.map(({ approver }) => approver.id)).size
    mapped.approverNames = mapped.approvers.map((p) => p.name).join('、')
  }
  const tasks = root.tasks.map((t) => mapTask(t, mapped, approvalSteps ?? []))
  if (approvalSteps) {
    const active = approvalSteps.filter((step) => step.state === 'active')
    if (
      tasks.length !== approvalSteps.filter((step) => step.taskId !== null).length ||
      new Set(tasks.map((task) => task.taskId)).size !== tasks.length ||
      (state === '审批中' && active.length !== 1) ||
      (state !== '审批中' && active.length !== 0) ||
      (state === '已通过' && approvalSteps.some((step) => step.state !== 'approved')) ||
      (state === '已驳回' && approvalSteps.filter((step) => step.state === 'rejected').length !== 1)
    )
      throw new Error('申请与步骤状态不一致。')
    mapped.currentNode = active[0]?.name ?? '—'
  }
  if (tasks.some((task) => task.applicationId !== id)) throw new Error('申请详情与任务不一致。')
  const orderedTasks = [...tasks].sort((a, b) => a.stepOrder! - b.stepOrder!)
  const matched = new Set<string>()
  const events: ReadEvent[] = root.events.map((event) => {
    const e = object(event, '申请事件')
    const kind =
      e.kind === 'created'
        ? 'create'
        : e.kind === 'copied'
          ? 'copy'
          : e.kind === 'submitted'
            ? 'submit'
            : e.kind === 'taskActivated'
              ? 'task'
              : e.kind === 'approved'
                ? 'approve'
                : e.kind === 'rejected'
                  ? 'reject'
                  : undefined
    if (!kind) throw new Error('后端申请事件类型无效。')
    const time = date(e, 'occurredAt')!
    // 每个审批事件必须对应唯一任务，防止时间线与实际处理记录错位。
    const isTaskEvent = kind === 'task' || kind === 'approve' || kind === 'reject'
    const related = isTaskEvent
      ? orderedTasks.find(
          (task) =>
            !matched.has(`${kind}:${task.taskId}`) &&
            (kind === 'task'
              ? task.created === time
              : task.completed === time && task.result === (kind === 'approve' ? '通过' : '驳回')),
        )
      : undefined
    if (isTaskEvent && !related) throw new Error('审批事件无法对应实际步骤任务。')
    if (related) matched.add(`${kind}:${related.taskId}`)
    const sourceApplicationId = kind === 'copy' && isUuid(e.sourceApplicationId) ? e.sourceApplicationId : undefined
    return {
      id: `${id}:${int(e, 'sequence')}`,
      applicationId: id,
      kind,
      time,
      actor: text(e, 'actorName')!,
      ...(related ? { node: related.node, taskId: related.taskId } : {}),
      ...(e.opinion === null ? {} : { opinion: text(e, 'opinion')! }),
      ...(sourceApplicationId ? { sourceApplicationId } : {}),
      sequence: int(e, 'sequence'),
    }
  })
  if (events.some((event, index) => index > 0 && event.sequence! <= events[index - 1].sequence!))
    throw new Error('后端申请事件顺序无效。')
  if (cents !== null && formLines.amountCents !== cents) throw new Error('申请总金额与明细小计不一致。')
  return {
    application: mapped,
    tasks,
    events,
    ...(snapshot ? { snapshot } : {}),
    ...(approvalSteps ? { approvalSteps } : {}),
  }
}

export async function fetchReadApplication(id: string): Promise<ReadApplicationDetail> {
  if (!id) throw new Error('申请编号不能为空。')
  const { data } = await http.get<unknown>(`/applications/${encodeURIComponent(id)}`)
  return mapGoApplicationDetail(data)
}

export function useApplicationQuery(id: string, enabled = true) {
  const ready = useSessionReady(enabled && Boolean(id))
  const epoch = getSessionEpoch()
  return useQuery({
    queryKey: applicationQueryKeys.detail(id),
    queryFn: guardSessionQuery(epoch, () => fetchReadApplication(id)),
    enabled: ready,
  })
}

export function isApplicationUnavailable(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response?.status
  return status === 404 || isForbiddenQueryError(error) || errorResponse(error).code === 'NOT_FOUND'
}
