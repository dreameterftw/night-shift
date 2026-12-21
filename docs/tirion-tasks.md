# Tasks for Tirion

Project rules (apply to every task):
- TypeScript run directly by Node 24 type stripping: **no enums, no namespaces, no parameter properties, no decorators**. Relative imports use the `.ts` extension (`import type { X } from "./types.ts"`).
- No new npm dependencies. Use global `fetch`, `node:fs`, `node:crypto`, `node:test`, `node:assert/strict`.
- Shared types live in `src/types.ts` (read it first). Do not change it.
- Code must be clean for SonarQube: no unused vars, no `any` where a type exists, small functions, no nested ternaries, no duplicated blocks, handle every error path, never log secrets.
- Tests live in `test/*.test.ts` and run with `node --test test/`. Network is never touched in tests: inject a fake `fetch`.

## Task 1: `src/github.ts`: GitHub REST client

Export `class GitHub` built with `new GitHub({ token, repo, fetchImpl? })` where `repo` is `owner/name`
(assign fields in the constructor body; no parameter properties). Base URL `https://api.github.com`, headers
`Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`,
`User-Agent: night-shift`. Methods (all async):

- `listIssuesUpdatedSince(sinceIso: string | null, limit = 30): Promise<IssueLite[]>`: open issues, sort updated asc, excludes pull requests (items with `pull_request`).
- `listOpenIssueTitles(limit = 100): Promise<{ number: number; title: string }[]>`
- `listLabels(): Promise<string[]>`
- `ensureLabel(name: string, color: string, description?: string): Promise<void>`: create, ignore 422 (exists).
- `addLabels(issue: number, labels: string[]): Promise<string[]>`: returns labels **actually added** (fetch current labels first; skip ones already there, so calling twice is a no-op).
- `findCommentWithMarker(issue: number, marker: string): Promise<number | null>`
- `commentOnce(issue: number, body: string, marker: string): Promise<"posted" | "already-posted">`: appends `\n\n<!-- ${marker} -->`, posts only when no comment has the marker.
- `closeAsDuplicate(issue: number, of: number, marker: string): Promise<void>`: comment once ("Duplicate of #N") then close with `state_reason: "not_planned"`.
- `getFile(path: string): Promise<{ content: string; sha: string } | null>`: contents API, base64 decode, null on 404.
- `openPullRequestWithFile(opts: { branch: string; path: string; content: string; message: string; title: string; body: string }): Promise<{ url: string; number: number; existed: boolean }>`: reads default branch, creates the branch from it (422 = exists → reuse), puts the file, opens the PR. If an open PR for that head already exists return it with `existed: true`.
- `putFileOnBranch(opts: { branch: string; path: string; content: string; message: string }): Promise<void>`: creates
  the branch from the default branch when missing (as an orphan-free normal branch), reads the current file sha on that
  branch (404 = new file) and PUTs the content. Retries once on 409/422 sha conflicts by re-reading the sha.
- The client may target a different repo than the default: `new GitHub({ token, repo })` is cheap, the caller makes one per repo.
- `rateLimitRemaining: number | null` property updated from the `x-ratelimit-remaining` header.
- Errors: throw `GitHubError` (exported, has `status: number`), with a message that never contains the token.

Tests `test/github.test.ts`: fake fetch that records calls; cover PR filtering, addLabels idempotency, commentOnce
idempotency, getFile 404 → null, branch-exists reuse, error has status and no token.

## Task 2: `src/deps.ts`: dependency medic

- `parseManifest(path: string, text: string): { name: string; version: string; ecosystem: "npm" | "PyPI" }[]`: supports
  `package.json` (dependencies + devDependencies; strip `^ ~ >= =` prefixes; skip `workspace:`, `file:`, `git`, `*`, `latest` and URLs)
  and `requirements.txt` (`name==version` only; ignore comments, blank lines, `-r` lines, extras `name[x]==1`).
- `classifyUpdate(current: string, latest: string): "major" | "minor" | "patch" | "none" | "unknown"`: semver-ish compare.
- `async checkDependencies(deps, fetchImpl = fetch, opts = { max: 40 }): Promise<DepFinding[]>`: latest version from
  `https://registry.npmjs.org/<name>/latest` (`version`) or `https://pypi.org/pypi/<name>/json` (`info.version`),
  vulnerabilities from one `POST https://api.osv.dev/v1/querybatch` (`{queries:[{package:{name,ecosystem},version}]}`),
  severity from `database_specific.severity` when present else `"UNKNOWN"` (querybatch returns only ids: then fetch
  `https://api.osv.dev/v1/vulns/<id>` for summary/severity, at most 15 such lookups). A failing lookup for one package
  gives `latest: null, updateType: "unknown"` and must not fail the others. Limit concurrency to 6.
- `bumpPackageJson(text: string, updates: { name: string; to: string }[]): string`: rewrites only those versions,
  keeps the original range prefix (`^`/`~`) and the file's 2-space formatting and trailing newline.
- `summarizeFindings(f: DepFinding[]): { outdated: number; major: number; vulnerable: number; safeUpdates: { name: string; to: string }[] }`:
  safe = patch/minor updates, plus any update of a vulnerable package that is not major.

Tests `test/deps.test.ts` for all of the above with a fake fetch.

## Task 3: `src/rules.ts`: offline triage rules and the quality gate

- `ruleTriage(issue: IssueLite, existing: { number: number; title: string }[]): TriageDecision`: keyword heuristics
  (crash/error/exception/broken/regression → bug; "feature"/"support for"/"would be nice"/"add" → feature;
  "how do i"/"?" in title → question; docs/readme/typo → docs; else chore). Priority: security/data loss/crash in
  production/all users → P0, crash/regression → P1, bug → P2, else P3. Bugs with no steps-to-reproduce/version/
  expected-vs-actual get `missingInfo` entries. `source: "rules"`, confidence 0.45 (so it always goes to review),
  `duplicateOf` from `findDuplicate`. Reply text is polite, short and specific to what is missing.
- `findDuplicate(issue, existing, threshold = 0.6): number | null`: Jaccard similarity on lowercased word sets of
  titles (stop words removed, tokens < 3 chars dropped), ignoring the issue itself and newer issues (higher numbers).
- `extractJson(text: string): unknown | null`: pulls the first JSON array/object out of model text, including
  fenced ```json blocks; returns null if none parses.
- `normalizeDecision(raw: unknown, issue: IssueLite, allowedLabels: string[]): TriageDecision | null`: validates one
  model object; coerces type/priority into the allowed values, keeps only labels in `allowedLabels` (case-insensitive,
  returns the repo's spelling), clamps confidence to 0..1, trims summary to 280 chars and reply to 1200 chars,
  `duplicateOf` must be an existing other issue number else null. `source: "crew"`. Returns null when `number` mismatches.
- `qualityGate(d: TriageDecision, threshold = 0.7): { autoLabels: string[]; needsHuman: boolean; reasons: string[] }`:
  auto-applies labels only when confidence ≥ threshold and source is crew; P0, duplicates and low confidence need a human
  (reasons explain why, in plain words).
- Label set constant `CREW_LABELS` (name → color/description) for: `bug`, `feature`, `question`, `docs`, `chore`,
  `P0-critical`, `P1-high`, `P2-medium`, `P3-low`, `needs-info`, `duplicate?`, `triaged-by-night-shift`, and
  `priorityLabel(p: Priority): string`, `typeLabel(t: IssueType): string`.

Tests `test/rules.test.ts`: at least 15 cases including tricky JSON extraction and label coercion.
