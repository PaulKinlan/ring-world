# Log: Runtime .glb reader and byte-capped model store (`#1100`, `render-model-reader`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Date:** 2026-12-09
- **Task / Issue:** `docs/tasks/render-model-reader.md` / `#1100`
- **Branch:** `antigravity/feat-1100-render-model-reader`

## What I did

Implemented the runtime `.glb` subset reader and byte-capped GPU model store strictly inside `docs/tasks/render-model-reader.md` `owns` (`packages/render/src/models/{glb,glb.test,store,store.test}.ts`):

1. **`readModelGlb(bytes: ArrayBuffer): DecodedModel` (`packages/render/src/models/glb.ts`):**
   - Validates glTF 2.0 binary container header (`magic === 'glTF'`, `version === 2`, exact `length`, 4-byte aligned `JSON` + `BIN` chunks, zero trailing chunks) and strict runtime subset rules (`asset.version === '2.0'`, single BIN buffer with no external `uri`, single triangle-list mesh, no `extensionsRequired`, `textures`, `images`, `samplers`, `skins`, `animations`, sparse accessors, or baked `COLOR*` attributes).
   - Returns **zero-copy `TypedArray` views** directly into `bytes` (`positions`, `normalsOct`, `uvs`, `masks`, `indices`) when attribute bufferViews are tightly packed, and also decodes `MODEL_VERTEX_LAYOUT` (`strideBytes = 24`) interleaved bufferViews cleanly with zero-copy `indices`.
   - Supports both `Uint16Array` (5123) and `Uint32Array` (5125) indices, multi-LOD index ranges (via `extras.lods` or multi-primitive LODs sharing vertex accessors), finite vertex coordinate checks, index range checks, and tight origin-centred `boundsM` (`min`, `max`, `radius`).

2. **`createModelStore(device, manifest, fetchBytes, opts)` (`packages/render/src/models/store.ts`):**
   - Deduplicates concurrent `request(id, lod)` calls per `ModelId`, packs decoded vertices into `MODEL_VERTEX_LAYOUT` (`strideBytes = 24`) GPU vertex buffers + 4-byte-aligned index buffers, and caches pre-allocated per-LOD `GpuModelBuffers` handles so `get(id, lod)` is **strictly allocation-free**.
   - Enforces a byte-capped LRU cache (defaulting to `BUDGETS.modelsVramMb * 1 MiB = 64 MiB`), refreshing recency on every `get()` / `request()` hit and destroying least-recently-used GPU buffers on eviction.
   - Emits `obs.hist('render.models.load')` and `obs.gauge('models.vram', residentBytes)`.
   - Handles fetch errors, invalid `.glb` payloads, and `createBuffer` OOM without leaking partial GPU buffers, and releases every GPU buffer (while discarding late-arriving fetches) on `device.lost` and `destroy()`.

3. **Tests (`packages/render/src/models/{glb,store}.test.ts`):**
   - Unit tests for zero-copy views, `Uint16`/`Uint32` indices, interleaved `strideBytes = 24`, multi-LOD ranges, rejection of malformed headers/baked colour/textures/skins/animations/extensions/non-triangle modes/out-of-range indices/NaN positions, double-request deduplication, LRU eviction with `get()` recency refresh, fetch/decode/OOM error cleanup & retry, and `device.lost`/`destroy()` release.
   - Calibrated 40,000-triangle decode budget test using `measureBudget` from `@arcward/perfkit`.

## Verified Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`355` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`: PASS (`2/2` files, `8/8` tests)
- **40,000-triangle runtime `.glb` decode (`measureBudget`):** `raw = 0.388 ms`, `norm = 0.388 ms` (`runner = 1.00x`, budget = `8 ms` — **20.6× under budget**, zero-copy `positions.buffer === bytes`).
