import { sessionQueryKey } from '../query/keys'
/** 页面共享身份查询；身份读取和轮次处理由会话业务模块负责。 */
import { hashKey, useQuery, useQueryClient, type QueryFunctionContext, type QueryKey } from '@tanstack/react-query'
import { useEffect, useEffectEvent } from 'react'
import { clearForbiddenQueryCache, fetchSessionAtEpoch } from './session'
import { readSessionId } from './api-session'
import { assertSessionEpoch, isAuthenticationTransitionPending, useSessionEpoch } from './session-state'

const sessionStaleTime = 30_000

export function useSessionQuery(enabled = true) {
  const epoch = useSessionEpoch()
  return useQuery({
    queryKey: sessionQueryKey(epoch),
    queryFn: () => fetchSessionAtEpoch(epoch),
    enabled: enabled && Boolean(readSessionId()) && !isAuthenticationTransitionPending(),
    retry: false,
    staleTime: sessionStaleTime,
    refetchOnWindowFocus: 'always',
  })
}

export function guardSessionQuery<T>(epoch: number, queryFn: (context: QueryFunctionContext) => Promise<T>) {
  return (context: QueryFunctionContext) => {
    assertSessionEpoch(epoch)
    return queryFn(context)
  }
}

// Clear denied results using TanStack's stable identity for the query key.
export function useClearForbiddenQuery(denied: boolean, key: QueryKey, exact = true, trigger?: unknown) {
  const client = useQueryClient()
  const keyHash = hashKey(key)
  const clear = useEffectEvent(() => {
    void clearForbiddenQueryCache(client, key, exact)
  })
  useEffect(() => {
    if (denied) clear()
  }, [client, denied, keyHash, exact, trigger])
}
