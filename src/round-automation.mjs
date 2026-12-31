export const enhanced = task => task?.testMode === true && task.validationVersion === 1 && task.automationVersion === 1;

// Only order reviewers that the normal dispatch policy already found eligible.
// Prefer a fresh pair of eyes after two returns, then balance recent reviews.
export function selectReviewer(state, task, eligible) {
  if (!enhanced(task) || eligible.length < 2) return eligible[0];
  const pool = new Map(eligible.map(role => [role.id,0]));
  const recent = state.tasks.filter(t=>t.projectId===task.projectId)
    .flatMap(t=>t.reviews ?? []).filter(r=>pool.has(r.reviewerId)).sort((a,b)=>b.at-a.at).slice(0,60);
  for (const r of recent) pool.set(r.reviewerId,pool.get(r.reviewerId)+1);
  const last = task.reviews?.slice(-2);
  if (last?.length === 2 && last.every(r => r.verdict==="changes" && r.reviewerId===last[0].reviewerId) && pool.has(last[0].reviewerId))
    pool.set(last[0].reviewerId,Infinity);
  return eligible.slice().sort((a,b)=>pool.get(a.id)-pool.get(b.id))[0];
}

// There is no model-based similarity matching. A generic duplicate has to
// repeat the same request, from the same developer, at the same evidence point.
export function blockingStamp(state,task) {
  if (!enhanced(task)) return;
  const job=state.checkJobs.findLast(j=>j.taskId===task.id || j.taskIds?.includes(task.id));
  return JSON.stringify([task.revision,task.scheduleVersion??0,task.state,task.candidate,task.baseline?.head,
    task.intervention?.id,job?.id,job?.state,job?.invalidated,task.reports?.at(-1)?.id]);
}
const ownershipText = /未归属|票外|归属|confirmForeignDirty|confirmByOwnership/i;
const mentions = (text,file) => {
  const normalized=text.replaceAll("\\","/");
  const i=normalized.indexOf(file);
  return i>=0 && !/[\w./-]/.test(normalized[i-1]??"") && !/[\w./-]/.test(normalized[i+file.length]??"");
};
const simpleBlock = report=>!report.openItems?.length && !report.sourceNotes?.length &&
  !Object.values(report.dimensions??{}).some(row=>row.state==="fail" || row.checkIds?.length);
function sameCause(q,report) {
  if (q.from!==report.developerId || !q.blocking || !simpleBlock(report)) return false;
  if (q.blockingStamp!==report.blockingStamp) return false;
  const normalize=t=>t.trim().replace(/[。！？?!]+$/,"");
  if (normalize(q.text)===normalize(report.blocker)) return true;
  if (!q.ownershipIssue || !ownershipText.test(report.blocker)) return false;
  if (!q.ownershipIssue.files.every(([file])=>mentions(report.blocker,file))) return false;
  const rest=q.ownershipIssue.files.reduce((s,[file])=>s.replaceAll(file,""),report.blocker.replaceAll("\\","/"));
  return !/(?:另|还需|新增|同时|以及|此外|故障|失败|无法|超时|错误|冲突|异常|报错|缺失|不通过|[\w-]+\.[\w-]+|error|timeout|conflict|fail)/i.test(rest);
}

export function mergePriorBlock(task,q,notices,target) {
  if (!q.blockingStamp || q.scopeCheck || q.from!==task.developerId) return;
  const report=task.blockedReports?.at(-1);
  if (!report || report.mergedWith || !sameCause(q,report) ||
      JSON.stringify(report.ownershipIssue)!==JSON.stringify(q.ownershipIssue) ||
      (!q.ownershipIssue && ownershipText.test(report.blocker))) return;
  const prior=notices.find(n=>n.roleId===target && n.taskId===task.id && !n.readAt && !n.expiredAt &&
    n.key==="report-blocked:"+report.id);
  if (prior) {report.mergedWith=q.id;return prior;}
}
export function ownershipIssue(task,question,diagnose) {
  if (!enhanced(task) || !question.blocking || question.from!==task.developerId || !ownershipText.test(question.text)) return;
  try {
    const d=diagnose();
    const files=d.outsideOwnership?.files;
    if (!files?.length || d.outsideOwnership.hasMore || d.nextAction?.command!=="confirmForeignDirty" ||
        files.some(f=>!f.sha256 || !mentions(question.text,f.file))) return;
    return { revision:task.revision,schedule:task.scheduleVersion??0,head:d.nextAction.args.expectedHead,
      files:files.map(f=>[f.file,f.sha256]).sort() };
  } catch { return; } // A diagnostic cannot block a new question.
}

export function mergeOwnershipReport(task,report,diagnostic) {
  if (!enhanced(task) || !simpleBlock(report)) return;
  const q=task.questions.findLast(item=>sameCause(item,report));
  if (q && !q.ownershipIssue) {
    if (q.blockingStamp && !q.answer && !q.scopeCheck && !diagnostic.outsideOwnership && !ownershipText.test(report.blocker))
      return {mergedWith:q.id,resolved:false,waitForNotice:true};
    return;
  }
  if (q && (q.ownershipIssue.revision!==task.revision || q.ownershipIssue.schedule!==(task.scheduleVersion??0))) return;
  if (!q) return;
  if (q.answer) {
    if (q.ownershipConfirmed && !diagnostic.outsideOwnership &&
        ["check","report","registerChecks","registerScope"].includes(diagnostic.nextAction?.command))
      return { mergedWith:q.id,resolved:true,nextAction:diagnostic.nextAction };
    return;
  }
  const current=ownershipIssue(task,{...q,text:report.blocker},()=>diagnostic);
  if (current && JSON.stringify(current)===JSON.stringify(q.ownershipIssue))
    return { mergedWith:q.id,resolved:false,waitForNotice:true };
}
