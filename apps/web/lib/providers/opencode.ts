import "server-only";
import { AiProviderFailure, rememberProviderRoute, type KeyOwner } from "../provider-failure";
import { prisma } from "@octopus/db";
import { decryptStringMaybeLegacy } from "@/lib/crypto";
import type { Provider, AiCreateParams, AiResponse } from "./index";
import { callOpenAiGateway } from "./openai-gateway";
import { customerFetch } from "@/lib/public-fetch";
import { validateProviderUrl } from "./url-validation";

/**
 * OpenCode — an OpenAI-compatible gateway, same shape as ACPX with its own
 * config. Configurable per-org (Organization.opencodeBaseUrl + opencodeApiKey),
 * which overrides the deployment-wide env default:
 *   OPENCODE_BASE_URL — gateway origin
 *   OPENCODE_API_KEY  — bearer token for the gateway
 * Model ids are namespaced "opencode:<model>".
 *
 * The per-org key is stored encrypted at rest like the other BYOK keys, so it
 * is decrypted here before use. SSRF validation is applied only to the per-org
 * (org-admin supplied) base URL; the env-configured OPENCODE_BASE_URL is
 * operator-controlled and may legitimately point at an internal host, so it is
 * only normalized to an origin (private ranges allowed).
 */
async function resolveConfig(orgId?: string | null): Promise<{ baseUrl: string; apiKey: string; keyOwner: KeyOwner } | null> {
  // Per-org config overrides the deployment env default.
  if (orgId) {
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { opencodeBaseUrl: true, opencodeApiKey: true },
    });
    if (org?.opencodeBaseUrl && org?.opencodeApiKey) {
      return { baseUrl: validateProviderUrl(org.opencodeBaseUrl), apiKey: decryptStringMaybeLegacy(org.opencodeApiKey), keyOwner: "organization" };
    }
  }
  const envBase = process.env.OPENCODE_BASE_URL;
  const envKey = process.env.OPENCODE_API_KEY;
  if (envBase && envKey) return { baseUrl: validateProviderUrl(envBase, { hosted: false }), apiKey: envKey, keyOwner: "platform" };
  return null;
}

export const opencodeProvider: Provider = {
  name: "opencode",
  supportsJsonSchema: true,
  async create(
    params: AiCreateParams,
    _apiKey?: string | null,
    orgId?: string | null,
  ): Promise<AiResponse> {
    const config = await resolveConfig(orgId);
    if (!config) {
      throw new Error(
        "OpenCode is not configured — set OPENCODE_BASE_URL and OPENCODE_API_KEY, or " +
          "configure opencodeBaseUrl and opencodeApiKey on the organization.",
      );
    }
    try {
      return await callOpenAiGateway(params, {
        name: "opencode",
        modelPrefix: "opencode:",
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        // Only the org-supplied URL is untrusted; the SDK always passes a URL, never a Request.
        ...(config.keyOwner === "organization" ? { fetch: (input, init) => customerFetch(input as string | URL, init) } : {}),
      });
    } catch (error) {
      throw rememberProviderRoute(new AiProviderFailure(error, "opencode", params.model, config.keyOwner), orgId,
        async () => JSON.stringify(await resolveConfig(orgId)) === JSON.stringify(config));
    }
  },
};
