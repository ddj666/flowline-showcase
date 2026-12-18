import { READ_REVISION } from "@flowline/core/contract";
// 每次登录创建独立实例，旧请求不会读取下一账号的凭证。
export class RefreshLimited extends Error {}

export type Reply = { status: number; data: unknown; revision?: string };

export function createReader<T>(
  initial: T,
  rotate: () => Promise<T>,
  expire: () => void,
) {
  let current = initial;
  let pending: Promise<void> | undefined;
  let closed = false;

  function check(signal: AbortSignal) {
    if (closed || signal.aborted) throw new Error("请求已过期");
  }

  function invalidate() {
    if (closed) return;
    closed = true;
    expire();
  }

  async function renew() {
    try {
      current = await rotate();
    } catch (error) {
      if (!(error instanceof RefreshLimited)) invalidate();
      throw error;
    } finally {
      pending = undefined;
    }
  }

  function refresh() {
    if (closed) return Promise.reject(new Error("请求已过期"));
    return (pending ??= renew());
  }

  return {
    refresh,
    async close() {
      closed = true;
      // 等待在途轮换落盘，随后由退出流程删除并撤销最新凭证。
      await pending?.catch(() => undefined);
    },
    async read(request: (session: T) => Promise<Reply>, signal: AbortSignal) {
      for (let attempt = 0; ; attempt++) {
        check(signal);
        const sent = current;
        const response = await request(sent);
        check(signal);
        const { status, data, revision } = response;
        const code = (data as { code?: string } | null)?.code;
        if (
          status === 401 &&
          code === "ACCESS_TOKEN_EXPIRED" &&
          attempt === 0
        ) {
          if (sent === current) await refresh();
          continue;
        }
        if (
          code === "ENVIRONMENT_RESET" ||
          (status === 401 && sent === current)
        )
          invalidate();
        if (status !== 200 || revision !== READ_REVISION) throw new Error("服务响应无效");
        return data;
      }
    },
  };
}
