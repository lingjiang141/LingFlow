import assert from "node:assert/strict";
import test from "node:test";
import { renderRows, sameBoardTasks, readyRounds } from "../ui/workbench-render.js";
import { providerOptions, roleProvider } from "../ui/role-provider.js";

test("the member picker exposes each available app independently and keeps DSH first", () => {
  const dsh = ["dsh", "DSH"], codex = ["codex", "Codex"], antigravity = ["antigravity", "Antigravity"];
  assert.deepEqual(providerOptions({}), [dsh]);
  assert.deepEqual(providerOptions({ codexAvailable: true }), [dsh, codex]);
  assert.deepEqual(providerOptions({ antigravityAvailable: true }), [dsh, antigravity]);
  assert.deepEqual(providerOptions({ codexAvailable: true, antigravityAvailable: true }), [dsh, codex, antigravity]);
});

test("Antigravity cards identify the app and allow enabling a confirmed session without a Codex migration", () => {
  const role = { provider: "antigravity" };
  const unbound = roleProvider(role);
  assert.equal(unbound.label, "Antigravity");
  assert.match(unbound.hint, /Antigravity App.*lingflow_connect/);
  assert.equal(unbound.waiting, true);
  assert.equal(new Set([unbound.icon, roleProvider({}).icon, roleProvider({ provider: "codex" }).icon]).size, 3);
  const bound = roleProvider({ ...role, sessionId: "abc", antigravityDeliveryIssue: "无法送达" });
  assert.equal(bound.waiting, false);
  assert.equal(bound.hint, "");
  assert.equal(bound.deliveryIssue, "无法送达");
  const old = { provider: "codex", sessionId: "abc", codexDeliveryIssue: "待核对" };
  assert.equal(roleProvider(old).waiting, true);
  assert.equal(roleProvider(old).deliveryIssue, "待核对");
  assert.equal(roleProvider({ ...old, nativeCodex: true }).waiting, false);
  assert.equal(roleProvider({}).label, "DSH");
});

function list() {
  // Record the observable cost of mounted nodes, independent of CSS and timing.
  const children = [], changes = [];
  const parent = {
    get firstChild() { return children[0] ?? null; },
    insertBefore(child, next) {
      if (children.includes(child)) children.splice(children.indexOf(child), 1);
      children.splice(next ? children.indexOf(next) : children.length, 0, child);
      changes.push("insert:" + child.id);
    },
  };
  const render = entries => renderRows(parent, entries, item => item.id, item => [item.title], item => {
    changes.push("create:" + item.id);
    return {
      ...item,
      get nextSibling() { return children[children.indexOf(this) + 1] ?? null; },
      remove() { children.splice(children.indexOf(this), 1); changes.push("remove:" + this.id); },
    };
  });
  return { render, changes, children };
}

test("new summary objects preserve untouched controls and only materialize the changed row", () => {
  const { render, changes, children } = list();
  const entries = [{ id: "a", title: "A" }, { id: "b", title: "B" }];
  render(entries);
  const [a, b] = children;
  changes.length = 0;
  render(structuredClone(entries));
  assert.deepEqual(changes, []);
  entries[0].title = "A2";
  render(entries);
  assert.deepEqual(changes, ["create:a", "remove:a", "insert:a"]);
  assert.equal(children[0].title, "A2");
  assert.notEqual(children[0], a);
  assert.equal(children[1], b);
  const updated = children[0];
  render([entries[1], { id: "c", title: "C" }, entries[0]]);
  assert.equal(children[0], b);
  assert.equal(children[2], updated);
  render([entries[0]]);
  assert.deepEqual(children, [updated]);
  render([]);
  assert.deepEqual(children, []);
});

test("an empty board can mount and remove the no-tickets placeholder", () => {
  const parent = { firstChild: null, insertBefore(element) { this.firstChild = element; } };
  const show = tickets => renderRows(parent, tickets, entry => entry.kind, entry => entry.item, entry =>
    ({ ...entry, nextSibling: null, remove() { parent.firstChild = null; } }));
  show([{ kind: "empty" }]);
  assert.equal(parent.firstChild.kind, "empty");
  show([{ kind: "task", item: { id: "first" } }]);
  assert.equal(parent.firstChild.item.id, "first");
  show([{ kind: "empty" }]);
  assert.equal(parent.firstChild.kind, "empty");
});

test("a structural role update restores focus to the same action while status changes update in place", () => {
  const doc = { activeElement: null };
  const parent = { ownerDocument: doc, firstChild: null, insertBefore(element) { this.firstChild = element; } };
  const show = (session, status) => renderRows(parent, [{ session, status }], () => "role", r => r.session,
    role => {
      const button = { tagName: "BUTTON", className: "role-name", focus() { doc.activeElement = this; } };
      return { session: role.session, button, contains: el => el === button,
        querySelectorAll: () => [button], remove() { doc.activeElement = null; parent.firstChild = null; } };
    }, (element, role) => { element.status = role.status; });
  show("first", "idle");
  const first = parent.firstChild;
  first.button.focus();
  show("first", "running");
  assert.equal(parent.firstChild, first);
  assert.equal(first.status, "running");
  assert.equal(doc.activeElement, first.button);
  show("second", "idle");
  assert.notEqual(parent.firstChild, first);
  assert.equal(parent.firstChild.session, "second");
  assert.equal(doc.activeElement, parent.firstChild.button);
});

test("board invalidation tracks order, scheduling, delivery, risk, progress and frozen versions", () => {
  const a = { id: "a", projectId: "p", requirementId: "r", state: "assigned", title: "A", ticketKey: "A",
    sources: { spec: { file: "spec.md", digest: "1" } }, risk: "low" };
  const b = { ...a, id: "b" };
  assert.equal(sameBoardTasks([a], [structuredClone(a)]), true);
  assert.equal(sameBoardTasks([a], [a, b]), false);
  assert.equal(sameBoardTasks([a, b], [b, a]), false);
  for (const change of [{ state: "queued" }, { requirementId: "next" }, { title: "B" }, { ticketKey: "new" },
    { risk: "high" }, { progress: "more" }, { scopeReleased: true }, { releasedScope: {} }, { deliveredAt: 10 },
    { waitReason: "dependency" }, { blockedBy: [{ code: "bridge-tools-missing" }] },
    { sources: { spec: { file: "spec.md", digest: "2" } } }]) {
    assert.equal(sameBoardTasks([a], [{ ...a, ...change }]), false, JSON.stringify(change));
  }
});

test("the ready round picker still checks peers outside the selected spec and newly planned tickets", () => {
  const t = { id: "a", requirementId: "req", ticketKey: "A", state: "trial" };
  const other = { id: "old", requirementId: "req", state: "queued" };
  assert.deepEqual(readyRounds([t], [other, t], []), []);
  assert.deepEqual(readyRounds([t], [t], [{ requirementId: "req" }]), []);
  assert.deepEqual(readyRounds([t], [t, { ...other, releasedScope: {} }], []), [["req", "A"]]);
});
