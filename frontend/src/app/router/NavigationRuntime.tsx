import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { Button } from 'antd'
import { Outlet, useBlocker, useLocation, useNavigate, useNavigationType } from 'react-router'
import { readRevisionStore } from '@/shared/http/read-revision'
import {
  confirmDiscard,
  hasUnsavedChanges,
  registerRouterNavigate,
  shouldResetScroll,
  unsavedChangesStore,
} from '@/shared/navigation/navigation'
import { routeAssetErrorEvent } from '@/shared/navigation/route-assets'
import { usePageMetadata } from './page-config'

/**
 * 把业务导航方法接入 React Router，并集中管理离开页面的保护。
 * 路由跳转使用统一的脏状态确认；关闭或刷新浏览器使用 beforeunload。
 * 处理完一次拦截后释放标记，避免连续导航重复处理同一个确认弹窗。
 */
export function NavigationRuntime() {
  const routerNavigate = useNavigate()
  const location = useLocation()
  const [saveNoticeKey, setSaveNoticeKey] = useState<string>()
  const revisionMismatch = useStore(readRevisionStore, (state) => state.mismatch)
  const unsaved = useStore(unsavedChangesStore, (state) => state.dirty)
  const navigationType = useNavigationType()
  const tabTitle = usePageMetadata()?.tabTitle
  const previousPathname = useRef(location.pathname)
  const blocker = useBlocker(({ historyAction }) => historyAction !== 'REPLACE' && hasUnsavedChanges())
  const handlingBlock = useRef(false)

  useEffect(() => registerRouterNavigate((path, replace) => routerNavigate(path, { replace })), [routerNavigate])

  useEffect(() => {
    setSaveNoticeKey(undefined)
    const onAssetError = () => {
      if (hasUnsavedChanges()) setSaveNoticeKey(location.key)
    }
    window.addEventListener(routeAssetErrorEvent, onAssetError)
    return () => window.removeEventListener(routeAssetErrorEvent, onAssetError)
  }, [location.key])

  useEffect(() => {
    document.title = tabTitle ? `${tabTitle} · Flowline` : 'Flowline · 审批协作平台'
  }, [tabTitle])

  useLayoutEffect(() => {
    if (shouldResetScroll(previousPathname.current, location.pathname, navigationType)) window.scrollTo(0, 0)
    previousPathname.current = location.pathname
  }, [location.key, location.pathname, navigationType])

  const focusPathname = useRef(location.pathname)
  useEffect(() => {
    const changed = focusPathname.current !== location.pathname
    focusPathname.current = location.pathname
    if (!changed || navigationType !== 'PUSH' || location.state?.taskListReturn) return
    let focusedMain: HTMLElement | null = null
    const focusPage = () => {
      if (focusedMain && document.activeElement !== focusedMain) return true
      const main = document.getElementById('page-content')
      if (!main) return false
      const heading = main.querySelector('h1')
      if (heading) {
        heading.tabIndex = -1
        heading.focus()
        return true
      }
      if (!focusedMain) {
        focusedMain = main
        main.focus({ preventScroll: true })
      }
      return false
    }
    if (focusPage()) return
    const observer = new MutationObserver(() => {
      if (focusPage()) observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [location.key, location.pathname, location.state, navigationType])

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  useEffect(() => {
    if (blocker.state !== 'blocked' || handlingBlock.current) return
    handlingBlock.current = true
    const activeBlocker = blocker
    void confirmDiscard()
      .then((discard) => {
        if (discard) activeBlocker.proceed()
        else activeBlocker.reset()
      })
      .finally(() => {
        handlingBlock.current = false
      })
  }, [blocker])

  return (
    <>
      {(revisionMismatch || saveNoticeKey === location.key) && (
        <div className="route-asset-notice">
          <span role="status">
            {revisionMismatch ? '页面和服务版本不一致。' : '页面已更新。'}
            {unsaved
              ? '请先保存当前输入，再重新加载。'
              : revisionMismatch
                ? '配套版本启用后，请重新加载。'
                : '可以重新加载。'}
          </span>{' '}
          <Button
            size="small"
            disabled={unsaved}
            onClick={() => {
              if (!hasUnsavedChanges()) window.location.reload()
            }}
          >
            重新加载
          </Button>
        </div>
      )}
      <Outlet />
    </>
  )
}
