SonarQube Cloud reported these findings on this repo. Fix every one of them properly (no suppression comments, no NOSONAR).
Only edit: web/app.js, web/index.html, src/deps.ts, src/rules.ts, src/crew/workflow.ts. Keep behaviour identical.

1. src/crew/workflow.ts:306 typescript:S2871 — `.sort()` on strings without a compare function: use `(a, b) => a.localeCompare(b)`.
2. src/deps.ts:51, src/rules.ts:107, src/rules.ts:201 typescript:S8786 — regex with super-linear backtracking. Rewrite each
   regex (or replace it with simple string operations) so it runs in linear time, with the same results.
3. web/app.js:366, 373, 411 jssecurity:S5696 "DOM XSS via unsanitized user input": these assign template strings to innerHTML.
   Sonar's taint analysis does not trust the custom esc(). Rebuild those three spots with document.createElement /
   textContent / replaceChildren (no innerHTML with data from the API). Prefer a tiny helper `el(tag, props, ...children)`
   and reuse it. Also review the other innerHTML assignments in app.js that put API data into markup and convert the ones
   that are simple to the same helper.
4. web/app.js:100, 107, 127, 456, 460, 741, 742 javascript:S9383 — floating promises: await them, or add `.catch(...)`
   that shows the existing toast, or prefix with `void` only where the promise already handles its own errors.
5. web/index.html:11 Web:S6825 — aria-hidden="true" on a focusable element: fix so the hidden element is not focusable
   (or drop aria-hidden if it must be focusable).

Afterwards run: node --check web/app.js && npx tsc -p . && npm test — all must pass. Summarise each fix in one line.
