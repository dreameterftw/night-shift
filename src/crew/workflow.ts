// The Night Shift crew: one Omega workflow, six checkpointed steps per cycle.
//
//   1 scout     (tool)   read new GitHub issues since the cursor
//   2 triage    (agent)  Claude triager classifies every issue
//   3 review    (agent)  Claude reviewer checks the triager's work and corrects it
//   4 verify    (tool)   deterministic quality gate: schema, label set, confidence, duplicates
//   5 deps      (tool)   dependency medic: outdated and vulnerable packages
//   6 apply     (tool)   apply safe actions idempotently, queue risky ones for a human, journal everything
//
// Omega checkpoints after every step. If the process dies, Studio marks the run `interrupted` and the
// supervisor continues it from the last finished step under the same run id. Every side effect below is
// keyed by run id or by a stable marker, so a step that re-runs after a crash never acts twice.
import {
  AnthropicMessagesProvider,
  agent,
  agentStep,
  createOmega,
  defineWorkflow,
  echoModel,
  inputStep,
  jsonObjectSchema,
  outputStep,
  tool,
  toolStep,
  type ModelProvider,
} from "@future-agi/omega-core";
import { loadEnv } from "../env.ts";
import { GitHub } from "../github.ts";
import { checkDependencies, parseManifest, summarizeFindings } from "../deps.ts";
import { CREW_LABELS, extractJson, normalizeDecision, qualityGate, ruleTriage } from "../rules.ts";
import { journal, loadCrewState, loadRunScratch, saveRunScratch, updateCrewState } from "../store.ts";
import { TRIAGER_INSTRUCTIONS, REVIEWER_INSTRUCTIONS, renderBrief } from "./prompts.ts";
import type { IssueLite, Proposal, TriageDecision } from "../types.ts";

loadEnv();

const MODEL = process.env.NIGHTSHIFT_MODEL || "claude-sonnet-5-5";
const BATCH = Number(process.env.NIGHTSHIFT_BATCH || 8);
const DEPS_EVERY_MS = Number(process.env.NIGHTSHIFT_DEPS_EVERY_MIN || 180) * 60_000;
const STEP_DELAY_MS = Number(process.env.NIGHTSHIFT_STEP_DELAY_MS || 0); // demo aid: widen the window to pull the plug

const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
export const MODEL_MODE: "claude" | "offline-rules" = apiKey ? "claude" : "offline-rules";

const claude: ModelProvider = apiKey
  ? new AnthropicMessagesProvider({ id: "claude", model: MODEL, authMode: "apiKey", token: () => apiKey, maxTokens: 8000 })
  : echoModel("claude"); // no key: the agents echo and the quality gate falls back to the offline rules

function github(): GitHub {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repo = process.env.NIGHTSHIFT_REPO?.trim();
  if (!token || !repo) throw new Error("GITHUB_TOKEN and NIGHTSHIFT_REPO must be set in .env");
  return new GitHub({ token, repo });
}

const anyInput = jsonObjectSchema({}, { additionalProperties: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function pace(): Promise<void> {
  if (STEP_DELAY_MS > 0) await sleep(STEP_DELAY_MS);
}
function runIdOf(ctx: { runId?: string }): string {
  return ctx.runId ?? "unknown-run";
}

interface ScoutResult {
  cycleAt: string;
  repo: string;
  issues: IssueLite[];
  existing: { number: number; title: string }[];
  labels: string[];
  brief: string;
}

// ---------------------------------------------------------------- 1 scout
const scout = tool({
  name: "scout_issues",
  description: "Read GitHub issues opened or updated since the crew's cursor.",
  inputSchema: anyInput,
  annotations: { readOnly: true, risk: "low", approval: { mode: "never", reason: "Read-only GitHub reads." } },
  async execute(_input, ctx) {
    const runId = runIdOf(ctx);
    const cached = loadRunScratch<ScoutResult>(runId, "scout");
    if (cached) return cached as never; // resumed run: reuse the exact batch it started with
    await pace();
    const gh = github();
    const state = loadCrewState();
    journal({ kind: "cycle_started", message: `Cycle started on ${gh.repo}`, runId });
    await ensureCrewLabels(gh, runId);
    const fresh = await gh.listIssuesUpdatedSince(state.cursor, 50);
    const issues = fresh
      .filter((i) => {
        const seen = state.triaged[String(i.number)];
        return !seen || seen.updatedAt !== i.updatedAt;
      })
      .filter((i) => !i.labels.includes("triaged-by-night-shift") || !state.triaged[String(i.number)])
      .slice(0, BATCH);
    const existing = await gh.listOpenIssueTitles(100);
    const labels = await gh.listLabels();
    const result: ScoutResult = {
      cycleAt: new Date().toISOString(),
      repo: gh.repo,
      issues,
      existing,
      labels,
      brief: renderBrief(gh.repo, issues, existing, labels),
    };
    saveRunScratch(runId, "scout", result);
    return result as never;
  },
});

async function ensureCrewLabels(gh: GitHub, runId: string): Promise<void> {
  try {
    for (const [name, meta] of Object.entries(CREW_LABELS)) await gh.ensureLabel(name, meta.color, meta.description);
  } catch (err) {
    // A token without label rights must not stop triage: the crew still reads, decides and queues.
    journal({ kind: "error", runId, message: `Could not create the crew's labels: ${err instanceof Error ? err.message : String(err)}` });
  }
}

// ---------------------------------------------------------------- 2 + 3 agents
const triager = agent({
  id: "triager",
  name: "Triager",
  instructions: TRIAGER_INSTRUCTIONS,
  model: "claude",
});
const reviewer = agent({
  id: "reviewer",
  name: "Reviewer",
  instructions: REVIEWER_INSTRUCTIONS,
  model: "claude",
});

// ---------------------------------------------------------------- 4 verify (quality gate)
const verify = tool({
  name: "quality_gate",
  description: "Validate the crew's decisions against the schema, the repo's labels and the confidence bar.",
  inputSchema: anyInput,
  annotations: { readOnly: true, risk: "low", approval: { mode: "never", reason: "Pure validation." } },
  async execute(input, ctx) {
    const runId = runIdOf(ctx);
    await pace();
    const scoutResult = input.scout as unknown as ScoutResult;
    const reviewed = toArray(extractJson(String(input.review ?? "")));
    const triaged = toArray(extractJson(String(input.triage ?? "")));
    const decisions: TriageDecision[] = [];
    let fallbacks = 0;
    for (const issue of scoutResult.issues) {
      const pick = (arr: unknown[]) => arr.find((d) => (d as { number?: number })?.number === issue.number);
      const fromReview = normalizeDecision(pick(reviewed), issue, scoutResult.labels);
      const fromTriage = normalizeDecision(pick(triaged), issue, scoutResult.labels);
      const decision = fromReview ?? fromTriage ?? ruleTriage(issue, scoutResult.existing);
      if (!fromReview && !fromTriage) fallbacks += 1;
      decisions.push(decision);
    }
    const gated = decisions.map((d) => ({ decision: d, gate: qualityGate(d) }));
    saveRunScratch(runId, "verify", gated);
    return { decisions: gated.length, fallbacks, needsHuman: gated.filter((g) => g.gate.needsHuman).length } as never;
  },
});

function toArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object" && Array.isArray((v as { decisions?: unknown }).decisions)) {
    return (v as { decisions: unknown[] }).decisions;
  }
  return [];
}

// ---------------------------------------------------------------- 5 deps
const deps = tool({
  name: "dependency_medic",
  description: "Check the repo's dependencies for outdated and vulnerable packages (at most every few hours).",
  inputSchema: anyInput,
  annotations: { readOnly: true, risk: "low", approval: { mode: "never", reason: "Read-only registry lookups." } },
  async execute(_input, ctx) {
    const runId = runIdOf(ctx);
    await pace();
    const state = loadCrewState();
    const last = state.deps.checkedAt ? Date.parse(state.deps.checkedAt) : 0;
    if (Date.now() - last < DEPS_EVERY_MS) return { skipped: true, reason: "checked recently" } as never;
    const gh = github();
    const manifestPath = (await gh.getFile("package.json")) ? "package.json" : "requirements.txt";
    const file = await gh.getFile(manifestPath);
    if (!file) {
      // Not a completed check: look again next cycle, so a manifest added during the night is picked up.
      return { skipped: true, reason: "no manifest yet" } as never;
    }
    const findings = await checkDependencies(parseManifest(manifestPath, file.content));
    const summary = summarizeFindings(findings);
    updateCrewState((s) => {
      s.deps = { checkedAt: new Date().toISOString(), manifest: manifestPath, findings };
    });
    journal({
      kind: "deps_checked",
      runId,
      message: `${findings.length} dependencies checked: ${summary.outdated} outdated, ${summary.vulnerable} vulnerable`,
      data: { ...summary },
    });
    saveRunScratch(runId, "deps", { manifestPath, summary });
    return { manifestPath, ...summary } as never;
  },
});

// ---------------------------------------------------------------- 6 apply
const apply = tool({
  name: "apply_and_log",
  description: "Apply safe labels, queue risky actions for a human, advance the cursor and write the journal.",
  inputSchema: anyInput,
  annotations: { readOnly: false, risk: "medium", approval: { mode: "never", reason: "Only additive labels; the rest is queued." } },
  async execute(_input, ctx) {
    const runId = runIdOf(ctx);
    await pace();
    if (loadCrewState().appliedRuns.includes(runId)) return { alreadyApplied: true } as never;
    const scoutResult = loadRunScratch<ScoutResult>(runId, "scout");
    const gated = loadRunScratch<{ decision: TriageDecision; gate: ReturnType<typeof qualityGate> }[]>(runId, "verify") ?? [];
    const depsResult = loadRunScratch<{ manifestPath: string; summary: ReturnType<typeof summarizeFindings> }>(runId, "deps");
    const gh = github();
    let labelled = 0;
    for (const { decision, gate } of gated) {
      const issue = scoutResult?.issues.find((i) => i.number === decision.number);
      const toAdd = [...gate.autoLabels, "triaged-by-night-shift"];
      const added = await gh.addLabels(decision.number, toAdd); // idempotent: skips labels already present
      if (added.length) labelled += 1;
      const proposals = proposalsFor(decision, gate, runId);
      updateCrewState((s) => {
        s.triaged[String(decision.number)] = {
          decision,
          title: issue?.title ?? `#${decision.number}`,
          url: issue?.url ?? "",
          updatedAt: issue?.updatedAt ?? "",
          labelsApplied: toAdd,
          needsHuman: gate.needsHuman,
          reasons: gate.reasons,
          runId,
          at: new Date().toISOString(),
        };
        for (const p of proposals) if (!s.proposals[p.id]) s.proposals[p.id] = p;
      });
      journal({
        kind: "issue_triaged",
        runId,
        message: `#${decision.number} → ${decision.type} ${decision.priority}${gate.needsHuman ? " (needs you)" : ""}`,
        data: { number: decision.number, source: decision.source, confidence: decision.confidence },
      });
    }
    if (depsResult?.summary.safeUpdates.length) queueDependencyPr(depsResult.manifestPath, depsResult.summary.safeUpdates, runId);
    updateCrewState((s) => {
      const newest = scoutResult?.issues.map((i) => i.updatedAt).sort().at(-1);
      if (newest && (!s.cursor || newest > s.cursor)) s.cursor = newest;
      s.appliedRuns = [...s.appliedRuns.slice(-500), runId];
    });
    const summary = `Triaged ${gated.length} issue(s), labelled ${labelled}, ${gated.filter((g) => g.gate.needsHuman).length} need you`;
    journal({ kind: "cycle_finished", runId, message: summary, data: { triaged: gated.length, labelled } });
    return { summary, triaged: gated.length, labelled } as never;
  },
});

function proposalsFor(d: TriageDecision, gate: ReturnType<typeof qualityGate>, runId: string): Proposal[] {
  const now = new Date().toISOString();
  const out: Proposal[] = [];
  if (d.suggestedReply.trim()) {
    out.push({
      id: `comment:${d.number}`,
      kind: "comment",
      title: `Reply on #${d.number}`,
      detail: d.suggestedReply,
      issueNumber: d.number,
      payload: { body: d.suggestedReply, labels: gate.needsHuman ? d.labels : [] },
      createdAt: now,
      runId,
      status: "pending",
    });
  }
  if (d.duplicateOf) {
    out.push({
      id: `close_duplicate:${d.number}`,
      kind: "close_duplicate",
      title: `Close #${d.number} as a duplicate of #${d.duplicateOf}`,
      detail: d.summary,
      issueNumber: d.number,
      payload: { of: d.duplicateOf },
      createdAt: now,
      runId,
      status: "pending",
    });
  }
  if (d.priority === "P0") {
    out.push({
      id: `escalate:${d.number}`,
      kind: "escalate",
      title: `P0 on #${d.number}: confirm the critical label`,
      detail: `${d.summary}\n\nWhy: ${gate.reasons.join("; ")}`,
      issueNumber: d.number,
      payload: { labels: d.labels },
      createdAt: now,
      runId,
      status: "pending",
    });
  }
  return out;
}

function queueDependencyPr(manifestPath: string, updates: { name: string; to: string }[], runId: string): void {
  const key = updates.map((u) => `${u.name}@${u.to}`).sort((a, b) => a.localeCompare(b)).join(",");
  const id = `dependency_pr:${key}`;
  updateCrewState((s) => {
    if (s.proposals[id]) return;
    s.proposals[id] = {
      id,
      kind: "dependency_pr",
      title: `Open a PR updating ${updates.length} package(s) in ${manifestPath}`,
      detail: updates.map((u) => `${u.name} → ${u.to}`).join("\n"),
      payload: { manifestPath, updates },
      createdAt: new Date().toISOString(),
      runId,
      status: "pending",
    };
  });
  journal({ kind: "proposal_queued", runId, message: `Dependency PR proposed (${updates.length} package(s))` });
}

// ---------------------------------------------------------------- the workflow
export const workflow = defineWorkflow({
  id: "night-shift",
  name: "Night Shift",
  description: "Overnight repo caretaker: triage issues, check dependencies, apply safe fixes, queue the rest.",
  steps: [
    inputStep("input"),
    toolStep("scout", scout, { label: "1 · Scout new issues" }),
    agentStep("triage", triager, { inputFrom: "nodes.scout.content.brief", label: "2 · Triage (Claude)" }),
    agentStep("review", reviewer, {
      input: "{{nodes.scout.content.brief}}\n\n## Triager's draft\n{{nodes.triage.content}}",
      label: "3 · Review (Claude)",
    }),
    toolStep("verify", verify, {
      input: { scout: "{{nodes.scout.content}}", triage: "{{nodes.triage.content}}", review: "{{nodes.review.content}}" },
      label: "4 · Quality gate",
    }),
    toolStep("deps", deps, { label: "5 · Dependency medic" }),
    toolStep("apply", apply, { label: "6 · Apply & log" }),
    outputStep("output"),
  ],
  stepDefaults: { retry: { maxAttempts: 3, backoffMs: 2000, backoffFactor: 2 } },
});

export const STEP_IDS = ["scout", "triage", "review", "verify", "deps", "apply"] as const;

export const app = createOmega({ providers: [claude], tools: [scout, verify, deps, apply], agents: [triager, reviewer] });
