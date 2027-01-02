import semver from "semver";
import type {
  AdvisorySeverity,
  AdvisorySignal,
  DependencyChange,
  KnownAdvisory,
  PackageAnalyzerConfig,
  ProgressCallback,
} from "./types";
import { nearestLockfiles, parseLockfile, type Lockfile } from "./lockfile";

const OSV_QUERY = "https://api.osv.dev/v1/query";
const MAX_CONCURRENT = 5;
const MAX_PAGES = 5;
const TIMEOUT_MS = 10_000;

/** A prod dependency with a critical advisory is always "critical", high is "high", and so on. */
const SEVERITY_SCORE: Record<AdvisorySeverity, number> = { critical: 100, high: 60, moderate: 36, low: 16 };
const SEVERITY_ORDER: AdvisorySeverity[] = ["critical", "high", "moderate", "low"];

interface OsvVuln {
  id: string;
  summary?: string;
  withdrawn?: string;
  database_specific?: { severity?: string };
  affected?: {
    package?: { name?: string; ecosystem?: string };
    ranges?: { type?: string; events?: { introduced?: string; fixed?: string }[] }[];
  }[];
}

/**
 * Look up each dependency's installed version in the public advisory database
 * (OSV.dev, which includes GitHub's advisories). No model is involved: a version
 * either has published advisories or it does not.
 *
 * Only a known version is checked: an exact version in package.json, or the
 * version the nearest lockfile installs for the declared range.
 * shortcut: a range with no lockfile entry is not checked (reported as skipped);
 * upgrade by resolving it against the registry's version list.
 */
export async function checkAdvisories(
  deps: DependencyChange[],
  lockfiles: Lockfile[],
  config: PackageAnalyzerConfig,
  analysisId: string,
  onProgress?: ProgressCallback,
): Promise<AdvisorySignal[]> {
  const progress = (message: string, pkg?: string) =>
    onProgress?.({ type: "dep-analysis-progress", analysisId, step: "advisory-check", package: pkg, message });

  const parsed = lockfiles.map((l) => ({ file: l.file, versions: parseLockfile(l.file, l.content) }));

  // One lookup per package@version, remembering one file that declares it.
  const targets = new Map<string, { name: string; version: string; file: string }>();
  let skipped = 0;
  for (const dep of deps) {
    if (dep.changeType === "removed") continue;
    // Private packages are not in the public database, and their names stay here.
    if (config.privateScopes.some((scope) => dep.name.startsWith(scope))) continue;
    const version = resolveVersion(dep, nearestLockfiles(dep.file, parsed));
    if (!version) {
      if (semver.validRange(dep.version)) skipped++;
      continue;
    }
    const key = `${dep.name}@${version}`;
    if (!targets.has(key)) targets.set(key, { name: dep.name, version, file: dep.file });
  }

  if (skipped > 0) {
    progress(`${skipped} dependenc${skipped === 1 ? "y" : "ies"} not checked for known vulnerabilities: no exact version and no lockfile entry`);
  }
  const unique = [...targets.values()];
  if (unique.length === 0) return [];
  progress(`Checking ${unique.length} package version${unique.length === 1 ? "" : "s"} for known vulnerabilities...`);

  const byPackage = new Map<string, AdvisorySignal>();
  let failed = 0;
  for (let i = 0; i < unique.length; i += MAX_CONCURRENT) {
    const batch = unique.slice(i, i + MAX_CONCURRENT);
    const results = await Promise.all(batch.map((t) => queryOsv(t.name, t.version)));
    results.forEach((vulns, idx) => {
      const target = batch[idx];
      if (!vulns) {
        failed++;
        return;
      }
      const signal = toSignal(target, vulns);
      // The same package at several versions (monorepo): report the worst one.
      if (signal && signal.riskScore > (byPackage.get(target.name)?.riskScore ?? 0)) byPackage.set(target.name, signal);
    });
  }

  if (failed > 0) {
    console.warn(`[package-analyzer:advisory] lookup failed for ${failed} of ${unique.length} package versions`);
    progress(`Known-vulnerability lookup failed for ${failed} package version${failed === 1 ? "" : "s"}; this result does not cover them`);
  }
  for (const s of byPackage.values()) {
    console.log(`[package-analyzer:advisory] ${s.package}@${s.checkedVersion}: ${s.signals[0]}`);
    progress(`${s.package}: ${s.signals[0]}`, s.package);
  }
  return [...byPackage.values()];
}

/** The exact version to check, or null when it is not known. */
export function resolveVersion(
  dep: Pick<DependencyChange, "name" | "version">,
  lockfiles: { versions: Map<string, string[]> }[],
): string | null {
  const exact = semver.valid(dep.version);
  if (exact) return exact;
  // workspace:, file:, git URLs, npm: aliases and dist-tags are not semver ranges.
  const range = semver.validRange(dep.version);
  if (!range) return null;
  const installed = lockfiles
    .flatMap((l) => l.versions.get(dep.name) ?? [])
    .filter((v) => semver.valid(v) && semver.satisfies(v, range, { includePrerelease: true }));
  // A lockfile can hold other copies pulled in by other packages; the direct one is the highest that fits the range.
  return installed.sort(semver.rcompare)[0] ?? null;
}

/** All advisories for one package version, or null when the lookup failed. */
async function queryOsv(name: string, version: string): Promise<OsvVuln[] | null> {
  const vulns: OsvVuln[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = JSON.stringify({ package: { name, ecosystem: "npm" }, version, page_token: pageToken });
    let data: { vulns?: OsvVuln[]; next_page_token?: string } | null = null;
    for (let attempt = 0; attempt < 2 && !data; attempt++) {
      try {
        const resp = await fetch(OSV_QUERY, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (resp.ok) data = (await resp.json()) as { vulns?: OsvVuln[]; next_page_token?: string };
      } catch {
        // retried once, then reported as a failed lookup
      }
    }
    if (!data) return null;
    vulns.push(...(data.vulns ?? []));
    pageToken = data.next_page_token;
    if (!pageToken) return vulns;
  }
  return vulns;
}

function toSignal(
  target: { name: string; version: string; file: string },
  vulns: OsvVuln[],
): AdvisorySignal | null {
  const advisories: KnownAdvisory[] = vulns
    .filter((v) => !v.withdrawn)
    .map((v) => ({
      id: v.id,
      severity: severityOf(v),
      summary: v.summary ?? "No summary published",
      fixedIn: fixedIn(v, target.name, target.version),
    }))
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  if (advisories.length === 0) return null;

  // Upgrading to the highest "fixed in" closes every advisory, when each one has a fix.
  const fixes = advisories.map((a) => a.fixedIn);
  const patchedVersion = fixes.every((f): f is string => !!f) ? fixes.sort(semver.rcompare)[0] : undefined;

  const counts = SEVERITY_ORDER
    .map((s) => [s, advisories.filter((a) => a.severity === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${s}`)
    .join(", ");
  const n = advisories.length;
  const signals = [
    `${n} known vulnerabilit${n === 1 ? "y" : "ies"} in ${target.name}@${target.version} (${target.file}): ${counts}. ` +
      (patchedVersion ? `Fixed in ${patchedVersion}.` : "No patched version covers all of them yet."),
    ...advisories.slice(0, 3).map((a) =>
      `${a.severity.toUpperCase()} ${a.id}: ${a.summary}${a.fixedIn ? ` (fixed in ${a.fixedIn})` : ""}`),
  ];

  return {
    package: target.name,
    checkedVersion: target.version,
    advisories,
    patchedVersion,
    signals,
    riskScore: SEVERITY_SCORE[advisories[0].severity],
  };
}

function severityOf(v: OsvVuln): AdvisorySeverity {
  const s = v.database_specific?.severity?.toLowerCase();
  if (s === "critical" || s === "high" || s === "moderate" || s === "low") return s;
  // MAL- records are confirmed malicious packages and carry no severity field.
  return v.id.startsWith("MAL-") ? "critical" : "moderate";
}

/** The first patched version on the release line this version sits on. */
function fixedIn(v: OsvVuln, name: string, version: string): string | undefined {
  const clean = (x: string | undefined) => semver.valid(x) ?? semver.coerce(x)?.version ?? "0.0.0";
  for (const affected of v.affected ?? []) {
    if (affected.package?.name !== name || affected.package?.ecosystem !== "npm") continue;
    for (const range of affected.ranges ?? []) {
      if (range.type !== "SEMVER") continue;
      let introduced = "0.0.0";
      for (const event of range.events ?? []) {
        if (event.introduced !== undefined) introduced = clean(event.introduced);
        if (event.fixed && semver.valid(event.fixed) && semver.gte(version, introduced) && semver.lt(version, event.fixed)) {
          return event.fixed;
        }
      }
    }
  }
  return undefined;
}
