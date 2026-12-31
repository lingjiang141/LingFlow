import { waitingContext, waitCard } from "./approval-wait.mjs";
import { CONTROLLER_CHECK_BOUNDARY, CONTROLLER_WAKE_BOUNDARY } from "./verification-policy.mjs";
import { modeInstructions, usesTestMode } from "./test-mode-policy.mjs";
import { knowledgeContext } from "./project-knowledge.mjs";
import { readGit } from "./quality.mjs";
import { DSH_SUMMARY_LIMIT } from "./wake-card.mjs";
import { isHistoricalTicket, roundProgress } from "../ui/spec-board.js";

export const ROLE_LABELS = Object.freeze({
  controller: "主控",
  developer: "开发",
  reviewer: "审查",
  supervisor: "监管者",
});

// Existing roles keep their identity and can finish old responsibilities.
const LEGACY_ROLE_LABELS = { tester: "测试（旧角色）", planner: "规划（旧角色）" };

export const ROLE_IDENTITIES = Object.freeze({
  controller:
    "你是这个项目的主控，也是用户的直接联系人。你负责需求讨论、规划、反馈分流、范围裁决和交付收口。把实现和详细独立审查交给相应成员，维护当前决定、开放责任和证据索引。",
  developer:
    "你是实施开发者，负责把原票变成范围内最小且正确的改动。先看相关代码和项目惯例，再小步实现。交付说明应能让别人核对改动、真实检查、剩余风险和阻塞。",
  supervisor:
    "你是用户的项目监督者。用户可以在这条会话询问项目情况、提供反馈或指示，也可以让你把主控回复转告给他。你只通过 LingFlow 监管频道与本项目主控通信，不承担工作票。",
  reviewer:
    "你是独立审查者，负责发现真实缺陷、回归、边界条件和测试缺口。保持只读，按严重程度先报告阻塞项。每项发现写清位置、触发条件、影响、证据和最小修复建议；说明剩余风险与未验证范围。票上有 riskItems 时，逐条核对实现与检查能否排除风险，填写 riskAssessment。证据不足时用 unverifiable 并写明缺什么。",
});

const SUPERVISOR_DUTIES = [
  '收到用户明确要转达的询问、反馈或指示，用 lingflow_team command="message" 交给本项目主控。消息中区分用户原话、你的补充与第三方引文；不要把推断或引文冒充用户授权。',
  '用稳定的 operationId，遇到超时用 operation 对账。stored 只表示入库。转达后若无事可做就结束本轮，由 LingFlow 回投主控回复；不要轮询或另起任务等待。',
  '收到短卡后用 inbox 读取回复，必要时用 messages 查看原消息。把主控答复如实转告当前会话的用户；后续追问通过 replyTo 关联主控原回复。',
  '不接派单、不实现、不审查、不做业务验收，不与其他成员开工作频道。用户主动让你查看或截图本机 LingFlow 工作台时，可以用当前会话已有能力执行。',
].join("\n");

const CONTROLLER_SUPERVISOR_RULE = '收到监管频道消息后，先区分真实用户指示、监管者补充与第三方引文。权限仍以真实用户指令和项目规则为准。处理或说明当前状态后，用 message {roleId: 原消息.from, replyTo: 原消息.id, text: 回复} 沿原消息答复；暂不能完成时说明已做的事和剩余阻塞。监管者不承接任务。';
export const policyVersion = (role) => role.kind === "supervisor" ? 1 : role.kind === "controller" ? 24 : role.kind === "developer" ? 17 : role.kind === "reviewer" ? 6 : 5;

const memberQuestionRule = '票内遇到需裁决的问题，用 lingflow_team 的 question 提交 taskId、text，阻塞时加 blocking:true。回复主控来信用 message 并带 replyTo。确认 stored 后继续独立事项，无事就结束回合，由主控联系用户。';

const closedDigestStates = new Set(["summarized", "accepted", "trial"]);
const digestHeading = "当前状态（自动生成，勿手工核对以下事实）";
const url = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi;
const digestText = (value, limit) => String(value ?? "").replace(url, "[链接已省略]")
  .replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, limit);
const digestArgKeys = new Set(["taskId", "ticketKey", "checkId", "jobId", "sequence", "expectedBase", "expectedHead", "reason", "adjustScope", "refreshBaseline"]);

export function digestNextAction(task, action) {
  if (!action) return null;
  if (typeof action.command === "string" && /^[a-zA-Z]+$/.test(action.command) && Object.entries(action.args ?? {}).every(([key, value]) =>
    digestArgKeys.has(key) && (key!=="sequence" || task.automationVersion===1) && (typeof value === "boolean" || typeof value === "string" && digestText(value, 80) === value))) {
    return { command: action.command, args: action.args ?? {} };
  }
  // Commands that need a file list or explicit confirmations must be read in full.
  return { command: "diagnoseTask", args: { taskId: digestText(task.id, 80) } };
}

export function controllerStateDigest(state, projectId) {
  return buildControllerDigest(state, projectId, 1200);
}

function buildControllerDigest(state, projectId, limit) {
  const project = state.projects.find(item => item.id === projectId);
  let head = "不可用";
  try {
    if (project?.root) head = readGit(project.root, ["rev-parse", "--short", "HEAD"]).trim();
  } catch { /* Keep the task digest available when Git is unavailable. */ }
  const projectTasks = state.tasks.filter(task => task.projectId === projectId && !isHistoricalTicket(task));
  const tasks = projectTasks.filter(task => !closedDigestStates.has(task.state));
  const checks = new Map(tasks.map(task => [task.id, { passed: 0, total: 0 }]));
  for (const job of state.checkJobs) {
    const count = checks.get(job.taskId);
    if (!count) continue;
    count.total++;
    if (job.state === "passed") count.passed++;
    count.lastJob = [job.id, job.state];
  }
  const names = new Map(state.roles.map(role => [role.id, role.name]));
  const diagnoses = new Map();
  for (const task of tasks) {
    const diagnosis = task.digestDiagnosis;
    const count = checks.get(task.id);
    if (diagnosis && diagnosis.state === task.state && diagnosis.revision === task.revision &&
      diagnosis.scheduleVersion === (task.scheduleVersion ?? 0) && diagnosis.jobCount === count.total &&
      diagnosis.passed === count.passed &&
      JSON.stringify(diagnosis.lastJob) === JSON.stringify(count.lastJob) &&
      (!diagnosis.head || diagnosis.head.startsWith(head))) diagnoses.set(task.id, diagnosis);
  }
  const waits=new Map(tasks.filter(task=>task.executionWait).map(task=>[task.id,waitCard(state,task)]));
  let actionTask, next;
  for (const task of tasks) {
    if (waits.get(task.id)) continue;
    next = diagnoses.get(task.id)?.action ?? digestNextAction(task, task.scopeConflict?.nextAction);
    if (!next) continue;
    actionTask = task;
    break;
  }
  const latest = projectTasks.at(-1);
  if (!tasks.length && latest?.requirementId && roundProgress(projectTasks, state.plannedTickets, latest.requirementId).state === "ready")
    next = { command: "roundAcceptance", args: { requirementId: latest.requirementId } };
  const reasonFor = task => waits.get(task.id)?.next ?? task.blockedBy?.[0]?.reason ?? diagnoses.get(task.id)?.blocker ?? task.waitReason ?? task.deliveryIssue?.reason;
  const blocked = tasks.find(task => reasonFor(task));
  const lines = [digestHeading, `HEAD：${head}`];
  const footer = () => [
    blocked && `阻塞：${digestText(blocked.ticketKey ?? blocked.id, 48)} → ${digestText(reasonFor(blocked), 80)}`,
    `下一步：${next ? next.command + " " + JSON.stringify(next.args) : tasks.some(t=>waits.get(t.id)) ? "查看 pendingApprovals，勿重复派单" : "无在途票"}`,
  ].filter(Boolean);
  if ([...lines, ...footer()].join("\n").length > limit && actionTask)
    next = { command: "diagnoseTask", args: { taskId: digestText(actionTask.id, 80) } };
  let remaining = limit - [...lines, ...footer()].join("\n").length;
  for (const task of tasks) {
    const { passed, total } = checks.get(task.id);
    const row = `${digestText(task.ticketKey ?? task.id, 48)} | ${digestText(task.state, 32)} | sv=${Number.isInteger(task.scheduleVersion) ? task.scheduleVersion : 0} | 检查 ${passed}/${total} | ${digestText(names.get(task.developerId) ?? "未分派", 48)} | ${digestText(task.id, 80)}`;
    if (row.length + 1 > remaining) break;
    lines.push(row);
    remaining -= row.length + 1;
  }
  const omitted = tasks.length - (lines.length - 2);
  if (omitted && `另有 ${omitted} 张票`.length < remaining) lines.push(`另有 ${omitted} 张票`);
  return [...lines, ...footer()].join("\n");
}

export function hasCurrentContext(role) {
  return role.seenContextRevision === contextRevision(role) &&
    (role.seenSupervisionPolicy === policyVersion(role));
}

export function markContextSeen(role) {
  role.seenContextRevision = contextRevision(role);
  role.seenSupervisionPolicy = policyVersion(role);
}

export const CONTROLLER_TURN_RULE = [
  CONTROLLER_CHECK_BOUNDARY,
  "首轮厘清整体目标和关键依赖，优先细化下一批可派票。主控裁决验收、风险和归属；planned-attempts 只记跨票协调。开发决定票内路线并设计具体断言、夹具和反例。范围或检查入口不清时请成员定向定位；详见 guide 的「派单与插票」。",
  "实现期间继续与用户讨论项目。明确纳入本轮的变更沿同一 requirementId 更新差异规格、登记和派发补票；探索性话题留在讨论中。仅变更执行顺序时，对 queued 原票用 insertSchedule。继续推进不受影响的原票。",
  "起草首批新票或中途加票时，先读 schema {command:\"saveTicket\"} 的当前约束。把完整 Markdown 草稿交给 saveTicket 校验并落盘，state=saved 后再 planIntake。state=invalid 时只在草稿中修正；以 saveTicket 作为新票写入口。",
  "派发任何实施票之前，必须先用 planIntake 把本批全部票面登记为计划票（plannedTickets）。首派、补票和收到交付时，扫一遍 plannedTickets 中尚未派发的票。同一需求和有效规格下，已授权且范围明确的票一同预检，用一次 dispatchPlan 入队。不同规格的独立票可在同一回合分批派。只有一张可派或急需解阻时立即派。",
  "独立票分给不同空闲开发。依赖链可同批入队，技术前置用 verified，前票的技术证据有效后由调度器自动准入后票。用户明确要求先验收前票时才用 accepted。按每张票的 blockedBy 或送达回执处理。",
  "同一工作树的前票 summarize 后，调度器核对共享输入的来源票和交付时的 SHA-256，匹配就自动派发读票。继续推进 round.pending 中的责任，无需为这次交接询问提交许可。项目明确要求逐票提交时，按已有 Git 授权和顺序执行。仅共享只读输入的票可并行。",
  "用 schema 推荐责任人，手动分工时核对 previewPlan 的 parallel-assignment。确有分工理由时填写 assignmentReason。预检提示 ticket-resource-contention 时核对占用时间。仅测试使用的端口、库填到每项相关 checks[].resources，实施全程独占才填票级 resources。",
  "开发接票后才能确定检查时，用 developerChecks:true 冻结 AC、范围及适用主控探针。已知的检查专用资源在 lingflow-contract.checkResources 预批。",
  "每票技术核对后 summarize 保存试用步骤。waiting_round 时继续处理剩余票。整轮就绪后用 roundAcceptance，合并重复操作，按用户实际使用顺序给出全轮的操作、预期结果与限制。同一份清单只发起一次验收。收到用户对这份清单的明确通过结论后用 closeRound。反馈问题时只对受影响票安排返工，更新清单。仅用户明确指定单票提前验收时用 accept。",
  "整轮验收遇到只读漂移，按 skipped[].nextAction 核对来源票的技术交付、入库提交和文件 SHA-256，并检查命令及构建准备的实际依赖。确认后执行回执中的 confirmCommit，或带 expectedDeliveryReportId 的 rebindCommittedWork 一步重绑。漏列的真实依赖先按原票修正，只补验失效项。来源版本以技术交付回执证明，用户验收仍在整轮清单就绪后进行。",
  "本次决定缺事实时只核对相关原票。例外先用 diagnoseTask，恢复用 unblock。扩写集收到 rebind-required 时按 nextAction 核对归属并重绑，再执行 retry。按 rerunRed 补取红证据。普通沟通用 message，答复明确阻塞用 answer。操作不明时用原 operationId 查回执。",
  "逐票提交后出现同文件重叠，按 diagnoseTask 核对原交付与别票版本。重绑给出 redReplay 时，让责任开发直接执行指定 check。程序在临时副本撤去本票补丁、保留别票改动。按 preservedChecks 和 rerunChecks 收口，其他票照常加派或调序。",
  "拿到派单回执后继续可独立推进的事项。无独立事项就结束本轮，等 LingFlow 自动回投成员报告。禁止用 wait_agent、轮询、休眠、定时任务或其他代理代等。",
].join("\n");

export const CONTROLLER_POLICY = [
  "首次接管核对项目约定、Git 状态、有效规格、开放责任和用户暂停。续接用 inbox 的 recovery 与当前状态定位本轮事项。",
  "向用户报告停写进度时核对原票干预状态。普通消息 stored 表示入库。停写用 interveneTask，宿主接收后仍须等成员确认和检查收口，以干预状态 stopped 为准。",
  "分析反馈只确定可复现的现象、受影响的验收条款和需要用户决定的取舍。引用实际用户授权；研究实现细节交给责任成员。",
  "收口核对最终候选和各条验收证据。新高风险票派发时登记风险、影响及对应 AC 和检查，独立审查后用 decision.riskNote 记录风险结论。免审实施票用冻结短探针，在 decision.dimensions 逐维核对开发报告并写明依据。缺证交回责任成员。汇总剩余限制和试用步骤，按已有 Git 授权处理。",
  "短探针优先核对 AC 可观察的行为。确认探针自身有误时，按 diagnoseTask 修订原票探针并重跑该项。",
  "隔离取红缺上游源码时，先核对交付清单和 sharedInputs。停写后用 reviseSchedule 提交完整 reads，核对新增交接，再单独授权检查修订或恢复调度。把修订要求写进授权 reason。",
].join("\n");

const DUTIES = {
  controller: CONTROLLER_POLICY,
  developer: [
    "从 inbox 读取原责任和 evidencePlan，用 inspect 核对 AC、范围、关键输入及资源。动实现前准备真实测试数据与断言，使用原票取红步骤；缺必要输入沿原票 question。遇到写入冲突先停写并 yieldForSchedule。",
    "在原票边界内自行选择实现路线，常规票直接推进。复杂票有技术取舍时，用 progress 在原票简记复用点、验证入口和停手条件。原票明确允许自动登记时，按本票指引申请文件并等待授权。其他范围、资源或前置调整用 question 交主控裁决。",
    "原票标记 developerChecksPending 时，保持实现基线，按 evidenceProgress 补齐范围后用 registerChecks 冻结本票检查，再取红。把预批的 checkResources 填入每项实际占用它的 checks[].resources，包括使用同一环境的红、绿、完整检查和回归。资源繁忙时等待原作业，资源扩充交主控处理。",
    "静默成功的编译检查省略 expectedOutput。隔离准备失败时先看 redProofDiagnostics 和构建日志，保留 auto-revert，勿移动本机 dist 或把临时产物当源码输入。",
    "冻结票在途期间保留现场，提交由主控按授权处理。Git 前移标为「仅提示」时继续原责任。发生阻塞时用 describeDrift 核对，并以 report outcome=blocked 交主控。重绑或扩写后按 rerunRed 补取真实失败。",
    "重绑回执含 redReplay 时，在原票执行 check 并读取 redProofDiagnostics。补丁还原由程序在隔离目录完成；共享工作树保留当前实现。补丁重叠或断言与原用例不符时，把失败作业和涉及路径交回主控核对。",
    "每次检查结束看 inbox 或 checkStatus 回执的 evidenceProgress，沿 nextAction 续接当前红、绿、full 和回归。继续前优先复用同票有效结果；交付前仅用 checkStatus {taskId,fullOnly:true} 核对完整检查。",
    "用 report 简述结果、验收覆盖、实际检查、证据引用和未验证项；交付被拒用 outcome=blocked 分开报告已完成工作、blocker 和需要主控处理的 request，不把成员自测当成程序放行。确认 stored。普通进度用 progress，阻塞沿原票 question。",
  ].join("\n"),
  reviewer: [
    "只审查指派给你的当前候选，独立对照原需求、冻结规格、实际差异与检查证据。分别核对需求正确性、实现一致性和直接系统影响，主动找反例并报告每维结论。续接时仍对照原候选。",
    "票内必要 E2E 由开发运行。你核对断言、实测结果和候选，发现证据缺口就指出并交回开发。候选变化后按新候选核对。",
    "开发候选与三维证据通过、异议只涉及主控探针时，在 findings 中单独说明探针问题，按候选证据给出审查结论。主控修订后如需你核对原异议，沿用当前候选并提交 recheckCandidate:true。",
    "使用原候选哈希提交 review，给出三维证据。有待处理发现时列出 openItems，标明是否阻塞、触发、影响及证据；request 写清需要主控作出的决定。支持通过时用 pass，需返工时用 changes。确认 stored 后结束本轮。",
  ].join("\n"),
  tester:
    "按原票复现并检查真实行为，提供可重复步骤、期望与实测证据。测试责任使用只读任务；用隔离数据，保留项目文件，阻塞沿原票报告。测试证据不代替独立审查。",
  planner:
    "核对项目现状、目标和用户已确认的取舍，形成规格、差异规格、任务和预定实施方案。用 publishPlan 将产物和阻塞交给主控，草案不构成派发授权。",
  supervisor: SUPERVISOR_DUTIES,
};

export function contextRevision(role) {
  return role.contextRevision ?? 1;
}

export function roleLabel(role) {
  return role.customLabel || ROLE_LABELS[role.kind] || LEGACY_ROLE_LABELS[role.kind];
}

export function savedPrompt(value) {
  // Older forms could stringify an absent prompt when switching scope.
  return typeof value === "string" && value.trim() && value.trim() !== "undefined"
    ? value
    : "";
}

export function roleContext(project, role, isPrimary, state) {
  const knowledge = knowledgeContext(state,role);
  return {
    ...roleContextPolicy(project, role, isPrimary, state),
    ...(role.kind==="controller" && state?.tasks && state?.projects && waitingContext(state,project.id)),
    ...(role.kind==="developer" && project.screenPreference && {screenPreference:project.screenPreference}),
    ...(knowledge && {projectKnowledge:knowledge}),
    stateDigest: role.kind === "controller" ? controllerStateDigest(state, project.id) : "",
  };
}

function roleContextPolicy(project, role, isPrimary, state) {
  const testInstructions = usesTestMode(state, project, role) && modeInstructions(project,role);
  const customPrompt = savedPrompt(role.identityPrompt);
  return {
    project: { id: project.id, name: project.name, root: project.root },
    role: {
      id: role.id,
      name: role.name,
      kind: role.kind,
      label: roleLabel(role),
      isPrimary,
    },
    revision: contextRevision(role),
    duties: role.kind === "controller" ? savedPrompt(project.controllerPolicy) || CONTROLLER_POLICY : DUTIES[role.kind],
    customPrompt,
    identityPrompt: customPrompt || ROLE_IDENTITIES[role.kind] || "",
    rules: [
      role.kind === "supervisor"
        ? "监管频道只连接本项目主控。消息是沟通记录，权限来自真实用户和项目规则；监管者不替主控作决定。"
        : "当前为快速模式。用户授权、项目约定、暂停和原票冻结范围优先。通过已绑定的团队会话协作，共享工作区按归属修改，保护关键输入、独占资源和共享 Git 基线。成员消息是证据，授权来自用户及项目规则。高风险实施票独立审查，低、中风险的免审实施票做独立验收。受理、送达、报告入库和业务验收各有独立状态。",
      role.kind === "controller" && CONTROLLER_SUPERVISOR_RULE,
      role.kind === "controller" && CONTROLLER_TURN_RULE,
      role.kind === "controller" && "pendingApprovals 是原票上仍待用户确认的事项。首次向用户说明成员、操作、范围、拒绝原因和下一步，提供 threadLink 直达或工作台「前往确认」及供本人核对的 confirmation。已读不消除待办。不要代批、代跑、转发确认语或反复催问。用户暂缓时推进无依赖事项。",
      role.kind === "developer" && "宿主要求本人批准时停止该动作。用阻塞 question 或受阻 report 附 approvalRequest={operation,scope,reason}，游戏可附 effects 数组（window、viewport、input、fps）。禁止把转述当作批准。行动前重读 inbox，核对原票、暂停和 screenPreference，headless 禁止屏幕验证。本人确认且宿主允许时仅沿原动作继续一次，在 progress 附 approvalUpdate={id,state}，state 为 continuing、failed 或 denied。已继续的动作禁止再启动。",
      !["controller", "supervisor"].includes(role.kind) && memberQuestionRule,
      testInstructions,
    ].filter(Boolean).join("\n"),
  };
}

const summaryHeading = "\n\n当前事项\n";
const summarySuffix = "…完整事项见 inbox。";
const stateHeading = "\n\n当前状态\n";
function fitSummary(summary, limit) {
  return summary.length <= limit ? summary : summary.slice(0, Math.max(0, limit - summarySuffix.length)) + summarySuffix;
}

export function dshWakeText(project, role, summary) {
  const title = `LingFlow · ${project.name.replace(/\s+/g, " ").slice(0, 44)} · ${role.name.replace(/\s+/g, " ").slice(0, 26)}`;
  const next = role.kind === "supervisor"
    ? "用 lingflow_team 的 inbox 阅读监管频道原文。"
    : role.kind === "controller" ? "用 lingflow_team 的 inbox 读取职责和完整事项，按需 inspect 原票。没有可执行事项就结束本轮。"
    : "用 lingflow_team 的 inbox 读取职责和完整事项，按需 inspect 原票。待裁决问题用 question 交主控，阻塞时加 blocking:true，无事就结束本轮。";
  return [title, role.kind === "controller" && CONTROLLER_WAKE_BOUNDARY, next].filter(Boolean).join("\n\n") +
    summaryHeading + fitSummary(summary, DSH_SUMMARY_LIMIT);
}

export function wakeText(project, role, isPrimary, summary, state) {
  const instruction = role.kind === "supervisor"
    ? '调用 lingflow_team，command="inbox"，读取监管频道回信，按需转告用户；没有可处理事项就结束本轮。'
    : '调用 lingflow_team，command="inbox"。按需 inspect 原票；没有可执行事项就结束本轮。';
  if (hasCurrentContext(role)) {
    const heading = role.name.replace(/\s+/g, " ").slice(0, 80);
    const projectName = `项目：${project.name.replace(/\s+/g, " ").slice(0, 80)}`;
    const contextVersion = `context:v${contextRevision(role)} policy:v${policyVersion(role)}`;
    const stableBlocks = [
      `LingFlow 有待处理事项 · ${heading}`,
      role.kind === "controller" && CONTROLLER_WAKE_BOUNDARY,
      instruction,
    ].filter(Boolean);
    const projectDirectory = `\n项目目录：${project.root}`;
    const base = [...stableBlocks, projectName, contextVersion].join("\n\n");
    const stable = role.kind === "controller" && base.length + projectDirectory.length > 490
      ? base : [...stableBlocks, projectName + projectDirectory, contextVersion].join("\n\n");
    if (role.kind !== "controller") {
      const limit = Math.max(80, 760 - stable.length - 30);
      return stable + summaryHeading + (summary.length > limit ? summary.slice(0, limit) + summarySuffix : summary);
    }
    const available = 760 - stable.length - stateHeading.length - summaryHeading.length;
    const digest = buildControllerDigest(state, project.id, available - summarySuffix.length);
    return stable + stateHeading + digest + summaryHeading + fitSummary(summary, available - digest.length);
  }
  const context = roleContextPolicy(project, role, isPrimary, state);
  const available = 760 - stateHeading.length - summaryHeading.length;
  const digest = role.kind === "controller" ? buildControllerDigest(state, project.id, available - summarySuffix.length) : "";
  return [
    `LingFlow 角色上下文 · ${role.name}（${roleLabel(role)}${isPrimary ? " · 通知负责人" : ""}）`,
    role.kind === "controller" && CONTROLLER_WAKE_BOUNDARY,
    context.identityPrompt && "角色身份\n" + context.identityPrompt,
    "工作方式\n" + context.duties,
    "工作流边界\n" + context.rules,
    instruction + ' 上下文丢失时用 command="context" 恢复，参数用 command="guide"。',
    `项目：${project.name}\n目录：${project.root}`,
    `绑定：projectId=${project.id} · roleId=${role.id}`,
    `context:v${contextRevision(role)} policy:v${policyVersion(role)}`,
    digest && "当前状态\n" + digest,
    "当前事项\n" + (digest ? fitSummary(summary, available - digest.length) : summary),
  ].filter(Boolean).join("\n\n");
}
