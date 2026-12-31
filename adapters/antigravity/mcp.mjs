import { serveTeamMcp } from "../team-mcp.mjs";
import { bridge } from "./client.mjs";

serveTeamMcp("Antigravity App", async ({ name, arguments: args = {} }) => {
  const { lingflowTicket: ticket, roleId, command, args: payload, operationId } = args;
  if (!ticket) throw Error("未收到 Antigravity 对话凭据，请检查 LingFlow 插件是否已开启，并在项目原对话重试。");
  if (name === "lingflow_connect") return bridge(process.argv[2], "connect", { ticket, roleId });
  if (name === "lingflow_team") return bridge(process.argv[2], "call", { ticket, command, args: payload, operationId });
  throw Error("未知 LingFlow 工具");
}, { lingflowTicket: { type: "string", description: "请留空，由 Antigravity App 插件自动填写。" } });
