// Night Shift supervisor: keeps Omega Studio alive, recovers interrupted runs, runs the shift schedule,
// publishes the morning report to GitHub and serves the dashboard.
//
//   npm start                    dashboard on http://localhost:7070, Omega Studio on :4191
//   npm start -- --start-shift   also start a shift right away (hours/interval from .env)
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { loadEnv } from "./env.ts";
import { OmegaStudio, type StudioRun } from "./omega-client.ts";
import { GitHub } from "./github.ts";
import { decideProposal } from "./actions.ts";
import { computeStats, morningReportMarkdown, safePublish } from "./report.ts";
import { DATA_DIR, journal, loadCrewState, loadShift, readJournal, saveShift, writeJsonAtomic } from "./store.ts";

loadEnv();

const ROOT = process.cwd();
const ENTRY = "night-shift";
const STEPS = ["scout", "triage", "review", "verify", "deps", "apply"];
const STEP_NAMES: Record<string, string> = {
  scout: "Scout",
  triage: "Triage",
  review: "Review",
  verify: "Quality gate",
  deps: "Dependency medic",
  apply: "Apply & log",
};
const OMEGA_PORT = Number(process.env.NIGHTSHIFT_OMEGA_PORT || 4191);
const UI_PORT = Number(process.env.NIGHTSHIFT_PORT || 7070);
const studio = new OmegaStudio(`http://127.0.0.1:${OMEGA_PORT}`, ROOT);
const PID_FILE = join(DATA_DIR, "omega.pid");
const SONAR_KEY = process.env.SONAR_PROJECT_KEY || "dreameterftw_night-shift";

let omega: ChildProcess | null = null;
let omegaUp = false;
let restarts = 0;
let intentionalKill = false;
let shuttingDown = false;
let recovering = false;
let lastRecovery: { runId: string; fromStep: number; at: string } | null = null;

// ------------------------------------------------------------------ Omega process
const TASKKILL = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"); // absolute: never resolved through PATH
function killTree(pid: number): void {
  try {
    if (process.platform === "win32") execFileSync(TASKKILL, ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

function killOrphanFromLastBoot(): void {
  if (!existsSync(PID_FILE)) return;
  const pid = Number(readFileSync(PID_FILE, "utf8"));
  if (pid > 0) killTree(pid);
}

function startOmega(): void {
  omegaUp = false;
  const command = `omega dev --no-open --reload off --port ${OMEGA_PORT} --project .`; // fixed string: no user input reaches the shell
  omega = spawn(command, { cwd: ROOT, shell: true, detached: process.platform !== "win32", env: process.env });
  writeJsonAtomic("omega.pid", omega.pid ?? 0);
  omega.stdout?.on("data", (d: Buffer) => process.stdout.write(`[omega] ${d}`));
  omega.stderr?.on("data", (d: Buffer) => process.stderr.write(`[omega] ${d}`));
  omega.on("exit", (code) => {
    omegaUp = false;
    omega = null;
    if (shuttingDown) return;
    const why = intentionalKill ? "the plug was pulled (demo)" : `Omega exited unexpectedly (code ${code})`;
    journal({ kind: "crash_detected", message: `${clock()}: the process stopped: ${why}` });
    intentionalKill = false;
    restarts += 1;
    setTimeout(() => {
      journal({ kind: "omega_restarted", message: `Restarting Omega (restart #${restarts})` });
      startOmega();
    }, Number(process.env.NIGHTSHIFT_RESTART_DELAY_MS || 4000));
  });
  void waitForOmega();
}

async function waitForOmega(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    if (await studio.alive()) {
      omegaUp = true;
      await recoverInterrupted();
      return;
    }
    await sleep(1000);
  }
  journal({ kind: "error", message: "Omega Studio did not come up within 90 s" });
}

// ------------------------------------------------------------------ recovery: the heart of "pull the plug"
async function lastCompletedStep(runId: string): Promise<number> {
  const cps = await studio.checkpoints(runId);
  let done = 0;
  for (const cp of cps) {
    const completed = (cp.completedNodeIds ?? []).filter((n) => STEPS.includes(n)).length;
    done = Math.max(done, completed);
  }
  return done;
}

async function recoverInterrupted(): Promise<void> {
  if (recovering) return;
  recovering = true;
  try {
    const runs = await studio.listRuns("interrupted", 50);
    for (const run of runs.filter((r) => r.entryId === ENTRY || !r.entryId)) {
      const done = await lastCompletedStep(run.id);
      const next = Math.min(done + 1, STEPS.length);
      await studio.continueRun(run.id);
      lastRecovery = { runId: run.id, fromStep: next, at: new Date().toISOString() };
      journal({
        kind: "run_resumed",
        runId: run.id,
        message: `${clock()}: picked up again from step ${next} of ${STEPS.length} (${STEP_NAMES[STEPS[next - 1]]}); ${done} finished step(s) were not repeated`,
        data: { fromStep: next, completed: done },
      });
    }
  } catch (err) {
    journal({ kind: "error", message: `Recovery failed: ${errMsg(err)}` });
  } finally {
    recovering = false;
  }
}

// ------------------------------------------------------------------ the shift
async function startShift(hours: number, intervalMin: number): Promise<void> {
  const now = new Date();
  const endsAt = new Date(now.getTime() + hours * 3_600_000).toISOString();
  const shift = loadShift();
  if (shift.cronId) await studio.deleteCron(shift.cronId).catch(() => undefined);
  let cronId: string | null = null;
  try {
    const cron = await studio.createCron(ENTRY, `*/${intervalMin} * * * *`, endsAt);
    cronId = cron.cronId ?? cron.id ?? null;
  } catch (err) {
    journal({ kind: "error", message: `Omega cron could not be created, the supervisor will schedule cycles instead: ${errMsg(err)}` });
  }
  saveShift({ status: "running", startedAt: now.toISOString(), endsAt, intervalMin, cronId, repo: process.env.NIGHTSHIFT_REPO ?? null });
  journal({ kind: "shift_started", message: `Shift started: ${hours} h, a cycle every ${intervalMin} min, on ${process.env.NIGHTSHIFT_REPO}` });
  await runCycleNow("shift start");
}

async function endShift(reason: string): Promise<void> {
  const shift = loadShift();
  if (shift.cronId) await studio.deleteCron(shift.cronId).catch(() => undefined);
  saveShift({ ...shift, status: "ended", cronId: null });
  journal({ kind: "shift_ended", message: `Shift ended (${reason})` });
  await publish();
}

let lastFallbackCycle = 0;
async function runCycleNow(trigger: string): Promise<StudioRun | null> {
  if (!omegaUp) return null;
  const active = await studio.listRuns("running,queued", 5).catch(() => []);
  if (active.length) return null; // one cycle at a time
  lastFallbackCycle = Date.now();
  return studio.startRun(ENTRY, { trigger });
}

// Watchdog: without an Omega cron a cycle is due every interval; with one, only when the cron has missed two intervals.
async function cycleOverdue(intervalMin: number, hasCron: boolean): Promise<boolean> {
  const window = intervalMin * 60_000 * (hasCron ? 2 : 1);
  if (Date.now() - lastFallbackCycle < window) return false;
  const latest = (await studio.listRuns(undefined, 1).catch(() => []))[0];
  const startedAt = latest ? Date.parse(latest.startedAt ?? latest.createdAt) : 0;
  return Date.now() - startedAt > window;
}

// The supervisor tick: end the shift on time, schedule cycles when the Omega cron is unavailable,
// and publish the report after every finished cycle.
let publishedCycles = -1;
async function tick(): Promise<void> {
  const shift = loadShift();
  if (shift.status !== "running") return;
  if (shift.endsAt && Date.now() > Date.parse(shift.endsAt)) {
    await endShift("scheduled end");
    return;
  }
  if (omegaUp && (await cycleOverdue(shift.intervalMin, Boolean(shift.cronId)))) {
    if (shift.cronId) journal({ kind: "error", message: "No cycle started for two intervals: the supervisor started one itself" });
    await runCycleNow("supervisor schedule").catch((e) => journal({ kind: "error", message: `Cycle start failed: ${errMsg(e)}` }));
  }
  const cycles = computeStats().cycles;
  if (cycles !== publishedCycles) {
    publishedCycles = cycles;
    await publish();
  }
}

let publishedUrl: string | null = null;
async function publish(): Promise<void> {
  const url = await safePublish(await sonarStatus());
  if (url) publishedUrl = url;
}

// ------------------------------------------------------------------ dashboard data
let sonarCache: { at: number; value: { status: string; url: string } | null } = { at: 0, value: null };
async function sonarStatus(): Promise<{ status: string; url: string } | null> {
  if (Date.now() - sonarCache.at < 300_000) return sonarCache.value;
  const url = `https://sonarcloud.io/summary/new_code?id=${SONAR_KEY}`;
  try {
    const res = await fetch(`https://sonarcloud.io/api/qualitygates/project_status?projectKey=${SONAR_KEY}`, { signal: AbortSignal.timeout(8000) });
    const body = (await res.json()) as { projectStatus?: { status?: string } };
    const raw = body.projectStatus?.status ?? "NONE";
    const status = ({ OK: "Passed", ERROR: "Failed", WARN: "Warning" } as Record<string, string>)[raw] ?? "Not analysed yet";
    sonarCache = { at: Date.now(), value: { status, url } };
  } catch {
    sonarCache = { at: Date.now(), value: { status: "Unknown (offline)", url } };
  }
  return sonarCache.value;
}

interface RunView {
  id: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  completed: string[];
  resumed: boolean;
}

async function runViews(): Promise<RunView[]> {
  if (!omegaUp) return [];
  const runs = (await studio.listRuns(undefined, 25).catch(() => [])).filter((r) => r.entryId === ENTRY);
  const resumedIds = new Set(readJournal().filter((e) => e.kind === "run_resumed").map((e) => e.runId));
  const views: RunView[] = [];
  for (const r of runs.slice(0, 12)) {
    let completed: string[] = r.status === "succeeded" ? [...STEPS] : [];
    if (r.status !== "succeeded") {
      const cps = await studio.checkpoints(r.id).catch(() => []);
      completed = STEPS.filter((s) => cps.some((c) => c.completedNodeIds?.includes(s)));
    }
    views.push({ id: r.id, status: r.status, startedAt: r.startedAt ?? r.createdAt, endedAt: r.endedAt ?? null, completed, resumed: resumedIds.has(r.id) });
  }
  return views;
}

// Token and cost totals per run, from Omega. Finished runs are cached; the price is an estimate (USD per million tokens).
const PRICE_IN = Number(process.env.NIGHTSHIFT_PRICE_IN_PER_M || 3);
const PRICE_OUT = Number(process.env.NIGHTSHIFT_PRICE_OUT_PER_M || 15);
const totalsCache = new Map<string, { input: number; output: number }>();
async function shiftCost(): Promise<{ usd: number; inputTokens: number; outputTokens: number }> {
  let input = 0;
  let output = 0;
  const since = loadShift().startedAt ?? "";
  const all = omegaUp ? await studio.listRuns(undefined, 500).catch(() => []) : [];
  for (const r of all.filter((x) => x.entryId === ENTRY && (x.startedAt ?? x.createdAt) >= since)) {
    let t = totalsCache.get(r.id);
    if (!t) {
      const raw = (await studio.totals(r.id).catch(() => ({}))) as { tokens?: { input?: number; output?: number } };
      t = { input: raw.tokens?.input ?? 0, output: raw.tokens?.output ?? 0 };
      if (r.endedAt) totalsCache.set(r.id, t);
    }
    input += t.input;
    output += t.output;
  }
  const usd = (input * PRICE_IN + output * PRICE_OUT) / 1_000_000;
  return { usd: Math.round(usd * 1000) / 1000, inputTokens: input, outputTokens: output };
}

async function statePayload(): Promise<Record<string, unknown>> {
  const crew = loadCrewState();
  const shift = loadShift();
  const runs = await runViews();
  return {
    now: new Date().toISOString(),
    shift,
    repo: process.env.NIGHTSHIFT_REPO ?? null,
    model: process.env.ANTHROPIC_API_KEY ? process.env.NIGHTSHIFT_MODEL || "claude-sonnet-5-5" : "offline rules (no ANTHROPIC_API_KEY)",
    omega: { up: omegaUp, port: OMEGA_PORT, restarts, studioUrl: studioLink() },
    steps: STEPS.map((id) => ({ id, name: STEP_NAMES[id] })),
    runs,
    cost: await shiftCost(),
    lastRecovery,
    stats: computeStats(),
    proposals: Object.values(crew.proposals).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    triaged: Object.entries(crew.triaged)
      .map(([n, t]) => ({ number: Number(n), ...t }))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 60),
    deps: crew.deps,
    journal: readJournal(300).reverse(),
    sonar: await sonarStatus(),
    publishedUrl,
  };
}

function studioLink(): string {
  const keyFile = join(ROOT, ".omega", "studio.key");
  const key = existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "";
  return `http://127.0.0.1:${OMEGA_PORT}/#t=${key}`;
}

// ------------------------------------------------------------------ HTTP
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

function send(res: ServerResponse, status: number, body: unknown, type = "application/json"): void {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : String(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function githubClient(): GitHub | null {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repo = process.env.NIGHTSHIFT_REPO?.trim();
  return token && repo ? new GitHub({ token, repo }) : null;
}

async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const method = req.method ?? "GET";
  if (method === "GET" && path === "/api/state") return send(res, 200, await statePayload());
  if (method === "GET" && path === "/api/report") return send(res, 200, morningReportMarkdown(await sonarStatus()), "text/markdown; charset=utf-8");
  // Every write below is a same-origin JSON POST: a cross-site form cannot set this content type.
  if (method !== "POST" || !(req.headers["content-type"] ?? "").includes("application/json")) return send(res, 404, { error: "not found" });
  const body = await readBody(req);
  if (path === "/api/shift/start") {
    await startShift(Number(body.hours ?? process.env.NIGHTSHIFT_HOURS ?? 8), Number(body.intervalMin ?? process.env.NIGHTSHIFT_INTERVAL_MIN ?? 15));
    return send(res, 200, { ok: true });
  }
  if (path === "/api/shift/stop") {
    await endShift("stopped by you");
    return send(res, 200, { ok: true });
  }
  if (path === "/api/cycle") return send(res, 200, { run: await runCycleNow("manual") });
  if (path === "/api/publish") {
    await publish();
    return send(res, 200, { url: publishedUrl });
  }
  if (path === "/api/pull-plug") {
    if (!omega?.pid) return send(res, 409, { error: "Omega is not running" });
    intentionalKill = true;
    killTree(omega.pid);
    return send(res, 200, { ok: true });
  }
  const m = /^\/api\/proposals\/(.+)\/(approve|reject)$/.exec(path);
  if (m) {
    const p = await decideProposal(githubClient(), decodeURIComponent(m[1]), m[2] as "approve" | "reject", typeof body.body === "string" ? body.body : undefined);
    void publish();
    return send(res, 200, p);
  }
  return send(res, 404, { error: "not found" });
}

// The dashboard is three files. Serving only this fixed list means no path from the request ever reaches the filesystem.
const STATIC_FILES: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/styles.css": "styles.css",
};

function serveStatic(res: ServerResponse, path: string): void {
  const name = STATIC_FILES[path];
  if (!name) return send(res, 404, "Not found", "text/plain");
  res.writeHead(200, { "Content-Type": MIME[extname(name)] ?? "application/octet-stream", "Cache-Control": "no-store" });
  res.end(readFileSync(join(ROOT, "web", name)));
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    handleApi(req, res, path).catch((err) => send(res, 500, { error: errMsg(err) }));
    return;
  }
  serveStatic(res, path);
});

// ------------------------------------------------------------------ helpers + boot
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function clock(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function shutdown(): void {
  shuttingDown = true;
  if (omega?.pid) killTree(omega.pid);
  writeFileSync(PID_FILE, "0");
  process.exit(0);
}

async function main(): Promise<void> {
  killOrphanFromLastBoot();
  startOmega();
  server.listen(UI_PORT, "127.0.0.1", () => {
    console.log(`\n  Night Shift dashboard → http://localhost:${UI_PORT}\n`);
  });
  setInterval(() => void tick().catch((e) => journal({ kind: "error", message: `Tick failed: ${errMsg(e)}` })), 20_000);
  if (process.argv.includes("--start-shift")) {
    while (!omegaUp) await sleep(1000);
    await startShift(Number(process.env.NIGHTSHIFT_HOURS ?? 8), Number(process.env.NIGHTSHIFT_INTERVAL_MIN ?? 15));
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
void main();
