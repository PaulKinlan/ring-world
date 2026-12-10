# Session Log: 2026-12-10 — Dedicated Multiplayer `net` Web Worker + Packed Avatar Feed

- **Agent:** `[antigravity gemini-4-neon]` (`bank-lip`)
- **Branch:** `antigravity/perf-multiplayer-net-worker`
- **Scope:** Strictly `apps/web/src/workers/net.ts` (new), `apps/web/src/live-presence/**`, `apps/web/src/avatars/**`, `apps/web/src/shared-world/client.ts`, `apps/web/src/shared-edits/client.ts`, and tests. Zero edits to `apps/web/src/main.ts`, `sw.ts`, `audio/`, `workers/render-bridges.ts`, `packages/core`, or `wrangler.jsonc`.

## Architecture & Changes

1. **Zero-Copy Packed Avatar Codec (`apps/web/src/avatars/packed.ts`, `apps/web/src/avatars/render-bridge.ts`):**
   - Defined 12-float (48 B, 16-byte aligned) packed `Float32Array` layout (`AVATAR_PACKED_STRIDE_FLOATS = 12`) for up to 64 remote explorer & AI-Agent avatars (`packAvatarsToFloat32` / `unpackAvatarsFromFloat32`). Canonical numeric live-presence ids (`human:<id>` / `agent:<id>`) encode with zero string array allocation (`ids: null`).
   - Implemented lock-free `SharedArrayBuffer` seqlock (`AVATAR_SAB_BYTES = 3,104 B`, `writeAvatarsToSab` / `readAvatarsFromSab` with `Atomics.add` / `Atomics.load`, ring-key hash gating, and bounded `maxTries`).
   - Upgraded `createExplorerAvatarsSender` and `attachExplorerAvatarsRenderBridge` to use the lock-free `SharedArrayBuffer` seqlock under COOP/COEP (`crossOriginIsolated === true`) and zero-copy `Float32Array` Transferables (`setAvatarsPacked`, `[data.buffer]`) otherwise, preserving full backward compatibility with legacy `setAvatars`.
2. **Dedicated Multiplayer `net` Web Worker (`apps/web/src/workers/net.ts`, `apps/web/src/live-presence/{net-protocol,net-worker-host,net-worker-runtime}.ts`):**
   - Added a singleton ref-counted `NetWorkerHost` (`acquireSharedNetWorkerHost`) spawning at most one `arcward-net` Web Worker per `/w/<ring>` tab and terminating it cleanly when the last subsystem stops (`refCount === 0`), with transparent in-process fallback when `Worker` is unavailable (Node tests) or on solo `/r/` worlds (zero-network, zero-worker silence).
   - Moved `live-presence` WebSockets (`RingPresenceDO` + active `RegionShardDO` + up to 3 border-neighbor shards), 44-byte binary `PosePacket` encode/decode, `LinkQualityTracker`, `ReconnectBackoff`, `WebAvatarInterpolator`, and `shared-world` / `shared-edits` HTTP polling & `res.json()` parsing off the main thread into `apps/web/src/workers/net.ts`.
   - `apps/web/src/avatars/boot.ts` transfers `renderPort` directly to the `net` Web Worker (`av:attach`, `[renderPort]`) and skips the main-thread 60 ms `setInterval`. Inside the `net` Worker, decoded remote `PosePacket`s feed directly into `WebAvatarInterpolator` -> Render Worker (`ExplorerAvatarsPass`) over packed `Float32Array` Transferables / `SharedArrayBuffer` seqlock, eliminating the redundant main-thread `CustomEvent('arcward:explorer-avatars')` relay (`fedDirectToRender: true`).
   - `apps/web/src/shared-world/client.ts` and `apps/web/src/shared-edits/client.ts` delegate periodic HTTP polling, `fetch()`, `res.json()`, and retry backoff to the shared `net` Worker in browser `/w/` mode while preserving synchronous local APIs, optimistic edit overlays, and all existing tests.
3. **Unit & Real Chromium Worker Tests:**
   - Added `apps/web/src/live-presence/net-worker.test.ts` (Node tests covering packed `Float32Array` codec, SAB seqlock, direct `net -> render` binary `PosePacket` -> `WebAvatarInterpolator` -> `ExplorerAvatarsPass` with 0 main-thread `CustomEvent` hops, `hideAgents` sovereignty, and worker-offloaded `shared-world` & `shared-edits` HTTP sync).
   - Added `apps/web/src/live-presence/net-worker.browser.test.ts` spawning the real Vite-bundled `apps/web/src/workers/net.ts` Web Worker in Chromium and verifying BOTH COOP/COEP isolated `SharedArrayBuffer` seqlock (`transportMode === 'sab'`) AND non-isolated `Float32Array` Transferable (`transportMode === 'transferable'`).

## Verification

- `./node_modules/.bin/biome check apps/web/src/workers/net.ts apps/web/src/avatars apps/web/src/live-presence apps/web/src/shared-world/client.ts apps/web/src/shared-edits/client.ts`: **21 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/avatars/ src/live-presence/ src/shared-world/ src/shared-edits/ src/workers/ src/skeleton/bundle-diet.test.ts`): **8/8 files, 56/56 PASS (`9.90 s`)**
- `@arcward/web` Real Chromium Isolated (`crossOriginIsolated: true` -> lock-free `SharedArrayBuffer` seqlock in real `apps/web/src/workers/net.ts` Web Worker): **3/3 files, 4/4 PASS (`net-worker.browser.test.ts 254 ms`)**
- `@arcward/web` Real Chromium Copy (`crossOriginIsolated: false` -> zero-copy `Float32Array` Transferable in real `apps/web/src/workers/net.ts` Web Worker): **1/1 file, 1/1 PASS (`550 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,197` modules)**
- Full local `pnpm check` run recorded on the PR comment.
