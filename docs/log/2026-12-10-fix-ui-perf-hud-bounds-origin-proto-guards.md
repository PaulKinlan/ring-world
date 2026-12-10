# 2026-12-10 — fix(ui/perf-hud): cap FrameRing capacity & Float32 overflow, bound MetricStore keys & guard own-property quality / http(s) origins

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Performance HUD (`packages/ui/src/panels/perf-hud/`):

1. **Unbounded `FrameRing` allocation & Float32 overflow (`frames.ts`):**
   - `new FrameRing(1e12)` attempted a multi-terabyte `Float32Array` allocation (`RangeError` / OOM).
   - `FrameRing.push(1e39)` accepted finite float64 values above Float32 max (`3.4e38`), silently storing `Infinity` and poisoning `stats().mean` / `stats().max`.
2. **Unbounded `MetricStore` cardinality, prototype-chain quality read & non-`http(s)` origin (`metrics.ts`):**
   - `MetricStore.hists` and `MetricStore.counts` accepted arbitrary distinct metric keys without a cap.
   - `quality.start` / `quality.scale` / `quality.refresh` events read `d.quality ?? d.tier` without `Object.hasOwn` or control-char sanitization.
   - `resolveSnapshotUrl` accepted non-`http(s)` origins (e.g., `javascript:`) and did not guard nullish `state.address`, and `buildPerfSnapshot` accepted negative `jsHeapBytes`.
3. **Malformed `UiQualityInfo` handling (`quality.ts`):**
   - `formatBackingResolution` did not reject arrays or non-string `quality` fields and did not strip control characters.

## What was changed

- `packages/ui/src/panels/perf-hud/frames.ts`: exported `MAX_FRAME_RING_CAPACITY = 65_536`, capped `capacity`, and rejected `ms > 3.4e38` in `push()`.
- `packages/ui/src/panels/perf-hud/metrics.ts`: exported `MAX_METRIC_STORE_ENTRIES = 512`, capped new keys in `hists`/`counts` while allowing updates to existing keys, enforced `Object.hasOwn` + control-char/length sanitization on quality labels, restricted `resolveSnapshotUrl` to `http:`/`https:` origins with nullish `state.address` fallback, and required `jsHeapBytes >= 0`.
- `packages/ui/src/panels/perf-hud/quality.ts`: rejected arrays, stripped C0/C1/DEL control chars, capped length, and degraded gracefully on missing/non-string `quality`.
- `packages/ui/src/panels/perf-hud/{quality,metrics}.test.ts`: added unit regression tests covering all guards.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/perf-hud/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/perf-hud/panel.browser.test.ts`: real Chromium PASS.
