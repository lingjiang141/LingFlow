import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { wakeGeneration } from "../../src/wake-state.mjs";
import { conversationId } from "./client.mjs";

const provider = "antigravity";
const uncertain = "Antigravity 投递待核对。请在原对话用 lingflow_team 读取 inbox。";
const sameRoot = (root, cwd) => root && cwd && path.relative(root, cwd) === "";

export function createAntigravityAdapter(workflow) {
  const tickets = new Map(), activity = new Map(), diagnostics = new Map(), sending = new Map();

  function revoke(sessionId) {
    for (const [key, ticket] of tickets) if (ticket.sessionId === sessionId) tickets.delete(key);
  }

  async function observe({ sessionId, cwd, idle, name, callId }, prepare) {
    if (!conversationId.test(sessionId) || typeof cwd !== "string" || !path.isAbsolute(cwd))
      throw Error("无效的 Antigravity 项目对话");
    if (!prepare && !activity.has(sessionId) &&
        !(await workflow.antigravityBindings()).some(role => role.sessionId === sessionId)) return {};
    cwd = realpathSync(cwd);
    const now = Date.now();
    activity.set(sessionId, { cwd, busy: prepare || !idle, at: now });
    if (!prepare && idle) revoke(sessionId);
    if (!prepare) return {};
    if (!["lingflow_connect", "lingflow_team"].includes(name)) throw Error("未知 LingFlow 工具");
    for (const [key, entry] of tickets) if (entry.until < now) tickets.delete(key);
    const ticket = randomUUID();
    tickets.set(ticket, { name, sessionId, cwd, callId, until: now + 300000 });
    return { ticket };
  }

  async function tool(action, { ticket, roleId, command, args, operationId }) {
    const entry = tickets.get(ticket);
    tickets.delete(ticket);
    if (!entry || entry.until < Date.now() || entry.name !== (action === "connect" ? "lingflow_connect" : "lingflow_team"))
      throw Error("请在 Antigravity App 的原对话重新调用工具");
    const { sessionId, cwd, callId } = entry;
    if (action === "connect") {
      if (!roleId) return { projects: await workflow.catalog(provider, cwd), next: "选择对应成员后提交 roleId。" };
      const request = await workflow.request({ roleId, sessionId, cwd }, provider);
      return { ...request, next: request.effective ? "用 lingflow_team 的 context 读取当前角色职责。" :
        "请在 LingFlow 确认绑定并开启角色，然后在这个对话继续。" };
    }
    const role = (await workflow.antigravityBindings()).find(item => item.sessionId === sessionId && item.enabled);
    if (!role) throw Error("请先在 LingFlow 确认绑定并开启角色");
    if (!sameRoot(role.root, cwd)) throw Error("会话目录与项目不一致");
    const result = await workflow.call(sessionId, command, args, operationId ?? (callId || randomUUID()), provider, "antigravity-app");
    if (command === "inbox" && !result?.error) diagnostics.delete(role.id);
    return result;
  }

  function sessionsFor(roles) {
    return roles.map(role => ({
      id: role.sessionId, state: activity.get(role.sessionId)?.busy ? "running" : "idle",
      pending: 0, jobs: 0, toolsVersion: "antigravity-app",
    }));
  }

  async function heartbeat({ sessions }) {
    if (!Array.isArray(sessions)) throw Error("无效的 Antigravity 会话列表");
    const online = new Set(sessions);
    const roles = await workflow.antigravityBindings();
    const available = roles.filter(role => {
      const state = activity.get(role.sessionId);
      if (state && !sameRoot(role.root, state.cwd)) {
        diagnostics.set(role.id, "Antigravity 会话已切换目录，请回到原项目。");
        return false;
      }
      if (role.enabled && !online.has(role.sessionId)) {
        diagnostics.set(role.id, "无法连接 Antigravity 原对话，请检查插件和会话状态。");
        return false;
      }
      if (diagnostics.get(role.id) !== uncertain) diagnostics.delete(role.id);
      // A paused role is no longer probed by the sidecar, but its last Stop
      // still has to clear a previously reported running turn for unbinding.
      return online.has(role.sessionId) || (!role.enabled && state && !state.busy && Date.now() - state.at < 15000);
    });
    const { deliveries } = await workflow.heartbeat(sessionsFor(available), Date.now(), provider);
    const byId = new Map(available.filter(role => role.enabled).map(role => [role.sessionId, role]));
    return { deliveries: deliveries.flatMap(wake => {
      const role = byId.get(wake.sessionId);
      if (!role || wake.silent || !wake.text || activity.get(wake.sessionId)?.busy) return [];
      return [{ sessionId: role.sessionId, id: wake.id, generation: wakeGeneration(wake), text: wake.text }];
    }) };
  }

  // Hold the role only across the actual host handoff. A lost HTTP response
  // must not send the same generation into the conversation a second time.
  async function claim({ sessionId, id, generation, workspaces, running }) {
    const role = (await workflow.antigravityBindings()).find(item => item.enabled && item.sessionId === sessionId);
    const state = activity.get(sessionId);
    if (!role || sending.has(role.id) || running || state && (state.busy || !sameRoot(role.root, state.cwd))) return { send: false };
    if (workspaces && !workspaces.some(dir => sameRoot(role.root, dir))) {
      diagnostics.set(role.id, "Antigravity 会话已切换目录，请回到原项目。");
      return { send: false };
    }
    const attempt = { id, generation, sessionId };
    sending.set(role.id, attempt);
    try {
      const status = await workflow.claimAntigravityWake(id, sessionId, generation);
      if (status === "claimed") diagnostics.set(role.id, uncertain);
      if (status !== "new") return { send: false };
      attempt.timer = setTimeout(() => {
        sending.delete(role.id);
        diagnostics.set(role.id, uncertain);
      }, 25000).unref();
      return { send: true, roleId: role.id };
    } finally {
      if (!attempt.timer) sending.delete(role.id);
    }
  }

  async function receipt({ roleId, sessionId, id, generation, sent }) {
    const attempt = sending.get(roleId);
    if (!attempt?.timer || attempt.id !== id || attempt.sessionId !== sessionId || attempt.generation !== generation)
      return { state: "obsolete" };
    clearTimeout(attempt.timer);
    try {
      if (sent !== true) {
        diagnostics.set(roleId, uncertain);
        return { state: "unconfirmed" };
      }
      const result = await workflow.acknowledge(id, sessionId, provider, { generation });
      diagnostics.delete(roleId);
      return result;
    } finally { sending.delete(roleId); }
  }

  return {
    diagnostic: id => diagnostics.get(id),
    diagnostics: () => [...diagnostics],
    async command(action, body) {
      if (action === "prepare" || action === "activity") return observe(body, action === "prepare");
      if (action === "connect" || action === "call") return tool(action, body);
      if (action === "bindings") {
        const roles = await workflow.antigravityBindings();
        for (const [id, entry] of activity)
          if (Date.now() - entry.at > 300000 && !roles.some(role => role.sessionId === id)) activity.delete(id);
        return { sessions: roles.filter(role => role.enabled).map(role => role.sessionId) };
      }
      if (action === "heartbeat") return heartbeat(body);
      if (action === "claim") return claim(body);
      if (action === "receipt") return receipt(body);
      throw Error("未知 Antigravity 操作");
    },
    async withRoleAction(command, roleId, run) {
      if (!["enable", "unbindRole", "archiveRole"].includes(command)) return run();
      const roles = await workflow.antigravityBindings();
      const role = roles.find(item => item.id === roleId);
      if (!role) return run();
      if (sending.has(roleId)) throw Error("正在投递 Antigravity 消息，请稍后重试");
      sending.set(roleId, {});
      try {
        if (command !== "enable") {
          const state = activity.get(role.sessionId);
          if (state?.busy) throw Error("请等待原 Antigravity 对话的回合结束");
          // A paused member can finish its last turn after polling stopped.
          if (state && !roles.some(item => item.enabled))
            await workflow.heartbeat(sessionsFor([role]), Date.now(), provider);
        }
        const result = await run();
        if (result.enabled === false || result.archived) revoke(role.sessionId);
        if (result.sessionId === null || result.archived) {
          activity.delete(role.sessionId);
          diagnostics.delete(roleId);
        }
        return result;
      } finally { sending.delete(roleId); }
    },
    close() {
      for (const entry of sending.values()) clearTimeout(entry.timer);
    },
  };
}
