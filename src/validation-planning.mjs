import { enhanced as adaptiveValidation } from "./round-automation.mjs";
export { adaptiveValidation };

// Historical times are advisory only. A similar command is never evidence.
const rules = [
  ["layout", /响应式|自适应|横向|溢出|列宽|视口|断点|表格|布局|viewport|responsive|overflow|layout/i,
    "按实际容器计算固定列总宽与最小可读宽度。覆盖布局和导航断点前后 1px、临界区、滚动条及长文本，实测列宽、文档溢出和按钮可达性。"],
  ["permissions", /权限|角色|借用|授权|只读|管理员|受限操作|permission|role-based/i,
    "分别核对有权、无权和只读身份的可见性、实际操作与服务端拒绝，兼顾不同生命周期状态。"],
  ["data", /迁移|批量|导入|导出|统计|汇总|分页|筛选|migration|aggregate|pagination/i,
    "核对空值、临界值、重复和跨页数据。检查失败重试、持久化与刷新结果，必要时验证既有数据兼容。"],
  ["interface", /接口|联调|请求响应|API\b|contract/i,
    "核对生产端与消费端的字段、可空性、错误分支及重新读取，保留真实联调。"],
];
const fullFile = /整文件|全文件|全部用例|全量回归|完整回归|whole.file/i;

const gameRules = [
  ["game-state", /状态|模式|切换|回合|即时|打断|重开|暂停|state|turn.based/i,
    "验证状态切换与打断，覆盖非法转换、重复进入、暂停恢复、重开后旧事件清理。"],
  ["game-input", /按键|键鼠|手柄|输入|按住|焦点|轮盘|手绘|画阵|input|hotkey/i,
    "覆盖按住与松开、同帧多键、取消、失焦、恢复和轮盘关闭。仅在许可环境模拟输入。"],
  ["game-combat", /战斗|横扫|反击|命中|伤害|击杀|combat|damage/i,
    "覆盖同时命中、反击致死、同格多角色、顺序互换和重复伤害。"],
  ["game-time", /时间|时钟|计时|即时|回合|冷却|暂停|慢动作|同帧|超时|timer|cooldown/i,
    "区分真实时间和战场时间，验证暂停、慢动作、切换模式前后与超时临界帧。"],
  ["game-target", /技能|施法|法术|目标|预览|锁定|护盾|治疗|skill|spell|target/i,
    "对照预览与实际范围、伤害、治疗及护盾。覆盖无锁、编号 0、目标失效和迟到的预览。"],
  ["game-reaction", /追击|反应|排队|抢占|连击|QTE|reaction/i,
    "验证两组以上事件排队时，隐藏组的计时与抢占规则。检查首组超时或取消、切换模式后第二组是否可响应。"],
  ["game-save", /存档|存读档|读档|保存|续玩|随机|跨房|savegame|save.load/i,
    "核对存读档前后资源、随机状态与跨房进度，覆盖重复加载、写入中断和旧版本恢复。"],
];
const gameSignal = /游戏|玩法|关卡|试玩包|游戏引擎|\bgodot\b|\bgdscript\b|\bunity\b|unreal engine|\.(?:gd|tscn|uproject)\b/i;
const access = /账号|账户|鉴权|授权登录|只读身份|访问控制|管理员|服务端拒绝|越权|角色权限|RBAC|access.control|permission/i;
const gameData = /分页|数据迁移|数据导入|数据导出|批量数据|汇总报表|统计报表|pagination/i;

export function boundaryChecklist(text, task, context = "") {
  const adaptive = adaptiveValidation(task);
  const game = adaptive && gameSignal.test([text,context,...(task.writes ?? []),...(task.reads ?? [])].join(" "));
  const subject = adaptive ? text.replace(/(?:没有|不涉及|无需|不包含)(?:账号权限|账号|权限|在线服务|在线|旧?存档(?:迁移)?)(?:、(?:账号权限|权限|在线服务|旧?存档(?:迁移)?))*/g,"") : text;
  const rows = [];
  const applicable = game ? [...gameRules, ...rules] : rules;
  for (const [id,pattern,check] of applicable) {
    if (game && id==="permissions" && !access.test(subject)) continue;
    if (game && id==="data" && !gameData.test(subject)) continue;
    if (game && id==="layout") {
      if (pattern.test(subject) || /窗口宽度|分辨率|名牌|视角|遮挡|缩放/.test(subject))
        rows.push({id:"game-layout",check:"在允许的显示环境核对不同视口、缩放与投影边缘的标签遮挡、按钮可达性和界面裁切。未实测的显示场景须明确说明。"});
      continue;
    }
    if (pattern.test(subject)) rows.push({id,check});
  }
  if (game && fullFile.test(subject)) rows.push({id:"regression",check:
    "保留主场景真实联验及既有回归，核对输入驱动确实覆盖切换与异常分支。区分无窗口验证、导出包启动和整局实测。"});
  else if (fullFile.test(subject)) rows.push({id:"regression",check:
    "说明整文件回归覆盖的共享样式、组件、测试辅助函数或未知影响。已有门槛保留。确认旧用例入口仍可达，避免空跑。"});
  return { ...(game && {projectType:"game"}), ...(rows.length && {boundaryChecklist:rows}) };
}

const median = data => {
  if (!data.length) return null;
  const sorted = [...data].sort((a,b)=>a-b);
  return Math.round((sorted[(sorted.length-1)>>1] + sorted[sorted.length>>1])/2);
};
const preKey = check => JSON.stringify((check.preSteps ?? []).map(s=>[s.argv,s.outputs,s.timeoutMs ?? check.timeoutMs]));
const runKey = check => {
  const argv = check.argv;
  // Pool named browser cases from the same spec and stage for an estimate;
  // never mix them with a whole-file run.
  const named = argv?.[1]?.includes?.("playwright") && argv.indexOf("--grep") > 0;
  return JSON.stringify([check.stage,named ? argv.slice(0,argv.indexOf("--grep")+1) : argv]);
};

// Keep stage, executable, flags, script name and parent tree fixed. Different
// modules are a low-confidence reference and never evidence or a timeout policy.
function relatedKey(check) {
  const { stage, argv } = check;
  if (!Array.isArray(argv) || typeof argv[1]!=="string") return;
  const entry = argv[1].replaceAll("\\","/");
  if (entry.includes("playwright")) {
    const grep=argv.indexOf("--grep");
    if (grep>1 && grep+1<argv.length) return JSON.stringify([stage,...argv.slice(0,grep+1),null,...argv.slice(grep+2)]);
    return;
  }
  const match = /^(.*(?:^|\/)(?:tests?|checks?|e2e))\/[^/]+\/((?:verify|check|test|run)\.(?:[cm]?[jt]s|py|gd))$/i.exec(entry);
  if (!match) return;
  return JSON.stringify([stage,argv[0],match[1],match[2],...argv.slice(2)]);
}

export function estimateChecks(state, projectId, checks, task = {}) {
  const runs = checks.filter(c => ["red","green","full","regression"].includes(c.stage));
  if (!runs.length) return {pending:true, message:"待开发登记具体检查。可在冻结前用 schema 查询 registerChecks 并带上 taskId 和拟登记 checks 预估。"};
  const adaptive = adaptiveValidation(task);
  const key = adaptive ? check=>JSON.stringify([check.stage,check.argv]) : runKey;
  const samples = new Map(runs.map(c=>[key(c),[]]));
  const similar = new Map();
  if (adaptive) for (const check of runs) {
    const group = relatedKey(check);
    if (group) similar.set(group,new Map());
  }
  const builds = new Map(runs.filter(c=>c.preSteps?.length).map(c=>[preKey(c),[]]));
  let read = 0;
  for (let i=state.checkJobs.length-1;i>=0 && read<100;i--) {
    const j=state.checkJobs[i];
    if (j.projectId!==projectId || j.state!=="passed" || !j.check || j.invalidated || j.environmentFailure) continue;
    const command=key(j.check);
    const measures=samples.get(command), prep=builds.get(preKey(j.check));
    const references=similar.size ? similar.get(relatedKey(j.check)) : undefined;
    const reference=references && references.size<5 && !references.has(command);
    if ((!measures || measures.length>=5) && (!prep || prep.length>=5) && !reference) continue;
    read++;
    const r=j.receipt;
    if (!r || r.environmentFailure || r.timedOut) continue;
    const ms=r.elapsedMs ?? j.elapsedMs ?? r.finishedAt-r.startedAt;
    const before=r.preparation?.elapsedMs ?? 0;
    if (Number.isFinite(ms) && Number.isFinite(before) && before>=0 && ms>=before) {
      if (measures && measures.length<5) measures.push(ms-before);
      if (reference) references.set(command,ms-before);
    }
    if (prep && prep.length<5 && !r.preparation?.cached && before>0) prep.push(before);
  }
  const seen=new Set(), duplicates=[], unknown=[], repeatedRuns=[];
  const green=new Map();
  let cold=0, warm=0, preparations=0, referenceMs=0, missing=false;
  const estimated=[];
  const detail=runs.map(c=>{
    const basis=task.redBaseline;
    const isolated=c.stage==="red" && (c.redMode==="auto-revert" || basis?.isolated || basis?.replay ||
      basis?.deliveries?.length || basis?.isolatedChecks?.includes(c.id) || task.state==="rework" ||
      (task.writes?.length && task.writes.every(file=>task.verification?.testWrites?.includes(file))));
    const group=(isolated ? "snapshot:"+c.id+":" : c.stage==="red" ? "baseline:" : "candidate:")+preKey(c);
    const requires=Boolean(c.preSteps?.length);
    const repeated=requires && seen.has(group);
    if (requires) { preparations++;seen.add(group); }
    if (repeated) duplicates.push(c.id);
    const timings=samples.get(key(c)), bodyMs=median(timings);
    const buildMs=requires ? median(builds.get(preKey(c))) : 0;
    if (bodyMs===null || buildMs===null) unknown.push(c.id);
    cold+=(bodyMs ?? 0)+(buildMs ?? 0);
    warm+=(bodyMs ?? 0)+(repeated ? 0 : buildMs ?? 0);
    const argv=JSON.stringify(c.argv);
    if (c.stage==="green") green.set(argv,c.id);
    const row={checkId:c.id,bodyMs,buildMs,samples:timings.length};
    if (!adaptive) return row;
    const references = bodyMs===null ? similar.get(relatedKey(c)) : undefined;
    const referenceBodyMs=references?.size ? median([...references.values()]) : null;
    if (referenceBodyMs!==null) {
      estimated.push(c.id);
      referenceMs+=referenceBodyMs;
      Object.assign(row,{referenceBodyMs,referenceSamples:references.size});
    }
    if ((bodyMs===null && referenceBodyMs===null) || buildMs===null) missing=true;
    row.bodySource = bodyMs!==null ? "same-command" : referenceBodyMs!==null ? "similar-entry" : "unknown";
    return row;
  });
  for (const c of runs.filter(c=>c.stage==="full")) {
    const pair=green.get(JSON.stringify(c.argv));
    if (pair) repeatedRuns.push([pair,c.id]);
  }
  return { checks:runs.length, preparations, preparationGroups:seen.size, repeatedPreparations:duplicates,
    repeatedGreenFull:repeatedRuns, regressions:runs.filter(c=>c.stage==="regression").length,
    coldMs:unknown.length ? null : cold, withReuseMs:unknown.length ? null : warm,
    ...(adaptive && estimated.length && {estimated,referenceColdMs:missing ? null : cold+referenceMs,
      referenceWithReuseMs:missing ? null : warm+referenceMs}),
    knownMs:cold, unknown, detail, message: adaptive ?
      "同项目、同命令、同阶段近期耗时中位数。缺同命令样本保留 unknown，类似入口最多各取一次成功样本，reference 为低可信排程参考。总时长不含等待、隔离复制及返工，复用须核对输入与产物。禁止据此缩减门槛。" :
      "本项目近期同类成功检查耗时中位数，具名浏览器按文件和阶段估算。缺样本不报总时长。复用值假设同组输入及产物完全一致。隔离重取红单独构建，不含排队、指纹开销、隔离复制、调试或返工。不得删减门槛。" };
}

export function planningAdvice(state, task, verification=task.verification) {
  if (task.validationVersion!==1 || !task.testMode) return {};
  const text=[task.title,task.description,task.riskReason,...(verification?.acceptance??[]).map(a=>a.text)].join(" ");
  const cost=estimateChecks(state, task.projectId, verification?.checks??[],task);
  const alerts=[];
  if (cost.repeatedPreparations?.length) alerts.push("构建重复，保持输入稳定并核对缓存原因。取红与候选分开。");
  if (cost.repeatedGreenFull?.length) alerts.push("绿与完整检查存在同命令。保留两阶段证据，核对完整检查覆盖的边界。");
  if (cost.estimated?.length) alerts.push("部分命令仅有同项目类似入口参考耗时。按低可信预估排程，禁止据此删减验证或修改超时。");
  if (cost.regressions>1 || cost.knownMs>=600000 || cost.referenceColdMs>=600000) alerts.push("耗时较高。核对旧用例入口、共享影响和资源隔离，先运行快速检查。");
  const context=adaptiveValidation(task) ? state.requirements?.find(r=>r.id===task.requirementId && r.projectId===task.projectId)?.text : "";
  return { ...boundaryChecklist(text,task,context), validationCost:{...cost,alerts} };
}
