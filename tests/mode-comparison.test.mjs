import assert from "node:assert/strict";
import test from "node:test";
import { modeComparison } from "../src/mode-comparison.mjs";
import { sameBoardTasks } from "../ui/workbench-render.js";

function ticket(id, overrides = {}) {
  return {
    id, projectId: "p", developerId: id, readOnly: false, state: "accepted",
    admittedAt: 100, firstDeliveredAt: 150, reportedAt: 400, summarizedAt: 500,
    questions: [], dependencies: [], controllerActions: [], scopeGrants: [], ...overrides,
  };
}

test("project comparisons use each ticket's frozen mode, independent of today's switch", () => {
  const tasks = [
    ticket("regular"), ticket("early", { testMode: true, state: "trial" }),
    ticket("new", { testMode: true, state: "queued" }), ticket("other", { projectId: "q" }),
    ticket("investigation", { readOnly: true }), ticket("released", { releasedScope: {} }),
    ticket("replaced", { state: "superseded" }), ticket("stopped", { state: "abandoned" }),
  ];
  const state = { tasks, projects: [{ id: "p", testMode: true }] };
  const result = modeComparison(state, "p", 1000);
  assert.equal(result.projectId, "p");
  assert.deepEqual(modeComparison(state, "p", 5000), result, "idle polls must not invalidate the workbench revision");
  assert.equal(result.standard.completed, 1);
  assert.equal(result.test.completed, 1);
  assert.equal(result.standard.pending, 0);
  assert.equal(result.test.pending, 1);
  state.projects[0].testMode = false;
  assert.deepEqual(modeComparison(state, "p", 1000), result);
  assert.equal(modeComparison(state, "q").test.completed, 0);
  assert.equal(sameBoardTasks([tasks[0]], [{ ...tasks[0], testMode: true }]), false);
});

test("only measured samples contribute to each metric and a batch invalidation counts once", () => {
  const tasks = [
    ticket("a", {
      testMode: true, dependencies: ["parent"],
      admissionWait: { totalsMs: { dependency: 30, resource: 2000 } },
      questions: [{ scope: "controller" }, { scope: "developer" }, { scope: "reviewer" }],
      controllerActions: [{ command: "reviseSchedule", addedWrites: ["a", "b"] },
        { command: "rework" }, { command: "rework" }],
      scopeGrants: [{ automatic: true, addedWrites: ["c"] }, { automatic: true, addedWrites: [] }],
    }),
    ticket("b", { testMode: true, dependencies: ["parent"], revision: 3, summarizedAt: 900 }),
    ticket("c", { questions: undefined, summarizedAt: undefined, revision: 4, dependencies: ["parent"],
      controllerActions: undefined, scopeGrants: undefined }),
  ];
  const checkJobs = [{ id: "batch", projectId: "p", invalidated: true, taskId: "a", taskIds: ["a", "b"] },
    { id: "ok", projectId: "p", taskId: "a" }, { id: "different", projectId: "q", invalidated: true, taskId: "a" }];
  const result = modeComparison({ tasks, checkJobs }, "p");
  assert.deepEqual(result.test.completionMs, { value: 600, tickets: 2 });
  assert.deepEqual(result.test.controllerActions, { value: 1.5, tickets: 2 });
  assert.deepEqual(result.test.questions, { value: 1, tickets: 2 });
  assert.deepEqual(result.test.manualGrants, { value: 1, tickets: 2 });
  assert.deepEqual(result.test.automaticGrants, { value: 1, tickets: 2 });
  assert.deepEqual(result.test.dependencyMs, { value: 15, tickets: 2 });
  assert.deepEqual(result.test.reworkRate, { value: 0.5, tickets: 2 });
  assert.deepEqual(result.test.invalidated, { value: 1, tickets: 2 });
  for (const key of ["questions", "controllerActions", "completionMs", "manualGrants", "automaticGrants",
    "dependencyMs", "reworkRate", "invalidated"]) {
    assert.deepEqual(result.standard[key], { value: null, tickets: 0 }, key);
  }
});

test("parallel estimate merges windows for each developer and excludes gaps and missing clocks", () => {
  const tasks = [
    ticket("a"), // 150..400
    ticket("second", { developerId: "a", firstDeliveredAt: 200, reportedAt: 450 }),
    ticket("b", { firstDeliveredAt: 350, reportedAt: 450 }),
    ticket("later", { firstDeliveredAt: 900, reportedAt: 1000, summarizedAt: 1000 }),
    ticket("bad-clock", { firstDeliveredAt: 400, reportedAt: 100, summarizedAt: 60 }),
    ticket("missing-delivery", { firstDeliveredAt: null }),
    ticket("elsewhere", { firstDeliveredAt: 450, reportedAt: 900, testMode: true }),
  ];
  const { standard, test: alternate } = modeComparison({ tasks }, "p", 1000);
  assert.deepEqual(standard.parallelShare, { value: 100 / 400, tickets: 4 });
  assert.deepEqual(standard.completionMs, { value: 500, tickets: 5 });
  assert.deepEqual(alternate.parallelShare, { value: 0, tickets: 1 });
});

test("summary path never expands archived fields or changes the source snapshot", () => {
  const archived = () => { throw Error("unexpected history lookup"); };
  const task = ticket("a"), job = { id: "j", projectId: "p", taskId: "a" };
  for (const field of ["verification", "reports", "reviews", "scheduleHistory", "controllerEvidence", "baseline"]) {
    Object.defineProperty(task, field, { get: archived, enumerable: true });
  }
  Object.defineProperty(job, "receipt", { get: archived, enumerable: true });
  const result = modeComparison({ tasks: [Object.freeze(task)], checkJobs: [Object.freeze(job)] }, "p");
  assert.deepEqual(result.standard.invalidated, { value: 0, tickets: 1 });
  assert.deepEqual(result.test.parallelShare, { value: null, tickets: 0 });
});

test("round cost includes superseded and stopped work while quality excludes ownership housekeeping",()=>{
  const a = ticket("a",{testMode:true,requirementId:"r",state:"superseded",scopePolicy:{allow:["api.ts"]},questions:[{scope:"developer",blocking:true}],
    controllerActions:[{command:"supersede"}]});
  const b = ticket("b",{testMode:true,requirementId:"r",state:"trial",controllerActions:[
    {command:"rework"},{command:"confirmForeignDirty"},{command:"resumeTask"}]});
  const c = ticket("c",{requirementId:"old",state:"abandoned",questions:[{scope:"developer"}]});
  const result = modeComparison({tasks:[a,b,c]}, "p",1000,[{taskId:"a",outcome:"failed",reason:"ownership",total:2,retries:1}]);
  assert.equal(result.test.completed,1);
  assert.equal(result.test.pending,0);
  assert.equal(result.test.scopeActivity.failures.value,2);
  assert.equal(result.test.totalQuestions.value,1);
  assert.equal(result.test.blockingQuestions.value,1);
  assert.equal(result.test.totalActions.value,4);
  assert.equal(result.test.reworkRate.value,0);
  assert.equal(result.test.scopeRepairs.value,1);
  assert.equal(result.test.replaced,1);
  assert.equal(result.standard.stopped,1);
  assert.equal(result.standard.totalQuestions.value,1);
  assert.equal(result.test.rounds[0].requirementId,"r");
  assert.equal(result.test.rounds[0].failures,2);
  assert.equal(result.test.rounds[0].checkFailures,null);
});
