import { expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

// Each check runs in its own process so module mocks cannot leak into other tests.
const harness = fileURLToPath(new URL("./fixtures/gitlab-host-harness.ts", import.meta.url));
it.each([
  ["save", "refuses private, loopback, link-local and plain-HTTP GitLab hosts when saved"],
  ["use", "checks the stored GitLab host and every DNS answer before each request"],
  ["redirect", "does not follow redirects from GitLab"],
  ["pagination", "does not follow pagination links to another origin"],
  ["clone", "checks the host before cloning and pins it for git"],
])("%s: %s", async (check) => {
  const child = Bun.spawn([process.execPath, harness, check], { cwd: fileURLToPath(new URL("../..", import.meta.url)), stdout: "pipe", stderr: "pipe" });
  const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(code, `${output}\n${error}`).toBe(0);
  expect(output.trim()).toBe(`gitlab host check passed: ${check}`);
});
