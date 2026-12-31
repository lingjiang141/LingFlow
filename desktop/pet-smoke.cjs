const { app, BrowserWindow, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { installDesktopLifecycle } = require("./lifecycle.cjs");
const root = process.env.LINGFLOW_PET_SMOKE_DIR;
if (!root) throw Error("Use scripts/pet-smoke.mjs");
app.setPath("userData", path.join(root, "profile"));
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const result = { errors: [] };
app.whenReady().then(async () => {
  let main, mainReady;
  function createWorkbench() {
    main = new BrowserWindow({ webPreferences: { preload: path.join(__dirname, "selection-preload.cjs"), contextIsolation: true, sandbox: true } });
    mainReady = main.loadURL("data:text/html," + encodeURIComponent('<title>Pet smoke host</title><button id="desktop-pet" onclick="lingflowDesktop.showPet()">桌宠模式</button>'));
    return main;
  }
  const states = ["accepted", "ready", "trial", "superseded", "assigned", "rework", "reviewing", "waiting_verification", "queued", "paused", "queued", "queued", "paused", "abandoned"];
  const titles = ["统一 AI 出题入口", "移除重复表单", "资源预选状态回显", "旧入口兼容票", "生成记录面板", "停止任务交互", "状态一致性核对", "接口与界面联合验证", "空态与失败提示", "补齐边界回归", "资源列表刷新", "整版收口检查", "已释放范围的票", "已放弃的票"];
  const snapshot = { projects: [{ id: "project", name: "员工考试系统" }], roles: [{ id: "dev", name: "开发成员" }],
    tasks: states.map((state, index) => ({ id: "ticket-" + index, projectId: "project", developerId: "dev", state,
      ...(index === 12 && { releasedScope: { reason: "保留历史" } }),
      ticketKey: "R35-" + String(index + 1).padStart(2, "0"), title: titles[index],
      description: "核对页面中的实际行为，保持入口、状态与接口回执一致。", sources: { spec: { file: "R35 · AI 出题工作台.md", digest: index < 5 ? "revision-one" : index < 7 ? "revision-two" : "revision-three" } } })) };
  let pointer = { x: 400, y: 300 };
  let closed = false;
  const runtime = { workflow: { workbenchSummary: async () => snapshot }, close: async () => {
    closed = true; result.serviceClosedOnQuit = true;
    fs.writeFileSync(path.join(root, "result.json"), JSON.stringify(result, null, 2));
  } };
  const directory = path.join(root, "data");
  const area = screen.getPrimaryDisplay().workArea;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "pet.json"), JSON.stringify({ x: area.x, y: area.y }));
  const lifecycle = installDesktopLifecycle(createWorkbench, runtime, { petOptions: { directory, cursor: () => pointer } });
  const pet = lifecycle.pet;
  assert.ok(!pet.window);
  await mainReady;
  const evaluate = code => pet.window.webContents.executeJavaScript(code);
  async function until(code, timeout = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { const value = await evaluate(code); if (value) return value; await wait(60); }
    throw Error("Timed out: " + code);
  }
  const capture = async name => fs.writeFileSync(path.join(root, name + ".png"), (await pet.window.webContents.capturePage()).toPNG());
  const trayPet = lifecycle.menu.getMenuItemById("pet");
  const expectedBounds = { x: Math.max(area.x, area.x + area.width - 220), y: Math.max(area.y, area.y + area.height - 220),
    width: Math.min(184, area.width), height: Math.min(184, area.height) };
  const windowState = () => ({ panelVisible: main.isVisible(), petOnTop: pet.window.isAlwaysOnTop(), bounds: pet.window.getBounds() });
  async function waitForVisible(getWindow, label) {
    for (let attempt = 0; attempt < 100 && !getWindow()?.isVisible(); attempt++) await wait(50);
    assert.equal(getWindow()?.isVisible(), true, label);
  }
  main.show();
  await waitForVisible(() => main, "The main panel must be visible before clicking");
  const clickPetButton = () => main.webContents.executeJavaScript("document.getElementById('desktop-pet').click()", true);
  await clickPetButton();
  await waitForVisible(() => pet.window, "The panel button must show the pet");
  const fromPanel = windowState();

  const firstPet = pet.window;
  const closedPet = once(firstPet, "closed", { signal: AbortSignal.timeout(5000) });
  await clickPetButton();
  await closedPet;
  assert.ok(firstPet.isDestroyed() && !pet.window);
  assert.ok(main.isVisible() && !closed, "Closing the pet must keep the workbench and service running");
  await clickPetButton();
  await waitForVisible(() => pet.window, "The panel button must reopen the pet");
  const closedByTray = once(pet.window, "closed", { signal: AbortSignal.timeout(5000) });
  trayPet.click();
  await closedByTray;
  assert.ok(!pet.window);
  result.panelPetToggle = true;
  main.show();
  await waitForVisible(() => main, "The main panel must be visible before the tray action");
  trayPet.click();
  await waitForVisible(() => pet.window, "The tray menu must show the pet");
  pet.window.webContents.on("console-message", event => { if (event.level === "error" || event.level === 3) result.errors.push(event.message); });
  const fromTray = windowState();
  for (const [entry, state] of Object.entries({ panel: fromPanel, tray: fromTray })) {
    assert.equal(state.panelVisible, true, `${entry} must keep the main panel visible`);
    assert.equal(state.petOnTop, true, `${entry} must set the desktop pet always on top`);
    for (const key of Object.keys(expectedBounds)) {
      assert.ok(Math.abs(state.bounds[key] - expectedBounds[key]) <= 2,
        `${entry} bounds ${key} must be ${expectedBounds[key]} within DPI rounding, got ${state.bounds[key]}`);
    }
  }
  result.petActivation = { fromPanel, fromTray };
  main.close();
  await until("document.getElementById('sprite').dataset.animation");
  await wait(250);
  result.closedPageKeptPet = main.isDestroyed() && pet.window.isVisible() && !closed;
  assert.equal(result.closedPageKeptPet, true);
  const idle = await evaluate("document.getElementById('sprite').dataset.animation");
  result.sheetBytes = Number(await evaluate("document.getElementById('sprite').dataset.bitmapBytes"));
  assert.ok(result.sheetBytes > 0 && result.sheetBytes <= 32 * 1024 ** 2);
  assert.notEqual(idle, "写代码");
  await capture("dsh-idle");
  const started = Date.now();
  await until(`document.getElementById('sprite').dataset.animation !== ${JSON.stringify(idle)}`, 29000);
  result.idleChangedAfterMs = Date.now() - started;
  assert.ok(result.idleChangedAfterMs >= 18000, "Must play two complete ten-second cycles before switching");
  assert.equal(await evaluate("document.querySelectorAll('.ticket').length"), 0);
  assert.equal(await evaluate("document.getElementById('caption').textContent"), "27% · 3/11 票");
  await evaluate("document.getElementById('pet').click()");
  await until("document.getElementById('pet').getAttribute('aria-expanded') === 'true' && document.getElementById('sprite').dataset.animation === '写代码'");
  await wait(500);
  const checkVisibleLayout = async selectors => {
    assert.equal(await evaluate("[...document.querySelectorAll('.surface')].filter(n => !n.hidden).every(node => { const r = node.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })"), true, "Visible panels must stay inside the native window");
    const overlap = await evaluate(`(() => {
      const boxes = ${JSON.stringify(selectors)}.map(s => { const r = document.querySelector(s).getBoundingClientRect(); return { id: s, l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; });
      const hits = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t) hits.push([a, b]);
      }
      return { boxes, hits };
    })()`);
    assert.deepEqual(overlap.hits, [], "Surfaces must not overlap: " + JSON.stringify(overlap));
  };
  assert.equal(await evaluate("document.getElementById('pomodoro').hidden && !document.getElementById('stage').classList.contains('with-pomodoro')"), true, "Pomodoro must be hidden by default");
  assert.equal(pet.menu().getMenuItemById("pomodoro-visible").checked, false);
  assert.equal(pet.menu().getMenuItemById("pomodoro-controls"), null);
  await checkVisibleLayout(["#overview", "#closed", "#active", "#waiting", "#pet-caption", "#gesture-hint"]);
  await capture("overview");

  pet.menu().getMenuItemById("pomodoro-visible").click();
  await until("!document.getElementById('pomodoro').hidden && document.getElementById('stage').classList.contains('with-pomodoro')");
  assert.equal(pet.menu().getMenuItemById("pomodoro-visible").checked, true);
  assert.ok(pet.menu().getMenuItemById("pomodoro-controls"));
  await wait(300);
  await checkVisibleLayout(["#overview", "#closed", "#active", "#waiting", "#pomodoro", "#pet-caption", "#gesture-hint"]);

  await evaluate("document.querySelector('.pomo-presets [data-focus=\"15\"]').click()");
  await until("document.getElementById('pomo-clock').textContent === '15:00'");
  await evaluate("document.getElementById('pomo-toggle').click()");
  await until("document.getElementById('pomo-badge').textContent === '专注中' && !document.getElementById('pomo-pill').hidden");
  assert.equal(await evaluate("document.getElementById('caption').textContent"), "27% · 3/11 票");
  await wait(350);
  await capture("overview-pomodoro");
  await evaluate("document.querySelector('#active details').open = true");
  await evaluate("document.getElementById('close').click()");
  await until("document.getElementById('pet').getAttribute('aria-expanded') === 'false'");
  await until("document.querySelectorAll('.ticket').length === 0");
  await wait(350);
  await capture("pet-pomodoro-collapsed");
  await evaluate("document.getElementById('pet').click()");
  await until("document.getElementById('pet').getAttribute('aria-expanded') === 'true'");
  await until("document.querySelector('#active details')?.open === true");
  result.foldedTicketsReleasedAndRestored = true;
  await evaluate("document.getElementById('pomo-reset').click()");
  await until("document.getElementById('pomo-badge').textContent === '就绪' && document.getElementById('pomo-pill').hidden");
  await evaluate("document.querySelector('.pomo-presets [data-focus=\"25\"]').click()");
  await until("document.getElementById('pomo-clock').textContent === '25:00'");
  pet.menu().getMenuItemById("pomodoro-visible").click();
  await until("document.getElementById('pomodoro').hidden && !document.getElementById('stage').classList.contains('with-pomodoro')");
  await wait(300);
  result.pomodoroVerified = true;
  assert.equal(await evaluate("document.querySelectorAll('.ticket').length"), states.length);
  assert.equal(await evaluate("document.getElementById('progress-label').parentElement.hidden"), true);
  assert.equal(await evaluate("document.getElementById('progress-label').textContent"), "");
  assert.equal(await evaluate("document.getElementById('caption').textContent"), "27% · 3/11 票");
  assert.equal(await evaluate("document.querySelector('#active .ticket').dataset.id"), "ticket-4");
  assert.equal(await evaluate("document.querySelector('#closed .ticket').dataset.id"), "ticket-2");
  assert.equal(await evaluate("document.querySelector('#closed .ticket:last-child').dataset.id"), "ticket-13");
  assert.equal(await evaluate("document.querySelector('#closed .ticket:nth-last-child(2)').dataset.id"), "ticket-12");
  assert.equal(await evaluate("document.querySelector('#closed h2 b').textContent"), "3 · 历史 3");
  result.priorityOrdering = true;
  assert.match(await evaluate("document.getElementById('spec').selectedOptions[0].textContent"), /本轮全部票/);
  const versionKey = JSON.stringify(["R35 · AI 出题工作台.md", "revision-two"]);
  await evaluate(`document.getElementById('spec').value = ${JSON.stringify(versionKey)}; document.getElementById('spec').dispatchEvent(new Event('change'))`);
  await until("document.querySelectorAll('.ticket').length === 2");
  assert.equal(await evaluate("document.getElementById('progress-label').parentElement.hidden"), true);
  assert.equal(await evaluate("document.getElementById('progress-label').textContent"), "");
  assert.equal(await evaluate("document.getElementById('caption').textContent"), "0% · 0/2 票");
  await evaluate("document.getElementById('spec').value = 'current'; document.getElementById('spec').dispatchEvent(new Event('change'))");
  await until(`document.querySelectorAll('.ticket').length === ${states.length}`);
  result.specCycleIncludesAdditions = true;
  await capture("spec-cycle-all-revisions");
  lifecycle.openWorkbench();
  await mainReady;
  for (const theme of ["white", "lavender", "sky", "mint", "sugar", "crimson", "citrus", "dark"]) {
    await main.webContents.executeJavaScript(`window.lingflowDesktop.setTheme(${JSON.stringify(theme)})`);
    await until(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`);
    await wait(280);
    await capture("overview-" + theme);
  }
  result.themesSynced = ["white", "lavender", "sky", "mint", "sugar", "crimson", "citrus", "dark"];
  main.showInactive();
  await wait(500);
  assert.equal(await evaluate("document.getElementById('sprite').dataset.animation"), "写代码", "Blur must not close viewing mode");
  main.hide();
  const before = pet.window.getBounds();
  await evaluate("window.lingflowPet.drag('start')"); await wait(60);
  pointer = { x: 360, y: 260 };
  await evaluate("window.lingflowPet.drag('move')"); await wait(60);
  await evaluate("window.lingflowPet.drag('end')"); await wait(60);
  const after = pet.window.getBounds();
  assert.ok(after.x !== before.x || after.y !== before.y, "Drag IPC must move the native window");
  result.dragged = true;
  const menu = pet.menu();
  result.characters = menu.items.filter(item => item.type === "radio").map(item => item.label);
  assert.deepEqual(result.characters, ["DSH", "Claude", "GPT", "Gemini", "Grok", "Qwen", "GLM", "Kimi"]);
  result.subjectHeights = {};
  for (const item of menu.items.filter(item => item.type === "radio")) {
    item.click();
    await until(`document.getElementById('sprite').dataset.character === ${JSON.stringify(item.label.toLowerCase())} && document.getElementById('sprite').dataset.animation.includes('写代码')`);
    await wait(1600);
    const subjectHeight = Number(await evaluate("document.getElementById('sprite').dataset.subjectHeight"));
    assert.ok(subjectHeight >= 116 && subjectHeight <= 140, `${item.label} subjectHeight=${subjectHeight} out of normalized range`);
    result.subjectHeights[item.label] = subjectHeight;
    await capture(item.label.toLowerCase() + "-viewing");
    assert.equal(await evaluate("document.getElementById('pet').getAttribute('aria-expanded')"), "true");
    await evaluate("document.getElementById('close').click()");
    await until(`document.getElementById('sprite').dataset.character === ${JSON.stringify(item.label.toLowerCase())} && !document.getElementById('sprite').dataset.animation.includes('写代码')`);
    await evaluate("document.getElementById('pet').click()");
    await until("document.getElementById('sprite').dataset.animation === '写代码'");
  }
  await evaluate("document.getElementById('close').click()");
  await until("document.getElementById('pet').getAttribute('aria-expanded') === 'false' && !document.getElementById('sprite').dataset.animation.includes('写代码')");
  assert.ok(pet.window.getBounds().width <= 184);
  snapshot.tasks.push(...Array.from({ length: 24 }, (_, index) => ({ ...snapshot.tasks[8], id: "more-" + index, ticketKey: "R35-" + (index + 20) })));
  await evaluate("document.getElementById('pet').click()");
  await until(`document.querySelectorAll('.ticket').length === ${states.length + 24}`);
  assert.equal(await evaluate("document.querySelector('#waiting .tickets').scrollHeight > document.querySelector('#waiting .tickets').clientHeight"), true);
  result.allTicketsVisibleInScrollableGroups = true;
  lifecycle.menu.getMenuItemById("open").click();
  assert.equal(main.isVisible(), true);
  assert.equal(closed, false);
  lifecycle.menu.getMenuItemById("quit").click();
}).catch(error => { console.error(error); app.exit(1); });
