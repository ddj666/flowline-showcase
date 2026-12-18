import { WRITE_CONTRACT as version, WRITE_SUCCESS_STATUSES } from './generated/contract.generated.ts'
import { calculateLineAmountCents, purchaseCents } from './money.ts'

export type TaskDecision = '通过' | '驳回'
export const MAX_DECISION_OPINION_CHARACTERS = 500

/** 与 Go strings.TrimSpace 使用同一空白集合，恢复命令与实际请求必须保持一致。 */
export function normalizeDecisionOpinion(value: string): string | null {
  const normalized = value.replace(
    /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,
    '',
  )
  return normalized || null
}

/** 按 Unicode 字符计数，与 Go utf8.RuneCountInString 一致，不按 UTF-16 单元计数。 */
export function decisionOpinionLength(value: string): number {
  return Array.from(normalizeDecisionOpinion(value) ?? '').length
}

/** 页面提示和写入共用服务端意见规则，先规范化再计算字符数。 */
export function validateDecisionOpinion(decision: TaskDecision, opinion: string): string | null {
  if (decision === '驳回' && normalizeDecisionOpinion(opinion) === null) return '请填写驳回原因。'
  if (opinion.includes('\0')) return '审批意见不能包含空字符。'
  if (decisionOpinionLength(opinion) > MAX_DECISION_OPINION_CHARACTERS)
    return `审批意见不能超过 ${MAX_DECISION_OPINION_CHARACTERS} 个字符。`
  return null
}

export { version }
export type Target = { taskId: string; applicationId: string; number: string }
export type Pending = Target & {
  operationId: string
  revision: number
  createdAt: string
  contractVersion: typeof version
  command: {
    action: 'decideTask'
    method: 'POST'
    path: '/api/tasks/{taskId}/decision'
    targetId: string
    result: 'approved' | 'rejected'
    opinion: string | null
  }
}

export function decisionCommand(taskId: string, decision: TaskDecision, opinion: string): Pending['command'] {
  return {
    action: 'decideTask',
    method: 'POST',
    path: '/api/tasks/{taskId}/decision',
    targetId: taskId,
    result: decision === '通过' ? 'approved' : 'rejected',
    opinion: normalizeDecisionOpinion(opinion),
  }
}

export function prepare(
  target: Target,
  revision: number,
  decision: TaskDecision,
  opinion: string,
  operationId: string,
): Pending {
  const warning = validateDecisionOpinion(decision, opinion)
  if (warning) throw new Error(warning)
  return {
    ...target,
    operationId,
    revision,
    createdAt: new Date().toISOString(),
    contractVersion: version,
    command: decisionCommand(target.taskId, decision, opinion),
  }
}

function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效数据')
  return value as Record<string, unknown>
}
function str(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少字段')
  return value
}
function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('无效数字')
  return value
}
export type DetailTarget =
  | (Target & { personal: true })
  | Target
  | { taskId: string; applicationId: string; number?: undefined; notification: 'task' | 'result' }

export function detail(value: unknown, target: DetailTarget, userId: string) {
  const data = record(value),
    app = record(data.application),
    applicant = record(app.applicant),
    values = record(data.values)
  if (
    app.id !== target.applicationId ||
    (target.number !== undefined && app.applicationNo !== target.number) ||
    !Array.isArray(data.tasks) ||
    !Array.isArray(values.lines) ||
    !values.lines.length
  )
    throw new Error('申请不匹配')
  const task = data.tasks.map(record).find((t) => t.id === target.taskId)
  const personal = 'personal' in target && target.personal === true
  const resultOnly = personal || ('notification' in target && target.notification === 'result')
  const status = str(app.status)
  if (
    (!personal && (!task || task.applicationId !== app.id)) ||
    (resultOnly ? applicant.id !== userId : task?.approverId !== userId) ||
    !['pending', 'approved', 'rejected'].includes(status)
  )
    throw new Error('任务不匹配')
  const lines = values.lines.map((v) => {
    const r = record(v)
    const qty = count(r.quantity),
      price = count(r.unitPriceCents),
      sum = count(r.subtotalCents)
    if (calculateLineAmountCents(price, qty) !== sum) throw new Error('金额不符')
    return { name: str(r.name), unit: str(r.unit), qty, price, sum, spec: r.spec ? str(r.spec) : '' }
  })
  const cents = purchaseCents(app.amountCents)
  if (lines.reduce((n, l) => n + l.sum, 0) !== cents) throw new Error('合计不符')
  if (!Array.isArray(data.approvalSteps) || !data.approvalSteps.length) throw new Error('缺少审批步骤')
  const steps = data.approvalSteps.map((v) => {
    const r = record(v),
      person = record(r.approver)
    return {
      name: str(r.name),
      person: str(person.name),
      userId: str(person.id),
      state: str(r.state),
      taskId: r.taskId,
      opinion: r.opinion ? str(r.opinion) : '',
      time: r.completedAt ? str(r.completedAt) : '',
    }
  })
  const active = steps.filter((s) => s.state === 'active')
  const canDecide =
    !resultOnly &&
    status === 'pending' &&
    task?.status === 'todo' &&
    str(applicant.id) !== userId &&
    active.length === 1 &&
    active[0].taskId === task.id &&
    active[0].userId === userId
  return {
    status,
    number: str(app.applicationNo),
    canDecide,
    revision: count(app.revision),
    title: str(app.title),
    applicant: str(applicant.name),
    department: str(applicant.department),
    cents,
    lines,
    steps,
    purpose: str(values.purpose),
    date: str(values.needDate),
    remarks: values.remarks ? str(values.remarks) : '',
  }
}

// Go 对未登记编号只返回 operationId 和 unknown，已登记操作还必须匹配写契约。
export function unresolved(value: unknown, p: Pending) {
  const row = record(value)
  if (row.operationId !== p.operationId || p.contractVersion !== version) return false
  if (row.action !== undefined || row.result !== undefined || row.error !== undefined) return false
  return (
    (row.status === 'unknown' && row.contractVersion === undefined) ||
    (row.status === 'pending' && row.contractVersion === version)
  )
}

export function finalizeRequest(p: Pending) {
  const { command, contractVersion } = p
  if (
    contractVersion !== version ||
    command.action !== 'decideTask' ||
    command.method !== 'POST' ||
    command.path !== '/api/tasks/{taskId}/decision' ||
    command.targetId !== p.taskId ||
    !p.taskId ||
    !p.operationId ||
    !['approved', 'rejected'].includes(command.result) ||
    normalizeDecisionOpinion(command.opinion ?? '') !== command.opinion ||
    validateDecisionOpinion(command.result === 'approved' ? '通过' : '驳回', command.opinion ?? '')
  )
    throw new Error('原审批命令不匹配')
  return { confirmed: true as const, contractVersion, command }
}

// 直接响应与查询的 result 使用同一业务结构。旧回执缺修订时只推算下一版下限。
export function parseDecisionResult(
  value: unknown,
  expected: {
    taskId: string
    applicationId: string
    decision: TaskDecision
    expectedRevision: number
    contractVersion: string
  },
) {
  const r = record(value)
  const status = r.applicationStatus
  const time = str(r.completedAt)
  const revision = count(expected.expectedRevision)
  const applicationRevision = count(r.applicationRevision === undefined ? revision + 1 : r.applicationRevision)
  if (
    expected.contractVersion !== version ||
    str(r.taskId) !== expected.taskId ||
    str(r.applicationId) !== expected.applicationId ||
    !WRITE_SUCCESS_STATUSES.some((allowed) => allowed === r.operationStatus) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(time) ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString().slice(0, 19) !== time.slice(0, 19) ||
    applicationRevision <= revision ||
    (status !== 'approved' && status !== 'pending' && status !== 'rejected') ||
    (status === 'rejected'
      ? expected.decision !== '驳回' || r.result !== 'rejected'
      : expected.decision !== '通过' || r.result !== 'approved')
  )
    throw new Error('审批回执不匹配，原操作仍需确认。')
  return {
    taskId: expected.taskId,
    applicationId: expected.applicationId,
    result: expected.decision,
    applicationStatus: status,
    applicationRevision,
  } as const
}

export function supportsDecision(p: { contractVersion: unknown }) {
  return p.contractVersion === version
}

export function receipt(value: unknown, p: Pending, query = false) {
  const row = record(value)
  if (
    !supportsDecision(p) ||
    p.command.action !== 'decideTask' ||
    p.command.targetId !== p.taskId ||
    !['approved', 'rejected'].includes(p.command.result)
  )
    throw new Error('记录不匹配')
  if (
    !query &&
    row.operationId === p.operationId &&
    row.operationStatus === 'not_registered' &&
    ['INVALID_INPUT', 'NOT_FOUND'].includes(String(row.code))
  )
    return '未执行，请刷新核对任务'
  if (query) {
    if (row.operationId !== p.operationId || row.contractVersion !== version) throw new Error('操作不匹配')
    if (row.status === 'finalized') {
      if (row.action !== undefined || row.result !== undefined || row.error !== undefined)
        throw new Error('终结回执异常')
      return '原操作已终结，未执行审批。请核对最新状态'
    }
    if (row.action !== 'decideTask') throw new Error('操作类型不符')
    if (row.status === 'rejected') {
      if (row.result !== undefined) throw new Error('拒绝回执异常')
      const error = record(row.error)
      switch (str(error.code)) {
        case 'TASK_NOT_ACTIVE':
          return '该审批任务已失效，请核对最新状态'
        case 'FORBIDDEN':
          return '当前账号无权审批此任务'
        case 'APPROVAL_BASIS_CHANGED':
        case 'REVISION_CONFLICT':
          return '申请已变化，请核对最新状态'
        default:
          return '本次审批未生效，请核对最新状态'
      }
    }
    if (row.status !== 'succeeded' || row.error !== undefined) throw new Error('待确认')
  }
  const { applicationStatus: status } = parseDecisionResult(query ? row.result : row, {
    taskId: p.taskId,
    applicationId: p.applicationId,
    decision: p.command.result === 'approved' ? '通过' : '驳回',
    expectedRevision: p.revision,
    contractVersion: p.contractVersion,
  })
  return status === 'pending' ? '本步已通过，等待下一位审批人' : status === 'approved' ? '申请已通过' : '申请已驳回'
}

export async function sendOnce(
  p: Pending,
  save: (p: Pending) => Promise<void>,
  send: (p: Pending) => Promise<unknown>,
) {
  if (!supportsDecision(p)) throw new Error('原审批版本不支持')
  await save(p)
  try {
    return receipt(await send(p), p)
  } catch {
    return null
  }
}
