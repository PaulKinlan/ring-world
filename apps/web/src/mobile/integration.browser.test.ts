// Task mobile-integration (#476): the real page, booted with no `?flags=` at all, first as
// an emulated phone (844x390 landscape, touch, device pixel ratio 3, coarse pointer, all
// through Chrome DevTools Protocol device emulation, so `(pointer: coarse)` and the touch
// events are the browser's own), then as a laptop. On the phone: the tap-to-start step,
// a left thumb drag that walks, a right thumb drag that turns the view, the Menu sheet
// opening and closing and handing input back, and nothing but the touch controls in the
// thumb zones. On the laptop: the same overlay and first frame as with the two phone
// flags switched off (what main did before this task).
import type { SimToMain } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';

type View = Extract<SimToMain, { type: 'view' }>;

const RING = 'tessaly-dawn';
const PHONE = { width: 844, height: 390, dpr: 3 } as const;
const LAPTOP = { width: 1280, height: 720 } as const;
/** The two flags this task made default; switching both off is main before it. */
const BEFORE = ['no-input-touch-and-drag-look', 'no-ui-mobile-layout'];

let sk: Skeleton | undefined;
let emulating = false;

beforeEach(() => setTelemetry(false));
afterEach(async () => {
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  if (emulating) {
    const s = cdp();
    await s.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await s.send('Emulation.clearDeviceMetricsOverride');
    emulating = false;
  }
  await page.viewport(LAPTOP.width, LAPTOP.height);
});

async function until<T>(
  f: () => T | undefined | null | false,
  ms = 20_000,
  what = 'condition',
): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== null && v !== false) return v;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Emulates the phone: viewport, device pixel ratio, mobile, touch (coarse, no hover). */
async function emulatePhone(): Promise<void> {
  await page.viewport(PHONE.width, PHONE.height);
  const s = cdp();
  await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: PHONE.width,
    height: PHONE.height,
    deviceScaleFactor: PHONE.dpr,
    mobile: true,
  });
  emulating = true;
  await until(
    () => matchMedia('(pointer: coarse)').matches && innerWidth === PHONE.width,
    5_000,
    'phone emulation',
  );
}

interface Page {
  sk: Skeleton;
  canvas: HTMLCanvasElement;
  views: View[];
}

/** The page as main.ts starts it, at /r/<ring> with `search` (no flags unless given). */
function boot(search = ''): Page {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block';
  canvas.tabIndex = 0;
  const message = document.createElement('div');
  message.hidden = true;
  document.body.append(canvas, message);
  sk = startSkeleton({
    canvas,
    message,
    location: { pathname: `/r/${RING}`, search, hash: '' },
    history: { state: null, replaceState: () => {} },
    telemetry: false,
    reload: null,
    random: () => 0.5,
  });
  const views: View[] = [];
  sk.app.sim?.on('view', (m) => views.push(m));
  return { sk, canvas, views };
}

/** Waits for a `view` message sent after this call (sim sends two a second). */
async function nextView(p: Page): Promise<View> {
  const n = p.views.length;
  return until(() => p.views[n], 20_000, 'a view message');
}

type Pt = { x: number; y: number };

/** One finger: down at `from`, slides to `to`, holds there `holdMs`, lifts. */
async function touchDrag(from: Pt, to: Pt, holdMs = 700): Promise<void> {
  const s = cdp();
  const at = (p: Pt) => [{ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(p) });
    await sleep(16);
  }
  await sleep(holdMs);
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** A tap at the centre of `el`. */
async function tapOn(el: Element): Promise<void> {
  const r = el.getBoundingClientRect();
  const s = cdp();
  const p = [{ x: r.left + r.width / 2, y: r.top + r.height / 2, id: 2 }];
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: p });
  await sleep(40);
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/**
 * The thumb zones as `@arcward/ui` defines them (mobile-layout.ts `thumbZones`, not
 * exported from the package): the lower 60% of the viewport's left and right thirds.
 */
function inThumbZone(r: DOMRect, w: number, h: number): 'left' | 'right' | null {
  if (r.width <= 0 || r.height <= 0) return null;
  const top = h * 0.4;
  if (r.bottom <= top) return null;
  if (r.left < w / 3) return 'left';
  if (r.right > w - w / 3) return 'right';
  return null;
}

/** Every visible box on the page, other than the touch controls, that enters a thumb zone. */
function thumbZoneOffenders(): string[] {
  const out: string[] = [];
  const els = document.querySelectorAll<HTMLElement>(
    '.aw-panel, .aw-panel *, .aw-menu-btn, .aw-toast, .aw-restore, .aw-lock-hint, .aw-mobile-full, .aw-mobile-hint',
  );
  for (const el of els) {
    if (el.closest('[data-panel="touch-controls"]') || el.closest('dialog:not([open])')) continue;
    if (el.hidden || el.closest('[hidden]')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const zone = inThumbZone(el.getBoundingClientRect(), innerWidth, innerHeight);
    if (zone) {
      const name = el.closest<HTMLElement>('[data-panel]')?.dataset.panel ?? el.className;
      out.push(`${name} (${zone})`);
    }
  }
  return [...new Set(out)];
}

const moved = (a: View, b: View) => Math.hypot(a.pos.s - b.pos.s, a.pos.u - b.pos.u);
const turned = (a: View, b: View) => Math.abs(a.look[0] - b.look[0]) + Math.abs(a.look[1] - b.look[1]);

describe('mobile first slice on an emulated phone (844x390, touch, dpr 3)', () => {
  it('starts with a tap, walks and looks by thumb, opens the Menu, and keeps thumb zones clear', async () => {
    const t0 = performance.now();
    const mark = (what: string) => console.log(`[phone] ${what} ${Math.round(performance.now() - t0)} ms`);
    await emulatePhone();
    expect(devicePixelRatio).toBe(PHONE.dpr);
    const p = boot();
    expect(await p.sk.app.started).toBe(true);
    expect(await p.sk.applied).toBe(true);
    // No flags in the link: the phone parts are defaults now.
    const on = p.sk.app.flags;
    for (const f of ['input-touch-and-drag-look', 'ui-mobile-layout', 'mobile-shell']) {
      expect(on).toContain(f);
    }

    mark('The tap-to-start ');
    // The tap-to-start step shows over the game, and one tap takes it away.
    const start = await until(
      () => document.querySelector<HTMLButtonElement>('.aw-mobile-start'),
      5_000,
      'the tap-to-start button',
    );
    expect(start.textContent).toBe('Tap to start');
    await tapOn(start);
    await until(() => !start.isConnected, 5_000, 'tap to start to go');

    mark('The phone overlay');
    // The phone overlay: Menu button, touch controls showing.
    const menu = await until(
      () => document.querySelector<HTMLButtonElement>('#arcward-ui .aw-phone .aw-menu-btn'),
      20_000,
      'the phone layout Menu button',
    );
    const pad = await until(
      () => document.querySelector<HTMLElement>('[data-panel="touch-controls"]:not([hidden])'),
      10_000,
      'the touch controls',
    );
    expect(pad.getBoundingClientRect().right).toBeGreaterThan(PHONE.width - 40);

    mark('Left thumb:');
    // Left thumb: drag up from low on the left walks forward.
    const before = await nextView(p);
    mark('view');
    await touchDrag({ x: 140, y: 300 }, { x: 140, y: 230 });
    mark('drag');
    const walked = await nextView(p);
    mark('view2');
    expect(moved(walked, before)).toBeGreaterThan(0.5);

    mark('Right thumb:');
    // Right thumb: a sideways drag in the right half turns the view.
    const preLook = await nextView(p);
    await touchDrag({ x: 560, y: 180 }, { x: 680, y: 180 }, 200);
    const looked = await nextView(p);
    expect(turned(looked, preLook)).toBeGreaterThan(0.05);

    mark('Menu opens');
    // Menu opens the sheet and closes it again; input works again afterwards.
    await tapOn(menu);
    const sheet = await until(
      () => document.querySelector<HTMLDialogElement>('dialog.aw-sheet[open]'),
      5_000,
      'the Menu sheet to open',
    );
    const close = await until(
      () =>
        [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(
          (b) => /close/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''),
        ),
      5_000,
      'the sheet Close button',
    );
    await tapOn(close);
    await until(() => !sheet.open, 5_000, 'the Menu sheet to close');
    const after = await nextView(p);
    await touchDrag({ x: 140, y: 300 }, { x: 140, y: 230 });
    const walkedAgain = await nextView(p);
    expect(moved(walkedAgain, after)).toBeGreaterThan(0.5);

    mark('The full-screen r');
    // The full-screen return button (headless refuses full screen in this frame, so the
    // button is offered) and every panel stay out of both thumb zones.
    if (document.fullscreenElement) await document.exitFullscreen();
    const full = await until(
      () => document.querySelector<HTMLButtonElement>('.aw-mobile-full:not([hidden])'),
      5_000,
      'the full-screen return button',
    );
    expect(inThumbZone(full.getBoundingClientRect(), innerWidth, innerHeight)).toBeNull();
    expect(thumbZoneOffenders()).toEqual([]);
  }, 120_000);
});

/** Where each visible overlay panel sits, to 4 px. */
function overlayLayout(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of document.querySelectorAll<HTMLElement>('#arcward-ui [data-panel]')) {
    const name = el.dataset.panel ?? '?';
    const cs = getComputedStyle(el);
    if (el.hidden || cs.display === 'none') {
      out[name] = 'hidden';
      continue;
    }
    const r = el.getBoundingClientRect();
    const q = (v: number) => Math.round(v / 4) * 4;
    out[name] = `${q(r.left)},${q(r.top)} ${q(r.width)}x${q(r.height)}`;
  }
  return out;
}

async function laptopPage(search: string) {
  const p = boot(search);
  expect(await p.sk.app.started).toBe(true);
  expect(await p.sk.applied).toBe(true);
  await until(
    () => document.querySelectorAll('#arcward-ui [data-panel]').length > 3,
    20_000,
    'the overlay',
  );
  await sleep(300);
  const layout = overlayLayout();
  const phone = document.querySelector('#arcward-ui .aw-phone') !== null;
  const startStep = document.querySelector('.aw-mobile-start') !== null;
  const frame = await Promise.race([p.sk.app.firstFrame, sleep(20_000).then(() => -1)]);
  const size = `${p.canvas.width}x${p.canvas.height}`;
  const out = { layout, phone, startStep, drew: frame > 0, size };
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
  return out;
}

describe('a laptop is unchanged (1280x720, mouse)', () => {
  it('has the same overlay and first frame as with the phone flags off', async () => {
    await page.viewport(LAPTOP.width, LAPTOP.height);
    expect(matchMedia('(pointer: coarse)').matches).toBe(false);
    const now = await laptopPage('');
    const main = await laptopPage(`?flags=${BEFORE.join(',')}`);
    expect(now.phone).toBe(false);
    expect(now.startStep).toBe(false);
    expect(now.layout['touch-controls'] ?? 'hidden').toBe('hidden');
    console.log(JSON.stringify(now), JSON.stringify(main));
    expect(now).toEqual(main);
  }, 120_000);
});
