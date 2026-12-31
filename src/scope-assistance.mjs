import { requireValue as need } from "./command-arguments.mjs";
import { coversPath, overlaps, scopePaths } from "./files.mjs";
import { isTestPath, needsFileRegistration } from "./scope-policy.mjs";
import { prepareScopeGrant } from "./scope-grants.mjs";
import { activeTaskIntervention } from "./task-intervention.mjs";
import { releasedTaskScope } from "./task-scope.mjs";
import { recipeGuide, usesIsolatedRed } from "./trial-checks.mjs";
import * as evidence from "./developer-evidence.mjs";

const available = task => task?.testMode === true && task.scopePolicy && !task.readOnly &&
  task.verification && task.baseline && !task.candidate && task.assignee === task.developerId &&
  ["assigned","rework"].includes(task.state) && !releasedTaskScope(task) &&
  activeTaskIntervention(task)?.mode !== "stop";

const fields = ["writes","reads","testWrites","regressionWrites"];
function concrete(input) {
  need(input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).every(k=>fields.includes(k)),"范围须为仅含具体文件数组的对象");
  const paths = Object.fromEntries(Object.entries(input).map(([k,v])=>[k,scopePaths(v)]));
  const count = Object.values(paths).flat().length;
  need(count && count<=100,"范围须含 1 至 100 个具体文件");
  return paths;
}

// Free text may suggest a question for the controller. It never grants rights.
// Resolve bare filenames only against already declared, unambiguous reads.
function mentionedReads(task,text) {
  const tokens = new Set(text.slice(0,6000).replaceAll("\\","/").match(/[\w./-]+\.[a-zA-Z0-9]+/g) ?? []);
  const matches = task.reads.filter(file=>{
    if (coversPath(task.writes,file)) return false;
    const name=file.split("/").at(-1);
    return tokens.has(file) || tokens.has(name) && task.reads.filter(p=>p.split("/").at(-1)===name).length===1;
  });
  if (!matches.length || matches.length>8) return;
  const input = {};
  for (const file of matches) {
    const field = !isTestPath(file) ? "writes" : task.developerChecksPending ? "testWrites" : "regressionWrites";
    (input[field] ??= []).push(file);
  }
  return input;
}

export function previewQuestionScope(workflow,state,task,question,input) {
  if (input !== undefined && !question.answer) need(available(task) && question.from === task.developerId,
    "只有当前预授权票的责任开发可随问题提交 scopeRequest");
  if (!available(task) || question.from !== task.developerId) return;
  const request = input === undefined ? mentionedReads(task,question.text) : concrete(input);
  if (!request) return;
  const result = {request,source:input === undefined ? "mentioned-read" : "developer",
    scheduleVersion:task.scheduleVersion ?? 0,revision:task.revision};
  const role = state.roles.find(r=>r.id===task.developerId);
  try {
    const {result:check} = prepareScopeGrant(workflow,state,role,
      {taskId:task.id,reason:question.text,...request},{preview:true});
    return {...result,...check,...(check.state==="eligible" && !question.answer && {
      approvalAction:{command:"answer",ownerRole:"controller",args:{taskId:task.id,questionId:question.id,approveScope:request},
        requiredParameters:["text"]},
    })};
  } catch (error) {
    // A question must still reach the controller when inspection fails.
    return {...result,state:"needs-review",reason:error.message.slice(0,300)};
  }
}

export function scopeHint(check) {
  if (!check) return "";
  if (check.state !== "eligible") return "范围预检未通过，保持原范围。"+(check.reason ?? "先等文件占用解除。");
  const args = JSON.stringify({approveScope:check.request});
  return "预检可申请。若确定需要这些文件，答复时在 answer 参数中加入 " +
    (args.length<=650 ? args : "approveScope 指定 scopeCheck.request 中所需文件") +
    "，平台会复核并登记，无需先停写。仅文字答复不会改写范围。";
}

// Only an explicit controller decision in the answer transaction may apply
// the proposal. Re-run all current gates, even if the preview succeeded.
export function applyAnswerScope(workflow,state,task,question,controller,input) {
  need(controller?.kind==="controller" && controller.projectId===task.projectId && available(task) &&
    question.from===task.developerId && question.scope==="developer","仅本项目主控可在责任开发的预授权问题上批准文件");
  const request = concrete(input);
  const role = state.roles.find(r=>r.id===task.developerId);
  const {result} = prepareScopeGrant(workflow,state,role,
    {taskId:task.id,reason:question.answer,...request},{approval:{by:controller.id,questionId:question.id}});
  need(result?.state==="applied","文件仍有占用。未扩写或答复，等占用解除后重试或仅答复方案");
  return result;
}

export function taskScopeGuide(task,root) {
  if (!available(task)) return;
  const initial = task.developerChecksPending;
  const step = evidence.registrationStep?.(task);
  const blocked = task.redBaselinePending || task.scopeConflict;
  const reads = task.reads.filter(file=>!coversPath(task.writes,file) &&
    coversPath(task.scopePolicy.allow,file) && !overlaps(task.scopePolicy.deny ?? [],[file]));
  const proposal = task.questions?.findLast(q=>!q.answer && q.scopeCheck);
  return {
    taskId:task.id,ticketKey:task.ticketKey,scheduleVersion:task.scheduleVersion ?? 0,
    ...(usesIsolatedRed(task) && {isolatedRed:true}),
    ...(initial && task.verification && (!step || step.stage==="register") && {registration:recipeGuide(task,root)}),
    ...(task.deliveryInputs?.length && {inherited:task.deliveryInputs.map(r=>r.file).slice(0,10)}),
    ...(reads.length && {readsInModule:reads.slice(0,8)}),
    ...(proposal && {questionId:proposal.id,scopeCheck:proposal.scopeCheck}),
    ...(blocked ? {command:"diagnoseTask"} : task.scopeWait ? {waitFor:task.scopeWait.peerId} : {
      ...(initial && {command:step?.nextAction?.command ?? (needsFileRegistration(task) ? "registerScope" : "registerChecks")}),
      expansionCommand:"registerScope",fields:initial ? ["writes","reads","testWrites"] : ["writes","regressionWrites"]}),
    instruction:step ? step.message : blocked ? "先在原票诊断基线或文件冲突，保留现场。" : task.scopeWait ? "等待占用释放通知，获准前不要写入。" :
      (initial ? needsFileRegistration(task) ? "缺少测试文件，先登记实际 testWrites。" :
        "文件已齐可直接 registerChecks，无需空登记。" : "追加实现用 writes，已有回归测试用 regressionWrites。") +
      "只读文件须先获准转为写入。已交付的未提交文件可核验承接。需裁决时 question 带 scopeRequest，主控用 answer.approveScope 指定文件。"
  };
}

export function controllerScopeGuide(state,role) {
  if (role?.kind!=="controller") return;
  const tasks = state.tasks.filter(t=>t.projectId===role.projectId && available(t))
    .map(task=>taskScopeGuide(task)).sort((a,b)=>Number(Boolean(b.questionId))-Number(Boolean(a.questionId)));
  if (!tasks.length) return;
  return {active:tasks.slice(0,8),count:tasks.length,
    instruction:"预授权内先看各票范围。答复时指定 approveScope 即可复核扩写，已交付文件无需因未提交先停写。隔离取红保留承接基线。"};
}
