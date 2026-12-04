import { DatabaseSync } from "node:sqlite";
import { operationIdIssue } from "./compliance-errors.mjs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

const telemetryFields = {
  roles: ["connectedAt", "bridgePresent", "state", "pending", "jobs", "observation", "ownerIdleSince",
    "queueIdle", "pendingInputKinds", "pendingInputFingerprint", "pendingInputIds", "canDropPendingInput",
    "deliveryBlock", "patrolStatus"],
  tasks: ["lastHeartbeatAt", "lastTurnState", "ownerSilentSince", "ownerSilentForMs"],
};

function splitState(state) {
  const business = { ...state }, telemetry = {};
  for (const [collection, fields] of Object.entries(telemetryFields)) {
    if (!Array.isArray(state[collection])) continue;
    telemetry[collection] = [];
    business[collection] = state[collection].map(record => {
      const saved = { ...record }, current = {};
      for (const field of fields) {
        if (saved[field] !== undefined) current[field] = saved[field];
        delete saved[field];
      }
      telemetry[collection].push(current);
      return saved;
    });
  }
  return { business, telemetry };
}

function restoreState({ business, telemetry }) {
  const state = structuredClone(business);
  for (const [collection, records] of Object.entries(structuredClone(telemetry ?? {})))
    records.forEach((record, index) => Object.assign(state[collection][index], record));
  return state;
}

// One synchronous transaction owns domain state, outbox and operation receipts.
export class Store {
  #cachedBusiness;
  #commitListeners = new Set();

  constructor(file, { readOnly = false } = {}) {
    this.directory = dirname(file);
    if (readOnly) {
      this.db = new DatabaseSync(file, { readOnly: true });
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='state_telemetry' AND type='table'").get())
        this.#prepareStateRead();
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_telemetry (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operations (scope TEXT, id TEXT, input TEXT, result TEXT, PRIMARY KEY(scope,id));
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, kind TEXT, data TEXT);`);
    this.db.prepare("INSERT OR IGNORE INTO state VALUES(1,?)").run(
      JSON.stringify({
        projects: [],
        roles: [],
        promptPresets: [],
        requirements: [],
        tasks: [],
        plannedTickets: [],
        notices: [],
        wakes: [],
        requests: [],
      }),
    );
    this.#prepareStateRead();
  }

  #prepareStateRead() {
    this.stateRead = this.db.prepare(`SELECT t.revision, t.data AS telemetry,
      CASE WHEN t.revision IS NULL OR t.revision IS NOT ? THEN s.data END AS business
      FROM state s LEFT JOIN state_telemetry t ON s.id=t.id WHERE s.id=1`);
  }

  #readParts() {
    if (!this.stateRead) return { business: JSON.parse(this.db.prepare("SELECT data FROM state WHERE id=1").get().data) };
    const row = this.stateRead.get(this.#cachedBusiness?.revision ?? null);
    if (row.business !== null) this.#cachedBusiness = { revision: row.revision, business: JSON.parse(row.business) };
    return { ...this.#cachedBusiness, telemetry: row.telemetry === null ? null : JSON.parse(row.telemetry) };
  }

  read() {
    return restoreState(this.#readParts());
  }

  view() {
    // Read-only projections can share historical records across requests.
    const { business, telemetry } = this.#readParts();
    const state = { ...business };
    for (const [collection, records] of Object.entries(telemetry ?? {}))
      state[collection] = state[collection].map((record, index) => ({ ...record, ...records[index] }));
    return state;
  }

  onCommit(listener) {
    this.#commitListeners.add(listener);
    return () => this.#commitListeners.delete(listener);
  }

  change(fn, { heartbeat = false } = {}) {
    let state, result;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.#readParts();
      state = restoreState(previous);
      result = fn(state);
      const { business, telemetry } = splitState(state);
      const businessChanged = !heartbeat || previous.revision === null || !isDeepStrictEqual(business, previous.business);
      if (businessChanged)
        this.db.prepare("UPDATE state SET data=? WHERE id=1").run(JSON.stringify(business));
      if (businessChanged || !isDeepStrictEqual(telemetry, previous.telemetry))
        this.db.prepare(`INSERT INTO state_telemetry VALUES(1,?,?) ON CONFLICT(id) DO UPDATE
          SET revision=excluded.revision,data=excluded.data`).run((previous.revision ?? 0) + Number(businessChanged), JSON.stringify(telemetry));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const listener of this.#commitListeners) {
      try { listener(state); } catch (error) { console.error("LingFlow state commit listener:", error.message); }
    }
    return result;
  }
  event(kind, data) {
    this.db
      .prepare("INSERT INTO events(at,kind,data) VALUES(?,?,?)")
      .run(Date.now(), kind, JSON.stringify(data));
  }
  wakeLossCounts() {
    return new Map(this.db.prepare(`SELECT json_extract(data,'$.wakeId') AS id, count(*) AS losses
      FROM events WHERE kind='wake.delivery_lost' GROUP BY id`).all().map(({ id, losses }) => [id, losses]));
  }
  taskEvents(taskId, {offset=0,limit=3}={}) {
    if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>200) throw Error('events offset 须非负，limit 须为1–200');
    const join = `FROM events e LEFT JOIN operations o ON o.scope=json_extract(e.data,'$.scope') AND o.id=json_extract(e.data,'$.operationId')
      WHERE json_extract(e.data,'$.taskId')=? OR json_extract(o.input,'$.args.taskId')=?`;
    const total=this.db.prepare('SELECT count(*) AS total '+join).get(taskId,taskId).total;
    const items=this.db.prepare(`SELECT e.seq,e.at,e.kind,json_extract(e.data,'$.operationId') AS operationId,
      CASE WHEN e.kind IN ('input.drop-requested','input.drop-completed','input.drop-obsolete') THEN e.data END AS dropDetails,
      CASE WHEN e.kind IN ('supersede-task','abandon-task') AND json_type(e.data,'$.stopProof') = 'object' THEN e.data END AS scopeDetails
      ${join} ORDER BY e.seq DESC LIMIT ? OFFSET ?`).all(taskId,taskId,limit,offset)
      .map(({dropDetails,scopeDetails,...item})=>({
        ...item,
        ...(dropDetails && {inputDrop:JSON.parse(dropDetails)}),
        ...(scopeDetails && {scopeRelease:JSON.parse(scopeDetails)}),
      }));
    return {taskId,section:'events',items,offset,limit,total,scanned:total,truncated:offset+items.length<total,
      nextOffset:offset+items.length<total?offset+items.length:null};
  }
  operation(scope, id, input, fn) {
    const issue = operationIdIssue(input.command, id, { force: true });
    if (issue) throw Object.assign(Error(issue.remedy), { argumentIssue: issue });
    return this.change((state) => {
      const encoded = canonical(input);
      const old = this.db
        .prepare("SELECT * FROM operations WHERE scope=? AND id=?")
        .get(scope, id);
      if (old) {
        if (old.input !== encoded)
          throw Error("同一 operationId 不能用于不同内容");
        return JSON.parse(old.result);
      }
      const result = fn(state);
      this.db
        .prepare("INSERT INTO operations VALUES(?,?,?,?)")
        .run(scope, id, encoded, JSON.stringify(result));
      this.event(input.command, { scope, operationId: id });
      return result;
    });
  }
  receipt(scope, id, expectedInput) {
    const encoded = expectedInput === undefined ? null : canonical(expectedInput);
    const row = this.db
      .prepare("SELECT result FROM operations WHERE scope=? AND id=? AND (? IS NULL OR input=?)")
      .get(scope, id, encoded, encoded);
    return row
      ? { state: "stored", result: JSON.parse(row.result) }
      : { state: "unknown" };
  }
  foreignFileVersions(taskIds) {
    const rows = this.db.prepare(`SELECT data FROM events WHERE kind='baseline-foreign-ownership-confirmed'
      AND json_extract(data,'$.taskId') IN (SELECT value FROM json_each(?)) ORDER BY seq`).all(JSON.stringify(taskIds));
    const versions = new Map();
    for (const row of rows) {
      const { head, confirmed } = JSON.parse(row.data);
      for (const entry of confirmed ?? []) versions.set(entry.file, { taskId: entry.taskId, sha256: entry.sha256, head });
    }
    return versions;
  }
  close() {
    this.db.close();
  }
}
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
