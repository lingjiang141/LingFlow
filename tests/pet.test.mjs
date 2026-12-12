import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { petProgress } from "../ui/pet-model.js";
import { chooseIdle, playbackFrame, pomodoroMood } from "../desktop/pet/animation-policy.js";
import { displayFrames } from "../desktop/pet/animator.js";
import { subjectBounds } from "../desktop/pet/subject-scale.js";
const require = createRequire(import.meta.url);
const { fitBounds, aroundCenter } = require("../desktop/pet-geometry.cjs");
const { createPetAssets } = require("../desktop/pet-assets.cjs");
const { normalizePomodoro, pomodoroSnapshot, pomodoroCommand, localDateKey } = require("../desktop/pet-pomodoro.cjs");

test("decoded pet sheets fit display density and the bitmap budget at whole-frame boundaries", () => {
  const source = { frameWidth: 640, frameHeight: 360, columns: 8, rows: 15 };
  assert.deepEqual(displayFrames(source, 1), { frameWidth: 320, frameHeight: 180 });
  for (const density of [1.25, 1.5, 2, 3]) {
    const { frameWidth, frameHeight } = displayFrames(source, density);
    assert.ok(Number.isInteger(frameWidth) && Number.isInteger(frameHeight));
    assert.ok(frameWidth >= 320 && frameHeight >= 180);
    assert.ok(frameWidth * frameHeight * source.columns * source.rows * 4 <= 32 * 1024 ** 2);
  }
  assert.deepEqual(displayFrames({ frameWidth: 64, frameHeight: 45, columns: 1, rows: 1 }, 2), { frameWidth: 64, frameHeight: 45 });
});

test("pet follows selected spec, keeps clockwise buckets and excludes retired tickets from progress", () => {
  const tasks = ["accepted", "ready", "trial", "assigned", "reviewing", "queued", "paused", "superseded"].map((state, index) => ({
    id: String(index), projectId: "p", ticketKey: "R-" + index, state, title: state, description: "票面概述",
    sources: { spec: { file: "spec.md", digest: "v2" } },
  }));
  const snapshot = { projects: [{ id: "p", name: "项目" }], tasks: [{ ...tasks[0], id: "old", sources: { spec: { file: "previous/spec.md", digest: "v1" } } }, ...tasks] };
  const view = petProgress(snapshot, { projectId: "p", specKey: "current" });
  assert.equal(view.total, 7); assert.equal(view.completed, 3); assert.equal(view.accepted, 1); assert.equal(view.percent, 43);
  assert.deepEqual(view.groups.map(group => [group.id, group.tickets.length]), [["closed", 4], ["active", 2], ["waiting", 2]]);
  assert.equal(petProgress(snapshot, { projectId: "p", specKey: JSON.stringify(["previous/spec.md", "v1"]) }).total, 1);
  assert.equal(petProgress({ projects: [], tasks: [] }).spec, null);
  const unregistered = petProgress({ projects: snapshot.projects, tasks: [{ ...tasks[0], sources: undefined }] });
  assert.equal(unregistered.total, 0, "Unregistered legacy tasks must not masquerade as the current Spec");
  assert.equal(petProgress({projects:snapshot.projects,tasks:[{...tasks[0],sources:undefined}]},
    {projectId:'p',specKey:'all'}).total,1,"Only the explicit whole-project view includes unregistered tasks");
});

test("each idle action completes exactly two loops; viewing loops coding continuously", () => {
  const animation = { frameCount: 120, fps: 12 };
  assert.deepEqual(playbackFrame(animation, 9999, false), { frame: 119, loops: 0, finished: false });
  assert.deepEqual(playbackFrame(animation, 10000, false), { frame: 0, loops: 1, finished: false });
  assert.deepEqual(playbackFrame(animation, 20000, false), { frame: 119, loops: 2, finished: true });
  assert.deepEqual(playbackFrame(animation, 20000, true), { frame: 0, loops: 2, finished: false });
  const { catalog } = createPetAssets(".validation/pet-cache-test");
  for (const character of catalog.characters) {
    for (const value of [0, .2, .5, .9, .999999]) {
      const action = chooseIdle(character, character.idle, () => value);
      assert.notEqual(action.id, character.coding); assert.notEqual(action.id, character.idle);
    }
  }
});

test("pet puts abandoned tickets below released scopes and excludes them from progress", () => {
  const entries = [[2,'abandoned'],[12,'assigned'],[3,'reviewing'],[10,'assigned'],[4,'rework'],
    [22,'trial'],[21,'trial'],[1,'accepted'],[5,'ready'],[0,'superseded'],[6,'abandoned'],[8,'queued'],[7,'queued'],[20,'paused']];
  const tasks=entries.map(([number,state])=>({id:String(number),ticketKey:'R36-'+number,projectId:'p',title:state,state,
    ...([6,20].includes(number)&&{releasedScope:{reason:'retired'}}),sources:{spec:{file:'spec.md',digest:'v1'}}}));
  const snapshot={projects:[{id:'p',name:'Project'}],tasks};
  const view=petProgress(snapshot,{projectId:'p'});
  const ids=group=>view.groups.find(g=>g.id===group).tickets.map(t=>Number(t.id));
  assert.deepEqual(ids('active'),[10,12,3,4]);
  assert.deepEqual(ids('closed'),[21,22,1,5,0,20,2,6]);
  assert.deepEqual(ids('waiting'),[7,8]);
  assert.deepEqual(view.groups[0].tickets.slice(-3).map(ticket=>ticket.label),['范围已释放','已放弃','已放弃']);
  assert.deepEqual([view.total,view.completed,view.accepted,view.percent],[10,4,1,40]);
  assert.deepEqual(tasks.map(t=>Number(t.id)),entries.map(([number])=>number),'Sorting does not reorder stored tasks');
});

test("pet defaults to the whole Spec cycle and can switch back to one frozen revision", () => {
  const tasks=Array.from({length:8},(_,i)=>({id:String(i),projectId:'p',ticketKey:'R36-'+(i+1),
    state:i<5?'accepted':'assigned',title:'Ticket '+i,sources:{spec:{file:'round/spec.md',digest:i<5?'v1':i<7?'v2':'v3'}}}));
  tasks.unshift({...tasks[0],id:'old',sources:{spec:{file:'previous/spec.md',digest:'old'}}});
  const snapshot={projects:[{id:'p',name:'Project'}],tasks};
  const view=petProgress(snapshot,{projectId:'p',specKey:'current'});
  assert.equal(view.total,8);assert.equal(view.completed,5);assert.equal(view.percent,63);
  assert.equal(view.spec.kind,'cycle');assert.equal(view.cycles.length,2);
  assert.equal(petProgress(snapshot,{projectId:'p',specKey:JSON.stringify(['round/spec.md','v2'])}).total,2);
});

test("subject scale ignores isolated effects and tracks the character rather than the full frame", () => {
  const pixels = new Uint8ClampedArray(100 * 100 * 4);
  for (let y = 20; y < 80; y++) for (let x = 40; x < 60; x++) pixels[(y * 100 + x) * 4 + 3] = 255;
  const before = subjectBounds(pixels, 100, 100, 100, 1, 1);
  for (let x = 0; x < 100; x++) pixels[x * 4 + 3] = 90;
  pixels[3] = 255;
  const after = subjectBounds(pixels, 100, 100, 100, 1, 1);
  assert.ok(Math.abs(before.height - after.height) <= 1);
  assert.equal(before.centerX, after.centerX);

  const withProp = new Uint8ClampedArray(pixels);
  for (let y = 25; y < 55; y++) for (let x = 80; x < 95; x++) withProp[(y * 100 + x) * 4 + 3] = 255;
  const propBounds = subjectBounds(withProp, 100, 100, 100, 1, 1);
  assert.equal(propBounds.centerX, before.centerX);
});

test("pet stays reachable at display edges and after a monitor disappears", () => {
  const area = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(fitBounds({ x: -3000, y: 1000, width: 184, height: 184 }, area), { x: -1920, y: 856, width: 184, height: 184 });
  const expanded = aroundCenter({ x: -184, y: 800, width: 184, height: 184 }, 760, 640, area);
  assert.equal(expanded.x, -760); assert.equal(expanded.y, 400);
  assert.deepEqual(fitBounds({ x: 10000, y: 10000, width: 760, height: 640 }, { x: 0, y: 0, width: 640, height: 480 }), { x: 0, y: 0, width: 640, height: 480 });
});

test("every enabled character has verified offline and normalized assets", async () => {
  const assets = createPetAssets(".validation/pet-cache-test");
  assert.deepEqual(assets.catalog.characters.map(character => character.id), ["dsh", "claude", "gpt", "gemini", "grok", "qwen", "glm", "kimi"]);
  assert.equal(assets.catalog.characters.reduce((count, character) => count + character.animations.length, 0), 1040);
  const dsh = assets.catalog.characters.find(character => character.id === "dsh");
  assert.equal(dsh.animations.length, 268);
  assert.equal(dsh.animations.find(anim => anim.id === "工作加班")?.referenceHeight, 244);
  assert.equal(dsh.animations.find(anim => anim.id === "缝扣子")?.referenceHeight, 344);
  for (const character of assets.catalog.characters) {
    assert.ok(character.referenceHeight > 0);
    for (const anim of character.animations) {
      const result = await assets.image(character.id, anim.id);
      assert.equal(result.bytes.length, result.animation.size);
      assert.ok(result.animation.frameCount > 0 && result.animation.fps > 0);
    }
  }
  await assert.rejects(assets.image("../", "unknown"), /未知/);
});

test("pet includes planned tickets in total denominator and places them into waiting", () => {
  const tasks = [
    { id: "1", projectId: "p", ticketKey: "R35-01", state: "accepted", title: "已验收票", sources: { spec: { file: "spec.md", digest: "v1" } } },
    { id: "2", projectId: "p", ticketKey: "R35-02", state: "assigned", title: "开发中票", sources: { spec: { file: "spec.md", digest: "v1" } } },
  ];
  const plannedTickets = [
    { key: "R35-03", projectId: "p", requirementId: "req1", title: "待派发规划票", risk: "medium", dependsOn: ["R35-02"], specSource: { file: "spec.md", digest: "v1" }, requirementClosed: false },
    { key: "R35-04", projectId: "p", requirementId: "req2", title: "遗留收口规划票", risk: "low", dependsOn: [], specSource: { file: "spec.md", digest: "v1" }, requirementClosed: true },
  ];
  const view = petProgress({ projects: [{ id: "p", name: "项目" }], tasks, plannedTickets }, { projectId: "p", specKey: "current" });
  assert.equal(view.total, 4);
  assert.equal(view.completed, 1);
  assert.equal(view.accepted, 1);
  assert.equal(view.percent, 25);
  assert.equal(view.plannedCount, 2);
  const oneEach = petProgress({ projects: [{ id: "p", name: "项目" }], tasks, plannedTickets: [plannedTickets[0]] }, { projectId: "p", specKey: "current" });
  assert.deepEqual([oneEach.completed, oneEach.total, oneEach.percent], [1, 3, 33]);
  const fourPlanned = petProgress({
    projects: [{ id: "p", name: "项目" }],
    tasks,
    plannedTickets: Array.from({ length: 4 }, (_, i) => ({ ...plannedTickets[0], key: `R35-0${i + 3}` })),
  }, { projectId: "p", specKey: "current" });
  assert.deepEqual([fourPlanned.completed, fourPlanned.total, fourPlanned.percent], [1, 6, 17]);
  const waiting = view.groups.find(g => g.id === "waiting").tickets;
  assert.equal(waiting.length, 2);
  assert.deepEqual(waiting.map(t => [t.key, t.state, t.label, t.planned]), [
    ["R35-03", "planned", "已规划 · 待派发", true],
    ["R35-04", "planned", "该需求已收口 · 未派发", true],
  ]);
});

test("pomodoro state handles start/pause/resume, daily rollover, 4-round long break, and mood selection", () => {
  const day1 = new Date(2026, 11, 1, 9, 0, 0).getTime();
  let state = normalizePomodoro({}, day1);
  assert.equal(state.visible, false);
  assert.equal(state.status, "idle");
  assert.equal(state.phase, "focus");
  assert.equal(pomodoroSnapshot(state, day1).clock, "25:00");

  ({ state } = pomodoroCommand(state, { type: "visible", visible: true }, day1));
  assert.equal(state.visible, true);

  ({ state } = pomodoroCommand(state, { type: "configure", focusMinutes: 15 }, day1));
  assert.equal(pomodoroSnapshot(state, day1).clock, "15:00");

  ({ state } = pomodoroCommand(state, { type: "toggle" }, day1));
  assert.equal(state.status, "running");
  assert.equal(pomodoroMood(state), "focus");

  ({ state } = pomodoroCommand(state, { type: "visible", visible: false }, day1 + 60000));
  assert.equal(state.visible, false);
  assert.equal(state.status, "paused", "Hiding pomodoro pauses an active countdown");
  ({ state } = pomodoroCommand(state, { type: "visible", visible: true }, day1 + 60000));
  assert.equal(state.visible, true);
  ({ state } = pomodoroCommand(state, { type: "toggle" }, day1 + 60000));
  assert.equal(state.status, "running");

  ({ state } = pomodoroCommand(state, { type: "toggle" }, day1 + 5 * 60000));
  assert.equal(state.status, "paused");
  assert.equal(pomodoroSnapshot(state, day1 + 10 * 60000).clock, "10:00");
  assert.equal(pomodoroMood(state), null);

  ({ state } = pomodoroCommand(state, { type: "toggle" }, day1 + 10 * 60000));
  assert.equal(state.status, "running");

  const done = pomodoroCommand(state, { type: "tick" }, day1 + 20 * 60000);
  state = done.state;
  assert.equal(done.transitioned.finishedPhase, "focus");
  assert.equal(done.transitioned.nextPhase, "shortBreak");
  assert.equal(state.status, "completed");
  assert.equal(state.phase, "shortBreak");
  assert.equal(state.completedToday, 1);

  ({ state } = pomodoroCommand(state, { type: "start" }, day1 + 21 * 60000));
  assert.equal(pomodoroMood(state), "break");
  ({ state } = pomodoroCommand(state, { type: "tick" }, day1 + 26 * 60000));
  assert.equal(state.phase, "focus");

  // Complete rounds 2, 3, 4 -> 4th focus completion schedules longBreak
  for (let round = 2; round <= 4; round++) {
    ({ state } = pomodoroCommand(state, { type: "start" }, day1 + round * 3600000));
    const end = pomodoroCommand(state, { type: "tick" }, day1 + round * 3600000 + 20 * 60000);
    state = end.state;
    assert.equal(state.phase, round === 4 ? "longBreak" : "shortBreak");
    if (round < 4) ({ state } = pomodoroCommand(state, { type: "skip" }, day1 + round * 3600000 + 21 * 60000));
  }
  assert.equal(pomodoroSnapshot(state, day1 + 5 * 3600000).cycleDone, 4);

  // Next calendar day resets completedToday while keeping preferences
  const day2 = new Date(2026, 11, 2, 8, 0, 0).getTime();
  const rolled = normalizePomodoro(state, day2);
  assert.equal(rolled.date, localDateKey(day2));
  assert.equal(rolled.completedToday, 0);
  assert.equal(rolled.focusMinutes, 15);

  const { catalog } = createPetAssets(".validation/pet-cache-test");
  for (const character of catalog.characters) {
    const focusClip = chooseIdle(character, character.idle, () => 0.3, false, "focus");
    const breakClip = chooseIdle(character, character.idle, () => 0.3, false, "break");
    assert.notEqual(focusClip.id, character.coding);
    assert.notEqual(breakClip.id, character.coding);
  }
});
