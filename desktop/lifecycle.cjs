const { app, BrowserWindow, Menu, Tray } = require("electron");
const path = require("node:path");
const { createDesktopPet } = require("./pet-window.cjs");

function desktopStartup() {
  // Starting a detached bridge while Chromium is initializing its GPU process
  // can leave the first Windows browser process alive even after app.quit().
  // Only a cold bridge start needs to wait. Restoring a window attaches at once.
  return process.platform === "win32" && new Promise(resolve => {
    function done() {
      app.off("gpu-info-update", done);
      clearTimeout(timeout);
      resolve();
    }
    const timeout = setTimeout(done, 2500).unref();
    app.once("gpu-info-update", done);
  });
}

function restoreWindow(window) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function installDesktopLifecycle(createWorkbench, runtime, { petOptions, nativeDisconnect, petOnly = false } = {}) {
  let window;
  let tray;
  let menu;
  let quitting = false;
  let stopped = false;
  let stopService = false;
  function openWorkbench() {
    if (quitting) return;
    if (!window || window.isDestroyed()) {
      window = createWorkbench();
      const current = window;
      // Keep an editable modal alive, and ignore a minimize already undone.
      if (nativeDisconnect) current.on("minimize", async () => {
        try {
          const editing = await current.webContents.executeJavaScript(
            "!!document.querySelector('dialog[open] input,dialog[open] textarea,dialog[open] select,[contenteditable=true]')");
          if (!editing && nativeDisconnect && !current.isDestroyed() && current.isMinimized()) current.close();
        } catch { /* A navigating window keeps its normal minimize behavior. */ }
      });
    }
    restoreWindow(window);
    return window;
  }
  function quitIfIdle() {
    if (!tray && !quitting && (nativeDisconnect || !pet.timerRunning) && !BrowserWindow.getAllWindows().length) app.quit();
  }
  const pet = createDesktopPet(runtime, {
    ...petOptions, getWorkbench: () => window?.isDestroyed() ? null : window,
    openWorkbench, onTimerFinished: quitIfIdle,
  });

  function installFallbackTray() {
    if (tray || quitting || process.platform !== "win32") return;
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
  if (!nativeDisconnect) installFallbackTray();
  function command(action) {
    if (quitting) return;
    if (action === "background") app.quit();
    else if (action === "pet") pet.toggle();
    else if (action === "open") openWorkbench();
    else if (action === "disconnected") {
      nativeDisconnect = undefined;
      installFallbackTray();
    }
  }
  app.on("window-all-closed", quitIfIdle);
  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    pet.dispose();
    if (nativeDisconnect) {
      app.releaseSingleInstanceLock();
      nativeDisconnect();
    }
    Promise.resolve()
      .then(() => stopService && runtime.stopIfOwned ? runtime.stopIfOwned() : runtime.close())
      .catch((error) => console.error("LingFlow 关闭本地服务失败：", error.message))
      .finally(() => {
        stopped = true;
        app.quit();
      });
  });
  app.once("will-quit", () => tray?.destroy());

  if (petOnly && nativeDisconnect) void pet.show({useDefaultPosition:true});
  else openWorkbench();
  return { get tray() { return tray; }, get menu() { return menu; }, pet, openWorkbench, command };
}

module.exports = { installDesktopLifecycle, restoreWindow, desktopStartup };
