// Night Shift dashboard. Polls /api/state; all text from GitHub is escaped before it touches the DOM.
const $ = (id) => document.getElementById(id);
const ICON = {
  shift_started: "🌙", shift_ended: "☀️", cycle_started: "▶", cycle_finished: "✔", issue_triaged: "🏷",
  labels_applied: "🏷", proposal_queued: "📝", proposal_done: "✅", deps_checked: "📦", crash_detected: "⚡",
  run_resumed: "↻", omega_restarted: "⟳", error: "⚠",
};
let state = null;
let busy = false;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const randBuf = new Uint32Array(1);
function rnd() {
  crypto.getRandomValues(randBuf);
  return randBuf[0] / 4294967296;
}
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
/** Only rebuild a node when its data really changed, so animations, hover and focus survive the 2.5 s polling. */
const lastKey = new WeakMap();
function changed(node, key) {
  if (lastKey.get(node) === key) return false;
  lastKey.set(node, key);
  return true;
}
/** Build a DOM node without markup parsing: props become attributes (className/text are properties), children are text or nodes. */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "className") node.className = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
function safeUrl(u) {
  return /^https?:\/\//i.test(String(u ?? "")) ? String(u) : "#";
}
function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the setting just does not persist */
  }
  return null;
}
function fmtTokens(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}
function clock(iso) {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "-";
}
function duration(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
}
async function post(path, body = {}) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
async function act(button, fn, okMsg) {
  if (busy) return;
  busy = true;
  if (button) button.disabled = true;
  try {
    await fn();
    if (okMsg) toast(okMsg);
    await refresh();
  } catch (err) {
    toast(`⚠ ${err.message}`);
  } finally {
    busy = false;
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------- tabs
for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => selectTab(tab.dataset.tab));
}
function selectTab(name) {
  for (const t of document.querySelectorAll(".tab")) {
    const on = t.dataset.tab === name;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", String(on));
  }
  for (const p of document.querySelectorAll(".panel")) p.hidden = p.id !== `tab-${name}`;
  history.replaceState(null, "", `#${name}`);
}
if (document.querySelector(`.tab[data-tab="${CSS.escape(location.hash.slice(1))}"]`)) selectTab(location.hash.slice(1));

// ---------------------------------------------------------------- actions
$("btn-start").addEventListener("click", (e) => act(e.currentTarget, () => post("/api/shift/start", { hours: Number($("in-hours").value), intervalMin: Number($("in-interval").value) }), "Shift started. Sleep well 🌙"));
$("btn-stop").addEventListener("click", (e) => {
  if (confirm("End the shift now? The crew stops scheduling new cycles.")) void act(e.currentTarget, () => post("/api/shift/stop"), "Shift ended");
});
$("btn-cycle").addEventListener("click", (e) => act(e.currentTarget, () => post("/api/cycle"), "Cycle started"));
$("btn-plug").addEventListener("click", (e) => {
  if (busy) return;
  powerCutEffect();
  const at = state ? Date.parse(state.now) : Date.now();
  void act(e.currentTarget, async () => {
    await post("/api/pull-plug");
    plug = { at, wall: Date.now(), time: new Date(), sawDown: false };
  }, "⚡ Plug pulled. Watch the crew pick up where it stopped");
});
$("btn-publish").addEventListener("click", (e) => act(e.currentTarget, () => post("/api/publish"), "Report published to GitHub"));
$("btn-copy").addEventListener("click", (e) => act(e.currentTarget, async () => {
  const res = await fetch("/api/report");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!navigator.clipboard) throw new Error("Clipboard is not available here");
  await navigator.clipboard.writeText(text);
}, "Copied"));
$("btn-approve-all").addEventListener("click", (e) => {
  const list = state ? state.proposals.filter((p) => p.status === "pending" && p.kind === "escalate") : [];
  if (!list.length) {
    toast("No pending escalations to approve");
    return;
  }
  if (!confirm(`Approve ${list.length} label & escalation proposal(s)? Replies, duplicate closes and PRs are never approved in bulk.`)) return;
  void act(e.currentTarget, async () => {
    for (const p of list) await post(`/api/proposals/${encodeURIComponent(p.id)}/approve`, {});
  }, `Approved ${list.length} escalation(s) ✔`);
});
$("issue-filter").addEventListener("input", () => renderIssues());

// clock-out presets
function hoursUntilSeven() {
  const now = new Date();
  const target = new Date(now);
  target.setHours(7, 0, 0, 0);
  if (target <= now) target.setDate(target.getDate() + 1);
  return clamp(Math.round((target - now) / 360000) / 10, 0.1, 24);
}
$("presets").addEventListener("click", (e) => {
  const chip = e.target.closest("button.chip");
  if (!chip) return;
  if (chip.dataset.until7) {
    const h = hoursUntilSeven();
    $("in-hours").value = String(h);
    toast(`Until 7 AM is ${h} h from now`);
  } else if (chip.dataset.hours) {
    $("in-hours").value = chip.dataset.hours;
    toast(`Shift set to ${chip.dataset.hours} h`);
  } else if (chip.dataset.interval) {
    $("in-interval").value = chip.dataset.interval;
    toast(`A cycle every ${chip.dataset.interval} min`);
  }
});

// ---------------------------------------------------------------- pull the plug
let plug = null;
function powerCutEffect() {
  if (reducedMotion.matches) return;
  const o = $("power-overlay");
  o.classList.add("cut");
  setTimeout(() => o.classList.remove("cut"), 600);
}
function renderPlug(s) {
  const banner = $("power-banner");
  if (plug) {
    if (!s.omega.up) plug.sawDown = true;
    const resumed = s.journal.some((e) => e.kind === "run_resumed" && Date.parse(e.at) >= plug.at);
    if ((s.omega.up && resumed) || Date.now() - plug.wall > 180_000) plug = null;
  }
  banner.hidden = !plug;
  if (plug) banner.textContent = `⚡ Power cut at ${clock(plug.time.toISOString())}, the supervisor is bringing Omega back…`;
}

// ---------------------------------------------------------------- wake me for P0
const seenIssues = new Set();
let seenReady = false;
let p0Alerts = [];
$("wake-toggle").checked = store("nightshift.wakeP0") === "1";
$("wake-toggle").addEventListener("change", (e) => {
  const on = e.currentTarget.checked;
  store("nightshift.wakeP0", on ? "1" : "0");
  if (!on) {
    toast("P0 alerts off");
    return;
  }
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().then((p) => toast(p === "granted" ? "🔔 The crew will wake you for P0 issues" : "Notifications blocked. You will still see the red banner")).catch(() => toast("🔔 P0 banner on"));
  } else {
    toast("🔔 The crew will wake you for P0 issues");
  }
});
function checkP0(s) {
  const fresh = [];
  for (const t of s.triaged) {
    if (seenIssues.has(t.number)) continue;
    seenIssues.add(t.number);
    if (seenReady && t.decision.priority === "P0") fresh.push(t);
  }
  seenReady = true;
  if (fresh.length && $("wake-toggle").checked) {
    for (const t of fresh) {
      p0Alerts.push({ number: t.number, title: t.title });
      if ("Notification" in window && Notification.permission === "granted") {
        try {
          new Notification(`🚨 P0 issue #${t.number}`, { body: t.title });
        } catch {
          /* some browsers refuse constructor notifications: the banner still shows */
        }
      }
    }
  }
  const banner = $("p0-banner");
  banner.hidden = !p0Alerts.length;
  if (!changed(banner, JSON.stringify(p0Alerts))) return;
  banner.replaceChildren(...p0Alerts.map((a) => el("div", { className: "alert-row" },
    el("span", null, "New P0: ", el("b", null, `#${a.number}`), ` ${a.title}`),
    el("span", { className: "row" },
      el("button", { type: "button", className: "btn small", "data-open": a.number }, "Open"),
      el("button", { type: "button", className: "btn small ghost", "data-dismiss": a.number }, "Dismiss")))));
}
$("p0-banner").addEventListener("click", (e) => {
  const open = e.target.closest("[data-open]");
  const dismiss = e.target.closest("[data-dismiss]");
  if (open) {
    selectTab("issues");
    openDrawer(Number(open.dataset.open), open);
  }
  if (open || dismiss) {
    const n = Number((open || dismiss).dataset.open ?? (open || dismiss).dataset.dismiss);
    p0Alerts = p0Alerts.filter((a) => a.number !== n);
    if (state) checkP0(state);
  }
});

// ---------------------------------------------------------------- render
function renderHeader(s) {
  $("repo").textContent = s.repo || "no repo configured";
  const running = s.shift.status === "running";
  const shift = $("pill-shift");
  shift.textContent = running ? "On shift" : s.shift.status === "ended" ? "Shift ended" : "Off shift";
  shift.className = `stat-item ${running ? "live" : ""}`;
  const om = $("pill-omega");
  om.textContent = s.omega.up ? `Omega up${s.omega.restarts ? ` · ${s.omega.restarts} restart(s)` : ""}` : "Omega restarting…";
  om.className = `stat-item ${s.omega.up ? "ok" : "warn"}`;
  const sonar = $("pill-sonar");
  sonar.textContent = `Sonar ${s.sonar?.status ?? "-"}`;
  sonar.className = `stat-item ${s.sonar?.status === "Passed" ? "ok" : s.sonar?.status === "Failed" ? "bad" : ""}`;
  $("studio-link").href = s.omega.studioUrl;
  const pending = s.proposals.filter((p) => p.status === "pending").length;
  $("badge-needs").hidden = pending === 0;
  $("badge-needs").textContent = pending;
  const triaged = s.triaged.length;
  $("count-issues").hidden = triaged === 0;
  $("count-issues").textContent = triaged;
  const outdated = s.stats.outdated || 0;
  $("count-deps").hidden = outdated === 0;
  $("count-deps").textContent = outdated;
}

// ---------------------------------------------------------------- theme: moon, dawn, sunrise
function shiftProgress(s) {
  if (s.shift.status === "running") {
    const start = Date.parse(s.shift.startedAt);
    const end = Date.parse(s.shift.endsAt);
    return clamp((Date.parse(s.now) - start) / (end - start), 0, 1);
  }
  return s.shift.status === "ended" ? 1 : 0;
}
function renderTheme(s) {
  const ended = s.shift.status === "ended";
  const p = shiftProgress(s);
  const dawn = ended ? 1 : s.shift.status === "running" ? clamp((p - 0.75) / 0.25, 0, 1) : 0;
  document.documentElement.style.setProperty("--dawn", dawn.toFixed(3));
  document.body.classList.toggle("ended", ended);
  // the moon glyph rides the progress line: at the start when idle, at the end once the shift is over
  const orb = $("orb");
  orb.classList.toggle("sun", ended);
  orb.style.left = `${(p * 100).toFixed(2)}%`;
  $("badge-sun").hidden = !ended;
  $("sunrise").hidden = !ended;
}

// ---------------------------------------------------------------- the crew
const CREW = {
  scout: { avatar: "🦉", role: "Scout", does: "reads new issues", doing: "Reading new issues…" },
  triage: { avatar: "🧑‍⚕️", role: "Triager", does: "sorts and labels", doing: "Sorting the new issues…" },
  review: { avatar: "🕵️", role: "Reviewer", does: "double-checks the sorting", doing: "Double-checking the labels…" },
  verify: { avatar: "🛡️", role: "Quality gate", does: "decides what needs you", doing: "Checking confidence and risk…" },
  deps: { avatar: "📦", role: "Dependency medic", does: "checks packages", doing: "Checking packages for updates and CVEs…" },
  apply: { avatar: "✍️", role: "Scribe", does: "Apply & log", doing: "Applying labels and writing the journal…" },
};
function renderCrew(s) {
  const newest = [...s.runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const firstOpen = newest ? s.steps.findIndex((st) => !newest.completed.includes(st.id)) : -1;
  let awake = -1;
  let halted = -1;
  if (newest && firstOpen >= 0) {
    if (newest.status === "running" && s.omega.up) awake = firstOpen;
    if (newest.status === "interrupted" || (newest.status === "running" && !s.omega.up)) halted = firstOpen;
  }
  const rows = s.steps.map((st, i) => {
    const c = CREW[st.id] || { role: st.name, does: "", doing: "Working…" };
    let cls = "asleep";
    let status = "Asleep";
    if (i === awake) {
      cls = "awake";
      status = "Working…";
    } else if (i === halted) {
      cls = "halted";
      status = "⚡ Lost power";
    } else if (newest && newest.completed.includes(st.id)) {
      cls = "done";
      status = "Done";
    }
    return { id: st.id, role: c.role, does: c.does, cls, status, title: i === awake ? c.doing : i === halted ? "Lost power, waiting for restart…" : "" };
  });
  const crew = $("crew");
  if (!changed(crew, JSON.stringify(rows))) return;
  crew.replaceChildren(...rows.map((r, i) => el("li", null,
    el("button", { type: "button", className: `crew-row ${r.cls}`, "data-crew": r.id, title: r.title || null, "aria-label": `${r.role}: ${r.does}. ${r.status}. Show the runs` },
      el("span", { className: "crew-num", "aria-hidden": "true" }, String(i + 1).padStart(2, "0")),
      el("span", { className: "crew-name" }, r.role, r.does ? el("span", null, ` — ${r.does}`) : null),
      el("span", { className: "crew-leader", "aria-hidden": "true" }),
      el("span", { className: "crew-status" }, r.status)))));
}
$("crew").addEventListener("click", (e) => {
  if (!e.target.closest(".crew-row")) return;
  selectTab("tonight");
  $("crew-at-work").scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "start" });
});

// ---------------------------------------------------------------- live ticker
let tickerKey = "";
function renderTicker(s) {
  const key = s.journal.slice(0, 8).map((x) => `${x.at}|${x.message}`).join("\n");
  if (key === tickerKey) return;
  tickerKey = key;
  // a slow marquee of the newest journal messages, newest first, joined by an em dash
  const text = s.journal.length ? s.journal.slice(0, 8).map((x) => x.message).join(" — ") : "A quiet night so far…";
  $("ticker-text").textContent = text;
  $("ticker-text-dup").textContent = text;
  $("ticker-inner").style.setProperty("--mq-dur", `${clamp(Math.round(text.length * 0.35), 40, 240)}s`);
}

let skew = 0; // server clock minus browser clock, so the footer countdown follows the server's shift window
let shiftEndsAt = null;
function renderShift(s) {
  const running = s.shift.status === "running";
  const ended = s.shift.status === "ended";
  skew = Date.parse(s.now) - Date.now();
  shiftEndsAt = running ? Date.parse(s.shift.endsAt) : null;
  $("shift-idle").hidden = running;
  $("shift-running").hidden = !running;
  $("shift-bar").style.width = running ? `${(shiftProgress(s) * 100).toFixed(1)}%` : ended ? "100%" : "0%";
  $("shift-start").textContent = s.shift.startedAt ? clock(s.shift.startedAt) : "--:--";
  $("shift-end").textContent = s.shift.endsAt ? clock(s.shift.endsAt) : "--:--";
  if (!running) {
    $("shift-hero").textContent = ended ? "The shift is over. Morning is here." : "The office is empty. Clock out and let the crew take the night.";
    $("shift-window").textContent = ended ? `Last shift ended ${clock(s.shift.endsAt)}` : "";
    $("shift-elapsed").textContent = "";
    $("shift-left").textContent = "";
    return;
  }
  const start = Date.parse(s.shift.startedAt);
  const end = Date.parse(s.shift.endsAt);
  const now = Date.parse(s.now);
  $("shift-hero").textContent = `The crew is on shift. ${duration(end - now)} until morning.`;
  $("shift-window").textContent = `${clock(s.shift.startedAt)} → ${clock(s.shift.endsAt)} · a cycle every ${s.shift.intervalMin} min`;
  $("shift-elapsed").textContent = `${duration(now - start)} on shift ·`;
  $("shift-left").textContent = `${duration(end - now)} to go`;
}

function renderStats(s) {
  const st = s.stats;
  const tiles = [
    [st.cycles, "cycles finished"],
    [st.issuesTriaged, "issues triaged"],
    [st.labelled, "issues labelled"],
    [st.pendingProposals, "need you", st.pendingProposals ? "attn" : ""],
    [st.outdated, "outdated packages"],
    [st.vulnerable, "vulnerable packages", st.vulnerable ? "bad" : ""],
    [st.crashes, "crashes survived"],
    [st.resumes, "runs resumed"],
  ];
  const chip = $("cost-chip");
  const cost = s.cost;
  chip.hidden = !cost || typeof cost.usd !== "number";
  if (!chip.hidden) chip.textContent = `$${cost.usd.toFixed(2)} spent · ${fmtTokens((cost.inputTokens || 0) + (cost.outputTokens || 0))} tokens`;
  $("model").textContent = s.model ? `${chip.hidden ? "" : " · "}${s.model}` : "";
  const stats = $("stats");
  if (!changed(stats, JSON.stringify(tiles))) return;
  stats.replaceChildren(...tiles.map(([n, label, cls]) => el("div", { className: cls ? `stat ${cls}` : "stat" }, el("b", null, n), el("span", null, label))));
}

function renderRuns(s) {
  const banner = $("recovery-banner");
  if (s.lastRecovery && Date.now() - Date.parse(s.lastRecovery.at) < 10 * 60_000) {
    banner.hidden = false;
    banner.replaceChildren(
      "↻ ", el("b", null, "Recovered."), " Run ", el("code", null, s.lastRecovery.runId.slice(-8)),
      ` picked up again at ${clock(s.lastRecovery.at)} from `, el("b", null, `step ${s.lastRecovery.fromStep} of 6`),
      ". Finished steps were not repeated.",
    );
  } else {
    banner.hidden = true;
  }
  if (!s.omega.up) {
    $("runs").replaceChildren(el("div", { className: "empty" }, "⚡ Omega is down. The supervisor is bringing it back, and any interrupted run will continue from its last checkpoint…"));
    return;
  }
  if (!s.runs.length) {
    $("runs").replaceChildren(el("div", { className: "empty" }, "No cycles yet. Clock out to start the shift, or run a cycle now."));
    return;
  }
  const runs = $("runs");
  if (!changed(runs, JSON.stringify([s.runs, s.steps.map((st) => st.id)]))) return;
  runs.replaceChildren(...s.runs.map((r) => {
    const segs = s.steps.map((st, i) => {
      const done = r.completed.includes(st.id);
      const isNext = !done && (r.completed.length === i);
      let cls = done ? "done" : "";
      if (isNext && r.status === "running") cls = "active";
      if (isNext && r.status === "interrupted") cls = "halted";
      if (isNext && r.status === "failed") cls = "failed";
      return el("i", { className: `seg ${cls}`, title: `Step ${i + 1}: ${st.name}${done ? " (done)" : ""}` });
    });
    const resumed = r.resumed ? el("sup", { className: "tag resumed" }, "resumed after crash") : null;
    return el("div", { className: "run" },
      el("span", { className: "run-id" }, r.id.slice(-12), resumed),
      el("span", { className: "run-time" }, `${clock(r.startedAt)}${r.endedAt ? ` → ${clock(r.endedAt)}` : ""}`),
      el("div", { className: "segs", role: "img", "aria-label": `${r.completed.length} of ${s.steps.length} steps done` }, ...segs),
      el("span", { className: `run-status ${r.status}` }, r.status));
  }));
}

function renderMorning(s) {
  const st = s.stats;
  const items = [
    `${st.issuesTriaged} new issue(s) sorted and labelled`,
    `${st.outdated} outdated package(s), ${st.vulnerable} with known vulnerabilities`,
  ];
  const incidents = s.journal.filter((e) => e.kind === "crash_detected" || e.kind === "run_resumed").slice(0, 6).reverse();
  for (const e of incidents) items.push(e.message);
  if (s.sonar) items.push(`SonarQube quality gate: ${s.sonar.status}`);
  const pending = s.proposals.filter((p) => p.status === "pending");
  items.push(`Needs you: ${pending.length} action(s) to approve`);
  $("report-list").replaceChildren(...items.map((t) => el("li", null, t)));
  $("hero-title").textContent = "Good morning.";
  $("report-time").textContent = `Morning report · ${new Date(s.now).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" })}`;
  const pub = $("btn-published");
  pub.hidden = !s.publishedUrl;
  if (s.publishedUrl) pub.href = s.publishedUrl;
  $("needs-count").textContent = pending.length ? `${pending.length} waiting` : "All clear";
  renderProposals(s);
}

function renderProposals(s) {
  const box = $("proposals");
  const editing = box.querySelector("textarea:focus");
  if (editing) return; // never clobber a reply the user is editing
  const pending = s.proposals.filter((p) => p.status === "pending");
  if (!pending.some((p) => p.id === selectedId)) selectedId = pending[0]?.id ?? null;
  if (!changed(box, JSON.stringify([s.proposals, selectedId]))) return;
  if (!s.proposals.length) {
    box.replaceChildren(el("div", { className: "empty" }, "Nothing needs you. The crew handled everything it safely could."));
    return;
  }
  box.replaceChildren(...s.proposals.map((p, n) => {
    const id = encodeURIComponent(p.id);
    const isPending = p.status === "pending";
    const editor = p.kind === "comment" && isPending
      ? el("textarea", { "data-body": id, "aria-label": "Reply text" }, String(p.payload?.body ?? ""))
      : el("p", { className: "why" }, String(p.detail ?? ""));
    const buttons = isPending
      ? el("div", { className: "row" },
        el("button", { type: "button", className: "btn ok small", "data-approve": id }, `Approve${p.kind === "comment" ? " & post" : ""} ↗`),
        el("button", { type: "button", className: "btn ghost small", "data-reject": id }, "Reject"))
      : el("p", { className: "muted" }, `${p.status}${p.result ? `: ${p.result}` : ""}`);
    const sel = isPending && p.id === selectedId ? " selected" : "";
    return el("div", { className: `proposal ${isPending ? "" : "done"}${sel}`, "data-pid": p.id },
      el("span", { className: "pnum", "aria-hidden": "true" }, String(n + 1).padStart(2, "0")),
      el("div", null,
        el("h3", null, p.title),
        el("p", { className: "kind" }, `${kindLabel(p.kind)} · from cycle ${clock(p.createdAt)}`),
        editor,
        buttons));
  }));
}
let selectedId = null;
function applySelection() {
  for (const el of $("proposals").querySelectorAll(".proposal[data-pid]")) {
    el.classList.toggle("selected", !el.classList.contains("done") && el.dataset.pid === selectedId);
  }
  const cur = $("proposals").querySelector(".proposal.selected");
  if (cur) cur.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
}
$("proposals").addEventListener("click", (e) => {
  const box = $("proposals");
  const approve = e.target.closest("[data-approve]");
  const reject = e.target.closest("[data-reject]");
  if (approve) {
    const ta = box.querySelector(`textarea[data-body="${CSS.escape(approve.dataset.approve)}"]`);
    void act(approve, () => post(`/api/proposals/${approve.dataset.approve}/approve`, ta ? { body: ta.value } : {}), "Done ✔");
    return;
  }
  if (reject) {
    void act(reject, () => post(`/api/proposals/${reject.dataset.reject}/reject`), "Rejected");
    return;
  }
  const card = e.target.closest(".proposal[data-pid]");
  if (card && !card.classList.contains("done")) {
    selectedId = card.dataset.pid;
    applySelection();
  }
});

// keyboard queue: j/k move, a approves, r rejects (Morning tab only, never while typing)
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !state || $("tab-morning").hidden || !$("drawer").hidden) return;
  const el = document.activeElement;
  if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT" || el.isContentEditable)) return;
  const key = e.key.toLowerCase();
  if (!["j", "k", "a", "r"].includes(key)) return;
  const pending = state.proposals.filter((p) => p.status === "pending");
  if (!pending.length) return;
  let idx = pending.findIndex((p) => p.id === selectedId);
  if (key === "j" || key === "k") {
    idx = idx < 0 ? 0 : clamp(idx + (key === "j" ? 1 : -1), 0, pending.length - 1);
    selectedId = pending[idx].id;
    applySelection();
  } else if (idx >= 0) {
    const id = CSS.escape(encodeURIComponent(selectedId));
    const btn = $("proposals").querySelector(key === "a" ? `[data-approve="${id}"]` : `[data-reject="${id}"]`);
    if (btn) btn.click();
  }
  e.preventDefault();
});
function kindLabel(k) {
  return { comment: "Public reply", close_duplicate: "Close duplicate", dependency_pr: "Dependency PR", escalate: "P0 escalation" }[k] || k;
}

let issueFilter = "all";
const FILTERS = {
  all: () => true,
  needs: (t) => t.needsHuman,
  p01: (t) => t.decision.priority === "P0" || t.decision.priority === "P1",
  bug: (t) => t.decision.type === "bug",
  dup: (t) => t.decision.duplicateOf !== null && t.decision.duplicateOf !== undefined,
};
$("issue-chips").addEventListener("click", (e) => {
  const chip = e.target.closest("button.chip");
  if (!chip) return;
  issueFilter = chip.dataset.filter;
  for (const c of $("issue-chips").querySelectorAll("button.chip")) {
    const on = c === chip;
    c.classList.toggle("active", on);
    c.setAttribute("aria-pressed", String(on));
  }
  renderIssues();
});

function renderIssues() {
  if (!state) return;
  const q = $("issue-filter").value.trim().toLowerCase();
  const keep = FILTERS[issueFilter] || FILTERS.all;
  const rows = state.triaged.filter((t) => keep(t) && (!q || `${t.number} ${t.title} ${t.decision.type} ${t.decision.priority} ${t.decision.area} ${t.decision.summary}`.toLowerCase().includes(q)));
  const box = $("issues");
  if (!changed(box, JSON.stringify([rows, state.triaged.length]))) return;
  if (!rows.length) {
    box.replaceChildren(el("div", { className: "empty" }, state.triaged.length ? "No issue matches that filter." : "No issues triaged yet."));
    return;
  }
  box.replaceChildren(el("table", null,
    el("thead", null, el("tr", null, ...["Issue", "Type", "Priority", "Confidence", "Summary", "Labels"].map((h) => el("th", null, h)))),
    el("tbody", null, ...rows.map((t) => {
      const d = t.decision;
      const pct = Math.round(d.confidence * 100);
      const bar = el("span", { className: "conf" }, el("span"));
      bar.firstChild.style.width = `${pct}%`;
      return el("tr", { className: "clickable", tabindex: "0", "data-n": t.number, title: "Open details" },
        el("td", null, el("a", { className: "num", href: safeUrl(t.url), target: "_blank", rel: "noopener" }, `#${t.number}`), el("div", { className: "muted" }, t.title)),
        el("td", null, d.type, el("div", { className: "muted" }, d.area)),
        el("td", null, el("span", { className: `prio ${d.priority}` }, d.priority), t.needsHuman ? el("div", { className: "flag", title: (t.reasons || []).join("; ") }, "needs you") : null),
        el("td", { className: "num" }, bar, `${pct}%`, d.source === "rules" ? el("div", { className: "muted" }, "offline rules") : null),
        el("td", null, d.summary, d.duplicateOf ? el("div", { className: "muted" }, `duplicate of #${d.duplicateOf}?`) : null, d.reviewNotes && d.reviewNotes !== "ok" ? el("div", { className: "muted" }, `Reviewer: ${d.reviewNotes}`) : null),
        el("td", { className: "muted" }, (t.labelsApplied || []).join(", ")));
    }))));
}

// ---------------------------------------------------------------- issue drawer
let drawerOpener = null;
function chip(text, cls = "") {
  return el("span", { className: `chip static ${cls}` }, text);
}
function listSection(title, items) {
  return [el("h3", null, title), items.length ? el("ul", null, ...items.map((i) => el("li", null, i))) : el("p", { className: "muted" }, "None")];
}
function openDrawer(number, opener) {
  const t = state?.triaged.find((x) => x.number === number);
  if (!t) return;
  const d = t.decision;
  drawerOpener = opener || document.activeElement;
  $("drawer-title").textContent = `#${t.number} ${t.title}`;
  $("drawer-body").replaceChildren(
    el("p", null, el("a", { href: safeUrl(t.url), target: "_blank", rel: "noopener" }, "Open on GitHub ↗")),
    el("div", { className: "chips" }, chip(d.type), chip(d.priority, `prio ${d.priority}`), chip(`area: ${d.area}`), chip(`${Math.round(d.confidence * 100)}% confident`), d.source === "rules" ? chip("offline rules") : null),
    el("h3", null, "Summary"), el("p", null, d.summary),
    ...(d.duplicateOf ? [el("p", { className: "flag" }, `May duplicate #${d.duplicateOf}`)] : []),
    ...listSection("Missing info", d.missingInfo || []),
    el("h3", null, "Reviewer notes"), el("p", null, d.reviewNotes ? d.reviewNotes : el("span", { className: "muted" }, "None")),
    ...listSection("Quality-gate reasons", t.reasons || []),
    ...listSection("Labels applied", t.labelsApplied || []),
    el("h3", null, "Drafted reply"), d.suggestedReply ? el("pre", { className: "reply" }, d.suggestedReply) : el("p", { className: "muted" }, "No reply drafted"),
  );
  $("drawer-backdrop").hidden = false;
  $("drawer").hidden = false;
  document.body.classList.add("drawer-open");
  $("drawer-close").focus();
}
function closeDrawer() {
  if ($("drawer").hidden) return;
  $("drawer").hidden = true;
  $("drawer-backdrop").hidden = true;
  document.body.classList.remove("drawer-open");
  if (drawerOpener && document.contains(drawerOpener)) drawerOpener.focus();
  drawerOpener = null;
}
$("issues").addEventListener("click", (e) => {
  if (e.target.closest("a")) return;
  const row = e.target.closest("tr[data-n]");
  if (row) openDrawer(Number(row.dataset.n), row);
});
$("issues").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const row = e.target.closest("tr[data-n]");
  if (!row || e.target !== row) return;
  e.preventDefault();
  openDrawer(Number(row.dataset.n), row);
});
$("drawer-close").addEventListener("click", closeDrawer);
$("drawer-backdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => {
  if ($("drawer").hidden) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closeDrawer();
    return;
  }
  if (e.key !== "Tab") return;
  const focusable = [...$("drawer").querySelectorAll("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])")];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (!$("drawer").contains(active)) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
});

function renderDeps(s) {
  const d = s.deps;
  $("deps-meta").textContent = d.checkedAt ? `${d.manifest ?? "no manifest"} · checked ${clock(d.checkedAt)}` : "Not checked yet";
  const rows = [...d.findings].sort((a, b) => b.vulnerabilities.length - a.vulnerabilities.length || order(a.updateType) - order(b.updateType));
  if (!rows.length) {
    $("deps").replaceChildren(el("div", { className: "empty" }, "The dependency medic runs on the first cycle of the shift and every few hours after."));
    return;
  }
  const vulnCell = (f) => (f.vulnerabilities.length
    ? f.vulnerabilities.map((v) => el("div", null, el("b", { className: "prio P0" }, v.severity), ` ${v.id} `, el("span", { className: "muted" }, v.summary)))
    : [el("span", { className: "muted" }, "none known")]);
  if (!changed($("deps"), JSON.stringify(rows))) return;
  $("deps").replaceChildren(el("table", null,
    el("thead", null, el("tr", null, ...["Package", "Current", "Latest", "Update", "Vulnerabilities"].map((h) => el("th", null, h)))),
    el("tbody", null, ...rows.map((f) => el("tr", null,
      el("td", null, `${f.name} `, el("span", { className: "muted" }, f.ecosystem)),
      el("td", { className: "num" }, f.current),
      el("td", { className: "num" }, f.latest ?? "?"),
      el("td", null, f.updateType),
      el("td", null, ...vulnCell(f)))))));
}
function order(t) {
  return { major: 0, minor: 1, patch: 2, unknown: 3, none: 4 }[t] ?? 5;
}

function renderJournal(s) {
  const items = s.journal.slice(0, 200).map((e) => {
    const cls = { crash_detected: "crash", run_resumed: "resumed", omega_restarted: "crash", error: "error" }[e.kind] || "";
    return el("li", { className: cls }, el("time", null, clock(e.at)), el("span", null, ICON[e.kind] || "•"), el("span", null, e.message));
  });
  if (!items.length) items.push(el("li", null, el("span"), el("span"), el("span", { className: "muted" }, "Nothing yet.")));
  $("journal").replaceChildren(...items);
}

async function refresh() {
  try {
    const res = await fetch("/api/state");
    state = await res.json();
    renderHeader(state);
    renderTheme(state);
    renderShift(state);
    renderStats(state);
    renderCrew(state);
    renderRuns(state);
    renderMorning(state);
    renderIssues();
    renderDeps(state);
    renderJournal(state);
    renderTicker(state);
    renderPlug(state);
    checkP0(state);
  } catch {
    $("pill-omega").textContent = "Dashboard reconnecting…";
    $("pill-omega").className = "stat-item warn";
  }
}

// ---------------------------------------------------------------- the night sky
const sky = $("sky");
const skyCtx = sky.getContext("2d");
// very quiet: few stars, faint, no shooting stars (alpha never exceeds 0.35)
const stars = Array.from({ length: 70 }, () => ({
  x: rnd(), y: rnd(), r: 0.4 + rnd() * 0.8, a: 0.15 + rnd() * 0.2, speed: 0.3 + rnd() * 0.9, phase: rnd() * Math.PI * 2,
}));
let skyW = 0;
let skyH = 0;
let skyRaf = 0;
function sizeSky() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  skyW = window.innerWidth;
  skyH = window.innerHeight;
  sky.width = Math.round(skyW * dpr);
  sky.height = Math.round(skyH * dpr);
  skyCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawSky(performance.now());
}
function drawSky(t) {
  const still = reducedMotion.matches;
  skyCtx.clearRect(0, 0, skyW, skyH);
  for (const st of stars) {
    const alpha = still ? st.a : st.a * (0.55 + 0.45 * Math.sin((t / 1000) * st.speed + st.phase));
    skyCtx.globalAlpha = clamp(alpha, 0, 0.35);
    skyCtx.fillStyle = "#ecebe6";
    skyCtx.beginPath();
    skyCtx.arc(st.x * skyW, st.y * skyH, st.r, 0, Math.PI * 2);
    skyCtx.fill();
  }
  skyCtx.globalAlpha = 1;
}
function skyFrame(t) {
  skyRaf = 0;
  if (document.hidden || reducedMotion.matches) return;
  drawSky(t);
  skyRaf = requestAnimationFrame(skyFrame);
}
function kickSky() {
  if (reducedMotion.matches) {
    drawSky(performance.now());
  } else if (!skyRaf && !document.hidden) {
    skyRaf = requestAnimationFrame(skyFrame);
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    cancelAnimationFrame(skyRaf);
    skyRaf = 0;
  } else {
    kickSky();
  }
});
reducedMotion.addEventListener("change", kickSky);
window.addEventListener("resize", sizeSky);
sizeSky();
kickSky();

// ---------------------------------------------------------------- footer clocks
const clockFmt = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
function tickClocks() {
  const now = new Date();
  $("clock-local").textContent = now.toLocaleTimeString([], clockFmt);
  $("clock-utc").textContent = now.toLocaleTimeString([], { ...clockFmt, timeZone: "UTC" });
  if (shiftEndsAt === null) {
    $("shift-ends").textContent = "Off shift";
    return;
  }
  const secs = Math.floor(Math.max(0, shiftEndsAt - (Date.now() + skew)) / 1000);
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
  const ss = String(secs % 60).padStart(2, "0");
  $("shift-ends").textContent = `Shift ends in ${Math.floor(secs / 3600)}:${mm}:${ss}`;
}
tickClocks();
setInterval(tickClocks, 1000);

void refresh();
setInterval(() => { if (!busy) void refresh(); }, 2500);
