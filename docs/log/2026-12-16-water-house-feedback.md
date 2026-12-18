# One repair prompt at the Water House (#6845)

Codex web. Follow-up to #6499. Enter the solo site with
`/r/sill-weir/fon-bol/21.855,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs`.

Walk outside from the wall to the apron, toggle preview time and return to live
time. The card should explain the next available action. Finish the four steps
and check for one completion message, one cue and an optional arch view.
Switch rings and return after scanning. The readout should start collapsed.
The Atlas retains its fault rows. Storage, simulation and shared authority are unchanged.

Two Chromium tests failed before the fix. Both repair suites passed locally
after routing the nearby prompt and completion through the encounter. Reproduce
with `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/ring-repairs/water-house.browser.test.ts src/ring-repairs/ring-repairs.browser.test.ts`.
These tests cover DOM interaction and controller state. No human trial or
GPU performance measurement was performed.

At 768×432 in local Vite, Chromium on SwiftShader, four Enter presses
completed the repair and moved focus to Look at arch. The mounted HUD still
displayed controls with the hidden attribute. A layout regression test saw
Set course and Look at arch before completion. With the scoped CSS fix,
only Scan and Work occupy space on arrival. After completion only Scan,
Look at arch and Replay occupy space. Both suites passed (9 tests).

Moved the unchanged storage helpers out of the encounter state machine to
stay within the 600-line source limit. The original exports remain available.
All five Water House Node tests passed after extraction.
