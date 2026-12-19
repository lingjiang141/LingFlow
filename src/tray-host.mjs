import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pomodoro from "../desktop/pet-pomodoro.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const { restorePomodoro, phaseTitle } = pomodoro;

// While Electron owns a window it owns the clock as before. Otherwise the
// bridge uses the same persisted deadline, without starting a browser timer.
export function backgroundClock(file, notify) {
  let timer;
  function pause() { clearTimeout(timer); timer = undefined; }
  function resume() {
    pause();
    try {
      const settings = JSON.parse(readFileSync(file, "utf8"));
      const saved = settings.pomodoro;
      if (saved?.status !== "running" || !Number.isSafeInteger(saved.targetEndAt)) return;
      const now = Date.now();
      if (saved.targetEndAt <= now) {
        const { state, transitioned } = restorePomodoro(saved, now);
        settings.pomodoro = state;
        writeFileSync(file + ".clock.tmp", JSON.stringify(settings));
        renameSync(file + ".clock.tmp", file);
        const finished = phaseTitle(transitioned.finishedPhase);
        const next = phaseTitle(transitioned.nextPhase);
        notify(finished + "结束，今日专注 " + state.completedToday + " 轮。" +
          (transitioned.autoStarted ? "已自动进入" + next + "。" : "打开桌宠进入" + next + "。"), state.muted);
      }
      if (settings.pomodoro.status === "running")
        timer = setTimeout(resume, Math.min(2147483647, settings.pomodoro.targetEndAt - Date.now())).unref();
    } catch (error) {
      if (error.code !== "ENOENT") console.warn("LingFlow 番茄钟未能续接", error.code ?? error.name);
    }
  }
  return { resume, pause };
}

function desktopLauncher(dataDir) {
  const packaged = path.basename(root) === "app" && path.basename(path.dirname(root)) === "resources";
  const executable = packaged ? path.resolve(root, "../../LingFlow.exe") :
    path.join(root, "node_modules/electron/dist/electron.exe");
  if (!existsSync(executable)) return;
  return action => {
    const env = { ...process.env, LINGFLOW_DATA_DIR: dataDir };
    for (const name of ["ELECTRON_RUN_AS_NODE","LINGFLOW_SERVICE_OWNER","LINGFLOW_SERVICE_KEY"]) delete env[name];
    const args = packaged ? [] : [root];
    if (action === "pet") args.push("--lingflow-pet-only");
    const child = spawn(executable, args, { cwd: path.dirname(executable), env,
      detached: true, windowsHide: true, stdio: "ignore" });
    child.on("error", error => console.error("LingFlow 窗口启动失败", error.code));
    child.unref();
  };
}

// A single tray per authenticated bridge, independent of the lifetime of
// either window. No executable paths or commands come from an HTTP caller.
export function trayHost(dataDir, service, options = {}) {
  const binary = path.join(root, "dist/LingFlowTray.exe");
  const launch = options.launch ?? desktopLauncher(dataDir);
  let child, channel, starting, disposed = false, launchingUntil = 0, pending = [];
  let retryAfter = 0;
  const clock = backgroundClock(path.join(dataDir, "desktop", "pet.json"), (text, muted) => {
    if (child?.stdin.writable) child.stdin.write((muted ? "1" : "0") + text + "\n");
  });
  function hideTray() {
    clock.pause();
    launchingUntil = 0;
    pending = [];
    if (child) {
      const old = child;
      child = undefined;
      old.stdin.end("close\n");
      const reap = setTimeout(() => { if (old.exitCode == null && !old.signalCode) old.kill(); }, 1800).unref();
      old.once("exit", () => clearTimeout(reap));
    }
  }
  function command(action) {
    if (disposed) return;
    if (action === "quit" || action === "background") {
      hideTray();
      const res = channel;
      channel = undefined;
      res?.end("background\n");
      if (action === "quit" && service.owner === "desktop") void service.stop();
    } else if (action === "open" || action === "pet") {
      if (channel && !channel.destroyed) channel.write(action + "\n");
      else if (Date.now() < launchingUntil) {
        if (pending.length < 8) pending.push(action);
      } else {
        launchingUntil = Date.now() + 8000;
        pending = [];
        launch(action);
      }
    }
  }
  function start() {
    return new Promise(resolve => {
      const tray = child = (options.spawn ?? spawn)(binary, [path.join(root, "desktop/tray.ico")],
        { windowsHide:true, stdio:["pipe","pipe","ignore"] });
      let ready = false;
      const lines = createInterface({ input:tray.stdout });
      const deadline = setTimeout(() => {
        if (child === tray && !ready) { hideTray(); resolve(false); }
      }, 3500).unref();
      function lost() {
        clearTimeout(deadline);
        if (child === tray) {
          child = undefined;
          clock.pause();
          if (ready && !disposed) {
            // A running window falls back to its Electron tray. If both
            // windows are closed, try once to restore the native icon.
            if (channel) { channel.end(); channel = undefined; }
            else if (Date.now() >= retryAfter) {
              retryAfter = Date.now() + 60_000;
              void ensure().then(ok => { if (ok && !channel) clock.resume(); });
            }
          }
        }
        resolve(false);
      }
      tray.stdin.on("error", () => {});
      tray.once("error", lost);
      tray.once("exit", lost);
      lines.on("line", line => {
        if (child !== tray || disposed) return;
        if (line === "ready") { ready = true; clearTimeout(deadline); resolve(true); }
        else if (ready) command(line);
      });
    });
  }
  function ensure() {
    if (disposed) return Promise.resolve(false);
    if (starting) return starting;
    if (child) return Promise.resolve(true);
    if (!options.spawn && (process.platform !== "win32" || !existsSync(binary) || !launch))
      return Promise.resolve(false);
    starting = start().catch(() => false).finally(() => { starting = undefined; });
    return starting;
  }
  return {
    get active() { return Boolean(child || starting); },
    async attach(res) {
      if (!await ensure() || disposed || res.destroyed || channel && !channel.destroyed) {
        if (!res.destroyed) { res.writeHead(503); res.end(); }
        return;
      }
      clock.pause();
      channel = res;
      launchingUntil = 0;
      res.on("close", () => {
        if (res !== channel) return;
        channel = undefined;
        if (!disposed && child) clock.resume();
      });
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.write("ready\n");
      for (const action of pending) command(action);
      pending = [];
    },
    close() {
      disposed = true;
      hideTray();
      channel?.end();
      channel = undefined;
    },
  };
}
