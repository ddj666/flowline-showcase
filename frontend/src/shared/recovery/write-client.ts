/**
 * 恢复写入的统一入口：先持久化恢复输入，再发送业务请求，最后确认并清理。
 * 响应结果未知时按原 operationId 查询，不能生成新编号重发。
 */
import { http } from '../http/client'
import { queryClient } from '../query/client'
import { fetchSession } from '../session/session'
import { errorMessage } from '../utils/errors'
import {
  assertSessionEpoch,
  currentSessionProfile,
  getSessionEpoch,
  isStaleSessionError,
} from '../session/session-state'
import { assertOperationAssociation, fetchGoOperation, mapGoOperation } from './api'
import {
  canRecoverOperation,
  isUnregisteredWriteRejection,
  writeErrorStatus,
  WRITE_CONTRACT,
  type OperationContractVersion,
  type RecoveryContractVersion,
} from './protocol'
import { browserRecoveryStore as store } from './storage'
import type { WriteConfirmation } from './types'
import { cleanupRecovery, hasOperationViewPermission, invalidateRecoveryQuery, prepareRecoveryWrite } from './records'

export {
  clearRecoveryRecord,
  linkRecoveryTarget,
  listRecoveries,
  prepareRecoveryWrite,
  recoveryListQueryOptions,
  recoveryQueryKey,
  visibleRecoveries,
} from './records'
import type { RecoveryRecord } from './types'

/** 统一协调先存恢复输入、再发送业务写入、最后确认与清理。网络异常不等同于业务失败。 */

type OperationEnvelope = { operationId: string }

/**
 * 结果待确认：请求可能已经执行，但本地拿不到确定结果。
 * 此时保留恢复记录并提示用户查询原操作，禁止用新编号重试同一笔业务。
 */
export class OperationUnconfirmedError extends Error {
  readonly code = 'OPERATION_UNCONFIRMED'
  readonly status = 'unknown'
  readonly action: string
  readonly operationId: string

  constructor(operationId: string, action = 'application.saveDraft', options?: ErrorOptions) {
    super(`操作 ${operationId} 的结果待确认。恢复记录已保留，请先在页面顶部重新查询原操作，避免重复提交。`, options)
    this.name = 'OperationUnconfirmedError'
    this.action = action
    this.operationId = operationId
  }
}

function operationRejectionMessage(result: unknown) {
  return errorMessage({ response: { data: result } }, '原操作已被拒绝，请检查申请状态后再操作。')
}

async function readOperationOrUnconfirmed(
  operationId: string,
  contractVersion: RecoveryContractVersion,
  action: string,
  readOperation: (
    id: string,
    version: RecoveryContractVersion,
  ) => Promise<Awaited<ReturnType<typeof checkOperation>>> = checkOperation,
) {
  try {
    const operation = await readOperation(operationId, contractVersion)
    assertOperationAssociation(operation, operationId, contractVersion, action)
    return operation
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    throw new OperationUnconfirmedError(operationId, action, { cause: error })
  }
}

/** 查询确认成功后共用业务解析规则；解析失败仍保留原操作等待确认。 */
async function confirmedOperationValue<TResult>(
  operation: Awaited<ReturnType<typeof checkOperation>>,
  operationId: string,
  action: string,
  parse?: (value: unknown) => TResult | Promise<TResult>,
): Promise<TResult> {
  if (operation.status !== 'succeeded') {
    throw new OperationUnconfirmedError(operationId, action)
  }
  try {
    return parse ? await parse(operation.result) : (operation.result as TResult)
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    throw new OperationUnconfirmedError(operationId, action, { cause: error })
  }
}

/**
 * 所有需要恢复能力的写入共用此流程。
 * 先确认身份，再检查同一动作且符合 shouldResumeRecovery 的历史操作。
 * 历史操作仍未知或处理中时阻止新写入，成功时返回原结果而不调用 send。
 * 没有待处理历史操作时，先持久化输入，再使用当前 operationId 发送请求。
 * 响应异常后查询同一个 operationId，不能生成新编号来尝试同一笔业务。
 * parseOperationResult 负责把操作查询结果还原为具体业务类型。
 */
export async function writeWithRecoveryResult<TInput extends object, TResult>(
  action: string,
  input: TInput & OperationEnvelope,
  send: (input: TInput & OperationEnvelope, environmentGeneration: string) => Promise<TResult>,
  options: {
    environmentGeneration?: string
    prepared?: Awaited<ReturnType<typeof prepareRecoveryWrite>>
    contractVersion?: OperationContractVersion
    parseOperationResult?: (value: unknown) => TResult | Promise<TResult>
    readOperation?: (
      id: string,
      version: RecoveryContractVersion,
    ) => Promise<Awaited<ReturnType<typeof checkOperation>>>
    shouldResumeRecovery?: (recovery: RecoveryRecord) => boolean
    creationEditorId?: string
    resultTarget?: (result: TResult) => string
  } = {},
): Promise<WriteConfirmation<TResult>> {
  const epoch = getSessionEpoch()
  const environmentGeneration = options.environmentGeneration ?? currentSessionProfile()?.environmentGeneration
  const validateEnvironment = (session: Awaited<ReturnType<typeof fetchSession>>) => {
    if (!environmentGeneration || environmentGeneration !== session.environmentGeneration) {
      throw new Error('操作准备时的数据环境已变化，请重新读取内容后再操作。')
    }
  }
  const prepared = options.prepared ?? (await prepareRecoveryWrite(epoch, validateEnvironment))
  assertSessionEpoch(prepared.epoch)
  const { session, scope, prior } = prepared
  validateEnvironment(session)
  const { creationEditorId, shouldResumeRecovery, resultTarget } = options
  const contractVersion = options.contractVersion ?? WRITE_CONTRACT
  const readOperation = options.readOperation ?? checkOperation
  const confirm = async (
    value: TResult,
    id: string,
    operationId: string,
    confirmationSource: WriteConfirmation<TResult>['confirmationSource'],
  ): Promise<WriteConfirmation<TResult>> => {
    assertSessionEpoch(epoch)
    let recoveryCleanupStatus: WriteConfirmation<TResult>['recoveryCleanupStatus']
    try {
      if (resultTarget) await store.attachResultTarget(scope, id, resultTarget(value))
      recoveryCleanupStatus = await cleanupRecovery(id, epoch, queryClient, false, scope)
    } catch (error) {
      assertSessionEpoch(epoch)
      if (isStaleSessionError(error)) throw error
      recoveryCleanupStatus = 'failed'
    }
    return { value, operationId, confirmationSource, recoveryCleanupStatus }
  }

  for (const recovery of prior.filter((item) => item.action === action)) {
    if (shouldResumeRecovery && !shouldResumeRecovery(recovery)) continue
    const recoveryVersion = recovery.contractVersion
    if (!canRecoverOperation(recoveryVersion))
      throw new OperationUnconfirmedError(recovery.operationId, recovery.action)
    const operation = await readOperationOrUnconfirmed(
      recovery.operationId,
      recoveryVersion,
      recovery.action,
      readOperation,
    )
    assertSessionEpoch(epoch)
    if (operation.status === 'unknown' || operation.status === 'pending')
      throw new OperationUnconfirmedError(recovery.operationId, recovery.action)
    if (operation.status === 'succeeded') {
      if (recoveryVersion !== contractVersion)
        throw new OperationUnconfirmedError(recovery.operationId, recovery.action)
      const value = await confirmedOperationValue(operation, recovery.operationId, action, options.parseOperationResult)
      assertSessionEpoch(epoch)
      if (creationEditorId && !recovery.creationEditorId) await store.claimCreation(recovery, creationEditorId)
      return confirm(value, recovery.id, recovery.operationId, 'operation-query')
    }
    if ((await cleanupRecovery(recovery.id, epoch, queryClient, true, scope)) === 'failed') {
      throw new OperationUnconfirmedError(recovery.operationId, recovery.action)
    }
  }

  const record: RecoveryRecord = {
    id: `${session.id}:${input.operationId}`,
    ...scope,
    action,
    inputSnapshot: input,
    operationId: input.operationId,
    contractVersion,
    createdAt: new Date().toISOString(),
  }
  // A new editor reserves its original operation and input in one transaction across tabs.
  if (creationEditorId) {
    assertSessionEpoch(epoch)
    const claim = await store.claimCreation(record, creationEditorId)
    if (!claim.acquired) {
      assertSessionEpoch(epoch)
      const operation = await readOperationOrUnconfirmed(claim.operationId, contractVersion, action, readOperation)
      assertSessionEpoch(epoch)
      if (operation.status === 'succeeded') {
        const value = await confirmedOperationValue(operation, claim.operationId, action, options.parseOperationResult)
        return confirm(value, claim.id, claim.operationId, 'operation-query')
      }
      if (operation.status === 'rejected' || operation.status === 'finalized') {
        await cleanupRecovery(claim.id, epoch, queryClient, true, scope)
        throw closedOperationError(operation)
      }
      throw new OperationUnconfirmedError(claim.operationId, action)
    }
  } else {
    await store.put(record)
  }
  try {
    assertSessionEpoch(epoch)
  } catch (error) {
    // This call has not sent the command. Remove only its newly registered record.
    await store.remove(scope, record.id, true).catch(() => undefined)
    throw error
  }
  try {
    const sending = send(input, scope.environmentGeneration)
    void invalidateRecoveryQuery().catch(() => undefined)
    const value = await sending
    return await confirm(value, record.id, record.operationId, 'response')
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    assertSessionEpoch(epoch)
    const response = (error as { response?: { status?: number; data?: { operationStatus?: unknown } } })?.response
    const status = response?.status
    if (status === 401 || status === 403) throw new OperationUnconfirmedError(input.operationId, action)
    const code = (response?.data as { code?: unknown } | undefined)?.code
    const operationStatus = writeErrorStatus(code, response?.data?.operationStatus)
    if (
      isUnregisteredWriteRejection(error, input.operationId) ||
      (code !== 'OPERATION_CONFLICT' &&
        status &&
        status >= 400 &&
        status < 500 &&
        (operationStatus === 'rejected' || operationStatus === 'finalized'))
    ) {
      await cleanupRecovery(record.id, epoch, queryClient, true, scope)
      throw error
    }
    const operation = await readOperationOrUnconfirmed(input.operationId, contractVersion, action, readOperation)
    assertSessionEpoch(epoch)
    if (operation.status === 'succeeded') {
      const value = await confirmedOperationValue(operation, input.operationId, action, options.parseOperationResult)
      return confirm(value, record.id, record.operationId, 'operation-query')
    }
    if (operation.status === 'rejected' || operation.status === 'finalized') {
      await cleanupRecovery(record.id, epoch, queryClient, true, scope)
      throw closedOperationError(operation)
    }
    throw new OperationUnconfirmedError(input.operationId, action)
  }
}

function closedOperationError(operation: Awaited<ReturnType<typeof checkOperation>>) {
  const finalized = operation.status === 'finalized'
  const rejection = operation.result as { httpStatus?: number } | undefined
  return Object.assign(
    new Error(finalized ? '原操作已终结。可以核对内容后重试。' : operationRejectionMessage(operation.result)),
    {
      status: 'rejected',
      operationId: operation.id,
      operationStatus: operation.status,
      response: { status: rejection?.httpStatus ?? 409, data: operation.result },
    },
  )
}

/**
 * 只删除当前身份、当前环境下指定编号的恢复输入。
 * 删除失败返回 failed，让已成功的业务可以单独提示本地收尾失败。
 * 会话变化仍抛出过期错误，禁止旧流程继续更新当前恢复面板。
 */
/**
 * 查询指定原操作，不发送或重新执行业务命令。
 * 仅接受当前恢复契约；unknown 表示尚无可确认结果，不能推断为拒绝。
 * 返回非未知结果时还要确认契约版本，避免错误消费其他版本的结果。
 */
export async function checkOperation(operationId: string, contractVersion?: RecoveryContractVersion) {
  const epoch = getSessionEpoch()
  const version = contractVersion ?? WRITE_CONTRACT
  if (!canRecoverOperation(version)) throw new OperationUnconfirmedError(operationId)
  const data = await fetchGoOperation(operationId)
  assertSessionEpoch(epoch)
  try {
    assertOperationAssociation(data, operationId, version)
  } catch (error) {
    throw new OperationUnconfirmedError(operationId, data.action, { cause: error })
  }
  return data
}

/**
 * 由用户明确确认后终结待确认操作。
 * 从当前用户、环境的本地记录取回 canonicalCommand，连同原编号提交后端。
 * 前端不推断终结一定成功，实际状态由后端校验并返回。
 * 此方法只返回结果；恢复记录的清理和业务缓存更新由调用方继续处理。
 */
export async function finalizeOperation(operationId: string, contractVersion?: RecoveryContractVersion) {
  const epoch = getSessionEpoch()
  const session = await fetchSession()
  assertSessionEpoch(epoch)
  const records = await store.list({ userId: session.id, environmentGeneration: session.environmentGeneration })
  assertSessionEpoch(epoch)
  const recovery = records.find((item) => item.operationId === operationId)
  const snapshot = recovery?.inputSnapshot as { canonicalCommand?: unknown } | undefined
  if (
    !recovery ||
    !canRecoverOperation(recovery.contractVersion) ||
    (contractVersion && contractVersion !== recovery.contractVersion) ||
    !hasOperationViewPermission(session, recovery.action) ||
    !snapshot ||
    typeof snapshot.canonicalCommand !== 'object' ||
    snapshot.canonicalCommand === null
  )
    throw new OperationUnconfirmedError(operationId, recovery?.action)
  try {
    const body = { confirmed: true, command: snapshot.canonicalCommand, contractVersion: recovery.contractVersion }
    const response = await http.post(`/operations/${encodeURIComponent(operationId)}/finalize`, body, {
      headers: { 'X-Environment-Generation': recovery.environmentGeneration },
    })
    assertSessionEpoch(epoch)
    const result = mapGoOperation(response.data, operationId)
    if (result.contractVersion !== recovery.contractVersion)
      throw new OperationUnconfirmedError(operationId, recovery.action)
    return result
  } catch (error) {
    assertSessionEpoch(epoch)
    if (isUnregisteredWriteRejection(error, operationId)) return { status: 'not_registered' as const }
    throw error
  }
}

/** 生成写入幂等编号；同一笔业务从发送到恢复查询必须始终使用它。 */
export function newOperationId() {
  return crypto.randomUUID()
}
