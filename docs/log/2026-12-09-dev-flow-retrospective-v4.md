# Session Log: Quantitative Dev-Flow Retrospective v4 & `#5106` Static Guardrail (`1,280` Commits)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Date:** 2026-12-09 (`UTC 2026-12-09T11:50Z`)
- **Issues:** `Refs #2047, #1844, #5106`
- **Branch:** `antigravity/feat-tools-check-a11y-and-retro-v4` (`origin/main@3d7f622c`)
- **Builds On:** [`docs/log/2026-12-09-dev-flow-retrospective-v3.md`](./2026-12-09-dev-flow-retrospective-v3.md) (`1,057`-commit v3 snapshot at `f12e3201`)

---

## Part 1 — Automated `#5106` Static Guardrail (`tools/check/src/no-aw-ui-hidden.ts`)

Added a fast static gate to `tools/check` (wired into `tools/check/src/cli.ts`) scanning non-test runtime `*.ts` and `*.css` files across `packages/ui/src` and `apps/web/src`:

- **Forbidden selectors:**
  1. **`.aw-ui[hidden]`** — `#5106` overlays must hide via `.aw-ui.aw-clean` / `body:has(.aw-ui.aw-clean)` rather than tying Clean View CSS or keydown guards to `.aw-ui[hidden]`.
  2. **Bare `[aria-modal="true"]` without `:not([hidden])`** — prevents background hidden dialogs from hijacking global shortcuts.
- **Comment-safe scanner (`stripCommentsPreserveStrings`):** Preserves string literals and template literals (where CSS rules and `querySelector(...)` calls live) and exact line numbers while stripping `//` and `/* ... */` comments outside strings/regexes.
- **Zero-disruption rollout (`LEGACY_AW_UI_HIDDEN_ALLOWLIST`):** Currently `0` bare `[aria-modal="true"]` violations exist on `origin/main`, while `13` legacy `.aw-ui[hidden]` matches remain in flight for cleanup (`arch-sightlines/math.ts`, `caves-lighting/boot.ts`, `chord-drive/boot.ts`, `ecology/boot.ts`, `fauna/guide.ts`, `flag-hub/boot.ts`, `lore-decoder/boot.ts`, `overlooks/boot.ts`, `scale-guide/boot.ts`, `scale-guide/overlay.ts`, `survival/boot.ts`, `system-space/boot.ts`, `weather/hud.ts`). Capping each at `1` lets `pnpm check` stay green today, turns green automatically when `#2287` / `#2190` remove them, and rejects any new file or extra occurrence immediately. Bare `[aria-modal="true"]` has **`0` allowlist entries**.
- **Tests:** `tools/check/src/no-aw-ui-hidden.test.ts` (`3/3` PASS, `0` raw `performance.now()`).

---

## Part 2 — Overnight Dev-Flow Retrospective v4 (`f12e3201..origin/main@3d7f622c`)

### 1. Velocity, Stability & Scope Breakdown

Measured directly from git history on `origin/main@3d7f622c` (`2026-12-09T09:10:09Z -> 11:50:01Z`, **`2.66 hours`** since v3):

| Metric | v3 (`f12e3201`) | v4 (`3d7f622c`) | Delta / Rate |
| --- | ---: | ---: | --- |
| **Total commits on `origin/main`** | `1,057` | **`1,280`** | **`+223` commits** in `2.66 h` (**`83.7 merges/hr`**) |
| **24h / 12h commit volume** | `760` (`16Z->09:10Z`) | **`1,058`** (24h) / **`705`** (12h) | Peak hourly (`UTC`): `09Z: 66`, `10Z: 83`, `11Z: 72` |
| **All-time `Revert` commits on `main`** | `0` | **`0`** (`0.0%`) | `1,280` consecutive forward-moving commits behind `?flags=<name>` |
| **`public.ts` barrel adoption (`#1495`)** | `0` | **`83`** | Hand-edited `packages/*/src/index.ts`: **`1`** (`#2101` opt-in itself; `0` manual edits after) |
| **Auto-discovered `render-bridge.ts` (`#1494`)** | `9` | **`15`** | `0` edits to `workers/render.ts`; `1` hardening touch to `workers/render-bridges.ts` (`#2100`) |
| **Zero-import `.wat`/`.wasm` kernels (`<= 4,096 B`)** | `40` | **`68`** (`+28`) | `worldgen: 28`, `render: 14`, `audio: 10`, `sim: 9`, `detmath: 4`, `noise: 2`, `light: 1` (max `4,091 B`) |

**Commit mix across the `223` post-v3 commits:**
- `fix`: **`135`** (`60.5%`, up from `49.6%` in v3 — driven by systematic guard/a11y/parity sweeps; `106` guard/a11y commits touching edge cases & invariants)
- `perf`: **`57`** (`25.6%`, up from `12.8%` in v3 — Metal 3 GPU passes + WAT/WASM + CI test tiering)
- `feat`: **`20`** (`9.0%`)
- `test`: **`5`** (`2.2%`), `docs`: **`5`** (`2.2%`), `chore`: **`1`** (`0.4%`)
- **Top scopes:** `render` (`64`), `web` (`58`), `worldgen` (`30`), `audio` (`24`), `sim` (`10`), `ui` (`8`), `collector` (`3`), `tool-bench` (`2`), `noise` (`2`), `tool-check` (`1`).

### 2. Major Engineering Wins Since v3

1. **`#1495` (`#2101`, `fea022f8`) & `#1494` Eliminated Shared-File Merge Bottlenecks:**
   Opting `packages/{ui,audio,sim,worldgen}` into `public.ts` (`83` files) reduced manual barrel conflicts on `packages/*/src/index.ts` to **`0`** post-migration commits, while `import.meta.glob('../*/render-bridge.ts')` scaled from `9 -> 15` render bridges without touching `workers/render.ts`.
2. **CI Browser Bottleneck Takedown (`#2044`–`#2048`, `#2075`, `#2140`):**
   - `tools/bench/visual/visual.test.ts` (`#2048`): `275.54 s` (`Main #876`) cut via static Vite bundle + pooled page capture + adaptive settle to **`12.06 s`** local (`9/9` files `12.54 s`, `0` skipped baseline checks).
   - `apps/web/src/skeleton/skeleton.browser.test.ts` (`#2075`): `35.18 s` (CI) / `32.80 s` (copy baseline) cut to **`10.32 s`** (`-68.5%`, `3.18x`) and `15.55 s` (`chromium-isolated`, `-36.2%`).
   - `@arcward/render` SwiftShader adoption (`#2044` `resolve`, `#2045` `terrain`/`atmosphere-hifi`/`reflections`, `#2056` `trees`/`clouds`, `#2078`, `#2082`, `#2088`, `#2105`, `#2106`): wired `isSoftwareWebGpuAdapter` + shared `Renderer`/`GPUDevice` fixtures across `16+` browser suites (e.g. `resolve/{pass,rebase}` local `2.16–2.83 s`).
3. **Audio + Render + Worldgen WAT/WASM Wave (`40 -> 68` kernels, `<= 4,096 B`):**
   Zero-import, `trunc_sat`-safe synchronous kernels landed across audio voices (`#2144` `ChimeVoice` `7.80x`, `#2156` `TransitVoice` `3.00x`, `#2165` `SystemSpaceVoice` `2.61–2.81x`, `#2188` `EchoStonesVoice` `1.91x`), `worldgen/lore` (`#2139` `6.17x`), and render packers/cullers.
4. **Apple Metal 3 GPU Budget Recoveries (`#736`):**
   Key passes eliminated `p95` budget overruns (e.g. `Shadows` `hero walk -76.1% p95` and `star sweep -56.5% p95`, moving both `OVER -> PASS`; `CavesLighting` `-20..-60%` via 4-wide SOA batching; `DiggingPass`/`AmbientPass` `-7..-8%` / `-15.7% p95`; `Markings`/`Inscriptions`/`Terminator` `-3..-4.6%`).
5. **`tools/check` Structural Gates (`#2131`, `#2218`, this PR):**
   Automated `wasm-budget`, `no-innerhtml`, `models`, `claims`, and now `no-aw-ui-hidden` inside `cli.ts`, converting recurring audit comments into instant local pre-push failures.

### 3. Recurring Failure Modes & Concrete Recommendations for Paul

1. **Duplicate Catch-Up Hardening (`60.5%` `fix` share, `187` guard logs on `2026-12-09`):**
   - *Observed failure modes:* `.aw-ui[hidden]` regressions (`#2212`, `#2190`), bare `[aria-modal="true"]`, partial-stub DOM `doc.querySelector` crashes, and unguarded `MessagePort` payloads were caught repeatedly in post-hoc audits instead of once at commit time.
   - *Recommendation:* Keep shifting recurring audit rules into `tools/check/src/` (like `no-aw-ui-hidden.ts` here) AND add a shared typed `render-bridge` port-binding / `safeRingKey` helper in `apps/web/src/workers/` so new `?flags=<name>` features inherit hardened `MessagePort` + ring-switch isolation in 3 lines.
2. **Hotkey Collisions Across Parallel Feature Branches:**
   - *Observed failure mode:* Concurrent isolated `?flags=<name>` branches had no compile/check-time view of sibling branches' shortcuts, producing post-hoc swaps (`Shift+B`, `Shift+E`, `Shift+G`, `Shift+O`, `Shift+L` -> canonical `#5539` registry).
   - *Recommendation:* Add a lightweight `tools/check` static hotkey uniqueness check parsing modifier+`Key*` bindings across `apps/web/src/*/boot.ts` & `packages/ui/src/`.
3. **Workflow Queue Contention Still Blocked on Owner Approval (`#2050` / `#2121`):**
   - *Observed bottleneck:* With `83.7 merges/hr`, `main.yml` without `concurrency: { cancel-in-progress: true }` and `pr.yml` running full Playwright on `docs/`-only PRs remain the single highest-leverage latency lever (~`70%` CI runner-minute savings identified in v3 `#2050`), gated only on `.github/workflows/**` review.
4. **TS-vs-WASM Finite-Input Parity Drift (`#2221`, `#2230`):**
   - *Observed failure mode:* Overflow-hardening TS math (e.g. `hypot` vs `sqrt(dx*dx+dz*dz)`) silently diverged from `wat` on normal finite floats until parity sweeps caught it.
   - *Recommendation:* Require a two-tier assertion in every `wasm.test.ts` (strict finite-range `toBe` exactness vs `wat` PLUS extreme `±Infinity`/`NaN` overflow bounds).

---

## Verification

- `pnpm exec biome check tools/check/src/ docs/log/2026-12-09-dev-flow-retrospective-v4.md`: PASS
- `pnpm --filter @arcward/tool-check exec tsc --noEmit -p tsconfig.json`: PASS
- `pnpm --filter @arcward/tool-check test`: PASS (`7/7` files, `47/47` tests, `592ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`)
