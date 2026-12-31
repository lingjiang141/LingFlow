import { createHash } from "node:crypto";

// Persist only stable categories. Error messages, paths, free-form reasons and
// user-chosen operation IDs must never enter telemetry or the workbench.
function refusal(error) {
  const message = String(error?.message ?? "").split("：", 1)[0];
  if (/仅已准入|已请求停止|已释放/.test(message)) return "inactive";
  if (/预授权|受保护|忽略路径|链接|规划文件|路径不安全/.test(message)) return "policy";
  if (/已有改动|归属|共享输入|承接|交付|未跟踪/.test(message)) return "ownership";
  if (/基线|取红|分支|暂存|提交变化/.test(message)) return "baseline";
  if (/占用|在途|作业|相互等待|同批候选/.test(message) && !/重复申请/.test(message)) return "conflict";
  if (/冻结|回归测试|登记检查前请/.test(message)) return "frozen";
  if (/新增|重复申请|testWrites|文件|路径|登记依据|申请依据/.test(message)) return "arguments";
  return "other";
}

const changed = (before, after = []) => before.size !== after.length || after.some(file => !before.has(file));

function takeover(command, args, before, task, result) {
  if (command === "suspendReads") return result.state === "suspended" ? "suspension" : null;
  if (result.confirmed?.length) return "foreign";
  if (command !== "reviseSchedule" || result.automatic) return;
  if ((args.realignRedBaseline || args.redBaselineHead) && result.redBaselineRealigned) return "realign";
  if (!["stored", "applied"].includes(result.state)) return;
  if (changed(before.writes, task.writes)) return "writes";
  if (changed(before.ownedDirty, task.ownedDirty)) return "ownership";
  if (changed(before.reads, task.reads)) return "reads";
}

// A separate indexed stream keeps failed attempts out of task/receipt state.
// No replay of operations or archived job payloads on workbench refresh.
export class ScopeActivity {
  constructor(db, readOnly = false) {
    if (readOnly && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='scope_activity'").get()) return;
    if (!readOnly) {
      db.exec(`CREATE TABLE IF NOT EXISTS scope_activity (
        projectId TEXT NOT NULL, taskId TEXT NOT NULL, op TEXT NOT NULL UNIQUE,
        outcome TEXT NOT NULL, reason TEXT NOT NULL, retry INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS scope_activity_project ON scope_activity(projectId,taskId);`);
      this.write = db.prepare(`INSERT INTO scope_activity(projectId,taskId,op,outcome,reason,retry)
        VALUES (?,?,?,?,?,coalesce(? AND (SELECT outcome='failed' FROM scope_activity
          WHERE projectId=? AND taskId=? AND outcome NOT LIKE 'checks-%' ORDER BY rowid DESC LIMIT 1),0))
        ON CONFLICT(op) DO UPDATE SET outcome=CASE WHEN excluded.outcome='checks-stored'
          THEN 'checks-recovered' ELSE 'recovered' END, rowid=excluded.rowid
          WHERE (scope_activity.outcome='failed' AND excluded.outcome IN ('applied','waiting')) OR
            (scope_activity.outcome='checks-failed' AND excluded.outcome='checks-stored')`);
      this.remove = db.prepare("DELETE FROM scope_activity WHERE projectId=?");
    }
    this.query = db.prepare(`SELECT taskId,outcome,reason,count(*) AS total,sum(retry) AS retries
      FROM scope_activity WHERE projectId=? GROUP BY taskId,outcome,reason`);
  }
  summary(projectId) {
    return this.query?.all(projectId) ?? [];
  }
  observe(state, scope, id, { command, args }) {
    if (!args || !this.write) return;
    if (command === "deleteProject") return { success: result => {
      if (result.deleted) this.remove.run(args.projectId);
    } };
    if (command === "dispatchPlan") return { success: result => {
      const dispatched = new Set((result.tasks ?? []).map(t => t.taskId));
      for (const { projectId, id, readOnly } of state.tasks)
        if (dispatched.has(id) && !readOnly) this.write.run(projectId,id,"start:"+id,"start","",0,projectId,id);
    } };
    if (!["registerChecks", "registerScope", "reviseSchedule", "confirmForeignDirty", "suspendReads", "answer"].includes(command)) return;
    const task = state.tasks?.find(t => t.id === args.taskId);
    if (!task || task.readOnly) return;
    const member = command === "registerScope" || command === "registerChecks";
    const role = state.roles.find(r => r.id === scope && r.projectId === task.projectId);
    if (member ? !task.testMode || !task.scopePolicy || role?.kind !== "developer" || task.developerId !== scope :
      role?.kind !== "controller") return;
    const hash = createHash("sha256").update(JSON.stringify([scope,id,task.id])).digest("hex");
    const save = (outcome,reason = "") => this.write.run(task.projectId,task.id,hash,outcome,reason,
      Number(member),task.projectId,task.id);
    if (command === "registerChecks") return {
      success() { save("checks-stored"); },
      rejected(error) {
        try { save("checks-failed",refusal(error)); }
        catch { /* A metrics failure must never mask the original error. */ }
      },
    };
    if (member) return {
      success(result) {
        if (result.state === "applied" || result.state === "waiting") save(result.state);
        else save("failed", result.state === "rebind-required" ? "baseline" : "other");
      },
      rejected(error) {
        try { save("failed",refusal(error)); }
        catch { /* Never hide the original rejection behind a telemetry error. */ }
      },
    };
    // The controller may answer a question by invoking the automatic grant.
    // That closes a retry chain but is neither a member call nor a takeover.
    if (command === "answer") return { success: result => {
      if (result.scopeGrant?.state === "applied") save("assisted");
    } };
    const before = { writes: new Set(task.writes), reads: new Set(task.reads), ownedDirty: new Set(task.ownedDirty) };
    return { success: result => {
      const reason = takeover(command,args,before,task,result);
      if (reason) save("manual",reason);
    } };
  }
}
