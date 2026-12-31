export const wakeCoalesceMs = execution => execution?.wakeCoalesceMs ?? 25000;
export const staleTurnMs = execution => {
  const ms = execution?.staleTurnMs;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 25000;
};

export function turnStallMs(execution) {
  const ms = execution?.turnStallMs;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 120000;
}

export const terminalTurn = turn => ["ended", "cancelled", "failed", "transient"].includes(turn?.outcome);

export const malformedResumePrefix = "patrol-resume:malformed:";
export function malformedResumeKey(role) {
  const turn = role.observation?.turn;
  if ((role.provider ?? "dsh") === "dsh" && turn?.outcome === "transient" && turn.code === "MALFORMED_RESPONSE" &&
      turn.id && turn.endedAt > 0 && turn.endedAt >= (role.enabledAt ?? 0))
    return `${malformedResumePrefix}${role.sessionId}:${turn.id}`;
}

export function turnInProgress(observation) {
  const turn = observation?.turn;
  return observation?.compacting === true || Boolean(turn?.startedAt && !terminalTurn(turn) && !(turn.endedAt >= turn.startedAt));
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
  const eligible = unread.filter(notice => !notice.suppress && (notice.actionable !== false || notice.silent));
  if (eligible.some(notice => !notice.silent && (notice.urgentResult === true || !role.seenContextRevision || notice.diagnostic === "stalled-turn" ||
      /^(dispatch|review|resume|context|answer|patrol-resume|message|question|check-revision-requested|check-revision-registered):/.test(notice.key)))) return 0;
  return Math.max(0, Math.min(...eligible.map(notice => notice.at)) + ms - now);
}
