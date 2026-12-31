import { expect, it } from "bun:test";

it("reads MAX_VERIFY_FILE_CHARS from the environment and falls back to 200000", async () => {
  for (const [value, expected] of [
    [undefined, 200_000],
    ["", 200_000],
    ["50000", 50_000],
    ["0", 200_000],
    ["-1", 200_000],
    ["invalid", 200_000],
  ] as const) {
    const env = { ...process.env };
    delete env.MAX_VERIFY_FILE_CHARS;
    if (value !== undefined) env.MAX_VERIFY_FILE_CHARS = value;
    const child = Bun.spawn(["bun", "lib/__tests__/fixtures/review-validation-harness.ts"], {
      cwd: import.meta.dir + "/../..", env, stdout: "pipe", stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ value, exit, stderr, cap: stdout.trim().split("\n").at(-1) }).toEqual({ value, exit: 0, stderr: "", cap: String(expected) });
  }
}, 30_000);
