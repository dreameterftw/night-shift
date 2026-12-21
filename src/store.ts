// Durable, crash-safe state for the night shift.
// Every write goes to a temp file and is renamed into place, so a crash mid-write never leaves a torn file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DepFinding, JournalEvent, Proposal, TriageDecision } from "./types.ts";

export const DATA_DIR = process.env.NIGHTSHIFT_DATA_DIR ?? join(process.cwd(), ".nightshift");

export interface TriagedRecord {
  decision: TriageDecision;
  title: string;
  url: string;
  updatedAt: string;
  labelsApplied: string[];
  needsHuman: boolean;
  reasons: string[];
  runId: string;
  at: string;
}

export interface CrewState {
  /** updated_at of the newest issue already handled: the next scout reads from here. */
  cursor: string | null;
  triaged: Record<string, TriagedRecord>;
  proposals: Record<string, Proposal>;
  deps: { checkedAt: string | null; manifest: string | null; findings: DepFinding[] };
  /** runIds whose apply step finished, so a resumed run never applies twice. */
  appliedRuns: string[];
}

export interface ShiftState {
  status: "idle" | "running" | "ended";
  startedAt: string | null;
  endsAt: string | null;
  intervalMin: number;
  cronId: string | null;
  repo: string | null;
}

function ensureDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

export function readJson<T>(name: string, fallback: T): T {
  const file = join(DATA_DIR, name);
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(name: string, value: unknown): void {
  ensureDir();
  const file = join(DATA_DIR, name);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

export function emptyCrewState(): CrewState {
  return { cursor: null, triaged: {}, proposals: {}, deps: { checkedAt: null, manifest: null, findings: [] }, appliedRuns: [] };
}

export function loadCrewState(): CrewState {
  return { ...emptyCrewState(), ...readJson<Partial<CrewState>>("crew.json", {}) };
}

export function saveCrewState(state: CrewState): void {
  writeJsonAtomic("crew.json", state);
}

/** Read-modify-write the crew state in one step. */
export function updateCrewState(fn: (s: CrewState) => void): CrewState {
  const s = loadCrewState();
  fn(s);
  saveCrewState(s);
  return s;
}

export function loadShift(): ShiftState {
  return readJson<ShiftState>("shift.json", {
    status: "idle",
    startedAt: null,
    endsAt: null,
    intervalMin: 15,
    cronId: null,
    repo: null,
  });
}

export function saveShift(s: ShiftState): void {
  writeJsonAtomic("shift.json", s);
}

/** Per-run scratch space: each step writes its result keyed by the Omega run id (stable across a resume). */
export function saveRunScratch(runId: string, key: string, value: unknown): void {
  const name = `run-${safeId(runId)}.json`;
  const cur = readJson<Record<string, unknown>>(name, {});
  cur[key] = value;
  writeJsonAtomic(name, cur);
}

export function loadRunScratch<T>(runId: string, key: string): T | undefined {
  return readJson<Record<string, unknown>>(`run-${safeId(runId)}.json`, {})[key] as T | undefined;
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_");
}

export function journal(event: Omit<JournalEvent, "at">): JournalEvent {
  ensureDir();
  const full: JournalEvent = { at: new Date().toISOString(), ...event };
  appendFileSync(join(DATA_DIR, "journal.jsonl"), `${JSON.stringify(full)}\n`);
  return full;
}

export function readJournal(limit = 2000): JournalEvent[] {
  const file = join(DATA_DIR, "journal.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const out: JournalEvent[] = [];
  for (const line of lines.slice(-limit)) {
    try {
      out.push(JSON.parse(line) as JournalEvent);
    } catch {
      // a line torn by a crash mid-append is skipped, the rest of the journal stays readable
    }
  }
  return out;
}
