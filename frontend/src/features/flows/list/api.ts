import { http } from '@/shared/http/client'
import { object as apiObject, count as integer, text } from '@/shared/http/fields'
import type { Flow } from '@/shared/types/flow'
import { newOperationId, writeWithRecoveryResult } from '@/shared/recovery/write-client'
import { recoveryFlowId } from '../recovery'

type ManagedFlow = Flow & { description: string; draftRevision: number }

type ManagedFlowPage = { items: ManagedFlow[]; total: number; page: number; pageSize: number }

function parseManagedFlows(value: unknown, requested: FlowListQuery): ManagedFlowPage {
  const data = apiObject(value)
  if (!Array.isArray(data.items) || data.page !== requested.page || data.pageSize !== requested.pageSize)
    throw new Error('流程分页结果不一致。')
  const ids = new Set<string>()
  const items = data.items.map((raw): ManagedFlow => {
    const row = apiObject(raw),
      id = text(row.id),
      updated = text(row.updatedAt)
    if (!id || ids.has(id) || typeof row.enabled !== 'boolean' || !Number.isFinite(Date.parse(updated)))
      throw new Error('流程身份或状态无效。')
    ids.add(id)
    const version = row.latestVersion === null ? null : apiObject(row.latestVersion)
    if (
      version &&
      (version.flowId !== id ||
        integer(version.versionNo) < 1 ||
        !Number.isFinite(Date.parse(text(version.publishedAt))))
    )
      throw new Error('发布版本归属无效。')
    return {
      id,
      name: text(row.draftName),
      description: text(row.draftDescription),
      draftRevision: integer(row.draftRevision),
      revision: integer(row.configRevision),
      status: row.enabled ? '启用中' : '已停用',
      updated,
      version: version ? `v${version.versionNo}` : '未发布',
      publishedName: version ? text(version.name) : undefined,
    }
  })
  return { items, total: integer(data.total), page: requested.page, pageSize: requested.pageSize }
}

export async function fetchManagedFlows(query: FlowListQuery, signal?: AbortSignal) {
  const status = query.status === '启用中' ? 'enabled' : query.status === '已停用' ? 'disabled' : 'all'
  return parseManagedFlows(
    (
      await http.get('/flows', {
        signal,
        params: { q: query.keyword.trim(), status, page: query.page, pageSize: query.pageSize },
      })
    ).data,
    query,
  )
}

export function setFlowStatus(flow: Flow) {
  const operationId = newOperationId(),
    expectedRevision = flow.revision,
    apiStatus = flow.status === '已停用' ? 'enabled' : 'disabled'
  const canonicalCommand = {
    action: 'updateFlowStatus',
    method: 'PUT',
    path: '/api/flows/{flowId}/status',
    targetId: flow.id,
    expectedRevision,
    status: apiStatus,
  }
  return writeWithRecoveryResult(
    'flow.setStatus',
    { operationId, canonicalCommand },
    () => sendFlowStatus(flow.id, operationId, expectedRevision, apiStatus),
    {
      shouldResumeRecovery: (r) => recoveryFlowId(r.inputSnapshot) === flow.id,
      parseOperationResult: (value) => {
        if (!value || typeof value !== 'object' || (value as { id?: unknown }).id !== flow.id)
          throw new Error('原启停结果的流程编号不一致。')
        return value
      },
    },
  )
}

async function sendFlowStatus(
  flowId: string,
  operationId: string,
  expectedRevision: number | undefined,
  status: 'enabled' | 'disabled',
) {
  return (await http.put(`/flows/${encodeURIComponent(flowId)}/status`, { operationId, expectedRevision, status })).data
}

export type FlowListQuery = {
  keyword: string
  status: string
  page: number
  pageSize: number
}
