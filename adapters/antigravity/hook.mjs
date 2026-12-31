import path from "node:path";
import { bridge, conversationId } from "./client.mjs";

// Antigravity can multiplex several conversations on a single stdio server.
// Only the host hook knows the caller. Pass a single-use handle, never a user-
// supplied conversation ID or the bridge token, through the MCP arguments.
async function hook(event) {
  const { hookEventName, conversationId: sessionId, rootConversationId, toolCall } = event;
  const lazy = toolCall?.name === "call_mcp_tool";
  const name = lazy ? toolCall.args?.ServerName === "lingflow_bridge" && toolCall.args.ToolName :
    toolCall?.name?.match(/^mcp_lingflow_bridge_(lingflow_connect|lingflow_team)$/)?.[1];
  const tool = hookEventName === "PreToolUse";
  if (tool && name !== "lingflow_connect" && name !== "lingflow_team") return {};
  const cwd = event.cwd || (event.workspacePaths?.length === 1 && event.workspacePaths[0]);
  const transcript = event.transcriptPath?.replaceAll("\\", "/");
  if (!conversationId.test(sessionId) || rootConversationId && rootConversationId !== sessionId ||
      !transcript?.endsWith(`/antigravity/brain/${sessionId}/.system_generated/logs/transcript.jsonl`) ||
      typeof cwd !== "string" || !path.isAbsolute(cwd)) {
    return tool ? { decision: "deny", reason: "请在 Antigravity App 的本机项目主对话中使用 LingFlow。" } : {};
  }
  const dataDir = process.argv[2];
  if (!tool) {
    if (hookEventName === "PreInvocation" || hookEventName === "Stop") {
      await bridge(dataDir, "activity", {
        sessionId, cwd, idle: hookEventName === "Stop" && event.fullyIdle === true,
      }, 1200);
    }
    return {};
  }
  const { ticket } = await bridge(dataDir, "prepare", { name, sessionId, cwd, callId: toolCall.id }, 3000);
  const overwrite = { lingflowTicket: ticket };
  if (!lazy) return { overwrite };
  const original = toolCall.args.Arguments ?? {};
  const next = { ...(typeof original === "string" ? JSON.parse(original) : original), ...overwrite };
  return { overwrite: { Arguments: typeof original === "string" ? JSON.stringify(next) : next } };
}

let input = "", result = {};
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
try { result = await hook(JSON.parse(input)); }
catch { /* Normal host activity must not depend on LingFlow being online. MCP rejects missing tickets. */ }
process.stdout.write(JSON.stringify(result) + "\n");
