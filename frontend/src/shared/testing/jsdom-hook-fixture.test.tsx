import { notifyManager } from '@tanstack/react-query'
import { useEffect } from 'react'
import { expect, it } from 'vitest'
import { codeFixture } from './jsdom-hook-fixture'

it('卸载时已排队的查询通知在移除本次 window 前执行', async () => {
  const previous = globalThis.window
  const fixture = codeFixture()
  let notified = false
  function Listener() {
    useEffect(() => {
      return () => {
        notifyManager.schedule(() => {
          notified = globalThis.window === fixture.win
        })
      }
    }, [])
    return null
  }
  try {
    await fixture.render(<Listener />)
  } finally {
    await fixture.cleanup()
  }
  expect(notified).toBe(true)
  expect(globalThis.window).toBe(previous)
})
