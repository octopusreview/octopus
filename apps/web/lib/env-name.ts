/**
 * A server setting by its name without the prefix: `MERGWELL_<name>`, or
 * `OCTOPUS_<name>`, its name before the rename. An empty value counts as not
 * set, so a blank new name never hides a filled old one.
 */
export function mergwellEnv(
  name: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return env[`MERGWELL_${name}`] || env[`OCTOPUS_${name}`] || undefined;
}
