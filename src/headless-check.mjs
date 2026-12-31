import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileSha256, scopePaths, sharedInputBytes } from "./files.mjs";
import { enhanced } from "./round-automation.mjs";

const digest = /^[a-f0-9]{64}$/;
const godot = /^godot(?:[34](?:\.\d+)*)?(?:_v\d+(?:\.\d+){1,3}-(?:stable|dev\d*|beta\d*|rc\d*)(?:_mono)?_win(?:32|64|arm64))?(?:_console)?\.exe$/i;
const scriptFile = /\.(?:[cm]?js|[cm]?ts|py|ps1|cmd|bat|sh)$/i;
const hint = "该项保留为未测。请使用 Godot --headless --audio-driver Dummy，或在执行配置中审查并固定包装脚本及参数，不能改跑有窗口命令。";
function reject(reason) {
  throw Object.assign(Error("无窗口无声验证受限。"+reason+"。"+hint),{verificationCode:"contract-invalid",code:"headless-required"});
}

export function requiresHeadless(text) {
  return String(text ?? "").split(/[。；！\n]/).some(line => {
    const plain=line.replace(/[*_]/g,"");
    if (/(?:不必|不需要|无需|不强制|取消|可选|可以不).{0,16}(?:无头|无窗口|headless)|headless (?:is )?(?:optional|not required)/i.test(plain)) return false;
    const context=/(?:测试|检查|验证|回归|无声|静音|不抢焦点|Godot|\b(?:tests?|checks?|validation|verification)\b)/i.test(plain);
    return /(?:必须|务必|须|只允许|仅允许|仅限|只能|一律|全程|强制|要求|始终|统一).{0,60}(?:无窗口|无头|headless|不出现在工作桌面|后台.{0,12}(?:静音|无声))|(?:所有|全部).{0,12}(?:测试|验证).{0,18}(?:无头|无窗口|headless)|(?:测试|验证|Godot).{0,18}(?:使用|采用|只能用)\s*.?--headless|\b(?:must|shall|always|required to|only)\b.{0,45}\bheadless\b|\bheadless[- ](?:only|required)\b/i.test(plain) ||
      context && /(?:禁止|不得|不准|不要|严禁|不许|不能|不应).{0,25}(?:打开|弹出|显示|出现|启动).{0,6}窗口|\b(?:no visible|never (?:show|open)(?: visible)?) (?:windows?|GUI)\b/i.test(plain);
  });
}

// Only local execution configuration can supply an attestation. Text in a
// requirement or AGENTS.md can tighten this policy, never whitelist a launcher.
export function freezeHeadless(project, requirement, execution) {
  if (!enhanced(requirement)) return;
  const settings=execution?.projects?.[project.id];
  let source=settings?.headlessOnly===true ? "execution" :
    requiresHeadless(requirement.text) ? "requirement" : undefined;
  if (!source) {
    const file=path.join(project.root,"AGENTS.md");
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size>2*1024*1024 || path.relative(file,realpathSync(file)))
      reject("无法安全读取项目根 AGENTS.md");
    if (!requiresHeadless(readFileSync(file,"utf8"))) return;
    source="AGENTS.md";
  }
  requirement.headlessPolicy={source,unverifiedHint:hint};
}

// The obligation is frozen at approval. Newly written scripts can be reviewed
// later in local settings. Copy the attestation when queuing each new job.
export function headlessPolicy(task,commands=[],preference) {
  const frozen=enhanced(task) && task.headlessPolicy;
  if (!frozen && preference?.mode!=="headless") return;
  if (!Array.isArray(commands) || commands.length>128) reject("headlessCommands 须为最多 128 个审查记录的数组");
  const reviewed=commands.map(entry=>{
    if (!Array.isArray(entry?.argv) || !entry.argv.length || entry.argv.length>32 ||
        entry.argv.some(v=>typeof v!=="string" || v.length>2048 || v.includes("\0")) ||
        !entry.files || typeof entry.files!=="object" || Array.isArray(entry.files) ||
        !Object.keys(entry.files).length || Object.keys(entry.files).length>128 ||
        !Object.entries(entry.files).every(([file,hash])=>typeof hash==="string" && digest.test(hash) &&
          scopePaths([file])[0]===file)) reject("headlessCommands 须逐条指定完整 argv 和项目相对路径到原始 SHA-256 的 files 映射");
    return {argv:[...entry.argv],files:{...entry.files}};
  });
  return {...(frozen || {source:"workbench",version:preference.version}),reviewed};
}

function missingReview(root,argv,files) {
  const hashes=Object.create(null);
  for (const file of files) {
    try {
      const normalized=scopePaths([file])[0];
      hashes[normalized]=fileSha256(root,normalized);
    } catch { hashes[file]="缺少可核对的项目内普通文件"; }
  }
  reject("请先由负责人审查脚本及所有子进程，核实无窗口无声后再更新本地项目配置并重新加载。当前内容示例 "+
    JSON.stringify({headlessCommands:[{argv,files:hashes}]}));
}

export function assertHeadlessCommand(root, argv, policy) {
  if (!policy) return;
  const [program,...args]=argv;
  const name=path.win32.basename(program);
  const forbidden=/^(?:--(?:windowed|fullscreen|full-screen|maximized|always-on-top|project-manager|headed|show-window)|-[wfm])(?:$|=)/i;
  if (args.some(a=>forbidden.test(a) || /^--headless[=:]/i.test(a))) reject("发现显式窗口或冲突参数");
  for (const [index,arg] of args.entries()) {
    if (/^--audio-driver(?:=|$)/i.test(arg) && (arg!=="--audio-driver" || args[index+1]!=="Dummy") ||
        /^--display-driver(?:=|$)/i.test(arg) && (arg!=="--display-driver" || args[index+1]!=="headless"))
      reject("显示驱动或音频驱动与后台限制冲突");
  }
  if (godot.test(name) && path.isAbsolute(program)) {
    const stop=args.findIndex(a=>a==="--" || a==="++");
    const engine=stop<0 ? args : args.slice(0,stop);
    const flag=value=>engine.some((v,i)=>v===value && !/^(?:--(?:path|scene|script|main-pack|log-file|display-driver|rendering-driver|resolution|position|screen|audio-driver|editor-pid|remote-debug|max-fps)|-s)$/.test(engine[i-1]));
    if (!flag("--headless") || !flag("--audio-driver")) reject("Godot 必须在用户参数分隔符前明确指定两个开关");
    return;
  }
  const command=policy.reviewed?.find(rule=>isDeepStrictEqual(rule.argv,argv));
  if (args.some(v=>/^(?:-e|-c|-enc|-command|-encodedcommand|--eval|--import|--require)(?:=|$)/i.test(v)))
    reject("包装命令未按完整 argv 通过审查或含内联执行");
  const scripts=args.filter(a=>scriptFile.test(a)).map(a=>a.replaceAll("\\","/").replace(/^\.\//,""));
  if (name.toLowerCase()==="npm") scripts.push("package.json");
  if (!scripts.length) reject("包装命令须有可审查的项目内入口脚本，argv="+JSON.stringify(argv));
  const files=new Set([...scripts,...Object.keys(command?.files ?? {})]);
  if (!command || scripts.some(file=>!Object.hasOwn(command.files,file))) missingReview(root,argv,files);
  for (const [file,sha256] of Object.entries(command.files)) {
    try { sharedInputBytes(root,{file,sha256}); }
    catch { missingReview(root,argv,files); }
  }
}

export function assertHeadlessCheck(root,check,policy) {
  if (!policy) return;
  for (const step of [...(check.preSteps ?? []),check]) assertHeadlessCommand(root,step.argv,policy);
}

export function bindHeadlessCheck(task,job,execution,project) {
  // Recheck at launch as well as enqueue. A later preference cannot relax
  // the frozen job, including a pre-existing no-window obligation.
  const policy=job.headlessPolicy??headlessPolicy(task,execution?.projects?.[task.projectId]?.headlessCommands,project?.screenPreference);
  if (!policy) return;
  job.headlessPolicy=policy;
  assertHeadlessCheck(job.root,job.check,job.headlessPolicy);
}

export function headlessProofCurrent(task,job) {
  if (!enhanced(task) || !task.headlessPolicy) return true;
  if (!job.headlessPolicy) return false;
  try { assertHeadlessCheck(job.root,job.check,job.headlessPolicy); return true; }
  catch { return false; }
}
