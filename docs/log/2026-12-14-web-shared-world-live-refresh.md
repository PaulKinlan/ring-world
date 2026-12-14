# Shared world live refresh (#5906)

Fleet GPT-6.3 Astra. Used the updated task in #5913 (b19b161ad) after #5902 and #5903 landed.

- Added tests first, then routed validated, coordinate-matched shard changes and per-shard link transitions from direct and worker presence clients. The page owns the clock and uses existing worker RPCs, not new connections. A 250 ms window unions store names for each world and region; another burst while a read is pending queues one follow-up.
- A reconnect catches up the subscription gap. Disconnected targets poll every 60 s. Position sampling and write retries continue independently of incoming notices. The client fetchers advance cursors from HTTP, never the socket's cross-store high-water mark. Echo retains its paired creation/removal cache. No visibility, authorship or filtering changes.
- Web typecheck and focused Node suites passed. The seven refresh cases cover all three readers, 250 ms coalescing, cursor reuse, direct/worker routing, teardown, slow reads, wrapped diagonal neighbours, disconnected timing and `/r/` isolation.
- Preview `https://663421ad-arcward.kinlan-test.workers.dev` (016a26ac8): Node 26, two independent clients at `fleet-refresh-5906`, region 0:0. B started the presence and shared-world clients in direct mode. A posted a fresh `marking/stamp` to `/ops`; POST start to B's `onRemoteOp` took **573 ms** (POST 201 at 190 ms, GET `since=7`, received seq 8). After catch-up, B made **0** further region GETs over 60 s with its shard connected. The fake-clock test counts 0 idle reads across all three connected stores, 1 per store per minute disconnected (formerly 4 + 6 + 6 for one region).

Limits found outside the client task: #6138 tracks the chunk-only edits GET (the push lacks chunk coordinates; only the current 32 m chunk can be addressed). #5940 aligns the edits boot key with presence. #6139 tracks the missing app store-bridge mount; the measurement is receipt by the client, not a rendered marking.
