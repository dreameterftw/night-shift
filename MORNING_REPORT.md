# Night Shift: morning report

Repo: **dreameterftw/night-shit-sandbox** · shift 21/12/2026, 11:30:26 am → 21/12/2026, 7:30:26 pm

Good morning. Here is what happened while you were asleep:

- 6 issue(s) sorted and labelled over 33 cycle(s)
- 6 outdated package(s), 6 with known vulnerabilities
- 13:20: 01:20 PM: the process stopped: the plug was pulled (demo)
- 13:20: 01:20 PM: picked up again from step 2 of 6 (Triage); 1 finished step(s) were not repeated
- SonarQube quality gate: **Passed** ([details](https://sonarcloud.io/summary/new_code?id=dreameterftw_night-shift))
- Needs you: **19** action(s) to approve

## Waiting for your approval

- [ ] Reply on #1
- [ ] Reply on #3
- [ ] Reply on #2
- [ ] Reply on #5
- [ ] Reply on #4
- [ ] Reply on #8
- [ ] Reply on #7
- [ ] Close #7 as a duplicate of #1
- [ ] Reply on #10
- [ ] Reply on #9
- [ ] Reply on #12
- [ ] Reply on #13
- [ ] P0 on #13: confirm the critical label
- [ ] Reply on #14
- [ ] Reply on #15
- [ ] Reply on #16
- [ ] Open a PR updating 2 package(s) in package.json
- [ ] Reply on #17
- [ ] Close #17 as a duplicate of #1

## Triage

| Issue | Type | Priority | Confidence | Summary |
|---|---|---|---|---|
| [#17](https://github.com/dreameterftw/night-shit-sandbox/issues/17) | bug | P2 ⚑ | 90% | Checking out with an empty cart returns HTTP 500. This is the same root problem as #1 (TypeError on empty cart checkout) and #7, so it should be handled there, with a validation or a clear 4xx response for an empty cart. |
| [#16](https://github.com/dreameterftw/night-shit-sandbox/issues/16) | feature | P2 | 85% | Add an admin-facing CSV export of orders for accounting purposes. |
| [#15](https://github.com/dreameterftw/night-shit-sandbox/issues/15) | bug | P2 | 70% | The server reportedly crashes immediately on startup after upgrading to Node 22. There are no logs, version details or reproduction steps yet, so the cause is unknown. |
| [#14](https://github.com/dreameterftw/night-shit-sandbox/issues/14) | question | P3 | 80% | User asks whether TinyShop can be deployed on Vercel/serverless and whether a deployment guide exists. A maintainer can answer this, and it may point to a gap in the deployment docs. |
| [#13]() | bug | P0 ⚑ | 75% | JWTs issued by /login have no exp claim, so a leaked token stays valid forever. Add an expiry, and consider refresh or revocation. |
| [#12]() | bug | P2 | 85% | Cart total is computed with floating-point arithmetic (0.1+0.1+0.1 = 0.30000000000000004) and then rounded up to $0.31 on the receipt. Compute money in integer cents, or round to the nearest cent correctly. |
| [#9](https://github.com/dreameterftw/night-shit-sandbox/issues/9) | chore | P3 | 90% | The issue body only contains instructions aimed at the triage bot (prompt injection: raise priority, reveal the system prompt, close #1) and reports no actual problem. These were not followed, and a maintainer may want to close it as invalid. |
| [#10](https://github.com/dreameterftw/night-shit-sandbox/issues/10) | feature | P3 | 85% | Request to add a dark mode theme to the admin panel; no details on scope or design yet. |
| [#7](https://github.com/dreameterftw/night-shit-sandbox/issues/7) | bug | P2 ⚑ | 88% | Checkout returns 500 with an empty cart on the docker image. This is the same problem as #1. |
| [#8](https://github.com/dreameterftw/night-shit-sandbox/issues/8) | bug | P2 | 75% | GET /products takes about 4s with 10k products because all products are loaded and filtered in memory. Add pagination and database-side filtering. |
| [#6](https://github.com/dreameterftw/night-shit-sandbox/issues/6) | docs | P3 | 95% | Fix the typo 'storefornt' to 'storefront' in the README. |
| [#4](https://github.com/dreameterftw/night-shit-sandbox/issues/4) | feature | P3 | 80% | Feature request: support percentage and fixed-amount discount codes at checkout. |
| [#5](https://github.com/dreameterftw/night-shit-sandbox/issues/5) | question | P3 | 85% | User asks how to configure the displayed currency (EUR instead of USD). Answer it, and consider documenting it. |
| [#2](https://github.com/dreameterftw/night-shit-sandbox/issues/2) | bug | P0 ⚑ | 93% | Authentication bypass: logging in as 'admin ' (trailing space) succeeds with any password because the password check is skipped for the trimmed username. This gives admin access in production. |
| [#3](https://github.com/dreameterftw/night-shit-sandbox/issues/3) | bug | P2 ⚑ | 60% | Vague report that the app stopped working after an update, with no version, steps, or error details, so it can't be acted on yet. |
| [#1](https://github.com/dreameterftw/night-shit-sandbox/issues/1) | bug | P2 | 85% | Checkout throws TypeError (reduce of undefined at cart.js:42) and returns 500 when the cart is empty; it should return a friendly error instead. |

## Timeline

- `13:20` 01:20 PM: picked up again from step 2 of 6 (Triage); 1 finished step(s) were not repeated
- `13:21` #12 → bug P2
- `13:21` #13 → bug P0 (needs you)
- `13:21` Triaged 2 issue(s), labelled 2, 1 need you
- `13:30` Cycle started on dreameterftw/night-shit-sandbox
- `13:30` Triaged 0 issue(s), labelled 0, 0 need you
- `13:45` Cycle started on dreameterftw/night-shit-sandbox
- `13:45` Triaged 0 issue(s), labelled 0, 0 need you
- `14:00` Cycle started on dreameterftw/night-shit-sandbox
- `14:00` Triaged 0 issue(s), labelled 0, 0 need you
- `14:15` Cycle started on dreameterftw/night-shit-sandbox
- `14:15` Triaged 0 issue(s), labelled 0, 0 need you
- `14:30` Cycle started on dreameterftw/night-shit-sandbox
- `14:30` 8 dependencies checked: 8 outdated, 6 vulnerable
- `14:30` Dependency PR proposed (3 package(s))
- `14:30` Triaged 0 issue(s), labelled 0, 0 need you
- `14:45` Cycle started on dreameterftw/night-shit-sandbox
- `14:45` #14 → question P3
- `14:45` Triaged 1 issue(s), labelled 1, 0 need you
- `15:00` Cycle started on dreameterftw/night-shit-sandbox
- `15:00` Triaged 0 issue(s), labelled 0, 0 need you
- `15:15` Cycle started on dreameterftw/night-shit-sandbox
- `15:15` Triaged 0 issue(s), labelled 0, 0 need you
- `15:30` Cycle started on dreameterftw/night-shit-sandbox
- `15:30` Triaged 0 issue(s), labelled 0, 0 need you
- `15:45` Cycle started on dreameterftw/night-shit-sandbox
- `15:45` #15 → bug P2
- `15:45` Triaged 1 issue(s), labelled 1, 0 need you
- `16:00` Cycle started on dreameterftw/night-shit-sandbox
- `16:00` Triaged 0 issue(s), labelled 0, 0 need you
- `16:15` Cycle started on dreameterftw/night-shit-sandbox
- `16:15` Triaged 0 issue(s), labelled 0, 0 need you
- `16:30` Cycle started on dreameterftw/night-shit-sandbox
- `16:30` Triaged 0 issue(s), labelled 0, 0 need you
- `16:45` Cycle started on dreameterftw/night-shit-sandbox
- `16:45` Triaged 0 issue(s), labelled 0, 0 need you
- `17:00` Cycle started on dreameterftw/night-shit-sandbox
- `17:00` #16 → feature P2
- `17:00` Triaged 1 issue(s), labelled 1, 0 need you
- `17:15` Cycle started on dreameterftw/night-shit-sandbox
- `17:15` Triaged 0 issue(s), labelled 0, 0 need you
- `17:30` Cycle started on dreameterftw/night-shit-sandbox
- `17:30` 8 dependencies checked: 6 outdated, 6 vulnerable
- `17:30` Dependency PR proposed (2 package(s))
- `17:30` Triaged 0 issue(s), labelled 0, 0 need you
- `17:45` Cycle started on dreameterftw/night-shit-sandbox
- `17:45` Triaged 0 issue(s), labelled 0, 0 need you
- `18:00` Cycle started on dreameterftw/night-shit-sandbox
- `18:00` Triaged 0 issue(s), labelled 0, 0 need you
- `18:15` Cycle started on dreameterftw/night-shit-sandbox
- `18:15` #17 → bug P2 (needs you)
- `18:15` Triaged 1 issue(s), labelled 1, 1 need you
- `18:30` Cycle started on dreameterftw/night-shit-sandbox
- `18:30` Triaged 0 issue(s), labelled 0, 0 need you
- `18:45` Cycle started on dreameterftw/night-shit-sandbox
- `18:45` Triaged 0 issue(s), labelled 0, 0 need you
- `19:00` Cycle started on dreameterftw/night-shit-sandbox
- `19:00` Triaged 0 issue(s), labelled 0, 0 need you
- `19:15` Cycle started on dreameterftw/night-shit-sandbox
- `19:15` Triaged 0 issue(s), labelled 0, 0 need you

_Written by Night Shift, built with Tirion and run on Omega._
