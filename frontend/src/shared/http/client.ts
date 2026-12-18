/**
 * 受保护请求的 axios 实例。会话绑定、鉴权头、读修订号和过期续期都在拦截器里完成。
 * 调用方只负责记录发起时的会话轮次，其余横切逻辑不进入业务代码。
 * 只有服务端明确拒绝过期 JWT，才能重发原请求一次。
 */
import axios, { type AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios'
import { readApiCredentials, sameSessionIdentity, type ApiCredentials } from '../session/api-session'
import { renewSession, requireSignIn } from '../session/session-refresh'
import { assertSessionEpoch, getSessionEpoch } from '../session/session-state'
import { errorResponse } from '../utils/errors'
import { observeReadRevision } from './read-revision'

/** 每个请求随 config 携带的会话上下文。由 http 层写入，业务代码不要设置。 */
type RequestSession = {
  /** 发起请求时的会话轮次，响应回来时必须仍是同一轮次。 */
  epoch: number
  /** 本次发送所用的凭证。首次发送时由请求拦截器填入。 */
  credentials?: ApiCredentials
  /** 是否为过期续期后的重发；重发最多一次。 */
  retried?: boolean
}

declare module 'axios' {
  interface AxiosRequestConfig {
    flowline?: RequestSession
  }
}

const transport = axios.create({ baseURL: '/api', timeout: 10_000 })
const readRevisionHeader = 'x-flowline-read-revision'

function sessionOf(
  config: InternalAxiosRequestConfig | undefined,
): Required<Pick<RequestSession, 'epoch' | 'credentials'>> & RequestSession {
  const session = config?.flowline
  if (!session?.credentials) throw new Error('请求缺少会话上下文。')
  return session as Required<Pick<RequestSession, 'epoch' | 'credentials'>> & RequestSession
}

function isExpiredAccess(error: AxiosError) {
  return error.response?.status === 401 && errorResponse(error).code === 'ACCESS_TOKEN_EXPIRED'
}

function handleSessionRejection(error: AxiosError, epoch: number, sent: ApiCredentials) {
  const current = readApiCredentials()
  if (!current || !sameSessionIdentity(current, sent)) return
  if (errorResponse(error).code === 'ENVIRONMENT_RESET') {
    requireSignIn(epoch, '数据环境已变化，请重新登录并读取最新内容。')
  } else if (current.accessToken === sent.accessToken && error.response?.status === 401) {
    requireSignIn(epoch, '登录已失效，请重新登录。')
  }
}

// ① 请求拦截器：确认轮次未变，注入 Bearer 与环境代次。
// 保持默认的异步模式，抛错即中止发送。同步模式下若配了错误处理函数且未重新抛错，axios 会照常发送。
transport.interceptors.request.use((config) => {
  const session = config.flowline
  if (!session) throw new Error('受保护请求必须通过 http 发起。')
  assertSessionEpoch(session.epoch)
  const credentials = session.credentials ?? readApiCredentials()
  if (!credentials) throw new Error('请先恢复登录。')

  config.headers.set('Authorization', `Bearer ${credentials.accessToken}`)
  // 调用方可显式携带操作准备时的环境代次（例如审批），不覆盖，只核对。
  config.headers.set('X-Environment-Generation', credentials.environmentGeneration, false)
  if (config.headers.get('X-Environment-Generation') !== credentials.environmentGeneration) {
    throw new Error('操作准备时的数据环境已变化，请重新读取内容后再操作。')
  }
  config.flowline = { ...session, credentials }
  const transform = config.transformRequest ?? []
  const transforms = Array.isArray(transform) ? transform : [transform]
  // Axios 在调用发送适配器前同步转换请求体。再核对一次，覆盖异步拦截器后的间隙。
  config.transformRequest = [
    ...transforms,
    (body: unknown) => {
      assertSessionEpoch(session.epoch)
      return body
    },
  ]
  return config
})

// ② 响应拦截器：丢弃旧轮次响应、记录读修订号；过期时续期并重发一次。
transport.interceptors.response.use(
  (response) => {
    assertSessionEpoch(sessionOf(response.config).epoch)
    observeReadRevision(response.headers[readRevisionHeader])
    return response
  },
  async (error: unknown) => {
    // 请求拦截器抛出的错误也会到这里，它们没有发送过，直接抛出。
    if (!axios.isAxiosError(error) || !error.config?.flowline?.credentials) throw error
    const { epoch, credentials: sent, retried } = sessionOf(error.config)
    assertSessionEpoch(epoch)
    const revision = error.response?.headers[readRevisionHeader]
    if (revision !== undefined) observeReadRevision(revision)

    if (retried || !isExpiredAccess(error)) {
      handleSessionRejection(error, epoch, sent)
      throw error
    }

    const signal = error.config.signal
    if (signal?.aborted) throw new axios.CanceledError()
    const latest = readApiCredentials()
    if (!latest || !sameSessionIdentity(sent, latest)) throw error
    // 另一个请求已完成续期时直接复用；否则续期（单飞 + Web Locks 在 renewSession 内）。
    const refreshed = latest === sent ? await renewSession(epoch) : latest
    assertSessionEpoch(epoch)
    if (signal?.aborted) throw new axios.CanceledError()
    if (!sameSessionIdentity(sent, refreshed)) throw error

    // 失败配置里的请求体已序列化，重发时跳过二次转换；新令牌由请求拦截器注入。
    return transport.request({
      ...error.config,
      flowline: { epoch, credentials: refreshed, retried: true },
      transformRequest: [(body: unknown) => body],
    })
  },
)

/** 在调用的同步时刻记录会话轮次，拦截器据此拒绝跨轮次的发送和响应。 */
function request<T = unknown>(config: AxiosRequestConfig) {
  return transport.request<T>({ ...config, flowline: { epoch: getSessionEpoch() } })
}

export const http = {
  get: <T = unknown>(url: string, config?: AxiosRequestConfig) => request<T>({ ...config, method: 'get', url }),
  post: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) =>
    request<T>({ ...config, method: 'post', url, data }),
  put: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) =>
    request<T>({ ...config, method: 'put', url, data }),
}
