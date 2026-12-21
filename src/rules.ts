// Offline triage rules, tolerant model-output parsing and the quality gate.
import type { IssueLite, IssueType, Priority, TriageDecision } from "./types.ts";

export const CREW_LABELS: Record<string, { color: string; description: string }> = {
  bug: { color: "d73a4a", description: "Something isn't working" },
  feature: { color: "a2eeef", description: "New feature or request" },
  question: { color: "d876e3", description: "Further information is requested" },
  docs: { color: "0075ca", description: "Improvements or additions to documentation" },
  chore: { color: "cfd3d7", description: "Maintenance and housekeeping" },
  "P0-critical": { color: "b60205", description: "Drop everything: security, data loss or outage" },
  "P1-high": { color: "d93f0b", description: "High priority: crash or regression" },
  "P2-medium": { color: "fbca04", description: "Medium priority bug" },
  "P3-low": { color: "0e8a16", description: "Low priority" },
  "needs-info": { color: "fef2c0", description: "The reporter needs to add more detail" },
  duplicate: { color: "cfd3d7", description: "This issue already exists" },
  "triaged-by-night-shift": { color: "5319e7", description: "Triaged by the Night Shift crew" },
};

const TYPES: IssueType[] = ["bug", "feature", "question", "docs", "chore"];
const PRIORITIES: Priority[] = ["P0", "P1", "P2", "P3"];

const PRIORITY_LABELS: Record<Priority, string> = {
  P0: "P0-critical",
  P1: "P1-high",
  P2: "P2-medium",
  P3: "P3-low",
};

export function priorityLabel(p: Priority): string {
  return PRIORITY_LABELS[p];
}

export function typeLabel(t: IssueType): string {
  return t;
}

// ---------------------------------------------------------------- duplicates

const STOP_WORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had", "her", "was", "one", "our", "out",
  "has", "have", "with", "this", "that", "from", "they", "will", "would", "there", "their", "what", "when", "your",
  "into", "than", "then", "them", "been", "were", "which", "does", "doesn", "dont", "its", "how", "why",
]);

function titleTokens(title: string): Set<string> {
  const words = title.toLowerCase().split(/[^a-z0-9]+/);
  return new Set(words.filter((w) => w.length >= 3 && !STOP_WORDS.has(w)));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

export function findDuplicate(
  issue: Pick<IssueLite, "number" | "title">,
  existing: { number: number; title: string }[],
  threshold = 0.6,
): number | null {
  const mine = titleTokens(issue.title);
  let best: number | null = null;
  let bestScore = 0;
  for (const other of existing) {
    if (other.number >= issue.number) continue; // itself or a newer issue
    const score = jaccard(mine, titleTokens(other.title));
    if (score >= threshold && score > bestScore) {
      best = other.number;
      bestScore = score;
    }
  }
  return best;
}

// ------------------------------------------------------------- rule triage

const BUG_RE = /\b(crash(es|ed|ing)?|errors?|exceptions?|broken|breaks?|regression|fails?|failing|failed)\b/;
const FEATURE_RE = /\b(features?|support for|would be nice|add)\b/;
const QUESTION_RE = /\bhow do i\b|\?/;
const DOCS_RE = /\b(docs?|documentation|readme|typos?)\b/;
const P0_RE = /\b(security|vulnerabilit(y|ies)|data loss|lose data|lost data|all users)\b/;
const CRASH_RE = /\b(crash(es|ed|ing)?|regression)\b/;
const PRODUCTION_RE = /\b(production|prod)\b/;

export function classifyType(issue: Pick<IssueLite, "title" | "body">): IssueType {
  const title = issue.title.toLowerCase();
  const text = `${title}\n${issue.body.toLowerCase()}`;
  if (BUG_RE.test(text)) return "bug";
  if (QUESTION_RE.test(title)) return "question";
  if (DOCS_RE.test(text)) return "docs";
  if (FEATURE_RE.test(text)) return "feature";
  return "chore";
}

export function classifyPriority(type: IssueType, text: string): Priority {
  const t = text.toLowerCase();
  if (P0_RE.test(t) || (PRODUCTION_RE.test(t) && /\bcrash/.test(t))) return "P0";
  if (CRASH_RE.test(t)) return "P1";
  if (type === "bug") return "P2";
  return "P3";
}

export function missingBugInfo(body: string): string[] {
  const b = body.toLowerCase();
  const missing: string[] = [];
  if (!/(steps to reproduce|how to reproduce|reproduc|repro\b|^[^\S\r\n\u2028\u2029]*1[.)]\s)/m.test(b)) {
    missing.push("steps to reproduce");
  }
  if (!/(version|\bv?\d+\.\d+(\.\d+)?\b)/.test(b)) missing.push("the version you are using");
  if (!/expected/.test(b) || !/(actual|instead|but got|happens)/.test(b)) {
    missing.push("expected versus actual behavior");
  }
  return missing;
}

function buildReply(issue: IssueLite, type: IssueType, missing: string[], dup: number | null): string {
  const lines = [`Hi @${issue.author}, thanks for opening this issue!`];
  if (dup !== null) lines.push(`It looks similar to #${dup}, so we may track it there.`);
  if (missing.length > 0) {
    lines.push(`Could you share ${missing.join(", ")}? That will help us look into it faster.`);
  } else if (type === "question") {
    lines.push("A maintainer will take a look and answer as soon as possible.");
  } else {
    lines.push("A maintainer will take a look soon.");
  }
  return lines.join(" ");
}

function summarize(issue: IssueLite, type: IssueType): string {
  return `${type}: ${issue.title.trim()}`.slice(0, 280);
}

export function ruleTriage(issue: IssueLite, existing: { number: number; title: string }[]): TriageDecision {
  const type = classifyType(issue);
  const priority = classifyPriority(type, `${issue.title}\n${issue.body}`);
  const missingInfo = type === "bug" ? missingBugInfo(issue.body) : [];
  const duplicateOf = findDuplicate(issue, existing);
  const labels = [typeLabel(type), priorityLabel(priority)];
  if (missingInfo.length > 0) labels.push("needs-info");
  if (duplicateOf !== null) labels.push("duplicate");
  return {
    number: issue.number,
    type,
    priority,
    labels,
    area: "general",
    summary: summarize(issue, type),
    duplicateOf,
    missingInfo,
    suggestedReply: buildReply(issue, type, missingInfo, duplicateOf),
    confidence: 0.45,
    source: "rules",
  };
}

// ------------------------------------------------------------ JSON extraction

function tryParse(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Index just past the bracket that closes the one at `start`, or -1 when unbalanced. */
function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function scanForJson(text: string): unknown | null {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{" && text[i] !== "[") continue;
    const end = balancedEnd(text, i);
    if (end < 0) continue;
    const parsed = tryParse(text.slice(i, end));
    if (parsed !== null && typeof parsed === "object") return parsed;
  }
  return null;
}

/** Bodies of ``` fences (optional "json" tag and leading whitespace skipped), found with plain string scans. */
function* fencedBlocks(text: string): Generator<string> {
  const fence = "```";
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf(fence, pos);
    if (open < 0) return;
    let start = open + fence.length;
    if (text.slice(start, start + 4).toLowerCase() === "json") start += 4;
    while (start < text.length && /\s/.test(text[start])) start++;
    const close = text.indexOf(fence, start);
    if (close < 0) return;
    yield text.slice(start, close);
    pos = close + fence.length;
  }
}

export function extractJson(text: string): unknown | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  for (const block of fencedBlocks(text)) {
    const found = scanForJson(block);
    if (found !== null) return found;
  }
  return scanForJson(text);
}

// ----------------------------------------------------------- normalization

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const TYPE_ALIASES: Record<string, IssueType> = {
  enhancement: "feature",
  "feature request": "feature",
  documentation: "docs",
  doc: "docs",
  help: "question",
  maintenance: "chore",
  defect: "bug",
};

function coerceType(v: unknown): IssueType {
  const s = String(v ?? "").trim().toLowerCase();
  const direct = TYPES.find((t) => t === s);
  return direct ?? TYPE_ALIASES[s] ?? "chore";
}

const PRIORITY_ALIASES: Record<string, Priority> = {
  critical: "P0",
  urgent: "P0",
  high: "P1",
  medium: "P2",
  normal: "P2",
  low: "P3",
};

function coercePriority(v: unknown): Priority {
  const s = String(v ?? "").trim();
  const upper = s.toUpperCase().slice(0, 2);
  const direct = PRIORITIES.find((p) => p === upper);
  return direct ?? PRIORITY_ALIASES[s.toLowerCase()] ?? "P3";
}

function coerceLabels(v: unknown, allowed: string[]): string[] {
  if (!Array.isArray(v)) return [];
  const byLower = new Map(allowed.map((l) => [l.toLowerCase(), l]));
  const out: string[] = [];
  for (const item of v) {
    const repoSpelling = typeof item === "string" ? byLower.get(item.trim().toLowerCase()) : undefined;
    if (repoSpelling !== undefined && !out.includes(repoSpelling)) out.push(repoSpelling);
  }
  return out;
}

function coerceConfidence(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || Number.isNaN(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function coerceText(v: unknown, fallback: string, max: number): string {
  const s = typeof v === "string" ? v.trim() : "";
  return (s === "" ? fallback : s).slice(0, max);
}

function coerceDuplicate(v: unknown, self: number): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v.replace(/^#/, "")) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0 || n === self) return null;
  return n;
}

function coerceStrings(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
}

export function normalizeDecision(raw: unknown, issue: IssueLite, allowedLabels: string[]): TriageDecision | null {
  if (!isRecord(raw)) return null;
  if (Number(raw.number) !== issue.number) return null;
  const decision: TriageDecision = {
    number: issue.number,
    type: coerceType(raw.type),
    priority: coercePriority(raw.priority),
    labels: coerceLabels(raw.labels, allowedLabels),
    area: coerceText(raw.area, "general", 80),
    summary: coerceText(raw.summary, issue.title, 280),
    duplicateOf: coerceDuplicate(raw.duplicateOf, issue.number),
    missingInfo: coerceStrings(raw.missingInfo),
    suggestedReply: coerceText(raw.suggestedReply, "", 1200),
    confidence: coerceConfidence(raw.confidence),
    source: "crew",
  };
  if (typeof raw.reviewNotes === "string" && raw.reviewNotes.trim() !== "") {
    decision.reviewNotes = raw.reviewNotes.trim();
  }
  return decision;
}

// ------------------------------------------------------------ quality gate

export function qualityGate(
  d: TriageDecision,
  threshold = 0.7,
): { autoLabels: string[]; needsHuman: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const trusted = d.source === "crew" && d.confidence >= threshold;
  if (d.source !== "crew") reasons.push("The decision came from the offline rules, not the crew, so a person should check it.");
  if (d.confidence < threshold) {
    reasons.push(`Confidence is ${d.confidence.toFixed(2)}, below the ${threshold} bar.`);
  }
  if (d.priority === "P0") reasons.push("This is marked P0 (critical), so a person should look right away.");
  if (d.duplicateOf !== null) reasons.push(`It may duplicate #${d.duplicateOf}; a person should confirm before closing.`);
  return { autoLabels: trusted ? [...d.labels] : [], needsHuman: reasons.length > 0, reasons };
}
