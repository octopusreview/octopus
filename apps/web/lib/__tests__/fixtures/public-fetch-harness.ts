import { mock, spyOn } from "bun:test";
import assert from "node:assert/strict";
import * as dns from "node:dns/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

mock.module("server-only", () => ({}));
for (const flag of ["SELF_HOSTED", "OCTOPUS_SELF_HOSTED", "NEXT_PUBLIC_OCTOPUS_SELF_HOSTED"]) process.env[flag] = "false";

let answers: Record<string, { address: string; family: number }[]> = {};
let dnsCalls: string[] = [];
spyOn(dns, "lookup").mockImplementation((async (host: string) => {
  dnsCalls.push(host);
  const found = answers[host];
  if (!found) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return found;
}) as unknown as typeof dns.lookup);

const hits: { path: string; host?: string; headers: IncomingMessage["headers"]; method?: string; body: string }[] = [];
let reply: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => { res.end("ok"); };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    hits.push({ path: req.url!, host: req.headers.host, headers: req.headers, method: req.method, body });
    reply(req, res);
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

const { BlockedDestinationError, createPublicFetch, customerFetch, isAllowedDestination } = await import("../../public-fetch");
const { gitlabCloneConfig, gitlabFetch } = await import("../../gitlab-http");

// ── Hosted mode, real network rules: nothing private is ever contacted ──
const loopback = [{ address: "127.0.0.1", family: 4 }];
answers = {
  "private.example.test": loopback,
  "metadata.example.test": [{ address: "169.254.169.254", family: 4 }],
  "mixed.example.test": [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }],
  "mapped.example.test": [{ address: "::ffff:10.0.0.1", family: 6 }],
  "empty.example.test": [],
  "public.example.test": [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }],
};
for (const host of ["private.example.test", "metadata.example.test", "mixed.example.test", "mapped.example.test", "empty.example.test", "127.0.0.1", "[::1]", "2130706433"]) {
  await assert.rejects(customerFetch(`http://${host}:${port}/internal`), BlockedDestinationError, host);
  await assert.rejects(gitlabFetch(`http://${host}:${port}/oauth/token`, { method: "POST", body: "{}" }), BlockedDestinationError, host);
  await assert.rejects(gitlabCloneConfig(`http://${host}:${port}`), BlockedDestinationError, host);
  assert.equal(await isAllowedDestination(`http://${host}:${port}`), false, host);
}
assert.equal(await isAllowedDestination("https://unknown.example.test"), false);
assert.equal(await isAllowedDestination("https://public.example.test"), true);
await assert.rejects(customerFetch("file:///etc/passwd"), /http/);
await assert.rejects(customerFetch("https://user:secret@public.example.test"), /credentials/);
await assert.rejects(customerFetch("https://unknown.example.test"), (error) =>
  error instanceof TypeError && (error.cause as { code?: string }).code === "ENOTFOUND");
assert.equal(hits.length, 0, "a blocked destination must not receive a request");

// ── Git gets the same limits ──
assert.deepEqual(await gitlabCloneConfig("https://gitlab.com"), []);
assert.deepEqual(await gitlabCloneConfig("https://public.example.test"), [
  ["http.followRedirects", "false"],
  ["http.curloptResolve", "public.example.test:443:8.8.8.8,[2606:4700:4700::1111]"],
]);
assert.deepEqual((await gitlabCloneConfig("http://public.example.test:8080"))[1], ["http.curloptResolve", "public.example.test:8080:8.8.8.8,[2606:4700:4700::1111]"]);
assert.deepEqual(await gitlabCloneConfig("https://8.8.8.8"), [["http.followRedirects", "false"]]);

// ── Transport, with the local server standing in for a public one ──
const resolved: string[] = [];
const table: Record<string, string> = { "a.example.test": "127.0.0.1", "b.example.test": "127.0.0.1", "internal.example.test": "10.0.0.1" };
const localFetch = createPublicFetch({
  resolve: async (host) => { resolved.push(host); return [{ address: table[host], family: 4 }]; },
  isAllowed: (address) => address === "127.0.0.1",
});
const a = `http://a.example.test:${port}`;
const b = `http://b.example.test:${port}`;
const token = { Authorization: "Bearer fixture-token", "Private-Token": "fixture-token" };
const last = () => hits.at(-1)!;

// The name is resolved once and the connection uses that answer, so a second DNS answer cannot matter.
dnsCalls = [];
assert.equal(await (await localFetch(`${a}/one`, { headers: token })).text(), "ok");
assert.deepEqual(resolved, ["a.example.test"]);
assert.deepEqual(dnsCalls, []);
assert.equal(last().host, `a.example.test:${port}`);
assert.equal(last().headers.authorization, "Bearer fixture-token");

// Request bodies, response headers and status codes survive.
reply = (_req, res) => { res.writeHead(201, { "content-type": "application/json", "x-next-page": "2", "set-cookie": ["x=1", "y=2"] }); res.end('{"id":7}'); };
const created = await localFetch(`${a}/form`, { method: "post", body: new URLSearchParams({ code: "a b" }) });
assert.equal(created.status, 201);
assert.equal(created.headers.get("x-next-page"), "2");
assert.deepEqual(await created.json(), { id: 7 });
assert.equal(last().method, "POST");
assert.equal(last().body, "code=a+b");
assert.match(String(last().headers["content-type"]), /x-www-form-urlencoded/);
await (await localFetch(`${a}/json`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "ünï" }) })).text();
assert.deepEqual(JSON.parse(last().body), { name: "ünï" });
await assert.rejects(localFetch(a, { method: "POST", body: new FormData() }), /Unsupported request body/);
reply = (_req, res) => { res.writeHead(204); res.end(); };
assert.equal((await localFetch(`${a}/none`, { method: "DELETE" })).body, null);
reply = (_req, res) => { res.writeHead(503); res.end("down"); };
assert.equal((await localFetch(`${a}/down`)).status, 503);

// Every redirect target is checked again, and credentials stay with the original host.
reply = (req, res) => {
  if (req.url === "/same") return void res.writeHead(302, { location: "/final" }).end();
  if (req.url === "/other") return void res.writeHead(302, { location: `${b}/final` }).end();
  if (req.url === "/internal") return void res.writeHead(302, { location: `http://internal.example.test:${port}/final` }).end();
  if (req.url === "/loop") return void res.writeHead(302, { location: "/loop" }).end();
  if (req.url === "/file") return void res.writeHead(302, { location: "file:///etc/passwd" }).end();
  res.end("final");
};
assert.equal(await (await localFetch(`${a}/same`, { headers: token })).text(), "final");
assert.equal(last().headers.authorization, "Bearer fixture-token");
assert.equal(await (await localFetch(`${a}/other`, { headers: token })).text(), "final");
assert.equal(last().host, `b.example.test:${port}`);
assert.equal(last().headers.authorization, undefined);
assert.equal(last().headers["private-token"], undefined);
hits.length = 0;
await assert.rejects(localFetch(`${a}/internal`, { headers: token }), BlockedDestinationError);
assert.deepEqual(hits.map((hit) => hit.path), ["/internal"]);
await assert.rejects(localFetch(`${a}/file`), /http/);
await assert.rejects(localFetch(`${a}/same`, { redirect: "error" }), /redirected/);
await assert.rejects(localFetch(`${a}/same`, { method: "POST", body: "secret" }), /redirected/);
assert.equal((await localFetch(`${a}/same`, { redirect: "manual" })).status, 302);
hits.length = 0;
await assert.rejects(localFetch(`${a}/loop`), /redirected/);
assert.equal(hits.length, 6);

// Streams arrive in pieces, and aborting works before the headers and in the body.
let finish = () => {};
reply = (_req, res) => { res.write("first"); finish = () => res.end("second"); };
const reader = (await localFetch(`${a}/stream`)).body!.getReader();
assert.equal(new TextDecoder().decode((await reader.read()).value), "first");
finish();
assert.equal(new TextDecoder().decode((await reader.read()).value), "second");
assert.equal((await reader.read()).done, true);
reply = () => {};
const reason = new Error("stop now");
const early = new AbortController();
const waiting = localFetch(`${a}/hang`, { signal: early.signal });
setTimeout(() => early.abort(reason), 50);
await assert.rejects(waiting, (error) => error === reason);
await assert.rejects(localFetch(a, { signal: AbortSignal.abort(reason) }), (error) => error === reason);
reply = (_req, res) => { res.write("first"); };
const late = new AbortController();
const partial = await localFetch(`${a}/partial`, { signal: late.signal });
setTimeout(() => late.abort(reason), 50);
await assert.rejects(partial.text());

// A failed connection looks like a failed global fetch.
const closed = createServer();
await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
const closedPort = (closed.address() as AddressInfo).port;
await new Promise((resolve) => closed.close(resolve));
await assert.rejects(localFetch(`http://a.example.test:${closedPort}`), (error) =>
  error instanceof TypeError && (error.cause as { code?: string }).code === "ECONNREFUSED");

// ── Self-hosted: private servers keep working, whichever flag is set ──
reply = (_req, res) => { res.end("private ok"); };
for (const flag of ["SELF_HOSTED", "OCTOPUS_SELF_HOSTED", "NEXT_PUBLIC_OCTOPUS_SELF_HOSTED"]) {
  process.env[flag] = "true";
  assert.equal(await (await customerFetch(`http://127.0.0.1:${port}/`)).text(), "private ok", flag);
  assert.equal(await isAllowedDestination("http://private.example.test"), true, flag);
  assert.deepEqual(await gitlabCloneConfig("http://10.0.0.1"), [], flag);
  process.env[flag] = "false";
}
await assert.rejects(customerFetch(`http://127.0.0.1:${port}/`), BlockedDestinationError);

server.closeAllConnections();
server.close();
