import { parseApprovalSteps } from '@/shared/adapters/approval-steps'
import { parseFlowSelection } from '@/shared/adapters/flow-selection'
import { http } from '@/shared/http/client'
import { object as readObject } from '@/shared/http/fields'
import { type OperationContractVersion, assertGoOperationContract, isWriteSuccess } from '@/shared/recovery/protocol'
import type { ApprovalStep } from '@/shared/types/approval'
import type { FlowSelection } from '@/shared/types/flow'
import { displayErrorText, fieldErrorMessage } from '@/shared/utils/errors'

export type SubmissionWriteRequest = {
  contractVersion: OperationContractVersion
  operationId: string
  expectedRevision: number
  approvalBasis: string
  canonicalCommand: Record<string, unknown>
}

export type SubmissionReceipt = {
  applicationId: string
  applicationNo: string
  taskId: string
  revision: number
  submittedAt: string
}

export function parseSubmissionOperationResult(
  value: unknown,
  version: OperationContractVersion,
  expectedApplicationId: string,
): SubmissionReceipt {
  assertGoOperationContract(version)
  const row = value as Record<string, unknown>
  if (
    typeof row?.applicationId !== 'string' ||
    row.applicationId !== expectedApplicationId ||
    typeof row.applicationNo !== 'string' ||
    !row.applicationNo ||
    typeof row.taskId !== 'string' ||
    !row.taskId ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < 0 ||
    typeof row.submittedAt !== 'string' ||
    !/Z$/.test(row.submittedAt) ||
    !Number.isFinite(Date.parse(row.submittedAt)) ||
    row.status !== 'pending' ||
    !isWriteSuccess(row.operationStatus)
  )
    throw new Error('Go提交操作结果无效，原操作仍需确认。')
  return {
    applicationId: row.applicationId,
    applicationNo: row.applicationNo,
    taskId: row.taskId,
    revision: Number(row.revision),
    submittedAt: row.submittedAt,
  }
}

export async function sendApplicationSubmission(
  applicationId: string,
  request: SubmissionWriteRequest,
  environmentGeneration: string,
): Promise<SubmissionReceipt> {
  const version = request.contractVersion
  const path = `/applications/${encodeURIComponent(applicationId)}/submit`
  assertGoOperationContract(version)
  if (typeof request.approvalBasis !== 'string') throw new Error('提交需要原始签名审批依据。')
  const basis = request.approvalBasis
  const body = { operationId: request.operationId, expectedRevision: request.expectedRevision, approvalBasis: basis }
  const { data } = await http.post(path, body, {
    headers: { 'X-Flowline-Write-Contract': version, 'X-Environment-Generation': environmentGeneration },
  })
  return parseSubmissionOperationResult(data, version, applicationId)
}

export type ApprovalPreview = {
  canSubmit: boolean
  reason?: string
  flow?: { id: string; name: string; version: string }
  approvalBasis?: string
  steps?: ApprovalStep[]
  applicationId?: string
  applicationRevision?: number
  selectedFlowId?: string | null
  selectedFlow?: FlowSelection['selectedFlow']
  previewContextId?: string
}

function parseApprovalPreview(value: unknown, applicationId: string): ApprovalPreview {
  const row = readObject(value)
  if (typeof row.canSubmit !== 'boolean' || !Array.isArray(row.reasons)) throw new Error('审批预览状态无效。')
  if (row.approvalBasisVersion !== 'v3') throw new Error('服务未返回当前审批依据，请检查版本后重试。')
  if (
    !applicationId ||
    row.applicationId !== applicationId ||
    !Number.isSafeInteger(row.applicationRevision) ||
    Number(row.applicationRevision) < 0
  )
    throw new Error('审批预览与申请修订不一致。')
  const selection = parseFlowSelection(row),
    selected = selection.selectedFlow
  const steps = parseApprovalSteps(row.steps)
  const labels: Record<string, string> = {
    flowNotSelected: '请选择审批流程并保存草稿。',
    flowDisabled: '所选流程已停用。',
    noPublishedVersion: '所选流程尚未发布。',
    flowNotFound: '所选流程已不可用。',
  }
  const reasons = row.reasons.map((item) => {
    const reason = readObject(item),
      step = steps.find((s) => s.stepId === reason.stepId)
    return `${step ? `第${step.order}步 ${step.name}：` : ''}${displayErrorText(reason.message, labels[String(reason.code)] ?? '当前审批规则不可用，请检查步骤及处理人。')}`
  })
  if (row.fieldErrors !== undefined) {
    if (!Array.isArray(row.fieldErrors)) throw new Error('审批预览字段错误无效。')
    reasons.push(...row.fieldErrors.map((field) => fieldErrorMessage(readObject(field))))
  }
  if (
    row.canSubmit &&
    (!selection.selectedFlowId ||
      !selected?.version ||
      selected.availability !== 'available' ||
      !steps.length ||
      steps.some((s) => !s.approver.id) ||
      reasons.length ||
      typeof row.approvalBasis !== 'string' ||
      !row.approvalBasis)
  )
    throw new Error('多流程预览缺少有效确认依据。')
  return {
    ...selection,
    canSubmit: row.canSubmit,
    reason: reasons.join('、'),
    steps,
    applicationId,
    applicationRevision: Number(row.applicationRevision),
    ...(selected?.version
      ? { flow: { id: selected.id, name: selected.name, version: `v${selected.version.versionNo}` } }
      : {}),
    ...(typeof row.approvalBasis === 'string' ? { approvalBasis: row.approvalBasis } : {}),
    ...(isPreviewContextId(row.previewContextId) ? { previewContextId: row.previewContextId } : {}),
  }
}

export async function fetchApprovalPreview(applicationId: string, remember = true): Promise<ApprovalPreview> {
  const { data } = await http.get(`/applications/${encodeURIComponent(applicationId)}/approval-preview`, {
    params: remember ? undefined : { context: false },
  })
  return parseApprovalPreview(data, applicationId)
}

export async function restoreApprovalPreview(
  applicationId: string,
  contextId: string,
  signal: AbortSignal,
): Promise<ApprovalPreview> {
  const { data } = await http.get(
    `/applications/${encodeURIComponent(applicationId)}/approval-preview-context/${encodeURIComponent(contextId)}`,
    { signal },
  )
  return parseApprovalPreview(data, applicationId)
}

export const isPreviewContextId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
