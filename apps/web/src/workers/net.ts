// Dedicated multiplayer Web Worker (`apps/web/src/workers/net.ts`):
// Owns live-presence WebSockets (RingPresenceDO + active & border RegionShardDOs),
// 44-byte PosePacket binary encode/decode, remote avatar interpolation streaming packed
// Float32Array Transferables / SharedArrayBuffer directly to the Render Worker, and
// shared-world / shared-edits HTTP polling & JSON parsing off the main thread.
import { startNetWorker } from '../live-presence/net-worker-runtime.ts';

startNetWorker();
