import { excerpt } from "../ui/handoff-card.js";
import { activeTaskIntervention } from "./task-intervention.mjs";

// Older resumeTask records kept the pause reason on the ticket. A preserved
// report and the old resume record identify that completed pause on read.
function resumedLegacyCandidate(task) {
  const report = task.reports?.findLast(row => row.revision === task.revision && row.candidate === task.candidate);
  if (!task.candidate || !report || !Number.isSafeInteger(report.at) || report.at !== task.reportedAt) return false;
  const resume = task.scheduleHistory?.findLast(entry => entry.resumed);
  const previous = resume?.previous;
  return previous?.state === "paused" && Array.isArray(previous.writes) && !Object.hasOwn(previous, "reads") &&
    !Object.hasOwn(previous, "reworkReason") && resume.at >= report.at;
}

export function roundInterventionBlocker(task) {
  const intervention = activeTaskIntervention(task);
  if (intervention) return { cause: "active-intervention", detail: `干预 ${intervention.id} 仍处于 ${intervention.state}`,
    nextAction: { command: "diagnoseTask", args: { taskId: task.id } } };
}

export function roundInputBlockers(task, assignee) {
  const blockers = [];
  const action = (command, args = {}) => ({ command, args: { taskId: task.id, ...args } });
  for (const question of task.questions.filter(q => q.blocking && !q.answer)) {
    const nextAction = question.id ? { ...action("answer", { questionId: question.id }), requiredParameters: ["text"] } : action("inspect");
    blockers.push({ cause: "blocking-question", detail: "待处理的阻塞提问：" + excerpt(question.text ?? question.id ?? "", 500), nextAction });
  }
  if (task.reworkReason && !resumedLegacyCandidate(task))
    blockers.push({ cause: "reworkReason", detail: "返工尚未完成：" + excerpt(task.reworkReason, 500),
      nextAction: action("rework", { reason: task.reworkReason }) });
  if (task.reworkEvidence?.length)
    blockers.push({ cause: "reworkEvidence", detail: "待重新取证的检查：" + task.reworkEvidence.join("、"),
      nextAction: action("rework", { reason: "补齐原票的返工证据", evidence: task.reworkEvidence }) });
  const intervention = roundInterventionBlocker(task);
  if (intervention) blockers.push(intervention);
  if (assignee?.pending > 0) blockers.push({ cause: "pending-input", detail: `${assignee.name} 有 ${assignee.pending} 条待处理输入`,
    nextAction: { command: "list", args: { projectId: task.projectId } } });
  return blockers;
}
