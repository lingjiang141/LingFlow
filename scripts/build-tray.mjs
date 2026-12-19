import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const trayBinary = path.join(root, "dist", "LingFlowTray.exe");
export function buildTray() {
  if (process.platform !== "win32" || process.arch !== "x64") throw Error("Build the tray on Windows x64");
  const source = path.join(root, "desktop/native/tray.c");
  mkdirSync(path.dirname(trayBinary), { recursive: true });
  const cwd = mkdtempSync(path.join(root, "dist", "tray-build-"));
  const output = path.join(cwd, "LingFlowTray.exe");
  const cc = process.env.LINGFLOW_TRAY_CC;
  const compilers = cc ? [cc] : ["cl.exe", "zig.exe", "gcc.exe"];
  for (const compiler of compilers) {
    const msvc = /^cl(\.exe)?$/i.test(path.basename(compiler));
    const zig = /^zig(\.exe)?$/i.test(path.basename(compiler));
    const args = msvc ? ["/nologo", "/O1", "/MT", "/utf-8", "/W4", source, "/Fe:" + output, "/link",
      "/SUBSYSTEM:WINDOWS", "user32.lib", "shell32.lib"] :
      [...(zig ? ["cc", "-target", "x86_64-windows-gnu"] : []), "-std=c11", "-Os", "-s",
        "-finput-charset=UTF-8", zig ? "-Wl,--subsystem,windows" : "-mwindows", source, "-o", output, "-lshell32", "-luser32"];
    const result = spawnSync(compiler, args, { cwd, stdio: "inherit", windowsHide: true });
    if (result.error?.code === "ENOENT" && !cc) continue;
    if (result.status !== 0) throw result.error ?? Error("Tray compilation failed: " + compiler);
    const bytes = readFileSync(output);
    if (bytes.toString("ascii",0,2) !== "MZ" || bytes.readUInt16LE(bytes.readUInt32LE(60)+4) !== 0x8664)
      throw Error("Expected an x64 Windows tray executable");
    renameSync(output, trayBinary);
    console.log("Built Windows tray", trayBinary, bytes.length);
    return trayBinary;
  }
  throw Error("Use an x64 Visual Studio developer prompt, Zig, or MinGW. LINGFLOW_TRAY_CC can select the compiler.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildTray();
