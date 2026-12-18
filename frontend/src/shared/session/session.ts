/** 会话读取、登录、退出统一使用当前页面的会话轮次。 */
import axios from 'axios'
import { http } from '../http/client'
import { queryClient } from '../query/client'
import { sessionQueryKey } from '../query/keys'
import { errorResponse } from '../utils/errors'
import {
  clearApiCredentials,
  readApiCredentials,
  readSessionId,
  sameSessionIdentity,
  saveApiCredentials,
} from './api-session'
import { requireSignIn, restoreSession, withSessionLock } from './session-refresh'
import {
  acceptSessionProfile,
  assertSessionEpoch,
  beginSessionTransition,
  finishAuthenticationTransition,
  getSessionEpoch,
  isStaleSessionError,
  registerSessionQueryClient,
  setSessionNotice,
  type ConfirmedSession,
} from './session-state'
import { parseSessionProfile, requestLogin, requestLogout } from './session-transport'
import type { QueryClient, QueryKey } from '@tanstack/react-query'

export type SessionProfile = ConfirmedSession

export async function fetchSessionAtEpoch(epoch: number): Promise<SessionProfile> {
  assertSessionEpoch(epoch)
  if (!readApiCredentials()) return restoreSession(epoch)

  const { data } = await http.get('/session')
  assertSessionEpoch(epoch)
  const profile = parseSessionProfile(data)
  const credentials = readApiCredentials()
  if (
    !credentials ||
    !sameSessionIdentity(credentials, {
      userId: profile.id,
      sessionId: profile.contextId,
      environmentGeneration: profile.environmentGeneration,
    })
  )
    throw requireSignIn(epoch, '登录身份或数据环境已变化，请重新登录。')
  return acceptSessionProfile(profile, epoch)
}

/** 身份或资格发生变化后允许按新轮次确认一次，写操作仍核对自己的原轮次。 */
export async function fetchSession(): Promise<SessionProfile> {
  const epoch = getSessionEpoch()
  try {
    return await fetchSessionAtEpoch(epoch)
  } catch (error) {
    if (!isStaleSessionError(error) || getSessionEpoch() === epoch) throw error
    return fetchSessionAtEpoch(getSessionEpoch())
  }
}

registerSessionQueryClient(queryClient)

export async function loginSession(account: string, password: string) {
  const epoch = beginSessionTransition({ authentication: true })
  clearApiCredentials()
  try {
    const { credentials, profile } = await requestLogin(account, password)
    assertSessionEpoch(epoch)
    saveApiCredentials(credentials)
    acceptSessionProfile(profile, epoch)
    queryClient.setQueryData(sessionQueryKey(epoch), profile)
    return { user: profile, epoch }
  } finally {
    if (getSessionEpoch() === epoch) finishAuthenticationTransition(epoch)
  }
}

export async function logoutSession() {
  const sessionId = readSessionId()
  if (!sessionId) return
  const previous = readApiCredentials()
  const epoch = beginSessionTransition({ authentication: true })
  clearApiCredentials()
  try {
    await withSessionLock(sessionId, async () => {
      assertSessionEpoch(epoch)
      try {
        await requestLogout(sessionId, previous?.accessToken)
      } catch (error) {
        assertSessionEpoch(epoch)
        const response = axios.isAxiosError(error) ? error.response : undefined
        if (response && errorResponse(error).code !== 'LOGOUT_OUTCOME_UNKNOWN') throw error
        // 同一会话可用原 JWT 再确认一次退出；没有凭证时不推断服务端已经撤销。
        await requestLogout(sessionId, previous?.accessToken)
      }
    })
  } catch {
    if (epoch === getSessionEpoch()) {
      setSessionNotice(epoch, { kind: 'sign-in', message: '本页已退出，服务端撤销未确认。' })
    }
  } finally {
    if (epoch === getSessionEpoch()) finishAuthenticationTransition(epoch)
  }
}

/** 集中识别无权读取的响应并清理对应缓存，避免页面继续展示之前缓存的敏感数据。 */

export function isForbiddenQueryError(error: unknown) {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false
  const response = (error as { response?: { status?: number; data?: { code?: string } } }).response
  return response?.status === 403 || response?.data?.code === 'FORBIDDEN'
}

/**
 * 取消并清空无权读取的查询缓存，再重读会话。
 * 清空是同步生效的，避免旧敏感数据在重新读取前继续渲染。
 */
export function clearForbiddenQueryCache(client: QueryClient, queryKey: QueryKey, exact = true) {
  for (const query of client.getQueryCache().findAll({ queryKey, exact })) {
    void query.cancel({ silent: true })
    query.setState({
      data: undefined,
      dataUpdatedAt: 0,
      isInvalidated: true,
      status: query.state.error ? 'error' : 'pending',
      fetchStatus: 'idle',
    })
  }
  const epoch = getSessionEpoch()
  return client
    .fetchQuery({
      queryKey: sessionQueryKey(epoch),
      queryFn: () => fetchSessionAtEpoch(epoch),
      staleTime: 0,
      retry: false,
    })
    .then(() => undefined)
    .catch(() => undefined)
}
