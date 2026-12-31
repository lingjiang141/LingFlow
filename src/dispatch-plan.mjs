import { assertArtifactPaths } from "./external-artifacts.mjs";
import { planningAdvice } from "./validation-planning.mjs";
import { assertHeadlessCheck, headlessPolicy } from "./headless-check.mjs";
import { knowledgeContext } from "./project-knowledge.mjs";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { findRecord as find, requireText as text, requireValue as need } from "./command-arguments.mjs";
import { coversPath, overlaps, scopePaths } from "./files.mjs";
import { parseHiveTicket, splitHiveTickets, substituteTicket } from "./hive-plan.mjs";
import { invalidPlan, planSchema, unknownFields, violation } from "./plan-schema.mjs";
import { plannedBatchCandidates, planningResourceWarnings, recommendDevelopers } from "./plan-scheduling.mjs";
import { assertTicketContract, readTicketChecks, readTicketContracts } from "./planning-contract.mjs";
import { cumulativeCheck, key, list, planSources, readGit, readVerification, verify } from "./quality.mjs";
import { freezeRiskItems } from "./review-contract.mjs";
import { hasSpecChangeLog, readSpecVersion } from "./spec-revision.mjs";
import { relatedTestWarnings } from "./test-scope-hints.mjs";
import { assertScopeEntries, resolveScopePolicy } from "./scope-policy.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const interfaces = () => require("./interface-preflight.mjs");

const checkReadPaths = (verification) => verification?.checks.flatMap(check => [...check.inputs, ...(check.requiredArtifacts ?? [])]) ?? [];
export const readsFor = (task) => [...task.reads, ...checkReadPaths(task.verification)];
export function currentSharedInputs(task) {
  if (!task.sharedInputs?.length) return [];
  const reads = readsFor(task);
  return task.sharedInputs.filter(({ file }) => coversPath(reads, file) && !overlaps(task.writes, [file]));
}
export const verificationMode = (task) => task.verification ? "frozen" : task.readOnly ? "read-only" : "missing-contract";

export function dispatchReadOnlyTask(state, role, args) {
  const requirement = find(state.requirements, args.requirementId);
  need(role?.kind === "controller" && role.projectId === requirement.projectId, "请在本项目已开启的 DSH 主控会话派单");
  verify(args.readOnly === true, "contract-invalid", "新实施票请用 dispatchPlan 并提供 tickets[].verification；纯调查才用 dispatch，例如 {\"readOnly\":true,\"writes\":[]}");
  const task = createTask(state, role, requirement, args, randomUUID());
  task.dependencies = list(args.dependencies ?? [], "依赖");
  for (const dependency of task.dependencies)
    need(find(state.tasks, dependency).projectId === task.projectId, "依赖必须同项目");
  state.tasks.push(task);
  return { taskId: task.id, receipt: "accepted" };
}

export function dispatchPlan(state, role, args, options) {
  return freezePlan(state, role, args, "dispatch", options);
}

function readPlanDocuments(project, args, { allowMissingChecks = false } = {}) {
  let documents;
  try { documents = planSources(project.root, args.sources, true); } catch (error) {
    throw invalidPlan([violation("sources", error.message, planSchema.sources, "指定存在的项目相对规划文件或 issues 目录")]);
  }
  const sources = Object.fromEntries(Object.entries(documents).map(([name, doc]) => [name, { file: doc.file, digest: doc.digest }]));
  const specVersion = readSpecVersion(documents.spec.text);
  const ticketDocuments = Object.entries(documents).filter(([name]) => name === "tickets" || name.startsWith("ticket:"));
  const violations = [], warnings = [];
  if (!specVersion || !hasSpecChangeLog(documents.spec.text)) {
    const missing = [!specVersion && "Version: N", !hasSpecChangeLog(documents.spec.text) && "## 变更记录"].filter(Boolean);
    violations.push(violation("sources.spec", `规格缺少 ${missing.join("、")}`, "Version: 1 和 ## 变更记录",
      "在 spec 顶部补版本及变更记录，再用相同参数执行 previewPlan，随后 dispatchPlan"));
  }
  const { contracts, hiveTickets, ticketChecks } = readPlanTickets(project.root, ticketDocuments, violations);
  return { documents, sources, specVersion, ticketDocuments, violations, warnings, contracts, hiveTickets, ticketChecks, allowMissingChecks };
}

function buildPlannedTicketEntry({
  ticketKey, raw, hive, contract, ticketChecks, sources, ticketDocuments,
  specVersion, project, requirement, role, prefix, warnings, violations,
}) {
  if (raw !== undefined) {
    need(raw.scopePolicy === undefined, "planIntake 从票面 lingflow-contract 读取 scopePolicy，请在正式派单时确认预授权");
    unknownFields(raw, ["key", "title", "risk", "dependsOn"], prefix, warnings);
  }
  const missingAc = !hive || !hive.acceptance?.length;
  const missingContract = !contract;
  const missingChecks = !ticketChecks.has(ticketKey) && !contract?.developerChecks;
  if (missingAc) {
    violations.push(violation(prefix + ".acceptance", "票面缺少 ## 需求与 AC 或 AC 条款", "## 需求与 AC + **AC-1**", "补全票面 ## 需求与 AC 章节和 AC 条款"));
  }
  if (missingContract) {
    violations.push(violation(prefix + ".ticketContract", "缺少有效的 lingflow-contract 围栏", "```lingflow-contract ... ```", "在票面补齐有效的 lingflow-contract JSON 围栏"));
  }
  if (missingChecks) {
    violations.push(violation(prefix + ".verification.checks", "缺少有效的 lingflow-checks 围栏", "```lingflow-checks ... ```", "在票面补齐有效的 lingflow-checks JSON 围栏，或声明 developerChecks:true"));
  }
  if (missingAc || missingContract || missingChecks) return null;
  const scopePolicy = resolveScopePolicy(project, requirement, contract.scopePolicy);
  assertScopeEntries(project.root, scopePolicy, [...contract.requiredWrites, ...contract.requiredTestWrites, ...hive.writes], sources);
  const risk = raw?.risk ?? hive.risk ?? "medium";
  need(["low", "medium", "high"].includes(risk), "风险必须为 low/medium/high");
  const title = raw?.title !== undefined ? text(raw.title, "票标题") : text(hive.title || ticketKey, "票标题");
  const dependsOn = raw?.dependsOn === undefined ? (hive.after?.map(d => d.ticket) ?? []) : list(raw.dependsOn, "前置依赖").map(d => key(d, "前置票"));
  const docEntry = (hive.name && sources[hive.name])
    || ticketDocuments.map(([name]) => sources[name]).find(doc => doc?.file === contract.source)
    || sources.tickets
    || { file: contract.source, digest: sources.spec.digest };
  return {
    key: ticketKey,
    title,
    risk,
    digest: docEntry.digest,
    source: docEntry.file,
    projectId: project.id,
    requirementId: requirement.id,
    ...(requirement.testMode === true && { testMode: true, ...interfaces().plannedInterfaceScope(hive, contract) }),
    ...(scopePolicy && { scopePolicy }),
    specSource: sources.spec,
    ...(specVersion && { specVersion }),
    dependsOn: [...new Set(dependsOn)],
    plannedBy: role.id,
  };
}

function planMissingTickets({
  state, project, requirement, role, byKey, hiveTickets, contracts, ticketChecks,
  sources, ticketDocuments, specVersion, skipAutoPlanIntake,
}) {
  const existingTaskKeys = new Set(state.tasks.filter(t => t.projectId === project.id).map(t => t.ticketKey).filter(Boolean));
  const existingPlannedKeys = new Set((state.plannedTickets ?? []).filter(item => item.projectId === project.id).map(item => item.key));
  const sourceKeys = [...new Set([...hiveTickets.keys(), ...contracts.keys()])];
  const missingKeys = sourceKeys.filter(ticketKey =>
    !byKey.has(ticketKey) && !existingTaskKeys.has(ticketKey) && !existingPlannedKeys.has(ticketKey));
  if (skipAutoPlanIntake) return { entries: [], failedKeys: missingKeys };
  const entries = [], failedKeys = [];
  for (const ticketKey of missingKeys) {
    const localViolations = [], localWarnings = [];
    try {
      const entry = buildPlannedTicketEntry({
        ticketKey,
        hive: hiveTickets.get(ticketKey),
        contract: contracts.get(ticketKey),
        ticketChecks,
        sources,
        ticketDocuments,
        specVersion,
        project,
        requirement,
        role,
        prefix: `tickets[${ticketKey}]`,
        warnings: localWarnings,
        violations: localViolations,
      });
      if (!entry || localViolations.length) failedKeys.push(ticketKey);
      else entries.push(entry);
    } catch {
      failedKeys.push(ticketKey);
    }
  }
  return { entries, failedKeys };
}

// A repeated directory intake may include the original files of dispatched
// tickets. Only skip a byte-identical frozen ticket, never apply overrides.
function dispatchedIntakeSource(tasks, requirement, key, raw, source, contract) {
  const task = tasks.find(task => task.ticketKey === key);
  if (requirement.testMode === true && source) {
    // Changing the heading as well as the contract must not turn a previously
    // dispatched document into a new ticket.
    const changed = tasks.find(item => item.sources?.tickets?.file === source.file && item.sources.tickets.digest !== source.digest);
    need(!changed, "已派发票的冻结票面发生变化：" + source.file + "。请用 inspectPlan 核对原票，补票另存新文件");
  }
  if (!task) return;
  need(requirement.testMode === true && task.testMode === true && task.requirementId === requirement.id,
    "该票已派发，不能重复登记为计划票：" + key);
  need(Object.keys(raw).every(field => field === "key"), "已派发票不能覆盖字段，重新登记目录时只传 key：" + key);
  const frozen = task.sources?.tickets;
  need(source && frozen?.file === source.file && frozen.digest === source.digest &&
    (!contract || contract.source === source.file) && (!task.ticketSourceReview || task.ticketSourceReview.digest === source.digest),
    "未能确认已派发票的冻结票面路径和摘要：" + key + "。请用 inspectPlan 核对原票或只传新增票文件");
  return source;
}

export function planIntake(state, role, args) {
  const requirement = find(state.requirements, args.requirementId);
  need(role?.kind === "controller" && role.projectId === requirement.projectId, "请在本项目已开启的 DSH 主控会话登记计划票");
  const project = find(state.projects, role.projectId);
  state.plannedTickets ??= [];
  const warnings = [];
  unknownFields(args, ["requirementId", "sources", "tickets", "remove"], "planIntake", warnings);
  unknownFields(args.sources, ["spec", "tickets", "ticketsDir", "attempts"], "sources", warnings);

  const removeKeys = args.remove === undefined ? [] : list(args.remove, "移除计划票", 30).map(item => key(item, "票"));
  const discoverFromSources = args.tickets === undefined && !removeKeys.length;
  const hasTickets = args.tickets !== undefined || discoverFromSources;

  let sources, specVersion, violations = [], contracts = new Map(), hiveTickets = new Map(), ticketChecks = new Map(), ticketDocuments = [];
  if (hasTickets) {
    const parsed = readPlanDocuments(project, args);
    ({ sources, specVersion, violations, contracts, hiveTickets, ticketChecks, ticketDocuments } = parsed);
    warnings.push(...parsed.warnings);
  }

  const requestedTickets = discoverFromSources
    ? [...hiveTickets.values()].map(h => ({ key: h.key }))
    : args.tickets;

  const entries = [], skipped = new Map();
  if (hasTickets) {
    if (!Array.isArray(requestedTickets) || !requestedTickets.length || requestedTickets.length > 30) {
      throw invalidPlan([...violations, violation("tickets", "规划须含 1–30 张票", [{ key: "R35-01", risk: "medium" }], "按票编号分批登记")], warnings);
    }
    const seen = new Set();
    const projectTasks = state.tasks.filter(task => task.projectId === project.id);
    for (const [index, raw] of requestedTickets.entries()) {
      const prefix = `tickets[${raw?.key ?? index}]`;
      try {
        const ticketKey = key(raw?.key, "票");
        need(!seen.has(ticketKey), "重复的计划票编号：" + ticketKey);
        seen.add(ticketKey);
        checkPlannedRequirement(state, project, requirement, ticketKey);
        const hive = hiveTickets.get(ticketKey), contract = contracts.get(ticketKey);
        const dispatched = dispatchedIntakeSource(projectTasks, requirement, ticketKey, raw, sources[hive?.name], contract);
        if (dispatched) {
          skipped.set(ticketKey, dispatched.file);
          continue;
        }
        const entry = buildPlannedTicketEntry({
          ticketKey,
          raw,
          hive,
          contract,
          ticketChecks,
          sources,
          ticketDocuments,
          specVersion,
          project,
          requirement,
          role,
          prefix,
          warnings,
          violations,
        });
        if (entry) entries.push(entry);
      } catch (error) {
        violations.push(...(error.violations ?? [violation(prefix, error.message, { key: "R35-01", risk: "medium" }, "核对计划票编号、标题、风险与前置依赖")]));
      }
    }
  }
  if (skipped.size && !violations.length) {
    const files = [...new Set(skipped.values())];
    const staged = readGit(project.root, ["diff", "--cached", "--name-only", "-z", "--no-renames", "--",
      ...files.map(file => ":(icase,literal)" + file)]).split("\0").filter(Boolean);
    if (staged.length) violations.push(violation("sources.tickets", "冻结票面在暂存区：" + staged.join("、"),
      null, "请主控核对原票暂存归属，或只传新增票文件"));
  }
  if (violations.length) throw invalidPlan(violations, warnings);

  const removed = [];
  if (removeKeys.length) {
    const removeSet = new Set(removeKeys);
    state.plannedTickets = state.plannedTickets.filter(item => {
      if (item.projectId === project.id && item.requirementId === requirement.id && removeSet.has(item.key)) {
        removed.push(item.key);
        return false;
      }
      return true;
    });
  }

  const added = [], updated = [], digestChanged = [];
  const now = Date.now();
  for (const entry of entries) {
    const existingIndex = state.plannedTickets.findIndex(item => item.projectId === project.id && item.requirementId === requirement.id && item.key === entry.key);
    if (existingIndex >= 0) {
      const prev = state.plannedTickets[existingIndex];
      const changed = prev.digest !== entry.digest;
      state.plannedTickets[existingIndex] = {
        ...entry,
        plannedAt: prev.plannedAt,
        updatedAt: now,
        ...(changed && { previousDigest: prev.digest, digestChangedAt: now }),
      };
      updated.push(entry.key);
      if (changed) digestChanged.push({ key: entry.key, previousDigest: prev.digest, digest: entry.digest });
    } else {
      state.plannedTickets.push({ ...entry, plannedAt: now });
      added.push(entry.key);
    }
  }

  if (requirement.testMode === true) warnings.push(...interfaces().interfaceWarnings(state, project, requirement, entries));
  const projectPlanned = state.plannedTickets.filter(item => item.projectId === project.id)
    .map(item => ({ ...item, digestShort: item.digest.slice(0, 8) }));
  return { receipt: "accepted", validationScope: "structure", added, updated, removed, digestChanged, warnings,
    ...(skipped.size && { skippedDispatched: [...skipped.keys()] }), plannedTickets: projectPlanned };
}

export function previewPlan(state, role, args, options) {
  return freezePlan(state, role, args, "preview", options);
}

export function materializePlan(state, role, args, options) {
  return freezePlan(state, role, args, "materialize", options);
}

export function prepareDependencyEdit(state, task, after) {
  const next = resolveAfter(state.tasks, task, after);
  validateDependencyEdit(state, task, next);
  return next;
}

function applyPlanningReadScope(task, warnings, prefix) {
  const { sources, verification } = task;
  const evidence = [...task.writes, ...verification.testWrites, ...checkReadPaths(verification),
    ...(sources.tickets ? [sources.tickets.file] : [])];
  const background = scopePaths([sources.spec.file, sources.attempts.file]).filter(file => !overlaps([file], evidence));
  const matches = new Set(background.map(file => file.toLowerCase()));
  const broadReads = task.reads.filter(file => !matches.has(file.toLowerCase()) && overlaps([file], background));
  if (broadReads.length) {
    throw invalidPlan([violation(prefix + ".reads", `读集 ${broadReads.join("、")} 包含只做审计的规划文件`,
      ["app/file.ts"], "列出实际读取的文件或更窄的目录，规划来源保留在 sources 中")]);
  }
  const moved = task.reads.filter(file => matches.has(file.toLowerCase()));
  if (!moved.length) return;
  task.reads = task.reads.filter(file => !matches.has(file.toLowerCase()));
  task.contextReads = scopePaths([...task.contextReads, ...background.filter(file => overlaps([file], moved))]);
  warnings.push({ path: prefix + ".reads", kind: "planning-reads-moved-to-context", value: moved,
    message: "项目的规划来源已转为背景阅读，保留版本和差异审计" });
}

// A mode switch only affects newly approved work, including when promoting a
// planned ticket later. Never consume another round's already-registered ticket.
function checkPlannedRequirement(state, project, requirement, ticketKey) {
  const other = (state.plannedTickets ?? []).find(item => item.projectId === project.id &&
    item.key === ticketKey && item.requirementId !== requirement.id);
  need(!other || !(requirement.testMode === true || other.testMode === true), "该票已绑定其他轮次，须沿原需求派发：" + ticketKey);
}

function createTask(state, role, requirement, input, taskId, sources, ticketKey, warnings = [], prefix = "ticket") {
  need(role?.kind === "controller" && role.projectId === requirement.projectId, "请在本项目已开启的 DSH 主控会话派单");
  const worker = find(state.roles, input.developerId);
  need(!worker.archivedAt, "成员已归档");
  need(worker.projectId === requirement.projectId, "开发者无效");
  need(["low", "medium", "high"].includes(input.risk), "风险必须为 low/medium/high");
  const writes = scopePaths(input.writes), reads = scopePaths(input.reads ?? []);
  const contextReads = scopePaths(input.contextReads ?? []);
  const readOnly = input.readOnly === true;
  need(input.readOnly === undefined || typeof input.readOnly === "boolean", "readOnly 必须为布尔值");
  need(readOnly ? writes.length === 0 : writes.length > 0, "实施票须声明写入范围，只读票须设置 readOnly=true 且 writes=[]");
  need(worker.kind === "developer", "角色不具备该任务的实施权限；新票仅派给开发成员");
  const resources = list(input.resources ?? [], "共享资源").map((resource) => text(resource, "资源名称").toLowerCase());
  const project = find(state.projects, requirement.projectId);
  const developerChecksPending = input.developerChecks === true;
  const scopePolicy = resolveScopePolicy(project, requirement, input.scopePolicy);
  need(!scopePolicy || !readOnly && sources, "动态范围预授权仅用于有规划来源的实施票");
  assertScopeEntries(project.root, scopePolicy, writes, sources);
  const scopePending = developerChecksPending && Boolean(scopePolicy);
  need(input.developerChecks === undefined || typeof input.developerChecks === "boolean", "developerChecks 须为布尔值");
  need(!developerChecksPending || !readOnly && sources, "开发登记检查仅支持引用规划文件的实施票");
  const verification = readOnly ? null : readVerification(input.verification,
    { root: project.root, writes, risk: input.risk, warnings, prefix: prefix + ".verification", developerChecksPending, scopePending, automationVersion:requirement.automationVersion });
  if (verification) need(sources, "实施票必须引用已批准的规划文件");
  const riskItems = sources && freezeRiskItems(input, verification, warnings, prefix);
  const ownedDirty = scopePaths(input.ownedDirty ?? []);
  need(ownedDirty.every((file) => coversPath(writes, file)), "已有改动授权必须在本票写入范围内");
  return {
    id: taskId, projectId: project.id, requirementId: requirement.id, ticketKey,
    ...(requirement.testMode === true && { testMode: true }),
    ...(verification && requirement.testMode && requirement.validationVersion === 1 && { validationVersion:1,
      ...(requirement.automationVersion === 1 && { automationVersion:1,
        ...(requirement.headlessPolicy && {headlessPolicy:requirement.headlessPolicy}) }) }),
    ...(scopePolicy && { scopePolicy }), ...(scopePending && !verification.testWrites.length && { scopePending: true }),
    controllerActions: [], scopeGrants: [],
    sources, title: text(input.title, "任务标题"), description: text(input.description, "任务及验收条件"),
    dispatchedBy: role.id,
    ...Object.fromEntries(["brief", "boundaries", "stopConditions", "riskReason", "assignmentReason"].filter((field) =>
      input[field] !== undefined && (field !== "riskReason" || input[field] !== null))
      .map((field) => [field, text(input[field], field)])),
    developerId: worker.id, assignee: worker.id, risk: input.risk, readOnly, dimensionsRequired: true,
    ...(riskItems && { riskItems, riskContractVersion: 1 }),
    writes, reads, contextReads, ...(readOnly && { readScopeKnown: Array.isArray(input.reads) || contextReads.length > 0 }),
    resources: [...new Set(resources)], ownedDirty, verification, ...(verification && { candidateScope: 2, redContractVersion: 2 }),
    ...(developerChecksPending && { developerChecksPending: true }),
    dependencies: [], dependencyStages: {}, state: "queued", revision: 1,
    acceptedAt: Date.now(), deliveredAt: null, reportedAt: null,
    reports: [], reviews: [], questions: [],
  };
}

function dependencyOrder(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const visiting = new Set(), complete = new Set(), order = [];
  function visit(task) {
    need(!visiting.has(task.id), "规划依赖存在循环：" + (task.ticketKey ?? task.id));
    if (complete.has(task.id)) return;
    visiting.add(task.id);
    for (const dependency of task.dependencies ?? []) {
      const predecessor = byId.get(dependency);
      if (predecessor) visit(predecessor);
    }
    visiting.delete(task.id);
    complete.add(task.id);
    order.push(task);
  }
  for (const task of tasks) visit(task);
  return order;
}

function resolveAfter(tasks, task, after, warnings = [], at = "after") {
  const dependencies = [], dependencyStages = {};
  for (const dep of list(after, "前置依赖")) {
    unknownFields(dep, ["ticket", "taskId", "stage"], at, warnings);
    const stage = dep?.stage ?? "verified";
    need(["verified", "accepted"].includes(stage), "前置门槛必须为 verified 或 accepted");
    need(!!dep?.ticket !== !!dep?.taskId, "前置依赖须指定 ticket 或 taskId");
    const predecessor = dep.ticket ? need(tasks.find(item => item.projectId === task.projectId && item.ticketKey === dep.ticket),
      "前置票不存在：" + dep.ticket) : find(tasks, dep.taskId);
    need(predecessor.projectId === task.projectId, "依赖必须同项目");
    need(predecessor.id !== task.id, "前置依赖不能自指");
    need(!Object.hasOwn(dependencyStages, predecessor.id), "前置依赖重复");
    dependencies.push(predecessor.id);
    dependencyStages[predecessor.id] = stage;
  }
  return { dependencies, dependencyStages };
}

function validateDependencyEdit(state, task, next) {
  const tasks = state.tasks.filter(item => item.projectId === task.projectId)
    .map(item => item.id === task.id ? { ...item, ...next } : item);
  if (!state.validationBatches.some(batch => batch.projectId === task.projectId)) {
    dependencyOrder(tasks);
    return;
  }
  const ancestors = new Map();
  for (const item of dependencyOrder(tasks)) {
    ancestors.set(item.id, new Set((item.dependencies ?? []).flatMap(dep => [dep, ...(ancestors.get(dep) ?? [])])));
  }
  for (const batch of state.validationBatches.filter(item => item.projectId === task.projectId)) {
    need(!batch.taskIds.some(id => batch.taskIds.some(peer => ancestors.get(id)?.has(peer))),
      "调度会使同批次互等，请主控先调整累计验证的分组方案");
  }
}

export function retainDependencyReceipts(task, next) {
  if (!task.dependencyReceipts) return;
  for (const dependency of Object.keys(task.dependencyReceipts))
    if (!next.dependencies.includes(dependency) || (task.dependencyStages?.[dependency] ?? "verified") !== next.dependencyStages[dependency])
      delete task.dependencyReceipts[dependency];
}

function readPlanTickets(root, ticketDocuments, violations) {
  const contracts = new Map();
  const hiveTickets = new Map();
  const ticketChecks = new Map();
  for (const [name, document] of ticketDocuments) {
    let declared;
    try { declared = readTicketContracts(document); } catch(error) {
      violations.push(violation("sources."+name,error.message,{ticket:"R35-01",requiredWrites:[],requiredTestWrites:[],requiredAcceptance:["AC-1"]},"修正机读约束块，保留工单正文"));
      continue;
    }
    for(const [key, contract] of declared) {
      if (contracts.has(key)) violations.push(violation("sources."+name,"重复的票面契约："+key,"每票一个块","移除重复引用或重复块"));
      else contracts.set(key,contract);
    }
    let parsed;
    try { parsed = splitHiveTickets(document).map((part) => parseHiveTicket(part, { exists: (file) => existsSync(resolve(root, file)) })); }
    catch(error) { violations.push(violation("sources."+name,error.message,"项目相对路径","在派发字段填写有效相对路径，核对票面中的越界或无效引用")); continue; }
    for (const hive of parsed) {
      if (hiveTickets.has(hive.key)) violations.push(violation("sources."+name,"重复的 Hive H1 票号："+hive.key,"每票一个 H1","选择唯一原票文件"));
      else hiveTickets.set(hive.key,{...hive,name});
    }
    try {
      const keys = [...new Set([...declared.keys(), ...parsed.map(ticket => ticket.key)])];
      for (const [key, checks] of readTicketChecks(document, keys.length === 1 ? keys[0] : undefined)) {
        need(keys.includes(key), "lingflow-checks 票号与所在文档不匹配：" + key);
        need(!ticketChecks.has(key), "重复的 lingflow-checks：" + key);
        ticketChecks.set(key, checks);
      }
    } catch (error) {
      violations.push(violation("sources."+name, error.message, null, "修正对应票的 lingflow-checks JSON 围栏"));
    }
    if (!parsed.length && name.startsWith("ticket:") && !declared.size)
      violations.push(violation("sources."+name, "找不到票面 H1："+document.file, "# 票 R35-01：标题", "选择原始票面文件，或使用含 lingflow-contract 的原生票面"));
  }
  return { contracts, hiveTickets, ticketChecks };
}

export function preflightTicketDraft(state, project, document, requirement) {
  const violations = [], warnings = [];
  const { contracts, hiveTickets, ticketChecks } = readPlanTickets(project.root, [["ticket:0", document]], violations);
  const [hive] = hiveTickets.values();
  if (hiveTickets.size !== 1) violations.push(violation("markdown", "每个新票面须有且仅有一个票号标题",
    "# 票 R35-01：标题", "将新票分别保存到独立 Markdown 文件"));
  if (violations.length) throw invalidPlan(violations);
  const contract = contracts.get(hive.key);
  const checkDraft = ticketChecks.get(hive.key);
  const at = `tickets[${hive.key}]`;
  if (!contract || contracts.size !== 1) violations.push(violation(at + ".ticketContract", "须提供唯一且匹配的 lingflow-contract",
    hive.key, "核对两个围栏与标题的票号"));
  if (!hive.acceptance.length) violations.push(violation(at + ".acceptance", "票面缺少可核对的验收条款",
    "## 需求与 AC + **AC-1**", "补齐行为、测试数据及预期结果"));
  if (!hive.risk) violations.push(violation(at + ".risk", "票面缺少风险等级",
    "## riskAssessment + 等级：medium", "填写经核实的 low、medium 或 high"));
  if (!checkDraft && !contract?.developerChecks) violations.push(violation(at + ".verification.checks", "缺少 lingflow-checks",
    "非空 checks 或 developerChecks:true", "填写本票的实际检查，或在确需开发定检查时使用 developerChecks:true"));
  if (state.tasks.some(task => task.projectId === project.id && task.ticketKey === hive.key) ||
      (state.plannedTickets ?? []).some(ticket => ticket.projectId === project.id && ticket.key === hive.key))
    violations.push(violation(at, "该票号已登记或派发", null, "追加工作使用新票号，既有责任沿原票续接"));
  if (violations.length) throw invalidPlan(violations);

  const writes = scopePaths([...contract.requiredWrites, ...contract.requiredTestWrites, ...hive.writes]);
  const input = substituteTicket({ writes, verification: { ...checkDraft, testWrites: contract.requiredTestWrites } }, hive, warnings, at);
  const risk = input.risk;
  const developerChecksPending = contract.developerChecks === true;
  try {
    const scopePolicy = resolveScopePolicy(project, requirement, contract.scopePolicy);
    assertScopeEntries(project.root, scopePolicy, writes, [document]);
    const scopePending = Boolean(scopePolicy) && developerChecksPending;
    const verification = readVerification(input.verification,
      { root: project.root, writes, risk, prefix: at + ".verification", warnings, developerChecksPending, scopePending });
    assertTicketContract({ ticketKey: hive.key, writes, verification, developerChecksPending }, contract);
    freezeRiskItems({ ticketKey: hive.key, risk, riskReason: input.riskReason, riskItems: contract.riskItems }, verification, warnings, at);
  } catch (error) {
    throw invalidPlan(error.violations ?? [violation(at, error.message, null, "核对机读围栏与验收正文")], warnings);
  }
  return { key: hive.key, warnings: warnings.filter(item => item.message !== "已从票面派生") };
}

function freezePlan(state, role, args, mode, { developerAvailability, assignmentWarnings, planningSourcesAuditOnly, headlessCommands } = {}) {
  const requirement = find(state.requirements, args.requirementId);
  need(role?.kind === "controller" && role.projectId === requirement.projectId, "请在本项目已开启的 DSH 主控会话派单");
  const project = find(state.projects, role.projectId);
  const auditPlanningSources = planningSourcesAuditOnly ?? project.planningSourcesAuditOnly;
  const policy = headlessPolicy(requirement,headlessCommands,project.screenPreference);
  const { documents, sources, specVersion, ticketDocuments, violations, warnings, contracts, hiveTickets, ticketChecks } = readPlanDocuments(project, args);
  const planId = randomUUID();
  const normalized = [];
  unknownFields(args, ["requirementId","sources","tickets","batches","developerIds","skipAutoPlanIntake"], "plan", warnings);
  unknownFields(args.sources, ["spec","tickets","ticketsDir","attempts"], "sources", warnings);
  need(args.skipAutoPlanIntake === undefined || typeof args.skipAutoPlanIntake === "boolean", "skipAutoPlanIntake 须为布尔值");
  const skipAutoPlanIntake = args.skipAutoPlanIntake === true;
  const explicitDevelopers = args.developerIds ?? {};
  let developers;
  if (mode === "materialize") {
    developers = state.roles.filter(member => member.projectId === project.id && member.kind === "developer" && !member.archivedAt);
    need(developers.length, "本项目没有可用开发成员");
    const keys = [...new Set([...hiveTickets.keys(), ...contracts.keys()])];
    const tickets = keys.map(ticket => {
      const contract = contracts.get(ticket), hive = hiveTickets.get(ticket);
      if (!contract) violations.push(violation(`tickets[${ticket}].ticketContract`, "缺少 lingflow-contract", null, "在未冻结的新票补齐机读契约，旧票使用副本转录"));
      if (!ticketChecks.has(ticket) && !contract?.developerChecks) violations.push(violation(`tickets[${ticket}].verification.checks`, "缺少 lingflow-checks，不能推测实际检查或红标记", null,
        "声明真实 checks 和 browserE2E；仅有自然语言检查描述无法直接派发"));
      // Validate explicit owners with the contract. Assign defaults once the graph is resolved.
      const developerId = Object.hasOwn(explicitDevelopers, ticket) ? explicitDevelopers[ticket] : undefined;
      return { key: ticket, developerId: developerId ?? developers[0].id,
        ...(contract?.riskItems !== undefined && { riskItems: contract.riskItems }),
        ...(contract && { writes: scopePaths([...contract.requiredWrites, ...contract.requiredTestWrites, ...(hive?.writes ?? [])]) }) };
    });
    if (violations.length) throw invalidPlan(violations, warnings);
    args = { requirementId: args.requirementId, sources: args.sources, tickets };
  }
  if (!Array.isArray(args.tickets) || !args.tickets.length || args.tickets.length > 30)
    throw invalidPlan([violation("tickets", "规划须含 1–30 张票", planSchema.tickets, "按票编号分批登记")]);
  const inputs = args.tickets;
  const seenKeys = new Set();
  const byKey = new Map();
  const collect = (path,error,expected,remedy) => violations.push(...(error.violations ?? [violation(path,error.message,expected,remedy)]));
  for (const [index, raw] of inputs.entries()) {
    const prefix = "tickets["+(raw?.key ?? index)+"]";
    try {
      const ticketKey = key(raw?.key,"票");
      need(!seenKeys.has(ticketKey) && !state.tasks.some((t)=>t.projectId===project.id&&t.ticketKey===ticketKey),"票编号已存在，请沿原票续接："+ticketKey);
      checkPlannedRequirement(state, project, requirement, ticketKey);
      seenKeys.add(ticketKey);
      unknownFields(raw,["key","developerId","title","description","brief","boundaries","stopConditions","risk","riskItems","riskReason","writes","reads","contextReads","resources","ownedDirty","after","readOnly","verification","browserE2E","developerChecks","upstreamRedTaskId","assignmentReason","scopePolicy"],prefix,warnings);
      const hive=hiveTickets.get(ticketKey);
      if (hiveTickets.size && !hive && !raw.readOnly) need(contracts.has(ticketKey),"未找到匹配的 Hive H1："+ticketKey);
      const merged = {...raw};
      const contract = contracts.get(ticketKey), checks = ticketChecks.get(ticketKey);
      if (contract?.scopePolicy !== undefined) {
        // A source file alone must never be able to issue a new grant. The
        // controller sees the resolved snapshot before sending dispatchPlan.
        const declared = resolveScopePolicy(project, requirement, contract.scopePolicy);
        if (mode === "materialize") raw.scopePolicy = declared;
        if (raw.scopePolicy?.module !== undefined || !isDeepStrictEqual(declared, resolveScopePolicy(project, requirement, raw.scopePolicy))) {
          const path = prefix + ".scopePolicy";
          const schema = { command: "dispatchPlan", requirementId: requirement.id,
            spec: sources.spec.file, attempts: sources.attempts.file, tickets: [contract.source],
            ...(raw.developerId && { developerIds: { [ticketKey]: raw.developerId } }) };
          throw invalidPlan([violation(path, "请通过 schema 生成 dispatchPlan 参数并显式核对 scopePolicy",
            "与当前票面及模块一致的预授权快照",
            "调用 schema " + JSON.stringify(schema) + "，核对返回的 args.tickets 中本票 scopePolicy 的 allow、deny，确认后再填入原派单参数并预检",
            { path, requiresInput: true, value: null, nextAction: { command: "schema", args: schema } })]);
        }
        merged.scopePolicy = declared;
      }
      merged.developerChecks ??= contract?.developerChecks;
      if (merged.developerChecks) need(contract, "由开发登记检查须有 lingflow-contract 约束写入、测试和 AC");
      if ((checks || merged.developerChecks) && contract && !raw.readOnly)
        merged.writes ??= scopePaths([...contract.requiredWrites, ...contract.requiredTestWrites, ...(hive?.writes ?? [])]);
      if (raw.verification !== undefined) {
        if (checks) warnings.push({ path: prefix + ".verification",
          message: "同时提供 lingflow-checks 与 verification，使用调用方 verification；仍须满足票面契约" });
      } else if ((checks || merged.developerChecks) && !raw.readOnly) {
        need(contract, "使用 lingflow-checks 须同时提供匹配的 lingflow-contract");
        merged.verification = { ...checks, testWrites: contract.requiredTestWrites };
      }
      if (raw.browserE2E !== undefined) {
        need(raw.verification?.browserE2E === undefined || JSON.stringify(raw.verification.browserE2E)===JSON.stringify(raw.browserE2E),"票根和 verification.browserE2E 不一致，请只保留一份");
        merged.verification={...merged.verification,browserE2E:raw.browserE2E};
        warnings.push({path:prefix+".browserE2E",message:"已归并到 verification.browserE2E"});
      }
      const inferred = hive && contract && !hive.writes.length && !hive.unresolved.length
        ? { ...hive, writes: scopePaths([...contract.requiredWrites, ...contract.requiredTestWrites]) } : hive;
      const input=substituteTicket({ ...merged, riskItems: merged.riskItems === undefined ? contract?.riskItems : merged.riskItems },inferred,warnings,prefix);
      const refs=Object.fromEntries(Object.entries(sources).filter(([name])=>!name.startsWith("ticket:")));
      const ticketSource = hive?.name ?? ticketDocuments.find(([, document])=>document.file===contracts.get(ticketKey)?.source)?.[0];
      if(ticketSource) refs.tickets=sources[ticketSource];
      const task={...createTask(state, role, requirement, input, randomUUID(), refs, ticketKey, warnings, prefix),planId,
        ...(specVersion && { specVersion })};
      if (auditPlanningSources && task.verification) applyPlanningReadScope(task, warnings, prefix);
      if (task.verification?.checks.length) {
        if (policy) for (const check of task.verification.checks) assertHeadlessCheck(project.root,check,policy);
        assertArtifactPaths(state,task,task.verification.checks);
        const inputs = task.verification.checks.flatMap(check => [...check.inputs, ...(check.requiredArtifacts ?? [])]);
        const files = task.reads.filter(file => !overlaps([file], [...task.writes, ...inputs]));
        if (files.length) warnings.push({ path: prefix + ".reads", kind: "check-read-scope", files,
          message: "这些只读文件未列入具体检查。仅供参考的样板请放入 contextReads；实际运行依赖请列入对应检查的 inputs。" });
      }
      if (raw.upstreamRedTaskId !== undefined) {
        const upstream = state.tasks.find(item => item.id === raw.upstreamRedTaskId && item.projectId === project.id && item.verification);
        need(upstream && task.ownedDirty.length && !task.readOnly, "承接红证据须指定本项目实际有冻结检查的 upstreamRedTaskId，并核对 ownedDirty");
        task.upstreamRedTaskId = upstream.id;
      }
      need(task.readOnly || !contracts.size || contract,"缺少 "+ticketKey+" 的 lingflow-contract");
      assertTicketContract(task,contract);
      if(contract) task.ticketContract=contract;
      for (const hit of relatedTestWarnings(project.root, task))
        warnings.push({ path: prefix + ".writes", ...hit,
          message: `可能被本票变更影响且未列入写集的测试：${hit.file}:${hit.line}。请核对旧断言后补齐范围。` });
      byKey.set(ticketKey,task);
      normalized.push(input);
    } catch(error) {
      if (raw?.verification === undefined && ticketChecks.has(raw?.key) && error.violations) {
        const source = contracts.get(raw.key)?.source;
        for (const issue of error.violations) {
          if (issue.repair && !issue.repair.requiresInput && source)
            issue.repair = { ...issue.repair, source, fence: "lingflow-checks" };
        }
      }
      collect(prefix,error,planSchema.tickets[0],"补齐这张票的派发字段；保留原票正文");
    }
  }
  for(const input of normalized) {
    const task=byKey.get(input.key);
    const at="tickets["+input.key+"].after";
    try {
      const dependencies = list(input.after === undefined ? [] : input.after, "前置依赖");
      for (const needed of hiveTickets.get(input.key)?.after ?? []) {
        const counterpart = byKey.get(needed.ticket) ?? state.tasks.find((t)=>t.projectId===project.id&&t.ticketKey===needed.ticket);
        const provided = dependencies.find((dep)=>dep?.ticket===needed.ticket || (counterpart && dep?.taskId===counterpart.id));
        if (!provided) {
          warnings.push({path:at,message:"票面声明的前置未被采用",value:needed});
        } else if (provided.stage === "accepted" && needed.stage === "verified") {
          warnings.push({ path: at, message: `前置 ${needed.ticket} 被设为等待用户验收。技术前置请选择 verified；仅用户明确要求验收后再推进时保留 accepted。`, value: provided });
        }
      }
      input.after = dependencies;
      const resolved = dependencies.filter(dep => !dep?.ticket || byKey.has(dep.ticket) || !inputs.some(item => item?.key === dep.ticket));
      Object.assign(task, resolveAfter([...byKey.values(), ...state.tasks], task, resolved, warnings, at));
    } catch(error) { collect(at,error,[{ticket:"R35-01",stage:"verified"}],"引用同项目实际前置票"); }
  }
  if(violations.length) throw invalidPlan(violations, warnings);
  const byId = new Map([...byKey.values()].map((task) => [task.id, task]));
  let order;
  try { order = dependencyOrder([...byKey.values()]); }
  catch(error) { throw invalidPlan([violation("tickets.after",error.message,[{ticket:"R35-01",stage:"verified"}],"只保留实际依赖，取消互相等待的边")]); }
  warnings.push(...planningResourceWarnings(order, state.tasks.filter(task => task.projectId === project.id), documents));
  for (const reader of order) {
    const reads = scopePaths(readsFor(reader)).filter(file => !coversPath(reader.writes, file));
    for (const writer of order) {
      if (reader === writer) continue;
      const paths = reads.filter(file => overlaps([file], writer.writes));
      if (paths.length) warnings.push({ kind: "shared-read-write", path: `tickets[${reader.ticketKey}].reads`,
        reader: reader.ticketKey, writer: writer.ticketKey, paths,
        message: `${writer.ticketKey} 写入 ${reader.ticketKey} 的只读输入。写票先完成 summarize 时，调度器核对交付文件版本并自动准入读票。` });
    }
  }
  for (const task of order) for (const dependency of task.dependencies) {
    const peer = state.tasks.find(peer => peer.id === dependency);
    if (!/^[a-f0-9]{40,64}$/.test(peer?.confirmedCommit?.to ?? "") || task.dependencyStages?.[dependency] === "accepted") continue;
    try {
      readGit(project.root, ["merge-base", "--is-ancestor", peer.confirmedCommit.to, "HEAD"]);
      warnings.push({ path: `tickets.${task.ticketKey}.after`, kind: "dependency-already-committed",
        message: `${peer.ticketKey} 的候选已确认入库于 ${peer.confirmedCommit.to}。若只需现有代码，可改为声明实际 reads；保留 verified 边则继续要求有效验证。` });
    } catch { /* The recorded commit is not a proven ancestor of the active checkout. */ }
  }
  const frozenBatches = [];
  let batches;
  try { batches = list(args.batches ?? [], "累计检查批次", 15); }
  catch(error) { throw invalidPlan([violation("batches",error.message,[],"用数组声明累计检查；没有批次则省略")]); }
  for (const [index,input] of batches.entries()) { try {
    unknownFields(input, ["key","tickets","argv","inputs","covers","resources","timeoutMs","expectedOutput","failureOutput"], "batches["+index+"]",warnings);
    const members = [...new Set(list(input?.tickets, "批次成员"))].map((name) => {
      const member = byKey.get(name);
      return need(member?.verification && !member.batchId && member, "累计检查仅支持同一计划中未编入批次的实施票");
    });
    need(members.length >= 2, "共享累计检查至少需要两张成员票");
    const names = new Set(members.map((task) => task.id));
    const ancestors = (task) => task.dependencies.some((dep) => names.has(dep) || (byId.has(dep) && ancestors(byId.get(dep))));
    need(!members.some(ancestors), "批次成员不能等待同批次的最终验证或用户验收");
    for (const a of members) for (const b of members)
      need(a === b || !overlaps(a.writes, [...b.writes, ...readsFor(b)]), "共享累计检查只合并能同时稳定的候选");
    const check = cumulativeCheck(input, members, project.root);
    assertHeadlessCheck(project.root,check,policy);
    const batch = { id: randomUUID(), projectId: project.id, taskIds: members.map((task) => task.id), check, state: "waiting" };
    for (const member of members) member.batchId = batch.id;
    frozenBatches.push(batch);
  } catch(error) { collect("batches["+index+"]",error,{key:"batch",tickets:["A","B"],argv:["node","verify.cjs"],inputs:["verify.cjs"],covers:[{ticket:"A",acceptance:["AC-1"]},{ticket:"B",acceptance:["AC-1"]}]},"核对批次成员、实际输入和覆盖；不能批次互等或冲突"); } }
  if(violations.length) throw invalidPlan(violations, warnings);
  const companions = plannedBatchCandidates(state, requirement, byKey, sources.spec);
  if (companions.length) warnings.push({ code: "planned-batch-candidates", path: "tickets", tickets: companions,
    message: "同一需求和规格还有已登记的票，可将这些票面一同预检，核对范围后同批入队。实际开工由调度器按成员、前置及冲突逐票准入。" });
  const { entries: autoEntries, failedKeys } = planMissingTickets({
    state, project, requirement, role, byKey, hiveTickets, contracts, ticketChecks,
    sources, ticketDocuments, specVersion, skipAutoPlanIntake,
  });
  if (requirement.testMode === true) warnings.push(...interfaces().interfaceWarnings(state, project, requirement, [...order, ...autoEntries]));
  if (requirement.validationVersion === 1 && requirement.testMode) {
    for (const task of order) {
      const advice = planningAdvice(state,task);
      const projectKnowledge = knowledgeContext(state, role, task);
      if (projectKnowledge || advice.boundaryChecklist?.length || advice.validationCost?.alerts?.length || advice.validationCost?.pending)
        warnings.push({path:"tickets", ticket:task.ticketKey, code:"validation-advice", ...advice, ...(projectKnowledge && {projectKnowledge}),
          message:"核对条件边界和检查开销，既定覆盖及审查要求保留。"});
    }
  }
  if (mode === "materialize") {
    const byTicket = new Map(args.tickets.map(input => [input.key, input]));
    const recommendations = recommendDevelopers(developers, state.tasks, order, explicitDevelopers, developerAvailability);
    for (const task of order) {
      const owner = recommendations.get(task.ticketKey);
      task.developerId = owner;
      task.assignee = owner;
      byTicket.get(task.ticketKey).developerId = owner;
    }
    for (const suggestion of assignmentWarnings?.(order) ?? []) {
      byTicket.get(suggestion.ticketKey).developerId = suggestion.suggestedDeveloperId;
    }
    return { state: "valid", warnings, args, checks: order.map(task => ({
      ticket: task.ticketKey, checks: task.verification.checks, browserE2E: task.verification.browserE2E,
      ...(task.scopePending && { scopePending: true }),
      ...(task.developerChecksPending && { developerChecksPending: true }),
    })) };
  }
  if (mode === "preview") {
    if (assignmentWarnings) warnings.push(...assignmentWarnings(order));
    const plannedTicketsToRegister = autoEntries.map(entry => entry.key);
    return {
      state: "valid", violations: [], warnings, sources,
      plannedTicketsToRegister,
      ...(plannedTicketsToRegister.length && { plannedTicketsNote: "正式派发时会自动登记为 plannedTickets" }),
      tickets: order.map((task) => ({
        key: task.ticketKey, developerId: task.developerId, writes: task.writes, reads: task.reads, resources: task.resources,
        ...(task.scopePolicy && { scopePolicy: task.scopePolicy }),
        ...(task.scopePending && { scopePending: true }),
        ...(task.contextReads.length && { contextReads: task.contextReads }),
        after: normalized.find(input => input.key === task.ticketKey)?.after ?? [],
        verification: task.verification, verificationMode: verificationMode(task), ...planningAdvice(state,task),
        ...(task.assignmentReason && { assignmentReason: task.assignmentReason }),
        ...(task.riskItems && { riskItems: task.riskItems }),
        ...(task.developerChecksPending && { developerChecksPending: true }),
      })),
    };
  }
  state.validationBatches.push(...frozenBatches);
  state.plannedTickets ??= [];
  const promotedKeys = new Set();
  for (const task of order) {
    const planned = state.plannedTickets.find(item => item.projectId === project.id && item.key === task.ticketKey);
    if (planned) {
      task.plannedAt = planned.plannedAt;
      if (planned.plannedBy) task.plannedBy = planned.plannedBy;
      promotedKeys.add(planned.key);
    }
  }
  if (promotedKeys.size) {
    state.plannedTickets = state.plannedTickets.filter(item => !(item.projectId === project.id && promotedKeys.has(item.key)));
  }
  const autoPlanned = [];
  if (autoEntries.length) {
    const now = Date.now();
    for (const entry of autoEntries) {
      if (state.plannedTickets.some(item => item.projectId === project.id && item.requirementId === requirement.id && item.key === entry.key)) {
        continue;
      }
      state.plannedTickets.push({ ...entry, plannedAt: now });
      autoPlanned.push(entry.key);
    }
  }
  const stillPlanned = state.plannedTickets.filter(item => item.projectId === project.id).map(item => item.key);
  if (autoPlanned.length) {
    warnings.push({
      kind: "planned-tickets-auto-registered",
      path: "tickets",
      tickets: autoPlanned,
      message: `${autoPlanned.join("、")} 未提前调用 planIntake，已在派发时自动登记为 plannedTickets，用户可在面板和桌宠中查看。`,
    });
  }
  if (failedKeys.length) {
    const sourceField = args.sources?.ticketsDir !== undefined ? "sources.ticketsDir" : "sources.tickets";
    const skippedReason = skipAutoPlanIntake
      ? "没有登记为 plannedTickets，用户在面板上看不到它们。请先用 planIntake 登记，或确认这是有意的分批。"
      : "未能自动登记为 plannedTickets，用户在面板上看不到它们。请补全票面契约与检查后用 planIntake 登记。";
    warnings.push({
      kind: "planned-tickets-missing",
      path: "tickets",
      tickets: failedKeys,
      message: `${failedKeys.join("、")} 已在 ${sourceField} 中存在，但${skippedReason}`,
      remedy: `planIntake ${JSON.stringify({ requirementId: requirement.id, sources: args.sources, tickets: failedKeys.map(ticket => ({ key: ticket })) })}`,
    });
  }
  state.tasks.push(...order);
  state.plans.push({ id: planId, projectId: project.id, requirementId: requirement.id, documents, createdAt: Date.now(),
    ...(specVersion && { specVersion }) });
  return { receipt: "accepted", planId, warnings, tasks: order.map((task) => ({ key: task.ticketKey, taskId: task.id })), stillPlanned, autoPlanned };
}
