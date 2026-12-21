# Task 4 for Tirion: make the dashboard feel like a night shift

Edit ONLY `web/index.html`, `web/styles.css`, `web/app.js`. Plain HTML/CSS/vanilla JS modules, no libraries, no CDN, no build.
Keep every existing element id, API call and behaviour working (read all three files first). `/api/state` returns
(see `statePayload()` in `src/supervisor.ts`): `now, shift{status,startedAt,endsAt,intervalMin}, repo, model,
omega{up,restarts,studioUrl}, steps[{id,name}], runs[{id,status,startedAt,endedAt,completed[],resumed}], lastRecovery,
stats{cycles,issuesTriaged,labelled,needsYou,pendingProposals,crashes,resumes,outdated,vulnerable,errors}, proposals[],
triaged[], deps{checkedAt,manifest,findings[]}, journal[], sonar{status,url}, publishedUrl, cost{usd,inputTokens,outputTokens}`.

SECURITY (Sonar checks it): every string from the API goes through `esc()` before `innerHTML`. No `eval`, no inline
event handlers (`onclick=`), no `javascript:` URLs.

## Theme: a night sky that tracks the shift
1. **Sky background** (fixed, behind everything, `aria-hidden`): a `<canvas id="sky">` with ~160 twinkling stars
   (random size/alpha, slow twinkle) and an occasional shooting star (every 12 to 25 s). Respect `prefers-reduced-motion`
   (static stars, no shooting stars). Pause the animation when the tab is hidden.
2. **The moon follows the shift**: an SVG/CSS moon that travels on an arc across the top of the header from left
   (shift start) to right (shift end), using `(now - startedAt) / (endsAt - startedAt)`. When idle it sits low on the left.
3. **Dawn**: as the shift progresses past 75%, blend the page background from deep navy toward a dawn gradient
   (purple → soft orange at the bottom), using a CSS variable `--dawn` from 0 to 1. When the shift has ended, show a sunrise:
   sun replaces moon, warm gradient, and the Morning report tab gets a glowing "☀️ ready" badge.
4. **The crew**: a row of six crew cards, one per workflow step, each with an emoji avatar and role:
   🦉 Scout ("reads new issues"), 🧑‍⚕️ Triager, 🕵️ Reviewer, 🛡️ Quality gate, 📦 Dependency medic, ✍️ Scribe (Apply & log).
   The member whose step is running for the newest `running` run is "awake": avatar glows/bobs, and a speech bubble
   shows what they are doing ("Reading new issues…", "Sorting 8 issues…", etc. Static text per step is fine).
   Others show "zZz" softly floating. When the newest run is `interrupted` or Omega is down, the member at the
   halted step shows ⚡ and "Lost power, waiting for restart…". Clicking a crew card scrolls to "The crew at work" list.
5. Night copy everywhere: e.g. idle hero "The office is empty. Clock out and let the crew take the night shift.",
   button "Clock out 🌙"; the stats header "Tonight so far". Use a moon/star favicon (already present).

## Interactivity
6. **Clock-out presets**: next to the hours input, chips "Until 7 AM", "2 h demo", "8 h"; "Until 7 AM" computes hours
   from now to the next 07:00 local. Also a chip "Demo: 1 min cycles" that sets interval to 1.
7. **Pull the plug** button: confirm-free, but play a short "power cut" effect: screen flickers dark for ~600 ms,
   then a banner "⚡ Power cut at HH:MM, the supervisor is bringing Omega back…" until `omega.up` is true again and
   a `run_resumed` event appears, then the existing recovery banner takes over. Effect respects reduced motion.
8. **Issue drawer**: clicking a row in the Issues table opens a right-side drawer (dialog with `role="dialog"`, focus
   trapped, Esc closes) showing title, link, type/priority/area/confidence, summary, missing info list, reviewer notes,
   quality-gate reasons, labels applied, and the drafted reply.
9. **Filters**: chips above the Issues table: All · Needs you · P0/P1 · Bugs · Duplicates (combine with the text filter).
10. **Needs you queue**: keyboard shortcuts when the Morning tab is open and no textarea is focused: `j/k` move the
    selection between pending proposals (highlight ring), `a` approves, `r` rejects. A small "⌨ j k a r" hint. Add an
    **"Approve all labels & escalations"** button that approves every pending proposal whose kind is `escalate`
    (never replies or PRs in bulk), after a `confirm()`.
11. **Wake me for P0**: a toggle in the header ("🔔 Wake me for P0"). When on (saved in localStorage) and a triaged issue
    with priority P0 appears that was not seen before, show a browser `Notification` (ask permission when toggled on)
    and a red pulsing banner in the page. Never notify for issues already seen when the page loaded.
12. **Live ticker**: a slim bar under the tabs that shows the newest journal message with its icon, sliding in when
    it changes.
13. **Cost chip** in the "Tonight so far" card: `$0.42 · 31k tokens` from `cost` (hide when missing).
14. **Morning report**: when the shift status is `ended`, the hero says "☀️ Good morning" with a sunrise header graphic;
    a "Copy as Markdown" button fetches `/api/report` and copies it to the clipboard (toast "Copied").
15. Toasts for every action, disabled buttons while busy, visible focus rings, all controls reachable by keyboard,
    and the layout works at 380px wide.

When done, open nothing; run `node --check web/app.js` and summarise what you built in 5 lines.
