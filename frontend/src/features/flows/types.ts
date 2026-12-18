import { codePointLength } from '@/shared/http/fields'
import { MAX_APPROVAL_STEPS } from '@/shared/types/flow'

export type Assignee = { type: 'applicantDirectManager' } | { type: 'specifiedUser'; userId: string }

export type FlowStep = { id: string; name: string; description: string; assignee: Assignee | null }

export type FlowValues = { name: string; description: string; steps: FlowStep[] }

export type Availability = {
  stepId: string
  userId: string
  name: string
  department: string
  available: boolean
  reason?: string
}

export type FlowDraft = {
  flowId: string
  draftRevision: number
  values: FlowValues
  assigneeAvailability: Availability[]
}

export type DesignIssue = { field: string; message: string; stepId?: string }

export function normalizeFlow(values: FlowValues): FlowValues {
  const lines = (value: string) => value.replace(/\r\n?/g, '\n')
  return {
    name: lines(values.name).trim(),
    description: lines(values.description),
    steps: values.steps.map((step) => ({
      ...step,
      name: lines(step.name).trim(),
      description: lines(step.description),
      assignee: step.assignee?.type === 'specifiedUser' && !step.assignee.userId ? null : step.assignee,
    })),
  }
}

export function validateFlow(input: FlowValues, publish = false): DesignIssue[] {
  const values = normalizeFlow(input)
  const issues: DesignIssue[] = []
  if (!values.name || codePointLength(values.name) > 100)
    issues.push({ field: 'flow-name', message: '流程名称须为1至100个字符。' })
  if (codePointLength(values.description) > 1000)
    issues.push({ field: 'flow-description', message: '流程说明最多1000个字符。' })
  if (values.steps.length < 1 || values.steps.length > MAX_APPROVAL_STEPS)
    issues.push({ field: 'steps', message: `审批步骤须为1至${MAX_APPROVAL_STEPS}步。` })
  for (const step of values.steps) {
    if ((publish && !step.name) || codePointLength(step.name) > 100)
      issues.push({ field: 'step-name', stepId: step.id, message: '步骤名称发布时必填，最多100个字符。' })
    if (codePointLength(step.description) > 1000)
      issues.push({ field: 'step-description', stepId: step.id, message: '步骤说明最多1000个字符。' })
    if (publish && !step.assignee)
      issues.push({ field: 'step-assignee', stepId: step.id, message: '请配置此步骤的审批人。' })
  }
  return issues
}

export function assigneeLabel(step: FlowStep, availability: Availability[]) {
  if (!step.assignee) return '尚未配置审批人'
  if (step.assignee.type === 'applicantDirectManager') return '申请人直属主管'
  const userId = step.assignee.userId
  const person = availability.find((item) => item.stepId === step.id && item.userId === userId)
  return person?.name ? `${person.name} · ${person.department}（${userId}）` : `指定人员 ${userId}`
}
