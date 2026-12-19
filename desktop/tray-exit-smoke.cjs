const { app, BrowserWindow } = require("electron");
const { connect } = require("node:net");
const { once } = require("node:events");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const assert = require("node:assert/strict");
const { installDesktopLifecycle, desktopStartup } = require("./lifecycle.cjs");
const root = process.env.LINGFLOW_TRAY_EXIT_SMOKE_DIR;
if (!root) throw Error("Use scripts/tray-exit-smoke.mjs");
app.setPath("userData", path.join(root, "profile"));
const native = process.argv.includes("--native");
const beforeStart = native && desktopStartup();
app.whenReady().then(async () => {
  const { ensureService, requestJson } = await import(pathToFileURL(path.join(__dirname, "../src/instance.mjs")));
  const dataDir = path.join(root, "data");
  const runtime = await ensureService({ dataDir, owner: "desktop", beforeStart });
  assert.equal(runtime.owner, "desktop");
  const directory = path.join(root, "pet"), timed = process.argv.includes("--timer-test");
  const background = native || process.argv.includes("--background-test");
  let instance;
  const nativeDisconnect = native && await runtime.connectDesktop(action => instance.command(action));
  if (native) assert.equal(typeof nativeDisconnect, "function", "Build the native tray first and run with Windows Explorer");
  const preferences = path.join(directory, "pet.json");
  if (timed) {
    process.env.LINGFLOW_PET_SMOKE_DIR = root;
    mkdirSync(directory, { recursive: true });
    writeFileSync(preferences, JSON.stringify({ pomodoro: { visible: true, status: "running", targetEndAt: Date.now() + 1500 } }));
  }
  let loaded;
  const lifecycle = instance = installDesktopLifecycle(() => {
    const window = new BrowserWindow({ show: false });
    if (background) loaded = window.loadURL(runtime.origin + "/#" + runtime.uiToken);
    return window;
  }, runtime, { nativeDisconnect, petOptions: { directory: native ? path.join(dataDir, "desktop") : directory } });
  async function closeToTray(window) {
    const closed = once(app, "window-all-closed");
    window.close();
    await closed;
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(window.isDestroyed() && !BrowserWindow.getAllWindows().length);
    assert.ok(!lifecycle.tray.isDestroyed() && !lifecycle.pet.window);
  }
  assert.ok(!lifecycle.pet.window);
  if (timed) {
    await closeToTray(lifecycle.openWorkbench());
    const deadline = Date.now() + 5000;
    while (lifecycle.pet.timerRunning && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(!lifecycle.tray.isDestroyed());
    writeFileSync(path.join(root, "timer.json"), JSON.stringify({
      status: JSON.parse(readFileSync(preferences, "utf8")).pomodoro.status, windows: BrowserWindow.getAllWindows().length,
    }));
    lifecycle.menu.getMenuItemById("background").click();
    return;
  }
  if (background) {
    await loaded;
    const call = async (command, args) => {
      const reply = await requestJson(runtime.port, "/api/ui/call", { token: runtime.uiToken, body: { command, args, operationId: "test-" + command } });
      assert.equal(reply.status, 200, reply.json.error);
      return reply.json;
    };
    const project = await call("createProject", { name: "关闭窗口保留桥接", root });
    const role = await call("addRole", { projectId: project.id, kind: "developer", name: "开发" });
    const request = await requestJson(runtime.port, "/api/bridge/request", { token: runtime.bridgeToken, body: { roleId: role.id, sessionId: "background-test", cwd: root } });
    await call("confirmBinding", { requestId: request.json.id });
    await call("enable", { roleId: role.id, enabled: true });
    if (native) {
      assert.equal(lifecycle.tray, undefined);
      const window = lifecycle.openWorkbench();
      await window.webContents.executeJavaScript("document.getElementById('fields').innerHTML='<textarea>draft</textarea>'; document.getElementById('modal').showModal()");
      window.minimize();
      await new Promise(resolve => setTimeout(resolve, 350));
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('#fields textarea').value"), "draft");
      window.restore();
      await window.webContents.executeJavaScript("document.getElementById('modal').close()");
      app.once("will-quit", () => writeFileSync(path.join(root, "background.json"), JSON.stringify({
        pid: runtime.pid, roleId: role.id, windows: BrowserWindow.getAllWindows().length,
      })));
      window.minimize();
      return;
    }
    async function verifyReopen(lastWindow, open) {
      await closeToTray(lastWindow);
      open();
      await loaded;
      const [workbench] = BrowserWindow.getAllWindows();
      assert.ok(workbench?.isVisible());
      assert.equal(new URL(workbench.webContents.getURL()).origin, runtime.origin);
      assert.equal(await workbench.webContents.executeJavaScript("Boolean(document.getElementById('projects'))"), true);
      lifecycle.tray.emit("double-click");
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      return workbench.webContents.id;
    }
    const byClick = await verifyReopen(lifecycle.openWorkbench(), () => lifecycle.tray.emit("click"));
    await lifecycle.pet.show();
    const workbench = lifecycle.openWorkbench(), closed = once(workbench, "closed");
    workbench.close();
    await closed;
    assert.ok(lifecycle.pet.window.isVisible());
    const byMenu = await verifyReopen(lifecycle.pet.window, () => lifecycle.menu.getMenuItemById("open").click());
    assert.notEqual(byClick, byMenu);
    await closeToTray(lifecycle.openWorkbench());
    app.once("will-quit", () => writeFileSync(path.join(root, "background.json"), JSON.stringify({
      pid: runtime.pid, roleId: role.id, windows: BrowserWindow.getAllWindows().length, reopened: { byClick, byMenu },
    })));
    lifecycle.menu.getMenuItemById("background").click();
    return;
  }
  const denied = await requestJson(runtime.port, "/api/service/stop", { token: runtime.uiToken });
  assert.equal(denied.status, 401);
  const socket = connect(runtime.port, "127.0.0.1");
  socket.on("error", () => {});
  await once(socket, "connect");
  socket.write(`POST /api/ui/snapshot HTTP/1.1\r\nHost: 127.0.0.1:${runtime.port}\r\nAuthorization: Bearer ${runtime.uiToken}\r\nContent-Length: 1000\r\n\r\n{`);
  const started = Date.now();
  app.once("will-quit", () => {
    const result = {
      elapsedMs: Date.now() - started,
      port: runtime.port,
      windowsRemaining: BrowserWindow.getAllWindows().length,
      trayDestroyed: lifecycle.tray.isDestroyed(),
      pid: runtime.pid,
    };
    writeFileSync(path.join(root, "result.json"), JSON.stringify(result, null, 2));
  });
  lifecycle.menu.getMenuItemById("quit").click();
  lifecycle.menu.getMenuItemById("quit").click();
}).catch(error => { console.error(error); app.exit(1); });
