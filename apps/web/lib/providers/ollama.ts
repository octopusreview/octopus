import "server-only";
import { observeAiRequest, completionEvidence, sdkRequestOptions } from "./request-evidence";
import OpenAI, { type ClientOptions } from "openai";
import { prisma } from "@octopus/db";
import type { Provider, AiCreateParams, AiResponse } from "./index";
import { customerFetch } from "@/lib/public-fetch";
import { validateProviderUrl } from "./url-validation";
import { stripLoneSurrogates } from "./sanitize";

/**
 * Ollama exposes an OpenAI-compatible Chat Completions endpoint at
 * `<base>/v1/chat/completions`, so we reuse the OpenAI SDK with a custom
 * baseURL. Ollama ignores the API key but the SDK requires a non-empty value.
 *
 * Configured per deployment (operator-trusted) via env, matching the existing
 * `.env.example` keys:
 *   - OLLAMA_SERVER_URL            base URL (default http://localhost:11434)
 *   - OLLAMA_USERNAME / _PASSWORD  optional HTTP Basic auth for a proxied host
 *
 * Pricing is zero — Ollama runs on the operator's own infra; `ai-usage.ts`
 * treats `ollama` as a free provider (never bills the platform).
 */

const DEFAULT_BASE_URL = "http://localhost:11434";

// The SDK otherwise discards connection-timeout causes when wrapping fetch errors.
const withConnectTimeoutCause = (send: NonNullable<ClientOptions["fetch"]>): NonNullable<ClientOptions["fetch"]> => async (input, init) => {
  try {
    return await send(input, init);
  } catch (error) {
    const cause = (error as { cause?: { code?: unknown; syscall?: unknown } })?.cause;
    if (!init?.signal?.aborted && (cause?.code === "UND_ERR_CONNECT_TIMEOUT" || (cause?.code === "ETIMEDOUT" && cause.syscall === "connect"))) {
      throw Object.assign(new Error("Connection failed"), { code: "UND_ERR_CONNECT_TIMEOUT" });
    }
    throw error;
  }
};
const ollamaFetch = withConnectTimeoutCause((input, init) => globalThis.fetch(input, init));
// The SDK always passes a URL string or object, never a Request.
const orgOllamaFetch = withConnectTimeoutCause((input, init) => customerFetch(input as string | URL, init));

/**
 * Parse + sanitize the operator-supplied base URL: require http(s) and reduce
 * to a clean origin (drops any path/query so the SDK doesn't build `/v1/v1`).
 * Throws on a malformed value so a typo'd OLLAMA_SERVER_URL fails loudly at
 * first use instead of producing confusing request errors. Private/loopback
 * hosts are intentionally allowed — this is a deployment-operator env var and
 * Ollama is normally reached at localhost or an internal host (no SSRF surface:
 * the value is not user-supplied).
 */
export function normalizeServerUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`OLLAMA_SERVER_URL is not a valid URL: ${raw.slice(0, 80)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`OLLAMA_SERVER_URL must use http(s); got ${parsed.protocol}`);
  }
  return parsed.origin;
}

// Cached for the process lifetime: env vars are read once at first use, so a
// changed OLLAMA_SERVER_URL / credentials take effect on restart — same as the
// platform-key singletons in the other providers (anthropic/openai/grok/...).
let platformClient: OpenAI | null = null;

function getClient(): OpenAI {
  if (platformClient) return platformClient;

  const base = normalizeServerUrl(process.env.OLLAMA_SERVER_URL?.trim() || DEFAULT_BASE_URL);
  const username = process.env.OLLAMA_USERNAME;
  const password = process.env.OLLAMA_PASSWORD ?? "";
  const defaultHeaders = username
    ? { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` }
    : undefined;

  platformClient = new OpenAI({
    apiKey: "ollama", // ignored by Ollama; the SDK just requires a non-empty value
    baseURL: `${base}/v1`,
    defaultHeaders,
    fetch: ollamaFetch,
  });
  return platformClient;
}

/**
 * Per-org override: an org admin can set `Organization.ollamaBaseUrl` to point
 * at a non-default Ollama host, overriding the OLLAMA_SERVER_URL env default.
 * The URL is org-admin-supplied, so it becomes the target of a server-side
 * fetch — validate it before building a client and send requests through
 * `customerFetch`, which also checks the address the name resolves to (SSRF:
 * blocks loopback/RFC1918/link-local in hosted mode). Returns null when no per-org URL is set so the
 * caller falls back to the env-configured platform client.
 */
async function resolveOrgClient(orgId: string | null): Promise<OpenAI | null> {
  if (!orgId) return null;
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { ollamaBaseUrl: true },
  });
  if (!org?.ollamaBaseUrl) return null;
  const base = validateProviderUrl(org.ollamaBaseUrl);
  // Not cached: per-org base URLs vary, so the platformClient singleton can't
  // serve them. The env-level basic-auth credentials are host-specific and
  // intentionally not applied to a per-org host.
  return new OpenAI({ apiKey: "ollama", baseURL: `${base}/v1`, fetch: orgOllamaFetch });
}

export const ollamaProvider: Provider = {
  name: "ollama",
  supportsJsonSchema: false, // Ollama can be asked for JSON but doesn't enforce a schema yet
  async create(
    params: AiCreateParams,
    _apiKey?: string | null,
    orgId?: string | null,
  ): Promise<AiResponse> {
    // Per-org base URL overrides the env default; falls back to the cached
    // env-configured platform client otherwise.
    const client = (await resolveOrgClient(orgId ?? null)) ?? getClient();

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
    if (params.system) messages.push({ role: "system", content: stripLoneSurrogates(params.system) });
    for (const m of params.messages) messages.push({ role: m.role, content: stripLoneSurrogates(m.content) });

    // Mergwell namespaces local models as "ollama:<model>"; strip the prefix.
    const model = params.model.startsWith("ollama:") ? params.model.slice(7) : params.model;

    const response = await client.chat.completions.create(observeAiRequest(params, "ollama", {
      model,
      max_completion_tokens: params.maxTokens,
      messages,
    }), sdkRequestOptions(params));

    const text = response.choices[0]?.message?.content ?? "";

    return {
      text,
      completion: completionEvidence(response.choices[0]?.finish_reason, ["stop"]),
      provider: "ollama",
      model: params.model,
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  },
};
