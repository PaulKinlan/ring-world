# 2026-12-16 — Split `post/bloom.ts` into cohesive submodules (#6996, Refs #5374)

## Summary

Modularized `packages/render/src/post/bloom.ts` from `1,211` LOC down to `368` LOC and graduated `"packages/render/src/post/bloom.ts": 1211` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,211` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/post/bloom.ts` (`368` LOC): `BloomPyramid` public facade delegating cleanly with zero per-frame allocations (`initPipelines`, `ensure`, `prepare`, `prepareFromQuarterSeed`, `waitForPendingPipelines`, `encodeGateIntoPass`, `encodeDispatchesIntoPass`, `encodeIntoPass`, `encode`, `releaseTargets`, `destroy`) and preserving all 14 value/function exports + 2 type exports.
- `packages/render/src/post/bloom-shaders.ts` (`231` LOC): WebGPU usage flags, bloom tuning constants, `BLOOM_WGSL`, `buildBloomWgsl`, `BLOOM_F16_WGSL`, `BLOOM_SUBGROUP_WGSL`, `BLOOM_F16_SUBGROUP_WGSL`, `BLOOM_GATE_WGSL`, `RgbTuple`, `BloomMipSize`, `MipSlot`, `BloomRuntimeState`, `resolvedBloomOutputView`, and `safeDestroy`.
- `packages/render/src/post/bloom-math.ts` (`124` LOC): `computeBloomMips`, `computePyramidSizes`, `bloomUpsampleWeight`, `simulateUniformBloomEnergy`, and `karisDownsampleCpu`.
- `packages/render/src/post/bloom-targets.ts` (`578` LOC): mip-chain VRAM allocation (`allocateBloomSlots`, `ensureBloomTargets`), step uniform packing, bind-group caching, deferred 2-frame slot retirement (`flushRetiredBloomSlots`, `releaseBloomSlots`), `prepareBloomTargets`, `prepareQuarterSeedTargets`, and `destroyBloomSlotList`.
- `packages/render/src/post/bloom-encode.ts` (`159` LOC): `dispatchBloomGatePass`, `dispatchBloomPyramidPasses`, and async specialized `csDownFirst` / `csDownFused` compute pipeline builders with literal `entryPoint` and `constants`.
- `packages/render/src/post/bloom-split.test.ts` (`131` LOC): unit invariants locking `<= 600` LOC across `bloom.ts` and every `bloom-*.ts` module, `0` `performance.now()` calls, strictly acyclic import DAG, export/method parity, and exact SHA-256 digests across `f16`, `subgroups`, and `rg11b10ufloat` WGSL variants.

## Checks

### Stage-1 (offline / `--browser=none`, merged `origin/main@8a633b249`)

- `pnpm exec biome check` on `packages/render/src/post/bloom*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`8` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/post/ src/device/subgroups.test.ts src/device/pipeline-constants.test.ts src/device/tier1-formats.test.ts src/frame/bloom-seed.test.ts`: passed (`11` files, `100` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 1109d1ebe in 49 s` (`repo checks: passed in 3.3 s` `24/24`, `@arcward/web:test:node` `489/489` / `2,953/2,953`, `bundle-budget: passed`)

### Stage-2 (Chromium / GPU, merged `origin/main@965effadc`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test tree `3f61e5f5d`: `pnpm check passed on 3f61e5f5d in 128 s` (`repo checks: passed in 5.0 s` `24/24`, `@arcward/render:test:browser` `181 passed | 1 skipped (182)` / `566 passed | 1 skipped (567)` in `59.39s`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `3f61e5f5d`: `17/17` passed in `30.74s` (`7/7` low-res `apple · metal-3` visual reference comparisons passed: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.72%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.21%`)
