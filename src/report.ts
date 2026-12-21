// Builds the morning report from the journal and the crew state, and publishes it to GitHub.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GitHub } from "./github.ts";
import { summarizeFindings } from "./deps.ts";
import { journal, loadCrewState, loadShift, readJournal } from "./store.ts";
import type { JournalEvent } from "./types.ts";

export interface ShiftStats {
  cycles: number;
  issuesTriaged: number;
  labelled: number;
  needsYou: number;
  pendingProposals: number;
  crashes: number;
  resumes: number;
  outdated: number;
  vulnerable: number;
  errors: number;
}

export function shiftEvents(): JournalEvent[] {
  const shift = loadShift();
  const since = shift.startedAt ?? "";
  return readJournal().filter((e) => e.at >= since);
}

export function computeStats(events = shiftEvents()): ShiftStats {
  const crew = loadCrewState();
  const count = (k: JournalEvent["kind"]) => events.filter((e) => e.kind === k).length;
  const triagedNow = events.filter((e) => e.kind === "issue_triaged");
  const deps = summarizeFindings(crew.deps.findings);
  return {
    cycles: count("cycle_finished"),
    issuesTriaged: new Set(triagedNow.map((e) => e.data?.number)).size,
    labelled: events.filter((e) => e.kind === "cycle_finished").reduce((n, e) => n + Number(e.data?.labelled ?? 0), 0),
    needsYou: Object.values(crew.triaged).filter((t) => t.needsHuman).length,
    pendingProposals: Object.values(crew.proposals).filter((p) => p.status === "pending").length,
    crashes: count("crash_detected"),
    resumes: count("run_resumed"),
    outdated: deps.outdated,
    vulnerable: deps.vulnerable,
    errors: count("error"),
  };
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function morningReportMarkdown(sonar?: { status: string; url: string } | null): string {
  const shift = loadShift();
  const events = shiftEvents();
  const s = computeStats(events);
  const crew = loadCrewState();
  const lines: string[] = [
    `# Night Shift: morning report`,
    "",
    `Repo: **${shift.repo ?? process.env.NIGHTSHIFT_REPO ?? "?"}** · shift ${shift.startedAt ? new Date(shift.startedAt).toLocaleString() : "not started"} → ${shift.endsAt ? new Date(shift.endsAt).toLocaleString() : "?"}`,
    "",
    "Good morning. Here is what happened while you were asleep:",
    "",
    `- ${s.issuesTriaged} issue(s) sorted and labelled over ${s.cycles} cycle(s)`,
    `- ${s.outdated} outdated package(s), ${s.vulnerable} with known vulnerabilities`,
  ];
  for (const e of events.filter((x) => x.kind === "crash_detected" || x.kind === "run_resumed")) {
    lines.push(`- ${time(e.at)}: ${e.message}`);
  }
  if (sonar) lines.push(`- SonarQube quality gate: **${sonar.status}** ([details](${sonar.url}))`);
  lines.push(`- Needs you: **${s.pendingProposals}** action(s) to approve`);
  const pending = Object.values(crew.proposals).filter((p) => p.status === "pending");
  if (pending.length) {
    lines.push("", "## Waiting for your approval", "");
    for (const p of pending) lines.push(`- [ ] ${p.title}`);
  }
  const triaged = Object.entries(crew.triaged).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 40);
  if (triaged.length) {
    lines.push("", "## Triage", "", "| Issue | Type | Priority | Confidence | Summary |", "|---|---|---|---|---|");
    for (const [num, t] of triaged) {
      const flag = t.needsHuman ? " ⚑" : "";
      lines.push(`| [#${num}](${t.url}) | ${t.decision.type} | ${t.decision.priority}${flag} | ${Math.round(t.decision.confidence * 100)}% | ${t.decision.summary.replaceAll("|", "\\|")} |`);
    }
  }
  lines.push("", "## Timeline", "");
  for (const e of events.slice(-60)) lines.push(`- \`${time(e.at)}\` ${e.message}`);
  lines.push("", "_Written by Night Shift, built with Tirion and run on Omega._", "");
  return lines.join("\n");
}

const PAGE_FILE = join(process.cwd(), "pages", "index.html");

/** Proof of unattended work: every cycle of the shift, the gaps between them, and every crash and resume. */
export function runLogMarkdown(now = new Date()): string {
  const shift = loadShift();
  const events = shiftEvents();
  const cycles = events.filter((e) => e.kind === "cycle_finished");
  const firstAt = shift.startedAt ? Date.parse(shift.startedAt) : now.getTime();
  const last = cycles.at(-1);
  const lastAt = last ? Date.parse(last.at) : firstAt;
  const hours = (lastAt - firstAt) / 3_600_000;
  let maxGap = 0;
  for (let i = 1; i < cycles.length; i++) maxGap = Math.max(maxGap, Date.parse(cycles[i].at) - Date.parse(cycles[i - 1].at));
  const humanEvents = events.filter((e) => e.kind === "proposal_done").length;
  const incidents = events.filter((e) => e.kind === "crash_detected" || e.kind === "run_resumed" || e.kind === "omega_restarted");
  const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
  const lines = [
    "# Night Shift: run log",
    "",
    `Repo looked after: **${shift.repo ?? "?"}** · generated ${utc(now.toISOString())}`,
    "",
    "| | |",
    "|---|---|",
    `| Shift started | ${shift.startedAt ? utc(shift.startedAt) : "-"} |`,
    `| Scheduled end | ${shift.endsAt ? utc(shift.endsAt) : "-"} |`,
    `| Last finished cycle | ${last ? utc(last.at) : "-"} |`,
    `| Ran unattended for | **${hours.toFixed(2)} h** |`,
    `| Cycles finished | ${cycles.length} (one every ${shift.intervalMin} min, started by an Omega cron) |`,
    `| Longest gap between cycles | ${Math.round(maxGap / 60_000)} min |`,
    `| Crashes survived / runs resumed | ${events.filter((e) => e.kind === "crash_detected").length} / ${events.filter((e) => e.kind === "run_resumed").length} |`,
    `| Human approvals during the shift | ${humanEvents} |`,
    "",
    "Raw journal for this shift: `shifts/<date>/journal.jsonl` on this branch.",
    "",
  ];
  if (incidents.length) {
    lines.push("## Crashes and recoveries", "");
    for (const e of incidents) lines.push(`- \`${utc(e.at)}\` ${e.message}`);
    lines.push("");
  }
  lines.push("## Every cycle", "", "| # | Finished (UTC) | Omega run | Result |", "|---|---|---|---|");
  cycles.forEach((e, i) => lines.push(`| ${i + 1} | ${e.at.slice(11, 19)} | \`${(e.runId ?? "").slice(-12)}\` | ${e.message.replaceAll("|", "\\|")} |`));
  lines.push("");
  return lines.join("\n");
}

/** What the public GitHub Pages report reads. Only data that is already public on the sandbox repo. */
export function publicSnapshot(sonar?: { status: string; url: string } | null): Record<string, unknown> {
  const shift = loadShift();
  const crew = loadCrewState();
  return {
    generatedAt: new Date().toISOString(),
    repo: shift.repo ?? process.env.NIGHTSHIFT_REPO ?? null,
    shift: { status: shift.status, startedAt: shift.startedAt, endsAt: shift.endsAt, intervalMin: shift.intervalMin },
    stats: computeStats(),
    sonar: sonar ?? null,
    triaged: Object.entries(crew.triaged)
      .map(([n, t]) => ({ number: Number(n), title: t.title, url: t.url, needsHuman: t.needsHuman, at: t.at, decision: t.decision }))
      .sort((a, b) => b.at.localeCompare(a.at)),
    proposals: Object.values(crew.proposals).map((p) => ({ title: p.title, kind: p.kind, status: p.status, createdAt: p.createdAt })),
    deps: { checkedAt: crew.deps.checkedAt, manifest: crew.deps.manifest, findings: crew.deps.findings },
    journal: shiftEvents().slice(-150).reverse().map((e) => ({ at: e.at, kind: e.kind, message: e.message })),
  };
}

/** Commits the report, the journal and the crew state to the data branch of the project repo. */
export async function publishToGitHub(sonar?: { status: string; url: string } | null): Promise<string | null> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repo = (process.env.NIGHTSHIFT_DATA_REPO || process.env.NIGHTSHIFT_REPO)?.trim();
  if (!token || !repo) return null;
  const branch = process.env.NIGHTSHIFT_DATA_BRANCH || "night-shift-data";
  const gh = new GitHub({ token, repo });
  const shift = loadShift();
  const day = (shift.startedAt ?? new Date().toISOString()).slice(0, 10);
  const files: [string, string][] = [
    ["latest.json", JSON.stringify(publicSnapshot(sonar))],
    ["index.html", readFileSync(PAGE_FILE, "utf8")],
    [".nojekyll", ""],
    ["MORNING_REPORT.md", morningReportMarkdown(sonar)],
    ["RUN_LOG.md", runLogMarkdown()],
    [`shifts/${day}/journal.jsonl`, shiftEvents().map((e) => JSON.stringify(e)).join("\n") + "\n"],
    [`shifts/${day}/crew-state.json`, JSON.stringify(loadCrewState(), null, 2)],
    [`shifts/${day}/shift.json`, JSON.stringify(shift, null, 2)],
  ];
  for (const [path, content] of files) {
    await gh.putFileOnBranch({ branch, path, content, message: `night-shift: update ${path}` });
  }
  return `https://github.com/${repo}/blob/${branch}/MORNING_REPORT.md`;
}

// Publishes run one at a time: two concurrent PUTs of the same file race on its sha and one gets a 409.
let publishChain: Promise<unknown> = Promise.resolve();

export function safePublish(sonar?: { status: string; url: string } | null): Promise<string | null> {
  const next = publishChain.then(async () => {
    try {
      return await publishToGitHub(sonar);
    } catch (err) {
      journal({ kind: "error", message: `Could not publish the report to GitHub: ${err instanceof Error ? err.message : String(err)}` });
      return null;
    }
  });
  publishChain = next;
  return next;
}
