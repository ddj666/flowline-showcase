/** 采购申请所选流程的读取摘要，不依赖 HTTP 执行模块。 */
export type SelectedFlow = {
  id: string
  name: string
  description: string
  version: { id: string; versionNo: number; publishedAt: string } | null
  availability: 'available' | 'disabled' | 'noPublishedVersion'
}

export type FlowSelection = { selectedFlowId: string | null; selectedFlow: SelectedFlow | null }

export type ProcurementFlowOption = SelectedFlow & { configRevision: number }

type FlowStatus = '启用中' | '已停用'

export type Flow = {
  id: string
  name: string
  version: string
  status: FlowStatus
  updated: string
  revision: number
  publishedName?: string
}

export const MAX_APPROVAL_STEPS = 5
