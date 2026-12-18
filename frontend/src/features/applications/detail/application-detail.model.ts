import type { ReadApplication, ReadApplicationDetail, ReadEvent, ReadSnapshot } from '@/shared/types/application'
import type { ApprovalStepProgress } from '@/shared/types/approval'
import { chinaBusinessDate } from '@/shared/utils/format'

type ApplicationTimelineItem = {
  id: string
  color: 'red' | 'blue' | 'green'
  title: string
  time: string
  actor: string
  sourceApplicationId?: string
  opinion?: string
}

export type ApplicationDetailModel = {
  application: ReadApplication
  snapshot?: ReadSnapshot
  isDraft: boolean
  needDateExpired: boolean
  progress: ApprovalStepProgress[]
  timeline: ApplicationTimelineItem[]
}

export function buildApplicationDetailModel(
  detail: ReadApplicationDetail,
  today = chinaBusinessDate(),
): ApplicationDetailModel {
  const source = detail.application
  const snapshot = detail.snapshot
  const application = snapshot
    ? {
        ...source,
        title: snapshot.title,
        applicantName: snapshot.applicantName,
        department: snapshot.applicantDepartment,

        amountCents: snapshot.amountCents,
        purpose: snapshot.purpose,
        needDate: snapshot.needDate,
        remarks: snapshot.remarks,
        lines: snapshot.lines,
        flow: snapshot.flowName,
        version: snapshot.version,
        submittedAt: snapshot.submittedAt,
      }
    : source
  const isDraft = application.status === '草稿'
  const needDateExpired =
    application.status === '审批中' && Boolean(application.needDate) && application.needDate < today
  return {
    application,
    ...(snapshot ? { snapshot } : {}),
    isDraft,
    needDateExpired,
    progress: isDraft ? [] : (detail.approvalSteps ?? []),
    timeline: buildApplicationTimeline(detail.events),
  }
}

function buildApplicationTimeline(events: ReadEvent[]): ApplicationTimelineItem[] {
  return events.map((event) => ({
    id: event.id,
    color: event.kind === 'reject' ? 'red' : event.kind === 'task' ? 'blue' : 'green',
    title: eventTitle(event),
    time: event.time,
    actor: event.actor,
    ...(event.sourceApplicationId ? { sourceApplicationId: event.sourceApplicationId } : {}),
    ...((event.kind === 'approve' || event.kind === 'reject') && event.opinion !== undefined
      ? { opinion: event.opinion }
      : {}),
  }))
}

function eventTitle(event: ReadEvent) {
  if (event.kind === 'create') return '申请草稿已创建'
  if (event.kind === 'copy') return '申请已复制'
  if (event.kind === 'submit') return '申请已提交'
  if (event.kind === 'task') return `${event.node} · 任务已产生`
  if (event.kind === 'approve') return `${event.node} · 已通过`
  if (event.kind === 'reject') return `${event.node} · 已驳回`
  return '历史事件'
}
