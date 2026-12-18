export function isSessionIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

const sessionQualifications = ['applicant', 'flow-admin', 'approver'] as const

export type SessionQualification = (typeof sessionQualifications)[number]

export function isSessionQualification(value: unknown): value is SessionQualification {
  return sessionQualifications.some((qualification) => qualification === value)
}

export function parseSessionProfile(data: unknown) {
  const record = data as {
    sessionId?: unknown
    environmentGeneration?: unknown
    user?: { id?: unknown; name?: unknown; department?: unknown; active?: unknown; qualifications?: unknown }
  } | null
  const user = record?.user
  if (
    !isSessionIdentifier(record?.sessionId) ||
    !isSessionIdentifier(record?.environmentGeneration) ||
    typeof user?.id !== 'string' ||
    !user.id ||
    typeof user.name !== 'string' ||
    !user.name ||
    typeof user.department !== 'string' ||
    user.active !== true ||
    !Array.isArray(user.qualifications) ||
    !user.qualifications.every(isSessionQualification)
  ) {
    throw new Error('审批服务返回的会话资料无效。')
  }
  return {
    id: user.id,
    name: user.name,
    department: user.department,
    qualifications: user.qualifications,
    contextId: record.sessionId,
    environmentGeneration: record.environmentGeneration,
  }
}

export function parseTokenResponse(data: unknown) {
  const profile = parseSessionProfile(data)
  const { accessToken, accessExpiresAt, sessionExpiresAt } = data as Record<string, unknown>
  const accessUntil = typeof accessExpiresAt === 'string' ? Date.parse(accessExpiresAt) : NaN
  const sessionUntil = typeof sessionExpiresAt === 'string' ? Date.parse(sessionExpiresAt) : NaN
  if (
    typeof accessToken !== 'string' ||
    !accessToken ||
    accessToken.length > 1024 ||
    !Number.isFinite(accessUntil) ||
    !Number.isFinite(sessionUntil) ||
    accessUntil > sessionUntil
  ) {
    throw new Error('审批服务返回的登录凭证无效。')
  }
  const credentials = {
    accessToken,
    sessionId: profile.contextId,
    userId: profile.id,
    environmentGeneration: profile.environmentGeneration,
  }
  return { profile, credentials }
}
