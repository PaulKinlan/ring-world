# M3/M5 Web Digging Option B Glass Guard, Salvage-Yield Bridge & Capture-Phase Escape Guard (`apps/web/src/digging/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m3-m5-web-digging-v2`
- **Refs:** `#1329`, `#331`, `#2219` (M3/M5 Web Digging v2 `#4823`)

## What Changed
1. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Glass-Hull Excavation Guard (`apps/web/src/digging/excavation-bridge.ts`, `boot.ts`):**
   - Added `resolveWebDigOptionBBandPairs` & `isWebDigPosOnOptionBWindow` (including angular brush-radius clearance) wired into both `applyOp` and `digAtView`, cleanly refusing excavation over transparent O'Neill window strips with clear ARIA status feedback (`"Cannot excavate O'Neill Option B glass window strip."`) and `obs.count('dig.web.option_b_blocked', 1)`.
2. **M5 Salvage-Yield Event Bridge (`excavation-bridge.ts`, `boot.ts`):**
   - Added `DIG_SALVAGE_YIELD_EVENT = 'arcward:dig-salvage-yield'`, `classifyWebDigStratum`, `evaluateWebDigSalvageYield`, and additive `DiggingController.getLastSalvageYield()` emitting deterministic depth/generator/condition-scaled yields (`soil | calcite | basalt | builder-alloy`) per `dig` op for `?flags=survival` & `?flags=building`, cleared cleanly on ring swap and `stop()`.
3. **Capture-Phase `Escape` Guard (`excavation-bridge.ts`, `boot.ts`):**
   - Added `shouldCloseDiggingOnEscape` & capture-phase `Escape` listener closing the digging HUD panel while strictly respecting `<input>`, `[role="searchbox"]`, `body.aw-clean` / `html.aw-clean`, IME, modifiers, and open `<dialog open>`, plus clean listener removal in `stop()`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `biome check apps/web/src/digging/`: **PASS (`7` files, `0` issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/digging/`, `src/skeleton/bundle-diet.test.ts`): **PASS (`4/4` files, `15/15` tests, `910 ms`)**
  - `evaluateWebDigSalvageYield`: **`0.053 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `digAtView + fillPaddedChunk sync`: **`0.154 ms`**, `syncChunks(4x 18^3)`: **`0.0126 ms`**
- `vite build apps/web`: **PASS**
