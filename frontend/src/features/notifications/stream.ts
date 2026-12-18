import { isUuid } from '@/shared/http/fields'
import { readApiCredentials } from '@/shared/session/api-session'
import { renewSession, requireSignIn } from '@/shared/session/session-refresh'
import { getSessionEpoch } from '@/shared/session/session-state'

export type NotificationStreamEvent = 'ready' | 'push'

const readyTimeout = 5000
const maxFrameLength = 8192

/** Decode complete SSE events even when a network chunk ends in the middle of a line. */
async function readStream(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  receive: (event: string, data: string) => void,
) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  let remaining = '',
    event = '',
    data = ''
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) return
      remaining += result.value
      let end: RegExpExecArray | null
      while ((end = /\r\n|\r(?!$)|\n/.exec(remaining))) {
        if (end.index > maxFrameLength) throw new Error('通知事件超过长度限制。')
        const line = remaining.slice(0, end.index)
        remaining = remaining.slice(end.index + end[0].length)
        if (line === '') {
          if (data !== '') receive(event, data.slice(0, -1))
          event = ''
          data = ''
          continue
        }
        const separator = line.indexOf(':')
        const field = separator < 0 ? line : line.slice(0, separator)
        const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '')
        if (field === 'event') event = value
        if (field === 'data') data += `${value}\n`
        if (data.length > maxFrameLength) throw new Error('通知事件超过长度限制。')
      }
      if (remaining.length > maxFrameLength) throw new Error('通知事件超过长度限制。')
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function connect(
  signal: AbortSignal,
  epoch: number,
  receive: (reason: NotificationStreamEvent) => void,
): Promise<'disabled' | 'retry'> {
  const credentials = readApiCredentials()
  if (!credentials) return 'retry'
  const handshake = new AbortController()
  const timer = window.setTimeout(() => handshake.abort(), readyTimeout)
  try {
    const response = await fetch('/api/notifications/stream', {
      headers: {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Environment-Generation': credentials.environmentGeneration,
      },
      cache: 'no-store',
      signal: AbortSignal.any([signal, handshake.signal]),
    })
    if (response.status === 404) {
      await response.body?.cancel()
      return 'disabled'
    }
    if (response.status === 401 || response.status === 409) {
      const result = (await response.json()) as { code?: string }
      if (getSessionEpoch() !== epoch || signal.aborted) return 'disabled'
      if (readApiCredentials() !== credentials) return 'retry'
      if (result.code === 'ACCESS_TOKEN_EXPIRED') {
        await renewSession(epoch)
        return 'retry'
      }
      if (response.status === 401 || result.code === 'ENVIRONMENT_RESET') {
        requireSignIn(epoch, '登录状态或数据环境已变化，请重新登录。')
        return 'disabled'
      }
    }
    if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
      if (response.body && !response.bodyUsed) await response.body.cancel()
      return 'retry'
    }
    let ready = false
    await readStream(response.body, (event, data) => {
      if (signal.aborted || getSessionEpoch() !== epoch) return
      if (event === 'ready' && !ready && data === '{}') {
        ready = true
        window.clearTimeout(timer)
        receive('ready')
      } else if (ready && event === 'notification') {
        const payload = JSON.parse(data) as { notificationId?: string } | null
        if (isUuid(payload?.notificationId)) receive('push')
      }
    })
  } finally {
    window.clearTimeout(timer)
    handshake.abort()
  }
  return 'retry'
}

export async function watchNotifications(signal: AbortSignal, receive: (reason: NotificationStreamEvent) => void) {
  const epoch = getSessionEpoch()
  let wait = 250
  while (!signal.aborted && getSessionEpoch() === epoch) {
    try {
      const state = await connect(signal, epoch, (reason) => {
        if (reason === 'ready') wait = 250
        receive(reason)
      })
      if (state === 'disabled') return
    } catch {
      /* 定时补查继续运行，连接在退避后重试。 */
    }
    if (signal.aborted || getSessionEpoch() !== epoch) return
    await new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = window.setTimeout(finish, wait)
      signal.addEventListener('abort', finish, { once: true })
    })
    wait = Math.min(wait * 2, 5000)
  }
}
