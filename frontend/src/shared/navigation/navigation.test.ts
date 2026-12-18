import { expect, it, vi } from 'vitest'
import { confirmDiscard, goTo, registerConfirmDialog, registerRouterNavigate, replaceLocation } from './navigation'
import { applicationPath, resolveApplicationReturnContext, resolveLoginDestination } from './paths'

it('登录后跳回站内来源并保留地址参数，无效来源回工作台', () => {
  const navigate = vi.fn()
  const unregister = registerRouterNavigate(navigate)
  const from = '/tasks?tab=done&page=2'

  try {
    goTo(resolveLoginDestination(from))
    expect(navigate).toHaveBeenCalledWith(from, false)
    expect(resolveLoginDestination('//example.org/tasks')).toBe('/dashboard')
    expect(resolveLoginDestination(undefined)).toBe('/dashboard')

    replaceLocation('/tasks?tab=done&page=1')
    expect(navigate).toHaveBeenLastCalledWith('/tasks?tab=done&page=1', true)
  } finally {
    unregister()
  }
})

it('从申请详情返回原列表时保留筛选和页码', () => {
  const from = '/statistics/applications?keyword=%E7%BA%B8&page=3'
  const detail = applicationPath('example-application', { from })
  const source = new URL(detail, 'https://local.example').searchParams.get('from')

  expect(resolveApplicationReturnContext(source)).toEqual({ path: from, label: '组织申请' })
})

it('多个未保存的离页请求共用确认框，取消留在原页，确认才允许离开', async () => {
  const confirm = vi.fn<Parameters<typeof registerConfirmDialog>[0]>().mockReturnValue({
    destroy: vi.fn(),
    update: vi.fn(),
  })
  const unregister = registerConfirmDialog(confirm)

  try {
    const pending = confirmDiscard()
    expect(confirmDiscard()).toBe(pending)
    expect(confirm).toHaveBeenCalledTimes(1)
    const first = confirm.mock.calls[0][0]
    expect(first.focusable?.autoFocusButton).toBe('cancel')
    first.onCancel?.()
    await expect(pending).resolves.toBe(false)

    const next = confirmDiscard()
    expect(confirm).toHaveBeenCalledTimes(2)
    confirm.mock.calls[1][0].onOk?.()
    await expect(next).resolves.toBe(true)
  } finally {
    unregister()
  }
})

it('注销确认框会关闭当前弹窗并拒绝待确认与未注册的离页请求', async () => {
  const destroy = vi.fn()
  const confirm = vi.fn<Parameters<typeof registerConfirmDialog>[0]>().mockReturnValue({
    destroy,
    update: vi.fn(),
  })
  const unregister = registerConfirmDialog(confirm)

  const pending = confirmDiscard()
  unregister()

  expect(destroy).toHaveBeenCalledTimes(1)
  await expect(pending).resolves.toBe(false)
  await expect(confirmDiscard()).resolves.toBe(false)
})

it('重新挂载后使用新确认框，上一轮的注销不会移除新注册', async () => {
  const previous = vi.fn<Parameters<typeof registerConfirmDialog>[0]>()
  const current = vi.fn<Parameters<typeof registerConfirmDialog>[0]>().mockReturnValue({
    destroy: vi.fn(),
    update: vi.fn(),
  })
  const unregisterPrevious = registerConfirmDialog(previous)
  unregisterPrevious()
  const unregisterCurrent = registerConfirmDialog(current)

  try {
    unregisterPrevious()
    const pending = confirmDiscard()
    expect(previous).not.toHaveBeenCalled()
    expect(current).toHaveBeenCalledTimes(1)
    current.mock.calls[0][0].onOk?.()
    await expect(pending).resolves.toBe(true)
  } finally {
    unregisterCurrent()
  }
})
