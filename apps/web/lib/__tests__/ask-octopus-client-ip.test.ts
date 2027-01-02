import { describe, expect, it, mock } from "bun:test";

let sessionIps: string[] = [];
let sentMessages: { role: string; content: string }[] = [];

mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({
  prisma: {
    askOctopusSession: {
      create: async ({ data }: { data: { ipAddress: string } }) => {
        sessionIps.push(data.ipAddress);
        return { id: "s1" };
      },
    },
    askOctopusMessage: { create: async () => ({}) },
  },
}));
mock.module("@/lib/embeddings", () => ({ createEmbeddings: async () => [[0.1, 0.2]] }));
mock.module("@/lib/qdrant", () => ({ ensureDocsCollection: async () => {}, searchDocsChunks: async () => [] }));
mock.module("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      stream: async ({ messages }: { messages: { role: string; content: string }[] }) => {
        sentMessages = messages;
        return { async *[Symbol.asyncIterator]() {} };
      },
    };
  },
}));

const { POST } = await import("@/app/api/ask-octopus/route");

const call = (headers: Record<string, string>, body: unknown = { message: "hi" }) =>
  POST(
    new Request("http://localhost/api/ask-octopus", {
      method: "POST",
      headers: { "user-agent": "Mozilla/5.0", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

describe("POST /api/ask-octopus", () => {
  it("keys the rate limit on the proxy-set address, not the first X-Forwarded-For hop", async () => {
    sessionIps = [];
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await call({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": `198.51.100.${i}, 10.0.0.1` });
      await res.text();
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(new Set(sessionIps)).toEqual(new Set(["203.0.113.7"]));
  });

  it("bounds the size of each history item passed to the model", async () => {
    const res = await call(
      { "cf-connecting-ip": "203.0.113.8" },
      { message: "hi", history: [{ role: "user", content: "x".repeat(200_000) }] },
    );
    await res.text();
    expect(res.status).toBe(200);
    expect(sentMessages[0].content.length).toBeLessThanOrEqual(6000);
  });
});
