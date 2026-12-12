// ?flags=vista-hunts (task web-vista-hunts, #4945, idea G7, design 57):
// the day's vista hunt card, the plainer clue, a live hint in photo mode, and a stamped postcard
// when a photo solves it. Nothing loads on the bare page: the code is behind a dynamic import.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const VISTA_HUNTS_FLAG = 'vista-hunts';

const flag: FeatureFlag = {
  name: VISTA_HUNTS_FLAG,
  stage: 'core',
  task: 'web-vista-hunts',
  defaultEnabled: true,
  hub: {
    label: 'Vista Hunts',
    milestone: 'm4-transit-lore-building',
    description: 'Daily ring-seeded landmark photo clue hunt with postcard stamps.',
  },
  turnsOn:
    "The day's vista hunt: a clue to a place and an hour, a hint while you frame it, and a stamped postcard when your photo solves it",
  apply(app) {
    let stopped = false;
    let mounted = false;
    let pendingOpen = false;
    let stop: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(VISTA_HUNTS_FLAG);
    const doc = typeof document !== 'undefined' ? document : undefined;
    const mount = ({ attachVistaHunts }: typeof import('../vista-hunts/boot.ts')) => {
      if (stopped || mounted) return;
      mounted = true;
      doc?.removeEventListener('arcward:open-vista-hunts', onEarlyOpen);
      stop = attachVistaHunts(app, { initialVisible: explicit || pendingOpen }).stop;
    };
    const onError = (err: unknown) => {
      obs.error(err, { source: 'vista-hunts-flag' });
    };
    const onEarlyOpen = (ev: Event) => {
      if (stopped || mounted) return;
      ev.preventDefault();
      pendingOpen = true;
      void import('../vista-hunts/boot.ts').then(mount, onError);
    };
    if (!explicit) doc?.addEventListener('arcward:open-vista-hunts', onEarlyOpen);
    if (explicit) {
      void import('../vista-hunts/boot.ts').then(mount, onError);
    } else {
      mountLazyFlag(() => import('../vista-hunts/boot.ts'), mount, {
        isStopped: () => stopped || mounted,
        onError,
      });
    }
    return () => {
      stopped = true;
      doc?.removeEventListener('arcward:open-vista-hunts', onEarlyOpen);
      stop?.();
      stop = undefined;
    };
  },
};

export default flag;
