import { test } from "node:test";
import assert from "node:assert/strict";
import { bumpPackageJson, checkDependencies, classifyUpdate, parseManifest, summarizeFindings } from "../src/deps.ts";
import type { DepFinding } from "../src/types.ts";

type Handler = (url: string, init?: RequestInit) => { status?: number; body?: unknown } | Error;

function fakeFetch(handler: Handler): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const result = handler(url, init);
    if (result instanceof Error) throw result;
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => result.body,
    } as Response;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("parseManifest reads package.json and skips non-registry specs", () => {
  const text = JSON.stringify({
    dependencies: {
      a: "^1.2.3",
      b: "~2.0.0",
      c: ">=3.1.0",
      d: "=4.0.0",
      e: "5.0.0",
      ws: "workspace:*",
      f: "file:../f",
      g: "git+https://github.com/x/y.git",
      h: "*",
      i: "latest",
      j: "https://example.com/j.tgz",
      k: "user/repo",
    },
    devDependencies: { dev: "^0.1.0" },
  });
  const deps = parseManifest("web/package.json", text);
  assert.deepEqual(
    deps.map((d) => `${d.name}@${d.version}`),
    ["a@1.2.3", "b@2.0.0", "c@3.1.0", "d@4.0.0", "e@5.0.0", "dev@0.1.0"],
  );
  assert.ok(deps.every((d) => d.ecosystem === "npm"));
});

test("parseManifest tolerates invalid JSON and unknown files", () => {
  assert.deepEqual(parseManifest("package.json", "{nope"), []);
  assert.deepEqual(parseManifest("package.json", "null"), []);
  assert.deepEqual(parseManifest("Cargo.toml", "[dependencies]"), []);
});

test("parseManifest reads requirements.txt", () => {
  const text = [
    "# comment",
    "",
    "requests==2.31.0",
    "flask[async]==3.0.0  # inline",
    "-r other.txt",
    "--index-url https://x",
    "django>=4.0",
    "numpy==1.*",
    "pytest==8.0.0 ; python_version > '3'",
  ].join("\r\n");
  const deps = parseManifest("requirements.txt", text);
  assert.deepEqual(deps, [
    { name: "requests", version: "2.31.0", ecosystem: "PyPI" },
    { name: "flask", version: "3.0.0", ecosystem: "PyPI" },
    { name: "pytest", version: "8.0.0", ecosystem: "PyPI" },
  ]);
});

test("classifyUpdate", () => {
  assert.equal(classifyUpdate("1.2.3", "2.0.0"), "major");
  assert.equal(classifyUpdate("1.2.3", "1.3.0"), "minor");
  assert.equal(classifyUpdate("1.2.3", "1.2.4"), "patch");
  assert.equal(classifyUpdate("1.2.3", "1.2.3"), "none");
  assert.equal(classifyUpdate("2.0.0", "1.9.9"), "none");
  assert.equal(classifyUpdate("^1.2.3", "v1.2.4"), "patch");
  assert.equal(classifyUpdate("1.2", "1.2.1"), "patch");
  assert.equal(classifyUpdate("1.0.0-beta.1", "1.0.0"), "patch");
  assert.equal(classifyUpdate("abc", "1.0.0"), "unknown");
  assert.equal(classifyUpdate("1.0.0", "main"), "unknown");
});

const deps = [
  { name: "left-pad", version: "1.0.0", ecosystem: "npm" as const },
  { name: "@scope/pkg", version: "2.0.0", ecosystem: "npm" as const },
  { name: "requests", version: "2.0.0", ecosystem: "PyPI" as const },
];

test("checkDependencies combines registry and OSV data", async () => {
  const { fetchImpl, calls } = fakeFetch((url, init) => {
    if (url === "https://registry.npmjs.org/left-pad/latest") return { body: { version: "1.0.1" } };
    if (url === "https://registry.npmjs.org/@scope%2Fpkg/latest") return { body: { version: "3.0.0" } };
    if (url === "https://pypi.org/pypi/requests/json") return { body: { info: { version: "2.0.0" } } };
    if (url === "https://api.osv.dev/v1/querybatch") {
      const sent = JSON.parse(String(init?.body)) as { queries: { package: { name: string; ecosystem: string }; version: string }[] };
      assert.equal(sent.queries.length, 3);
      assert.deepEqual(sent.queries[2], { package: { name: "requests", ecosystem: "PyPI" }, version: "2.0.0" });
      return { body: { results: [{}, { vulns: [{ id: "GHSA-1" }, { id: "GHSA-2", summary: "inline", database_specific: { severity: "LOW" } }] }, {}] } };
    }
    if (url === "https://api.osv.dev/v1/vulns/GHSA-1") return { body: { summary: "bad bug", database_specific: { severity: "HIGH" } } };
    return { status: 404 };
  });
  const findings = await checkDependencies(deps, fetchImpl);
  assert.equal(findings.length, 3);
  assert.equal(findings[0].updateType, "patch");
  assert.equal(findings[0].latest, "1.0.1");
  assert.equal(findings[1].updateType, "major");
  assert.deepEqual(findings[1].vulnerabilities, [
    { id: "GHSA-1", summary: "bad bug", severity: "HIGH" },
    { id: "GHSA-2", summary: "inline", severity: "LOW" },
  ]);
  assert.equal(findings[2].updateType, "none");
  assert.equal(calls.filter((c) => c.endsWith("/vulns/GHSA-2")).length, 0);
});

test("checkDependencies isolates failing lookups and defaults severity", async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.includes("left-pad")) return new Error("network down");
    if (url.includes("@scope")) return { status: 500 };
    if (url.includes("pypi.org")) return { body: { info: { version: "2.1.0" } } };
    if (url.endsWith("/querybatch")) return { body: { results: [{}, {}, { vulns: [{ id: "PYSEC-1" }] }] } };
    return { status: 500 };
  });
  const findings = await checkDependencies(deps, fetchImpl);
  assert.equal(findings[0].latest, null);
  assert.equal(findings[0].updateType, "unknown");
  assert.equal(findings[1].updateType, "unknown");
  assert.equal(findings[2].updateType, "minor");
  assert.deepEqual(findings[2].vulnerabilities, [{ id: "PYSEC-1", summary: "", severity: "UNKNOWN" }]);
});

test("checkDependencies survives an OSV outage", async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.includes("osv.dev")) return new Error("boom");
    return { body: { version: "9.9.9", info: { version: "9.9.9" } } };
  });
  const findings = await checkDependencies(deps, fetchImpl);
  assert.ok(findings.every((f) => f.vulnerabilities.length === 0 && f.updateType === "major"));
});

test("checkDependencies honors max, concurrency and the lookup cap", async () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ name: `p${i}`, version: "1.0.0", ecosystem: "npm" as const }));
  let active = 0;
  let peak = 0;
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    let body: unknown = { version: "1.0.0" };
    if (url.endsWith("/querybatch")) {
      body = { results: Array.from({ length: 30 }, (_, i) => ({ vulns: [{ id: `V${i}` }] })) };
    }
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  const findings = await checkDependencies(many, fetchImpl, { max: 30 });
  assert.equal(findings.length, 30);
  assert.ok(peak <= 6, `peak concurrency ${peak}`);
  assert.equal(calls.filter((c) => c.includes("/v1/vulns/")).length, 15);
  assert.equal(findings[29].vulnerabilities[0].severity, "UNKNOWN");
});

test("bumpPackageJson keeps prefixes, formatting and trailing newline", () => {
  const text = `{
  "name": "x",
  "scripts": { "a": "echo" },
  "dependencies": {
    "a": "^1.0.0",
    "b": "~2.0.0",
    "c": "3.0.0",
    "ws": "workspace:*"
  },
  "devDependencies": {
    "d": ">=4.0.0"
  }
}
`;
  const out = bumpPackageJson(text, [
    { name: "a", to: "1.5.0" },
    { name: "b", to: "2.0.9" },
    { name: "c", to: "4.0.0" },
    { name: "d", to: "5.0.0" },
    { name: "ws", to: "9.0.0" },
    { name: "missing", to: "1.0.0" },
  ]);
  assert.equal(
    out,
    text
      .replace('"^1.0.0"', '"^1.5.0"')
      .replace('"~2.0.0"', '"~2.0.9"')
      .replace('"3.0.0"', '"4.0.0"')
      .replace('">=4.0.0"', '">=5.0.0"'),
  );
  assert.ok(out.endsWith("}\n"));
  assert.deepEqual(JSON.parse(out).dependencies.ws, "workspace:*");
});

test("bumpPackageJson handles scoped names and no updates", () => {
  const text = '{\n  "dependencies": {\n    "@a/b.c": "^1.0.0"\n  }\n}\n';
  assert.equal(bumpPackageJson(text, [{ name: "@a/b.c", to: "^1.1.0" }]), text.replace("^1.0.0", "^1.1.0"));
  assert.equal(bumpPackageJson(text, []), text);
});

function finding(name: string, updateType: DepFinding["updateType"], latest: string | null, vulnerable = false): DepFinding {
  return {
    name,
    ecosystem: "npm",
    current: "1.0.0",
    latest,
    updateType,
    vulnerabilities: vulnerable ? [{ id: "X", summary: "", severity: "HIGH" }] : [],
  };
}

test("summarizeFindings", () => {
  const summary = summarizeFindings([
    finding("patchy", "patch", "1.0.1"),
    finding("minor", "minor", "1.1.0"),
    finding("big", "major", "2.0.0"),
    finding("bigvuln", "major", "3.0.0", true),
    finding("vulnminor", "minor", "1.4.0", true),
    finding("same", "none", "1.0.0"),
    finding("unk", "unknown", null),
  ]);
  assert.equal(summary.outdated, 5);
  assert.equal(summary.major, 2);
  assert.equal(summary.vulnerable, 2);
  assert.deepEqual(summary.safeUpdates, [
    { name: "patchy", to: "1.0.1" },
    { name: "minor", to: "1.1.0" },
    { name: "vulnminor", to: "1.4.0" },
  ]);
});
