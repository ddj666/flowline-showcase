import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  clearApiCredentials,
  readApiCredentials,
  saveApiCredentials,
  type ApiCredentials,
} from '../session/api-session'
import { renewSession, requireSignIn } from '../session/session-refresh'
import { beginSessionTransition, getSessionEpoch, isStaleSessionError } from '../session/session-state'
import { readRevisionStore } from './read-revision'

vi.mock('../session/session-refresh', () => ({
  renewSession: vi.fn(),
  requireSignIn: vi.fn((_epoch: number, message: string) => new Error(message)),
}))

const original: ApiCredentials = {
  sessionId: '00000000-0000-4000-8000-000000000001',
  environmentGeneration: '00000000-0000-4000-8000-000000000002',
  userId: 'test-user',
  accessToken: 'access-1',
}

type Reply = { status: number; data?: unknown; headers?: Record<string, string> }
let replies: Array<Reply | ((config: InternalAxiosRequestConfig) => Promise<Reply>)> = []
let sent: InternalAxiosRequestConfig[] = []

const fakeAdapter: AxiosAdapter = async (config) => {
  sent.push(config)
  const next = replies.shift()
  if (!next) throw new Error('测试未准备响应')
  const reply = typeof next === 'function' ? await next(config) : next
  const response = {
    data: reply.data ?? {},
    status: reply.status,
    statusText: String(reply.status),
    headers: new AxiosHeaders({ 'x-flowline-read-revision': '2', ...reply.headers }),
    config,
    request: {},
  }
  if (reply.status >= 400) {
    throw new axios.AxiosError('请求失败', String(reply.status), config, {}, response)
  }
  return response
}

let http: (typeof import('./client'))['http']

beforeAll(async () => {
  // client.ts 在模块加载时 axios.create，实例会继承此处的默认适配器。
  axios.defaults.adapter = fakeAdapter
  ;({ http } = await import('./client'))
})

beforeEach(() => {
  replies = []
  sent = []
  saveApiCredentials(original)
  vi.mocked(renewSession).mockReset()
  vi.mocked(requireSignIn).mockClear()
})

afterEach(() => clearApiCredentials())

const header = (config: InternalAxiosRequestConfig, name: string) => AxiosHeaders.from(config.headers).get(name)
const expired = { status: 401, data: { code: 'ACCESS_TOKEN_EXPIRED' } }

it('注入 Bearer 与环境代次，并记录读修订号', async () => {
  replies = [{ status: 200, data: { ok: true }, headers: { 'x-flowline-read-revision': '3' } }]
  const response = await http.get('/profile')
  expect(response.data).toEqual({ ok: true })
  expect(header(sent[0], 'Authorization')).toBe('Bearer access-1')
  expect(header(sent[0], 'X-Environment-Generation')).toBe(original.environmentGeneration)
  expect(readRevisionStore.getState().mismatch).toBe(true)
})

it('没有凭证时不发请求', async () => {
  clearApiCredentials()
  await expect(http.get('/profile')).rejects.toThrow('请先恢复登录。')
  expect(sent).toHaveLength(0)
})

it('调用方指定的环境代次与当前凭证不符时拒绝发送', async () => {
  await expect(
    http.post('/tasks/1/decision', {}, { headers: { 'X-Environment-Generation': 'other-generation' } }),
  ).rejects.toThrow('操作准备时的数据环境已变化')
  expect(sent).toHaveLength(0)
})

it('access 过期时续期一次，用新令牌重发同一请求体', async () => {
  vi.mocked(renewSession).mockImplementation(async () => {
    const refreshed = { ...original, accessToken: 'access-2' }
    saveApiCredentials(refreshed)
    return refreshed
  })
  replies = [expired, { status: 200, data: { saved: true } }]

  const response = await http.post('/applications/draft', { title: '打印纸', amountCents: 1230 })

  expect(response.data).toEqual({ saved: true })
  expect(renewSession).toHaveBeenCalledTimes(1)
  expect(sent).toHaveLength(2)
  expect(header(sent[1], 'Authorization')).toBe('Bearer access-2')
  expect(JSON.parse(sent[1].data as string)).toEqual({ title: '打印纸', amountCents: 1230 })
})

it('重发后再次过期时不再重发', async () => {
  vi.mocked(renewSession).mockImplementation(async () => {
    const refreshed = { ...original, accessToken: 'access-2' }
    saveApiCredentials(refreshed)
    return refreshed
  })
  replies = [expired, expired]
  await expect(http.get('/profile')).rejects.toMatchObject({ response: { status: 401 } })
  expect(sent).toHaveLength(2)
  expect(renewSession).toHaveBeenCalledTimes(1)
  expect(requireSignIn).toHaveBeenCalledTimes(1)
  expect(requireSignIn).toHaveBeenCalledWith(getSessionEpoch(), '登录已失效，请重新登录。')
})

it('另一请求已完成续期时直接复用新凭证，不再续期', async () => {
  replies = [
    async () => {
      saveApiCredentials({ ...original, accessToken: 'access-2' })
      return expired
    },
    { status: 200 },
  ]
  await http.get('/profile')
  expect(renewSession).not.toHaveBeenCalled()
  expect(header(sent[1], 'Authorization')).toBe('Bearer access-2')
})

it('请求进行中切换会话轮次时丢弃迟到响应', async () => {
  replies = [
    async () => {
      beginSessionTransition()
      return { status: 200, data: { stale: true } }
    },
  ]
  const failure = await http.get('/profile').catch((error: unknown) => error)
  expect(isStaleSessionError(failure)).toBe(true)
})

it('发起后、发送前切换会话轮次时不发送请求', async () => {
  replies = [{ status: 200 }]
  const pending = http.post('/applications/draft', { title: '旧账号的草稿' })
  beginSessionTransition()
  saveApiCredentials({ ...original, userId: 'next-user', accessToken: 'access-next' })
  const failure = await pending.catch((error: unknown) => error)
  expect(isStaleSessionError(failure)).toBe(true)
  expect(sent).toHaveLength(0)
})

it('切换账号发生在请求拦截器完成后也不发送请求', async () => {
  replies = [{ status: 200 }]
  const pending = http.post('/applications/draft', { title: '旧账号的草稿' })
  await Promise.resolve()
  beginSessionTransition()
  saveApiCredentials({ ...original, userId: 'next-user', accessToken: 'access-next' })
  const failure = await pending.catch((error: unknown) => error)
  expect(isStaleSessionError(failure)).toBe(true)
  expect(sent).toHaveLength(0)
})

it('其它 401 要求重新登录且不续期', async () => {
  replies = [{ status: 401, data: { code: 'SESSION_REVOKED' } }]
  await expect(http.get('/profile')).rejects.toMatchObject({ response: { status: 401 } })
  expect(renewSession).not.toHaveBeenCalled()
  expect(requireSignIn).toHaveBeenCalledWith(getSessionEpoch(), '登录已失效，请重新登录。')
})

it('数据环境重置时要求重新登录', async () => {
  replies = [{ status: 409, data: { code: 'ENVIRONMENT_RESET' } }]
  await expect(http.get('/profile')).rejects.toMatchObject({ response: { status: 409 } })
  expect(requireSignIn).toHaveBeenCalledWith(getSessionEpoch(), '数据环境已变化，请重新登录并读取最新内容。')
})

it('业务错误原样抛出，不触发登录处理', async () => {
  replies = [{ status: 422, data: { code: 'VALIDATION_FAILED' } }]
  await expect(http.post('/applications/draft', {})).rejects.toMatchObject({ response: { status: 422 } })
  expect(requireSignIn).not.toHaveBeenCalled()
  expect(sent).toHaveLength(1)
})

it('续期前请求已取消时不续期也不重发', async () => {
  const controller = new AbortController()
  replies = [
    async () => {
      controller.abort()
      return expired
    },
  ]
  const failure = await http.get('/profile', { signal: controller.signal }).catch((error: unknown) => error)
  expect(axios.isCancel(failure)).toBe(true)
  expect(renewSession).not.toHaveBeenCalled()
  expect(sent).toHaveLength(1)
})

it('续期后账号已变化时不重发', async () => {
  vi.mocked(renewSession).mockResolvedValue({ ...original, userId: 'another-user', accessToken: 'access-2' })
  replies = [expired]
  await expect(http.get('/profile')).rejects.toMatchObject({ response: { status: 401 } })
  expect(sent).toHaveLength(1)
  expect(readApiCredentials()?.accessToken).toBe('access-1')
})
