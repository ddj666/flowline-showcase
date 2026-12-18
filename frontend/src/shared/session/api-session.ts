import { isSessionIdentifier } from '@flowline/core'

export { isSessionIdentifier }

/** Access JWT 只留在本页内存，刷新页面只从会话 ID 恢复。 */
const sessionKey = 'flowline.session.id'

type SessionIdentity = {
  sessionId: string
  userId: string
  environmentGeneration: string
}

export type ApiCredentials = SessionIdentity & {
  accessToken: string
}

let credentials: ApiCredentials | undefined
let rememberedSessionId: string | null | undefined

export function sameSessionIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.sessionId === b.sessionId && a.userId === b.userId && a.environmentGeneration === b.environmentGeneration
}

export function readSessionId(): string | undefined {
  if (rememberedSessionId === undefined) {
    rememberedSessionId = null
    try {
      const stored = sessionStorage.getItem(sessionKey)
      if (isSessionIdentifier(stored)) rememberedSessionId = stored
    } catch {
      /* 存储不可用时仍可在本页登录。 */
    }
  }
  return rememberedSessionId ?? undefined
}

export function readApiCredentials(): ApiCredentials | undefined {
  return credentials
}

export function saveApiCredentials(value: ApiCredentials): void {
  // 只在会话 ID 改变时写入存储，令牌轮换只更新内存。
  if (readSessionId() !== value.sessionId) {
    rememberedSessionId = value.sessionId
    try {
      sessionStorage.setItem(sessionKey, value.sessionId)
    } catch {
      /* 本页仍可使用会话。 */
    }
  }
  credentials = value
}

export function clearApiCredentials(): void {
  credentials = undefined
  rememberedSessionId = null
  try {
    sessionStorage.removeItem(sessionKey)
  } catch {
    /* 内存凭证已清除。 */
  }
}
