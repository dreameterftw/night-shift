# Task 6 for Tirion: modern, clean editorial redesign of the dashboard

Edit ONLY `web/index.html`, `web/styles.css`, `web/app.js`. Read all three first. Keep every element id, every API call,
every feature and every keyboard shortcut working (shift form + presets, pull the plug + power-cut effect, crew status,
runs list, recovery banner, morning report + proposals with editable replies, j/k/a/r, approve-all escalations, issue
filters + drawer, deps table, journal, ticker, wake-me-for-P0, cost chip, copy markdown). Keep the safe DOM building
(no new innerHTML with API data; no inline handlers; no eval). Run `node --check web/app.js` at the end.

## Reference
Httpster-style minimal grid sites, specifically westofwest.com: an editorial, architectural look. Lots of space, big
confident type, plain text navigation with counts as small superscripts ("Issues¹⁰"), hairline rules,
a strict grid, almost no decoration, and live clocks in the footer.

## Design system
- Colours (CSS variables): `--ink: #0d0d0c` (background), `--paper: #ecebe6` (text), `--mute: #8a8984`,
  `--rule: #2a2a27` (1px hairlines), `--accent: #e9b949` (moon amber; used sparingly: live dot, P0, primary button),
  `--ok: #9fd3a0`, `--bad: #ef7d6b`. No gradients on cards, no shadows, no glow, no rounded "pill soup":
  radius 0 to 2px everywhere except the live dot.
- Type: `"Inter", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif` for text; numbers and ids in
  `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace` with `font-variant-numeric: tabular-nums`.
  Scale: 12 / 14 / 16 / 22 / 40 / 72px. Headings weight 500, tight letter-spacing (-0.02em on big type).
  Small labels: 11-12px uppercase, letter-spacing 0.08em, colour `--mute`.
- Layout: max-width 1320px, 12-column CSS grid, 32px gutters (16px under 700px). Sections are separated by a 1px
  `--rule` line and a small uppercase section label at the top-left ("01 — Tonight"), not by boxed cards.
- Motion: subtle only (opacity/translate 150-250ms). Respect prefers-reduced-motion.

## Page structure
1. **Header**: left "Night Shift" wordmark (22px, weight 600) + a tiny moon-phase glyph (a CSS circle with an
   inner shadow, amber); centre/right a plain-text nav replacing the tab buttons, with superscript counts:
   `Tonight  Morning⁴  Issues¹⁰  Dependencies⁸  Journal` (keep them as buttons with role=tab, same data-tab values; the
   count superscripts come from state: pending proposals, triaged count, outdated packages). Far right: status in
   small caps text: "● ON SHIFT", "OMEGA UP", "SONAR PASSED" separated by thin rules (not pills). The live dot
   pulses gently in amber when the shift is running.
2. **Hero (Tonight tab)**: a single large statement, 40-72px responsive (clamp), e.g.
   "The crew is on shift. 7 h 12 min until morning." or, when idle, "The office is empty. Clock out and let the crew
   take the night." Under it a full-width 2px progress line (amber fill) with start time at left and end time at right
   in mono. The moon glyph sits on that line at the progress position (this replaces the big moving moon). Shift
   controls appear as understated text buttons on the right: "Run a cycle", "⚡ Pull the plug", "End shift"; the
   idle form uses minimal underlined inputs, preset links ("Until 7 AM · 2 h demo · 8 h · 1-min cycles") and one solid
   amber primary button "Clock out".
3. **Numbers row**: the stats as a 4×2 grid of big mono numbers (40px) with small uppercase labels beneath, separated by
   vertical hairlines, no boxes. The cost line sits beneath in mono: "$0.42 spent · 31k tokens · claude-sonnet-5-5".
4. **The crew**: a numbered list, one row per step: `01  Scout — reads new issues ............ asleep` with the status
   right-aligned in small caps (ASLEEP / WORKING… in amber with a pulsing dot / DONE / ⚡ LOST POWER in --bad).
   Rows separated by hairlines; hover highlights the row. Keep the click-to-scroll behaviour.
5. **Runs**: a table-like list: run id (mono) · started · a 6-segment step bar (thin segments: done = paper colour,
   running = amber animated, halted/failed = bad, pending = rule colour) · status word right-aligned. "Resumed after
   crash" as a small amber superscript tag. The recovery banner becomes a single amber-ruled line of text.
6. **Morning report**: editorial: eyebrow "MORNING REPORT · MONDAY 07:00", then a big headline "Good morning." and the
   items as a numbered list in 22px text with hairlines between rows. Needs-you items: clean rows with title,
   kind in small caps, an understated textarea (no heavy borders, just a bottom rule; it grows on focus) and text buttons
   "Approve ↗" (amber) / "Reject". Keep the keyboard hint, but as small mono text.
7. **Issues / Dependencies / Journal**: clean tables with hairline rows, uppercase 11px headers, mono numbers;
   priority shown as text with a small coloured square (P0 amber/bad, P1 amber, P2 paper, P3 mute), not pills.
   Filters as plain text links with the active one underlined. The drawer: full-height right panel on --ink with a
   left hairline, big title, sections with small caps labels.
8. **Background**: keep the star canvas but make it very quiet: at most 70 stars, alpha ≤ 0.35, no shooting stars;
   the dawn effect becomes a very subtle warm tint at the bottom of the page late in the shift.
9. **Footer** (inspired by westofwest's clocks): a 3-column hairline-topped footer: left "Night Shift — built with
   Tirion, runs on Omega, checked by SonarQube"; middle two live clocks updated every second:
   "LOCAL 02:14:09" and "UTC 20:44:09"; right "SHIFT ENDS IN 4:45:51" (or "OFF SHIFT"). Mono, small caps labels.
10. **Marquee**: a slim strip under the header with slow-scrolling text built from the newest journal messages separated
    by " — " (this replaces the ticker; pause on hover; static when reduced motion).
11. Responsive down to 380px: nav scrolls horizontally, grids collapse to 1-2 columns, numbers 28px.
