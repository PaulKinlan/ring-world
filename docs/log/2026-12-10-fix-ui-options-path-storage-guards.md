# 2026-12-10 — `@arcward/ui` Options Modal Protocol-Relative Path, Prototype-Key, Storage-Size & Finite-Audio Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ui-options-path-storage-guards`
- **Scope:** `packages/ui/src/panels/options/{types.ts,panel.test.ts}`

## What changed

1. **Open-redirect & repeated-flag hardening (`packages/ui/src/panels/options/types.ts`):**
   - Hardened `buildOptionsFlagPath` to reject protocol-relative paths (`//evil.example/...`) and non-string path/search/flag inputs, merge repeated `?flags=...&flags=...` query parameters via `params.getAll('flags')`, strip case-insensitive `no-<flag>` / `-<flag>` opt-outs, and validate flag tokens against `/^[a-z0-9-]+$/`.
2. **Storage DoS cap, prototype-key safety & finite-gain clamping (`packages/ui/src/panels/options/types.ts`):**
   - Added `MAX_OPTIONS_STORAGE_BYTES = 16 * 1024` payload cap in `loadOptionsSettings` before `JSON.parse` and validated `fallbackQuality`.
   - Updated `normalizeOptionsSettings` to read all fields via `Object.hasOwn` and guard nullish/array `fallback`.
   - Clamped `masterVolume`, `effectsVolume`, and `lookSensitivity` via `clampGain` / `clampLookSensitivity` inside `applyOptionsAudioToDirector` and `applyOptionsToRuntime` so non-finite settings never reach `AudioDirector` or DOM attributes.

## Verification & measurements

- `./node_modules/.bin/biome check packages/ui/src/panels/options/` — `5` files, `0` errors
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `56/56` files, `243/243 PASS` (`1.35 s`)
