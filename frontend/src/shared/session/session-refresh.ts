import axios from 'axios'
import { errorResponse } from '../utils/errors'
import {
  clearApiCredentials,
  readApiCredentials,
  readSessionId,
  sameSessionIdentity,
  saveApiCredentials,
  type ApiCredentials,
} from './api-session'
import { requestRefresh } from './session-transport'
import {
  acceptSessionProfile,
  assertSessionEpoch,
  beginSessionTransition,
  currentSessionProfile,
  getSessionNotice,
  setSessionNotice,
} from './session-state'

let inFlight: { epoch: number; sessionId: string; promise: Promise<ApiCredentials> } | undefined

function sessionLocks(): LockManager | undefined {
  return typeof navigator !== 'undefined' ? navigator.locks : undefined
}

// 页面卸载会释放 Web Lock，但已发出的轮换可能尚未收到 Set-Cookie。
// 此短时标记不含凭证，仅让同一会话的下一个持锁者等待响应。
function rotationMarker(sessionId: string) {
  return 'flowline_rotating_' + sessionId
}

async function waitForRotation(sessionId: string) {
  if (typeof document === 'undefined') return
  const marker = rotationMarker(sessionId) + '=1'
  const deadline = performance.now() + 10000
  while (document.cookie.split('; ').includes(marker) && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** 复制页使用同一会话锁。没有锁时只允许退出，刷新入口会要求重新登录。 */
export function withSessionLock<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
  const locks = sessionLocks()
  if (!locks) return action()
  return locks.request(`flowline.session.${sessionId}`, async () => {
    await waitForRotation(sessionId)
    return action()
  })
}

export function requireSignIn(epoch: number, message: string): Error {
  assertSessionEpoch(epoch)
  clearApiCredentials()
  const next = beginSessionTransition()
  setSessionNotice(next, { kind: 'sign-in', message })
  return new Error(message)
}

/** 只有用户主动重试会话检查，才解除已确认的临时故障。 */
export function allowSessionRetry() {
  const notice = getSessionNotice()
  if (notice?.kind === 'temporary') setSessionNotice(notice.epoch, undefined)
}

export function renewSession(epoch: number): Promise<ApiCredentials> {
  assertSessionEpoch(epoch)
  const sessionId = readSessionId()
  if (!sessionId) return Promise.reject(new Error('请重新登录。'))
  if (inFlight?.epoch === epoch && inFlight.sessionId === sessionId) return inFlight.promise
  const notice = getSessionNotice()
  if (notice?.kind === 'temporary') return Promise.reject(new Error(notice.message))
  if (!sessionLocks()) {
    return Promise.reject(requireSignIn(epoch, '当前浏览器无法安全恢复登录，请重新登录。'))
  }

  const previous = readApiCredentials()
  const promise = withSessionLock(sessionId, async () => {
    assertSessionEpoch(epoch)
    if (readSessionId() !== sessionId) throw requireSignIn(epoch, '会话已变化，请重新登录。')

    let refreshed: Awaited<ReturnType<typeof requestRefresh>>
    let leaving = false
    const onPageHide = () => {
      leaving = true
    }
    if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)
    try {
      const marker = rotationMarker(sessionId)
      if (typeof document !== 'undefined') document.cookie = marker + '=1; Path=/; Max-Age=10; Secure; SameSite=Strict'
      try {
        refreshed = await requestRefresh(sessionId)
      } catch (error) {
        // 导航取消 fetch 的微任务可能早于 pagehide。让卸载先完成，旧页面不能清除接手页面的会话。
        if (typeof window !== 'undefined' && (!axios.isAxiosError(error) || !error.response))
          await new Promise((resolve) => setTimeout(resolve, 0))
        throw error
      } finally {
        if (!leaving && typeof document !== 'undefined')
          document.cookie = marker + '=; Path=/; Max-Age=0; Secure; SameSite=Strict'
      }
    } catch (error) {
      if (leaving) throw error
      assertSessionEpoch(epoch)
      const status = axios.isAxiosError(error) ? error.response?.status : undefined
      const code = errorResponse(error).code
      if (status === 401) throw requireSignIn(epoch, '登录已失效，请重新登录。')
      if (code === 'AUTH_TEMPORARILY_UNAVAILABLE' || status === 429) {
        const message = status === 429 ? '恢复请求过多，请稍后重试。' : '暂时无法恢复登录，请稍后重试。'
        const failure = new Error(message, {
          cause: { status, code: code === 'AUTH_TEMPORARILY_UNAVAILABLE' ? code : 'RATE_LIMITED' },
        })
        setSessionNotice(epoch, { kind: 'temporary', message })
        throw failure
      }
      throw requireSignIn(epoch, '登录恢复结果未确认，请重新登录。')
    } finally {
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
    }

    assertSessionEpoch(epoch)
    const { credentials, profile } = refreshed
    if (credentials.sessionId !== sessionId || (previous && !sameSessionIdentity(previous, credentials))) {
      throw requireSignIn(epoch, '登录身份或数据环境已变化，请重新登录。')
    }
    saveApiCredentials(credentials)
    setSessionNotice(epoch, undefined)
    // 资格更新会切换轮次，因旧权限发起的请求不能继续重发。
    acceptSessionProfile(profile, epoch)
    return credentials
  }).finally(() => {
    if (inFlight?.promise === promise) inFlight = undefined
  })
  inFlight = { epoch, sessionId, promise }
  return promise
}

export async function restoreSession(epoch: number) {
  await renewSession(epoch)
  assertSessionEpoch(epoch)
  const profile = currentSessionProfile()
  if (!profile) throw new Error('未能确认当前账号。')
  return profile
}
