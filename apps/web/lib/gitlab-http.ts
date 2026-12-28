import "server-only";
import { isIP } from "node:net";
import { customerFetch, resolvePublicAddresses } from "@/lib/public-fetch";
import { allowsPrivateDestinations } from "@/lib/self-hosted";

export const GITLAB_CLOUD_HOST = "https://gitlab.com";

/**
 * `fetch` for the GitLab API. Only gitlab.com is a fixed address: an organization
 * chooses any other host, and that host chooses the pagination links it returns.
 */
export async function gitlabFetch(url: string, init?: RequestInit): Promise<Response> {
  return new URL(url).origin === GITLAB_CLOUD_HOST ? globalThis.fetch(url, init) : customerFetch(url, init);
}

/**
 * Git config that keeps a clone from a customer's GitLab server on the addresses
 * that were checked. Git resolves names and follows redirects itself, so it needs
 * the same limits as `customerFetch`. `http.curloptResolve` requires Git 2.37.
 */
export async function gitlabCloneConfig(host: string): Promise<Array<[key: string, value: string]>> {
  const url = new URL(host);
  if (url.origin === GITLAB_CLOUD_HOST || allowsPrivateDestinations()) return [];
  const addresses = await resolvePublicAddresses(url.hostname);
  const config: Array<[string, string]> = [["http.followRedirects", "false"]];
  if (!isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const pinned = addresses.map(({ address, family }) => (family === 6 ? `[${address}]` : address)).join(",");
    config.push(["http.curloptResolve", `${url.hostname}:${port}:${pinned}`]);
  }
  return config;
}
