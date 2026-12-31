const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { installDesktopLifecycle, desktopStartup } = require("./lifecycle.cjs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { existsSync, mkdirSync, writeFileSync } = require("node:fs");
const { once } = require("node:events");
const dataDir =
  process.env.LINGFLOW_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || app.getPath("appData"), "LingFlow");
app.setName("LingFlow");
app.setPath("userData", path.join(dataDir, "desktop"));
const locked = app.requestSingleInstanceLock();
let mainWindow, runtime, lifecycle;
function workbenchRequest(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw Error("无效工作台窗口");
}
async function captureSmokePage(window, file, errors) {
  try {
    const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error("截图为空");
    writeFileSync(file, image.toPNG());
  } catch (error) {
    // Renderer interaction can still be verified when Windows compositor is unavailable.
    errors.push(path.basename(file) + ": " + error.message);
  }
}
if (!locked) app.quit();
else {
  const desktopReady = desktopStartup();
  const pendingActions = [];
  function desktopCommand(action) {
    if (lifecycle) lifecycle.command(action);
    else pendingActions.push(action);
  }
  app.on("second-instance", (_event, argv) => {
    desktopCommand(argv.includes("--lingflow-pet-only") ? "pet" : "open");
  });
  app
    .whenReady()
    .then(async () => {
      const pickProjectDirectory = async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
          title: "选择项目目录",
          properties: ["openDirectory"],
        });
        return canceled ? null : filePaths[0];
      };
      if (process.env.LINGFLOW_SMOKE_DIR) {
        const { startServer } = await import(pathToFileURL(path.join(__dirname, "../src/server.mjs")));
        runtime = await startServer({ dataDir, port: 0, pickProjectDirectory });
      } else {
        const { ensureService } = await import(
          pathToFileURL(path.join(__dirname, "../src/instance.mjs"))
        );
        runtime = await ensureService({ dataDir, owner: "desktop", beforeStart: desktopReady });
      }
      ipcMain.handle("lingflow-desktop:directory", event => { workbenchRequest(event); return pickProjectDirectory(); });
      ipcMain.handle("lingflow-desktop:selection", event => { workbenchRequest(event); return lifecycle.pet.selection; });
      let ready;
      function createWorkbench() {
        mainWindow = new BrowserWindow({
          width: 1360,
          height: 900,
          minWidth: 420,
          minHeight: 340,
          title: "LingFlow",
          icon: path.join(__dirname, "tray.ico"),
          backgroundColor: "#10141d",
          autoHideMenuBar: true,
          webPreferences: {
            preload: path.join(__dirname, "selection-preload.cjs"),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });
        mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        mainWindow.webContents.on("will-navigate", event => event.preventDefault());
        mainWindow.webContents.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
        ready = mainWindow.loadURL(`http://127.0.0.1:${runtime.port}/#${runtime.uiToken}`);
        // A user may close a newly reopened workbench before navigation completes.
        const opening = mainWindow;
        ready.catch(error => { if (!opening.isDestroyed()) console.error("LingFlow 工作台加载失败", error.message); });
        return mainWindow;
      }
      const nativeDisconnect = await runtime.connectDesktop?.(desktopCommand);
      lifecycle = installDesktopLifecycle(createWorkbench, runtime, {
        nativeDisconnect, petOnly:process.argv.includes("--lingflow-pet-only"),
      });
      for (const action of pendingActions.splice(0)) desktopCommand(action);
      await ready;
      if (process.env.LINGFLOW_SMOKE_DIR) {
        const target = process.env.LINGFLOW_SMOKE_DIR;
        const screenshotErrors = [];
        mkdirSync(target, { recursive: true });
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const emptyBody = await mainWindow.webContents.executeJavaScript(
          "document.body.innerText",
        );
        await captureSmokePage(mainWindow, path.join(target, "empty.png"), screenshotErrors);
        const fixture = path.join(target, "fixture");
        mkdirSync(fixture, { recursive: true });
        const projectFields = await mainWindow.webContents.executeJavaScript(
          `document.getElementById('first-project').click();const projectFields=[...document.querySelectorAll('#fields input')].map(input=>input.name);document.getElementById('field-name').value='LingFlow 界面验证';document.getElementById('field-root').value=${JSON.stringify(fixture)};document.getElementById('modal-form').requestSubmit();projectFields;`,
        );
        await new Promise((resolve) => setTimeout(resolve, 800));
        const emptyTeam = await mainWindow.webContents.executeJavaScript(
          "!document.getElementById('no-roles').hidden && !document.getElementById('roles').childElementCount",
        );
        await mainWindow.webContents.executeJavaScript(`
          document.getElementById('controller-settings').click();
          document.getElementById('field-policy').value = '先核对流程证据';
          document.getElementById('modal-form').requestSubmit();
        `);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const smokeProject = (await runtime.workflow.snapshot()).projects[0];
        const savedControllerPolicy = smokeProject?.controllerPolicy;
        const smokeController = await runtime.workflow.call("ui", "addRole", {
          projectId: smokeProject.id, kind: "controller", name: "主控界面验证",
        }, "desktop-role-prompt");
        await mainWindow.webContents.executeJavaScript(`
          new Promise((resolve, reject) => {
            const timer = setInterval(() => {
              if ([...document.querySelectorAll('.role-name')].some((item) => item.textContent === '主控界面验证')) {
                clearInterval(timer);
                clearTimeout(timeout);
                resolve();
              }
            }, 50);
            const timeout = setTimeout(() => {
              clearInterval(timer);
              reject(new Error('主控未显示在测试工作台'));
            }, 5000);
          });
        `);
        const controllerIdentityDefault = await mainWindow.webContents.executeJavaScript(`
          document.getElementById('controller-settings').click();
          const controllerPicker = document.getElementById('field-target');
          controllerPicker.value = ${JSON.stringify(smokeController.id)};
          controllerPicker.dispatchEvent(new Event('change'));
          const defaultIdentity = document.getElementById('field-policy').value;
          document.getElementById('field-policy').value = '只核对收口证据';
          document.getElementById('modal-form').requestSubmit();
          defaultIdentity;
        `);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const savedControllerIdentity = (await runtime.workflow.snapshot()).roles
          .find((role) => role.id === smokeController.id)?.identityPrompt;
        await mainWindow.webContents.executeJavaScript(
          `document.getElementById('add-role').click();const kind=document.getElementById('field-kind');kind.value='custom';kind.dispatchEvent(new Event('change'));document.getElementById('field-workflowKind').value='reviewer';document.getElementById('field-customLabel').value='质量工程师';document.getElementById('field-name').value='自定义审查';document.getElementById('field-identityPrompt').value='检查交互边界';document.querySelector('.preset-editor').open=true;document.getElementById('preset-name').value='审查预设';document.getElementById('create-prompt-preset').click();`,
        );
        await new Promise((resolve) => setTimeout(resolve, 800));
        await mainWindow.webContents.executeJavaScript(
          `const preset=document.getElementById('field-preset');document.getElementById('field-identityPrompt').value='临时内容';preset.selectedIndex=1;preset.dispatchEvent(new Event('change'));document.getElementById('modal-form').requestSubmit();`,
        );
        await new Promise((resolve) => setTimeout(resolve, 800));
        const renameOnly = await mainWindow.webContents.executeJavaScript(
          `const name=[...document.querySelectorAll('.role-name')].find(button=>button.textContent==='自定义审查');name.click();const renameOnly=document.querySelectorAll('#fields input').length===1&&!document.getElementById('field-identityPrompt');document.getElementById('field-name').value='质量审查员';document.getElementById('modal-form').requestSubmit();renameOnly;`,
        );
        await new Promise((resolve) => setTimeout(resolve, 800));
        const page = await mainWindow.webContents.executeJavaScript(
          "({title:document.title,body:document.body.innerText,errors:window.lingflowErrors||[],boardColumns:[...document.querySelectorAll('#board .column h3')].map(h=>h.textContent),manualDispatch:!!document.querySelector('#approve,#dispatch')})",
        );
        page.checksPanel = await mainWindow.webContents.executeJavaScript(`
          document.getElementById('check-settings').click();
          const checkFields = document.getElementById('fields');
          const screenPreference = checkFields.querySelector('.screen-policy select');
          const checks = { content: checkFields.innerText, screenPreference: screenPreference?.value,
            editable: !document.querySelector('#modal-form [type=submit]').hidden ||
              [...checkFields.querySelectorAll('select,input,textarea')].some(field => field !== screenPreference) };
          document.getElementById('cancel').click();
          checks;
        `);
        page.emptyBody = emptyBody;
        page.screenshotErrors = screenshotErrors;
        page.projectFields = projectFields;
        page.emptyTeam = emptyTeam;
        page.savedControllerPolicy = savedControllerPolicy;
        page.controllerIdentityDefault = controllerIdentityDefault;
        page.savedControllerIdentity = savedControllerIdentity;
        page.renameOnly = renameOnly;
        const customRole = (await runtime.workflow.snapshot()).roles.find((r) => r.name === "质量审查员");
        page.savedPrompt = customRole?.identityPrompt;
        page.customRoleLabel = customRole?.customLabel;
        const request = await runtime.workflow.request({ roleId: customRole.id, sessionId: "desktop-reviewer", cwd: fixture });
        await runtime.workflow.call("ui", "confirmBinding", { requestId: request.id }, "smoke-confirm-reviewer");
        page.deliveryControls = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            async function waitFor(read) {
              for (let attempt = 0; attempt < 60; attempt++) {
                const result = read();
                if (result) return result;
                await new Promise((resolve) => setTimeout(resolve, 50));
              }
              throw Error('角色卡没有显示预期状态');
            }
            const roleCard = () => [...document.querySelectorAll('.role')].find((card) => card.querySelector('.role-name')?.textContent === '质量审查员');
            const button = (label) => [...roleCard().querySelectorAll('button')].find((item) => !item.disabled && item.textContent === label);
            const feedback = () => roleCard().querySelector('.role-feedback')?.textContent;
            (await waitFor(() => button('开启角色'))).click();
            const enablePending = feedback();
            const silentResume = await waitFor(() => button('暂停投递')?.title);
            (await waitFor(() => button('暂停投递'))).click();
            const pausePending = feedback();
            const paused = await waitFor(() => button('开启角色')?.title);
            const clickMenuItem = async (label) => {
              const target = await waitFor(() => {
                const menu = roleCard()?.querySelector('.role-menu');
                if (menu && menu.hidden) roleCard()?.querySelector('.role-more-btn')?.click();
                return button(label);
              });
              target.click();
            };
            await clickMenuItem('解绑会话');
            const unbindConfirmation = document.getElementById('modal').innerText;
            document.getElementById('cancel').click();
            const cancelKeptBinding = Boolean(roleCard()?.querySelector('.role-more-btn') && [...roleCard().querySelectorAll('.role-menu button')].some((item) => item.textContent === '解绑会话'));
            await clickMenuItem('解绑会话');
            document.getElementById('modal-form').requestSubmit();
            await waitFor(() => !document.getElementById('modal').open && roleCard().textContent.includes('等待会话绑定'));
            const canEnableAfterUnbind = Boolean(button('开启角色'));
            return { enablePending, silentResume, pausePending, paused, unbindConfirmation, cancelKeptBinding, canEnableAfterUnbind };
          })()
        `);
        const newBinding = await runtime.workflow.request({ roleId: customRole.id, sessionId: "desktop-reviewer-new", cwd: fixture });
        await mainWindow.webContents.executeJavaScript(`
          (async () => {
            for (let attempt = 0; attempt < 80; attempt++) {
              const confirm = [...document.querySelectorAll('#requests .binding')].find(row => row.textContent.includes('desktop-reviewer-new'))?.querySelector('button');
              if (confirm) { confirm.click(); return; }
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw Error('新会话的绑定申请未显示');
          })()
        `);
        for (let attempt = 0; attempt < 40; attempt++) {
          const snapshot = await runtime.workflow.snapshot();
          const member = snapshot.roles.find(role => role.id === customRole.id);
          if (snapshot.requests.find(request => request.id === newBinding.id)?.confirmed) {
            page.reboundMember = member.sessionId === "desktop-reviewer-new" && !member.enabled;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await captureSmokePage(mainWindow, path.join(target, "desktop.png"), screenshotErrors);
        page.antigravity = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            document.getElementById('add-role').click();
            const picker = document.getElementById('field-provider');
            const defaultProvider = picker.value;
            picker.value = 'antigravity';
            const selected = picker.selectedOptions[0]?.textContent;
            if (!selected) throw Error('缺少 Antigravity 成员选项');
            document.getElementById('field-name').value = '桌面开发验证';
            document.getElementById('modal-form').requestSubmit();
            for (let attempt = 0; attempt < 80; attempt++) {
              const card = [...document.querySelectorAll('.role')].find(item =>
                item.querySelector('.role-name')?.textContent === '桌面开发验证');
              if (card) return { defaultProvider, selected, roleId: card.dataset.roleId,
                label: card.querySelector('.role-harness-icon').getAttribute('aria-label'),
                hint: card.querySelector('.role-feedback')?.textContent,
                waiting: card.querySelector('.role-primary-btn').disabled };
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw Error('未显示 Antigravity 成员卡 ' + document.getElementById('form-error').textContent);
          })()
        `);
        const conversation = require("node:crypto").randomUUID();
        await runtime.workflow.request({ roleId: page.antigravity.roleId, sessionId: conversation, cwd: fixture }, "antigravity");
        page.antigravity.binding = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            let label;
            for (let attempt = 0; attempt < 100; attempt++) {
              const row = [...document.querySelectorAll('#requests .binding')].find(item =>
                item.textContent.includes(${JSON.stringify(conversation)}));
              if (row && !label) {
                label = row.textContent;
                row.querySelector('button').click();
              }
              const button = document.querySelector('.role[data-role-id="${page.antigravity.roleId}"] .role-primary-btn');
              if (label && button && !button.disabled) return { label, action: button.textContent };
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw Error('Antigravity 成员未完成工作台绑定');
          })()
        `);
        page.errors = await mainWindow.webContents.executeJavaScript("window.lingflowErrors");
        page.deleteConfirmation = await mainWindow.webContents.executeJavaScript(`
          document.getElementById('delete-project').click();
          const confirmation = document.getElementById('modal').innerText;
          document.getElementById('cancel').click();
          if (document.getElementById('workspace').hidden) throw Error('Cancel hid the project');
          document.getElementById('delete-project').click();
          document.getElementById('modal-form').requestSubmit();
          confirmation;
        `);
        await new Promise((resolve) => setTimeout(resolve, 800));
        page.deletedProject = await mainWindow.webContents.executeJavaScript(
          "!document.getElementById('empty').hidden && !document.querySelector('#projects button')",
        );
        page.projectDirectoryRetained = existsSync(fixture);
        if (lifecycle.tray) {
          page.petInitiallyAbsent = !lifecycle.pet.window;
          await lifecycle.pet.show();
          const contentsId = mainWindow.webContents.id;
          const released = once(mainWindow, "closed");
          mainWindow.close();
          await released;
          page.workbenchReleased = mainWindow.isDestroyed() && lifecycle.pet.window.isVisible() && !lifecycle.tray.isDestroyed();
          const health = await fetch("http://127.0.0.1:" + runtime.port + "/api/ui/hello");
          page.serviceWhileHidden = health.ok && (await health.json()).app === "lingflow";
          lifecycle.tray.emit("click");
          await ready;
          page.trayRestored = mainWindow.isVisible() && mainWindow.webContents.id !== contentsId;
          mainWindow.minimize();
          page.trayMinimized = mainWindow.isMinimized();
          lifecycle.menu.getMenuItemById("open").click();
          page.trayMenuRestored = mainWindow.isVisible() && !mainWindow.isMinimized();
          mainWindow.close();
          page.trayServicePort = runtime.port;
        }
        if (process.env.LINGFLOW_DSH_TOOLS) {
          const toolsDir = path.join(target, "dsh-contract");
          mkdirSync(toolsDir, { recursive: true });
          const { verifyDshContract } = await import(
            pathToFileURL(path.join(__dirname, "../scripts/dsh-contract.mjs"))
          );
          // Contract caller uses configured port; smoke server uses an isolated port.
          const configPath = path.join(dataDir, "config.json");
          const config = JSON.parse(
            require("node:fs").readFileSync(configPath),
          );
          config.port = runtime.port;
          writeFileSync(configPath, JSON.stringify(config));
          page.dshContract = await verifyDshContract({
            toolsModule: process.env.LINGFLOW_DSH_TOOLS,
            dataDir,
            workflow: runtime.workflow,
            projectRoot: toolsDir,
          });
        }
        writeFileSync(
          path.join(target, "desktop.json"),
          JSON.stringify(page, null, 2),
        );
        if (lifecycle.menu) lifecycle.menu.getMenuItemById("quit").click();
        else app.quit();
      }
    })
    .catch((error) => {
      if (process.env.LINGFLOW_SMOKE_DIR) console.error(error);
      else dialog.showErrorBox("LingFlow 启动失败", error.message);
      app.exit(1);
    });
}
