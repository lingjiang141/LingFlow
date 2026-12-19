// 隔离视觉验证入口：独立 dataDir、端口 0、独立 Electron userData，
// 不会触碰用户正在运行的 LingFlow 服务或 DSH 会话。
// 由 scripts/visual-check.mjs spawn：electron --disable-gpu scripts/visual-main.cjs
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { mkdirSync, writeFileSync } = require("node:fs");

const target = process.env.LINGFLOW_VISUAL_DIR;
if (!target) {
  console.error("LINGFLOW_VISUAL_DIR missing");
  app.exit(1);
}

const dataDir = path.join(target, "data");
app.setName("LingFlow Visual");
app.setPath("userData", path.join(dataDir, "desktop"));
const locked = app.requestSingleInstanceLock();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let runtime;
let window;
const shots = [];
const screenshotErrors = [];
const consoleErrors = [];

async function capture(name) {
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const image = await window.webContents.capturePage();
      if (image.isEmpty()) throw Error("截图为空");
      writeFileSync(path.join(target, name + ".png"), image.toPNG());
      shots.push({ name, size: image.getSize() });
      await wait(140);
      return image;
    } catch (error) {
      // 刚 reload / 改窗口尺寸时合成器偶尔还没出新帧，稍等重试即可。
      lastError = error;
      await wait(320);
    }
  }
  screenshotErrors.push(name + ": " + (lastError && lastError.message ? lastError.message : lastError));
  await wait(140);
}

// 同一张卡跨过黑白分界线，分别采样卡内留白与卡外空隙。只检查最终合成的像素。
async function sampleReadingContrast(execute) {
  const points = await execute(`(() => {
    const { left, right, top } = document.querySelector(".metric-card").getBoundingClientRect();
    const layer = document.getElementById("window-background");
    layer.style.backgroundImage = "linear-gradient(90deg, white " + (left + right) / 2 + "px, black 0)";
    layer.style.opacity = "1";
    return { left: left + 24, right: right - 24, inside: top + 7, gap: top - 5, width: innerWidth, height: innerHeight };
  })()`);
  const samples = {};
  samples.themes = await execute(`(() => {
    const appearance = window.__lingflowAppearance;
    const panel = document.querySelector("#workspace > .section");
    return appearance.themes.map(theme => {
      appearance.setTheme(theme);
      const style = getComputedStyle(panel);
      return {
        theme, panel: style.backdropFilter, overlay: getComputedStyle(panel, "::before").backdropFilter,
        background: style.backgroundImage, reading: getComputedStyle(panel.querySelector(".metric-card")).backdropFilter,
      };
    });
  })()`);
  for (const [name, theme, transparency, autoContrast = true] of [
    ["manual", "dark", 90, false], ["dark", "dark", 55], ["light", "white", 55],
    ["darkFaded", "dark", 90], ["lightFaded", "white", 90],
    ["opaque", "dark", 0], ["clearDark", "dark", 100], ["clearLight", "white", 100],
  ]) {
    await execute(`window.__lingflowAppearance.setTheme("${theme}");
      window.__lingflowAppearance.setGlass({transparency:${transparency}, autoContrast:${autoContrast}})`);
    await wait(380);
    const image = await capture("contrast-" + name);
    if (!image) throw Error("无法读取文字衬底截图");
    const { width, height } = image.getSize();
    const bytes = image.toBitmap();
    const sample = (x, y) => {
      const offset = 4 * (Math.floor(y * height / points.height) * width + Math.floor(x * width / points.width));
      return Math.round((bytes[offset] + bytes[offset + 1] + bytes[offset + 2]) / 3);
    };
    samples[name] = {
      inside: [sample(points.left, points.inside), sample(points.right, points.inside)],
      gap: [sample(points.left, points.gap), sample(points.right, points.gap)],
    };
  }
  await execute(`window.__lingflowAppearance.setTheme("dark");
    window.__lingflowAppearance.setWallpaper(window.__lingflowAppearance.wallpaper);
    window.__lingflowAppearance.setGlass()`);
  return samples;
}

// 在渲染进程里用 canvas 生成一张渐变测试图，避免引入任何图片二进制资源。
const gradientScript = (from, mid, to) => `(() => {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const context = canvas.getContext("2d");
  const gradient = context.createLinearGradient(0, 0, 1280, 800);
  gradient.addColorStop(0, ${JSON.stringify(from)});
  gradient.addColorStop(0.52, ${JSON.stringify(mid)});
  gradient.addColorStop(1, ${JSON.stringify(to)});
  context.fillStyle = gradient;
  context.fillRect(0, 0, 1280, 800);
  let seed = 20261110;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let index = 0; index < 46; index += 1) {
    context.fillStyle = "rgba(255,255,255," + (0.02 + random() * 0.06).toFixed(3) + ")";
    context.beginPath();
    context.arc(random() * 1280, random() * 800, 40 + random() * 180, 0, Math.PI * 2);
    context.fill();
  }
  return canvas.toDataURL("image/png");
})()`;

async function importImage(name, colors) {
  const token = JSON.stringify(runtime.uiToken);
  const dataUrl = await window.webContents.executeJavaScript(gradientScript(...colors), true);
  const value = await window.webContents.executeJavaScript(
    `fetch("/api/ui/appearance", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + ${token} },
      body: JSON.stringify({ action: "import", name: ${JSON.stringify(name)}, data: ${JSON.stringify(dataUrl)} }),
    }).then(async (response) => {
      const value = await response.json();
      return { ok: response.ok, status: response.status, value };
    })`,
    true,
  );
  if (!value.ok) throw Error("导入素材失败：" + value.status + " " + JSON.stringify(value.value));
  return value.value.asset;
}

if (!locked) app.quit();
else {
  app
    .whenReady()
    .then(async () => {
      const { startServer } = await import(pathToFileURL(path.join(__dirname, "../src/server.mjs")));
      runtime = await startServer({
        dataDir,
        port: 0,
        // 素材库也放进 .validation 的临时目录，避免往项目里真实的 ui/assets/ 塞测试图片。
        assetRoot: path.join(target, "assets"),
        pickProjectDirectory: async () => null,
      });
      window = new BrowserWindow({
        width: 1360,
        height: 900,
        minWidth: 420,
        minHeight: 340,
        title: "LingFlow Visual",
        backgroundColor: "#10141d",
        autoHideMenuBar: true,
        show: false,
        focusable: false,
        skipTaskbar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("console-message", (event) => {
        const level = event.level ?? "";
        if (level === "error" || level === "warning") consoleErrors.push(level + ": " + event.message);
      });
      await window.loadURL(`http://127.0.0.1:${runtime.port}/#${runtime.uiToken}`);
      window.showInactive();
      await wait(1400);
      const execute = (code) => window.webContents.executeJavaScript(code, true);

      const fixture = path.join(target, "project");
      mkdirSync(fixture, { recursive: true });
      const project = await runtime.workflow.call(
        "ui",
        "createProject",
        { name: "界面验收项目", root: fixture },
        "visual-project",
      );
      const controller = await runtime.workflow.call(
        "ui",
        "addRole",
        { projectId: project.id, kind: "controller", name: "主控 · 小鲸" },
        "visual-role-controller",
      );
      const developer = await runtime.workflow.call(
        "ui",
        "addRole",
        { projectId: project.id, kind: "developer", name: "开发 · 阿码" },
        "visual-role-developer",
      );
      await runtime.workflow.call(
        "ui",
        "addRole",
        { projectId: project.id, kind: "reviewer", name: "审查 · 严工" },
        "visual-role-reviewer",
      );
      const bindReq = await runtime.workflow.request({ roleId: controller.id, sessionId: "visual-lead", cwd: fixture });
      await runtime.workflow.call("ui", "confirmBinding", { requestId: bindReq.id }, "visual-confirm-lead");
      await runtime.workflow.call("ui", "enable", { roleId: controller.id, enabled: true }, "visual-enable-lead");
      const devBind = await runtime.workflow.request({ roleId: developer.id, sessionId: "visual-dev", cwd: fixture });
      await runtime.workflow.call("ui", "confirmBinding", { requestId: devBind.id }, "visual-confirm-dev");
      await runtime.workflow.call("ui", "enable", { roleId: developer.id, enabled: true }, "visual-enable-dev");
      await runtime.workflow.heartbeat([
        { id: "visual-lead", state: "idle", pending: 0, jobs: 0 },
        { id: "visual-dev", state: "idle", pending: 0, jobs: 0 },
      ]);
      const req = await runtime.workflow.call("visual-lead", "approve", { text: "实现顶部窗口自适应、侧边栏收起与票面点击空白返回", source: "visual-smoke" }, "visual-approve");
      const dispatched = await runtime.workflow.call("visual-lead", "dispatch", {
        requirementId: req.id,
        developerId: developer.id,
        title: "Win11 窗口响应式适配",
        description: "核对半屏、三分之一屏、四分屏下的布局比例与侧边栏收起交互",
        risk: "low",
        readOnly: true,
        writes: [],
      }, "visual-dispatch");
      await runtime.workflow.call("visual-dev", "question", {
        taskId: dispatched.taskId,
        text: "请核对需求与交付及协作动态的票面详情点击空白关闭行为。",
      }, "visual-question");
      await wait(3200);

      // 1) 深色默认
      await capture("01-dark");

      // 2) 七套预设主题（含浅色、薄荷极光、砂糖粉蓝、血色暗夜、柑橘暖阳）
      for (const theme of ["white", "lavender", "sky", "mint", "sugar", "crimson", "citrus"]) {
        await execute(`window.__lingflowAppearance.setTheme(${JSON.stringify(theme)})`);
        await wait(340);
        await capture("02-theme-" + theme);
      }
      await execute(`window.__lingflowAppearance.setTheme("dark")`);
      await wait(300);

      // 3) 导入自定义窗口背景图并应用
      const windowAsset = await importImage("窗口背景-极光.png", ["#1b2a4a", "#3a2a5e", "#0e1a2e"]);
      await execute(
        `window.__lingflowAppearance.setWallpaper({ url: ${JSON.stringify(windowAsset.url)}, x: 50, y: 50, opacity: 62 })`,
      );
      await wait(520);
      await capture("03-wallpaper");
      const readingContrast = await sampleReadingContrast(execute);

      // 4) 模拟旧版保存过默认磨砂和自定义文字通透度的用户。
      await execute(`(() => {
        const key = "lingflow.theme.v1";
        const prefs = JSON.parse(localStorage.getItem(key));
        prefs.glass = { blur: 10, transparency: 39 };
        localStorage.setItem(key, JSON.stringify(prefs));
      })()`);
      window.webContents.reload();
      await new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
      await wait(1100);
      const persisted = await execute(`(() => {
        const layer = document.getElementById("window-background");
        const style = layer ? getComputedStyle(layer) : null;
        return {
          theme: document.documentElement.dataset.theme,
          wallpaper: document.documentElement.dataset.wallpaper,
          glass: window.__lingflowAppearance.glass,
          backgroundSize: style ? style.backgroundSize : "",
          backgroundPosition: style ? style.backgroundPosition : "",
          opacity: style ? Number.parseFloat(style.opacity) : 0,
          hasImage: style ? style.backgroundImage !== "none" : false,
        };
      })()`);
      await capture("04-wallpaper-persisted");

      // 5) 窗口外观对话框
      await execute(`window.__lingflowAppearance.open()`);
      await wait(520);
      await capture("05-theme-dialog");
      const dialogSummary = await execute(`(() => {
        const dialog = document.getElementById("appearance-dialog");
        return dialog ? {
          open: dialog.open,
          themeCards: dialog.querySelectorAll(".preset-card").length,
          assets: dialog.querySelectorAll(".asset").length,
          hasRange: dialog.querySelectorAll('input[type="range"]').length,
        } : null;
      })()`);
      const controls = await execute(`(() => {
        const dialog = document.getElementById("appearance-dialog");
        const body = dialog.querySelector(".appearance-body");
        body.scrollTop = body.scrollHeight;
        const sample = () => ({
          section: getComputedStyle(document.querySelector(".section")).backgroundColor,
          text: getComputedStyle(document.querySelector(".metric-card")).backgroundColor,
          image: getComputedStyle(document.getElementById("window-background")).opacity,
        });
        function change(label, value) {
          const slider = dialog.querySelector('input[aria-label="' + label + '"]');
          slider.value = String(value);
          slider.dispatchEvent(new Event("input"));
        }
        const initial = sample();
        const endpoints = [0, 100].map(value => {
          change("文字衬底通透度", value);
          return {
            glass: window.__lingflowAppearance.glass,
            filters: [".metric-card", ".appearance-preview-panel span"].map(selector =>
              getComputedStyle(document.querySelector(selector)).backdropFilter),
          };
        });
        change("文字衬底通透度", 23);
        const text = sample();
        change("大框通透度", 71);
        const panel = sample();
        change("大框磨砂度", 10);
        dialog.querySelector(".appearance-contrast input").click();
        return { initial, endpoints, text, panel, manual: sample() };
      })()`);
      await execute(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
      await capture("05-reading-controls");
      window.webContents.reload();
      await new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
      controls.reloaded = await execute(`window.__lingflowAppearance.glass`);
      await execute(`window.__lingflowAppearance.setGlass()`);
      await wait(500);

      // 6) 成员卡背景图 / 底色
      const hasCards = await execute(`!!(window.__lingflowCards && window.__lingflowCards.set)`);
      let cardState = null;
      if (hasCards) {
        const cardAsset = await importImage("成员卡-星空.png", ["#241a3f", "#4a2a63", "#121b34"]);
        await execute(
          `window.__lingflowCards.set(${JSON.stringify(developer.id)}, { url: ${JSON.stringify(cardAsset.url)}, x: 50, y: 50, opacity: 88, color: "#2a2140" })`,
        );
        await wait(900);
        await capture("06-card-applied");
        await execute(`(() => { window.__lingflowCards.open(${JSON.stringify(developer.id)}); })()`);
        await wait(560);
        await capture("07-card-dialog");
        await execute(`document.getElementById("appearance-dialog")?.close()`);
        await wait(260);
        window.webContents.reload();
        await new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
        await wait(1300);
        await capture("08-card-persisted");
        cardState = await execute(`(() => {
          const prefs = localStorage.getItem("lingflow.card-backgrounds.v1");
          const cards = [...document.querySelectorAll("article.role")];
          return {
            prefs: prefs ? JSON.parse(prefs) : null,
            cards: cards.map((card) => {
              const media = card.querySelector(".card-media");
              const style = media ? getComputedStyle(media) : null;
              return {
                name: card.querySelector(".role-name")?.textContent ?? "",
                icon: !!card.querySelector(".card-appearance"),
                hasImage: style ? style.backgroundImage !== "none" : false,
                opacity: style ? Number.parseFloat(style.opacity) : 0,
                color: getComputedStyle(card).backgroundColor,
              };
            }),
          };
        })()`);
      }

      // 7) 窗口比例变化：背景图不变形（cover + 百分比定位）
      await execute(`window.__lingflowAppearance.setWallpaper({ url: ${JSON.stringify(windowAsset.url)}, x: 50, y: 50, opacity: 62 })`);
      await wait(320);
      window.setSize(1000, 660);
      await wait(480);
      await capture("09-narrow");
      const narrow = await execute(`(() => {
        const layer = document.getElementById("window-background");
        const style = getComputedStyle(layer);
        return { width: innerWidth, height: innerHeight, backgroundSize: style.backgroundSize, backgroundPosition: style.backgroundPosition };
      })()`);
      window.setSize(1440, 820);
      await wait(480);
      await capture("10-wide");
      const wide = await execute(`(() => {
        const layer = document.getElementById("window-background");
        const style = getComputedStyle(layer);
        return { width: innerWidth, height: innerHeight, backgroundSize: style.backgroundSize, backgroundPosition: style.backgroundPosition };
      })()`);

      // 8) 手动收起/展开侧边栏 + Win11 常见窗口尺寸（半屏/三分之一屏/四分屏）+ 票面弹窗点击空白关闭
      await execute(`document.getElementById("sidebar-toggle").click()`);
      await wait(280);
      await capture("11-wide-collapsed");
      const wideCollapsed = await execute(`({
        sidebar: document.documentElement.dataset.sidebar,
        mainLeft: Math.round(document.querySelector("main").getBoundingClientRect().left),
        mainWidth: Math.round(document.querySelector("main").getBoundingClientRect().width),
        scrollOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      })`);
      await execute(`document.getElementById("sidebar-toggle").click()`);
      await wait(280);
      const wideRestored = await execute(`document.documentElement.dataset.sidebar`);

      const win11Sizes = [];
      for (const [label, w, h] of [
        ["12-snap-half-640x720", 640, 720],
        ["13-snap-third-480x720", 480, 720],
        ["14-snap-quarter-768x432", 768, 432],
      ]) {
        window.setSize(w, h);
        await wait(460);
        await capture(label);
        const metrics = await execute(`({
          label: ${JSON.stringify(label)},
          innerWidth,
          innerHeight,
          sidebar: document.documentElement.dataset.sidebar,
          drawer: document.documentElement.dataset.sidebarDrawer,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          mainWidth: Math.round(document.querySelector("main").getBoundingClientRect().width),
        })`);
        win11Sizes.push(metrics);
      }

      // 在窄窗口下打开抽屉，再点击遮罩关闭
      await execute(`document.getElementById("sidebar-toggle").click()`);
      await wait(260);
      await capture("15-snap-drawer-open");
      const drawerOpened = await execute(`({
        drawer: document.documentElement.dataset.sidebarDrawer,
        backdropHidden: document.getElementById("sidebar-backdrop").hidden,
      })`);
      await execute(`document.getElementById("sidebar-backdrop").click()`);
      await wait(260);
      const drawerClosed = await execute(`({
        drawer: document.documentElement.dataset.sidebarDrawer,
        backdropHidden: document.getElementById("sidebar-backdrop").hidden,
      })`);

      // 切回标准宽度测试「需求与交付」和「协作动态」详情票面点击空白关闭
      window.setSize(1280, 800);
      await wait(420);
      await execute(`document.querySelector("#board .task")?.click()`);
      await wait(260);
      const boardModalOpened = await execute(`document.getElementById("modal").open`);
      await capture("16-task-detail-modal");
      window.webContents.sendInputEvent({ type: "mouseDown", x: 10, y: 10, button: "left", clickCount: 1 });
      window.webContents.sendInputEvent({ type: "mouseUp", x: 10, y: 10, button: "left", clickCount: 1 });
      await wait(260);
      const boardModalClosedOnBackdrop = await execute(`!document.getElementById("modal").open`);

      await execute(`[...document.querySelectorAll("#notices button")].find(b => b.textContent === "查看原票")?.click()`);
      await wait(260);
      const noticeModalOpened = await execute(`document.getElementById("modal").open`);
      window.webContents.sendInputEvent({ type: "mouseDown", x: 10, y: 10, button: "left", clickCount: 1 });
      window.webContents.sendInputEvent({ type: "mouseUp", x: 10, y: 10, button: "left", clickCount: 1 });
      await wait(260);
      const noticeModalClosedOnBackdrop = await execute(`!document.getElementById("modal").open`);

      // 测试团队会话成员卡片：短按改名正常触发 + 长按抓取拖动重排并持久化
      await execute(`document.querySelector(".section-roles")?.scrollIntoView({ block: "nearest" })`);
      await wait(160);
      const roleBoxes = await execute(`[...document.querySelectorAll("#roles article.role")].map((card) => {
        const r = card.getBoundingClientRect();
        const name = card.querySelector(".role-name");
        const nr = name ? name.getBoundingClientRect() : r;
        return {
          id: card.dataset.roleId,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          nameX: Math.round(nr.left + nr.width / 2),
          nameY: Math.round(nr.top + nr.height / 2),
        };
      })`);
      const roleOrderBefore = roleBoxes.map((b) => b.id);
      const firstBox = roleBoxes[0];
      const thirdBox = roleBoxes[2];
      window.webContents.sendInputEvent({ type: "mouseDown", x: firstBox.nameX, y: firstBox.nameY, button: "left", clickCount: 1 });
      await wait(60);
      window.webContents.sendInputEvent({ type: "mouseUp", x: firstBox.nameX, y: firstBox.nameY, button: "left", clickCount: 1 });
      await wait(200);
      const quickRenameOpened = await execute(`document.getElementById("modal").open`);
      await execute(`document.getElementById("modal")?.close()`);
      await wait(160);

      const dragStartX = firstBox.nameX;
      const dragStartY = firstBox.nameY;
      const dragEndX = Math.round(thirdBox.right - 18);
      const dragEndY = firstBox.nameY;
      // sendInputEvent 只负责投递。软件渲染下多次移动可能合帧，先等最后一个坐标到达。
      await execute(`window.lastDragMove = new Promise(resolve => {
        const moved = event => {
          if (Math.abs(event.clientX - ${dragEndX}) <= 1) {
            window.removeEventListener("pointermove", moved);
            clearTimeout(timeout);
            resolve(true);
          }
        };
        const timeout = setTimeout(() => {
          window.removeEventListener("pointermove", moved);
          resolve(false);
        }, 3000);
        window.addEventListener("pointermove", moved);
      }); void 0`);
      window.webContents.sendInputEvent({ type: "mouseDown", x: dragStartX, y: dragStartY, button: "left", clickCount: 1 });
      await wait(320);
      for (let step = 1; step <= 4; step += 1) {
        const mx = Math.round(dragStartX + ((dragEndX - dragStartX) * step) / 4);
        const my = Math.round(dragStartY + ((dragEndY - dragStartY) * step) / 4);
        window.webContents.sendInputEvent({ type: "mouseMove", x: mx, y: my, modifiers: ["leftButtonDown"] });
        await wait(50);
      }
      if (!await execute("window.lastDragMove")) throw Error("拖动终点未送达");
      const duringRoleDrag = await execute(`({
        bodyReordering: document.body.classList.contains("is-reordering-roles"),
        draggingCount: document.querySelectorAll("#roles article.role.is-dragging").length,
        ghostCount: document.querySelectorAll(".role-drag-ghost").length,
        dropLineCount: document.querySelectorAll("#roles .role-drop-line").length,
        dropAfter: !!document.querySelector("#roles article.role.drop-after"),
      })`);
      await capture("17-role-dragging");
      window.webContents.sendInputEvent({ type: "mouseUp", x: dragEndX, y: dragEndY, button: "left", clickCount: 1 });
      await wait(260);
      const renameOpenedAfterDrag = await execute(`document.getElementById("modal").open`);
      const roleOrderAfterDrag = await execute(`[...document.querySelectorAll("#roles article.role")].map((c) => c.dataset.roleId)`);
      await capture("18-role-reordered");

      window.webContents.reload();
      await new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
      await wait(1100);
      const roleOrderPersisted = await execute(`[...document.querySelectorAll("#roles article.role")].map((c) => c.dataset.roleId)`);

      const layoutInteractions = {
        wideCollapsed,
        wideRestored,
        win11Sizes,
        drawerOpened,
        drawerClosed,
        boardModalOpened,
        boardModalClosedOnBackdrop,
        noticeModalOpened,
        noticeModalClosedOnBackdrop,
        roleReorder: {
          before: roleOrderBefore,
          quickRenameOpened,
          duringRoleDrag,
          renameOpenedAfterDrag,
          afterDrag: roleOrderAfterDrag,
          persisted: roleOrderPersisted,
        },
      };

      const page = await execute(`(() => {
        const themeButton = document.getElementById("theme-button");
        return {
          title: document.title,
          theme: document.documentElement.dataset.theme,
          wallpaper: document.documentElement.dataset.wallpaper,
          errors: (window.lingflowErrors || []).slice(),
          errorText: document.getElementById("error")?.textContent?.trim() ?? "",
          workspaceHidden: document.getElementById("workspace")?.hidden ?? null,
          themeButton: !!themeButton,
          themeButtonText: themeButton ? themeButton.innerText.replace(/\\s+/g, " ").trim() : "",
          roles: [...document.querySelectorAll("article.role")].map((card) => ({
            name: card.querySelector(".role-name")?.textContent ?? "",
            icon: !!card.querySelector(".card-appearance"),
            iconLabel: card.querySelector(".card-appearance")?.getAttribute("aria-label") ?? "",
            media: !!card.querySelector(".card-media"),
          })),
          dialog: !!document.getElementById("appearance-dialog"),
        };
      })()`);

      writeFileSync(
        path.join(target, "visual.json"),
        JSON.stringify(
          {
            ...page,
            shots,
            screenshotErrors,
            consoleErrors,
            assetCount: windowAsset ? 1 : 0,
            readingContrast,
            controls,
            persisted,
            dialogSummary,
            narrow,
            wide,
            cardState,
            layoutInteractions,
          },
          null,
          2,
        ),
      );
      await runtime.close();
      app.exit(0);
    })
    .catch(async (error) => {
      console.error(error && error.stack ? error.stack : error);
      try {
        writeFileSync(
          path.join(target, "visual.json"),
          JSON.stringify({ fatal: String(error && error.message ? error.message : error), shots, screenshotErrors, consoleErrors }, null, 2),
        );
        if (runtime) await runtime.close();
      } catch {}
      app.exit(1);
    });
}
