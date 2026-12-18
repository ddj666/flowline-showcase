/** 使用后端工作账号登录；保留可继续修改的账号输入，并把服务错误转换成用户提示。 */
import { codePointLength } from '@/shared/http/fields'
import { displayErrorText } from '@/shared/utils/errors'
import { goTo } from '@/shared/navigation/navigation'
import { resolveLoginDestination } from '@/shared/navigation/paths'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation } from 'react-router'
import Icon from '@/shared/components/Icon'
import styles from './Login.module.css'
import Brand from '@/shared/components/Brand'
import { loginSession } from '@/shared/session/session'
import { assertSessionEpoch, isStaleSessionError, useSessionNotice } from '@/shared/session/session-state'

const MAX_PASSWORD_LENGTH = 18
const isPasswordTooLong = (value: string) => codePointLength(value) > MAX_PASSWORD_LENGTH

function loginErrorMessage(error: unknown): string {
  if (isStaleSessionError(error)) return '登录确认已失效，请重新登录。'
  const response = (error as { response?: { status?: number; data?: { code?: string; message?: string } } })?.response
  const code = response?.data?.code
  switch (code) {
    case 'LOGIN_RATE_LIMITED':
      return '登录尝试过多，请稍等片刻再试。'
    case 'AUTH_TEMPORARILY_UNAVAILABLE':
      return '登录暂时不可用，请稍后重试。'
    case 'LOGIN_BUSY':
      return '当前登录请求较多，请稍后重试。'
    case 'ORIGIN_NOT_ALLOWED':
      return '请通过已配置的 HTTPS 地址登录。'
  }
  if (code === 'UNAUTHENTICATED' || response?.status === 401) return '账号或密码错误，请重新输入。'
  if (code === 'ENVIRONMENT_RESET') return '数据环境已变化，请重新登录。'
  if (code === 'STORAGE_UNAVAILABLE' || response?.status === 503 || !response) return '审批服务暂不可用，请稍后重试。'
  return displayErrorText(response.data?.message, '登录失败，请稍后重试。')
}

export default function LoginPage() {
  const { state } = useLocation()
  const destination = resolveLoginDestination(state?.from)
  const sessionNotice = useSessionNotice()
  const accountInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [passwordLengthError, setPasswordLengthError] = useState(false)
  const [visible, setVisible] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [notice, setNotice] = useState('')
  const loginInFlight = useRef(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const accountError = submitted && !account.trim()
  const passwordError = passwordLengthError || (submitted && !password)
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (loginInFlight.current) return
    setSubmitted(true)
    if (passwordLengthError || isPasswordTooLong(password)) {
      setNotice('密码最长18位，请检查后重新输入。')
      passwordInput.current?.focus()
      return
    }
    if (!account.trim() || !password) {
      setNotice('请先补全账号和密码。')
      if (!account.trim()) accountInput.current?.focus()
      else passwordInput.current?.focus()
      return
    }
    loginInFlight.current = true
    setIsSubmitting(true)
    setNotice('正在连接审批服务…')
    try {
      const result = await loginSession(account.trim(), password)
      assertSessionEpoch(result.epoch)
      setPassword('')
      setNotice(`已登录为 ${result.user.name}。`)
      goTo(destination)
    } catch (error) {
      setPassword('')
      setNotice(loginErrorMessage(error))
    } finally {
      loginInFlight.current = false
      setIsSubmitting(false)
    }
  }
  return (
    <main className={styles['login-page']}>
      <header className={styles['login-brand']}>
        <Brand />
      </header>
      <div className={styles['login-content']}>
        <div className={styles['story-copy']}>
          <h1>流程审批平台</h1>
          <p>发起申请，按流程处理待办并查看审批结果。</p>
        </div>
        <section className={styles['login-card']} aria-labelledby="login-heading">
          <h2 id="login-heading" className={styles['login-heading']}>
            登录工作台
          </h2>
          <form className={styles['login-form']} method="post" onSubmit={onSubmit} noValidate>
            <div className={`${styles['field-group']} ${accountError ? styles['field-invalid'] : ''}`}>
              <label htmlFor="account">账号</label>
              <input
                ref={accountInput}
                id="account"
                name="username"
                autoComplete="username"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="请输入账号"
                maxLength={64}
                required
                disabled={isSubmitting}
                aria-invalid={accountError}
                aria-describedby={accountError ? 'account-error' : undefined}
              />
              {accountError && (
                <span id="account-error" className={styles['field-error']}>
                  请输入账号
                </span>
              )}
            </div>
            <div className={`${styles['field-group']} ${passwordError ? styles['field-invalid'] : ''}`}>
              <label htmlFor="password">密码</label>
              <div className={styles['password-wrap']}>
                <input
                  ref={passwordInput}
                  id="password"
                  name="password"
                  type={visible ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    const nextPassword = e.target.value
                    const tooLong = isPasswordTooLong(nextPassword)
                    setPasswordLengthError(tooLong)
                    // 超长输入整体拒绝，避免将粘贴的凭据静默截断后提交。
                    if (!tooLong) setPassword(nextPassword)
                  }}
                  placeholder={`请输入密码，最长${MAX_PASSWORD_LENGTH}位`}
                  required
                  disabled={isSubmitting}
                  aria-invalid={passwordError}
                  aria-describedby={passwordError ? 'password-error' : undefined}
                />
                <button
                  className={['icon-button', styles['password-toggle']].join(' ')}
                  type="button"
                  onMouseDown={(event) => {
                    // 保留焦点，让鼠标按下到松开之间的按钮位置保持稳定。
                    if (event.button === 0) event.preventDefault()
                  }}
                  onClick={() => setVisible(!visible)}
                  aria-label={visible ? '隐藏密码' : '显示密码'}
                >
                  <Icon name={visible ? 'eyeOff' : 'eye'} />
                </button>
              </div>
              {passwordError && (
                <span id="password-error" className={styles['field-error']}>
                  {passwordLengthError ? `密码最长${MAX_PASSWORD_LENGTH}位，请重新输入` : '请输入密码'}
                </span>
              )}
            </div>
            <button className={`button button-primary ${styles['login-submit']}`} type="submit" disabled={isSubmitting}>
              {isSubmitting ? '登录中…' : '登录'} <Icon name="arrow" size={17} />
            </button>
            <p className={styles['login-notice']} role="status">
              {notice || sessionNotice?.message}
            </p>
          </form>
          <ol className={styles['story-flow']} aria-label="审批流程" role="list">
            <li className={styles['story-node']}>
              <Icon name="bag" />
              <span>发起申请</span>
            </li>
            <li className={styles['story-node']}>
              <Icon name="users" />
              <span>顺序审批</span>
            </li>
            <li className={styles['story-node']}>
              <Icon name="check" />
              <span>完成归档</span>
            </li>
          </ol>
        </section>
      </div>
    </main>
  )
}
