import { refreshSubmittedApplicationCaches } from '@/shared/query/invalidation'
import { applicationQueryKeys } from '@/shared/query/keys'
import {
  assertGoOperationContract,
  classifyWriteFailure,
  type OperationContractVersion,
  WRITE_CONTRACT,
} from '@/shared/recovery/protocol'
import { type AllowedRecovery } from '@/shared/recovery/types'
import {
  checkOperation,
  clearRecoveryRecord,
  listRecoveries,
  newOperationId,
  writeWithRecoveryResult,
} from '@/shared/recovery/write-client'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import type { SubmissionApprovalBasis } from '@/shared/types/application'
import type { ApprovalStep } from '@/shared/types/approval'
import { analyzePurchaseAmounts } from '@/shared/utils/money'
import type { QueryClient } from '@tanstack/react-query'
import { fetchReadApplication } from '../api/detail'
import type { DraftApplication, DraftEditLine } from '../api/draft'
import type { ApprovalPreview } from '../api/submission'
import {
  parseSubmissionOperationResult,
  sendApplicationSubmission,
  type SubmissionReceipt,
  type SubmissionWriteRequest,
} from '../api/submission'

/** 确认时冻结的采购表单值，全部只读。 */
type SnapshotPurchaseValues = Readonly<{
  purpose: string
  needDate: string
  remarks: string
  lines: readonly Readonly<DraftEditLine>[]
}>

/** 不可变的提交确认快照，记录已保存的草稿和审批依据。 */
export type SubmissionConfirmation = Readonly<{
  sessionEpoch: number
  sessionId: string
  environmentGeneration: string
  applicationId: string
  applicationNo?: string
  expectedRevision: number
  purchase: SnapshotPurchaseValues
  title: string
  totalCents: number
  flowId: string
  flowName: string
  version: string
  approvalSteps: readonly Readonly<ApprovalStep>[]
  approvalBasis: SubmissionApprovalBasis
}>

/**
 * 生成不可变的提交确认快照；预览、申请修订或所选流程任一不匹配时返回 null。
 * 金额在此按分定稿，明细深拷贝并冻结，防止确认后表单继续修改。
 */
export function createSubmissionConfirmation(
  values: DraftApplication,
  preview: ApprovalPreview | undefined,
  session: { id: string; environmentGeneration: string },
): SubmissionConfirmation | null {
  // 预览必须与当前申请、修订和所选流程一致，否则不能冻结为可提交快照。
  if (!preview?.canSubmit || !preview.flow || !preview.steps?.length || !preview.approvalBasis) return null
  if (preview.applicationId !== values.id || preview.applicationRevision !== values.revision) return null
  if (
    !values.selectedFlowId ||
    values.selectedFlowId !== preview.selectedFlowId ||
    preview.flow.id !== values.selectedFlowId
  )
    return null
  const totalCents = analyzePurchaseAmounts(values.lines ?? []).totalCents
  // 金额统一按整数分计算；为 null 表示明细无效，不能生成确认快照。
  if (totalCents === null) return null
  const lines = Object.freeze((values.lines ?? []).map((line) => Object.freeze({ ...line })))
  const purchase = Object.freeze({
    purpose: String(values.purpose ?? ''),
    needDate: String(values.needDate ?? ''),
    remarks: String(values.remarks ?? ''),
    lines,
  })
  return Object.freeze({
    sessionEpoch: getSessionEpoch(),
    sessionId: session.id,
    environmentGeneration: session.environmentGeneration,
    applicationId: values.id,
    applicationNo: values.applicationNo,
    expectedRevision: values.revision,
    purchase,
    title: values.title,
    totalCents,
    flowId: preview.flow.id,
    flowName: preview.flow.name,
    version: preview.flow.version,
    // 审批步骤和审批人同样冻结，避免确认后主数据变化影响已确认内容。
    approvalSteps: Object.freeze(
      preview.steps.map((step) => Object.freeze({ ...step, approver: Object.freeze({ ...step.approver }) })),
    ),
    approvalBasis: preview.approvalBasis,
  })
}

/** 把预览失败原因翻译成可操作的中文提示。 */
export function approvalPreviewMessage(reason?: string) {
  if (reason === 'MANAGER_MISSING') return '当前申请人尚未配置直属主管。'
  if (reason === 'MANAGER_UNAVAILABLE') return '直属主管账号已停用或没有审批资格。'
  if (reason === 'SELF_APPROVAL') return '直属主管不能与申请人是同一账号。'
  return reason || '所选采购流程或审批人员尚未配置完成。'
}

/** 提交成功后的业务结果与收尾状态；刷新失败单独标记，不否定提交事实。 */
type SubmissionMutationResult = SubmissionReceipt & {
  status: 'succeeded'
  action: 'application.submit'
  operationId: string
  confirmationSource: 'response' | 'operation-query'
  contractVersion: OperationContractVersion
  recoveryCleanupStatus: 'succeeded' | 'failed'
  refreshStatus: 'succeeded' | 'failed'
}

/** 提交失败或结果待确认；status 为 unknown 时只能用原 operationId 查询，不能重发。 */
export class SubmissionMutationError extends Error {
  readonly action = 'application.submit'
  readonly status: 'rejected' | 'unknown'
  readonly operationId: string
  readonly response?: unknown

  constructor(
    status: 'rejected' | 'unknown',
    operationId: string,
    message: string,
    response?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'SubmissionMutationError'
    this.status = status
    this.operationId = operationId
    this.response = response
  }
}

/**
 * 提交的是已确认保存的草稿修订和用户确认过的签名审批依据。
 * canonicalCommand 保存本次实际提交所用的编号、修订与依据，供未知结果终结时核对。
 * 业务结果确认后刷新申请、任务、工作台和统计缓存，刷新失败单独反馈。
 * 本方法不负责先保存表单；保存与重新确认由采购表单控制器协调。
 */
export async function submitApplicationMutation(
  client: QueryClient,
  draft: DraftApplication,
  approvalBasis: SubmissionApprovalBasis,
  contractVersion: OperationContractVersion,
  options: { operationId?: string; environmentGeneration?: string; readOperation?: typeof checkOperation } = {},
): Promise<SubmissionMutationResult> {
  const epoch = getSessionEpoch()
  const operationId = options.operationId ?? newOperationId()
  assertGoOperationContract(contractVersion)
  // canonicalCommand 与请求同源；结果未知时后端按它核对终结，不能由前端临时拼装。
  const canonicalCommand = {
    action: 'submitApplication',
    method: 'POST',
    path: '/api/applications/{applicationId}/submit',
    targetId: draft.id,
    expectedRevision: draft.revision,
    approvalBasis,
    writeContract: contractVersion,
  }
  const request: SubmissionWriteRequest = {
    contractVersion,
    operationId,
    expectedRevision: draft.revision,
    approvalBasis,
    canonicalCommand,
  }
  let confirmation
  try {
    confirmation = await writeWithRecoveryResult(
      'application.submit',
      { ...request, applicationId: draft.id },
      (_input, generation) => sendApplicationSubmission(draft.id, request, generation),
      {
        environmentGeneration: options.environmentGeneration,
        contractVersion,
        parseOperationResult: (value) => parseSubmissionOperationResult(value, contractVersion, draft.id),
        shouldResumeRecovery: (recovery) =>
          typeof recovery.inputSnapshot === 'object' &&
          recovery.inputSnapshot !== null &&
          'applicationId' in recovery.inputSnapshot &&
          recovery.inputSnapshot.applicationId === draft.id,
        ...(options.readOperation ? { readOperation: options.readOperation } : {}),
      },
    )
  } catch (error) {
    assertSessionEpoch(epoch)
    if (isStaleSessionError(error)) throw error
    const failure = classifyWriteFailure(error, operationId)
    throw new SubmissionMutationError(
      failure.status,
      failure.operationId,
      failure.message ?? '提交结果无法确认。',
      failure.response,
      { cause: failure.cause },
    )
  }
  assertSessionEpoch(epoch)
  // 业务已成功，缓存刷新失败只作为收尾状态返回，不回滚业务结果。
  const refreshStatus = await refreshConfirmedSubmission(client, confirmation.value, epoch)
  assertSessionEpoch(epoch)
  return {
    status: 'succeeded',
    action: 'application.submit',
    ...confirmation.value,
    operationId: confirmation.operationId,
    confirmationSource: confirmation.confirmationSource,
    contractVersion,
    recoveryCleanupStatus: confirmation.recoveryCleanupStatus,
    refreshStatus,
  }
}

async function refreshConfirmedSubmission(client: QueryClient, receipt: SubmissionReceipt, epoch: number) {
  // 详情由下面的读取负责，回执核对需要实际返回的申请和任务。
  const refresh = refreshSubmittedApplicationCaches(client, receipt.applicationId, epoch, { includeDetail: false })
  const detail = client.fetchQuery({
    queryKey: applicationQueryKeys.detail(receipt.applicationId),
    queryFn: () => fetchReadApplication(receipt.applicationId),
    staleTime: 0,
    retry: false,
  })
  const [cacheResult, detailResult] = await Promise.allSettled([refresh, detail])
  assertSessionEpoch(epoch)
  if (cacheResult.status !== 'fulfilled' || cacheResult.value === 'failed' || detailResult.status !== 'fulfilled')
    return 'failed'
  const { application, tasks } = detailResult.value
  return application.id === receipt.applicationId &&
    application.applicationNo === receipt.applicationNo &&
    application.status !== '草稿' &&
    application.revision >= receipt.revision &&
    tasks.some((task) => task.taskId === receipt.taskId && task.applicationId === receipt.applicationId)
    ? 'succeeded'
    : 'failed'
}

/**
 * 查询原提交成功后回读申请和任务，再刷新相关缓存并清理恢复记录。
 * 返回 false 表示这次查询尚未确认对应提交成功，不代表可以重发提交。
 * 已确认成功但本地收尾失败时，保留可重试的刷新或清理状态。
 */
export async function completeRecoveredSubmission(
  client: QueryClient,
  recovery: AllowedRecovery,
  operation: Awaited<ReturnType<typeof checkOperation>>,
  epoch: number,
) {
  assertSessionEpoch(epoch)
  const version = recovery.contractVersion
  const input = recovery.inputSnapshot
  if (
    recovery.action !== 'application.submit' ||
    !version ||
    operation.id !== recovery.operationId ||
    operation.contractVersion !== version ||
    operation.status !== 'succeeded' ||
    operation.action !== 'application.submit' ||
    typeof input !== 'object' ||
    input === null ||
    !('applicationId' in input) ||
    typeof input.applicationId !== 'string' ||
    !input.applicationId
  )
    return false
  const receipt = parseSubmissionOperationResult(operation.result, WRITE_CONTRACT, input.applicationId)
  assertSessionEpoch(epoch)
  const refreshStatus = await refreshConfirmedSubmission(client, receipt, epoch)
  assertSessionEpoch(epoch)
  const cleanupStatus = await clearRecoveryRecord(recovery.id, client)
  assertSessionEpoch(epoch)
  return { ...receipt, refreshStatus, cleanupStatus }
}

/** 同一申请已有待确认提交时，优先查询原操作。 */
export async function findPendingSubmission(applicationId?: string) {
  const records = await listRecoveries()
  return records
    .filter((item) => item.action === 'application.submit')
    .find(
      (item) =>
        item.access === 'restricted' ||
        (typeof item.inputSnapshot === 'object' &&
          item.inputSnapshot !== null &&
          'applicationId' in item.inputSnapshot &&
          item.inputSnapshot.applicationId === applicationId),
    )
}

export async function recoverPurchaseSubmission(
  client: QueryClient,
  applicationId: string | undefined,
  epoch: number,
  signal?: AbortSignal,
) {
  const prior = await findPendingSubmission(applicationId)
  assertSessionEpoch(epoch)
  signal?.throwIfAborted()
  if (!prior) return { status: 'none' as const }
  if (prior.access === 'restricted')
    throw new SubmissionMutationError(
      'unknown',
      prior.operationId,
      '存在当前身份无权查看的提交操作，请先恢复相应权限后查询。',
    )
  try {
    const operation = await checkOperation(prior.operationId, prior.contractVersion)
    assertSessionEpoch(epoch)
    signal?.throwIfAborted()
    if (operation.status === 'unknown' || operation.status === 'pending')
      throw new Error('原提交操作仍待确认，请先在恢复面板查询。')
    if (operation.status === 'succeeded') {
      const result = await completeRecoveredSubmission(client, prior, operation, epoch)
      assertSessionEpoch(epoch)
      if (!result) throw new Error('原提交结果仍待确认。')
      return {
        status: 'submitted' as const,
        receipt: result,
        operationId: prior.operationId,
        refreshStatus: result.refreshStatus,
        cleanupStatus: result.cleanupStatus,
      }
    }
    if ((await clearRecoveryRecord(prior.id, client)) === 'failed')
      throw new Error('原操作已拒绝，恢复记录清理待重试。')
    assertSessionEpoch(epoch)
    return { status: 'rejected' as const }
  } catch (error) {
    if (isStaleSessionError(error) || signal?.aborted) throw error
    throw new SubmissionMutationError(
      'unknown',
      prior.operationId,
      error instanceof Error ? error.message : '原提交结果仍待确认。',
      undefined,
      { cause: error },
    )
  }
}

/**
 * 只重试成功后的本地收尾，不调用提交接口。
 * 刷新重读相关查询；清理则重新匹配当前申请、动作和操作编号。
 * 这样用户可以处理显示异常，而不会因为点击重试创建另一笔提交。
 */
export async function retrySubmissionFollowUp(
  client: QueryClient,
  receipt: SubmissionReceipt,
  operationId: string,
  kind: 'refresh' | 'cleanup',
) {
  const epoch = getSessionEpoch()
  if (kind === 'refresh') {
    if ((await refreshConfirmedSubmission(client, receipt, epoch)) === 'failed')
      throw new Error('相关数据刷新未完成，请重试。')
    return
  }
  const recoveries = await listRecoveries()
  assertSessionEpoch(epoch)
  const recovery = recoveries.find(
    (item) =>
      item.access === 'allowed' &&
      item.operationId === operationId &&
      item.action === 'application.submit' &&
      typeof item.inputSnapshot === 'object' &&
      item.inputSnapshot !== null &&
      'applicationId' in item.inputSnapshot &&
      item.inputSnapshot.applicationId === receipt.applicationId,
  )
  if (recovery?.access === 'allowed') {
    const status = await clearRecoveryRecord(recovery.id, client)
    assertSessionEpoch(epoch)
    if (status === 'failed') throw new Error('恢复记录仍未清理。')
  }
}
