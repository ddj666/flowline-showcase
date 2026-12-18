import { object as readObject, text as readText } from '@/shared/http/fields'
import type { ApprovalStep, ApprovalStepProgress } from '@/shared/types/approval'
import { MAX_APPROVAL_STEPS } from '@/shared/types/flow'

/** 审批步骤与步骤进度的纯解析，供申请和审批两侧共用，避免 feature 入口互相引用。 */

function nullableText(value: unknown) {
  return value === null ? null : readText(value)
}

function instant(value: unknown) {
  const date = nullableText(value)
  if (date !== null && !Number.isFinite(Date.parse(date))) throw new Error('审批时间字段无效。')
  return date
}

export function parseApprovalSteps(value: unknown): ApprovalStep[] {
  if (!Array.isArray(value) || value.length > MAX_APPROVAL_STEPS) throw new Error('审批步骤数量无效。')
  const ids = new Set<string>()
  return value.map((raw, index) => {
    const step = readObject(raw),
      person = readObject(step.approver),
      id = readText(step.stepId)
    if (
      !id ||
      ids.has(id) ||
      step.order !== index + 1 ||
      !['applicantDirectManager', 'specifiedUser'].includes(String(step.assigneeRule))
    )
      throw new Error('审批步骤身份或顺序无效。')
    ids.add(id)
    return {
      stepId: id,
      order: index + 1,
      name: readText(step.name),
      description: readText(step.description),
      assigneeRule: step.assigneeRule as ApprovalStep['assigneeRule'],
      configuredUserId: nullableText(step.configuredUserId),
      approver: { id: readText(person.id), name: readText(person.name), department: readText(person.department) },
    }
  })
}

export function parseStepProgress(value: unknown, fixed: ApprovalStep[]): ApprovalStepProgress[] {
  const steps = parseApprovalSteps(value)
  if (steps.length !== fixed.length || !steps.length) throw new Error('步骤进度与提交快照不一致。')
  return steps.map((step, index) => {
    if (JSON.stringify(step) !== JSON.stringify(fixed[index])) throw new Error('步骤进度改变了提交时的事实。')
    const raw = readObject((value as unknown[])[index])
    if (!['waiting', 'active', 'approved', 'rejected', 'notExecuted'].includes(String(raw.state)))
      throw new Error('步骤进度状态无效。')
    const taskId = nullableText(raw.taskId),
      activatedAt = instant(raw.activatedAt),
      completedAt = instant(raw.completedAt),
      duration = raw.durationSeconds
    const done = raw.state === 'approved' || raw.state === 'rejected'
    if (
      raw.state === 'waiting' || raw.state === 'notExecuted'
        ? taskId !== null || activatedAt !== null || completedAt !== null || duration !== null
        : !taskId ||
          !activatedAt ||
          (done
            ? !completedAt || typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0
            : completedAt !== null || duration !== null)
    )
      throw new Error('步骤进度时间或任务无效。')
    if (
      raw.unavailable !== undefined &&
      raw.unavailable !== 'assigneeInactive' &&
      raw.unavailable !== 'assigneeNotApprover'
    )
      throw new Error('审批人可用状态无效。')
    return {
      ...step,
      taskId,
      state: raw.state as ApprovalStepProgress['state'],
      opinion: nullableText(raw.opinion),
      activatedAt,
      completedAt,
      durationSeconds: duration as number | null,
      ...(raw.unavailable ? { unavailable: raw.unavailable as ApprovalStepProgress['unavailable'] } : {}),
    }
  })
}
