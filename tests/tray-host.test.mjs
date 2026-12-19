import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { backgroundClock, trayHost } from "../src/tray-host.mjs";
import { startServer } from "../src/server.mjs";
import { requestJson } from "../src/instance.mjs";

function scratch() {
  mkdirSync(".validation", { recursive: true });
  return mkdtempSync(path.resolve(".validation/tray-host-"));
}

function response() {
  return Object.assign(new EventEmitter(), {
    text: "",
    writeHead(status) { this.status = status; },
    write(s) { this.text += s; },
    end(s = "") { this.write(s); this.destroyed = true; this.emit("close"); },
  });
}

function setup(t, owner = "desktop", ready = true) {
  const children = [], launches = [];
  const stop = t.mock.fn();
  const host = trayHost(scratch(), { owner, stop }, {
    spawn() {
      const stream = new PassThrough();
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: stream,
        send: line => stream.write(line + "\n"),
        exit() { this.exitCode = 0; this.stdout.end(); this.emit("exit", 0); },
      });
      children.push(child);
      child.stdin.resume();
      child.stdin.once("end", () => child.exit());
      queueMicrotask(() => ready ? child.send("ready") : child.exit());
      return child;
    },
    launch: action => launches.push(action),
  });
  t.after(() => host.close());
  return { children, launches, stop, host };
}

test("native tray stays with the same bridge, reopens pet alone and hands queued actions to one desktop", async t => {
  const { host, children, launches, stop } = setup(t);
  const first = response();
  await host.attach(first);
  assert.equal(first.status, 200);
  assert.equal(host.active, true);
  const duplicate = response();
  await host.attach(duplicate);
  assert.equal(duplicate.status, 503);
  const [tray] = children;
  tray.send("open");
  tray.send("pet");
  tray.send("unexpected");
  assert.equal(first.text, "ready\nopen\npet\n");
  assert.deepEqual(launches, []);
  first.end();
  tray.send("pet");
  tray.send("open");
  assert.deepEqual(launches, ["pet"]);
  const next = response();
  await host.attach(next);
  assert.equal(children.length, 1);
  assert.equal(next.text, "ready\nopen\n");
  tray.send("background");
  assert.ok(next.destroyed);
  assert.match(next.text, /background\n$/);
  assert.equal(host.active, false);
  assert.equal(stop.mock.callCount(), 0);
  await host.attach(response());
  children[1].send("quit");
  assert.equal(stop.mock.callCount(), 1);
});

test("a desktop cannot stop the panel's service, and a missing tray leaves fallback available", async t => {
  const { host, children, stop } = setup(t, "panel");
  await host.attach(response());
  children[0].send("quit");
  assert.equal(stop.mock.callCount(), 0);
  const broken = setup(t, "desktop", false);
  const res = response();
  await broken.host.attach(res);
  assert.equal(res.status, 503);
  assert.equal(broken.host.active, false);
});

test("a tray failure falls back while a window is open and has a bounded restart while idle", async t => {
  const { host, children } = setup(t);
  const window = response();
  await host.attach(window);
  children[0].exit();
  assert.ok(window.destroyed);
  assert.equal(host.active, false);
  const next = response();
  await host.attach(next);
  next.end();
  children[1].exit();
  await tick();
  assert.equal(children.length, 3);
  children[2].exit();
  await tick();
  assert.equal(children.length, 3);
  assert.equal(host.active, false);
});

test("a background timer hands off, counts once, preserves preferences and honors automatic breaks", t => {
  const file = path.join(scratch(), "pet.json");
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const notify = t.mock.fn();
  const clock = backgroundClock(file, notify);
  t.after(clock.pause);
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const selection = { projectId: "keep", specKey: "cycle" };
  writeFileSync(file, JSON.stringify({ selection, x: 20, pomodoro: { status: "running",
    muted: true, targetEndAt: now + 500, autoAdvance: true, round: 3 } }));
  clock.resume();
  clock.pause();
  t.mock.timers.tick(600);
  assert.equal(notify.mock.callCount(), 0);
  clock.resume();
  clock.resume();
  assert.deepEqual(read().selection, selection);
  assert.equal(read().x, 20);
  assert.equal(read().pomodoro.phase, "longBreak");
  assert.equal(read().pomodoro.completedToday, 1);
  assert.equal(read().pomodoro.status, "running");
  assert.equal(notify.mock.callCount(), 1);
  assert.equal(notify.mock.calls[0].arguments[1], true);
  t.mock.timers.tick(15 * 60000);
  assert.equal(read().pomodoro.phase, "focus");
  assert.equal(read().pomodoro.completedToday, 1);
  assert.equal(notify.mock.callCount(), 2);
  writeFileSync(file, JSON.stringify({ pomodoro: { status: "paused", remainingMs: 40 } }));
  t.mock.timers.tick(30 * 60000);
  assert.equal(notify.mock.callCount(), 2);
});

test("desktop stream rejects the public UI and bridge credentials", async t => {
  const dataDir = scratch();
  const app = await startServer({ dataDir, port: 0,
    serviceControl: { key: "private-test-key", owner: "desktop", stop: assert.fail } });
  t.after(() => app.close());
  const config = JSON.parse(readFileSync(path.join(dataDir, "config.json")));
  for (const token of [undefined, config.uiToken, config.bridgeToken]) {
    assert.equal((await requestJson(app.port, "/api/service/desktop", { token })).status, 401);
  }
});
