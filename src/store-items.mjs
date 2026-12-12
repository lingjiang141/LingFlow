import { isDeepStrictEqual } from "node:util";

// Slots match the order of each array, including records without a unique ID.
// A reorder and the corresponding telemetry move in the same transaction.
const collections = new Set(["projects", "requirements", "tasks", "plannedTickets", "checkJobs",
  "plans", "notices", "wakes", "messages", "validationBatches", "requests", "promptAdmissions"]);

export class StoreItems {
  constructor(db, readOnly) {
    // Cold readers cross the SQLite/JS boundary once per collection.
    this.all = db.prepare(`SELECT collection, min(position) AS first, max(position) AS last,
      group_concat(data, ',' ORDER BY position) AS data FROM state_items GROUP BY collection`);
    this.delta = db.prepare("SELECT collection,position,data FROM state_items WHERE revision>?");
    if (!readOnly) {
      this.upsert = db.prepare(`INSERT INTO state_items(collection,position,revision,data) VALUES(?,?,?,?)
        ON CONFLICT(collection,position) DO UPDATE SET revision=excluded.revision,data=excluded.data`);
      this.truncate = db.prepare("DELETE FROM state_items WHERE collection=? AND position>=?");
    }
  }

  // The caller holds a single SQLite snapshot across header and row reads.
  // The latest value per slot suffices even when a worker skipped revisions.
  read(header, revision, previous) {
    const business = { ...header }, views = new Map();
    const reuse = previous?.revision != null && previous.revision < revision;
    const lengths = new Map();
    for (const key of collections) {
      const size = header[key]?.$rows;
      if (size === undefined) continue; // Inline legacy array.
      if (!Number.isSafeInteger(size) || size < 0) throw Error("无效的 LingFlow 集合长度");
      lengths.set(key, size);
      const base = reuse && previous.header[key]?.$rows !== undefined ? previous.business[key] : [];
      business[key] = base.length === size ? base : base.slice(0, size);
    }
    if (lengths.size && !reuse) {
      for (const { collection, first, last, data } of this.all.iterate()) {
        if (first !== 0 || last + 1 !== lengths.get(collection)) throw Error("LingFlow 集合记录不完整：" + collection);
        business[collection] = JSON.parse("[" + data + "]");
      }
    } else if (lengths.size) {
      for (const { collection, position, data } of this.delta.iterate(previous.revision)) {
        const size = lengths.get(collection);
        if (size === undefined || position < 0 || position >= size) throw Error("LingFlow 记录位置与集合不匹配");
        if (business[collection] === previous.business[collection]) business[collection] = business[collection].slice();
        business[collection][position] = JSON.parse(data);
      }
    }
    for (const [key, size] of lengths) {
      const items = business[key];
      if (items === previous?.business[key]) {
        if (previous.views.has(key)) views.set(key, previous.views.get(key));
      } else if (items.length !== size || items.includes(undefined)) {
        throw Error("LingFlow 集合记录不完整：" + key);
      }
    }
    return { header, business, views, revision };
  }

  write(previous, business, revision) {
    const header = { ...business };
    const replaced = {};
    let changed = previous.revision == null;
    for (const key of collections) {
      const items = business[key], size = previous.header[key]?.$rows;
      const prior = size === undefined ? [] : previous.business[key];
      // A legacy array may already own history hashes on the migration write.
      if (size === undefined && Array.isArray(previous.business[key])) replaced[key] = previous.business[key];
      const length = Array.isArray(items) ? items.length : 0;
      if (prior.length > length) {
        this.truncate.run(key, length);
        replaced[key] = prior.slice(length);
      }
      if (!Array.isArray(items)) continue;
      header[key] = { $rows: length };
      if (prior === items) continue;
      for (let i = 0; i < length; i++) {
        if (i < prior.length && isDeepStrictEqual(prior[i], items[i])) continue;
        if (i < prior.length) (replaced[key] ??= []).push(prior[i]);
        this.upsert.run(key, i, revision, JSON.stringify(items[i]));
        changed = true;
      }
    }
    // A record edit with no length change needs no header write.
    const headerChanged = !isDeepStrictEqual(header, previous.header);
    return { header, headerChanged, replaced, changed: changed || headerChanged };
  }
}

// Most completed tasks repeat the same heartbeat of their owner. Keep the
// position mapping intact, but store each repeated set of values only once.
export function encodeTelemetry(telemetry) {
  const tasks = telemetry.tasks;
  if (!tasks || tasks.length < 16) return JSON.stringify(telemetry);
  const ids = new Map(), values = [];
  const slots = tasks.map(record => {
    const key = JSON.stringify(record);
    if (!ids.has(key)) {
      ids.set(key, values.length);
      values.push(record);
    }
    return ids.get(key);
  });
  if (values.length > tasks.length / 2) return JSON.stringify(telemetry);
  return JSON.stringify({ ...telemetry, tasks: { slots, values } });
}

export function decodeTelemetry(data) {
  const telemetry = JSON.parse(data);
  const tasks = telemetry?.tasks;
  if (tasks?.slots) telemetry.tasks = tasks.slots.map(slot => {
    if (!Object.hasOwn(tasks.values, slot)) throw Error("无效的 LingFlow 任务遥测位置");
    return tasks.values[slot];
  });
  return telemetry;
}
