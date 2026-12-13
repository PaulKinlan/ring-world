// ?flags=ring-minimap — Live Ringworld Orbital & O'Neill Cross-Section Mini-Map (#3377).
// #4765: Explicit `?flags=ring-minimap` loads eagerly; bare `/` mounts lightweight stub until opened.
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export const RING_MINIMAP_FLAG = 'ring-minimap';

const flag: FeatureFlag = {
  name: RING_MINIMAP_FLAG,
  task: 'feat-web-ring-minimap',
  hub: {
    label: 'Ring Minimap',
    milestone: 'other',
    description:
      'Live SVG orbital terminator map & O’Neill 3+3 cross-section with radial 0g altitude dot (Alt+Shift+5).',
  },
  turnsOn:
    "Live SVG Ringworld Orbital & O'Neill Cylinder Cross-Section Mini-Map with terminator zones, Option B 3+3 strips, radial 0g altitude & rim/end-cap bar (Alt+Shift+5)",
  apply(app) {
    let stopped = false;
    let dispose: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(RING_MINIMAP_FLAG);

    if (explicit) {
      // Tools can forward toggles before the eager import installs its listener.
      let startOpen = false;
      const doc = globalThis.document;
      const onOpen = (event: Event) => {
        event.preventDefault();
        startOpen = !startOpen;
      };
      doc?.addEventListener?.('arcward:open-ring-minimap', onOpen);
      const detach = () => doc?.removeEventListener?.('arcward:open-ring-minimap', onOpen);
      dispose = detach;
      void import('../ring-minimap/boot.ts')
        .then(({ attachRingMinimap }) => {
          if (stopped) return;
          detach();
          const ctrl = attachRingMinimap(app, { mountTrigger: true, startOpen });
          dispose = () => ctrl.stop();
        })
        .catch((err: unknown) => {
          detach();
          reportLazyImportError(err, 'ring-minimap-flag');
        });
    } else {
      void import('../ring-minimap/stub.ts')
        .then(({ attachRingMinimapStub }) => {
          if (stopped) return;
          dispose = attachRingMinimapStub(app, { mountTrigger: false });
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'ring-minimap-flag');
        });
    }

    return () => {
      if (stopped) return;
      stopped = true;
      dispose?.();
      dispose = undefined;
    };
  },
};

export default flag;
