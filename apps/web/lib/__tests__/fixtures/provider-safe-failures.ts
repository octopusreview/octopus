import { mock } from "bun:test";
import assert from "node:assert/strict";

const secret = "synthetic-provider-secret";
let provider = "openai";
let vector = [1, 2];
let malformed = false;
let ollamaUrl = "https://example.com";
let fetchCount = 0;
let httpStatus = 0;
let cancelled = 0;
mock.module("server-only", () => ({}));
mock.module("@/lib/ai-usage", () => ({ logAiUsage: async () => {} }));
mock.module("@/lib/ai-client", () => ({ getEmbedModel: async () => "model" }));
mock.module("@/lib/cost", () => ({ isOrgOverSpendLimit: async () => false }));
mock.module("@/lib/embed-config", () => ({ getEmbedConfig: () => ({ provider, model: "model", dim: 3, ollamaBaseUrl: ollamaUrl }) }));
mock.module("openai", () => ({ default: class { embeddings = { create: async () => ({ data: [{ embedding: vector }], usage: { prompt_tokens: 1 } }) }; } }));
mock.module("cohere-ai", () => ({ CohereClient: class { v2 = { rerank: async () => { throw { message: secret, cause: { response: secret, status: 503 } }; } }; } }));
globalThis.fetch = async () => { fetchCount++; return httpStatus ? new Response(new ReadableStream({ cancel() { cancelled++; if (httpStatus === 503) return Promise.reject(new Error(secret)); } }), { status: httpStatus, headers: { "x-request-id": secret } }) : Response.json(malformed ? { embeddings: [] } : { embeddings: [vector] }); };
delete process.env.SELF_HOSTED;
process.env.COHERE_API_KEY = "synthetic";
const { createEmbeddings } = await import("../../embeddings");
const { EmbeddingDimensionError, OllamaEmbeddingResponseError, OllamaEmbeddingUrlError } = await import("../../embedding-error");
delete process.env.OPENAI_API_KEY;
await assert.rejects(createEmbeddings(["text"]), { name: "MissingEmbeddingKeyError", message: "Set OPENAI_API_KEY to configure OpenAI embeddings." });
process.env.OPENAI_API_KEY = "synthetic-key";
for (provider of ["openai", "ollama"]) {
  await assert.rejects(createEmbeddings(["text"]), (error: unknown) => {
    assert.ok(error instanceof EmbeddingDimensionError);
    assert.equal(error.actual, 2);
    assert.equal(error.configured, 3);
    assert.match(error.message, /returned 2 dimensions; MERGWELL_EMBED_DIM is 3/);
    return true;
  });
  vector = [1, 2, 3];
  assert.deepEqual(await createEmbeddings(["text"]), [[1, 2, 3]]);
  vector = [1, 2];
}
provider = "ollama";
malformed = true;
await assert.rejects(createEmbeddings(["text"]), (error: unknown) => {
  assert.ok(error instanceof OllamaEmbeddingResponseError);
  assert.equal(error.message, "Check that the configured embedding model is pulled on the Ollama server.");
  return true;
});
malformed = false;
for (httpStatus of [401, 503]) {
  await assert.rejects(createEmbeddings(["text"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { status: number }).status, httpStatus);
    assert.equal(JSON.stringify(error).includes(secret), false);
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.equal(cancelled, httpStatus === 401 ? 1 : 2);
}
httpStatus = 0;
const beforeRejected = fetchCount;
for (ollamaUrl of ["http://127.0.0.1:11434", "not-a-url-synthetic-provider-secret"]) {
  await assert.rejects(createEmbeddings(["text"]), (error: unknown) => {
    assert.ok(error instanceof OllamaEmbeddingUrlError);
    assert.equal(error.message, "Configured Ollama embedding URL was rejected; check the URL and deployment network policy. For a self-hosted deployment, set SELF_HOSTED=true if local access is intentional.");
    return true;
  });
}
assert.equal(fetchCount, beforeRejected);
ollamaUrl = "https://example.com";
const controller = new AbortController();
controller.abort();
await assert.rejects(createEmbeddings(["text"], undefined, controller.signal), { name: "AbortError" });
const { rerankDocuments } = await import("../../reranker");
const warnings: unknown[][] = [];
console.warn = (...args) => { warnings.push(args); };
const documents = [{ text: "first" }, { text: "second" }, { text: "third" }];
assert.deepEqual(await rerankDocuments("query", documents, { organizationId: "org", operation: "test", topK: 2 }), documents.slice(0, 2));
assert.equal(warnings.length, 1);
assert.equal(JSON.stringify(warnings).includes(secret), false);
assert.deepEqual(warnings[0][1], { name: "Error", status: 503 });
