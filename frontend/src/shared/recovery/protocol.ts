/**
 * 写入/恢复契约版本的唯一定义处。
 * 不变式：只有当前契约的记录才允许发送或查询；网络异常与“未知”结果都不能当作业务失败。
 */

import {
  OPERATION_CONFLICT_STATUSES,
  WRITE_CONTRACT,
  WRITE_ERROR_STATUSES,
  WRITE_SUCCESS_STATUSES,
  type WriteSuccessStatus,
} from '@flowline/core/contract'

export { WRITE_CONTRACT }
export type OperationContractVersion = typeof WRITE_CONTRACT
export type RecoveryContractVersion = OperationContractVersion

/** 确认版本可以在 Go 接口上执行；旧契约直接抛错，避免请求被后端错误解释。 */
export function assertGoOperationContract(version: OperationContractVersion): void {
  if (!isGoOperationContract(version)) throw new Error('此记录使用旧接口契约，不能通过当前Go接口执行。')
}

function isGoOperationContract(version: unknown): version is OperationContractVersion {
  return version === WRITE_CONTRACT
}

/** 恢复记录只有在当前契约下才能查询；unknown 状态同样要按原版本核对。 */
export function canRecoverOperation(version: unknown): version is RecoveryContractVersion {
  return isGoOperationContract(version)
}

export function isWriteSuccess(status: unknown): status is WriteSuccessStatus {
  return WRITE_SUCCESS_STATUSES.some((allowed) => allowed === status)
}

export function writeErrorStatus(code: unknown, status: unknown) {
  const statuses = code === 'OPERATION_CONFLICT' ? OPERATION_CONFLICT_STATUSES : WRITE_ERROR_STATUSES
  return statuses.find((allowed) => allowed === status)
}

/**
 * 识别带原编号的未登记响应。
 * 这表示服务端从未登记该写入，可安全清理恢复记录；但仍要把原始错误交给页面提示输入问题。
 */
export function isUnregisteredWriteRejection(error: unknown, operationId: string) {
  const response = (
    error as {
      response?: { status?: number; data?: { code?: string; operationId?: string; operationStatus?: string } }
    }
  )?.response
  return (
    response?.data?.operationId === operationId &&
    response.data.operationStatus === 'not_registered' &&
    ((response.status === 422 && response.data.code === 'INVALID_INPUT') ||
      (response.status === 404 && response.data.code === 'NOT_FOUND'))
  )
}

/** 只有明确拒绝或终结的结果才能作为已知失败显示。 */
export function classifyWriteFailure(error: unknown, fallbackId: string) {
  const failure = error as
    | {
        status?: unknown
        code?: unknown
        operationId?: unknown
        operationStatus?: unknown
        message?: unknown
        response?: { status?: number; data?: { code?: unknown; message?: unknown; operationStatus?: unknown } }
      }
    | null
    | undefined
  const data = failure?.response?.data
  const httpStatus = failure?.response?.status
  const code = typeof data?.code === 'string' ? data.code : typeof failure?.code === 'string' ? failure.code : undefined
  const operationStatus = writeErrorStatus(code, data?.operationStatus ?? failure?.operationStatus)
  // 只有明确的 rejected/finalized（或草稿未登记）才算已知失败；401/403 表示无权确认，仍属待确认。
  const unconfirmed =
    failure?.status === 'unknown' ||
    code === 'OPERATION_UNCONFIRMED' ||
    code === 'OPERATION_CONFLICT' ||
    operationStatus === 'pending'
  const confirmedRejection =
    failure?.status === 'rejected' ||
    isUnregisteredWriteRejection(error, fallbackId) ||
    (httpStatus !== 401 && httpStatus !== 403 && (operationStatus === 'rejected' || operationStatus === 'finalized'))
  const message =
    typeof data?.message === 'string'
      ? data.message
      : typeof failure?.message === 'string' && !failure.message.startsWith('Request failed with status code')
        ? failure.message
        : undefined
  return {
    status: unconfirmed || !confirmedRejection ? ('unknown' as const) : ('rejected' as const),
    operationId: typeof failure?.operationId === 'string' ? failure.operationId : fallbackId,
    code,
    message,
    operationStatus,
    response: failure?.response,
    cause: error,
  }
}
