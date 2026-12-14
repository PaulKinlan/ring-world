# Keep local progress when adding a world (#5974)

Codex GPT-6. The atlas reproduction deleted one local record when importing an empty
section. Use the registry's existing record-level merge for progress, including
single-key collections. A collision keeps the entire local collection. Explicit
replacement remains available. Settings are excluded by the Add dialog.

The new empty-section test first failed with a null atlas value. After the fix,
46 Node tests passed across the save registry and world file suites. The regression
covers all progress sections, conflicts, missing records and explicit replacement.
