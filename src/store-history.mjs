import { createHash } from "node:crypto";

// Only move payloads. Scheduling, ownership, routing, dependencies, check
// eligibility and the current ticket revisions stay in the business row.
const taskFields = ["reports", "reviews", "blockedReports", "scheduleHistory", "verification", "baseline", "controllerEvidence"];
const jobFields = ["receipt", "redSnapshot", "worktreeObservation", "report"];
const noticeFields = ["summary"];
const wakeFields = ["text"];
const documentFields = ["text"];
export const historyCollections = ["tasks", "checkJobs", "notices", "wakes", "plans"];
// A handed-off ticket can stay in trial for weeks. Its payload remains
// editable through the normal transaction when it comes back for rework.
const archived = new Set(["trial", "accepted", "superseded", "abandoned"]);
const finished = new Set(["passed", "failed", "stale", "interrupted", "cancelled"]);
const reference = Symbol("history reference");
const digest = data => createHash("sha256").update(data).digest("hex");

// Each record keeps its original field order. Only fields explicitly listed
// in the storage-only $history array are hashes, never user-supplied strings.
function mapRecords(key, value, visit) {
  if (!Array.isArray(value)) return value;
  switch (key) {
    case "tasks": return value.map(row => visit(row, taskFields, archived.has(row.state)));
    case "checkJobs": return value.map(row => visit(row, jobFields, finished.has(row.state)));
    case "notices": return value.map(row => visit(row, noticeFields, row.readAt || row.expiredAt));
    case "wakes": return value.map(row => visit(row, wakeFields, row.state === "consumed"));
    case "plans": return value.map(plan => {
      if (!plan.documents) return plan;
      const documents = { ...plan.documents };
      for (const name of Object.keys(documents))
        if (documents[name]) documents[name] = visit(documents[name], documentFields, true);
      return { ...plan, documents };
    });
    default: return value;
  }
}

export class StoreHistory {
  #accessors = new Map();
  constructor(db, readOnly) {
    this.select = db.prepare("SELECT data FROM state_history WHERE hash=?");
    if (!readOnly) {
      this.insert = db.prepare("INSERT OR IGNORE INTO state_history VALUES(?,?)");
      this.remove = db.prepare("DELETE FROM state_history WHERE hash=?");
    }
  }

  load(hash) {
    const data = this.select.get(hash)?.data;
    if (data === undefined || digest(data) !== hash) throw Error("LingFlow 历史记录缺失或摘要不符：" + hash);
    return JSON.parse(data);
  }

  // Share descriptor functions across rows. A reader never retains the
  // decoded object. Drafts materialize an independently writable copy.
  #accessor(field, shared) {
    const key = shared ? "view:" + field : field;
    if (!this.#accessors.has(key)) {
      const history = this;
      function replace(value) {
        Object.defineProperty(this, field, { value, writable: true, enumerable: true, configurable: true });
        return value;
      }
      this.#accessors.set(key, {
        get() {
          const value = history.load(this[reference][field]);
          return shared ? value : replace.call(this, value);
        },
        set: replace, enumerable: true, configurable: true,
      });
    }
    return this.#accessors.get(key);
  }

  open(key, collection, shared = false) {
    return mapRecords(key, collection, (row, fields) => {
      if (!row.$history) return row;
      const keys = row.$history;
      const target = shared ? { ...row } : row;
      delete target.$history;
      const hashes = {};
      Object.defineProperty(target, reference, { value: hashes });
      for (const field of keys) {
        if (!fields.includes(field)) throw Error("未知的 LingFlow 历史字段");
        hashes[field] = row[field];
        Object.defineProperty(target, field, this.#accessor(field, shared));
      }
      return target;
    });
  }

  pack(key, collection) {
    return mapRecords(key, collection, (row, fields, eligible) => {
      if (Object.hasOwn(row, "$history")) throw Error("保留的 LingFlow 历史字段");
      if (!eligible && !row[reference]) return row;
      let hashes;
      for (const field of fields) {
        const descriptor = Object.getOwnPropertyDescriptor(row, field);
        if (!descriptor) continue;
        let hash = descriptor.get && row[reference]?.[field];
        if (!hash && eligible) {
          const value = row[field];
          if (!value || (typeof value === "string" && value.length < 256)) continue;
          const data = JSON.stringify(value);
          if (!data || data.length < 256) continue;
          hash = digest(data);
          this.insert.run(hash, data);
        }
        if (hash) (hashes ??= {})[field] = hash;
      }
      if (!hashes) return row;
      const packed = {};
      for (const field of Object.keys(row))
        packed[field] = Object.hasOwn(hashes, field) ? hashes[field] : row[field];
      packed.$history = Object.keys(hashes);
      return packed;
    });
  }

  // Reclaim only the last reference, including across different projects.
  // The caller owns the same SQLite transaction as the state update.
  prune(previous, next) {
    const abandoned = new Set();
    const collect = (state, visit) => {
      function record(row) {
        if (row?.$history) for (const field of row.$history) visit(row[field]);
      }
      for (const key of historyCollections) {
        if (!Array.isArray(state[key])) continue;
        if (key === "plans") {
          for (const plan of state.plans) for (const doc of Object.values(plan.documents ?? {})) record(doc);
        } else for (const row of state[key]) record(row);
      }
    };
    collect(previous, hash => abandoned.add(hash));
    if (!abandoned.size) return;
    collect(next, hash => abandoned.delete(hash));
    for (const hash of abandoned) this.remove.run(hash);
  }
}
