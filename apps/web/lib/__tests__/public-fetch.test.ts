import { expect, it } from "bun:test";
import { join } from "node:path";

it("only connects to checked public addresses for customer endpoints", async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/public-fetch-harness.ts")], {
    stdout: "pipe", stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
}, 20000);
