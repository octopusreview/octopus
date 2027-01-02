import "server-only";
import { request } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { isSelfHosted } from "@/lib/self-hosted";
import {
  normalizeForgejoHost as normalizeOrigin,
  pinnedLookup,
  resolveAllowedAddress,
} from "@octopus/forgejo-connector/http";

const blockedError = () => new Error("GitLab must be reached over public HTTPS. Private hosts need a self-hosted Mergwell install with the origin listed in GITLAB_ALLOWED_PRIVATE_ORIGINS. Loopback, link-local, metadata and reserved addresses are not supported.");

function normalize(value: string, allowPrivate: boolean): string {
  try { return normalizeOrigin(value, { allowPrivate }); } catch { throw blockedError(); }
}

function permitsPrivateNetwork(host: string): boolean {
  if (!isSelfHosted()) return false;
  const origin = normalize(host, true);
  return (process.env.GITLAB_ALLOWED_PRIVATE_ORIGINS ?? "").split(",").some(value => {
    try { return normalize(value, true) === origin; } catch { return false; }
  });
}

/** HTTPS origin only; IP literals must be public unless the operator allowed this private origin. */
export function normalizeGitlabHost(value: string): string {
  return normalize(value, permitsPrivateNetwork(value));
}

async function resolveHost(origin: string, signal: AbortSignal) {
  const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, "");
  return { hostname, pinned: await resolveAllowedAddress(hostname, permitsPrivateNetwork(origin), signal, blockedError) };
}

/** normalizeGitlabHost plus a DNS check of every address, for saving a host. */
export async function checkGitlabHost(value: string): Promise<string> {
  const origin = normalizeGitlabHost(value);
  await resolveHost(origin, AbortSignal.timeout(15_000));
  return origin;
}

/** fetch() for the connected GitLab host: same-origin URLs only, every DNS answer
 * checked, the connection pinned to the checked address, redirects never followed. */
export async function gitlabFetch(host: string, input: string, init: {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  signal?: AbortSignal;
} = {}): Promise<Response> {
  const origin = normalizeGitlabHost(host);
  const url = new URL(input);
  if (url.origin !== origin || url.username || url.password) throw new Error("GitLab URL is outside the connected host");
  const signal = init.signal ?? new AbortController().signal;
  const { pinned } = await resolveHost(origin, signal);
  const method = init.method ?? "GET";
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, signal, agent: false, family: pinned.family, rejectUnauthorized: true, lookup: pinnedLookup(pinned),
      headers: { ...init.headers, "Accept-Encoding": "identity" },
    }, response => {
      const encoding = response.headers["content-encoding"];
      if (encoding && encoding !== "identity") {
        response.destroy(); reject(new Error("Unsupported GitLab response encoding")); return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        for (const item of value === undefined ? [] : [value].flat()) headers.append(name, item);
      }
      const status = response.statusCode ?? 0;
      const empty = method === "HEAD" || status === 204 || status === 205 || status === 304;
      if (empty) response.resume();
      try {
        resolve(new Response(empty ? null : Readable.toWeb(response) as unknown as ReadableStream, { status, headers }));
      } catch {
        response.destroy(); reject(new Error("Invalid GitLab response"));
      }
    });
    // Never expose request objects or tokens in errors.
    req.on("error", () => reject(signal.aborted ? signal.reason : new Error("GitLab request failed or timed out")));
    req.end(init.body === undefined ? undefined : String(init.body));
  });
}

/** Check the host right before `git clone` and return git options that pin the
 * checked address and refuse redirects. */
export async function gitlabCloneOptions(host: string): Promise<{ origin: string; gitArgs: string[] }> {
  const origin = normalizeGitlabHost(host);
  const { hostname, pinned } = await resolveHost(origin, AbortSignal.timeout(15_000));
  const gitArgs = ["-c", "http.followRedirects=false"];
  if (!isIP(hostname)) {
    const address = pinned.family === 6 ? `[${pinned.address}]` : pinned.address;
    gitArgs.push("-c", `http.curloptResolve=${hostname}:${new URL(origin).port || "443"}:${address}`);
  }
  return { origin, gitArgs };
}
