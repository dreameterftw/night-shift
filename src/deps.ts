import type { DepFinding } from "./types.ts";

export type Ecosystem = "npm" | "PyPI";
export interface ManifestDep {
  name: string;
  version: string;
  ecosystem: Ecosystem;
}
export type UpdateType = DepFinding["updateType"];
type FetchLike = typeof fetch;
type Vulnerability = DepFinding["vulnerabilities"][number];

const MAX_VULN_LOOKUPS = 15;
const CONCURRENCY = 6;
const RANGE_PREFIX = /^(?:>=|<=|\^|~|=|>|<)\s*/;
const PLAIN_VERSION = /^\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.+-]+)?$/;

// ---------------------------------------------------------------- manifests

function cleanNpmVersion(spec: unknown): string | null {
  if (typeof spec !== "string") return null;
  const trimmed = spec.trim();
  if (trimmed === "" || trimmed === "*" || trimmed === "latest") return null;
  if (/^(?:workspace:|file:|link:|git|github:|https?:|npm:)/i.test(trimmed)) return null;
  if (trimmed.includes("/")) return null;
  const stripped = trimmed.replace(RANGE_PREFIX, "");
  return PLAIN_VERSION.test(stripped) ? stripped : null;
}

function parsePackageJson(text: string): ManifestDep[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  if (json === null || typeof json !== "object") return [];
  const record = json as Record<string, unknown>;
  const out: ManifestDep[] = [];
  for (const section of ["dependencies", "devDependencies"]) {
    const deps = record[section];
    if (deps === null || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
      const version = cleanNpmVersion(spec);
      if (version) out.push({ name, version, ecosystem: "npm" });
    }
  }
  return out;
}

const REQUIREMENT_LINE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*==\s*([^\s;,#]+)/;

function parseRequirementLine(raw: string): ManifestDep | null {
  const line = raw.replace(/(?:^|\s)#.*$/, "").trim();
  if (line === "" || line.startsWith("-")) return null;
  const match = REQUIREMENT_LINE.exec(line);
  if (!match) return null;
  const version = match[2];
  if (version.includes("*") || version.startsWith("=")) return null;
  return { name: match[1], version, ecosystem: "PyPI" };
}

function parseRequirements(text: string): ManifestDep[] {
  const out: ManifestDep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const dep = parseRequirementLine(raw);
    if (dep) out.push(dep);
  }
  return out;
}

export function parseManifest(path: string, text: string): ManifestDep[] {
  const file = path.split(/[\\/]/).pop() ?? path;
  if (file === "package.json") return parsePackageJson(text);
  if (file === "requirements.txt") return parseRequirements(text);
  return [];
}

// ----------------------------------------------------------------- semver

function parseVersion(v: string): { nums: number[]; pre: boolean } | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?([-+].*)?$/.exec(v.trim().replace(RANGE_PREFIX, ""));
  if (!match) return null;
  const nums = [match[1], match[2] ?? "0", match[3] ?? "0"].map(Number);
  return { nums, pre: match[4]?.startsWith("-") ?? false };
}

export function classifyUpdate(current: string, latest: string): UpdateType {
  const a = parseVersion(current);
  const b = parseVersion(latest);
  if (!a || !b) return "unknown";
  const kinds: UpdateType[] = ["major", "minor", "patch"];
  for (let i = 0; i < 3; i++) {
    if (b.nums[i] > a.nums[i]) return kinds[i];
    if (b.nums[i] < a.nums[i]) return "none";
  }
  return a.pre && !b.pre ? "patch" : "none";
}

// -------------------------------------------------------------- registries

async function getJson(fetchImpl: FetchLike, url: string): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as Record<string, unknown>;
}

async function fetchLatest(fetchImpl: FetchLike, dep: ManifestDep): Promise<string | null> {
  const name = encodeURIComponent(dep.name).replace(/^%40/, "@");
  if (dep.ecosystem === "npm") {
    const body = await getJson(fetchImpl, `https://registry.npmjs.org/${name}/latest`);
    return typeof body.version === "string" ? body.version : null;
  }
  const body = await getJson(fetchImpl, `https://pypi.org/pypi/${name}/json`);
  const info = body.info as { version?: unknown } | undefined;
  return typeof info?.version === "string" ? info.version : null;
}

async function safeLatest(fetchImpl: FetchLike, dep: ManifestDep): Promise<string | null> {
  try {
    return await fetchLatest(fetchImpl, dep);
  } catch {
    return null;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

// --------------------------------------------------------------------- OSV

interface OsvRef {
  id: string;
  summary?: string;
  database_specific?: { severity?: unknown };
}

function severityOf(v: OsvRef | undefined): string {
  const sev = v?.database_specific?.severity;
  return typeof sev === "string" && sev !== "" ? sev : "UNKNOWN";
}

async function queryBatch(fetchImpl: FetchLike, deps: ManifestDep[]): Promise<OsvRef[][]> {
  const empty = deps.map(() => [] as OsvRef[]);
  if (deps.length === 0) return empty;
  try {
    const res = await fetchImpl("https://api.osv.dev/v1/querybatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: deps.map((d) => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: d.version })),
      }),
    });
    if (!res.ok) return empty;
    const body = (await res.json()) as { results?: { vulns?: OsvRef[] }[] };
    return deps.map((_, i) => (body.results?.[i]?.vulns ?? []).filter((v) => typeof v?.id === "string"));
  } catch {
    return empty;
  }
}

async function lookupVuln(fetchImpl: FetchLike, id: string): Promise<OsvRef | undefined> {
  try {
    const body = await getJson(fetchImpl, `https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`);
    return { id, summary: body.summary as string | undefined, database_specific: body.database_specific as OsvRef["database_specific"] };
  } catch {
    return undefined;
  }
}

async function resolveVulns(fetchImpl: FetchLike, perDep: OsvRef[][]): Promise<Vulnerability[][]> {
  const details = new Map<string, OsvRef | undefined>();
  const toLookup: string[] = [];
  for (const vulns of perDep) {
    for (const v of vulns) {
      if (details.has(v.id) || toLookup.includes(v.id)) continue;
      const complete = typeof v.summary === "string" && v.database_specific?.severity !== undefined;
      if (complete) details.set(v.id, v);
      else if (toLookup.length < MAX_VULN_LOOKUPS) toLookup.push(v.id);
    }
  }
  const fetched = await mapLimit(toLookup, CONCURRENCY, (id) => lookupVuln(fetchImpl, id));
  toLookup.forEach((id, i) => details.set(id, fetched[i]));
  return perDep.map((vulns) =>
    vulns.map((v) => {
      const detail = details.get(v.id) ?? v;
      return { id: v.id, summary: detail.summary ?? v.summary ?? "", severity: severityOf(detail) };
    }),
  );
}

// ------------------------------------------------------------ main checker

export async function checkDependencies(
  deps: ManifestDep[],
  fetchImpl: FetchLike = fetch,
  opts: { max?: number } = {},
): Promise<DepFinding[]> {
  const max = opts.max ?? 40;
  const selected = deps.slice(0, max);
  const latests = await mapLimit(selected, CONCURRENCY, (dep) => safeLatest(fetchImpl, dep));
  const osv = await queryBatch(fetchImpl, selected);
  const vulns = await resolveVulns(fetchImpl, osv);
  return selected.map((dep, i) => {
    const latest = latests[i];
    return {
      name: dep.name,
      ecosystem: dep.ecosystem,
      current: dep.version,
      latest,
      updateType: latest === null ? "unknown" : classifyUpdate(dep.version, latest),
      vulnerabilities: vulns[i],
    };
  });
}

// ------------------------------------------------------------------- bump

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bumpInSection(text: string, section: string, name: string, to: string): string {
  const header = new RegExp(`("${section}"\\s*:\\s*\\{)([^}]*)(\\})`);
  return text.replace(header, (_all, open: string, body: string, close: string) => {
    const entry = new RegExp(`("${escapeRegExp(name)}"\\s*:\\s*")(>=|<=|\\^|~|=)?(\\d[^"]*)(")`);
    const updated = body.replace(entry, (_m, key: string, prefix: string | undefined, _old: string, quote: string) => {
      return `${key}${prefix ?? ""}${to}${quote}`;
    });
    return `${open}${updated}${close}`;
  });
}

export function bumpPackageJson(text: string, updates: { name: string; to: string }[]): string {
  let out = text;
  for (const update of updates) {
    const to = update.to.trim().replace(RANGE_PREFIX, "");
    for (const section of ["dependencies", "devDependencies"]) {
      out = bumpInSection(out, section, update.name, to);
    }
  }
  return out;
}

// ---------------------------------------------------------------- summary

export function summarizeFindings(f: DepFinding[]): {
  outdated: number;
  major: number;
  vulnerable: number;
  safeUpdates: { name: string; to: string }[];
} {
  const outdated = f.filter((x) => ["major", "minor", "patch"].includes(x.updateType));
  const safe = outdated.filter((x) => x.latest !== null && x.updateType !== "major");
  return {
    outdated: outdated.length,
    major: f.filter((x) => x.updateType === "major").length,
    vulnerable: f.filter((x) => x.vulnerabilities.length > 0).length,
    safeUpdates: safe.map((x) => ({ name: x.name, to: x.latest as string })),
  };
}
