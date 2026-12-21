# Private blueprint library (#7198)

Fleet implementer. Staging the local library and panel against the additive contract
in #7210. The integration task owns the flag and game panel wiring. Mount
`mountBlueprintLibrary` for the current owner with the last actual job result and a
validated placement callback. Both flags are required. The panel works on user input,
not per frame. It uses text nodes for tags and strips them before placement.

The browser library uses `arcward.blueprints.v1`, bounded to 512 Ki characters.
Three Chromium behavior tests passed (flags, save/reload/search/place and failure
handling); the registry assertion and existing Node storage scan both failed because
`SAVE_SPECS` needs the key. Biome passed. Registration and the generated privacy
page are outside owns (#7238); runtime registration cannot satisfy the static scan.
After scope approval register as non-exported, replace `contract.ts` with core imports
once #7187 lands, and run the full check. No deployed panel yet.
