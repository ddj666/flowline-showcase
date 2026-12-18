import { http } from '@/shared/http/client'
import { object as apiObject, count as integer, isEditorId, text } from '@/shared/http/fields'
import type { WriteSuccessStatus } from '@flowline/core/contract'
import { WRITE_CONTRACT, isWriteSuccess } from '@/shared/recovery/protocol'
import { newOperationId, writeWithRecoveryResult } from '@/shared/recovery/write-client'
import { MAX_APPROVAL_STEPS } from '@/shared/types/flow'
import type { Availability, FlowDraft, FlowStep, FlowValues } from '../types'
import { recoveryFlowId } from '../recovery'

type SaveResult = {
  flowId: string
  draftRevision: number
  changed: boolean
  warnings: Availability[]
  operationStatus: WriteSuccessStatus
}

type PublishResult = {
  flowId: string
  versionId: string
  versionNo: number
  sourceDraftRevision: number
  outcome: 'published' | 'unchanged'
  enabled: boolean
  configRevision: number
  publishedAt: string
  operationStatus: WriteSuccessStatus
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('流程状态字段无效。')
  return value
}

export function parseFlowSteps(value: unknown): FlowStep[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_APPROVAL_STEPS)
    throw new Error('流程步骤格式无效。')
  const ids = new Set<string>()
  return value.map((item) => {
    const step = apiObject(item)
    const id = text(step.id)
    if (ids.has(id)) throw new Error('流程步骤编号重复。')
    ids.add(id)
    const assignee = step.assignee === null ? null : apiObject(step.assignee)
    if (assignee && assignee.type !== 'applicantDirectManager' && assignee.type !== 'specifiedUser')
      throw new Error('审批人规则无效。')
    return {
      id,
      name: text(step.name),
      description: text(step.description),
      assignee:
        assignee === null
          ? null
          : assignee.type === 'specifiedUser'
            ? { type: 'specifiedUser', userId: text(assignee.userId) }
            : { type: 'applicantDirectManager' },
    }
  })
}

function availability(value: unknown): Availability[] {
  if (!Array.isArray(value)) throw new Error('审批人员可用性格式无效。')
  return value.map((item) => {
    const v = apiObject(item)
    return {
      stepId: text(v.stepId),
      userId: text(v.userId),
      name: text(v.name),
      department: text(v.department),
      available: bool(v.available),
      ...(v.reason ? { reason: text(v.reason) } : {}),
    }
  })
}

export function parseFlowValues(value: unknown): FlowValues {
  const values = apiObject(value)
  return { name: text(values.name), description: text(values.description), steps: parseFlowSteps(values.steps) }
}

function parseDraft(value: unknown, flowId: string): FlowDraft {
  const v = apiObject(value)
  if (v.flowId !== flowId) throw new Error('流程编号不一致。')
  return {
    flowId,
    draftRevision: integer(v.draftRevision),
    values: parseFlowValues(v.values),
    assigneeAvailability: availability(v.assigneeAvailability),
  }
}

export function parseSave(value: unknown, flowId: string): SaveResult {
  const v = apiObject(value)
  if (v.flowId !== flowId || !isWriteSuccess(v.operationStatus)) throw new Error('保存结果无效。')
  return {
    flowId,
    draftRevision: integer(v.draftRevision),
    changed: bool(v.changed),
    warnings: availability(v.warnings),
    operationStatus: v.operationStatus,
  }
}

export function parsePublish(value: unknown, flowId: string): PublishResult {
  const v = apiObject(value)
  const versionNo = integer(v.versionNo)
  if (
    v.flowId !== flowId ||
    !isWriteSuccess(v.operationStatus) ||
    !['published', 'unchanged'].includes(String(v.outcome)) ||
    versionNo < 1
  )
    throw new Error('发布结果无效。')
  return {
    flowId,
    versionId: text(v.versionId),
    versionNo,
    sourceDraftRevision: integer(v.sourceDraftRevision),
    outcome: v.outcome as PublishResult['outcome'],
    enabled: bool(v.enabled),
    configRevision: integer(v.configRevision),
    publishedAt: text(v.publishedAt),
    operationStatus: v.operationStatus,
  }
}

export const flowPath = (flowId: string) => `/flows/${encodeURIComponent(flowId)}`

export async function fetchFlowDraft(flowId: string, signal?: AbortSignal) {
  return parseDraft((await http.get(`${flowPath(flowId)}/draft`, { signal })).data, flowId)
}

type CreateFlowResult = {
  flowId: string
  draftRevision: 0
  configRevision: 0
  enabled: false
  latestVersion: null
  operationStatus: WriteSuccessStatus
}

export function parseCreateFlow(value: unknown): CreateFlowResult {
  const v = apiObject(value)
  if (
    !isEditorId(v.flowId) ||
    v.draftRevision !== 0 ||
    v.configRevision !== 0 ||
    v.enabled !== false ||
    v.latestVersion !== null ||
    !isWriteSuccess(v.operationStatus)
  )
    throw new Error('原创建结果不完整，请保留操作编号继续查询。')
  return {
    flowId: v.flowId,
    draftRevision: 0,
    configRevision: 0,
    enabled: false,
    latestVersion: null,
    operationStatus: v.operationStatus,
  }
}

async function sendFlowDraft(flowId: string, operationId: string, expectedRevision: number, values: FlowValues) {
  return parseSave(
    (await http.put(`${flowPath(flowId)}/draft`, { operationId, expectedRevision, values })).data,
    flowId,
  )
}

async function sendFlowPublication(flowId: string, operationId: string, expectedDraftRevision: number) {
  return parsePublish(
    (await http.post(`${flowPath(flowId)}/publish`, { operationId, expectedDraftRevision })).data,
    flowId,
  )
}

async function sendFlowCreation(operationId: string, values: FlowValues) {
  return parseCreateFlow(
    (await http.post('/flows', { operationId, values }, { headers: { 'X-Flowline-Write-Contract': WRITE_CONTRACT } }))
      .data,
  )
}

/** 保存流程草稿；携带 expectedRevision 做乐观并发控制。 */
export function saveFlowDraft(flowId: string, expectedRevision: number, values: FlowValues) {
  const operationId = newOperationId()
  // canonicalCommand 记录本次写入的目标与修订，结果未知时供后端核对终结。
  const canonicalCommand = {
    action: 'saveFlowDraft',
    method: 'PUT',
    path: '/api/flows/{flowId}/draft',
    targetId: flowId,
    expectedRevision,
    values,
  }
  return writeWithRecoveryResult(
    'flow.saveDraft',
    { operationId, canonicalCommand },
    () => sendFlowDraft(flowId, operationId, expectedRevision, values),
    {
      // 只复用同一流程编号的恢复记录，避免把其他流程的未知结果当成本次操作。
      parseOperationResult: (value) => parseSave(value, flowId),
      shouldResumeRecovery: (record) => recoveryFlowId(record.inputSnapshot) === flowId,
    },
  )
}

/** 发布流程草稿；expectedDraftRevision 防止发布已经变化的草稿。 */
export function publishFlow(flowId: string, expectedDraftRevision: number) {
  const operationId = newOperationId()
  const canonicalCommand = {
    action: 'publishFlow',
    method: 'POST',
    path: '/api/flows/{flowId}/publish',
    targetId: flowId,
    expectedDraftRevision,
  }
  return writeWithRecoveryResult(
    'flow.publish',
    { operationId, canonicalCommand },
    () => sendFlowPublication(flowId, operationId, expectedDraftRevision),
    {
      parseOperationResult: (value) => parsePublish(value, flowId),
      shouldResumeRecovery: (record) => recoveryFlowId(record.inputSnapshot) === flowId,
    },
  )
}

/** 新建流程；用 editorId 隔离同一新建页的恢复匹配。 */
export async function createFlow(editorId: string, values: FlowValues) {
  const operationId = newOperationId()
  const canonicalCommand = {
    action: 'createFlow',
    method: 'POST',
    path: '/api/flows',
    targetId: null,
    writeContract: WRITE_CONTRACT,
    values,
  }
  const confirmed = await writeWithRecoveryResult(
    'flow.create',
    { operationId, editorId, canonicalCommand },
    () => sendFlowCreation(operationId, values),
    {
      contractVersion: WRITE_CONTRACT,
      creationEditorId: editorId,
      parseOperationResult: parseCreateFlow,
      shouldResumeRecovery: (record) => (record.inputSnapshot as { editorId?: unknown })?.editorId === editorId,
    },
  )
  return { ...confirmed, matchesSentOperation: confirmed.operationId === operationId }
}
