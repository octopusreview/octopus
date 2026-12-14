import { expect, it } from "bun:test";

it.skipIf(process.env.RUN_SIGNUP_SOURCE_DB_TESTS !== "1")("enforces signup source constraints and the claim age against PostgreSQL", async () => {
  const child = Bun.spawn(["bun", "lib/__tests__/fixtures/signup-source-db-harness.ts"], { cwd: `${import.meta.dir}/../..`, stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (stdout) console.log(stdout.trim());
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
}, 60_000);
