# 2026-12-13 — `obs-native-resource-http-hooks` (#5506)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5506-obs-resource-http-hooks`
- **Issue:** `#5506` (`docs/tasks/obs-native-resource-http-hooks.md`)
- **Design:** `docs/design/08-performance-and-observability.md`, `docs/design/32-telemetry-privacy.md`, `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`

## Plan

1. Write unit tests first in `packages/obs/src/resource-errors.test.ts` and extend `packages/obs/src/browser-sources.test.ts` for DOM capture-phase resource load errors (`<script>`, `<link>`, `<img>`, `<audio>`, `<video>`) and `PerformanceResourceTiming.responseStatus >= 400` same-origin errors (excluding `OBS_ENDPOINT`, `REPORTS_ENDPOINT`, cross-origin/`data:`/`blob:`/extension URLs, deduplicating, capping at `20/min`, and detaching cleanly).
2. Implement `packages/obs/src/resource-errors.ts` (`<= 220` LOC) and wire into `packages/obs/src/browser-sources.ts` (`<= 639` LOC frozen cap).
3. Verify off-GPU first (`pnpm check --strict --browser=none`), await Part-1 review, then verify full `pnpm check --strict` once `[chromium-slot]` is granted.
