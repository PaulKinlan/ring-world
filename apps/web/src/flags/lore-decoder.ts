// ?flags=lore-decoder (task web-lore-decoder-flag, Wave M4-D, #1353):
// Hydrates ring-deterministic builder history, 24 glyph concepts, and local site
// inscriptions from `@arcward/worldgen` behind a dynamic `import()` so default pages
// pay zero bundle bytes and zero CPU cost.
import type { LoreDecoderController } from '../lore-decoder/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag gating builders' script decoder & site inscription scanning. */
export const LORE_DECODER_FLAG = 'lore-decoder';

const flag: FeatureFlag = {
  name: LORE_DECODER_FLAG,
  task: 'web-lore-decoder-flag',
  turnsOn: "Builders' script decoder panel, ring history, and site inscription study (Shift+L)",
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: LoreDecoderController | undefined;

    void import('../lore-decoder/boot.ts').then(
      ({ attachLoreDecoder }) => {
        if (stopped) return;
        controller = attachLoreDecoder(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
