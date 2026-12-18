export const allApplicationStatuses = '全部状态'

export const submittedApplicationStatuses = ['审批中', '已通过', '已驳回'] as const

export const applicationStatuses = ['草稿', ...submittedApplicationStatuses] as const

export type AppStatus = (typeof applicationStatuses)[number]

// The Go service returns a signed opaque approval basis.
export type SubmissionApprovalBasis = string

type PurchaseLine = {
  key: string
  name?: string
  spec?: string
  unit?: string
  quantity?: number
  price?: number
}

import type { ApprovalStep, ApprovalStepProgress } from './approval'
import { type ReadTask } from './approval'
import type { SelectedFlow } from './flow'

/** 采购申请、提交快照、事件和申请筛选的读取模型。 */

type ApplicationBase = {
  id: string
  title: string
  applicantName: string
  department: string
  status: AppStatus
  flow: string
  version: string
  currentNode: string
  updatedAt: string
  selectedFlowId?: string | null
  selectedFlow?: SelectedFlow | null
  flowId?: string
  flowVersionId?: string
  applicantId: string
  revision: number
  amountCents: number | null
  applicationNo?: string
  completedAt?: string
  createdAt?: string
  approvers?: { name: string }[]
  approverCount?: number
  approverNames?: string
  submittedAt?: string
}

export type ReadApplication = ApplicationBase & {
  sourceApplicationId?: string
  purpose: string
  needDate: string
  remarks: string
  lines: PurchaseLine[]
}

export type ReadEvent = {
  id: string
  applicationId: string
  kind: 'create' | 'copy' | 'submit' | 'task' | 'approve' | 'reject'
  time: string
  actor: string
  node?: string
  taskId?: string
  opinion?: string
  sourceApplicationId?: string
  sequence?: number
}

export type ReadSnapshot = {
  submittedAt: string
  title: string
  purpose: string
  needDate: string
  remarks: string
  lines: PurchaseLine[]
  amountCents: number
  applicantName: string
  applicantDepartment: string
  flowId: string
  flowName: string
  version: string
  versionId: string
  steps: ApprovalStep[]
}

export type ReadApplicationDetail = {
  application: ReadApplication
  tasks: ReadTask[]
  events: ReadEvent[]
  snapshot?: ReadSnapshot
  approvalSteps?: ApprovalStepProgress[]
}

export type ReadApplicationSummary = ApplicationBase & {
  currentApproverName?: string
}

export type ReadApplicationPage = {
  items: ReadApplicationSummary[]
  total: number
  page: number
  pageSize: number
}

export type ReadFilters = {
  keyword?: string
  department?: string
  status?: string
  submittedFrom?: string
  submittedTo?: string
  completedFrom?: string
  completedTo?: string
  decision?: '通过' | '驳回'
  page?: number
  pageSize?: number
}
