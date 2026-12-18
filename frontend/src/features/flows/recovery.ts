import type { RecoveryHandlerMap } from '@/shared/recovery/types'

/** 流程业务解释已确认的创建结果；成功只保留记录并提示回新建页核对。 */
export const flowRecoveryHandlers: RecoveryHandlerMap = {
  'flow.create': async (_client, _recovery, result) => {
    if (result.status !== 'succeeded') return { handled: false }
    return {
      handled: true,
      keep: true,
      message: '创建流程的原结果已返回，请打开对应新建页核对，不会自动发布或再次创建。',
    }
  },
}

export function recoveryFlowId(snapshot: unknown): string | undefined {
  const id = (snapshot as { canonicalCommand?: { targetId?: unknown } } | undefined)?.canonicalCommand?.targetId
  return typeof id === 'string' ? id : undefined
}
