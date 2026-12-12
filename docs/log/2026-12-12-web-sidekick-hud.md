# Sidekick panel (#4875)

[fleet weather-gate GPT-6.3 Astra]

Staging a caller-mounted panel in `apps/web/src/sidekick/hud/` while the additive worker contract (#4864) is in draft. Integration owns flag activation, message dispatch and persistence. The panel must not assume remote hand-off is supported or consented to.

The model separates the active job from the remaining queue and accepts an explicit reversible edit, not an inference from a completion event. The non-modal dialog lives below the supplied launcher, lets the play column constrain its height, and keeps its controls mounted across pose ticks. Reply text is never interpreted as markup. The switch requests a preference and waits for confirmed state.

At 149ea3645 the focused Vitest run (`--root apps/web src/sidekick/hud`) passed seven model tests and three isolated Chromium tests (3.28 s). Covered Tab, Enter, Space, Escape, focus retention and return, callback counts, Clean View, remount and a 390 × 844 viewport with 200% text, 32 jobs and a 600-character reply. Biome checked six files. No full-check result yet: the task-local mirror must be replaced once #5439 merges. #4881 owns mounting on the deployed page.
