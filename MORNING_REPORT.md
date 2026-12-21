# Night Shift: morning report

Repo: **dreameterftw/night-shit-sandbox** · shift not started → ?

Good morning. Here is what happened while you were asleep:

- 10 issue(s) sorted and labelled over 5 cycle(s)
- 8 outdated package(s), 6 with known vulnerabilities
- 11:08: 11:08 AM: the process stopped: the plug was pulled (demo)
- 11:08: 11:08 AM: picked up again from step 4 of 6 (Quality gate); 3 finished step(s) were not repeated
- 11:09: 11:09 AM: picked up again from step 4 of 6 (Quality gate); 3 finished step(s) were not repeated
- 11:11: 11:11 AM: the process stopped: the plug was pulled (demo)
- 11:12: 11:12 AM: picked up again from step 6 of 6 (Apply & log); 5 finished step(s) were not repeated
- SonarQube quality gate: **Passed** ([details](https://sonarcloud.io/summary/new_code?id=dreameterftw_night-shift))
- Needs you: **10** action(s) to approve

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

## Triage

| Issue | Type | Priority | Confidence | Summary |
|---|---|---|---|---|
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

- `11:00` Cycle started on dreameterftw/night-shit-sandbox
- `11:00` Could not create the crew's labels: GitHub POST /repos/dreameterftw/night-shit-sandbox/labels failed (403): Resource not accessible by personal access token
- `11:01` Cycle started on dreameterftw/night-shit-sandbox
- `11:01` Could not create the crew's labels: GitHub POST /repos/dreameterftw/night-shit-sandbox/labels failed (403): Resource not accessible by personal access token
- `11:01` Triaged 0 issue(s), labelled 0, 0 need you
- `11:07` Cycle started on dreameterftw/night-shit-sandbox
- `11:07` Could not create the crew's labels: GitHub POST /repos/dreameterftw/night-shit-sandbox/labels failed (403): Resource not accessible by personal access token
- `11:08` 11:08 AM: the process stopped: the plug was pulled (demo)
- `11:08` Restarting Omega (restart #1)
- `11:08` 11:08 AM: picked up again from step 4 of 6 (Quality gate); 3 finished step(s) were not repeated
- `11:09` 11:09 AM: picked up again from step 4 of 6 (Quality gate); 3 finished step(s) were not repeated
- `11:10` Triaged 0 issue(s), labelled 0, 0 need you
- `11:11` Cycle started on dreameterftw/night-shit-sandbox
- `11:11` Could not create the crew's labels: GitHub POST /repos/dreameterftw/night-shit-sandbox/labels failed (403): Resource not accessible by personal access token
- `11:11` 11:11 AM: the process stopped: the plug was pulled (demo)
- `11:12` Restarting Omega (restart #1)
- `11:12` 11:12 AM: picked up again from step 6 of 6 (Apply & log); 5 finished step(s) were not repeated
- `11:12` Triaged 0 issue(s), labelled 0, 0 need you
- `11:22` Cycle started on dreameterftw/night-shit-sandbox
- `11:23` #1 → bug P2
- `11:23` #3 → bug P2 (needs you)
- `11:23` #2 → bug P0 (needs you)
- `11:23` #5 → question P3
- `11:23` #4 → feature P3
- `11:23` #6 → docs P3
- `11:23` #8 → bug P2
- `11:23` #7 → bug P2 (needs you)
- `11:23` Triaged 8 issue(s), labelled 8, 3 need you
- `11:25` Cycle started on dreameterftw/night-shit-sandbox
- `11:26` 8 dependencies checked: 8 outdated, 6 vulnerable
- `11:26` #10 → feature P3
- `11:26` #9 → chore P3
- `11:26` Dependency PR proposed (3 package(s))
- `11:26` Triaged 2 issue(s), labelled 2, 0 need you
- `11:27` Reply posted on #6
- `11:28` #2 already had those labels
- `11:28` PR opened: https://github.com/dreameterftw/night-shit-sandbox/pull/11

_Written by Night Shift, built with Tirion and run on Omega._
