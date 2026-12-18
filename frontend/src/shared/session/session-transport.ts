import axios from 'axios'
import { parseTokenResponse } from '@flowline/core'

export { parseSessionProfile } from '@flowline/core'

const authHttp = axios.create({ baseURL: '/api', timeout: 10_000, withCredentials: true })

export async function requestLogin(account: string, password: string) {
  const { data } = await authHttp.post<unknown>('/session/login', { account, password })
  return parseTokenResponse(data)
}

export async function requestRefresh(sessionId: string) {
  const { data } = await authHttp.post<unknown>(`/session/${encodeURIComponent(sessionId)}/refresh`, undefined, {
    adapter: 'fetch',
    fetchOptions: { keepalive: true },
  })
  return parseTokenResponse(data)
}

export async function requestLogout(sessionId: string, accessToken?: string): Promise<void> {
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
  const response = await authHttp.post(`/session/${encodeURIComponent(sessionId)}/logout`, undefined, { headers })
  if (response.status !== 204) throw new Error('服务端撤销未确认。')
}
