// Retain the original red, then run its frozen command in a second, private
// tree built from the rejected delivery. Neither result replaces the other.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { coversPath, fingerprint, implementationFingerprint, scopePaths } from "./files.mjs";
import { captureRedDelivery } from "./red-delivery-snapshot.mjs";
import { redReceiptValid, redSnapshotValid } from "./red-evidence.mjs";
import { structuredAssertions } from "./structured-assertions.mjs";
import { candidateFingerprint, snapshotFingerprint, verify } from "./quality.mjs";

const enabled = task => task.testMode === true && task.validationVersion === 1 && task.automationVersion === 1 && task.verification;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = message => verify(false, "evidence-missing", message);
const signature = check => [check.argv,check.preSteps ?? [],check.requiredArtifacts ?? [],scopePaths(check.inputs)];
const compatible = (r,g) => r?.stage === "red" && g?.stage === "green" &&
  isDeepStrictEqual(signature(r),signature(g)) && r.covers.some(id => g.covers.includes(id));
const markerLine = output => output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).find(line =>
  /^\s*(?:AssertionError(?: \[ERR_ASSERTION\])?|Assertion failed)\s*:/i.test(line));

export function captureReworkProbe(store, root, task, args, sameContent, retain) {
  const target = args.repro;
  if (target !== undefined) {
    verify(enabled(task) && task.candidate && !args.adjustScope && sameContent,
      "contract-invalid", "定向复现须基于新版测试票当前可核对的退回候选，不能与范围调整混用");
    const check = id => task.verification.checks.find(c=>c.id===id);
    verify(target && Object.keys(target).every(k=>["redId","greenId","marker"].includes(k)) &&
      compatible(check(target.redId),check(target.greenId)) && typeof target.marker==="string" &&
      target.marker.trim()===target.marker && target.marker.length>=4 && target.marker.length<=160 &&
      !/[\r\n\0]/.test(target.marker) && !/^(?:AssertionError|ERR_ASSERTION|Assertion failed:?|LINGFLOW_ASSERTION|SCRIPT ERROR:?)$/i.test(target.marker) &&
      target.marker!==check(target.redId).expectedOutput, "contract-invalid",
      "repro 须指定同命令同输入的 redId、greenId 和仅此反例的断言文字 marker（4–160 字符）");
  }
  if (!enabled(task) || !task.candidate || args.adjustScope && retain) return;
  const report = task.reports.at(-1);
  const manifest = task.deliveredManifest;
  const probe = { candidate:task.candidate, reportId:report?.id, reviewId:task.reviews?.findLast(r=>r.candidate===task.candidate)?.id,
    ...(target && {target}), guidance:target ? "补上含指定 marker 的定向断言，重新取红，核对退回候选复现后再交付。" :
      "补上返工断言后照常取红。平台另验退回候选。未指定 marker 时需独立检查新反例是否命中。" };
  try {
    if (!sameContent || manifest?.reportId!==report?.id || report.candidate!==task.candidate ||
        snapshotFingerprint(manifest.files)!==task.candidate) fail("退回候选与交付清单不符");
    const {testWrites,checks} = task.verification;
    const eol = task.baseline.fingerprintEol;
    const originals = implementationFingerprint(root,task,eol);
    const raw = implementationFingerprint(root,task,"raw");
    const entries=[];
    for (const [file,sha256] of Object.entries(raw.sourceFiles)) {
      if (sha256==="directory") continue;
      if (!sha256 || manifest.files[file]!==originals.sourceFiles[file]) fail("退回实现文件缺失或已变化");
      entries.push({file,sha256,taskId:task.id,reportId:report.id});
    }
    if (!entries.length) fail("无可冻结的退回实现文件");
    const deliveries = captureRedDelivery(store,root,{...task,redBaseline:undefined},entries);
    const sharedInputs = [];
    const outside = scopePaths([...task.reads,...checks.filter(c=>c.stage==="red").flatMap(c=>c.inputs)])
      .filter(file=>!coversPath(task.writes,file));
    const files = Object.create(null);
    fingerprint(root,outside,[],undefined,{eol:"raw",fileDigests:files});
    for (const [file,sha256] of Object.entries(files)) {
      if (sha256==="directory") fail("退回候选的只读目录不能按单文件复现");
      sharedInputs.push({file,sha256});
    }
    probe.snapshot = { head:manifest.head, sources:originals.sources, writes:[...task.writes], deliveries, sharedInputs };
    probe.previousTests = fingerprint(root,testWrites,[],undefined,{eol:"raw"});
    if (candidateFingerprint(root,task,eol)!==task.candidate) fail("退回候选在冻结期间已变化");
  } catch (error) {
    if (target) fail("无法冻结指定反例的退回候选。请核对交付清单、读集、原始文件与私有副本后再试。");
    probe.guidance = "无法可靠重建退回候选，仍须按原票完成全部检查并独立核对返工反例。";
    delete probe.snapshot;
  }
  task.reworkProbe = probe;
}

export function attachReworkProbe(task,job) {
  const p=task.reworkProbe;
  if (!enabled(task) || !p?.snapshot || !isDeepStrictEqual(task.writes,p.snapshot.writes)) return;
  if (job.check.stage==="green")
    job.reworkTestProof=fingerprint(job.root,task.verification.testWrites,[],undefined,{eol:"raw"});
  if (job.check.stage!=="red" || p.previousTests===job.redTestProof ||
      p.target && p.target.redId!==job.check.id) return;
  const green=task.verification.checks.find(g=>compatible(job.check,g) && (!p.target || g.id===p.target.greenId));
  if (green) job.reworkProbe={...p,greenId:green.id};
}

function differentialJob(job) {
  const {reworkProbe, ...rest}=job;
  const marker=reworkProbe.target?.marker;
  return {...rest,id:job.id+"-diff",automaticIsolation:true,redDeliveryIsolation:true,
    ...(marker && {check:{...job.check,expectedOutput:marker,failureOutput:marker}}),
    redImplementationBaseline:reworkProbe.snapshot.sources,redSnapshot:reworkProbe.snapshot};
}

function compare(job,receipt,output) {
  const proposed=differentialJob(job);
  if (receipt.id!==proposed.id || receipt.outputHash!==digest(output) || receipt.stale ||
      receipt.redProofDiagnostics?.verdict!=="valid" || !receipt.expectedOutputSeen ||
      !redSnapshotValid(proposed,receipt) || !redReceiptValid(proposed.check,receipt,output)) return false;
  const marker=job.reworkProbe.target?.marker;
  const structured=structuredAssertions(proposed.check,output.replace(/\x1b\[[0-9;]*m/g, ""),marker);
  if (structured) return Boolean(structured.assertionSignature && structured.assertionMarkerSeen);
  const assertion=markerLine(output);
  return Boolean(assertion && (!marker || assertion.slice(assertion.indexOf(":")+1).trim()===marker));
}

// The child uses the same worker, the exact approved recipe and no probe of
// its own. Its deadline stays inside the parent's original total budget.
export function runReworkProbe(job,directory,deadline,result) {
  if (!result.failureOutputSeen || !result.expectedOutputSeen || result.environmentFailure || result.stale || result.timedOut ||
      result.truncated || result.launchError || job.redSnapshot && result.redProofDiagnostics?.verdict!=="valid")
    return {state:"red-unverified"};
  try {
    const child=differentialJob(job);
    const sub=path.join(directory,"rework");
    const remaining=deadline-Date.now();
    if (remaining<1000) return {state:"budget-exhausted"};
    child.check={...child.check,timeoutMs:remaining-500};
    child.reworkDeadline=deadline-500;
    mkdirSync(sub);
    writeFileSync(path.join(sub,"request.json"),JSON.stringify(child),{flag:"wx"});
    const tempRoot=realpathSync(tmpdir());
    const relative=path.relative(job.root,tempRoot);
    if (!path.isAbsolute(relative) && relative!==".." && !relative.startsWith(".."+path.sep)) return {state:"replay-unavailable"};
    const scratch=mkdtempSync(path.join(tempRoot,"lingflow-rework-"));
    let launched;
    try {
      launched=spawnSync(process.execPath,[fileURLToPath(new URL("./check-worker.mjs",import.meta.url)),sub],
        {windowsHide:true,stdio:"ignore",timeout:Math.max(1,deadline-Date.now()),
          env:{...process.env,TEMP:scratch,TMP:scratch,TMPDIR:scratch}});
    } finally {
      if (path.dirname(scratch)!==tempRoot || !path.basename(scratch).startsWith("lingflow-rework-") ||
          realpathSync(scratch)!==scratch) throw Error("隔离返工目录越界");
      rmSync(scratch,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    }
    if (launched.error?.code==="ETIMEDOUT" || Date.now()>=deadline) return {state:"budget-exhausted"};
    if (launched.status!==0 || launched.error) return {state:"replay-unavailable"};
    const receipt=JSON.parse(readFileSync(path.join(sub,"result.json"),"utf8"));
    const output=readFileSync(path.join(sub,"output.txt"),"utf8");
    if (!compare(job,receipt,output)) return {state:"not-reproduced",verdict:receipt.redProofDiagnostics?.verdict};
    return {state:job.reworkProbe.target?"target-hit":"assertion-observed",receipt};
  } catch { return {state:"replay-unavailable"}; }
}

function observed(job,probe) {
  const replay=job?.receipt?.reworkProbe;
  if (!replay?.receipt || !job.output || job.reworkProbe?.reportId!==probe.reportId ||
      job.reworkProbe.candidate!==probe.candidate || !isDeepStrictEqual(job.reworkProbe.snapshot,probe.snapshot) ||
      !isDeepStrictEqual(job.reworkProbe.target,probe.target)) return false;
  try {
    const log=path.join(path.dirname(job.output),"rework","output.txt");
    return compare(job,replay.receipt,readFileSync(log,"utf8"));
  } catch {return false;}
}

// Both callers have already verified the original red, the current green and
// all full/regression gates. Reuse their precise references, not newer jobs.
export function reworkProof(state,task,references,report) {
  const p=task.reworkProbe;
  if (!enabled(task) || !p) return;
  const jobs=references.map(r=>state.checkJobs.find(j=>j.id===r.jobId && j.taskId===task.id)).filter(Boolean);
  const red=jobs.find(j=>j.check.stage==="red" && observed(j,p));
  const green=red && jobs.find(j=>j.check.id===red.reworkProbe.greenId && compatible(red.check,j.check));
  const pair=red && green && red.redTestProof!==p.previousTests && red.revision===green.revision &&
    red.scheduleVersion===green.scheduleVersion && red.redTestProof===green.reworkTestProof &&
    green.createdAt>=red.finishedAt && !green.receipt?.truncated;
  if (p.target && (!pair || red.check.id!==p.target.redId || green.check.id!==p.target.greenId ||
      report && (report.reworkCheck?.redJobId!==red.id || report.reworkCheck?.greenJobId!==green.id)))
    fail("缺少退回候选的指定反例复现与同脚本修复后通过证据。核对断言 marker、退回副本及检查日志，重新取红并执行绿组。");
  return {candidate:p.candidate,reportId:p.reportId,reviewId:p.reviewId,
    state:!pair ? "not-reproduced" : p.target ? "target-verified" : "assertion-observed",
    ...(pair && {redJobId:red.id,greenJobId:green.id,outputHash:red.receipt.reworkProbe.receipt.outputHash}),
    ...(p.target ? {marker:p.target.marker} : {guidance:"自动观察不代表已复现特定问题。核对退回副本日志及审查反例。"})};
}
