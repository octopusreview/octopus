import { mock } from "bun:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { collectSource, encodeSource } from "../../signup-source";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
assert.match(url.pathname.slice(1), /(^|[-_])test($|[-_])/);
const databaseName = `signup_source_test_${randomUUID().replaceAll("-", "")}`;
const admin = new Client({ connectionString: url.toString() });
await admin.connect();
let db: Client | undefined;
let prisma: (typeof import("@octopus/db"))["prisma"] | undefined;
try {
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  url.pathname = `/${databaseName}`;
  db = new Client({ connectionString: url.toString() });
  await db.connect();
  await db.query('CREATE TABLE users (id TEXT PRIMARY KEY, "createdAt" TIMESTAMP(3) NOT NULL)');
  await db.query(await readFile(new URL("../../../../../packages/db/prisma/migrations/20261214120000_signup_sources/migration.sql", import.meta.url), "utf8"));
  await db.query('INSERT INTO users (id, "createdAt") VALUES ($1, $2), ($3, $4)', ["new", new Date(Date.now() - 59 * 60_000), "old", new Date(Date.now() - 61 * 60_000)]);
  // Populate both relations so the plans reflect index behavior at useful scale.
  await db.query(`INSERT INTO users (id, "createdAt") SELECT 'scale-user-' || i, now() FROM generate_series(1, 100000) AS i`);
  await db.query(`INSERT INTO signup_sources ("userId", "entryPath", "captureRoute") SELECT 'scale-user-' || i, '/', 'url' FROM generate_series(1, 80000) AS i`);
  await db.query('ANALYZE users; ANALYZE signup_sources');
  const statements: { text: string; values: unknown[] }[] = [];
  const originalQuery = Client.prototype.query;
  Object.defineProperty(Client.prototype, "query", { configurable: true, writable: true, value: function (this: Client, ...args: unknown[]) {
    const query = args[0];
    if (query && typeof query === "object" && "text" in query && "values" in query) {
      const config = query as { text: string; values: unknown[] };
      statements.push({ text: config.text, values: config.values });
    }
    return Reflect.apply(originalQuery, this, args);
  } });
  process.env.DATABASE_URL = url.toString();
  process.env.BETTER_AUTH_URL = "https://octopus-review.ai";
  process.env.OCTOPUS_SELF_HOSTED = "false";
  process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
  process.env.SIGNUP_SOURCE_CAPTURE_DISABLED = "false";
  let userId = "new";
  mock.module("server-only", () => ({}));
  mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: userId } }) } } }));
  ({ prisma } = await import("@octopus/db"));
  const { GET } = await import("../../../app/api/signup-source/claim/route");
  const source = collectSource(new URL("https://octopus-review.ai/?utm_source=first"), "");
  const call = (value: typeof source) => GET(new Request(`https://octopus-review.ai/api/signup-source/claim?${new URLSearchParams({ src: encodeSource(value), next: "/dashboard" })}`));
  assert.equal((await call(source)).status, 302);
  await call({ ...source, source: "second" });
  const lookup = statements.find(q => /^SELECT /i.test(q.text) && q.text.includes('"public"."users"'));
  const insert = statements.find(q => /^INSERT /i.test(q.text) && q.text.includes('"public"."signup_sources"'));
  assert.ok(lookup, "Prisma user lookup was not captured");
  assert.ok(insert, "Prisma insert was not captured");
  assert.match(insert.text, /ON CONFLICT DO NOTHING/i);
  // Close Prisma's idle pool and flush fixture counters before resetting them,
  // leaving the EXPLAIN insert as the sole measured source-table access.
  await prisma.$disconnect();
  await db.query("SELECT pg_stat_force_next_flush()");
  await db.query("SELECT pg_stat_reset_single_table_counters('signup_sources'::regclass)");
  for (const [label, statement] of [["users lookup", lookup], ["signup_sources conflict insert", insert]] as const) {
    const result = await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.text}`, statement.values);
    const plan = result.rows[0]["QUERY PLAN"][0];
    const nodes: Record<string, unknown>[] = [];
    function walk(node: Record<string, unknown>) {
      nodes.push(node);
      for (const child of (node.Plans as Record<string, unknown>[] | undefined) ?? []) walk(child);
    }
    walk(plan.Plan);
    assert.ok(!nodes.some(node => node["Node Type"] === "Seq Scan"), `${label} used a sequential scan`);
    if (label === "users lookup") assert.ok(nodes.some(node => node["Index Name"] === "users_pkey"), "user lookup did not use users_pkey");
    else {
      assert.equal(plan.Plan["Conflict Resolution"], "NOTHING");
      assert.equal(plan.Plan["Conflicting Tuples"], 1);
    }
    console.log(`CLAIM PLAN ${label}: ${JSON.stringify(plan)}`);
  }
  await db.query("SELECT pg_stat_force_next_flush(); SELECT pg_stat_clear_snapshot()");
  const stats = await db.query("SELECT s.idx_scan, s.idx_tup_read, i.indisprimary FROM pg_stat_all_indexes s JOIN pg_index i ON i.indexrelid=s.indexrelid WHERE s.indexrelid='signup_sources_pkey'::regclass");
  assert.equal(stats.rows[0].indisprimary, true);
  assert.ok(BigInt(stats.rows[0].idx_scan) >= 1n, "conflict insert did not scan signup_sources_pkey");
  assert.ok(BigInt(stats.rows[0].idx_tup_read) >= 1n, "conflict insert did not read the existing primary-key entry");
  console.log(`CLAIM INSERT PRIMARY INDEX STATISTICS ${JSON.stringify(stats.rows[0])}`);
  assert.equal((await db.query('SELECT source FROM signup_sources WHERE "userId"=$1', ["new"])).rows[0].source, "first");
  await assert.rejects(db.query('UPDATE signup_sources SET "captureRoute"=$1 WHERE "userId"=$2', ["invalid", "new"]));
  userId = "old";
  const previousStatementCount = statements.length;
  await call(source);
  assert.ok(statements.slice(previousStatementCount).some(q => q.text.includes('"public"."users"') && q.values.includes("old")), "old account lookup did not run");
  assert.equal((await db.query('SELECT count(*)::int AS count FROM signup_sources WHERE "userId"=$1', ["old"])).rows[0].count, 0);
  await db.query('DELETE FROM users WHERE id=$1', ["new"]);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM signup_sources WHERE "userId"=$1', ["new"])).rows[0].count, 0);
} finally {
  await prisma?.$disconnect();
  await db?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  await admin.end();
}
