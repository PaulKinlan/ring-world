# 2026-12-12: Model Meshopt Compression & Runtime Decoder (`#5450`, Refs `#5421`)

Implemented deterministic pure-TypeScript `EXT_meshopt_compression` v0 encoding/verification in `tools/models/src/meshopt.ts`, transparent runtime inflation/passthrough decoding in `packages/render/src/models/glb-decoder.ts`, and a read-only audit report for redundant 2K fallback PNG surface textures. Zero new dependencies were added to `pnpm-lock.yaml` and existing `tools/models/src/glb/glb.ts`, `packages/render/src/models/glb.ts`, and `packages/render/src/models/store.ts` were left untouched.

## Summary of Changes

- `packages/render/src/models/glb-decoder.ts` (`598` LOC):
  - `EXT_MESHOPT_COMPRESSION` (`'EXT_meshopt_compression'`) and `MAX_GLB_BYTES` (`64 * 1024 * 1024`).
  - `isMeshoptCompressedGlb(bytes)`: non-throwing fast header + JSON check for `EXT_meshopt_compression` in `extensionsUsed` or `extensionsRequired`.
  - `decodeVertexBufferMeshopt(encoded, count, stride)`: deterministic v0 (`0xa0`) block decoder supporting raw fallback (`0x00`), byte-transposed LZ4 (`0x01`), and byte-transposed delta + LZ4 (`0x02`), with integer-only arithmetic and strict `MAX_GLB_BYTES` bounds guards.
  - `decodeIndexBufferMeshopt(encoded, indexCount, indexSize)`: deterministic v0 (`0xe0`) index/triangle stream decoder supporting raw (`0x00`), `TRIANGLES` sequential-run + edge/vertex FIFO + modular uint32 zigzag varint (`0x01`), and `INDICES` varint delta (`0x02`), capped at 5-byte varints and `uint16` overflow checks.
  - `decodeRuntimeGlb(bytes)`: delegates uncompressed GLBs straight through `readModelGlbWithLayout(bytes)` zero-copy; inflates `EXT_meshopt_compression` bufferViews (supporting `ATTRIBUTES`, `TRIANGLES`, `INDICES` modes and `NONE`/`OCTAHEDRAL`/`EXPONENTIAL` filters while rejecting unknown modes, filters, or unsupported `extensionsRequired`) into a clean standard GLB before delegating to `readModelGlbWithLayout`.
- `tools/models/src/meshopt.ts` (`590` LOC):
  - `encodeVertexBufferMeshopt(bytes, count, stride)` and `encodeIndexBufferMeshopt(indices)`.
  - `compressGlbWithMeshopt(glbBytes, opts?)`: wraps runtime `.glb` bufferViews with `EXT_meshopt_compression`, verifies lossless round-trip vertex parity within `maxPositionErrorM` (default `1e-5 m`), and reports compression ratios.
  - `auditSurfaceFallbackAssets(surfacesDir)`: non-destructive, read-only inventory of `assets/surfaces` identifying `2k/fallback/*.png` assets with both `2k/bc/*.ktx2` and `1k/fallback/*.png` peers.
- Unit tests in `tools/models/src/meshopt.test.ts` and `packages/render/src/models/glb-decoder.test.ts`.

## Measurements

### Real `assets/models/*.glb` Compression & Runtime Decode (10 Samples, Lossless `maxVertexErrorM = 0`)

| Model | Raw (B) | Meshopt (B) | Raw Ratio | Meshopt + gzip (B) | Wire Ratio | Decode Time (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `catamaran-sailer.773825fa.glb` | 148,548 | 67,296 | 0.453 | 43,182 | 0.291 | 3.973 |
| `flycycle.1e1e3804.glb` | 317,116 | 130,760 | 0.412 | 64,762 | 0.204 | 4.305 |
| `glider-wing.1ddbfc10.glb` | 203,484 | 93,924 | 0.462 | 59,100 | 0.290 | 1.901 |
| `hydro-skiff.ab35cb4b.glb` | 134,240 | 65,524 | 0.488 | 43,101 | 0.321 | 1.569 |
| `maglev-transit-car.c8e1a442.glb` | 442,976 | 89,604 | 0.202 | 50,302 | 0.114 | 1.985 |
| `orbital-jump-ship.f8cbe93f.glb` | 463,880 | 96,704 | 0.208 | 57,407 | 0.124 | 1.794 |
| `orbital-shuttle.2eb32886.glb` | 145,584 | 65,560 | 0.450 | 43,672 | 0.300 | 0.705 |
| `personal-ship.2e637171.glb` | 116,804 | 65,072 | 0.557 | 43,207 | 0.370 | 0.550 |
| `sky-gondola.72677911.glb` | 162,272 | 63,480 | 0.391 | 39,732 | 0.245 | 1.052 |
| `solar-dirigible.dd216c55.glb` | 182,656 | 91,552 | 0.501 | 57,293 | 0.314 | 1.016 |
| **Aggregate (10 models)** | **2,317,560** | **829,476** | **0.358 (-64.2%)** | **501,758** | **0.217 (-78.3%)** | **< 8 ms budget** |

- `measureBudget` (`decodeRuntimeGlb` passthrough on `orbital-jump-ship.f8cbe93f.glb`): `raw=0.203 ms`, `norm=0.137 ms` (budget `BUDGETS.modelLoadMs = 8 ms`).

### `auditSurfaceFallbackAssets('assets/surfaces')` Read-Only Inventory

- `bc2kFiles`: `26` (`37,772,733` bytes)
- `bc1kFiles`: `26` (`9,627,718` bytes)
- `fallback1kFiles`: `26` (`8,038,867` bytes)
- `fallback2kFiles`: `26` (`32,059,142` bytes) — all `26` have both `2k/bc/*.ktx2` and `1k/fallback/*.png` peers
- `potentialSavingsBytes`: **`32,059,142` bytes (`30.57 MiB`)** identified for future removal once non-BC fallback policy drops 2K PNG fallbacks.

## Verification

- `pnpm exec biome check` and `tsc --noEmit` on `@arcward/tool-models` and `@arcward/render`: pass.
- `node --experimental-strip-types tools/check/src/cli.ts`: all 20 repo checks/ratchets pass.
- `pnpm --filter @arcward/tool-models exec vitest run src/meshopt.test.ts`: 4/4 pass.
- `pnpm --filter @arcward/render exec vitest run src/models/glb-decoder.test.ts`: 6/6 pass.
- Full workspace check recorded below upon final commit.
