import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.NIGHTSHIFT_DATA_DIR = mkdtempSync(join(tmpdir(), "nightshift-pub-"));
process.env.GITHUB_TOKEN = "test-token";
process.env.NIGHTSHIFT_REPO = "o/sandbox";
process.env.NIGHTSHIFT_DATA_REPO = "o/project";

const { publishToGitHub, safePublish } = await import("../src/report.ts");
const store = await import("../src/store.ts");
const { loadEnv } = await import("../src/env.ts");

interface Call {
  method: string;
  url: string;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A fake GitHub: the data branch does not exist yet, files are new. */
function installFakeGitHub(failPuts = false): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.includes("/git/ref/heads/night-shift-data")) return json(404, { message: "Not Found" });
    if (url.includes("/git/ref/heads/main")) return json(200, { object: { sha: "base" } });
    if (method === "POST" && url.endsWith("/git/refs")) return json(201, {});
    if (method === "GET" && url.includes("/contents/")) return json(404, { message: "Not Found" });
    if (method === "PUT") return failPuts ? json(500, { message: "boom" }) : json(201, {});
    if (url.endsWith("/repos/o/project")) return json(200, { default_branch: "main" });
    return json(200, { object: { sha: "base" } });
  }) as typeof fetch;
  return calls;
}

test("the morning report, journal and state are committed to the data branch of the data repo", async () => {
  store.saveShift({ status: "running", startedAt: "2026-12-21T06:00:00.000Z", endsAt: "2026-12-21T14:00:00.000Z", intervalMin: 15, cronId: null, repo: "o/sandbox" });
  store.journal({ kind: "cycle_finished", message: "done", data: { labelled: 0 } });
  const calls = installFakeGitHub();
  const url = await publishToGitHub({ status: "Passed", url: "https://sonarcloud.io/x" });
  assert.equal(url, "https://github.com/o/project/blob/night-shift-data/MORNING_REPORT.md");
  const puts = calls.filter((c) => c.method === "PUT").map((c) => decodeURIComponent(c.url));
  assert.equal(puts.length, 7);
  assert.ok(puts.every((u) => u.includes("/repos/o/project/")));
  assert.ok(puts.some((u) => u.includes("shifts/2026-12-21/journal.jsonl")));
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/git/refs")), "creates the data branch");
});

test("a failing publish is journaled and never throws", async () => {
  installFakeGitHub(true);
  const url = await safePublish(null);
  assert.equal(url, null);
  assert.ok(store.readJournal().some((e) => e.kind === "error" && e.message.startsWith("Could not publish")));
});

test("concurrent publishes run one after the other", async () => {
  const calls = installFakeGitHub();
  const [a, b] = await Promise.all([safePublish(null), safePublish(null)]);
  assert.ok(a && b);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 14);
});

test("without a token nothing is published", async () => {
  const token = process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN;
  assert.equal(await publishToGitHub(null), null);
  process.env.GITHUB_TOKEN = token;
});

test("loadEnv fills only variables that are not already set", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-env-"));
  writeFileSync(join(dir, ".env"), "NS_TEST_NEW=from-file\nNS_TEST_KEEP=from-file\n");
  process.env.NS_TEST_KEEP = "from-shell";
  loadEnv(dir);
  assert.equal(process.env.NS_TEST_NEW, "from-file");
  assert.equal(process.env.NS_TEST_KEEP, "from-shell");
});
