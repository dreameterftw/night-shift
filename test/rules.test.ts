import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CREW_LABELS,
  extractJson,
  findDuplicate,
  normalizeDecision,
  priorityLabel,
  qualityGate,
  ruleTriage,
  typeLabel,
} from "../src/rules.ts";
import type { IssueLite, TriageDecision } from "../src/types.ts";

function makeIssue(over: Partial<IssueLite> = {}): IssueLite {
  return {
    number: 10,
    title: "Something",
    body: "",
    labels: [],
    author: "ada",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
    url: "https://example.test/10",
    comments: 0,
    ...over,
  };
}

function makeDecision(over: Partial<TriageDecision> = {}): TriageDecision {
  return {
    number: 10,
    type: "bug",
    priority: "P2",
    labels: ["bug", "P2-medium"],
    area: "core",
    summary: "s",
    duplicateOf: null,
    missingInfo: [],
    suggestedReply: "r",
    confidence: 0.9,
    source: "crew",
    ...over,
  };
}

const FULL_BUG =
  "Steps to reproduce: run it.\nVersion 1.2.3\nExpected: works. Actual: it fails.";

test("ruleTriage: crash is a bug with P1 priority", () => {
  const d = ruleTriage(makeIssue({ title: "App crashes on start", body: FULL_BUG }), []);
  assert.equal(d.type, "bug");
  assert.equal(d.priority, "P1");
  assert.equal(d.source, "rules");
  assert.equal(d.confidence, 0.45);
  assert.deepEqual(d.missingInfo, []);
  assert.deepEqual(d.labels, ["bug", "P1-high"]);
});

test("ruleTriage: crash in production is P0", () => {
  const d = ruleTriage(makeIssue({ title: "Crash in production", body: FULL_BUG }), []);
  assert.equal(d.priority, "P0");
});

test("ruleTriage: security and data loss are P0", () => {
  assert.equal(ruleTriage(makeIssue({ title: "Security hole in login", body: "error" }), []).priority, "P0");
  assert.equal(ruleTriage(makeIssue({ title: "Error causes data loss" }), []).priority, "P0");
});

test("ruleTriage: plain bug is P2 and missing info is listed", () => {
  const d = ruleTriage(makeIssue({ title: "Error when saving", body: "It just broke." }), []);
  assert.equal(d.type, "bug");
  assert.equal(d.priority, "P2");
  assert.equal(d.missingInfo.length, 3);
  assert.ok(d.labels.includes("needs-info"));
  assert.match(d.suggestedReply, /steps to reproduce/);
  assert.match(d.suggestedReply, /@ada/);
});

test("ruleTriage: feature, question, docs and chore", () => {
  assert.equal(ruleTriage(makeIssue({ title: "Support for YAML config" }), []).type, "feature");
  assert.equal(ruleTriage(makeIssue({ title: "How do I configure this" }), []).type, "question");
  assert.equal(ruleTriage(makeIssue({ title: "Is this supported?" }), []).type, "question");
  assert.equal(ruleTriage(makeIssue({ title: "Typo in README" }), []).type, "docs");
  const chore = ruleTriage(makeIssue({ title: "Bump the linter config" }), []);
  assert.equal(chore.type, "chore");
  assert.equal(chore.priority, "P3");
  assert.deepEqual(chore.missingInfo, []);
});

test("ruleTriage: flags duplicates", () => {
  const d = ruleTriage(makeIssue({ number: 10, title: "App crashes on startup" }), [
    { number: 3, title: "App crashes on startup" },
  ]);
  assert.equal(d.duplicateOf, 3);
  assert.ok(d.labels.includes("duplicate"));
  assert.match(d.suggestedReply, /#3/);
});

test("findDuplicate: ignores itself, newer issues and stop words", () => {
  const issue = { number: 5, title: "The login page is broken" };
  assert.equal(findDuplicate(issue, [{ number: 5, title: "The login page is broken" }]), null);
  assert.equal(findDuplicate(issue, [{ number: 9, title: "login page broken" }]), null);
  assert.equal(findDuplicate(issue, [{ number: 2, title: "Login page broken!" }]), 2);
});

test("findDuplicate: respects threshold and short tokens", () => {
  const issue = { number: 5, title: "Export csv fails" };
  const others = [{ number: 1, title: "Export pdf fails" }];
  assert.equal(findDuplicate(issue, others), null);
  assert.equal(findDuplicate(issue, others, 0.5), 1);
  assert.equal(findDuplicate({ number: 5, title: "a b" }, [{ number: 1, title: "a b" }]), null);
});

test("findDuplicate: picks the best match", () => {
  const issue = { number: 9, title: "database connection timeout error" };
  const got = findDuplicate(issue, [
    { number: 1, title: "database connection timeout" },
    { number: 2, title: "database connection timeout error" },
  ]);
  assert.equal(got, 2);
});

test("extractJson: bare object and array", () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson("[1,2]"), [1, 2]);
});

test("extractJson: fenced block with prose around it", () => {
  const text = 'Sure! Here you go:\n```json\n[{"number": 1}]\n```\nHope that helps [1].';
  assert.deepEqual(extractJson(text), [{ number: 1 }]);
});

test("extractJson: braces and brackets inside strings", () => {
  const text = 'Result: {"summary": "uses } and ] and \\" quotes", "n": [1]} trailing';
  assert.deepEqual(extractJson(text), { summary: 'uses } and ] and " quotes', n: [1] });
});

test("extractJson: skips unparseable candidates", () => {
  assert.deepEqual(extractJson('Use {curly} then {"ok": true}'), { ok: true });
});

test("extractJson: returns null when nothing parses", () => {
  assert.equal(extractJson("no json here"), null);
  assert.equal(extractJson("{broken: json"), null);
  assert.equal(extractJson(""), null);
});

test("normalizeDecision: coerces type, priority and confidence", () => {
  const raw = { number: 10, type: "Enhancement", priority: "high", confidence: 7, summary: "  hi  " };
  const d = normalizeDecision(raw, makeIssue(), []);
  assert.ok(d);
  assert.equal(d.type, "feature");
  assert.equal(d.priority, "P1");
  assert.equal(d.confidence, 1);
  assert.equal(d.summary, "hi");
  assert.equal(d.source, "crew");
  assert.equal(normalizeDecision({ number: 10, confidence: -3 }, makeIssue(), [])?.confidence, 0);
  assert.equal(normalizeDecision({ number: 10, confidence: "nope" }, makeIssue(), [])?.confidence, 0);
});

test("normalizeDecision: unknown type and priority fall back safely", () => {
  const d = normalizeDecision({ number: 10, type: "wat", priority: "zzz" }, makeIssue({ title: "T" }), []);
  assert.ok(d);
  assert.equal(d.type, "chore");
  assert.equal(d.priority, "P3");
  assert.equal(d.summary, "T");
});

test("normalizeDecision: keeps only allowed labels using the repo's spelling", () => {
  const raw = { number: 10, labels: ["BUG", "Made-Up", "p1-high", "bug", 5] };
  const d = normalizeDecision(raw, makeIssue(), ["bug", "P1-High"]);
  assert.deepEqual(d?.labels, ["bug", "P1-High"]);
});

test("normalizeDecision: trims long text", () => {
  const raw = { number: 10, summary: "s".repeat(500), suggestedReply: "r".repeat(2000) };
  const d = normalizeDecision(raw, makeIssue(), []);
  assert.equal(d?.summary.length, 280);
  assert.equal(d?.suggestedReply.length, 1200);
});

test("normalizeDecision: duplicateOf must be a different positive integer", () => {
  assert.equal(normalizeDecision({ number: 10, duplicateOf: 4 }, makeIssue(), [])?.duplicateOf, 4);
  assert.equal(normalizeDecision({ number: 10, duplicateOf: "#4" }, makeIssue(), [])?.duplicateOf, 4);
  assert.equal(normalizeDecision({ number: 10, duplicateOf: 10 }, makeIssue(), [])?.duplicateOf, null);
  assert.equal(normalizeDecision({ number: 10, duplicateOf: -1 }, makeIssue(), [])?.duplicateOf, null);
  assert.equal(normalizeDecision({ number: 10, duplicateOf: "x" }, makeIssue(), [])?.duplicateOf, null);
});

test("normalizeDecision: rejects mismatched numbers and non-objects", () => {
  assert.equal(normalizeDecision({ number: 11 }, makeIssue(), []), null);
  assert.equal(normalizeDecision(null, makeIssue(), []), null);
  assert.equal(normalizeDecision([1], makeIssue(), []), null);
  assert.equal(normalizeDecision("text", makeIssue(), []), null);
});

test("qualityGate: confident crew decision auto-labels", () => {
  const g = qualityGate(makeDecision());
  assert.deepEqual(g.autoLabels, ["bug", "P2-medium"]);
  assert.equal(g.needsHuman, false);
  assert.deepEqual(g.reasons, []);
});

test("qualityGate: low confidence needs a human and applies nothing", () => {
  const g = qualityGate(makeDecision({ confidence: 0.5 }));
  assert.deepEqual(g.autoLabels, []);
  assert.equal(g.needsHuman, true);
  assert.match(g.reasons.join(" "), /Confidence/);
  assert.equal(qualityGate(makeDecision({ confidence: 0.5 }), 0.4).needsHuman, false);
});

test("qualityGate: P0 and duplicates need a human", () => {
  const p0 = qualityGate(makeDecision({ priority: "P0" }));
  assert.equal(p0.needsHuman, true);
  assert.match(p0.reasons.join(" "), /P0/);
  const dup = qualityGate(makeDecision({ duplicateOf: 2 }));
  assert.equal(dup.needsHuman, true);
  assert.match(dup.reasons.join(" "), /#2/);
});

test("qualityGate: rules decisions never auto-label", () => {
  const g = qualityGate(makeDecision({ source: "rules", confidence: 0.95 }));
  assert.deepEqual(g.autoLabels, []);
  assert.equal(g.needsHuman, true);
});

test("labels: constants and helpers", () => {
  assert.equal(priorityLabel("P0"), "P0-critical");
  assert.equal(priorityLabel("P3"), "P3-low");
  assert.equal(typeLabel("docs"), "docs");
  for (const name of ["bug", "feature", "question", "docs", "chore", "needs-info", "duplicate", "triaged-by-night-shift"]) {
    assert.ok(CREW_LABELS[name], name);
  }
  for (const p of ["P0", "P1", "P2", "P3"] as const) {
    assert.ok(CREW_LABELS[priorityLabel(p)]);
  }
});
