import "server-only";
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { isPublicForgejoAddress as isPublicAddress } from "@octopus/forgejo-connector/http";
import { allowsPrivateDestinations } from "@/lib/self-hosted";

/**
 * Requests to an address that an organization can set: a custom AI endpoint or
 * a self-managed GitLab server.
 *
 * Checking the text of a URL is not enough. A public-looking name can resolve to
 * a private address, it can resolve differently a second time (DNS rebinding),
 * and an allowed server can redirect to a private one. So this resolves the name
 * once, requires every answer to be public, connects only to those answers, and
 * repeats all of that for each redirect.
 */
export type ResolvedAddress = { address: string; family: number };

type Network = {
  resolve(hostname: string): Promise<ResolvedAddress[]>;
  isAllowed(address: string): boolean;
};

const publicNetwork: Network = {
  resolve: (hostname) => lookup(hostname, { all: true, verbatim: true }),
  isAllowed: isPublicAddress,
};

const CONNECT_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 300_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const CREDENTIAL_HEADERS = ["authorization", "cookie", "private-token", "proxy-authorization"];

export class BlockedDestinationError extends Error {
  constructor() {
    super("This address does not resolve to a public network address. Private, loopback, link-local and reserved addresses are only supported on self-hosted Octopus.");
    this.name = "BlockedDestinationError";
  }
}

/** Resolve a hostname and return its addresses only when all of them are public. */
export async function resolvePublicAddresses(
  hostname: string,
  network: Network = publicNetwork,
): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await network.resolve(host);
  if (addresses.length === 0 || addresses.some(({ address }) => !network.isAllowed(address))) {
    throw new BlockedDestinationError();
  }
  return addresses;
}

/** The same shape as a failed global fetch, so existing error handling keeps working. */
function fetchFailed(cause: unknown): TypeError {
  return Object.assign(new TypeError("fetch failed"), { cause });
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function requestBody(body: RequestInit["body"], headers: Headers): string | Uint8Array | undefined {
  if (body == null) return undefined;
  if (typeof body === "string" || body instanceof Uint8Array) return body;
  if (body instanceof URLSearchParams) {
    if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    return body.toString();
  }
  throw new TypeError("Unsupported request body");
}

function toResponse(message: IncomingMessage, method: string): Response {
  try {
    const encoding = message.headers["content-encoding"];
    if (encoding && encoding.toLowerCase() !== "identity") throw new TypeError("Unsupported response encoding");
    const headers = new Headers();
    for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
    const status = message.statusCode ?? 0;
    const hasBody = method !== "HEAD" && !NULL_BODY_STATUSES.has(status);
    if (!hasBody) message.resume();
    return new Response(hasBody ? (Readable.toWeb(message) as unknown as ReadableStream<Uint8Array>) : null, {
      status, statusText: message.statusMessage, headers,
    });
  } catch (error) {
    message.destroy();
    throw error;
  }
}

/** The network is replaceable so that tests can use a local server. */
export function createPublicFetch(network: Network = publicNetwork) {
  async function send(url: URL, init: RequestInit, redirects: number): Promise<Response> {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError("Only http(s) addresses are supported");
    if (url.username || url.password) throw new TypeError("Addresses must not contain credentials");
    const { signal } = init;
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = requestBody(init.body, headers);
    if (!headers.has("accept")) headers.set("accept", "*/*");
    if (!headers.has("user-agent")) headers.set("user-agent", "Octopus");
    headers.set("accept-encoding", "identity");

    const addresses = await abortable(resolvePublicAddresses(url.hostname, network), signal).catch((error) => {
      throw signal?.aborted || error instanceof BlockedDestinationError ? error : fetchFailed(error);
    });
    // Node must never resolve the name again: these addresses are the ones that were checked.
    const pinned: LookupFunction = (_hostname, options, callback) => queueMicrotask(() => {
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });

    const message = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method, headers: Object.fromEntries(headers), agent: false, lookup: pinned, signal: signal ?? undefined,
      }, resolve);
      req.on("error", (error) => reject(signal?.aborted ? signal.reason : fetchFailed(error)));
      req.setTimeout(IDLE_TIMEOUT_MS, () => req.destroy(Object.assign(new Error("Connection idle for too long"), { code: "ETIMEDOUT" })));
      req.once("socket", (socket) => {
        if (!socket.connecting) return;
        const timer = setTimeout(
          () => req.destroy(Object.assign(new Error("Connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" })),
          CONNECT_TIMEOUT_MS,
        );
        const stop = () => clearTimeout(timer);
        socket.once("connect", stop);
        socket.once("close", stop);
      });
      req.end(body);
    });

    const location = message.headers.location;
    if (!location || !REDIRECT_STATUSES.has(message.statusCode ?? 0) || init.redirect === "manual") {
      return toResponse(message, method);
    }
    message.destroy();
    if (init.redirect === "error" || (method !== "GET" && method !== "HEAD") || redirects >= MAX_REDIRECTS) {
      throw new TypeError("The server redirected this request. Set the final address instead.");
    }
    const next = new URL(location, url);
    if (next.origin !== url.origin) for (const name of CREDENTIAL_HEADERS) headers.delete(name);
    return send(next, { ...init, headers }, redirects + 1);
  }

  return (input: string | URL, init: RequestInit = {}): Promise<Response> => send(new URL(input), init, 0);
}

const publicFetch = createPublicFetch();

/**
 * `fetch` for an address that an organization set. Self-hosted deployments may
 * reach private networks, because the operator and the customer are the same.
 */
export async function customerFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  return allowsPrivateDestinations() ? globalThis.fetch(input, init) : publicFetch(input, init);
}

/** Whether `customerFetch` would connect to this address. Use it for early feedback only. */
export async function isAllowedDestination(address: string): Promise<boolean> {
  if (allowsPrivateDestinations()) return true;
  try {
    await resolvePublicAddresses(new URL(address).hostname);
    return true;
  } catch {
    return false;
  }
}
