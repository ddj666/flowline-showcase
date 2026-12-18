// 每条加密记录只建立一个查询循环。显式终结与补查互斥，定时器只调用查询。
export function createRecovery(
  lookup: (signal: AbortSignal) => Promise<string>,
  settle: (result: string) => Promise<void>,
  active: boolean,
  reachable: (signal: AbortSignal) => Promise<boolean>,
) {
  const delays = [2000, 5000, 15000]
  let timer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let running = false
  let closed = false
  let confirmed: string | undefined
  let controller = new AbortController()

  function schedule(ms: number, probe = false) {
    timer = setTimeout(() => void run(probe), ms)
  }
  async function run(probe = false, explicit?: typeof lookup) {
    if (!active || closed || running) return
    clearTimeout(timer)
    running = true
    const { signal } = controller
    try {
      // ADB 隧道恢复不一定触发 Android 网络变化。仅在服务不可达时继续探测。
      if (probe) {
        if (!(await reachable(signal))) {
          if (!signal.aborted) schedule(15000, true)
          return
        }
        attempt = 0
      }
      if (signal.aborted) return
      const result = confirmed ?? (await (explicit ?? lookup)(signal))
      if (signal.aborted) return
      confirmed = result
      await settle(result)
      closed = true
      return true
    } catch {
      if (signal.aborted) return
      if (attempt < delays.length) schedule(delays[attempt++])
      else if (!confirmed && !(await reachable(signal)) && !signal.aborted) schedule(15000, true)
    } finally {
      running = false
      if (signal.aborted && active && !closed) void run()
    }
  }
  function wake() {
    if (!running) attempt = 0
    return run()
  }
  function foreground(next: boolean) {
    if (active === next || closed) return
    active = next
    if (!active) {
      clearTimeout(timer)
      controller.abort()
    } else {
      controller = new AbortController()
      void wake()
    }
  }
  return {
    wake,
    finalize(send: typeof lookup) {
      if (confirmed || closed || running || !active) return Promise.resolve(false)
      attempt = 0
      return run(false, send)
    },
    foreground,
    stop() {
      closed = true
      clearTimeout(timer)
      controller.abort()
    },
  }
}
