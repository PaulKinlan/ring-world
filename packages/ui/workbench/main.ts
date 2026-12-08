// Workbench: the overlay over a painted backdrop, driven by a fake game. `?dev=0` shows the
// release build. Fake obs records feed the HUD and errors panel.
import type { ObsRecord } from '@arcward/core';
import { mountUi } from '../src/index.ts';
import { fakeApi } from '../src/testing.ts';

const params = new URLSearchParams(location.search);
const api = fakeApi({ dev: params.get('dev') !== '0' });
const ui = mountUi(document.getElementById('ui') as HTMLElement, api);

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
setInterval(() => {
  day = (day + (scale * 0.5) / dayLengthS) % 1;
  ui.update({ dayFraction: day, address: { ...api.initial.address, t: day } });
}, 500);

// Fake telemetry, every second, as the hub would deliver it.
const jitter = (v: number) => v * (0.8 + Math.random() * 0.4);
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
    p99: p * 1.2,
    max: p * 1.5,
  };
};
const feed = () =>
  ui.sink.write([
    hist('main', 'ui.update', 0.3),
    hist('render', 'render.frame', 2.2),
    hist('sim', 'sim.tick', 0.9),
    hist('render', 'gpu.sky', 1.1),
    hist('render', 'gpu.terrain', 3.6),
    hist('render', 'gpu.atmosphere', 0.8),
    hist('render', 'render.cull', 0.3),
    hist('render', 'render.upload', 0.7),
    { k: 'count', n: 'tiles.queue', th: 'render', t: Date.now(), v: Math.round(jitter(14)) },
    { k: 'count', n: 'mem.ua.bytes', th: 'main', t: Date.now(), v: 312e6 },
  ]);
feed();
setInterval(feed, 1000);
ui.sink.write([
  {
    k: 'error',
    th: 'render',
    t: Date.now(),
    msg: 'GPUValidationError: texture usage mismatch (fake)',
  },
  { k: 'error', th: 'gen1', t: Date.now(), msg: 'tile 4/12/9 took 31 ms (fake)' },
]);
