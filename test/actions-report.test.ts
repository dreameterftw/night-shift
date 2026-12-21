import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.NIGHTSHIFT_DATA_DIR = mkdtempSync(join(tmpdir(), "nightshift-act-"));
process.env.NIGHTSHIFT_REPO = "o/r";

const store = await import("../src/store.ts");
const { decideProposal, executeProposal } = await import("../src/actions.ts");
const { computeStats, morningReportMarkdown, runLogMarkdown } = await import("../src/report.ts");
import type { GitHub } from "../src/github.ts";
import type { Proposal } from "../src/types.ts";

function fakeGitHub() {
  const calls: string[] = [];
  const posted = new Set<string>();
  const gh = {
    repo: "o/r",
    async addLabels(n: number, labels: string[]) {
      calls.push(`labels #${n} ${labels.join(",")}`);
      return labels;
    },
    async commentOnce(n: number, _body: string, marker: string) {
      calls.push(`comment #${n}`);
      if (posted.has(marker)) return "already-posted" as const;
      posted.add(marker);
      return "posted" as const;
    },
    async closeAsDuplicate(n: number, of: number) {
      calls.push(`close #${n} of #${of}`);
    },
    async getFile() {
      return { content: '{\n  "dependencies": {\n    "lodash": "^4.17.15"\n  }\n}\n', sha: "s" };
    },
    async openPullRequestWithFile(opts: { content: string; branch: string }) {
      calls.push(`pr ${opts.branch} ${opts.content.includes("4.17.21")}`);
      return { url: "https://github.com/o/r/pull/9", number: 9, existed: false };
    },
  };
  return { gh: gh as unknown as GitHub, calls };
}

function proposal(over: Partial<Proposal>): Proposal {
  return {
    id: "comment:1",
    kind: "comment",
    title: "Reply on #1",
    detail: "",
    issueNumber: 1,
    payload: { body: "Thanks!", labels: ["bug"] },
    createdAt: new Date().toISOString(),
    runId: "run-1",
    status: "pending",
    ...over,
  };
}

test("a reply is posted once, with an edited body, even if approved twice", async () => {
  const { gh, calls } = fakeGitHub();
  store.updateCrewState((s) => {
    s.proposals["comment:1"] = proposal({});
  });
  const first = await decideProposal(gh, "comment:1", "approve", "Edited reply");
  assert.equal(first.status, "done");
  assert.match(first.result ?? "", /posted/);
  const again = await decideProposal(gh, "comment:1", "approve");
  assert.equal(again.status, "done");
  assert.equal(calls.filter((c) => c.startsWith("comment")).length, 1);
});

test("rejecting never touches GitHub", async () => {
  store.updateCrewState((s) => {
    s.proposals["escalate:2"] = proposal({ id: "escalate:2", kind: "escalate", issueNumber: 2, payload: { labels: ["P0-critical"] } });
  });
  const p = await decideProposal(null, "escalate:2", "reject");
  assert.equal(p.status, "rejected");
});

test("unknown proposals and missing GitHub are reported, not thrown silently", async () => {
  await assert.rejects(() => decideProposal(null, "nope", "approve"), /No such proposal/);
  store.updateCrewState((s) => {
    s.proposals["escalate:3"] = proposal({ id: "escalate:3", kind: "escalate", issueNumber: 3 });
  });
  await assert.rejects(() => decideProposal(null, "escalate:3", "approve"), /not configured/);
});

test("duplicate, escalation and dependency PR actions", async () => {
  const { gh, calls } = fakeGitHub();
  assert.match(await executeProposal(gh, proposal({ kind: "close_duplicate", issueNumber: 7, payload: { of: 1 } })), /duplicate of #1/);
  assert.match(await executeProposal(gh, proposal({ kind: "escalate", issueNumber: 2, payload: { labels: ["P0-critical"] } })), /P0-critical/);
  const pr = await executeProposal(gh, proposal({ kind: "dependency_pr", payload: { manifestPath: "package.json", updates: [{ name: "lodash", to: "4.17.21" }] } }));
  assert.match(pr, /PR opened/);
  assert.ok(calls.some((c) => c.startsWith("pr night-shift/deps-") && c.endsWith("true")));
  assert.match(await executeProposal(gh, proposal({ kind: "dependency_pr", payload: { manifestPath: "requirements.txt", updates: [] } })), /Only package.json/);
});

test("a failing action is marked failed and journaled", async () => {
  const { gh } = fakeGitHub();
  (gh as unknown as { commentOnce: () => Promise<never> }).commentOnce = async () => {
    throw new Error("boom");
  };
  store.updateCrewState((s) => {
    s.proposals["comment:5"] = proposal({ id: "comment:5", issueNumber: 5 });
  });
  const p = await decideProposal(gh, "comment:5", "approve");
  assert.equal(p.status, "failed");
  assert.ok(store.readJournal().some((e) => e.kind === "error" && e.message.includes("boom")));
});

test("morning report counts the night and lists crashes, resumes and pending work", () => {
  store.saveShift({ status: "ended", startedAt: "2000-01-01T00:00:00.000Z", endsAt: "2000-01-01T08:00:00.000Z", intervalMin: 15, cronId: null, repo: "o/r" });
  store.journal({ kind: "issue_triaged", message: "#1 → bug P2", data: { number: 1 } });
  store.journal({ kind: "cycle_finished", message: "done", data: { labelled: 1 } });
  store.journal({ kind: "crash_detected", message: "03:12: the process stopped" });
  store.journal({ kind: "run_resumed", message: "03:13: picked up again from step 4 of 6" });
  store.updateCrewState((s) => {
    s.proposals["escalate:9"] = proposal({ id: "escalate:9", kind: "escalate", title: "P0 on #9" });
    s.triaged["1"] = {
      decision: { number: 1, type: "bug", priority: "P2", labels: ["bug"], area: "cart", summary: "Cart | crash", duplicateOf: null, missingInfo: [], suggestedReply: "", confidence: 0.9, source: "crew" },
      title: "Crash",
      url: "u",
      updatedAt: "t",
      labelsApplied: ["bug"],
      needsHuman: false,
      reasons: [],
      runId: "r",
      at: "2000-01-01T01:00:00.000Z",
    };
  });
  const stats = computeStats();
  assert.equal(stats.cycles, 1);
  assert.equal(stats.crashes, 1);
  assert.equal(stats.resumes, 1);
  const md = morningReportMarkdown({ status: "Passed", url: "https://sonarcloud.io/x" });
  assert.match(md, /Good morning/);
  assert.match(md, /picked up again from step 4 of 6/);
  assert.match(md, /quality gate: \*\*Passed\*\*/);
  assert.match(md, /- \[ \] P0 on #9/);
  assert.match(md, /Cart \\\| crash/);
});

test("run log proves the unattended hours, gaps and incidents", () => {
  const md = runLogMarkdown(new Date("2000-01-01T09:00:00.000Z"));
  assert.match(md, /Ran unattended for \| \*\*\d+\.\d{2} h\*\*/);
  assert.match(md, /Crashes survived \/ runs resumed \| 1 \/ 1/);
  assert.match(md, /## Every cycle/);
  assert.match(md, /picked up again from step 4 of 6/);
});
