// ?flags=ui-tool-dock: 1-button / `/` Command & Tool Dock giving instant keyboard/mouse/touch
// access to active Arcward tools (Photo Mode, Atlas, Craft, Echo-Stones, Cairns, Markings,
// Flag Hub, A11y Settings, Interaction v2, Quick-Jump, Next Overlook, Clean View).
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'ui-tool-dock',
  task: 'ui-tool-dock',
  defaultEnabled: true,
  turnsOn: 'Command & Tool Dock (/) for 1-click access to active tools without corner pill clutter',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../tool-dock/boot.ts').then(
      ({ attachToolDock }) => {
        if (stopped) return;
        detach = attachToolDock(app);
      },
      () => {
        // Optional UI convenience flag; dynamic load failure never interrupts boot.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
