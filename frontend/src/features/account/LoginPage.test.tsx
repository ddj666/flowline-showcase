// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import type { PublicErrorCode } from '@flowline/core/contract'
import { loginSession } from '@/shared/session/session'
import LoginPage from './LoginPage'

vi.mock('@/shared/session/session', () => ({ loginSession: vi.fn() }))

const PAGE_HANDLED_CODES = [
  ['LOGIN_RATE_LIMITED', 429, '登录尝试过多，请稍等片刻再试。'],
  ['AUTH_TEMPORARILY_UNAVAILABLE', 503, '登录暂时不可用，请稍后重试。'],
  ['LOGIN_BUSY', 429, '当前登录请求较多，请稍后重试。'],
  ['ORIGIN_NOT_ALLOWED', 403, '请通过已配置的 HTTPS 地址登录。'],
  ['UNAUTHENTICATED', 401, '账号或密码错误，请重新输入。'],
  ['ENVIRONMENT_RESET', 409, '数据环境已变化，请重新登录。'],
  ['STORAGE_UNAVAILABLE', 503, '审批服务暂不可用，请稍后重试。'],
] as const satisfies ReadonlyArray<readonly [PublicErrorCode, number, string]>

afterEach(() => vi.unstubAllGlobals())

it.each(PAGE_HANDLED_CODES)('登录页收到 %s 时显示专用提示', async (code, status, message) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.mocked(loginSession).mockClear()
  vi.mocked(loginSession).mockRejectedValueOnce({ response: { status, data: { code, message: 'Server error' } } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>,
      ),
    )
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      for (const [id, value] of [
        ['account', 'employee'],
        ['password', 'sample-password'],
      ]) {
        const input = container.querySelector(`#${id}`)
        setValue?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(loginSession).toHaveBeenCalledExactlyOnceWith('employee', 'sample-password')
    expect(container.textContent).toContain(message)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
