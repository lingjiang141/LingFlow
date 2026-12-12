import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { apply } from "../adapters/dsh/index.mjs";
import { Workflow } from "../src/workflow.mjs";
import { createControllerWaitPolicy } from "../adapters/dsh/controller-wait-policy.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

test("bridge distinguishes enabled DSH work members, controllers and human-facing sessions", () => {
  const roles = [
    { kind: "controller", sessionId: "lead", enabled: true },
    { kind: "controller", sessionId: "disabled" },
    { kind: "controller", sessionId: "codex", enabled: true, provider: "codex" },
    { kind: "controller", sessionId: "archived", enabled: true, archivedAt: 1 },
    { kind: "developer", sessionId: "dev", enabled: true },
    { kind: "reviewer", sessionId: "review", enabled: true },
    { kind: "supervisor", sessionId: "supervisor", enabled: true },
    { kind: "developer", sessionId: "paused", enabled: false },
  ];
  const wf = new Workflow({ bindings: () => ({ roles, activeTasks: [] }) }, { readOnly: true });
  assert.deepEqual(wf.bridgeBindings(), { sessions: ["lead", "disabled", "dev", "review", "supervisor", "paused"],
    activeSessions: ["lead", "dev", "review", "supervisor"],
    controllerSessions: ["lead"], memberBindings: [{ sessionId: "dev", taskId: null }, { sessionId: "review", taskId: null }] });
});

test("older hosts tolerate partial policy support", () => {
  const dev = { id: "dev", ctx: { tools: { get: () => true } }, session: {} };
  for (const tools of [undefined, {}, { get: () => undefined }]) {
    const policy = createControllerWaitPolicy({ on() {}, tools });
    policy.update([], [dev], [dev.id]);
    policy.ensure(dev);
    policy.dispose();
  }
});

test("controller wait is hidden and blocked, and a wait-only step yields without dropping input", async t => {
  const project = await fixture(t);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lingflow-wait-policy-"));
  const toolsModule = path.join(dataDir, "define-tool.mjs");
  const cleanup = [], hooks = new Map(), denials = new Set();
  const createAgent = (id) => {
    const definitions = new Map();
    const restrictions = new Set();
    return { id, session: {}, inbox: { nextStep: [], nextTurn: [] }, restrictions,
      ctx: { tools: {
        register(def) { definitions.set(def.name, def); return () => definitions.delete(def.name); },
        get(name) { return definitions.get(name); },
        restrict({ deny }) {
          for (const name of deny) restrictions.add(name);
          return () => { for (const name of deny) restrictions.delete(name); };
        },
      } },
    };
  };
  const lead = createAgent("lead"), dev = createAgent("dev"), other = createAgent("other");
  const agents = [lead, dev, other];
  let controllers = [lead.id];
  let members = [{ sessionId: dev.id, taskId: project.taskId }];
  const forwarded = [];
  let available = true;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/call")) {
      const request = JSON.parse(options.body);
      forwarded.push(request);
      assert.equal(request.sessionId, dev.id);
      return Response.json(project.call("Dev", request.command, request.args, request.operationId));
    }
    assert.ok(url.endsWith("/bindings"), url);
    if (!available) return Response.json({ error: "offline" }, { status: 503 });
    return Response.json({ sessions: [lead.id, dev.id, ...controllers], controllerSessions: controllers, memberBindings: members });
  });
  writeFileSync(toolsModule, "export const defineTool = (definition) => definition;");
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ port: 1, bridgeToken: "fixture" }));
  t.after(() => {
    cleanup.reverse().forEach(dispose => dispose());
    rmSync(dataDir, { recursive: true, force: true });
  });
  await apply({
    agents: { list: () => agents }, sessionController: {},
    tools: { get: name => ["wait_agent", "ask_user_question"].includes(name), guard: fn => { denials.add(fn); return () => denials.delete(fn); } },
    logger: () => ({ warn() {} }),
    on(event, listener) { hooks.set(event, [...(hooks.get(event) ?? []), listener]); },
    effect(setup) { const dispose = setup(); if (typeof dispose === "function") cleanup.push(dispose); },
  }, { toolsModule, dataDir });
  const guarded = (agent, name) => [...denials].map(guard => guard({ agent, name })).find(Boolean);
  const emit = (session, event) => hooks.get("session/event").forEach(listener => listener(session, event));
  const assistant = (agent, turn, step, ...names) => {
    emit(agent.session, { type: "assistant/message", data: {
      turn, step, message: { content: names.map((name, id) => ({ type: "tool-call", name, id: String(id) })) },
    } });
    for (const [id, name] of names.entries()) {
      if (name === "wait_agent")
        emit(agent.session, { type: "tool/result", data: {
          turn, step, message: { toolCallId: String(id), isError: true }, error: { code: "UNKNOWN_TOOL" },
        } });
    }
  };
  const step = (agent, turn, n, messages = []) => {
    const listeners = hooks.get("agent/pre-step");
    const next = i => i === listeners.length ? { kind: "enter", messages }
      : listeners[i]({ agent, messages, turn, step: n }, () => next(i + 1));
    return next(0);
  };
  const preExecute = (agent, name, extra) => {
    const listeners = hooks.get("tools/pre-execute");
    const next = i => i === listeners.length ? { kind: "allow" }
      : listeners[i]({ agent, name, ...extra }, () => next(i + 1));
    return next(0);
  };
  assert.ok(lead.restrictions.has("wait_agent"));
  assert.deepEqual([...dev.restrictions].sort(), ["ask_user_question", "wait_agent"]);
  assert.equal(other.restrictions.size, 0);
  assert.ok(guarded(lead, "wait_agent"));
  assert.equal(guarded(lead, "ask_user_question"), undefined);
  assert.equal(guarded(other, "ask_user_question"), undefined);
  for (const name of ["ask_user_question", "wait_agent"]) {
    const denial = guarded(dev, name);
    assert.equal(denial.info.code, "LINGFLOW_MEMBER_NO_USER_INPUT");
    assert.match(denial.reason, /lingflow_team.*question.*taskId.*blocking/);
  }
  assert.equal(guarded(other, "wait_agent"), undefined);
  assert.equal(guarded(lead, "lingflow_team"), undefined);
  const call = { callId: "native-question", arguments: { questions: [{ question: "范围按原票吗？" }] } };
  for (let i = 0; i < 2; i++) {
    const redirected = await preExecute(dev, "ask_user_question", call);
    assert.equal(redirected.kind, "deny");
    assert.match(redirected.reason, /已转交.*questionId=/);
  }
  assert.equal(forwarded[0].command, "question");
  assert.deepEqual(forwarded[0].args, { taskId: project.taskId, text: "范围按原票吗？", blocking: true, fromHostQuestion: true });
  assert.deepEqual(forwarded[1], forwarded[0]);
  const received = project.call("Lead", "inbox").notices.filter(n => n.key.startsWith("question:"));
  assert.equal(received.length, 1);
  assert.equal(received[0].taskId, project.taskId);
  assert.match(received[0].summary, /范围按原票吗/);
  assert.equal((await preExecute(other, "ask_user_question", call)).kind, "allow");
  assert.equal((await preExecute(lead, "ask_user_question", call)).kind, "allow");

  assistant(lead, 1, 1, "wait_agent");
  assert.equal((await step(lead, 1, 2)).kind, "reject");
  assert.equal((await step(lead, 1, 2)).kind, "enter", "the matched step is closed once");
  assistant(lead, 1, 3, "wait_agent", "lingflow_team");
  assert.equal((await step(lead, 1, 4)).kind, "enter", "a mixed batch still gets a model response");
  assistant(lead, 1, 5, "wait_agent");
  const human = { source: { kind: "user" } };
  assert.deepEqual(await step(lead, 1, 6, [human]), { kind: "enter", messages: [human] });
  assistant(lead, 1, 6, "wait_agent");
  lead.inbox.nextTurn.push(human);
  assert.equal((await step(lead, 1, 7)).kind, "enter", "queued input stays in the host driver");
  lead.inbox.nextTurn.length = 0;
  assistant(lead, 1, 7, "wait_agent");
  assert.equal((await step(lead, 2, 8)).kind, "enter", "a previous turn never closes a new turn");
  assistant(dev, 1, 1, "wait_agent");
  assert.equal((await step(dev, 1, 2)).kind, "enter");

  available = false;
  await preExecute(lead, "wait_agent");
  assert.ok(guarded(lead, "wait_agent"), "a transient server failure keeps the last known binding");
  available = true;
  controllers = [other.id];
  members = [{ sessionId: lead.id, taskId: null }];
  await preExecute(other, "wait_agent");
  assert.ok(guarded(lead, "ask_user_question"));
  assert.equal(guarded(dev, "ask_user_question"), undefined);
  assert.ok(guarded(other, "wait_agent"), "a stale proposal refreshes current bindings before the guard runs");
  assert.deepEqual([...lead.restrictions].sort(), ["ask_user_question", "wait_agent"]);
  assert.equal(dev.restrictions.size, 0);
  assert.ok(other.restrictions.has("wait_agent"));
  assert.equal((await preExecute(lead, "ask_user_question", call)).kind, "deny");
  assert.equal(forwarded.length, 2, "an unassigned member never forwards into a guessed ticket");
});
