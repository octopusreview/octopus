import { expect, test } from "bun:test";
import { join } from "node:path";

// The connector stops at the first setting it is missing, so the message shows how far each set of names got.
const runner = join(import.meta.dir, "../../../../packages/forgejo-connector/src/runner.ts");
const token = `ofc_${"a".repeat(64)}`;
function stopsAt(env: Record<string, string>): string {
  const run = Bun.spawnSync([process.execPath, "--no-env-file", runner], { env: { PATH: process.env.PATH ?? "", ...env } });
  return run.stderr.toString().trim();
}

test("the connector reads its address and token under the new names or the earlier ones", () => {
  const forgejo = { FORGEJO_URL: "https://forgejo.example" };
  expect(stopsAt(forgejo)).toBe("Set MERGWELL_URL and FORGEJO_URL to HTTPS origins");
  for (const prefix of ["MERGWELL", "OCTOPUS"]) {
    const url = { ...forgejo, [`${prefix}_URL`]: "https://cloud.example" };
    expect(stopsAt(url)).toBe("Set a valid MERGWELL_CONNECTOR_TOKEN");
    expect(stopsAt({ ...url, [`${prefix}_CONNECTOR_TOKEN`]: token })).toBe("Set FORGEJO_TOKEN to the local Forgejo access token");
  }
  // When both are set the new name is used: a bad new token is not rescued by a good old one.
  expect(stopsAt({ ...forgejo, MERGWELL_URL: "https://cloud.example", MERGWELL_CONNECTOR_TOKEN: "bad", OCTOPUS_CONNECTOR_TOKEN: token }))
    .toBe("Set a valid MERGWELL_CONNECTOR_TOKEN");
});
