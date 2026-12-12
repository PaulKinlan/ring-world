# Infra Wave 33 (`#5445`): Static Anti-Bloat Ratchets in `tools/check`

- **Issue:** `#5445` (`Refs #5420`)
- **Branch:** `antigravity/infra-5420-anti-bloat-ratchets` (synced to `origin/main` @ `f9b2d910d`)
- **Owns:** `tools/check/src/ratchets/**`, `tools/check/src/cli.ts`, `tools/check/src/cli.test.ts`, `docs/log/2026-12-12-infra-5420-anti-bloat-ratchets.md`

## Summary

Implemented four deterministic static anti-bloat ratchets under `tools/check/src/ratchets/` running on the shared `RepoSnapshot` inside `tools/check/src/cli.ts` (`runAll`):

1. **`bundle-budget.ts` (`checkBundleBudget`, `COLD_BOOT_BUDGET_BYTES`):**
   - Verifies gzip byte ceilings on `apps/web/dist/index.html` + initial `<script>` / `<link>` preload graph (`initialHtmlAndPreloadGz: 170_000`) and lazy `apps/web/dist/assets/onboarding-boot-*.js` (`onboardingBootGz: 90_000`) whenever `dist/` exists (skipping cleanly pre-build unless `requireDist: true`).
   - Measured baseline (`apps/web/dist` built on `f9b2d910d`): `index.html` `1,303 B` gz + `13` modulepreload/script assets `158,281 B` gz = **`159,584 B` gz**; `onboarding-boot-CEWUUue9.js` = **`84,129 B` gz**.
2. **`default-flags-ceiling.ts` (`checkDefaultFlagsCeiling`, `MAX_DEFAULT_ON_FLAGS`):**
   - Statically counts unique default-on flags across `apps/web/src/flags/*.ts` (`defaults:` / `defaultEnabled: true`), `RENDER_ONLY_DEFAULTS` in `apps/web/src/skeleton/default-flags.ts`, and `SCENERY_DEFAULT_FLAGS` in `apps/web/src/skeleton/scenery-defaults.ts`, using `readSnapshotStrippedCode` with a quote-preserving comment stripper.
   - Measured baseline on `f9b2d910d`: `72` page flag files + `15` `RENDER_ONLY_DEFAULTS` + `51` `SCENERY_DEFAULT_FLAGS` = **`138` unique default-on flags** (`0` overlaps); pinned `MAX_DEFAULT_ON_FLAGS = 138`.
3. **`max-loc.ts` (`checkMaxSourceLoc`, `MAX_SOURCE_LOC = 600`, `LEGACY_GOD_FILE_LOC_CAPS`, `god-files-allowlist.json`):**
   - Blocks any new non-test, non-generated `.ts` file under `apps/`, `packages/`, `tools/` exceeding `600` LOC (excluding `.test.ts`, `.bench.ts`, `.d.ts`, `/dist/`, `*/bytes.ts`, and `@generated`), and freezes existing `> 600` LOC files in `god-files-allowlist.json` so they can only shrink.
   - Measured baseline on `f9b2d910d`: **`589` legacy god files** (`min: 601`, `max: 4993` in `apps/web/src/audio-director/boot.ts`, `5,304` workspace `.ts` files checked).
4. **`dead-code.ts` (`checkDeadPassesAndExports`, `LEGACY_UNREFERENCED_PASSES`):**
   - Verifies all **`166/166`** `packages/render/src/*/pass.ts` directories are wired into `packages/render/src/frame/passes-lazy.ts` (`PASS_METADATA`, `LEGACY_UNREFERENCED_PASSES` is empty) and checks newly added non-public internal `.ts` modules (`git diff --name-only --diff-filter=A origin/main...HEAD` + `git status --porcelain`) for unused exported symbols, exempting barrels (`src/index.ts`, `public.ts`, CLIs) and Vite `import.meta.glob` / worker entrypoints (`flags/*.ts`, `pass.ts`, `panels/*/panel.ts`, `worklet*.ts`).

## Measurements & Verification

- **Warm-`RepoSnapshot` ratchet runtime (`node --experimental-strip-types`, 5,304 `.ts` files):**
  - `bundle-budget`: `14.0 ms` (`0` errors)
  - `default-flags-ceiling`: `2.8 ms` (`0` errors)
  - `max-loc`: `27.7 ms` (`0` errors)
  - `dead-code`: `1.4 ms` pass wiring (`167.3 ms` including `git diff` + `git status` on PR branch, `0` errors)
  - `runRatchets`: `45.8 ms`–`96.7 ms` (`checkGitNewFiles: false`) / `224.5 ms` (`default` with git lookup)
- **Full `node --experimental-strip-types tools/check/src/cli.ts` runtime:**
  - Before ratchets: `3.24s user 1.44s system 28% cpu 16.506 total`
  - After ratchets: `2.70s user 0.70s system 111% cpu 3.053 total` (idle) / `3.17s user 1.32s system 38% cpu 11.654 total` (parallel agent load)
- **`@arcward/tool-check` suite (`pnpm --filter @arcward/tool-check typecheck`, `lint`, `test`):**
  - `tsc --noEmit`: PASS
  - `biome check .` (`62` files): PASS
  - `vitest run`: `17` test files, `124` tests PASS (`ratchets.test.ts` `9/9`, `cli.test.ts` `2/2`, `6.79s`)
- **Final full uncached strict check (`TURBO_FORCE=true pnpm check --strict`):** recorded on PR receipt comment.
