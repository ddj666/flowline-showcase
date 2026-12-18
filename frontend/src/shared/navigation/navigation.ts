/** 统一页面跳转、未保存提示和滚动策略，导航生命周期由路由运行组件注册。 */
import type { Modal } from 'antd'
import type { MouseEvent } from 'react'
import { useLayoutEffect } from 'react'
import { createStore } from 'zustand/vanilla'

type Navigate = (path: string, replace?: boolean) => void

let showConfirm: typeof Modal.confirm | undefined
let navigate: Navigate | undefined
let confirmation: Promise<boolean> | undefined
let cancelConfirmation: (() => void) | undefined
type UnsavedChangesState = { editors: number; dirty: boolean }

/** 未保存编辑器计数；任一编辑器脏即为 true，供导航拦截与确认框共用。 */
export const unsavedChangesStore = createStore<UnsavedChangesState>(() => ({ editors: 0, dirty: false }))

export function registerConfirmDialog(confirm: typeof Modal.confirm) {
  showConfirm = confirm
  return () => {
    if (showConfirm !== confirm) return
    showConfirm = undefined
    cancelConfirmation?.()
  }
}

type ConfirmDialogOptions = Parameters<typeof Modal.confirm>[0]

/** 业务确认框使用受保护布局注册的实例，沿用当前主题。 */
export function confirmDialog(options: ConfirmDialogOptions) {
  return showConfirm?.(options)
}

export function registerRouterNavigate(handler: Navigate) {
  navigate = handler
  return () => {
    if (navigate === handler) navigate = undefined
  }
}

export function confirmDiscard(): Promise<boolean> {
  // 多次导航共用一个待确认弹窗，避免同时弹出多个丢弃提示。
  if (confirmation) return confirmation
  const confirm = showConfirm
  if (!confirm) return Promise.resolve(false)
  confirmation = new Promise<boolean>((resolve) => {
    const dialog = confirm({
      title: '丢弃未保存的输入？',
      content: '当前输入只保存在页面中。丢弃后无法恢复。',
      okText: '丢弃并继续',
      cancelText: '继续编辑',
      focusable: { autoFocusButton: 'cancel' },
      okButtonProps: { danger: true },
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    })
    cancelConfirmation = () => {
      dialog.destroy()
      resolve(false)
    }
  }).finally(() => {
    confirmation = undefined
    cancelConfirmation = undefined
  })
  return confirmation
}

export function hasUnsavedChanges() {
  return unsavedChangesStore.getState().dirty
}

export function isDiscardConfirmationOpen() {
  return Boolean(confirmation)
}

export function isSameTabLinkClick(event: MouseEvent<HTMLAnchorElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    (!event.currentTarget.target || event.currentTarget.target === '_self')
  )
}

export function goTo(path: string) {
  if (!navigate) return
  navigate(path, false)
}

export function replaceLocation(path: string) {
  navigate?.(path, true)
}

export function useUnsavedChanges(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return
    const mark = (delta: number) =>
      unsavedChangesStore.setState((state) => {
        const editors = Math.max(0, state.editors + delta)
        return { editors, dirty: editors > 0 }
      })
    mark(1)
    return () => mark(-1)
  }, [dirty])
}

type NavigationType = 'POP' | 'PUSH' | 'REPLACE'

export function shouldResetScroll(previousPathname: string, nextPathname: string, navigationType: NavigationType) {
  return navigationType === 'PUSH' && previousPathname !== nextPathname
}
