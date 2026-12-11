# 2026-12-11: Walk / Fly / Craft pushed into the bottom right corner (follow-up to #4827)

Reported by the PR review thread: on main after #4844,
`apps/web/src/skeleton/bare-launchers.browser.test.ts` fails alone with "overlap between
aw-p-mode and aw-p-telemetry-notice" at 1440x900 with Fly, Craft, Autopilot and all three
tools opened. It passed inside the full `pnpm check` runs for #4844, #4845 and #4847 (those
logs show it green), so it was missed; run alone it fails every time at cff1f8d.

Cause: #4844 capped the right column above the bottom right corner and let the tool panels
shrink, but the Walk / Fly / Craft panel could not shrink. In Fly with Craft and Autopilot
rows it is tall enough to push past the cap.

Fix: the mode panel may shrink too (minimum 52 px) and scrolls inside itself; it already had
`overflow-y: auto`.
