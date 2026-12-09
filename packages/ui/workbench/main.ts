// Workbench: the overlay over a painted backdrop, driven by a fake game.
// Query flags: `?dev=0` release build, `?sky=bright` blazing sky contrast check,
// `?collapsed=1` collapsed panels, `?clean=1` clean-view restore pill, `?scale=1.25` UI scale.
import {
  frameMetric,
  gpuPassMetric,
  memMetric,
  type ObsRecord,
  renderPhaseMetric,
  tickMetric,
  tilesMetric,
  UI_UPDATE_METRIC,
} from '@arcward/core';
import { mountUi } from '../src/index.ts';
import { fakeApi } from '../src/testing.ts';

const params = new URLSearchParams(location.search);
if (params.get('sky') === 'bright') {
  document.getElementById('game')?.classList.add('bright');
}
const uiRoot = document.getElementById('ui');
if (!uiRoot) {
  throw new Error('UI workbench mount failed: missing #ui container.');
}
const scaleParam = params.get('scale');
// `?phone=1`: allow the phone layout (task ui-mobile-layout) and show the touch controls;
// open it in device emulation (a coarse pointer, short side under 500 px) to see it.
const phone = params.get('phone') === '1';
const api = fakeApi({
  dev: params.get('dev') !== '0',
  ...(phone ? { mobileLayout: true, setVirtualAction: () => {} } : {}),
});
let ui: ReturnType<typeof mountUi>;
try {
  ui = mountUi(uiRoot, api);
} catch (err: unknown) {
  uiRoot.textContent = `UI workbench failed to mount: ${String(err)}`;
  throw err;
}
if (scaleParam) {
  const host = uiRoot.querySelector<HTMLElement>('.aw-ui');
  host?.style.setProperty('--aw-scale', scaleParam);
}
if (params.get('collapsed') === '1') {
  for (const btn of uiRoot.querySelectorAll<HTMLButtonElement>('button.aw-collapse')) {
    btn.click();
  }
}
if (params.get('clean') === '1') {
  ui.toggleCleanView?.(true);
}

// A fake sim: the day advances at the chosen speed.
let day = api.initial.dayFraction;
let scale = api.initial.timeScale;
const dayLengthS = api.initial.ring.dayLengthS;
api.setTimeScale = (x) => {
  scale = x;
};
api.setTimeOfDay = (f) => {
  day = f;
};
const dayTimer = setInterval(() => {
  day = (day + (scale * 0.5) / dayLengthS) % 1;
  ui.update({ dayFraction: day, address: { ...api.initial.address, t: day } });
}, 500);

// Fake telemetry, every second, exercising OK, WARN (>80%) and OVER (>100%) states.
const jitter = (v: number) => v * (0.94 + Math.random() * 0.12);
const hist = (th: ObsRecord['th'], n: string, p95: number): ObsRecord => {
  const p = jitter(p95);
  return {
    k: 'hist',
    n,
    th,
    t: Date.now(),
    count: 60,
    p50: p * 0.6,
    p95: p,
    p99: p * 1.15,
    max: p * 1.35,
  };
};
const feed = () =>
  ui.sink.write([
    hist('main', UI_UPDATE_METRIC, 0.24),
    hist('render', frameMetric('render'), 2.65), // WARN vs 3 ms
    hist('sim', tickMetric('sim'), 2.25), // OVER vs 2 ms
    hist('render', gpuPassMetric('sky'), 1.1),
    hist('render', gpuPassMetric('terrain'), 3.6),
    hist('render', gpuPassMetric('atmosphere'), 0.8),
    hist('render', renderPhaseMetric('cull'), 0.3),
    hist('render', renderPhaseMetric('upload'), 0.7),
    { k: 'count', n: tilesMetric('queue'), th: 'render', t: Date.now(), v: Math.round(jitter(14)) },
    { k: 'count', n: memMetric('ua.bytes'), th: 'main', t: Date.now(), v: 312e6 },
  ]);
feed();
const feedTimer = setInterval(feed, 1000);
ui.sink.write([
  {
    k: 'error',
    th: 'render',
    t: Date.now(),
    msg: 'GPUValidationError: texture usage mismatch (fake)',
  },
  { k: 'error', th: 'gen1', t: Date.now(), msg: 'tile 4/12/9 took 31 ms (fake)' },
]);

window.addEventListener(
  'pagehide',
  () => {
    clearInterval(dayTimer);
    clearInterval(feedTimer);
    ui.destroy();
  },
  { once: true },
);
window.addEventListener('pageshow', (ev) => {
  if (ev.persisted) window.location.reload();
});
