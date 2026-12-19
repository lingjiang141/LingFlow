import { findRecord, requireValue as need, requireText } from "./command-arguments.mjs";
import { normalizeScopePolicy } from "./scope-policy.mjs";

export const modeGuide = `
测试模式由工作台按项目开关，只改变下次 approve。旧需求含补票沿用原模式。先查 list.requirements 的 testMode，缺省为关闭。测试模式仍要遵守用户授权、原验收条款、独立验证和真实联合检查。
保留 spec 和垂直切片。范围明确的小修复可直接派固定票。难以枚举文件时，先用 knowledge 查已登记模块和有效经验，优先复用最小业务模块预授权，留给责任开发只读定位后登记文件。不要为了并发拆分原本能独立交付的切片。
主控可用 setScopeModule {requirementId,name,allow:["src/exam","tests/exam"],deny:["src/exam/auth.ts"],expectedVersion?} 保存本项目模块。更新同名模块带当前版本。票面 lingflow-contract 可加 scopePolicy:{module:"考试"} 或 {allow:[...],deny:[...]}，预授权不占用文件；通过 schema 获取 dispatchPlan 参数，核对解析的范围后派发。明确已知写入口、关键读集、AC、冻结探针和前置，背景阅读放 contextReads。developerChecks:true 时可留待成员确定具体测试。没选 scopePolicy 的票沿用固定范围。
开发先读本票 scopeGuide 和 evidenceProgress。尚未冻结检查且文件已齐时直接 registerChecks，不用空登记。scopePending 为真或需新增文件时先只读定位，再 registerScope {taskId,reason,writes:["src/exam/query.ts"],testWrites:["tests/exam/query.test.ts"],reads:[]}。测试自动加入 writes。收到 applied 后 registerChecks，才开始测试和实现。
需主控选方案时 question 可带 scopeRequest:{writes:["src/exam/query.ts"]}。主控看 scopeCheck，决定采纳时在同一 answer 带 approveScope:{writes:["src/exam/query.ts"]}，平台复核并登记，不必先 yieldForSchedule。两者都只填本阶段 registerScope 允许的路径字段。文字不授予权限，拒绝批准可直接答复。批准校验失败时问题仍待答复。
isolatedRed=true 时正常发 check，系统自动用核实过的交付副本隔离取红。禁止为此切换、备份还原现场或改用 HEAD。规划时按 interface-fields-unchecked 提示核对 fieldChecks，收口时看 pendingLessons，核实后逐条 reviewLesson。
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

export function modeInstructions(project, role) {
  if (role.kind === "supervisor") return "";
  if (role.kind === "reviewer") return "测试票用 knowledge 核对当前接口和经验，保持只读。核对各方版本、联合验证的实际断言和风险，按原流程 review。";
  if (role.kind === "controller") return [
    "测试模式仅适用于 testMode=true 的需求。补票跟随原需求。下一轮默认" + (project.testMode === true ? "开启。" : "关闭。"),
    "先查 knowledge。按垂直切片分票，保留 AC、关键读写入口和探针。小修复用固定票，文件不明确时用 setScopeModule、scopePolicy 和 developerChecks:true。按规划提醒用 publishContract 的 fieldChecks 核对提交和刷新字段，保留真实联验。看 scopeGuide 和 scopeCheck，确认方案后 answer 带 approveScope 指定文件即可复核登记，无需先停写。文字答复不授权。isolatedRed 由平台自动取红，保留现场和承接基线。暂停票挡住补票时用 suspendReads。verified-history 保留前置，waiting-successor 等后继汇总。收口看 pendingLessons，核实后逐条 reviewLesson。详见 guide。"
  ].join("");
  return "仅 testMode=true 的票适用。看本票 scopeGuide 和 evidenceProgress，用 knowledge 核对经验和接口，参与契约先 ackContract。需登记检查且文件已齐时直接 registerChecks。仅有 scopePolicy 的票按预授权只读定位并 registerScope，无需先问主控。冻结后可申请追加实现文件和已有回归 regressionWrites，已交付未提交的文件也可申请，获准后才写。需选方案时 question 带 scopeRequest，按答复后的实际范围继续。isolatedRed 直接 check，禁止为取红切换现场。预授权外、无归属或需改检查时交主控。经验用 remember。详见 guide。";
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
    ...(addedWrites?.length && {addedWrites})});
}
