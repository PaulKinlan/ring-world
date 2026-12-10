# 2026-12-10 — Gegenschein Polish (`?flags=gegenschein`, order 323)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-gegenschein-polish`
- **Scope:** `packages/render/src/gegenschein/{model.ts,gegenschein.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## What Changed
1. **`model.ts`:**
   - Exported `MutableGegenscheinPackResult` and overflow-safe `wrapGegenscheinAbsS(pos, circM)` (modular `TILE_BASE_M` wrapping finite at `ts0 = 1e305`), replacing `absS(view)`.
   - Added optional `resultOut?: MutableGegenscheinPackResult` to `packGegenscheinInto(...)` so `GegenscheinPass.encode()` allocates zero heap objects per frame.
2. **`gegenschein.wgsl`:**
   - Replaced bare `normalize(in.rawRay)` with finite `rayLenSq > 1e-10` + `inverseSqrt(rayLenSq)` guard.
   - Added Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampGegenscheinHdr(rgb, maxHdr)` (zero self-equality checks) and ordered `>= 0.0` clamps on `gg.antiDir.w` (`strength`) and `gg.eclPerp.w` (`maxHdr`).
3. **`pass.ts`:**
   - Added generation-guarded `shader-f16 -> f32` pipeline compile fallback and post-`createBuffer` `#initToken` guard in `init()`.
   - Moved `this.#layout` validation before `writeBuffer`, reused `#packResult` in `encode()`, added zero-alloc bit-exact `Uint32Array` uniform upload deduplication (`#uniformBits`/`#uploadedUniformBits` + `#hasUploadedUniforms`, `lastUploadedBytes === 0` steady-state under `reducedMotion`), and exposed `lastUsedF16` & `lastUploadedBytes` (reset cleanly in `init()`/`destroy()`/`encode()`).

## Verification
- `./node_modules/.bin/biome check packages/render/src/gegenschein/`: 5 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/render --project node src/gegenschein/pass.test.ts src/frame/passes.test.ts`: 2/2 files, 9/9 PASS (`1.52 s`, `packGegenscheinInto normalised = 0.02246 ms/frame` vs `0.05 ms` real budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/gegenschein/pass.browser.test.ts` (real Apple Metal 3): 1/1 file, 2/2 PASS (`492 ms`, `1080p high frame: ms=6.5800 norm=6.5800 f16=true software=false`, `0` GPU validation errors, `lastUploadedBytes === 0`, `lastUsedF16 === true`)
