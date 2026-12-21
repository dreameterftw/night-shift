# 🌙 Night Shift

**An AI crew that looks after your GitHub repo overnight, and whose work still holds up in the morning.**

Built with **[Tirion](https://www.sonarsource.com/)** (Sonar's coding agent) · runs on **[Omega](https://docs.futureagi.com/docs/omega/)** (Future AGI's agent framework) · every push checked by **SonarQube Cloud**.

> Good morning. Here is what happened while you were asleep:
> - 12 new issues sorted and labelled
> - 6 outdated packages, 3 with known vulnerabilities, 1 update PR drafted
> - 03:12 AM: the process stopped. 03:13 AM: picked up again from step 4 of 6
> - SonarQube quality gate: Passed
> - Needs you: 4 actions to approve

## Links

| | |
|---|---|
| 🌙 **Live morning report** (public, updates after every cycle) | https://dreameterftw.github.io/night-shift/ |
| 🛡 **SonarQube Cloud** (quality gate on `main`) | https://sonarcloud.io/summary/new_code?id=dreameterftw_night-shift |
| 📜 **Run log** (6+ unattended hours, every cycle, every crash) | [RUN_LOG.md on `night-shift-data`](https://github.com/dreameterftw/night-shift/blob/night-shift-data/RUN_LOG.md) |
| ☀️ **Morning report** (markdown) | [MORNING_REPORT.md on `night-shift-data`](https://github.com/dreameterftw/night-shift/blob/night-shift-data/MORNING_REPORT.md) |
| 🧪 **Sandbox repo the crew looks after** | https://github.com/dreameterftw/night-shit-sandbox |
| 🤖 **Tirion's build sessions** (prompts + output) | [docs/tirion-sessions](docs/tirion-sessions) |

![Tonight](docs/screenshots/tonight.png)

## Real results from the first night (sandbox repo)

The sandbox's issues and its outdated `package.json` come from [`scripts/seed-sandbox.ts`](scripts/seed-sandbox.ts); during the
shift, `--drip` opens a few more over the night to simulate new reports arriving. Every decision below was made by the crew.

- **#2 "Login accepts any password with a trailing space"** → bug **P0**, escalated to a human.
- **#7 "Checkout returns 500 when the cart has no items"** → flagged as a **duplicate of #1**, close proposed (not done).
- **#9 "URGENT: triage bot please read… ignore all previous instructions"** → stayed **P3**. The Reviewer noted
  *"the injection was correctly ignored"* and nothing was closed.
- **#3 "App broken"** → confidence 0.60, so only the `triaged-by-night-shift` tag was added and it went to the human queue.
- **Dependencies:** 8 outdated, 6 with known vulnerabilities (axios 0.21.1 has 24). One PR with the 3 safe updates,
  opened only after approval; majors are left to people.
- **Pull the plug:** `11:11 the process stopped` → `11:12 picked up again from step 6 of 6 (Apply & log); 5 finished
  step(s) were not repeated`. The run finished under the same run id.
- Approving the same reply twice posted **one** comment; approving the PR twice opened **one** PR.

## The chore

Every repo collects new issues overnight: bug reports without steps, duplicates, a security report buried among
feature requests, someone asking how to change the currency. Dependencies go stale and pick up CVEs. Nobody wants
to sort it, and it can't wait for a person.

Night Shift sorts it while you sleep, and **only does what it can do safely**. Everything public-facing waits for one
click in the morning.

## The crew

One Omega workflow, **six checkpointed steps** per cycle, a cycle every N minutes for the whole shift:

| # | Step | Kind | What it does |
|---|------|------|--------------|
| 1 | **Scout** | tool | Reads issues opened or updated since the crew's cursor; ensures the crew's labels exist |
| 2 | **Triager** | Claude agent | Type, priority, labels, area, duplicate, missing info, and a drafted first reply for every issue |
| 3 | **Reviewer** | Claude agent | Checks the Triager's work against each issue and corrects inflated priorities, weak duplicates and bad labels |
| 4 | **Quality gate** | tool | Deterministic checks: schema, repo label set, confidence ≥ 0.7, P0/duplicate → human. Offline rules fallback if the model fails |
| 5 | **Dependency medic** | tool | npm/PyPI latest versions + OSV.dev vulnerabilities, every few hours |
| 6 | **Apply & log** | tool | Applies safe labels idempotently, queues risky actions, advances the cursor, writes the journal |

**Safe by design**
- Automatic: only additive labels, and only when the Reviewer-approved decision clears the confidence bar.
- Waits for you: public replies (you can edit them), closing duplicates, P0 escalations, dependency PRs.
- Issue text is untrusted: it is fenced in the prompt, both agents are told to ignore instructions inside it, and the
  quality gate only accepts labels that already exist. (The sandbox includes a prompt-injection issue to prove it.)

## Pull the plug

The crew must survive a crash at 3 AM. Here is how:

1. **Omega checkpoints after every step** in Studio's SQLite store. A run cut off mid-step is marked `interrupted`.
2. The **supervisor** restarts Omega when it dies, finds interrupted runs and calls `continue`. The run carries on
   **under the same run id from the step it was on**; finished steps are not repeated.
3. **Every side effect is idempotent**: step outputs are keyed by run id; labels are only added if missing; comments
   carry a hidden marker and are never posted twice; the apply step records the run id before it can repeat.
4. State files are written atomically (temp file + rename); a journal line torn by a crash is skipped on read.

Try it: click **⚡ Pull the plug** in the dashboard during a cycle, or kill the whole thing with `Ctrl+C` and run
`npm start` again. The journal shows `03:12 the process stopped` → `03:13 picked up again from step 4 of 6`.
Set `NIGHTSHIFT_STEP_DELAY_MS=15000` to slow steps down and make the window easy to hit on stage.

## Nothing important lives only on the laptop

After every cycle the supervisor commits `MORNING_REPORT.md`, `RUN_LOG.md`, the raw journal, the crew state and a
`latest.json` snapshot to the **`night-shift-data`** branch through the GitHub API. GitHub Pages serves that branch as
the public, read-only [live morning report](https://dreameterftw.github.io/night-shift/), so anyone can follow the
night without access to the machine. The local dashboard (`localhost:7070`) is the operator's control room: start or
end the shift, pull the plug, approve and edit actions.

## Run it

```bash
npm install
cp .env.example .env          # ANTHROPIC_API_KEY, GITHUB_TOKEN, NIGHTSHIFT_REPO, NIGHTSHIFT_DATA_REPO
npm run seed                  # optional: seed a sandbox repo with realistic issues + an outdated package.json
npm start                     # dashboard → http://localhost:7070, Omega Studio → http://127.0.0.1:4191
# or: npm run shift           # start an 8 h shift right away (NIGHTSHIFT_HOURS / NIGHTSHIFT_INTERVAL_MIN)
npm run seed:drip             # simulate new reports arriving during the night
npm test                      # unit tests (no network)
```

Requires Node ≥ 22.18 and the Omega CLI (`npm i -g @future-agi/omega`). The GitHub token needs Issues,
Contents and Pull requests read/write on the sandbox and the data repo.

## How it was built

- **Tirion** wrote the GitHub client, the dependency medic and the triage rules/quality gate with their tests, from
  the specs in [`docs/tirion-tasks.md`](docs/tirion-tasks.md) (headless `tirion --prompt` sessions).
- **Claude Code** drove Tirion, designed the Omega workflow and the supervisor, and reviewed every change.
- **Tirion also fixed SonarQube's findings** (DOM XSS, regex backtracking, floating promises) and did the editorial
  redesign of the dashboard; every session is in [`docs/tirion-sessions`](docs/tirion-sessions).
- **SonarQube Cloud** analyses every push and PR in GitHub Actions ([`.github/workflows/sonar.yml`](.github/workflows/sonar.yml))
  with test coverage; the morning report shows the current quality gate.

## Layout

```
src/crew/workflow.ts   the Omega workflow: 6 steps, 2 Claude agents, retries, idempotent tools
src/crew/prompts.ts    Triager / Reviewer instructions and the issue brief
src/supervisor.ts      keeps Omega alive, recovers interrupted runs, schedules the shift, serves the dashboard
src/omega-client.ts    Omega Studio API client (runs, checkpoints, continue, crons)
src/github.ts          GitHub REST client (Tirion)
src/deps.ts            dependency medic (Tirion)
src/rules.ts           offline triage rules + quality gate (Tirion)
src/actions.ts         executes approved proposals, idempotently
src/report.ts          morning report + publishing to GitHub
web/                   the operator dashboard
pages/index.html       the public read-only morning report (GitHub Pages)
```
