import { afterEach, expect, it, vi } from 'vitest'
import type { PublicErrorCode } from '@flowline/core/contract'
import { clearApiCredentials, saveApiCredentials } from '@/shared/session/api-session'
import { renewSession, requireSignIn } from '@/shared/session/session-refresh'
import { getSessionEpoch } from '@/shared/session/session-state'
import { watchNotifications } from './stream'

vi.mock('@/shared/session/session-refresh', () => ({ renewSession: vi.fn(), requireSignIn: vi.fn() }))

const CALLER_HANDLED_CODES = {
  expired: 'ACCESS_TOKEN_EXPIRED',
  environment: 'ENVIRONMENT_RESET',
} as const satisfies Record<string, PublicErrorCode>

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  clearApiCredentials()
})

it.each([
  [CALLER_HANDLED_CODES.expired, 401],
  [CALLER_HANDLED_CODES.environment, 409],
] as const)('通知流处理 %s', async (code, status) => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  saveApiCredentials({
    sessionId: '00000000-0000-4000-8000-000000000001',
    environmentGeneration: '00000000-0000-4000-8000-000000000002',
    userId: 'test-user',
    accessToken: 'access-1',
  })
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code }, { status }))
    .mockResolvedValueOnce(
      new Response('event: ready\ndata: {}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    )
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const receive = vi.fn(() => controller.abort())
  await watchNotifications(controller.signal, receive)

  if (code === CALLER_HANDLED_CODES.expired) {
    expect(renewSession).toHaveBeenCalledExactlyOnceWith(getSessionEpoch())
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(receive).toHaveBeenCalledWith('ready')
  } else {
    expect(requireSignIn).toHaveBeenCalledExactlyOnceWith(getSessionEpoch(), '登录状态或数据环境已变化，请重新登录。')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(receive).not.toHaveBeenCalled()
  }
})
