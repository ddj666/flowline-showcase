import { formatCents, purchaseCents } from './money.ts'

function object(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效记录')
  return value as Record<string, unknown>
}

function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('字段缺失')
  return value
}

export function parseCount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('无效数量')
  return value
}

export function assertTaskState(task: Record<string, unknown>, app: Record<string, unknown>) {
  if (
    task.applicationId !== text(app.id) ||
    (task.status === 'todo'
      ? app.status !== 'pending' || task.result != null
      : task.status !== 'done' ||
        !['approved', 'rejected'].includes(text(task.result)) ||
        !['pending', 'approved', 'rejected'].includes(text(app.status)) ||
        (task.result === 'rejected' && app.status !== 'rejected'))
  )
    throw new Error('任务与申请状态不匹配。')
}

export function parseTodoPage(
  value: unknown,
  userId: string,
  requested: number,
  size: number,
  tab: 'todo' | 'done' = 'todo',
) {
  const data = object(value)
  const total = parseCount(data.total)
  const page = Math.min(requested, Math.max(1, Math.ceil(total / size)))
  if (
    page !== data.page ||
    data.pageSize !== size ||
    !Array.isArray(data.items) ||
    data.items.length !== Math.min(size, total - (page - 1) * size)
  )
    throw new Error('分页数据不完整')
  const items = data.items.map((value) => {
    const task = object(value)
    const app = object(task.application)
    assertTaskState(task, app)
    if (task.approverId !== userId || task.status !== tab) throw new Error('待办与当前身份或申请不匹配')
    return {
      id: text(task.id),
      applicationId: text(app.id),
      result:
        tab === 'todo'
          ? '待审批'
          : task.result === 'rejected'
            ? '已驳回'
            : app.status === 'approved'
              ? '已通过'
              : '本步通过',
      number: text(app.applicationNo),
      title: text(app.title),
      applicant: text(object(app.applicant).name),
      cents: purchaseCents(app.amountCents),
      node: task.stepName === null ? '直属主管审批' : text(task.stepName),
    }
  })
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error('重复待办')
  return { items, page, total }
}

function ownApplication(value: unknown, userId: string) {
  const row = object(value)
  const status = text(row.status)
  if (object(row.applicant).id !== userId || !['draft', 'pending', 'approved', 'rejected'].includes(status))
    throw new Error('本人申请不匹配')
  return {
    id: text(row.id),
    number: text(row.applicationNo),
    title: row.title ? text(row.title) : '未命名草稿',
    status,
    cents: status === 'draft' && row.amountCents === null ? null : purchaseCents(row.amountCents),
    node: row.currentNode ? text(row.currentNode) : '',
  }
}

export function parseApplications(value: unknown, userId: string, requested: number, size: number) {
  const row = object(value),
    total = parseCount(row.total)
  const page = Math.min(requested, Math.max(1, Math.ceil(total / size)))
  if (
    row.page !== page ||
    row.pageSize !== size ||
    !Array.isArray(row.items) ||
    row.items.length !== Math.min(size, total - (page - 1) * size)
  )
    throw new Error('申请分页不匹配')
  return { page, total, items: row.items.map((item) => ownApplication(item, userId)) }
}

export function parseDashboard(value: unknown, userId: string) {
  const row = object(value)
  const todo = parseCount(row.myTodoCount),
    done = parseCount(row.myDoneCount)
  const applications = parseCount(row.myApplicationCount),
    drafts = parseCount(row.myDraftCount),
    pending = parseCount(row.myPendingCount)
  if (
    !Array.isArray(row.todoTasks) ||
    !Array.isArray(row.recentApplications) ||
    row.todoTasks.length > Math.min(5, todo) ||
    row.recentApplications.length > Math.min(5, applications)
  )
    throw new Error('摘要不匹配')
  const tasks = parseTodoPage(
    { items: row.todoTasks, total: row.todoTasks.length, page: 1, pageSize: 5 },
    userId,
    1,
    5,
  ).items
  return {
    todo,
    done,
    applications,
    drafts,
    pending,
    tasks,
    recent: row.recentApplications.map((item) => ownApplication(item, userId)),
  }
}

export function formatAmount(cents: number | null) {
  return cents === null ? '金额待填' : '¥' + formatCents(cents)
}
