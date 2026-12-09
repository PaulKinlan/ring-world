# Session log — Default-on M1.5 visual stack and `render-hifi` umbrella preset

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Date:** 2026-12-09
- **Decision:** `docs/decisions/2026-12-08-default-m15-visual-stack.md` (`status: accepted`, decided by Paul)
- **Branch:** `antigravity/feat-default-m15-visual-stack`

## What I did

Implemented Paul's accepted Option 1 decision to promote the verified 16-pass M1.5 visual stack to ON by default and make `?flags=render-hifi` a true umbrella preset:

1. Added `docs/decisions/2026-12-08-default-m15-visual-stack.md` (`status: accepted`, decided by Paul on 2026-12-08).
2. Updated `apps/web/src/skeleton/wire.ts`:
   - Exported `M15_HIFI_VISUAL_FLAGS` (`render-hifi`, `atmo-hifi`, `surfaces`, `render-shadows`, `render-water`, `render-reflections`, `render-trees`, `render-ground-cover`, `render-clouds`, `render-ambient`, `micro-life`, `render-waterfalls`, `overview-skirt`, `sky-delighters`, `taa`, `render-post`) and included them in `SKELETON_DEFAULT_FLAGS`.
   - Kept `render-sky` and `render-atmosphere` in `SKELETON_DEFAULT_FLAGS` as automatic M1 fallbacks whenever `atmo-hifi` or `render-hifi` is disabled (`atmo-hifi`'s `configure()` strips them whenever Hillaire atmosphere is active so both never run together).
   - Exported `isFlagDisabled` and `resolveSkeletonDefaultFlags`:
     - Supports both `no-<flag>` and `-<flag>` opt-outs.
     - `?flags=no-render-hifi` / `?flags=-render-hifi` disables the entire M1.5 visual bundle at once and falls back cleanly to M1 `render-sky` + `render-atmosphere` + `render-terrain`.
     - `?flags=render-hifi` acts as a true umbrella preset expanding all non-disabled `M15_HIFI_VISUAL_FLAGS`.
     - Desktop (`high` / hero) receives the full stack; mobile / `?q=low` (`laptop`) scales down gracefully via each pass's existing `low`-tier caps and `mobile-quality-tier`'s dynamic resolution governor.
3. Added `apps/web/src/flags/render-hifi.ts` so `render-hifi` is registered cleanly in `allFlags()`.
4. Added unit tests in `apps/web/src/skeleton/wire.test.ts` and updated `apps/web/src/skeleton/skeleton.browser.test.ts` (`PLUMBING` uses `no-render-hifi`; `defaults` verifies default M1.5 flags, `atmo-hifi` replacing legacy M1 sky/atmo, `no-render-hifi`/`-render-hifi` fallback, `render-hifi` umbrella expansion, and individual opt-outs).

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck` (`tsconfig.json` + `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web run lint`: **PASS** (`198` files, `0` issues)
- `pnpm --filter @arcward/web run build`: **PASS** (`3.62 s`)
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/wire.test.ts src/flags/atmo-hifi.test.ts`: **2/2 files, 7/7 tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/skeleton.browser.test.ts src/mobile/integration.browser.test.ts src/flags/ui-onboarding-and-privacy.browser.test.ts`: **3/3 files, 25/25 tests PASS** (`37.32 s`, includes emulated phone `844×390 dpr 3` and desktop `1280×720`)
- **Real Chrome Apple Metal 3 smoke test (`1440×900 high`, `0` errors):**
  - Bare `/` (`-> /r/dirdenval-rirpor?class=small`, ZERO `?flags=` in URL): **60.3 fps (`p50 16.66 ms / p95 16.67 ms`)**, `firstFrame 358 ms`, `0` errors, all 16 M1.5 passes live (`ambient 0.21 ms`, `atmo-hifi 0.54 ms`, `clouds 0.36 ms`, `groundcover 0.80 ms`, `hifi-sky 0.05 ms`, `horizon-skirt 0.69 ms`), lush forest/meadows/clouds/arch rendered out of the box.
  - Bare `/r/kulnon-berosrus/ba-bil?t=0.435` (ZERO `?flags=` in URL): **60.0 fps (`16.7 ms avg / 16.7 ms worst`)**, `0` errors, full Hillaire sky, reflective water, arch, and clouds rendered cleanly.
  - Opt-out `/r/kulnon-berosrus/ba-bil?t=0.435&flags=no-render-hifi`: **60.3 fps (`p50 16.66 ms / p95 16.67 ms`)**, `0` errors, cleanly falls back to M1 `render-sky` + `render-atmosphere` + `render-terrain` (`hasRenderHifi=false, hasAtmoHifi=false, hasLegacySky=true`).
