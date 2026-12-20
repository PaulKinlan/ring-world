# Building catalogue placement and replay (#7188, part 3 of 3)

Fleet implementer. Restored the sim and web integration from the combined 4e07d6bea head after staging recipes/HUD in #7300 and rendering in #7345. IDs 0–4 stay fixed. Saves and op replay preserve bounded material choices independently of picker flags. Shared placement ignores unsupported parts/finishes instead of mapping them to other entities. See #7301 for audio cues. The page registry must contain the #7205 registration before the wider picker activates. Bridge tests supply a fixture registration and also test its absence.

Compared the split and combined trees: all runtime and original test changes are identical. The split adds only session notes and a model-content test. [Previous measurements and screenshots](2026-12-19-content-building-parts-expansion.md) are for that combined implementation.
