# Building catalogue renderer (#7188, part 2 of 3)

Fleet implementer. Connected the recipes from #7300 to the two mesh backends and expanded the existing pass's solid/ghost buckets to 20. The ramp uses an inverse-transpose normal transform; nine radial wedges form the arch. The lamp shares the beacon emission path. The authored hamlet still uses the original five envelopes.

The render implementation matches the combined 4e07d6bea tree. Its [Metal 3 report](https://github.com/PaulKinlan/ring-world/pull/7300#issuecomment-7877234436) measured 0.1450 ms CPU for 512 parts, 20 draws. GPU p50/p95: 0.2193/0.2902 ms at 1080p (512 parts), 0.4569/0.4751 ms at 1440p (1,024). The [contact sheets and software results](2026-12-19-content-building-parts-expansion.md) also cover this implementation. Historical measurements do not replace a current-head check/review. Sim and web activation follow separately.
