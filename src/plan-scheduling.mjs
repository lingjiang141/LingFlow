import { occupiesTaskScope, releasedTaskScope } from "./task-scope.mjs";

export function recommendDevelopers(developers, tasks, order, explicit = {}, availability) {
  const requested = key => explicit && Object.hasOwn(explicit, key) ? explicit[key] : undefined;
  const enabled = developers.filter(role => role.enabled);
  const candidates = (enabled.length ? enabled : developers).map(role => ({
    id: role.id, status: availability(role), inWave: 0,
    load: tasks.filter(task => task.developerId === role.id && task.state === "queued").length,
  }));
  const reachable = candidates.filter(candidate => candidate.status !== "unavailable");
  const pool = reachable.length ? reachable : candidates;
  // The graph is already validated and topologically ordered. These waves only
  // allocate owners; the scheduler checks actual receipts and scope at admission.
  const depths = new Map(), waves = [];
  for (const task of order) {
    const depth = Math.max(0, ...task.dependencies.map(id => (depths.get(id) ?? 0) + 1));
    depths.set(task.id, depth);
    (waves[depth] ??= []).push(task);
  }
  const assignments = new Map();
  for (const [depth, wave] of waves.entries()) {
    if (!wave) continue;
    for (const candidate of candidates) candidate.inWave = 0;
    // A busy member already has one slot occupied in the current wave.
    const cost = candidate => candidate.inWave + Number(depth === 0 && candidate.status === "busy");
    const byLoad = (a, b) => cost(a) - cost(b) || a.inWave - b.inWave || a.load - b.load ||
      Number(b.status === "idle") - Number(a.status === "idle");
    const pinsFirst = wave.toSorted((a, b) => Number(requested(b.ticketKey) != null) - Number(requested(a.ticketKey) != null));
    for (const task of pinsFirst) {
      const pinned = requested(task.ticketKey);
      const selected = pinned == null ? pool.toSorted(byLoad)[0] : candidates.find(candidate => candidate.id === pinned);
      assignments.set(task.ticketKey, pinned ?? selected.id);
      if (selected) {
        selected.inWave++;
        selected.load++;
      }
    }
  }
  return assignments;
}

export function plannedBatchCandidates(state, requirement, selected, spec) {
  const planned = (state.plannedTickets ?? []).filter(item => item.requirementId === requirement.id &&
    item.projectId === requirement.projectId && item.specSource?.file === spec.file && item.specSource.digest === spec.digest);
  if (!planned.length || selected.size >= 30) return [];
  const known = new Set([...selected.keys(), ...state.tasks
    .filter(task => task.projectId === requirement.projectId && !releasedTaskScope(task)).map(task => task.ticketKey)]);
  const candidates = [];
  while (selected.size + candidates.length < 30) {
    const next = planned.find(item => !known.has(item.key) && (item.dependsOn ?? []).every(key => known.has(key)));
    if (!next) break;
    candidates.push({ key: next.key, source: next.source });
    known.add(next.key);
  }
  return candidates;
}

function declaredResources(task) {
  return new Set([...(task.resources ?? []), ...(task.verification?.checks ?? []).flatMap(check => check.resources ?? []),
    ...(task.developerChecksPending ? task.ticketContract?.checkResources ?? [] : [])]);
}

export function planningResourceWarnings(tasks, predecessors, documents) {
  const byKey = new Map([...predecessors, ...tasks].map(task => [task.ticketKey, task]));
  const byId = new Map([...predecessors, ...tasks].map(task => [task.id, task]));
  const competing = [...predecessors.filter(task => occupiesTaskScope(task) || task.state === "queued" && !releasedTaskScope(task)), ...tasks];
  const declarations = new Map(competing.map(task => [task.id, declaredResources(task)]));
  const ports = new Map();
  for (const document of Object.values(documents)) {
    const ownTicket = /^#\s+(?:票\s+)?([A-Z][\w]*-\d+)/m.exec(document.text)?.[1];
    for (const line of document.text.split(/\r?\n/)) {
      if (!/共享|共用|共占|争用|互斥|串行|同一|shared|exclusive/i.test(line)) continue;
      const keys = new Set(ownTicket ? [ownTicket] : []);
      for (const group of line.matchAll(/\b([A-Z][\w]*-)(\d+(?:\s*\/\s*\d+)*)/g))
        for (const number of group[2].split(/\s*\/\s*/)) keys.add(group[1] + number);
      for (const match of line.matchAll(/(?:端口|port)\s*[:：=]?\s*`?(\d{1,5})\b|\b(\d{1,5})`?\s*(?:端口|port)/gi)) {
        const port = match[1] ?? match[2];
        if (+port < 1 || +port > 65535) continue;
        const group = ports.get(port) ?? new Set();
        for (const key of keys) if (byKey.has(key)) group.add(key);
        ports.set(port, group);
      }
    }
  }
  const warnings = [];
  const proposed = new Set(tasks);
  for (const holder of competing) {
    if (!holder.resources?.length) continue;
    const peers = (proposed.has(holder) ? competing : tasks).filter(peer => peer !== holder &&
      holder.resources.some(resource => declarations.get(peer.id).has(resource)));
    if (peers.length) warnings.push({
      code: "ticket-resource-contention", path: proposed.has(holder) ? `tickets[${holder.ticketKey}].resources` : `tasks[${holder.id}].resources`,
      holder: holder.ticketKey ?? holder.id,
      peers: peers.map(peer => peer.ticketKey ?? peer.id),
      sharedResources: holder.resources.filter(resource => peers.some(peer => declarations.get(peer.id).has(resource))),
      message: `${holder.ticketKey ?? holder.id} 声明了整票独占。仅运行检查时使用的端口、库或环境，应写入每项实际使用它的 checks[].resources。实施也需要独占时保留票级 resources。`,
    });
  }
  for (const task of tasks) {
    const declared = declarations.get(task.id);
    const portHints = [...ports].filter(([, keys]) => keys.size > 1 && keys.has(task.ticketKey));
    const missing = portHints.filter(([port]) => ![...declared].some(resource => new RegExp(`(?:^|\\D)${port}(?:$|\\D)`).test(resource)));
    if (missing.length) warnings.push({
      code: "shared-resource-missing", path: `tickets[${task.ticketKey}].resources`,
      message: "规划提到共用端口。请在每项占用它的检查的 resources 中填写同一资源名。实施全程独占时填写票级 resources。",
      suggestedResources: missing.map(([port]) => "port:" + port),
    });
    for (const dependency of task.dependencies) {
      const peer = byId.get(dependency);
      if (!peer) continue;
      const peerResources = declarations.get(peer.id) ?? declaredResources(peer);
      const common = [...declared].filter(resource => peerResources.has(resource));
      const shared = [...new Set([...common, ...portHints.filter(([, keys]) => keys.has(peer.ticketKey)).map(([port]) => "port:" + port)])];
      if (shared.length) warnings.push({
        code: "dependency-shared-resource", path: `tickets[${task.ticketKey}].after`, predecessor: peer.ticketKey ?? peer.id,
        sharedResources: shared, message: "该前置同时涉及共享资源。按实际占用时间声明票级或检查级 resources。依赖前置产出或用户指定顺序时保留 after。",
      });
    }
  }
  return warnings;
}
