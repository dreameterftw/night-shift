import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubError } from "../src/github.ts";

const TOKEN = "ghp_supersecrettoken123";

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };
type Handler = (call: Call) => Reply | undefined;

function fakeFetch(handler: Handler): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = handler(call) ?? { status: 404, json: { message: "Not Found" } };
    const text = reply.json === undefined ? "" : JSON.stringify(reply.json);
    return new Response(text, { status: reply.status ?? 200, headers: reply.headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function client(handler: Handler): { gh: GitHub; calls: Call[] } {
  const { fetchImpl, calls } = fakeFetch(handler);
  return { gh: new GitHub({ token: TOKEN, repo: "acme/widgets", fetchImpl }), calls };
}

function rawIssue(number: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number,
    title: `Issue ${number}`,
    body: null,
    labels: [{ name: "bug" }],
    user: { login: "alice" },
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-02T00:00:00Z",
    html_url: `https://github.com/acme/widgets/issues/${number}`,
    comments: 2,
    ...extra,
  };
}

test("sends the required headers and tracks the rate limit", async () => {
  const { gh, calls } = client(() => ({ json: [], headers: { "x-ratelimit-remaining": "4321" } }));
  assert.equal(gh.rateLimitRemaining, null);
  await gh.listLabels();
  assert.equal(gh.rateLimitRemaining, 4321);
  const headers = calls[0].headers;
  assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(headers.Accept, "application/vnd.github+json");
  assert.equal(headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(headers["User-Agent"], "night-shift");
  assert.ok(calls[0].url.startsWith("https://api.github.com/repos/acme/widgets/labels"));
});

test("listIssuesUpdatedSince filters out pull requests and maps fields", async () => {
  const { gh, calls } = client(() => ({
    json: [rawIssue(1), rawIssue(2, { pull_request: { url: "x" } }), rawIssue(3, { labels: ["docs"] })],
  }));
  const issues = await gh.listIssuesUpdatedSince("2024-01-01T00:00:00Z");
  assert.deepEqual(
    issues.map((i) => i.number),
    [1, 3],
  );
  assert.equal(issues[0].body, "");
  assert.equal(issues[0].author, "alice");
  assert.deepEqual(issues[1].labels, ["docs"]);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("state"), "open");
  assert.equal(url.searchParams.get("sort"), "updated");
  assert.equal(url.searchParams.get("direction"), "asc");
  assert.equal(url.searchParams.get("since"), "2024-01-01T00:00:00Z");
});

test("listIssuesUpdatedSince honours the limit and omits since when null", async () => {
  const { gh, calls } = client(() => ({ json: [rawIssue(1), rawIssue(2), rawIssue(3)] }));
  const issues = await gh.listIssuesUpdatedSince(null, 2);
  assert.equal(issues.length, 2);
  assert.equal(new URL(calls[0].url).searchParams.has("since"), false);
});

test("listOpenIssueTitles returns number and title only", async () => {
  const { gh } = client(() => ({ json: [rawIssue(5), rawIssue(6, { pull_request: {} })] }));
  assert.deepEqual(await gh.listOpenIssueTitles(), [{ number: 5, title: "Issue 5" }]);
});

test("listLabels returns label names", async () => {
  const { gh } = client(() => ({ json: [{ name: "bug" }, { name: "docs" }] }));
  assert.deepEqual(await gh.listLabels(), ["bug", "docs"]);
});

test("ensureLabel ignores 422 but surfaces other errors", async () => {
  const exists = client(() => ({ status: 422, json: { message: "already_exists" } }));
  await exists.gh.ensureLabel("bug", "ff0000", "A bug");
  assert.deepEqual(exists.calls[0].body, { name: "bug", color: "ff0000", description: "A bug" });

  const denied = client(() => ({ status: 403, json: { message: "Forbidden" } }));
  await assert.rejects(denied.gh.ensureLabel("bug", "ff0000"), (e: unknown) => {
    return e instanceof GitHubError && e.status === 403;
  });
});

test("addLabels only adds missing labels and is idempotent", async () => {
  const labels = ["bug"];
  const { gh, calls } = client((call) => {
    if (call.method === "GET") return { json: labels.map((name) => ({ name })) };
    const added = (call.body as { labels: string[] }).labels;
    labels.push(...added);
    return { json: labels.map((name) => ({ name })) };
  });
  const first = await gh.addLabels(7, ["Bug", "P1-high", "P1-high"]);
  assert.deepEqual(first, ["P1-high"]);
  const second = await gh.addLabels(7, ["bug", "P1-high"]);
  assert.deepEqual(second, []);
  const posts = calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
});

test("commentOnce posts with a marker, then reports already-posted", async () => {
  const comments: { id: number; body: string }[] = [];
  const { gh, calls } = client((call) => {
    if (call.method === "GET") return { json: comments };
    const body = (call.body as { body: string }).body;
    comments.push({ id: comments.length + 1, body });
    return { status: 201, json: { id: comments.length } };
  });
  assert.equal(await gh.commentOnce(3, "Hello", "ns:3"), "posted");
  assert.equal(comments[0].body, "Hello\n\n<!-- ns:3 -->");
  assert.equal(await gh.commentOnce(3, "Hello", "ns:3"), "already-posted");
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.equal(await gh.findCommentWithMarker(3, "ns:3"), 1);
  assert.equal(await gh.findCommentWithMarker(3, "other"), null);
});

test("closeAsDuplicate comments once and closes as not_planned", async () => {
  const { gh, calls } = client((call) => {
    if (call.method === "GET") return { json: [] };
    return { json: {} };
  });
  await gh.closeAsDuplicate(9, 4, "dup:9");
  const post = calls.find((c) => c.method === "POST");
  assert.ok((post?.body as { body: string }).body.startsWith("Duplicate of #4"));
  const patch = calls.find((c) => c.method === "PATCH");
  assert.deepEqual(patch?.body, { state: "closed", state_reason: "not_planned" });
});

test("getFile decodes base64 content and returns null on 404", async () => {
  const encoded = Buffer.from("hello\nworld", "utf8").toString("base64");
  const found = client(() => ({ json: { content: `${encoded.slice(0, 4)}\n${encoded.slice(4)}`, sha: "abc" } }));
  assert.deepEqual(await found.gh.getFile("docs/read me.md"), { content: "hello\nworld", sha: "abc" });
  assert.ok(found.calls[0].url.includes("/contents/docs/read%20me.md"));

  const missing = client(() => ({ status: 404, json: { message: "Not Found" } }));
  assert.equal(await missing.gh.getFile("nope.txt"), null);
});

function prHandler(opts: { branchExists: boolean; existingPr?: boolean }): Handler {
  return (call) => {
    const url = new URL(call.url);
    const path = url.pathname;
    if (call.method === "GET" && path === "/repos/acme/widgets") return { json: { default_branch: "main" } };
    if (call.method === "GET" && path === "/repos/acme/widgets/git/ref/heads/main") {
      return { json: { object: { sha: "base-sha" } } };
    }
    if (call.method === "GET" && path.startsWith("/repos/acme/widgets/git/ref/heads/")) {
      return opts.branchExists ? { json: { object: { sha: "branch-sha" } } } : undefined;
    }
    if (call.method === "POST" && path.endsWith("/git/refs")) {
      return opts.branchExists ? { status: 422, json: { message: "Reference already exists" } } : { status: 201, json: {} };
    }
    if (call.method === "GET" && path.includes("/contents/")) return undefined;
    if (call.method === "PUT") return { status: 201, json: {} };
    if (call.method === "GET" && path.endsWith("/pulls")) {
      return { json: opts.existingPr ? [{ html_url: "https://github.com/acme/widgets/pull/12", number: 12 }] : [] };
    }
    if (call.method === "POST" && path.endsWith("/pulls")) {
      return { status: 201, json: { html_url: "https://github.com/acme/widgets/pull/13", number: 13 } };
    }
    return undefined;
  };
}

const prOpts = {
  branch: "night-shift/deps",
  path: "package.json",
  content: "{}\n",
  message: "bump deps",
  title: "Bump deps",
  body: "Automated",
};

test("openPullRequestWithFile creates branch, file and PR", async () => {
  const { gh, calls } = client(prHandler({ branchExists: false }));
  const result = await gh.openPullRequestWithFile(prOpts);
  assert.deepEqual(result, { url: "https://github.com/acme/widgets/pull/13", number: 13, existed: false });
  const ref = calls.find((c) => c.method === "POST" && c.url.endsWith("/git/refs"));
  assert.deepEqual(ref?.body, { ref: "refs/heads/night-shift/deps", sha: "base-sha" });
  const put = calls.find((c) => c.method === "PUT");
  const putBody = put?.body as { content: string; branch: string; sha?: string };
  assert.equal(Buffer.from(putBody.content, "base64").toString("utf8"), "{}\n");
  assert.equal(putBody.branch, "night-shift/deps");
  assert.equal(putBody.sha, undefined);
  const pr = calls.find((c) => c.method === "POST" && c.url.endsWith("/pulls"));
  assert.deepEqual(pr?.body, { title: "Bump deps", head: "night-shift/deps", base: "main", body: "Automated" });
});

test("openPullRequestWithFile reuses an existing branch (422)", async () => {
  const { gh } = client(prHandler({ branchExists: true }));
  const result = await gh.openPullRequestWithFile(prOpts);
  assert.equal(result.existed, false);
  assert.equal(result.number, 13);
});

test("openPullRequestWithFile returns an already open PR", async () => {
  const { gh, calls } = client(prHandler({ branchExists: true, existingPr: true }));
  const result = await gh.openPullRequestWithFile(prOpts);
  assert.deepEqual(result, { url: "https://github.com/acme/widgets/pull/12", number: 12, existed: true });
  assert.equal(calls.some((c) => c.method === "PUT"), false);
});

test("putFileOnBranch creates a missing branch and PUTs the file", async () => {
  const { gh, calls } = client(prHandler({ branchExists: false }));
  await gh.putFileOnBranch({ branch: "night-shift/report", path: "REPORT.md", content: "hi", message: "report" });
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/git/refs")));
  assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
});

test("putFileOnBranch skips branch creation, sends sha and retries once on 409", async () => {
  let puts = 0;
  const { gh, calls } = client((call) => {
    const path = new URL(call.url).pathname;
    if (call.method === "GET" && path.includes("/git/ref/heads/")) return { json: { object: { sha: "s" } } };
    if (call.method === "GET" && path.includes("/contents/")) {
      return { json: { content: Buffer.from("old").toString("base64"), sha: `sha-${puts}` } };
    }
    if (call.method === "PUT") {
      puts++;
      return puts === 1 ? { status: 409, json: { message: "conflict" } } : { json: {} };
    }
    return undefined;
  });
  await gh.putFileOnBranch({ branch: "b", path: "a.txt", content: "new", message: "m" });
  assert.equal(calls.some((c) => c.method === "POST"), false);
  const bodies = calls.filter((c) => c.method === "PUT").map((c) => c.body as { sha: string });
  assert.deepEqual(
    bodies.map((b) => b.sha),
    ["sha-0", "sha-1"],
  );
});

test("putFileOnBranch gives up after a second conflict", async () => {
  const { gh } = client((call) => {
    const path = new URL(call.url).pathname;
    if (call.method === "GET" && path.includes("/git/ref/heads/")) return { json: { object: { sha: "s" } } };
    if (call.method === "PUT") return { status: 409, json: { message: "conflict" } };
    return undefined;
  });
  await assert.rejects(
    gh.putFileOnBranch({ branch: "b", path: "a.txt", content: "x", message: "m" }),
    (e: unknown) => e instanceof GitHubError && e.status === 409,
  );
});

test("errors carry the status and never leak the token", async () => {
  const { gh } = client(() => ({ status: 401, json: { message: `Bad credentials for ${TOKEN}` } }));
  await assert.rejects(gh.listLabels(), (e: unknown) => {
    assert.ok(e instanceof GitHubError);
    assert.equal(e.status, 401);
    assert.equal(e.message.includes(TOKEN), false);
    return true;
  });
});

test("network failures become GitHubError without the token", async () => {
  const fetchImpl = (async () => {
    throw new Error(`connect failed using ${TOKEN}`);
  }) as typeof fetch;
  const gh = new GitHub({ token: TOKEN, repo: "acme/widgets", fetchImpl });
  await assert.rejects(gh.listLabels(), (e: unknown) => {
    return e instanceof GitHubError && e.status === 0 && !e.message.includes(TOKEN);
  });
});
