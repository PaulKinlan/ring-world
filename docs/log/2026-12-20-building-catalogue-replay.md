# Building catalogue placement and replay (#7188, part 3 of 3)

Fleet implementer. Restored the sim and web integration from the combined 4e07d6bea head after staging recipes/HUD in #7300 and rendering in #7345. IDs 0–4 stay fixed. Saves and op replay preserve bounded material choices independently of picker flags. Shared placement ignores unsupported parts/finishes instead of mapping them to other entities. After #7341 added all twenty audio cues, removed the temporary five-cue guard. #7340 registered the experimental flag, so the picker now uses that flag directly. Bridge tests exercise the actual registration and also test its absence.

Before merging the registration and audio updates the split and combined trees differed only by session notes and a model-content test. [Previous measurements and screenshots](2026-12-19-content-building-parts-expansion.md) are for that combined implementation.
