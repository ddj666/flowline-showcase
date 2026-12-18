/** 管理会话轮次及已确认身份。身份、资格或环境变化后，旧请求与旧缓存不能进入新会话。 */
import type { SessionQualification } from '@flowline/core'
import type { QueryClient } from '@tanstack/react-query'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

/** 服务端确认的用户资格；权限判断只认这三个值。 */
export { isSessionQualification, type SessionQualification } from '@flowline/core'

/**
 * 服务端已经确认的身份，而不是登录框输入或本地保存的账号。
 * contextId 标识当前服务会话，environmentGeneration 标识数据环境。
 * 业务缓存使用用户、环境与前端轮次；contextId 改变也会触发轮次切换。
 */
export type ConfirmedSession = {
  id: string
  name: string
  department: string
  qualifications: SessionQualification[]
  contextId: string
  environmentGeneration: string
}

type SessionNotice = { kind: 'temporary' | 'sign-in'; message: string }

type SessionState = {
  epoch: number
  confirmed?: { epoch: number; profile: ConfirmedSession }
  transitioning: boolean
  authenticationTransition: boolean
  notice?: SessionNotice & { epoch: number }
  /** 每次状态变化递增，组件按它订阅重渲染。 */
  revision: number
}

/** 会话状态只在这里维护；模块函数读取当前快照，组件通过 useStore 订阅。 */
const sessionStore = createStore<SessionState>(() => ({
  epoch: 0,
  transitioning: false,
  authenticationTransition: false,
  revision: 0,
}))

/** 旧轮次请求的迟到响应被丢弃时抛出；调用方应静默忽略，而不是当作业务失败。 */
class StaleSessionResponseError extends Error {
  readonly code = 'STALE_SESSION_RESPONSE'

  constructor() {
    super('会话已变化，已忽略旧请求结果。')
    this.name = 'StaleSessionResponseError'
  }
}

/** 轮次限定在当前页面内，识别账号切换前发出的请求。 */
export function getSessionEpoch(): number {
  return sessionStore.getState().epoch
}

/** 读取会话轮次并订阅其变化；轮次切换后依赖它的组件会重新渲染。 */
export function useSessionEpoch(): number {
  useStore(sessionStore, (state) => state.revision)
  return getSessionEpoch()
}

/** 身份已确认且调用方允许时才为 true；业务查询把它当作 enabled 开关。 */
export function useSessionReady(enabled = true): boolean {
  useStore(sessionStore, (state) => state.revision)
  return enabled && hasConfirmedSession()
}

export function getSessionNotice() {
  return sessionStore.getState().notice
}

export function useSessionNotice() {
  useStore(sessionStore, (state) => state.revision)
  return getSessionNotice()
}

export function setSessionNotice(epoch: number, value: SessionNotice | undefined) {
  assertSessionEpoch(epoch)
  if (!value && !sessionStore.getState().notice) return
  sessionStore.setState((state) => ({
    notice: value && { epoch, ...value },
    revision: state.revision + 1,
  }))
}

/** 登录/退出流程进行中；此时自动会话查询应让位，避免抢先确认中间态。 */
export function isAuthenticationTransitionPending(): boolean {
  return sessionStore.getState().authenticationTransition
}

const queryClients = new Set<QueryClient>()

/** 登记全局 QueryClient；轮次切换时统一清空，防止旧身份数据残留。 */
export function registerSessionQueryClient(client: QueryClient): void {
  queryClients.add(client)
}

/**
 * 异步操作在 await 之后继续修改页面或缓存前调用此检查。
 * 请求即使已经成功，也可能属于之前的账号；轮次不符时终止后续本地更新。
 * 这里拒绝的是过期响应，不表示服务端已经撤销该业务操作。
 */
export function assertSessionEpoch(epoch: number): void {
  if (epoch !== getSessionEpoch()) throw new StaleSessionResponseError()
}

/** 判断错误是否因会话轮次变化被丢弃；这类错误不应展示为业务失败。 */
export function isStaleSessionError(error: unknown): boolean {
  return (
    error instanceof StaleSessionResponseError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'STALE_SESSION_RESPONSE')
  )
}

// 先轮换轮次并清空已确认身份与缓存，再允许重新确认会话。
/**
 * 开始身份切换，并返回新轮次供本次登录等流程持有。
 * 先清除已确认身份及注册的查询缓存，业务查询会暂停到身份重新确认。
 * authentication 标记用于防止登录、退出进行期间自动会话查询抢先介入。
 */
export function beginSessionTransition(options: { authentication?: boolean } = {}): number {
  const state = sessionStore.getState()
  const epoch = state.epoch + 1
  sessionStore.setState({
    epoch,
    confirmed: undefined,
    notice: undefined,
    transitioning: true,
    authenticationTransition: options.authentication === true,
    revision: state.revision + 1,
  })
  // 清空所有已注册缓存，旧身份的列表和详情不能带入新会话。
  queryClients.forEach((client) => client.clear())
  return epoch
}

/** 结束登录/退出流程；轮次已变化时抛错，旧流程不能清除新状态。 */
export function finishAuthenticationTransition(epoch: number): void {
  assertSessionEpoch(epoch)
  sessionStore.setState((state) => ({ authenticationTransition: false, revision: state.revision + 1 }))
}

/** 当前轮次下已确认的身份；切换中或轮次不符时返回 undefined。 */
export function currentSessionProfile(): ConfirmedSession | undefined {
  const state = sessionStore.getState()
  if (state.transitioning || state.confirmed?.epoch !== state.epoch) return undefined
  return state.confirmed.profile
}

/** 是否已有可用的服务端确认身份。 */
function hasConfirmedSession(): boolean {
  return currentSessionProfile() !== undefined
}

function normalizedQualifications(qualifications: readonly string[]): string[] {
  return [...new Set(qualifications)].sort()
}

/** 资格集合先去重排序再比较，避免顺序差异触发不必要的轮次切换。 */
function qualificationsEqual(left: readonly string[], right: readonly string[]): boolean {
  const normalizedLeft = normalizedQualifications(left)
  const normalizedRight = normalizedQualifications(right)
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((qualification, index) => qualification === normalizedRight[index])
  )
}

// 同一请求期间发现身份或资格变化时先拒绝旧结果，由新轮次重新读取。
/**
 * 只有当前轮次的服务端资料可以成为已确认身份。
 * 若账号、服务会话、环境或资格与之前不同，先开启新轮次并抛出过期错误。
 * 调用方需要重新读取，而不能把同一批旧资格请求直接当作新身份的结果。
 */
export function acceptSessionProfile(profile: ConfirmedSession, epoch: number): ConfirmedSession {
  assertSessionEpoch(epoch)
  const previous = currentSessionProfile()
  if (
    previous &&
    (previous.id !== profile.id ||
      previous.contextId !== profile.contextId ||
      previous.environmentGeneration !== profile.environmentGeneration ||
      !qualificationsEqual(previous.qualifications, profile.qualifications))
  ) {
    beginSessionTransition()
    throw new StaleSessionResponseError()
  }
  sessionStore.setState((state) => ({
    confirmed: { epoch, profile },
    transitioning: false,
    revision: state.revision + 1,
  }))
  return profile
}
