// ?flags=first-lap (task web-first-lap, #4929, idea G3, design 53): set down a lap cairn, follow
// your progress round the ring on a small ring HUD, and get a chime, a journal entry and an
// offered postcard when you walk back into it. Off by default. The code stays behind a dynamic
// import, so the default page pays nothing for it.
import type { FirstLapController } from '../first-lap/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const FIRST_LAP_FLAG = 'first-lap';

const flag: FeatureFlag = {
  name: FIRST_LAP_FLAG,
  stage: 'core',
  task: 'web-first-lap',
  defaultEnabled: true,
  hub: {
    label: 'First Lap',
    milestone: 'm4-transit-lore-building',
    description: 'Set a lap cairn, circumnavigate a cylinder or small ring & record the lap.',
  },
  turnsOn:
    'First lap: start a lap from a cairn, a progress ring HUD, and a chime, journal entry and postcard offer on completing the ring',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let mounted = false;
    let pendingOpen = false;
    let controller: FirstLapController | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(FIRST_LAP_FLAG);
    const doc = typeof document !== 'undefined' ? document : undefined;
    const mount = ({ attachFirstLap }: typeof import('../first-lap/boot.ts')) => {
      if (stopped || mounted) return;
      mounted = true;
      doc?.removeEventListener('arcward:open-first-lap', onEarlyOpen);
      controller = attachFirstLap(app, { initialVisible: explicit || pendingOpen });
    };
    const onError = () => {
      // Optional feature flag: dynamic load failure never blocks the game.
    };
    const loadBoot = async () => {
      const [mod] = await Promise.all([import('../first-lap/boot.ts'), app.ringReady]);
      return mod;
    };
    const onEarlyOpen = (ev: Event) => {
      if (stopped || mounted) return;
      ev.preventDefault();
      pendingOpen = true;
      void loadBoot().then(mount, onError);
    };
    if (!explicit) doc?.addEventListener('arcward:open-first-lap', onEarlyOpen);
    if (explicit) {
      void loadBoot().then(mount, onError);
    } else {
      mountLazyFlag(loadBoot, mount, {
        isStopped: () => stopped || mounted,
        onError,
      });
    }
    return () => {
      stopped = true;
      doc?.removeEventListener('arcward:open-first-lap', onEarlyOpen);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
