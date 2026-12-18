import { http } from '@/shared/http/client'
import { decisionCommand, parseDecisionResult, type TaskDecision } from '@flowline/core/decision'
import type { OperationContractVersion } from '@/shared/recovery/protocol'
import { WRITE_CONTRACT, assertGoOperationContract } from '@/shared/recovery/protocol'

/** 审批决定结果。 */
export type { TaskDecision }
export {
  decisionOpinionLength,
  MAX_DECISION_OPINION_CHARACTERS,
  normalizeDecisionOpinion,
  validateDecisionOpinion,
} from '@flowline/core/decision'

/** 用户确认时冻结的任务、申请修订与身份；写入前会再次核对轮次与环境代次。 */
export type TaskDecisionSnapshot = Readonly<{
  taskId: string
  nodeName?: string
  applicationId: string
  expectedRevision: number
  decision: TaskDecision
  sessionEpoch: number
  userId: string
  environmentGeneration: string
  contractVersion: OperationContractVersion
}>

/** 适配审批通过与驳回请求，确认回执属于原任务。 */

type TaskDecisionRequest = {
  contractVersion: typeof WRITE_CONTRACT
  operationId: string
  taskId: string
  applicationId: string
  expectedRevision: number
  result: TaskDecision
  opinion: string
  canonicalCommand: ReturnType<typeof decisionCommand>
}

export type TaskDecisionResult = {
  taskId: string
  applicationId: string
  result: TaskDecision
  applicationStatus: '审批中' | '已通过' | '已驳回'
  applicationRevision: number
}

export function decisionRequest(
  operationId: string,
  snapshot: TaskDecisionSnapshot,
  opinion: string,
): TaskDecisionRequest {
  const base = {
    operationId,
    taskId: snapshot.taskId,
    applicationId: snapshot.applicationId,
    expectedRevision: snapshot.expectedRevision,
    result: snapshot.decision,
    opinion,
  }
  assertGoOperationContract(snapshot.contractVersion)
  return {
    contractVersion: WRITE_CONTRACT,
    ...base,
    canonicalCommand: decisionCommand(snapshot.taskId, snapshot.decision, opinion),
  }
}

/**
 * 同时核对原任务、申请、决定和完成时间，避免把其他操作结果显示成当前审批成功。
 * 详情刷新属于后续读取。旧回执没有修订字段，使用审批推进一次所对应的修订下限。
 */
export function parseTaskDecisionResult(
  value: unknown,
  version: OperationContractVersion,
  expected: Pick<TaskDecisionSnapshot, 'taskId' | 'applicationId' | 'decision' | 'expectedRevision'>,
): TaskDecisionResult {
  assertGoOperationContract(version)
  const result = parseDecisionResult(value, { ...expected, contractVersion: version })
  const labels = { approved: '已通过', pending: '审批中', rejected: '已驳回' } as const
  return { ...result, applicationStatus: labels[result.applicationStatus] }
}

export async function sendTaskDecision(
  snapshot: TaskDecisionSnapshot,
  request: Pick<TaskDecisionRequest, 'operationId' | 'canonicalCommand'>,
  environmentGeneration: string,
) {
  assertGoOperationContract(snapshot.contractVersion)
  const path = `/tasks/${encodeURIComponent(snapshot.taskId)}/decision`
  const { result, opinion } = request.canonicalCommand
  const body = { operationId: request.operationId, result, opinion }
  const { data } = await http.post(path, body, { headers: { 'X-Environment-Generation': environmentGeneration } })
  return parseTaskDecisionResult(data, snapshot.contractVersion, snapshot)
}
