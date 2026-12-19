import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { coversPath, overlaps } from "./files.mjs";

// Only literal references to known, locally linked packages supplement the manifest.
// Dynamic paths and aliases need an explicit preparation recipe.
function importedPackages(file) {
  if (!existsSync(file) || !lstatSync(file).isFile()) return [];
  const text = readFileSync(file, "utf8");
  const names = new Set();
  // Ignore example code in comments and strings, common in source-inspection tests.
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*\1|(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']((?:@[\w.-]+\/)?[\w.-]+)(?:\/[^"'\r\n]*)?["']/g;
  for (const [, , name] of text.matchAll(tokens)) if (name && !isBuiltin(name)) names.add(name);
  return names;
}

function linked(root, directories, directory, name) {
  if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || name.split("/").some(segment => /^\.+$/.test(segment))) return false;
  return directories.some(owner => {
    const link = path.join(root, owner, "node_modules", name);
    return lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() &&
      realpathSync(link) === realpathSync(path.join(root, directory));
  });
}

export function workspaceBuilds({ root, check, rawPaths }, snapshot, directories, files, checkBudget) {
  const explicit = check.preSteps ?? [];
  const byDirectory = new Map(), packages = new Map();
  for (const dir of directories.filter(Boolean)) {
    checkBudget();
    const directory = dir.split(path.sep).join("/");
    const manifest = JSON.parse(readFileSync(path.join(snapshot, dir, "package.json"), "utf8"));
    const { main, name } = manifest;
    const item = { directory, manifest, sources: [], name };
    byDirectory.set(directory, item);
    if (typeof name !== "string" || !linked(root, directories, dir, name)) continue;
    packages.set(name, item);
    if (typeof main !== "string" || path.isAbsolute(main) || !manifest.scripts?.build ||
        rawPaths.some(file => coversPath([directory], file))) continue;
    const entry = path.posix.normalize(directory + "/" + main.replaceAll("\\", "/"));
    const output = path.posix.dirname(entry);
    if (!output.startsWith(directory + "/") || existsSync(path.join(snapshot, entry))) continue;
    item.output = output;
    item.producer = explicit.findLastIndex(step => coversPath(step.outputs, entry) || coversPath(step.outputs, output)) + 1;
  }
  if (!packages.size) return { automatic: [], steps: explicit };

  // Ticket reads can include a whole upstream delivery. Only this check's inputs
  // and their dependencies select builds. The live checkout's dist is never a signal.
  const inputs = check.inputs ?? rawPaths;
  const roots = new Set();
  for (const item of byDirectory.values()) {
    if (item.producer || overlaps([item.directory], [...inputs, ...(check.requiredArtifacts ?? [])])) roots.add(item);
  }
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;
    const direct = coversPath(inputs, file);
    let owner = path.posix.dirname(file);
    while (owner !== "." && !byDirectory.has(owner)) owner = path.posix.dirname(owner);
    const item = byDirectory.get(owner);
    if (item) {
      if (direct || file.startsWith(owner + "/src/") && !coversPath(rawPaths, file)) item.sources.push(file);
    } else if (direct) {
      checkBudget();
      for (const name of importedPackages(path.join(snapshot, file))) if (packages.has(name)) roots.add(packages.get(name));
    }
  }

  // Bucket zero runs before explicit steps. Each later bucket follows the step
  // that supplies its last prerequisite. Never reorder the frozen steps themselves.
  const buckets = Array.from({ length: explicit.length + 1 }, () => []);
  const visiting = new Set();
  function visit(item) {
    if (item.phase !== undefined) return item.phase;
    if (visiting.has(item)) throw Error("隔离取红的工作区构建依赖成环：" + item.name);
    visiting.add(item);
    const m = item.manifest;
    const dependencies = new Set(Object.keys({ ...m.dependencies, ...m.devDependencies, ...m.optionalDependencies, ...m.peerDependencies }));
    for (const file of item.sources) {
      if (!item.output && !coversPath(inputs, file)) continue;
      checkBudget();
      for (const name of importedPackages(path.join(snapshot, file))) dependencies.add(name);
    }
    let phase = 0;
    for (const name of dependencies) {
      const dep = packages.get(name);
      if (dep && dep !== item) phase = Math.max(phase, visit(dep));
    }
    if (item.producer) {
      if (phase > item.producer) throw Error("隔离取红的 preSteps 顺序与工作区依赖相反：" + item.name);
      phase = item.producer;
    } else if (item.output) {
      buckets[phase].push({ argv: ["npm", "run", "build", "--workspace", item.name],
        outputs: [item.output], timeoutMs: check.timeoutMs });
    }
    visiting.delete(item);
    item.phase = phase;
    return phase;
  }
  for (const item of roots) visit(item);
  return { automatic: buckets.flat(), steps: buckets.flatMap((steps, index) => index ? [explicit[index - 1], ...steps] : steps) };
}
