import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { enhanced } from "./round-automation.mjs";

// Permissions belong to this workflow, never to the ticket or a saved receipt.
const policies = new WeakMap();
export function bindArtifactPolicy(state, execution) {
  if (execution?.projects) policies.set(state, execution.projects);
}

function requireArtifact(condition, message) {
  if (!condition) throw Object.assign(Error("外部交付产物：" + message), { verificationCode:"evidence-missing" });
}

function localPath(file) {
  requireArtifact(typeof file === "string" && path.isAbsolute(file) && !file.includes("\0") &&
    !file.split(/[\\/]/).some(part=>part==="." || part===".."), "仅允许本机绝对文件路径");
  if (process.platform === "win32") requireArtifact(/^[a-z]:[\\/]/i.test(file) &&
    !/[:*?"<>|]/.test(file.slice(2)) && !file.slice(3).split(/[\\/]/).some(part=>/[. ]$/.test(part) ||
      /^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part)), "不支持设备、网络、别名或数据流路径");
  return path.resolve(file);
}

function contains(dir, file) {
  const rel = path.relative(dir,file);
  return !path.isAbsolute(rel) && rel!==".." && !rel.startsWith(".."+path.sep);
}

function directory(dir) {
  const root = path.parse(dir).root;
  let current = root;
  for (const part of dir.slice(root.length).split(path.sep)) {
    current = path.join(current, part);
    const info = lstatSync(current, { throwIfNoEntry:false });
    requireArtifact(info?.isDirectory() && !info.isSymbolicLink(), "目录须已存在且无符号链接或联接点：" + current);
  }
  requireArtifact(!path.relative(dir,realpathSync.native(dir)), "目录解析到其他位置：" + dir);
}

function pathsFor(state, task, check) {
  const projects = policies.get(state);
  const roots = projects && Object.hasOwn(projects,task.projectId) && projects[task.projectId]?.artifactRoots;
  requireArtifact(enhanced(task) && check.stage==="full" && Array.isArray(check.externalArtifacts) &&
    check.externalArtifacts.length>0 && check.externalArtifacts.length<=10, "仅支持新版测试模式 full 的 1 到 10 个文件");
  requireArtifact(Array.isArray(roots) && roots.length, "须在 execution.projects.<项目ID>.artifactRoots 配置本项目允许的目录");
  const project = realpathSync.native(state.projects.find(p=>p.id===task.projectId).root);
  const allowed = roots.map(localPath);
  const files = check.externalArtifacts.map(localPath);
  requireArtifact(new Set(files.map(file=>file.toLowerCase())).size===files.length, "文件路径重复");
  for (const file of files) {
    requireArtifact(!contains(project,file) && allowed.some(dir=>dir!==path.parse(dir).root && dir!==file &&
      !contains(project,dir) && !contains(dir,project) && contains(dir,file)), "须位于项目外已授权的专用目录");
    directory(path.dirname(file));
  }
  return files;
}

function stamp(stat) {
  requireArtifact(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n, "只接受普通文件，不能使用符号链接或硬链接");
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":");
}

function identity(file) {
  const info = lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if (!info) return null;
  const id = stamp(info);
  requireArtifact(!path.relative(file,realpathSync.native(file)), "文件解析到其他位置");
  return id;
}

export function assertArtifactPaths(state,task,checks) {
  const seen = new Set();
  for (const check of checks) if (check.externalArtifacts!==undefined) {
    for (const file of pathsFor(state,task,check)) {
      requireArtifact(!seen.has(file.toLowerCase()), "请为不同检查分别指定独立的交付文件");
      seen.add(file.toLowerCase());
      identity(file);
    }
  }
}

export function assertArtifactsPreserved(frozen,updated) {
  for (const prior of frozen) if (prior.externalArtifacts) {
    const replacement = updated.find(check=>check.id===prior.id && check.stage==="full");
    requireArtifact(prior.externalArtifacts.every(file=>replacement?.externalArtifacts?.includes(file)) &&
      prior.covers.every(id=>replacement.covers.includes(id)), "修订须保留原 full 交付文件和 AC 覆盖：" + prior.id);
  }
}

export function prepareExternalArtifacts(state,task,job) {
  if (job.check.externalArtifacts!==undefined)
    job.artifactBaseline = pathsFor(state,task,job.check).map(file=>({file,prior:identity(file)}));
}

function observe(file, prior) {
  directory(path.dirname(file));
  const before = identity(file);
  requireArtifact(before && before!==prior, "缺少新产物或仍是启动前的文件：" + file);
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytes = 0;
    const start = fstatSync(fd,{bigint:true});
    requireArtifact(before===stamp(start) && start.size>0n, "文件已变化或为空：" + file);
    while (bytes < Number(start.size)) {
      const count = readSync(fd,buf,0,Math.min(Number(start.size)-bytes,buf.length),null);
      requireArtifact(count>0, "读取期间产物被截断");
      hash.update(buf.subarray(0,count));
      bytes+=count;
    }
    directory(path.dirname(file));
    requireArtifact(stamp(fstatSync(fd,{bigint:true}))===before && identity(file)===before, "读取期间产物发生变化");
    return {file,bytes,sha256:hash.digest("hex")};
  } finally { closeSync(fd); }
}

// The worker seals the bytes at exit. On reconciliation, do not recreate a
// missing seal from a later file, even if the original job returned success.
export function sealExternalArtifacts(job) {
  return job.artifactBaseline.map(({file,prior})=>observe(file,prior));
}

export function artifactsMatch(state,task,job,receipt=job.receipt,proof) {
  if (job.check.externalArtifacts===undefined) return true;
  try {
    const files=pathsFor(state,task,job.check);
    return isDeepStrictEqual(files,job.artifactBaseline?.map(item=>item.file)) &&
      (!proof || isDeepStrictEqual(receipt?.externalArtifacts,proof.externalArtifacts)) &&
      isDeepStrictEqual(receipt?.externalArtifacts,sealExternalArtifacts(job));
  } catch { return false; }
}
