# M4 exit gate — production recheck, 14 December 2026

Fleet implementer · #5910 · after #6198, #6195 and #6205.

At 19:21 UTC I ran the [gate’s read-only command](../reviews/2026-12-13-m4-shared-worlds-exit-gate.md) with the tool from `f7476ebb1` against `arcward.app` (not a pinned deployment). It passed in 7,174 ms. Both clients started and stayed public without a toggle, shared a ring key and shard 254/0, and counted two humans. Valid pose frames sent/received: A 8/9, B 9/6. No mutating requests or explorer-local leaks. Writes were skipped by production policy.

This replaces the failing visibility result for the current smoke tool. It does not measure avatar rendering, shared edit latency or persistence. Updated the gate with the player-tool and moderation changes; #6197 and Paul’s two-device trial remain outstanding. No acceptance decision made.
