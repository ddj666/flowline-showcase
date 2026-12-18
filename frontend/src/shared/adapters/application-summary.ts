import { purchaseCents } from '@flowline/core/money'
import { count, object as listObject, text as listText } from '@/shared/http/fields'
import type { ReadApplication, ReadApplicationSummary } from '@/shared/types/application'
import { parseFlowSelection } from './flow-selection'

const applicationStatusByApiValue = {
  draft: '草稿',
  pending: '审批中',
  approved: '已通过',
  rejected: '已驳回',
} as const satisfies Record<string, ReadApplication['status']>

/** 把后端英文状态映射为页面状态；未知值直接报错，不回退为草稿。 */
export function parseApplicationStatus(value: unknown, errorMessage: string): ReadApplication['status'] {
  if (typeof value !== 'string' || !Object.hasOwn(applicationStatusByApiValue, value)) {
    throw new Error(errorMessage)
  }
  return applicationStatusByApiValue[value as keyof typeof applicationStatusByApiValue]
}

/** 列表摘要只含展示字段，完整表单始终从详情读取。 */
export function mapApplicationSummary(value: unknown): ReadApplicationSummary {
  const row = listObject(value)
  const applicant = listObject(row.applicant)
  const status = parseApplicationStatus(row.status, '申请摘要状态无效。')
  const cents = row.amountCents === null ? null : purchaseCents(row.amountCents)
  const selection = parseFlowSelection(row)
  const flow = selection.selectedFlow
  const timestamp = (key: string, nullable = false) => {
    if (nullable && row[key] === null) return undefined
    const value = listText(row[key])
    if (!Number.isFinite(Date.parse(value))) throw new Error('申请摘要时间无效。')
    return value
  }
  if (row.title !== null && typeof row.title !== 'string') throw new Error('申请摘要标题无效。')
  return {
    id: listText(row.id),
    applicationNo: listText(row.applicationNo),
    applicantId: listText(applicant.id),
    applicantName: listText(applicant.name),
    department: listText(applicant.department),
    title: row.title ?? '',
    status,
    revision: count(row.revision),
    amountCents: cents,
    ...selection,
    flow: flow?.name ?? (selection.selectedFlowId ? '所选流程不可用' : '未选择流程'),
    version: flow?.version ? 'v' + flow.version.versionNo + (status === '草稿' ? '（尚未固定）' : '') : '',
    flowId: status === '草稿' ? undefined : flow?.id,
    flowVersionId: status === '草稿' ? undefined : flow?.version?.id,
    currentNode: listText(row.currentNode),
    currentApproverName:
      status === '审批中' && row.currentApproverName != null ? listText(row.currentApproverName) : undefined,
    ...parseApprovers(row),
    createdAt: timestamp('createdAt'),
    updatedAt: timestamp('updatedAt')!,
    submittedAt: timestamp('submittedAt', true),
    completedAt: timestamp('completedAt', true),
  }
}

export const apiStatus = (value?: string) =>
  Object.entries(applicationStatusByApiValue).find(([, status]) => status === value)?.[0]

export function parseApprovers(row: Record<string, unknown>) {
  if (row.approvers === undefined) return { approverNames: listText(row.approverNames) }
  if (!Array.isArray(row.approvers)) throw new Error('审批名单无效。')
  const approvers = row.approvers.map((person) => {
    const name = listText(listObject(person).name)
    if (!name.trim()) throw new Error('审批人姓名无效。')
    return { name }
  })
  const approverCount = count(row.approverCount)
  if (approverCount > approvers.length || (!approverCount && approvers.length)) throw new Error('审批人数无效。')
  return { approvers, approverCount, approverNames: approvers.map((p) => p.name).join('、') }
}

export function approvalRosterLabel(
  app: Pick<ReadApplicationSummary, 'approvers' | 'approverCount' | 'approverNames'>,
) {
  const first = app.approvers?.[0]
  if (!first) return app.approverNames || '未记录'
  return app.approverCount && app.approverCount > 1 ? first.name + ' 等' + app.approverCount + '人' : first.name
}
