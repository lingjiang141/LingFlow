import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { coversPath, overlaps, scopePaths } from "./files.mjs";

function requireScope(condition, message) {
  if (!condition) throw Object.assign(Error(message), { verificationCode: "contract-invalid" });
}

// A module authorizes automatic grants only. Actual ownership is still a list of
// concrete files. Shared infrastructure stays on the controller's manual path.
const protectedPart = /^(?:\.|(?:node_modules|vendor|secrets?|credentials?|config|migrations?)(?:[._-]|$))/i;
const protectedFile = /^(?:agents\.md|claude\.md|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|tsconfig(?:\..+)?\.json|pyproject\.toml|cargo\.toml|go\.mod|dockerfile(?:\..+)?|makefile|appsettings(?:\..+)?\.json|.*\.config\..+|.*\.(?:pem|key|p12|pfx|sqlite3?|db|env|lock))$/i;
const unsafeSegment = /[<>"|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|~\d+(?:\.|$)/i;
const sourceRoots = /^(?:src|source|lib|packages|apps?|client|server|web|frontend|backend|shared|common|public)$/i;
const testFile = /(?:^|\/)(?:__tests__|tests?|e2e|specs?)\/|(?:^|\/)test_[^/]+\.py$|[._-](?:test|spec|cy)s?\.[a-z0-9]+$/i;

export const isTestPath = file => testFile.test(file);

// Older test-mode tickets marked every developer-defined recipe as scope
// pending, even when the ticket already granted all declared test files.
export function needsFileRegistration(task) {
  return Boolean(task.scopePending && !(task.testMode && task.scopePolicy && task.developerChecksPending &&
    task.verification?.testWrites?.length && task.verification.testWrites.every(file => coversPath(task.writes,file))));
}

function safePaths(paths) {
  const files = scopePaths(paths);
  for (const file of files) {
    requireScope(!file.split("/").some(name => unsafeSegment.test(name)), "范围路径不安全：" + file);
  }
  return files;
}

function checkProtected(file) {
  const parts = file.split("/");
  requireScope(!parts.some(name => protectedPart.test(name)) && !protectedFile.test(parts.at(-1)),
    "受保护文件或配置须单独交主控确认：" + file);
}

export function normalizeScopePolicy(input) {
  requireScope(input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).every(key => ["allow", "deny"].includes(key)), "scopePolicy 仅支持 allow、deny");
  const allow = safePaths(input.allow), deny = safePaths(input.deny === undefined ? [] : input.deny);
  requireScope(allow.length, "scopePolicy.allow 至少指定一个业务模块或文件");
  for (const path of allow) {
    requireScope(!path.split("/").every(part => sourceRoots.test(part)), "请指定更精确的模块路径，不能预授权整个 " + path);
    checkProtected(path);
    requireScope(!coversPath(deny, path), "scopePolicy.allow 与 deny 冲突：" + path);
  }
  return { allow, deny };
}

export function resolveScopePolicy(project, requirement, declaration) {
  if (declaration === undefined) return;
  requireScope(requirement?.testMode === true, "scopePolicy 只能用于测试模式下新登记的需求");
  if (declaration && Object.hasOwn(declaration, "module")) {
    requireScope(Object.keys(declaration).length === 1 && typeof declaration.module === "string" && declaration.module.trim(),
      "引用项目预授权时 scopePolicy 只填 module 名称");
    const matches = (project.scopeModules ?? []).filter(entry => entry.name === declaration.module);
    requireScope(matches.length === 1, "未找到唯一的项目预授权模块：" + declaration.module);
    // Copy a snapshot so later edits to a module never change a dispatched ticket.
    const [{ allow, deny }] = matches;
    return normalizeScopePolicy({ allow, deny });
  }
  return normalizeScopePolicy(declaration);
}

function assertOrdinaryFile(root, file) {
  const parts = file.split("/");
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) {
      // A missing directory must not become a blanket write grant on first use.
      requireScope(parts.at(-1).includes("."), "新文件请指定含扩展名的具体路径：" + file);
      return;
    }
    requireScope(!stat.isSymbolicLink() && (i === parts.length - 1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory()),
      "自动登记仅支持项目内的普通文件，不可占用目录或链接：" + file);
  }
}

// Pre-authorizations may name directories, but an initial write cannot lock
// a whole module. The controller still selects and reviews the concrete entry.
export function assertScopeEntries(root, policy, writes, sources) {
  if (!policy) return;
  requireScope(writes.length, "动态范围登记至少需要一个已知写入入口");
  requireScope(!overlaps(policy.deny, writes), "票面写入与 scopePolicy.deny 冲突");
  requireScope(!overlaps(Object.values(sources).map(item => item.file), writes), "动态范围不得覆盖冻结规划文件");
  for (const file of safePaths(writes)) assertOrdinaryFile(root, file);
}

// An initially missing file must not silently become a recursive grant when a
// directory, junction, or link subsequently appears at that path.
export function verifyRegisteredFiles(root, task) {
  if (!task.testMode || !task.scopePolicy) return;
  const paths = new Set([...(task.ticketContract?.requiredWrites ?? []),
    ...(task.ticketContract?.requiredTestWrites ?? [])]);
  for (const grant of task.scopeGrants ?? []) {
    for (const file of grant.addedWrites ?? []) if (task.writes.includes(file)) paths.add(file);
    for (const file of grant.addedReads ?? []) if (task.reads?.includes(file)) paths.add(file);
  }
  for (const file of paths) assertOrdinaryFile(root,file);
}

export function assertScopeGrant(root, task, { reads = [], writes = [], testWrites = [] }) {
  requireScope(task.testMode === true && task.scopePolicy && !task.readOnly && task.verification, "本票没有动态范围预授权");
  requireScope(realpathSync(root) === root, "项目路径身份发生变化");
  const { allow, deny } = normalizeScopePolicy(task.scopePolicy);
  const sources = Object.values(task.sources ?? {}).map(item => item.file);
  const tests = safePaths(testWrites);
  const added = safePaths(writes);
  const files = [...new Set([...safePaths(reads), ...added, ...tests])];
  for (const [i,file] of files.entries()) {
    requireScope(!overlaps([file],files.slice(0,i)), "不能将同一路径同时登记为文件与目录或重复登记：" + file);
    requireScope(coversPath(allow, file) && !overlaps(deny, [file]), "超出主控预授权范围：" + file);
    requireScope(!overlaps(sources, [file]), "自动登记不得覆盖冻结规划文件：" + file);
    checkProtected(file);
    assertOrdinaryFile(root, file);
  }
  for (const file of tests) {
    requireScope(testFile.test(file) && added.includes(file) && !overlaps(task.writes, [file]),
      "新增 testWrites 必须是本次新增的测试文件，不能将既有实现改为测试：" + file);
  }
  for (const file of added) {
    requireScope(!testFile.test(file) || tests.includes(file), "测试文件须在登记检查前列入 testWrites，冻结后追加已有回归测试请用 regressionWrites：" + file);
  }
}
