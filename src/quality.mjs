import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { snapshotGodotCommand } from "./structured-assertions.mjs";
import { verifyRegisteredFiles } from "./scope-policy.mjs";
import { readRedDelivery } from "./red-delivery-snapshot.mjs";
import { classifySourceEdit, frozenSourceBytes, isRecordAppend, sourceFileFingerprint } from "./source-edit.mjs";
import { planningDiff, readSpecVersion, specImpact, planningDecisionOptions } from "./spec-revision.mjs";
import { checkShape, invalidPlan, planSchema, unknownFields, violation } from "./plan-schema.mjs";
import { alignBrowserArgv, assertCheckOwnership, freezeBrowserChecks, INDEPENDENT_LIMIT_MS, normalizeBrowserArgv } from "./verification-policy.mjs";
import { splitHiveTickets, ticketSourcePaths } from "./hive-plan.mjs";
import { sameTicketTerms } from "./planning-contract.mjs";
import { coversPath, fingerprint, fingerprintEntries, fingerprintEol, implementationFingerprint, implementationTreeFingerprint, normalizeEol, overlaps, ownershipFingerprints, scopePaths, sharedInputBytes } from "./files.mjs";
import { commandProgress, gitCommandTimeout } from "./execution-policy.mjs";
import { ownershipPolicy } from "./ownership-policy.mjs";
import { preparationContract } from "./check-preparation.mjs";
import { probeSeparationIssues } from './probe-separation.mjs';

const stages = ["red", "green", "full", "regression", "independent", "controller"];
export const dimensions = ["requirements", "implementation", "system"];
export const verificationCodes = ["contract-invalid", "evidence-missing", "quality-failed"];

export function verify(value, code, message) {
  if (!value) throw Object.assign(Error(message), { verificationCode: code });
  return value;
}

function requireValue(value, message) {
  if (!value) throw Error(message);
  return value;
}

export function list(value, label, max = 40) {
  return requireValue(
    Array.isArray(value) && value.length <= max && value,
    label + "格式无效",
  );
}

export function key(value, label) {
  return requireValue(
    typeof value === "string" && /^[\w.-]{1,80}$/.test(value) && value,
    label + "必须是稳定编号",
  );
}

function note(value, label) {
  return requireValue(
    typeof value === "string" &&
      value.trim() &&
      value.length <= 8000 &&
      value.trim(),
    label + "不能为空或过长",
  );
}

export function commandArgs(value) {
  const argv = list(value, "检查命令", 32);
  requireValue(
    argv.length &&
      argv.every(
        (arg) =>
          typeof arg === "string" && arg.length <= 2048 && !arg.includes("\0"),
      ),
    "检查命令必须使用 argv 数组",
  );
  requireValue(
    ["node", "npm"].includes(argv[0]) ||
      (path.isAbsolute(argv[0]) && /\.(exe|com)$/i.test(argv[0])),
    "检查程序必须为 node、npm 或绝对 .exe/.com 路径",
  );
  return argv;
}

export function planSources(root, value, keepText = false) {
  requireValue(
    value && typeof value === "object",
    "请引用已确认的 spec、tickets、planned attempts",
  );
  const files = ticketSourcePaths(root, value);
  const fields = files ? ["spec", "attempts", ...files.map((_, index) => "ticket:" + index)] : ["spec", "tickets", "attempts"];
  return Object.fromEntries(
    fields.map((field) => {
      const sourceFile = field.startsWith("ticket:") ? files[Number(field.slice(7))] : value[field];
      try {
        const [file] = scopePaths([sourceFile]);
        const absolute = path.resolve(root, file);
        const stat = lstatSync(absolute);
        requireValue(
          stat.isFile() && stat.size <= 128 * 1024,
          "规划来源必须是 128 KiB 以内的项目文档",
        );
        const digest = fingerprint(root, [file], [], undefined, { eol: "raw" });
        const document = { file, digest };
        if (keepText) {
          document.text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(absolute));
          requireValue(document.text.trim() && !document.text.includes("\0") && fingerprint(root, [file], [], undefined, { eol: "raw" }) === digest,
            "规划文档必须是非空、稳定的 UTF-8 文本");
        }
        return [field, document];
      } catch (error) {
        throw Object.assign(Error(`sources.${field}（${typeof sourceFile === "string" ? JSON.stringify(sourceFile) : "未填写"}）：${error.message}。请填写存在的 UTF-8 项目相对文件，例如 {"${field}":"${field}.md"}。`, { cause: error }), { verificationCode: "contract-invalid" });
      }
    }),
  );
}

export function cumulativeCheck(input, members, root) {
  const argv = commandArgs(input.argv);
  assertCheckOwnership(root, { id: input.key, stage: "batch", argv });
  const inputs = scopePaths(input.inputs);
  const timeoutMs = input.timeoutMs ?? 300000;
  requireValue(
    inputs.length &&
      Number.isSafeInteger(timeoutMs) &&
      timeoutMs >= 100 &&
      timeoutMs <= 3600000,
    "累计检查须声明输入及有效超时",
  );
  const resources = list(input.resources ?? [], "累计检查资源").map((value) =>
    note(value, "资源").toLowerCase(),
  );
  const covers = list(input.covers, "累计检查覆盖").map((entry) => {
    const task = members.find((member) => member.ticketKey === entry?.ticket);
    const acceptance = list(entry?.acceptance, "累计验收条款");
    requireValue(
      task &&
        acceptance.length &&
        acceptance.every((id) =>
          task.verification.acceptance.some((ac) => ac.id === id),
        ),
      "累计检查须映射到成员票的真实验收条款",
    );
    return { taskId: task.id, acceptance };
  });
  requireValue(
    members.every((task) => covers.some((entry) => entry.taskId === task.id)),
    "累计检查须覆盖每张成员票",
  );
  return {
    id: key(input.key, "批次"),
    stage: "batch",
    ownershipPolicy: 1,
    argv,
    inputs,
    timeoutMs,
    resources,
    covers,
    expectedExit: 0,
    ...(input.failureOutput !== undefined && { failureOutput: note(input.failureOutput, "断言失败标记") }),
    expectedOutput: input.expectedOutput === undefined || input.expectedOutput === "" ? "" : note(input.expectedOutput, "预期输出"),
  };
}

export function readVerification(input, { root, writes, risk, automationVersion, warnings = [], prefix = "verification", developerChecksPending = false, scopePending = false }) {
  const issues = [];
  const add = (path, message, expected, remedy, replacement) =>
    issues.push(violation(prefix + path, message, expected, remedy, replacement));
  const attempt = (path, expected, remedy, fn, fallback) => {
    try { return fn(); } catch (error) { add(path, error.message, expected, remedy); return fallback; }
  };
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalidPlan([violation(prefix, "实施票必须提供冻结的 verification 检查方案", planSchema.tickets[0].verification,
      "填入验收条款、测试文件和可执行的检查后重新预检")]);
  unknownFields(input, ["acceptance","testWrites","checks","browserE2E"], prefix, warnings);
  const acceptance = attempt(".acceptance", planSchema.tickets[0].verification.acceptance, "补齐稳定 AC 编号和原票正文", () =>
    list(input.acceptance, "验收条款").map((ac) => ({id:key(ac?.id,"验收条款"),text:note(ac?.text,"验收条款")})), []);
  const acIds = new Set(acceptance.map((ac) => ac.id));
  if (!acIds.size || acIds.size !== acceptance.length) add(".acceptance","验收条款编号不能为空或重复",["AC-1"],"逐条补齐且去重");
  const testWrites = attempt(".testWrites", ["test/example.test.cjs"],"填写实际要改的测试文件",()=>scopePaths(input.testWrites ?? []),[]);
  if ((!testWrites.length && !(developerChecksPending && scopePending)) || testWrites.some((file)=>!coversPath(writes,file)))
    add(".testWrites","必须声明写入范围内的行为测试文件",["test/example.test.cjs"],"把必改测试加入 writes 与 testWrites；只读回归文件放入 inputs");
  const entries = attempt(".checks", [checkShape],"提交冻结检查数组",()=>list(input.checks ?? (developerChecksPending ? [] : undefined),"检查方案",20),[]);
  const checks = [], ownershipChecks = [];
  for (const [index, check] of entries.entries()) {
    const at = ".checks[" + index + "]";
    const before = issues.length;
    unknownFields(check, ["id","stage","argv","inputs","covers","timeoutMs","expectedExit","expectedOutput","failureOutput","deriveRed","redExpectedOutput","redExpectedExit","redMode","preSteps","requiredArtifacts","resources","assertionAdapter","externalArtifacts"], prefix+at, warnings);
    const id = attempt(at+".id",checkShape.id,"为检查分配唯一稳定编号",()=>key(check?.id,"检查"));
    const stage = check?.stage;
    if (!stages.includes(stage)) add(at+".stage","未知检查阶段",stages,"选择适用阶段");
    if (check?.redMode !== undefined && (stage !== "red" || check.redMode !== "auto-revert"))
      add(at+".redMode", "redMode 仅支持红检查的 auto-revert", "auto-revert", "在显式 red 检查声明隔离取红模式");
    const argv = attempt(at+".argv",checkShape.argv,"使用参数数组，不用 shell 字符串",()=>{
      const args=commandArgs(normalizeBrowserArgv(check?.argv));
      if (automationVersion!==1) return args;
      const frozen=snapshotGodotCommand(root,args);
      if (frozen.some((v,i)=>v!==args[i])) warnings.push({path:prefix+at+".argv",message:"Godot 项目与脚本已转换为隔离副本可用的相对路径",argv:frozen});
      return frozen;
    },[]);
    const covers = attempt(at+".covers",stage==="regression"?[]:checkShape.covers,"引用现有 AC；regression 不计 AC 覆盖",()=>[...new Set(list(check?.covers ?? (stage==="regression"?[]:undefined),"检查覆盖"))],[]);
    if ((stage==="regression" ? covers.length : !covers.length || covers.some((ac)=>!acIds.has(ac))))
      add(at+".covers","检查必须关联已有验收条款；regression 的 covers 必须为空",stage==="regression"?[]:[...acIds],"补上真实覆盖的 AC，或将纯回归标成 regression",
        stage === "regression" ? { path: prefix + at + ".covers", value: [] } : undefined);
    const inputs = attempt(at+".inputs",checkShape.inputs,"填写所有实际输入的项目相对路径",()=>scopePaths(check?.inputs),[]);
    if (!inputs.length) add(at+".inputs","检查必须声明实际输入",checkShape.inputs,"填写检查实际读取的路径");
    const controller = ["independent","controller"].includes(stage);
    if (developerChecksPending && !controller)
      add(at+".stage", "开发登记模式只允许在派发时冻结主控探针", ["independent","controller"], "开发接票后用 registerChecks 登记自己的检查");
    const timeoutMs = check?.timeoutMs ?? (controller?15000:120000);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs<100 || timeoutMs>3600000)
      add(at+".timeoutMs","检查超时须在 100ms 到 1 小时之间",120000,"填写有效毫秒值",
        { path: prefix+at+".timeoutMs", value: controller ? 15000 : 120000 });
    else if (controller && timeoutMs>INDEPENDENT_LIMIT_MS)
      add(at+".timeoutMs","主控收口检查限低负载短探针：limit="+INDEPENDENT_LIMIT_MS+" actual="+timeoutMs,INDEPENDENT_LIMIT_MS,"将长验证移到开发 full/regression 或累计批次；主控保留短探针",
        { path: prefix+at+".timeoutMs", value: INDEPENDENT_LIMIT_MS });
    const expectedExit = stage==="red" ? (check.expectedExit??1) : 0;
    // A serialized silent-success recipe contains "". Red still requires a nonempty assertion marker below.
    const expectedOutput = check?.expectedOutput === undefined || check.expectedOutput === "" ? "" :
      attempt(at+".expectedOutput","AssertionError: expected behavior",stage === "red" ? "填入对应断言的实际失败标记" :
        "成功时无输出的检查可省略 expectedOutput 或填写空串",()=>note(check.expectedOutput,"预期输出"),"");
    if (stage==="red" && (!Number.isInteger(expectedExit)||expectedExit<1||expectedExit>125||!expectedOutput))
      add(at+".expectedOutput","红阶段须指定预期失败退出码和失败输出",{expectedExit:1,expectedOutput:"AssertionError: expected behavior"},"用同一检查的真实反例，声明退出码和断言失败标记");
    const failureOutput = check?.failureOutput===undefined ? undefined :
      attempt(at+".failureOutput","AssertionError","填写可定位的断言失败标记",()=>note(check.failureOutput,"断言失败标记"));
    const preparation = attempt(at+".preSteps", {preSteps:[{argv:["npm","run","build"],outputs:["apps/web/dist"]}]}, "声明构建命令、独立产物路径和实际 inputs", () => preparationContract({ ...check, inputs, timeoutMs }, writes, commandArgs), {});
    const resources = attempt(at+".resources", ["port:4174"], "声明作业运行期间独占的端口、数据库或其他资源", () =>
      [...new Set(list(check?.resources ?? [], "作业共享资源", 20).map(resource => note(resource, "作业资源").toLowerCase()))].sort(), []);
    if(preparation.preSteps?.length&&timeoutMs<300000)warnings.push({path:prefix+at+'.timeoutMs',
      message:'构建前置可能占满预算：preSteps 与实际检查共享 '+timeoutMs+'ms 总时限',
      timeoutMs,preStepBudgetMs:preparation.preSteps.reduce((sum,step)=>sum+step.timeoutMs,0),
      remedy:'按构建实测下限为新票预留至少三倍前置预算，并给每一步填写合理 timeoutMs；本提示不修改冻结检查。'});
    if (controller && preparation.preSteps?.length) add(at+".preSteps", "主控短探针不能执行构建前置", [], "将构建交开发检查");
    const external = check.externalArtifacts;
    if (external !== undefined && (stage !== "full" || !Array.isArray(external) || !external.length ||
        external.length > 10 || external.some(file=>typeof file!=="string" || !path.isAbsolute(file) ||
        file.includes("\0") || file.split(/[\\/]/).includes("..")) || new Set(external.map(file=>path.normalize(file).toLowerCase())).size !== external.length))
      add(at+".externalArtifacts", "外部交付仅限 full 的 1 到 10 个不重复的绝对文件路径", [], "指定已配置交付目录内的实际打包文件");
    const candidate = { id, stage, argv, covers, inputs, timeoutMs, expectedExit, expectedOutput,
      ...(external!==undefined && {externalArtifacts:external}),
      ...(check.redMode && { redMode: check.redMode }),
      ...(resources.length && { resources }), ...(failureOutput&&{failureOutput}), ...(preparation.requiredArtifacts?.length && preparation) };
    if (stages.includes(stage) && argv.length && inputs.length) ownershipChecks.push({ candidate, at });
    if (issues.length === before) checks.push(candidate);
  }
  alignBrowserArgv(checks, input.browserE2E, warnings, prefix, entries);
  for(const issue of probeSeparationIssues(checks))add('.checks.'+issue.checkId+'.'+issue.field,issue.message,
    {separateFrom:issue.developerCheckId},'使用实际独立、低负载且输入范围较小的探针；不复制开发 full/regression，缺证用 rework + evidence 回投责任成员');
  const recipe = (check) => JSON.stringify([check.argv,[...check.covers].sort(),check.inputs, check.preSteps ?? [], check.requiredArtifacts ?? [], check.resources ?? []]);
  for (const green of checks.filter((c)=>c.stage==="green")) {
    const raw = entries.find((c)=>c?.id===green.id);
    if (!(raw?.deriveRed === true || raw?.redExpectedOutput !== undefined || green.failureOutput) ||
        checks.some((c)=>c.stage==="red"&&recipe(c)===recipe(green))) continue;
    const marker = raw.redExpectedOutput ?? green.failureOutput ?? (green.expectedOutput || undefined);
    const exit = raw.redExpectedExit ?? 1;
    if (typeof marker!=="string" || !marker.trim() || marker.length>8000 || !Number.isInteger(exit) || exit<1 || exit>125 || green.id.length>76) {
      add(".checks."+green.id+".deriveRed", typeof marker !== "string" || !marker.trim()
        ? "本案缺少 failureOutput 声明。派生红须从 redExpectedOutput、green.failureOutput 或 green.expectedOutput 提供真实失败标记"
        : "无法安全派生 red：失败标记、退出码或派生编号无效",
      {deriveRed:true,redExpectedExit:1,redExpectedOutput:"实际断言失败标记"},"填写预期失败用例的真实断言标记，或显式声明 red");
      continue;
    }
    checks.push({...green,id:green.id+"-red",derivedFrom:green.id,stage:"red",expectedExit:exit,expectedOutput:marker.trim(),failureOutput:marker.trim()});
    warnings.push({path:prefix+".checks."+green.id,message:"已派生 "+green.id+"-red；仍须真实执行并核对断言"});
  }
  if (new Set(checks.map((c)=>c.id)).size!==checks.length || checks.length>20)
    add(".checks","检查编号不能重复且最多 20 条","unique ids; <=20","重命名重复检查或合并相同职责");
  const red=checks.filter((c)=>c.stage==="red"), green=checks.filter((c)=>c.stage==="green");
  for (const [from,to,missing] of [[red,green,"green"],[green,red,"red"]]) {
    for(const c of from) {
      if(to.some((other)=>recipe(other)===recipe(c)))continue;
      const keys = ["argv","covers","inputs","preSteps","requiredArtifacts","resources"];
      const values = JSON.parse(recipe(c));
      const nearest=to.map((other)=>({other,fields:JSON.parse(recipe(other)).map((v,i)=>JSON.stringify(v)===JSON.stringify(values[i])?null:keys[i]).filter(Boolean)}))
        .sort((a,b)=>a.fields.length-b.fields.length)[0];
      add(".checks."+c.id,"局部红绿必须成对；缺少 "+missing+(nearest?"（"+nearest.other.id+" 不同字段："+nearest.fields.join("、")+"）":""),
        {stage:missing,argv:c.argv,covers:c.covers,inputs:c.inputs}, missing==="red"?"在 green 声明 deriveRed:true 和 redExpectedOutput，或添加同键 red":"复制配对键添加 green，期望退出码为 0");
    }
  }
  if (!developerChecksPending && !red.length && !green.length) add(".checks","缺少 red 和 green",checkShape,"按同一 argv、inputs、covers 添加红绿检查");
  const full = new Set(checks.filter((c)=>c.stage==="full").flatMap((c)=>c.covers));
  const uncovered = acceptance.filter((ac)=>!full.has(ac.id)).map((ac)=>ac.id);
  if (!developerChecksPending && uncovered.length) add(".checks","完整检查未覆盖验收条款："+uncovered.join("、"),{stage:"full",covers:uncovered},"添加真实验证这些 AC 的 full 检查，保持原 AC");
  if (risk!=="high"&&!checks.some((c)=>c.stage==="independent")) add(".checks","免审实施票必须指定主控独立验收检查",{...checkShape,stage:"independent",timeoutMs:15000},"增加真实、低负载的独立探针");
  if (risk==="high"&&checks.some((c)=>c.stage==="independent")) add(".checks","高风险实施票走独立审查",{stage:"controller"},"如确需主控短探针，改用 controller");
  for (const { candidate: check, at } of ownershipChecks) attempt(check.id ? ".checks."+check.id : at,check.stage==="regression"?{stage:"regression",covers:[]}:{...checkShape,timeoutMs:INDEPENDENT_LIMIT_MS},
    "主控仅用短探针；浏览器回归用 regression，证据检查绑定具名用例",()=>assertCheckOwnership(root,check));
  for (const [index, entry] of (Array.isArray(input.browserE2E) ? input.browserE2E : []).entries())
    unknownFields(entry, ["file","title","reason","covers"], prefix+".browserE2E["+index+"]", warnings);
  for (const [index, ac] of (Array.isArray(input.acceptance) ? input.acceptance : []).entries())
    unknownFields(ac, ["id","text"], prefix+".acceptance["+index+"]", warnings);
  const browserE2E=freezeBrowserChecks(root, input.browserE2E === undefined ? [] : input.browserE2E, checks, testWrites, acIds,
    (path,message,expected,remedy,replacement)=>{
      const index = replacement ? entries.findIndex(entry => entry?.id === replacement.checkId) : -1;
      add(path,message,expected,remedy,index < 0 ? undefined :
        { path: prefix + ".checks[" + index + "]." + replacement.field, value: replacement.value });
    }, developerChecksPending);
  if(issues.length) throw invalidPlan(issues);
  // The platform chooses the adapter. A submitted check cannot opt a legacy ticket into it.
  if (automationVersion===1) for (const check of checks)
    if (check.stage==="red") check.assertionAdapter="structured-v1";
  return {acceptance,testWrites,checks,browserE2E};
}

export function evidenceJobs(ids, checks, label, acceptanceId) {
  const selected = Array.isArray(ids) && ids.length && ids.length <= checks.length &&
    ids.map((id) => checks.find((check) => check.checkId === id &&
      !["red", "regression"].includes(check.stage) && (!acceptanceId || check.covers.includes(acceptanceId))));
  verify(selected && selected.every(Boolean) && new Set(ids).size === ids.length,
    "evidence-missing", label + "须引用适用的已通过检查 checkIds。红检查和回归检查不能作为此项证据。当前可用 " +
      (checks.filter(c=>!["red","regression"].includes(c.stage) && (!acceptanceId || c.covers.includes(acceptanceId)))
        .map(c=>c.checkId).join("、") || "暂无，请先完成对应检查"));
  return selected.map(({ checkId, jobId }) => ({ checkId, jobId }));
}

export function threeDimensions(input, checks, field = "") {
  return Object.fromEntries(
    dimensions.map((name) => {
      const item = input?.[name];
      verify(
        ["pass", "issues", "unverified"].includes(item?.state),
        "evidence-missing",
        (field ? `${field}.${name}.state：` : "") + "请提供需求、实现和系统影响三维检查结果",
      );
      return [
        name,
        {
          state: item.state,
          evidence: verify(typeof item.evidence === "string" && item.evidence.trim() &&
            item.evidence.length <= 8000 && item.evidence.trim(), "evidence-missing",
            (field ? `${field}.${name}.note` : name) + "证据不能为空或过长"),
          ...(checks && item.state === "pass" && { evidenceJobs: evidenceJobs(item.checkIds, checks, name) }),
        },
      ];
    }),
  );
}

let roundGitHistory;
export function withRoundGitHistory(work) {
  const previous = roundGitHistory;
  roundGitHistory = { entries: new Map(), bytes: 0 };
  try { return work(); } finally { roundGitHistory = previous; }
}

function immutableGitRead(args, input) {
  const command = args[0] === "--literal-pathspecs" ? args[1] : args[0];
  const objectId = value => /^[a-f0-9]{40,64}$/.test(value);
  const beforePaths = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  if (command === "ls-tree") return objectId(beforePaths.at(-1));
  if (command === "diff" || command === "merge-base") return beforePaths.slice(-2).every(objectId);
  if (command === "log") {
    const range = beforePaths.at(-1)?.split("..");
    return range?.length === 2 && range.every(objectId);
  }
  if (command === "cat-file") return args[1] === "blob" ? objectId(args[2]) :
    args[1] === "--batch" && typeof input === "string" && input.trimEnd().split("\n").every(objectId);
  return false;
}

export function readGit(root, args, encoding = "utf8", input) {
  const cache = roundGitHistory;
  const key = cache && immutableGitRead(args, input) ? JSON.stringify([root, args, encoding, input]) : null;
  if (key && cache.entries.has(key)) return cache.entries.get(key);
  commandProgress({ phaseDetail: "git-" + (args[0] === "--literal-pathspecs" ? args[1] : args[0]) });
  try {
    const result = execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd: root,
      encoding,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: gitCommandTimeout(),
      input: encoding === "buffer" && typeof input === "string" ? Buffer.from(input) : input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    if (key && cache.entries.size < 256 && cache.bytes + Buffer.byteLength(result) <= 8 * 1024 * 1024) {
      cache.entries.set(key, result);
      cache.bytes += Buffer.byteLength(result);
    }
    return result;
  } catch (error) {
    if (error.code === "ETIMEDOUT") error.verificationCode = "ownership-timeout";
    throw error;
  }
}

export function committedFiles(root, base) {
  return new Set(readGit(root, ["ls-tree", "-r", "--name-only", "-z", base, "--"])
    .split("\0").filter(Boolean).map((file) => file.toLowerCase()));
}

export function implementationAtCommit(root, task, head) {
  const proof = implementationSnapshotAtCommit(root, task, head);
  return proof && implementationFingerprint(root, task).sources === proof.sources ? proof : null;
}

export function implementationSnapshotAtCommit(root, task, head) {
  if (!task.writes.length || !/^[a-f0-9]{40,64}$/.test(head)) return null;
  try {
    const readEntry = committedImplementationReader(root, task.writes, head, fingerprintEol);
    return implementationTreeFingerprint(task, fingerprintEol, readEntry);
  } catch (error) {
    if (error.verificationCode === "ownership-timeout") throw error;
    return null;
  }
}

function committedImplementationReader(root, writes, head, eol, sourceFiles = {}) {
  const readEntry = gitTreeReader(root, writes, head);
  return file => {
    const entry = readEntry(file);
    const expected = sourceFiles[file];
    if (Buffer.isBuffer(entry) && eol === "raw" && expected && createHash("sha256").update(entry).digest("hex") !== expected) {
      // A different checkout EOL is usable only when the exact recorded bytes can be proven.
      const content = entry.toString("latin1");
      for (const eol of ["\n", "\r\n"]) {
        const restored = Buffer.from(content.replace(/\r?\n/g, eol), "latin1");
        if (createHash("sha256").update(restored).digest("hex") === expected) return restored;
      }
    }
    return entry;
  };
}

function readGitBlobs(root, ids, blobs = new Map()) {
  if (!ids.length) return blobs;
  if (ids.length > 96) {
    for (let index = 0; index < ids.length; index += 96) readGitBlobs(root, ids.slice(index, index + 96), blobs);
    return blobs;
  }
  let buffer;
  try { buffer = readGit(root, ["cat-file", "--batch"], "buffer", ids.join("\n") + "\n"); }
  catch (error) {
    if (error.code !== "ENOBUFS" || ids.length === 1) throw error;
    const half = Math.floor(ids.length / 2);
    readGitBlobs(root, ids.slice(0, half), blobs);
    return readGitBlobs(root, ids.slice(half), blobs);
  }
  let start = 0;
  for (const id of ids) {
    const lineEnd = buffer.indexOf(10, start);
    const [actual, type, bytes] = buffer.subarray(start, lineEnd).toString("ascii").split(" ");
    const size = Number(bytes), end = lineEnd + 1 + size;
    if (lineEnd < 0 || actual !== id || type !== "blob" || !Number.isSafeInteger(size) || size < 0 || buffer[end] !== 10)
      throw Error("无法读取完整的 Git 文件对象：" + id);
    blobs.set(id, buffer.subarray(lineEnd + 1, end));
    start = end + 1;
  }
  return blobs;
}

// Omit head to read the actual index, including files absent from the worktree.
function gitTreeReader(root, writes, head, { batch = false, allowUnsupported = false } = {}) {
  const entries = new Map();
  const paths = scopePaths(writes);
  const tree = paths.length ? readGit(root, ["--literal-pathspecs", ...(head
    ? ["ls-tree", "-r", "-z", head] : ["ls-files", "--stage", "-z"]), "--", ...paths]) : "";
  for (const row of tree.split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t");
    const file = row.slice(tab + 1);
    const parts = file.split("/");
    let parent = "";
    while (parts.length > 1) {
      const child = parts.shift();
      parent += child;
      const names = entries.get(parent) ?? new Set();
      names.add(parts[0]);
      entries.set(parent, names);
      parent += "/";
    }
    const metadata = row.slice(0, tab);
    entries.set(file, (head ? /^100(?:644|755) blob ([a-f0-9]+)$/ : /^100(?:644|755) ([a-f0-9]+) 0$/).exec(metadata)?.[1] ?? false);
  }
  let blobs;
  return file => {
    const entry = entries.get(file);
    if (entry instanceof Set) return [...entry];
    if (entry === undefined) return null;
    if (entry === false) {
      if (allowUnsupported) return undefined;
      throw Error("Git 范围内存在非普通文件或未解决冲突：" + file);
    }
    if (Buffer.isBuffer(entry)) return entry;
    if (batch && !blobs) {
      const ids = [...new Set([...entries.values()].filter(value => typeof value === "string"))];
      blobs = readGitBlobs(root, ids);
    }
    const bytes = batch ? blobs.get(entry) : readGit(root, ["cat-file", "blob", entry], "buffer");
    entries.set(file, bytes);
    return bytes;
  };
}

export function implementationScopeMatches(task, snapshot) {
  const paths = scopePaths(task.writes).filter(file => !coversPath(task.verification.testWrites, file));
  if (snapshot.writes) {
    const recorded = scopePaths(snapshot.writes).filter(file => !coversPath(task.verification.testWrites, file));
    return JSON.stringify(recorded) === JSON.stringify(paths);
  }
  if (!snapshot.sourceFiles) return true;
  return paths.every(file => Object.hasOwn(snapshot.sourceFiles, file)) &&
    Object.keys(snapshot.sourceFiles).every(file => coversPath(paths, file));
}

export function replayPatch(root, from, to, paths) {
  if (!paths.length) return Buffer.alloc(0);
  return readGit(root, ["--literal-pathspecs", "diff", "--binary", "--no-renames", "--no-ext-diff", "--no-textconv",
    "--no-color", "--diff-algorithm=myers", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/", from, to, "--", ...paths], "buffer");
}

export function projectImplementationBaseline(root, task, nextWrites, previous, confirmedAdditions = []) {
  const head = previous.sourcesHead ?? previous.head;
  if (!/^[a-f0-9]{40,64}$/.test(head)) return null;
  const writeSets = previous.writes ? [previous.writes] : [task.writes, task.baseline.admissionWrites,
    ...(task.scheduleHistory ?? []).map(entry => entry.previous?.writes)].filter(Boolean);
  const unique = [...new Map(writeSets.map(writes => [JSON.stringify(scopePaths(writes)), writes])).values()];
  const eol = task.baseline.fingerprintEol ?? "raw";
  try {
    const committed = committedImplementationReader(root, [...nextWrites, ...unique.flat()], head, eol, previous.sourceFiles);
    const archived = new Map((previous.deliveries ?? []).map(item => [item.file,item]));
    const readEntry = file => archived.has(file) ? readRedDelivery(archived.get(file)) : committed(file);
    for (const writes of unique) {
      if (implementationTreeFingerprint({ ...task, writes }, eol, readEntry).sources !== previous.sources) continue;
      const newPaths = nextWrites.filter(file => !coversPath(writes, file));
      const admitted = [task.baseline, ...(task.scheduleHistory ?? []).map(entry => entry.previous?.baseline)]
        .filter(base => base && (base.sourcesHead ?? base.head) === head && base.sources === previous.sources);
      if (admitted.some(base => overlaps(newPaths, [...(base.other ?? []).map(([file]) => file)
        .filter(file => !confirmedAdditions.includes(file)), ...(base.excludedPeerDirty ?? []).filter(file =>
          !(archived.has(file) || task.testMode && coversPath(task.verification.testWrites,file)) || !confirmedAdditions.includes(file))]))) continue;
      const target = { ...task, writes: nextWrites };
      const result = { head, writes: [...nextWrites], ...implementationTreeFingerprint(target, eol, readEntry),
        ...(archived.size && { deliveries:previous.deliveries.filter(item => coversPath(nextWrites,item.file)) }),
        ...(previous.isolatedChecks && { isolatedChecks:previous.isolatedChecks }),
        ...(previous.isolated && { isolated: true }) };
      if (previous.replay) {
        const replay = previous.replay;
        if (implementationSnapshotAtCommit(root, target, replay.parent)?.sources !== result.sources) return null;
        const delta = nextWrites.length ? readGit(root, ["--literal-pathspecs", "diff", "--no-renames", "--name-only", "-z",
          replay.parent, replay.deliveryCommit, "--", ...nextWrites]) : "";
        const paths = scopePaths(delta.split("\0").filter(file => file && !coversPath(task.verification.testWrites, file)));
        result.replay = { ...replay, paths, patchSha256: createHash("sha256")
          .update(replayPatch(root, replay.parent, replay.deliveryCommit, paths)).digest("hex") };
      }
      return result;
    }
  } catch (error) {
    if (error.verificationCode === "ownership-timeout") throw error;
  }
  return null;
}

export function convertImplementationBaseline(root, task, previous, oldEol) {
  if (implementationFingerprint(root, task, oldEol).sources === previous.sources)
    return implementationFingerprint(root, task);
  if (!/^[a-f0-9]{40,64}$/.test(previous.head)) return null;
  const readEntry = committedImplementationReader(root, task.writes, previous.head, oldEol, previous.sourceFiles);
  return implementationTreeFingerprint(task, oldEol, readEntry).sources === previous.sources
    ? implementationTreeFingerprint(task, fingerprintEol, readEntry) : null;
}

export function convertOutsideBaseline(root, task, git) {
  const batch = ownershipFingerprints(root, { ...git, ignoreVersion: git.filter?.version });
  return task.baseline.other.map(([file]) => [file, batch.file(file)]);
}

export function candidateDiff(root, git, file, base = git.head, end) {
  const limit = 24000;
  const tracked = end || git.tracked.has(file.toLowerCase()) || (base !== git.head &&
    readGit(root, ["--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", base, "--", file]).split("\0").includes(file));
  // HEAD is a verified full hash; literal pathspecs keep filename characters from selecting other files.
  const content = tracked
    ? readGit(root, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", base, ...(end ? [end] : []), "--", file])
    : readFileSync(path.resolve(root, file), "utf8");
  return { file, kind: tracked ? "diff" : "added", content: content.slice(0, limit), truncated: content.length > limit };
}

const ignoredSamples = new Map();
const gitList = ["ls-files", "-z", "--others", "--exclude-standard"];
const entries = (output) => output.split("\0").filter(Boolean);
function protectedOwnershipPaths(task) {
  return [...(task.writes ?? []), ...(task.reads ?? []), ...(task.contextReads ?? []),
    ...(task.verification?.testWrites ?? []), ...(task.verification?.checks?.flatMap((check) => check.inputs) ?? []),
    ...Object.values(task.sources ?? {}).map(source => source.file)];
}
const livePlanningSource = name => name === "spec" || name === "attempts";
function reportIgnores(root, { version, patterns }, includedCount) {
  const previous = ignoredSamples.get(root);
  if (previous?.version === version && (!previous.at || Date.now() - previous.at < 30000))
    return previous.at ? { ignoredFiles: Math.max(0, previous.total - includedCount), ignoredSampleAt: previous.at } : { ignoredFiles: null };
  if (ignoredSamples.size >= 8 && !ignoredSamples.has(root)) ignoredSamples.delete(ignoredSamples.keys().next().value);
  const sample = { version };
  ignoredSamples.set(root, sample);
  setImmediate(() => execFile("git", ["--no-optional-locks", ...gitList], { cwd: root, windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
    if (ignoredSamples.get(root) !== sample) return;
    if (error) { ignoredSamples.delete(root); return; }
    sample.at = Date.now();
    sample.total = entries(stdout).length;
    console.info("LingFlow ownership inventory", JSON.stringify({ gitUntrackedFiles: sample.total,
      ignoredFiles: Math.max(0, sample.total - includedCount), patterns: patterns.length, sampledAt: sample.at }));
  }));
  return { ignoredFiles: null };
}

export function gitState(root, task, ignorePatterns) {
  const started = performance.now();
  if (task) commandProgress({ phase: "ownership-fingerprint", scannedFiles: 0 });
  if (realpathSync(root) !== root) throw Error("项目路径身份发生变化");
  const git = (args) => readGit(root, args);
  let top, head, indexFile;
  try {
    [top, head, indexFile] = git(["rev-parse", "--show-toplevel", "HEAD", "--git-path", "index"]).trimEnd().split(/\r?\n/);
    top = realpathSync(top);
  } catch (error) {
    if (error.verificationCode === "ownership-timeout") throw error;
    throw Error("实施票需要可读取的 Git 项目根目录");
  }
  requireValue(top === root, "实施票工作目录必须是 Git 项目根目录");
  requireValue(/^[0-9a-f]{40,64}$/.test(head), "实施票需要已有 Git 基线提交");
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const indexEntries = git(["ls-files", "--stage", "-z"]);
  const index = createHash("sha256").update(indexEntries).digest("hex");
  const indexStat = statSync(path.resolve(root, indexFile), { bigint: true, throwIfNoEntry: false });
  const indexStamp = indexStat?.mtimeNs.toString() ?? "missing";
  const tracked = new Set(indexEntries.split("\0").filter(Boolean)
    .map((entry) => entry.slice(entry.indexOf("\t") + 1).toLowerCase()));
  const filter = task && ownershipPolicy(ignorePatterns);
  const protectedPaths = task ? scopePaths(protectedOwnershipPaths(task)) : [];
  const dirty = entries(git([
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    filter ? "--untracked-files=no" : "--untracked-files=all",
  ]));
  let ownershipMetrics;
  let ignoredOutside;
  let ownershipIgnoreDetails, declaredGitIgnored;
  if (filter) {
    const gitVisible = entries(git(gitList));
    const extraIgnored = gitVisible.filter(file => filter.ignores(file) && !coversPath(protectedPaths, file));
    const excluded = new Set(extraIgnored);
    const visible = gitVisible.filter(file => !excluded.has(file));
    const untracked = new Set(visible);
    declaredGitIgnored = protectedPaths.length
      ? entries(git(["--literal-pathspecs", ...gitList, "--ignored", "--", ...protectedPaths])) : [];
    for (const file of declaredGitIgnored) untracked.add(file);
    // Historical outside entries can predate the repository's present ignore rules.
    const previous = (task.baseline?.other ?? []).map(([file]) => file)
      .filter(file => !tracked.has(file.toLowerCase()) && !untracked.has(file) && !coversPath(protectedPaths, file));
    if (previous.length) {
      try {
        ignoredOutside = new Set(entries(readGit(root, ["check-ignore", "-z", "--stdin"], "utf8", previous.join("\0") + "\0")));
      } catch (error) {
        if (error.status !== 1) throw error;
      }
    }
    ownershipIgnoreDetails = { suppressedHistoricalGit: [...(ignoredOutside ?? [])].slice(0, 20),
      suppressedByLingFlow: extraIgnored.slice(0, 20), declaredGitIgnored: declaredGitIgnored.slice(0, 20) };
    for (const file of untracked) dirty.push("?? " + file);
    ownershipMetrics = { untrackedFiles: untracked.size, declaredPaths: protectedPaths.length,
      ...(filter.patterns.length ? reportIgnores(root, filter, visible.length) : { ignoredFiles: 0 }),
      gitMs: Math.round(performance.now() - started) };
  }
  const indexClean = dirty.every((row) => [" ", "?"].includes(row[0]));
  const files = dirty
    .map((row) => {
      const status = row.slice(0, 2);
      verify(
        !status.includes("U") && !["AA", "DD"].includes(status),
        "contract-invalid",
        "Git 存在未解决冲突",
      );
      return scopePaths([row.slice(3)])[0];
    });
  return { head, branch, index, indexStamp, indexClean, dirty: files, tracked, shortStatus: dirty.map((row, i) => ({ status: row.slice(0, 2), file: files[i] })),
    filter, protectedPaths, ignoredOutside, declaredGitIgnored, ownershipIgnoreDetails, ownershipMetrics };
}

export function changedFromBaseline(root, base) {
  return readGit(root, ["diff", "--name-only", "--no-renames", "-z", base, "--"])
    .split("\0").filter(Boolean).map((file) => scopePaths([file])[0]);
}

const candidatePaths = task => task.candidateScope === 2 ? [...task.writes, ...(task.verification?.testWrites ?? [])] : [
  ...task.writes, ...(task.reads ?? []), ...(task.verification?.checks.flatMap(check => check.inputs) ?? []),
];

export function candidateFingerprint(root, task, eol = fingerprintEol, fileBytes) {
  if (task.candidateScope === 2) return snapshotFingerprint(candidateFiles(root, task, eol));
  return fingerprint(root, candidatePaths(task), [], undefined, { eol, rawPaths: task.verification?.testWrites, fileBytes });
}

export function candidateFiles(root, task, eol = fingerprintEol, onFileBytes) {
  const fileDigests = Object.create(null);
  fingerprint(root, candidatePaths(task), [], undefined, { eol, rawPaths: task.verification.testWrites, fileDigests, onFileBytes });
  return fileDigests;
}

export function snapshotFingerprint(files) {
  return createHash("sha256").update(JSON.stringify(Object.keys(files).sort().map(file => [file, files[file]]))).digest("hex");
}

export function candidateTreeFingerprint(root, task, head, expectedFiles = task.deliveredManifest?.files) {
  const paths = candidatePaths(task);
  const fileDigests = Object.create(null);
  const readEntry = gitTreeReader(root, paths, head, { batch: true });
  fingerprintEntries(paths, [], undefined, { eol: fingerprintEol, rawPaths: task.verification.testWrites, fileDigests },
    file => candidateGitBytes(root, file, readEntry(file), expectedFiles,
      coversPath(task.verification.testWrites, file)));
  return snapshotFingerprint(fileDigests);
}

function candidateGitBytes(root, file, bytes, expectedFiles, raw) {
  const expected = expectedFiles?.[file];
  const hash = contents => createHash("sha256").update(contents).digest("hex");
  if (!raw || fingerprintEol === "raw" || !expected || !Buffer.isBuffer(bytes) ||
      bytes.includes(0) || hash(bytes) === expected) return bytes;
  // Test receipts still identify exact worktree bytes. Reconstruct those bytes from
  // the blob only when the recorded digest proves an EOL-only difference.
  const lf = normalizeEol(bytes);
  const crlf = Buffer.from(lf.toString("latin1").replace(/\n/g, "\r\n"), "latin1");
  for (const variant of [lf, crlf]) {
    if (hash(variant) === expected) return variant;
  }
  let live;
  fingerprint(root, [file], [], undefined, { eol: "raw", onFileBytes: (_file, contents) => { live = contents; } });
  return live && hash(live) === expected && normalizeEol(live).equals(lf) ? live : bytes;
}

function deliveredSnapshot(task) {
  if (task.candidateScope !== 2 || !task.candidate) return;
  const snapshot = task.deliveredManifest;
  verify(snapshot?.files && snapshot.revision === task.revision && snapshotFingerprint(snapshot.files) === task.candidate &&
    task.reports.some(report => report.id === snapshot.reportId && report.revision === task.revision &&
      report.candidate === task.candidate && report.manifest?.head === snapshot.head),
    "contract-invalid", "候选交付快照缺失或与原候选不一致");
  return snapshot;
}

export function firstDeliveryCommit(root, task, from, to, expectedFiles = task.deliveredManifest?.files) {
  const history = readGit(root, ["--literal-pathspecs", "log", "--first-parent", "--full-history", "--reverse", "--format=%H",
    `${from}..${to}`, "--", ...candidatePaths(task)]).trim().split(/\s+/).filter(Boolean);
  return [from, ...history].find(commit => candidateTreeFingerprint(root, task, commit, expectedFiles) === task.candidate);
}

// The delivery manifest can predate the commit that first contains its working-tree files.
export function deliveredReadWindow(root, task, git, drift) {
  if (!drift || drift.gitBlocker || !git.indexClean || !task.candidate || !["ready", "trial"].includes(task.state) ||
      !drift.committedBetween.some(file => overlaps([file], task.reads ?? []) && !coversPath(task.writes, file))) return;
  const snapshot = deliveredSnapshot(task);
  if (!snapshot || task.deliveryVerification?.reportId !== snapshot.reportId ||
      candidateFingerprint(root, task) !== task.candidate || candidateTreeFingerprint(root, task, git.head) !== task.candidate) return;
  try {
    readGit(root, ["merge-base", "--is-ancestor", snapshot.head, git.head]);
    const deliveryCommit = task.confirmedCommit?.reportId === snapshot.reportId && task.confirmedCommit.deliveryCommit ||
      firstDeliveryCommit(root, task, snapshot.head, git.head);
    if (!deliveryCommit) return;
    // A peer can land before, alongside, or after the first commit of these writes.
    // Use the frozen comparison base for read drift and the delivery commit for candidate identity.
    const protectedPaths = [...task.reads,
      ...task.verification.checks.flatMap(check => [...check.inputs, ...(check.requiredArtifacts ?? [])])];
    const conflicts = drift.committedBetween.filter(file =>
      !coversPath(candidatePaths(task), file) && !livePlanningFile(task, file) && overlaps([file], protectedPaths));
    if (!conflicts.length || conflicts.some(file => !coversPath(task.reads, file))) return;
    return { ...drift, deliveryCommit, frozenBase: task.baseline.head, conflicts,
      inheritedConflicts: [], blockingCondition: null, candidateEquivalent: true, contentDrift: false };
  } catch (error) {
    if (error.status === 1 || error.status === 128) return;
    throw error;
  }
}

function historicalDelivery(root, task, snapshot, git, current) {
  if (task.deliveryVerification?.reportId !== snapshot.reportId ||
      !["ready", "trial", "accepted"].includes(task.pausedFrom ?? task.state) || git.head === snapshot.head ||
      git.dirty.some(file => overlaps(candidatePaths(task), [file]))) return;
  try {
    readGit(root, ["merge-base", "--is-ancestor", snapshot.head, git.head]);
  } catch (error) {
    if (error.status === 1) return;
    throw error;
  }
  if (candidateTreeFingerprint(root, task, git.head, candidateFiles(root, task)) !== current) return;
  const commit = firstDeliveryCommit(root, task, snapshot.head, git.head);
  return commit === git.head ? undefined : commit;
}

function equivalentCommitPaths(root, task, git, conflicts) {
  const paths = candidatePaths(task);
  const rawPaths = task.verification.testWrites;
  if (conflicts.some(file => !coversPath(paths, file) || git.dirty.some(dirty => dirty.toLowerCase() === file.toLowerCase()))) return false;
  const readEntry = gitTreeReader(root, conflicts, git.head, { batch: true, allowUnsupported: true });
  return conflicts.every(file => {
    const blob = readEntry(file);
    if (Array.isArray(blob)) return false;
    const bytes = candidateGitBytes(root, file, blob, task.deliveredManifest?.files, coversPath(rawPaths, file));
    if (bytes === undefined) return false;
    if (!bytes) return !lstatSync(path.join(root, file), { throwIfNoEntry: false });
    const eol = coversPath(rawPaths, file) ? "raw" : fingerprintEol;
    const expected = sourceFileFingerprint(file, eol === "normalize" ? normalizeEol(bytes) : bytes);
    return fingerprint(root, [file], [], undefined, { eol }) === expected;
  });
}

export function admittedReadPromotions(task) {
  const baseline = task.baseline;
  if (!baseline) return [];
  const inherited = baseline.admissionOwnedDirty ?? task.ownedDirty ?? [];
  const writeSet = new Set(scopePaths(task.writes).map(file => file.toLowerCase()));
  const baseWrites = baseline.cleanWrites
    ? [...baseline.cleanWrites, ...inherited.filter(file => writeSet.has(file.toLowerCase()))]
    : (baseline.admissionWrites ?? task.writes);
  const added = scopePaths(task.writes).filter(file =>
    !coversPath(baseWrites, file) || (baseline.admissionWrites && !coversPath(baseline.admissionWrites, file)));
  const widened = baseline.widenedWrites ?? [];
  const unrecorded = added.filter(file => !coversPath(widened, file));
  if (!unrecorded.length) return [];
  const readHistory = [
    ...(task.reads ?? []),
    ...(task.verification?.checks?.flatMap(check => check.requiredArtifacts ?? []) ?? []),
    ...(task.scheduleHistory ?? [])
      .filter(({ previous }) => previous?.reads && (!previous.baseline || previous.baseline.head === baseline.head))
      .flatMap(({ previous }) => previous.reads),
  ];
  return unrecorded.filter(file => overlaps([file], readHistory));
}

export function protectsAdmittedWrites(task, { allowPromotedReads = false } = {}) {
  const baseline = task.baseline;
  const sorted = paths => scopePaths(paths).map(file => file.toLowerCase()).sort();
  const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  const inherited = baseline.admissionOwnedDirty ?? task.ownedDirty ?? [];
  if (!inherited.every(file => coversPath(task.writes, file))) return false;
  if (baseline.admissionWrites && !baseline.admissionWrites.every(file => coversPath(task.writes, file))) return false;
  if (baseline.cleanWrites && !baseline.cleanWrites.every(file => coversPath(task.writes, file))) return false;
  if ((baseline.postDriftReadPromotions ?? []).some(file => coversPath(task.writes, file))) return false;
  if (!baseline.cleanWrites) {
    // Old baselines omitted the whole clean write set when any admitted path was dirty.
    if (!inherited.length) return false;
    if ((task.scheduleHistory ?? []).some(({ previous }) =>
      previous?.writes && (!previous.baseline || previous.baseline.head === baseline.head) &&
      !previous.writes.every(file => coversPath(task.writes, file)))) return false;
    if (!baseline.admissionWrites || same(baseline.admissionWrites, task.writes)) return true;
  }
  const writeSet = new Set(sorted(task.writes));
  const baseWrites = baseline.cleanWrites
    ? [...baseline.cleanWrites, ...inherited.filter(file => writeSet.has(file.toLowerCase()))]
    : (baseline.admissionWrites ?? task.writes);
  if (same(baseWrites, task.writes) && (!baseline.admissionWrites || same(baseline.admissionWrites, task.writes)))
    return true;
  const added = scopePaths(task.writes).filter(file =>
    !coversPath(baseWrites, file) || (baseline.admissionWrites && !coversPath(baseline.admissionWrites, file)));
  if (!added.length) return true;
  const widened = baseline.widenedWrites ?? [];
  const unrecorded = added.filter(file => !coversPath(widened, file));
  if (!unrecorded.length) return true;
  if (!allowPromotedReads && admittedReadPromotions(task).length) return false;
  // Already-persisted tickets widened before baseline.widenedWrites was recorded:
  // require proof from the matching redBaseline at the same baseline head or an
  // additive scheduleHistory record on that baseline.
  const redMatches = Boolean(task.redBaseline?.writes &&
    (task.redBaseline.sourcesHead ?? task.redBaseline.head) === (baseline.sourcesHead ?? baseline.head) &&
    unrecorded.every(file => coversPath(task.redBaseline.writes, file)));
  const historyWidened = unrecorded.every(file => (task.scheduleHistory ?? []).some(({ previous }) =>
    previous?.writes && (!previous.baseline || previous.baseline.head === baseline.head) &&
    previous.writes.every(old => coversPath(task.writes, old)) &&
    !coversPath(previous.writes, file)));
  return redMatches || historyWidened;
}

function committedSharedInput(root, task, git, file) {
  const receipt = task.sharedInputs?.find(input => input.file === file);
  if (!receipt || coversPath(task.writes, file) || git.dirty.includes(file)) return false;
  const blob = committedSource(root, git.head, file, { allowUnsupported: true });
  try {
    const bytes = sharedInputBytes(root, receipt);
    if (!blob || !bytes) return blob === bytes;
    return blob.equals(bytes) || task.baseline.fingerprintEol === "normalize" &&
      !blob.includes(0) && !bytes.includes(0) && normalizeEol(blob).equals(normalizeEol(bytes));
  } catch { return false; }
}

export function baselineDrift(root, task, git = gitState(root), protectedPaths = [], { compareCandidate = false } = {}) {
  const base = task.baseline;
  if (!base) return null;
  const snapshot = compareCandidate && base.fingerprintEol === fingerprintEol && deliveredSnapshot(task);
  const current = snapshot && candidateFingerprint(root, task);
  if (git.head === base.head && git.branch !== "HEAD" && git.branch === base.branch && git.index === base.index && git.indexClean &&
      (!snapshot || current === task.candidate)) return null;
  let ancestor = git.head === base.head;
  let committedBetween = [];
  if (!ancestor) {
    try {
      ancestor = readGit(root, ["merge-base", "--is-ancestor", base.head, git.head]) === "";
    } catch (error) {
      if (error.status !== 1) throw Error("无法核对基线提交及其祖先关系", { cause: error });
    }
    committedBetween = readGit(root, ["diff", "--name-only", "--no-renames", "-z", base.head, git.head, "--"])
      .split("\0").filter(Boolean);
  }
  const conflicts = committedBetween.filter((file) => !livePlanningFile(task, file) &&
    overlaps([file], snapshot ? candidatePaths(task) : protectedPaths) && !committedSharedInput(root, task, git, file));
  const staged = (git.shortStatus ?? []).filter(({ status, file }) => ![" ", "?"].includes(status[0]) &&
    !livePlanningFile(task, file) && overlaps([file], protectedPaths)).map(({ file }) => file);
  const gitBlocker = git.branch !== base.branch || git.branch === "HEAD" ? "Git 分支已改变或处于游离 HEAD" :
    !ancestor ? "原 HEAD 不是当前 HEAD 的祖先" :
    staged.length ? "暂存区与基线不一致，涉及冻结路径：" + summarizePaths(staged) : null;
  const assessCandidate = compareCandidate && !gitBlocker && conflicts.length && task.candidate &&
    task.verification && base.fingerprintEol === fingerprintEol;
  const historicalCommit = snapshot && !gitBlocker && current !== task.candidate
    ? historicalDelivery(root, task, snapshot, git, current) : undefined;
  const contentDrift = Boolean(snapshot ? current !== task.candidate && !historicalCommit :
    assessCandidate && candidateFingerprint(root, task) !== task.candidate);
  const candidateEquivalent = Boolean(assessCandidate && !contentDrift && !historicalCommit && equivalentCommitPaths(root, task, git, conflicts));
  const blockingCondition = gitBlocker ?? (snapshot && contentDrift && !conflicts.length ? "候选输入已变化，不能使用旧候选" :
    conflicts.length && !candidateEquivalent && !historicalCommit
      ? (contentDrift ? "已交付候选内容已变，不能使用旧候选；" :
        assessCandidate ? "尚未证明提交与工作区的原候选字节等价；" : "") + "提交差异触及冻结范围：" + summarizePaths(conflicts) : null);
  const inherited = base.admissionOwnedDirty ?? task.ownedDirty ?? [];
  const inheritedConflicts = conflicts.filter(file => inherited.some(path => file.toLowerCase() === path.toLowerCase()));
  return { from: base.head, to: git.head, committedBetween, conflicts, inheritedConflicts, gitBlocker, blockingCondition,
    contentDrift, candidateEquivalent, ...(historicalCommit && { historicalCommit }),
    historyAdvance: base.head !== git.head && !blockingCondition };

}

export function summarizePaths(files) {
  return files.slice(0, 8).join("、") + (files.length > 8 ? "（共 " + files.length + " 项）" : "");
}

export function committedSource(root, commit, file, { allowUnsupported = false } = {}) {
  const entry = readGit(root, ["--literal-pathspecs", "ls-tree", "-z", commit, "--", file]);
  if (!entry) return null;
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry);
  if (!match) {
    if (allowUnsupported) return undefined;
    throw Error("规划来源在 Git 中不是普通文件：" + file);
  }
  return readGit(root, ["cat-file", "blob", match[1]], "buffer");
}

// A write declaration alone cannot attribute the committed bytes to a delivery.
export function committedReadDelivery(root, git, base, file, peers) {
  const candidates = [];
  for (const peer of peers) {
    if (peer.baseline?.branch !== git.branch || !coversPath(peer.writes, file) || peer.releasedScope || peer.scopeReleased) continue;
    const current = ["ready", "trial", "accepted"].includes(peer.state) && peer.candidate;
    const returned = !peer.candidate && ["paused", "queued", "rework"].includes(peer.state) &&
      peer.deliveryVerification?.reportId === peer.deliveredManifest?.reportId;
    if (!current && !returned) continue;
    const report = peer.reports?.findLast(item => current ? item.candidate === peer.candidate && item.revision === peer.revision :
      item.id === peer.deliveredManifest?.reportId);
    const head = report?.manifest?.head;
    const sha256 = report?.manifest?.files?.find(item => item.file === file)?.sha256;
    if (report?.id && /^[a-f0-9]{40,64}$/.test(head ?? "") && /^[a-f0-9]{64}$/.test(sha256 ?? ""))
      candidates.push({ taskId: peer.id, ticketKey: peer.ticketKey, reportId: report.id, head, sha256 });
  }
  if (!candidates.length) return;
  const blob = committedSource(root, git.head, file, { allowUnsupported: true });
  if (!Buffer.isBuffer(blob)) return;
  let bytes;
  fingerprint(root, [file], [], undefined, { onFileBytes(relative, contents) { if (relative === file) bytes = contents; } });
  if (!bytes || !bytes.equals(blob) && (fingerprintEol === "raw" || bytes.includes(0) || blob.includes(0) ||
      !normalizeEol(bytes).equals(normalizeEol(blob)))) return;
  const digest = createHash("sha256").update(bytes).digest("hex");
  let proven;
  for (const candidate of candidates) {
    if (candidate.sha256 !== digest) continue;
    // A delivery predating this ticket's base cannot explain a later change back to the same bytes.
    try {
      if (base !== candidate.head) readGit(root, ["merge-base", "--is-ancestor", base, candidate.head]);
      if (candidate.head !== git.head) readGit(root, ["merge-base", "--is-ancestor", candidate.head, git.head]);
    } catch (error) {
      if (error.status === 1) continue;
      if (error.status === 128) return;
      throw error;
    }
    if (proven) return;
    proven = candidate;
  }
  if (!proven) return;
  const peer = peers.find(item => item.id === proven.taskId);
  if (!peer.candidate) {
    const snapshot = peer.deliveredManifest;
    const report = peer.reports.find(item => item.id === proven.reportId);
    if (peer.candidateScope !== 2 || !snapshot?.files || snapshot.revision !== report.revision || snapshot.head !== proven.head ||
        snapshotFingerprint(snapshot.files) !== report.candidate ||
        !firstDeliveryCommit(root, { ...peer, candidate: report.candidate }, proven.head, git.head)) return;
  }
  const commit = readGit(root, ["--literal-pathspecs", "log", "--first-parent", "--full-history",
    "-1", "--format=%H", `${base}..${git.head}`, "--", file]).trim();
  if (/^[a-f0-9]{40,64}$/.test(commit)) return { ...proven, commit };
}

// Retire clean outside fingerprints proven by Git, including inputs explicitly
// accepted by a committed-work rebind.
export function committedOutsideBaseline(root, task, drift, git, protectedPaths = [], { confirmedCheckInputs = [] } = {}) {
  const base = task.baseline;
  if (!base?.other?.length || drift?.gitBlocker) return [];
  const committed = new Set(drift?.committedBetween ?? []);
  const dirty = new Set(git.dirty.map(file => file.toLowerCase()));
  const protectedScope = [...protectedOwnershipPaths(task), ...protectedPaths];
  const confirmed = new Set(confirmedCheckInputs);
  const candidates = base.other.filter(([file]) => !dirty.has(file.toLowerCase()) &&
    (confirmed.has(file) && committed.has(file) || !overlaps([file], protectedScope)));
  if (!candidates.length) return [];
  // A history advance may already have moved base.head past the commit. Only use an
  // ancestor and a path which actually changed, never a foreign ownership claim alone.
  const historical = new Map();
  for (const [file, digest] of candidates) {
    if (committed.has(file)) continue;
    const origin = base.sourcesHead ?? task.scheduleHistory?.findLast(({ previous }) =>
      previous?.baseline?.head !== base.head &&
      previous?.baseline?.other?.some(([name, old]) => name === file && old === digest))?.previous.baseline.head;
    if (!origin || origin === base.head) continue;
    if (!historical.has(origin)) historical.set(origin, new Set());
    historical.get(origin).add(file);
  }
  for (const [origin, files] of historical) {
    try {
      readGit(root, ["merge-base", "--is-ancestor", origin, base.head]);
      for (const file of readGit(root, ["diff", "--name-only", "--no-renames", "-z", origin, git.head, "--"]).split("\0"))
        if (files.has(file)) committed.add(file);
    } catch (error) { if (error.status !== 1) throw error; }
  }
  // Read the commit tree once even when an old ticket has thousands of outside entries.
  const tree = new Map();
  for (const row of readGit(root, ["ls-tree", "-r", "-z", git.head]).split("\0")) {
    const tab = row.indexOf("\t");
    if (tab >= 0) tree.set(row.slice(tab + 1), row.slice(0, tab));
  }
  return candidates.filter(([file]) => {
    if (!committed.has(file) && !git.tracked.has(file.toLowerCase())) return false;
    const entry = tree.get(file);
    if (!entry) return committed.has(file) && !overlaps([file], git.outsideWriteClaims ?? []) &&
      !lstatSync(path.join(root, file), { throwIfNoEntry: false });
    const blob = /^100(?:644|755) blob ([a-f0-9]+)$/.exec(entry)?.[1];
    if (!blob || !git.tracked.has(file.toLowerCase())) return false;
    let matches = false;
    const oid = bytes => createHash(blob.length === 64 ? "sha256" : "sha1")
      .update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    fingerprint(root, [file], [], undefined, { eol: "raw", onFileBytes(relative, bytes) {
      if (relative !== file) return;
      const normalized = normalizeEol(bytes);
      matches = oid(bytes) === blob || oid(normalized) === blob;
      if (!matches) matches = normalized.equals(normalizeEol(readGit(root, ["cat-file", "blob", blob], "buffer")));
    } });
    return matches;
  });
}

export function missingOutsideBaseline(root, task, git, additionalProtected = []) {
  const baseline = task.baseline;
  if (!baseline?.other?.length || !git.outsideWriteClaims || git.branch === "HEAD" || git.branch !== baseline.branch) return [];
  const dirty = new Set(git.dirty.map(file => file.toLowerCase()));
  const protectedPaths = [...git.protectedPaths, ...protectedOwnershipPaths(task), ...git.outsideWriteClaims, ...additionalProtected,
    ...(task.verification?.checks.flatMap(check => check.requiredArtifacts ?? []) ?? [])];
  return baseline.other.filter(([file]) => {
    const lower = file.toLowerCase();
    if (git.tracked.has(lower) || dirty.has(lower) || overlaps([file], protectedPaths)) return false;
    // lstat detects dangling links, and a non-directory parent is not evidence of absence.
    try {
      if (scopePaths([file])[0] !== file) return false;
      let absolute = root;
      for (const segment of file.split("/")) {
        absolute = path.join(absolute, segment);
        const entry = lstatSync(absolute, { throwIfNoEntry: false });
        if (!entry) return true;
        if (!entry.isDirectory()) return false;
      }
    } catch { /* Unreadable paths stay subject to the ownership gate. */ }
    return false;
  });
}

export function recordedBaselineChanges(root, task, plan, git, drift) {
  if (!drift || drift.from === drift.to) return [];
  const committed = new Set(drift.committedBetween);
  const relevant = Object.entries(task.sources ?? {}).filter(([name, source]) =>
    !livePlanningSource(name) &&
    committed.has(source.file) && (Object.hasOwn(task.baseline.recordedDirtySources ?? {}, source.file) ||
      // Legacy rows did not record this explicitly: compare the old Git object to the frozen snapshot.
      (!task.baseline.recordedDirtySources && !task.baseline.other.some(([file]) => file === source.file) &&
        controlDocument(task, source.file))));
  const documents = Object.values(plan?.documents ?? {});
  const notes = [];
  for (const [name, source] of relevant) {
    if (notes.some((note) => note.file === source.file)) continue;
    const old = committedSource(root, drift.from, source.file);
    if (!task.baseline.recordedDirtySources && old && sourceFileFingerprint(source.file, old) === source.digest) continue;
    const previous = documents.find(document => document.file === source.file && document.digest === source.digest) ??
      plan?.documents?.[name];
    const frozen = frozenSourceBytes(source, previous?.text);
    const current = committedSource(root, git.head, source.file);
    verify(current, "contract-invalid", "当前提交缺少已冻结的规划来源：" + source.file);
    const toDigest = sourceFileFingerprint(source.file, current);
    const clean = !overlaps([source.file], git.dirty);
    let unchangedProof;
    if (clean && toDigest === source.digest) unchangedProof = "exact";
    else if (clean && (task.baseline.fingerprintEol ?? fingerprintEol) === "normalize" &&
        frozen && normalizeEol(current).equals(normalizeEol(frozen))) unchangedProof = "eol";
    const note = clean && !unchangedProof ? classifySourceEdit(source, previous?.text, current) : null;
    let priorPreserved = !old || sourceFileFingerprint(source.file, old) === source.digest;
    if (!priorPreserved && old) {
      try {
        const oldText = new TextDecoder("utf-8", { fatal: true }).decode(old);
        priorPreserved = isRecordAppend(classifySourceEdit({ file: source.file, digest: sourceFileFingerprint(source.file, old) },
          oldText, frozen), name);
      } catch { /* Invalid old UTF-8 cannot establish provenance. */ }
    }
    const admissionDigest = task.baseline.recordedDirtySources?.[source.file];
    if (name === "tickets" && clean && frozen && priorPreserved && (!admissionDigest || admissionDigest === source.digest) &&
        task.ticketSourceReview?.by === "lingflow" && controlDocument(task, source.file) &&
        sameTicketTerms(previous, planningText(current), task.ticketKey)) continue;
    const proven = clean && (!task.baseline.recordedDirtySources || admissionDigest === source.digest) &&
      priorPreserved && controlDocument(task, source.file) && Boolean(unchangedProof ||
        isRecordAppend(note, name) && fingerprint(root, [source.file], [], undefined, { eol: "raw" }) === toDigest);
    notes.push({ file: source.file, fromDigest: source.digest, toDigest,
      ...(unchangedProof && { unchangedProof }),
      ...(admissionDigest && { admissionDigest }),
      ...(old && { oldCommitDigest: sourceFileFingerprint(source.file, old) }),
      ...(note?.startLine && { startLine: note.startLine, appendedBytes: note.appendedBytes, firstAppendedHeading: note.firstAppendedHeading }),
      proven });
  }
  return notes;
}

function isUntrackedHiveOutput(task, file, untracked) {
  if (!untracked.has(file)) return false;
  if (!/^\.hive\/(?:build-cache\/[a-f0-9]{64}\.json|release\/[^/]+\.tar\.gz|workflow\/control\.sqlite(?:-wal|-shm)?)$/i.test(file)) return false;
  return !overlaps([file], protectedOwnershipPaths(task));
}

export function unownedWriteError(task, ownDirty) {
  const owned = task.ownedDirty ?? [];
  const unownedWrites = ownDirty.filter(file => !owned.includes(file));
  if (!unownedWrites.length) return null;
  const nextAction = { command: "reviseSchedule", ownerRole: "controller",
    args: { taskId: task.id, ownedDirty: [...new Set([...owned, ...unownedWrites])], reason: "已逐项核对写集内已有改动的来源和承接归属" } };
  return Object.assign(Error("写入范围内存在未分配的已有改动：" + summarizePaths(unownedWrites) +
    "；核对归属后用 reviseSchedule {ownedDirty:[...]} 登记承接，保留实际文件。"),
    { verificationCode: "contract-invalid", unownedWrites, nextAction });
}

export function scopeBaseline(root, task, foreignWrites, git = gitState(root, task)) {
  verify(!(git.shortStatus ?? []).some(({ status, file }) => ![" ", "?"].includes(status[0]) &&
    overlaps([file], protectedOwnershipPaths(task)) && !livePlanningFile(task, file)),
    "contract-invalid", "暂存区包含已冻结路径，先核对暂存归属");
  const origin = `票 ${task.ticketKey ?? task.id}`;
  const ownDirty = git.dirty.filter((file) => coversPath(task.writes, file, `${origin}.writes`, `${origin}.git.dirty`));
  const unowned = unownedWriteError(task, ownDirty);
  if (unowned) throw unowned;
  const untracked = new Set(git.shortStatus.filter((row) => row.status === "??").map((row) => row.file));
  const inheritedHiveOutputs = git.dirty.filter((file) => isUntrackedHiveOutput(task, file, untracked));
  const ignored = new Set(inheritedHiveOutputs);
  const excludedPeerDirty = git.dirty.filter(file => !coversPath(task.writes, file) && coversPath(foreignWrites, file));
  const other = git.dirty.filter(
    (file) =>
      !ignored.has(file) &&
      !controlDocument(task, file) &&
      !coversPath([...task.writes, ...foreignWrites], file),
  );
  const batch = ownershipFingerprints(root, { ...git, ignoreVersion: git.filter?.version });
  const initialTests = task.testMode && task.scopePolicy && task.developerChecksPending ? Object.create(null) : undefined;
  const baseline = {
    head: git.head,
    branch: git.branch,
    index: git.index,
    ...(inheritedHiveOutputs.length && { inheritedHiveOutputs }),
    ...(excludedPeerDirty.length && { excludedPeerDirty }),
    admissionWrites: [...task.writes],
    admissionOwnedDirty: ownDirty,
    cleanWrites: task.writes.filter(file => !ownDirty.includes(file)),
    fingerprintEol,
    ...implementationFingerprint(root, task),
    tests: fingerprint(root, task.verification.testWrites, [], undefined, { eol: "raw", fileDigests:initialTests }),
    ...(initialTests && {initialTests}),
    recordedDirtySources: Object.fromEntries(git.dirty.filter((file) => controlDocument(task, file) &&
      Object.values(task.sources ?? {}).some((source) => source.file === file)).map((file) => [file, fingerprint(root, [file], [], undefined, { eol: "raw" })])),
    other: other.map((file) => [file, batch.file(file)]),
  };
  finishOwnership(git, batch);
  return baseline;
}

export function assertFingerprintMode(task) {
  if (task.baseline?.fingerprintEol === fingerprintEol) return;
  const old = task.baseline?.fingerprintEol ?? "raw（旧基线未记录）";
  const args = { taskId: task.id, refreshBaseline: true, reason: "确认并续接指纹口径" };
  const nextAction = { command: "reviseSchedule", args };
  const message = `指纹口径已从 ${old} 切换为 ${fingerprintEol}，请主控对该票执行 reviseSchedule {refreshBaseline:true} 一次性续接；活动票先停写交回。`;
  throw Object.assign(Error(message), { verificationCode: "contract-invalid", nextAction,
    violations: [{ path: "baseline.fingerprintEol", message, expected: fingerprintEol, actual: old, remedy: nextAction }] });
}

export function assertScope(root, task, foreignWrites, git = gitState(root, task), protectedPaths = [], plan) {
  verifyRegisteredFiles(root, task);
  assertFrozenTicket(root, task, git, plan);
  assertFingerprintMode(task);
  const drift = baselineDrift(root, task, git, [...task.writes, ...(task.reads ?? []),
    ...(task.verification?.checks.flatMap(check => [...check.inputs, ...(check.requiredArtifacts ?? [])]) ?? []), ...protectedPaths],
    { compareCandidate: true });
  if (drift?.blockingCondition) throw Object.assign(
    Error(`Git 基线与冻结范围不一致：${drift.blockingCondition}`),
    { verificationCode: "contract-invalid", drift },
  );
  assertOutsideScope(root, task, foreignWrites, git, committedOutsideBaseline(root, task, drift, git, protectedPaths), protectedPaths);
  return Object.assign(git, { drift });
}

export function assertOutsideScope(root, task, foreignWrites, git, pruned = [], protectedPaths = []) {
  commandProgress({ phaseDetail: "outside-file-digests" });
  const base = task.baseline;
  const origin = `票 ${task.ticketKey ?? task.id}`;
  const old = new Map(base.other);
  for (const [file] of pruned) old.delete(file);
  for (const [file] of missingOutsideBaseline(root, task, git, protectedPaths)) old.delete(file);
  const untracked = new Set(git.shortStatus.filter((row) => row.status === "??").map((row) => row.file));
  const inheritedHiveOutputs = new Set(base.inheritedHiveOutputs ?? []);
  const relevant = new Set([...git.dirty, ...old.keys()]);
  const included = new Set(git.dirty);
  const outsideFiles = [];
  const batch = ownershipFingerprints(root, { ...git, ignoreVersion: git.filter?.version, eol: base.fingerprintEol ?? "raw" });
  try {
    for (const file of relevant) {
      const fileOrigin = included.has(file) ? "git.dirty" : "baseline.other 的路径";
      if (coversPath(task.writes, file, `${origin}.writes`, `${origin}.${fileOrigin}`)) continue;
      if (!git.tracked.has(file.toLowerCase()) && !included.has(file) &&
          (git.ignoredOutside?.has(file) || git.filter?.ignores(file)) && !overlaps([file], git.protectedPaths)) continue;
      if (controlDocument(task, file) || (inheritedHiveOutputs.has(file) && isUntrackedHiveOutput(task, file, untracked))) continue;
      if (git.confirmedPeerFiles?.has(file) && !overlaps([file], git.protectedPaths)) continue;
      if (!old.has(file) && coversPath(foreignWrites, file) && !overlaps([file], git.protectedPaths) &&
          (git.fileOwners?.(file).length ?? 0) <= 1 && !git.hasFileVersion?.(file)) continue;
      if (batch.metrics.scannedFiles % 128 === 0) commandProgress({ scannedFiles: batch.metrics.scannedFiles });
      const confirmed = old.has(file) && Object.hasOwn(base.confirmedForeignDirty ?? {}, file)
        ? base.confirmedForeignDirty[file] : undefined;
      const current = confirmed
        ? fingerprint(root, [file], [], undefined, { eol: "raw" })
        : batch.file(file);
      if ((confirmed ?? old.get(file)) !== current && !git.matchesFileVersion?.(file)) outsideFiles.push(file);
      if (outsideFiles.length > 20) break;
    }
    if (outsideFiles.length) throw Object.assign(Error(
      `发现未归属的改动：${summarizePaths(outsideFiles)}；用 diagnoseTask 核对文件版本和责任票。`),
      { verificationCode: "contract-invalid", outsideFile: outsideFiles[0], outsideFiles: outsideFiles.slice(0, 20), moreOutsideFiles: outsideFiles.length > 20 });
  } finally { finishOwnership(git, batch); }
}

function finishOwnership(git, batch) {
  const totals = Object.assign(git.ownershipMetrics ??= {}, batch.metrics, { fingerprintMs: Math.round(performance.now() - batch.started) });
  commandProgress({ phase: "ownership-fingerprint", scannedFiles: totals.scannedFiles });
  if (totals.invalidatedBy || totals.scannedFiles >= 1000)
    console.info("LingFlow ownership scan", JSON.stringify(totals));
}

function currentPlanningBytes(root, source) {
  const absolute = path.resolve(root, source.file);
  try {
    const stat = lstatSync(absolute);
    if (stat.isFile() && stat.size <= 256 * 1024 && realpathSync(absolute) === absolute)
      return readFileSync(absolute);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EBUSY"].includes(error.code)) throw error;
  }
  return null;
}

function planningText(bytes) {
  if (!bytes) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return null; }
}

export function inspectPlanningDocument(root, document) {
  const bytes = currentPlanningBytes(root, document);
  const currentDigest = bytes && sourceFileFingerprint(document.file, bytes);
  const frozenBytes = frozenSourceBytes(document, document.text);
  const restoreText = frozenBytes?.toString("utf8");
  return { ...document, currentDigest, diffAgainst: "dispatch", ...(restoreText !== undefined && restoreText !== document.text && { restoreText }),
    diff: currentDigest === document.digest ? { status: "unchanged" } : planningDiff(document.text, planningText(bytes)) };
}

export function ticketSourceObservation(root, task, git, observedDigest) {
  const source = task.sources?.tickets;
  if (!source) return;
  const bytes = observedDigest === undefined ? currentPlanningBytes(root, source) : null;
  const staged = git?.shortStatus?.some(({ status, file }) => ![" ", "?"].includes(status[0]) && overlaps([source.file], [file]));
  const reviewed = task.ticketSourceReview;
  const expected = reviewed?.file === source.file && reviewed?.frozenDigest === source.digest ? reviewed.digest : source.digest;
  return { source, digest: observedDigest !== undefined ? observedDigest : bytes ? sourceFileFingerprint(source.file, bytes) : null,
    expected, staged: Boolean(staged), bytes };
}

export const ticketSourceReviewStates = ["queued", "paused", "assigned", "rework", "waiting_verification",
  "waiting_review", "reviewing", "waiting_batch", "changes_requested", "ready", "trial"];

export function assertFrozenTicket(root, task, git, plan) {
  const live = ticketSourceObservation(root, task, git);
  if (!live || !live.staged && live.digest === live.expected) return;
  const { source, digest, staged } = live;
  if (git && digest && !staged && ticketSourceReviewStates.includes(task.state) && controlDocument(task, source.file)) {
    const frozen = Object.values(plan?.documents ?? {}).find(doc => doc.file === source.file && doc.digest === source.digest);
    if (frozenSourceBytes(source, frozen?.text) && sameTicketTerms(frozen, planningText(live.bytes), task.ticketKey)) {
      task.ticketSourceReview = { file: source.file, frozenDigest: source.digest, previousDigest: live.expected, digest,
        by: "lingflow", reason: "票面写集、验收编号和执行契约均与派发时一致", at: Date.now() };
      return;
    }
  }
  const inspect = { command: "inspectPlan", args: { planId: task.planId, document: source.file, taskId: task.id } };
  const refresh = digest && !staged ? { command: "reviseSchedule", args: { taskId: task.id,
    reason: "已核对当前票面，仅对账文档字节，按冻结验收和检查继续", refreshSourceDigest: true, expectedSourceDigest: digest, writes: task.writes },
    ownerRole: "controller" } : null;
  const nextAction = refresh && ticketSourceReviewStates.includes(task.state) ? refresh : inspect;
  const replacement = planningDecisionOptions(task).find(option => option.choice === "replace-ticket");
  const message = `冻结票面已变化：${source.file}。用 inspectPlan 查看派发正文、冻结摘要、上次对账摘要和当前摘要。` +
    `派发摘要 ${source.digest}，门禁期望 ${live.expected}，当前摘要 ${digest ?? "无法读取"}。` +
    (staged ? "票面在暂存区，先由主控核对暂存归属，门禁当前无法对账。" :
      "恢复派发正文后重新诊断。若核对后保留当前文档，expectedSourceDigest 使用诊断给出的当前摘要，每次编辑后需重新获取。") +
    ` 下一步执行 ${nextAction.command} ${JSON.stringify(nextAction.args)}。已派票继续依照原验收和检查，新 AC 或检查契约须另派后继票。`;
  throw Object.assign(Error(message + (replacement ? ` ${replacement.instruction} ${JSON.stringify(replacement)}` : "")), {
    verificationCode: "contract-invalid", nextAction,
    violations: [{ path: "sources.tickets", message, frozenDigest: source.digest, expectedDigest: live.expected, liveDigest: digest,
      remedy: { nextAction, inspect, replacement } }],
  });
}

export function planningSourceNotes(root, task, plan) {
  const notes = [];
  const documents = Object.values(plan?.documents ?? {});
  const ticket = task.sources?.tickets;
  const frozenTicket = ticket && documents.find(doc => doc.file === ticket.file && doc.digest === ticket.digest);
  const ticketSections = frozenTicket ? splitHiveTickets(frozenTicket) : [];
  const ticketText = ticketSections.length
    ? ticketSections.find(section => /^#\s+(?:票(?:面)?\s*|Ticket\s+)?([A-Z][\w]*-\d+)/i.exec(section.text)?.[1] === task.ticketKey)?.text
    : frozenTicket?.text;
  for (const [name, source] of Object.entries(task.sources ?? {})) {
    const bytes = currentPlanningBytes(root, source);
    const frozen = documents.find(doc => doc.file === source.file && doc.digest === source.digest);
    const note = classifySourceEdit(source, frozen?.text, bytes);
    if (!note) continue;
    const current = name === "spec" ? planningText(bytes) : null;
    const impact = name === "spec" && specImpact(frozen?.text, current, task, ticketText);
    notes.push({ ...note,
      ...(name === "spec" && { specVersion: { dispatched: task.specVersion ?? plan?.specVersion ?? null, current: readSpecVersion(current) } }),
      ...(impact && { impact }),
      nextAction: { command: "inspectPlan", args: { planId: task.planId, document: source.file } },
    });
  }
  return notes;
}

export function scopeNotes(root, task, owners, git, plan) {
  const notes = planningSourceNotes(root, task, plan);
  const before = new Map(task.baseline.other);
  for (const file of git.dirty) {
    if (coversPath(task.writes, file) || before.has(file)) continue;
    if (controlDocument(task, file)) continue;
    for (const owner of owners.filter(({ writes }) => coversPath(writes, file)))
      notes.push({ kind: "foreign-in-flight", file, taskId: owner.taskId, ticketKey: owner.ticketKey });
  }
  return notes;
}

function controlDocument(task, file) {
  const frozen = Object.values(task.sources ?? {}).some(
    (document) => overlaps([document.file], [file]) && /\.(md|markdown|txt|rst|adoc|json|ya?ml|toml)$/i.test(file),
  );
  const planning = /^\.lingflow\/planning\/.*\.(md|json|ya?ml)$/i.test(file);
  const protectedPaths = [
    ...(task.writes ?? []),
    ...(task.reads ?? []),
    ...(task.verification?.checks.flatMap((check) => [...check.inputs, ...(check.requiredArtifacts ?? [])]) ?? []),
  ];
  return (frozen || planning) && !overlaps([file], protectedPaths);
}

function livePlanningFile(task, file) {
  return !coversPath(task.writes, file) && controlDocument(task, file) &&
    !overlaps([file], task.sources?.tickets ? [task.sources.tickets.file] : []) &&
    Object.entries(task.sources ?? {}).some(([name, source]) => livePlanningSource(name) && overlaps([file], [source.file]));
}
