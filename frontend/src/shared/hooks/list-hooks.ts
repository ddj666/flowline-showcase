import type { InputRef } from 'antd'
import { useState, useRef, useId, useEffect, useLayoutEffect } from 'react'
import { replaceLocation } from '../navigation/navigation'
import { validateListKeyword, correctedPageSearch, pageWithinResults } from '../utils/list-query'
import type { SessionProfile } from '../session/session'

/** 按账号、环境和列表地址保存位置，等数据渲染后再恢复。 */

function scrollKey(session: SessionProfile, address: string, scope: string) {
  return `flowline.${scope}-scroll.v1:${JSON.stringify([session.environmentGeneration, session.id, address])}`
}

export function useListScroll(
  session: SessionProfile | undefined,
  address: string,
  ready: boolean,
  scope: string,
  restoreAddress = address,
) {
  const key = session ? scrollKey(session, address, scope) : undefined
  const restoreKey = session ? scrollKey(session, restoreAddress, scope) : undefined
  useLayoutEffect(() => {
    if (!restoreKey || !ready) return
    let saved: string | null
    try {
      saved = sessionStorage.getItem(restoreKey)
    } catch {
      return
    }
    if (saved === null) return
    const position = Number(saved)
    if (!Number.isFinite(position) || position < 0) return
    // 等父级路由的滚动复位及本次列表布局结束，避免详情返回时互相覆盖。
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: position, behavior: 'instant' })
      try {
        sessionStorage.removeItem(restoreKey)
      } catch {
        /* 临时存储不可用不影响页面读取。 */
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [restoreKey, ready])

  return () => {
    if (!key) return
    try {
      sessionStorage.setItem(key, String(window.scrollY))
    } catch {
      /* 位置保存不可用时仍允许正常导航。 */
    }
  }
}

/** 读取成功且稳定后修正页码。业务筛选和其他地址参数由原页面保留。 */
export function useListPageSync({
  ready,
  page,
  pageSize,
  currentPage,
  total,
  onCorrect,
  onCorrectAddress,
}: {
  ready: boolean
  page: number
  pageSize: number
  currentPage?: number
  total?: number
  onCorrectAddress?: (search: string) => void
  onCorrect?: (page: number) => void
}) {
  const effectivePage = currentPage ?? (total === undefined ? page : pageWithinResults(page, total, pageSize))
  useEffect(() => {
    if (!ready) return
    if (onCorrect) {
      if (effectivePage === page) return
      const frame = requestAnimationFrame(() => onCorrect(effectivePage))
      return () => cancelAnimationFrame(frame)
    }
    const corrected = correctedPageSearch(window.location.search, effectivePage, pageSize)
    if (corrected === null) return
    if (onCorrectAddress) {
      const frame = requestAnimationFrame(() => onCorrectAddress(corrected))
      return () => cancelAnimationFrame(frame)
    }
    replaceLocation(`${window.location.pathname}?${corrected}`)
  }, [ready, page, pageSize, effectivePage, onCorrect, onCorrectAddress])
}

export function useListKeywordValidation<T extends InputRef | HTMLInputElement = InputRef>(keyword: string) {
  const ref = useRef<T>(null)
  const errorId = useId()
  const [reported, setReported] = useState(false)
  const error = reported ? validateListKeyword(keyword) : undefined
  if (reported && !error) setReported(false)
  function validate() {
    if (!validateListKeyword(keyword)) return true
    setReported(true)
    ref.current?.focus()
    return false
  }
  return {
    validate,
    error,
    errorId,
    inputProps: { ref, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? errorId : undefined },
  }
}
