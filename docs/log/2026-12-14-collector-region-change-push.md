# Region change push: deployed verification (#5903, #5934)

[fleet gh-5903 GPT-6.3 Astra] Resumed after #5941 provisioned identity for new
Worker previews. Redeploying to the original environment still returned 503, so
I pushed the same PR commit to a fresh preview-only ref. Verified `/_/health`
reported preview `eac728d87` on
`fleet-collector-region-change-push-5903-preview-arcward.kinlan-test.workers.dev`.

Two Node WebSockets subscribed to `/_/w/region-notify-5903/shard/0/0/ws`, the
second read-only. With a warm region GET and a monotonic clock in the same
process, I recorded POST start, receipt of the 201 response headers (observable
commit acknowledgement), and `region_changed` on each socket. Both got each
notice exactly once with the expected store and sequence. No auth workaround.

| Write | POST to 201 (ms) | 201 to second socket (ms) | POST to second socket (ms) |
| --- | ---: | ---: | ---: |
| Marking | 565.2 | 35.8 | 601.0 |
| Dig | 404.9 | 31.0 | 435.9 |
| Echo stone | 295.7 | 36.3 | 332.0 |

Five additional stamps reusing the signed cookie, spaced 350 ms after delivery,
produced seq 2–6 with 14.2–34.1 ms from acknowledgement to the second socket.
All post-commit notification intervals were below 300 ms by this measurement;
this is not a server-side commit timestamp. Total request-to-notice time exceeds
300 ms: the write itself dominates. Filed #5999 to investigate that separately.
