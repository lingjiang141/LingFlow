const { app, BrowserWindow, Menu, Tray } = require("electron");
const path = require("node:path");
const { createDesktopPet } = require("./pet-window.cjs");

function restoreWindow(window) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function installDesktopLifecycle(createWorkbench, runtime, { petOptions } = {}) {
  let window;
  let tray;
  let menu;
  let quitting = false;
  let stopped = false;
  let stopService = false;
  function openWorkbench() {
    if (quitting) return;
    if (!window || window.isDestroyed()) window = createWorkbench();
    restoreWindow(window);
    return window;
  }
  function quitIfIdle() {
    if (!tray && !quitting && !pet.timerRunning && !BrowserWindow.getAllWindows().length) app.quit();
  }
  const pet = createDesktopPet(runtime, {
    ...petOptions, getWorkbench: () => window?.isDestroyed() ? null : window,
    openWorkbench, onTimerFinished: quitIfIdle,
  });

  if (process.platform === "win32") {
    tray = new Tray(path.join(__dirname, "tray.ico"));
    tray.setToolTip("LingFlow");
    menu = Menu.buildFromTemplate([
      { id: "open", label: "打开 LingFlow", click: openWorkbench },
      { id: "pet", label: "显示 / 隐藏桌宠", click: () => pet.toggle() },
      { type: "separator" },
      { id: "background", label: "仅保留后台桥接", click: () => app.quit() },
      { id: "quit", label: "退出 LingFlow", click: () => { stopService = true; app.quit(); } },
    ]);
    tray.setContextMenu(menu);
    tray.on("click", openWorkbench);
    tray.on("double-click", openWorkbench);
  }
  app.on("window-all-closed", quitIfIdle);
  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    pet.dispose();
    Promise.resolve()
      .then(() => stopService && runtime.stopIfOwned ? runtime.stopIfOwned() : runtime.close())
      .catch((error) => console.error("LingFlow 关闭本地服务失败：", error.message))
      .finally(() => {
        stopped = true;
        app.quit();
      });
  });
  app.once("will-quit", () => tray?.destroy());

  openWorkbench();
  return { tray, menu, pet, openWorkbench };
}

module.exports = { installDesktopLifecycle, restoreWindow };
