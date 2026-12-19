import { releasedTaskScope } from "./task-scope.mjs";

// File ownership is evidence that two tickets may share an HTTP response.
// It never supplies a field name, an API definition or an execution dependency.
const client = /(?:^|\/)(?:web|frontend|client|ui)(?:\/|\.)|\.(?:tsx|jsx|vue|svelte)$/i;
const server = /(?:^|\/)(?:server|backend)(?:\/|\.)/i;
const endpoint = /(?:^|\/)(?:api|routes?|controllers?|endpoints?)(?:\/|\.)|(?:Controller|Routes?)\.[a-z0-9]+$/i;
const nonSource = /(?:^|\/)(?:tests?|__tests__|e2e|specs?|docs?|fixtures)(?:\/|\.)|(?:\.(?:test|spec)\.[a-z0-9]+|\.md)$/i;

function describe(writes = [], reads = [], tests = []) {
  const implementation = [...new Set(writes)].filter(file => !tests.includes(file) && !nonSource.test(file));
  const backend = implementation.filter(file => !client.test(file) && (server.test(file) || endpoint.test(file)));
  const frontend = implementation.some(file => client.test(file));
  if (!frontend && !backend.length) return;
  return { ...(frontend && { reads: reads.filter(file => server.test(file) || endpoint.test(file)) }),
    ...(backend.length && { backend }) };
}

// Keep only the signal needed when the two sides arrive in different intake
// batches. On dispatch the final read/write sets replace this planning hint.
export function plannedInterfaceScope(hive, contract) {
  const scope = describe([...contract.requiredWrites, ...hive.writes], hive.reads, contract.requiredTestWrites);
  return scope ? { interfaceScope: scope } : {};
}

export function interfaceWarnings(state, project, requirement, entries) {
  if (requirement.testMode !== true || !entries.length) return [];
  const sameRound = item => item.projectId === project.id && item.requirementId === requirement.id && item.testMode === true;
  const active = [...state.tasks.filter(sameRound), ...entries.filter(item => item.ticketKey && sameRound(item))];
  const taskKeys = new Map(active.map(task => [task.id, task.ticketKey]));
  const index = new Map();
  for (const entry of [...(state.plannedTickets ?? []), ...entries]) {
    if (sameRound(entry) && entry.key) index.set(entry.key, { ...entry.interfaceScope, after: entry.dependsOn });
  }
  for (const task of active) {
    if (task.readOnly || !task.verification || releasedTaskScope(task)) continue;
    index.set(task.ticketKey, {
      ...describe(task.writes, task.reads, task.verification.testWrites),
      after: task.dependencies?.map(id => taskKeys.get(id)),
    });
  }
  const changed = new Set(entries.map(item => item.key ?? item.ticketKey));
  const contracts = new Map();
  for (const row of project.interfaceContracts ?? []) {
    if (row.requirementId !== requirement.id) continue;
    for (const consumer of row.consumers) {
      if (!contracts.has(consumer)) contracts.set(consumer, new Map());
      const checked = contracts.get(consumer);
      checked.set(row.provider, checked.get(row.provider) !== false && Boolean(row.fieldChecks));
    }
  }
  const warnings = [];
  for (const [consumer, scope] of index) {
    const checked = contracts.get(consumer);
    if (!scope.reads && !checked) continue;
    // Several unrelated handlers often live in one route file. Prefer the
    // providers this consumer actually names before falling back to path overlap.
    const named = new Set([...(scope.after ?? []), ...(checked?.keys() ?? [])]);
    const namedFiles = new Set([...named].flatMap(key => index.get(key)?.backend ?? []));
    const providers = [];
    for (const [provider, upstream] of index) {
      if (provider === consumer || !changed.has(provider) && !changed.has(consumer)) continue;
      // An explicit contract wins over path hints, even for unusual code layouts.
      if (checked?.has(provider)) {
        if (!checked.get(provider)) providers.push(provider);
      } else if (scope.reads && upstream.backend?.some(file => named.has(provider)
        ? endpoint.test(file) || scope.reads.includes(file)
        : !namedFiles.has(file) && scope.reads.includes(file))) providers.push(provider);
    }
    if (!providers.length) continue;
    warnings.push({
      kind: "interface-fields-unchecked", path: "tickets[" + consumer + "]", providers, consumer,
      message: "请核对 " + consumer + " 从 " + providers.join("、") + " 使用的接口字段。分别列出提交回执和刷新查询的返回值。已有联调票时可在派发前用 publishContract.fieldChecks 对照检查，保留实际联调。",
      nextAction: { command: "schema", args: { command: "publishContract" } },
    });
  }
  return warnings;
}
