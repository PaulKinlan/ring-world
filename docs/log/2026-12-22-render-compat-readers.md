# Compatibility depth readers (#7395)

Fleet implementer. Followed up the depth-copy audit on the remaining default passes.
The compatibility pass list and quality settings stay unchanged.

- Routed 19 readers and the reflections Hi-Z and SSR stages through the scene-depth
  helpers. Moved the copy to 154 so it always precedes contact shadows at 155. Only
  sampling changes, not depth attachments. The copy represents prepass depth.
- Kept WGSL directives first and adapted named texture parameters too: the composed
  world-markings shader includes `upsampleAmbientR8`. Compatibility cave lighting and
  its composite use default derivatives because Chromium rejects explicit fine ones.
- Declared the one-layer cascade and height-field stand-ins as array bindings for
  hero landmarks. On compatibility only, the reflection probe writes odd levels to
  a second texture, then copies levels 1 and 3 back (128² + 32² texels per dirty bake).
  Core still uses the original texture and no copies.

## Verification

- Ran the 21 issue folders individually through `auditCompatibility` in Chromium on
  SwiftShader, compatibility restrictions enforced, high quality, 256×144, three frames.
  Local Vite harness: request compatibility in `createGpu` for the audit GPU, supply the
  21 entries and their flags, prepend a lazy `DepthCopyPass` to each run. Frame baseline
  clean; **21/21** initialized without throws or validation errors. The test suite also
  builds the passes on a compatibility device and dispatches the probe.
- Focused Node suites passed (512 tests before expanding the probe test; all seven
  probe tests passed after expansion). Reflections workbench: four frames, one probe
  rebuild, no errors. Opened the [preview](https://1c094b3b-arcward.kinlan-test.workers.dev/)
  in Chromium and saw the game HUD. No physical GPU timing or visual comparison here;
  no new passes enabled on the page.
