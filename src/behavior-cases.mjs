import { isDeepStrictEqual } from "node:util";
import { enhanced } from "./round-automation.mjs";

function requireCase(condition, message) {
  if (!condition) throw Object.assign(Error("接口行为案例 " + message), { verificationCode: "contract-invalid" });
}

const identifier = value => typeof value==="string" && /^[\w.-]{1,80}$/.test(value);
export function freezeBehaviorCases(cases, keys) {
  requireCase(Array.isArray(cases) && cases.length && cases.length<=32 &&
    JSON.stringify(cases).length<=32768, "须为 1 至 32 条，合计不超过 32768 字符");
  const seen=new Set();
  for (const row of cases) {
    requireCase(identifier(row?.id) && !seen.has(row.id) &&
      Object.keys(row).every(key=>["id","input","expected","checks"].includes(key)) &&
      Object.hasOwn(row,"input") && Object.hasOwn(row,"expected") &&
      isDeepStrictEqual(row,JSON.parse(JSON.stringify(row))), "需要唯一 id、JSON input、expected 和可选 checks");
    seen.add(row.id);
    if (row.checks!==undefined) requireCase(row.checks && !Array.isArray(row.checks) &&
      Object.keys(row.checks).length===keys.length && keys.every(key=>Object.hasOwn(row.checks,key) && identifier(row.checks[key])),
      row.id+" 的 checks 须给每张参与票指定 full 检查编号");
  }
  return structuredClone(cases);
}

function selectFull(task, row) {
  requireCase(enhanced(task), "仅用于新测试票");
  if (task.developerChecksPending) return;
  const full=task.verification.checks.filter(check=>check.stage==="full");
  const id=row.checks?.[task.ticketKey] ?? (full.length===1 ? full[0].id : undefined);
  requireCase(full.some(check=>check.id===id), task.ticketKey+" 须有唯一 full 或在 "+row.id+" 的 checks 明确指定 full");
  return id;
}

export function validateBehaviorTask(contract, task) {
  for (const row of contract.behaviorCases??[]) selectFull(task,row);
}

export function bindBehaviorCases(project,task,check) {
  if (check.stage!=="full" || !enhanced(task)) return [];
  const bound=[];
  for (const item of project.interfaceContracts??[]) {
    if (item.requirementId!==task.requirementId || !item.behaviorCases ||
        ![item.provider,...item.consumers,item.integration].includes(task.ticketKey)) continue;
    for (const row of item.behaviorCases) if (selectFull(task,row)===check.id)
      bound.push({contract:item.key,version:item.version,id:row.id,input:row.input,expected:row.expected});
  }
  return bound;
}

// Evaluate actual values from the original, hashed full log. A success label
// or a test that only prints the expected value without its input is insufficient.
export function checkBehaviorCases(bound,output,receipt) {
  if (!bound?.length) return true;
  const fail = message => { receipt.behaviorFailure="接口行为案例 "+message; return false; };
  if (receipt.truncated) return fail("日志被截断，须保留全部案例证据");
  const pending=new Map(bound.map(row=>[JSON.stringify([row.contract,row.version,row.id]),row]));
  for (const line of output.split(/\r?\n/)) {
    const match=/^\s*(?:# )?LINGFLOW_CASE (.+)$/.exec(line);
    if (!match) continue;
    let event;
    try { event=JSON.parse(match[1]); } catch { return fail("输出应为单行 JSON"); }
    const key=JSON.stringify([event?.contract,event?.version,event?.id]);
    const row=pending.get(key);
    if (!row) return fail("重复或不属于当前版本 "+key.slice(0,240));
    if (!isDeepStrictEqual(row.input,event.input) || !isDeepStrictEqual(row.expected,event.actual))
      return fail("输入或实际结果不符 "+key);
    pending.delete(key);
  }
  if (pending.size) return fail("缺少 LINGFLOW_CASE "+pending.keys().next().value);
  receipt.behaviorVerified=bound.map(({contract,version,id})=>({contract,version,id}));
  return true;
}
