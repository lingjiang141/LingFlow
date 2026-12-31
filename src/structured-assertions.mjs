import path from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { scopePaths } from "./files.mjs";

function relative(value, resourceRoot = "") {
  if (typeof value !== "string" || !value || /[\0\r\n]/.test(value)) return;
  const path = value.replaceAll("\\", "/").replace(/^res:\/\//, resourceRoot).replace(/^\.\//, "");
  try { return scopePaths([path])[0]; } catch { return undefined; }
}

// Never let a frozen Godot replay point back at an absolute live checkout.
export function snapshotGodotCommand(root,argv) {
  if (!root || !/^godot(?:\d.*|[_-].*|\.exe)?$/i.test(path.basename(argv[0]))) return argv;
  const result=[...argv];
  const stop=argv.findIndex(v=>v==="--" || v==="++");
  const options=stop<0 ? argv : argv.slice(0,stop);
  const at=options.indexOf("--path"), script=options.findIndex(v=>v==="--script" || v==="-s");
  const inside=(base,value)=>{
    const part=path.relative(base,path.resolve(base,value));
    if (path.isAbsolute(part) || part===".." || part.startsWith(".."+path.sep))
      throw Error("Godot 项目与测试脚本须在冻结项目范围内");
    return part.replaceAll("\\","/") || ".";
  };
  if (at>0 && options[at+1]) result[at+1]=inside(root,options[at+1]);
  if (script>0 && path.isAbsolute(options[script+1]??""))
    result[script+1]="res://"+inside(at>0?path.resolve(root,result[at+1]):root,options[script+1]);
  return result;
}

function sources(check, argv) {
  const pathArg = argv.indexOf("--path");
  const projects=(check.inputs??[]).filter(file=>/(?:^|\/)project\.godot$/.test(file));
  const root = pathArg >= 0 ? argv[pathArg + 1] :
    projects.length===1 ? path.posix.dirname(projects[0]) : ".";
  const prefix = !root || root === "." ? "" : root.replace(/\/$/, "") + "/";
  const allowed = new Set((check.inputs ?? []).map(value => relative(value, prefix)).filter(Boolean));
  const scriptArg = argv.findIndex(arg => arg === "--script" || arg === "-s");
  const script = scriptArg >= 0 ? argv[scriptArg + 1] : argv.slice(1).find(arg => !arg.startsWith("-"));
  if (/\.(?:gd|py|[cm]?js)$/i.test(script)) allowed.add(relative(script, prefix));
  return value => {
    const source = relative(value, prefix);
    return source && allowed.has(source) ? source : undefined;
  };
}

function structuredLine(line, resolve) {
  const match = /^LINGFLOW_ASSERTION\s+(\{.*\})$/.exec(line);
  if (!match) return;
  try {
    const item = JSON.parse(match[1]);
    const source = resolve(item.source);
    if (!source || !Number.isSafeInteger(item.line) || item.line <= 0 || item.status !== "failed" ||
        typeof item.caseId !== "string" || !item.caseId.trim() || !Object.hasOwn(item, "expected") ||
        !Object.hasOwn(item, "actual") || isDeepStrictEqual(item.expected, item.actual)) return;
    const signature = JSON.stringify(["structured-v1", item.caseId, source, item.line, item.expected, item.actual], (_, value) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw Error("non-finite number");
      return value;
    });
    return {signature, caseId:item.caseId};
  } catch { return; }
}

function godotLine(line, location, resolve) {
  const site = /^at:\s+.*\((res:\/\/[^()\r\n]+\.gd):([1-9]\d*)\)$/.exec(location);
  const source = site && resolve(site[1]);
  if (source && Number.isSafeInteger(Number(site[2]))) return {
    signature:JSON.stringify(["godot", line, source, Number(site[2])]),
    caseId:line.replace(/^(?:SCRIPT ERROR|ERROR):\s*Assertion failed\s*:?\s*/i,""),
  };
}

// Only program-stamped red checks may use this evidence. A malformed attempt
// cannot fall back to bare assertion keywords elsewhere in the same output.
export function structuredAssertions(check, plain, exactMarker) {
  if (check?.assertionAdapter !== "structured-v1" || check.stage !== "red") return;
  const argv = check.argv ?? [];
  const godot = /(?:^|[\\/])godot(?:\d.*|[_-].*|\.exe)?$/i.test(argv[0]) || argv.some(x => /\.gd$/i.test(x)) ||
    check.inputs?.some(x => /\.gd$/i.test(x)) && /^(?:SCRIPT ERROR|ERROR):/im.test(plain);
  const structured = /^[ \t]*LINGFLOW_ASSERTION\b/m.test(plain);
  const python = /(?:^|[\\/])(?:py|python[\d.]*)(?:\.exe)?$/i.test(argv[0]) &&
    !argv.includes("-m") && argv.some(arg => /\.py$/i.test(arg));
  if (!godot && !structured && !python) return;
  const resolve = sources(check, argv);
  const lines = plain.split(/\r?\n/).map(line => line.trim());
  if (lines.some(line =>
    /^(?:ModuleNotFound|Import|FileNotFound|Permission|Indentation|Syntax)Error:/i.test(line) ||
    /^(?:SCRIPT ERROR:\s*)?(?:Parse|Compile) Error:|^SCRIPT ERROR:(?!\s*Assertion failed\b)/i.test(line) ||
    /^(?:ERROR:\s*)?(?:Failed to (?:load|open) (?:script|resource)|Can't open project|Cannot open project|Cannot load resource)/i.test(line)
  )) return { assertionEnvironmentBroken:true };
  // Preserve real Python assertion tracebacks while refusing a bare stderr label.
  if (python && !godot && !structured && lines.includes("Traceback (most recent call last):") &&
      lines.some(line => /^File ".+", line [1-9]\d*/.test(line)) &&
      lines.some(line => /^AssertionError(?:$|:)/.test(line))) return;
  const signatures = [];
  let matched = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let witness;
    if (/^LINGFLOW_ASSERTION\b/.test(line)) witness = structuredLine(line, resolve);
    else if (godot && /^(?:SCRIPT ERROR|ERROR):\s*Assertion failed\b/i.test(line))
      witness = godotLine(line, lines[i + 1], resolve);
    else continue;
    if (!witness) return {};
    signatures.push(witness.signature);
    if ((!exactMarker || witness.caseId === exactMarker) && check.expectedOutput && line.includes(check.expectedOutput) &&
        (!check.failureOutput || line.includes(check.failureOutput))) matched = true;
  }
  if (!signatures.length) return {};
  return { assertionMarkerSeen:matched, structuredFailureCount:signatures.length,
    assertionSignature:createHash("sha256").update(JSON.stringify(signatures.sort())).digest("hex") };
}
