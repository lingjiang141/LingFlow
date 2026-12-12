import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { apply } from "../adapters/dsh/index.mjs";
import { createDshTelemetry } from "../adapters/dsh/telemetry.mjs";

test("the DSH adapter submits a fresh heartbeat on the matched controller turn end", async t => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "turn-end-heartbeat-"));
  const toolsModule = path.join(dataDir, "define-tool.mjs");
  writeFileSync(toolsModule, "export const defineTool = definition => definition;");
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ port: 1, bridgeToken: "fixture" }));
  const listeners = [], events = [], replies = [];
  const agent = { id: "lead", status: "running", inbox: { nextTurn: [], nextStep: [] },
    session: { snapshotEvents: () => events }, ctx: { tools: { register() {} } } };
  t.mock.method(globalThis, "setInterval", () => 0);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/bindings")) return Response.json({ sessions: [agent.id], controllerSessions: [agent.id] });
    assert.ok(url.endsWith("/heartbeat"), url);
    replies.push(JSON.parse(options.body));
    return Response.json({ deliveries: [] });
  });
  await apply({
    agents: { list: () => [agent] }, sessionController: {}, jobs: { list: () => [] },
    on: (name, listener) => { if (name === "session/event") listeners.push(listener); },
    effect: setup => t.after(setup()),
  }, { dataDir, toolsModule });
  const emit = (type, turn) => {
    const event = { type, time: Date.now(), seq: events.length + 1, data: { turn } };
    events.push(event);
    for (const listener of listeners) listener(agent.session, event);
  };
  emit("turn/start", 1);
  emit("turn/end", 0);
  await flush();
  assert.deepEqual(replies, []);
  emit("turn/end", 1);
  agent.status = "idle";
  await flush();
  assert.equal(replies.length, 1);
  const [session] = replies[0].sessions;
  assert.equal(session.state, "idle");
  assert.ok(session.telemetry.turn.endedAt >= session.telemetry.turn.startedAt);
});

test("DSH dispatch timeout checks the original receipt without resubmitting", async (t) => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "dispatch-receipt-"));
  const toolsModule = path.join(dataDir, "define-tool.mjs");
  writeFileSync(toolsModule, "export const defineTool = (definition) => definition;");
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ port: 1, bridgeToken: "fixture" }));
  const definitions = new Map();
  const agent = { id: "fixture-session", ctx: { tools: { register: (def) => definitions.set(def.name, def) } } };
  const requests = [];
  let stored = true;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/bindings")) return Response.json({ sessions: [agent.id] });
    const request = JSON.parse(options.body);
    if (url.endsWith("/policy")) return Response.json({ timeoutMs: 300000 });
    requests.push(request);
    if (request.command === "dispatchPlan") throw new DOMException("timeout", "TimeoutError");
    return Response.json(stored ? { state: "stored", result: { receipt: "accepted", planId: "original" } } : { state: "unknown" });
  });
  const cleanups = [];
  t.after(() => cleanups.reverse().forEach((dispose) => dispose()));
  await apply({
    agents: { list: () => [agent] }, sessionController: {}, on() {},
    effect: (setup) => {
      const dispose = setup();
      if (typeof dispose === "function") cleanups.push(dispose);
    },
  }, { dataDir, toolsModule });
  const team = definitions.get("lingflow_team");
  const command = { command: "dispatchPlan", args: JSON.stringify({ requirementId: "fixture", sources: {}, tickets: [] }), operationId: "stable-dispatch" };
  assert.deepEqual(await team.execute(command, { agent }),
    { receipt: "accepted", planId: "original", recoveredOperationId: command.operationId });
  assert.deepEqual(requests.map(({ command }) => command), ["dispatchPlan", "operation"]);
  assert.deepEqual(requests.at(-1).args, { id: command.operationId });
  requests.length = 0;
  stored = false;
  const unresolved = await team.execute(command, { agent });
  assert.equal(unresolved.state, "unconfirmed");
  assert.equal(unresolved.receiptState, "unknown");
  assert.equal(unresolved.confirmationRequired, false);
  assert.deepEqual(unresolved.nextAction, { command: "operation", args: { id: command.operationId } });
  assert.match(unresolved.message, /原命令、参数和同一 operationId/);
  assert.deepEqual(requests.map(({ command }) => command), ["dispatchPlan", "operation"]);
});

test("long check waits past the former five-second deadline and keeps its operation ID", async (t) => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "check-timeout-"));
  const toolsModule = path.join(dataDir, "define-tool.mjs");
  writeFileSync(toolsModule, "export const defineTool = (definition) => definition;");
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ port: 1, bridgeToken: "fixture" }));
  const definitions = new Map(), cleanup = [];
  const agent = { id: "fixture", ctx: { tools: { register: (tool) => definitions.set(tool.name, tool) } } };
  const deadlines = [];
  let timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => { timeout = ms; return new AbortController().signal; });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/bindings")) return Response.json({ sessions: [agent.id] });
    const body = JSON.parse(options.body);
    if (url.endsWith("/policy")) return Response.json({ timeoutMs: 300000 });
    deadlines.push(timeout);
    assert.equal(body.operationId, "stable-check");
    if (timeout < 17000) throw new DOMException("timeout", "TimeoutError");
    return Response.json({ jobId: "check-job", state: "queued" });
  });
  await apply({ agents: { list: () => [agent] }, sessionController: {}, on() {}, effect: (run) => cleanup.push(run()) }, { dataDir, toolsModule });
  t.after(() => cleanup.forEach((dispose) => typeof dispose === "function" && dispose()));
  const result = await definitions.get("lingflow_team").execute({ command: "check", args: JSON.stringify({ taskId: "fixture", checkId: "focused" }), operationId: "stable-check" }, { agent });
  assert.equal(result.jobId, "check-job");
  assert.equal(deadlines.length, 1);
  assert.ok(deadlines[0] >= 300000);
});

test("the DSH request-error waterfall retries malformed arguments in the same step with the provider budget", async t => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "dsh-request-error-"));
  const toolsModule = path.join(dataDir, "define-tool.mjs");
  writeFileSync(toolsModule, "export const defineTool = value => value;");
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ port: 1, bridgeToken: "fixture" }));
  const agent = { id: "lead", ctx: { tools: { register() {} } } };
  let enabled = ["lead"];
  let reachable = true;
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(url.endsWith("/bindings"));
    if (!reachable) throw Error("fixture offline");
    return Response.json({ sessions: ["lead", "dev", "planner"], controllerSessions: enabled,
      memberBindings: [{ sessionId: "dev", taskId: "task" }, { sessionId: "planner", taskId: null }] });
  });
  t.mock.method(globalThis, "setInterval", () => 0);
  const errors = [], appliedPolicies = [];
  errors.push((event, next) => {
    appliedPolicies.push(event.retryPolicy);
    if (event.retryPolicy?.mode === "normal" && event.retryPolicy.maxRetries && event.retryPolicy.retryableCodes.includes(event.failure.code))
      return { kind: "retry" };
    return next();
  });
  const cleanup = [];
  t.after(() => cleanup.reverse().forEach(dispose => dispose?.()));
  await apply({ agents: { list: () => [agent] }, sessionController: {},
    on(name, fn, options) {
      if (name === "agent/request-error") errors[options === true || options?.prepend ? "unshift" : "push"](fn);
    },
    effect(fn) { cleanup.push(fn()); },
  }, { dataDir, toolsModule });
  const policy = Object.freeze({ mode: "normal", maxRetries: 3, initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1,
    retryableCodes: Object.freeze(["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"]) });
  const dispatch = (code, overrides = {}) => {
    const event = { agent, turn: 269, step: 28, provider: "fixture", signal: new AbortController().signal,
      retryPolicy: policy, failure: { code }, ...overrides };
    const next = i => i === errors.length ? undefined : errors[i](event, () => next(i + 1));
    return next(0);
  };
  const workingArgs = '{"command":"diagnoseTask","args":{"taskId":"fixture"}}';
  for (const broken of ['{"args": "{}, "command": "diagnoseTask"}', workingArgs.slice(0, -1), workingArgs + "}", ',"command":"report"}',
    '{"file_path":"sample.txt"}{"command":"sample"}']) {
    const executed = [];
    for (const raw of [broken, workingArgs]) {
      let args;
      try { args = JSON.parse(raw); }
      catch { assert.deepEqual(await dispatch("MALFORMED_RESPONSE"), { kind: "retry" }); continue; }
      executed.push(args);
    }
    assert.deepEqual(executed, [JSON.parse(workingArgs)]);
  }
  const augmented = appliedPolicies.at(-1);
  assert.deepEqual(augmented, { ...policy, retryableCodes: [...policy.retryableCodes, "MALFORMED_RESPONSE"] });
  assert.deepEqual(await dispatch("TRANSPORT"), { kind: "retry" });
  assert.deepEqual(appliedPolicies.at(-1), augmented, "alternating error codes must share the same native retry counter");
  assert.deepEqual(await dispatch("MALFORMED_RESPONSE", { agent: { id: "dev" } }), { kind: "retry" });
  assert.deepEqual(await dispatch("MALFORMED_RESPONSE", { agent: { id: "planner" } }), { kind: "retry" });
  const custom = { ...policy, retryableCodes: ["MALFORMED_RESPONSE"] };
  assert.deepEqual(await dispatch("MALFORMED_RESPONSE", { retryPolicy: custom }), { kind: "retry" });
  assert.equal(appliedPolicies.at(-1), custom);
  for (const override of [{ agent: { id: "unbound" } }, { retryPolicy: { ...policy, maxRetries: 0 } },
    { retryPolicy: { ...policy, retryableCodes: ["SERVER"] } }, { signal: AbortSignal.abort() }, { retryPolicy: undefined }]) {
    assert.equal(await dispatch("MALFORMED_RESPONSE", override), undefined);
  }
  reachable = false;
  assert.equal(await dispatch("MALFORMED_RESPONSE"), undefined);
  reachable = true;
  enabled = [];
  assert.equal(await dispatch("MALFORMED_RESPONSE"), undefined);
  assert.equal(policy.retryableCodes.includes("MALFORMED_RESPONSE"), false);
});

test("DSH telemetry distinguishes a provider outage from cancellation and permanent failure", () => {
  const listeners = new Map();
  const now = Date.now();
  const session = {
    snapshotEvents: () => [
      { type: "turn/start", seq: 10, time: now - 300 },
      {
        type: "turn/end",
        seq: 11,
        time: now - 200,
        data: {
          reason: {
            kind: "error",
            error: { code: "503", message: "service unavailable" },
          },
        },
      },
    ],
  };
  const agent = { session };
  const observe = createDshTelemetry({
    on: (name, listener) => listeners.set(name, listener),
  });
  assert.equal(observe(agent).turn.outcome, "transient");
  assert.equal(observe(agent).turn.code, "503");
  const event = (type, seq, time, reason) =>
    listeners.get("session/event")(session, {
      type,
      seq,
      time,
      data: { reason },
    });
  event("turn/start", 12, now - 100);
  listeners.get("agent/assistant-stream")({ agent });
  event("turn/end", 13, now - 50, {
    kind: "aborted",
    reason: { kind: "user" },
  });
  assert.equal(observe(agent).turn.outcome, "cancelled");
  event("turn/start", 14, now + 10);
  event("turn/end", 15, now + 20, {
    kind: "provider-error",
    error: { code: "429", message: "insufficient quota" },
  });
  assert.equal(observe(agent).turn.outcome, "failed");
  assert.equal(observe(agent).turn.code, "429");
});
