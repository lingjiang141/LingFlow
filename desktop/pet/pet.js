import { PetAnimator } from "./animator.js";
import { pomodoroMood } from "./animation-policy.js";
const api = window.lingflowPet, $ = id => document.getElementById(id);
const configuration = await api.initialize();
const animator = new PetAnimator($("sprite"), api, configuration.catalog);
const THEME_IDS = new Set(["dark", "white", "lavender", "sky", "mint", "sugar", "crimson", "citrus"]);
function applyTheme(nextTheme) {
  document.documentElement.dataset.theme = THEME_IDS.has(nextTheme) ? nextTheme : "dark";
}
applyTheme(configuration.theme);
let expanded = configuration.expanded, character = configuration.character, pomodoro = configuration.pomodoro;
let view, refreshing, refreshQueued, groupSignature, drag, audioCtx, pomoTick;
const foldedGroups = new Map();
const element = (tag, text, className) => {
  const result = document.createElement(tag); result.textContent = text; if (className) result.className = className; return result;
};
function regions() {
  const panels = expanded ? [$("overview"), $("closed"), $("active"), $("waiting"), ...(pomodoro?.visible ? [$("pomodoro")] : [])] : [];
  requestAnimationFrame(() => api.regions([$("pet"), ...panels]
    .map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; })));
}
function formatClock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function playChime(finishedPhase) {
  if (pomodoro?.muted) return;
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    audioCtx ??= new Audio();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const notes = finishedPhase === "focus" ? [523.25, 659.25, 783.99] : [659.25, 523.25];
    const start = audioCtx.currentTime + 0.02;
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.type = "triangle"; osc.frequency.setValueAtTime(freq, start + idx * 0.14);
      gain.gain.setValueAtTime(0.001, start + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, start + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + idx * 0.14 + 0.42);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(start + idx * 0.14); osc.stop(start + idx * 0.14 + 0.44);
    });
  } catch {}
}
function renderPomodoro() {
  if (!pomodoro) return;
  const remaining = pomodoro.status === "running" && Number.isFinite(pomodoro.targetEndAt)
    ? Math.max(0, pomodoro.targetEndAt - Date.now()) : pomodoro.remainingMs;
  const total = Math.max(1, pomodoro.totalMs || 1);
  const progress = pomodoro.status === "completed" ? 100 : Math.max(0, Math.min(100, Math.round((1 - remaining / total) * 100)));
  const clock = formatClock(pomodoro.status === "completed" ? total : remaining);
  const statusLabel = pomodoro.status === "running" ? `${pomodoro.phaseLabel}中`
    : pomodoro.status === "paused" ? "已暂停"
      : pomodoro.status === "completed" ? (pomodoro.lastCompletedPhase === "focus" ? "专注完成" : "休息结束") : "就绪";
  const panel = $("pomodoro");
  panel.dataset.phase = pomodoro.phase;
  panel.dataset.status = pomodoro.status;
  $("pomo-badge").textContent = statusLabel;
  $("pomo-ring").style.setProperty("--p", String(progress));
  const roundText = pomodoro.phase === "focus" ? `${(pomodoro.round % pomodoro.roundsPerCycle) + 1}/${pomodoro.roundsPerCycle}` : `${pomodoro.cycleDone}/${pomodoro.roundsPerCycle}`;
  $("pomo-round").textContent = roundText;
  $("pomo-clock").textContent = clock;
  $("pomo-phase-text").textContent = `${pomodoro.phaseLabel} ${Math.round(total / 60000)} 分`;
  $("pomo-today").textContent = `今日 ${pomodoro.completedToday}`;
  const dots = $("pomo-dots").children;
  for (let idx = 0; idx < dots.length; idx++) dots[idx].classList.toggle("done", idx < pomodoro.cycleDone);
  $("pomo-toggle").textContent = pomodoro.status === "running" ? "暂停" : pomodoro.status === "paused" ? "继续" : `开始${pomodoro.phaseLabel}`;
  $("pomo-mute").setAttribute("aria-pressed", String(Boolean(pomodoro.muted)));
  $("pomo-auto").setAttribute("aria-pressed", String(Boolean(pomodoro.autoAdvance)));
  for (const btn of document.querySelectorAll(".pomo-presets [data-focus]")) {
    const mins = Number(btn.dataset.focus);
    btn.classList.toggle("is-active", pomodoro.phase === "focus" && pomodoro.focusMinutes === mins);
  }
  const breakBtn = $("pomo-break-btn");
  const inBreak = pomodoro.phase !== "focus";
  breakBtn.classList.toggle("is-active", inBreak);
  breakBtn.textContent = inBreak ? "专注" : "短休";
  breakBtn.dataset.phase = inBreak ? "focus" : "shortBreak";

  const showPill = Boolean(pomodoro.visible) && pomodoro.status !== "idle";
  const cap = $("pet-caption");
  cap.classList.toggle("has-pomo", showPill);
  cap.dataset.phase = pomodoro.phase;
  cap.dataset.status = pomodoro.status;
  cap.style.setProperty("--pomo-p", String(progress));
  $("pomo-pill").hidden = !showPill;
  $("pomo-bar").hidden = !showPill;
  $("pomo-mini").textContent = clock;
  $("pet").title = showPill ? `番茄钟 · ${statusLabel} ${clock}（今日 ${pomodoro.completedToday} 轮）` : "";
}
function syncPomodoroTick() {
  if (pomodoro?.status === "running" && !pomoTick) {
    pomoTick = setInterval(renderPomodoro, 250);
  } else if (pomodoro?.status !== "running" && pomoTick) {
    clearInterval(pomoTick); pomoTick = null;
  }
}
async function sendPomodoro(action) {
  pomodoro = await api.pomodoro(action);
  renderPomodoro(); syncPomodoroTick(); layout();
  void animator.setMode(character, expanded, pomodoro?.visible ? pomodoroMood(pomodoro) : null);
}
function layout() {
  const showPomodoro = Boolean(pomodoro?.visible);
  $("stage").classList.toggle("expanded", expanded);
  $("stage").classList.toggle("with-pomodoro", showPomodoro);
  const scale = expanded ? Math.min(innerWidth / 760, innerHeight / 640) : Math.min(innerWidth / 184, innerHeight / 184);
  $("stage").style.transform = `scale(${scale})`;
  for (const node of [$("overview"), $("closed"), $("active"), $("waiting"), $("gesture-hint"), document.querySelector(".orbit")]) node.hidden = !expanded;
  $("pomodoro").hidden = !expanded || !showPomodoro;
  $("pet").setAttribute("aria-expanded", String(expanded));
  regions();
}
async function toggle(value = !expanded) { await api.expanded(value); }
api.onChange(state => {
  if (state.theme) applyTheme(state.theme);
  if (state.pomodoro) { pomodoro = state.pomodoro; renderPomodoro(); syncPomodoroTick(); }
  if (state.pomodoroTransition) playChime(state.pomodoroTransition.finishedPhase);
  character = state.character; expanded = state.expanded;
  void animator.setMode(character, expanded, pomodoro?.visible ? pomodoroMood(pomodoro) : null); layout(); void refresh(true);
});
$("pomo-toggle").onclick = () => void sendPomodoro({ type: "toggle" });
$("pomo-skip").onclick = () => void sendPomodoro({ type: "skip" });
$("pomo-reset").onclick = () => void sendPomodoro({ type: "reset" });
$("pomo-mute").onclick = () => void sendPomodoro({ type: "configure", muted: !pomodoro?.muted });
$("pomo-auto").onclick = () => void sendPomodoro({ type: "configure", autoAdvance: !pomodoro?.autoAdvance });
for (const btn of document.querySelectorAll(".pomo-presets [data-focus]")) {
  btn.onclick = () => void sendPomodoro({ type: "configure", focusMinutes: Number(btn.dataset.focus) })
    .then(() => pomodoro?.phase !== "focus" && ["idle", "completed"].includes(pomodoro?.status) ? sendPomodoro({ type: "phase", phase: "focus" }) : null);
}
$("pomo-break-btn").onclick = () => void sendPomodoro({ type: "phase", phase: $("pomo-break-btn").dataset.phase || "shortBreak" });
$("close").onclick = () => toggle(false);
window.addEventListener("keydown", event => { if (event.key === "Escape") void toggle(false); });
$("pet").oncontextmenu = event => { event.preventDefault(); api.menu(); };
$("pet").onpointerdown = event => {
  if (event.button !== 0) return;
  drag = { x: event.screenX, y: event.screenY, moved: false };
  $("pet").setPointerCapture(event.pointerId);
};
$("pet").onpointermove = event => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) > 5) { drag.moved = true; api.drag("start"); }
  if (drag.moved) api.drag("move");
};
$("pet").onpointerup = event => {
  if (!drag) return;
  const moved = drag.moved; drag = null;
  $("pet").releasePointerCapture(event.pointerId);
  if (moved) api.drag("end"); else void toggle();
};
$("pet").onpointercancel = () => { if (drag?.moved) api.drag("end"); drag = null; };
$("pet").onclick = event => { if (event.detail === 0) void toggle(); };
window.addEventListener("resize", layout);
const resizeObserver = new ResizeObserver(regions);
for (const node of document.querySelectorAll(".surface")) resizeObserver.observe(node);
function options(select, entries, selected) {
  const signature = JSON.stringify(entries);
  if (select.dataset.options !== signature) {
    select.replaceChildren(...entries.map(([value, text]) => { const option = element("option", text); option.value = value; return option; }));
    select.dataset.options = signature;
  }
  select.value = selected ?? "";
}
$("project").onchange = () => api.select({ projectId: $("project").value, specKey: "current" });
$("spec").onchange = () => api.select({ projectId: $("project").value, specKey: $("spec").value });
$("open-folder").onclick = () => { if (view?.project?.id) void api.openTool(view.project.id, "folder").catch(() => {}); };
$("open-cmd").onclick = () => { if (view?.project?.id) void api.openTool(view.project.id, "cmd").catch(() => {}); };
function groupPosition(container) {
  return { scroll: container.scrollTop, open: new Set([...container.querySelectorAll("details[open]")].map(node => node.dataset.id)) };
}
function render(next) {
  view = next;
  $("ring").style.setProperty("--p", next.percent);
  $("caption").textContent = next.spec ? `${next.percent}% · ${next.completed}/${next.total} 票` : "LingFlow";
  if (next.compact) {
    if (groupSignature) {
      groupSignature = undefined;
      for (const id of ["closed", "active", "waiting"]) {
        const container = $(id).querySelector(".tickets");
        foldedGroups.set(id, groupPosition(container));
        container.replaceChildren();
      }
    }
    return;
  }
  const hasProject = Boolean(next.project?.id);
  $("open-folder").disabled = !hasProject;
  $("open-cmd").disabled = !hasProject;
  options($("project"), next.projects.map(project => [project.id, project.name]), next.project?.id);
  options($("spec"), next.scopes, next.selectionKey);
  $("spec").title = next.spec?.file ?? "";
  $("progress-label").parentElement.hidden = Boolean(next.spec);
  $("progress-label").textContent = next.spec ? "" : "在主控会话登记 Spec 后查看进展";
  $("percentage").replaceChildren(document.createTextNode(String(next.percent)), element("span", "%"));
  $("progress-fill").style.width = next.percent + "%";
  $("progress-accepted").style.width = (next.total ? Math.round(next.accepted / next.total * 100) : 0) + "%";
  const signature = JSON.stringify(next.groups);
  if (signature !== groupSignature) {
    groupSignature = signature;
    for (const group of next.groups) {
      const container = $(group.id).querySelector(".tickets");
      const { open, scroll } = foldedGroups.get(group.id) ?? groupPosition(container);
      foldedGroups.delete(group.id);
      const retired = group.tickets.filter(ticket => ticket.retired).length;
      const plannedInGroup = group.tickets.filter(ticket => ticket.planned).length;
      $(group.id).querySelector("h2 b").textContent = retired
        ? `${group.tickets.length - retired} · 历史 ${retired}`
        : plannedInGroup
          ? `${group.tickets.length - plannedInGroup} · 规划 ${plannedInGroup}`
          : group.tickets.length;
      container.replaceChildren(...group.tickets.map(ticket => {
        const card = element("details", "", "ticket" + (ticket.retired ? " retired" : "")); card.dataset.id = ticket.id; card.dataset.state = ticket.state; card.open = open.has(ticket.id);
        const summary = element("summary", ""), top = element("div", "", "ticket-top");
        top.append(element("span", ticket.key, "ticket-key"), element("span", ticket.label, "ticket-state"));
        summary.append(top, element("div", ticket.title, "ticket-title"), element("p", ticket.summary, "ticket-blurb"));
        card.append(summary, element("p", `责任人 · ${ticket.assignee}${ticket.waitReason ? "\n" + ticket.waitReason : ""}`, "ticket-extra"));
        return card;
      }));
      if (!group.tickets.length) container.append(element("p", "此刻没有这类票", "empty"));
      container.scrollTop = scroll;
    }
  }
  regions();
}
async function refresh(changed = false) {
  if (refreshing) {
    if (changed) refreshQueued = true;
    return refreshing;
  }
  const stale = $("connection").classList.contains("stale");
  refreshing = api.snapshot(stale ? undefined : view?.revision).then(next => {
    if (refreshQueued || next.unchanged) return;
    render(next); $("connection").textContent = "实时同步"; $("connection").classList.remove("stale");
  }).catch(() => {
    $("connection").textContent = view ? "连接中断 · 保留上次进度" : "正在连接…"; $("connection").classList.add("stale");
    $("caption").textContent = "连接中断";
  }).finally(() => {
    refreshing = null;
    if (refreshQueued) { refreshQueued = false; void refresh(); }
  });
  return refreshing;
}
renderPomodoro(); syncPomodoroTick();
void animator.setMode(character, expanded, pomodoro?.visible ? pomodoroMood(pomodoro) : null); layout(); void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
