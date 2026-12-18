import { expect, it } from 'vitest'
import type { PublicErrorCode } from '@flowline/core/contract'
import { errorMessage, type SharedMessageCode } from './errors'

type MessageChoice = 'server' | 'shared' | 'scenario'

/** 通用提示的覆盖检查。页面和会话入口继续决定各自的提示和动作。 */
const messageChoices = {
  ACCESS_TOKEN_EXPIRED: 'scenario',
  APPROVAL_BASIS_CHANGED: 'shared',
  AUTH_TEMPORARILY_UNAVAILABLE: 'scenario',
  CONTRACT_VERSION_UNSUPPORTED: 'shared',
  ENVIRONMENT_RESET: 'shared',
  FLOW_ASSIGNEE_UNAVAILABLE: 'server',
  FLOW_EXECUTION_UNAVAILABLE: 'shared',
  FORBIDDEN: 'shared',
  INTERNAL_ERROR: 'shared',
  INVALID_INPUT: 'shared',
  INVALID_STATE: 'shared',
  LOGIN_BUSY: 'scenario',
  LOGIN_RATE_LIMITED: 'scenario',
  LOGOUT_OUTCOME_UNKNOWN: 'scenario',
  NOT_FOUND: 'shared',
  NOTIFICATION_STREAM_UNAVAILABLE: 'scenario',
  OPERATION_CONFLICT: 'shared',
  OPERATION_PENDING: 'shared',
  ORIGIN_NOT_ALLOWED: 'scenario',
  PREVIEW_CONTEXT_CHANGED: 'server',
  PREVIEW_CONTEXT_NOT_FOUND: 'server',
  PREVIEW_CONTEXT_UNAVAILABLE: 'server',
  REFRESH_OUTCOME_UNKNOWN: 'scenario',
  REFRESH_RATE_LIMITED: 'scenario',
  REVISION_CONFLICT: 'shared',
  STORAGE_UNAVAILABLE: 'shared',
  TASK_NOT_ACTIVE: 'shared',
  UNAUTHENTICATED: 'shared',
} satisfies Record<PublicErrorCode, MessageChoice> & Record<SharedMessageCode, 'shared'>

const fallback = '此次请求失败，请稍后再试。'
const response = (code: PublicErrorCode, message: string) => ({ response: { data: { code, message } } })

it('通用提示使用独立的环境变化文案，服务端中文优先', () => {
  expect(errorMessage(response('ENVIRONMENT_RESET', 'Environment changed'), fallback)).toBe(
    '数据环境已变化，请重新登录并读取最新内容。',
  )
  expect(errorMessage(response('ENVIRONMENT_RESET', '请重新打开本页。'), fallback)).toBe('请重新打开本页。')
})

it.each(['ACCESS_TOKEN_EXPIRED', 'LOGOUT_OUTCOME_UNKNOWN'] as const)('通用入口对 %s 的英文提示使用场景兜底', (code) => {
  expect(messageChoices[code]).toBe('scenario')
  expect(errorMessage(response(code, 'Try again'), fallback)).toBe(fallback)
})
