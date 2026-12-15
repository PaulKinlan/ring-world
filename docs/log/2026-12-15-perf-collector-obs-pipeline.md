# 2026-12-15 — `/_/obs` telemetry ingestion, privacy scrubbing & D1 SQL prep optimization (`#6654`, `Refs #5376, #5374`)

## Scope & selection

Profiled `apps/collector/src/mcp-worldgen.bench.ts` and `apps/collector/src/edge-router.bench.ts` on `origin/main@ddce07843` (`0` Chromium, pure Node):

- Inside `mcp-worldgen.bench.ts`, `render_topo_card` (`3.04–3.50 ms`) and `sample_local_grid` (`0.86–2.27 ms`) were already optimized inside `apps/collector/src/mcp/{local-grid,topo-card}.ts` (`#6137`); >95% of their remaining CPU executes inside `@arcward/worldgen` `groundAndWaterAt`.
- Inside `apps/collector/**`, the highest-CPU remaining edge Worker hot path in `edge-router.bench.ts` was **`/_/obs`** (`apps/collector/src/routes/obs.ts`, `apps/collector/src/lib/privacy.ts`, `apps/collector/src/lib/validate.ts`, `apps/collector/src/lib/body.ts`), which fires every 10 s per live player in production:
  - `500 events`: `p50 = 0.525 ms`, `p99 = 0.675 ms`, `1,874 ops/s` (of which native `JSON.parse` is `~0.122 ms` and JS validation + scrubbing + D1 prep was `~0.403 ms`).
  - `100 events`: `p50 = 0.125 ms`, `p99 = 0.211 ms`, `7,879 ops/s`; `handleObs` end-to-end HTTP `p50 = 0.134 ms`, `p99 = 0.216 ms`, `7,331 ops/s`.

## Changes (pure TS, `0 B` WASM, `workerd`-native, Design 70)

1. **`apps/collector/src/lib/privacy.ts`** (`366 <= 600` LOC):
   - Hoisted module-level compiled regexes (`EMAIL_RE`, `QUERY_IN_TEXT_RE`, `URL_IN_TEXT_RE`, `TRAILING_POS_RE`, `URL_KEY_RE`, `SCHEME_PREFIX_RE`, `SEED_ADDR_RE`, `UA_RULES`) and `UTF8_ENCODER`, eliminating per-call `new RegExp` / `new TextEncoder` allocations.
   - Added bit-exact synchronous `scrubFreeTextSync` & `scrubJsonValueSync` (preserving existing `async` `scrubPageUrl`/`scrubFreeText`/`scrubJsonValue` signatures for backwards compatibility) with a clean-string fast path (`!includes('://')` / `!includes('?')` / `!includes('@')` / `!includes('%')`) and `for..in` + `Object.hasOwn` traversal (zero `Object.entries` tuple arrays or Promise allocations).
   - Added `isCleanScrubbedJson` proving a plain JSON object has zero dirty leaves, zero URL-shaped keys, `<= 256` keys/items, keys `<= 128` chars, and depth `< 8`, allowing `JSON.stringify` directly on V8's fast hidden-class object without allocating dictionary-mode `Object.create(null)` clones.
2. **`apps/collector/src/routes/obs.ts`** (`577 <= 600` LOC) + **`apps/collector/src/routes/obs-sql.ts`** (`141 <= 600` LOC, new):
   - Deferred `crypto.randomUUID()` into D1 row creation branches only (eliminating `75%` of CSPRNG UUID syscalls on 500-event `prod` batches where `span`/`hist`/`count` route to Analytics Engine).
   - Added `isShortAsciiIndex` (`<= 32` UTF-16 code units unconditionally `<= 96` UTF-8 bytes, or `<= 96` ASCII chars) to avoid per-point `Promise` + `TextEncoder.encode()` allocations in `analyticsIndex`.
   - Added `text.length * 3 <= max` UTF-8 fast path in `tryBoundedJson` before calling `TextEncoder.encode()`.
   - Hoisted loop-invariant `gpuClass(ctx.gpu)` once per batch, used monomorphic row literals instead of `{ ...base }` spreads, fused `hasStackError` + automated-event detection into one pass in `handleObs`, and avoided redundant `isAutomatedOrSoftwareGpuBatch` scans when `opts.automated` is provided.
   - Extracted `insertStatement` into `obs-sql.ts` with pre-validated canonical SQL templates for all 5 tables (`events`, `spans`, `counts`, `hists`, `errors` with `ON CONFLICT(fingerprint)`), preserving strict identifier & prototype-pollution validation on any non-canonical row.
3. **`apps/collector/src/lib/validate.ts`** (`172 <= 600` LOC) + **`apps/collector/src/lib/body.ts`** (`105 <= 600` LOC):
   - Unrolled `ctx` and `hist` field checks (zero temporary key arrays), eliminated duplicate `\0` + control-char double-scans, added fast literal thread & non-blank checks (`isValidThread`, `isNonBlank`), reused a module-level `TextDecoder` in `readLimited`, and returned single-chunk bodies without an extra `Uint8Array` copy in `readLimitedBytes`.
4. **`apps/collector/src/routes/obs-perf.test.ts`** (`205 <= 600` LOC, new):
   - Verified bit-exact parity across clean, email, percent-encoded email, URL, stack-frame, URL-keyed, deep/wide, and custom-prototype payloads; exact 96-byte & 4096-byte multibyte UTF-8 boundaries; canonical & poisoned SQL column rejection; automated-session detection; and single/multi-chunk `readLimited`.

## Measurements (`pnpm --filter @arcward/collector bench`, pure Node, `0` Chromium)

| Benchmark (`edge-router.bench.ts`) | Baseline (`origin/main@ddce07843`) | After (`#6654`) | Speedup (Throughput / p99) |
| --- | --- | --- | --- |
| `/_/obs validate+scrub+D1 prep (10 events)` | `p50=0.026ms`, `p99=0.039ms`, `38,719 ops/s` | **`p50=0.018ms`, `p99=0.025ms`, `54,411 ops/s`** | **`1.41x` ops / `1.56x` p99** |
| `/_/obs validate+scrub+D1 prep (100 events)` | `p50=0.125ms`, `p99=0.211ms`, `7,879 ops/s` | **`p50=0.062ms`, `p99=0.074ms`, `16,003 ops/s`** | **`2.03x` ops / `2.85x` p99** |
| `/_/obs validate+scrub+D1 prep (500 events)` | `p50=0.525ms`, `p99=0.675ms`, `1,874 ops/s` | **`p50=0.256ms`, `p99=0.386ms`, `3,935 ops/s`** | **`2.10x` ops / `2.05x` p50 (`~3.1x` non-`JSON.parse` JS)** |
| `handleObs HTTP end-to-end (100 events)` | `p50=0.134ms`, `p99=0.216ms`, `7,331 ops/s` | **`p50=0.074ms`, `p99=0.089ms`, `13,593 ops/s`** | **`1.85x` ops / `2.42x` p99** |

- **Design 70 accounting:** `PURE_TS_WINS` (`0 B` WASM added, `0` new 3P deps, `workerd`-native, `crypto.subtle` WebCrypto preserved for SHA-256).

## Verification

- `pnpm --filter @arcward/collector exec vitest run src/routes/obs.test.ts src/routes/obs-perf.test.ts src/routes/reports.test.ts src/lib/lib.test.ts src/lib/validate.test.ts src/sourcemaps/sourcemaps.test.ts`: `6/6` files passed.
- Stage-1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): passed uncached on `7f4100f0c` in `39 s` (`24/24` repo checks, `@arcward/collector` lint `245` clean `0` warnings / typecheck / build / `test:node` `88/88` files / `633/633` tests, `bundle-budget: passed`, `0` Chromium).
- Stage-2 full browser check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`): passed uncached on `f94d3e16a` in `38 s` (`24/24` repo checks, `5/5` affected tasks incl. `@arcward/collector:test:node` `88/88` / `633/633`, `bundle-budget: passed`, `@arcward/collector:test:browser` `1/1` in `3.2 s` / `2/2` tasks in `7.1 s`, `0` reruns).
