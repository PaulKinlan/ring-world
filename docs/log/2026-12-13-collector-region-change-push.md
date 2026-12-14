# Region change push (#5903)

[fleet gh-5903 GPT-6.3 Astra] Wave 46, server half of G3 (spec in #5913).
The #5901 author [approved the concurrent post-commit hook](https://github.com/PaulKinlan/ring-world/pull/5940#issuecomment-7682151717)
while #5940 owns the pre-submit ring-key checks.

- Added real workerd tests first: writes committed but no notice arrived. Ops, shared
  edits and echo placements now notify only on fresh inserts. Missing bindings are a
  no-op. The routes don't receive `ctx`, so the helper uses the request-scoped
  `cloudflare:workers` `waitUntil` export; no DO round trip on the response path.
- The socket route fixes the forwarded path to `/ws`; the new POST is internal.
  One immediate broadcast, then a shared trailing flush after 250 ms at most, using
  hibernation attachments. No recurring timer or storage writes. Separate human-only
  batches omit both agent stores and agent sequences. The maximum `seq` is a hint,
  not a cursor across stores: #5906 should read from each store's last fetched cursor.
- Four focused tests pass: deterministic mixed visibility and timing, real subscribed
  and neighbouring sockets, negative-region dig, replay, rejected and limited writes.
  First workspace run caught the pending dig hook and test clock policy; removed the
  temporary timing probes and parallelized socket opens.
- Local workerd + migrated D1, 12 sequential signed marking POSTs to one shard,
  warm sockets, request to response headers (nearest-rank p50): 81.29 ms before,
  29.71 ms after, no observed increase against the +2 ms budget. Shared VM noise
  dominates; not a speedup claim. Second socket received seq 1 in 110.31 ms from
  POST start and seq 12 by 891.30 ms, four notices total.
- Preview `3b5f4789-arcward.kinlan-test.workers.dev`: two shard sockets connected,
  but POST returned 503 `identity_unconfigured` (#5941). The <300 ms preview target
  remains unverified pending operator configuration; no change to auth or secrets.
