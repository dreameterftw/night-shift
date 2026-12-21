import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolate all state in a temp dir before the store module reads its location.
const dir = mkdtempSync(join(tmpdir(), "nightshift-"));
process.env.NIGHTSHIFT_DATA_DIR = dir;

const { parseEnv } = await import("../src/env.ts");
const store = await import("../src/store.ts");
const { renderBrief } = await import("../src/crew/prompts.ts");

test("parseEnv reads keys, skips comments and strips quotes", () => {
  const env = parseEnv('# comment\nA=1\n\nB = "two words"\nC=\'x\'\nBROKEN\n=nokey\nD=a=b');
  assert.deepEqual(env, { A: "1", B: "two words", C: "x", D: "a=b" });
});

test("crew state round-trips and fills defaults", () => {
  assert.equal(store.loadCrewState().cursor, null);
  store.updateCrewState((s) => {
    s.cursor = "2026-01-01T00:00:00Z";
  });
  const s = store.loadCrewState();
  assert.equal(s.cursor, "2026-01-01T00:00:00Z");
  assert.deepEqual(s.appliedRuns, []);
});

test("shift state has safe defaults", () => {
  assert.equal(store.loadShift().status, "idle");
  store.saveShift({ status: "running", startedAt: "a", endsAt: "b", intervalMin: 5, cronId: null, repo: "o/r" });
  assert.equal(store.loadShift().intervalMin, 5);
});

test("run scratch is keyed by run id and survives odd characters", () => {
  store.saveRunScratch("run/1:x", "scout", { n: 1 });
  store.saveRunScratch("run/1:x", "verify", [1, 2]);
  assert.deepEqual(store.loadRunScratch("run/1:x", "scout"), { n: 1 });
  assert.deepEqual(store.loadRunScratch("run/1:x", "verify"), [1, 2]);
  assert.equal(store.loadRunScratch("other", "scout"), undefined);
});

test("corrupt json falls back instead of crashing", () => {
  writeFileSync(join(dir, "broken.json"), "{not json");
  assert.deepEqual(store.readJson("broken.json", { ok: true }), { ok: true });
});

test("journal skips a line torn by a crash", () => {
  store.journal({ kind: "cycle_started", message: "one" });
  appendFileSync(join(dir, "journal.jsonl"), '{"at":"x","kind":"err');
  appendFileSync(join(dir, "journal.jsonl"), "\n");
  store.journal({ kind: "cycle_finished", message: "two" });
  const msgs = store.readJournal().map((e) => e.message);
  assert.deepEqual(msgs, ["one", "two"]);
});

test("renderBrief marks an empty batch and fences untrusted issue bodies", () => {
  assert.match(renderBrief("o/r", [], [], []), /NO_ISSUES/);
  const brief = renderBrief(
    "o/r",
    [{ number: 3, title: "Crash", body: "x".repeat(3000), labels: [], author: "a", createdAt: "t", updatedAt: "t", url: "u", comments: 0 }],
    [{ number: 1, title: "Old" }],
    ["bug"],
  );
  assert.match(brief, /<issue_body>/);
  assert.match(brief, /#1 Old/);
  assert.ok(brief.length < 3000);
});
