import "server-only";
import type { RepositoryIndexOwner } from "@/lib/repository-index-storage";
import { createHash } from "crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { QdrantClient, QdrantClientTimeoutError } from "@qdrant/js-client-rest";
import { generateSparseVector } from "@/lib/sparse-vector";
import { getEmbedConfig } from "@/lib/embed-config";
import { safeErrorDetails } from "@/lib/provider-failure";
import { prisma } from "@octopus/db";

// Qdrant point IDs must be uint or UUID. Existing UUID inputs pass through
// unchanged (so callers using crypto.randomUUID() are unaffected); non-UUID
// strings (e.g. Prisma CUIDs) are mapped deterministically into a UUIDv5-shaped
// string.
function toQdrantId(id: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id;
  }
  const h = createHash("sha1").update(id).digest("hex");
  const v = (0x50 | (parseInt(h.slice(12, 14), 16) & 0x0f)).toString(16).padStart(2, "0");
  const r = (0x80 | (parseInt(h.slice(16, 18), 16) & 0x3f)).toString(16).padStart(2, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${v}${h.slice(14, 16)}-${r}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// Strip lone UTF-16 surrogates (invalid Unicode). Qdrant's JSON parser rejects
// them with "Format error in JSON body: lone leading surrogate in hex escape",
// which has caused indexing to fail for repos containing files with broken
// encodings (e.g. truncated multibyte sequences, mis-decoded binaries).
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function sanitizeString(s: string): string {
  return s.replace(LONE_SURROGATE_RE, "�");
}
function sanitizePayloadValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeString(value);
  if (Array.isArray(value)) return value.map(sanitizePayloadValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizePayloadValue(v);
    }
    return out;
  }
  return value;
}
function sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
  return sanitizePayloadValue(payload) as Record<string, unknown>;
}

// Resolve a point's Qdrant id and, when the original id had to be transformed,
// preserve it in payload.originalId so the caller's id is recoverable on read.
// UUID inputs pass through with payload unchanged. Payload strings are
// sanitized to strip lone UTF-16 surrogates that Qdrant's JSON parser rejects.
function applyQdrantId(
  id: string,
  payload: Record<string, unknown>,
): { id: string; payload: Record<string, unknown> } {
  const qid = toQdrantId(id);
  const safePayload = sanitizePayload(payload);
  if (qid === id) return { id: qid, payload: safePayload };
  return { id: qid, payload: { ...safePayload, originalId: id } };
}

function isSparseVectorError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const errorData = typeof error === "object" && error !== null && "data" in error ? JSON.stringify((error as Record<string, unknown>).data) : "";
  const combined = `${message} ${errorData}`;
  return combined.includes("named vector") || combined.includes("sparse") || combined.includes("Wrong input") || combined.includes("Not existing vector name") || combined.includes("Bad Request");
}

function isTransientError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const cause = error instanceof Error && "cause" in error
    ? (error as Error & { cause?: unknown }).cause
    : undefined;
  const code = cause && typeof cause === "object" && cause !== null && "code" in cause
    ? String((cause as { code?: unknown }).code).toUpperCase()
    : "";
  if (["EPIPE", "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_SOCKET"].includes(code)) return true;
  return message.includes("fetch failed")
    || message.includes("socket hang up")
    || message.includes("network socket disconnected")
    || message.includes("other side closed");
}

async function withQdrantRetry<T>(fn: () => Promise<T>, label: string, signal?: AbortSignal, maxAttempts = 4): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted();
    try {
      const result = await fn();
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
      if (!isTransientError(error) || attempt === maxAttempts) throw error;
      const delay = Math.min(500 * 2 ** (attempt - 1), 4000);
      console.warn(`[qdrant] ${label} transient failure (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms:`, safeErrorDetails(error));
      try {
        await sleep(delay, undefined, { signal });
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
    }
  }
  throw lastError;
}

const COLLECTION_NAME = "code_chunks";
// Dense-vector dim resolved from env via getEmbedConfig() (default 3072 for
// text-embedding-3-large) so self-hosters can swap to Ollama embeddings (eg.
// 768 for nomic-embed-text) without source edits. Resolved once at module
// load; changing MERGWELL_EMBED_DIM after collections exist requires recreating
// them, since different models produce non-comparable vectors.
const VECTOR_SIZE = getEmbedConfig().dim;
/**
 * The dim used for dense vectors in EVERY collection this module creates —
 * code_chunks, knowledge, review, chat, diagram, feedback, docs. They all
 * pass `size: VECTOR_SIZE` to `createCollection`, so a single output dim
 * from the embeddings layer is correct for all of them.
 *
 * Exported so the embeddings layer can assert returned vectors match the
 * collection dim. If an org overrides `embedModelId` to a model with a
 * different native dim (e.g. `text-embedding-3-small` at 1536) the
 * embeddings layer detects the mismatch and throws an actionable error
 * instead of letting Qdrant 400 at upsert time with a cryptic "vector dim
 * mismatch" minutes after the LLM bill has been paid.
 *
 * If a future collection ever uses a different dim, decouple this constant
 * from VECTOR_SIZE and have the embeddings layer accept the expected dim
 * as an argument instead.
 */
export const QDRANT_DENSE_VECTOR_SIZE = VECTOR_SIZE;
const SPARSE_VECTOR_NAME = "sparse";

let client: QdrantClient | null = null;
let cancellableClient: QdrantClient | null = null;

export function getQdrantClient(): QdrantClient {
  if (!client) {
    client = new QdrantClient({
      url: process.env.QDRANT_URL!,
      apiKey: process.env.QDRANT_API_KEY || undefined,
    });
  }
  return client;
}

export async function ensureCollection(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const qdrant = getQdrantClient();
  let collections: Awaited<ReturnType<QdrantClient["getCollections"]>>;
  if (signal) {
    // The SDK timeout middleware replaces request signals, so enforce its default timeout on this client ourselves.
    cancellableClient ??= new QdrantClient({ url: process.env.QDRANT_URL!, apiKey: process.env.QDRANT_API_KEY || undefined, timeout: Infinity, checkCompatibility: false });
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 300_000);
    try {
      const response = await cancellableClient.api().getCollections({}, { signal: AbortSignal.any([signal, timeout.signal]) });
      if (!response.data.result) throw new Error("Result came uninitialized");
      collections = response.data.result;
    } catch (error) {
      signal.throwIfAborted();
      if (timeout.signal.aborted && error instanceof Error && error.name === "AbortError") throw new QdrantClientTimeoutError(error.message);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  } else {
    collections = await qdrant.getCollections();
  }
  signal?.throwIfAborted();
  const exists = collections.collections.some(
    (c) => c.name === COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(COLLECTION_NAME, {
      vectors: { "": { size: VECTOR_SIZE, distance: "Cosine" } },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(COLLECTION_NAME, {
      field_name: "repoId",
      field_schema: "keyword",
    });
  } else {
    // Add sparse vector config to existing collection
    try {
      await qdrant.updateCollection(COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }
}

export async function upsertChunks(
  points: {
    id: string;
    vector: number[];
    payload: Record<string, unknown>;
    sparseVector?: { indices: number[]; values: number[] };
  }[],
  owner: RepositoryIndexOwner,
) {
  const { getRepositoryIndexGeneration, repositoryCodeStorageId } = await import("@/lib/repository-index-storage");
  if (points.some(point => point.payload.repoId !== owner.repoId)) throw new Error("Index points must belong to the claimed repository");
  // createEmbeddings returns [] for points whose org is over its spend limit;
  // qdrant rejects dim=0 dense vectors, so drop those points before sending.
  const originalCount = points.length;
  points = points.filter((p) => p.vector.length > 0);
  if (points.length === 0) {
    if (originalCount > 0) console.warn(`[qdrant] upsertChunks: all ${originalCount} points had empty vectors, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  // Qdrant accepts max 100 points per request
  for (let i = 0; i < points.length; i += 100) {
    const generation = await getRepositoryIndexGeneration(owner);
    const slice = points.slice(i, i + 100).map((p) => ({
      id: toQdrantId(JSON.stringify([owner.repoId, generation, p.id])),
      payload: sanitizePayload({
        ...p.payload, repoId: repositoryCodeStorageId(owner.repoId, generation),
        logicalRepoId: owner.repoId, originalId: p.id, indexGeneration: generation,
      }),
      vector: p.vector, sparseVector: p.sparseVector,
    }));
    const batch = slice.map((p) => ({
      id: p.id,
      vector: p.sparseVector
        ? { "": p.vector, [SPARSE_VECTOR_NAME]: p.sparseVector }
        : p.vector,
      payload: p.payload,
    }));
    try {
      await withQdrantRetry(() => qdrant.upsert(COLLECTION_NAME, { points: batch, wait: true }), `upsert ${COLLECTION_NAME}`, owner.signal);
    } catch (error) {
      owner.signal?.throwIfAborted();
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only upsert", { collection: COLLECTION_NAME, error: safeErrorDetails(error) });
      const denseBatch = slice.map((p) => ({
        id: p.id,
        vector: p.vector,
        payload: p.payload,
      }));
      await withQdrantRetry(() => qdrant.upsert(COLLECTION_NAME, { points: denseBatch, wait: true }), `upsert ${COLLECTION_NAME} dense`, owner.signal);
    }
  }
}

export async function deleteRepoFileChunks(owner: RepositoryIndexOwner, filePaths: string[]) {
  if (filePaths.length === 0) return;
  const { getRepositoryIndexGeneration, repositoryCodeFilter } = await import("@/lib/repository-index-storage");
  const generation = await getRepositoryIndexGeneration(owner);
  await getQdrantClient().delete(COLLECTION_NAME, {
    wait: true,
    filter: { must: [
      repositoryCodeFilter(owner.repoId, generation),
      { key: "filePath", match: { any: filePaths } },
    ] },
  });
}

export async function getRepoChunks(
  repoId: string,
  limit = 50,
): Promise<string[]> {
  const { getActiveRepositoryCodeFilter } = await import("@/lib/repository-index-storage");
  const filter = await getActiveRepositoryCodeFilter([repoId]);
  if (!filter) return [];
  const qdrant = getQdrantClient();
  const result = await qdrant.scroll(COLLECTION_NAME, {
    filter,
    limit,
    with_payload: true,
    with_vector: false,
  });

  return result.points
    .map((p) => (p.payload?.text as string) ?? "")
    .filter(Boolean);
}

export async function searchSimilarChunks(
  repoId: string,
  queryVector: number[],
  limit = 20,
  queryText?: string,
): Promise<{ filePath: string; text: string; startLine: number; endLine: number; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  const { getActiveRepositoryCodeFilter } = await import("@/lib/repository-index-storage");
  const filter = await getActiveRepositoryCodeFilter([repoId]);
  if (!filter) return [];

  let points: { payload?: Record<string, unknown> | null; score: number }[];

  if (queryText) {
    try {
      const sparseQuery = generateSparseVector(queryText);
      const result = await qdrant.query(COLLECTION_NAME, {
        prefetch: [
          { query: queryVector, limit: limit * 2, filter },
          { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
        ],
        query: { fusion: "rrf" },
        limit,
        with_payload: true,
      });
      points = result.points;
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only search", { collection: COLLECTION_NAME, error: safeErrorDetails(error) });
      points = await qdrant.search(COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }
  } else {
    points = await qdrant.search(COLLECTION_NAME, {
      vector: queryVector,
      filter,
      limit,
      with_payload: true,
    });
  }

  return points.map((point) => ({
    filePath: (point.payload?.filePath as string) ?? "",
    text: (point.payload?.text as string) ?? "",
    startLine: (point.payload?.startLine as number) ?? 0,
    endLine: (point.payload?.endLine as number) ?? 0,
    score: point.score,
  }));
}

export async function searchCodeChunksAcrossRepos(
  repoIds: string[],
  queryVector: number[],
  limit = 20,
  queryText?: string,
): Promise<{ filePath: string; text: string; startLine: number; endLine: number; repoId: string; score: number }[]> {
  if (repoIds.length === 0) return [];
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  const { getActiveRepositoryCodeFilter } = await import("@/lib/repository-index-storage");
  const filter = await getActiveRepositoryCodeFilter(repoIds);
  if (!filter) return [];

  let points: { payload?: Record<string, unknown> | null; score: number }[];

  if (queryText) {
    try {
      const sparseQuery = generateSparseVector(queryText);
      const result = await qdrant.query(COLLECTION_NAME, {
        prefetch: [
          { query: queryVector, limit: limit * 2, filter },
          { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
        ],
        query: { fusion: "rrf" },
        limit,
        with_payload: true,
      });
      points = result.points;
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only search", { collection: COLLECTION_NAME, error: safeErrorDetails(error) });
      points = await qdrant.search(COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }
  } else {
    points = await qdrant.search(COLLECTION_NAME, {
      vector: queryVector,
      filter,
      limit,
      with_payload: true,
    });
  }

  return points.map((point) => ({
    filePath: (point.payload?.filePath as string) ?? "",
    text: (point.payload?.text as string) ?? "",
    startLine: (point.payload?.startLine as number) ?? 0,
    endLine: (point.payload?.endLine as number) ?? 0,
    repoId: ((point.payload?.logicalRepoId ?? point.payload?.repoId) as string) ?? "",
    score: point.score,
  }));
}

export { COLLECTION_NAME };

// --- Knowledge Chunks ---

const KNOWLEDGE_COLLECTION_NAME = "knowledge_chunks";

export async function ensureKnowledgeCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === KNOWLEDGE_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(KNOWLEDGE_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(KNOWLEDGE_COLLECTION_NAME, {
      field_name: "orgId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(KNOWLEDGE_COLLECTION_NAME, {
      field_name: "documentId",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(KNOWLEDGE_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }
}

export async function upsertKnowledgeChunks(
  points: {
    id: string;
    vector: number[];
    payload: Record<string, unknown>;
    sparseVector?: { indices: number[]; values: number[] };
  }[],
) {
  // createEmbeddings returns [] for points whose org is over its spend limit;
  // qdrant rejects dim=0 dense vectors, so drop those points before sending.
  const originalCount = points.length;
  points = points.filter((p) => p.vector.length > 0);
  if (points.length === 0) {
    if (originalCount > 0) console.warn(`[qdrant] upsertKnowledgeChunks: all ${originalCount} points had empty vectors, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  for (let i = 0; i < points.length; i += 100) {
    const slice = points.slice(i, i + 100).map((p) => ({ ...applyQdrantId(p.id, p.payload), vector: p.vector, sparseVector: p.sparseVector }));
    const batch = slice.map((p) => ({
      id: p.id,
      vector: p.sparseVector
        ? { "": p.vector, [SPARSE_VECTOR_NAME]: p.sparseVector }
        : p.vector,
      payload: p.payload,
    }));
    try {
      await withQdrantRetry(() => qdrant.upsert(KNOWLEDGE_COLLECTION_NAME, { points: batch }), `upsert ${KNOWLEDGE_COLLECTION_NAME}`);
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only upsert", { collection: KNOWLEDGE_COLLECTION_NAME, error: safeErrorDetails(error) });
      const denseBatch = slice.map((p) => ({
        id: p.id,
        vector: p.vector,
        payload: p.payload,
      }));
      await withQdrantRetry(() => qdrant.upsert(KNOWLEDGE_COLLECTION_NAME, { points: denseBatch }), `upsert ${KNOWLEDGE_COLLECTION_NAME} dense`);
    }
  }
}

export async function deleteKnowledgeDocumentChunks(documentId: string) {
  const qdrant = getQdrantClient();
  await qdrant.delete(KNOWLEDGE_COLLECTION_NAME, {
    filter: {
      must: [{ key: "documentId", match: { value: documentId } }],
    },
  });
}

export async function countKnowledgeDocumentChunks(documentId: string): Promise<number> {
  const result = await getQdrantClient().count(KNOWLEDGE_COLLECTION_NAME, {
    filter: { must: [{ key: "documentId", match: { value: documentId } }] },
    exact: true,
  });
  return result.count;
}

export async function searchKnowledgeChunks(
  orgId: string,
  queryVector: number[],
  limit = 10,
  queryText?: string,
): Promise<{ title: string; text: string; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  const filter = { must: [{ key: "orgId", match: { value: orgId } }] };

  let points: { payload?: Record<string, unknown> | null; score: number }[];

  if (queryText) {
    try {
      const sparseQuery = generateSparseVector(queryText);
      const result = await qdrant.query(KNOWLEDGE_COLLECTION_NAME, {
        prefetch: [
          { query: queryVector, limit: limit * 2, filter },
          { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
        ],
        query: { fusion: "rrf" },
        limit,
        with_payload: true,
      });
      points = result.points;
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only search", { collection: KNOWLEDGE_COLLECTION_NAME, error: safeErrorDetails(error) });
      points = await qdrant.search(KNOWLEDGE_COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }
  } else {
    points = await qdrant.search(KNOWLEDGE_COLLECTION_NAME, {
      vector: queryVector,
      filter,
      limit,
      with_payload: true,
    });
  }

  return points.map((point) => ({
    title: (point.payload?.title as string) ?? "",
    text: (point.payload?.text as string) ?? "",
    score: point.score,
  }));
}

export async function getKnowledgeChunksByOrg(
  orgId: string,
  limit = 20,
): Promise<string[]> {
  const qdrant = getQdrantClient();
  try {
    const result = await qdrant.scroll(KNOWLEDGE_COLLECTION_NAME, {
      filter: {
        must: [{ key: "orgId", match: { value: orgId } }],
      },
      limit,
      with_payload: true,
      with_vector: false,
    });

    return result.points
      .map((p) => (p.payload?.text as string) ?? "")
      .filter(Boolean);
  } catch {
    // Collection doesn't exist yet — no knowledge docs uploaded
    return [];
  }
}

export { KNOWLEDGE_COLLECTION_NAME };

// --- Review Chunks ---

const REVIEW_COLLECTION_NAME = "review_chunks";

export async function ensureReviewCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === REVIEW_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(REVIEW_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(REVIEW_COLLECTION_NAME, {
      field_name: "orgId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(REVIEW_COLLECTION_NAME, {
      field_name: "repoId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(REVIEW_COLLECTION_NAME, {
      field_name: "pullRequestId",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(REVIEW_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }
}

export async function upsertReviewChunks(
  points: {
    id: string;
    vector: number[];
    payload: Record<string, unknown>;
    sparseVector?: { indices: number[]; values: number[] };
  }[],
) {
  // createEmbeddings returns [] for points whose org is over its spend limit;
  // qdrant rejects dim=0 dense vectors, so drop those points before sending.
  const originalCount = points.length;
  points = points.filter((p) => p.vector.length > 0);
  if (points.length === 0) {
    if (originalCount > 0) console.warn(`[qdrant] upsertReviewChunks: all ${originalCount} points had empty vectors, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  for (let i = 0; i < points.length; i += 100) {
    const slice = points.slice(i, i + 100).map((p) => ({ ...applyQdrantId(p.id, p.payload), vector: p.vector, sparseVector: p.sparseVector }));
    const batch = slice.map((p) => ({
      id: p.id,
      vector: p.sparseVector
        ? { "": p.vector, [SPARSE_VECTOR_NAME]: p.sparseVector }
        : p.vector,
      payload: p.payload,
    }));
    try {
      await withQdrantRetry(() => qdrant.upsert(REVIEW_COLLECTION_NAME, { points: batch }), `upsert ${REVIEW_COLLECTION_NAME}`);
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only upsert", { collection: REVIEW_COLLECTION_NAME, error: safeErrorDetails(error) });
      const denseBatch = slice.map((p) => ({
        id: p.id,
        vector: p.vector,
        payload: p.payload,
      }));
      await withQdrantRetry(() => qdrant.upsert(REVIEW_COLLECTION_NAME, { points: denseBatch }), `upsert ${REVIEW_COLLECTION_NAME} dense`);
    }
  }
}

export async function deleteReviewChunksByPR(pullRequestId: string) {
  const qdrant = getQdrantClient();
  await qdrant.delete(REVIEW_COLLECTION_NAME, {
    filter: {
      must: [{ key: "pullRequestId", match: { value: pullRequestId } }],
    },
  });
}

export async function searchReviewChunks(
  orgId: string,
  queryVector: number[],
  limit = 10,
  queryText?: string,
): Promise<{ text: string; prTitle: string; prNumber: number; repoFullName: string; author: string; reviewDate: string; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  const filter = { must: [{ key: "orgId", match: { value: orgId } }] };

  let points: { payload?: Record<string, unknown> | null; score: number }[];

  if (queryText) {
    try {
      const sparseQuery = generateSparseVector(queryText);
      const result = await qdrant.query(REVIEW_COLLECTION_NAME, {
        prefetch: [
          { query: queryVector, limit: limit * 2, filter },
          { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
        ],
        query: { fusion: "rrf" },
        limit,
        with_payload: true,
      });
      points = result.points;
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only search", { collection: REVIEW_COLLECTION_NAME, error: safeErrorDetails(error) });
      points = await qdrant.search(REVIEW_COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }
  } else {
    points = await qdrant.search(REVIEW_COLLECTION_NAME, {
      vector: queryVector,
      filter,
      limit,
      with_payload: true,
    });
  }

  return points.map((point) => ({
    text: (point.payload?.text as string) ?? "",
    prTitle: (point.payload?.prTitle as string) ?? "",
    prNumber: (point.payload?.prNumber as number) ?? 0,
    repoFullName: (point.payload?.repoFullName as string) ?? "",
    author: (point.payload?.author as string) ?? "",
    reviewDate: (point.payload?.reviewDate as string) ?? "",
    score: point.score,
  }));
}

export { REVIEW_COLLECTION_NAME };

// --- Chat Chunks ---

const CHAT_COLLECTION_NAME = "chat_chunks";

export async function ensureChatCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === CHAT_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(CHAT_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(CHAT_COLLECTION_NAME, {
      field_name: "orgId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(CHAT_COLLECTION_NAME, {
      field_name: "conversationId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(CHAT_COLLECTION_NAME, {
      field_name: "userId",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(CHAT_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }
}

export async function upsertChatChunk(point: {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
  sparseVector?: { indices: number[]; values: number[] };
}) {
  if (point.vector.length === 0) {
    console.warn(`[qdrant] upsertChatChunk: point ${point.id} had empty vector, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  const { id, payload } = applyQdrantId(point.id, point.payload);
  const qdrantPoint = {
    id,
    vector: point.sparseVector
      ? { "": point.vector, [SPARSE_VECTOR_NAME]: point.sparseVector }
      : point.vector,
    payload,
  };
  try {
    await withQdrantRetry(() => qdrant.upsert(CHAT_COLLECTION_NAME, { points: [qdrantPoint] }), `upsert ${CHAT_COLLECTION_NAME}`);
  } catch (error) {
    if (!isSparseVectorError(error)) throw error;
    console.warn("[qdrant] Falling back to dense-only upsert", { collection: CHAT_COLLECTION_NAME, error: safeErrorDetails(error) });
    await withQdrantRetry(() => qdrant.upsert(CHAT_COLLECTION_NAME, { points: [{ id, vector: point.vector, payload }] }), `upsert ${CHAT_COLLECTION_NAME} dense`);
  }
}

export async function searchChatChunks(
  orgId: string,
  userId: string,
  queryVector: number[],
  limit = 5,
  excludeConversationId?: string,
  queryText?: string,
): Promise<{ question: string; answer: string; conversationId: string; conversationTitle: string; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  try {
    // Chunk payloads carry the message author, not the share state, so scope by the conversations this user may open.
    // shortcut: every visible id goes into the filter, cap by recency if an organization reaches thousands of chats.
    const visible = await prisma.chatConversation.findMany({
      where: { organizationId: orgId, deletedAt: null, OR: [{ userId }, { isShared: true }] },
      select: { id: true },
    });
    if (visible.length === 0) return [];
    const filter: Record<string, unknown> = {
      must: [
        { key: "orgId", match: { value: orgId } },
        { key: "conversationId", match: { any: visible.map((c) => c.id) } },
      ],
    };
    if (excludeConversationId) {
      (filter as { must_not?: unknown[] }).must_not = [
        { key: "conversationId", match: { value: excludeConversationId } },
      ];
    }

    let points: { payload?: Record<string, unknown> | null; score: number }[];

    if (queryText) {
      try {
        const sparseQuery = generateSparseVector(queryText);
        const result = await qdrant.query(CHAT_COLLECTION_NAME, {
          prefetch: [
            { query: queryVector, limit: limit * 2, filter },
            { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
          ],
          query: { fusion: "rrf" },
          limit,
          with_payload: true,
        });
        points = result.points;
      } catch (error) {
        if (!isSparseVectorError(error)) throw error;
        console.warn("[qdrant] Falling back to dense-only search", { collection: CHAT_COLLECTION_NAME, error: safeErrorDetails(error) });
        points = await qdrant.search(CHAT_COLLECTION_NAME, {
          vector: queryVector,
          filter,
          limit,
          with_payload: true,
        });
      }
    } else {
      points = await qdrant.search(CHAT_COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }

    return points.map((point) => ({
      question: (point.payload?.question as string) ?? "",
      answer: (point.payload?.answer as string) ?? "",
      conversationId: (point.payload?.conversationId as string) ?? "",
      conversationTitle: (point.payload?.conversationTitle as string) ?? "",
      score: point.score,
    }));
  } catch {
    return [];
  }
}

export async function deleteChatChunksByConversation(conversationId: string) {
  const qdrant = getQdrantClient();
  await qdrant.delete(CHAT_COLLECTION_NAME, {
    filter: {
      must: [{ key: "conversationId", match: { value: conversationId } }],
    },
  });
}

export { CHAT_COLLECTION_NAME };

// --- Diagram Chunks (collection name kept as flowchart_chunks to avoid migration) ---

const DIAGRAM_COLLECTION_NAME = "flowchart_chunks";

export async function ensureDiagramCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === DIAGRAM_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(DIAGRAM_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(DIAGRAM_COLLECTION_NAME, {
      field_name: "orgId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(DIAGRAM_COLLECTION_NAME, {
      field_name: "repoId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(DIAGRAM_COLLECTION_NAME, {
      field_name: "pullRequestId",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(DIAGRAM_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }

  // Add diagramType index (safe for existing collections)
  try {
    await qdrant.createPayloadIndex(DIAGRAM_COLLECTION_NAME, {
      field_name: "diagramType",
      field_schema: "keyword",
    });
  } catch {
    // Index may already exist
  }
}

export async function upsertDiagramChunk(point: {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
  sparseVector?: { indices: number[]; values: number[] };
}) {
  if (point.vector.length === 0) {
    console.warn(`[qdrant] upsertDiagramChunk: point ${point.id} had empty vector, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  const { id, payload } = applyQdrantId(point.id, point.payload);
  const qdrantPoint = {
    id,
    vector: point.sparseVector
      ? { "": point.vector, [SPARSE_VECTOR_NAME]: point.sparseVector }
      : point.vector,
    payload,
  };
  try {
    await withQdrantRetry(() => qdrant.upsert(DIAGRAM_COLLECTION_NAME, { points: [qdrantPoint] }), `upsert ${DIAGRAM_COLLECTION_NAME}`);
  } catch (error) {
    if (!isSparseVectorError(error)) throw error;
    console.warn("[qdrant] Falling back to dense-only upsert", { collection: DIAGRAM_COLLECTION_NAME, error: safeErrorDetails(error) });
    await withQdrantRetry(() => qdrant.upsert(DIAGRAM_COLLECTION_NAME, { points: [{ id, vector: point.vector, payload }] }), `upsert ${DIAGRAM_COLLECTION_NAME} dense`);
  }
}

export async function deleteDiagramChunksByPR(pullRequestId: string) {
  const qdrant = getQdrantClient();
  await qdrant.delete(DIAGRAM_COLLECTION_NAME, {
    filter: {
      must: [{ key: "pullRequestId", match: { value: pullRequestId } }],
    },
  });
}

export async function searchDiagramChunks(
  orgId: string,
  queryVector: number[],
  limit = 3,
  queryText?: string,
): Promise<{ mermaidCode: string; diagramType: string; prTitle: string; prNumber: number; repoFullName: string; author: string; reviewDate: string; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();
  try {
    const filter = { must: [{ key: "orgId", match: { value: orgId } }] };

    let points: { payload?: Record<string, unknown> | null; score: number }[];

    if (queryText) {
      try {
        const sparseQuery = generateSparseVector(queryText);
        const result = await qdrant.query(DIAGRAM_COLLECTION_NAME, {
          prefetch: [
            { query: queryVector, limit: limit * 2, filter },
            { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2, filter },
          ],
          query: { fusion: "rrf" },
          limit,
          with_payload: true,
        });
        points = result.points;
      } catch (error) {
        if (!isSparseVectorError(error)) throw error;
        console.warn("[qdrant] Falling back to dense-only search", { collection: DIAGRAM_COLLECTION_NAME, error: safeErrorDetails(error) });
        points = await qdrant.search(DIAGRAM_COLLECTION_NAME, {
          vector: queryVector,
          filter,
          limit,
          with_payload: true,
        });
      }
    } else {
      points = await qdrant.search(DIAGRAM_COLLECTION_NAME, {
        vector: queryVector,
        filter,
        limit,
        with_payload: true,
      });
    }

    return points.map((point) => ({
      mermaidCode: (point.payload?.mermaidCode as string) ?? "",
      diagramType: (point.payload?.diagramType as string) ?? "flowchart",
      prTitle: (point.payload?.prTitle as string) ?? "",
      prNumber: (point.payload?.prNumber as number) ?? 0,
      repoFullName: (point.payload?.repoFullName as string) ?? "",
      author: (point.payload?.author as string) ?? "",
      reviewDate: (point.payload?.reviewDate as string) ?? "",
      score: point.score,
    }));
  } catch {
    return [];
  }
}

export { DIAGRAM_COLLECTION_NAME };

// --- Feedback Patterns ---

const FEEDBACK_COLLECTION_NAME = "feedback_patterns";

export async function ensureFeedbackCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === FEEDBACK_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(FEEDBACK_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(FEEDBACK_COLLECTION_NAME, {
      field_name: "repoId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(FEEDBACK_COLLECTION_NAME, {
      field_name: "orgId",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(FEEDBACK_COLLECTION_NAME, {
      field_name: "feedback",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(FEEDBACK_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, err);
    }
  }
}

export async function upsertFeedbackPattern(point: {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
  sparseVector?: { indices: number[]; values: number[] };
}) {
  if (point.vector.length === 0) {
    console.warn(`[qdrant] upsertFeedbackPattern: point ${point.id} had empty vector, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  // Feedback also stores `issueId` explicitly because it's the semantic name
  // callers expect for this collection; applyQdrantId additionally writes
  // `originalId` whenever the id was transformed.
  const applied = applyQdrantId(point.id, { ...point.payload, issueId: point.id });
  const qdrantPoint = {
    id: applied.id,
    vector: point.sparseVector
      ? { "": point.vector, [SPARSE_VECTOR_NAME]: point.sparseVector }
      : point.vector,
    payload: applied.payload,
  };
  try {
    await withQdrantRetry(() => qdrant.upsert(FEEDBACK_COLLECTION_NAME, { points: [qdrantPoint] }), `upsert ${FEEDBACK_COLLECTION_NAME}`);
  } catch (error) {
    if (!isSparseVectorError(error)) throw error;
    console.warn("[qdrant] Falling back to dense-only upsert", { collection: FEEDBACK_COLLECTION_NAME, error: safeErrorDetails(error) });
    await withQdrantRetry(() => qdrant.upsert(FEEDBACK_COLLECTION_NAME, { points: [{ id: applied.id, vector: point.vector, payload: applied.payload }] }), `upsert ${FEEDBACK_COLLECTION_NAME} dense`);
  }
}

export type FeedbackSimilarityMatch = {
  feedback: "up" | "down";
  cosineSimilarity: number;
};

/**
 * Suppression needs absolute dense similarity, never a hybrid/RRF rank score.
 * The feedback collection's dense vector uses Cosine distance. Keep the same
 * repo-or-organization scope as the existing feedback policy, bounded to three
 * candidates per finding. With an org ID, other repositories in that org remain
 * eligible.
 */
export async function searchFeedbackPatterns(
  repoId: string,
  queryVector: number[],
  orgId?: string,
): Promise<FeedbackSimilarityMatch[]> {
  if (!Array.isArray(queryVector) || queryVector.length === 0) return [];
  for (const value of queryVector) {
    if (!Number.isFinite(value)) return [];
  }
  if (queryVector.every((value) => value === 0)) return [];

  try {
    const filter = orgId
      ? {
          should: [
            { key: "repoId", match: { value: repoId } },
            { key: "orgId", match: { value: orgId } },
          ],
        }
      : {
          must: [{ key: "repoId", match: { value: repoId } }],
        };
    const points = await getQdrantClient().search(FEEDBACK_COLLECTION_NAME, {
      vector: queryVector,
      filter,
      limit: 3,
      with_payload: true,
    });

    if (!Array.isArray(points)) return [];
    return points.slice(0, 3).flatMap((point): FeedbackSimilarityMatch[] => {
      const payload = point?.payload;
      const cosineSimilarity = point?.score;
      if (!payload || (payload.feedback !== "up" && payload.feedback !== "down")) return [];
      if (payload.repoId !== repoId && (!orgId || payload.orgId !== orgId)) return [];
      if (typeof cosineSimilarity !== "number" || !Number.isFinite(cosineSimilarity)
        || cosineSimilarity < -1 || cosineSimilarity > 1) return [];
      return [{ feedback: payload.feedback, cosineSimilarity }];
    });
  } catch {
    // Missing collections, provider errors and malformed results retain findings.
    return [];
  }
}

export { FEEDBACK_COLLECTION_NAME };

// --- Docs Chunks (public landing page & documentation content) ---

const DOCS_COLLECTION_NAME = "docs_chunks";

export async function ensureDocsCollection() {
  const qdrant = getQdrantClient();
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some(
    (c) => c.name === DOCS_COLLECTION_NAME,
  );

  if (!exists) {
    await qdrant.createCollection(DOCS_COLLECTION_NAME, {
      vectors: { size: VECTOR_SIZE, distance: "Cosine" },
      sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
    });
    await qdrant.createPayloadIndex(DOCS_COLLECTION_NAME, {
      field_name: "section",
      field_schema: "keyword",
    });
    await qdrant.createPayloadIndex(DOCS_COLLECTION_NAME, {
      field_name: "page",
      field_schema: "keyword",
    });
  } else {
    try {
      await qdrant.updateCollection(DOCS_COLLECTION_NAME, {
        sparse_vectors: { [SPARSE_VECTOR_NAME]: {} },
      });
    } catch (err) {
      console.debug(`[qdrant] sparse vector config already exists or update failed:`, safeErrorDetails(err));
    }
  }
}

export async function upsertDocsChunks(
  points: {
    id: string;
    vector: number[];
    payload: Record<string, unknown>;
    sparseVector?: { indices: number[]; values: number[] };
  }[],
) {
  // createEmbeddings returns [] for points whose org is over its spend limit;
  // qdrant rejects dim=0 dense vectors, so drop those points before sending.
  const originalCount = points.length;
  points = points.filter((p) => p.vector.length > 0);
  if (points.length === 0) {
    if (originalCount > 0) console.warn(`[qdrant] upsertDocsChunks: all ${originalCount} points had empty vectors, skipping upsert (org may be over spend limit)`);
    return;
  }
  const qdrant = getQdrantClient();
  for (let i = 0; i < points.length; i += 100) {
    const slice = points.slice(i, i + 100).map((p) => ({ ...applyQdrantId(p.id, p.payload), vector: p.vector, sparseVector: p.sparseVector }));
    const batch = slice.map((p) => ({
      id: p.id,
      vector: p.sparseVector
        ? { "": p.vector, [SPARSE_VECTOR_NAME]: p.sparseVector }
        : p.vector,
      payload: p.payload,
    }));
    try {
      await withQdrantRetry(() => qdrant.upsert(DOCS_COLLECTION_NAME, { points: batch }), `upsert ${DOCS_COLLECTION_NAME}`);
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only upsert", { collection: DOCS_COLLECTION_NAME, error: safeErrorDetails(error) });
      const denseBatch = slice.map((p) => ({
        id: p.id,
        vector: p.vector,
        payload: p.payload,
      }));
      await withQdrantRetry(() => qdrant.upsert(DOCS_COLLECTION_NAME, { points: denseBatch }), `upsert ${DOCS_COLLECTION_NAME} dense`);
    }
  }
}

export async function deleteAllDocsChunks() {
  const qdrant = getQdrantClient();
  try {
    await qdrant.delete(DOCS_COLLECTION_NAME, {
      // Every section, whatever its page: a fixed page list left renamed and newer pages behind, and each re-seed then added a second copy.
      filter: { must_not: [{ is_empty: { key: "page" } }] },
    });
  } catch {
    // Collection may not exist yet
  }
}

export async function searchDocsChunks(
  queryVector: number[],
  limit = 10,
  queryText?: string,
): Promise<{ title: string; text: string; page: string; section: string; score: number }[]> {
  if (queryVector.length === 0) return [];
  const qdrant = getQdrantClient();

  let points: { payload?: Record<string, unknown> | null; score: number }[];

  if (queryText) {
    try {
      const sparseQuery = generateSparseVector(queryText);
      const result = await qdrant.query(DOCS_COLLECTION_NAME, {
        prefetch: [
          { query: queryVector, limit: limit * 2 },
          { query: { indices: sparseQuery.indices, values: sparseQuery.values }, using: SPARSE_VECTOR_NAME, limit: limit * 2 },
        ],
        query: { fusion: "rrf" },
        limit,
        with_payload: true,
      });
      points = result.points;
    } catch (error) {
      if (!isSparseVectorError(error)) throw error;
      console.warn("[qdrant] Falling back to dense-only search", { collection: DOCS_COLLECTION_NAME, error: safeErrorDetails(error) });
      points = await qdrant.search(DOCS_COLLECTION_NAME, {
        vector: queryVector,
        limit,
        with_payload: true,
      });
    }
  } else {
    points = await qdrant.search(DOCS_COLLECTION_NAME, {
      vector: queryVector,
      limit,
      with_payload: true,
    });
  }

  return points.map((point) => ({
    title: (point.payload?.title as string) ?? "",
    text: (point.payload?.text as string) ?? "",
    page: (point.payload?.page as string) ?? "",
    section: (point.payload?.section as string) ?? "",
    score: point.score,
  }));
}

export { DOCS_COLLECTION_NAME };
