# Session Log: Quantitative Dev-Flow Retrospective v2 (`864` Commits, M0 -> M6 Swarm Scale)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09 (UTC `2026-12-09T06:54Z`)
- **Snapshot:** `origin/main@6847c922` (measured directly from local `git log origin/main`, `0` GitHub API polling)
- **Builds On:** [`docs/log/2026-12-09-dev-flow-retrospective.md`](./2026-12-09-dev-flow-retrospective.md) (150-PR audit at `05:05Z`)
- **Follow-up Issues & Questions:** `#1494`, `#1495`, `#1496`, [`docs/questions/2026-12-09-dev-flow-speedups.md`](../questions/2026-12-09-dev-flow-speedups.md)

## 1. Repository & Swarm Velocity (`git log origin/main`)

| Metric | Value (`origin/main@6847c922`) | Observation |
| --- | --- | --- |
| **Total commits on `main`** | **`864`** (`+575,903` / `-28,138` lines) | Full M0 -> M6 trajectory |
| **Reverts on `main`** | **`0`** (`0.0%`) | Forward-fix discipline via `?flags=` isolation and fast follow-up PRs held `main` stable |
| **Commit type mix** | `fix`: **`260` (`30.1%`)**, `feat`: **`182` (`21.1%`)**, `perf`: **`86` (`10.0%`)**, `docs`: **`53`**, `chore/ci`: **`12`** | Heavy focus on hardening, dynamic TAA resolution, and WAT/WASM perf passes |
| **Recent peak surge (`04:00Z -> 06:53Z`)** | `04Z`: **`24`** -> `05Z`: **`86`** -> `06Z`: **`99+`** (**`209` merges in < 3h**) | Multi-agent `?flags=<name>` sharding scaled cleanly near ~100 merges/hour |
| **Pass / lifecycle / TAA dynres fixes** | **`71` commits** (`craft|dynres|retire|pipeline|coalesc`) | TAA internal-target sizing, async `#initToken` races (`#1251`), deferred buffer retirement |
| **Main-red fix commits** | **`2` explicit `main-red` fixes** across `864` commits | Rule-9 `measureBudget` (`10x` ceiling) + pre-merge CI validation kept `main` nearly spotless |

## 2. File Contention Hotspots: Why Auto-Discovery Works (`0` vs `14` Conflicts)

Comparing commits touching public entrypoints during the high-throughput window (`2026-12-09T04:00Z` -> `06:53Z`, `209` merges) proves that folder-scan auto-discovery nearly eliminates rebase churn:

| File / Pattern | Touches Since `04:00Z` | Total Touches | Pattern |
| --- | --- | --- | --- |
| `packages/render/src/index.ts` | **`0`** | `6` | `import.meta.glob` pass discovery (`discoverPasses`) |
| `packages/core/src/messages.ts` | **`0`** | `14` | Zero `packages/core` changes via private `MessagePort` bridges (`#1494` generalizes) |
| `packages/core/src/ring-spec.ts` | **`0`** | `2` | Isolated ring-spec contract |
| `packages/ui/src/index.ts` | **`14`** | `27` | Manual alphabetical barrel re-exports -> frequent multi-PR merge conflicts |
| `packages/sim/src/index.ts` | **`13`** | `27` | Manual alphabetical barrel re-exports |
| `packages/audio/src/index.ts` | **`7`** | `12` | Manual alphabetical barrel re-exports |
| `packages/worldgen/src/index.ts` | **`5`** | `20` | Manual barrel re-exports |
| `packages/ui/src/mount.browser.test.ts` | **`7`** (`0` new after `#1117`!) | `26` | Dynamic `discoverPanels()` eliminated manual panel array conflicts |
| `apps/web/src/workers/render.ts` | **`4`** | `9` | Manual `Promise.all` + `attach*RenderBridge` chain per flag (`#1494`) |

**Key Lesson:** After `#1117` replaced the hardcoded test list in `mount.browser.test.ts` with `discoverPanels()`, contention there vanished. Meanwhile `packages/{ui,sim,audio,worldgen}/src/index.ts` (`39` combined touches since `04:00Z`) and `apps/web/src/workers/render.ts` (`4` touches) remained the #1 cause of dirty PR rebases (`dirty` -> merge `origin/main` -> re-run CI -> reset 15-min review clock). Generating or globbing feature entrypoints (`#1495`) and worker render bridges (`#1494`) eliminates that tax.

## 3. Process & Infrastructure Lessons (`04:00Z -> 06:53Z`)

1. **GraphQL Secondary Rate Limits -> Lean Single-Shot REST (`gh api`):**
   - Multiple swarm agents sharing one GitHub user login exhausted GraphQL secondary limits during repeated `gh pr view` / `gh pr merge` checks (`PR` queue & coordinator sweeps). Switching PR status, labels, check-runs, and squash merges to targeted REST endpoints (`gh api`) plus banning polling loops in favor of `15m` scheduled cutoffs preserved REST budget cleanly (~`4,150+` down to `1,110/5,000` at peak ~100 PR/hr throughput).
2. **Isolated Local-Mirror Parallel Staging (`mirror.ts` in Draft PRs):**
   - Instead of idling `apps/web/src/<flag>/` builders while upstream `@arcward/sim`, `@arcward/render`, and `@arcward/ui` PRs waited out `15m` cutoffs, agents staged `apps/web` integrations as **Draft PRs** with small self-contained `mirror.ts` files matching the posted contracts (`transit`, `lore-decoder`, `fauna`, `survival`, `a11y-settings`, `building`, `flag-hub`, `system-space`, `gear`), then deleted `mirror.ts` in one clean diff upon upstream merge. Zero broken `main` builds, near-zero wall-clock idle time between layers.
3. **Serialized Mac GPU / Chromium FIFO Lock:**
   - Explicit board FIFO (`Taking Mac GPU / Chromium lock` -> `**Mac GPU / Chromium lock is FREE!**`) allowed 6+ agents to share one local Apple Metal 3 Chromium instance for real WebGPU `chromium-isolated`, AudioWorklet, and PNG reference captures (`~1–7 s` per run) without GPU contention or OOM crashes.
4. **Hardware Metal 3 vs CI SwiftShader Software Mismatch (`#1405` v2, `#1251`):**
   - Apple Metal 3 renders full `1080p`/`1440p` WebGPU passes at `0.03–0.38 ms/frame`, masking `60,000 ms` Vitest timeouts on CI SwiftShader runners when multi-tier loops nest high frame counts inside GPU readbacks. Shared software-adapter tier scaling (`#1496`) keeps CI under `3 s` while keeping full Metal 3 resolution coverage.
   - Pre-`#1152` `src/craft/pass.browser.test.ts:283` async `#initPasses` race (`#1251`, fixed in `#1274`) caused ~15 otherwise-clean PRs to fail `render-test` until `origin/main` was merged in.
5. **WAT/WASM (`<= 4,096 B`) ROI (`14` Commits, `11+` Merged):**
   - Compact hand-written `.wat`/`.wasm` kernels (`1.1 KB – 3.5 KB`, synchronous `new WebAssembly.Module`, zero host imports or minimal trig imports, `workerd`-safe TS fallbacks, `0`-ULP/bit-exact tests) delivered consistent **`2x – 16x` CPU speedups** across `noise`, `render/digging`, and `worldgen/{terrain,overview,plants,water,ecology,weather,caves,fauna,overview-plants}` (plus `features` `12.8x–16.0x` and `sim/thermals` `2.6x` queued).

## 4. Concrete Action Items Opened

- **`#1494`** `[tooling]` Auto-discover render-worker `MessagePort` bridges in `apps/web/src/workers/render.ts` via `import.meta.glob`.
- **`#1495`** `[tooling]` Eliminate barrel `src/index.ts` merge conflicts in `sim`, `ui`, `audio`, and `worldgen`.
- **`#1496`** `[ci]` Add shared `isSoftwareWebGpuAdapter` guard in `@arcward/render` browser test harness to prevent SwiftShader `60s` timeouts.
