import "server-only";
import { observeAiRequest, completionEvidence, sdkRequestOptions } from "./request-evidence";
import OpenAI, { type ClientOptions } from "openai";
import type { AiCreateParams, AiResponse, AiProvider } from "./index";
import { stripLoneSurrogates } from "./sanitize";

/**
 * Shared implementation for OpenAI-compatible gateway providers (acp, opencode,
 * and future custom-endpoint providers). The base URL + bearer token can come
 * from env (deployment-trusted) OR from per-org configuration (org-admin
 * supplied). SSRF validation is applied by the caller's resolve path — only to
 * the per-org (user-supplied) URL, since env-configured gateways are operator-
 * controlled and may legitimately live on internal hosts. The baseUrl passed in
 * here is therefore already a validated, path-stripped origin.
 *
 * Caller supplies the provider name, the model-id namespace prefix to strip
 * (e.g. "acp:"), the gateway base URL, and the bearer token.
 */
export type GatewayCallOptions = {
  name: AiProvider;
  modelPrefix: string;
  baseUrl: string;
  apiKey: string;
  /** Required for an org-supplied baseUrl: pass a fetch that checks the resolved address. */
  fetch?: ClientOptions["fetch"];
};

export async function callOpenAiGateway(
  params: AiCreateParams,
  opts: GatewayCallOptions,
): Promise<AiResponse> {
  // Not cached across calls: with per-org config the base URL + token vary by
  // org, so a per-provider client singleton would leak one org's gateway/token
  // to another. opts.baseUrl is already a validated origin (path/query stripped
  // by the resolve path), so the SDK builds `<origin>/v1/chat/completions`.
  const baseURL = `${opts.baseUrl}/v1`;
  const client = new OpenAI({ apiKey: opts.apiKey, baseURL, fetch: opts.fetch });

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (params.system) messages.push({ role: "system", content: stripLoneSurrogates(params.system) });
  for (const m of params.messages) messages.push({ role: m.role, content: stripLoneSurrogates(m.content) });

  const model = params.model.startsWith(opts.modelPrefix)
    ? params.model.slice(opts.modelPrefix.length)
    : params.model;

  const response = await client.chat.completions.create(observeAiRequest(params, opts.name, {
    model,
    max_completion_tokens: params.maxTokens,
    messages,
    ...(params.responseSchema
      ? {
          response_format: {
            type: "json_schema" as const,
            json_schema: {
              name: params.responseSchema.name,
              schema: params.responseSchema.schema,
              strict: true,
            },
          },
        }
      : {}),
  }), sdkRequestOptions(params));

  const text = response.choices[0]?.message?.content ?? "";
  // Surface an empty completion as an error instead of returning a blank review
  // that downstream code would post as an empty PR comment.
  if (!text) {
    throw new Error(
      `${opts.name} gateway returned no text (finish_reason: ${response.choices[0]?.finish_reason ?? "unknown"})`,
    );
  }

  return {
    text,
    completion: completionEvidence(response.choices[0]?.finish_reason, ["stop"]),
    provider: opts.name,
    model: params.model,
    usage: {
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
      cacheReadTokens: response.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      cacheWriteTokens: 0,
    },
  };
}
