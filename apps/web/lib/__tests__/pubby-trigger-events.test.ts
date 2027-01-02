import { beforeEach, describe, expect, it, mock } from "bun:test";

let triggered: { channel: string; event: string; data: unknown }[];

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
mock.module("@/lib/auth", () => ({
  auth: {
    api: { getSession: () => Promise.resolve({ user: { id: "user_1", name: "Ada" } }) },
  },
}));
mock.module("@/lib/pubby", () => ({
  pubby: {
    trigger: (channel: string, event: string, data: unknown) => {
      triggered.push({ channel, event, data });
      return Promise.resolve();
    },
  },
}));
mock.module("@octopus/db", () => ({
  prisma: {
    chatConversation: { findFirst: () => Promise.resolve({ organizationId: "org_1" }) },
    organizationMember: { findFirst: () => Promise.resolve({ id: "m1" }) },
  },
}));

const { POST } = await import("@/app/api/pubby/trigger/route");

const send = (body: unknown) =>
  POST(
    new Request("https://app.test/api/pubby/trigger", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  triggered = [];
});

describe("POST /api/pubby/trigger", () => {
  it("forwards a typing event with the sender taken from the session", async () => {
    const res = await send({
      channel: "presence-chat-conv_1",
      event: "chat-typing",
      data: { userId: "someone_else", userName: "Mallory" },
    });
    expect(res.status).toBe(200);
    expect(triggered).toEqual([
      { channel: "presence-chat-conv_1", event: "chat-typing", data: { userId: "user_1", userName: "Ada" } },
    ]);
  });

  it("refuses events the client never sends", async () => {
    for (const event of ["chat-message", "chat-message-complete", "chat-stream-delta", "chat-title-update"]) {
      const res = await send({ channel: "presence-chat-conv_1", event, data: { content: "x" } });
      expect(res.status).toBe(403);
    }
    expect(triggered).toEqual([]);
  });

  it("refuses org-wide channels", async () => {
    for (const event of ["chat-typing", "agent-online"]) {
      const res = await send({ channel: "presence-org-org_1", event, data: {} });
      expect(res.status).toBe(403);
    }
    expect(triggered).toEqual([]);
  });
});
