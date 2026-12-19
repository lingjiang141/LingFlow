import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import path from "node:path";
import assert from "node:assert/strict";
import { readConfig } from "../src/config.mjs";
import { ensureService, probeInstance, requestJson } from "../src/instance.mjs";

const root = path.resolve(".validation", "tray-exit-" + Date.now());
mkdirSync(root, { recursive: true });
const env = { ...process.env, LINGFLOW_TRAY_EXIT_SMOKE_DIR: root };
delete env.ELECTRON_RUN_AS_NODE;
const dataDir = path.join(root, "data");
const config = readConfig(dataDir), socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
writeFileSync(config.path, JSON.stringify({ port, bridgeToken: config.bridgeToken, uiToken: config.uiToken }));
const native = process.argv.includes("--native");
async function launch(...args) {
  const child = spawn(path.resolve("node_modules/electron/dist/electron.exe"), [...(native ? [] : ["--disable-gpu"]), "desktop/tray-exit-smoke.cjs", ...args], {
    env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  const timer = setTimeout(() => child.kill(), 20000);
  try { assert.equal((await once(child, "exit"))[0], 0, errors); }
  finally { clearTimeout(timer); }
}
try {
  await launch(native ? "--native" : "--background-test");
  const background = JSON.parse(readFileSync(path.join(root, "background.json"), "utf8"));
  assert.equal(background.windows, 0);
  const probe = await probeInstance(port, { token: config.uiToken });
  assert.equal(probe.pid, background.pid);
  const heartbeat = await requestJson(port, "/api/bridge/heartbeat", { token: config.bridgeToken,
    body: { sessions: [{ id: "background-test", state: "idle", pending: 0, jobs: 0 }] } });
  assert.equal(heartbeat.status, 200, heartbeat.json.error);
  // The just-closed workbench may have cached a summary from before this heartbeat.
  const snapshot = await requestJson(port, "/api/ui/snapshot", { token: config.uiToken, body: {} });
  const role = snapshot.json.roles.find(item => item.id === background.roleId);
  assert.ok(role.enabled && role.connected);
  if (native) {
    assert.equal(probe.trayActive, true);
    const service = await ensureService({ dataDir, owner: "desktop" });
    assert.equal(service.pid, background.pid);
    await service.stopIfOwned();
    assert.equal((await probeInstance(port)).running, false);
    console.log(JSON.stringify({ native: true, released: true, backgroundHeartbeat: true, evidence: root }));
  } else await verifyFallback(background);
} finally {
  if ((await probeInstance(port, { token: config.uiToken })).authorized)
    await (await ensureService({ dataDir, owner: "desktop" })).stop?.();
}

async function verifyFallback(background) {
  await launch("--timer-test");
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "timer.json"), "utf8")), { status: "completed", windows: 0 });
  await launch();
  const result = JSON.parse(readFileSync(path.join(root, "result.json"), "utf8"));
  assert.equal(result.pid, background.pid);
  assert.ok(result.elapsedMs < 3000, "Tray quit must release an incomplete HTTP upload");
  assert.equal(result.windowsRemaining, 0);
  assert.equal(result.trayDestroyed, true);
  assert.equal((await probeInstance(port)).running, false);
  console.log(JSON.stringify({ ...result, reopened: background.reopened, backgroundHeartbeat: true, evidence: root }));
}
