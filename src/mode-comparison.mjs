import { isHistoricalTicket } from "../ui/spec-board.js";

// Include the denominator with every figure. Older tickets may have a complete
// delivery history but no record of the manual decisions introduced later.
function measure(tasks, valueOf, total = false) {
  let sum = 0, tickets = 0;
  for (const task of tasks) {
    const value = valueOf(task);
    if (!Number.isFinite(value) || value < 0) continue;
    sum += value;
    tickets++;
  }
  return { value: tickets ? (total ? sum : sum / tickets) : null, tickets };
}

// A delivery window is observable across both hosts. It includes pauses, so
// this is a proxy for parallel work, never a measure of model utilization.
function parallelShare(tasks, now) {
  const events = [];
  for (const { developerId, firstDeliveredAt: start, reportedAt: end } of tasks) {
    if (!developerId || !Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > now) continue;
    events.push([start, developerId, 1], [end, developerId, -1]);
  }
  events.sort((a, b) => a[0] - b[0]);
  const active = new Map();
  let all = 0, parallel = 0, previous = 0;
  for (const [at, id, change] of events) {
    if (active.size) all += at - previous;
    if (active.size >= 2) parallel += at - previous;
    previous = at;
    const count = (active.get(id) ?? 0) + change;
    if (count) active.set(id, count);
    else active.delete(id);
  }
  return { value: all ? parallel / all : null, tickets: events.length / 2 };
}

// Scope failures can be the very reason a ticket is still in progress. Give
// them their own sample, separate from the completed-ticket measures.
function scopeActivity(tasks, rows) {
  const ids = new Set(tasks.map(t => t.id));
  const measured = new Set(), started = new Set();
  const failures = {}, takeovers = {};
  let attempts = 0, rejected = 0, retries = 0, waiting = 0, manual = 0;
  for (const row of rows) {
    if (!ids.has(row.taskId)) continue;
    measured.add(row.taskId);
    if (row.outcome === "start") started.add(row.taskId);
    if (row.outcome === "manual") {
      manual += row.total;
      takeovers[row.reason] = (takeovers[row.reason] ?? 0) + row.total;
    }
    if (!["applied", "failed", "waiting", "recovered"].includes(row.outcome)) continue;
    attempts += row.total;
    retries += row.retries;
    if (row.outcome === "waiting") waiting += row.total;
    if (row.outcome === "failed" || row.outcome === "recovered") {
      rejected += row.total;
      failures[row.reason] = (failures[row.reason] ?? 0) + row.total;
    }
  }
  const eligible = tasks.filter(t => measured.has(t.id) && t.testMode && t.scopePolicy).length;
  const total = (value,tickets = eligible) => ({value:tickets ? value : null,tickets});
  return {
    attempts: total(attempts), failures: total(rejected), retries: total(retries), waiting: total(waiting),
    takeovers: total(manual,measured.size), failureReasons: failures, takeoverReasons: takeovers,
    partialTickets: measured.size - started.size,
  };
}

function summarize(tasks, jobs, now, scopeRows) {
  const done = tasks.filter(t => t.state === "trial" || t.state === "accepted");
  const withActions = done.filter(t => Array.isArray(t.controllerActions));
  const withJobs = new Set(), invalid = new Set();
  const ids = new Set(done.map(t => t.id));
  for (const job of jobs) {
    // A batch job supplies evidence to several tickets but fails only once.
    for (const id of job.taskIds ?? [job.taskId]) {
      if (!ids.has(id)) continue;
      withJobs.add(id);
      if (job.invalidated) invalid.add(job.id);
    }
  }
  return {
    completed: done.length, pending: tasks.length - done.length,
    scopeActivity: scopeActivity(tasks, scopeRows),
    completionMs: measure(done, t => Number.isFinite(t.summarizedAt) && t.summarizedAt <= now && Number.isFinite(t.admittedAt)
      ? t.summarizedAt - t.admittedAt : null),
    controllerActions: measure(withActions, t => t.controllerActions.length),
    questions: measure(done, t => {
      if (!t.questions || t.questions.some(q => !q.scope)) return null;
      return t.questions.filter(q => q.scope === "developer" || q.scope === "reviewer").length;
    }),
    manualGrants: measure(withActions, t => t.controllerActions.filter(a => a.addedWrites?.length).length, true),
    automaticGrants: measure(done, t => t.scopeGrants?.filter(g => g.automatic && g.addedWrites?.length).length, true),
    parallelShare: parallelShare(done, now),
    dependencyMs: measure(done, t => {
      if (!t.dependencies?.length) return null;
      // New tickets omit admissionWait when they had no wait of any kind.
      if (!t.admissionWait?.totalsMs && !Array.isArray(t.controllerActions)) return null;
      return t.admissionWait?.totalsMs?.dependency ?? 0;
    }),
    reworkRate: measure(withActions, t => Number(t.controllerActions.some(a => a.command === "rework"))),
    invalidated: { value: withJobs.size ? invalid.size : null, tickets: withJobs.size },
  };
}

// This runs on the workbench summary path. Avoid loading archived reports,
// verification contracts, schedule history and large receipts. Never include
// the polling timestamp itself in the summary's content-based revision.
export function modeComparison(state, projectId, now = Date.now(), scopeRows = []) {
  const tickets = state.tasks.filter(t => t.projectId === projectId && t.readOnly === false && !isHistoricalTicket(t));
  const jobs = (state.checkJobs ?? []).filter(j => j.projectId === projectId);
  return {
    projectId,
    standard: summarize(tickets.filter(t => t.testMode !== true), jobs, now, scopeRows),
    test: summarize(tickets.filter(t => t.testMode === true), jobs, now, scopeRows),
  };
}
