import test from "node:test";
import assert from "node:assert/strict";
import { createSessionManager } from "../src/features/sessionManager.ts";

const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const env = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const expired = { status: 401, data: { code: "ACCESS_TOKEN_EXPIRED" } };
const ok = { status: 200, data: "ok", revision: "2" };
const limited = {
  status: 429,
  data: { code: "REFRESH_RATE_LIMITED" },
  retryAfter: "2",
};
const signal = new AbortController().signal;
function token(n = 1, roles = ["approver"], name = "A") {
  return {
    status: 200,
    data: {
      sessionId: id,
      environmentGeneration: env,
      user: {
        id: name,
        name,
        department: "D" + n,
        qualifications: roles,
        active: true,
      },
      refreshToken: String(n).repeat(43),
      accessToken: "access" + n,
      accessExpiresAt: "2030-01-01",
      sessionExpiresAt: "2030-01-02",
    },
  };
}
function setup() {
  let now = 1000;
  const timers = new Map();
  const f = {
    raw: null,
    calls: [],
    clears: 0,
    reloads: 0,
    replies: [],
    state: {},
  };
  f.boot = () => {
    timers.clear();
    f.state = {};
    f.m = createSessionManager({
      storage: {
        get: async () => f.raw,
        set: async (v) => {
          if (f.failWrite && v !== "rotating") throw Error("write");
          f.raw = v;
        },
        remove: async () => {
          if (f.failDelete) throw Error("delete");
          f.raw = null;
        },
      },
      post: async (path, body) => {
        f.calls.push({ path, body });
        const res = f.replies.shift();
        if (!res) throw Error("unexpected request");
        return res;
      },
      now: () => now,
      schedule: (cb, ms) => {
        timers.set(cb, now + ms);
        return () => timers.delete(cb);
      },
      publish: (patch) => Object.assign(f.state, patch),
      clear: () => f.clears++,
      reload: () => f.reloads++,
    });
  };
  f.boot();
  f.tick = async (ms) => {
    now += ms;
    for (const [fn, end] of timers)
      if (now >= end) {
        timers.delete(fn);
        fn();
      }
    await f.flush();
  };
  f.flush = () => new Promise((resolve) => setImmediate(resolve));
  f.login = async (reply = token()) => {
    f.replies.push(reply);
    await f.m.login("test", "pw");
  };
  f.read = (fn) => f.m.read(f.state.profile.contextId, fn, signal);
  f.refreshes = () => f.calls.filter((c) => c.path.endsWith("/refresh")).length;
  return f;
}
test("S01 资格撤销重建工作区，旧写入不重放，迟到响应丢弃，恢复资格再切换", async () => {
  const f = setup();
  await f.login();
  const old = f.state.profile.contextId;
  const late = Promise.withResolvers();
  const prior = f.read(() => late.promise);
  let writes = 0;
  const clears = f.clears;
  f.replies.push(token(2, ["applicant"]));
  await assert.rejects(
    f.read(async () => {
      writes++;
      return expired;
    }),
  );
  assert.equal(writes, 1);
  assert.equal(f.clears, clears + 1);
  assert.deepEqual(f.state.profile.qualifications, ["applicant"]);
  assert.notEqual(f.state.profile.contextId, old);
  late.resolve(ok);
  await assert.rejects(prior);
  await assert.rejects(f.m.read(old, assert.fail, signal));
  f.replies.push(token(3));
  await assert.rejects(f.read(async () => expired));
  assert.deepEqual(f.state.profile.qualifications, ["approver"]);
  assert.notEqual(f.state.profile.contextId, old);
});
test("S01 同资格排序和重复不换轮次，部门与姓名更新，三请求只轮换一次", async () => {
  const f = setup();
  await f.login(token(1, ["applicant", "approver"]));
  const ctx = f.state.profile.contextId;
  const next = token(2, ["approver", "applicant", "approver"]);
  next.data.user.name = "updated";
  f.replies.push(next);
  await Promise.all(
    [1, 2, 3].map(() =>
      f.read(async (s) =>
        s.credentials.accessToken === "access1" ? expired : ok,
      ),
    ),
  );
  assert.equal(f.refreshes(), 1);
  assert.equal(f.state.profile.contextId, ctx);
  assert.equal(f.state.profile.department, "D2");
  assert.equal(f.state.profile.name, "updated");
});
test("S02 并发限流后不重放写入，自动续期一次，再次限流等待人工重试", async () => {
  const f = setup();
  await f.login();
  f.replies.push(limited, limited, token(2));
  let writes = 0;
  await Promise.all(
    [1, 2, 3].map(() =>
      assert.rejects(
        f.read(async () => {
          writes++;
          return expired;
        }),
      ),
    ),
  );
  assert.equal(f.state.profile.id, "A");
  assert.equal(f.refreshes(), 1);
  assert.equal(JSON.parse(f.raw).refreshToken, "1".repeat(43));
  await f.tick(1999);
  await f.m.retry();
  await assert.rejects(f.read(assert.fail));
  assert.equal(f.refreshes(), 1);
  await f.tick(1);
  assert.equal(f.refreshes(), 2);
  await f.tick(9000);
  assert.equal(f.refreshes(), 2);
  assert.equal(f.state.cooldown, "ready");
  await Promise.all([f.m.retry(), f.m.retry()]);
  assert.equal(f.refreshes(), 3);
  assert.equal(f.reloads, 1);
  assert.equal(writes, 3);
  assert.equal(f.state.cooldown, undefined);
});
test("S02 冷启动限流，等待中重启，前台恢复遵守截止时间，手动状态跨重启保留", async () => {
  const f = setup();
  await f.login();
  f.boot();
  f.replies.push(limited, limited, token(2));
  await Promise.all([f.m.restoreSession(), f.m.restoreSession()]);
  await f.tick(750);
  f.boot();
  await f.m.restoreSession();
  f.m.foreground(false);
  await f.tick(1250);
  assert.equal(f.refreshes(), 1);
  f.m.foreground(true);
  await f.flush();
  assert.equal(f.refreshes(), 2);
  f.boot();
  await f.tick(3000);
  await f.m.restoreSession();
  assert.equal(f.refreshes(), 2);
  await f.m.retry();
  assert.equal(f.state.profile.id, "A");
});
test("S03 轮换丢失、写失败、非约定限流与身份错配均不复用旧凭证", async () => {
  for (const kind of ["lost", "write", "code", "user", "session", "env"]) {
    const f = setup();
    await f.login();
    const next = token(2);
    if (kind === "write") f.failWrite = true;
    if (kind === "user") next.data.user.id = "bad";
    if (kind === "session") next.data.sessionId = env;
    if (kind === "env") next.data.environmentGeneration = id;
    if (kind === "code")
      Object.assign(next, { status: 429, data: { code: "OTHER" } });
    if (kind !== "lost") f.replies.push(next);
    await assert.rejects(f.read(async () => expired));
    await f.flush();
    assert.equal(f.state.profile, undefined);
    assert.equal(f.state.expired, true);
    f.boot();
    await f.m.restoreSession();
    assert.equal(f.refreshes(), 1);
  }
  const f = setup();
  f.raw = "rotating";
  await assert.rejects(f.m.restoreSession());
  assert.equal(f.refreshes(), 0);
});
test("S03 冷却中退出或冷启动换账号，旧定时器不可复活", async () => {
  for (const cold of [false, true]) {
    const f = setup();
    await f.login();
    f.replies.push(limited);
    if (cold) {
      f.boot();
      await f.m.restoreSession();
    } else {
      await assert.rejects(f.read(async () => expired));
      f.replies.push({ status: 204 });
      await f.m.logout();
    }
    await f.login(token(3, ["applicant"], "B"));
    await f.tick(5000);
    assert.equal(f.state.profile.id, "B");
    assert.equal(JSON.parse(f.raw).userId, "B");
    assert.equal(f.refreshes(), 1);
  }
});
test("S04 服务端撤销延迟、失败或响应丢失时登录页保留退出结果，切号不污染", async () => {
  for (const result of [204, 503, "lost", "switch"]) {
    const f = setup();
    await f.login();
    const remote = Promise.withResolvers();
    f.replies.push(remote.promise);
    const out = f.m.logout();
    await f.flush();
    assert.equal(f.raw, null);
    assert.equal(f.state.profile, undefined);
    assert.match(f.state.logoutNotice, /正在确认/);
    if (result === "switch") await f.login(token(3, ["applicant"], "B"));
    if (result === "lost") remote.reject(Error("lost"));
    else remote.resolve({ status: result });
    await out;
    if (result === 204 || result === "switch")
      assert.equal(f.state.logoutNotice, undefined);
    else assert.match(f.state.logoutNotice, /尚未确认/);
    if (result === "switch") assert.equal(f.state.profile.id, "B");
  }
});
test("S05 删除失败保留身份，重试后退出等待在途轮换，使用新凭证撤销", async () => {
  const f = setup();
  await f.login();
  f.failDelete = true;
  await assert.rejects(f.m.logout());
  assert.equal(f.state.profile.id, "A");
  assert.equal(await f.read(async () => ok), "ok");
  f.failDelete = false;
  const next = Promise.withResolvers();
  f.replies.push(next.promise, { status: 204 });
  const read = assert.rejects(f.read(async () => expired));
  await f.flush();
  const out = f.m.logout();
  await f.flush();
  assert.equal(f.raw, "rotating");
  next.resolve(token(2));
  await Promise.all([read, out]);
  assert.equal(f.calls.at(-1).body.refreshToken, "2".repeat(43));
  f.boot();
  assert.equal(await f.m.restoreSession(), undefined);
});

test("S03 冷启动的自动续期迟到时，登录新账号不会发布旧账号", async () => {
  const f = setup();
  await f.login();
  f.boot();
  const late = Promise.withResolvers();
  f.replies.push(limited, late.promise);
  await f.m.restoreSession();
  await f.tick(2000);
  const login = f.login(token(3, ["applicant"], "B"));
  late.resolve(token(2));
  await login;
  assert.equal(f.state.profile.id, "B");
  assert.equal(JSON.parse(f.raw).userId, "B");
});
test("S05 冷却中本机删除失败仍可按原截止时间恢复", async () => {
  const f = setup();
  await f.login();
  const ctx = f.state.profile.contextId;
  f.replies.push(limited, token(2));
  await assert.rejects(f.read(async () => expired));
  f.failDelete = true;
  await assert.rejects(f.m.logout());
  assert.equal(f.state.profile.contextId, ctx);
  await f.tick(2000);
  assert.equal(f.refreshes(), 2);
  assert.equal(f.state.profile.department, "D2");
});
