import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { serveTeamMcp } from "../team-mcp.mjs";
import { readConfig } from "../../src/config.mjs";
import { keepAliveMs, standbyMs, threadIdPattern } from "./protocol.mjs";

const [dataDir] = process.argv.slice(2);
const desktop = {
  pipe: process.env.CODEX_APP_TOOLS_PIPE_PATH,
  runtime: process.env.CODEX_APP_RUNTIME_CLI_PATH,
  resources: process.env.CODEX_ELECTRON_RESOURCES_PATH,
};

async function api(route, body) {
  const { port, bridgeToken } = readConfig(dataDir);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/bridge/codex/${route}`, {
      method: "POST", headers: { Authorization: "Bearer " + bridgeToken, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(60000),
    });
  } catch (error) {
    if (error.name === "TimeoutError") throw Error("LingFlow 未及时返回。写操作请先用原 operationId 核对回执。");
    throw Error("无法连接本机 LingFlow，请先启动工作台。");
  }
  const result = await response.json();
  if (!response.ok) throw Error(result.error ?? "LingFlow 拒绝了请求");
  return result;
}

function identity(meta) {
  let turn = meta?.["x-codex-turn-metadata"];
  if (typeof turn === "string") {
    try { turn = JSON.parse(turn); } catch { turn = null; }
  }
  const sessionId = meta?.threadId ?? meta?.["openai/threadId"] ?? meta?.["openai/thread_id"] ?? turn?.thread_id;
  if (!desktop.pipe || typeof sessionId !== "string" || !threadIdPattern.test(sessionId))
    throw Error("请在本机 Codex App 的项目对话中调用此工具");
  return sessionId;
}

// Keep a single outstanding registration. The server can hold it in standby
// until a member is enabled. Idle MCP processes never need to load fetch.
const lines = serveTeamMcp("Codex App", toolCall);
let registration, retry, stopped = false;
function reconnect() {
  registration = undefined;
  if (!stopped) {
    retry = setTimeout(register, keepAliveMs);
    retry.unref();
  }
}

function register() {
  try {
    const { port, bridgeToken } = readConfig(dataDir);
    const req = request({
      host: "127.0.0.1", port, path: "/api/bridge/codex/attach", method: "POST", agent: false,
      headers: { Authorization: "Bearer " + bridgeToken, "Content-Type": "application/json" },
    }, response => response.resume());
    registration = req;
    req.once("error", () => {}).once("close", reconnect);
    req.setTimeout(standbyMs + 5000, () => req.destroy());
    req.end(JSON.stringify({ ...desktop, waitForEnable: true }));
  } catch {
    if (registration) registration.destroy();
    else reconnect();
  }
}
lines.once("close", () => {
  stopped = true;
  clearTimeout(retry);
  registration?.destroy();
});
if (desktop.pipe) register();

async function toolCall({ name, arguments: args = {}, _meta: meta }) {
  const input = { pipe: desktop.pipe, sessionId: identity(meta) };
  await api("attach", desktop);
  if (name === "lingflow_connect") {
    if (args.roleId) {
      const request = await api("request", { ...input, roleId: args.roleId });
      return { ...request, next: request.effective ? "用 lingflow_team 的 context 读取当前角色职责。" :
        "请在 LingFlow 确认绑定并开启角色，然后在这个对话继续。" };
    }
    return { projects: await api("catalog", input), next: "选择对应成员后提交 roleId，再回 LingFlow 确认绑定并开启角色。" };
  }
  if (name === "lingflow_team") return api("call", {
    ...input, command: args.command, args: args.args,
    operationId: args.operationId ?? meta?.["openai/toolCallId"] ?? randomUUID(),
  });
  throw Error("未知 LingFlow 工具");
}
