/** 页面地址与返回上下文的纯函数，保留列表筛选和来源参数。 */
import { isEditorId } from '../http/fields'
import type { RecoveryRecord } from '../recovery/types'

export function resolveLoginDestination(from: unknown) {
  return typeof from === 'string' && /^\/(?!\/)[^\\\s]*$/.test(from) ? from : '/dashboard'
}

/** 限制详情页的返回来源，让返回按钮文案与实际目标一致。 */
const sourceLabels: Record<string, string> = {
  '/dashboard': '工作台',
  '/tasks': '审批中心',
  '/applications': '我的申请',
  '/statistics/applications': '组织申请',
}
const allowedSources = Object.keys(sourceLabels)

export function applicationPath(
  applicationId: string,
  { from, taskId, edit = false }: { from?: string; taskId?: string; edit?: boolean } = {},
) {
  const query = new URLSearchParams()
  if (taskId) query.set('taskId', taskId)
  if (from) query.set('from', from)
  const search = query.toString()
  return `/applications/${encodeURIComponent(applicationId)}${edit ? '/edit' : ''}${search ? `?${search}` : ''}`
}

export function purchaseDraftEditPath(applicationId: string, search: string) {
  const params = new URLSearchParams(search)
  params.delete('editorId')
  params.delete('copyFrom')
  return `/applications/${encodeURIComponent(applicationId)}/edit${params.size ? `?${params}` : ''}`
}

export function resolveApplicationReturnPath(from?: string | null, taskId?: string | null) {
  const validSource =
    from &&
    !from.startsWith('//') &&
    !from.includes('\\') &&
    allowedSources.some((prefix) => from === prefix || from.startsWith(`${prefix}?`))
  if (validSource) return from
  return taskId ? '/tasks?tab=todo' : '/applications'
}

export function resolveApplicationReturnContext(from?: string | null, taskId?: string | null) {
  const path = resolveApplicationReturnPath(from, taskId)
  return { path, label: sourceLabels[path.split('?')[0]] }
}

/** 草稿编辑或驳回复制可以回到其来源详情，其他入口沿用列表来源限制。 */
export function resolvePurchaseReturnContext(from?: string | null, sourceApplicationId?: string | null) {
  if (sourceApplicationId) {
    const detailPath = `/applications/${encodeURIComponent(sourceApplicationId)}`
    if (from === detailPath || from?.startsWith(`${detailPath}?`)) return { path: from, label: '申请详情' }
  }
  return resolveApplicationReturnContext(from)
}

export function flowReturnPath(search: string) {
  const value = new URLSearchParams(search).get('returnTo')
  return value && /^\/flows(?:\?|$)/.test(value) ? value : '/flows'
}
export function flowEditorPath(flowId: string, returnTo: string) {
  return `/flows/${encodeURIComponent(flowId)}/designer?${new URLSearchParams({ returnTo })}`
}
export function flowCreationRecoveryPath(record: RecoveryRecord) {
  if (record.action !== 'flow.create') return null
  const id = (record.inputSnapshot as { editorId?: unknown })?.editorId
  return isEditorId(id) ? `/flows/new?${new URLSearchParams({ editorId: id })}` : null
}

/** 将列表路径和查询参数转成重挂载标识，使同页导航后的筛选状态与地址一致。 */
export function listRouteKey(pathname: string, search: string) {
  return `${pathname}${search}`
}

export function purchaseRecoveryPath(record: Pick<RecoveryRecord, 'action' | 'inputSnapshot' | 'resultTargetId'>) {
  if (record.action !== 'application.saveDraft') return null
  const input = record.inputSnapshot as { applicationId?: unknown; editorId?: unknown }
  const applicationId = record.resultTargetId ?? input?.applicationId
  if (typeof applicationId === 'string' && applicationId) return applicationPath(applicationId, { edit: true })
  if (!isEditorId(input?.editorId)) return null
  const command = input as typeof input & { canonicalCommand?: { sourceApplicationId?: unknown } }
  const params = new URLSearchParams({ editorId: input.editorId })
  if (typeof command.canonicalCommand?.sourceApplicationId === 'string')
    params.set('copyFrom', command.canonicalCommand.sourceApplicationId)
  return `/applications/new?${params}`
}

export const statisticsRanges = [7, 30] as const

export type StatisticsRange = (typeof statisticsRanges)[number]

export function readStatisticsRanges(search: string) {
  const params = new URLSearchParams(search)
  const parse = (value: string | null): StatisticsRange =>
    statisticsRanges.find((days) => String(days) === value) ?? statisticsRanges[0]
  return {
    range: parse(params.get('days')),
    distributionRange: parse(params.get('distributionDays') ?? params.get('days')),
    durationRange: parse(params.get('durationDays') ?? params.get('days')),
  }
}

export function writeStatisticsRanges(
  ranges: ReturnType<typeof readStatisticsRanges>,
  filters: Record<string, string> = {},
) {
  return new URLSearchParams({
    ...filters,
    days: String(ranges.range),
    distributionDays: String(ranges.distributionRange),
    durationDays: String(ranges.durationRange),
  })
}
