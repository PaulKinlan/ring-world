// The phone report page (/bench/phone/, task bench-phone-report, issue #380). One link to
// open on a phone: it starts the real game on the first ring, and the Start button runs a
// 30 s scripted walk, shows the frame times and sends them as a `bench.phone` event.
//   ?address=/r/...  another place to start (a ring link with ?phone-report=1 lands here)
//   ?benchDuration=s a shorter run, for tests and quick looks
import { startSkeleton } from '../../skeleton/wire.ts';
import { attachPhoneProbe } from './run.ts';
import type { Grant } from './summary.ts';
import { PHONE_DEFAULT_ADDRESS } from './summary.ts';
import { createPhoneView } from './view.ts';

const params = new URLSearchParams(location.search);
const address = phoneAddress(params.get('address'));
const durRaw = Number(params.get('benchDuration'));
const durationS = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 30;
const target = new URL(address, location.origin);
// The game's panels (ring, time, performance, privacy) cover a phone screen until the
// mobile layout lands (#382), and they would sit on top of the Start button: leave them
// out, as the bench screenshots do. The render and sim work measured is the same.
const flags = (target.searchParams.get('flags') ?? '').split(',').filter(Boolean);
if (!flags.includes('no-ui-onboarding-and-privacy')) flags.push('no-ui-onboarding-and-privacy');
target.searchParams.set('flags', flags.join(','));

const canvas = document.getElementById('game') as HTMLCanvasElement;
const message = document.getElementById('boot-message') as HTMLElement;
const { app } = startSkeleton({
  canvas,
  message,
  location: { pathname: target.pathname, search: target.search, hash: '' },
  // The page's own link stays as it is: this is a test page, not a place in the world.
  history: { state: null, replaceState: () => {} },
  // The player's telemetry setting and Global Privacy Control apply here as everywhere:
  // with telemetry off the report is shown but stays on the phone.
  reload: null,
  hud: false,
});
const probe = attachPhoneProbe(app, canvas);
const view = createPhoneView(document.body);

const start = async (): Promise<void> => {
  // All three need the tap that started the run.
  const fullscreen = await requestFullscreen();
  const [wakeLock, orientationLock] = await Promise.all([requestWakeLock(), lockSideways()]);
  view.showRunning(durationS);
  try {
    const report = await probe.run({
      address,
      durationS,
      grants: { fullscreen, wakeLock, orientationLock },
    });
    view.showReport(report, app.hub.telemetry, again);
  } catch (e) {
    view.showError(e instanceof Error ? e.message : String(e), again);
  }
};
const again = () => view.showStart(() => void start());
view.showStart(() => void start());

/** Only a world link on this site; anything else falls back to the first ring. */
function phoneAddress(raw: string | null): string {
  if (!raw || !/^\/[rw]\//.test(raw)) return PHONE_DEFAULT_ADDRESS;
  const u = new URL(raw, location.origin);
  u.searchParams.delete('phone-report');
  return `${u.pathname}${u.search}`;
}

async function requestFullscreen(): Promise<Grant> {
  const el = document.documentElement;
  if (!el.requestFullscreen) return 'unsupported';
  try {
    await el.requestFullscreen({ navigationUI: 'hide' });
    return 'granted';
  } catch {
    return 'denied';
  }
}

let wakeLockSentinel: unknown;
async function requestWakeLock(): Promise<Grant> {
  const wl = (navigator as { wakeLock?: { request(type: 'screen'): Promise<unknown> } }).wakeLock;
  if (!wl) return 'unsupported';
  try {
    wakeLockSentinel = await wl.request('screen');
    return wakeLockSentinel ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

async function lockSideways(): Promise<Grant> {
  const o = screen.orientation as ScreenOrientation & {
    lock?: (o: 'landscape') => Promise<void>;
  };
  if (!o?.lock) return 'unsupported';
  try {
    await o.lock('landscape');
    return 'granted';
  } catch {
    return 'denied';
  }
}
