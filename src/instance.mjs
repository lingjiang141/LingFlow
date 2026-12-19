import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir, readConfig } from "./config.mjs";

/**
 * One LingFlow service per data directory.
 *
 * The desktop window used to start the service inside its own Electron main
 * process, so any second entrance (the DSH sidebar) could only collide on the
 * port. Everything now goes through `ensureService`: probe the shared port,
 * attach when a compatible instance answers, otherwise start a detached service
 * that both entrances talk to. Exactly one workflow loop therefore owns
 * delivery, surveillance and background checks, which is what makes duplicate
 * wake cards impossible.
 */

export const SERVER_ENTRY = fileURLToPath(new URL("./server.mjs", import.meta.url));
const PID_FILE = "panel-service.json";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Minimal JSON client: loopback only, short timeouts, no keep-alive pool. */
export function requestJson(
  port,
  route,
  { method = "POST", token, body, timeoutMs = 2500 } = {},
) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    };
    if (token) headers.Authorization = "Bearer " + token;
    const request = http.request(
      { host: "127.0.0.1", port, path: route, method, headers, timeout: timeoutMs },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          let json;
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch {
            json = { error: "响应不是 JSON：" + raw.slice(0, 200) };
          }
          resolve({ status: response.statusCode ?? 0, json });
        });
      },
    );
    request.on("timeout", () =>
      request.destroy(Error("连接 LingFlow 服务超时（端口 " + port + "）")),
    );
    request.on("error", reject);
    request.end(payload);
  });
}

/** Identify the instance on a port without trusting anything but its own hello. */
export async function probeInstance(port, { token, timeoutMs = 900 } = {}) {
  try {
    const { status, json } = await requestJson(port, "/api/ui/hello", {
      method: "GET",
      token,
      timeoutMs,
    });
    if (status === 503 && json?.error === "LingFlow 正在启动") return { running: false, starting: true };
    if (status !== 200 || json?.app !== "lingflow") return { running: false };
    return {
      running: true,
      app: "lingflow",
      port,
      authorized: json.authorized === true,
      pid: json.pid ?? null,
      ...(json.trayActive && { trayActive: true }),
      startedAt: json.startedAt ?? null,
      version: json.version ?? null,
    };
  } catch {
    return { running: false };
  }
}

const pidPath = (dataDir) => path.join(dataDir, PID_FILE);

function readPidFile(dataDir) {
  try {
    return JSON.parse(readFileSync(pidPath(dataDir), "utf8"));
  } catch {
    return null;
  }
}

export function registerService(dataDir, record) {
  const target = pidPath(dataDir), temporary = target + "." + process.pid + ".tmp";
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, target);
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The detached service is a plain Node process; Electron hosts run it as node. */
function spawnService(dataDir, port, owner) {
  const electron = Boolean(process.versions.electron);
  const command = process.env.LINGFLOW_NODE || process.execPath;
  const env = {
    ...process.env,
    LINGFLOW_DATA_DIR: dataDir,
    LINGFLOW_SERVICE_OWNER: owner,
    LINGFLOW_SERVICE_KEY: randomBytes(32).toString("hex"),
    ...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
  // The child outlives both entrances on purpose: closing a window must not
  // kill delivery, and a later LingFlow release is picked up by restarting it.
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  const child = spawn(command, [SERVER_ENTRY, "--port", String(port)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env,
  });
  child.unref();
  return child;
}

function registration(dataDir, port, probe) {
  const record = readPidFile(dataDir);
  return probe.authorized && record?.port === port && record.pid === probe.pid &&
    record.startedAt === probe.startedAt && typeof record.key === "string" ? record : null;
}

async function stopRegistered(record) {
  const reply = await requestJson(record.port, "/api/service/stop", { token: record.key });
  if (reply.status !== 200) throw Error("无法停止已登记的 LingFlow 服务");
  const deadline = Date.now() + 12000;
  while (alive(record.pid)) {
    if (Date.now() >= deadline) throw Error("等待 LingFlow 服务退出超时");
    await sleep(80);
  }
}

// Only the confirmed desktop may subscribe to tray commands. Keep the private
// service key in this process, never in a renderer, command line or URL.
function connectDesktop(port, key, onCommand) {
  return new Promise(resolve => {
    let connected = false, closed = false;
    const request = http.request({ host: "127.0.0.1", port, path: "/api/service/desktop",
      method:"POST", agent:false, headers:{ Authorization:"Bearer " + key, "Content-Length":0 } });
    const deadline = setTimeout(() => request.destroy(), 5000);
    function disconnect() {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      if (connected) onCommand("disconnected");
      else resolve(null);
    }
    request.on("error", disconnect);
    request.on("close", disconnect);
    request.on("response", response => {
      if (response.statusCode !== 200) { response.resume(); disconnect(); return; }
      let buffer = "";
      response.setEncoding("utf8");
      response.on("error", disconnect);
      response.on("data", data => {
        buffer += data;
        let end;
        while (!closed && (end = buffer.indexOf("\n")) !== -1) {
          const action = buffer.slice(0,end);
          buffer = buffer.slice(end + 1);
          if (!connected && action === "ready") {
            connected = true;
            clearTimeout(deadline);
            resolve(() => { closed = true; request.destroy(); });
          } else if (connected && ["open","pet","background"].includes(action)) onCommand(action);
        }
      });
    });
    request.end();
  });
}

function handle(config, dataDir, port, probe, owner) {
  const managed = registration(dataDir, port, probe);
  const owned = managed?.owner === owner;
  return {
    mode: owned ? "owned" : "external",
    ...(managed && owner === "desktop" && process.platform === "win32" &&
      { connectDesktop: onCommand => connectDesktop(port, managed.key, onCommand) }),
    origin: "http://127.0.0.1:" + port,
    port,
    uiToken: config.uiToken,
    bridgeToken: config.bridgeToken,
    dataDir,
    pid: managed ? managed.pid : null,
    startedAt: probe.startedAt,
    owner: managed?.owner ?? null,
    async stopIfOwned() {
      // Resolve ownership again when the user explicitly quits. The service
      // they originally attached to may have been replaced in the meantime.
      const current = await probeInstance(port, { token: config.uiToken });
      const target = registration(dataDir, port, current);
      if (target && target.owner === owner) await stopRegistered(target);
    },
    stop: owned ? () => stopRegistered(managed) : undefined,
    close: async () => {
      // Attaching never owns the service; only the process that started it may
      // stop it, so a short-lived panel refresh cannot interrupt delivery.
    },
  };
}

/**
 * Attach to the running service or start one.
 * Returns `{ mode: 'owned' | 'external', origin, port, uiToken, ... }`.
 */
export async function ensureService({
  dataDir = defaultDataDir(),
  port,
  timeoutMs = 30000,
  owner = "panel",
  beforeStart,
} = {}) {
  const config = readConfig(dataDir);
  const targetPort = port ?? config.port;
  const probe = await probeInstance(targetPort, { token: config.uiToken });
  if (probe.running && probe.authorized) {
    return handle(config, dataDir, targetPort, probe, owner);
  }
  if (probe.running)
    throw Error(
      "端口 " +
        targetPort +
        " 上的 LingFlow 服务是旧版本（没有侧边栏令牌）。请先退出正在运行的 LingFlow 独立窗口或结束该服务，再重试。",
    );
  if (beforeStart) {
    await beforeStart;
    // A panel may have started the shared service during desktop initialization.
    return ensureService({ dataDir, port: targetPort, timeoutMs, owner });
  }
  const child = spawnService(dataDir, targetPort, owner);
  let spawnError;
  child.once("error", error => { spawnError = error; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(250);
    if (spawnError) throw spawnError;
    const next = await probeInstance(targetPort, { token: config.uiToken, timeoutMs: 800 });
    if (next.running && next.authorized) {
      return handle(config, dataDir, targetPort, next, owner);
    }
    if (next.running && !next.authorized)
      throw Error("新启动的 LingFlow 服务令牌不匹配，可能同时又启动了另一个实例。请检查独立窗口。");
    // A concurrent launcher can already hold the port while its workers boot.
    if (!alive(child.pid) && !next.starting)
      throw Error(
        "LingFlow 服务启动失败（进程 " +
          child.pid +
          " 已退出）。请确认 Node.js 可用，或直接运行 `npm run service` 查看报错。",
      );
  }
  throw Error("等待 LingFlow 服务就绪超时（端口 " + targetPort + "）。");
}

/** Restart the detached service this module started. Refuses to touch one it does not own. */
export async function restartService({ dataDir = defaultDataDir(), port, timeoutMs = 30000, owner = "panel" } = {}) {
  const config = readConfig(dataDir);
  const targetPort = port ?? config.port;
  const probe = await probeInstance(targetPort, { token: config.uiToken });
  const current = probe.authorized && handle(config, dataDir, targetPort, probe, owner);
  if (!current?.stop) {
    const entrance = owner === "desktop" ? "桌面端" : "侧边栏";
    throw Error(`当前 LingFlow 服务不是由${entrance}启动的，${entrance}不能重启它。请从原启动入口退出后台服务后再试。`);
  }
  await current.stop();
  return ensureService({ dataDir, port: targetPort, timeoutMs, owner: current.owner });
}

export function managedPid(dataDir = defaultDataDir()) {
  const record = readPidFile(dataDir);
  return record && alive(record.pid) ? { pid: record.pid, port: record.port, startedAt: record.startedAt } : null;
}
