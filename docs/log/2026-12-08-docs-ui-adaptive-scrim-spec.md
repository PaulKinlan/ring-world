# 2026-12-08 — Task spec: `ui-adaptive-scrim` (`#166`)

- **Agent:** Antigravity (`light` / `hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/docs-ui-adaptive-scrim-spec`
- **Reference:** `Refs #166` (split cleanly out of `ui-theodolite-and-controls.md`)

## Summary

Authored [docs/tasks/ui-adaptive-scrim.md](../tasks/ui-adaptive-scrim.md) (`M1.5`, `wave: 12`, `size: S`) isolating the adaptive-luminance HUD scrim portion of #166 from the already-shipped Pocket Theodolite (#211, `PR #603`) and split `instant-class-switch` (#179, `PR #762`).

Verified contrast math against the live tokens in `packages/ui/src/style.ts` over a worst-case `#ffffff` backdrop:
- At `--aw-bg-alpha: 0.70`, `.aw-badge[data-status="warn"]` (`#ffe3ba` on `rgb(255 184 102 / 0.18)`) drops to `4.43:1` (below WCAG AA `4.5:1`).
- At `--aw-bg-alpha: 0.74` (`SCRIM_ALPHA_MIN`), `--aw-text` (`7.95:1`), `--aw-dim` (`5.33:1`), `--aw-accent` (`5.64:1`), and `.aw-badge` `ok` (`9.61:1`), `warn` (`4.99:1`), `over` (`4.98:1`) all clear `>= 4.5:1` over both `#ffffff` and `#000000`, scaling up to `0.88` (`SCRIM_ALPHA_MAX`) in bright noon glare.

## Verification

- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
- `pnpm -s tasks`: PASS (`ui-adaptive-scrim [S]` parsed under `wave 12`)
- `pnpm exec biome check .`: PASS (`0` errors)

## Status

Open `docs/`-only spec PR with `auto-merge OFF` for Paul / planning review (`#166` kept open via `Refs #166`, HTML-in-canvas callouts left in follow-up scope).
