import { DatabaseSync } from "node:sqlite";
import { operationIdIssue } from "./compliance-errors.mjs";
import { activeMemberTicket } from "./task-scope.mjs";
import { historyCollections, StoreHistory } from "./store-history.mjs";
import { StoreItems, decodeTelemetry, encodeTelemetry } from "./store-items.mjs";
import { ScopeActivity } from "./scope-activity.mjs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

const telemetryFields = {
  roles: ["connectedAt", "bridgePresent", "state", "pending", "jobs", "observation", "ownerIdleSince",
    "queueIdle", "pendingInputKinds", "pendingInputFingerprint", "pendingInputIds", "canDropPendingInput",
    "deliveryBlock", "patrolStatus", "lastToolsRepairId"],
  tasks: ["lastHeartbeatAt", "lastTurnState", "ownerSilentSince", "ownerSilentForMs"],
};

function splitState(state, previousTelemetry, unread) {
  const business = { ...state }, telemetry = {};
  for (const [collection, fields] of Object.entries(telemetryFields)) {
    if (!Array.isArray(state[collection])) continue;
    if (unread?.has(collection) && previousTelemetry?.[collection]) {
      telemetry[collection] = previousTelemetry[collection];
      continue;
    }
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

// SQLite state is JSON. Copy mutable containers while sharing immutable strings,
// including specification texts and check output, with the reader's snapshot.
function copyJson(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(copyJson);
  const copy = { ...value };
  for (const key of Object.keys(copy))
    if (copy[key] !== null && typeof copy[key] === "object") copy[key] = copyJson(copy[key]);
  return copy;
}

// Defer both read projections and writable drafts until a collection is used.
// Plain accessors keep Array methods, spread and structuredClone usable.
function lazyFields(business, load) {
  const state = {};
  for (const key of Object.keys(business)) {
    const replace = value => {
      Object.defineProperty(state, key, { value, writable: true, enumerable: true, configurable: true });
      return value;
    };
    Object.defineProperty(state, key, {
      enumerable: true, configurable: true, set: replace,
      get() { return replace(load(key)); },
    });
  }
  return state;
}

function stateDraft({ business, telemetry }, history) {
  const state = lazyFields(business, key => {
    const value = copyJson(business[key]);
    if (Object.hasOwn(telemetryFields, key))
      telemetry?.[key]?.forEach((record, index) => Object.assign(value[index], copyJson(record)));
    return history ? history.open(key, value) : value;
  });
  return {
    state,
    parts() {
      // Unread collections compare equal by identity. Never hand the callback
      // or a commit listener a writable reference into the business cache.
      const unread = new Set();
      const current = Object.fromEntries(Object.keys(state).map(key => {
        const field = Object.getOwnPropertyDescriptor(state, key);
        if (field.get) unread.add(key);
        return [key, field.get ? business[key] : history.pack(key, state[key])];
      }));
      return splitState(current, telemetry, unread);
    },
  };
}

// Bridge adapters poll for session bindings even with the workbench
// closed. Only routing fields belong in that read, independent of history size.
function bindingState(state) {
  return {
    roles: (state.roles ?? []).map(({ id, sessionId, kind, enabled, provider, archivedAt, nativeCodex, projectId }) =>
      ({ id, sessionId, kind, enabled, provider, archivedAt, nativeCodex,
        ...(provider === "antigravity" && { root: state.projects.find(p => p.id === projectId)?.root }) })),
    activeTasks: (state.tasks ?? []).filter(task => task.assignee && activeMemberTicket(task)).map(({ id, assignee }) => ({ id, assignee })),
  };
}

// One synchronous transaction owns domain state, outbox and operation receipts.
export class Store {
  #cachedBusiness;
  #idleTimer;
  #lazySnapshot = false;
  #commitListeners = new Set();

  constructor(file, { readOnly = false } = {}) {
    this.directory = dirname(file);
    this.readOnly = readOnly;
    if (readOnly) {
      this.db = new DatabaseSync(file, { readOnly: true });
      this.scopeActivity = new ScopeActivity(this.db, true);
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='state_telemetry' AND type='table'").get())
        this.#prepareStateRead();
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_telemetry (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_bindings (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_history (hash TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_items (collection TEXT NOT NULL, position INTEGER NOT NULL,
        revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(collection,position));
      CREATE INDEX IF NOT EXISTS state_items_revision ON state_items(revision);
      CREATE TABLE IF NOT EXISTS tools_repairs (roleId TEXT, sessionId TEXT, repairId TEXT, at INTEGER, ok INTEGER,
        UNIQUE(roleId,sessionId,repairId));
      CREATE INDEX IF NOT EXISTS tools_repairs_role_time ON tools_repairs(roleId,at);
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
    this.scopeActivity = new ScopeActivity(this.db);
    this.#prepareStateRead();
  }

  #prepareStateRead() {
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state_items'").get())
      this.items = new StoreItems(this.db, this.readOnly);
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state_history'").get())
      this.history = new StoreHistory(this.db, this.readOnly);
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tools_repairs'").get()) {
      this.repairCounts = this.db.prepare("SELECT count(*) AS total, coalesce(sum(ok),0) AS successes FROM tools_repairs WHERE roleId=? AND at>=?");
      if (!this.readOnly) this.repairInsert = this.db.prepare("INSERT INTO tools_repairs VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING");
    }
    this.stateRead = this.db.prepare(`SELECT t.revision, t.data AS telemetry,
      CASE WHEN t.revision IS NULL OR t.revision IS NOT ? THEN s.data END AS business
      FROM state s LEFT JOIN state_telemetry t ON s.id=t.id WHERE s.id=1`);
    this.revisionRead = this.db.prepare("SELECT revision FROM state_telemetry WHERE id=1");
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state_bindings'").get())
      this.bindingsRead = this.db.prepare("SELECT b.data FROM state_bindings b JOIN state_telemetry t USING(id,revision) WHERE b.id=1");
  }

  #readParts() {
    if (!this.db.isTransaction) return this.withSnapshot(() => this.#readParts());
    if (!this.stateRead) {
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='state_telemetry'").get()) this.#prepareStateRead();
      else return { business: JSON.parse(this.db.prepare("SELECT data FROM state WHERE id=1").get().data) };
    }
    const row = this.stateRead.get(this.#cachedBusiness?.revision ?? null);
    if (row.business !== null) {
      const header = JSON.parse(row.business);
      // An already-open legacy reader can observe the first migration.
      if (!this.items && Object.values(header).some(value => value?.$rows !== undefined)) this.#prepareStateRead();
      this.#cachedBusiness = this.items ? this.items.read(header, row.revision, this.#cachedBusiness,
        this.#lazySnapshot && (revision => this.db.isTransaction && this.businessRevision() === revision))
        : { revision: row.revision, business: header, header, views: new Map() };
    }
    if (!this.#lazySnapshot && this.#cachedBusiness.deferred)
      for (const key of this.#cachedBusiness.deferred) void this.#cachedBusiness.business[key];
    if (this.readOnly) {
      if (this.#idleTimer) this.#idleTimer.refresh();
      else this.#idleTimer = setTimeout(() => { this.#cachedBusiness = this.#idleTimer = undefined; }, 30000).unref();
    }
    return { ...this.#cachedBusiness, telemetry: decodeTelemetry(row.telemetry) };
  }

  read({ lazy = false } = {}) {
    // Public snapshots stay fully detached and usable after close().
    if (!lazy) return this.withSnapshot(() => {
      const snapshot = structuredClone(this.view());
      if (this.repairCounts && !snapshot.toolsRepairHistory) {
        const repairs = this.db.prepare("SELECT roleId,sessionId,at,ok FROM tools_repairs ORDER BY rowid").all();
        if (repairs.length) snapshot.toolsRepairHistory = repairs.map(row => ({ ...row, ok: Boolean(row.ok) }));
      }
      return snapshot;
    });
    return stateDraft(this.#readParts(), this.history).state;
  }

  // A different connection can revise a ticket or remove its last history
  // reference while this reader is preparing a response. Pin the WAL snapshot
  // through serialization, including the getters invoked by postMessage. Lazy
  // worker calls must consume the result synchronously inside this snapshot.
  withSnapshot(fn, { lazy = false } = {}) {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN");
    this.#lazySnapshot = this.readOnly && lazy;
    try { return fn(); }
    finally {
      this.#lazySnapshot = false;
      this.db.exec("ROLLBACK");
    }
  }

  businessRevision() {
    if (!this.revisionRead && this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='state_telemetry'").get())
      this.#prepareStateRead();
    return this.revisionRead?.get()?.revision ?? null;
  }

  view() {
    // Read-only projections can share historical records across requests.
    const { business, telemetry, views } = this.#readParts();
    return lazyFields(business, key => {
      const collection = business[key];
      if (!collection || !views || key !== "roles" && !historyCollections.includes(key)) return collection;
      const records = telemetry?.[key];
      const cached = views.get(key);
      if (cached && isDeepStrictEqual(records, cached.records)) return cached.value;
      let value = records ? collection.map((record, index) => ({ ...record, ...records[index] })) : collection;
      if (this.history) value = this.history.open(key, value, true);
      views.set(key, { value, records });
      return value;
    });
  }

  bindings() {
    const row = this.bindingsRead?.get();
    return row ? JSON.parse(row.data) : bindingState(this.view());
  }

  onCommit(listener, businessCollection) {
    const entry = { listener, businessCollection };
    this.#commitListeners.add(entry);
    return () => this.#commitListeners.delete(entry);
  }

  change(fn) {
    let state, result, notify;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.#readParts();
      const draft = stateDraft(previous, this.history);
      state = draft.state;
      result = fn(state);
      const { business, telemetry } = draft.parts();
      if (Array.isArray(business.toolsRepairHistory)) {
        // Pre-index records have no repair ID. SQLite preserves each one with
        // a NULL ID, and the source array disappears in this same transaction.
        for (const item of business.toolsRepairHistory)
          this.repairInsert.run(item.roleId, item.sessionId ?? null, null, item.at, Number(item.ok));
        delete business.toolsRepairHistory;
      }
      const { changed: businessChanged, header, headerChanged, replaced } =
        this.items.write(previous, business, (previous.revision ?? 0) + 1);
      const revision = (previous.revision ?? 0) + Number(businessChanged);
      if (businessChanged) {
        this.history.prune(replaced, business);
        if (headerChanged) this.db.prepare("UPDATE state SET data=? WHERE id=1").run(JSON.stringify(header));
        this.db.prepare("INSERT OR REPLACE INTO state_bindings VALUES(1,?,?)").run(revision, JSON.stringify(bindingState(business)));
      }
      if (businessChanged || !isDeepStrictEqual(telemetry, previous.telemetry))
        this.db.prepare(`INSERT INTO state_telemetry VALUES(1,?,?) ON CONFLICT(id) DO UPDATE
          SET revision=excluded.revision,data=excluded.data`).run(revision, encodeTelemetry(telemetry));
      notify = [...this.#commitListeners].filter(({ businessCollection: key }) =>
        !key || businessChanged && !isDeepStrictEqual(previous.business[key], business[key]));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const { listener } of notify) {
      try { listener(state); } catch (error) { console.error("LingFlow state commit listener:", error.message); }
    }
    return result;
  }
  event(kind, data) {
    this.db
      .prepare("INSERT INTO events(at,kind,data) VALUES(?,?,?)")
      .run(Date.now(), kind, JSON.stringify(data));
  }
  recordToolRepair(roleId, repairId, { sessionId, at, ok }, repeatedFailure) {
    const { changes } = this.repairInsert.run(roleId, sessionId, repairId, at, Number(ok));
    if (changes && !repeatedFailure) this.event("tools-reinstall", { roleId, sessionId, repairId, at, ok });
    return changes > 0;
  }
  toolRepairCounts(roleId, since) {
    return this.repairCounts?.get(roleId, since);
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
    let rejected;
    const apply = (state) => {
      const encoded = canonical(input);
      const old = this.db
        .prepare("SELECT * FROM operations WHERE scope=? AND id=?")
        .get(scope, id);
      if (old) {
        if (old.input !== encoded)
          throw Error("同一 operationId 不能用于不同内容");
        return JSON.parse(old.result);
      }
      const observation = this.scopeActivity.observe(state, scope, id, input);
      rejected = observation?.rejected;
      const result = fn(state);
      rejected = undefined;
      observation?.success(result);
      this.db
        .prepare("INSERT INTO operations VALUES(?,?,?,?)")
        .run(scope, id, encoded, JSON.stringify(result));
      this.event(input.command, { scope, operationId: id });
      return result;
    };
    try { return this.change(apply); }
    catch (error) {
      // A rejected registration creates neither a business change nor an
      // operation receipt. Count it only after the transaction rolled back.
      rejected?.(error);
      throw error;
    }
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
    clearTimeout(this.#idleTimer);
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
