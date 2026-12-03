import { expect, it } from "bun:test";
import { fileURLToPath } from "node:url";


it("reminder renderer behaviour", async () => {
  const child = Bun.spawn([
    process.execPath, "--no-env-file",
    fileURLToPath(new URL("./fixtures/reminder-email-unit.ts", import.meta.url)),
    "renderer",
  ], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  // Never include request URLs, connection details or cryptographic material in failures.
  expect(code, "Reminder renderer harness failed; inspect its assertion location locally").toBe(0);
  expect(stdout.includes("REMINDER_OK")).toBe(true);
}, 30_000);
