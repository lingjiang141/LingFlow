import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

// Validate registration immediately, but only spawn the App's client on demand.
export function prepareAppTools({ pipe, runtime, resources }) {
  if (typeof pipe !== "string" || !/^\\\\\.\\pipe\\codex-app-tools-[0-9a-f-]{36}$/i.test(pipe))
    throw Error("当前运行环境缺少 Codex App 连接");
  const root = resources || (typeof runtime === "string" && path.dirname(runtime));
  if (typeof root !== "string" || !path.isAbsolute(root)) throw Error("找不到 Codex App 的本机资源目录");
  const storeRoot = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "WindowsApps");
  const bundlePath = path.relative(storeRoot, root);
  if (!/^OpenAI\.Codex_[0-9.]+_(?:x64|arm64)__2p2nqsd0c76g0\\app\\resources$/i.test(bundlePath))
    throw Error("当前桥接需要本机 Windows 商店版 Codex App");
  const entry = path.join(root, "plugins", "openai-bundled", "plugins", "codex-app-tools", "server.mjs");
  if (!existsSync(entry)) throw Error("当前 Codex App 安装缺少内置会话工具");
  return () => startAppTools(pipe, entry);
}

function startAppTools(pipe, entry) {
  const env = { ...process.env, CODEX_APP_TOOLS_PIPE_PATH: pipe, CODEX_APP_TOOLS_CALLER_HOST_ID: "local" };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  const child = spawn(process.execPath, [entry], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env });
  const pending = new Map();
  let sequence = 0;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Error("Codex App 连接已关闭"));
    }
    pending.clear();
    child.stdin.destroy();
    if (child.pid) child.kill();
  }

  child.once("error", close);
  child.once("exit", close);
  child.stdin.on("error", close);
  createInterface({ input: child.stdout }).on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  });

  function call(method, params, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(Error("Codex App 连接已关闭"));
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Codex App 返回超时"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  const ready = call("initialize", {
    clientInfo: { name: "lingflow", version: "0.1.0" }, capabilities: {}, protocolVersion: "2024-11-05",
  }).then(() => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }).catch(error => { close(); throw error; });
  void ready.catch(() => {});

  async function tool(name, threadId, args) {
    await ready;
    const result = await call("tools/call", {
      name, arguments: name==="navigate_to_codex_page" ? { threadId } : { threadId, hostId: "local", ...args }, _meta: { "openai/threadId": threadId },
    });
    const text = result?.content?.find(item => item.type === "text")?.text;
    if (name==="navigate_to_codex_page" && result && !result.isError && !text) return {};
    if (!text || result?.isError) throw Error(text || "Codex App 没有返回会话结果");
    try { return JSON.parse(text); } catch { return { message: text }; }
  }

  return {
    get closed() { return closed; },
    read: (threadId, includeTurns = false) =>
      tool("read_thread", threadId, { includeTurns, ...(includeTurns && { turnLimit: 3, itemLimit: 100 }) }),
    navigate: threadId => tool("navigate_to_codex_page",threadId),
    send: (threadId, prompt) => tool("send_message_to_thread", threadId, { prompt }),
    close,
  };
}
