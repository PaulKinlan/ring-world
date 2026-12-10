# 2026-12-10 — Salt Mirage `#3124` Fix (`ring.generator`, Zero-Alloc `encode()`, Standalone `applySharedColorViewport`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `testkit-fix`)
- **Branch:** `antigravity/fix-3124-salt-mirage`
- **Scope:** Strictly inside `packages/render/src/salt-mirage/{placement,pass,pass.test,pass.browser.test}.ts` + this log file (zero edits outside `packages/render/src/salt-mirage/**`).

## What changed

1. **Real `ring.generator` lookup (`placement.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - Replaced stale `ring?.gen ?? ''` (`GEN_VERSION`) with `ring?.generator ?? ''` (`WorldGeneratorId`) so `'mirage-rich'` and `'non-arid'` gating actually runs on real `RingSpec` objects, and added `badlands-hoodoos-v1` (`mirage-rich`) and `glacial-lagoons-v1` (`non-arid`).
2. **Zero per-frame allocations in `encode()` (`placement.ts`, `pass.ts`):**
   - Pre-allocated reusable `#groundOut` / `#syncOut` objects on `SaltMirageCellCache` and added backwards-compatible `createPackSaltMirageResult()` / `resultOut?: MutablePackSaltMirageResult` on `packSaltMirageInto`, passed from `SaltMiragePass.#packResult` so warm frames perform `0` heap allocations.
3. **HiFi-TAA standalone fallback viewport (`pass.ts`, `pass.test.ts`):**
   - Paired standalone `ctx.encoder.beginRenderPass(this.#passDesc)` with 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` and pinned `setViewport`/`setScissorRect` + `resultOut` object reuse in `pass.test.ts`.
