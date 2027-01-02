import { afterEach, describe, expect, test } from "bun:test";
import { analyzeRepositoryDependencies, parseLockfile, type AnalysisProgressEvent } from "@octopus/package-analyzer";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const nextAdvisory = {
  id: "GHSA-test-crit-0001",
  summary: "Remote code execution in the image optimizer",
  database_specific: { severity: "CRITICAL" },
  affected: [
    { package: { name: "next", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "10.0.0" }, { fixed: "15.5.28" }] }] },
    { package: { name: "next", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "16.0.0" }, { fixed: "16.4.1" }] }] },
  ],
};

/** Stand-in for the npm registry and the advisory database; records every advisory lookup. */
function stubNetwork(vulnerable: Record<string, unknown[]>, opts: { advisoriesDown?: boolean } = {}) {
  const lookups: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.osv.dev/")) {
      if (opts.advisoriesDown) return new Response("down", { status: 503 });
      const q = JSON.parse(String(init?.body)) as { package: { name: string }; version: string };
      const key = `${q.package.name}@${q.version}`;
      lookups.push(key);
      return Response.json(vulnerable[key] ? { vulns: vulnerable[key] } : {});
    }
    if (url.includes("/downloads/")) return Response.json({ downloads: 5_000_000 });
    return Response.json({
      "dist-tags": { latest: "99.0.0" },
      time: { created: "2016-01-01T00:00:00Z" },
      maintainers: [{ name: "a" }, { name: "b" }],
      versions: { "99.0.0": {} },
    });
  }) as typeof fetch;
  return lookups;
}

const pkg = (deps: Record<string, string>, devDeps: Record<string, string> = {}) =>
  JSON.stringify({ dependencies: deps, devDependencies: devDeps });

describe("lockfile versions", () => {
  test("reads every supported lockfile format, scoped names included", () => {
    const npm = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "app" },
        "node_modules/next": { version: "15.1.0" },
        "node_modules/@types/node": { version: "25.6.0" },
        "node_modules/a/node_modules/semver": { version: "5.7.1" },
        "node_modules/semver": { version: "7.8.6" },
      },
    });
    expect(parseLockfile("package-lock.json", npm).get("next")).toEqual(["15.1.0"]);
    expect(parseLockfile("package-lock.json", npm).get("@types/node")).toEqual(["25.6.0"]);
    expect(parseLockfile("package-lock.json", npm).get("semver")).toEqual(["5.7.1", "7.8.6"]);

    const bun = `{
  "lockfileVersion": 1,
  "packages": {
    "@octopus/db": ["@octopus/db@workspace:packages/db"],
    "@types/node": ["@types/node@25.6.0", "", { "dependencies": { "undici-types": "~7.19.0" } }, "sha512-x"],
    "next": ["next@16.5.3", "", { "dependencies": { "@next/env": "16.5.3" } }, "sha512-y"],
  }
}`;
    expect(parseLockfile("bun.lock", bun).get("next")).toEqual(["16.5.3"]);
    expect(parseLockfile("bun.lock", bun).get("@types/node")).toEqual(["25.6.0"]);
    expect(parseLockfile("bun.lock", bun).has("@octopus/db")).toBe(false);

    const pnpm9 = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      next:
        specifier: ^15.1.0
        version: 15.1.0(react@19.0.0)
packages:
  '@types/node@25.6.0':
    resolution: {integrity: sha512-x}
  next@15.1.0:
    resolution: {integrity: sha512-y}
snapshots:
  next@15.1.0(react@19.0.0):
    dependencies:
      react: 19.0.0
`;
    expect(parseLockfile("pnpm-lock.yaml", pnpm9).get("next")).toEqual(["15.1.0"]);
    expect(parseLockfile("pnpm-lock.yaml", pnpm9).get("@types/node")).toEqual(["25.6.0"]);
    expect(parseLockfile("pnpm-lock.yaml", pnpm9).has("react")).toBe(false);
    expect(parseLockfile("pnpm-lock.yaml", "packages:\n  /next@14.2.3(react@18.2.0):\n    dev: false\n").get("next")).toEqual(["14.2.3"]);
    expect(parseLockfile("pnpm-lock.yaml", "packages:\n  /next/13.4.1_react@18.2.0:\n    dev: false\n").get("next")).toEqual(["13.4.1"]);

    const yarn1 = `# yarn lockfile v1

"@types/node@^25":
  version "25.6.0"
  resolved "https://registry.yarnpkg.com/x"

next@^15.1.0, next@^15.0.0:
  version "15.1.0"
  resolved "https://registry.yarnpkg.com/y"
`;
    expect(parseLockfile("yarn.lock", yarn1).get("next")).toEqual(["15.1.0"]);
    expect(parseLockfile("yarn.lock", yarn1).get("@types/node")).toEqual(["25.6.0"]);
    const berry = `__metadata:\n  version: 8\n\n"next@npm:^15.1.0":\n  version: 15.1.0\n  resolution: "next@npm:15.1.0"\n`;
    expect(parseLockfile("yarn.lock", berry).get("next")).toEqual(["15.1.0"]);

    expect(parseLockfile("package-lock.json", "not json").size).toBe(0);
  });
});

describe("known vulnerabilities in the package analyzer", () => {
  test("an exact vulnerable version is critical and the advice is to upgrade on the same release line", async () => {
    stubNetwork({ "next@15.1.0": [nextAdvisory] });
    const [report] = await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({ next: "15.1.0" }) }],
    });
    expect(report.package).toBe("next");
    expect(report.overallRisk).toBe("critical");
    expect(report.recommendation).toContain("Upgrade `next` from 15.1.0 to 15.5.28 or later");
    expect(report.recommendation).not.toContain("Remove");
    expect(report.signals.filter((s) => s.source === "advisory").map((s) => s.description).join("\n")).toContain("GHSA-test-crit-0001");
  });

  test("a range is checked at the version the nearest lockfile installs", async () => {
    const lookups = stubNetwork({ "next@15.1.0": [nextAdvisory] });
    const lock = (v: string) => JSON.stringify({ packages: { "node_modules/next": { version: v } } });
    const reports = await analyzeRepositoryDependencies({
      packageJsonContents: [
        { file: "apps/old/package.json", content: pkg({ next: "^15.1.0" }) },
        { file: "apps/new/package.json", content: pkg({ next: "^15.1.0" }) },
      ],
      lockfiles: [
        { file: "apps/old/package-lock.json", content: lock("15.1.0") },
        { file: "apps/new/package-lock.json", content: lock("15.5.28") },
      ],
    });
    expect(lookups.sort()).toEqual(["next@15.1.0", "next@15.5.28"]);
    const next = reports.find((r) => r.package === "next")!;
    expect(next.overallRisk).toBe("critical");
    expect(next.signals.map((s) => s.description).join("\n")).toContain("next@15.1.0 (apps/old/package.json)");
  });

  test("a patched lockfile version is not reported even though the range allows a vulnerable one", async () => {
    const lookups = stubNetwork({ "next@15.1.0": [nextAdvisory] });
    const reports = await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({ next: "^15.1.0" }) }],
      lockfiles: [{ file: "bun.lock", content: `"next": ["next@15.5.28", "", {}, "sha512-x"],` }],
    });
    expect(lookups).toEqual(["next@15.5.28"]);
    expect(reports.find((r) => r.package === "next")!.overallRisk).toBe("clean");
  });

  test("a range with no lockfile, and specs that are not versions, are not looked up and the scan says so", async () => {
    const lookups = stubNetwork({ "next@15.1.0": [nextAdvisory] });
    const events: AnalysisProgressEvent[] = [];
    await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({ next: "^15.1.0", mine: "workspace:*", tagged: "latest" }) }],
      onProgress: (e) => events.push(e),
    });
    expect(lookups).toEqual([]);
    expect(events.some((e) => e.step === "advisory-check" && e.message.startsWith("1 dependency not checked"))).toBe(true);
  });

  test("a trusted (allowlisted) package is still reported when its version is vulnerable, and only then", async () => {
    stubNetwork({ "next@15.1.0": [nextAdvisory] });
    const reports = await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({ next: "15.1.0", react: "19.0.0" }) }],
      config: { allowlist: ["next", "react"] },
    });
    expect(reports.map((r) => [r.package, r.overallRisk])).toEqual([["next", "critical"]]);
  });

  test("a vulnerable devDependency keeps the advisory's severity", async () => {
    stubNetwork({ "vitest@1.0.0": [{ id: "GHSA-test-high-0002", summary: "x", database_specific: { severity: "HIGH" } }] });
    const [report] = await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({}, { vitest: "1.0.0" }) }],
    });
    expect(report.overallRisk).toBe("high");
    expect(report.recommendation).toContain("no patched version");
  });

  test("a failed lookup is reported in the scan log instead of passing as clean", async () => {
    stubNetwork({}, { advisoriesDown: true });
    const events: AnalysisProgressEvent[] = [];
    await analyzeRepositoryDependencies({
      packageJsonContents: [{ file: "package.json", content: pkg({ next: "15.1.0" }) }],
      onProgress: (e) => events.push(e),
    });
    expect(events.some((e) => e.step === "advisory-check" && e.message.includes("lookup failed for 1 package version"))).toBe(true);
  });
});
