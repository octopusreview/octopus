import { expect, it } from "bun:test";
import { join } from "node:path";

it("takes either name of the consent file as consent, and nothing else", async () => {
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures/oss-bot-consent-file.ts")], { stdout: "pipe", stderr: "pipe" });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
});
