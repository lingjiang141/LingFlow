import { deliveryCheck, leadCheck, validCheck } from "./check-receipts.mjs";
import { activeTaskIntervention } from "./task-intervention.mjs";
import { needsFileRegistration } from "./scope-policy.mjs";
import { automated, sequenceArgs, sequenceHint, sequenceStatus } from "./validation-sequence.mjs";
import { usesIsolatedRed } from "./red-evidence.mjs";

export const deliveryRedInstruction = "保持工作树原样，直接执行 check。LingFlow 使用隔离副本中的冻结实现和当前测试。红检查排队或执行中须停写，等通过回执后再改实现。禁止为取红切换 HEAD 或覆盖工作树。";

export function redWait(task, job) {
  if (!task?.testMode || job?.taskId !== task.id || job.check?.stage !== "red" ||
      !["queued", "launching", "uncertain"].includes(job.state)) return {};
  const instruction = job.state === "uncertain" ? "红检查待对账，保持停写。按原作业诊断。" :
    "红检查尚未通过，请停写实现和测试，等原作业回投。排队和启动均不代表取红成功。";
  return { writeBlocked:true, instruction, evidenceProgress:{stage:"red", message:instruction,
    nextAction:job.state==="uncertain" ? {command:"diagnoseTask",args:{taskId:task.id}} :
      {command:"checkStatus",args:{jobId:job.id},waitForNotice:true}} };
}

const stages = ["red", "green", "full", "regression"];
const activeJobs = new Set(["queued", "launching", "uncertain"]);
const action = (task, command, args = {}) => ({ command, args: { taskId: task.id, ...args } });

// Before a recipe exists, isolation describes how a future red job runs.
// It does not authorize a check or any edits now.
export function registrationStep(task) {
  if (!task.testMode || !task.developerChecksPending) return;
  const step = (stage,command,message) => ({stage,writeBlocked:true,message,
    ...(command && {nextAction:action(task,command)})});
  if (task.redBaselinePending || task.scopeConflict || activeTaskIntervention(task)?.mode==="stop")
    return step("blocked","diagnoseTask","先 diagnoseTask 核对停写、范围或取红基线，保持现场。");
  if (task.scopeWait) return {...step("waiting",null,"新增文件仍被占用，保持停写。等通知后重新登记。"),
    peerId:task.scopeWait.peerId};
  const diagnosis = task.digestDiagnosis;
  if (diagnosis?.registrationPause && diagnosis.state===task.state && diagnosis.revision===task.revision &&
      diagnosis.scheduleVersion===(task.scheduleVersion ?? 0) && diagnosis.head===task.baseline?.head) {
    const reason = "登记前变更须合并核对。请主控 diagnoseTask 核对文件、原断言和取红提交。";
    return {stage:"blocked",writeBlocked:true,message:"停写后 yieldForSchedule，等原票回投，无需重复提问。",
      nextAction:action(task,"yieldForSchedule",{reason})};
  }
  if (needsFileRegistration(task)) return step("scope","registerScope",
    "只读定位，先 registerScope 登记具体读写和测试文件。收到授权前不要写入。");
  return step("register","registerChecks","保持只读，先 registerChecks 登记检查，再写测试，取得有效红证据后改实现。" +
    (task.scopePolicy ? "发现 writes 外新增文件（含已存在文件）须先 registerScope 获准。预授权不等于已登记。" : "") +
    (usesIsolatedRed(task) ? "保留现场，由平台隔离取红。" : ""));
}

export function developerEvidencePlan(task) {
  if (!task.verification) return undefined;
  const step = registrationStep(task);
  return {
    testWrites: task.verification.testWrites,
    ...(automated(task) && { sequence: { supported:true, instruction:
      "测试准备好后用首个 red 的 check 加 sequence:true。取红完成后再实施，候选完成后用首个 green 加 sequence:true，自动完成所有绿、完整和回归检查。修改实现后补红由平台隔离执行，禁止切换现场。" } }),
    ...(task.ticketContract?.checkResources?.length && { checkResources: task.ticketContract.checkResources }),
    ...(step ? ["scope","register"].includes(step.stage) && {registerFirst:step.nextAction} :
      task.developerChecksPending && { registerFirst: action(task, needsFileRegistration(task) ? "registerScope" : "registerChecks") }),
    steps: stages.flatMap(stage => {
      const checks = task.verification.checks.filter(check => check.stage === stage)
        .map(({ id, covers }) => ({ checkId: id, covers }));
      return checks.length ? [{ stage, checks }] : [];
    }),
    instruction: step?.message ?? "按 AC 准备实际测试数据和断言，" + (usesIsolatedRed(task) ? deliveryRedInstruction :
      automated(task) ? "先取红。实现已变化时由平台隔离补红，保留当前工作树。" : "保持原实现取红。") +
      "红证据齐备后改实现，依次取得绿、完整检查和适用回归。缺必要输入时沿原票 question。",
  };
}

export function fullCheckStatus(state, task, role) {
  if (!task.verification) return { applicable: false };
  const checks = task.verification.checks.filter(check => check.stage === "full");
  const missingFullCheckIds = checks.filter(check => !deliveryCheck(state, task, check)).map(check => check.id);
  const result = { applicable: true, fullPassed: checks.length > 0 && !missingFullCheckIds.length, missingFullCheckIds };
  if (task.testMode) {
    const usable = task.verification.checks.filter(c=>c.stage==="full" ? !missingFullCheckIds.includes(c.id) :
      c.stage==="green" ? deliveryCheck(state,task,c) :
      role?.kind==="controller" && leadCheck(c) && validCheck(state,task,c));
    const running=state.checkJobs.find(job=>job.taskId===task.id && job.check.stage==="red" && activeJobs.has(job.state));
    if (running) Object.assign(result,redWait(task,running));
    result.checkIds=usable.map(c=>c.id);
    result.byAcceptance=Object.fromEntries((task.verification.acceptance ?? []).map(ac=>
      [ac.id,usable.filter(c=>c.covers.includes(ac.id)).map(c=>c.id)]));
    if (automated(task)) {
      const pending=state.checkJobs.find(job=>job.taskId===task.id && job.sequence && activeJobs.has(job.state));
      if (pending) Object.assign(result,sequenceStatus(state,pending),{writeBlocked:true});
      result.byRisk = Object.fromEntries((task.riskItems ?? []).map(risk => [risk.id, usable.filter(c =>
        risk.verifiedBy?.length ? risk.verifiedBy.includes(c.id) :
          risk.coveredBy?.some(id => c.covers.includes(id))).map(c => c.id)]));
      result.unmappedRiskIds = (task.riskItems ?? []).filter(risk =>
        !risk.verifiedBy?.length && !risk.coveredBy?.length).map(risk => risk.id);
      result.regressionGates = task.verification.checks.filter(c=>c.stage==="regression")
        .map(c=>({id:c.id,passed:Boolean(deliveryCheck(state,task,c))}));
      result.missingDeveloperCheckIds = task.verification.checks.filter(c => !leadCheck(c) &&
        !deliveryCheck(state,task,c)).map(c => c.id);
      result.referenceRule = "按实际核对结果选用 byAcceptance 和 byRisk 中的 checkIds。unmappedRiskIds 由审查逐项人工对照，回归单列。风险无合适引用时省略可选 checkIds，不填空数组。不得据此自动判定通过。";
    }
    result.instruction ??= "按对应验收项引用已通过的 checkIds，红检查和回归检查不能用作验收证据。三维证据须分别说明实际结果。";
  }
  return result;
}

function evidenceProgress(state, task, completed) {
  if (!task.verification || !["assigned", "rework"].includes(task.state) || activeTaskIntervention(task)?.mode === "stop") return;
  const step = registrationStep(task);
  if (step) return step;
  if (task.redBaselinePending || task.scopeConflict)
    return { stage: "blocked", nextAction: action(task, "diagnoseTask"), message: "沿原票核对写入范围和取红基线。" };
  if (task.scopeWait) return { stage:"waiting", peerId:task.scopeWait.peerId,
    message:"新增文件仍被占用，获准前不可写。收到通知后用新 operationId 重新登记。" };
  if (needsFileRegistration(task)) return { stage: "scope", nextAction: action(task, "registerScope"),
    message: "先只读定位，一次登记预授权内新增的 reads、writes、testWrites 和 reason。收到 applied 后登记检查，再动文件。" };
  if (task.developerChecksPending) return { stage: "register", nextAction: action(task, "registerChecks"),
    message: "保持原实现，先登记真实红绿、完整检查和适用回归。" };

  const checks = task.verification.checks.filter(check => !leadCheck(check));
  const jobs = state.checkJobs.filter(job => job.taskId === task.id && job.revision === task.revision &&
    (job.scheduleVersion ?? 0) === (task.scheduleVersion ?? 0));
  const group = jobs.find(job => job.sequence && ["queued","launching"].includes(job.state));
  if (group) return { stage:group.check.stage, writeBlocked:true, message:sequenceHint, ...sequenceStatus(state,group),
    nextAction:{command:"checkStatus",args:{jobId:group.id},waitForNotice:true} };
  for (const stage of stages) {
    for (const check of checks.filter(item => item.stage === stage)) {
      if (deliveryCheck(state, task, check)) continue;
      const pending = jobs.findLast(job => job.check.id === check.id && activeJobs.has(job.state));
      if (pending && task.testMode && stage==="red")
        return {...redWait(task,pending).evidenceProgress,writeBlocked:true};
      if (pending) return { stage, nextAction: pending.state === "uncertain" ? pending.nextAction ?? action(task, "diagnoseTask") :
        { command: "checkStatus", args: { jobId: pending.id } },
        message: pending.state === "uncertain" ? `${check.id} 待对账，沿原作业诊断。` : `${check.id} 仍在执行，等待结果回投。` };
      const failed = completed?.check.id === check.id && jobs.includes(completed) && ["failed", "stale"].includes(completed.state);
      if (failed) return { stage, nextAction: completed.nextAction ?? { command: "checkEvidence", args: { jobId: completed.id } },
        message: `${check.id} 尚无有效回执。${completed.nextAction?.message ?? "先核对本次失败或失效原因。"}` };
      const previous = jobs.findLast(job => job.check.id === check.id);
      if (previous?.state === "failed") return { stage, nextAction: previous.nextAction ?? { command: "checkEvidence", args: { jobId: previous.id } },
        message: `${check.id} 上次失败，核对回执并处理原因后沿原检查重试。` };
      const rerun = previous && ["passed", "reused", "stale"].includes(previous.state);
      const message = stage === "red" ? (usesIsolatedRed(task) ? deliveryRedInstruction : automated(task) ?
        "准备测试断言后直接执行检查。已改实现时平台自动隔离取红，禁止切换工作树。" : "保持冻结的取红实现，准备实际测试数据和断言。") :
        stage === "green" ? "红证据有效，按原票完成或核对实现后运行绿检查。" : "在当前候选上完成冻结检查。";
      const nextAction = action(task, "check", { checkId: check.id, ...sequenceArgs(task) });
      return { stage, nextAction: { ...nextAction, message },
        message: `${message}${rerun ? "现有回执已失效，重跑" : "待执行"} ${check.id}。` };
    }
  }
  return { stage: "report", nextAction: action(task, "report"),
    message: "本票开发检查已有有效回执，填写实际三维证据后交付。",
    ...(automated(task) && { evidenceReferences:fullCheckStatus(state,task) }),
    checkIds: checks.filter(check => ["green", "full"].includes(check.stage)).map(check => check.id) };
}

export function evidenceReferences(state,task,role) {
  if (!automated(task) || !task.verification || task.developerChecksPending ||
      !["reviewing","waiting_review","waiting_verification","ready","changes_requested"].includes(task.state)) return {};
  try { return { evidenceReferences:fullCheckStatus(state,task,role) }; }
  catch { return { evidenceReferences:{ unavailable:true, instruction:"证据不可用，请用 diagnoseTask 核对原票。" } }; }
}

// Progress is advisory. Unavailable filesystem evidence must not undo a receipt.
export function developerEvidenceProgress(state, task, completed) {
  try { return evidenceProgress(state, task, completed); }
  catch {
    return { stage: "blocked", nextAction: action(task, "diagnoseTask"), message: "当前证据无法核对，沿原票诊断。" };
  }
}
