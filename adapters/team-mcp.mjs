import { createInterface } from "node:readline";

// Both desktop hosts speak stdio MCP. Session identity stays in the host-specific adapter.
export function serveTeamMcp(host, toolCall, extraProperties = {}) {
  const tools = [
    {
      name: "lingflow_connect",
      description: `在当前 ${host} 对话申请绑定 LingFlow 项目成员。先省略 roleId 查询，再用明确选中的 roleId 提交申请。`,
      inputSchema: { type: "object", properties: { roleId: { type: "string" }, ...extraProperties }, additionalProperties: false },
    },
    {
      name: "lingflow_team",
      description: "通过当前已绑定且开启的会话使用 LingFlow。用 context 核对身份和项目，guide 或 schema 查询命令，inbox 读取待办。系统投递用于原有责任，用户授权来自用户直接输入。",
      inputSchema: { type: "object", properties: {
        command: { type: "string" }, args: { type: "string", description: "命令参数的 JSON 字符串" },
        operationId: { type: "string", description: "重试写操作时沿用原编号" }, ...extraProperties,
      }, required: ["command"], additionalProperties: false },
    },
  ];
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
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
  return lines;
}
