// The phone report page (/bench/phone/, task bench-phone-report, issue #380). One link to
// open on a phone: it starts the real game on the first ring, and the Start button runs a
// 30 s scripted walk, shows the frame times and sends them as a `bench.phone` event.
//   ?address=/r/...  another place to start (a ring link with ?phone-report=1 lands here)
//   ?benchDuration=s a shorter run, for tests and quick looks
import { resolveWebBuildInfo } from '../../build-info.ts';
import {
  needsOptInConfigurePreload,
  preloadOptInConfigureFlags,
} from '../../skeleton/flag-manifest.ts';
import { startSkeleton } from '../../skeleton/wire.ts';
import { acquirePhoneLocks } from './locks.ts';
import { attachPhoneProbe } from './run.ts';
import { PHONE_DEFAULT_ADDRESS, type PhoneReport } from './summary.ts';
import { submitPhonePerfRun } from './upload.ts';
import { createPhoneView } from './view.ts';

const params = new URLSearchParams(location.search);
const address = phoneAddress(params.get('address'));
const durRaw = Number(params.get('benchDuration'));
const durationS = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 30;
const target = new URL(address, location.origin);
// The game's panels (ring, time, performance, privacy) cover a phone screen until the
// mobile layout lands (#382), and they would sit on top of the Start button: leave them
// out, as the bench screenshots do. The render and sim work measured is the same.
// The mobile shell (#378) is off too: this page asks for full screen and the locks on its
// own Start tap, and the shell's own "Tap to start" would otherwise appear under the Start
// card and stay over the screen during the run, which looked like Start did nothing.
const flags = (target.searchParams.get('flags') ?? '').split(',').filter(Boolean);
for (const f of ['no-ui-onboarding-and-privacy', 'no-mobile-shell']) {
  if (!flags.includes(f)) flags.push(f);
}
target.searchParams.set('flags', flags.join(','));

const canvas = document.getElementById('game') as HTMLCanvasElement;
const message = document.getElementById('boot-message') as HTMLElement;
if (needsOptInConfigurePreload(target.search)) {
  await preloadOptInConfigureFlags(target.search);
}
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
  // Answer the tap at once, before the browser settles full screen and the locks.
  view.showStarting();
  const locks = await acquirePhoneLocks();
  view.showRunning(durationS);
  let outcome: { ok: true; report: PhoneReport } | { ok: false; message: string };
  try {
    const report = await probe.run({
      address,
      durationS,
      grants: locks.grants,
    });
    outcome = { ok: true, report };
  } catch (e) {
    outcome = { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    await locks.release();
  }
  if (outcome.ok) {
    view.showReport(outcome.report, app.hub.telemetry, again);
    const buildInfo = resolveWebBuildInfo();
    void submitPhonePerfRun(outcome.report, {
      telemetryAllowed: app.hub.telemetry,
      build: buildInfo.commit || buildInfo.buildId,
    }).then((res) => {
      if (res.ok) {
        view.setUploadStatus('Uploaded to /_/perf-run');
      } else if (res.skippedReason === 'telemetry-off') {
        view.setUploadStatus('Local only (telemetry off)');
      } else if (res.skippedReason === 'endpoint-unavailable') {
        view.setUploadStatus('Saved locally (/_/perf-run unavailable)');
      } else {
        view.setUploadStatus('Saved locally (upload failed)');
      }
    });
  } else view.showError(outcome.message, again);
};
const again = () => view.showStart(durationS, () => void start());
view.showStart(durationS, () => void start());

/** Only a world link on this site; anything else falls back to the first ring. */
function phoneAddress(raw: string | null): string {
  if (!raw || !/^\/[rw]\//.test(raw)) return PHONE_DEFAULT_ADDRESS;
  const u = new URL(raw, location.origin);
  u.searchParams.delete('phone-report');
  return `${u.pathname}${u.search}`;
}
