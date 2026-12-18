import type { QueryClient } from '@tanstack/react-query'
import type { OperationQueryStatus } from '@flowline/core/contract'
import type { RecoveryContractVersion } from './protocol'

export type RecoveryFollowUp = { operationId: string; applicationId: string; taskId: string }
export type RecoveredSubmission = {
  operationId: string
  recoveryId: string
  applicationId: string
  refreshFailed: boolean
  cleanupFailed: boolean
}
type RecoveryHandling = {
  handled: boolean
  keep?: boolean
  confirmed?: boolean
  message?: string
  followUp?: RecoveryFollowUp
  submissionResult?: RecoveredSubmission
}
/** 业务模块解释已确认操作结果的统一签名；各业务只处理自己登记的动作。 */
type RecoveryHandler = (
  client: QueryClient,
  recovery: AllowedRecovery,
  result: ApplicationOperationReadDto,
  epoch: number,
) => Promise<RecoveryHandling>
export type RecoveryResultHandler = RecoveryHandler
/** 按操作动作组织的解释函数表，由 app 组装层合并。 */
export type RecoveryHandlerMap = Partial<Record<string, RecoveryHandler>>

export type RecoveryRecord = {
  id: string
  userId: string
  environmentGeneration: string
  operationId: string
  action: string
  contractVersion?: RecoveryContractVersion
  inputSnapshot: unknown
  creationEditorId?: string
  resultTargetId?: string
  createdAt: string
}

export type CreationClaim = { id: string; operationId: string; acquired: boolean }

export type RecoveryScope = Pick<RecoveryRecord, 'userId' | 'environmentGeneration'>

export type RecoveryStore = {
  list: (scope: RecoveryScope) => Promise<RecoveryRecord[]>
  put: (record: RecoveryRecord) => Promise<void>
  claimCreation: (record: RecoveryRecord, editorId: string) => Promise<CreationClaim>
  attachResultTarget: (scope: RecoveryScope, id: string, targetId: string) => Promise<boolean>
  remove: (scope: RecoveryScope, id: string, releaseCreation?: boolean) => Promise<void>
}

/** 有权查看输入快照的恢复记录，可继续查询或终结原操作。 */
export type AllowedRecovery = RecoveryRecord & { access: 'allowed' }

/** 无权查看输入快照的记录，只保留编号、动作与时间等元数据。 */
type RestrictedRecovery = Omit<RecoveryRecord, 'inputSnapshot' | 'resultTargetId'> & { access: 'restricted' }

/** 恢复面板可能展示的两种记录形态。 */
export type ListedRecovery = AllowedRecovery | RestrictedRecovery

/**
 * 将业务成功与本地收尾分开表达。
 * confirmationSource 区分直接响应与查询原操作得到的结果。
 * 清理失败仍可能伴随业务成功，页面应重试清理，不应再发送业务写入。
 */
export type WriteConfirmation<TResult> = {
  value: TResult
  operationId: string
  confirmationSource: 'response' | 'operation-query'
  recoveryCleanupStatus: 'succeeded' | 'failed'
}

export type ApplicationOperationReadDto = {
  id: string
  action: string
  status: OperationQueryStatus
  contractVersion: RecoveryContractVersion | null
  result?: unknown
  createdAt?: string
  updatedAt?: string
}
