import { isHistoricalTicket, specBoard, specChoices, ticketColumns } from "./spec-board.js";
import { readyRounds, renderRows, sameBoardTasks } from "./workbench-render.js";
import { excerpt, handoffLines, handoffRecord } from "./handoff-card.js";
import { formatQualitySummary, noticeQualitySummary, qualityDimensions, qualityStateLabel } from "./quality-summary.js";
import { roleDeliveryPresentation } from "./role-delivery.js";
import {
  findRoleDropTarget,
  loadRoleOrder,
  moveRoleInOrder,
  orderedRoles,
  saveRoleOrder,
} from "./role-order.js";

// uiToken 只在首次加载时出现在 hash 里；抹掉 hash 前先存进 sessionStorage，
// 这样窗口内刷新（F5 / 比例变化后重载）仍然能通过服务端鉴权。
const token = (() => {
  const fromHash = location.hash.slice(1);
  try {
    if (fromHash) sessionStorage.setItem("lingflow.uiToken", fromHash);
    return fromHash || sessionStorage.getItem("lingflow.uiToken") || "";
  } catch {
    return fromHash;
  }
})();
history.replaceState(null, "", location.pathname);
window.lingflowErrors = [];
window.addEventListener("error", (e) => window.lingflowErrors.push(e.message));
window.addEventListener("unhandledrejection", (e) =>
  window.lingflowErrors.push(String(e.reason)),
);
const $ = (id) => document.getElementById(id);
const node = (tag, text, className) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
};
function setText(element, text) {
  if (element.textContent !== String(text)) element.textContent = text;
}
function setHidden(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}
// 成员卡外观模块：模块缺失时自动退化为纯默认卡片，主界面不受影响。
// 这里用顶层 await 等它就绪，否则首屏第一轮渲染会漏掉卡片装饰（要等下一次 2.5s 轮询才补上）。
const cardAppearance = await import("./card-appearance.js").catch(() => null);
const decorateRoleCard =
  typeof cardAppearance?.decorateRoleCard === "function"
    ? cardAppearance.decorateRoleCard
    : () => {};
let state,
  projectId,
  polling;
let summaryProject, summaryRevision, usingLegacySnapshot = false;
const status = {
  queued: "等待准入",
  assigned: "开发中",
  rework: "返工中",
  paused: "待调整调度",
  blocked: "已阻塞",
  superseded: "已被替代",
  abandoned: "已放弃",
  waiting_verification: "待独立验证",
  waiting_batch: "等待累计验证",
  waiting_review: "等待审查",
  reviewing: "审查中",
  changes_requested: "待主控处理",
  ready: "待汇总",
  trial: "已汇总 · 纳入整轮验收",
  accepted: "已验收",
};
const taskStatus = (task) => isHistoricalTicket(task) ?
  (task.state === "abandoned" || task.state === "superseded" ? status[task.state] : "范围已释放") :
  task.blockedBy?.some(blocker => blocker.code === "member-archived") ? "原责任成员已归档 · 待主控处理" :
  task.blockedBy?.some(blocker => blocker.code === "bridge-tools-missing") ? "工具未恢复 · bridge-tools-missing" : ["assigned", "rework"].includes(task.state) && !task.deliveredAt
  ? "已分配 · 待送达" : status[task.state] ?? task.state;
const roleLabels = { controller: "主控", developer: "开发", reviewer: "审查", supervisor: "监管者" };
const legacyRoleLabels = { planner: "规划（旧角色）", tester: "测试（旧角色）" };
const riskLabels = { low: "低风险", medium: "中风险", high: "高风险" };
const specSelection = new Map();
const roleActions = new Map();
const expandedNotices = new Set();
let riskFilter = "all";
let showHistory = false;
let taskPage = 1;
let openRoleMenu = null;
document.addEventListener("click", (e) => {
  if (!e.target.closest(".role-more-btn") && document.querySelector(".role.is-menu-open")) {
    openRoleMenu = null;
    document.querySelectorAll(".role.is-menu-open").forEach((c) => c.classList.remove("is-menu-open"));
    document.querySelectorAll(".role-menu").forEach((m) => { m.hidden = true; });
  }
});
const resumeLabels = {
  silent: "角色已开启 · 本轮无责任，无需核对或回报",
  offline: "续接已登记 · 等原会话上线", "waiting-idle": "续接已登记 · 等原会话空闲且没有排队输入",
  pending: "续接已登记 · 待送达", delivered: "续接提示已送达 · 等成员读取",
  read: "成员已读取续接提示", "delivery-issue": "续接送达待对账 · 见上方说明",
};
async function api(route, body = {}) {
  const response = await fetch("/api/ui/" + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw Error(value.error);
  return value;
}
async function call(command, args, operationId = crypto.randomUUID()) {
  return api("call", { command, args, operationId });
}
function button(label, action, className) {
  const b = node("button", label, className);
  b.type = "button";
  b.onclick = (e) => Promise.resolve(action(e)).catch(showError);
  return b;
}
async function changeRoleDelivery(role, enabled, resume = false) {
  roleActions.set(role.id, { pending: true, message: enabled ? "正在登记续接…" : "正在暂停新投递…" });
  render();
  try {
    const receipt = await call("enable", { roleId: role.id, enabled, ...(resume && { resume: true }) });
    await polling;
    const current = state.roles.find((item) => item.id === role.id);
    if (current) Object.assign(current, receipt);
    roleActions.delete(role.id);
  } catch (error) {
    roleActions.set(role.id, { error: true, message: "操作未确认：" + error.message });
  }
  render();
  await refresh();
}
function showError(error) {
  $("error").hidden = false;
  $("error").textContent = error.message;
}
function form(title, fields, submit, submitLabel = "确认") {
  $("modal-title").textContent = title;
  $("fields").replaceChildren();
  $("form-error").textContent = "";
  $("cancel").textContent = "取消";
  const submitButton = $("modal-form").querySelector("[type=submit]");
  submitButton.hidden = false;
  submitButton.textContent = submitLabel;
  for (const field of fields) {
    const label = node("label", field.label);
    label.htmlFor = "field-" + field.name;
    const input = node(
      field.options ? "select" : field.multiline ? "textarea" : "input",
    );
    input.id = "field-" + field.name;
    input.name = field.name;
    if (field.options)
      for (const [value, text] of field.options) {
        const option = node("option", text);
        option.value = value;
        input.append(option);
      }
    if (!field.options || field.value !== undefined)
      input.value = field.value ?? "";
    input.required = !field.optional;
    if (field.placeholder) input.placeholder = field.placeholder;
    $("fields").append(label, input);
  }
  const operationId = crypto.randomUUID();
  $("modal-form").onsubmit = async (e) => {
    e.preventDefault();
    const b = e.submitter ?? e.target.querySelector("[type=submit]");
    b.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(e.target)), operationId);
      $("modal").close();
      await refresh();
    } catch (error) {
      $("form-error").textContent = error.message;
    } finally {
      b.disabled = false;
    }
  };
  if (!$("modal").open) $("modal").showModal();
}
function newProject() {
  form(
    "添加本地项目",
    [
      { name: "name", label: "项目名称" },
      {
        name: "root",
        label: "已有项目的绝对目录",
        placeholder: "E:\\Projects\\MyApp",
      },
    ],
    async (v, op) => {
      const project = await call("createProject", { name: v.name, root: v.root }, op);
      projectId = project.id;
    },
  );
  const input = $("field-root");
  const browse = button("选择目录…", async () => {
    browse.disabled = true;
    $("form-error").textContent = "";
    try {
      const directory = window.lingflowDesktop?.pickDirectory
        ? await window.lingflowDesktop.pickDirectory() : (await api("pick-project-directory")).directory;
      if (directory && input.isConnected) input.value = directory;
    } catch (error) {
      if (input.isConnected) $("form-error").textContent = error.message;
    } finally {
      browse.disabled = false;
    }
  });
  input.onclick = () => browse.click();
  const row = node("div", undefined, "directory-field");
  input.before(row);
  row.append(input, browse);
}
function deleteProject() {
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) return;
  form(
    `删除项目「${project.name}」？`,
    [],
    (_v, op) => call("deleteProject", { projectId: project.id }, op),
    "删除项目",
  );
  $("fields").append(
    node("p", "将移除 LingFlow 中的成员绑定、需求、任务和协作记录。项目文件和宿主会话会保留。"),
    node("p", project.root),
  );
}
function unbindMember(role) {
  form(
    `解绑「${role.name}」的会话？`,
    [],
    async (_values, operationId) => {
      await polling;
      const receipt = await call("unbindRole", { roleId: role.id, expectedSessionId: role.sessionId }, operationId);
      if (receipt.error) throw Error(receipt.message ?? "解绑失败，请刷新后重试");
      roleActions.delete(role.id);
    },
    "解绑会话",
  );
  $("fields").append(
    node("p", "此成员会暂停投递并等待绑定。现有票据、未读消息和旧对话保留。"),
    node("p", role.provider === "codex" ? "在项目的 Codex App 对话中用 lingflow_connect 申请绑定，再回这里确认并开启角色。" :
      "在同一项目的新 DSH 对话使用 lingflow_connect 申请原成员，再回这里确认绑定并开启角色。"),
  );
}
const memberFields = [
  { name: "name", label: "成员名称" },
  {
    name: "preset",
    label: "应用提示词预设",
    optional: true,
    options: [["", "手动填写"]],
  },
  {
    name: "identityPrompt",
    label: "身份提示词（留空使用角色默认）",
    optional: true,
    multiline: true,
    placeholder:
      "例如：你负责前端交付。优先检查交互边界，并把已验证的步骤写进报告。",
  },
];
function wirePresetPicker() {
  const picker = $("field-preset");
  const prompt = $("field-identityPrompt");
  const presets = new Map(
    (state.promptPresets ?? []).map((preset) => [preset.id, preset]),
  );
  const editor = node("details", undefined, "preset-editor");
  const label = node("label", "预设名称");
  const name = node("input");
  name.id = "preset-name";
  label.htmlFor = name.id;
  const message = node("p", undefined, "muted");
  message.setAttribute("role", "status");
  const actions = node("div", undefined, "preset-actions");
  let busy = false;

  function renderPresets(selectedId) {
    const empty = node("option", "手动填写");
    empty.value = "";
    picker.replaceChildren(
      empty,
      ...[...presets.values()].map((preset) => {
        const option = node("option", preset.name);
        option.value = preset.id;
        return option;
      }),
    );
    picker.value = selectedId;
    name.value = presets.get(selectedId)?.name ?? "";
    update.disabled = remove.disabled = !presets.has(selectedId);
  }
  async function changePreset(action) {
    if (busy) return;
    const submit = $("modal-form").querySelector("[type=submit]");
    busy = true;
    submit.disabled = true;
    picker.disabled = true;
    message.textContent = "";
    try {
      await action();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      busy = false;
      submit.disabled = false;
      picker.disabled = false;
    }
  }
  function savePreset(presetId) {
    return changePreset(async () => {
      const saved = await call("savePromptPreset", {
        presetId,
        name: name.value,
        identityPrompt: prompt.value,
      });
      presets.set(saved.id, saved);
      renderPresets(saved.id);
      message.textContent = "预设已保存";
      await refresh();
    });
  }
  const create = button("另存为新预设", () => savePreset());
  create.id = "create-prompt-preset";
  const update = button("更新所选预设", () => savePreset(picker.value));
  const remove = button("删除所选预设", () =>
    changePreset(async () => {
      const presetId = picker.value;
      await call("deletePromptPreset", { presetId });
      presets.delete(presetId);
      renderPresets("");
      message.textContent = "预设已删除，表单中的提示词已保留";
      await refresh();
    }),
  );
  picker.onchange = () => {
    const selected = presets.get(picker.value);
    if (selected) prompt.value = selected.identityPrompt;
    name.value = selected?.name ?? "";
    update.disabled = remove.disabled = !selected;
    message.textContent = "";
  };
  actions.append(create, update, remove);
  editor.append(
    node("summary", "管理提示词预设"),
    label,
    name,
    actions,
    message,
  );
  $("fields").append(editor);
  renderPresets("");
}

$("add-role").onclick = () => {
  form(
    "添加团队成员",
    [
      { name: "provider", label: "会话类型", options: [["dsh", "DSH"], ...(state.codexAvailable ? [["codex", "Codex"]] : [])] },
      {
        name: "kind",
        label: "角色类型",
        options: [...Object.entries(roleLabels), ["custom", "自定义角色"]],
        value: "developer",
      },
      {
        name: "customLabel",
        label: "自定义角色名称",
        placeholder: "例如：测试、技术顾问",
      },
      {
        name: "workflowKind",
        label: "按哪类工作流职责运行",
        options: Object.entries(roleLabels),
        value: "developer",
      },
      ...memberFields,
    ],
    async (v, op) => {
      const role = await call(
        "addRole",
        {
          projectId,
          provider: v.provider,
          name: v.name,
          identityPrompt: v.identityPrompt,
          kind: v.kind === "custom" ? v.workflowKind : v.kind,
          customLabel: v.kind === "custom" ? v.customLabel : undefined,
        },
        op,
      );
      if (role.error) throw Error(role.message ?? role.error);
    },
  );
  const roleType = $("field-kind");
  const workflowKind = $("field-workflowKind");
  const prompt = $("field-identityPrompt");
  const toggleCustomFields = () => {
    const custom = roleType.value === "custom";
    for (const fieldName of ["customLabel", "workflowKind"]) {
      const input = $("field-" + fieldName);
      input.disabled = !custom;
      input.hidden = !custom;
      input.labels[0].hidden = !custom;
    }
    const kind = custom ? workflowKind.value : roleType.value;
    prompt.placeholder =
      state.roleIdentityDefaults?.[kind] ?? memberFields.find((field) => field.name === "identityPrompt").placeholder;
  };
  roleType.onchange = toggleCustomFields;
  workflowKind.onchange = toggleCustomFields;
  toggleCustomFields();
  wirePresetPicker();
};

function renameMember(role) {
  form(
    "修改成员名称",
    [{ name: "name", label: "成员名称", value: role.name }],
    (v, op) => call("editRole", { roleId: role.id, name: v.name }, op),
  );
}
function renameProject(project = state.projects.find((p) => p.id === projectId)) {
  if (!project) return;
  form(
    "重命名工作区",
    [{ name: "name", label: "工作区名称", value: project.name, placeholder: "例如：官网改版" }],
    async (v, op) => {
      const name = v.name.trim();
      if (!name) throw Error("工作区名称不能为空");
      if (name.length > 80) throw Error("工作区名称不能超过 80 个字符");
      if (name === project.name) return;
      await call("renameProject", { projectId: project.id, name }, op);
    },
    "保存名称",
  );
  const input = $("field-name");
  input.maxLength = 80;
  $("fields").append(node("p", "名称用于 LingFlow 中的显示和成员上下文。", "muted"));
  input.focus();
  input.select();
}
const pencilIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.1 2.2a1.6 1.6 0 0 1 2.3 0l.4.4a1.6 1.6 0 0 1 0 2.3l-7.6 7.6-3.2.8.8-3.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m9.8 3.5 2.7 2.7" stroke="currentColor" stroke-width="1.4"/></svg>';
const sidebarIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="2.4" width="12.4" height="11.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><line x1="5.8" y1="2.4" x2="5.8" y2="13.6" stroke="currentColor" stroke-width="1.4"/></svg>';
const sidebarCollapseIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.8 4.2 6 8l3.8 3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><line x1="3.5" y1="3.2" x2="3.5" y2="12.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const folderIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3.1l1.2 1.4H13c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2V4.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const terminalIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.6 6.2 7 8 4.6 9.8M8.3 10.2h3.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const codexIcon = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
  ${[0, 60, 120, 180, 240, 300].map(angle =>
    `<path transform="rotate(${angle} 8 8)" d="M4.2 8.4v-3a3.75 3.75 0 0 1 6.35-2.7M4.2 7.1l3.8-2.2 2.7 1.55"/>`).join("")}
</svg>`;
const dshIcon = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.3 9.4c0-2 1.7-3.6 4-3.6 2.1 0 3.4 1.5 4 2.8.9-.1 1.6-.8 2-1.7-.8-.6-1.1-1.5-1-2.5 1 .1 1.7.6 2.2 1.2.6-.6 1.3-.9 2.3-.9 0 1.7-.9 2.7-2.1 3.2-.7 3.1-3.3 5-6.8 5-2.7 0-4.6-1.2-4.6-3.5ZM4.4 8.3h.1m-3.1 2h2.1M5 4.3V3m0 .7c-.5-.7-1.1-1-1.8-1.1M5 3.7c.5-.7 1.1-1 1.8-1.1"/></svg>';
const pathTail = (root = "") => root.split(/[\\/]+/).filter(Boolean).slice(-2).join(" / ") || root;
const PROJECT_ORDER_KEY = "lingflow.projectOrder";
let draggingProjectId = null;
let suppressProjectClick = false;
let draggingRoleId = null;
let suppressRoleClick = false;
function loadProjectOrder() {
  try {
    const raw = localStorage.getItem(PROJECT_ORDER_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function saveProjectOrder(ids) {
  try {
    localStorage.setItem(PROJECT_ORDER_KEY, JSON.stringify(ids));
  } catch {}
}
function orderedProjects(projects) {
  const order = loadProjectOrder();
  if (!order.length) return projects;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...projects].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}
function projectItem(p) {
  const item = node("div", undefined, "project-item" + (p.id === projectId ? " active" : ""));
  item.dataset.id = p.id;
  const link = button("", () => {
    if (suppressProjectClick) {
      suppressProjectClick = false;
      return;
    }
    if (isCompactViewport() && compactDrawerOpen) {
      compactDrawerOpen = false;
      syncSidebarState();
    }
    if (projectId === p.id) return;
    projectId = p.id;
    taskPage = 1;
    return refresh();
  }, "project-link");
  link.title = `${p.name}\n${p.root}\n双击重命名 · 长按拖动调整顺序`;
  link.ondblclick = () => renameProject(p);
  if (p.id === projectId) link.setAttribute("aria-current", "page");
  const meta = node("span", undefined, "project-meta");
  meta.append(node("b", p.name), node("small", pathTail(p.root)));
  link.append(node("span", [...p.name.trim()][0]?.toUpperCase() ?? "◈", "project-avatar"), meta);
  const rename = button("", () => renameProject(p), "icon-button project-rename");
  rename.innerHTML = pencilIcon;
  rename.title = "重命名工作区";
  rename.setAttribute("aria-label", `重命名工作区：${p.name}`);
  item.append(link, rename);

  let holdTimer = null;
  let dragStart = null;
  let dropTarget = null;
  const clearIndicators = () => {
    for (const el of $("projects").querySelectorAll(".project-item")) {
      el.classList.remove("drop-before", "drop-after");
    }
  };
  const finishDrag = (commit) => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    if (draggingProjectId !== p.id) { dragStart = null; return; }
    item.classList.remove("is-dragging");
    document.body.classList.remove("is-reordering-projects");
    clearIndicators();
    if (commit && dropTarget && dropTarget.id !== p.id) {
      const current = orderedProjects(state?.projects ?? []).map((x) => x.id).filter((id) => id !== p.id);
      const targetIndex = current.indexOf(dropTarget.id);
      if (targetIndex !== -1) {
        current.splice(dropTarget.after ? targetIndex + 1 : targetIndex, 0, p.id);
        saveProjectOrder(current);
      }
    }
    draggingProjectId = null;
    dragStart = null;
    dropTarget = null;
    suppressProjectClick = true;
    setTimeout(() => { suppressProjectClick = false; }, 0);
    render();
  };
  item.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".project-rename")) return;
    if ((state?.projects?.length ?? 0) < 2) return;
    dragStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    holdTimer = setTimeout(() => {
      holdTimer = null;
      draggingProjectId = p.id;
      item.classList.add("is-dragging");
      document.body.classList.add("is-reordering-projects");
      try { item.setPointerCapture(e.pointerId); } catch {}
    }, 240);
  });
  item.addEventListener("pointermove", (e) => {
    if (!dragStart) return;
    if (draggingProjectId !== p.id) {
      if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 6) {
        clearTimeout(holdTimer); holdTimer = null; dragStart = null;
      }
      return;
    }
    clearIndicators();
    dropTarget = null;
    const siblings = [...$("projects").querySelectorAll(".project-item")];
    for (const el of siblings) {
      if (el === item) continue;
      const rect = el.getBoundingClientRect();
      if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const after = e.clientY > rect.top + rect.height / 2;
        el.classList.add(after ? "drop-after" : "drop-before");
        dropTarget = { id: el.dataset.id, after };
        break;
      }
    }
    if (!dropTarget && siblings.length) {
      const first = siblings[0];
      const last = siblings[siblings.length - 1];
      if (e.clientY < first.getBoundingClientRect().top && first !== item) {
        first.classList.add("drop-before");
        dropTarget = { id: first.dataset.id, after: false };
      } else if (e.clientY > last.getBoundingClientRect().bottom && last !== item) {
        last.classList.add("drop-after");
        dropTarget = { id: last.dataset.id, after: true };
      }
    }
  });
  item.addEventListener("pointerup", () => finishDrag(true));
  item.addEventListener("pointercancel", () => finishDrag(false));
  return item;
}
$("new-project").onclick = newProject;
$("first-project").onclick = newProject;
$("delete-project").onclick = deleteProject;
const SIDEBAR_PREF_KEY = "lingflow.sidebar-collapsed.v1";
const SIDEBAR_COMPACT_WIDTH = 900;
const isCompactViewport = () => window.innerWidth <= SIDEBAR_COMPACT_WIDTH;
let wideSidebarCollapsed = (() => {
  try { return localStorage.getItem(SIDEBAR_PREF_KEY) === "1"; }
  catch { return false; }
})();
let compactDrawerOpen = false;
function syncSidebarState() {
  const compact = isCompactViewport();
  if (!compact) compactDrawerOpen = false;
  const open = compact ? compactDrawerOpen : !wideSidebarCollapsed;
  document.documentElement.dataset.sidebar = open && !compact ? "expanded" : "collapsed";
  document.documentElement.dataset.sidebarDrawer = compact && compactDrawerOpen ? "open" : "closed";
  $("sidebar-backdrop").hidden = !(compact && compactDrawerOpen);
  const label = open ? "收起工作空间侧边栏" : "展开工作空间侧边栏";
  const toggleBtn = $("sidebar-toggle");
  toggleBtn.title = label;
  toggleBtn.setAttribute("aria-label", label);
  toggleBtn.setAttribute("aria-expanded", String(open));
  toggleBtn.classList.toggle("is-collapsed", !open);
}
$("sidebar-toggle").innerHTML = sidebarIcon;
$("sidebar-collapse").innerHTML = sidebarCollapseIcon;
$("sidebar-toggle").onclick = () => {
  if (isCompactViewport()) {
    compactDrawerOpen = !compactDrawerOpen;
  } else {
    wideSidebarCollapsed = !wideSidebarCollapsed;
    try { localStorage.setItem(SIDEBAR_PREF_KEY, wideSidebarCollapsed ? "1" : "0"); } catch {}
  }
  syncSidebarState();
};
$("sidebar-collapse").onclick = () => {
  if (isCompactViewport()) {
    compactDrawerOpen = false;
  } else {
    wideSidebarCollapsed = true;
    try { localStorage.setItem(SIDEBAR_PREF_KEY, "1"); } catch {}
  }
  syncSidebarState();
};
$("sidebar-backdrop").onclick = () => {
  compactDrawerOpen = false;
  syncSidebarState();
};
window.addEventListener("resize", syncSidebarState);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && compactDrawerOpen && !$("modal").open && !document.querySelector("dialog[open]")) {
    compactDrawerOpen = false;
    syncSidebarState();
  }
});
syncSidebarState();
$("open-folder").innerHTML = folderIcon;
$("open-folder").onclick = () => {
  if (!projectId) return;
  void api("open-project-tool", { projectId, tool: "folder" }).catch(showError);
};
$("open-cmd").innerHTML = terminalIcon;
$("open-cmd").onclick = () => {
  if (!projectId) return;
  void api("open-project-tool", { projectId, tool: "cmd" }).catch(showError);
};
$("controller-settings").onclick = () => {
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const members = state.roles.filter(
    (r) => r.projectId === project.id && r.kind === "controller" && !r.archivedAt,
  );
  const defaultFor = (target) =>
    target === "project"
      ? (state.controllerPolicyDefault ?? "")
      : (state.roleIdentityDefaults?.controller ?? "");
  const savedFor = (target) =>
    target === "project"
      ? project.controllerPolicy
      : members.find((r) => r.id === target)?.identityPrompt;
  const valueFor = (target) => {
    const saved = savedFor(target);
    return typeof saved === "string" && saved.trim() && saved.trim() !== "undefined"
      ? saved
      : defaultFor(target);
  };
  form(
    "主控提示词",
    [
      { name: "target", label: "应用范围", options: [
        ["project", "项目行为规范"],
        ...members.map((r) => [r.id, r.name + " · 个人身份提示词"]),
      ] },
      { name: "policy", label: "提示词", multiline: true, optional: true, value: valueFor("project") },
    ],
    (values, op) => {
      const prompt = values.policy === defaultFor(values.target) ? "" : values.policy;
      if (values.target === "project")
        return call("setControllerPolicy", { projectId: project.id, policy: prompt }, op);
      return call("editRole", { roleId: values.target, identityPrompt: prompt }, op);
    },
  );
  const picker = $("field-target");
  const prompt = $("field-policy");
  picker.onchange = () => { prompt.value = valueFor(picker.value); };
  $("fields").append(
    node("p", "项目规范适用于本项目的主控。个人身份随角色下发。留空或恢复内置后保存，即使用内置内容。", "muted"),
    button("恢复内置", () => { prompt.value = defaultFor(picker.value); }),
  );
};
function currentComparison() {
  return state.modeComparison?.projectId === projectId ? state.modeComparison :
    state.modeComparisons?.find(entry => entry.projectId === projectId);
}
function canCompare() {
  return state.comparisonAvailable && state.projectId === projectId || Boolean(currentComparison());
}
let savingMode = false;
$("test-mode").onclick = async () => {
  const project = state.projects.find(p => p.id === projectId);
  if (!project || savingMode || !canCompare()) return;
  savingMode = $("test-mode").disabled = true;
  try {
    const enabled = project.testMode !== true;
    await call("setTestMode", { projectId: project.id, enabled });
    // A poll already in flight may have started before the change was recorded.
    await polling;
    await refresh();
    if (project.id !== projectId || !canCompare()) return;
    if ((state.projects.find(p => p.id === project.id)?.testMode === true) !== enabled)
      throw Error("测试模式状态尚未确认，请查看工作台最新显示。");
    const message = $("mode-notice");
    message.dataset.projectId = project.id;
    message.dataset.enabled = String(enabled);
    setText(message, enabled
      ? "新需求将使用测试模式，可修改真实项目。已有需求和补票沿用原模式。"
      : "新需求将使用默认模式。已有需求和补票沿用原模式，先前改动与记录都会保留。");
    setHidden(message, false);
  } catch (error) {
    showError(error);
  } finally {
    savingMode = $("test-mode").disabled = false;
  }
};
$("mode-comparison").onclick = async () => {
  const project = state.projects.find(p => p.id === projectId);
  if (!project || !canCompare()) return;
  $("mode-comparison").disabled = true;
  try {
    const [{ comparisonPanel }, comparison] = await Promise.all([
      import("./mode-comparison.js"), currentComparison() ?? api("mode-comparison", { projectId }),
    ]);
    if (project.id !== projectId || $("modal").open) return;
    $("modal-title").textContent = "效果对比 · " + project.name;
    $("form-error").textContent = "";
    $("cancel").textContent = "关闭";
    $("modal-form").onsubmit = event => event.preventDefault();
    $("modal-form").querySelector("[type=submit]").hidden = true;
    $("fields").replaceChildren(comparisonPanel(comparison, project));
    $("modal").showModal();
  } catch (error) {
    showError(error);
  } finally {
    $("mode-comparison").disabled = false;
  }
};
$("check-settings").onclick = () => {
  $("modal-title").textContent = "后台检查";
  $("form-error").textContent = "";
  $("cancel").textContent = "关闭";
  $("modal-form").onsubmit = (event) => event.preventDefault();
  $("modal-form").querySelector("[type=submit]").hidden = true;
  const jobs = (state.checkJobs ?? []).filter((job) => job.projectId === projectId).slice(-20).reverse();
  $("fields").replaceChildren(node("p", "按原票冻结的检查命令执行。责任成员提交检查，累计检查达到条件时自动排队。", "muted"));
  if (!jobs.length) $("fields").append(node("p", "暂无后台检查记录"));
  for (const job of jobs) {
    const task = state.tasks.find((item) => item.id === (job.taskId ?? job.taskIds?.[0]));
    const summary = `${task?.ticketKey ?? task?.title ?? "累计检查"} · ${job.check.id} · ${job.state}`;
    $("fields").append(node("p", summary));
    if (task) $("fields").append(button("查看原票与检查记录", () => detail(task.id)));
  }
  if (!$("modal").open) $("modal").showModal();
};
$("patrol-settings").onclick = () => {
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) return;
  form("自动巡检", [{
    name: "enabled", label: "项目巡检", value: project.autoPatrol === false ? "off" : "on",
    options: [["on", "开启巡检和有限续接"], ["off", "暂停自动巡检"]],
  }], (values, op) => call("setAutoPatrol", { projectId: project.id, enabled: values.enabled === "on" }, op), "保存");
  $("fields").append(node("p", "巡检查看已开启角色的会话状态。确认空闲且仍有责任时有限重试。异常和待对账情况显示在团队会话。", "muted"));
};
$("cancel").onclick = () => $("modal").close();
let modalPointerDownOnBackdrop = false;
$("modal").addEventListener("pointerdown", (event) => {
  modalPointerDownOnBackdrop = event.target === $("modal");
});
$("modal").addEventListener("click", (event) => {
  const startedOnBackdrop = modalPointerDownOnBackdrop;
  modalPointerDownOnBackdrop = false;
  if (event.target !== $("modal")) return;
  if (event.detail > 0 && !startedOnBackdrop) return;
  if ($("modal-form").querySelector("[type=submit]").hidden) {
    $("modal").close();
  }
});
function showDimensions(title, record) {
  const section = node("section", undefined, "quality-dimensions");
  section.append(node("h3", title));
  if (record) section.append(node("p", formatQualitySummary(record)));
  for (const [key, label] of Object.entries(qualityDimensions)) {
    const item = record?.dimensions?.[key];
    const row = node("div", undefined, "quality-row");
    row.dataset.result = item?.state ?? "missing";
    row.append(node("strong", label), node("span", qualityStateLabel(item?.state)));
    if (item?.evidence) row.append(node("p", item.evidence));
    if (item?.evidenceJobs?.length) row.append(node("small", "检查：" + item.evidenceJobs.map(({ checkId }) => checkId).join("、")));
    section.append(row);
  }
  return section;
}
async function showRoundAcceptance(requirementId) {
  const review = await call("roundAcceptance", { requirementId });
  if (review.error) throw Error(review.message ?? review.next ?? review.error);
  if (review.state !== "ready") {
    form("整轮验收进度", [], () => {});
    $("cancel").textContent = "关闭";
    $("modal-form").querySelector("[type=submit]").hidden = true;
    const lines = (review.pending ?? []).map(item =>
      `${item.ticketKey ?? item.title} · ${status[item.state] ?? (item.state === "planned" ? "待派发" : item.state)}`);
    for (const item of review.skipped ?? []) lines.push(`${item.ticketKey ?? item.taskId} · ${item.reason}`);
    $("fields").append(node("pre", lines.join("\n") || (review.state === "accepted" ? "本轮已验收" : "暂无可验收的清单")));
    return;
  }
  const fields = [{ name: "evidence", label: "整轮实际试用结果", multiline: true }];
  if (review.drifted.length) fields.push({ name: "reason", multiline: true,
    label: `以下票的候选已变化，请填写变化原因并确认已试用清单中的最终版本：${review.drifted.join("、")}` });
  form("整轮验收", fields, async (values, op) => {
    const result = await call("closeRound", { requirementId, reviewId: review.reviewId, ...values,
      ...(review.drifted.length && { confirmDrift: true }) }, op);
    if (result.state !== "accepted") throw Error(result.reason ?? result.message ?? result.next ?? "整轮验收尚未登记");
  }, "确认整轮通过");
  const checklist = node("section");
  for (const step of review.steps) {
    checklist.append(node("h3", [step.ticketKey, step.title].filter(Boolean).join(" · ")), node("pre", step.instructions));
    for (const ac of step.expected) checklist.append(node("p", `预期 · ${ac.text}`));
    if (step.limits) checklist.append(node("p", `限制 · ${step.limits}`, "muted"));
  }
  $("fields").prepend(checklist);
}
async function detail(taskId) {
  // Reused cards may outlive a snapshot. Always open the latest ticket and
  // its matching receipts, including when connected to a legacy service.
  const summary = state.tasks.find(t => t.id === taskId);
  if (!summary) return;
  $("modal-title").textContent = summary.title;
  const loading = node("p", "正在读取原票与检查记录…", "muted");
  $("fields").replaceChildren(loading);
  $("form-error").textContent = "";
  $("cancel").textContent = "关闭";
  $("modal-form").onsubmit = (event) => event.preventDefault();
  $("modal-form").querySelector("[type=submit]").hidden = true;
  if (!$("modal").open) $("modal").showModal();
  try {
    const entry = usingLegacySnapshot ? { task: summary,
      requirement: state.requirements.find(item => item.id === summary.requirementId),
      checkJobs: (state.checkJobs ?? []).filter(job => job.taskId === summary.id || job.taskIds?.includes(summary.id)) }
      : await api("task-detail", { taskId: summary.id });
    if (loading.isConnected && $("modal").open) {
      loading.remove();
      renderDetail(entry);
    }
  } catch (error) {
    if (loading.isConnected && $("modal").open) loading.textContent = error.message;
  }
}
function renderDetail({ task, requirement, checkJobs }) {
  const timing = task.waitTimings;
  const seconds = ms => (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
  const content = [
    `任务：${task.id}`,
    canCompare() && `所属需求模式：${task.testMode ? "测试模式" : "默认模式"}`,
    `状态：${taskStatus(task)} / 风险：${riskLabels[task.risk] ?? "未标记风险"}`,
    task.sources?.spec?.file && `冻结规格：${task.sources.spec.file} · ${task.sources.spec.digest?.slice(0, 8) ?? "—"}`,
    `版本：${task.revision}`,
    `受理：${new Date(task.acceptedAt).toLocaleString()}`,
    `会话送达：${task.deliveredAt ? new Date(task.deliveredAt).toLocaleString() : "尚无回执"}`,
    `报告入库：${task.reportedAt ? new Date(task.reportedAt).toLocaleString() : "尚未报告"}`,
    `需求：${requirement?.text}`,
    `任务：${task.description}`,
    task.ownerSilentForMs > 0 && `成员静默：${Math.floor(task.ownerSilentForMs / 60000)} 分钟 · 最近心跳 ${task.lastHeartbeatAt ? new Date(task.lastHeartbeatAt).toLocaleTimeString() : "未知"} · 回合 ${task.lastTurnState}`,
    task.supersededBy && `后继票：${task.supersededBy}（历史证据保留）`,
    task.releasedScope && `范围已释放：${task.releasedScope.reason}`,
    task.scopePending && "等待开发登记具体文件范围",
    task.scopeWait && `文件占用等待：${task.scopeWait.peerId} · ${[...task.scopeWait.reads, ...task.scopeWait.writes].join("、")}`,
    task.scopePolicy?.allow?.length && `可申请范围（未登记不占用）：${task.scopePolicy.allow.join("、")}`,
    task.scopePolicy?.deny?.length && `禁止扩写：${task.scopePolicy.deny.join("、")}`,
    `写入范围：${task.writes.join("、")}`,
    `读取范围：${task.reads.join("、")}`,
    task.contextReads?.length && `背景阅读（不锁写入）：${task.contextReads.join("、")}`,
    `共享资源：${task.resources.join("、") || "无"}`,
    `依赖任务：${task.dependencies.join("、") || "无"}`,
    task.ticketKey && `规划票编号：${task.ticketKey}`,
    requirement?.source && `用户确认依据：${requirement.source}`,
    task.waitReason && `等待：${task.waitReason}`,
    timing && (timing.trackedSince || timing.checkQueueMs > 0) &&
      `分段等待：前置 ${timing.trackedSince ? seconds(timing.dependencyMs) : "—"} · 资源／范围 ${timing.trackedSince ? seconds(timing.resourceMs) : "—"} · 成员 ${timing.trackedSince ? seconds(timing.memberMs) : "—"} · 检查排队 ${seconds(timing.checkQueueMs)}`,
    task.developerChecksPending && "责任开发待登记检查配方",
    task.blockedBy?.map(blocker => blocker.detail ?? blocker.code).join("；"),
    !task.readOnly && !task.verification && "旧票缺少冻结契约，历史仍可查看；剩余工作由主控用正式计划登记后继票。",
    task.progress && `进度：${task.progress}`,
    task.reworkReason && `返工原因：${task.reworkReason}`,
    task.trialInstructions && `试用步骤：${task.trialInstructions}`,
    task.acceptance && `验收：${task.acceptance.evidence ?? task.acceptance}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  $("fields").append(node("pre", content));
  const report = task.reports.findLast((item) => item.revision === task.revision && item.candidate === task.candidate);
  const review = report && task.reviews.findLast((item) => item.candidate === report.candidate &&
    (item.revision !== undefined ? item.revision === report.revision : item.at >= report.at));
  $("fields").append(showDimensions("当前候选 · 开发自测", report));
  if (task.risk === "high" || review) $("fields").append(showDimensions("当前候选 · 独立审查", review));
  else $("fields").append(node("p", "本票不要求独立审查", "muted"));
  if (task.controllerEvidence)
    $("fields").append(node("pre", "主控证据核对\n" + JSON.stringify(task.controllerEvidence, null, 2)));
  for (const report of task.reports)
    $("fields").append(
      node("pre", "开发交付\n" + formatQualitySummary(report) + "\n" + JSON.stringify(report, null, 2)),
    );
  for (const report of task.blockedReports ?? [])
    $("fields").append(node("pre", "开发交付受阻 · 未受理候选\n" + formatQualitySummary(report) + "\n" + JSON.stringify(report, null, 2)));
  for (const review of task.reviews)
    $("fields").append(
      node("pre", "独立审查\n" + formatQualitySummary(review) + "\n" + JSON.stringify(review, null, 2)),
    );
  const actions = node("div", undefined, "detail-actions");
  const checkClassifications = {
    "contract-invalid": "契约需对账",
    "evidence-missing": "证据待补",
    "quality-failed": "已确认质量问题",
    "environment-failed": "环境/前置失败",
  };
  for (const job of checkJobs) {
    const classification = checkClassifications[job.classification];
    $("fields").append(node("p", `后台检查 · ${job.check.id} · ${job.state}${job.source === "bridge-direct" ? " · 直连桥接" : ""}${classification ? " · " + classification : ""}${job.error ? " · " + job.error : ""}`));
    if (job.environmentFailure && job.hint) $("fields").append(node("p", job.hint));
    if (job.output) $("fields").append(button("查看检查日志", async () => {
      const evidence = await call("checkEvidence", { jobId: job.id });
      if ($("modal").open) $("fields").append(node("pre", evidence.log || "无输出"));
    }));
    if (job.state === "uncertain") actions.append(button("核对中断检查…", () =>
      form("确认旧检查已结束", [{ name: "evidence", label: "旧进程已退出、资源可安全复用的依据", multiline: true }],
        (values, op) => call("reconcileCheck", { jobId: job.id, ...values }, op))));
  }
  if (task.state === "ready" && task.verification && !isHistoricalTicket(task))
    $("fields").append(node("p", "等待主控核对证据并汇总试用步骤。", "muted"));
  if (task.state === "ready" && task.readOnly && !isHistoricalTicket(task))
    actions.append(
      button("主控汇总试用", () =>
        form(
          "保存本票试用步骤",
          [
            {
              name: "instructions",
              label: "启动方式、试用步骤与已知限制",
              multiline: true,
            },
          ],
          (v, op) => call("summarize", { taskId: task.id, ...v }, op),
        ),
      ),
    );
  if (task.state === "trial" && (task.readOnly || task.verification) && !isHistoricalTicket(task)) {
    if (task.requirementId) actions.append(button("查看整轮验收", () => showRoundAcceptance(task.requirementId)));
    const single = node("details");
    single.append(node("summary", "单票提前验收"),
      button("记录单票结论", () =>
        form(
          "用户业务验收",
          [
            {
              name: "evidence",
              label: "实际试用结果与验收记录",
              multiline: true,
            },
          ],
          (v, op) => call("accept", { taskId: task.id, ...v }, op),
        ),
      ),
    );
    actions.append(single);
  }
  if (
    [
      "changes_requested",
      "ready",
      "trial",
      "waiting_review",
      "waiting_verification",
      "waiting_batch",
      "reviewing",
    ].includes(task.state)
  )
    actions.append(
      button("安排返工", () =>
        form(
          "沿原票返工",
          [{ name: "reason", label: "问题与返工要求", multiline: true }],
          (v, op) => call("rework", { taskId: task.id, ...v }, op),
        ),
      ),
    );
  for (const q of task.questions) {
    $("fields").append(
      node("pre", `问题：${q.text}\n答复：${q.answer ?? "待处理"}`),
    );
    if (!q.answer)
      actions.append(
        button("答复问题", () =>
          form(
            "答复：" + q.text,
            [{ name: "text", label: "答复", multiline: true }],
            (v, op) =>
              call("answer", { taskId: task.id, questionId: q.id, ...v }, op),
          ),
        ),
      );
  }
  $("fields").append(actions);
  if (!$("modal").open) $("modal").showModal();
}

function clearRoleDropIndicators() {
  const container = $("roles");
  if (!container) return;
  for (const el of container.querySelectorAll("article.role")) {
    el.classList.remove("drop-before", "drop-after");
    delete el.dataset.dropAxis;
  }
  for (const line of container.querySelectorAll(".role-drop-line")) {
    line.remove();
  }
}

function attachRoleReorder(card, role, currentProjectId) {
  let holdTimer = null;
  let dragStart = null;
  let dropTarget = null;
  let ghost = null;
  let ghostOffset = null;

  const isSameTarget = (a, b) =>
    a === b || (a && b && a.id === b.id && a.after === b.after && a.axis === b.axis);

  const applyDropTarget = (next) => {
    if (isSameTarget(dropTarget, next)) return;
    dropTarget = next;
    clearRoleDropIndicators();
    if (!next) return;
    const targetEl = [...$("roles").querySelectorAll("article.role")]
      .find((el) => el.dataset.roleId === next.id);
    if (!targetEl) return;
    targetEl.classList.add(next.after ? "drop-after" : "drop-before");
    targetEl.dataset.dropAxis = next.axis;
    const line = node("span", undefined, "role-drop-line");
    line.setAttribute("aria-hidden", "true");
    targetEl.append(line);
  };

  const cleanupListeners = () => {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", onWindowBlur);
  };

  const cancelPendingHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    dragStart = null;
    cleanupListeners();
  };

  const finishDrag = (commit) => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    cleanupListeners();
    if (draggingRoleId !== role.id) {
      dragStart = null;
      return;
    }
    const finalTarget = dropTarget;
    if (dragStart?.pointerId != null) {
      try {
        if (card.hasPointerCapture?.(dragStart.pointerId)) {
          card.releasePointerCapture(dragStart.pointerId);
        }
      } catch {}
    }
    card.classList.remove("is-dragging");
    document.body.classList.remove("is-reordering-roles");
    if (ghost) {
      ghost.remove();
      ghost = null;
    }
    clearRoleDropIndicators();
    dropTarget = null;
    ghostOffset = null;
    dragStart = null;

    if (commit && finalTarget && finalTarget.id !== role.id) {
      const existingOrder = loadRoleOrder(currentProjectId);
      const activeIds = orderedRoles(
        (state?.roles ?? []).filter((x) => x.projectId === currentProjectId && !x.archivedAt),
        existingOrder,
      ).map((x) => x.id);
      const nextActiveIds = moveRoleInOrder(activeIds, role.id, finalTarget.id, finalTarget.after);
      const activeSet = new Set(nextActiveIds);
      const preservedInactive = existingOrder.filter((id) => !activeSet.has(id));
      saveRoleOrder(currentProjectId, [...nextActiveIds, ...preservedInactive]);
    }

    draggingRoleId = null;
    suppressRoleClick = true;
    setTimeout(() => { suppressRoleClick = false; }, 0);
    render();
  };

  const updateDragPosition = (clientX, clientY) => {
    if (ghost && ghostOffset) {
      ghost.style.left = `${clientX - ghostOffset.x}px`;
      ghost.style.top = `${clientY - ghostOffset.y}px`;
    }
    const items = [...$("roles").querySelectorAll("article.role")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.dataset.roleId,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });
    applyDropTarget(findRoleDropTarget(items, role.id, clientX, clientY));
  };

  function onPointerMove(e) {
    if (!dragStart) return;
    if (dragStart.pointerId != null && e.pointerId != null && e.pointerId !== dragStart.pointerId) return;
    if (draggingRoleId !== role.id) {
      if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 6) {
        cancelPendingHold();
      }
      return;
    }
    updateDragPosition(e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    if (!dragStart) return;
    if (dragStart.pointerId != null && e.pointerId != null && e.pointerId !== dragStart.pointerId) return;
    if (draggingRoleId !== role.id) {
      cancelPendingHold();
      return;
    }
    updateDragPosition(e.clientX, e.clientY);
    finishDrag(true);
  }

  function onPointerCancel(e) {
    if (!dragStart) return;
    if (dragStart.pointerId != null && e.pointerId != null && e.pointerId !== dragStart.pointerId) return;
    if (draggingRoleId !== role.id) {
      cancelPendingHold();
      return;
    }
    finishDrag(false);
  }

  function onKeyDown(e) {
    if (e.key === "Escape") finishDrag(false);
  }

  function onWindowBlur() {
    if (draggingRoleId === role.id) finishDrag(false);
    else cancelPendingHold();
  }

  card.addEventListener("dragstart", (e) => e.preventDefault());
  card.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || draggingRoleId) return;
    if (e.target.closest(".role-actions, .role-menu, .role-more-wrap, .card-appearance, a, input, select, textarea, button:not(.role-name)")) {
      return;
    }
    if ($("roles").querySelectorAll("article.role").length < 2) return;
    dragStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!dragStart) return;
      draggingRoleId = role.id;
      if (openRoleMenu) {
        openRoleMenu = null;
        document.querySelectorAll(".role.is-menu-open").forEach((c) => c.classList.remove("is-menu-open"));
        document.querySelectorAll(".role-menu").forEach((m) => { m.hidden = true; });
      }
      const rect = card.getBoundingClientRect();
      ghostOffset = { x: dragStart.x - rect.left, y: dragStart.y - rect.top };
      ghost = card.cloneNode(true);
      ghost.classList.remove("is-dragging", "is-menu-open", "drop-before", "drop-after");
      ghost.classList.add("role-drag-ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      ghost.setAttribute("aria-hidden", "true");
      for (const menu of ghost.querySelectorAll(".role-menu")) menu.remove();
      document.body.append(ghost);
      card.classList.add("is-dragging");
      document.body.classList.add("is-reordering-roles");
      try { card.setPointerCapture(dragStart.pointerId); } catch {}
    }, 240);
  });
}

function roleCardInputs(r, totalCount) {
  const delivery = roleDeliveryPresentation(r);
  return [r.projectId, totalCount > 1, r.provider, r.name, r.kind, r.customLabel, r.isPrimary, r.sessionId,
    r.enabled, r.nativeCodex, r.resumeStatus, r.codexDeliveryIssue, delivery.issue, delivery.rearm,
    delivery.rearm && r.connected, roleActions.get(r.id)];
}

function updateRoleStatus(card, r) {
  const connState = !r.sessionId ? "unbound" : !r.connected ? "offline" : r.state === "running" ? "running" : "idle";
  const connText = !r.sessionId ? "待绑定" : !r.connected ? "离线" : r.state === "running" ? "运行中" : "空闲";
  const dot = card.querySelector(".role-dot");
  if (dot.dataset.status !== connState) dot.dataset.status = connState;
  setText(dot, connText);
  const roleKind = r.customLabel ? `${r.customLabel}(${roleLabels[r.kind] ?? legacyRoleLabels[r.kind]})` : (roleLabels[r.kind] ?? legacyRoleLabels[r.kind]);
  const metaParts = [roleKind, r.isPrimary ? "通知负责人" : "",
    r.sessionId ? `待输入 ${r.pending ?? 0}` : "等待会话绑定"].filter(Boolean);
  setText(card.querySelector(".role-meta"), metaParts.join(" · "));
}

function roleCard(r, totalCount, currentProjectId) {
  const isCodex = r.provider === "codex";
  const card = node("article", undefined, "role");
  card.dataset.roleId = r.id;
  card.dataset.state = r.enabled ? "enabled" : r.sessionId ? "paused" : "unbound";
  card.dataset.reorderable = totalCount > 1 ? "true" : "false";
  card.draggable = false;
  const head = node("div", undefined, "role-head");
  const identity = node("div", undefined, "role-heading");
  const harness = isCodex ? "Codex" : "DSH";
  const icon = node("span", undefined, "role-harness-icon");
  icon.title = harness;
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", harness);
  icon.innerHTML = isCodex ? codexIcon : dshIcon;
  const name = button(r.name, () => {
    if (suppressRoleClick) {
      suppressRoleClick = false;
      return;
    }
    renameMember(r);
  }, "role-name");
  name.title = "点击改名";
  name.setAttribute("aria-label", `修改成员名称：${r.name}`);
  identity.append(icon, name);
  head.append(identity, node("span", undefined, "role-dot"));
  card.append(head, node("p", undefined, "role-meta"));

  const delivery = roleDeliveryPresentation(r);
  const activity = roleActions.get(r.id);
  const alertText = activity?.error || activity?.pending ? activity.message :
    r.codexDeliveryIssue || delivery.issue || activity?.message;
  if (alertText) {
    const line = node("p", alertText, "role-feedback" + (activity?.error || delivery.issue || r.codexDeliveryIssue ? " role-feedback-error" : ""));
    line.title = alertText;
    line.setAttribute("role", activity?.error ? "alert" : "status");
    card.append(line);
  }

  const legacyCodex = isCodex && r.sessionId && !r.nativeCodex;
  if (isCodex && (!r.sessionId || legacyCodex)) card.append(node("p", legacyCodex
    ? "请在 Codex App 的原对话申请绑定。要换对话，先在成员菜单解绑。"
    : "在 Codex App 中用 lingflow_connect 申请绑定。", "role-feedback"));
  const mainBtn = button(
    !r.sessionId || legacyCodex && !r.enabled ? "等待绑定" : r.enabled ? "暂停投递" : "开启角色",
    () => changeRoleDelivery(r, !r.enabled),
    r.enabled ? "role-primary-btn is-enabled" : "role-primary-btn is-paused",
  );
  mainBtn.title = !r.sessionId || legacyCodex && !r.enabled ? ("在 " + harness + " 会话申请绑定") :
    r.enabled ? "保留原任务，暂停 LingFlow 的投递及此角色的团队工具访问；不会终止宿主会话" :
      "恢复投递与团队工具，沿原会话续接";
  mainBtn.disabled = !r.sessionId || legacyCodex && !r.enabled || Boolean(activity?.pending);

  const extraItems = [];
  if (delivery.rearm) {
    const rearm = button("恢复未读投递", async () => {
      openRoleMenu = null;
      const result = await call(delivery.rearm.command, delivery.rearm.args);
      if (result.state === "blocked") throw Error(result.detail);
      await refresh();
    });
    rearm.disabled = !r.connected || Boolean(activity?.pending);
    extraItems.push(rearm);
  }
  if (r.enabled && r.sessionId) {
    const resume = button("续接原会话", () => { openRoleMenu = null; return changeRoleDelivery(r, true, true); });
    resume.disabled = Boolean(activity?.pending) || ["offline", "waiting-idle"].includes(r.resumeStatus);
    extraItems.push(resume);
  }
  if (r.sessionId) {
    const unbind = button("解绑会话", () => { openRoleMenu = null; return unbindMember(r); });
    unbind.disabled = Boolean(activity?.pending);
    extraItems.push(unbind);
  }
  if (r.kind === "controller" && !r.isPrimary) {
    extraItems.push(button("设为通知负责人", async () => {
      openRoleMenu = null;
      await call("setPrimaryController", { roleId: r.id });
      await refresh();
    }));
  }
  if (!r.isPrimary && !r.enabled) {
    extraItems.push(button("归档成员", () => {
      openRoleMenu = null;
      form(`归档「${r.name}」？`, [], (_v, op) => call("archiveRole", { roleId: r.id }, op), "归档成员");
      $("fields").append(node("p", "成员会从当前团队移除。未完成的原票和协作记录保留，由主控另行处理。"));
    }));
  }

  const actions = node("div", undefined, "role-actions");
  actions.append(mainBtn);
  if (extraItems.length) {
    const moreWrap = node("div", undefined, "role-more-wrap");
    const menu = node("div", undefined, "role-menu");
    const isMenuOpen = openRoleMenu === r.id;
    menu.hidden = !isMenuOpen;
    if (isMenuOpen) card.classList.add("is-menu-open");
    menu.append(...extraItems);
    const moreBtn = button("···", (e) => {
      e?.stopPropagation();
      openRoleMenu = openRoleMenu === r.id ? null : r.id;
      document.querySelectorAll(".role.is-menu-open").forEach((c) => c.classList.remove("is-menu-open"));
      document.querySelectorAll(".role-menu").forEach((m) => { m.hidden = true; });
      const nextOpen = openRoleMenu === r.id;
      menu.hidden = !nextOpen;
      card.classList.toggle("is-menu-open", nextOpen);
    }, "role-more-btn");
    moreBtn.title = "更多成员操作";
    moreBtn.setAttribute("aria-label", "更多成员操作");
    moreWrap.append(moreBtn, menu);
    actions.append(moreWrap);
  }
  card.append(actions);
  try {
    decorateRoleCard(card, r);
  } catch (error) {
    console.warn("角色卡外观装饰失败", error);
  }
  if (totalCount > 1) attachRoleReorder(card, r, currentProjectId);
  return card;
}

const taskList = node("div", undefined, "task-list");
$("board").append(taskList);
let lastBoard, footerKey;

function render() {
  const project = state.projects.find((p) => p.id === projectId);
  setHidden($("empty"), !!project);
  for (const id of ["workspace", "delete-project", "project-tools", "controller-settings", "check-settings"])
    setHidden($(id), !project);
  const canSwitch = !!project && canCompare();
  setHidden($("mode-controls"), !canSwitch);
  const testMode = project?.testMode === true;
  if (!canSwitch || $("mode-notice").dataset.projectId !== projectId ||
      $("mode-notice").dataset.enabled !== String(testMode)) setHidden($("mode-notice"), true);
  if (canSwitch) {
    $("test-mode").setAttribute("aria-checked", String(testMode));
    setText($("test-mode"), testMode ? "测试模式 · 开" : "测试模式 · 关");
  }
  setText($("project-title"), project?.name ?? "让协作有始有终。");
  setText($("project-path"), project?.root ?? "连接真实会话，从一次明确的需求开始。");
  $("project-path").classList.toggle("is-path", !!project);
  setHidden($("project-count"), !state.projects.length);
  setText($("project-count"), state.projects.length);
  if (!draggingProjectId)
    renderRows($("projects"), orderedProjects(state.projects), p => p.id, p => [p.name, p.root, p.id === projectId], projectItem);
  if (!project) {
    if (lastBoard) {
      for (const parent of [taskList, $("spec-metrics"), $("roles"), $("requests"), $("notices")])
        renderRows(parent, []);
      $("board").querySelector(".board-footer")?.remove();
      lastBoard = footerKey = undefined;
    }
    return;
  }
  setText($("patrol-settings"), project.autoPatrol === false ? "自动巡检 · 已暂停" : "自动巡检 · 已开启");
  const activeRoles = orderedRoles(
    state.roles.filter((r) => r.projectId === projectId && !r.archivedAt),
    loadRoleOrder(projectId),
  );
  setText($("roles-count"), `(${activeRoles.length})`);
  if (!draggingRoleId) {
    renderRows($("roles"), activeRoles, r => r.id,
      r => roleCardInputs(r, activeRoles.length), r => roleCard(r, activeRoles.length, projectId), updateRoleStatus);
  }
  setHidden($("no-roles"), $("roles").childElementCount > 0);
  const names = new Map(activeRoles.map(r => [r.id, r.name]));
  const pending = state.requests.filter(r => !r.confirmed && !r.cancelledAt && names.has(r.roleId));
  renderRows($("requests"), pending, r => r.id, r => [r.provider, names.get(r.roleId), r.sessionId], r => {
    const row = node("div", `绑定申请 · ${r.provider === "codex" ? "Codex" : "DSH"} · ${names.get(r.roleId)} · ${r.sessionId}`, "binding");
    row.append(button("确认绑定", async () => {
      await call("confirmBinding", { requestId: r.id });
      await refresh();
    }));
    return row;
  });
  renderBoard();
  renderNotices();
}

$("spec-scope").onchange = () => {
  specSelection.set(projectId, $("spec-scope").value);
  taskPage = 1;
  render();
};
for (const btn of $("risk-filters").querySelectorAll(".filter-pill"))
  btn.onclick = () => { riskFilter = btn.dataset.risk; taskPage = 1; render(); };

function renderBoard() {
  const selection = specSelection.get(projectId);
  const projectPlanned = (state.plannedTickets ?? []).filter((item) => item.projectId === projectId);
  const version = JSON.stringify([projectId, selection, riskFilter, showHistory, projectPlanned]);
  if (lastBoard?.version === version && lastBoard.page === taskPage && sameBoardTasks(lastBoard.tasks, state.tasks)) {
    // Do not retain an extra copy of all tickets during role-only updates.
    lastBoard.tasks = state.tasks;
    return;
  }
  const boardScope = specBoard(state.tasks, projectId, selection, projectPlanned);
  const { selected, tasks: visibleTasks, plannedTickets: visiblePlanned = [] } = boardScope;
  window.lingflowDesktop?.select({ projectId, specKey: specSelection.get(projectId) ?? "current" });
  const picker = $("spec-scope");
  const scopes = specChoices(boardScope);
  const optionsKey = JSON.stringify(scopes);
  if (picker.dataset.options !== optionsKey) {
    picker.replaceChildren(...scopes.map(([value, label]) => {
      const option = node("option", label);
      option.value = value;
      return option;
    }));
    picker.dataset.options = optionsKey;
  }
  if (picker.value !== boardScope.selectionKey) picker.value = boardScope.selectionKey;
  const currentTasks = visibleTasks.filter(task => !isHistoricalTicket(task));
  const historicalTasks = visibleTasks.filter(task => isHistoricalTicket(task));
  const count = (field, value) => currentTasks.filter((task) => task[field] === value).length;
  const closedStates = new Set(["ready", "trial", "accepted"]);
  const closedCount = currentTasks.filter((task) => closedStates.has(task.state)).length;
  const acceptedCount = count("state", "accepted");
  const totalCurrent = currentTasks.length;
  const percent = totalCurrent ? Math.round((closedCount / totalCurrent) * 1000) / 10 : 0;
  const lowCount = count("risk", "low");
  const medCount = count("risk", "medium");
  const highCount = count("risk", "high");
  const columns = ticketColumns(visibleTasks);
  const activeReviewCount = (columns[0]?.tasks.length ?? 0) + (columns[1]?.tasks.length ?? 0);

  for (const btn of $("risk-filters").querySelectorAll(".filter-pill")) {
    btn.classList.toggle("is-active", btn.dataset.risk === riskFilter);
  }

  const versionText = selected?.kind === "cycle"
    ? `冻结 ${selected.versions.length} 版`
    : selected ? `冻结 ${selected.digest.slice(0, 6)}` : "未登记";
  const rounds = readyRounds(currentTasks, state.tasks, projectPlanned);
  renderRows($("spec-metrics"), [
    { id: "progress", inputs: [projectId, versionText, closedCount, totalCurrent, acceptedCount, visiblePlanned.length, rounds],
      build: () => progressMetric(versionText, closedCount, totalCurrent, acceptedCount, percent, visiblePlanned.length, rounds) },
    { id: "risk", inputs: [lowCount, medCount, highCount], build: () => riskMetric(lowCount, medCount, highCount) },
    { id: "active", inputs: activeReviewCount, build: () => activeMetric(activeReviewCount) },
    { id: "history", inputs: [historicalTasks.length, showHistory], build: () => historyMetric(historicalTasks.length) },
  ], metric => metric.id, metric => metric.inputs, metric => metric.build());

  const delivered = columns[2]?.tasks ?? [];
  const orderedTasks = [
    ...[...(columns[0]?.tasks ?? [])].reverse(),
    ...[...(columns[1]?.tasks ?? [])].reverse(),
    ...delivered.filter(t => !isHistoricalTicket(t)).reverse(),
    ...(showHistory ? delivered.filter(isHistoricalTicket).reverse() : []),
  ].filter((t) => riskFilter === "all" || t.risk === riskFilter);
  const filteredPlanned = visiblePlanned.filter((p) => riskFilter === "all" || p.risk === riskFilter);
  const boardItems = [
    ...orderedTasks.map((item) => ({ kind: "task", item })),
    ...filteredPlanned.map((item) => ({ kind: "planned", item })),
  ];
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(boardItems.length / pageSize));
  taskPage = Math.min(Math.max(1, taskPage), totalPages);
  const displayedItems = boardItems.slice((taskPage - 1) * pageSize, taskPage * pageSize);

  renderRows(taskList, displayedItems.length ? displayedItems : [{ kind: "empty" }],
    ({ kind, item }) => kind === "planned" ? JSON.stringify([kind, item.requirementId, item.key, item.id]) :
      kind === "task" ? "task:" + item.id : "empty",
    ({ kind, item }) => kind === "task" ? [item.risk, item.ticketKey, item.title, item.testMode, taskStatus(item),
      isHistoricalTicket(item), item.waitReason, item.progress] : item, ticketCard);
  const nextFooter = boardItems.length > pageSize ? `${boardItems.length}:${taskPage}` : "";
  if (footerKey !== nextFooter) {
    $("board").querySelector(".board-footer")?.remove();
    if (nextFooter) $("board").append(boardFooter(boardItems.length, totalPages));
    footerKey = nextFooter;
  }
  lastBoard = { version, page: taskPage, tasks: state.tasks };
}

function progressMetric(versionText, closedCount, totalCurrent, acceptedCount, percent, plannedCount, rounds) {
  const m1 = node("div", undefined, "metric-card");
  m1.append(node("div", `收口进度（${versionText}）`, "metric-label"));
  const m1Row = node("div", undefined, "metric-row");
  const m1Val = node("div", undefined, "metric-value");
  m1Val.innerHTML = `${closedCount} <span>/ ${totalCurrent}</span>`;
  const m1Right = node("span", `已验收 ${acceptedCount} · ${percent}%`, "metric-pct");
  m1Row.append(m1Val, m1Right);
  const m1Bar = node("div", undefined, "metric-bar");
  const m1Fill = node("div", undefined, "metric-bar-fill");
  m1Fill.style.width = `${totalCurrent ? (closedCount / totalCurrent) * 100 : 0}%`;
  m1Bar.append(m1Fill);
  m1.append(m1Row, m1Bar);
  if (plannedCount) {
    m1.append(node("div", `已规划待派发 ${plannedCount} 张（不计入收口分母）`, "metric-sub metric-planned-note"));
  }
  if (rounds.length) {
    const picker = node("select");
    if (rounds.length > 1) {
      picker.setAttribute("aria-label", "选择验收轮次");
      const previous = $("spec-metrics").querySelector("select")?.value;
      for (const [id, label] of rounds) {
        const option = node("option", `含 ${label} 的需求`);
        option.value = id;
        if (id === previous) option.selected = true;
        picker.append(option);
      }
      m1.append(picker);
    }
    m1.append(button("整轮验收", () => showRoundAcceptance(picker.value || rounds[0][0])));
  }

  return m1;
}

function riskMetric(lowCount, medCount, highCount) {
  const m2 = node("div", undefined, "metric-card");
  m2.append(node("div", "风险分布", "metric-label"));
  const m2Row = node("div", undefined, "metric-risk-nums");
  m2Row.append(
    node("span", `低 ${lowCount}`, "risk-low"),
    node("span", " / ", "risk-sep"),
    node("span", `中 ${medCount}`, "risk-med"),
    node("span", " / ", "risk-sep"),
    node("span", `高 ${highCount}`, "risk-high"),
  );
  const m2Bar = node("div", undefined, "metric-bar metric-risk-bar");
  const riskSum = Math.max(1, lowCount + medCount + highCount);
  for (const [cls, n] of [["seg-low", lowCount], ["seg-med", medCount], ["seg-high", highCount]]) {
    if (!n) continue;
    const seg = node("div", undefined, cls);
    seg.style.width = `${(n / riskSum) * 100}%`;
    m2Bar.append(seg);
  }
  m2.append(m2Row, m2Bar);

  return m2;
}

function activeMetric(activeReviewCount) {
  const m3 = node("div", undefined, "metric-card");
  m3.append(node("div", "进行中 / 审查处理", "metric-label"));
  const m3Row = node("div", undefined, "metric-inline");
  m3Row.append(
    node("span", String(activeReviewCount), "metric-value"),
    node("span", activeReviewCount ? "· 优先置顶展示" : "· 自动折叠空列", "metric-sub"),
  );
  m3.append(m3Row);

  return m3;
}

function historyMetric(historicalCount) {
  const m4 = node("div", undefined, "metric-card metric-card-toggle" + (showHistory ? " is-active" : ""));
  m4.append(node("div", "历史归档票据", "metric-label"));
  const m4Row = node("div", undefined, "metric-inline metric-inline-tight");
  m4Row.append(
    node("span", String(historicalCount), "metric-value"),
    node("span", showHistory ? "张正式Tickets 点击收起" : "张正式Tickets 点击展开全部", "metric-sub"),
  );
  m4.append(m4Row);
  m4.tabIndex = 0;
  m4.setAttribute("role", "button");
  m4.onclick = () => { showHistory = !showHistory; render(); };
  m4.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showHistory = !showHistory; render(); } };

  return m4;
}

function ticketCard(entry, previous) {
  if (entry.kind === "empty") return node("p", "当前筛选下暂无票据", "muted empty-board");
  if (entry.kind === "planned") {
    const p = entry.item;
    const card = node("article", undefined, "task is-planned");
    card.dataset.risk = p.risk ?? "none";
    const depsText = p.dependsOn?.length ? `前置：${p.dependsOn.join("、")}` : "";
    const badgeText = (p.testMode ? "测试模式 · " : "") + (p.requirementClosed ? "该需求已收口 · 未派发" : "已规划 · 待派发");
    card.title = [p.key, p.title, badgeText, depsText].filter(Boolean).join(" · ");

    const left = node("div", undefined, "task-main");
    if (p.key) left.append(node("span", p.key, "task-key"));
    left.append(node("span", p.title ?? p.key, "task-title"));
    if (depsText) left.append(node("span", depsText, "task-deps"));

    const right = node("div", undefined, "task-meta");
    right.append(node("span", badgeText, "planned-badge" + (p.requirementClosed ? " is-closed-req" : "")));
    const riskBadge = node("span", riskLabels[p.risk] ?? "未标记", "risk-badge");
    riskBadge.dataset.risk = p.risk ?? "none";
    right.append(riskBadge);

    card.append(left, right);
    return card;
  }
  const t = entry.item;
  const card = previous ?? node("article", undefined, "task");
  if (!previous) {
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    const taskId = t.id;
    card.onclick = () => detail(taskId);
    card.onkeydown = (e) => { if (e.key === "Enter") detail(taskId); };
    const left = node("div", undefined, "task-main");
    left.append(node("span", t.title, "task-title"));
    const right = node("div", undefined, "task-meta");
    right.append(node("span", undefined, "task-state-text"), node("span", undefined, "risk-badge"));
    card.append(left, right);
  }
  const status = (t.testMode ? "测试模式 · " : "") + taskStatus(t);
  card.title = [t.ticketKey, t.title, status, t.waitReason, t.progress].filter(Boolean).join(" · ");
  card.classList.toggle("is-historical", isHistoricalTicket(t));
  const key = card.querySelector(".task-key");
  if (!t.ticketKey) key?.remove();
  else if (!key) card.querySelector(".task-main").prepend(node("span", t.ticketKey, "task-key"));
  else setText(key, t.ticketKey);
  setText(card.querySelector(".task-title"), t.title);
  setText(card.querySelector(".task-state-text"), status);
  if (card.dataset.risk !== (t.risk ?? "none")) {
    const riskBadge = card.querySelector(".risk-badge");
    riskBadge.dataset.risk = card.dataset.risk = t.risk ?? "none";
    setText(riskBadge, riskLabels[t.risk] ?? "未标记");
  }
  return card;
}

function boardFooter(count, totalPages) {
  const footer = node("div", undefined, "board-footer");
  footer.append(node("span", `共 ${count} 张 · 第 ${taskPage} / ${totalPages} 页`));
  const pager = node("div", undefined, "board-pager");
  const prev = button("上一页", () => { taskPage--; render(); }, "board-page-btn");
  prev.disabled = taskPage <= 1;
  pager.append(prev);
  const pages = totalPages <= 7
    ? Array.from({ length: totalPages }, (_, i) => i + 1)
    : [...new Set([1, taskPage - 1, taskPage, taskPage + 1, totalPages].filter(p => p >= 1 && p <= totalPages))].sort((a, b) => a - b);
  let lastPage = 0;
  for (const p of pages) {
    if (lastPage && p - lastPage > 1) pager.append(node("span", "…", "board-page-ellipsis"));
    const numBtn = button(String(p), () => { taskPage = p; render(); }, "board-page-btn" + (p === taskPage ? " is-active" : ""));
    pager.append(numBtn);
    lastPage = p;
  }
  const next = button("下一页", () => { taskPage++; render(); }, "board-page-btn");
  next.disabled = taskPage >= totalPages;
  pager.append(next);
  footer.append(pager);
  return footer;
}

function renderNotices() {
  const roles = new Set(state.roles.filter(r => r.projectId === projectId).map(r => r.id));
  const notices = state.notices.filter(n => roles.has(n.roleId)).slice(-8).reverse();
  const rows = notices.map(n => {
    const task = state.tasks.find(t => t.id === n.taskId);
    const key = n.id ?? n.key ?? n.summary;
    return { n, task, expanded: expandedNotices.has(key) };
  });
  renderRows($("notices"), rows, ({ n }) => n.id ?? n.key ?? n.summary,
    ({ n, task, expanded }) => [n, task?.id, task?.ticketKey, expanded,
      !n.presentation && task && [task, state.roles.map(r => [r.id, r.name])]], noticeRow);
}

function noticeRow({ n, task }) {
  const report = n.presentation ? n.presentation.report : handoffRecord(n, task);
  const quality = n.presentation ? n.presentation.quality : noticeQualitySummary(n, task);
  const [kind] = (n.key ?? "").split(":");
  const rawSummary = String(n.summary ?? "");
  const jsonMatch = rawSummary.match(/^(.*?)(?:\s*[:：]\s*(\{[\s\S]*\}))$/);
  let displaySummary = jsonMatch ? jsonMatch[1].trim() : rawSummary;
  let parsedJson = null;
  if (jsonMatch) {
    try { parsedJson = JSON.parse(jsonMatch[2]); } catch {}
  }
  if (parsedJson?.from && parsedJson?.to) {
    displaySummary += `  ${String(parsedJson.from).slice(0, 7)} → ${String(parsedJson.to).slice(0, 7)}`;
  }
  const hasBlocking = Boolean(report?.openItems?.some((item) => item.blocking));
  const isAlert = !n.suppressed && (kind === "report-blocked" || kind === "question" || report?.verdict === "changes" || hasBlocking || Boolean(report?.gate?.conflicts?.length) || /漂移|阻断|失败|冲突|异常|告警/.test(rawSummary));
  const row = node("div", undefined, "notice" + (n.readAt ? "" : " is-unread") + (isAlert ? " is-alert" : ""));

  const head = node("div", undefined, "notice-head");
  const headLeft = node("div", undefined, "notice-head-left");
  const tagLabel = n.suppressed ? "仅提示" : /漂移/.test(rawSummary) ? "Git 提交漂移"
    : /spec/i.test(rawSummary) ? "spec 已更新"
    : kind === "report-blocked" ? "交付阻断"
    : kind === "question" ? "成员提问"
    : kind === "review" ? "审查反馈"
    : n.readAt ? "已读取" : "待处理";
  const tag = node("span", tagLabel, "notice-tag");
  tag.dataset.tone = isAlert ? "alert" : /spec/i.test(rawSummary) ? "info" : "neutral";
  headLeft.append(tag);
  if (task?.ticketKey) headLeft.append(node("span", task.ticketKey, "notice-ticket"));
  headLeft.append(node("span", displaySummary, "notice-summary"));

  const detailLines = [
    parsedJson ? "原始 JSON：" + JSON.stringify(parsedJson, null, 2) : null,
    quality ? (quality.fromReviewAssignment ? "开发自测 · " : "") + quality.line : null,
    report?.summary || report?.findings ? excerpt(report.summary ?? report.findings, 600) : null,
    ...(n.presentation?.lines ?? handoffLines(n, task, state.roles)),
  ].filter(Boolean);

  const headActions = node("div", undefined, "notice-actions");
  const noticeKey = n.id ?? n.key ?? rawSummary;
  const isExpanded = expandedNotices.has(noticeKey);
  if (detailLines.length) {
    headActions.append(button(isExpanded ? "收起详情" : (parsedJson ? "展开原始 JSON" : "展开详情"), () => {
      if (expandedNotices.has(noticeKey)) expandedNotices.delete(noticeKey);
      else expandedNotices.add(noticeKey);
      render();
    }, "notice-btn-ghost"));
  }
  if (task) {
    const taskId = task.id;
    headActions.append(button("查看原票", () => detail(taskId), isAlert ? "notice-btn-primary" : "notice-btn-ghost"));
  }
  head.append(headLeft, headActions);
  row.append(head);

  const files = report?.gate?.conflicts?.length ? report.gate.conflicts
    : Array.isArray(parsedJson?.committedBetween) && parsedJson.committedBetween.length ? parsedJson.committedBetween
    : report?.manifest?.files?.length ? report.manifest.files.map((f) => f.file) : [];
  if (isAlert && report?.gate?.reason) {
    row.append(node("div", excerpt(report.gate.reason, 220), "notice-desc"));
  } else if (isAlert && report?.blocker) {
    row.append(node("div", excerpt(report.blocker, 220), "notice-desc"));
  }
  if (files.length) {
    const fileWrap = node("div", undefined, "notice-files");
    for (const f of files.slice(0, 6)) fileWrap.append(node("code", f, "notice-file"));
    if (files.length > 6) fileWrap.append(node("code", `+${files.length - 6} 项`, "notice-file"));
    row.append(fileWrap);
  }
  if (isExpanded && detailLines.length) {
    const box = node("div", undefined, "notice-details");
    for (const line of detailLines) box.append(node("div", line));
    row.append(box);
  }
  return row;
}

function refresh() {
  const requested = projectId;
  if (polling) return polling.then(() => requested === projectId && summaryProject !== requested ? refresh() : undefined);
  const revision = summaryProject === requested ? summaryRevision : undefined;
  polling = api("summary", { projectId: requested, revision, compact: true }).catch(async error => {
    if (error.message !== "未知接口") throw error;
    return { ...await api("snapshot"), legacySnapshot: true };
  }).then(snapshot => {
    if (projectId !== requested) return;
    setHidden($("error"), true);
    if (snapshot.unchanged) return;
    if (!snapshot.projects.some(p => p.id === projectId)) projectId = orderedProjects(snapshot.projects)[0]?.id;
    state = snapshot;
    usingLegacySnapshot = snapshot.legacySnapshot === true;
    summaryProject = usingLegacySnapshot ? projectId : snapshot.projectId;
    summaryRevision = snapshot.revision;
    if (summaryProject === projectId) render();
  }).catch(showError).finally(() => { polling = undefined; });
  return polling.then(() => projectId !== requested && summaryProject !== projectId ? refresh() : undefined);
}
const savedSelection = await window.lingflowDesktop?.initialSelection?.();
if (savedSelection?.projectId) {
  projectId = savedSelection.projectId;
  specSelection.set(projectId, savedSelection.specKey);
}
await refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
if (window.lingflowDesktop) {
  $("desktop-pet").hidden = false;
  $("desktop-pet").onclick = () => window.lingflowDesktop.showPet();
  window.lingflowDesktop.onSelection(selection => {
    projectId = selection.projectId; specSelection.set(projectId, selection.specKey);
    if (state && (usingLegacySnapshot || summaryProject === projectId)) render(); else void refresh();
  });
}
