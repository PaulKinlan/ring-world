# Fauna morphology genomes (#5671)

[fleet gh-5671 GPT-6.3 Astra] Design 72 §3.1 / Wave 40. The missing spec reported in #5681 was published in #5683 and merged into this branch.

- Added `FaunaSpecies.morphology` and exported `deriveMorphologyGenome` and its types through the fauna barrels. Each species uses a separate PCG stream, seeded from its tree species (biosphere for ensured clades and constructs) and name seed. Legacy catalog draws and placement are unchanged.
- Gravity controls stance, limb proportions and torso width. Foils respond to gravity divided by bounded air density. Activity and sudden dusk enhance eyes, crests and glow. The continuous star spectrum drives emission contrast; open class labels alone never change anatomy. The nonzero uint32 cache key folds the ordered traits with continuous parameters rounded to millionths.
- Wrote the failing morphology tests first, then exercised reconstruction, physics and diversity over 40 catalogs. The Chromium fauna workbench showed 13 species at default strangeness and 24 at 0.9. Its full genome fingerprints matched Node, including the quantized keys. Legacy placement goldens remain independent.
- Focused Node Vitest (`src/fauna/{fauna,morphology-genome}.test.ts`, 15 passed), raw `measureBudget` times: 24 genomes in 0.0638 ms (0.00266 ms/species vs 0.05), full catalog 0.2760 ms vs 1.0, placement 0.0726 ms vs 1.5. Zero added cell allocations by construction: the new work ends at catalog creation; `place.ts` unchanged at 683 lines. Genome module: 369 lines.
- No rendering changes; mesh assembly is #5675. Full check receipt and timing on PR #5682.

| Class | 0.1 | 0.5 | 0.9 |
| --- | --- | --- | --- |
| bishop | `230f27ef45c2a672` | `3caf4a3664aa4b5a` | `36c16f4620d4a40e` |
| small | `e373fe4119253a9f` | `bfe802edbef3e907` | `0ae51f1678ed2285` |
| tuned | `c6762f05c45bdd76` | `69a1dadf90fdbb48` | `16822c0a406baf3e` |
| orbital | `94ffc8b36e2f7b41` | `37589238d181e310` | `36715c11c6f1b8e4` |
| great | `117146af3b6d9bf2` | `1f2faca14b359558` | `3b27d287b03c63b9` |
