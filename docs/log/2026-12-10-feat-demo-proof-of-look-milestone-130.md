# 2026-12-10 — Harden Standalone `demos/proof-of-look` Meshes, Renderer Preset/Buffer Safety & URL Parsing (🏆 Milestone #130)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-demo-proof-of-look-milestone-130`
**Scope:** Strictly `demos/proof-of-look/src/{meshes.js,renderer.js,main.js,meshes.test.mjs}` + this log file (standalone Rule-6 demo; closing a real unit-test gap with brand-new `meshes.test.mjs`; zero edits to `packages/`, `apps/`, `tools/`, prior logs, or `pnpm-lock.yaml`).

## Summary of Changes

1. **NaN-proof procedural meshes (`demos/proof-of-look/src/meshes.js`):**
   - Sanitized non-finite `seed` inputs in `makeTree(lod, seed)` and `makeRock(seed)` (`Number.isFinite(seed) ? Math.trunc(seed) : defaultSeed`), fixing real `NaN` vertex emission when `seed = NaN` entered `Math.sin(a * 5 + seed)`.
   - Guarded every vector normalization (`addBlob`, trunk normals, limb basis `dl`/`ul`, and `makeRock`) with `len > 1e-8` fallbacks so degenerate/opposing normals can never divide by zero and emit `NaN`, and normalized trunk vertex normals to exact unit length.
2. **Renderer preset, camera-basis & staging-buffer safety (`demos/proof-of-look/src/renderer.js`):**
   - Exported `resolveQualityPreset(qualityName)` using `Object.hasOwn(QUALITY, qualityName)` so prototype keys (`'toString'`, `'constructor'`) safely fall back to `'hero'`, and normalized nullish/array `opts` in `new Renderer(...)`.
   - Guarded `norm(a)` against zero-length cross products (`len > 1e-8`, fallback `[1, 0, 0]`), clamped `resize(w, h)` to finite integers `>= 1`, and wrapped `debugRead` / `readback` in `try/finally` so staging `MAP_READ` buffers are always unmapped and destroyed on rejection.
3. **Prototype-safe preset/URL handling & readback recovery (`demos/proof-of-look/src/main.js`):**
   - Guarded `PRESETS` and `QUALITY` lookups with `Object.hasOwn`, validated `?cam=` (5 finite numbers), `?sun=` (2 finite numbers), and `?w`/`?h` finite positive integers, guarded nullish `e.target?.tagName` in `keydown`, and cleared `r.ambPending = false` on `.catch(...)` in the auto-exposure readback path so a transient readback failure never permanently stalls auto-exposure.
4. **New unit test suite (`demos/proof-of-look/src/meshes.test.mjs`):**
   - Verified `makeTree(0)`, `makeTree(1)`, `makeRock()` stride, finite positions/normals/AO, unit-length normals, in-bounds triangle indices, deterministic repeatability, `NaN`-seed resilience, and `Renderer` / `resolveQualityPreset` prototype-key & nullish-options safety.

## Verification

- `node --check demos/proof-of-look/src/{meshes.js,renderer.js,main.js}`: **0 syntax errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `node --test demos/proof-of-look/src/meshes.test.mjs`: **2/2 PASS (1 suite, `78 ms`)**
