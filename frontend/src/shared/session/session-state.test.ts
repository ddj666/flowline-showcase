import { describe, expect, it } from 'vitest'
import {
  acceptSessionProfile,
  assertSessionEpoch,
  beginSessionTransition,
  currentSessionProfile,
  finishAuthenticationTransition,
  getSessionEpoch,
  isAuthenticationTransitionPending,
  type ConfirmedSession,
  type SessionQualification,
} from './session-state'

const profile: ConfirmedSession = {
  id: 'user-1',
  name: '申请人',
  department: '采购',
  qualifications: ['applicant'] as SessionQualification[],
  contextId: 'context-1',
  environmentGeneration: 'generation-1',
}

describe('登录流程的会话轮次', () => {
  it('登录成功后清除进行中标记，受保护页面可以继续渲染', () => {
    const epoch = beginSessionTransition({ authentication: true })
    expect(isAuthenticationTransitionPending()).toBe(true)

    acceptSessionProfile({ ...profile }, epoch)
    finishAuthenticationTransition(epoch)

    expect(isAuthenticationTransitionPending()).toBe(false)
    expect(currentSessionProfile()?.id).toBe(profile.id)
  })

  it('仍可发起采购的用户失去其他资格时，旧确认页的会话轮次失效', () => {
    const epoch = beginSessionTransition()
    acceptSessionProfile({ ...profile, qualifications: ['applicant', 'approver'] }, epoch)

    expect(() => acceptSessionProfile(profile, epoch)).toThrow(
      expect.objectContaining({ code: 'STALE_SESSION_RESPONSE' }),
    )
    expect(() => assertSessionEpoch(epoch)).toThrow()
    expect(currentSessionProfile()).toBeUndefined()

    // 新页面可以重新确认同一个账号仍有采购资格。
    expect(acceptSessionProfile(profile, getSessionEpoch()).qualifications).toEqual(['applicant'])
  })

  it('轮次变化后旧登录流程不能清除新轮次的标记', () => {
    const staleEpoch = beginSessionTransition({ authentication: true })
    const currentEpoch = beginSessionTransition({ authentication: true })

    expect(() => finishAuthenticationTransition(staleEpoch)).toThrow()
    expect(isAuthenticationTransitionPending()).toBe(true)

    finishAuthenticationTransition(currentEpoch)
    expect(isAuthenticationTransitionPending()).toBe(false)
  })
})
