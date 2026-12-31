const dshIcon = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.3 9.4c0-2 1.7-3.6 4-3.6 2.1 0 3.4 1.5 4 2.8.9-.1 1.6-.8 2-1.7-.8-.6-1.1-1.5-1-2.5 1 .1 1.7.6 2.2 1.2.6-.6 1.3-.9 2.3-.9 0 1.7-.9 2.7-2.1 3.2-.7 3.1-3.3 5-6.8 5-2.7 0-4.6-1.2-4.6-3.5ZM4.4 8.3h.1m-3.1 2h2.1M5 4.3V3m0 .7c-.5-.7-1.1-1-1.8-1.1M5 3.7c.5-.7 1.1-1 1.8-1.1"/></svg>';
const codexIcon = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
  ${[0, 60, 120, 180, 240, 300].map(angle =>
    `<path transform="rotate(${angle} 8 8)" d="M4.2 8.4v-3a3.75 3.75 0 0 1 6.35-2.7M4.2 7.1l3.8-2.2 2.7 1.55"/>`).join("")}
</svg>`;
const antigravityIcon = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M1.5 13c3.7 0 4-10.5 6.5-10.5S10.8 13 14.5 13M5.6 12.2 8 9.8l2.4 2.4"/>
</svg>`;

const providers = new Map([
  ["dsh", { label: "DSH", icon: dshIcon }],
  ["codex", { label: "Codex", app: "Codex App", icon: codexIcon, available: "codexAvailable", issue: "codexDeliveryIssue" }],
  ["antigravity", { label: "Antigravity", app: "Antigravity App", icon: antigravityIcon,
    available: "antigravityAvailable", issue: "antigravityDeliveryIssue" }],
]);

export function providerOptions(state) {
  return [...providers].filter(([, item]) => !item.available || state[item.available])
    .map(([provider, item]) => [provider, item.label]);
}

export function roleProvider(role) {
  const { label, icon, issue, app } = providers.get(role.provider) ?? providers.get("dsh");
  const legacyCodex = role.provider === "codex" && role.sessionId && !role.nativeCodex;
  return {
    label, icon, app: app ?? label,
    deliveryIssue: issue && role[issue],
    waiting: !role.sessionId || Boolean(legacyCodex && !role.enabled),
    hint: legacyCodex ? "请在 Codex App 的原对话申请绑定。要换对话，先在成员菜单解绑。" :
      !role.sessionId && app ? `在 ${app} 的同一项目对话中用 lingflow_connect 申请绑定。` : "",
  };
}
