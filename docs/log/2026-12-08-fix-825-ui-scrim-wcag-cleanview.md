# 2026-12-08 — Fix #825: Adaptive scrim WCAG 2.2 AA floor over `--aw-surface-hi` & `cleanView` `.aw-restore` sync

- **Tool / Model:** Antigravity (Gemini 4 Neon) (`@bank-lip`)
- **Issue:** Closes #825 (found during post-merge Apple Metal 3 & M1.5/M2 audit on `origin/main@6bbb61b`)
- **Branch:** `antigravity/fix-825-ui-scrim-wcag-cleanview`

## Root Causes & Fixes

1. **WCAG 2.2 AA contrast drop below `4.5:1` over `.aw-panel`'s top `--aw-surface-hi` highlight (`packages/ui/src/scrim.ts`, `packages/ui/src/style.test.ts`):**
   - `.aw-panel` and `.aw-ui .aw-restore` paint `background: linear-gradient(180deg, var(--aw-surface-hi), transparent 45%), var(--aw-bg)` where `--aw-surface-hi` is `rgb(255 255 255 / 0.06)`.
   - `packages/ui/src/style.test.ts` previously composited only `--aw-bg` over `#ffffff`, omitting the top `--aw-surface-hi` gradient layer sitting directly behind `.aw-panel h2` (`--aw-dim: #c3ccdc`) and top-region status badges.
   - At the previous `SCRIM_ALPHA_MIN = 0.74` over `#ffffff` + `--aw-surface-hi`, contrast dropped below WCAG 2.2 AA (`4.5:1`):
     - `--aw-dim`: `4.499:1` (`< 4.5:1`)
     - `.aw-badge[data-status="warn"]`: `4.369:1` (`< 4.5:1`)
     - `.aw-badge[data-status="over"]`: `4.453:1` (`< 4.5:1`)
   - Raised `SCRIM_ALPHA_MIN` from `0.74` to `0.76` (raising worst-case `--aw-surface-hi` contrast over `#ffffff` to `--aw-dim` `4.83:1`, `warn` `4.62:1`, `over` `4.67:1`, `ok` `>= 8.0:1`, `--aw-text` `>= 7.0:1`, `--aw-accent` `>= 5.5:1`), and extended `style.test.ts` to assert WCAG 2.2 AA over both plain `--aw-bg` and `--aw-surface-hi + --aw-bg`.

2. **Frozen `--aw-bg-alpha` on `.aw-restore` while `cleanView` (`H`) is active (`packages/ui/src/mount.ts`, `packages/ui/src/mount.browser.test.ts`):**
   - `mountUi`'s `flush()` returned early on `if (cleanView) return;` before calling `syncScrim()`, freezing `--aw-bg-alpha` on the still-visible `.aw-restore` (`Show UI [H]`) pill when scene illumination changed while in clean view.
   - Moved `syncScrim(); changed.delete('sceneLuminance');` above `if (cleanView) return;` so `.aw-restore` stays contrast-adapted without re-rendering hidden panels, and added a browser regression test in `packages/ui/src/mount.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/ui` `typecheck`, `lint`, Node (`scrim.test.ts`, `style.test.ts`) and Chromium browser suites (`mount.browser.test.ts`, `a11y.browser.test.ts`, plus full `@arcward/ui` suite): PASS
- `@arcward/web` `ui-adaptive-scrim.browser.test.ts` & `lint`: PASS
- Live Chrome `159.0.8154.6` Apple Metal 3 check on `/r/amber-hollow?t=0.0&flags=ui-adaptive-scrim`: `t=0.0` sets `--aw-bg-alpha: 0.76`, entering `cleanView` (`H`) and updating `arcward:ui-scene-luminance` to `1.0` updates `--aw-bg-alpha` to `0.88` with `0` console/page/WebGPU errors.
