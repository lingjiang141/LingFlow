import assert from "node:assert/strict";
import { startCheckRunner } from "../src/check-runner.mjs";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";
import test from "node:test";

test("an empty check queue stops polling, committed work wakes it, and restart resumes it", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const workflow = new Workflow(store);
  const read = t.mock.method(workflow, "activeChecks");
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const stop = startCheckRunner(workflow, process.cwd());
  t.after(stop);
  t.mock.timers.tick(2000);
  assert.equal(read.mock.callCount(), 1);

  const job = { id: "queued-fixture", state: "queued" };
  const claim = t.mock.method(workflow, "claimCheck", id => {
    assert.equal(id, job.id);
    store.change(s => { s.checkJobs[0].state = "stale"; });
    return null;
  });
  assert.throws(() => store.change(s => { s.checkJobs.push(job); throw Error("rolled back"); }), /rolled back/);
  t.mock.timers.tick(0);
  assert.equal(claim.mock.callCount(), 0);
  store.change(s => { s.checkJobs.push(job); });
  t.mock.timers.tick(0);
  assert.equal(claim.mock.callCount(), 1);
  t.mock.timers.tick(2000);
  assert.equal(read.mock.callCount(), 1);

  stop();
  store.change(s => { s.checkJobs[0].state = "queued"; });
  const stopRestarted = startCheckRunner(workflow, process.cwd());
  t.after(stopRestarted);
  t.mock.timers.tick(0);
  assert.equal(claim.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), 2);
});
