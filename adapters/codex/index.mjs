import { startAppTools, threadIdPattern } from "./rpc.mjs";
import { wakeGeneration } from "../../src/wake-state.mjs";

const marker = (id, generation) => `LingFlow 投递编号：${id}/${generation}`;
const status = thread => typeof thread?.status === "string" ? thread.status : thread?.status?.type;
const loggedInput = (turns, token) => turns?.some(turn => turn.items?.some(item =>
  item.type === "userMessage" && item.content?.some(part => part.type === "text" && part.text.endsWith("\n" + token))));

export function createCodexAdapter(workflow, { appToolsFactory = startAppTools, pollMs = 2500 } = {}) {
  const locked = new Set();
  const confirmed = new Map();
  const diagnostics = new Map();
  let link, ticking, closed = false;

  function attach(body) {
    if (closed) throw Error("LingFlow 正在关闭");
    if (link?.pipe === body.pipe && !link.client.closed) {
      link.seenAt = Date.now();
      return {};
    }
    const client = appToolsFactory(body);
    link?.client.close();
    link = { pipe: body.pipe, client, seenAt: Date.now() };
    return {};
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
      const { thread } = await read(link.client, sessionId);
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

  async function tick() {
    const roles = await workflow.codexBindings();
    if (closed || !roles.length) return;
    const client = Date.now() - (link?.seenAt ?? 0) < 20000 ? link?.client : null;
    const sessions = client && !client.closed ? await Promise.all(roles.map(async role => {
      try {
        const { thread } = await read(client, role.sessionId);
        const observed = status(thread);
        if (["idle", "active"].includes(observed)) return { id: role.sessionId,
          state: observed === "idle" ? "idle" : "running", pending: 0, jobs: 0, toolsVersion: "codex-app" };
      } catch { /* The original App conversation is offline. */ }
    })) : [];
    for (const [id, receipt] of confirmed) {
      await workflow.acknowledge(id, receipt.sessionId, "codex", receipt);
      confirmed.delete(id);
    }
    const { deliveries } = await workflow.heartbeat(sessions.filter(Boolean), Date.now(), "codex");
    if (!client || client !== link?.client || closed) return;
    const bySession = new Map(roles.filter(role => role.enabled).map(role => [role.sessionId, role]));
    await Promise.all(deliveries.filter(wake => bySession.has(wake.sessionId))
      .map(wake => deliver(client, wake, bySession.get(wake.sessionId))));
  }

  const timer = setInterval(() => {
    if (!ticking) ticking = tick().catch(error => console.error("LingFlow Codex：", error.message))
      .finally(() => { ticking = undefined; });
  }, pollMs);
  timer.unref();
  return {
    attach,
    command,
    diagnostic: roleId => diagnostics.get(roleId),
    async withRoleAction(command, roleId, run) {
      if (!["enable", "unbindRole", "archiveRole"].includes(command) || typeof roleId !== "string") return run();
      const role = (await workflow.codexBindings()).find(role => role.id === roleId);
      if (!role) return run();
      if (locked.has(roleId)) throw Error("正在核对 Codex App 投递，请稍后重试");
      locked.add(roleId);
      try {
        if (command !== "enable" && link && !link.client.closed) {
          const observed = await read(link.client, role.sessionId).catch(() => null);
          if (status(observed?.thread) === "active") throw Error("请等待原 Codex App 对话的回合结束");
        }
        const result = await run();
        if (command === "unbindRole" && result.sessionId === null || command === "archiveRole" && result.archived)
          diagnostics.delete(roleId);
        return result;
      } finally { locked.delete(roleId); }
    },
    async close() {
      closed = true;
      clearInterval(timer);
      link?.client.close();
      await ticking;
    },
  };
}
