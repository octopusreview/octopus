import { expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

const enabled = process.env.RUN_REMINDER_EMAIL_DB_TESTS === "1";

it.skipIf(!enabled)("reminder invariants with the actual PostgreSQL migration", async () => {
  const child = Bun.spawn([
    process.execPath, "--no-env-file",
    fileURLToPath(new URL("./fixtures/reminder-emails-db.ts", import.meta.url)),
    "database",
  ], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  // Never include request URLs, connection details or cryptographic material in failures.
  expect(code, "Reminder database harness failed; inspect its assertion location locally").toBe(0);
  expect(stdout.includes("REMINDER_OK")).toBe(true);
}, 120_000);
