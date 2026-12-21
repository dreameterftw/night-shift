// Thin client for the Omega Studio HTTP API (/studio/v1), the runtime the crew runs on.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface StudioRun {
  id: string;
  status: string;
  createdAt: string;
  startedAt?: string | null;
  endedAt?: string | null;
  updatedAt?: string;
  entryId?: string;
  error?: unknown;
}

export interface StudioCheckpoint {
  id: string;
  phase?: string;
  superstep?: number;
  createdAt: string;
  completedNodeIds?: string[];
  nextNodeIds?: string[];
}

export class OmegaStudio {
  readonly baseUrl: string;
  readonly projectDir: string;

  constructor(baseUrl: string, projectDir: string) {
    this.baseUrl = baseUrl;
    this.projectDir = projectDir;
  }

  private key(): string {
    const file = join(this.projectDir, ".omega", "studio.key");
    return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  }

  async request<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}/studio/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.key()}`, "Content-Type": "application/json", ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Studio ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async alive(): Promise<boolean> {
    try {
      await this.request("GET", "/info");
      return true;
    } catch {
      return false;
    }
  }

  async listRuns(status?: string, limit = 60): Promise<StudioRun[]> {
    const q = new URLSearchParams({ limit: String(limit) });
    if (status) q.set("status", status);
    const res = await this.request<{ runs?: StudioRun[] } | StudioRun[]>("GET", `/runs?${q}`);
    return Array.isArray(res) ? res : (res.runs ?? []);
  }

  async checkpoints(runId: string): Promise<StudioCheckpoint[]> {
    const res = await this.request<{ items?: { checkpoint: StudioCheckpoint }[] }>("GET", `/runs/${encodeURIComponent(runId)}/checkpoints`);
    return (res.items ?? []).map((i) => i.checkpoint);
  }

  async startRun(entry: string, input: unknown): Promise<StudioRun> {
    return this.request<StudioRun>("POST", "/runs", { entry, input, onDisconnect: "continue" }, { Prefer: "respond-async" });
  }

  async continueRun(runId: string): Promise<StudioRun> {
    return this.request<StudioRun>("POST", `/runs/${encodeURIComponent(runId)}/continue`, {}, { Prefer: "respond-async" });
  }

  async totals(runId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("GET", `/runs/${encodeURIComponent(runId)}/totals`);
  }

  async createCron(entry: string, schedule: string, endTime: string): Promise<{ id?: string; cronId?: string }> {
    return this.request("POST", "/crons", {
      entry,
      schedule,
      input: { trigger: "cron" },
      endTime,
      newThread: true,
      multitaskStrategy: "reject",
    });
  }

  async deleteCron(cronId: string): Promise<void> {
    await this.request("DELETE", `/crons/${encodeURIComponent(cronId)}`);
  }

  async pauseCron(cronId: string, paused: boolean): Promise<void> {
    await this.request("PATCH", `/crons/${encodeURIComponent(cronId)}`, { paused });
  }
}
