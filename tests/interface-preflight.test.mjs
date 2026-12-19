import assert from "node:assert/strict";
import test from "node:test";
import { interfaceWarnings, plannedInterfaceScope } from "../src/interface-preflight.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const project = { id: "P", testMode: false };
const requirement = { id: "R", projectId: "P", testMode: true };
const base = { projectId: "P", requirementId: "R", testMode: true };
const route = "apps/server/src/routes/jobs.ts", page = "apps/web/src/Jobs.tsx";
const planned = (key, writes, reads = [], dependsOn = []) => ({
  ...base, key, dependsOn, ...plannedInterfaceScope({ writes: [], reads }, { requiredWrites: writes, requiredTestWrites: [] }),
});
const server = planned("R1-01", [route]), ui = planned("R1-02", [page], [route]);
const warn = (entries, plannedTickets = [], interfaceContracts = [], tasks = []) =>
  interfaceWarnings({ tasks, plannedTickets }, { ...project, interfaceContracts }, requirement, entries);

test("split batches retain a round-scoped interface hint, grouped per consumer and only on relevant changes", () => {
  const previous = planned("R1-00", [route]);
  assert.deepEqual(warn([ui], [previous, server]).map(item => [item.consumer, item.providers]), [[ui.key, [previous.key, server.key]]]);
  const scoped = { ...ui, dependsOn: [server.key] };
  assert.deepEqual(warn([scoped], [previous, server]).map(item => item.providers), [[server.key]]);
  assert.deepEqual(warn([previous], [server, scoped]), []);
  assert.deepEqual(warn([server], [ui]).map(item => item.consumer), [ui.key]);
  assert.deepEqual(warn([planned("R1-03", ["scripts/setup.js"])], [server, ui]), []);
  assert.deepEqual(warn([ui], [{ ...server, requirementId: "older" }, { ...server, projectId: "other" }]), []);
  assert.deepEqual(interfaceWarnings({ tasks: [] }, project, { ...requirement, testMode: false }, [server, ui]), []);
  const active = { ...base, ticketKey: server.key, id: "id", dependencies: [], writes: [route], reads: [], verification: { testWrites: [] } };
  assert.equal(warn([ui], [], [], [active]).length, 1);
  assert.deepEqual(warn([ui], [], [], [{ ...active, state: "superseded" }]), []);
});

test("skip unrelated frontends, backend-only chains, tests and checked pairs", () => {
  for (const unrelated of [planned("C", [page]), planned("C", ["apps/server/src/db.ts"], [route], [server.key]),
    planned("C", ["apps/web/test/jobs.ts", "apps/web/src/Jobs.test.tsx"], [route], [server.key])])
    assert.deepEqual(warn([server, unrelated]), []);
  const other = planned("C", ["logic.ts"]);
  const contract = { requirementId: "R", provider: server.key, consumers: [ui.key, other.key] };
  assert.deepEqual(warn([server, other], [], [contract]).map(item => item.consumer), [other.key]);
  assert.deepEqual(warn([server, ui, other], [], [{ ...contract, fieldChecks: { provides: [], requires: [] } }]), []);
});

test("materialize, preview and dispatch expose the same non-blocking interface warning without inventing a contract", async t => {
  const f = await fixture(t);
  const projectId = f.store.read().projects[0].id;
  f.call("ui", "setTestMode", { projectId, enabled: true });
  const { id: requirementId } = f.call("Lead", "approve", { text: "jobs", source: "fixture" });
  const sources = { spec: "spec.md", attempts: "attempts.md", ticketsDir: "issues" };
  for (const [ticket, file, after] of [[server.key, route, "无"], [ui.key, page, server.key]]) {
    const contract = { ticket, requiredWrites: [file], requiredTestWrites: [ticket + ".test.cjs"],
      requiredAcceptance: ["AC1"], developerChecks: true };
    f.put("issues/" + ticket + ".md", [
      "# 票 " + ticket + "：重试", "## 需求与 AC", "**AC1** 刷新后可重试失败项。",
      "## 依赖与归属", "- 前置：" + after, "## riskAssessment", "等级：high", "风险理由：跨模块接口变化",
      "```lingflow-contract", JSON.stringify(contract), "```",
    ].join("\n"));
  }
  const materialized = f.call("Lead", "schema", { command: "dispatchPlan", requirementId, ...sources });
  assert.equal(materialized.state, "valid", JSON.stringify(materialized.violations));
  const hints = result => result.warnings.filter(item => item.kind === "interface-fields-unchecked");
  assert.equal(hints(materialized).length, 1);
  assert.deepEqual(hints(f.call("Lead", "previewPlan", materialized.args)), hints(materialized));
  assert.equal(f.store.read().tasks.some(row => row.requirementId === requirementId), false);
  const dispatched = f.call("Lead", "dispatchPlan", materialized.args);
  assert.equal(dispatched.receipt, "accepted");
  assert.deepEqual(hints(dispatched), hints(materialized));
  assert.deepEqual(f.call("Lead", "knowledge", { requirementId }).contracts, []);
});
