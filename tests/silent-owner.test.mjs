import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers/evidence-fixture.mjs";

test("fresh idle heartbeat overrides a stale running flag without an open turn", async t => {
  const f = await fixture(t);
  f.store.change(s => {
    const member = s.roles.find(r => r.kind === "developer");
    member.connectedAt = Date.now();
    member.observation = { state: "running", at: member.connectedAt - 60000 };
  });
  const result = f.call("Lead", "resumeTask", { taskId: f.taskId, reason: "silent recovery" });
  assert.equal(result.previousOwnerState, "silent");
  assert.equal(f.store.read().tasks[0].state, "queued");
});

test("idle cannot preempt an open turn and resumes the original rework once after its confirmed end", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const now = Date.now(), turn = { id: "old", startedAt: now - 60000 };
  const beat = current => f.wf.heartbeat(f.roles.map(r => ({
    id: r.name, state: "idle", pending: 0, jobs: 0,
    ...(r.name === "Dev" && { telemetry: { turn: current } }),
  }))).deliveries.filter(w => w.sessionId === "Dev");
  f.store.change(s => {
    s.tasks[0].state = "rework";
    const member = s.roles.find(r => r.kind === "developer");
    member.connectedAt = now;
    member.observation = { state: "running", at: turn.startedAt, turn };
  });
  const args = { taskId: f.taskId, reason: "silent recovery" };
  const resume = () => f.call("Lead", "resumeTask", args, "recover-once");
  const before = f.store.read().tasks[0];
  assert.ok(before.deliveredAt);
  assert.throws(resume, /running-turn/);
  assert.deepEqual(f.store.read().tasks[0], before);
  assert.deepEqual(beat(turn), []);
  assert.throws(resume, /running-turn/);

  const ended = { ...turn, endedAt: Date.now(), outcome: "ended" };
  assert.deepEqual(beat(ended), []);
  const result = resume();
  assert.equal(result.recoveredBy, "resume");
  assert.equal(result.previousOwnerState, "silent");
  assert.deepEqual(resume(), result);
  const deliveries = beat(ended);
  assert.equal(deliveries.length, 1);
  const [wake] = deliveries;
  assert.equal(f.wf.acknowledge(wake.id, "Dev", "dsh", { generation: wake.generation }).state, "stored");
  assert.deepEqual(resume(), result);
  assert.deepEqual(beat(ended), []);
  const task = f.store.read().tasks[0];
  assert.equal(task.state, "rework");
  assert.equal(task.assignee, before.assignee);
  assert.ok(task.deliveredAt);
  assert.deepEqual(task.baseline, before.baseline);
  assert.equal(task.scheduleHistory.filter(h => h.resumed).length, 1);
});

test("busy recovery errors identify running turn, queued input or background job",async t=>{
  for(const [field,value,pattern] of [["state","running",/回合/],["pending",1,/排队输入/],["jobs",1,/后台作业/]]){
    const f=await fixture(t);f.store.change(s=>{s.roles.find(r=>r.kind==="developer")[field]=value;});
    assert.throws(()=>f.call("Lead","resumeTask",{taskId:f.taskId,reason:"retry"}),pattern);
  }
});

test("silent delivered task can redeliver and list exposes growing silence",async t=>{
  const f=await fixture(t);const now=Date.now();
  f.store.change(s=>{s.tasks[0].state="rework";s.tasks[0].deliveredAt=now-700000;});
  const sessions=f.roles.map(r=>({id:r.name,state:"idle",pending:0,jobs:0}));
  f.wf.heartbeat(sessions,now);
  for(let elapsed=10000;elapsed<=610000;elapsed+=10000)f.wf.heartbeat(sessions,now+elapsed);
  const task=f.call("Lead","list").tasks.find(t=>t.id===f.taskId);
  assert.ok(task.ownerSilentForMs>=600000);assert.ok(task.lastHeartbeatAt);assert.equal(task.ownerState,"silent");
  assert.ok(f.store.read().notices.some(n=>n.taskId===f.taskId&&n.key.startsWith("owner-silent:")));
  for(const command of ["reviseSchedule","rework"]) {
    assert.throws(()=>f.call("Lead",command,{taskId:f.taskId,reason:"recover"}),/成员已静默.*resumeTask.*yieldForSchedule/);
  }
  const result=f.call("Lead","redeliver",{taskId:f.taskId});assert.equal(result.recoveredBy,"resume");
});

test("a developer waiting for the lead's answer does not become silent", async t => {
  const f = await fixture(t);
  const now = Date.now();
  f.store.change(s => { s.tasks[0].deliveredAt = now - 1000; });
  const question = f.call("Dev", "question", { taskId: f.taskId, text: "等待主控决定范围", blocking: true });
  const sessions = f.roles.map(r => ({ id: r.name, state: "idle", pending: 0, jobs: 0,
    ...(r.kind === "controller" && { state: "running" }) }));
  for (let elapsed = 1000; elapsed <= 611000; elapsed += 10000) f.wf.heartbeat(sessions, now + elapsed);
  const task = f.store.read().tasks[0];
  assert.notEqual(task.deliveryIssue?.reason, "member-silent");
  assert.equal(task.ownerState, "waiting-controller");
  assert.ok(!f.store.read().notices.some(n => n.taskId === f.taskId && n.key.startsWith("owner-silent:")));
  assert.ok(f.store.read().notices.some(n => n.key === "question:" + question.questionId && !n.readAt));
});

test("a current blocked report clears an old silent alert and remains visible to the lead", async t => {
  const f = await fixture(t);
  const now = Date.now();
  f.store.change(s => {
    const task = s.tasks[0];
    task.deliveredAt = now - 610000;
    task.ownerSilentSince = task.deliveredAt;
    task.deliveryIssue = { reason: "member-silent", at: now - 100, detail: "旧静默告警" };
    const lead = s.roles.find(role => role.kind === "controller");
    f.wf.notice(s, lead.id, `owner-silent:${task.id}:0`, "旧静默告警", task.id);
  });
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"]
    .map(name => [name, { state: "unverified", evidence: "等待主控解除阻塞" }]));
  const report = f.call("Dev", "report", { taskId: f.taskId, outcome: "blocked", summary: "等待决策",
    blocker: "需要主控确认依赖", dimensions });
  assert.equal(report.outcome, "blocked");
  const sessions = f.roles.map(r => ({ id: r.name, state: "idle", pending: 0, jobs: 0 }));
  const { deliveries } = f.wf.heartbeat(sessions, Date.now() + 30000);
  const state = f.store.read();
  assert.equal(state.tasks[0].deliveryIssue, undefined);
  const lead = f.roles.find(role => role.kind === "controller");
  const notice = state.notices.find(item => item.key === "report-blocked:" + report.reportId);
  const wake = deliveries.find(item => item.roleId === lead.id);
  assert.ok(wake?.payloadNoticeIds.includes(notice.id));
  assert.ok(!wake.payloadNoticeIds.some(id => state.notices.find(item => item.id === id)?.key.startsWith("owner-silent:")));
});

test("unknown telemetry, stale heartbeat and a live turn never become a silent override",async t=>{
  const f=await fixture(t);
  const memberId=f.roles.find(r=>r.kind==="developer").id;
  f.store.change(s=>{s.roles.find(r=>r.id===memberId).jobs=null;});
  assert.throws(()=>f.call("Lead","resumeTask",{taskId:f.taskId,reason:"recover"}),/未知/);
  f.store.change(s=>{const m=s.roles.find(r=>r.id===memberId);m.jobs=0;m.connectedAt=Date.now()-60000;});
  assert.throws(()=>f.call("Lead","resumeTask",{taskId:f.taskId,reason:"recover"}),/心跳过期/);
  f.store.change(s=>{const m=s.roles.find(r=>r.id===memberId);m.connectedAt=Date.now();m.observation={state:"running",at:m.connectedAt+1};});
  assert.throws(()=>f.call("Lead","resumeTask",{taskId:f.taskId,reason:"recover"}),/进行中的回合/);
});

test("recovered ticket still fails normal admission when baseline drifted",async t=>{
  const f=await fixture(t);f.store.change(s=>{s.tasks[0].deliveredAt=Date.now();});
  f.put("implementation.cjs","module.exports = 'in-flight commit';");f.git("add","implementation.cjs");
  f.git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","drift");
  assert.throws(() => f.call("Lead","resumeTask",{taskId:f.taskId,reason:"recover"}), /冻结范围.*implementation/);
  assert.equal(f.store.read().tasks[0].state,"assigned");
});

test("inspect bounds a large baseline, with explicit paging and no persisted truncation",async t=>{
  const f=await fixture(t);f.store.change(s=>{s.tasks[0].baseline.other=Array.from({length:7000},(_,i)=>["outside/"+i+".txt","a".repeat(64)]);});
  const result=f.call("Lead","inspect",{taskId:f.taskId});
  assert.equal(result.truncated,true);assert.ok(result.totalBytes>200000);
  assert.ok(Buffer.byteLength(JSON.stringify(result))<=200000);
  const page=f.call("Lead","inspect",{taskId:f.taskId,section:"baseline.other",offset:500,limit:20});
  assert.equal(page.items.length,20);assert.equal(page.offset,500);assert.equal(page.total,7000);
  assert.equal(f.store.read().tasks[0].baseline.other.length,7000);
});
