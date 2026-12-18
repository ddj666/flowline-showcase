import { useEffect, useRef, useState } from 'react'
import { getSessionEpoch } from '../session/session-state'

/** 手动刷新只反馈本次读取的实际结果，不触发业务写入。 */
export function useQueryRefresh(
  refetch: () => Promise<{ isSuccess: boolean }>,
  messages?: { success: string; failure: string },
) {
  const active = useRef(false)
  const mounted = useRef(true)
  const [refreshFeedback, setRefreshFeedback] = useState<{ ok: boolean; message: string }>()
  const [refreshed, setRefreshed] = useState(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const refresh = async () => {
    if (active.current) return
    active.current = true
    const epoch = getSessionEpoch()
    setRefreshed(false)
    setRefreshFeedback(undefined)
    try {
      const result = await refetch()
      if (mounted.current && epoch === getSessionEpoch()) {
        setRefreshed(result.isSuccess)
        if (messages)
          setRefreshFeedback({ ok: result.isSuccess, message: result.isSuccess ? messages.success : messages.failure })
      }
    } catch {
      if (messages && mounted.current && epoch === getSessionEpoch())
        setRefreshFeedback({ ok: false, message: messages.failure })
    } finally {
      active.current = false
    }
  }
  return { refreshed, refresh, refreshFeedback }
}
