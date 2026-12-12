export function nextToolRetry(previous, now) {
  const delay = Math.min(60000, (previous?.delay ?? 1000) * 2);
  return { delay, next: now + delay };
}

// A running DSH host can outlive a server upgrade. Older adapters blindly
// resolve every ID in sessions, while current ones use activeSessions and
// their own per-handle timers. Never throttle already-loaded agents.
export function legacyAdapterRetries() {
  const retries = new Map();
  let active = new Set();
  return {
    sessions(ids, now = Date.now()) {
      active = new Set(ids);
      for (const id of retries.keys()) if (!active.has(id)) retries.delete(id);
      return ids.filter(id => !(retries.get(id)?.next > now));
    },
    observe(sessions, now = Date.now()) {
      for (const { id, state, toolsReinstall: repair } of sessions) {
        if (state !== "offline" || repair?.ok) retries.delete(id);
        else if (active.has(id) && repair?.id && repair.ok === false && retries.get(id)?.id !== repair.id)
          retries.set(id, { ...nextToolRetry(retries.get(id), now), id: repair.id });
      }
    },
  };
}

export function bridgeToolsBlocker(role) {
  return role?.toolsMissing?.length ? {
    code: "bridge-tools-missing", reason: "bridge-tools-missing", sessionId: role.sessionId,
    toolsMissing: role.toolsMissing,
    detail: "bridge-tools-missing：成员工具尚未恢复，等待 DSH 桥接重新注册后投递",
  } : null;
}

export function recordBridgeTools(role, session, recordRepair) {
  const wasMissing = Boolean(role.toolsMissing?.length);
  if(typeof session.toolsVersion==='string'&&session.toolsVersion.length<=100)role.toolsVersion=session.toolsVersion;
  role.toolsMissing = Array.isArray(session.toolsMissing)
    ? [...new Set(session.toolsMissing.filter(name => ["lingflow_connect", "lingflow_team"].includes(name)))] : [];
  const repair = session.toolsReinstall;
  if (repair && typeof repair.id === "string" && repair.id.length <= 100 && typeof repair.ok === "boolean" &&
      Number.isSafeInteger(repair.at) && repair.id !== role.lastToolsRepairId) {
    if (recordRepair(repair.id, { sessionId: session.id, ok: repair.ok, at: repair.at }, wasMissing && !repair.ok))
      role.lastToolsRepairId = repair.id;
  }
}
