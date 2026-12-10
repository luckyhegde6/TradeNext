/**
 * Golden integration tests for the durable SQLite mirror (v3.39.x, Spec 12).
 *
 * This file does NOT mock "sql.js" — it loads the REAL sql.js WASM runtime, so
 * a genuine SQLite database is created, exported, persisted to disk, uploaded
 * to the Blobs store, and restored from either source. This proves the full
 * snapshot round-trip that the mocked suite in sqlite.test.ts cannot (under
 * that mock, export() returns only a fixed byte buffer and restore always
 * falls through because the mock never answers sqlite_master).
 *
 * Mocked: @/lib/prisma, @/lib/services/leader, @/lib/db-utils — factories
 * mirror lib/__tests__/sqlite.test.ts (keep in sync).
 *
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => {
  const collection = (initial: Record<string, unknown> = {}): Record<string, any> => {
    const c: Record<string, any> = {};
    for (const k of ["where", "orderBy", "limit", "offset", "select", "include", "groupBy"]) {
      c[k] = jest.fn(() => c);
    }
    c.all = jest.fn().mockResolvedValue([]);
    c.first = jest.fn().mockResolvedValue(null);
    c.create = jest.fn().mockResolvedValue({});
    c.createAll = jest.fn().mockResolvedValue([]);
    c.createAndCount = jest.fn().mockResolvedValue(0);
    c.update = jest.fn().mockResolvedValue(null);
    c.updateAll = jest.fn().mockResolvedValue(0);
    c.upsert = jest.fn().mockResolvedValue({});
    c.delete = jest.fn().mockResolvedValue(null);
    c.deleteAll = jest.fn().mockResolvedValue(0);
    c.aggregate = jest.fn().mockResolvedValue({});
    return Object.assign(c, initial);
  };
  const models = {
    DailyRecommendationRun: collection(),
    DailyRecommendationStock: collection(),
    CorporateAction: collection(),
    ChartinkScreener: collection(),
    WorkerStatus: collection(),
    ServerLog: collection(),
    AuditLog: collection(),
    APIRequestLog: collection(),
    CronJob: collection(),
    RecommendationTracker: collection(),
    WorkerTask: collection(),
    Symbol: collection(),
    DailyPrice: collection(),
    ChartinkScreenerResult: collection(),
  };
  const mockPool = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const client = {
    orm: { public: models },
    raw: {
      sql: jest.fn(() => ({
        returnsRow: () => ({ build: () => ({}) }),
        affectedCount: () => ({ build: () => ({}) }),
      })),
    },
    query: jest.fn(() => ({ toArray: async () => [] })),
  };
  return {
    __esModule: true,
    default: client,
    db8: client,
    getPrisma8Pool: () => mockPool,
    dbOpsCounter: { reads: 42, writes: 8, _day: "2026-09-13" },
    getIstDayKey: () => "2026-09-13",
    dbErrorCounts: {
      _day: "2026-09-13",
      counts: { plan_limit: 0, timeout: 0, accelerate_proxy: 0, connection: 0, write_budget: 0, other: 0 },
    },
  };
});

jest.mock("@/lib/services/leader", () => ({
  __esModule: true,
  isLeader: jest.fn().mockResolvedValue(true),
  acquireLeaderLock: jest.fn().mockResolvedValue(true),
  renewLeaderLock: jest.fn().mockResolvedValue(true),
  releaseLeaderLock: jest.fn().mockResolvedValue(undefined),
  getLeaderInfo: jest.fn().mockResolvedValue(null),
  leaderWorkerId: jest.fn((role: string) => `leader-${role}`),
  LEADER_SELF: "unit-test-host",
  LEADER_STALENESS_MS: 10 * 60_000,
  LEADER_HEARTBEAT_MS: 300_000,
}));

jest.mock("@/lib/db-utils", () => {
  const real = jest.requireActual<Record<string, unknown>>("@/lib/db-utils");
  return { ...real, isPlanLimitBreakerOpen: jest.fn().mockReturnValue(false) };
});

import fs from "fs";
import os from "os";
import path from "path";

import {
  ensureSqliteBackup,
  getLivenessHeartbeats,
  getSqliteFallback,
  persistMirrorSnapshot,
  resetSqliteStateForTests,
  runMirrorBlobsRetryForTests,
  setMirrorSnapshotPathForTests,
  uploadMirrorSnapshotToBlobs,
  writeLivenessHeartbeat,
} from "../sqlite";

const SQLITE_MAGIC = Buffer.from([
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
  0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
]);
const MIRROR_BLOBS_KEY = "sqlite-mirror.sqlite";
const nextTick = () => new Promise<void>((r) => setTimeout(r, 10));
const hasMagic = (buf: Buffer) => buf.length >= 16 && buf.subarray(0, 16).equals(SQLITE_MAGIC);

class FakeBlobsStore {
  private readonly map = new Map<string, Uint8Array>();
  readonly getCalls: Array<{ key: string; opts?: { type?: string } }> = [];
  readonly setCalls: Array<{ key: string }> = [];

  async get(key: string, opts?: { type?: string }): Promise<ArrayBuffer | null> {
    this.getCalls.push({ key, opts });
    const bytes = this.map.get(key);
    if (!bytes) return null;
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }

  async set(key: string, blob: Blob): Promise<void> {
    this.setCalls.push({ key });
    this.map.set(key, new Uint8Array(await blob.arrayBuffer()));
  }
}

describe("durable mirror snapshot (golden, real sql.js)", () => {
  let tmpRoot: string;
  let mirrorFile: string;
  let blobs: FakeBlobsStore;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tn-sqlite-mirror-"));
    mirrorFile = path.join(tmpRoot, "sqlite-mirror.sqlite");
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    blobs = new FakeBlobsStore();
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;
  });

  afterEach(() => {
    resetSqliteStateForTests();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });

  /** Fresh boot: initialise the mirror, then settle the fire-and-forget boot-tail upload. */
  async function boot(): Promise<void> {
    await ensureSqliteBackup();
    await nextTick();
  }

  it("persists a real SQLite snapshot to disk and restores it on reboot", async () => {
    await boot();
    await writeLivenessHeartbeat("worker", { role: "worker", alive: true });
    await writeLivenessHeartbeat("cron-daemon", { role: "cron-daemon", phase: "leader" });
    expect(persistMirrorSnapshot()).toBe(true);

    // Real sql.js export → a genuine SQLite header on disk.
    expect(fs.existsSync(mirrorFile)).toBe(true);
    expect(hasMagic(fs.readFileSync(mirrorFile))).toBe(true);

    // Wipe the live (in-memory) state so the reboot MUST be restored from disk.
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;

    await boot();

    const heartbeats = getLivenessHeartbeats();
    expect(heartbeats.some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker")).toBe(true);
    expect(heartbeats.some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:cron-daemon")).toBe(true);
  });

  it("restored database is live: post-restore writes are truncation-safe", async () => {
    await boot();
    await writeLivenessHeartbeat("worker", { role: "worker", trial: "b-pre-restore" });
    expect(persistMirrorSnapshot()).toBe(true);

    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;

    await boot(); // restored from disk (1 worker row) — NOT a fresh database

    await writeLivenessHeartbeat("worker", { role: "worker", trial: "b-post-restore" });
    const worker = getLivenessHeartbeats().find(
      (h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker",
    );
    expect(worker).toBeDefined();
    // INSERT OR REPLACE keeps exactly one worker row — now the post-restore probe.
    expect((worker as Record<string, unknown>).trial).toBe("b-post-restore");
  });

  it("replays SCHEMA_SQL onto a stale snapshot so tables added later exist (v3.43.0 regression)", async () => {
    // THE BUG: the boot path swapped a restored snapshot in AS-IS and only ran
    // the CREATE TABLE statements on the fresh-DB path. The ensure*Columns
    // guards re-add COLUMNS, but nothing re-created missing TABLES — so a
    // snapshot written before a table existed booted without it, and every
    // read of that table threw `no such table`, which the callers swallow into
    // an empty result. Live symptom in the Google Sheets admin console:
    // `dbConfigured: true` (env fallback) with a permanently empty queue.
    //
    // This is a real production hazard, not a test artefact: prod's Blobs
    // snapshot predates any unreleased table, so the first deploy that adds
    // one would boot a mirror that can never see it.
    const initSqlJs = jest.requireActual("sql.js") as unknown as (
      config?: { wasmBinary?: Uint8Array },
    ) => Promise<{
      Database: new (data?: Uint8Array) => {
        run(sql: string, params?: unknown[]): void;
        exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>;
        export(): Uint8Array;
        close(): void;
      };
    }>;
    const wasmBinary = fs.readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm"));
    const SQL = await initSqlJs({ wasmBinary });

    // A snapshot from BEFORE market_cache (v3.39.x) and the Google Sheets
    // config/ledger tables (v3.43.0) existed. Only the two tables
    // parseValidatedMirror requires, so the restore is accepted.
    const stale = new SQL.Database();
    stale.run("CREATE TABLE _backup_meta (key TEXT PRIMARY KEY, value TEXT)");
    stale.run("CREATE TABLE daily_recommendation_run (id TEXT PRIMARY KEY, status TEXT)");
    stale.run("INSERT INTO _backup_meta (key, value) VALUES ('marker', 'keepme')");
    fs.writeFileSync(mirrorFile, Buffer.from(stale.export()));
    stale.close();

    const tableNames = (data: Buffer): string[] =>
      new SQL.Database(data).exec("SELECT name FROM sqlite_master WHERE type='table'")[0].values.map(
        (r) => String(r[0]),
      );

    // Confirm the fixture really is missing them, so a pass can't be vacuous.
    const before = tableNames(fs.readFileSync(mirrorFile));
    expect(before).toEqual(expect.arrayContaining(["_backup_meta", "daily_recommendation_run"]));
    expect(before).not.toContain("market_cache");
    expect(before).not.toContain("google_sheets_config");
    expect(before).not.toContain("google_sheets_ledger");

    await boot(); // restores the stale snapshot from disk

    // Persist the healed mirror and re-open it: this asserts the schema is
    // present AND that it survives the snapshot round-trip back to disk/Blobs
    // (which is what a production cold start reads).
    expect(persistMirrorSnapshot()).toBe(true);
    const after = tableNames(fs.readFileSync(mirrorFile));
    expect(after).toEqual(
      expect.arrayContaining([
        "market_cache",
        "google_sheets_config",
        "google_sheets_ledger",
        // every table SCHEMA_SQL declares must exist, whatever is added later
      ]),
    );

    // The restore must ADD the missing tables, never replace the snapshot:
    // pre-existing data is the whole point of restoring it.
    const reopened = new SQL.Database(fs.readFileSync(mirrorFile));
    const marker = reopened.exec("SELECT value FROM _backup_meta WHERE key = 'marker'")[0].values[0][0];
    expect(String(marker)).toBe("keepme");
    reopened.close();
  });

  it("magic-header-but-not-sqlite file boots fail-open and is rewritten", async () => {
    const junk = Buffer.concat([SQLITE_MAGIC, Buffer.from("not-a-real-sqlite-payload-abcdefghij", "utf8")]);
    fs.writeFileSync(mirrorFile, junk);

    await boot(); // must not throw

    expect(fs.existsSync(mirrorFile)).toBe(true);
    const rewritten = fs.readFileSync(mirrorFile);
    expect(hasMagic(rewritten)).toBe(true);
    expect(rewritten.length).not.toBe(junk.length);
  });

  it("falls back to the Blobs snapshot when the disk file is gone", async () => {
    await boot();
    await writeLivenessHeartbeat("worker", { role: "worker" });
    expect(persistMirrorSnapshot()).toBe(true);

    // Boot's upload predates the heartbeat write — push the latest bytes to
    // Blobs exactly like the 60s ops-persistence tick does every interval.
    await uploadMirrorSnapshotToBlobs(new Uint8Array(fs.readFileSync(mirrorFile)));

    fs.rmSync(mirrorFile, { force: true });
    expect(fs.existsSync(mirrorFile)).toBe(false);

    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;

    await boot(); // disk miss → Blobs download → restored database

    expect(
      blobs.getCalls.some(
        (c) => c.key === MIRROR_BLOBS_KEY && (c.opts as { type?: string } | undefined)?.type === "arrayBuffer",
      ),
    ).toBe(true);
    expect(blobs.setCalls.length).toBeGreaterThan(0);
    expect(
      getLivenessHeartbeats().some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker"),
    ).toBe(true);
  });

  it("Blobs upload is digest-gated: identical bytes skip, changed bytes re-upload", async () => {
    await boot();
    const setsAfterBoot = blobs.setCalls.length;

    const diskBytes = new Uint8Array(fs.readFileSync(mirrorFile));
    await uploadMirrorSnapshotToBlobs(diskBytes); // same digest as the boot upload → skip
    expect(blobs.setCalls.length).toBe(setsAfterBoot);

    const changed = new Uint8Array([...Buffer.from(diskBytes), 0x01, 0x02, 0x03]);
    await uploadMirrorSnapshotToBlobs(changed);
    expect(blobs.setCalls.length).toBe(setsAfterBoot + 1);

    await uploadMirrorSnapshotToBlobs(changed); // repeat → skip
    expect(blobs.setCalls.length).toBe(setsAfterBoot + 1);
  });

  it("concurrent identical uploads collapse to ONE store.set (race guard; prod 2026-10-17 05:07:47)", async () => {
    await boot();
    const setsAfterBoot = blobs.setCalls.length;
    const diskBytes = new Uint8Array(fs.readFileSync(mirrorFile));

    // Changed content so the digest gate alone cannot absorb the burst: three
    // simultaneous fire-and-forget callers — the exact prod shape where boot
    // hydration + sync-complete + predeploy preserve fired in the same second
    // and each one passed the digest check before the first recorded success,
    // uploading 16 MB × 3.
    const fresh = new Uint8Array([...Buffer.from(diskBytes), 0x0a, 0x0b]);
    await Promise.all([
      uploadMirrorSnapshotToBlobs(fresh),
      uploadMirrorSnapshotToBlobs(fresh),
      uploadMirrorSnapshotToBlobs(fresh),
    ]);
    expect(blobs.setCalls.length).toBe(setsAfterBoot + 1);

    // Differing payloads in one burst are serialized, never dropped: each
    // unique payload uploads exactly once and the LAST caller's bytes win the
    // stored snapshot (no stale overwrite from a racing earlier caller).
    const a = new Uint8Array([...Buffer.from(diskBytes), 0x0c]);
    const b = new Uint8Array([...Buffer.from(diskBytes), 0x0c, 0x0d]);
    await Promise.all([uploadMirrorSnapshotToBlobs(a), uploadMirrorSnapshotToBlobs(b)]);
    expect(blobs.setCalls.length).toBe(setsAfterBoot + 3);

    const final = await blobs.get(MIRROR_BLOBS_KEY);
    expect(final).not.toBeNull();
    expect(new Uint8Array(final as ArrayBuffer)).toEqual(b);
  });

  it("fresh boot (no snapshot anywhere) creates a real mirror file", async () => {
    await boot();
    expect(fs.existsSync(mirrorFile)).toBe(true);
    expect(hasMagic(fs.readFileSync(mirrorFile))).toBe(true);
  });

  it("deferred Blobs retry recovers the mirror on a snapshot-less hold boot (v3.40.1)", async () => {
    // Boot 1 (healthy instance): real snapshot with live data → Blobs store.
    await boot();
    await writeLivenessHeartbeat("worker", { role: "worker" });
    expect(persistMirrorSnapshot()).toBe(true);
    await uploadMirrorSnapshotToBlobs(new Uint8Array(fs.readFileSync(mirrorFile)));
    const snapshotSets = blobs.setCalls.length;
    expect(snapshotSets).toBeGreaterThan(0);

    // Simulate a cold start: durable disk is gone AND at boot the Netlify Blobs
    // context does not exist yet (boot runs before the first request). The
    // getStore() attempt fails → negative memo (v3.40.1: failedAt, not null).
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    fs.rmSync(mirrorFile, { force: true });
    expect(fs.existsSync(mirrorFile)).toBe(false);
    delete (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore;
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStoreFailedAt = 0;

    await boot(); // fresh schema — the disk+Blobs snapshot is unreachable at boot
    expect(getLivenessHeartbeats().some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker")).toBe(false);

    // First request arrives → Netlify adapter injects the Blobs context → the
    // close-in-time retry (30s post-boot) can now reach the snapshot.
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;
    await runMirrorBlobsRetryForTests();

    expect(
      blobs.getCalls.some(
        (c) => c.key === MIRROR_BLOBS_KEY && (c.opts as { type?: string } | undefined)?.type === "arrayBuffer",
      ),
    ).toBe(true);
    // The live mirror now holds the snapshot's data (worker heartbeat came back).
    expect(
      getLivenessHeartbeats().some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker"),
    ).toBe(true);
    // The swapped-in mirror is persisted and re-uploaded (digest differs from
    // the fresh empty schema boot upload).
    expect(fs.existsSync(mirrorFile)).toBe(true);
    expect(hasMagic(fs.readFileSync(mirrorFile))).toBe(true);
    expect(blobs.setCalls.length).toBeGreaterThan(snapshotSets);
  });

  it("deferred Blobs retry skips when the live mirror already has data (v3.40.1)", async () => {
    // Boot 1 (healthy instance): snapshot with data → Blobs store.
    await boot();
    await writeLivenessHeartbeat("worker", { role: "worker" });
    expect(persistMirrorSnapshot()).toBe(true);
    await uploadMirrorSnapshotToBlobs(new Uint8Array(fs.readFileSync(mirrorFile)));

    // Cold start: no durable disk, no Blobs context at boot → fresh schema.
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    fs.rmSync(mirrorFile, { force: true });
    delete (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore;
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStoreFailedAt = 0;

    await boot();

    // A HEALTHY boot sync from Prisma would have pulled rows into the live
    // mirror by the time the deferred retry fires — simulate that (market cache
    // row written to the live DB before the retry).
    getSqliteFallback()?.upsertMarketCache({
      cacheKey: "deferred-skip-probe",
      dataType: "gridData",
      data: { symbol: "RELIANCE", price: 100 },
      recordCount: 1,
    });

    // First request arrives → context injected → retry fires. Record the get
    // count first: boot 1 already probed Blobs (restore on a missing disk), so
    // the skip must add NO new download attempt.
    const getsBeforeRetry = blobs.getCalls.length;
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;
    await runMirrorBlobsRetryForTests();

    // Live mirror kept its own (newer) data — the snapshot must NOT have been
    // swapped in, and no download should have been attempted.
    expect(blobs.getCalls.length).toBe(getsBeforeRetry);
    expect(
      getSqliteFallback()?.getMarketCache("deferred-skip-probe") ?? null,
    ).not.toBeNull();
    // The snapshot's heartbeat was never merged in.
    expect(
      getLivenessHeartbeats().some((h) => (h as Record<string, unknown>).key === "liveness_heartbeat:worker"),
    ).toBe(false);
  });
});

describe("getRecommendationRuns (Spec 01 — History fallback read)", () => {
  let tmpRoot: string;
  let mirrorFile: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tn-sqlite-runs-"));
    mirrorFile = path.join(tmpRoot, "sqlite-mirror.sqlite");
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = new FakeBlobsStore();
  });

  afterEach(() => {
    resetSqliteStateForTests();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });

  async function boot(): Promise<void> {
    await ensureSqliteBackup();
    await nextTick();
  }

  it("returns runs newest-first with camelCase rehydration, excluding empty + non-listed runs", async () => {
    await boot();
    const fb = getSqliteFallback();
    fb?.upsertDailyRecommendationRun({
      id: "run-1", runDate: "2026-09-20T04:30:00.000Z", status: "completed",
      totalStocks: 5, uniqueStocks: 3, aiProcessed: 3, aiFailed: 0,
    });
    // Empty run (unique_stocks 0) — must be excluded, mirroring r."uniqueStocks" > 0.
    fb?.upsertDailyRecommendationRun({
      id: "run-2", runDate: "2026-09-21T04:30:00.000Z", status: "failed",
      totalStocks: 5, uniqueStocks: 0,
    });
    fb?.upsertDailyRecommendationRun({
      id: "run-3", runDate: "2026-09-22T04:30:00.000Z", status: "completed",
      totalStocks: 2, uniqueStocks: 2,
    });
    // Live run — excluded when the caller restricts to completed/failed.
    fb?.upsertDailyRecommendationRun({
      id: "run-4", runDate: "2026-09-23T04:30:00.000Z", status: "running",
      totalStocks: 4, uniqueStocks: 4,
    });

    const runs = fb?.getRecommendationRuns({ status: ["completed", "failed"], limit: 10 }) ?? [];
    expect(runs.map((r) => (r as Record<string, unknown>).id)).toEqual(["run-3", "run-1"]);

    const r3 = runs[0] as Record<string, unknown>;
    expect(r3.runDate).toBeInstanceOf(Date);
    expect((r3.runDate as Date).toISOString()).toBe("2026-09-22T04:30:00.000Z");
    expect(r3.uniqueStocks).toBe(2);
    expect(r3.status).toBe("completed");
  });

  it("respects the limit bound (newest first)", async () => {
    await boot();
    const fb = getSqliteFallback();
    fb?.upsertDailyRecommendationRun({
      id: "r1", runDate: "2026-09-20T04:30:00.000Z", status: "completed", uniqueStocks: 1,
    });
    fb?.upsertDailyRecommendationRun({
      id: "r2", runDate: "2026-09-21T04:30:00.000Z", status: "completed", uniqueStocks: 1,
    });

    expect(fb?.getRecommendationRuns({ limit: 1 }).map((r) => (r as Record<string, unknown>).id)).toEqual(["r2"]);
    expect(fb?.getRecommendationRuns({ limit: 50 }).map((r) => (r as Record<string, unknown>).id)).toEqual(["r2", "r1"]);
  });

  it("never throws and returns null fallback when the mirror is unavailable", () => {
    resetSqliteStateForTests();
    // Uninitialized layer → getSqliteFallback() is null; callers treat null as
    // "mirror not ready" and rethrow the original upstream failure.
    expect(getSqliteFallback()).toBeNull();
  });
});

describe("getSwingSignalSymbols (Spec 35, real sql.js)", () => {
  let tmpRoot: string;
  let mirrorFile: string;
  let blobs: FakeBlobsStore;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tn-sqlite-swing-symbols-"));
    mirrorFile = path.join(tmpRoot, "sqlite-mirror.sqlite");
    resetSqliteStateForTests();
    setMirrorSnapshotPathForTests(mirrorFile);
    blobs = new FakeBlobsStore();
    (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = blobs;
  });

  afterEach(() => {
    resetSqliteStateForTests();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });

  it("returns DISTINCT upper-cased symbols across swing jobs", async () => {
    await ensureSqliteBackup();
    const fb = getSqliteFallback();
    const sw = (id: string, jobId: string, symbol: string) =>
      fb?.upsertSwingSignal({ id, jobId, symbol, price: 10 });
    // Same symbol re-flagged in two jobs → deduped; lower-case input → upper-cased.
    sw("s1", "job-a", "reliance");
    sw("s2", "job-b", "RELIANCE");
    sw("s3", "job-a", "tcs");
    sw("s4", "job-b", "VEDPOWER");

    const symbols = fb?.getSwingSignalSymbols(100) ?? [];
    expect(symbols).toEqual(["RELIANCE", "TCS", "VEDPOWER"]);
  });

  it("respects the limit bound and tolerates a missing signal", async () => {
    await ensureSqliteBackup();
    const fb = getSqliteFallback();
    fb?.upsertSwingSignal({ id: "s1", jobId: "job-a", symbol: "AAA" });
    fb?.upsertSwingSignal({ id: "s2", jobId: "job-a", symbol: "BBB" });
    fb?.upsertSwingSignal({ id: "s3", jobId: "job-a", symbol: "CCC" });

    expect(fb?.getSwingSignalSymbols(2)).toEqual(["AAA", "BBB"]);
    expect(fb?.getSwingSignalSymbols(0)).toEqual(["AAA"]); // cap clamps 0 → 1 (never a runaway unbounded query)
  });

  it("returns [] when the mirror is not ready (never throws)", () => {
    resetSqliteStateForTests();
    // Uninitialized layer → getSqliteFallback() is null; resolveSyncScope
    // guards with ?. and `?? []` so a cold mirror degrades to NIFTY-50-only.
    expect(getSqliteFallback()).toBeNull();
  });
});
