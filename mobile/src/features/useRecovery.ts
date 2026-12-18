import { origin } from '../platform/runtime'
import { eligibility, notices } from './workspaceState'
import { useEffect, useReducer, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { addNetworkStateListener } from 'expo-network'
import { supportsDecision, finalizeRequest, unresolved, receipt, type Pending } from '@flowline/core/decision'
import { removePending } from '../platform/approvalJournal'
import { queries, readBusiness, useIdentity } from './session'
import { createRecovery } from './recovery'

async function reachable(signal: AbortSignal) {
  const request = new AbortController()
  const abort = () => request.abort()
  signal.addEventListener('abort', abort)
  const timeout = setTimeout(abort, 5000)
  try {
    const res = await fetch(origin + '/api/health', {
      signal: request.signal,
      credentials: 'omit',
    })
    return res.ok && (await res.json()).status === 'alive'
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

export function useRecovery(contextId: string, owner: string, records?: Pending[]) {
  const workers = useRef(new Map<string, ReturnType<typeof createRecovery>>()).current
  const [results, dispatch] = useReducer(notices, [])
  const dismiss = (taskId: string) => dispatch({ type: 'dismiss', taskId })
  const clearResults = () => dispatch({ type: 'clear' })
  const [eligible, setEligible] = useState<Record<string, boolean>>({})
  const [sending, setSending] = useState<string>()
  useEffect(() => {
    const state = AppState.addEventListener('change', (next) => {
      workers.forEach((worker) => worker.foreground(next === 'active'))
    })
    const unsubscribe = useIdentity.subscribe((next, prev) => {
      if (prev.cooldown && !next.cooldown && next.profile?.contextId === contextId)
        workers.forEach((worker) => void worker.wake())
    })
    let connected: boolean | undefined
    const network = addNetworkStateListener((next) => {
      if (next.isConnected && connected === false) workers.forEach((worker) => void worker.wake())
      connected = next.isConnected
    })
    return () => {
      unsubscribe()
      state.remove()
      network.remove()
      workers.forEach((worker) => worker.stop())
      workers.clear()
    }
  }, [workers])

  useEffect(() => {
    if (!records) return
    for (const [id, worker] of workers) {
      if (!records.some((p) => p.operationId === id)) {
        worker.stop()
        workers.delete(id)
        setEligible((old) => eligibility(old, id, false))
      }
    }
    for (const p of records) {
      if (!supportsDecision(p) || workers.has(p.operationId) || sending === p.operationId) continue
      const current = () => useIdentity.getState().profile?.contextId === contextId
      const worker = createRecovery(
        async (signal) => {
          const response = await readBusiness(
            contextId,
            '/operations/' + encodeURIComponent(p.operationId),
            signal,
          )
          if (signal.aborted || !current()) throw new Error('查询已取消')
          setEligible((old) => eligibility(old, p.operationId, unresolved(response, p)))
          return receipt(response, p, true)
        },
        async (result) => {
          if (!current()) return
          setEligible((old) => eligibility(old, p.operationId, false))
          await removePending(owner, p)
          if (!current()) return
          dispatch({ type: 'show', notice: { taskId: p.taskId, text: p.number + ' · ' + result } })
          await Promise.all([
            queries.invalidateQueries({ queryKey: ['journal', owner, contextId] }),
            queries.invalidateQueries({ queryKey: [contextId] }),
          ])
        },
        AppState.currentState === 'active',
        reachable,
      )
      workers.set(p.operationId, worker)
      void worker.wake()
    }
  }, [contextId, owner, records, sending, workers])
  async function finalize(p: Pending) {
    const id = p.operationId
    if (!supportsDecision(p) || !eligible[id]) return false
    return workers.get(id)?.finalize(async (signal) => {
      setEligible((old) => eligibility(old, id, false))
      const response = await readBusiness(
        contextId,
        '/operations/' + encodeURIComponent(id) + '/finalize',
        signal,
        finalizeRequest(p),
      )
      return receipt(response, p, true)
    })
  }
  function begin(p: Pending) {
    setSending(p.operationId)
    dismiss(p.taskId)
  }
  return { results, dismiss, clearResults, eligible, finalize, begin, setSending, check: (id: string) => workers.get(id)?.wake() }
}
