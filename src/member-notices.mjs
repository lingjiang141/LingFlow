// Older controller messages can contain an executable stop request. Only bind
// an explicit command with a concrete task ID. Prose may describe other work.
export function stopMessageTaskId(text) {
  if (!text?.includes("yieldForSchedule")) return;
  const commands = [...text.matchAll(/^[ \t]*(?:请(?:执行|调用)[：:\s]*)?`?yieldForSchedule[ \t]+(\{[^{}\r\n]*\})`?[。.]?[ \t]*\r?$/gm)];
  if (commands.length !== 1) return;
  try {
    const { taskId } = JSON.parse(commands[0][1]);
    if (typeof taskId === "string") return taskId;
  } catch { /* Incomplete examples remain ordinary messages. */ }
}

export function bindMemberMessage(notice, task, message, legacy = false) {
  notice.taskId = task.id;
  notice.assignment = { revision: task.revision, scheduleVersion: task.scheduleVersion ?? 0 };
  if (legacy && (task.scheduleHistory?.some(entry => entry.at > message.at &&
      (entry.previous?.state === "paused" || entry.rebind || entry.resumed)) ||
      task.reports?.some(report => report.at > message.at))) notice.assignment.superseded = true;
}

export function soleMessageRecipient(tasks, task) {
  const assigned = t => t.assignee && ["assigned", "rework", "reviewing", "paused"].includes(t.state) && !t.releasedScope;
  return assigned(task) && !tasks.some(t => t.id !== task.id && t.assignee === task.assignee && assigned(t)) ? task.assignee : null;
}

export function belongsToTicket(notice, taskId, recipient) {
  return notice.taskId === taskId || !notice.taskId && notice.roleId === recipient && notice.key.startsWith("message:");
}

export function obsoleteMemberNotice(notice, task, role) {
  if (notice.expiredAt) return notice.expiryReason;
  if (notice.assignment) {
    if (task?.state === "paused") return "task-paused";
    if (!task || task.assignee !== role.id || task.releasedScope ||
        !["assigned", "rework", "reviewing"].includes(task.state)) return "responsibility-ended";
    if (notice.assignment.superseded || task.revision !== notice.assignment.revision ||
        (task.scheduleVersion ?? 0) !== notice.assignment.scheduleVersion) return "schedule-changed";
  }
  if (!task || !["developer", "reviewer"].includes(role.kind)) return;
  const [kind, ref, revision, schedule] = notice.key.split(":");
  const open = task.assignee === role.id && !task.releasedScope && (["assigned", "rework", "reviewing"].includes(task.state) ||
    task.state === "waiting_verification" && !task.candidate && task.fingerprintRecovery);
  if (kind === "patrol-resume" && !open) return "responsibility-ended";
  if (ref !== task.id) return;
  if (["dispatch", "review"].includes(kind) && revision !== undefined) {
    if (!open || (kind === "review" ? task.state !== "reviewing" : role.id !== task.developerId)) return "responsibility-ended";
    if (Number(revision) !== task.revision || Number(schedule ?? 0) !== (task.scheduleVersion ?? 0)) return "schedule-changed";
  }
  if (["resume", "schedule"].includes(kind) && revision !== undefined &&
      (!open || Number(revision) !== (task.scheduleVersion ?? 0))) return "schedule-changed";
}
