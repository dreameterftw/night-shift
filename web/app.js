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
/** Only touch the DOM when the markup really changed, so animations and focus survive the 2.5 s polling. */
const lastHtml = new WeakMap();
function setHtml(el, html) {
  if (lastHtml.get(el) === html) return;
  lastHtml.set(el, html);
  el.innerHTML = html;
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

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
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
if (location.hash) selectTab(location.hash.slice(1));

// ---------------------------------------------------------------- actions
$("btn-start").addEventListener("click", (e) => act(e.currentTarget, () => post("/api/shift/start", { hours: Number($("in-hours").value), intervalMin: Number($("in-interval").value) }), "Shift started. Sleep well 🌙"));
$("btn-stop").addEventListener("click", (e) => {
  if (confirm("End the shift now? The crew stops scheduling new cycles.")) act(e.currentTarget, () => post("/api/shift/stop"), "Shift ended");
});
$("btn-cycle").addEventListener("click", (e) => act(e.currentTarget, () => post("/api/cycle"), "Cycle started"));
$("btn-plug").addEventListener("click", (e) => {
  if (busy) return;
  powerCutEffect();
  const at = state ? Date.parse(state.now) : Date.now();
  act(e.currentTarget, async () => {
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
  act(e.currentTarget, async () => {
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
  setHtml(banner, p0Alerts.map((a) => `<div class="alert-row"><span>🚨 New P0: <b>#${esc(a.number)}</b> ${esc(a.title)}</span><span class="row gap"><button type="button" class="btn small" data-open="${esc(a.number)}">Open</button><button type="button" class="btn small ghost" data-dismiss="${esc(a.number)}">Dismiss</button></span></div>`).join(""));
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
  const shift = $("pill-shift");
  shift.textContent = `Shift: ${s.shift.status}`;
  shift.className = `pill ${s.shift.status === "running" ? "ok live" : ""}`;
  const om = $("pill-omega");
  om.textContent = s.omega.up ? `Omega: up${s.omega.restarts ? ` · ${s.omega.restarts} restart(s)` : ""}` : "Omega: restarting…";
  om.className = `pill ${s.omega.up ? "ok" : "warn"}`;
  const sonar = $("pill-sonar");
  sonar.textContent = `SonarQube: ${s.sonar?.status ?? "-"}`;
  sonar.className = `pill ${s.sonar?.status === "Passed" ? "ok" : s.sonar?.status === "Failed" ? "bad" : ""}`;
  $("studio-link").href = s.omega.studioUrl;
  $("model").textContent = `model: ${s.model}`;
  const pending = s.proposals.filter((p) => p.status === "pending").length;
  $("badge-needs").hidden = pending === 0;
  $("badge-needs").textContent = pending;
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
  const orb = $("orb");
  orb.classList.toggle("sun", ended);
  // idle: low on the left; running: an arc from left to right; ended: the sun rises on the right
  const x = s.shift.status === "running" ? 4 + 92 * p : ended ? 92 : 4;
  const y = s.shift.status === "running" ? 82 - 62 * Math.sin(Math.PI * p) : ended ? 70 : 82;
  orb.style.left = `${x.toFixed(2)}%`;
  orb.style.top = `${y.toFixed(2)}%`;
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
  const html = s.steps.map((st, i) => {
    const c = CREW[st.id] || { avatar: "👤", role: st.name, does: "", doing: "Working…" };
    let cls = "asleep";
    let avatar = c.avatar;
    let bubble = `<span class="zzz" aria-hidden="true">zZz</span><span class="sr-only">asleep</span>`;
    if (i === awake) {
      cls = "awake";
      bubble = `<span class="bubble">${esc(c.doing)}</span>`;
    } else if (i === halted) {
      cls = "halted";
      avatar = `${c.avatar}<em class="bolt">⚡</em>`;
      bubble = `<span class="bubble warn">⚡ Lost power, waiting for restart…</span>`;
    }
    return `<button type="button" class="crew-card ${cls}" data-crew="${esc(st.id)}" aria-label="${esc(c.role)}: ${esc(c.does)}. Show the runs"><span class="avatar" aria-hidden="true">${i === halted ? avatar : esc(avatar)}</span><b>${esc(c.role)}</b><span class="muted">${esc(c.does)}</span><span class="talk">${bubble}</span></button>`;
  }).join("");
  setHtml($("crew"), html);
}
$("crew").addEventListener("click", (e) => {
  if (!e.target.closest(".crew-card")) return;
  selectTab("tonight");
  $("crew-at-work").scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "start" });
});

// ---------------------------------------------------------------- live ticker
let tickerKey = "";
function renderTicker(s) {
  const e = s.journal[0];
  const key = e ? `${e.at}|${e.message}` : "";
  if (key === tickerKey) return;
  tickerKey = key;
  $("ticker-icon").textContent = e ? ICON[e.kind] || "•" : "🌙";
  $("ticker-text").textContent = e ? `${clock(e.at)} · ${e.message}` : "A quiet night so far…";
  const inner = $("ticker-inner");
  inner.classList.remove("slide");
  void inner.offsetWidth; // restart the slide-in animation
  inner.classList.add("slide");
}

function renderShift(s) {
  const running = s.shift.status === "running";
  $("shift-idle").hidden = running;
  $("shift-running").hidden = !running;
  if (!running) {
    $("shift-window").textContent = s.shift.status === "ended" ? `Last shift ended ${clock(s.shift.endsAt)}` : "";
    return;
  }
  const start = Date.parse(s.shift.startedAt);
  const end = Date.parse(s.shift.endsAt);
  const now = Date.parse(s.now);
  $("shift-window").textContent = `${clock(s.shift.startedAt)} → ${clock(s.shift.endsAt)} · a cycle every ${s.shift.intervalMin} min`;
  $("shift-bar").style.width = `${Math.min(100, ((now - start) / (end - start)) * 100).toFixed(1)}%`;
  $("shift-elapsed").textContent = `${duration(now - start)} on shift`;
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
  if (!chip.hidden) chip.textContent = `$${cost.usd.toFixed(2)} · ${fmtTokens((cost.inputTokens || 0) + (cost.outputTokens || 0))} tokens`;
  $("stats").innerHTML = tiles.map(([n, label, cls]) => `<div class="stat ${cls || ""}"><b>${esc(n)}</b><span>${esc(label)}</span></div>`).join("");
}

function renderRuns(s) {
  const banner = $("recovery-banner");
  if (s.lastRecovery && Date.now() - Date.parse(s.lastRecovery.at) < 10 * 60_000) {
    banner.hidden = false;
    banner.innerHTML = `↻ <b>Recovered.</b> Run <code>${esc(s.lastRecovery.runId.slice(-8))}</code> picked up again at ${esc(clock(s.lastRecovery.at))} from <b>step ${esc(s.lastRecovery.fromStep)} of 6</b>. Finished steps were not repeated.`;
  } else {
    banner.hidden = true;
  }
  if (!s.omega.up) {
    $("runs").innerHTML = `<div class="empty">⚡ Omega is down. The supervisor is bringing it back, and any interrupted run will continue from its last checkpoint…</div>`;
    return;
  }
  if (!s.runs.length) {
    $("runs").innerHTML = `<div class="empty">No cycles yet. Clock out to start the shift, or run a cycle now.</div>`;
    return;
  }
  $("runs").innerHTML = s.runs.map((r) => {
    const steps = s.steps.map((st, i) => {
      const done = r.completed.includes(st.id);
      const isNext = !done && (r.completed.length === i);
      let cls = done ? "done" : "";
      if (isNext && r.status === "running") cls = "active";
      if (isNext && r.status === "interrupted") cls = "halted";
      if (isNext && r.status === "failed") cls = "failed";
      return `<div class="step ${cls}"><i>step ${i + 1}</i>${esc(st.name)}</div>`;
    }).join("");
    const resumed = r.resumed ? `<span class="tag resumed">resumed after crash</span>` : "";
    return `<div class="run"><div class="run-head"><span><code>${esc(r.id.slice(-12))}</code> · started ${esc(clock(r.startedAt))}${r.endedAt ? ` · ended ${esc(clock(r.endedAt))}` : ""}</span><span class="row gap">${resumed}<span class="tag ${esc(r.status)}">${esc(r.status)}</span></span></div><div class="steps">${steps}</div></div>`;
  }).join("");
}

function renderMorning(s) {
  const st = s.stats;
  const items = [
    ["🏷", `${st.issuesTriaged} new issue(s) sorted and labelled`],
    ["📦", `${st.outdated} outdated package(s), ${st.vulnerable} with known vulnerabilities`],
  ];
  const incidents = s.journal.filter((e) => e.kind === "crash_detected" || e.kind === "run_resumed").slice(0, 6).reverse();
  for (const e of incidents) items.push([e.kind === "run_resumed" ? "↻" : "⚡", e.message]);
  if (s.sonar) items.push(["🛡", `SonarQube quality gate: ${s.sonar.status}`]);
  const pending = s.proposals.filter((p) => p.status === "pending");
  items.push(["👋", `Needs you: ${pending.length} action(s) to approve`]);
  $("report-list").innerHTML = items.map(([i, t]) => `<li data-icon="${esc(i)}">${esc(t)}</li>`).join("");
  $("hero-title").textContent = s.shift.status === "ended" ? "☀️ Good morning. Here is what happened while you were asleep:" : "Good morning. Here is what happened while you were asleep:";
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
  if (!s.proposals.length) {
    setHtml(box, `<div class="empty">Nothing needs you. The crew handled everything it safely could.</div>`);
    return;
  }
  setHtml(box, s.proposals.map((p) => {
    const id = encodeURIComponent(p.id);
    const isPending = p.status === "pending";
    const editor = p.kind === "comment" && isPending ? `<textarea data-body="${esc(id)}" aria-label="Reply text">${esc(p.payload.body)}</textarea>` : `<p class="why">${esc(p.detail)}</p>`;
    const buttons = isPending
      ? `<div class="row gap"><button class="btn ok small" data-approve="${esc(id)}">Approve${p.kind === "comment" ? " & post" : ""}</button><button class="btn ghost small" data-reject="${esc(id)}">Reject</button></div>`
      : `<p class="muted">${esc(p.status)}${p.result ? `: ${esc(p.result)}` : ""}</p>`;
    const sel = isPending && p.id === selectedId ? " selected" : "";
    return `<div class="proposal ${isPending ? "" : "done"}${sel}" data-pid="${esc(p.id)}"><h3>${esc(p.title)}</h3><p class="muted">${esc(kindLabel(p.kind))} · from cycle ${esc(clock(p.createdAt))}</p>${editor}${buttons}</div>`;
  }).join(""));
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
    act(approve, () => post(`/api/proposals/${approve.dataset.approve}/approve`, ta ? { body: ta.value } : {}), "Done ✔");
    return;
  }
  if (reject) {
    act(reject, () => post(`/api/proposals/${reject.dataset.reject}/reject`), "Rejected");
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
  if (!rows.length) {
    setHtml($("issues"), `<div class="empty">${state.triaged.length ? "No issue matches that filter." : "No issues triaged yet."}</div>`);
    return;
  }
  setHtml($("issues"), `<table><thead><tr><th>Issue</th><th>Type</th><th>Priority</th><th>Confidence</th><th>Summary</th><th>Labels</th></tr></thead><tbody>${rows.map((t) => {
    const d = t.decision;
    const pct = Math.round(d.confidence * 100);
    const flag = t.needsHuman ? `<div class="flag" title="${esc(t.reasons.join("; "))}">⚑ needs you</div>` : "";
    const dup = d.duplicateOf ? `<div class="muted">duplicate of #${esc(d.duplicateOf)}?</div>` : "";
    const src = d.source === "rules" ? `<div class="muted">offline rules</div>` : "";
    return `<tr class="clickable" tabindex="0" data-n="${esc(t.number)}" title="Open details"><td><a href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener">#${esc(t.number)}</a><div class="muted">${esc(t.title)}</div></td><td>${esc(d.type)}<div class="muted">${esc(d.area)}</div></td><td><span class="prio ${esc(d.priority)}">${esc(d.priority)}</span>${flag}</td><td><span class="conf"><span style="width:${pct}%"></span></span>${pct}%${src}</td><td>${esc(d.summary)}${dup}${d.reviewNotes && d.reviewNotes !== "ok" ? `<div class="muted">Reviewer: ${esc(d.reviewNotes)}</div>` : ""}</td><td class="muted">${esc(t.labelsApplied.join(", "))}</td></tr>`;
  }).join("")}</tbody></table>`);
}

// ---------------------------------------------------------------- issue drawer
let drawerOpener = null;
function chip(text, cls = "") {
  return `<span class="chip static ${esc(cls)}">${esc(text)}</span>`;
}
function listSection(title, items) {
  return `<h3>${esc(title)}</h3>${items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="muted">None</p>`}`;
}
function openDrawer(number, opener) {
  const t = state?.triaged.find((x) => x.number === number);
  if (!t) return;
  const d = t.decision;
  drawerOpener = opener || document.activeElement;
  $("drawer-title").textContent = `#${t.number} ${t.title}`;
  $("drawer-body").innerHTML = [
    `<p><a href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener">Open on GitHub ↗</a></p>`,
    `<div class="chips">${chip(d.type)}${chip(d.priority, `prio ${d.priority}`)}${chip(`area: ${d.area}`)}${chip(`${Math.round(d.confidence * 100)}% confident`)}${d.source === "rules" ? chip("offline rules") : ""}</div>`,
    `<h3>Summary</h3><p>${esc(d.summary)}</p>`,
    d.duplicateOf ? `<p class="flag">May duplicate #${esc(d.duplicateOf)}</p>` : "",
    listSection("Missing info", d.missingInfo || []),
    `<h3>Reviewer notes</h3><p>${d.reviewNotes ? esc(d.reviewNotes) : `<span class="muted">None</span>`}</p>`,
    listSection("Quality-gate reasons", t.reasons || []),
    listSection("Labels applied", t.labelsApplied || []),
    `<h3>Drafted reply</h3>${d.suggestedReply ? `<pre class="reply">${esc(d.suggestedReply)}</pre>` : `<p class="muted">No reply drafted</p>`}`,
  ].join("");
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
    $("deps").innerHTML = `<div class="empty">The dependency medic runs on the first cycle of the shift and every few hours after.</div>`;
    return;
  }
  $("deps").innerHTML = `<table><thead><tr><th>Package</th><th>Current</th><th>Latest</th><th>Update</th><th>Vulnerabilities</th></tr></thead><tbody>${rows.map((f) => `<tr><td>${esc(f.name)} <span class="muted">${esc(f.ecosystem)}</span></td><td>${esc(f.current)}</td><td>${esc(f.latest ?? "?")}</td><td>${esc(f.updateType)}</td><td>${f.vulnerabilities.length ? f.vulnerabilities.map((v) => `<div><b class="prio P0">${esc(v.severity)}</b> ${esc(v.id)} <span class="muted">${esc(v.summary)}</span></div>`).join("") : `<span class="muted">none known</span>`}</td></tr>`).join("")}</tbody></table>`;
}
function order(t) {
  return { major: 0, minor: 1, patch: 2, unknown: 3, none: 4 }[t] ?? 5;
}

function renderJournal(s) {
  $("journal").innerHTML = s.journal.slice(0, 200).map((e) => {
    const cls = { crash_detected: "crash", run_resumed: "resumed", omega_restarted: "crash", error: "error" }[e.kind] || "";
    return `<li class="${cls}"><time>${esc(clock(e.at))}</time><span>${esc(ICON[e.kind] || "•")}</span><span>${esc(e.message)}</span></li>`;
  }).join("") || `<li><span></span><span></span><span class="muted">Nothing yet.</span></li>`;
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
    $("pill-omega").textContent = "Dashboard: reconnecting…";
    $("pill-omega").className = "pill warn";
  }
}

// ---------------------------------------------------------------- the night sky
const sky = $("sky");
const skyCtx = sky.getContext("2d");
const stars = Array.from({ length: 160 }, () => ({
  x: rnd(), y: rnd(), r: 0.4 + rnd() * 1.4, a: 0.25 + rnd() * 0.75, speed: 0.4 + rnd() * 1.4, phase: rnd() * Math.PI * 2,
}));
let skyW = 0;
let skyH = 0;
let shooting = null;
let nextShot = 0;
let skyRaf = 0;
let lastT = 0;
function sizeSky() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  skyW = window.innerWidth;
  skyH = window.innerHeight;
  sky.width = Math.round(skyW * dpr);
  sky.height = Math.round(skyH * dpr);
  skyCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawSky(performance.now(), 0);
}
function drawSky(t, dt) {
  const still = reducedMotion.matches;
  skyCtx.clearRect(0, 0, skyW, skyH);
  for (const st of stars) {
    const alpha = still ? st.a : st.a * (0.55 + 0.45 * Math.sin((t / 1000) * st.speed + st.phase));
    skyCtx.globalAlpha = clamp(alpha, 0, 1);
    skyCtx.fillStyle = "#e8ecff";
    skyCtx.beginPath();
    skyCtx.arc(st.x * skyW, st.y * skyH, st.r, 0, Math.PI * 2);
    skyCtx.fill();
  }
  skyCtx.globalAlpha = 1;
  if (still) return;
  if (!nextShot) nextShot = t + 12000 + rnd() * 13000;
  if (!shooting && t >= nextShot) {
    shooting = { x: rnd() * skyW * 0.7, y: rnd() * skyH * 0.35, vx: 650, vy: 300, life: 0 };
    nextShot = t + 12000 + rnd() * 13000;
  }
  if (shooting) {
    shooting.life += dt;
    shooting.x += shooting.vx * dt;
    shooting.y += shooting.vy * dt;
    const fade = clamp(1 - shooting.life / 1.1, 0, 1);
    const g = skyCtx.createLinearGradient(shooting.x, shooting.y, shooting.x - shooting.vx * 0.18, shooting.y - shooting.vy * 0.18);
    g.addColorStop(0, `rgba(255,255,255,${fade})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    skyCtx.strokeStyle = g;
    skyCtx.lineWidth = 2;
    skyCtx.beginPath();
    skyCtx.moveTo(shooting.x, shooting.y);
    skyCtx.lineTo(shooting.x - shooting.vx * 0.18, shooting.y - shooting.vy * 0.18);
    skyCtx.stroke();
    if (shooting.life >= 1.1) shooting = null;
  }
}
function skyFrame(t) {
  skyRaf = 0;
  if (document.hidden || reducedMotion.matches) return;
  const dt = lastT ? Math.min((t - lastT) / 1000, 0.1) : 0;
  lastT = t;
  drawSky(t, dt);
  skyRaf = requestAnimationFrame(skyFrame);
}
function kickSky() {
  lastT = 0;
  if (reducedMotion.matches) {
    shooting = null;
    drawSky(performance.now(), 0);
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

refresh();
setInterval(() => { if (!busy) refresh(); }, 2500);
