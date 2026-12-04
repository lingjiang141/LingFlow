import { missingTools } from "./tool-registration.mjs";

const waitTool = "wait_agent";
const memberTools = ["ask_user_question", waitTool];
const policyCode = "LINGFLOW_CONTROLLER_WAIT";
const memberDenial = {
  reason: '需要主控裁决时调用 lingflow_team {command:"question", args:{taskId,text,blocking:true}}。回复主控来信用 message 并带 replyTo。确认入库，无独立事项就结束本轮。',
  info: { name: "LingFlowMemberQuestion", code: "LINGFLOW_MEMBER_NO_USER_INPUT" },
};

export function createControllerWaitPolicy(ctx) {
  let controllers = new Set();
  let members = new Set();
  let disposed = false;
  const restrictions = new Map(), failedRestrictions = new WeakSet(), waitSteps = new WeakMap();
  const isController = agent => controllers.has(agent?.id);
  const isMember = agent => members.has(agent?.id) && !isController(agent) && !missingTools(agent, ["lingflow_team"]).length;
  const denialForMember = (agent, name) => memberTools.includes(name) && isMember(agent) ? memberDenial : undefined;

  function forget(agent) {
    const restriction = restrictions.get(agent);
    restrictions.delete(agent);
    restriction?.dispose?.();
    if (agent.session) waitSteps.delete(agent.session);
  }

  function ensure(agent) {
    if (disposed) return;
    try {
      const names = isController(agent) ? [waitTool] : isMember(agent) ? memberTools : [];
      const deny = names.filter(name => ctx.tools?.get?.(name));
      const key = deny.join(",");
      if (restrictions.get(agent)?.key === key) return;
      if (restrictions.has(agent)) forget(agent);
      if (!deny.length || !agent.ctx?.tools?.restrict) return;
      restrictions.set(agent, { key, dispose: agent.ctx.tools.restrict({ deny }) });
      failedRestrictions.delete(agent);
    } catch (error) {
      if (!failedRestrictions.has(agent)) ctx.logger?.("lingflow")?.warn?.("无法应用 LingFlow 会话工具限制：" + error.message);
      failedRestrictions.add(agent);
    }
  }

  const unguard = ctx.tools?.guard?.(({ agent, name }) => name === waitTool && isController(agent)
    ? { reason: "LingFlow 成员回报会自动投递。无独立事项时结束本轮。",
      info: { name: "LingFlowControllerWait", code: policyCode } }
    : denialForMember(agent, name));

  ctx.on("session/event", (session, event) => {
    const data = event.data;
    if (event.type === "assistant/message") {
      waitSteps.delete(session);
      const calls = data.message.content.filter(block => block.type === "tool-call");
      if (calls.length && calls.every(call => call.name === waitTool))
        waitSteps.set(session, { turn: data.turn, step: data.step, pending: new Set(calls.map(call => call.id)) });
    } else if (event.type === "tool/result") {
      const previous = waitSteps.get(session);
      if (!previous || previous.turn !== data.turn || previous.step !== data.step) return;
      if (data.message.isError && (data.error?.code === policyCode || data.error?.code === "UNKNOWN_TOOL"))
        previous.pending.delete(data.message.toolCallId);
    }
  });
  ctx.on("agent/disposed", ({ agent }) => forget(agent));

  return {
    ensure, isController, memberDenial: denialForMember,
    update(sessionIds, agents, memberSessions = []) {
      if (disposed) return;
      controllers = new Set(sessionIds);
      members = new Set(memberSessions);
      for (const agent of new Set([...restrictions.keys(), ...agents])) ensure(agent);
    },
    shouldYield({ agent, turn, step, messages }) {
      if (!isController(agent)) return false;
      const previous = waitSteps.get(agent.session);
      if (!previous || previous.turn !== turn || previous.step + 1 !== step) return false;
      waitSteps.delete(agent.session);
      // The preceding batch has settled. Do not veto a proposal with claimed
      // messages or parked input. A new user turn is always admitted normally.
      return previous.pending.size === 0 && messages.length === 0 &&
        agent.inbox?.nextTurn?.length === 0 && agent.inbox?.nextStep?.length === 0;
    },
    dispose() {
      disposed = true;
      controllers.clear();
      members.clear();
      for (const agent of restrictions.keys()) forget(agent);
      unguard?.();
    },
  };
}
