import { findRecord, requireValue as need, requireText } from "./command-arguments.mjs";
import { normalizeScopePolicy } from "./scope-policy.mjs";

export const modeGuide = `
测试模式由工作台按项目开关，只改变下次 approve。旧需求含补票沿用原模式。先查 list.requirements 的 testMode，缺省为关闭。测试模式仍要遵守用户授权、原验收条款、独立验证和真实联合检查。
保留 spec 和垂直切片。范围明确的小修复可直接派固定票。难以枚举文件时，先用 knowledge 查已登记模块和有效经验，优先复用最小业务模块预授权，留给责任开发只读定位后登记文件。不要为了并发拆分原本能独立交付的切片。
主控可用 setScopeModule {requirementId,name,allow:["src/exam","tests/exam"],deny:["src/exam/auth.ts"],expectedVersion?} 保存本项目模块。更新同名模块带当前版本。票面 lingflow-contract 可加 scopePolicy:{module:"考试"} 或 {allow:[...],deny:[...]}，预授权不占用文件；通过 schema 获取 dispatchPlan 参数，核对解析的范围后派发。明确已知写入口、关键读集、AC、冻结探针和前置，背景阅读放 contextReads。developerChecks:true 时可留待成员确定具体测试。没选 scopePolicy 的票沿用固定范围。
开发先读本票 scopeGuide 和 evidenceProgress。尚未冻结检查且文件已齐时直接 registerChecks，不用空登记。scopePending 为真或需新增文件时先只读定位，再 registerScope {taskId,reason,writes:["src/exam/query.ts"],testWrites:["tests/exam/query.test.ts"],reads:[]}。测试自动加入 writes。收到 applied 后 registerChecks，才开始测试和实现。
需主控选方案时 question 可带 scopeRequest:{writes:["src/exam/query.ts"]}。主控看 scopeCheck，决定采纳时在同一 answer 带 approveScope:{writes:["src/exam/query.ts"]}，平台复核并登记，不必先 yieldForSchedule。两者都只填本阶段 registerScope 允许的路径字段。文字不授予权限，拒绝批准可直接答复。批准校验失败时问题仍待答复。
首次 registerChecks 看 scopeGuide.registration 的输入、资源与独立探针。登记失败按 diagnoseTask 核对。首次登记出现 registrationReview，开发停写并 yieldForSchedule，controllerNotified 后无需为同一问题再发 question。主控按最新诊断核对新增文件来源、原断言、实现和取红提交，复制 nextAction 的 recoverRegistration，补 reason，一次 reviseSchedule 恢复。摘要变化后重新核对。已技术收口的跨轮 trial 可按精确交付文件承接，用户验收状态不变。试用票遇到无关文件时先核对 confirmForeignDirty 的路径和摘要。\n取红作业返回 writeBlocked=true 须停写实现和测试，等有效回执与 evidenceProgress 再继续。交付前用 checkStatus {taskId,fullOnly:true} 按 byAcceptance 选择有效 checkIds，回归检查不能代替验收证据。知识条目只采用 current=true 且适用的记录。\n检查登记成功后，isolatedRed=true 时正常发 check，系统自动用核实过的交付副本或历史快照隔离取红。禁止为此切换、备份还原现场或改用 HEAD。规划时按 interface-fields-unchecked 提示核对 fieldChecks，收口时看 pendingLessons，核实后逐条 reviewLesson。
冻结检查后用 registerScope 的 writes 追加实现文件，regressionWrites 追加已有回归测试。仅预授权内、无并发占用、干净已跟踪或与已核实交付字节一致的文件可自动承接。等在途检查和作业收口，获准前不写。waiting 时收到通知再用新 operationId 重试。扩展后核对 invalidatedChecks 和 evidenceProgress，确认 full 命令确实运行新增用例。需改命令、断言口径、资源或归属不明时交主控。
verified-history 表示原交付及后继版本已有证据，保留真实前置，整轮仍按当前版本联验。waiting-successor 时等后继票汇总，不回退现场。\n`;

export function setScopeModule(state, role, args) {
  const requirement = findRecord(state.requirements, args.requirementId);
  need(role?.kind === "controller" && requirement.projectId === role.projectId && requirement.testMode === true,
    "仅本项目测试模式需求主控可登记模块");
  const project = findRecord(state.projects, role.projectId);
  const name = requireText(args.name, "模块名").trim();
  need(name.length <= 64 && !/[\r\n]/.test(name), "请用单行模块名（最多 64 字）");
  const policy = normalizeScopePolicy({allow:args.allow, deny:args.deny ?? []});
  const modules = project.scopeModules ??= [];
  const index = modules.findIndex(item => item.name === name);
  const version = modules[index]?.version ?? 0;
  need((args.expectedVersion ?? 0) === version, "模块已变化，核对 knowledge 中的模块版本后再更新");
  need(index >= 0 || modules.length < 100, "项目模块数已达 100");
  const record = { name, ...policy, version: version+1, at: Date.now(), by: role.id };
  modules[index < 0 ? modules.length : index] = record;
  return {state:"stored", module:record};
}

export function usesTestMode(state, project, role) {
  if (!role || !project || role.kind === "supervisor") return false;
  if (role.kind === "controller" && project.testMode === true) return true;
  return state?.tasks?.some(task => task.testMode && task.projectId === project.id &&
    (role.kind === "controller" || task.assignee === role.id) && !["accepted","abandoned","superseded"].includes(task.state));
}

// Emit only on the frozen requirement or its active tickets. No idle role refresh.
export function automationInstructions(role,task) {
  const advice = role.kind==="controller"
    ? "返工按退回候选另验。明确反例时用 rework.repro {redId,greenId,marker}。跨模块用 publishContract.behaviorCases。技术经验只作参考，未决事项须追踪。直接依赖返工时，先查 stopping，避免重复停写。"
    : role.kind==="reviewer"
      ? "核对退回候选与修复后同例结果。仅观察到断言失败不能声称已复现指定反例。复查契约实际结果、未测项和交付包。"
      : "先核对 intervention。停写时保留文件，核实进程停止后 ackTaskIntervention。重复归属阻塞按 mergedWith 和 nextAction 等待或续跑。返工补反例，首次取红仍保留。契约各方 full 从真实调用打印 LINGFLOW_CASE {contract,version,id,input,actual}。";
  return "automationVersion=1。"+advice+(task.headlessPolicy ? "强制无窗口无声，受限项目保留未测，禁止绕过。" : "");
}

export function modeInstructions(project, role) {
  if (role.kind === "supervisor") return "";
  if (role.kind === "reviewer") return "测试票用 knowledge 核对当前接口和经验，保持只读。核对各方版本、联合验证的实际断言和风险，按原流程 review。仅 validationVersion=1 的票对照 boundaryChecklist 实测遗漏边界。按 evidenceReferences.byRisk 选择有效引用，无对应证据时说明缺口并省略可选 checkIds。";
  if (role.kind === "controller") return [
    "测试模式仅适用于 testMode=true 的需求。补票跟随原需求。下一轮默认" + (project.testMode === true ? "开启。" : "关闭。"),
    "仅 validationVersion=1 的票核对 boundaryChecklist 和 validationCost，保留风险对应的真实回归与独立审查。验收后平台记录同范围事实，额外经验用 remember。",
    "先查 knowledge。按垂直切片分票，保留 AC、关键读写入口和探针。小修复用固定票，文件不明确时用 setScopeModule、scopePolicy 和 developerChecks:true。按规划提醒用 publishContract 的 fieldChecks 核对提交和刷新字段，保留真实联验。看 scopeGuide 和 scopeCheck，确认方案后 answer 带 approveScope 指定文件即可复核登记，无需先停写。文字答复不授权。仅复用 current=true 的适用经验。跨轮试用文件由平台核对承接，用户验收单独处理。登记失败先 diagnoseTask。停写后有 registrationReview 时核对文件归属、原断言和取红提交，按最新 nextAction 带 recoverRegistration 和核对依据一次恢复。confirmForeignDirty 不扩写。试用票的票外变化按 confirmForeignDirty 逐项核对，无需为此返工。isolatedRed 由平台自动取红，保留现场和承接基线。暂停票挡住补票时用 suspendReads。verified-history 保留前置，waiting-successor 等后继汇总。收口看 pendingLessons，核实后逐条 reviewLesson。详见 guide。"
  ].join("");
  return "仅 testMode=true 的票适用。看本票 scopeGuide 和 evidenceProgress，用 knowledge 核对经验和接口，参与契约先 ackContract。登记成功前保持只读，writes 外已有文件也先 registerScope。范围已齐直接 registerChecks，浏览器用例补齐 browserE2E。仅有 scopePolicy 的票按预授权只读定位并 registerScope，无需先问主控。冻结后可申请追加实现文件和已有回归 regressionWrites，已交付未提交的文件也可申请，获准后才写。需选方案时 question 带 scopeRequest，按答复后的实际范围继续。先核对 scopeGuide.registration，登记失败用 diagnoseTask。isolatedRed 只说明执行方式，禁止切换现场。writeBlocked 时停写实现和测试，登记期间按 nextAction 继续登记。检查执行期间等结果回投。交回调度收到 controllerNotified 后不重复提问。按 fullOnly 的 byAcceptance 引用有效检查。仅 validationVersion=1 的票按 nextAction 的 sequence:true 分组提交，红组通过后实施，候选就绪后启动绿组。等结果回投，禁止休眠轮询、重复执行冻结命令或切换实现补红。预授权外、无归属或需改检查时交主控。经验用 remember。详见 guide。";
}

const interventions = new Set(["answer","rework","reviseSchedule","insertSchedule","interveneTask","suspendReads",
  "resolveTaskIntervention","unblock","resumeTask","rebindCommittedWork","confirmForeignDirty","redeliver",
  "supersede","abandonTask","releaseSchedule","message"]);
export function recordControllerAction(state, role, command, args, result, previousWrites) {
  if (role && role.kind !== "controller" || !args.taskId || !interventions.has(command) ||
      ["unchanged","rebind-required","unavailable"].includes(result?.state)) return;
  const task = state.tasks.find(t => t.id === args.taskId);
  if (!task?.controllerActions || role && task.projectId !== role.projectId) return;
  const addedWrites = previousWrites && task.writes.filter(file => !previousWrites.includes(file));
  task.controllerActions.push({at:Date.now(), command, by:role?.id ?? "ui",
    ...(command==="rework" && {adjustScope:args.adjustScope===true}),
    ...(addedWrites?.length && {addedWrites})});
}
