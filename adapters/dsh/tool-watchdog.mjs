import { randomUUID } from "node:crypto";
import { nextToolRetry } from "../../src/bridge-tools.mjs";
import { installTools, missingTools } from "./tool-registration.mjs";

// SessionController.resolveAgent is the host's public persisted-session loader.
// Keep the resulting handles owned by the host; plugin disposal only removes tools.
export function createToolWatchdog({ ctx, definitions, bindings, now = Date.now }) {
  const statuses = new Map(), repairs = new Map(), history = [];
  const retries = new Map();
  let active = new Set();
  const record = event => { repairs.set(event.sessionId, event); history.push(event); if (history.length > 100) history.shift(); };
  let disposed = false;
  function attempted(sessionId, ok, agent) {
    const at = now();
    if (ok) retries.delete(sessionId);
    else {
      retries.set(sessionId, { ...nextToolRetry(retries.get(sessionId), at), handle: agent && new WeakRef(agent) });
    }
    record({ id: randomUUID(), sessionId, ok, at });
  }
  function ensure(agent) {
    if (disposed) return false;
    const before = missingTools(agent);
    let error;
    try { installTools(agent, definitions, setup => ctx.effect(setup)); }
    catch (failure) { error = failure.message; }
    const toolsMissing = missingTools(agent);
    const status = { sessionId: agent.id, toolsMissing, ...(error && { error }) };
    statuses.set(agent.id, status);
    if (before.length || retries.has(agent.id)) attempted(agent.id, toolsMissing.length === 0, agent);
    return !toolsMissing.length;
  }
  async function sweep() {
    const all = new Map(ctx.agents.list().map(agent => [agent.id, agent]));
    const ids = new Set(await bindings());
    // Dropping a binding must also drop its offline blocker and retry timer.
    for (const id of statuses.keys()) if (!ids.has(id) && !all.has(id)) {
      statuses.delete(id);
      retries.delete(id);
      repairs.delete(id);
    }
    for (const id of ids) if (!active.has(id)) retries.delete(id);
    active = ids;
    await Promise.all([...ids].map(async sessionId => {
      if (all.has(sessionId)) return;
      try {
        const live = ctx.agents.get?.(sessionId);
        if (!live && retries.get(sessionId)?.next > now()) return;
        const resolved = live ?? await ctx.sessionController.resolveAgent?.(sessionId);
        const agent = resolved?.agent ?? resolved;
        if (!agent || agent.error || agent.id !== sessionId) throw Error("绑定会话无法加载");
        all.set(sessionId, agent);
      } catch (error) {
        statuses.set(sessionId, { sessionId, toolsMissing: ["lingflow_connect", "lingflow_team"], error: error.message });
        attempted(sessionId, false);
      }
    }));
    // Only background retries wait. A restored handle, explicit tool request,
    // pre-step or delivery always gets a fresh registration check.
    if (!disposed) for (const agent of all.values()) {
      const retry = retries.get(agent.id);
      if (retry?.next > now() && retry.handle?.deref() === agent && missingTools(agent).length) continue;
      ensure(agent);
    }
    return [...all.values()];
  }
  return { ensure, sweep, statuses: () => [...statuses.values()], repairs: () => [...repairs.values()], history: () => [...history],
    acknowledge(sent) { for (const event of sent) if (repairs.get(event.sessionId)?.id === event.id) repairs.delete(event.sessionId); },
    dispose() { disposed = true; },
  };
}
