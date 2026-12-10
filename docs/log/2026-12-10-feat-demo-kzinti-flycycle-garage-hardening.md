# 2026-12-10 — Harden Standalone `demos/kzinti-flycycle-garage` Prototype Safety, SVG Finite Guards & Listener Cleanup (#127)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-demo-kzinti-flycycle-garage-hardening`
**Scope:** Strictly `demos/kzinti-flycycle-garage/{physics,main,physics.test}.ts` + this log file (standalone Rule-6 demo; zero edits to `packages/`, `apps/`, `tools/`, prior logs, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Prototype-safe & nullish-safe envelope evaluation (`demos/kzinti-flycycle-garage/physics.ts`):**
   - Guarded `evaluateCraftEnvelope(input)` against nullish/array inputs (`isPlainRecord` + `ownProp`) and resolved `GARAGE_RINGS` / `GARAGE_CRAFTS` strictly via `Object.hasOwn` so prototype keys (e.g., `'toString'`, `'constructor'`) safely fall back to `'great'` / `'flycycle'` instead of crashing.
2. **NaN-safe SVG curve rendering & clean DOM lifecycle (`demos/kzinti-flycycle-garage/main.ts`):**
   - Guarded `renderEnvelopeSvg(doc, ev)` against nullish `ev`, non-array `ev.curve`, and non-finite `boostPeakSpeedMps` / `speedMps` / `heatPct` so `NaN`/`Infinity` can never leak into SVG `d` path strings.
   - Guarded `mountKzintiGarage(root, doc)` against nullish `root`/`doc` (safe no-op disposer), clamped finite slider parses to `[20, 100]` / `[50, 150]`, tracked all DOM event listeners for removal on idempotent `dispose()`, prevented post-`dispose()` renders, and guarded `typeof window !== 'undefined'` on bfcache handlers.
3. **Regression tests (`demos/kzinti-flycycle-garage/physics.test.ts`):**
   - Verified prototype-polluted `ringId`/`craftId`, nullish `input`, non-finite `NaN`/`Infinity` curve points in `renderEnvelopeSvg`, nullish `mountKzintiGarage`, and idempotent `dispose()`.

## Verification

- `./node_modules/.bin/tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck demos/kzinti-flycycle-garage/{physics,main,physics.test}.ts`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `./node_modules/.bin/vitest run demos/kzinti-flycycle-garage/physics.test.ts`: **1/1 file, 5/5 PASS (`0.00229 ms/call` vs `0.050 ms` budget)**
