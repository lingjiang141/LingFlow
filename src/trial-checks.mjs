import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { coversPath, fingerprint, overlaps, scopePaths } from "./files.mjs";
import { readGit } from "./quality.mjs";
import * as redEvidence from "./red-evidence.mjs";
import * as policy from "./verification-policy.mjs";

// A running service can load this optional module after a source update.
// Continue using its resident red worker's capabilities until it restarts.
export const usesIsolatedRed = redEvidence.usesIsolatedRed ?? redEvidence.usesDeliveryRed;

// A newly created, explicitly frozen test is allowed. An old assertion changed
// before registration requires a controller decision, even when the rest match.
export function registrationProblem(root,task,changes = registrationChanges(root,task)) {
  return changes?.implementationChanged ? "implementation" : changes?.changedTests.length ? "existing-tests" : undefined;
}

export function registrationChanges(root,task) {
  if (!task.testMode || !task.scopePolicy || !task.developerChecksPending || !task.baseline) return;
  const base = task.baseline, paths = task.verification.testWrites;
  const expected = usesIsolatedRed(task) ? task.redBaseline.registrationSources ?? base.sources : (task.redBaseline ?? base).sources;
  const implementationChanged = expected !== fingerprint(root,task.writes,paths,undefined,{eol:base.fingerprintEol});
  const current = Object.create(null);
  const unchanged = base.tests === fingerprint(root,paths,[],undefined,{eol:"raw",fileDigests:current});
  const frozen=base.initialTests;
  // Older tickets have only the aggregate. Review the full set when it differs.
  const changedTests = unchanged ? [] : !frozen ? [...paths] :
    [...new Set([...Object.keys(frozen),...Object.keys(current)])].filter(file =>
      !Object.hasOwn(current,file) || !Object.hasOwn(frozen,file) || current[file] !== frozen[file] &&
      !(frozen[file] === null && paths.includes(file) && /^[a-f0-9]{64}$/.test(current[file])));
  return {implementationChanged, changedTests};
}

export function registrationRecovery(task,problem,git) {
  const taskId = task.id, paused = task.state === "paused";
  const reason = problem === "existing-tests" ? "首次登记检查前既有测试已变化，须核对原断言和当前字节" :
    "登记前实现已变化，须在原取红实现未变化时登记新红检查，保留现场，由主控核对历史取红快照";
  const pause = { command:"yieldForSchedule",ownerRole:"developer",args:{taskId,reason} };
  const action = problem === "existing-tests" ?
    {command:"reviseSchedule",ownerRole:"controller",args:{taskId,refreshBaseline:true,expectedHead:git.head,
      ownedDirty:scopePaths([...(task.ownedDirty ?? []),...git.dirty.filter(f=>coversPath(task.writes,f))])},
      requiredParameters:["reason"]} :
    {command:"reviseSchedule",ownerRole:"controller",args:{taskId,realignRedBaseline:true,expectedHead:git.head},
      requiredParameters:["redBaselineHead","reason"]};
  return {reason:reason+"。不要重复登记、移动文件或覆盖工作树。",problem,
    nextAction:paused || problem==="implementation" ? action : pause, actionRequired:action};
}

const outputPattern=/^(?:(?:apps|packages)\/[a-z0-9_-]+\/)?(?:dist|build|out)$/i;

// Only output directories of a declared build step inside an already
// authorized package can be inferred. Never infer input or source rights.
export function buildArtifact(root,task,git,check,file) {
  if (!outputPattern.test(file) || !check.preSteps?.some(s=>s.outputs.includes(file)) ||
      overlaps([file],[...task.writes,...task.reads,...(task.scopePolicy.deny ?? [])])) return false;
  const prefix=file.slice(0,file.lastIndexOf("/")+1);
  if (!task.writes.some(f=>f.startsWith(prefix+"src/")) ||
      [...git.tracked].some(f=>f===file.toLowerCase() || f.startsWith(file.toLowerCase()+"/")) ||
      overlaps(git.dirty,[file])) return false;
  let dir=root;
  for (const part of file.split("/")) {
    dir=join(dir,part);
    if (!existsSync(dir)) continue;
    const info=lstatSync(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
  }
  try { readGit(root,["check-ignore","-q","--",file+"/"]); return true; }
  catch(error) { if (error.status===1) return false; throw error; }
}

export function prepareRecipes(task,checks,warnings) {
  const approved=task.ticketContract?.checkResources ?? [];
  return checks.map(raw=>{
    const check={...raw}, filled=[];
    if (check.inputs === undefined && ["green","red","full"].includes(check.stage)) {
      check.inputs=scopePaths([...task.writes,...task.reads]);
      filled.push("inputs");
    }
    if (check.resources===undefined && approved.length) {
      check.resources=[...approved];
      filled.push("resources");
    }
    const pre=check.preSteps;
    if (Array.isArray(pre) && pre.length===1 && pre[0] && pre[0].outputs===undefined &&
        Array.isArray(check.requiredArtifacts) && check.requiredArtifacts.length &&
        check.requiredArtifacts.every(f=>typeof f==="string" && outputPattern.test(f))) {
      check.preSteps=[{...pre[0],outputs:[...check.requiredArtifacts]}];
      filled.push("preSteps.outputs");
    }
    if (Array.isArray(check.inputs) && Array.isArray(check.preSteps)) {
      const outputs=check.preSteps.flatMap(step=>step?.outputs ?? []);
      const next=check.inputs.filter(file=>!outputs.includes(file) || !outputPattern.test(file));
      if (next.length && next.length!==check.inputs.length) {
        check.inputs=next;
        filled.push("outputs 从 inputs 分离");
      }
    }
    if (filled.length) warnings.push({path:"verification.checks."+check.id,
      message:"已补齐 "+filled.join("、"),inputs:check.inputs,resources:check.resources});
    return check;
  });
}

export function browserDeclarations(root,task) {
  return task.verification.testWrites.filter(file=>policy.browserSpec?.(root,file) &&
    !task.verification.browserE2E?.some(entry=>entry.file===file));
}

export function recipeGuide(task,root) {
  const probes=task.verification.checks.filter(c=>["independent","controller"].includes(c.stage));
  return {inputs:[...new Set([...task.writes,...task.reads])],resources:task.ticketContract?.checkResources ?? [],
    independent:probes.map(({id,argv,inputs,covers})=>({id,argv,inputs,covers})),
    acceptanceIds:task.verification.acceptance.map(ac=>ac.id),
    ...(root && policy.browserSpec && {browserE2ERequired:browserDeclarations(root,task)}),
    browserE2EFields:["file","title","reason","covers"],preStepFields:["argv","outputs","timeoutMs"],
    instruction:"先登记检查，再编写测试。浏览器用例须在 browserE2E 绑定实际文件、标题、理由和 AC。红绿及 full 省略 inputs 时绑定本票全部读写，省略 resources 时使用预批检查资源。仅实际使用的资源可显式填写。构建输出单列 preSteps.outputs。独立探针不能与开发命令或完整覆盖重复。"};
}
