export const wakeCoalesceMs = execution => execution?.wakeCoalesceMs ?? 25000;
export const staleTurnMs = execution => {
  const ms = execution?.staleTurnMs;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 25000;
};

export function turnStallMs(execution) {
  const ms = execution?.turnStallMs;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 120000;
}

export function turnInProgress(observation) {
  const turn = observation?.turn;
  return observation?.compacting === true || Boolean(turn?.startedAt && !(turn.endedAt >= turn.startedAt));
}

// A silent turn can accept recovery input. It still owns its ticket and is
// never considered idle for reassignment, stopping work or ordinary delivery.
export function turnBlocksDelivery(observation, now = Date.now(), execution) {
  if (!turnInProgress(observation)) return false;
  if (observation.compacting || observation.activeTool) return true;
  const lastActivity = Math.max(observation.turn.startedAt, observation.activityAt ?? 0);
  return now - lastActivity < turnStallMs(execution);
}

export function stalledTurnId(observation, now, execution) {
  return turnInProgress(observation) && !turnBlocksDelivery(observation, now, execution) ? observation.turn.id : null;
}

export const isDshController = role => role?.kind === "controller" && (role.provider ?? "dsh") === "dsh";

export function wakeJobBlockReason(jobs, controllerObservation) {
  if (!Number.isSafeInteger(jobs) || jobs < 0) return "jobs-unknown";
  if (jobs === 0) return null;
  const turn = controllerObservation?.turn;
  // DSH admits a queued follow-up independently of its background job registry.
  // Only use that path at a confirmed controller turn boundary.
  return turn?.id && turn.startedAt > 0 && turn.endedAt >= turn.startedAt && !controllerObservation.compacting
    ? null : "background-jobs";
}

export const roleWakeJobBlockReason = role =>
  wakeJobBlockReason(role?.jobs, isDshController(role) ? role.observation : undefined);

export function wakeDelay(unread, role, now, execution = {}) {
  const ms = wakeCoalesceMs(execution);
  if (!Number.isInteger(ms) || ms < 0 || ms > 30000) throw Error("wakeCoalesceMs 须为 0 到 30000 毫秒");
  // Startup and explicit responsibility changes are latency-sensitive. Routine
  // progress/results share a fixed window anchored to the first unread event.
  if (unread.some(notice => !notice.silent && (!role.seenContextRevision || /^(dispatch|review|resume|context|answer|patrol-resume|message|question|turn-stale|check-revision-requested):/.test(notice.key)))) return 0;
  return Math.max(0, Math.min(...unread.map(notice => notice.at)) + ms - now);
}
