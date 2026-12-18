import { test } from "node:test";
import assert from "node:assert/strict";
import { createReader } from "../src/features/sessionReader.ts";
import {
  formatAmount,
  parseApplications,
  parseDashboard,
  parseTodoPage,
} from "../../packages/flowline-core/src/tasks.ts";

const expired = { status: 401, data: { code: "ACCESS_TOKEN_EXPIRED" } };
const ok = { status: 200, data: "data", revision: "2" };
const signal = new AbortController().signal;

test("两个立即过期和一个迟到的过期响应只轮换一次", async () => {
  let rotations = 0;
  const late = Promise.withResolvers();
  const reader = createReader(
    "old",
    async () => {
      rotations++;
      return "new";
    },
    assert.fail,
  );
  const counts = [0, 0, 0];
  const reads = counts.map((_, i) =>
    reader.read(async (token) => {
      counts[i]++;
      if (token === "new") return ok;
      if (i === 2) await late.promise;
      return expired;
    }, signal),
  );
  await Promise.all(reads.slice(0, 2));
  late.resolve();
  assert.deepEqual(await Promise.all(reads), ["data", "data", "data"]);
  assert.equal(rotations, 1);
  assert.deepEqual(counts, [2, 2, 2]);
});

test("第二次 401 结束会话，普通 401 不进入刷新", async () => {
  for (const code of ["ACCESS_TOKEN_EXPIRED", "UNAUTHENTICATED"]) {
    let reads = 0,
      rotations = 0,
      invalidations = 0;
    const reader = createReader(
      0,
      async () => ++rotations,
      () => invalidations++,
    );
    await assert.rejects(
      reader.read(async () => {
        reads++;
        return { status: 401, data: { code } };
      }, signal),
    );
    assert.equal(rotations, code === "UNAUTHENTICATED" ? 0 : 1);
    assert.equal(reads, rotations + 1);
    assert.equal(invalidations, 1);
  }
});

test("轮换结果不明时所有等待者失败且不再请求", async () => {
  let expiredCount = 0;
  const reader = createReader(
    0,
    async () => {
      throw Error("lost");
    },
    () => expiredCount++,
  );
  await Promise.all(
    [1, 2].map(() => assert.rejects(reader.read(async () => expired, signal))),
  );
  assert.equal(expiredCount, 1);
  await assert.rejects(reader.read(assert.fail, signal), /请求已过期/);
});

test("退出等待在途轮换并丢弃迟到的数据，新账号不受影响", async () => {
  const rotation = Promise.withResolvers();
  const late = Promise.withResolvers();
  const reader = createReader(0, () => rotation.promise, assert.fail);
  const first = reader.read(async () => expired, signal);
  const slow = reader.read(() => late.promise, signal);
  await Promise.resolve();
  const close = reader.close();
  rotation.resolve(1);
  await close;
  await assert.rejects(first);
  const other = createReader(9, assert.fail, assert.fail);
  late.resolve(ok);
  await assert.rejects(slow);
  assert.equal(
    await other.read(async (token) => ({ ...ok, data: token }), signal),
    9,
  );
});

test("取消、版本不匹配和服务错误均不刷新", async () => {
  const reader = createReader(1, assert.fail, assert.fail);
  await assert.rejects(reader.read(assert.fail, AbortSignal.abort()));
  for (const reply of [
    { ...ok, revision: "3" },
    { ...expired, status: 503 },
  ]) {
    await assert.rejects(reader.read(async () => reply, signal));
  }
});

test("分页、金额与待办归属检查", () => {
  const task = {
    id: "t",
    applicationId: "a",
    status: "todo",
    approverId: "manager",
    stepName: null,
    application: {
      id: "a",
      status: "pending",
      applicationNo: "CG",
      amountCents: 256100,
      title: "设备",
      applicant: { name: "演示申请人" },
    },
  };
  const doneLabel = (status, result = "approved") => {
    const done = {
      ...task,
      status: "done",
      result,
      application: { ...task.application, status },
    };
    const data = { total: 1, page: 1, pageSize: 10, items: [done] };
    return parseTodoPage(data, "manager", 1, 10, "done").items[0].result;
  };
  assert.equal(doneLabel("pending"), "本步通过");
  assert.equal(doneLabel("rejected"), "本步通过");
  assert.equal(doneLabel("approved"), "已通过");
  assert.equal(doneLabel("rejected", "rejected"), "已驳回");
  const dashboard = {
    myApplicationCount: 0,
    myDraftCount: 0,
    myPendingCount: 0,
    myTodoCount: 1,
    myDoneCount: 12,
    recentApplications: [],
    todoTasks: [task],
  };
  assert.equal(parseDashboard(dashboard, "manager").tasks[0].id, "t");
  assert.throws(() => parseDashboard(dashboard, "another"));
  assert.throws(() =>
    parseDashboard({ ...dashboard, myDoneCount: -1 }, "manager"),
  );
  const page = { total: 1, page: 1, pageSize: 10, items: [task] };
  assert.equal(parseTodoPage(page, "manager", 1, 10).items[0].cents, 256100);
  assert.throws(() => parseTodoPage(page, "another", 1, 10));
  assert.throws(() => parseTodoPage({ ...page, total: 2 }, "manager", 1, 10));
  assert.throws(() =>
    parseTodoPage({ ...page, total: 2, items: [task, task] }, "manager", 1, 10),
  );
});

test("单个请求取消不打断另一请求的续期", async () => {
  const rotation = Promise.withResolvers();
  const abort = new AbortController();
  let count = 0;
  const reader = createReader(
    0,
    () => {
      count++;
      return rotation.promise;
    },
    assert.fail,
  );
  const send = async (token) => (token ? ok : expired);
  const cancelled = reader.read(send, abort.signal);
  const active = reader.read(send, signal);
  await Promise.resolve();
  abort.abort();
  rotation.resolve(1);
  await assert.rejects(cancelled);
  assert.equal(await active, "data");
  assert.equal(count, 1);
});

test("环境重置后阻止读取和迟到响应", async () => {
  let invalidations = 0;
  const reader = createReader(0, assert.fail, () => invalidations++);
  const late = Promise.withResolvers();
  const old = reader.read(() => late.promise, signal);
  await assert.rejects(
    reader.read(
      async () => ({ status: 409, data: { code: "ENVIRONMENT_RESET" } }),
      signal,
    ),
  );
  late.resolve(ok);
  await assert.rejects(old);
  await assert.rejects(reader.read(assert.fail, signal));
  assert.equal(invalidations, 1);
});

import {
  detail,
  finalizeRequest,
  unresolved,
  prepare,
  receipt,
  validateDecisionOpinion,
  sendOnce,
} from "../../packages/flowline-core/src/decision.ts";

const target = { taskId: "t", applicationId: "a", number: "CG" };
const operation = prepare(target, 3, "通过", "", "op");
const result = {
  ...target,
  applicationRevision: 4,
  operationStatus: "succeeded",
  result: "approved",
  applicationStatus: "pending",
  completedAt: "2026-12-17T00:00:00Z",
};
test("驳回校验按 Unicode 码点计数", () => {
  assert.ok(validateDecisionOpinion("驳回", "\u3000\t"));
  assert.equal(validateDecisionOpinion("驳回", "🙂".repeat(500)), null);
  assert.ok(validateDecisionOpinion("驳回", "🙂".repeat(501)));
  assert.ok(validateDecisionOpinion("通过", "\0"));
});
test("存储失败阻止发出任何审批请求", async () => {
  let calls = 0;
  await assert.rejects(
    sendOnce(
      operation,
      async () => {
        throw Error("storage");
      },
      async () => calls++,
    ),
  );
  assert.equal(calls, 0);
});
test("回执错配或响应丢失只允许按原操作查证", async () => {
  for (const send of [
    async () => ({ ...result, taskId: "other" }),
    async () => {
      throw Error("lost");
    },
  ]) {
    assert.equal(await sendOnce(operation, async () => {}, send), null);
  }
  const query = {
    status: "succeeded",
    action: "decideTask",
    operationId: "op",
    contractVersion: operation.contractVersion,
    result,
  };
  assert.match(receipt(query, operation, true), /下一位/);
  const rejected = (code) =>
    receipt(
      { ...query, status: "rejected", result: undefined, error: { code } },
      operation,
      true,
    );
  assert.match(rejected("TASK_NOT_ACTIVE"), /任务已失效/);
  assert.doesNotMatch(rejected("UNKNOWN_CODE"), /UNKNOWN_CODE/);
  assert.throws(() => rejected(""));
  for (const invalid of [
    { action: "other" },
    { operationId: "other" },
    { contractVersion: "other" },
    { status: "pending" },
  ]) {
    assert.throws(() => receipt({ ...query, ...invalid }, operation, true));
  }
  assert.throws(() =>
    receipt({ ...result, applicationRevision: 3 }, operation),
  );
  assert.equal(
    receipt(
      { ...result, result: "rejected", applicationStatus: "rejected" },
      prepare(target, 3, "驳回", "请补充", "op"),
    ),
    "申请已驳回",
  );
});

import { createRecovery } from "../src/features/recovery.ts";

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("未知结果按 2、5、15 秒补查，服务正常时停下，手动可再查", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const worker = createRecovery(
    async () => {
      calls++;
      throw new Error("pending");
    },
    assert.fail,
    true,
    async () => true,
  );
  await worker.wake();
  for (const ms of [2000, 5000, 15000]) {
    const before = calls;
    t.mock.timers.tick(ms - 1);
    assert.equal(calls, before);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, before + 1);
  }
  t.mock.timers.tick(60000);
  assert.equal(calls, 4);
  await worker.wake();
  assert.equal(calls, 5);
  worker.stop();
});

test("重连与手动触发合并，退出后丢弃迟到响应", async () => {
  let calls = 0;
  let applied = 0;
  const waiting = Promise.withResolvers();
  const worker = createRecovery(
    async () => {
      calls++;
      return waiting.promise;
    },
    async () => {
      applied++;
    },
    true,
    async () => true,
  );
  const first = worker.wake();
  await worker.wake();
  assert.equal(calls, 1);
  worker.stop();
  waiting.resolve("ok");
  await first;
  assert.equal(applied, 0);
});

test("后台暂停，前台恢复，清理失败仅重试清理", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let cleanup = 0;
  const worker = createRecovery(
    async () => {
      calls++;
      return "ok";
    },
    async () => {
      if (++cleanup === 1) throw new Error("busy");
    },
    true,
    async () => true,
  );
  await worker.wake();
  worker.foreground(false);
  t.mock.timers.tick(60000);
  assert.equal(cleanup, 1);
  worker.foreground(true);
  await flush();
  await worker.wake();
  assert.deepEqual([calls, cleanup], [1, 2]);
});

test("隧道中断超过退避窗口后，服务恢复触发原操作查询", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let online = false;
  let calls = 0;
  let applied = 0;
  const worker = createRecovery(
    async () => {
      calls++;
      if (!online) throw new Error("offline");
      return "ok";
    },
    async () => {
      applied++;
    },
    true,
    async () => online,
  );
  await worker.wake();
  for (const ms of [2000, 5000, 15000, 15000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.equal(calls, 4);
  online = true;
  t.mock.timers.tick(15000);
  await flush();
  assert.deepEqual([calls, applied], [5, 1]);
});

test("只有同编号的未决状态允许提出终结，保留原始审批命令", () => {
  const p = prepare(target, 3, "驳回", "  补充报价  ", "op");
  const state = {
    operationId: p.operationId,
    contractVersion: p.contractVersion,
    status: "pending",
  };
  assert.equal(unresolved({ operationId: "op", status: "unknown" }, p), true);
  assert.equal(unresolved(state, p), true);
  for (const patch of [
    { operationId: "other" },
    { contractVersion: "old" },
    { result: {} },
    { status: "succeeded" },
  ]) {
    assert.equal(unresolved({ ...state, ...patch }, p), false);
  }
  assert.deepEqual(finalizeRequest(p), {
    confirmed: true,
    contractVersion: p.contractVersion,
    command: p.command,
  });
  assert.equal(finalizeRequest(p).command.opinion, "补充报价");
  assert.throws(() => finalizeRequest({ ...p, taskId: "other" }));
  assert.throws(() => receipt(state, p, true));
  const done = { ...state, status: "finalized" };
  assert.match(receipt(done, p, true), /未执行/);
  for (const patch of [
    { operationId: "other" },
    { contractVersion: "old" },
    { result: {} },
  ]) {
    assert.throws(() => receipt({ ...done, ...patch }, p, true));
  }
});

test("终结响应丢失仅查原编号，禁止双击重发", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let writes = 0,
    reads = 0;
  const applied = [];
  const worker = createRecovery(
    async () => {
      reads++;
      return "finalized";
    },
    async (result) => {
      applied.push(result);
    },
    true,
    async () => true,
  );
  const send = async () => {
    writes++;
    throw Error("offline");
  };
  await Promise.all([worker.finalize(send), worker.finalize(send)]);
  assert.deepEqual([writes, reads, applied.length], [1, 0, 0]);
  t.mock.timers.tick(2000);
  await flush();
  await worker.finalize(send);
  assert.deepEqual([writes, reads, applied], [1, 1, ["finalized"]]);
});

test("终结前原操作已完成，按原审批结果处理并停止补查", async () => {
  const applied = [];
  const worker = createRecovery(
    assert.fail,
    async (value) => {
      applied.push(value);
    },
    true,
    async () => true,
  );
  const response = {
    operationId: "op",
    contractVersion: operation.contractVersion,
    status: "succeeded",
    action: "decideTask",
    result,
  };
  await worker.finalize(async () => receipt(response, operation, true));
  await worker.wake();
  assert.equal(applied.length, 1);
  assert.match(applied[0], /下一位/);
});

import { parseNotificationPage } from "../../packages/flowline-core/src/notifications.ts";

test("消息列表核对分页、事件、跳转标识和未读数", () => {
  const id = "77777777-7777-4777-8777-777777777777";
  const item = {
    id,
    taskId: id,
    applicationId: id,
    readAt: null,
    occurredAt: "2026-12-17T00:00:00Z",
    eventType: "task.activated",
  };
  const page = {
    items: [item],
    page: 1,
    pageSize: 10,
    total: 1,
    unreadCount: 1,
  };
  assert.deepEqual(parseNotificationPage(page, 1, 10), page);
  assert.throws(() => parseNotificationPage(page, 2, 10));
  assert.throws(() =>
    parseNotificationPage({ ...page, unreadCount: -1 }, 1, 10),
  );
  for (const patch of [
    { taskId: "../tasks" },
    { applicationId: "" },
    { eventType: "other" },
    { readAt: "invalid" },
  ]) {
    assert.throws(() =>
      parseNotificationPage({ ...page, items: [{ ...item, ...patch }] }, 1, 10),
    );
  }
});

test("消息只提供定位信息，旧任务、结果通知和他人任务不能审批", () => {
  const task = {
    id: "t",
    applicationId: "a",
    approverId: "manager",
    status: "todo",
  };
  const data = {
    application: {
      id: "a",
      applicationNo: "CG01",
      status: "pending",
      revision: 1,
      amountCents: 100,
      title: "设备",
      applicant: { id: "buyer", name: "申请人", department: "采购部" },
    },
    tasks: [task],
    values: {
      lines: [
        {
          quantity: 1,
          unitPriceCents: 100,
          subtotalCents: 100,
          name: "设备",
          unit: "件",
        },
      ],
      purpose: "测试",
      needDate: "2026-12-31",
    },
    approvalSteps: [
      {
        name: "初审",
        approver: { id: "manager", name: "主管" },
        taskId: "t",
        state: "active",
      },
    ],
  };
  const link = { taskId: "t", applicationId: "a", notification: "task" };
  assert.equal(detail(data, link, "manager").number, "CG01");
  assert.equal(detail(data, link, "manager").canDecide, true);
  assert.throws(() => detail(data, link, "other"));
  assert.throws(() => detail(data, { ...link, taskId: "wrong" }, "manager"));
  assert.throws(() =>
    detail(data, { ...link, applicationId: "wrong" }, "manager"),
  );
  const own = {
    applicationId: "a",
    number: "CG01",
    taskId: "",
    personal: true,
  };
  assert.equal(detail(data, own, "buyer").canDecide, false);
  assert.throws(() => detail(data, own, "manager"));
  task.status = "done";
  data.application.status = "approved";
  data.approvalSteps[0].state = "approved";
  assert.equal(detail(data, link, "manager").canDecide, false);
  const resultLink = { ...link, notification: "result" };
  assert.equal(detail(data, resultLink, "buyer").canDecide, false);
  assert.throws(() => detail(data, resultLink, "other"));
});

test("工作台与申请分页校验归属，空金额的草稿不作零元处理", () => {
  const draft = {
    id: "draft-1",
    applicant: { id: "buyer" },
    status: "draft",
    amountCents: null,
    applicationNo: "CG02",
    title: "",
  };
  const dashboard = {
    myApplicationCount: 1,
    myDraftCount: 1,
    myPendingCount: 0,
    myTodoCount: 0,
    myDoneCount: 0,
    recentApplications: [draft],
    todoTasks: [],
  };
  assert.equal(parseDashboard(dashboard, "buyer").recent[0].cents, null);
  assert.throws(() => parseDashboard(dashboard, "other"));
  const page = { items: [draft], total: 1, page: 1, pageSize: 10 };
  assert.equal(
    parseApplications(page, "buyer", 1, 10).items[0].title,
    "未命名草稿",
  );
  assert.throws(() => parseApplications(page, "other", 1, 10));
  assert.throws(() =>
    parseApplications(
      { ...page, items: [{ ...draft, status: "pending" }] },
      "buyer",
      1,
      10,
    ),
  );
});

test("工作台和审批列表将分转换为元并保留两位小数", () => {
  assert.equal(formatAmount(256100), "¥2,561.00");
  assert.equal(formatAmount(1), "¥0.01");
  assert.equal(formatAmount(null), "金额待填");
});
