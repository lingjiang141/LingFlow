import { coversPath, scopePaths } from "./files.mjs";
import { parseHiveTicket, splitHiveTickets } from "./hive-plan.mjs";
import { isDeepStrictEqual } from "node:util";

const fields = ["requiredWrites", "requiredTestWrites", "requiredAcceptance"];
const stableKey = (value) => typeof value === "string" && /^[\w.-]{1,80}$/.test(value);
const fail = (message) => {
  throw Object.assign(Error(message), { verificationCode: "contract-invalid" });
};

function readPlanningBlocks(document, kind) {
  const blocks = [];
  let block = null;
  let fence = null;
  for (const line of document.text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line);
    if (fence && marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2]) {
      if (block) {
        let input;
        try { input = JSON.parse(block.join("\n")); } catch {
          fail(`${document.file}：${kind} 不是有效 JSON`);
        }
        blocks.push(input);
      }
      fence = block = null;
    } else if (fence) {
      if (block) block.push(line);
    } else if (marker) {
      fence = marker[1];
      if (marker[2] === kind) block = [];
    }
  }
  if (block) fail(`${document.file}：${kind} 缺少结束围栏`);
  return blocks;
}

export function readTicketChecks(document, fallbackTicket) {
  const result = new Map();
  for (const input of readPlanningBlocks(document, "lingflow-checks")) {
    const { ticket = fallbackTicket, checks, browserE2E } = input ?? {};
    if (!stableKey(ticket) || !Array.isArray(checks) || !checks.length ||
        browserE2E !== undefined && !Array.isArray(browserE2E) ||
        Object.keys(input ?? {}).some(key => !["ticket", "checks", "browserE2E"].includes(key)))
      fail(`${document.file}：lingflow-checks 须填写票号和非空 checks，browserE2E 须为数组`);
    if (result.has(ticket)) fail(`${document.file}：票 ${ticket} 的 lingflow-checks 重复`);
    result.set(ticket, { checks, ...(browserE2E !== undefined && { browserE2E }) });
  }
  return result;
}

export function readTicketContracts(document) {
  const contracts = new Map();
  for (const input of readPlanningBlocks(document, "lingflow-contract")) {
    const { ticket } = input ?? {};
    if (!stableKey(ticket) || fields.some((name) => !Array.isArray(input[name])) ||
        Object.keys(input).some((name) => !["ticket", "developerChecks", "checkResources", "riskItems", "scopePolicy"].includes(name) && !fields.includes(name)) ||
        input.developerChecks !== undefined && typeof input.developerChecks !== "boolean")
      fail(`${document.file}：lingflow-contract 须填写 ticket、requiredWrites、requiredTestWrites、requiredAcceptance`);
    if (contracts.has(ticket)) fail(`${document.file}：票 ${ticket} 的 lingflow-contract 重复`);
    if (!input.requiredAcceptance.length || input.requiredAcceptance.some((key) => !stableKey(key)))
      fail(`${document.file}：票 ${ticket} 的 requiredAcceptance 须列出稳定 AC 编号`);
    const { checkResources } = input;
    if (checkResources !== undefined && (!Array.isArray(checkResources) || checkResources.length > 20 ||
        checkResources.some(name => typeof name !== "string" || !name.trim() || name.length > 8000)))
      fail(`${document.file}：票 ${ticket} 的 checkResources 须为至多 20 个非空资源名`);
    try {
      contracts.set(ticket, {
        source: document.file,
        requiredWrites: scopePaths(input.requiredWrites),
        requiredTestWrites: scopePaths(input.requiredTestWrites),
        requiredAcceptance: [...new Set(input.requiredAcceptance)],
        ...(input.developerChecks && { developerChecks: true }),
        ...(input.scopePolicy !== undefined && { scopePolicy: input.scopePolicy }),
        ...(checkResources?.length && { checkResources: [...new Set(checkResources.map(name => name.trim().toLowerCase()))].sort() }),
        ...(input.riskItems !== undefined && { riskItems: input.riskItems }),
      });
    } catch (error) {
      fail(`${document.file}：票 ${ticket} 的契约路径无效：${error.message}`);
    }
  }
  return contracts;
}

function ticketTerms(document, key) {
  const parts = splitHiveTickets(document);
  const tickets = parts.map(part => parseHiveTicket(part));
  const matches = tickets.filter(ticket => ticket.key === key);
  const contracts = readTicketContracts(document);
  const contract = contracts.get(key);
  const keys = new Set([...tickets.map(ticket => ticket.key), ...contracts.keys()]);
  const checks = readTicketChecks(document, keys.size === 1 ? key : undefined).get(key);
  const [ticket] = matches;
  if (matches.length > 1 || ticket?.unresolved.length || ticket?.unresolvedReads.length) return;
  let acceptance = ticket?.acceptance.map(ac => ac.id).sort() ?? [];
  let compactFields;
  if (ticket && !acceptance.length) {
    // Older ticket sources use one labelled field per line under the ticket heading.
    const body = parts[tickets.indexOf(ticket)].text;
    acceptance = [...body.matchAll(/^\s*(AC-?\d+)\s*[:：]/gm)].map(match => match[1]).sort();
    compactFields = [...body.matchAll(/^(写集|只读|读集|测试|检查|前置|共享资源|风险)\s*[:：]\s*(.+)$/gm)]
      .map(([, name, values]) => [name, values.trim()]).sort(([a], [b]) => a.localeCompare(b));
  }
  const hasWrites = ticket?.writes.length || contract || compactFields?.some(([name]) => name === "写集");
  if (!acceptance.length && !contract?.requiredAcceptance.length ||
      !hasWrites || new Set(acceptance).size !== acceptance.length) return;
  return { acceptance, compactFields, writes: ticket?.writes, reads: ticket?.reads, resources: ticket?.resources, after: ticket?.after,
    risk: ticket?.risk, browserE2E: ticket?.browserE2E, checks,
    contract: contract && { ...contract, requiredAcceptance: [...contract.requiredAcceptance].sort() } };
}

export function sameTicketTerms(frozen, currentText, key) {
  if (!frozen || typeof currentText !== "string") return false;
  try {
    const terms = ticketTerms(frozen, key);
    return Boolean(terms && isDeepStrictEqual(terms, ticketTerms({ file: frozen.file, text: currentText }, key)));
  } catch {
    // Ambiguous or incomplete machine-readable fields require ordinary source review.
    return false;
  }
}

export function assertTicketContract(task, contract = task.ticketContract) {
  if (!contract) return;
  const { source, requiredWrites, requiredTestWrites, requiredAcceptance } = contract;
  if (!task.verification) fail(`${source}：票 ${task.ticketKey} 有实施契约，不能作为只读票派发`);
  const missing = [];
  const { testWrites, checks, acceptance } = task.verification;
  if (!task.developerChecksPending) for (const resource of contract.checkResources ?? []) {
    if (!checks.some(check => check.resources?.includes(resource)))
      missing.push(`检查专用资源 ${resource} 须绑定到实际使用它的 checks[].resources`);
  }
  for (const file of [...new Set([...requiredWrites, ...requiredTestWrites])])
    if (!coversPath(task.writes, file)) missing.push(`writes 缺少 ${file}`);
  for (const file of requiredTestWrites) {
    if (!coversPath(testWrites, file)) missing.push(`verification.testWrites 缺少 ${file}`);
    if (!task.developerChecksPending && !checks.some((check) => check.stage === "full" && coversPath(check.inputs, file)))
      missing.push(`${file} 未纳入 full 检查的 inputs`);
  }
  for (const id of requiredAcceptance) {
    if (!acceptance.some((ac) => ac.id === id)) missing.push(`验收条款缺少 ${id}`);
    else if (!task.developerChecksPending && !checks.some((check) => check.stage === "full" && check.covers.includes(id)))
      missing.push(`${id} 未绑定 full 检查`);
  }
  if (missing.length) fail(`${source} / ${task.ticketKey}：${missing.join("；")}`);
}
