import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { createRelay } from "./relay.mjs";
import { parseCommandRequest, objectCommandExamples } from "../../src/command-arguments.mjs";
import { activeDshJobs, createDshTelemetry, pendingQuestionText } from "./telemetry.mjs";
import { commandTimeout, commandTimeoutResult, executionPolicy } from "../../src/execution-policy.mjs";
import { installedToolsVersion } from "./tool-registration.mjs";
import { createToolWatchdog } from "./tool-watchdog.mjs";
import { createControllerWaitPolicy } from "./controller-wait-policy.mjs";

export const name = "lingflow-dsh";
export const inject = ["tools", "agents", "sessionController", "jobs"];
const defaultRetryCodes = ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"];
function usesDefaultRetryCodes(policy) {
  const codes = policy?.retryableCodes;
  return policy?.mode === "normal" && policy.maxRetries > 0 && Array.isArray(codes) &&
    codes.length === defaultRetryCodes.length && defaultRetryCodes.every(code => codes.includes(code));
}
export async function apply(ctx, config) {
  const { defineTool } = await import(pathToFileURL(config.toolsModule));
  const connection = JSON.parse(
    readFileSync(path.join(config.dataDir, "config.json"), "utf8"),
  );
  const origin = `http://127.0.0.1:${connection.port}`;
  const defaults = executionPolicy(connection.execution);
  const abort = new AbortController();
  const health = (error = null) => {
    const file = path.join(config.dataDir, "dsh-status.json");
    try {
      writeFileSync(
        file + ".tmp",
        JSON.stringify({
          loaded: true,
          at: Date.now(),
          error,
          tools: ["lingflow_connect", "lingflow_team"],
          installedToolsVersion,
          sessions: watchdog.statuses(),
          toolsReinstalls: watchdog.history(),
        }),
      );
      renameSync(file + ".tmp", file);
    } catch {
      // Status telemetry must never interrupt session work.
    }
  };
  const api = async (action, body, timeoutMs = defaults.timeouts.lightMs) => {
    const response = await fetch(origin + "/api/bridge/" + action, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + connection.bridgeToken,
        "X-LingFlow-Client": "dsh-adapter",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]),
    });
    const value = await response.json();
    if (!response.ok) throw Error((value.code ? "[" + value.code + "] " : "") + (value.error || "LingFlow 请求失败") + (value.violations ? "\n" + JSON.stringify(value.violations) : "") +
      (value.nextAction || value.unownedWrites || value.blockers || value.rejected ? "\n" + JSON.stringify({
        nextAction: value.nextAction, unownedWrites: value.unownedWrites, blockers: value.blockers, rejected: value.rejected,
      }) : ""));
    return value;
  };
  let heartbeatBusy = false;
  let turnEndPending = false;
  const waitPolicy = createControllerWaitPolicy(ctx);
  const observe = createDshTelemetry(ctx, (session) => {
    if (turnEndPending || abort.signal.aborted) return;
    if (!ctx.agents.list().some(agent => agent.session === session && waitPolicy.isController(agent))) return;
    turnEndPending = true;
    setImmediate(runHeartbeat);
  });
  const relay = createRelay({
    file: path.join(config.dataDir, "dsh-admissions.json"),
    agents: ctx.agents,
    controller: ctx.sessionController,
    activeJobs: (agent) => activeDshJobs(agent, ctx),
    observe,
    api,
    signal: abort.signal,
    ensureTools: agent => watchdog.ensure(agent),
  });
  const output = {
    schema: { type: "json" },
    render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
  };
  const definitions = [
    defineTool({
      name: "lingflow_connect",
      description:
        "列出 LingFlow 项目角色；指定 roleId 后请求绑定当前真实会话。用户在独立窗口确认并手动开启。",
      parameters: { roleId: { type: "string" } },
      output,
      async execute(args, exec) {
        if (!exec.agent) throw Error("需要 DSH 会话");
        return args.roleId
          ? api("request", {
              roleId: args.roleId,
              sessionId: exec.agent.id,
              cwd: exec.agent.session.header.cwd,
            })
          : api("catalog", {});
      },
    }),
    defineTool({
      name: "lingflow_team",
      description:
        "LingFlow 快速工作流。guide 获取参数，inbox 读待办，context 读角色，inspect 读原票。主控 approve、新票及补票先 schema 查 saveTicket 并用 saveTicket 预检保存、planIntake、dispatchPlan、reviseSchedule、unblock、check，逐票 summarize 保存步骤，全部就绪后用 roundAcceptance 给用户一份清单，通过后 closeRound。只读票可 dispatch。开发 registerChecks（新票级选项）、check、report、yieldForSchedule，审查 review。成员需裁决时用 question 在原票向主控提问，阻塞时加 blocking:true，确认入库后无事即结束回合。主控用 message 和 roleId 向本项目成员发消息；回复引用本人收到的消息或可追溯发件人的通知。监管沿监管消息沟通。inbox 收新消息，messages 查询本人频道。后台作业用 checkStatus/checkEvidence，写操作使用稳定 operationId。\n最小参数形状示例（仍须满足原契约）：\n" + objectCommandExamples,
      parameters: {
        command: { type: "string", required: true },
        args: { type: "json", description: "将命令参数直接写成 JSON 对象，例如 {\"taskId\":\"<uuid>\"}。无参数时可省略 args。operationId 放在与 command 同一层。" },
        operationId: { type: "string" },
      },
      output,
      async execute(args, exec) {
        if (!exec.agent) throw Error("需要 DSH 会话");
        const parsed = parseCommandRequest(args);
        if (parsed.error) return parsed;
        const parameters = parsed.args;
        const request = {
          sessionId: exec.agent.id,
          command: args.command,
          args: parameters,
          operationId: args.operationId,
        };
        const started = performance.now();
        const { timeoutMs } = await api("policy", { sessionId: request.sessionId, command: request.command }).catch(() => ({}));
        const budget = Math.max(100, Number.isSafeInteger(timeoutMs) ? timeoutMs : commandTimeout(request.command, defaults));
        try {
          const result = await api("call", request, budget + 500);
          return parsed.warnings.length && result && typeof result === "object" && !Array.isArray(result)
            ? { ...result, warnings: [...(result.warnings ?? []), ...parsed.warnings] } : result;
        } catch (error) {
          if (error.name !== "TimeoutError" && error.name !== "AbortError") throw error;
          const timeout = commandTimeoutResult(request, Math.round(performance.now() - started));
          if (!args.operationId || abort.signal.aborted) return timeout;
          const receipt = await api("call", {
            sessionId: exec.agent.id, command: "operation", args: { id: args.operationId },
          }).catch(() => null);
          if (receipt?.state === "stored") return { ...receipt.result, recoveredOperationId: args.operationId };
          return {
            ...timeout,
            receiptState: receipt?.state ?? "unavailable",
            message: timeout.next,
          };
        }
      },
    }),
  ];
  let bindingsRequest;
  let memberTasks = new Map();
  const bindings = () => bindingsRequest ??= api("bindings", {}).then(({ sessions, activeSessions, controllerSessions = [], memberBindings = [] }) => {
    memberTasks = new Map(memberBindings.map(member => [member.sessionId, member.taskId]));
    waitPolicy.update(controllerSessions, ctx.agents.list(), memberTasks.keys());
    return activeSessions ?? sessions;
  }).finally(() => { bindingsRequest = undefined; });
  ctx.on("agent/request-error", async (request, next) => {
    const policy = request.retryPolicy;
    const code = request.failure?.code;
    if (!request.agent || request.signal?.aborted || abort.signal.aborted || !usesDefaultRetryCodes(policy) ||
        (code !== "MALFORMED_RESPONSE" && !defaultRetryCodes.includes(code))) return next();
    const fresh = await bindings().catch(() => null);
    if (!fresh || request.signal?.aborted || abort.signal.aborted ||
        !(waitPolicy.isController(request.agent) || memberTasks.has(request.agent.id))) return next();
    // DSH keys the per-step retry budget by policy, including its code list.
    // Use the same key for every eligible failure and let the host count and back off.
    request.retryPolicy = { ...policy, retryableCodes: [...policy.retryableCodes, "MALFORMED_RESPONSE"] };
    try { return await next(); }
    finally { request.retryPolicy = policy; }
  }, { prepend: true });
  const watchdog = createToolWatchdog({ ctx, definitions, bindings });
  const install = agent => {
    const installed = watchdog.ensure(agent);
    waitPolicy.ensure(agent);
    return installed;
  };
  ctx.on("tools/pre-execute", async ({ agent, name, callId, arguments: args }, next) => {
    // A stale tool proposal can arrive just after binding, before the bridge heartbeat.
    if (!agent || (name !== "wait_agent" && name !== "ask_user_question")) return next();
    const fresh = await bindings().catch(() => null);
    const denial = waitPolicy.memberDenial(agent, name);
    if (!denial) return next();
    const taskId = fresh && memberTasks.get(agent.id);
    const text = name === "ask_user_question" && pendingQuestionText(args);
    if (!taskId || !text || !callId) return { kind: "deny", ...denial };
    const operationId = "dsh-question-" + createHash("sha256").update(JSON.stringify([agent.id, callId])).digest("hex");
    try {
      const receipt = await api("call", { sessionId: agent.id, command: "question", operationId,
        args: { taskId, text, blocking: true, fromHostQuestion: true } });
      if (receipt.state === "stored" && receipt.questionId)
        return { kind: "deny", ...denial, reason: `问题已转交本项目主控（questionId=${receipt.questionId}）。无独立事项就结束本轮，答复将回到原票。` };
    } catch {
      return { kind: "deny", ...denial, reason: `先用 lingflow_team 的 operation 查询 ${operationId} 的回执。${denial.reason}` };
    }
    return { kind: "deny", ...denial };
  });
  ctx.on("agent/created", ({ agent }) => install(agent));
  ctx.on("agent/status", ({ agent }) => install(agent));
  ctx.on("agent/pre-step", (step, next) => {
    const { agent } = step;
    if (!install(agent)) throw Error("bridge-tools-missing：LingFlow 工具无法注册，请检查桥接状态");
    if (waitPolicy.shouldYield(step)) return { kind: "reject" };
    return next?.();
  });
  let lastError = "";
  const deliveryErrors = new Set();
  const toolHealth = new Map();
  for (const agent of ctx.agents.list()) install(agent);
  await watchdog.sweep().catch(error => ctx.logger?.("lingflow").warn(error.message));
  health();
  async function runHeartbeat() {
    if (heartbeatBusy || abort.signal.aborted) return;
    heartbeatBusy = true;
    turnEndPending = false;
    try {
      const diagnostics = relay.diagnostics();
      const agents = await watchdog.sweep();
      const repairs = watchdog.repairs();
      const sessions = agents.map((a) => ({
        id: a.id,
        state: a.status,
        pending:
          (a.inbox?.nextTurn?.length ?? 1) + (a.inbox?.nextStep?.length ?? 1),
        ...relay.pendingInput(a),
        jobs: activeDshJobs(a, ctx),
        telemetry: observe(a),
        toolsVersion: installedToolsVersion,
        toolsMissing: watchdog.statuses().find(status => status.sessionId === a.id)?.toolsMissing ?? [],
        toolsReinstall: repairs.find(event => event.sessionId === a.id),
        toolHealthSupported: true,
        toolHealthCheck: toolHealth.get(a.id),
        deliveryResults: diagnostics.filter((d) => d.id.startsWith(a.id + ":")).slice(-30)
          .map(({ id, state, reason, attempt, generation, at, outcomes }) => ({
            wakeId: id.slice(a.id.length + 1), state, reason, attempt, generation, at, outcomes,
          })),
      }));
      for (const status of watchdog.statuses()) if (!sessions.some(session => session.id === status.sessionId))
        sessions.push({ id: status.sessionId, state: "offline", pending: 1, jobs: null, toolsMissing: status.toolsMissing,
          toolsReinstall: repairs.find(event => event.sessionId === status.sessionId) });
      const response = await api("heartbeat", { sessions });
      watchdog.acknowledge(repairs);
      toolHealth.clear();
      for (const request of response.toolHealthChecks ?? []) {
        const agent = agents.find(agent => agent.id === request.sessionId);
        if (agent) toolHealth.set(agent.id, { id: request.id, ok: watchdog.ensure(agent) });
      }
      void relay.accept(response.deliveries).catch((error) => {
        if (!abort.signal.aborted && !deliveryErrors.has(error.message)) {
          if (deliveryErrors.size >= 32) deliveryErrors.clear();
          deliveryErrors.add(error.message);
          ctx.logger("lingflow").warn(error.message);
        }
      });
      lastError = "";
      health();
    } catch (error) {
      if (!abort.signal.aborted && lastError !== error.message) {
        ctx.logger("lingflow").warn(error.message);
        lastError = error.message;
        health("服务连接或投递暂不可用，请检查 LingFlow");
      }
    } finally {
      heartbeatBusy = false;
      if (turnEndPending) setImmediate(runHeartbeat);
    }
  }
  const timer = setInterval(runHeartbeat, 2000);
  ctx.effect(() => () => {
    clearInterval(timer);
    watchdog.dispose();
    waitPolicy.dispose();
    abort.abort();
  });
}
