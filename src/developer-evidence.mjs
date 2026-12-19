import { deliveryCheck, leadCheck } from "./check-receipts.mjs";
import { activeTaskIntervention } from "./task-intervention.mjs";
import { needsFileRegistration } from "./scope-policy.mjs";
import { usesDeliveryRed } from "./red-evidence.mjs";

export const deliveryRedInstruction = "保持工作树原样，直接执行 check。LingFlow 在隔离副本中使用已核实的交付实现和当前测试。重新取红也无需手动还原文件或切换 HEAD。";

const stages = ["red", "green", "full", "regression"];
const activeJobs = new Set(["queued", "launching", "uncertain"]);
const action = (task, command, args = {}) => ({ command, args: { taskId: task.id, ...args } });

export function developerEvidencePlan(task) {
  if (!task.verification) return undefined;
  return {
    testWrites: task.verification.testWrites,
    ...(task.ticketContract?.checkResources?.length && { checkResources: task.ticketContract.checkResources }),
    ...(task.developerChecksPending && { registerFirst: action(task, needsFileRegistration(task) ? "registerScope" : "registerChecks") }),
    steps: stages.flatMap(stage => {
      const checks = task.verification.checks.filter(check => check.stage === stage)
        .map(({ id, covers }) => ({ checkId: id, covers }));
      return checks.length ? [{ stage, checks }] : [];
    }),
    instruction: "按 AC 准备实际测试数据和断言，" + (usesDeliveryRed(task) ? deliveryRedInstruction : "保持原实现取红。") +
      "红证据齐备后改实现，依次取得绿、完整检查和适用回归。缺必要输入时沿原票 question。",
  };
}

export function fullCheckStatus(state, task) {
  if (!task.verification) return { applicable: false };
  const checks = task.verification.checks.filter(check => check.stage === "full");
  const missingFullCheckIds = checks.filter(check => !deliveryCheck(state, task, check)).map(check => check.id);
  return { applicable: true, fullPassed: checks.length > 0 && !missingFullCheckIds.length, missingFullCheckIds };
}

function evidenceProgress(state, task, completed) {
  if (!task.verification || !["assigned", "rework"].includes(task.state) || activeTaskIntervention(task)?.mode === "stop") return;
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
  for (const stage of stages) {
    for (const check of checks.filter(item => item.stage === stage)) {
      if (deliveryCheck(state, task, check)) continue;
      const pending = jobs.findLast(job => job.check.id === check.id && activeJobs.has(job.state));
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
      const message = stage === "red" ? (usesDeliveryRed(task) ? deliveryRedInstruction : "保持冻结的取红实现，准备实际测试数据和断言。") :
        stage === "green" ? "红证据有效，按原票完成或核对实现后运行绿检查。" : "在当前候选上完成冻结检查。";
      const nextAction = action(task, "check", { checkId: check.id });
      return { stage, nextAction: { ...nextAction, message },
        message: `${message}${rerun ? "现有回执已失效，重跑" : "待执行"} ${check.id}。` };
    }
  }
  return { stage: "report", nextAction: action(task, "report"),
    message: "本票开发检查已有有效回执，填写实际三维证据后交付。",
    checkIds: checks.filter(check => ["green", "full"].includes(check.stage)).map(check => check.id) };
}

// Progress is advisory. Unavailable filesystem evidence must not undo a receipt.
export function developerEvidenceProgress(state, task, completed) {
  try { return evidenceProgress(state, task, completed); }
  catch {
    return { stage: "blocked", nextAction: action(task, "diagnoseTask"), message: "当前证据无法核对，沿原票诊断。" };
  }
}
