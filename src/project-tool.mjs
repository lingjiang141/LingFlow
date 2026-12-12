import { execFile, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";

export async function pickProjectDirectory({ signal } = {}) {
  if (process.platform !== "win32") throw Error("请在项目目录栏输入绝对路径");
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$picker = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$picker.Description = 'LingFlow'",
    "$picker.ShowNewFolderButton = $false",
    "try { if ($picker.ShowDialog() -eq 'OK') { [Console]::Write($picker.SelectedPath) } } finally { $picker.Dispose() }",
  ].join("\n");
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-STA", "-Command", script], { windowsHide: true, signal });
  return stdout || null;
}

/**
 * Open the project's root directory in the OS file manager or a CMD/terminal window.
 */
export function defaultOpenProjectTool(root, tool) {
  let stat;
  try {
    stat = statSync(root);
  } catch {
    throw Error("项目目录不存在");
  }
  if (!stat.isDirectory()) throw Error("项目路径不是有效目录");
  const launch = (cmd, args) => {
    const child = spawn(cmd, args, { cwd: root, detached: true, windowsHide: false, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  };
  if (tool === "folder") {
    if (process.platform === "win32") launch("explorer.exe", [root]);
    else if (process.platform === "darwin") launch("open", [root]);
    else launch("xdg-open", [root]);
    return { ok: true };
  }
  if (tool === "cmd") {
    if (process.platform === "win32") launch("cmd.exe", ["/c", "start", "", "/D", root, "cmd.exe"]);
    else if (process.platform === "darwin") launch("open", ["-a", "Terminal", root]);
    else launch("x-terminal-emulator", ["--working-directory=" + root]);
    return { ok: true };
  }
  throw Error("未知项目工具");
}
