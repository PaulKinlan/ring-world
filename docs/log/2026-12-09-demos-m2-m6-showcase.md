# 2026-12-09 — M2–M6 Interactive Showcase Demo Guide (`#2025`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#2025` (from coordination `#4468` item 3)
- **Branch:** `antigravity/docs-demos-m2-m6-showcase`

## Summary

Added a standalone Rule-6 interactive showcase guide (`demos/m2-m6-showcase/README.md`) and updated `demos/README.md` (`models` + `m2-m6-showcase`) for traversing M2–M6 features behind `?flags=...`, keyboard shortcuts, and all 6 `/wb/` package workbenches.

## Evidence Grounding

- Flag bundles & descriptions cross-checked against `apps/web/src/flags/*.ts` and `packages/ui/src/panels/flag-hub/types.ts` (`FLAG_HUB_PRESETS` & `FLAG_HUB_WORKBENCHES`).
- Hotkeys verified directly against `apps/web/src/*/boot.ts`, `apps/web/src/flags/crash-replay.ts`, `packages/ui/src/mount.ts`, and `packages/ui/src/panels/{controls-hint,mobile-menu,perf-hud,share,survey-readout}/panel.ts`.
- Workbench routes verified directly against existing `packages/{audio,light,noise,render,ui,worldgen}/workbench/*.html` and `apps/web/dev/workbenches.ts`.
- Apple Metal 3 & WAT/WASM figures quoted directly from verified `docs/log/2026-12-09-*.md` measurement logs (`m2-m6-metal3-scoreboard`, `perf-1093-noise-wasm`, `perf-1094-digging-wasm`, `perf-1203-worldgen-overview-wasm`, `perf-1236-worldgen-water-wasm`, `perf-1339-ecology-wasm`, `perf-1387-caves-wasm`, `perf-1415-overview-plants-wasm`, `perf-1456-worldgen-tree-of-life-wasm`, `perf-light-wasm`).

## Verification

- Verified `node tools/check/src/cli.ts` PASS (strictly docs/Markdown-only PR; safe for immediate fast-track merge under `AGENTS.md`).
