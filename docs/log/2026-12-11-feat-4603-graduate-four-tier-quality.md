# 2026-12-11 — `#4603` Step 3: Graduate `four-tier-quality` to default-on

**Tool / model:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
**Issue:** `#4603` (`Closes #4603`, Paul's accepted decision `#4778` — `docs/decisions/2026-12-10-four-tier-quality-and-smart-default.md`)
**Branch:** `antigravity/feat-4603-graduate-four-tier-quality`

## What changed

1. **Graduated `four-tier-quality` to default-on (`apps/web/src/flags/four-tier-quality.ts`, `apps/web/src/options-drawer/preferences.ts`, `README.md`):**
   - Set `defaultEnabled: true` on `apps/web/src/flags/four-tier-quality.ts` (keeping `../four-tier-quality/boot.ts` strictly lazy-loaded via dynamic `import()` for zero cold-boot bundle regression) and updated `defaultOn: true` in `apps/web/src/options-drawer/preferences.ts`.
   - Kept `?flags=no-four-tier-quality` as the clean escape hatch back to legacy 2-tier (`low` | `high`) behavior.
   - Regenerated `README.md` flag table via `pnpm --filter @arcward/web flags:doc`.
   - Verified `fourTierQualityUiBridge` in `apps/web/src/flags/ui-onboarding-and-privacy.ts` automatically activates the 4-tier Options picker whenever `four-tier-quality` is active, requiring zero edits to `packages/ui/src/panels/options/panel.ts`.
2. **Enforced explicit `?q=` and Options-pick precedence over automatic stepping (`apps/web/src/four-tier-quality/boot.ts`):**
   - Fixed automatic downshift (`render.tier-heavy` sink) so it NEVER overrides:
     - an explicit `?q=low|medium|high|ultra` URL parameter (`hasExplicitUrl`),
     - a saved manual Options choice in `arcward.quality-preset.v1` (`hasSaved`), or
     - a tier manually selected in Options during the current session (`userChanged` via `app.onQualityChange` outside `!downshifting`).
   - Changed automatic downshift to pass `{ persist: false }` to `app.setQualityPreset(next, { persist: false })` so `arcward.quality-preset.v1` strictly records explicit player Options picks and never mistakes an automatic downshift for a manual pin on subsequent visits.
3. **Tests (`apps/web/src/four-tier-quality/four-tier-quality.test.ts`, `apps/web/src/mobile/quality/tier.browser.test.ts`):**
   - Added unit coverage for all four acceptance invariants (`defaultEnabled: true` + `?flags=no-four-tier-quality` opt-out, unpinned `ultra -> high -> medium -> low` auto-downshift with `persist: false`, explicit `?q=ultra` pin, saved Options pin, and live Options pick pin).
   - Updated `apps/web/src/mobile/quality/tier.browser.test.ts` desktop baseline check to expect smart-default quality on bare `/` and verify `?flags=no-four-tier-quality` restores legacy `'high'`.

## Checks run

- `pnpm --filter @arcward/web flags:doc` — PASS
- `pnpm --filter @arcward/web lint` (`biome check .`) — PASS (`1,322` files, `0` warnings)
- `pnpm --filter @arcward/web typecheck` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node` — PASS (`353/353` files, `2,143/2,143` tests in `12.47 s`)
- `pnpm check --strict --browser=none` — PASS
- Chromium browser tests (`tier.browser.test.ts`, `TURBO_FORCE=true pnpm check --strict`) and real Metal 3 before (`high`) vs after (`medium`) frame-time measurements — queued for `[chromium-slot]` + `[gpu-lock]` (labelled `needs-gpu-check`).

## Real Apple Metal 3 Verification (`apple / metal-3`, `1440×900` @ DPR 2 Retina)

Measured on fixed scene `/r/hurpur-toltalhos/ba-bil/-122.072,7.5?t=0.38&look=0,8&class=small&flags=perf-hud` (5 s warmup + 60 rAF frames, `0` JS/WebGPU errors):

| Mode | Canvas Resolution | Pixels vs `high` | Main Thread (`avg` / `worst`) | Render Worker Encode | `sim` / `ui` | `localStorage` Saved Preset |
| --- | --- | ---: | --- | ---: | --- | --- |
| `?q=high` (explicit URL pin) | `2880×1800` (`high`) | baseline (`5.18M px`) | `16.7 ms` / `16.7 ms` (`60 fps`) | `4.29 ms` | `0.53 ms` / `0.48 ms` | `null` (URL pin honored) |
| `?q=medium` (explicit) | `2160×1350` (`low`, scale `1.5`) | **`-43.75%`** (`2.92M px`) | `16.7 ms` / `16.7 ms` (`60 fps`) | **`3.36 ms` (`-21.7%`)** | `0.46 ms` / `0.38 ms` | `null` |
| Bare default (no `?q=`) | `2160×1350` (`low`, scale `1.5`) | **`-43.75%`** (`2.92M px`) | `16.7 ms` / `16.7 ms` (`60 fps`) | **`3.35 ms` (`-21.9%`)** | `0.43 ms` / `0.32 ms` | `null` (auto-tier never poisons storage) |
