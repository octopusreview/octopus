import { mock } from "bun:test";
import assert from "node:assert/strict";

// A stand-in Qdrant that holds docs sections and applies the two filter shapes a clear can send.
type Filter = { must?: { key: string; match: { any: string[] } }[]; must_not?: { is_empty: { key: string } }[] };
let stored = ["landing", "cli", "cli/ai-agents", "choosing-a-model", "octopusignore", "mergwellignore"].map((page, id) => ({ id, payload: { page } as Record<string, string> }));
const matches = (payload: Record<string, string>, filter: Filter) =>
  (filter.must ?? []).every((c) => c.match.any.includes(payload[c.key])) &&
  (filter.must_not ?? []).every((c) => payload[c.is_empty.key] !== undefined);
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/") return Response.json({ version: "1.18.0" });
  if (path.endsWith("/points/delete")) {
    const { filter } = await request.json() as { filter: Filter };
    stored = stored.filter((point) => !matches(point.payload, filter));
  }
  return Response.json({ result: { status: "completed" }, status: "ok" });
} });
process.env.QDRANT_URL = server.url.toString();
process.env.QDRANT_API_KEY = "";
mock.module("server-only", () => ({}));
try {
  const { deleteAllDocsChunks } = await import("@/lib/qdrant");
  await deleteAllDocsChunks();
  assert.deepEqual(stored.map((point) => point.payload.page), []);
} finally {
  server.stop(true);
}
