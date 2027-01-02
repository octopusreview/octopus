import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

// Each scenario runs in its own process: bun's mock.module is process-wide.
describe("chat content stays with the people allowed to see it", () => {
  for (const scenario of ["search-chunks", "delete-conversation", "cli-chat-lookup", "agent-search", "slack-no-chat-chunks"]) {
    it(scenario, async () => {
      const child = Bun.spawn([process.execPath, fileURLToPath(new URL("./fixtures/chat-access-scope.ts", import.meta.url)), scenario], {
        stdout: "pipe", stderr: "pipe", env: process.env,
      });
      const watchdog = setTimeout(() => child.kill(), 15_000);
      const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      clearTimeout(watchdog);
      expect({ exit, stderr: exit === 0 ? "" : stderr }).toEqual({ exit: 0, stderr: "" });
    });
  }
});
