import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fingerprint, fingerprintEntries, scopePaths } from "./files.mjs";
import { resolveCheckCommand } from "./check-command.mjs";

const ignoredNames = new Set(["node_modules", "dist", ".git", ".hive", ".scratch", "test-results", "playwright-report"]);
const cacheFile = (dataDir, projectId) => path.join(dataDir, "build-cache",
  createHash("sha256").update(projectId).digest("hex") + ".sqlite");

// Optional owner configuration lives outside the project. Ticket authors
// cannot exempt paths in their check arguments. Only exact, ordinary files
// for this project, root and complete build recipe are eligible.
function approvedNonInputs(dataDir, projectId, root, steps, domain) {
  if (!["baseline","candidate"].includes(domain)) return [];
  const file = path.join(dataDir, "build-cache", "inputs.json");
  try {
    const info = lstatSync(file,{throwIfNoEntry:false});
    if (!info) return [];
    if (!info.isFile() || info.size > 262144) throw Error();
    const config = JSON.parse(readFileSync(file, "utf8"));
    if (config.version !== 1 || !Array.isArray(config.rules)) throw Error();
    const recipe = list => JSON.stringify(list.map(s=>[s.argv,s.outputs]));
    const matched = config.rules.filter(r=>r.projectId===projectId && r.root===root && recipe(r.preSteps)===recipe(steps));
    if (!matched.length) return [];
    if (matched.length!==1) throw Error();
    const paths = scopePaths(matched[0].nonBuildInputs);
    if (paths.length>128 || paths.some(p=>!(/^(?:\.data\/.+\.(?:db|sqlite|sqlite3|pdf|log|mp4|webm|png|jpe?g)|(?:.+\/)?e2e\/.+\.(?:spec|test)\.[cm]?[jt]sx?)$/i.test(p))))
      throw Error();
    return paths;
  } catch { throw Error("invalid-input-policy"); }
}

// Build inputs can include large ignored local files. Hash every byte in bounded
// memory, without relaxing the candidate, ownership or artifact limits.
export function buildTreeDigest(root, outputs, deadline = Infinity, nonInputs = []) {
  if (realpathSync(root) !== root) throw Error("root-identity");
  const buffer = Buffer.allocUnsafe(512 * 1024);
  const statKey = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
  const budget = () => { if (Date.now() >= deadline) throw Error("fingerprint-timeout"); };
  return fingerprintEntries(readdirSync(root), outputs, ignoredNames, { eol: "raw", rawPaths: [] }, file => {
    budget();
    const absolute = path.resolve(root, file);
    const before = lstatSync(absolute, { bigint: true });
    if (before.isSymbolicLink()) throw Error("input-link");
    if (nonInputs.includes(file)) {
      if (!before.isFile()) throw Error("invalid-input-policy");
      return Buffer.alloc(32); // Still hash the path, type and policy.
    }
    if (before.isDirectory()) return readdirSync(absolute);
    if (!before.isFile()) throw Error("unsupported-input");
    const fd = openSync(absolute, "r");
    try {
      const hash = createHash("sha256");
      let size = 0;
      for (;;) {
        budget();
        const n = readSync(fd, buffer, 0, buffer.length, null);
        if (!n) break;
        hash.update(buffer.subarray(0, n));
        size += n;
      }
      if (BigInt(size) !== before.size || statKey(fstatSync(fd, { bigint: true })) !== statKey(before) ||
          statKey(lstatSync(absolute, { bigint: true })) !== statKey(before)) throw Error("input-changing");
      return hash.digest();
    } finally { closeSync(fd); }
  });
}

function keyFor(root, steps, outputs, env, domain, deadline, preferredNode, dataDir, projectId) {
  try {
    const git = execFileSync("git", ["--no-optional-locks", "rev-parse", "HEAD", "--abbrev-ref", "HEAD"],
      { cwd: root, encoding: "utf8", windowsHide: true, timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    // Keep the original key and scan budget for already-issued tickets.
    const legacy = domain === "legacy";
    const nonInputs = approvedNonInputs(dataDir,projectId,root,steps,domain);
    const files = legacy ? fingerprint(root, readdirSync(root), outputs, ignoredNames, { eol:"raw" })
      : buildTreeDigest(root, outputs, deadline, nonInputs);
    const recipe = steps.map(({ argv, outputs, timeoutMs }) => [argv, outputs, timeoutMs]);
    const runtime = legacy ? [] : steps.map(({argv}) => {
      const { executable, args } = resolveCheckCommand(argv,env,preferredNode);
      return [executable, ...(argv[0] === "npm" ? [args[0]] : [])].map(file => {
        if (!path.isAbsolute(file)) return file;
        const s = lstatSync(file,{bigint:true});
        return [file,String(s.size),String(s.mtimeNs),String(s.ctimeNs)];
      });
    });
    const base = legacy ? [1, root, git] : [2, root, git, domain, runtime, nonInputs];
    const key = createHash("sha256").update(JSON.stringify([...base, recipe, files, process.execPath,
      process.version, Object.entries(env).sort(([left], [right]) => left.localeCompare(right))])).digest("hex");
    return { key, ...(nonInputs.length && {nonBuildInputCount:nonInputs.length}) };
  } catch (error) {
    // Do not put environment values or command output into a public receipt.
    const reason = ["invalid-input-policy","input-link","unsupported-input","root-identity","fingerprint-timeout","input-changing"].includes(error.message)
      ? error.message : error.message.includes("10000") ? "input-count-limit" :
        error.message.includes("20MB") ? "legacy-size-limit" : "fingerprint-unavailable";
    return { reason };
  }
}

function outputBytes(absolute) {
  const info = lstatSync(absolute);
  return info.isDirectory() ? readdirSync(absolute).reduce((sum, name) => sum + outputBytes(path.join(absolute, name)), 0) : info.size;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

export function buildCacheStats(dataDir, projectId) {
  const file = cacheFile(dataDir, projectId);
  const empty = { entries: [], hits: 0, misses: 0, savedMs: 0 };
  if (!existsSync(file)) return empty;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE name='metrics'").get()) return empty;
    return {
      entries: db.prepare("SELECT cacheKey,builtAt,bytes,lastHitAt FROM entries ORDER BY builtAt DESC,rowid DESC").all().map(entry => ({ ...entry })),
      ...db.prepare("SELECT hits,misses,savedMs FROM metrics WHERE id=1").get(),
    };
  } finally { db.close(); }
}

export async function withBuildCache(root, check, { dataDir, projectId, env, started, domain, preferredNode }, prepare, readArtifacts) {
  const steps = check.preSteps ?? [];
  if (!steps.length) return prepare();
  if (!dataDir || !projectId) return { ...await prepare(), cacheReason: domain === "snapshot" ? "isolated-snapshot" : "no-project-cache" };
  const outputs = [...new Set(steps.flatMap(step => step.outputs))];
  const file = cacheFile(dataDir, projectId);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 5000 });
  let lease = false;
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (cacheKey TEXT PRIMARY KEY,builtAt INTEGER,bytes INTEGER,lastHitAt INTEGER,buildMs INTEGER,artifacts TEXT);
      CREATE TABLE IF NOT EXISTS metrics (id INTEGER PRIMARY KEY CHECK(id=1),hits INTEGER,misses INTEGER,savedMs INTEGER);
      INSERT OR IGNORE INTO metrics VALUES (1,0,0,0);
      COMMIT;`);
    const acquire = db.prepare("INSERT OR IGNORE INTO lease VALUES (1,?)");
    while (!lease) {
      if (Date.now() - started >= check.timeoutMs)
        throw Object.assign(Error("等待同项目构建前置超过检查总时限"), { timedOut: true });
      lease = Boolean(acquire.run(process.pid).changes);
      if (lease) break;
      const owner = db.prepare("SELECT pid FROM lease WHERE id=1").get();
      if (owner && !alive(owner.pid)) db.prepare("DELETE FROM lease WHERE id=1 AND pid=?").run(owner.pid);
      else await delay(50);
    }
    const key = () => keyFor(root, steps, outputs, env, domain, started + check.timeoutMs, preferredNode, dataDir, projectId);
    const { key: cacheKey, reason, ...policy } = key();
    let cacheReason = reason ?? "cold";
    const entry = cacheKey && db.prepare("SELECT * FROM entries WHERE cacheKey=?").get(cacheKey);
    if (entry) {
      let artifacts;
      try { artifacts = readArtifacts(); } catch {}
      if (artifacts && entry.artifacts === JSON.stringify(artifacts.filter(artifact => outputs.includes(artifact.file)))) {
        const at = Date.now();
        db.prepare("UPDATE entries SET lastHitAt=? WHERE cacheKey=?").run(at, cacheKey);
        db.prepare("UPDATE metrics SET hits=hits+1,savedMs=savedMs+? WHERE id=1").run(entry.buildMs);
        return { ...policy, steps: [], artifacts, cached: true, cacheReason: "hit", cacheKey, builtAt: entry.builtAt, savedMs: entry.buildMs };
      }
      cacheReason = "artifact-changed";
      db.prepare("DELETE FROM entries WHERE cacheKey=?").run(cacheKey);
    }
    db.exec("UPDATE metrics SET misses=misses+1 WHERE id=1");
    let result;
    try { result = await prepare(); }
    catch (error) {
      error.preparation = { ...error.preparation, cacheReason };
      throw error;
    }
    const builtAt = Date.now();
    const after = cacheKey && key();
    if (cacheKey && cacheKey !== after.key) cacheReason = after.reason ?? "inputs-changed";
    if (cacheKey && cacheKey === after.key) {
      const buildMs = result.steps.reduce((sum, step) => sum + step.elapsedMs, 0);
      const artifacts = result.artifacts.filter(artifact => outputs.includes(artifact.file));
      const bytes = outputs.reduce((sum, output) => sum + outputBytes(path.join(root, output)), 0);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO entries VALUES (?,?,?,NULL,?,?)").run(cacheKey, builtAt, bytes, buildMs, JSON.stringify(artifacts));
        db.exec("DELETE FROM entries WHERE cacheKey NOT IN (SELECT cacheKey FROM entries ORDER BY builtAt DESC,rowid DESC LIMIT 4); COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    return { ...result, ...policy, cacheReason, ...(cacheKey && cacheKey === after.key && { cacheKey, builtAt }) };
  } finally {
    try { if (lease) db.prepare("DELETE FROM lease WHERE id=1 AND pid=?").run(process.pid); }
    finally { db.close(); }
  }
}
