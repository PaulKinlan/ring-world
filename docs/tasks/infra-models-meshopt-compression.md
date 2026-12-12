---
id: infra-models-meshopt-compression
title: "EXT_meshopt_compression GLB encoder pipeline in tools/models and decoder hook in packages/render"
milestone: M4
wave: 34
package: tools/models
owns:
  - tools/models/src/meshopt.ts
  - tools/models/src/meshopt.test.ts
  - packages/render/src/models/glb-decoder.ts
  - packages/render/src/models/glb-decoder.test.ts
depends_on: []
critical_path: false
size: M
design: [04-rendering.md, 08-performance-and-observability.md, 34-rendering-pipeline.md, 50-reach-more-machines.md]
---

## Goal

Shrink `assets/models/*.glb` binary transfer sizes by 60–80% and accelerate mobile vertex decode without losing visual fidelity or breaking existing uncompressed runtime GLBs (umbrella `#5421`, Wave C). Build a deterministic `EXT_meshopt_compression` encoding and vertex-error verification module in `tools/models/src/meshopt.ts`, paired with a drop-in runtime GLB decoder wrapper in `packages/render/src/models/glb-decoder.ts` that transparently decodes `EXT_meshopt_compression` bufferViews (ATTRIBUTES, TRIANGLES, INDICES modes + OCTAHEDRAL/EXPONENTIAL filters) while passing uncompressed stride-24 GLBs straight through the existing zero-copy `decodeGlb` fast path.

## Consumes

- `tools/models/src/glb/glb.ts` (`encodeModel`, `decodeModel`, `GlbFormatError`) and `tools/models/src/glb/octahedral.ts`
- `packages/render/src/models/glb.ts` (`decodeGlb`, `DecodedModelWithLayout`)
- `packages/core/src/models.ts` (`MODEL_VERTEX_LAYOUT` stride 24: `POSITION float32x3`, `_NORMAL_OCT snorm16x2`, `TEXCOORD_0 unorm16x2`, `_MASKS unorm8x4`, `DecodedModel`, `MODEL_LIMITS`)
- `packages/core/src/budgets.ts` (`BUDGETS.modelLoadMs = 8`)

## Produces

- `tools/models/src/meshopt.ts` & `tools/models/src/meshopt.test.ts`:
  - `EXT_MESHOPT_COMPRESSION = 'EXT_meshopt_compression'`
  - `encodeVertexBufferMeshopt(bytes: Uint8Array, count: number, stride: number): Uint8Array` — deterministic Meshopt vertex-buffer encoder (specification-compliant version 0 block codec for stride-24 `MODEL_VERTEX_LAYOUT`)
  - `encodeIndexBufferMeshopt(indices: Uint16Array | Uint32Array): Uint8Array` — deterministic Meshopt triangle-index encoder (`TRIANGLES` mode)
  - `compressGlbWithMeshopt(glbBytes: Uint8Array, opts?: { maxPositionErrorM?: number }): { bytes: Uint8Array; rawBytes: number; compressedBytes: number; ratio: number; maxVertexErrorM: number }` — wraps an existing Arcward runtime `.glb` into a valid glTF 2.0 `EXT_meshopt_compression` `.glb`, verifies round-trip vertex position error (`<= maxPositionErrorM`, default `1e-5 m` / lossless byte parity for quantized attributes), and records compression ratio
  - `auditSurfaceFallbackAssets(surfacesDir: string): SurfaceAuditReport` — read-only inventory report identifying redundant 2K PNG surface fallbacks and potential byte savings (non-destructive; no binary assets deleted in this task)
- `packages/render/src/models/glb-decoder.ts` & `packages/render/src/models/glb-decoder.test.ts`:
  - `isMeshoptCompressedGlb(bytes: ArrayBuffer): boolean` — fast header/JSON inspection for `extensionsUsed` / `extensionsRequired` containing `EXT_meshopt_compression`
  - `decodeVertexBufferMeshopt(encoded: Uint8Array, count: number, stride: number): Uint8Array` and `decodeIndexBufferMeshopt(encoded: Uint8Array, indexCount: number, indexSize: 2 | 4): Uint8Array` — pure, zero-external-dependency, bounds-checked, deterministic decoders (no banned `Math.*` / no WASM import violations; strictly safe against malformed varints, truncated payloads, and OOM count amplification capped at `MAX_GLB_BYTES`)
  - `decodeRuntimeGlb(bytes: ArrayBuffer): DecodedModelWithLayout` — transparently inflates `EXT_meshopt_compression` bufferViews into a standard runtime GLB buffer and delegates to `decodeGlb`, or delegates directly with zero extra allocation when uncompressed

## Steps

1. Inspect `tools/models/src/glb/glb.ts` and `packages/render/src/models/glb.ts` to confirm exact GLB JSON/BIN chunk alignment (4-byte padding), `MODEL_VERTEX_LAYOUT` stride (24 bytes), and `extensionsRequired` validation rules.
2. Note dependency discipline (`AGENTS.md` Rule 5 & Rule 10): implement the pure TypeScript `EXT_meshopt_compression` v0 vertex (`ATTRIBUTES`) + triangle index (`TRIANGLES`) codec with zero new npm dependencies (so no `pnpm-lock.yaml` PR is needed, bundle overhead stays `< 6 kB` gzipped, and determinism/worker isolation stay clean).
3. Write unit tests first in `tools/models/src/meshopt.test.ts` and `packages/render/src/models/glb-decoder.test.ts` covering:
   - Exact byte-for-byte round-trip parity across synthetic stride-24 vertex buffers (`count = 1`, `3`, `64`, `2048`, `10000`) and `Uint16Array` + `Uint32Array` triangle index buffers (multi-LOD ranges preserved).
   - Real repo `.glb` sample compression check measuring actual compression ratio (target `>= 50%` raw reduction, `60–80%` combined with gzip/brotli) and `0.0 m` lossless position/normal/UV/mask drift.
   - Adversarial/corrupt-input hardening: truncated headers, out-of-bounds bufferView offsets, zero/huge vertex counts, unknown `EXT_meshopt_compression` modes/filters, and non-Meshopt `extensionsRequired` all fail cleanly with descriptive errors (no infinite loops or OOM).
   - Decode latency benchmark staying well under `BUDGETS.modelLoadMs` (`8 ms`, tested with Rule 9 `10×` threshold and measured ms printed).
4. Implement `tools/models/src/meshopt.ts` and `packages/render/src/models/glb-decoder.ts`.
5. Run `pnpm --filter @arcward/tool-models test`, `pnpm --filter @arcward/render test:node`, and `pnpm check --strict`; record measured compression ratios across sample `assets/models/*.glb` and decode times in `docs/log/YYYY-MM-DD-infra-models-meshopt-compression.md`.

## Definition of done

- `compressGlbWithMeshopt` produces valid glTF 2.0 `EXT_meshopt_compression` `.glb` files with verified vertex-error bounds (`<= 1e-5 m` / byte-exact on stride-24 attributes) and measurable transfer size savings.
- `decodeRuntimeGlb` in `packages/render/src/models/glb-decoder.ts` transparently decodes both uncompressed and `EXT_meshopt_compression` `.glb` files within `BUDGETS.modelLoadMs` (`8 ms`) and rejects malformed payloads safely.
- `tools/models/src/meshopt.test.ts`, `packages/render/src/models/glb-decoder.test.ts`, and `pnpm check --strict` pass with zero new npm dependencies.
- Compression ratios, surface audit numbers, and decode timings logged in `docs/log/`.

## Out of scope

- Re-encoding and committing all 50 MB of `assets/models/*.glb` or deleting 2K PNGs in `assets/surfaces/` (follow-up asset regeneration PR once decoder is wired into `store.ts` and verified on preview).
- Modifying `packages/render/src/models/store.ts` or `glb.ts` directly (wired in follow-up integration once `glb-decoder.ts` lands).
- Offloading `assets/models/` to R2 (`infra-r2-media-and-sourcemaps-offload`).
