// ?flags=lore-decoder (task web-lore-decoder-flag, Wave M4-D, #1353, #1801):
// Hydrates ring-deterministic builder history, 24 glyph concepts, local site inscriptions,
// and a dedicated MessagePort bridge into `InscriptionPass` behind a dynamic `import()` so
// default `/` pages pay zero bundle bytes, zero worker overhead, and zero CPU cost.
import type { LoreDecoderController } from '../lore-decoder/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating builders' script decoder & site inscription scanning. */
export const LORE_DECODER_FLAG = 'lore-decoder';
const LORE_INSCRIPTIONS_PORT_FLAG = '__arcwardLoreInscriptionsPort';

const flag: FeatureFlag = {
  name: LORE_DECODER_FLAG,
  defaults: { group: 'world-objects', order: 8 },
  task: 'web-lore-decoder-flag',
  bootPorts: [{ worker: 'render', token: LORE_INSCRIPTIONS_PORT_FLAG }],
  hub: {
    label: 'Lore Decoder',
    milestone: 'm4-transit-lore-building',
    description: 'Builders cipher decoder, carved SDF inscriptions & cross-ring log (Shift+L).',
  },
  turnsOn: "Builders' script decoder panel, ring history, and site inscription study (Shift+L)",
  apply(app) {
    const renderPort = claimBootPort(app, LORE_INSCRIPTIONS_PORT_FLAG);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: LoreDecoderController | undefined;

    mountLazyFlag(
      () => import('../lore-decoder/boot.ts'),
      ({ attachLoreDecoder }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachLoreDecoder(app, { renderPort, deferInitialScan: true });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      if (!controller) closeBootPortQuietly(renderPort);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
