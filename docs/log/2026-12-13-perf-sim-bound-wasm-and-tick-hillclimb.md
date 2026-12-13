# Log: Bounded Sim WASM Memories & `stepWorld` Player Hill-Climb (`#5831`, Wave 42)

- **Date:** 2026-12-13
- **Contributor:** `[antigravity gemini-4-hydrogen]`
- **Issue:** `#5831` (`Closes #5831`)
- **Files owned & touched:**
  - `packages/sim/src/system-space/wasm/{space-kernel.wat,space-kernel.wasm,bytes.ts}`
  - `packages/sim/src/craft/wasm/{craft-kernel.wat,craft-kernel.wasm,bytes.ts}`
  - `packages/sim/src/craft/chord/wasm/{chord-kernel.wat,chord-kernel.wasm,bytes.ts}`
  - `packages/sim/src/weather-terminator/wasm/{terminator-kernel.wat,terminator-kernel.wasm,bytes.ts}`
  - `packages/sim/src/transit/wasm/{transit-kernel.wat,transit-kernel.wasm,bytes.ts}`
  - `packages/sim/src/replay/wasm/{codec-kernel.wat,codec-kernel.wasm,bytes.ts}` + `packages/sim/src/replay/wasm.test.ts`
  - `packages/sim/src/building/wasm/{building-kernel.wat,building-kernel.wasm,bytes.ts}`
  - `packages/sim/src/player/capsule.ts` + `packages/sim/src/player/capsule.test.ts`
  - `docs/log/2026-12-13-perf-sim-bound-wasm-and-tick-hillclimb.md`

## 1. Bounded WASM Linear Memories (`7 -> 0` Unbounded in `packages/sim`)

Every `.wat` module was recompiled via `wat2wasm` (`build.ts` + `build.ts --check`), verified `<= 4,096` bytes, and verified for bit-exact parity (`7/7` suites, `31/31` tests):

| Module | WAT File | Before | After | Binary Size |
| --- | --- | --- | --- | ---: |
| `system-space` | `packages/sim/src/system-space/wasm/space-kernel.wat` | `(memory (export "mem") 1)` (unbounded / `4 GiB` max) | `(memory (export "mem") 1 1)` (`64 KiB` fixed) | `4,069 B` |
| `craft` | `packages/sim/src/craft/wasm/craft-kernel.wat` | `(memory (export "mem") 1)` (unbounded) | `(memory (export "mem") 1 1)` (`64 KiB` fixed) | `3,727 B` |
| `craft/chord` | `packages/sim/src/craft/chord/wasm/chord-kernel.wat` | `(memory (export "mem") 1)` (unbounded) | `(memory (export "mem") 1 1)` (`64 KiB` fixed) | `3,242 B` |
| `weather-terminator` | `packages/sim/src/weather-terminator/wasm/terminator-kernel.wat` | `(memory (export "mem") 2)` (unbounded) | `(memory (export "mem") 2 2)` (`128 KiB` fixed) | `4,044 B` |
| `transit` | `packages/sim/src/transit/wasm/transit-kernel.wat` | `(memory (export "mem") 3)` (unbounded) | `(memory (export "mem") 3 3)` (`192 KiB` fixed) | `3,105 B` |
| `replay` | `packages/sim/src/replay/wasm/codec-kernel.wat` | `(memory (export "mem") 8)` (unbounded `mem.grow`) | `(memory (export "mem") 8 64)` (`512 KiB` init, `4 MiB` max; covers `MAX_REPLAY_BUFFER_CAPACITY = 108,000` ticks) | `2,008 B` |
| `building` | `packages/sim/src/building/wasm/building-kernel.wat` | `(memory (export "mem") 1)` (unbounded) | `(memory (export "mem") 1 1)` (`64 KiB` fixed) | `1,123 B` |

Remaining unbounded `(memory ...)` declarations in `packages/sim/**/*.wat`: **`0`**.

## 2. `stepWorld` / `player` Tick Profile & Hill-Climb (`packages/sim/src/player/capsule.ts`)

- **Profile root cause:** Reproducing the M3 hardware-matrix `stepWorld` workload (`amber-hollow` `great`, M3 flags ON, `{ ts0: 1, s: 12, u: 18.36, h: 48 }`, `600` running ticks) showed `player.tick` calling `ground.sweepCapsule(...)` **5 times per tick** when sliding against steep slopes (`nh < MIN_WALKABLE_NORMAL_H`): 4 consecutive slide iterations hitting the same concave slope within `<= 1.67 mm` (`dot(n_cur, n_prev) > 0.999`) plus a redundant post-move `curH - 0.02` steep probe at the identical contact point.
- **Optimization (`recordSlideChatter` + redundant steep-probe skip in `capsule.ts`):**
  - Breaks out of the slide loop cleanly on the second consecutive micro-displacement hit (`movedSq <= 4e-8` or `nh < MIN_WALKABLE_NORMAL_H && movedSq <= 1e-5`) against the same normal (`dot > 0.999`), preserving multi-wall corner sliding (`dot <= 0.999`) and all walkable slope paths (`nh >= MIN_WALKABLE_NORMAL_H`).
  - Skips the redundant `curH - 0.02` post-move probe when the slide loop already ended on an unwalkable steep slope within `2 mm` (`<= 2e-3 m`).
- **Paired ABBA Benchmark (`B1 -> A1 -> A2 -> B2`, Vite SSR `amber-hollow` `simDefault`, `400` isolated `player.tick` iterations after `780` running ticks):**
  - **Before (`A1`, `A2`):** `879.33 µs`, `883.94 µs` (mean **`881.64 µs`**, `5` `sweepCapsule` calls/tick)
  - **After (`B1`, `B2`):** `413.35 µs`, `379.08 µs` (mean **`396.22 µs`**, `2` `sweepCapsule` calls/tick)
  - **Improvement:** **`-485.42 µs/tick` (`-55.1%`, `2.23x` faster)**
- **Test Verification:** `capsule.test.ts` (`18/18`), all `src/player/` (`73/73`), `replay/wasm.test.ts` (`7/7`), plus full `pnpm check --strict` recorded on the PR head.
