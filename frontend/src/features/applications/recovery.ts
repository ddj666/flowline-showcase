import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import type { RecoveryHandlerMap } from '@/shared/recovery/types'
import { linkRecoveryTarget } from '@/shared/recovery/write-client'
import { assertSessionEpoch } from '@/shared/session/session-state'
import { parseDraftOperationResult } from './api/draft'
import { completeRecoveredSubmission } from './purchase-form/submission'

/** 申请业务解释已确认的保存与提交结果；收尾规则留在本业务，公共恢复模块不判断。 */
export const applicationRecoveryHandlers: RecoveryHandlerMap = {
  'application.saveDraft': async (client, recovery, result, epoch) => {
    assertSessionEpoch(epoch)
    // 非当前契约或已终结的保存记录交给通用处理，不在这里清理。
    if (recovery.contractVersion !== WRITE_CONTRACT || result.status === 'finalized') return { handled: false }
    if (result.status === 'succeeded') {
      const input = recovery.inputSnapshot as { applicationId?: string }
      const receipt = parseDraftOperationResult(result.result, WRITE_CONTRACT, input.applicationId)
      // 新建草稿只有在回执申请与已绑定目标不同时才补绑定，避免重复写入。
      if (!input.applicationId && recovery.resultTargetId !== receipt.applicationId) {
        await linkRecoveryTarget(recovery, receipt.applicationId, client)
      }
      return {
        handled: true,
        keep: true,
        confirmed: true,
        message: `草稿 ${receipt.applicationNo || receipt.applicationId} 已保存，请从对应表单核对。`,
      }
    }
    return { handled: true, keep: true, message: '原采购保存已被拒绝，请打开对应表单核对原输入。' }
  },
  'application.submit': async (client, recovery, result, epoch) => {
    if (result.status !== 'succeeded' || result.action !== 'application.submit') return { handled: false }
    const finalized = await completeRecoveredSubmission(client, recovery, result, epoch)
    assertSessionEpoch(epoch)
    if (!finalized) return { handled: true, keep: true }
    const cleanupFailed = finalized.cleanupStatus === 'failed'
    return {
      handled: true,
      keep: cleanupFailed,
      confirmed: true,
      submissionResult: {
        operationId: recovery.operationId,
        recoveryId: recovery.id,
        applicationId: finalized.applicationId,
        refreshFailed: finalized.refreshStatus === 'failed',
        cleanupFailed,
      },
    }
  },
}
