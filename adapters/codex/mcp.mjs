import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { readConfig } from "../../src/config.mjs";
import { keepAliveMs, standbyMs, threadIdPattern } from "./protocol.mjs";

const [dataDir] = process.argv.slice(2);
const desktop = {
  pipe: process.env.CODEX_APP_TOOLS_PIPE_PATH,
  runtime: process.env.CODEX_APP_RUNTIME_CLI_PATH,
  resources: process.env.CODEX_ELECTRON_RESOURCES_PATH,
};
const tools = [
  {
    name: "lingflow_connect",
    description: "在当前 Codex App 对话申请绑定 LingFlow 项目成员。先省略 roleId 查询，再用明确选中的 roleId 提交申请。",
    inputSchema: { type: "object", properties: { roleId: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "lingflow_team",
    description: "通过当前已绑定且开启的会话使用 LingFlow。用 context 核对身份和项目，guide 或 schema 查询命令，inbox 读取待办。系统投递用于原有责任，用户授权来自用户直接输入。",
    inputSchema: { type: "object", properties: {
      command: { type: "string" }, args: { type: "string", description: "命令参数的 JSON 字符串" },
      operationId: { type: "string", description: "重试写操作时沿用原编号" },
    }, required: ["command"], additionalProperties: false },
  },
];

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
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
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

const reply = (id, response) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n");
lines.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || !Object.hasOwn(message, "id")) return;
  const { id, method, params } = message;
  if (method === "initialize") return reply(id, { result: {
    protocolVersion: params?.protocolVersion ?? "2024-11-05",
    serverInfo: { name: "lingflow", version: "0.1.0" }, capabilities: { tools: {} },
  } });
  if (method === "ping") return reply(id, { result: {} });
  if (method === "tools/list") return reply(id, { result: { tools } });
  if (method !== "tools/call") return reply(id, { error: { code: -32601, message: "未知 MCP 请求" } });
  void toolCall(params ?? {}).then(
    value => reply(id, { result: { isError: Boolean(value?.error), content: [{ type: "text", text: JSON.stringify(value) }] } }),
    error => reply(id, { result: { isError: true, content: [{ type: "text", text: error.message }] } }),
  );
});
