import { expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const authModule = new URL("../lib/auth.ts", import.meta.url).pathname;

// Runs in a child `bun test` (module mocks of built-ins need it): it mocks
// node:child_process and process.platform, which must not leak into other tests.
async function spawnCalls(platform: string, urls: string[]) {
  const script = `
    import { mock } from "bun:test";
    import { EventEmitter } from "node:events";
    const calls = [];
    mock.module("node:child_process", () => ({ spawn: (cmd, args) => {
      calls.push([cmd, ...args]);
      const child = new EventEmitter(); child.unref = () => {};
      queueMicrotask(() => child.emit("spawn"));
      return child;
    } }));
    Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
    const { openBrowser } = await import(${JSON.stringify(authModule)});
    const opened = [];
    for (const url of ${JSON.stringify(urls)}) opened.push(await openBrowser(url));
    console.log(JSON.stringify({ calls, opened }));
  `;
  const dir = mkdtempSync(join(tmpdir(), "octp-open-browser-"));
  try {
    const file = join(dir, "child.ts");
    writeFileSync(file, script);
    const child = Bun.spawn([process.execPath, "test", file], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return JSON.parse(out.split("\n").find((l) => l.startsWith("{"))!) as { calls: string[][]; opened: boolean[] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("opens Windows URLs without cmd.exe, as one argument", async () => {
  const url = "https://h.example/cli/authorize?code=a&calc|x^y";
  const { calls, opened } = await spawnCalls("win32", [url]);
  expect(opened).toEqual([true]);
  expect(calls).toEqual([["rundll32", "url.dll,FileProtocolHandler", new URL(url).href]]);
});

it("opens only http(s) URLs", async () => {
  const { calls, opened } = await spawnCalls("darwin", ["file:///etc/passwd", "ms-settings:", "https://h.example/x y"]);
  expect(opened).toEqual([false, false, true]);
  expect(calls).toEqual([["open", "https://h.example/x%20y"]]);
});
