import { origin } from '../platform/runtime'
import axios from 'axios'
import * as SecureStore from 'expo-secure-store'
import { create } from 'zustand'
import { QueryClient } from '@tanstack/react-query'
import { createSessionManager, type Identity } from './sessionManager'

export const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: 0 } },
})
export const useIdentity = create<Identity>(() => ({ expired: false }))

const key = 'flowline.android.session.v1'
const api = axios.create({
  baseURL: origin + '/api/mobile/session',
  timeout: 12000,
  withCredentials: false,
})
const business = axios.create({
  baseURL: origin + '/api',
  timeout: 12000,
  withCredentials: false,
})

const manager = createSessionManager({
  storage: {
    get: () => SecureStore.getItemAsync(key),
    set: (value) => SecureStore.setItemAsync(key, value),
    remove: () => SecureStore.deleteItemAsync(key),
  },
  async post(path, body, accessToken) {
    const res = await api.post(path, body, {
      headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : undefined,
      validateStatus: (status) =>
        (status >= 200 && status < 300) || (status === 429 && path.endsWith('/refresh')),
    })
    return { status: res.status, data: res.data, retryAfter: res.headers['retry-after'] }
  },
  now: Date.now,
  schedule(callback, delay) {
    const timer = setTimeout(callback, delay)
    return () => clearTimeout(timer)
  },
  publish: (patch) => useIdentity.setState(patch),
  clear: () => queries.clear(),
  reload: () => {
    void queries.invalidateQueries()
  },
})

export const { login, logout, restoreSession, retry: retrySession, foreground: sessionForeground } = manager

export function readBusiness(
  contextId: string,
  path: string,
  signal: AbortSignal,
  decision?:
    | 'markRead'
    | ReturnType<typeof import('@flowline/core/decision').finalizeRequest>
    | { operationId: string; result: 'approved' | 'rejected'; opinion: string | null },
) {
  if (decision === 'markRead' && !/^\/notifications\/[a-f0-9-]+\/read$/i.test(path))
    throw new Error('消息地址不符')
  return manager.read(
    contextId,
    async ({ credentials }) => {
      const response = await business.request({
        url: path,
        method: decision ? 'POST' : 'GET',
        data: decision === 'markRead' ? undefined : decision,
        signal,
        validateStatus: () => true,
        headers: {
          Authorization: 'Bearer ' + credentials.accessToken,
          'X-Environment-Generation': credentials.environmentGeneration,
        },
      })
      if (decision === 'markRead') {
        if (response.status === 200) throw new Error('已读响应异常')
        return {
          status: response.status === 204 ? 200 : response.status,
          data: response.data,
          revision: response.headers['x-flowline-read-revision'],
        }
      }
      const error = response.data
      if (
        decision &&
        'operationId' in decision &&
        error?.operationId === decision.operationId &&
        error.operationStatus === 'not_registered' &&
        ((response.status === 422 && error.code === 'INVALID_INPUT') ||
          (response.status === 404 && error.code === 'NOT_FOUND'))
      ) {
        return { status: 200, data: error, revision: response.headers['x-flowline-read-revision'] }
      }
      return {
        status: response.status,
        data: response.data,
        revision: response.headers['x-flowline-read-revision'],
      }
    },
    signal,
  )
}
