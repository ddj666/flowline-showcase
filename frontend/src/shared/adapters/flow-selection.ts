import { count as integer, object as readObject, text as readText } from '@/shared/http/fields'
import type { FlowSelection, SelectedFlow } from '@/shared/types/flow'

/** 解析单个流程摘要；缺少发布版本时返回 null，不猜测版本。 */
export function parseSelectedFlow(value: unknown): SelectedFlow {
  const row = readObject(value),
    version = row.version === null ? null : readObject(row.version)
  if (!['available', 'disabled', 'noPublishedVersion'].includes(String(row.availability)))
    throw new Error('流程可用状态无效。')
  let published: SelectedFlow['version'] = null
  if (version) {
    const versionNo = integer(version.versionNo)
    const publishedAt = readText(version.publishedAt)
    if (versionNo < 1 || !Number.isFinite(Date.parse(publishedAt))) throw new Error('流程发布版本无效。')
    published = { id: readText(version.id), versionNo, publishedAt }
  }
  return {
    id: readText(row.id),
    name: readText(row.name),
    description: readText(row.description),
    availability: row.availability as SelectedFlow['availability'],
    version: published,
  }
}

/** 流程摘要须与响应中的流程编号一致。 */
export function parseFlowSelection(value: unknown): FlowSelection {
  const row = readObject(value)
  if (row.selectedFlowId !== null && (typeof row.selectedFlowId !== 'string' || !row.selectedFlowId))
    throw new Error('申请流程选择无效。')
  const selectedFlow = row.selectedFlow === null ? null : parseSelectedFlow(row.selectedFlow)
  if (selectedFlow && selectedFlow.id !== row.selectedFlowId) throw new Error('申请流程摘要归属不一致。')
  return { selectedFlowId: row.selectedFlowId as string | null, selectedFlow }
}
