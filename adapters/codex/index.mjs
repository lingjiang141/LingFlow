import { prepareAppTools } from "./rpc.mjs";
import { standbyMs, threadIdPattern } from "./protocol.mjs";
import { wakeGeneration } from "../../src/wake-state.mjs";

const marker = (id, generation) => `LingFlow 投递编号：${id}/${generation}`;
const status = thread => typeof thread?.status === "string" ? thread.status : thread?.status?.type;
const loggedInput = (turns, token) => turns?.some(turn => turn.items?.some(item =>
  item.type === "userMessage" && item.content?.some(part => part.type === "text" && part.text.endsWith("\n" + token))));

export function createCodexAdapter(workflow, { appToolsFactory, pollMs = 2500 } = {}) {
  const locked = new Set();
  const confirmed = new Map();
  const diagnostics = new Map();
  const waiting = new Set();
  let link, ticking, timer, enabled = false, refreshPending = false, closed = false;

  function attach({ pipe, runtime, resources }, signal) {
    if (closed) throw Error("LingFlow 正在关闭");
    if (!link || link.pipe !== pipe) {
      const desktop = { pipe, runtime, resources };
      const start = appToolsFactory ? () => appToolsFactory(desktop) : prepareAppTools(desktop);
      link?.client?.close();
      link = { pipe, start, users: 0 };
    }
    link.seenAt = Date.now();
    // Only background requests opt into waiting. Tool calls and older bridges
    // always need an immediate reply.
    if (enabled || !signal || signal.aborted) return {};
    const desktop = link;
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        waiting.delete(finish);
        signal.removeEventListener("abort", finish);
        if (!signal.aborted) desktop.seenAt = Date.now();
        resolve({});
      };
      const timeout = setTimeout(finish, standbyMs);
      timeout.unref();
      waiting.add(finish);
      signal.addEventListener("abort", finish);
    });
  }

  function clientFor(desktop) {
    if (closed) throw Error("LingFlow 正在关闭");
    if (!desktop.client || desktop.client.closed) desktop.client = desktop.start();
    return desktop.client;
  }

  function releaseIdle(desktop) {
    if (!enabled && desktop?.client && !desktop.users) {
      desktop.client.close();
      desktop.client = undefined;
    }
  }

  async function withClient(run) {
    const desktop = link;
    desktop.users++;
    try { return await run(clientFor(desktop)); }
    finally {
      desktop.users--;
      releaseIdle(desktop);
    }
  }

  async function read(client, sessionId, includeTurns) {
    if (!threadIdPattern.test(sessionId ?? "")) throw Error("无效的 Codex 对话 ID");
    const result = await client.read(sessionId, includeTurns);
    if (result?.thread?.id !== sessionId || result.thread.kind !== "codex" || result.thread.hostId !== "local")
      throw Error("请选择本机 Codex App 的原对话");
    return result;
  }

  async function command(action, body) {
    if (!link) throw Error("请在本机 Codex App 安装 LingFlow 桥接");
    const { sessionId } = body;
    if (body.pipe !== link.pipe) throw Error("Codex App 已重新连接，请在当前对话重试");
    if (action === "catalog" || action === "request") {
      const { thread } = await withClient(client => read(client, sessionId));
      return action === "catalog" ? workflow.catalog("codex", thread.cwd) :
        workflow.request({ roleId: body.roleId, sessionId, cwd: thread.cwd }, "codex");
    }
    if (action !== "call") throw Error("未知 Codex 操作");
    const binding = (await workflow.codexBindings()).find(role => role.sessionId === sessionId && role.enabled);
    if (!binding) throw Error("请先在 LingFlow 确认绑定并开启角色");
    const result = await workflow.call(sessionId, body.command, body.args, body.operationId, "codex", "codex-app");
    if (body.command === "inbox" && !result?.error) diagnostics.delete(binding.id);
    return result;
  }

  async function deliver(client, wake, role) {
    if (locked.has(role.id)) return;
    locked.add(role.id);
    try {
      const { thread } = await read(client, role.sessionId);
      if (status(thread) !== "idle" || client !== link?.client) return;
      const generation = wakeGeneration(wake);
      const claim = await workflow.claimCodexWake(wake.id, role.sessionId, generation);
      if (claim === "obsolete") return;
      const token = marker(wake.id, generation);
      if (wake.silent) {
        // The role has no responsibility that requires opening a new App turn.
        confirmed.set(wake.id, { sessionId: role.sessionId, generation });
        return;
      }
      if (claim === "new") {
        const receipt = await client.send(role.sessionId, wake.text + "\n\n" + token);
        if (receipt?.turnId || ["sent", "queued", "accepted"].includes(receipt?.state ?? receipt?.status ?? receipt?.type)) {
          confirmed.set(wake.id, { sessionId: role.sessionId, generation });
          diagnostics.delete(role.id);
          return;
        }
      }
      // An interrupted request is reconciled against App history before any retry.
      const { turns } = await read(client, role.sessionId, true);
      if (!loggedInput(turns, token)) {
        diagnostics.set(role.id, "Codex App 投递待核对。可在原对话用 lingflow_team 读取 inbox。");
        return;
      }
      confirmed.set(wake.id, { sessionId: role.sessionId, generation });
      diagnostics.delete(role.id);
    } catch {
      diagnostics.set(role.id, "Codex App 投递待核对。可在原对话用 lingflow_team 读取 inbox。");
    } finally {
      locked.delete(role.id);
    }
  }

  async function sample(client, roles) {
    const sessions = await Promise.all(roles.map(async role => {
      try {
        const { thread } = await read(client, role.sessionId);
        const observed = status(thread);
        if (["idle", "active"].includes(observed)) return { id: role.sessionId,
          state: observed === "idle" ? "idle" : "running", pending: 0, jobs: 0, toolsVersion: "codex-app" };
      } catch { /* The original App conversation is offline. */ }
    }));
    return sessions.filter(Boolean);
  }

  async function tick() {
    const roles = await workflow.codexBindings();
    if (closed) return;
    // A delivery may have completed just before the last role was paused.
    for (const [id, receipt] of confirmed) {
      await workflow.acknowledge(id, receipt.sessionId, "codex", receipt);
      confirmed.delete(id);
    }
    if (closed) return;
    const active = roles.some(role => role.enabled);
    if (active !== enabled) {
      enabled = active;
      schedule();
      if (enabled) for (const resume of waiting) resume();
      else releaseIdle(link);
    }
    if (!enabled) return;
    const client = link && Date.now() - link.seenAt < 20000 ? clientFor(link) : null;
    const sessions = client ? await sample(client, roles) : [];
    const { deliveries } = await workflow.heartbeat(sessions, Date.now(), "codex");
    if (!client || client !== link?.client || closed) return;
    const bySession = new Map(roles.filter(role => role.enabled).map(role => [role.sessionId, role]));
    await Promise.all(deliveries.filter(wake => bySession.has(wake.sessionId))
      .map(wake => deliver(client, wake, bySession.get(wake.sessionId))));
  }

  function poll(refresh = false) {
    if (closed) return;
    if (ticking) {
      if (refresh) refreshPending = true;
      return;
    }
    ticking = tick().catch(error => console.error("LingFlow Codex：", error.message))
      .finally(() => {
        ticking = undefined;
        if (refreshPending) {
          refreshPending = false;
          poll();
        }
      });
  }

  function schedule() {
    clearInterval(timer);
    // UI changes trigger an immediate refresh. The fallback catches writes
    // that completed after their UI request timed out.
    timer = setInterval(poll, enabled ? pollMs : 30000);
    timer.unref();
  }
  schedule();
  poll();
  return {
    attach,
    command,
    diagnostic: roleId => diagnostics.get(roleId),
    diagnostics: () => [...diagnostics],
    async navigateApproval(args,key) {
      if (!link) throw Error("Codex App 尚未连接。请用待办中的原会话链接前往确认。");
      return withClient(async client=>{
        const target=await workflow.approvalTarget(args);
        if (target.key!==key || target.provider!=="codex") throw Error("执行会话已变");
        await read(client,target.sessionId);
        if ((await workflow.approvalTarget(args)).key!==key) throw Error("原票已变化，请刷新后核对");
        if (!client.navigate) throw Error("当前 Codex App 不支持导航，请使用原会话链接");
        await client.navigate(target.sessionId);
        return {opened:true};
      });
    },
    async withRoleAction(command, roleId, run) {
      if (!["enable", "unbindRole", "archiveRole"].includes(command) || typeof roleId !== "string") return run();
      const roles = await workflow.codexBindings();
      const role = roles.find(role => role.id === roleId);
      if (!role) return run();
      if (locked.has(roleId)) throw Error("正在核对 Codex App 投递，请稍后重试");
      locked.add(roleId);
      try {
        if (command !== "enable" && link) {
          const standby = !roles.some(item => item.enabled);
          const sessions = await withClient(client => sample(client, standby ? roles : [role]));
          if (sessions.some(item => item.id === role.sessionId && item.state === "running"))
            throw Error("请等待原 Codex App 对话的回合结束");
          // A paused conversation may have finished since its last heartbeat.
          if (standby && sessions.length) await workflow.heartbeat(sessions, Date.now(), "codex");
        }
        const result = await run();
        if (command === "unbindRole" && result.sessionId === null || command === "archiveRole" && result.archived)
          diagnostics.delete(roleId);
        return result;
      } finally {
        locked.delete(roleId);
        poll(true);
      }
    },
    async close() {
      closed = true;
      clearInterval(timer);
      for (const resume of waiting) resume();
      link?.client?.close();
      await ticking;
    },
  };
}
