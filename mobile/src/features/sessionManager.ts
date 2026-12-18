import { isSessionIdentifier, parseTokenResponse } from '@flowline/core'
import { createReader, RefreshLimited, type Reply } from './sessionReader.ts'

type Session = ReturnType<typeof parseTokenResponse> & { refreshToken: string }
type Saved = Omit<Session['credentials'], 'accessToken'> & {
  refreshToken: string
  retryAt?: number
  manual?: boolean
}
export type Identity = {
  profile?: Session['profile']
  expired: boolean
  logoutNotice?: string
  cooldown?: 'waiting' | 'ready' | 'refreshing'
}
type Dependencies = {
  storage: {
    get(): Promise<string | null>
    set(value: string): Promise<void>
    remove(): Promise<void>
  }
  post(
    path: string,
    body: unknown,
    accessToken?: string,
  ): Promise<{
    status: number
    data: unknown
    retryAfter?: string
  }>
  now(): number
  schedule(callback: () => void, delay: number): () => void
  publish(patch: Partial<Identity>): void
  clear(): void
  reload(): void
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

function roles(profile: Session['profile']) {
  return [...new Set(profile.qualifications)].sort().join(',')
}

export function createSessionManager(deps: Dependencies) {
  const { storage, publish } = deps
  let current: Session | undefined
  let reader: ReturnType<typeof createReader<Session>> | undefined
  let generation = 0
  let restoring: Promise<Session | undefined> | undefined
  let cleanup = Promise.resolve()
  let switching = false
  let active = true
  let cooldown: { retryAt: number; manual: boolean } | undefined
  let cancel: (() => void) | undefined
  let retrying: Promise<void> | undefined

  function stopWaiting() {
    cancel?.()
    cancel = undefined
    cooldown = undefined
  }

  function clear(expired: boolean, logoutNotice?: string) {
    generation++
    stopWaiting()
    reader = undefined
    current = undefined
    deps.clear()
    publish({ profile: undefined, expired, cooldown: undefined, logoutNotice })
  }

  function expire() {
    const draining = reader?.close()
    cleanup = Promise.resolve(draining)
      .then(() => storage.remove())
      .catch(() => undefined)
    clear(true)
  }

  function makeReader(session: Session) {
    return createReader(
      session,
      async () => {
        if (cooldown && !retrying) throw new RefreshLimited('续期受限')
        const next = await rotate()
        if (!next) throw new Error('需要重新登录')
        return next
      },
      expire,
    )
  }

  function activate(session: Session) {
    const changed = !current || roles(current.profile) !== roles(session.profile)
    if (changed) {
      // 旧读取器关闭后不能重放导致资格变更的请求，包括审批写入。
      void reader?.close()
      generation++
      deps.clear()
    }
    session.profile.contextId = session.credentials.sessionId + ':' + generation
    current = session
    stopWaiting()
    if (changed) reader = makeReader(session)
    publish({ profile: session.profile, expired: false, cooldown: undefined, logoutNotice: undefined })
    return session
  }

  async function accept(data: unknown, expected?: Saved) {
    const session = parseTokenResponse(data)
    const { sessionId, userId, environmentGeneration } = session.credentials
    const refreshToken = (data as Record<string, unknown>).refreshToken
    if (
      !validToken(refreshToken) ||
      (expected &&
        (expected.sessionId !== sessionId ||
          expected.userId !== userId ||
          expected.environmentGeneration !== environmentGeneration ||
          expected.refreshToken === refreshToken))
    )
      throw new Error('无效会话')
    await storage.set(JSON.stringify({ sessionId, userId, environmentGeneration, refreshToken }))
    return { ...session, refreshToken }
  }

  function arm() {
    cancel?.()
    cancel = undefined
    if (!cooldown || !active || switching) return
    const remaining = cooldown.retryAt - deps.now()
    if (remaining > 0) {
      const owner = generation
      cancel = deps.schedule(
        () => {
          if (owner === generation) arm()
        },
        Math.min(remaining, 2_147_483_647),
      )
    } else if (cooldown.manual) {
      publish({ cooldown: 'ready' })
    } else {
      void retry()
    }
  }

  function wait(retryAt: number, manual: boolean): never {
    cooldown = { retryAt, manual }
    publish({ cooldown: 'waiting' })
    arm()
    throw new RefreshLimited('续期请求频繁，请稍后重试')
  }

  async function rotate() {
    const owner = generation
    const raw = await storage.get()
    if (!raw) return
    if (raw === 'rotating') throw new Error('轮换中断')
    const saved: Saved = JSON.parse(raw)
    if (
      !isSessionIdentifier(saved.sessionId) ||
      !isSessionIdentifier(saved.environmentGeneration) ||
      typeof saved.userId !== 'string' ||
      !validToken(saved.refreshToken) ||
      (current &&
        (saved.sessionId !== current.credentials.sessionId ||
          saved.userId !== current.credentials.userId ||
          saved.environmentGeneration !== current.credentials.environmentGeneration ||
          saved.refreshToken !== current.refreshToken))
    )
      throw new Error('凭证不一致')
    if (saved.retryAt && (saved.retryAt > deps.now() || (saved.manual && !retrying))) {
      return wait(saved.retryAt, !!saved.manual)
    }
    if (owner !== generation) throw new Error('会话已切换')
    await storage.set('rotating')
    const response = await deps.post('/' + saved.sessionId + '/refresh', { refreshToken: saved.refreshToken })
    if (owner !== generation) throw new Error('会话已切换')
    if (
      response.status === 429 &&
      (response.data as { code?: string } | null)?.code === 'REFRESH_RATE_LIMITED'
    ) {
      const seconds = Number(response.retryAfter)
      if (!Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(seconds * 1000 + deps.now()))
        throw new Error('无效冷却时间')
      // 只有明确未轮换且本轮仍拥有持久化标记时，才能还原旧凭证。
      if ((await storage.get()) !== 'rotating' || owner !== generation) throw new Error('轮换标记不匹配')
      const retryAt = deps.now() + seconds * 1000
      const manual = saved.retryAt !== undefined
      await storage.set(JSON.stringify({ ...saved, retryAt, manual }))
      return wait(retryAt, manual)
    }
    if (response.status !== 200) throw new Error('续期失败')
    const session = await accept(response.data, saved)
    if (owner !== generation) throw new Error('会话已切换')
    if (switching) {
      // 退出等待轮换落盘，但不在离开时重建页面。冷启动被登录接管时不发布旧身份。
      if (current) current = session
      else await storage.remove()
      return session
    }
    return activate(session)
  }

  function restoreSession() {
    if (current || switching || cooldown) return Promise.resolve(current)
    return restore()
  }

  function restore() {
    return (restoring ??= rotate()
      .catch((error) => {
        if (error instanceof RefreshLimited) return undefined
        expire()
        throw error
      })
      .finally(() => {
        restoring = undefined
      }))
  }

  async function retry() {
    if (retrying) return retrying
    if (!active || switching || !cooldown || deps.now() < cooldown.retryAt) return
    publish({ cooldown: 'refreshing' })
    const previous = reader
    // 先登记共享 Promise，再进入读取器，避免重试被当成冷却期的新请求。
    retrying = Promise.resolve()
      .then(async () => {
        if (switching || !active || !cooldown) return
        if (previous) await previous.refresh()
        else await restore()
      })
      .then(() => {
        if (previous && previous === reader && !switching && !cooldown) deps.reload()
      })
      .catch(() => undefined) // 读取器或冷启动已发布限流、失效状态。
      .finally(() => {
        retrying = undefined
      })
    return retrying
  }

  async function login(account: string, password: string) {
    if (current || switching) throw new Error('会话切换中')
    switching = true
    try {
      await restoring?.catch(() => undefined)
      await cleanup
      if (current) throw new Error('会话已恢复')
      generation++
      publish({ expired: false, logoutNotice: undefined })
      const result = await deps.post('/login', { account: account.trim(), password })
      if (result.status !== 200) throw new Error('登录失败')
      return activate(await accept(result.data))
    } finally {
      switching = false
      arm()
    }
  }

  async function logout() {
    if (switching || !reader) throw new Error('会话切换中')
    switching = true
    publish({ logoutNotice: undefined })
    const before = current
    const closing = reader
    await closing.close()
    const session = current
    try {
      await storage.remove()
    } catch (error) {
      switching = false
      if (session && session === before) {
        reader = makeReader(session)
        arm()
      } else if (session) {
        current = before
        reader = makeReader(session)
        activate(session)
      }
      publish({ logoutNotice: '本机凭证清除失败，请重试' })
      throw error
    }
    clear(false, '本机已退出，正在确认服务端状态')
    switching = false
    const owner = generation
    let ok = false
    try {
      if (session) {
        const result = await deps.post(
          '/' + session.credentials.sessionId + '/logout',
          { refreshToken: session.refreshToken },
          session.credentials.accessToken,
        )
        ok = result.status === 204
      }
    } catch {
      // 本地退出已完成，远端结果不确定。
    }
    if (owner === generation) publish({ logoutNotice: ok ? undefined : '本机已退出，服务端撤销尚未确认' })
    return ok
  }

  async function read(contextId: string, request: (s: Session) => Promise<Reply>, signal: AbortSignal) {
    if (!reader || switching || current?.profile.contextId !== contextId) throw new Error('会话已切换')
    if (cooldown) throw new RefreshLimited('续期受限')
    return reader.read(request, signal)
  }

  return {
    read,
    login,
    logout,
    restoreSession,
    retry,
    foreground(value: boolean) {
      active = value
      arm()
    },
  }
}
