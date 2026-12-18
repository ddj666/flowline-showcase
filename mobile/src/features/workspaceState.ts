export function correctedPage(requested: number, returned: number | undefined, settled: boolean) {
  return settled && returned !== undefined && Number.isSafeInteger(returned) && returned > 0 && returned < requested
    ? returned
    : requested
}

type Notice = { taskId: string; text: string }
type Action = { type: 'show'; notice: Notice } | { type: 'dismiss'; taskId: string } | { type: 'clear' }

// 清除的是会话内提示，不持有审批命令或加密日志。
export function notices(state: Notice[], action: Action): Notice[] {
  if (action.type === 'clear') return []
  if (action.type === 'dismiss') return state.filter((item) => item.taskId !== action.taskId)
  return [action.notice, ...state.filter((item) => item.taskId !== action.notice.taskId)].slice(0, 3)
}

export function eligibility(state: Record<string, boolean>, id: string, allowed: boolean) {
  if (allowed) return { ...state, [id]: true }
  if (!state[id]) return state
  const next = { ...state }
  delete next[id]
  return next
}
