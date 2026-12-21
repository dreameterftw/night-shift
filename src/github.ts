// Minimal GitHub REST client for the Night Shift crew. Uses global fetch (injectable for tests).
import type { IssueLite } from "./types.ts";

const API_BASE = "https://api.github.com";
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

export class GitHubError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

export interface GitHubOptions {
  token: string;
  repo: string;
  fetchImpl?: typeof fetch;
}

export interface PullRequestResult {
  url: string;
  number: number;
  existed: boolean;
}

interface RawResponse {
  status: number;
  ok: boolean;
  data: unknown;
}

interface RawLabel {
  name?: string;
}

interface RawIssue {
  number: number;
  title: string;
  body?: string | null;
  labels?: (string | RawLabel)[];
  user?: { login?: string } | null;
  created_at: string;
  updated_at: string;
  html_url: string;
  comments?: number;
  pull_request?: unknown;
}

interface RawPull {
  html_url: string;
  number: number;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function labelName(label: string | RawLabel): string {
  return typeof label === "string" ? label : (label.name ?? "");
}

function toIssueLite(raw: RawIssue): IssueLite {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    labels: (raw.labels ?? []).map(labelName).filter((n) => n !== ""),
    author: raw.user?.login ?? "",
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.html_url,
    comments: raw.comments ?? 0,
  };
}

function apiMessage(data: unknown): string {
  if (typeof data === "object" && data !== null && "message" in data) {
    const message = (data as { message: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

function markerTag(marker: string): string {
  return `<!-- ${marker} -->`;
}

export class GitHub {
  rateLimitRemaining: number | null;
  private readonly token: string;
  readonly repo: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GitHubOptions) {
    this.token = opts.token;
    this.repo = opts.repo;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.rateLimitRemaining = null;
  }

  // ---- issues ----

  async listIssuesUpdatedSince(sinceIso: string | null, limit = 30): Promise<IssueLite[]> {
    const params = new URLSearchParams({ state: "open", sort: "updated", direction: "asc" });
    if (sinceIso) params.set("since", sinceIso);
    const issues = await this.listIssues(params, limit);
    return issues.map(toIssueLite);
  }

  async listOpenIssueTitles(limit = 100): Promise<{ number: number; title: string }[]> {
    const params = new URLSearchParams({ state: "open", sort: "created", direction: "desc" });
    const issues = await this.listIssues(params, limit);
    return issues.map((i) => ({ number: i.number, title: i.title }));
  }

  // ---- labels ----

  async listLabels(): Promise<string[]> {
    const labels = await this.paginate<RawLabel>("/labels", new URLSearchParams(), Number.MAX_SAFE_INTEGER);
    return labels.map(labelName).filter((n) => n !== "");
  }

  async ensureLabel(name: string, color: string, description?: string): Promise<void> {
    const body: Record<string, string> = { name, color };
    if (description !== undefined) body.description = description;
    await this.call("POST", this.repoPath("/labels"), body, [422]);
  }

  async addLabels(issue: number, labels: string[]): Promise<string[]> {
    const current = await this.paginate<RawLabel>(`/issues/${issue}/labels`, new URLSearchParams(), Number.MAX_SAFE_INTEGER);
    const have = new Set(current.map((l) => labelName(l).toLowerCase()));
    const toAdd: string[] = [];
    for (const label of labels) {
      const key = label.toLowerCase();
      if (have.has(key)) continue;
      have.add(key);
      toAdd.push(label);
    }
    if (toAdd.length === 0) return [];
    await this.call("POST", this.repoPath(`/issues/${issue}/labels`), { labels: toAdd });
    return toAdd;
  }

  // ---- comments ----

  async findCommentWithMarker(issue: number, marker: string): Promise<number | null> {
    const tag = markerTag(marker);
    const comments = await this.paginate<{ id: number; body?: string | null }>(
      `/issues/${issue}/comments`,
      new URLSearchParams(),
      Number.MAX_SAFE_INTEGER,
    );
    const found = comments.find((c) => (c.body ?? "").includes(tag));
    return found ? found.id : null;
  }

  async commentOnce(issue: number, body: string, marker: string): Promise<"posted" | "already-posted"> {
    const existing = await this.findCommentWithMarker(issue, marker);
    if (existing !== null) return "already-posted";
    await this.call("POST", this.repoPath(`/issues/${issue}/comments`), {
      body: `${body}\n\n${markerTag(marker)}`,
    });
    return "posted";
  }

  async closeAsDuplicate(issue: number, of: number, marker: string): Promise<void> {
    await this.commentOnce(issue, `Duplicate of #${of}`, marker);
    await this.call("PATCH", this.repoPath(`/issues/${issue}`), {
      state: "closed",
      state_reason: "not_planned",
    });
  }

  // ---- files, branches, pull requests ----

  async getFile(path: string, ref?: string): Promise<{ content: string; sha: string } | null> {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const res = await this.call("GET", this.repoPath(`/contents/${encodePath(path)}${query}`), undefined, [404]);
    if (res.status === 404) return null;
    const data = res.data as { content?: string; sha?: string; encoding?: string };
    if (typeof data.content !== "string" || typeof data.sha !== "string") {
      throw new GitHubError(`Unexpected contents response for ${path}`, res.status);
    }
    const content = Buffer.from(data.content.replaceAll("\n", ""), "base64").toString("utf8");
    return { content, sha: data.sha };
  }

  async openPullRequestWithFile(opts: {
    branch: string;
    path: string;
    content: string;
    message: string;
    title: string;
    body: string;
  }): Promise<PullRequestResult> {
    const existing = await this.findOpenPullRequest(opts.branch);
    if (existing) return existing;

    const base = await this.defaultBranch();
    await this.createBranch(opts.branch, base);
    await this.writeFile(opts.branch, opts.path, opts.content, opts.message);

    const res = await this.raw("POST", this.repoPath("/pulls"), {
      title: opts.title,
      head: opts.branch,
      base,
      body: opts.body,
    });
    if (res.ok) return { ...this.toPullResult(res.data), existed: false };
    const raced = res.status === 422 ? await this.findOpenPullRequest(opts.branch) : null;
    if (raced) return raced;
    throw this.errorFor("POST", "/pulls", res);
  }

  async putFileOnBranch(opts: { branch: string; path: string; content: string; message: string }): Promise<void> {
    const branchSha = await this.branchSha(opts.branch);
    if (branchSha === null) {
      const base = await this.defaultBranch();
      await this.createBranch(opts.branch, base);
    }
    await this.writeFile(opts.branch, opts.path, opts.content, opts.message);
  }

  // ---- internals: GitHub operations ----

  private async defaultBranch(): Promise<string> {
    const res = await this.call("GET", this.repoPath(""));
    const name = (res.data as { default_branch?: string }).default_branch;
    if (typeof name !== "string" || name === "") {
      throw new GitHubError("Repository response has no default branch", res.status);
    }
    return name;
  }

  private async branchSha(branch: string): Promise<string | null> {
    const res = await this.call("GET", this.repoPath(`/git/ref/heads/${encodePath(branch)}`), undefined, [404]);
    if (res.status === 404) return null;
    const sha = (res.data as { object?: { sha?: string } }).object?.sha;
    return typeof sha === "string" ? sha : null;
  }

  /** Creates `branch` from `base`; a 422 means it already exists, which is fine. */
  private async createBranch(branch: string, base: string): Promise<void> {
    const sha = await this.branchSha(base);
    if (sha === null) throw new GitHubError(`Base branch ${base} not found`, 404);
    await this.call("POST", this.repoPath("/git/refs"), { ref: `refs/heads/${branch}`, sha }, [422]);
  }

  private async writeFile(branch: string, path: string, content: string, message: string): Promise<void> {
    const url = this.repoPath(`/contents/${encodePath(path)}`);
    const put = async (): Promise<RawResponse> => {
      const current = await this.getFile(path, branch);
      const body: Record<string, string> = {
        message,
        content: Buffer.from(content, "utf8").toString("base64"),
        branch,
      };
      if (current) body.sha = current.sha;
      return this.raw("PUT", url, body);
    };

    const first = await put();
    if (first.ok) return;
    if (first.status !== 409 && first.status !== 422) throw this.errorFor("PUT", url, first);
    const second = await put();
    if (!second.ok) throw this.errorFor("PUT", url, second);
  }

  private async findOpenPullRequest(branch: string): Promise<PullRequestResult | null> {
    const owner = this.repo.split("/")[0] ?? "";
    const params = new URLSearchParams({ state: "open", head: `${owner}:${branch}` });
    const res = await this.call("GET", this.repoPath(`/pulls?${params.toString()}`));
    if (!Array.isArray(res.data) || res.data.length === 0) return null;
    return { ...this.toPullResult(res.data[0]), existed: true };
  }

  private toPullResult(data: unknown): { url: string; number: number } {
    const pull = data as RawPull;
    return { url: pull.html_url, number: pull.number };
  }

  private async listIssues(params: URLSearchParams, limit: number): Promise<RawIssue[]> {
    const issues = await this.paginate<RawIssue>("/issues", params, limit, (i) => i.pull_request === undefined);
    return issues.slice(0, limit);
  }

  // ---- internals: HTTP ----

  /** Fetches pages until `limit` accepted items are collected or the list ends. */
  private async paginate<T>(
    path: string,
    params: URLSearchParams,
    limit: number,
    accept: (item: T) => boolean = () => true,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES && out.length < limit; page++) {
      const query = new URLSearchParams(params);
      query.set("per_page", String(PAGE_SIZE));
      query.set("page", String(page));
      const res = await this.call("GET", this.repoPath(`${path}?${query.toString()}`));
      const items = Array.isArray(res.data) ? (res.data as T[]) : [];
      out.push(...items.filter(accept));
      if (items.length < PAGE_SIZE) break;
    }
    return out;
  }

  private repoPath(suffix: string): string {
    return `/repos/${this.repo}${suffix}`;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
    tolerated: number[] = [],
  ): Promise<RawResponse> {
    const res = await this.raw(method, path, body);
    if (res.ok || tolerated.includes(res.status)) return res;
    throw this.errorFor(method, path, res);
  }

  private async raw(method: string, path: string, body?: unknown): Promise<RawResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "night-shift",
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${API_BASE}${path}`, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown error";
      throw new GitHubError(this.redact(`GitHub ${method} ${path} failed: ${reason}`), 0);
    }
    this.updateRateLimit(response);
    const data = await this.readBody(response);
    return { status: response.status, ok: response.ok, data };
  }

  private async readBody(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text === "") return null;
    try {
      return JSON.parse(text);
    } catch {
      return { message: text.slice(0, 200) };
    }
  }

  private updateRateLimit(response: Response): void {
    const header = response.headers.get("x-ratelimit-remaining");
    if (header === null) return;
    const value = Number(header);
    if (Number.isFinite(value)) this.rateLimitRemaining = value;
  }

  private errorFor(method: string, path: string, res: RawResponse): GitHubError {
    const detail = apiMessage(res.data);
    const suffix = detail === "" ? "" : `: ${detail}`;
    const route = path.split("?")[0];
    return new GitHubError(this.redact(`GitHub ${method} ${route} failed (${res.status})${suffix}`), res.status);
  }

  private redact(text: string): string {
    if (this.token === "") return text;
    return text.replaceAll(this.token, "***");
  }
}
