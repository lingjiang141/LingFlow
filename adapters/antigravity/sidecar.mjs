import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bridge, conversationId } from "./client.mjs";

const execute = promisify(execFile);

// Windows App 2.43.1 supplies a thin agentapi.bat shim. Invoke its executable
// directly so no notification text can ever be interpreted by cmd.exe.
export function windowsAgentApi(searchPath) {
  for (const directory of searchPath.split(";")) {
    if (!path.isAbsolute(directory)) continue;
    const binary = path.join(directory, "agentapi.exe");
    if (existsSync(binary)) return [binary];
    const file = path.join(directory, "agentapi.bat");
    if (!existsSync(file)) continue;
    const match = readFileSync(file, "utf8").trim().match(/^@echo off\s+"([^"\r\n]+\\language_server\.exe)"\s+agentapi\s+%\*$/i);
    if (match && path.isAbsolute(match[1]) && existsSync(match[1])) return [match[1], "agentapi"];
  }
  throw Error("未找到 Antigravity App 的 agentapi。");
}

export function createRelay(api, agent) {
  const checked = new Map();
  async function inspect(id) {
    const reply = await agent("get-conversation-metadata", id);
    const response = reply?.response ?? reply;
    const result = response?.getConversationMetadata ?? response;
    const info = result?.metadata ?? result;
    if (reply?.error || !info || info.error || info.conversationId && info.conversationId !== id)
      throw Error("无法核对 Antigravity 对话");
    const workspaces = info.workspaceUris?.flatMap(uri => {
      try {
        const dir = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
        return path.isAbsolute(dir) ? [realpathSync(dir)] : [];
      } catch { return []; }
    });
    return { workspaces, running: /RUNNING|CANCELLING|WAITING/.test(info.runState) };
  }
  return async function poll() {
    const { sessions } = await api("bindings", {});
    for (const id of checked.keys()) if (!sessions.includes(id)) checked.delete(id);
    if (!sessions.length) return;
    const online = [];
    await Promise.all(sessions.map(async id => {
      if (!conversationId.test(id)) return;
      const cached = checked.get(id);
      if (!cached || cached.until < Date.now()) {
        try {
          await inspect(id);
          checked.set(id, { online: true, until: Date.now() + 60000 });
        } catch {
          checked.set(id, { online: false, until: Date.now() + 10000 });
        }
      }
      if (checked.get(id).online) online.push(id);
    }));
    const { deliveries } = await api("heartbeat", { sessions: online });
    await Promise.all(deliveries.map(async ({ sessionId, id, generation, text }) => {
      if (!online.includes(sessionId)) return;
      const wake = { sessionId, id, generation };
      // Refresh the target before claiming. A workspace can move while the
      // App stays open. A rejected preflight has not consumed a delivery.
      let target;
      try { target = await inspect(sessionId); }
      catch { checked.delete(sessionId); return; }
      const { send, roleId } = await api("claim", { ...wake, ...target });
      if (!send) return;
      let sent = false;
      try {
        const prompt = text.length < 30000 ? text : "LingFlow 有新待办，请用 lingflow_team 读取 context 和 inbox。";
        const reply = await agent("send-message", sessionId, prompt + `\n\nLingFlow 投递编号：${id}/${generation}`);
        sent = (reply?.response ?? reply)?.sendMessage?.recipientId === sessionId && !reply.error;
      } catch {
        checked.delete(sessionId);
      }
      await api("receipt", { ...wake, roleId, sent });
    }));
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [executable, ...prefix] = process.platform === "win32" ? windowsAgentApi(process.env.PATH) : ["agentapi"];
  const poll = createRelay(
    (action, body) => bridge(process.argv[2], action, body, 8000),
    async (...args) => {
      const { stdout } = await execute(executable, [...prefix, ...args], { windowsHide: true, timeout: 10000 });
      return JSON.parse(stdout);
    },
  );
  for (;;) {
    try { await poll(); }
    catch { /* The workbench can be stopped or restarting while the App stays open. */ }
    await delay(2500);
  }
}
