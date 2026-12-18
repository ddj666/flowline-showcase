import { assertTaskState } from '@flowline/core/tasks'
import { count, object, text } from '@/shared/http/fields'
import type { ReadTask } from '@/shared/types/approval'
import { mapApplicationSummary } from './application-summary'

export function parseTaskResult(value: unknown, invalidMessage: string): ReadTask['result'] {
  if (value === null) return undefined
  if (value === 'approved') return '通过'
  if (value === 'rejected') return '驳回'
  throw new Error(invalidMessage)
}

export function formatTaskDuration(created: string, endTime: number): string {
  return `${Math.max(0, (endTime - Date.parse(created)) / 3_600_000).toFixed(1)} 小时`
}

export function mapTaskSummary(value: unknown): ReadTask {
  const row = object(value),
    application = mapApplicationSummary(row.application)
  if (row.status !== 'todo' && row.status !== 'done') throw new Error('任务摘要状态无效。')
  assertTaskState(row, object(row.application))
  const result = parseTaskResult(row.result, '任务摘要结果无效。')
  const created = text(row.createdAt),
    completed = row.completedAt === null ? undefined : text(row.completedAt)
  if (
    !Number.isFinite(Date.parse(created)) ||
    (completed && !Number.isFinite(Date.parse(completed))) ||
    application.amountCents === null
  )
    throw new Error('任务摘要与申请不一致。')
  return {
    taskId: text(row.id),
    applicationId: application.id,
    applicationNo: application.applicationNo || undefined,
    applicationStatus: application.status,
    approverId: text(row.approverId),
    status: row.status,
    node: row.stepName === null ? '直属主管审批' : text(row.stepName),
    stepId: typeof row.stepId === 'string' ? row.stepId : undefined,
    stepOrder: typeof row.stepOrder === 'number' ? count(row.stepOrder) : undefined,
    title: application.title,
    applicant: application.applicantName,
    department: application.department,
    amountCents: application.amountCents,
    flow: application.flow,
    version: application.version,
    flowId: application.flowId,
    flowVersionId: application.flowVersionId,
    approverName: row.status === 'todo' ? application.currentApproverName : undefined,
    created,
    completed,
    result,
    duration: formatTaskDuration(created, completed ? Date.parse(completed) : Date.now()),
    opinion: row.opinion === null ? undefined : text(row.opinion),
  }
}
