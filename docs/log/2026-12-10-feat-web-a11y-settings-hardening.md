# 2026-12-10 — Accessibility Settings Boot Hardening (`apps/web/src/a11y-settings/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-a11y-settings-hardening`

## What I did

Hardened the `?flags=a11y-settings` runtime controller in `apps/web/src/a11y-settings/boot.ts` and expanded `apps/web/src/a11y-settings/boot.test.ts`:

1. **Pre-`JSON.parse` byte cap & prototype-safe parsing (`apps/web/src/a11y-settings/boot.ts`)**
   - Exported `MAX_A11Y_PREFERENCES_BYTES = 16_384` rejecting oversized `localStorage` and cross-tab `storage` payloads before `JSON.parse`.
   - Added `sanitizeOwnRecord` and `own` (`Object.hasOwn`) so parsed storage records strip forbidden prototype keys before `normalizeA11yPreferences`, and both `parsePreferencesRawWithOverride` and `onChange` require own `reducedMotion` booleans before locking `explicitReducedMotion`.
2. **Cross-tab `storageArea` filtering & lifecycle/event isolation (`apps/web/src/a11y-settings/boot.ts`)**
   - Ignored `storage` events targeting a different `storageArea` (e.g. `sessionStorage`) when `storage` is bound.
   - Wrapped `reducedMotionQuery?.addEventListener('change', onMediaChange)` and `app?.onRingChange(...)` registration in `safeCall` so throwing host APIs never abort controller attach.
   - Guarded `Number.isFinite(prefs.captionScale)` before writing `--aw-caption-scale` and `Boolean(ev?.matches)` in `onMediaChange`.
3. **Regression tests (`apps/web/src/a11y-settings/boot.test.ts`)**
   - Added regression coverage for oversized storage payloads, cross-area `storageArea` filtering, inherited `reducedMotion` non-override, nullish media events, and throwing `addEventListener`/`onRingChange` hooks.

## Verification

- `pnpm exec biome check apps/web/src/a11y-settings/`: **2 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/a11y-settings/boot.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 12/12 PASS (`934 ms`, `onChange = 0.00062 ms/event` vs `0.50 ms` budget)**
- `pnpm --filter @arcward/web build`: **PASS**
