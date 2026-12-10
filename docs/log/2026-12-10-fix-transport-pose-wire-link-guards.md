# 2026-12-10 — `@arcward/transport` Pose-Wire `ArrayBufferView` / Zero-Alloc `DataView` / Dedup & Link-Quality Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-transport-pose-wire-link-guards`
- **Scope:** `packages/transport/src/{presence-wire.ts,link-quality.ts,presence-wire.test.ts,link-quality.test.ts}`

## What changed

1. **Binary pose-wire codec & interest-selector hardening (`packages/transport/src/presence-wire.ts`):**
   - Extended `decodePosePacket` to accept arbitrary `ArrayBufferView` slices (including offset `DataView` and `Int8Array`, matching `apps/collector/src/presence-do/codec.ts`) while rejecting wrong lengths and non-buffer inputs with `RangeError`.
   - Rejected array inputs in `encodePosePacket` (`Array.isArray(pose)`) with `RangeError`.
   - Cached a single reusable target-buffer `DataView` keyed by `(buf.buffer, buf.byteOffset)` in `encodePosePacket` so steady-state encodes into a reused scratch `Uint8Array` allocate zero objects.
   - Normalized `-0` to `+0` on `sRegionM`, `uRegionM`, and `h` across both encode and decode (matching angles & velocities).
   - Guarded `selectPresenceInterest` against nullish `opts` and deduplicated duplicate `entityId` candidates (keeping the closest `distM` per actor so duplicates cannot consume multiple near-tier `10 Hz` slots).
2. **Link-quality & reconnect-backoff resilience (`packages/transport/src/link-quality.ts`):**
   - Guarded `computeReconnectDelayMs`, `new ReconnectBackoff`, and `new LinkQualityTracker` against nullish option objects (`null` no longer throws `TypeError`).
   - Hardened `round1` against `Math.round(n * 10)` overflowing to `Infinity` on extreme finite RTT samples (`>= 1e15`) and normalized `-0` to `+0`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/transport/src/` — `26` files, `0` errors
- `./node_modules/.bin/tsc -p packages/transport/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/transport --project node` — `7/7` files, `31/31 PASS` (`347 ms`)
