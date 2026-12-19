import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { coversPath, overlaps, scopePaths, sharedInputBytes } from "./files.mjs";

const folder = "red-deliveries";
function ensure(ok, message) {
  if (!ok) throw Object.assign(Error(message), { verificationCode: "contract-invalid" });
}

function deliveryIdentity({ file, taskId, reportId, sha256 }) {
  ensure(typeof file === "string" && scopePaths([file])[0] === file && !/(?:^|\/)[^/]*[. ](?:\/|$)/.test(file) &&
    typeof taskId === "string" && taskId.trim() && typeof reportId === "string" && reportId.trim() &&
    typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256), "取红交付须绑定普通文件、来源票、交付回执和原始 SHA-256");
  return { file, taskId, reportId, sha256 };
}

// A blob's digest alone cannot establish which ticket supplied the baseline.
// Bind every overlay to the independent receipt recorded at admission or grant.
// The worker checks the actual bytes again when it materializes the snapshot.
export function assertRedDeliveryScope(task) {
  const { deliveries, replay } = task.redBaseline;
  ensure(!replay && Array.isArray(deliveries) && Array.isArray(task.deliveryInputs),
    "取红交付缺少承接记录或混用提交反演，请核对原票");
  const pins = task.deliveryInputs.filter(pin =>
    coversPath(task.writes, pin.file) && !overlaps([pin.file], task.verification.testWrites));
  ensure(pins.length === deliveries.length, "取红交付与已承接实现的文件数量不符");
  const seen = new Set();
  for (const entry of deliveries) {
    const { file, taskId, reportId, sha256 } = deliveryIdentity(entry);
    const key = file.toLowerCase();
    ensure(!seen.has(key) && pins.some(pin => pin.file === file && pin.taskId === taskId &&
      pin.reportId === reportId && pin.sha256 === sha256), "取红交付与承接回执不一致：" + file);
    seen.add(key);
  }
}

// Only the content address and provenance enter workflow state. The bytes are
// read again from private storage, never from the developer's current candidate.
export function readRedDelivery(entry) {
  const { file, sha256 } = deliveryIdentity(entry);
  try {
    const directory = path.dirname(entry.archive);
    if (path.basename(directory) === folder && entry.archive === path.join(directory, sha256))
      return sharedInputBytes(directory, { file: sha256, sha256 });
  } catch {
    // Don't include private filesystem paths or contents in an agent-facing error.
  }
  ensure(false, "冻结的取红交付副本缺失、路径无效或哈希不符，请核对原交付：" + file);
}

export function captureRedDelivery(store, root, task, receipts) {
  if (task.testMode !== true) return [];
  const implementation = file => coversPath(task.writes, file) && !overlaps([file], task.verification.testWrites);
  const existing = task.redBaseline?.deliveries ?? [];
  const added = receipts.filter(row => implementation(row.file));
  if (!existing.length && !added.length) return [];
  const directory = path.join(realpathSync(store.directory), folder);
  const relative = path.relative(root, directory);
  ensure(path.isAbsolute(relative) || relative.startsWith(".." + path.sep), "取红交付副本必须保存在项目以外的 LingFlow 私有数据目录");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  ensure(realpathSync(directory) === directory, "取红交付目录不允许链接");

  const saved = new Map();
  for (const entry of existing) {
    const identity = deliveryIdentity(entry);
    const key = entry.file.toLowerCase();
    ensure(!saved.has(key) && implementation(entry.file) && entry.archive === path.join(directory, entry.sha256),
      "已有取红交付与实施范围或存储位置不符：" + entry.file);
    readRedDelivery(entry);
    saved.set(key, { ...identity, archive: entry.archive });
  }
  for (const receipt of added) {
    const identity = deliveryIdentity(receipt);
    const key = identity.file.toLowerCase(), previous = saved.get(key);
    if (previous) {
      ensure(Object.keys(identity).every(k => previous[k] === identity[k]), "不能用另一份交付覆盖冻结的取红实现：" + identity.file);
      continue;
    }
    const bytes = sharedInputBytes(root, identity);
    const entry = { ...identity, archive: path.join(directory, identity.sha256) };
    try {
      writeFileSync(entry.archive, bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    readRedDelivery(entry);
    saved.set(key, entry);
  }
  return [...saved.values()];
}
