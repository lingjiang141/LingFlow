import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { coversPath, fingerprint, implementationFingerprint, overlaps, scopePaths, sharedInputBytes } from "./files.mjs";
import { implementationSnapshotAtCommit, readGit, replayPatch } from "./quality.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const status = root => readGit(root, ["status", "--porcelain=v1", "-z"]);
const contained = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

function copyDependencies(source, target, root, snapshot, checkBudget) {
  if (!existsSync(source)) return;
  const links = [];
  cpSync(source, target, { recursive: true, filter(from, to) {
    checkBudget();
    if (!lstatSync(from).isSymbolicLink()) return true;
    const resolved = realpathSync(from);
    if (!contained(root, resolved)) throw Error("隔离取红无法使用指向项目外的依赖链接：" + path.relative(root, from));
    const destination = path.join(snapshot, path.relative(root, resolved));
    links.push({ to, destination, directory: statSync(resolved).isDirectory() });
    return false;
  } });
  for (const { to, destination, directory } of links) {
    checkBudget();
    symlinkSync(process.platform === "win32" && directory ? destination : path.relative(path.dirname(to), destination),
      to, directory ? (process.platform === "win32" ? "junction" : "dir") : "file");
  }
}

function workspaceBuilds(root, snapshot, directories, check, testWrites) {
  const packages = new Map();
  for (const directory of directories.filter(Boolean)) {
    // Tests in this package already run against its source. Only bootstrap linked dependencies.
    if (testWrites.some(file => coversPath([directory.split(path.sep).join("/")], file))) continue;
    const manifest = JSON.parse(readFileSync(path.join(snapshot, directory, "package.json"), "utf8"));
    const { main, name, scripts } = manifest;
    if (typeof main !== "string" || typeof name !== "string" || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || !scripts?.build) continue;
    const mainPath = path.resolve(snapshot, directory, main);
    if (!contained(path.join(snapshot, directory), mainPath) || existsSync(mainPath) ||
        !existsSync(path.resolve(root, directory, main))) continue;
    const output = path.relative(snapshot, path.dirname(mainPath)).split(path.sep).join("/");
    if (path.dirname(mainPath) === path.join(snapshot, directory) ||
        check.preSteps?.some(step => coversPath(step.outputs, output))) continue;
    const packageRoot = realpathSync(path.join(root, directory));
    const linked = directories.some(owner => {
      const link = path.join(root, owner, "node_modules", name);
      return lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && realpathSync(link) === packageRoot;
    });
    if (!linked) continue;
    packages.set(name, { manifest, output });
  }
  const builds = [], visited = new Set(), visiting = new Set();
  function visit(name) {
    const item = packages.get(name);
    if (!item || visited.has(name)) return;
    if (visiting.has(name)) throw Error("隔离取红的工作区构建依赖成环：" + name);
    visiting.add(name);
    const { manifest, output } = item;
    for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) visit(dep);
    builds.push({ argv: ["npm", "run", "build", "--workspace", name], outputs: [output], timeoutMs: check.timeoutMs });
    visiting.delete(name);
    visited.add(name);
  }
  for (const name of packages.keys()) visit(name);
  return builds;
}

function materializeTree(root, snapshot, entries, checkBudget) {
  const batchLimit = 8 * 1024 * 1024;
  let files = [], size = 0;
  function writeBatch() {
    if (!files.length) return;
    checkBudget();
    const input = Buffer.from(files.map(file => file.blob).join("\n") + "\n", "ascii");
    const data = readGit(root, ["cat-file", "--batch"], "buffer", input);
    let offset = 0;
    for (const file of files) {
      checkBudget();
      const end = data.indexOf(10, offset);
      if (end < 0 || data.toString("ascii", offset, end) !== `${file.blob} blob ${file.size}` ||
          data[end + 1 + file.size] !== 10) throw Error("无法读取隔离快照字节：" + file.path);
      const target = path.join(snapshot, file.path);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data.subarray(end + 1, end + 1 + file.size), { flag: "wx", mode: file.mode });
      offset = end + 2 + file.size;
    }
    files = [];
    size = 0;
  }
  for (const entry of entries) {
    const cost = entry.size + 128;
    if (size + cost > batchLimit || files.length >= 256) writeBatch();
    files.push(entry);
    size += cost;
  }
  writeBatch();
}

// Both directions are checked in disposable directories, outside the project's
// Git discovery. Keep Git blobs byte-exact even on a CRLF checkout.
function replayInSnapshot(root, snapshot, replay, writes, testWrites, tracked, checkBudget) {
  const scratch = path.dirname(snapshot);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: scratch };
  for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  const apply = (cwd, patch, reverse = false) => {
    checkBudget();
    try {
      execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "apply", "--whitespace=nowarn",
        ...(reverse ? ["--reverse"] : []), "-"], { cwd, env, input: patch, stdio: ["pipe","pipe","pipe"], timeout: 15000, windowsHide: true });
    } catch (cause) {
      throw Object.assign(Error("两票补丁无法在隔离副本中独立应用。请核对实际代码重叠及原票范围", { cause }),
        { code: "red-patch-conflict" });
    }
  };
  const paths = scopePaths(replay.paths);
  if (paths.some(file => !coversPath(writes, file) || overlaps([file], testWrites)))
    throw Error("已调票，原交付补丁与当前实施范围不匹配");
  const bytes = (cwd, file) => {
    const target = path.join(cwd, file);
    if (!existsSync(target)) return null;
    if (!lstatSync(target).isFile() || realpathSync(target) !== target) throw Error("隔离补丁仅支持普通文件：" + file);
    return readFileSync(target);
  };
  const hashAt = (cwd, file) => { const data = bytes(cwd, file); return data === null ? null : sha256(data); };
  const patch = replayPatch(root, replay.parent, replay.deliveryCommit, paths);
  if (sha256(patch) !== replay.patchSha256) throw Error("原交付补丁摘要已变化");
  if (!paths.length) return {};
  const current = paths.map(file => hashAt(snapshot, file));
  apply(snapshot, patch, true);
  const projected = Object.fromEntries(paths.map(file => [file, hashAt(snapshot, file)]));
  const shared = readGit(root, ["--literal-pathspecs", "diff", "--no-renames", "--name-only", "-z",
    replay.deliveryCommit, replay.targetHead, "--", ...paths]).split("\0").filter(Boolean);
  if (shared.some(file => !replay.peers.some(p => p.file === file && p.reportId && p.commit && /^[a-f0-9]{64}$/.test(p.sha256))))
    throw Error("共享实现缺少对应的别票交付版本");
  if (shared.length) {
    const peerDir = path.join(scratch, "peer-proof");
    mkdirSync(peerDir);
    for (const file of shared) {
      const target = path.join(peerDir, file);
      const entry = readGit(root, ["--literal-pathspecs", "ls-tree", "-z", replay.parent, "--", file]);
      if (!/^100(?:644|755) blob /.test(entry)) throw Error("共享路径缺少可独立合成的原始普通文件：" + file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, readGit(root, ["cat-file", "blob", replay.parent + ":" + file], "buffer"), { flag: "wx" });
    }
    apply(peerDir, replayPatch(root, replay.deliveryCommit, replay.targetHead, shared));
    if (shared.some(file => hashAt(peerDir, file) !== projected[file])) throw Error("隔离反演未能逐字节保留别票改动");
  }
  apply(snapshot, patch);
  if (paths.some((file, i) => hashAt(snapshot, file) !== current[i])) throw Error("隔离补丁往返校验失败");
  apply(snapshot, patch, true);
  if (paths.some(file => hashAt(snapshot, file) !== projected[file])) throw Error("重复反演的实现不一致");
  // Include removed or introduced files when recording the observed implementation.
  for (const file of paths) if (!tracked.has(file)) tracked.set(file, null);
  return projected;
}

export function prepareRedSnapshot(job, deadline, preflight = () => {}) {
  const { root, redSnapshot, rawPaths } = job;
  const { head, writes, sources } = redSnapshot;
  const checkBudget = () => {
    if (Date.now() >= deadline) throw Object.assign(Error("隔离取红超时"), { timedOut: true });
  };
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw Error("隔离取红须绑定有效 Git 提交");
  if (job.check.argv.some(arg => arg.replaceAll("\\", "/").toLowerCase().includes(root.replaceAll("\\", "/").toLowerCase())))
    throw Error("隔离取红须使用相对项目路径");
  const replay = redSnapshot.replay;
  const task = { writes, verification: { testWrites: rawPaths } };
  const relevant = scopePaths([...job.files, ...rawPaths, ...(redSnapshot.sharedInputs ?? []).map(i => i.file)]);
  const scopedStatus = () => readGit(root, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--", ...relevant]);
  const replayCurrent = () => {
    if (readGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim() !== replay.branch) return false;
    const tip = readGit(root, ["rev-parse", "HEAD"]).trim();
    if (tip === replay.targetHead) return true;
    readGit(root, ["merge-base", "--is-ancestor", replay.targetHead, tip]);
    return !readGit(root, ["--literal-pathspecs", "diff", "--name-only", "-z", replay.targetHead, tip, "--", ...relevant]);
  };
  if (replay && (replay.basisHead !== head || ![replay.parent, replay.deliveryCommit, replay.targetHead].every(c => /^[a-f0-9]{40,64}$/.test(c)) ||
      implementationSnapshotAtCommit(root, task, replay.parent)?.sources !== sources || !replayCurrent()))
    throw Error("调票或提交已改变冻结输入，请重新核对原票取红范围和提交");
  const beforeStatus = replay ? scopedStatus() : status(root);
  const scratchRoot = realpathSync(tmpdir());
  const scratch = mkdtempSync(path.join(scratchRoot, "lingflow-red-"));
  const cleanup = () => {
    if (path.dirname(scratch) !== scratchRoot || !path.basename(scratch).startsWith("lingflow-red-"))
      throw Error("隔离取红目录越界");
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  };
  try {
    const snapshot = path.join(scratch, "project");
    mkdirSync(snapshot);
    const treeHead = replay?.targetHead ?? head;
    const rows = readGit(root, ["ls-tree", "-r", "-l", "-z", treeHead, "--"]).split("\0").filter(Boolean);
    const entries = rows.map(row => {
      const match = /^100(644|755) blob ([a-f0-9]+) +([0-9]+)\t([^\r\n]+)$/.exec(row);
      if (!match || scopePaths([match[4]])[0] !== match[4] || /(?:^|\/)[^/]*[. ](?:\/|$)/.test(match[4]))
        throw Error("隔离取红基线含不支持的 Git 路径、子模块或链接");
      return { path: match[4], blob: match[2], size: Number(match[3]), mode: Number.parseInt(match[1], 8) };
    });
    const tracked = new Map(entries.map(file => [file.path, file.blob]));
    materializeTree(root, snapshot, replay ? entries.filter(file => !coversPath(rawPaths, file.path)) : entries, checkBudget);
    const projected = replay ? replayInSnapshot(root, snapshot, replay, writes, rawPaths, tracked, checkBudget) : {};
    const shared = new Map();
    for (const input of redSnapshot.sharedInputs ?? []) {
      checkBudget();
      if (overlaps([input.file], writes)) throw Error("交付的只读输入与取红写集冲突：" + input.file);
      const bytes = sharedInputBytes(root, input);
      const target = path.join(snapshot, input.file);
      if (bytes === null) {
        if (existsSync(target)) unlinkSync(target);
      } else {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      shared.set(input.file, input.sha256);
    }
    const files = new Set([...tracked.keys(), ...shared.keys(), ...job.files]);
    const packages = ["", ...[...files].filter(file => file.endsWith("/package.json") &&
      (shared.has(file) ? shared.get(file) !== null : tracked.has(file))).map(file => path.dirname(file))];
    const builds = workspaceBuilds(root, snapshot, packages, job.check, rawPaths);
    const conflictingOutputs = builds.flatMap(step => step.outputs).filter(output => overlaps([output], job.files));
    if (conflictingOutputs.length)
      throw Error("这些自动构建目录与冻结读写或检查输入重叠，请核对后由主控移除误加的产物路径：" + conflictingOutputs.join("、"));
    preflight(builds);

    const restoredFiles = [];
    const observed = Object.create(null);
    for (const file of files) {
      if (coversPath(rawPaths, file) || !shared.has(file) && !coversPath(job.files, file)) continue;
      checkBudget();
      const from = path.join(root, file), to = path.join(snapshot, file);
      if (existsSync(to) && lstatSync(to).isDirectory()) continue;
      const bytes = existsSync(to) ? readFileSync(to) : null;
      const blob = bytes && createHash(head.length === 64 ? "sha256" : "sha1")
        .update("blob " + bytes.length + "\0").update(bytes).digest("hex");
      const before = existsSync(from) && lstatSync(from).isFile() ? sha256(readFileSync(from)) : null;
      const after = bytes ? sha256(bytes) : null;
      const expected = shared.has(file) ? shared.get(file) : Object.hasOwn(projected, file) ? projected[file] : undefined;
      if (expected !== undefined ? expected !== after : (tracked.get(file) ?? null) !== blob)
        throw Error("隔离取红输入与冻结字节不符：" + file);
      observed[file] = after;
      if (before !== after) restoredFiles.push({ path: file, before, after });
    }

    const actualSources = implementationFingerprint(realpathSync(snapshot), task, job.fingerprintEol).sources;
    if (!replay && actualSources !== sources)
      throw Error("隔离取红提交与冻结的实现写集指纹不符");
    for (const file of rawPaths) {
      checkBudget();
      const from = path.join(root, file), to = path.join(snapshot, file);
      if (!existsSync(from)) throw Error("隔离取红缺少冻结测试文件：" + file);
      mkdirSync(path.dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true, filter(input) {
        checkBudget();
        if (lstatSync(input).isSymbolicLink()) throw Error("隔离取红测试目录包含链接：" + file);
        return true;
      } });
    }
    for (const directory of packages) {
      checkBudget();
      copyDependencies(path.join(root, directory, "node_modules"), path.join(snapshot, directory, "node_modules"),
        root, snapshot, checkBudget);
    }
    const executionRoot = realpathSync(snapshot);
    const rawProof = () => fingerprint(executionRoot, rawPaths, [], undefined, { eol: "raw" });
    if (replay && rawProof() !== job.redTestProof) throw Error("隔离测试字节与本次冻结测试不符");
    const witness = replay?.witnesses[job.check.id];
    const witnessTestProof = witness && fingerprint(executionRoot, witness.testPaths, [], undefined, { eol: "raw" });
    const readObserved = () => Object.fromEntries(Object.keys(observed).map(file => {
      const target = path.join(executionRoot, file);
      if (!existsSync(target)) return [file, null];
      if (!lstatSync(target).isFile() || realpathSync(target) !== target) throw Error("隔离输入变成链接或非普通文件：" + file);
      return [file, sha256(readFileSync(target))];
    }));
    return { root: executionRoot, cleanup, observed, restoredFiles, actualSources,
      ...(replay && { witnessTestProof, replay: { targetHead: replay.targetHead, deliveryCommit: replay.deliveryCommit,
        parent: replay.parent, patchSha256: replay.patchSha256, sources: actualSources, files: projected } }),
      workspaceBuilds: builds,
      inputsIntact: () => (!replay || rawProof() === job.redTestProof &&
        implementationFingerprint(executionRoot, task, job.fingerprintEol).sources === actualSources) &&
        JSON.stringify(readObserved()) === JSON.stringify(observed),
      statusIntact: () => {
        for (const input of redSnapshot.sharedInputs ?? []) sharedInputBytes(root, input);
        return replay ? replayCurrent() && scopedStatus() === beforeStatus : status(root) === beforeStatus;
      } };
  } catch (error) {
    cleanup();
    throw error;
  }
}
