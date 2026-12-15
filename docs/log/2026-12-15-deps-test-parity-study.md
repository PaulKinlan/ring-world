# Session Log: Benchmark Native Node Test Feasibility & Map Browser Migration Blockers (#6502)

- **Author:** `[antigravity wave41-builder]`
- **Issue / PR:** `#6502` (`deps-test-parity-study`, Design 73 §6) — Draft PR `#6519`
- **Base commit:** `origin/main@1a2033f6c` (`Node v26.8.2`, `Vitest 5.1.1`, `pnpm v10.28.0`, `darwin-arm64`)
- **Constraint check:** Zero edits to `pnpm-lock.yaml`, `package.json`, or normal `test` scripts; zero Chromium launched (`--browser=none`); zero CDP client or mass rewrite implemented.

---

## 1. Delivered Files (`tools/check/bench/dependency-parity/**`)

1. `tools/check/bench/dependency-parity/blocker-audit.ts`: Read-only static & exercised-behavior analyzer across `apps/`, `packages/`, and `tools/` recalculating test counts, Node transform/mock blockers, `vitest/browser` exercised APIs vs false-positive text matches, standalone Playwright callers (`tools/bench/gpu-checks`, `tools/trace`, `apps/collector/scripts/csp.browser.mjs`), and Linux vs Apple Silicon provisioning details.
2. `tools/check/bench/dependency-parity/compat-shim.mjs` + `node-loader.mjs`: Opt-in, disposable `node:test` + `node:assert/strict` + `module.registerHooks` shim and optional `?raw` / eager `import.meta.glob('*.json')` loader used strictly inside this benchmark.
3. `tools/check/bench/dependency-parity/parity-bench.ts`: Alternated Cold vs Warm benchmark (`--reps=5 --concurrency=1`) collecting wall-clock duration (`process.hrtime.bigint()`), Peak RSS (`/usr/bin/time -l`), pass/fail/skip counts, intentional failure nonzero exit canaries, and unsupported bare `.wgsl?raw` failure probes.
4. `tools/check/bench/dependency-parity/parity.test.mjs`: Deterministic `node:test` verification (`2/2` pass).

---

## 2. Reproduction Commands & Environment

```bash
# Blocker audit (JSON) & parity smoke tests
node tools/check/bench/dependency-parity/blocker-audit.ts
node --test tools/check/bench/dependency-parity/parity.test.mjs

# Alternated Cold/Warm benchmark (Node v26.8.2 vs Vitest 5.1.1, reps=5, concurrency=1)
node tools/check/bench/dependency-parity/parity-bench.ts --reps=5
node tools/check/bench/dependency-parity/parity-bench.ts --reps=5 --json

# Stage 1 off-GPU check
CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none
```

- **Matched concurrency & cache pairing:** `Vitest` (`--maxWorkers=1 --no-file-parallelism`) vs `node:test` (`--test-concurrency=1`), alternated per repetition:
  - **Cold:** Vitest (`ARCWARD_EPHEMERAL_CACHE=1 ARCWARD_VITEST_FS_CACHE=0` + fresh `ARCWARD_CACHE_DIR`) vs `node:test` (`NODE_DISABLE_COMPILE_CACHE=1`).
  - **Warm:** Vitest (`ARCWARD_EPHEMERAL_CACHE=0 ARCWARD_VITEST_FS_CACHE=1` + pre-warmed `fsModuleCache`) vs `node:test` (pre-warmed `NODE_COMPILE_CACHE`).

---

## 3. Step 1 & Step 3 Benchmark Measurements (`reps = 5`, `darwin-arm64`)

| Case & Pass / Fail / Skip | Runner (Mode) | Median (ms) | p95 (ms) | Min–Max (ms) | Median Peak RSS | Max Peak RSS |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| **1. Deterministic math**<br>`packages/detmath/src/basic.test.ts` (`23/0/0`) | Vitest (Cold) | `433.4` | `442.8` | `424.8–442.8` | `161.75 MiB` | `164.52 MiB` |
| Same (`23/0/0`) | `node:test` (Cold) | `171.9` (`2.52x`) | `176.3` | `169.8–176.3` | `85.34 MiB` | `85.69 MiB` |
| Same (`23/0/0`) | Vitest (Warm) | `363.5` | `369.3` | `353.8–369.3` | `149.27 MiB` | `149.53 MiB` |
| Same (`23/0/0`) | `node:test` (Warm) | `129.4` (`2.81x`) | `137.3` | `115.8–137.3` | `55.09 MiB` | `55.52 MiB` |
| **2. Timers & mocks**<br>`packages/obs/src/unclean-exit/watch.test.ts` (`11/0/0`) | Vitest (Cold) | `486.2` | `501.7` | `468.8–501.7` | `176.20 MiB` | `177.28 MiB` |
| Same (`11/0/0`) | `node:test` (Cold) | `186.1` (`2.61x`) | `190.7` | `168.8–190.7` | `94.55 MiB` | `94.66 MiB` |
| Same (`11/0/0`) | Vitest (Warm) | `369.4` | `386.1` | `360.8–386.1` | `149.72 MiB` | `149.81 MiB` |
| Same (`11/0/0`) | `node:test` (Warm) | `138.5` (`2.67x`) | `144.3` | `127.9–144.3` | `53.61 MiB` | `53.83 MiB` |
| **3. Import transforms**<br>`packages/render/src/groundcover/season.test.ts` (`5/0/0`) | Vitest (Cold) | `834.3` | `844.5` | `829.0–844.5` | `233.05 MiB` | `234.45 MiB` |
| Same (`5/0/0`, `+ ?raw & glob hook`) | `node:test` (Cold) | `232.3` (`3.59x`) | `237.0` | `229.4–237.0` | `106.66 MiB` | `107.11 MiB` |
| Same (`5/0/0`) | Vitest (Warm) | `526.6` | `531.0` | `514.8–531.0` | `175.06 MiB` | `176.45 MiB` |
| Same (`5/0/0`, `+ ?raw & glob hook`) | `node:test` (Warm) | `190.0` (`2.77x`) | `191.4` | `181.7–191.4` | `68.00 MiB` | `68.36 MiB` |

- **Intentional Failure Canaries (`expect(2 + 2).toBe(5)`):** Both runners surfaced `1` failure (`0` passed, `1` failed) and exited `1` (`nonzeroExit = true`).
- **Unsupported Transform Probe (bare `node:test`, `ARCWARD_NODE_PARITY_RAW=0`):** Failed immediately (`exitCode = 1`) with `TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".wgsl" for packages/render/src/groundcover/groundcover.wgsl` (and downstream `@arcward/content` hits `TypeError: import.meta.glob is not a function`).
- **Observed `node:test` Shim Parity Gaps:**
  - `node:test` `mock.method` stores `{ arguments: [...] }` objects on a non-configurable `.mock` property, whereas Vitest tests inspect `spy.mock.calls[i][argIdx]` directly (`watch.test.ts:504` required a `Proxy` wrapper).
  - `node:test` `mock.timers` does not expose `vi.getTimerCount()` natively (requires wrapping `setTimeout`/`setInterval`).
  - `packages/audio/src/lifecycle.test.ts` could not run without a `?worker&url` hook because `packages/audio/src/footsteps/start.ts:23` imports `./worklet.ts?worker&url` (`48` imports across `45` source files repo-wide).
  - Transitive imports of `@arcward/content` load `import.meta.glob('...', { eager: true })` at module evaluation time (`87` files across tests + sources).

---

## 4. Recalculated Test & Browser Blocker Inventory (`1a2033f6c`)

### Test Suite Totals (`2,139` test files, `32` `vitest*.config.ts`)
- **Node tests (`*.test.ts`):** `1,669` files
  - Mock/Timer usage: `368` `vi.fn`, `114` `vi.spyOn`, `50` fake-timer files, `214` `vi.stubGlobal`/`vi.stubEnv`, `10` `vi.mock`/`vi.doMock`/`vi.hoisted`, `39` `document.`/`window.` global references.
  - Non-strippable TypeScript & Vite macros: `0` TypeScript `enum` files, `0` constructor parameter properties in tests, **`9` non-test source files** using constructor parameter properties (`apps/collector/src/sidekick-do/runner.ts`, `packages/audio/src/{maglev-transit,shelter-hearth,soaring-wind}/engine.ts`, `packages/render/src/{fauna/modular-atlas,groundcover/terrain-source,terrain/cache}.ts`, `packages/sim/src/ring-repairs/log.ts`, `tools/logs/src/follow.ts`), **`50` test + `179` source** files using `?raw` (`266` total imports), **`45` source** files using `?worker&url` (`48` total imports), **`1`** `?url` source file, **`34` test + `53` source (`87` total)** files using `import.meta.glob`, and **`22` source** files using `import.meta.env`.

### Browser Tests & Playwright Scripts (Text Matches vs Exercised Behavior)
- **`.browser.test.ts` files:** `457` (vs `459` in task spec; `2` deleted in sky-glories consolidation).
  - `vitest/browser` mentions: **`105`** text matches vs **`104`** actual `import ... from 'vitest/browser'` (`1` comment-only match in `packages/ui/src/lazy.browser.test.ts`).
  - Exercised `vitest/browser` APIs: `page.viewport()` (`80` files), `userEvent` (`21` files — strictly `click`, `keyboard`, `tab`, `type`), `commands` (`9` files — `readFile`, `writeFile`), `server` imports (`2` files).
  - **Zero usage** of Playwright-style Vitest assertions: `page.locator`: `0`, `page.getBy*`: `0`, `expect.element`: `0`, `page.screenshot`: `0` (`screenshotFailures: false` in `packages/testkit/src/browser.ts:353`).
  - **Disambiguated false-positive text matches:** `grantPermissions`/`permissions` appears once as a mocked `DOMException` string (`packages/input/src/input.browser.test.ts:1154`, **`0`** Playwright calls); `.evaluate(` appears once as `governor.evaluate()` (`packages/render/src/device/vram.browser.test.ts:127`, **`0`** Playwright `page.evaluate()` calls).
- **`tools/bench/gpu-checks/` (`29` TS files):** `23` text matches and `23` imports of `'playwright'` calling `chromium.launch` + `page.waitForFunction` (`19` `.screenshot()`, `20` WebGPU adapter/flags, `1` `newCDPSession` in `render-core.ts`, `0` tracing, `0` permissions).
- **`tools/trace/` (`10` TS files):** `tools/trace/src/record.ts` uses `playwright` `chromium.launch()` + `newBrowserCDPSession()` (`Tracing.start`, `Tracing.end`, `Tracing.tracingComplete`, `IO.read`).
- **`apps/collector/scripts/csp.browser.mjs` (`1` file):** Already runs directly on `node:test` + Playwright `chromium.launch` + `page.locator` + `page.waitForFunction`.

### Browser Provisioning, Isolation Headers & Worker Lifetimes
- **Isolation headers:** `packages/testkit/src/browser.ts` serves `ISOLATION_HEADERS` (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) when `isolated: true` (`SharedArrayBuffer` requirement).
- **WebSocket / Orchestrator reliability:** `patchVitestBrowserClientConnectTimeout()` patches `@vitest/browser/dist/client.js` at runtime (`60 s -> 90 s` + `registerWS` reconnect guard, `#5412`, `#6417` CLOSED). Open `#6457` hits `30 s` `birpc` server heartbeat loss when Chromium WebGL/SwiftShader stalls (`1,309,604 KiB` RSS across `7` descendants on shared Linux CI VM).
- **Worker lifetimes:** `packages/testkit/src/provider.ts` disables Vitest `prewarm`, enforces cross-process `browser-slots`, bounds `launch` (`20 s`), readiness probe (`15 s`), `openPage` (`30 s`), `close` (`10 s`), and supports shared `ARCWARD_BROWSER_WS_ENDPOINT`.
- **Browser installation & OS flags:** Linux passes `--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan` (+ `--use-vulkan=swiftshader` when `detectLinuxHardwareRenderDevice()` is false); macOS Apple Silicon passes `channel: 'chromium'` (`Chrome for Testing` new headless, NOT stripped `chromium_headless_shell` per `#141`), falling back to `ARCWARD_CHROMIUM`.

---

## 5. Full-Check Extrapolation & Dependency Reachability

- **Installed byte savings (from `#6501` inventory):**
  - Dropping **`vitest` + `@vitest/browser` + `@vitest/browser-playwright` + `playwright`** removes **`35` lockfile snapshots** (`200 -> 165`), **`25.53 MiB` logical / `27.26 MiB` allocated** in worktree `.pnpm`, and **`2` unpatched bundled `ws` copies (`vitest`, `playwright-core`, `#5347`)**.
  - Dropping `vite` is NOT currently reachable without replacing `apps/web` bundling/dev (`vite build` + `?raw` + `?worker&url` + `import.meta.glob` + `import.meta.env`).
- **Full-check extrapolation assumptions & missing hardware data:**
  - Single-file `node:test` startup saved `261–602 ms` cold (`2.5–3.6x`) and `46–65%` Peak RSS vs Vitest on `darwin-arm64`. Extrapolating per-package cold startup across `30` workspace packages yields ~`7.5–15 s` cold overhead savings and eliminates `<cache>/vitest-fs` caching for Node tests.
  - **Assumption / caveat:** Running `1,669` files one subprocess per file under `node --test` would lose process-amortization advantages of Vitest's `forks` (`isolate: false` inside `@arcward/web` / `@arcward/render`), so real wall-clock savings depend on passing all package test files in one `node --test` invocation (or `--test-isolation=none`).
  - **Outstanding missing measurements:** End-to-end `1,669`-file batch run wall-clock and Peak RSS on **Linux x64 CI** (`2–4` vCPU, SwiftShader VM) and full-package Apple Silicon runs were not measured directly in this single-case study.

---

## 6. Per-Tool Recommendations (Design 73 §6 RFC — Awaiting Owner Approval)

| Tool / Stack | Recommendation | Rationale & Unblocked Deps | Rollback Path |
| --- | --- | --- | --- |
| **`vitest`** (for pure-TS Node tests) | **`INVESTIGATE` (Pilot Layer 0–3 first; do NOT mass-migrate yet)** | `2.5–3.6x` faster startup + `46–65%` lower RSS on Layer 0–1; blocked on full-repo removal by `87` `import.meta.glob`, `48` `?worker&url`, `266` `?raw`, `10` `vi.mock`, `39` DOM-global files, `9` ctor-prop source files, and missing Linux CI multi-file batch benchmarks. | Keep `vitest` pinned in `package.json`; pilot packages revert `"test:node": "vitest run"`. |
| **`@vitest/browser` + `@vitest/browser-playwright`** | **`INVESTIGATE` (High payoff once Vite+CDP harness & provisioning exist)** | Zero `locator`/`getBy*`/`expect.element`/`screenshot` calls across all `457` files (`viewport`, `4` `userEvent` ops, `readFile`/`writeFile` only); eliminates the `@vitest/browser` iframe WebSocket / `birpc` flake surface (`#5412`, `#6417`, `#6457`). Unlocks removing `@vitest/browser*` only alongside `playwright` or `vitest`. | Keep `@vitest/browser*` pinned and `browserTest()` intact until parity is proven across all `457` browser tests. |
| **`playwright`** (`bench`, `trace`, `csp`) & Chromium provisioning | **`KEEP` today** | `tools/trace` already uses CDP (`newBrowserCDPSession`), and `tools/bench/gpu-checks` uses simple `launch`/`waitForFunction`/`screenshot`, but Playwright currently owns cross-platform Chromium installation (`channel: 'chromium'` on macOS + Linux install). Remove only after an approved Chrome for Testing provisioner + CDP helpers exist. | Restore `"playwright": "1.65.1"` in `package.json` and run `pnpm install --frozen-lockfile`. |
| **`vite`** | **`KEEP`** | Required by `apps/web` `build`, dev server, `?raw`, `?worker&url`, `import.meta.glob`, and `import.meta.env`. `vite` accounts for `44` shared snapshots (`29.75 MiB`) that stay required regardless of test runner choice. | No removal planned (`package.json` unchanged). |

**Next gate:** Present this evidence to Paul Kinlan before opening any Tier 3 migration tasks or modifying default test runners.
