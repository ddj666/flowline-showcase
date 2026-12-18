import { apiStatus, mapApplicationSummary } from '@/shared/adapters/application-summary'
import { parseSelectedFlow } from '@/shared/adapters/flow-selection'
import { http } from '@/shared/http/client'
import { count as integer, pageMetadata, object as readObject } from '@/shared/http/fields'
import type { ReadApplicationPage, ReadFilters } from '@/shared/types/application'
import type { ProcurementFlowOption } from '@/shared/types/flow'

/** 采购流程选项分页大小；服务端按该值校验分页。 */
export const PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE = 10

export async function fetchProcurementFlowOptions(q: string, page: number, signal?: AbortSignal) {
  return parseProcurementFlowOptions(
    (
      await http.get('/procurement-flows/options', {
        signal,
        params: { q: q.trim(), page, pageSize: PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE },
      })
    ).data,
    page,
  )
}

/** 分页读取本人或组织申请；组织范围不允许返回草稿。 */
export async function fetchGoApplicationPage(
  scope: 'mine' | 'organization',
  filters: ReadFilters = {},
  signal?: AbortSignal,
): Promise<ReadApplicationPage> {
  const page = filters.page ?? 1,
    pageSize = filters.pageSize ?? 10
  const { data } = await http.get('/applications', {
    signal,
    params: {
      scope,
      ...(scope === 'organization' ? { includeDepartments: false } : {}),
      keyword: filters.keyword?.trim() || undefined,
      status: apiStatus(filters.status),
      department: filters.department || undefined,
      submittedFrom: filters.submittedFrom || undefined,
      submittedTo: filters.submittedTo || undefined,
      completedFrom: filters.completedFrom || undefined,
      completedTo: filters.completedTo || undefined,
      decision: filters.decision === '通过' ? 'approved' : filters.decision === '驳回' ? 'rejected' : undefined,
      page,
      pageSize,
    },
  })
  const { row, ...metadata } = pageMetadata(data, page, pageSize)
  const items = (row.items as unknown[]).map(mapApplicationSummary)
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    (scope === 'organization' && items.some((item) => item.status === '草稿'))
  )
    throw new Error('申请摘要归属或编号无效。')
  return {
    ...metadata,
    items,
  }
}

/** Read organization filter options independently of the current list page. */
export async function fetchOrganizationDepartments(signal?: AbortSignal): Promise<string[]> {
  const { data } = await http.get<{ departments?: unknown }>('/applications/departments', { signal })
  return parseDepartments(data?.departments)
}

function parseDepartments(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string'))
    throw new Error('组织部门列表无效。')
  return value
}

/** 解析采购流程分页选项；校验页码、发布版本与流程编号唯一性。 */
function parseProcurementFlowOptions(value: unknown, page: number, pageSize = PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE) {
  const row = readObject(value),
    ids = new Set<string>()
  if (!Array.isArray(row.items) || row.page !== page || row.pageSize !== pageSize)
    throw new Error('采购流程分页结果不一致。')
  const items = row.items.map((entry): ProcurementFlowOption => {
    const raw = readObject(entry),
      flow = parseSelectedFlow({ ...raw, availability: 'available' })
    if (!flow.id || !flow.version || ids.has(flow.id)) throw new Error('可选流程身份或发布版本无效。')
    ids.add(flow.id)
    return { ...flow, configRevision: integer(raw.configRevision) }
  })
  return { items, total: integer(row.total), page, pageSize }
}
