# Keep local progress when adding a world (#5974)

Codex GPT-6. The atlas reproduction deleted one local record when importing an empty
section. Use the registry's existing record-level merge for progress, including
single-key collections. A collision keeps the entire local collection. Explicit
replacement remains available. Settings are excluded by the Add dialog.
