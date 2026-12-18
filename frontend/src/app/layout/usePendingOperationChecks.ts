import type { QueryClient, UseQueryResult } from '@tanstack/react-query'
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { restrictRecovery } from '@/shared/recovery/records'
import type { AllowedRecovery, ListedRecovery, RecoveryResultHandler } from '@/shared/recovery/types'
import { checkOperation, clearRecoveryRecord, listRecoveries, recoveryQueryKey } from '@/shared/recovery/write-client'
import { clearForbiddenQueryCache, isForbiddenQueryError } from '@/shared/session/session'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import type { useSessionQuery } from '@/shared/session/queries'
import { invalidateRecoveredWrite } from '@/shared/query/invalidation'

type PendingEntry = { recovery: ListedRecovery; access: 'allowed' | 'restricted'; confirmed?: boolean }
type RecoverySelection = Pick<ListedRecovery, 'id' | 'operationId'>

function matchesRecovery(recovery: ListedRecovery, selection: RecoverySelection | undefined) {
  return Boolean(selection && recovery.id === selection.id && recovery.operationId === selection.operationId)
}

function isAllowedRecovery(recovery: ListedRecovery): recovery is AllowedRecovery {
  return recovery.access === 'allowed'
}

type PendingChecks = {
  client: QueryClient
  query: UseQueryResult<Awaited<ReturnType<typeof listRecoveries>>>
  refetchSession: ReturnType<typeof useSessionQuery>['refetch']
  recoverResult: RecoveryResultHandler
  setMessage: Dispatch<SetStateAction<string>>
  rememberRecoveryResults: (result: Awaited<ReturnType<RecoveryResultHandler>>) => void
}

export function usePendingOperationChecks({
  client,
  query,
  refetchSession,
  recoverResult,
  rememberRecoveryResults,
  setMessage,
}: PendingChecks) {
  const [checkRequest, requestCheck] = useState(0)
  const inFlightChecks = useRef(new Map<string, ReturnType<typeof checkOperation>>())
  const [validatedEntries, setValidatedEntries] = useState<{
    updatedAt: number
    checkRequest: number
    entries: PendingEntry[]
  }>()
  const [selection, setSelection] = useState<RecoverySelection & { updatedAt: number }>()
  const renderEpoch = getSessionEpoch()
  const accessDenied = isForbiddenQueryError(query.error)
  // 只有与当前查询同一批次（dataUpdatedAt 相同）校验后的条目才可展示，防止旧校验结果串到新数据。
  const unconfirmed =
    !accessDenied && validatedEntries?.updatedAt === query.dataUpdatedAt ? validatedEntries.entries : []
  const allowedEntry = ({ recovery, access }: PendingEntry, selected: RecoverySelection | undefined) =>
    access === 'allowed' && isAllowedRecovery(recovery) && matchesRecovery(recovery, selected)
  const findAllowedRecord = (selected: RecoverySelection | undefined) =>
    query.data?.find(
      (recovery): recovery is AllowedRecovery => isAllowedRecovery(recovery) && matchesRecovery(recovery, selected),
    )
  const selectedRecovery =
    !query.isFetching &&
    !query.isError &&
    validatedEntries?.checkRequest === checkRequest &&
    selection?.updatedAt === query.dataUpdatedAt &&
    unconfirmed.some((entry) => allowedEntry(entry, selection))
      ? findAllowedRecord(selection)
      : undefined

  useEffect(() => {
    if (!isForbiddenQueryError(query.error)) return
    clearForbiddenQueryCache(client, recoveryQueryKey())
    const epoch = getSessionEpoch()
    void refetchSession()
      .then(() => assertSessionEpoch(epoch))
      .catch(() => undefined)
  }, [client, query.error, refetchSession])

  useEffect(() => {
    let live = true
    const epoch = getSessionEpoch()
    const sourceUpdatedAt = query.dataUpdatedAt
    const checks = inFlightChecks.current
    const isCurrent = () => live && epoch === getSessionEpoch()
    const readOperation = (recovery: AllowedRecovery) => {
      const key = JSON.stringify([epoch, recovery.operationId, recovery.contractVersion])
      const existing = checks.get(key)
      if (existing) return existing
      const pending = checkOperation(recovery.operationId, recovery.contractVersion)
      checks.set(key, pending)
      const release = () => checks.delete(key)
      void pending.then(release, release)
      return pending
    }
    void (async () => {
      const waiting: PendingEntry[] = []
      for (const recovery of query.data ?? []) {
        if (!isCurrent()) return
        if (recovery.access === 'restricted') {
          // 无权查看输入的记录不查询原操作，只保留元数据等待权限恢复。
          waiting.push({ recovery, access: 'restricted' })
          continue
        }
        try {
          const result = await readOperation(recovery)
          if (!isCurrent()) return
          if (result.status === 'succeeded' || result.status === 'rejected' || result.status === 'finalized') {
            const handled = await recoverResult(client, recovery, result, epoch)
            // 清理已确认记录可能主动刷新列表，已开始的收尾仍需交付本会话的结果。
            assertSessionEpoch(epoch)
            if (handled.handled) {
              if (handled.keep) waiting.push({ recovery, access: 'allowed', confirmed: handled.confirmed })
              rememberRecoveryResults(handled)
              if (handled.message) setMessage(handled.message)
            } else {
              if ((await clearRecoveryRecord(recovery.id, client, result.status !== 'succeeded')) === 'failed')
                throw new Error('业务结果已确认，恢复记录清理失败，请重试清理。')
              assertSessionEpoch(epoch)
              await invalidateRecoveredWrite(client, recovery.action)
            }
            assertSessionEpoch(epoch)
          } else waiting.push({ recovery, access: 'allowed' })
        } catch (error) {
          if (isStaleSessionError(error) || !isCurrent()) return
          if (isPendingOperationAccessError(error)) {
            // 401/403 表示当前身份无权核对，降级为 restricted 并刷新身份，不清理恢复记录。
            if (!(await reconfirmPendingOperationSession(epoch, refetchSession)) || !isCurrent()) return
            waiting.push({ recovery: restrictRecovery(recovery), access: 'restricted' })
            if (live) {
              setValidatedEntries({ updatedAt: sourceUpdatedAt, checkRequest, entries: [...waiting] })
              setSelection((selected) => (matchesRecovery(recovery, selected) ? undefined : selected))
            }
          } else waiting.push({ recovery, access: 'allowed' })
        }
      }
      if (live) {
        if (epoch !== getSessionEpoch()) return
        setValidatedEntries({ updatedAt: sourceUpdatedAt, checkRequest, entries: waiting })
        if (checkRequest)
          setMessage((current) => (current === '正在查询原操作结果。' ? '已重新查询原操作结果。' : current))
        setSelection((selected) => {
          if (!selected) return undefined
          const entry = waiting.find(({ recovery }) => matchesRecovery(recovery, selected))
          return entry?.access === 'allowed' && isAllowedRecovery(entry.recovery)
            ? { ...selected, updatedAt: sourceUpdatedAt }
            : undefined
        })
      }
    })()
    return () => {
      live = false
    }
  }, [
    query.data,
    query.dataUpdatedAt,
    client,
    refetchSession,
    recoverResult,
    checkRequest,
    rememberRecoveryResults,
    setMessage,
  ])

  const visibleRecords = accessDenied ? [] : (query.data ?? [])
  const checkingRecords =
    visibleRecords.length > 0 &&
    (validatedEntries?.updatedAt !== query.dataUpdatedAt || validatedEntries?.checkRequest !== checkRequest)
  const openSnapshot = (recovery: ListedRecovery) => {
    if (
      renderEpoch !== getSessionEpoch() ||
      query.isFetching ||
      query.isError ||
      checkingRecords ||
      !isAllowedRecovery(recovery) ||
      !unconfirmed.some((entry) => allowedEntry(entry, recovery) && !entry.confirmed) ||
      !findAllowedRecord(recovery)
    )
      return
    setSelection({ id: recovery.id, operationId: recovery.operationId, updatedAt: query.dataUpdatedAt })
  }

  return {
    visibleRecords,
    accessDenied,
    unconfirmed,
    selectedRecovery,
    snapshotOperationId: selection?.operationId,
    openSnapshot,
    closeSnapshot: () => setSelection(undefined),
    checkingRecords,
    requestCheck,
  }
}

export function isPendingOperationAccessError(error: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status
  return status === 401 || status === 403
}

export async function reconfirmPendingOperationSession(epoch: number, refetchSession: () => Promise<unknown>) {
  try {
    await refetchSession()
    assertSessionEpoch(epoch)
    return true
  } catch {
    return epoch === getSessionEpoch()
  }
}
