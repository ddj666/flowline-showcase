import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearApiCredentials, readApiCredentials, saveApiCredentials } from './api-session'
import { renewSession } from './session-refresh'
import { logoutSession } from './session'
import { getSessionEpoch, getSessionNotice, setSessionNotice } from './session-state'
import { requestLogout, requestRefresh } from './session-transport'

vi.mock('./session-transport', () => ({ requestRefresh: vi.fn(), requestLogout: vi.fn() }))

beforeEach(() => {
  vi.stubGlobal('navigator', { locks: { request: (_name: string, action: () => unknown) => action() } })
  saveApiCredentials({
    sessionId: '00000000-0000-4000-8000-000000000001',
    environmentGeneration: '00000000-0000-4000-8000-000000000002',
    userId: 'test-user',
    accessToken: 'test-access',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearApiCredentials()
  setSessionNotice(getSessionEpoch(), undefined)
})

it.each([
  [429, 'UNRECOGNIZED_SERVER_CODE', '恢复请求过多，请稍后重试。', 'RATE_LIMITED'],
  [503, 'AUTH_TEMPORARILY_UNAVAILABLE', '暂时无法恢复登录，请稍后重试。', 'AUTH_TEMPORARILY_UNAVAILABLE'],
])('刷新返回 HTTP %s 时保留提示和安全的错误原因', async (status, serverCode, message, causeCode) => {
  vi.mocked(requestRefresh).mockRejectedValueOnce({
    isAxiosError: true,
    response: { status, data: { code: serverCode, details: 'private-fixture' } },
    config: { headers: { Authorization: 'Bearer test-access' } },
  })

  const epoch = getSessionEpoch()
  const pending = renewSession(epoch)
  await expect(pending).rejects.toThrow(message)
  await expect(pending.catch((error: unknown) => (error instanceof Error ? error.cause : undefined))).resolves.toEqual({
    status,
    code: causeCode,
  })
  expect(getSessionNotice()).toEqual({ epoch, kind: 'temporary', message })
})

it.each([
  [401, 'UNAUTHENTICATED', '登录已失效，请重新登录。'],
  [503, 'REFRESH_OUTCOME_UNKNOWN', '登录恢复结果未确认，请重新登录。'],
])('刷新 HTTP %s 时清理会话并提示重新登录', async (status, code, message) => {
  vi.mocked(requestRefresh).mockRejectedValueOnce({ isAxiosError: true, response: { status, data: { code } } })
  await expect(renewSession(getSessionEpoch())).rejects.toThrow(message)
  expect(getSessionNotice()).toMatchObject({ kind: 'sign-in', message })
})

it('退出结果未知时用旧 JWT 再确认一次，仍失败时保留提示', async () => {
  const failure = { isAxiosError: true, response: { status: 503, data: { code: 'LOGOUT_OUTCOME_UNKNOWN' } } }
  vi.mocked(requestLogout).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
  await logoutSession()
  expect(vi.mocked(requestLogout).mock.calls).toEqual([
    ['00000000-0000-4000-8000-000000000001', 'test-access'],
    ['00000000-0000-4000-8000-000000000001', 'test-access'],
  ])
  expect(getSessionNotice()).toMatchObject({ kind: 'sign-in', message: '本页已退出，服务端撤销未确认。' })
})

it('同一轮会话的并发续期只写入一份新凭证', async () => {
  const previous = readApiCredentials()
  if (!previous) throw new Error('缺少测试会话')
  const credentials = { ...previous, accessToken: 'renewed' }
  vi.mocked(requestRefresh)
    .mockClear()
    .mockResolvedValueOnce({
      credentials,
      profile: {
        id: credentials.userId,
        contextId: credentials.sessionId,
        environmentGeneration: credentials.environmentGeneration,
        name: '测试账号',
        department: '采购部',
        qualifications: ['applicant'],
      },
    })
  const epoch = getSessionEpoch()
  const results = await Promise.all(Array.from({ length: 20 }, () => renewSession(epoch)))
  expect(requestRefresh).toHaveBeenCalledTimes(1)
  expect(results.every((result) => result === credentials)).toBe(true)
  expect(readApiCredentials()).toEqual(credentials)
})

it('卸载中断续期时为接手页面保留会话与限时标记', async () => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', { cookie: '' })
  const previous = readApiCredentials()
  vi.mocked(requestRefresh).mockImplementationOnce(async () => {
    window.dispatchEvent(new Event('pagehide'))
    throw new Error('aborted')
  })
  await expect(renewSession(getSessionEpoch())).rejects.toThrow('aborted')
  expect(readApiCredentials()).toBe(previous)
  expect(document.cookie).toContain('flowline_rotating_' + previous?.sessionId + '=1; Path=/; Max-Age=10')
})
