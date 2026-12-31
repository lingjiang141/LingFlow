import { readConfig } from "../../src/config.mjs";
import { requestJson } from "../../src/instance.mjs";

export const conversationId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function bridge(dataDir, action, body, timeoutMs = 60000) {
  const { port, bridgeToken } = readConfig(dataDir);
  const { status, json } = await requestJson(port, "/api/bridge/antigravity/" + action, {
    token: bridgeToken, body, timeoutMs,
  }).catch(error => {
    if (error.code === "ECONNREFUSED") throw Error("请先启动本机 LingFlow 工作台。");
    throw Error("LingFlow 未及时返回。写操作请先用原 operationId 核对回执。");
  });
  if (status !== 200) throw Error(json.error ?? "LingFlow 拒绝了请求");
  return json;
}
