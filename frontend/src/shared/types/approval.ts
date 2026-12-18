/** 提交快照及详情共享的处理人和步骤事实。解析由 API 适配器负责。 */
type ApprovalPerson = { id: string; name: string; department: string }

export type ApprovalStep = {
  stepId: string
  order: number
  name: string
  description: string
  assigneeRule: 'applicantDirectManager' | 'specifiedUser'
  configuredUserId: string | null
  approver: ApprovalPerson
}

export type ApprovalStepProgress = ApprovalStep & {
  taskId: string | null
  state: 'waiting' | 'active' | 'approved' | 'rejected' | 'notExecuted'
  opinion: string | null
  activatedAt: string | null
  completedAt: string | null
  durationSeconds: number | null
  unavailable?: 'assigneeInactive' | 'assigneeNotApprover'
}

type ApprovalTask = {
  flowId?: string
  flowVersionId?: string
  taskId: string
  applicationNo?: string
  applicationId: string
  node: string
  title: string
  applicant: string
  department: string
  flow: string
  version: string
  approverName?: string
  created: string
  completed?: string
  duration: string
  result?: '通过' | '驳回'
  opinion?: string
}

/** 审批任务列表及详情使用的读取模型。 */

export type ReadTask = ApprovalTask & {
  approverId: string
  applicationStatus?: import('./application').AppStatus
  status: 'todo' | 'done'
  amountCents: number
  stepId?: string
  stepOrder?: number
}
