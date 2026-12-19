const { BrowserWindow, ipcMain, screen, Menu, Notification, app } = require("electron");
const { mkdirSync, readFileSync, writeFileSync, renameSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fitBounds, aroundCenter } = require("./pet-geometry.cjs");
const { restorePomodoro, pomodoroSnapshot, pomodoroCommand, phaseTitle } = require("./pet-pomodoro.cjs");

const THEME_IDS = new Set(["dark", "white", "lavender", "sky", "mint", "sugar", "crimson", "citrus"]);

function createDesktopPet(runtime, { getWorkbench, openWorkbench, onTimerFinished,
  directory = app.getPath("userData"), cursor = () => screen.getCursorScreenPoint() }) {
  mkdirSync(directory, { recursive: true });
  const preferencesFile = path.join(directory, "pet.json");
  let saved = {};
  try { saved = JSON.parse(readFileSync(preferencesFile, "utf8")); } catch {}
  let assets, model, pet, ready, hitTimer, pomoTimer;
  const getAssets = () => assets ??= require("./pet-assets.cjs").createPetAssets(path.join(directory, "pet-cache"));
  let character = saved.character ?? "dsh";
  let theme = THEME_IDS.has(saved.theme) ? saved.theme : "dark";
  const restored = restorePomodoro(saved.pomodoro);
  let pomodoro = restored.state;
  let selection = saved.selection ?? {}, expanded = false, dragging, regions = [], disposed = false, ignore;
  const defaultBounds = area => fitBounds({ x: area.x + area.width - 220, y: area.y + area.height - 220, width: 184, height: 184 }, area);
  let restBounds = Number.isFinite(saved.x) && Number.isFinite(saved.y)
    ? fitBounds({ x: saved.x, y: saved.y, width: 184, height: 184 }, screen.getDisplayNearestPoint({ x: saved.x + 92, y: saved.y + 92 }).workArea)
    : defaultBounds(screen.getPrimaryDisplay().workArea);
  const save = () => {
    writeFileSync(preferencesFile + ".tmp", JSON.stringify({ character, theme, selection, pomodoro, x: restBounds.x, y: restBounds.y }));
    renameSync(preferencesFile + ".tmp", preferencesFile);
  };
  const publish = (extra = {}) => {
    if (pet && !disposed) pet.webContents.send("lingflow-pet:change", { character, theme, expanded, pomodoro: pomodoroSnapshot(pomodoro), ...extra });
  };
  const notifyPomodoro = (transitioned) => {
    if (!transitioned || disposed || process.env.LINGFLOW_PET_SMOKE_DIR) return;
    try {
      if (!Notification.isSupported()) return;
      const doneTitle = transitioned.finishedPhase === "focus" ? "专注时间结束" : "休息时间结束";
      const nextLabel = phaseTitle(transitioned.nextPhase);
      const body = transitioned.autoStarted
        ? `已自动进入「${nextLabel}」，今日累计专注 ${transitioned.completedToday} 轮`
        : `今日累计专注 ${transitioned.completedToday} 轮，点击桌宠进入「${nextLabel}」`;
      new Notification({ title: `LingFlow · ${doneTitle}`, body, silent: true }).show();
    } catch {}
  };
  const runPomodoro = (action) => {
    if (disposed || !action || typeof action !== "object") return pomodoroSnapshot(pomodoro);
    const prev = pomodoro;
    const result = pomodoroCommand(pomodoro, action);
    pomodoro = result.state;
    if (JSON.stringify(prev) !== JSON.stringify(pomodoro)) save();
    publish(result.transitioned ? { pomodoroTransition: result.transitioned } : {});
    if (result.transitioned) notifyPomodoro(result.transitioned);
    schedulePomodoro();
    return pomodoroSnapshot(pomodoro);
  };
  const validSelection = value => value && typeof value === "object" && typeof value.projectId === "string" &&
    value.projectId.length < 200 && (value.specKey == null || typeof value.specKey === "string" && value.specKey.length < 2000);
  const pick = value => { if (validSelection(value)) { selection = { projectId: value.projectId, specKey: value.specKey ?? "current" }; save(); publish(); } };
  const setExpanded = value => {
    if (!pet || disposed) return;
    value = value === true;
    if (value !== expanded) {
      if (value) restBounds = pet.getBounds();
      const area = screen.getDisplayMatching(restBounds).workArea;
      pet.setBounds(value ? aroundCenter(restBounds, 760, 640, area) : fitBounds(restBounds, area));
      expanded = value;
    }
    publish();
    return { expanded };
  };
  const selectCharacter = id => {
    if (!getAssets().catalog.characters.some(item => item.id === id)) return;
    character = id; save(); publish();
  };
  const menu = () => {
    const pomo = pomodoroSnapshot(pomodoro);
    const pomoStatus = pomo.status === "running"
      ? `${pomo.phaseLabel} ${pomo.clock}`
      : pomo.status === "paused"
        ? `已暂停 ${pomo.clock}`
        : pomo.completedToday > 0
          ? `今日 ${pomo.completedToday} 轮`
          : "空闲";
    return Menu.buildFromTemplate([
      { label: "更换形象", enabled: false },
      ...getAssets().catalog.characters.map(item => ({ label: item.name, type: "radio", checked: character === item.id, click: () => selectCharacter(item.id) })),
      { type: "separator" },
      { id: "pomodoro-visible", label: "显示番茄钟", type: "checkbox", checked: pomo.visible, click: () => {
        const next = runPomodoro({ type: "visible", visible: !pomo.visible });
        if (next.visible && !expanded) setExpanded(true);
      } },
      ...pomo.visible ? [{ id: "pomodoro-controls", label: `番茄钟（${pomoStatus}）`, submenu: [
        { label: pomo.status === "running" ? "暂停计时" : pomo.status === "paused" ? "继续计时" : `开始${pomo.phaseLabel} (${Math.round(pomo.totalMs / 60000)} 分)`, click: () => runPomodoro({ type: "toggle" }) },
        { label: "重置当前计时", enabled: pomo.status !== "idle", click: () => runPomodoro({ type: "reset" }) },
        { label: "切换到下一阶段", click: () => runPomodoro({ type: "skip" }) },
        { type: "separator" },
        ...[15, 25, 45].map(mins => ({ label: `专注 ${mins} 分钟`, type: "checkbox", checked: pomo.focusMinutes === mins, click: () => runPomodoro({ type: "configure", focusMinutes: mins }) })),
        { type: "separator" },
        { label: "完成提示音", type: "checkbox", checked: !pomo.muted, click: () => runPomodoro({ type: "configure", muted: !pomo.muted }) },
        { label: "自动连续下一阶段", type: "checkbox", checked: pomo.autoAdvance, click: () => runPomodoro({ type: "configure", autoAdvance: !pomo.autoAdvance }) },
      ] }] : [],
      { type: "separator" },
      { label: "收起状态概览", enabled: expanded, click: () => setExpanded(false) },
      { label: "打开 LingFlow", click: openWorkbench },
      { label: "关闭桌宠", click: () => pet?.close() },
    ]);
  };
  const handlers = [], listeners = [];
  const handle = (channel, action) => {
    channel = "lingflow-pet:" + channel;
    ipcMain.handle(channel, (event, ...args) => { if (event.sender !== pet?.webContents) throw Error("无效桌宠窗口"); return action(...args); });
    handlers.push(channel);
  };
  const listen = (channel, action, sender = () => pet?.webContents) => {
    channel = "lingflow-pet:" + channel;
    const callback = (event, ...args) => { if (!disposed && event.sender === sender()) action(...args); };
    ipcMain.on(channel, callback); listeners.push([channel, callback]);
  };
  handle("initialize", () => ({ catalog: getAssets().catalog, character, theme, expanded, pomodoro: pomodoroSnapshot(pomodoro) }));
  handle("pomodoro", action => runPomodoro(action));
  handle("image", (id, animation) => getAssets().image(id, animation));
  handle("snapshot", async revision => {
    const requested = selection;
    const options = { projectId: requested.projectId, specKey: requested.specKey, compact: !expanded, revision };
    if (runtime.workflow?.petProgress) return runtime.workflow.petProgress(options);
    let snapshot;
    if (runtime.workflow) snapshot = await runtime.workflow.workbenchSummary(requested.projectId);
    else {
      const request = (route, body) => fetch(`http://127.0.0.1:${runtime.port}/api/ui/${route}`, { method: "POST", headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + runtime.uiToken,
      }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
      let response = await request("pet-progress", options);
      if (response.ok) return response.json();
      if (response.status !== 400 || (await response.json().catch(() => null))?.error !== "未知接口")
        throw Error("进度服务暂不可用");
      // A desktop update may attach to an older bridge still serving a project.
      response = await request("summary", { projectId: requested.projectId });
      if (response.status === 400 && (await response.json().catch(() => null))?.error === "未知接口")
        response = await request("snapshot", {});
      if (!response.ok) throw Error("进度服务暂不可用");
      snapshot = await response.json();
    }
    model ??= import(pathToFileURL(path.join(__dirname, "../ui/pet-model.js")));
    return (await model).petProgress(snapshot, requested, options);
  });
  handle("open-tool", async (projectId, tool) => {
    if (typeof projectId !== "string" || !["folder", "cmd"].includes(tool)) throw Error("无效项目工具参数");
    if (runtime.workflow) {
      const snapshot = await runtime.workflow.snapshot();
      const project = snapshot.projects.find(item => item.id === projectId);
      if (!project) throw Error("未找到对应项目");
      const { defaultOpenProjectTool } = await import(pathToFileURL(path.join(__dirname, "../src/project-tool.mjs")));
      return defaultOpenProjectTool(project.root, tool);
    }
    const response = await fetch(`http://127.0.0.1:${runtime.port}/api/ui/open-project-tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + runtime.uiToken },
      body: JSON.stringify({ projectId, tool }),
      signal: AbortSignal.timeout(4000),
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(value.error || "操作失败");
    return value;
  });
  handle("expanded", setExpanded);
  const workbenchContents = () => getWorkbench()?.webContents;
  listen("pick", value => { if (validSelection(value)) { pick(value); workbenchContents()?.send("lingflow-pet:selection-changed", selection); } });
  listen("selection", pick, workbenchContents);
  listen("theme", value => { if (THEME_IDS.has(value) && value !== theme) { theme = value; save(); publish(); } }, workbenchContents);
  listen("show", () => show({ useDefaultPosition: true }), workbenchContents);
  listen("menu", () => menu().popup({ window: pet }));
  listen("regions", value => { if (Array.isArray(value) && value.length <= 10) regions = value.filter(rect => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)); });
  listen("drag", phase => {
    if (phase === "start") { dragging = { pointer: cursor(), bounds: pet.getBounds() }; pet.setIgnoreMouseEvents(false); ignore = false; }
    if (phase === "move" && dragging) {
      const point = cursor();
      pet.setBounds(fitBounds({ ...dragging.bounds, x: dragging.bounds.x + point.x - dragging.pointer.x,
        y: dragging.bounds.y + point.y - dragging.pointer.y }, screen.getDisplayNearestPoint(point).workArea));
    }
    if (phase === "end") {
      dragging = null;
      restBounds = aroundCenter(pet.getBounds(), 184, 184, screen.getDisplayMatching(pet.getBounds()).workArea); save();
    }
  });
  function checkPointer() {
    if (!pet?.isVisible() || dragging) return;
    const bounds = pet.getBounds(), pointer = cursor();
    const x = pointer.x - bounds.x, y = pointer.y - bounds.y;
    const next = !regions.some(rect => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height);
    if (next !== ignore) { pet.setIgnoreMouseEvents(next, { forward: true }); ignore = next; }
  }
  function schedulePomodoro() {
    clearTimeout(pomoTimer);
    if (pomodoro.status === "running") pomoTimer = setTimeout(() => {
      runPomodoro({ type: "tick" });
      onTimerFinished();
    }, Math.max(1, pomodoro.targetEndAt - Date.now()));
  }
  if (restored.transitioned) {
    save();
    notifyPomodoro(restored.transitioned);
  }
  schedulePomodoro();
  function createWindow() {
    if (!getAssets().catalog.characters.some(item => item.id === character)) character = "dsh";
    pet = new BrowserWindow({ ...restBounds, transparent: true, frame: false, resizable: false, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: "#00000000", title: "LingFlow · 桌宠",
      webPreferences: { preload: path.join(__dirname, "pet-preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    pet.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    pet.webContents.on("will-navigate", event => event.preventDefault());
    pet.once("closed", () => {
      clearInterval(hitTimer);
      pet = ready = dragging = ignore = null;
      expanded = false;
      regions = [];
    });
    hitTimer = setInterval(checkPointer, 60);
    ready = pet.loadFile(path.join(__dirname, "pet/index.html"));
  }
  function show({ useDefaultPosition = false } = {}) {
    if (disposed) return;
    if (!pet) createWindow();
    const opened = pet;
    return ready.then(() => {
      if (opened !== pet || disposed) return;
      if (useDefaultPosition && !pet.isVisible()) {
        const area = screen.getPrimaryDisplay().workArea;
        restBounds = defaultBounds(area);
        pet.setBounds(expanded ? aroundCenter(restBounds, 760, 640, area) : restBounds);
      }
      pet.setAlwaysOnTop(true);
      pet.showInactive();
      if (process.platform === "win32") pet.moveTop();
      publish();
    }).catch(error => { if (opened === pet && !disposed) console.error("LingFlow 桌宠加载失败", error.message); });
  }
  return { get window() { return pet; }, get selection() { return selection; },
    get timerRunning() { return pomodoro.status === "running"; }, show, menu, selectCharacter, setExpanded,
    toggle: () => pet ? pet.close() : show({ useDefaultPosition: true }),
    dispose() {
      if (disposed) return;
      disposed = true; clearInterval(hitTimer); clearTimeout(pomoTimer);
      for (const channel of handlers) ipcMain.removeHandler(channel);
      for (const [channel, callback] of listeners) ipcMain.removeListener(channel, callback);
      pet?.destroy();
    },
  };
}
module.exports = { createDesktopPet };
