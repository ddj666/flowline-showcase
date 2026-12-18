/** 将后端幂等操作状态映射为前端恢复结果；操作未知表示结果待确认，不能当作失败重发。 */
import { http } from '../http/client'
import { OPERATION_ACTIONS, OPERATION_QUERY_STATUSES, type OperationAction } from '@flowline/core/contract'
import { canRecoverOperation, type RecoveryContractVersion } from './protocol'
import { type ApplicationOperationReadDto } from './types'

const actions = {
  createDraft: 'application.saveDraft',
  updateDraft: 'application.saveDraft',
  submitApplication: 'application.submit',
  decideTask: 'task.decision',
  updateFlowStatus: 'flow.setStatus',
  saveFlowDraft: 'flow.saveDraft',
  publishFlow: 'flow.publish',
  createFlow: 'flow.create',
} as const satisfies Record<OperationAction, string>

const operationMessages = {
  structure: 'Go操作响应格式无效。',
  operationId: 'Go操作编号不匹配。',
  status: 'Go操作状态无效。',
  contractVersion: 'Go操作契约无效。',
  action: 'Go操作类型无效。',
  result: 'Go操作结果缺失。',
} as const

export class OperationContractError extends Error {
  readonly reason: keyof typeof operationMessages
  readonly field: string

  constructor(reason: keyof typeof operationMessages, field: string = reason) {
    super(operationMessages[reason])
    this.name = 'OperationContractError'
    this.reason = reason
    this.field = field
  }
}

/** Match parsed or injected operation results with the command that requested them. */
export function assertOperationAssociation(
  operation: ApplicationOperationReadDto,
  operationId: string,
  version: RecoveryContractVersion,
  action?: string,
) {
  if (operation.id !== operationId) throw new OperationContractError('operationId')
  if (operation.status !== 'unknown' && operation.contractVersion !== version)
    throw new OperationContractError('contractVersion')
  if (action && (operation.status === 'succeeded' || operation.status === 'rejected') && operation.action !== action)
    throw new OperationContractError('action')
}

export function mapGoOperation(value: unknown, operationId: string): ApplicationOperationReadDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OperationContractError('structure', '$')
  const row = value as Record<string, unknown>
  if (row.operationId !== operationId) throw new OperationContractError('operationId')
  const status = OPERATION_QUERY_STATUSES.find((allowed) => allowed === row.status)
  if (!status) throw new OperationContractError('status')
  const terminal = status === 'succeeded' || status === 'rejected'
  const operationAction = OPERATION_ACTIONS.find((allowed) => allowed === row.action)
  const action = operationAction === undefined ? undefined : actions[operationAction]
  if (terminal && !action) throw new OperationContractError('action')
  const version = canRecoverOperation(row.contractVersion) ? row.contractVersion : null
  if (status !== 'unknown' && !version) throw new OperationContractError('contractVersion')
  if (!terminal && (row.action !== undefined || row.result !== undefined || row.error !== undefined))
    throw new OperationContractError('structure')
  if (status === 'unknown' && row.contractVersion !== undefined) throw new OperationContractError('contractVersion')
  const field = status === 'rejected' ? 'error' : 'result'
  const result = row[field]
  if (terminal && (!result || typeof result !== 'object' || Array.isArray(result)))
    throw new OperationContractError('result', field)
  if (terminal && row[status === 'rejected' ? 'result' : 'error'] !== undefined)
    throw new OperationContractError('result', status === 'rejected' ? 'result' : 'error')
  if (status === 'rejected' && action === 'task.decision') {
    const code = (result as Record<string, unknown>).code
    if (typeof code !== 'string' || !code.trim()) throw new OperationContractError('result', 'error')
  }
  return {
    id: operationId,
    action: action ?? 'unknown',
    status,
    contractVersion: status === 'unknown' ? null : version,
    ...(terminal ? { result } : {}),
  }
}

export async function fetchGoOperation(operationId: string): Promise<ApplicationOperationReadDto> {
  const { data } = await http.get<unknown>(`/operations/${encodeURIComponent(operationId)}`)
  return mapGoOperation(data, operationId)
}
