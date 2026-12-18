import { createRequire } from 'node:module'
import { setTimeout as nextTimer } from 'node:timers/promises'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { vi } from 'vitest'

const nodeRequire = createRequire(import.meta.url)

/**
 * 在 Node 测试环境里加载 jsdom，提供可关闭的 window 与 document。
 * 每个用例结束后都要调用 cleanup，避免全局对象影响同一文件中的后续用例。
 */
export function codeFixture() {
  const { JSDOM } = nodeRequire('jsdom')
  const dom = new JSDOM('<div id="fixture"></div>', { url: 'https://localhost/' })
  const win = dom.window
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('AbortController', win.AbortController)
  vi.stubGlobal('AbortSignal', win.AbortSignal)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  })
  const root = createRoot(win.document.getElementById('fixture'))
  return {
    win,
    client,
    async render(node: ReactNode) {
      await act(async () => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>))
    },
    async cleanup() {
      await act(async () => root.unmount())
      client.clear()
      // Query 已排队的通知使用零延时定时器，清空缓存不会撤销它们。
      await nextTimer(0)
      win.close()
      vi.unstubAllGlobals()
    },
  }
}

/** 等待渲染与查询收敛，断言失败会按固定间隔重试。 */
export async function observe(assertion: () => void) {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2))
      })
      assertion()
    },
    { timeout: 1800, interval: 10 },
  )
}
