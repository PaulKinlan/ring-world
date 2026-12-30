// Task mobile-integration (#476): the real page, booted with no `?flags=` at all, first as
// an emulated phone (844x390 landscape, touch, device pixel ratio 3, coarse pointer, set
// through Chrome DevTools Protocol device emulation, so `(pointer: coarse)` is the
// browser's own), then as a laptop. On the phone: the tap-to-start step, a left thumb
// drag that walks, a right thumb drag that turns the view, the Menu sheet opening and
// closing and handing input back, and nothing but the touch controls in the thumb zones. On the laptop: the same overlay and first frame as with the two phone
// flags switched off (what main did before this task).
import { LOOK_RAD_PER_PX, type SimToMain } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import { UNSUPPORTED_ID } from './quality/unsupported.ts';

type View = Extract<SimToMain, { type: 'view' }>;

const RING = 'tessaly-dawn';
const PHONE = { width: 844, height: 390, dpr: 3 } as const;
const LAPTOP = { width: 1280, height: 720 } as const;
/** The two flags this task made default; switching both off is main before it. */
const BEFORE = ['no-input-touch-and-drag-look', 'no-ui-mobile-layout'];
/**
 * Defaults (since 2026-12-11) that change the overlay from load to load: the arrival flags
 * move the start view after boot, and the living ring feeds the contextual HUD, which shows
 * panels such as the caves readout when world data says so, at a time that varies.
 */
const STILL = ['no-first-light', 'no-app-sector-link-landing', 'no-living-ring'];

let sk: Skeleton | undefined;
let emulating = false;

beforeEach(() => setTelemetry(false));
afterEach(async () => {
  await sk?.stopAsync?.();
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  if (emulating) {
    const s = devtools();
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
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== null && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** The DevTools session of the test page (Playwright provider; vitest types it as empty). */
const devtools = () =>
  cdp() as unknown as { send(method: string, params?: Record<string, unknown>): Promise<unknown> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Emulates the phone: viewport, device pixel ratio, mobile, touch (coarse, no hover). */
async function emulatePhone(
  dims: { width: number; height: number; dpr: number } = PHONE,
): Promise<void> {
  await page.viewport(dims.width, dims.height);
  const s = devtools();
  await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: dims.width,
    height: dims.height,
    deviceScaleFactor: dims.dpr,
    mobile: true,
  });
  emulating = true;
  await until(
    () => matchMedia('(pointer: coarse)').matches && innerWidth === dims.width,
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
function boot(search = '', dpr = 0.5): Page {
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
    genWorkers: 1,
    quality: 'low',
    // Keep the real CSS viewport, emulated devicePixelRatio and render worker. Only
    // reduce the initial drawing buffer: phone controls and laptop parity don't need
    // full-resolution WebGPU work competing with Vitest's heartbeat (#6374, #6457).
    dpr,
  });
  const views: View[] = [];
  sk.app.sim?.on('view', (m) => views.push(m));
  return { sk, canvas, views };
}

/** Waits for a `view` message received after this call (sim sends two a second). */
async function nextView(p: Page): Promise<View> {
  const n = p.views.length;
  return until(() => p.views[n], 20_000, 'a view message');
}

type Pt = { x: number; y: number };

/**
 * Touch pointer events at a viewport point, sent to whatever is on top there, as the
 * browser would. Not DevTools' Input.dispatchTouchEvent: each of those waits for a
 * compositor frame, and with software WebGPU drawing the real page that is seconds per
 * event (one tap and one drag took 48 s) and a tap can be lost when the machine is busy,
 * while the input package and the overlay see the same pointer events either way.
 */
let nextPointerId = 10;

/**
 * This test is about controls, not the picture. Where this browser has no WebGPU adapter
 * (GitHub's runners) or loses its software GPU device, the phone shows its
 * full-screen "cannot run Arcward" message (mobile-quality-tier) over everything, as it
 * should; the test notes that and sets the message aside so the controls under it can
 * still be checked. Sim and input do not need the GPU.
 */
function setAsideUnsupported(): void {
  const screen = document.getElementById(UNSUPPORTED_ID);
  if (!screen) return;
  console.warn(`phone test: set aside the unsupported screen (${screen.dataset.reason})`);
  screen.remove();
}

function touchEvent(type: string, at: Pt, pointerId: number): Element {
  setAsideUnsupported();
  const el = document.elementFromPoint(at.x, at.y);
  if (!el) throw new Error(`nothing at ${at.x},${at.y}`);
  el.dispatchEvent(
    new PointerEvent(type, {
      pointerId,
      pointerType: 'touch',
      isPrimary: true,
      clientX: at.x,
      clientY: at.y,
      width: 8,
      height: 8,
      pressure: type === 'pointerup' ? 0 : 0.5,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
  return el;
}

/** One finger: down at `from`, slides to `to`, holds there `holdMs`, lifts. Returns what it touched. */
async function touchDrag(from: Pt, to: Pt, holdMs = 700): Promise<Element> {
  const id = nextPointerId++;
  const hit = touchEvent('pointerdown', from, id);
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    const p = {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    };
    hit.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: id,
        pointerType: 'touch',
        isPrimary: true,
        clientX: p.x,
        clientY: p.y,
        pressure: 0.5,
        bubbles: true,
        composed: true,
      }),
    );
    await sleep(10);
  }
  await sleep(holdMs);
  hit.dispatchEvent(
    new PointerEvent('pointerup', {
      pointerId: id,
      pointerType: 'touch',
      isPrimary: true,
      clientX: to.x,
      clientY: to.y,
      bubbles: true,
      composed: true,
    }),
  );
  return hit;
}

/** A tap at the centre of `el`, once it is what is on top there; then it gets the click. */
async function tapOn(el: HTMLElement): Promise<void> {
  const centre = (): Pt => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  // The overlay can still be laying out (a panel fading, the sheet opening) for a moment.
  await until(
    () => {
      setAsideUnsupported();
      const at = centre();
      const top = document.elementFromPoint(at.x, at.y);
      return top !== null && el.contains(top);
    },
    5_000,
    `${el.className || el.tagName} to be on top at its centre`,
  );
  const at = centre();
  const id = nextPointerId++;
  touchEvent('pointerdown', at, id);
  touchEvent('pointerup', at, id);
  el.click();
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
const turned = (a: View, b: View) =>
  Math.abs(a.look[0] - b.look[0]) + Math.abs(a.look[1] - b.look[1]);

describe('mobile first slice on an emulated phone (844x390, touch, dpr 3)', () => {
  it('starts with a tap, walks and looks by thumb, opens the Menu, and keeps thumb zones clear', async () => {
    await emulatePhone();
    expect(devicePixelRatio).toBe(PHONE.dpr);
    const p = boot();
    expect(p.sk.app.backingSize).toMatchObject({ width: 422, height: 195 });
    expect(await p.sk.app.started).toBe(true);
    expect(await p.sk.applied).toBe(true);
    // No flags in the link: the phone parts are defaults now.
    const on = p.sk.app.flags;
    for (const f of ['input-touch-and-drag-look', 'ui-mobile-layout', 'mobile-shell']) {
      expect(on).toContain(f);
    }

    // The tap-to-start step shows over the game, and one tap takes it away.
    const start = await until(
      () => document.querySelector<HTMLButtonElement>('.aw-mobile-start'),
      5_000,
      'the tap-to-start button',
    );
    expect(start.textContent).toBe('Tap to start');
    // WORKAROUND(#7515): remove the pre-tap wait once delayed First Light framing
    // respects earlier thumb input. Render failure skips the post-paint flags.
    await until(
      () => document.querySelector('.aw-first-light') ?? document.getElementById(UNSUPPORTED_ID),
      20_000,
      'arrival guide or unsupported screen',
    );
    await tapOn(start);
    await until(() => !start.isConnected, 5_000, 'tap to start to go');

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

    // Left thumb: drag up from low on the left walks forward.
    const before = await nextView(p);
    expect(await touchDrag({ x: 140, y: 300 }, { x: 140, y: 230 }, 400)).toBe(p.canvas);
    const walked = await nextView(p);
    expect(moved(walked, before)).toBeGreaterThan(0.5);

    // Right thumb: a sideways drag in the right half turns the view.
    const preLook = await nextView(p);
    const from = { x: 560, y: 180 };
    const to = { x: 680, y: 180 };
    expect(await touchDrag(from, to, 150)).toBe(p.canvas);
    // A queued view can predate the last pointermove. In both snapshot modes,
    // wait for the yaw from all six moves at the default touch scale (1.4).
    const expectedYaw = preLook.look[0] + (to.x - from.x) * 1.4 * LOOK_RAD_PER_PX;
    const first = p.views.length;
    const looked = await until(
      () =>
        p.views.find((view, index) => {
          if (index < first) return false;
          const delta = view.look[0] - expectedYaw;
          return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < 0.001;
        }),
      20_000,
      'sim yaw after the full right-thumb drag',
    );
    expect(turned(looked, preLook)).toBeGreaterThan(0.05);

    // Menu opens the sheet and closes it again; input works again afterwards.
    await tapOn(menu);
    const sheet = await until(
      () => document.querySelector<HTMLDialogElement>('dialog.aw-sheet[open]'),
      5_000,
      'the Menu sheet to open',
    );
    const close = await until(
      () =>
        [...sheet.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          /close/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''),
        ),
      5_000,
      'the sheet Close button',
    );
    await tapOn(close);
    await until(() => !sheet.open, 5_000, 'the Menu sheet to close');
    const after = await nextView(p);
    expect(await touchDrag({ x: 140, y: 300 }, { x: 140, y: 230 }, 400)).toBe(p.canvas);
    const walkedAgain = await nextView(p);
    expect(moved(walkedAgain, after)).toBeGreaterThan(0.5);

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
  }, 60_000);

  it('keeps 390x844 portrait rotate hint unclipped, >=44px coarse tap targets across HUD & Fly controls, Tab trap inside Menu, and thumb zones clear (#5290)', async () => {
    const PORTRAIT = { width: 390, height: 844, dpr: 3 } as const;
    await emulatePhone(PORTRAIT);
    expect(matchMedia('(pointer: coarse)').matches).toBe(true);
    expect(devicePixelRatio).toBe(PORTRAIT.dpr);
    const p = boot();
    expect(p.sk.app.backingSize).toMatchObject({ width: 195, height: 422 });
    expect(await p.sk.app.started).toBe(true);
    expect(await p.sk.applied).toBe(true);

    const start = await until(
      () => document.querySelector<HTMLButtonElement>('.aw-mobile-start'),
      5_000,
      'portrait tap-to-start',
    );
    await tapOn(start);
    await until(() => !start.isConnected, 5_000, 'portrait tap-to-start dismiss');

    const menu = await until(
      () => document.querySelector<HTMLButtonElement>('#arcward-ui .aw-phone .aw-menu-btn'),
      20_000,
      'portrait menu button',
    );
    const pad = await until(
      () => document.querySelector<HTMLElement>('[data-panel="touch-controls"]:not([hidden])'),
      10_000,
      'portrait touch controls',
    );
    const full = await until(
      () => document.querySelector<HTMLButtonElement>('.aw-mobile-full:not([hidden])'),
      5_000,
      'portrait fullscreen button',
    );
    const hint = await until(
      () => document.querySelector<HTMLElement>('.aw-mobile-hint:not([hidden])'),
      5_000,
      'portrait rotate hint',
    );

    const fullRect = full.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const hintRect = hint.getBoundingClientRect();
    expect(fullRect.width).toBeGreaterThanOrEqual(44);
    expect(fullRect.height).toBeGreaterThanOrEqual(44);
    expect(menuRect.width).toBeGreaterThanOrEqual(44);
    expect(menuRect.height).toBeGreaterThanOrEqual(44);
    expect(hint.scrollHeight).toBeLessThanOrEqual(hint.clientHeight + 2);
    expect(hintRect.left).toBeGreaterThanOrEqual(fullRect.right - 1);
    expect(hintRect.right).toBeLessThanOrEqual(menuRect.left + 1);

    // Larger saved text grows the Menu button; the hint makes room and stays readable (#7566).
    const ui = document.querySelector<HTMLElement>('#arcward-ui .aw-ui');
    for (const scale of ['1.5', '2']) {
      ui?.style.setProperty('--aw-scale', scale);
      document.documentElement.style.setProperty('--aw-ui-scale', scale);
      const grownMenu = menu.getBoundingClientRect();
      expect(grownMenu.width).toBeGreaterThan(menuRect.width);
      expect(hint.getBoundingClientRect().right).toBeLessThanOrEqual(grownMenu.left + 1);
      expect(hint.scrollHeight).toBeLessThanOrEqual(hint.clientHeight + 2);
    }
    ui?.style.removeProperty('--aw-scale');
    document.documentElement.style.removeProperty('--aw-ui-scale');

    const phoneTop = document.querySelector<HTMLElement>('.aw-phone-top');
    if (phoneTop) {
      expect(phoneTop.getBoundingClientRect().top).toBeGreaterThanOrEqual(hintRect.bottom - 1);
    }

    // Touch controls buttons and Fly speed slider both meet >= 44px tap targets cleanly.
    const flyBtn = pad.querySelector<HTMLButtonElement>('[data-action="fly"]') as HTMLButtonElement;
    expect(flyBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(flyBtn.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    await tapOn(flyBtn);
    const range = await until(
      () =>
        pad.querySelector<HTMLInputElement>('.aw-touch-speed:not([hidden]) input[type="range"]'),
      5_000,
      'portrait fly speed slider',
    );
    expect(range.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    // Open Menu sheet: interactive buttons meet >= 44px coarse targets and Tab wraps cleanly.
    await tapOn(menu);
    const sheet = await until(
      () => document.querySelector<HTMLDialogElement>('dialog.aw-sheet[open]'),
      5_000,
      'portrait menu sheet',
    );
    const closeBtn = sheet.querySelector<HTMLButtonElement>('.aw-sheet-close') as HTMLButtonElement;
    expect(closeBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(closeBtn.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    for (const sel of ['.aw-help-trigger', '.aw-opt-trigger', '.aw-p-quality button']) {
      const btn = sheet.querySelector<HTMLElement>(sel);
      if (btn && !btn.closest('[hidden]') && getComputedStyle(btn).display !== 'none') {
        const r = btn.getBoundingClientRect();
        expect(r.height, `${sel} height`).toBeGreaterThanOrEqual(44);
        expect(r.width, `${sel} width`).toBeGreaterThanOrEqual(44);
      }
    }

    const focusables = [
      ...sheet.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(
      (n) =>
        !n.hidden &&
        n.closest('[hidden]') === null &&
        n.tabIndex >= 0 &&
        getComputedStyle(n).display !== 'none',
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    expect(first && last && first !== last).toBe(true);
    last?.focus();
    sheet.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(first);

    await tapOn(closeBtn);
    await until(() => !sheet.open, 5_000, 'portrait sheet close');
    expect(thumbZoneOffenders()).toEqual([]);
  }, 60_000);
});

/** Where each visible overlay panel sits, to 4 px. */
function overlayLayout(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of document.querySelectorAll<HTMLElement>('#arcward-ui [data-panel]')) {
    const name = el.dataset.panel ?? '?';
    // On bare `/` (`#5224`), `audio-captions` starts hidden with no persistent controls bar and
    // only appears transiently when an async soundscape/audio-director cue fires (then hides again
    // after `CAPTION_TTL_MS`). Exclude it from the layout-settle snapshot so load-to-load cue
    // timing cannot flake laptop parity (#5386); its laptop CSS anchor is checked deterministically
    // via `audioCaptionsAnchor` below.
    if (name === 'audio-captions') continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    // Treat panels hidden via CSS visibility/opacity or collapsed to zero area (for example,
    // dormant telemetry panels collapsed by `contextual-hud` with `max-height: 0; opacity: 0;
    // visibility: hidden; transform: translateY(4px)`) as hidden so mid-transition 4 px shifts
    // on invisible 0-height boxes never cause false layout diffs (#4838).
    if (
      el.hidden ||
      cs.display === 'none' ||
      cs.visibility === 'hidden' ||
      Number(cs.opacity) === 0 ||
      r.width <= 0 ||
      r.height <= 0
    ) {
      out[name] = 'hidden';
      continue;
    }
    const q = (v: number) => Math.round(v / 4) * 4;
    // The perf HUD grows downward with what it has measured so far; its anchor is what counts.
    out[name] =
      name === 'perf-hud'
        ? `${q(r.left)},${q(r.top)}`
        : `${q(r.left)},${q(r.top)} ${q(r.width)}x${q(r.height)}`;
  }
  return out;
}

/** True while any overlay panel still has a running finite CSS transition or animation (#4838). */
function hasFinitePanelAnimation(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>('#arcward-ui [data-panel]')) {
    // A child such as the craft instruments can still be transitioning inside a static panel.
    for (const anim of el.getAnimations({ subtree: true })) {
      if (anim.playState !== 'running') continue;
      const timing = anim.effect?.getComputedTiming?.();
      if (timing && timing.iterations === Number.POSITIVE_INFINITY) continue;
      return true;
    }
  }
  return false;
}

/** Require two matching 300 ms intervals, starting with an animation-free capture. */
async function settledOverlayLayout(search: string): Promise<Record<string, string>> {
  let previous: string | undefined;
  let matches = 0;
  for (let i = 0; i <= 24; i++) {
    if (i > 0) await sleep(300);
    const layout = overlayLayout();
    const sample = hasFinitePanelAnimation() ? undefined : JSON.stringify(layout);
    matches = sample !== undefined && sample === previous ? matches + 1 : 0;
    if (matches === 2) return layout;
    previous = sample;
  }
  throw new Error(`Laptop overlay did not settle for ${search}: ${previous ?? 'still animating'}`);
}

/** Whether this browser can present WebGPU frames to a canvas (not on GitHub's runners). */
async function canPresent(): Promise<boolean> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return false;
  const device = await adapter.requestDevice();
  let ctx: GPUCanvasContext | null = null;
  try {
    ctx = new OffscreenCanvas(4, 4).getContext('webgpu') as GPUCanvasContext;
    ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    const enc = device.createCommandEncoder();
    enc
      .beginRenderPass({
        colorAttachments: [
          { view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
      })
      .end();
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    return true;
  } catch {
    return false;
  } finally {
    try {
      ctx?.unconfigure();
    } catch {
      // Ignore unconfigure errors if context creation or configure failed.
    }
    // Queue completion covers the clear, not teardown. Don't start the first laptop
    // worker while Chromium still has the probe device pending destruction (#6374).
    device.destroy();
    await device.lost;
  }
}

/**
 * Eagerly-hydrating feature flags whose `@arcward/ui` panels load asynchronously inside
 * `#arcward-ui [data-panel="<id>"]` after boot (`packages/ui/src/lazy.ts`, #5050).
 * Dormant zero-import flags (`flag-hub`, `world-lab`, `coriolis-hops`, `rim-ascender`,
 * `hydro-skimmer`) intentionally stay empty until triggered by hotkey/launcher and are excluded.
 */
const LAZY_FLAG_TO_PANEL: readonly (readonly [flagName: string, panelId: string])[] = [
  ['physical-artifacts', 'artifacts'],
  ['signal-cairns', 'cairns'],
  ['echo-stones', 'echo-stones'],
  ['fauna', 'fauna-guide'],
];

async function laptopPage(search: string) {
  // Both parity boots keep the 1280×720 layout but draw only 320×180 (#7251).
  const p = boot(search, 0.25);
  expect(await p.sk.app.started).toBe(true);
  expect(await p.sk.applied).toBe(true);
  await until(
    () => document.querySelectorAll('#arcward-ui [data-panel]').length > 3,
    20_000,
    'the overlay',
  );
  // Wait for lazy `contextual-hud` to finish its dynamic import and mark `<html>` active so
  // dormant panels (`caves-hud`, `craft`, `thermals`, `weather-hud`) settle identically on
  // cold-cache and warm-cache boots (#4838).
  const activeFlags = new Set(p.sk.flags.map((f) => f.name));
  if (activeFlags.has('contextual-hud')) {
    await until(
      () => document.documentElement.getAttribute('data-chud-active') === 'true',
      15_000,
      'contextual-hud to attach',
    );
  }
  // Wait for every active flag's lazy-loaded UI panel to finish both dynamic import hops
  // (flag boot module -> `DORMANT_PANEL_SPECS` panel module) so the stability poll below cannot
  // exit prematurely during a cold Vite transform gap between boots (#5050).
  const expectedLazyPanels = LAZY_FLAG_TO_PANEL.filter(([flagName]) =>
    activeFlags.has(flagName),
  ).map(([, panelId]) => panelId);
  if (expectedLazyPanels.length > 0) {
    await until(
      () =>
        expectedLazyPanels.every((panelId) => {
          const el = document.querySelector<HTMLElement>(`#arcward-ui [data-panel="${panelId}"]`);
          return el !== null && el.childElementCount > 0;
        }),
      20_000,
      `lazy overlay panels (${expectedLazyPanels.join(', ')}) to hydrate`,
    );
  }
  // Wait for the first sim `view` message to reach the overlay so `[data-panel="mode"]` has
  // populated its inline readout (`252 px -> 348 px`) on both boots before measuring (#4838).
  if (p.sk.app.sim) {
    await until(
      () => {
        if (p.views.length === 0) return false;
        const ro = document.querySelector<HTMLElement>(
          '[data-panel="mode"] [data-role="mode-readout"]',
        );
        return ro !== null && !ro.hidden && (ro.textContent ?? '').trim().length > 0;
      },
      20_000,
      'the first sim view and mode readout',
    );
  }
  const frame = await Promise.race([p.sk.app.firstFrame, sleep(20_000).then(() => -1)]);
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const layout = await settledOverlayLayout(search);
  const phone = document.querySelector('#arcward-ui .aw-phone') !== null;
  const startStep = document.querySelector('.aw-mobile-start') !== null;
  // Verify `audio-captions` keeps identical laptop CSS anchoring regardless of async cue arrival (#5386).
  const captionsEl = document.querySelector<HTMLElement>(
    '#arcward-ui [data-panel="audio-captions"]',
  );
  const captionsStyle = captionsEl ? getComputedStyle(captionsEl) : null;
  const audioCaptionsAnchor = captionsStyle
    ? `${captionsStyle.position}:${captionsStyle.bottom}`
    : 'missing';
  // Capture any dev-mode `[data-panel="errors"]` text so a boot-time error on one run prints a
  // self-diagnosing report if the laptop parity check fails (#5044).
  const errorsText =
    document.querySelector<HTMLElement>('#arcward-ui [data-panel="errors"]')?.textContent?.trim() ??
    '';
  // The canvas box (the drawing buffer belongs to the render worker once transferred).
  const box = p.canvas.getBoundingClientRect();
  const size = `${box.width}x${box.height}`;
  const backing = p.sk.app.backingSize;
  const result = { layout, audioCaptionsAnchor, phone, startStep, drew: frame > 0, size, backing };
  await sk?.stopAsync?.();
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
  return { result, errorsText };
}

describe('a laptop is unchanged (1280x720, mouse)', () => {
  it('waits for a panel child changing the panel size but not a looping indicator', () => {
    const root = document.createElement('div');
    root.id = 'arcward-ui';
    const panel = document.createElement('div');
    panel.dataset.panel = 'craft';
    const instruments = document.createElement('div');
    panel.append(instruments);
    root.append(panel);
    document.body.append(root);
    instruments.animate({ opacity: [0, 1] }, { duration: 500, iterations: Infinity });
    const expand = instruments.animate(
      { height: ['0px', '64px'] },
      { duration: 220, fill: 'both' },
    );
    expect(hasFinitePanelAnimation()).toBe(true);
    expand.finish();
    expect(hasFinitePanelAnimation()).toBe(false);
  });

  it('has the same overlay and first frame as with the phone flags off', async () => {
    await page.viewport(LAPTOP.width, LAPTOP.height);
    expect(matchMedia('(pointer: coarse)').matches).toBe(false);
    const present = await canPresent();
    // Both loads leave out the arrival flags: they move the start view while the page
    // settles, which changes the live place text (and so panel sizes) from load to load.
    const now = await laptopPage(`?flags=${STILL.join(',')}`);
    const main = await laptopPage(`?flags=${[...BEFORE, ...STILL].join(',')}`);
    expect(now.result.phone).toBe(false);
    expect(now.result.startStep).toBe(false);
    expect(now.result.layout['touch-controls'] ?? 'hidden').toBe('hidden');
    if (present) {
      for (const run of [now, main]) {
        expect(run.errorsText).not.toMatch(/GPU device lost|Invalid Texture/i);
        const boot = run === now ? 'defaults' : 'phone flags off';
        expect(
          run.result.drew,
          `${boot}: no first frame; errors: ${run.errorsText || 'none'}`,
        ).toBe(true);
        expect(run.result.size).toBe('1280x720');
        expect(run.result.backing).toMatchObject({ width: 320, height: 180 });
      }
    } else {
      console.warn('laptop first frame not checked: this browser cannot present WebGPU frames');
    }
    if (JSON.stringify(now.result) !== JSON.stringify(main.result)) {
      const keys = new Set([...Object.keys(now.result.layout), ...Object.keys(main.result.layout)]);
      const layoutDiffs: Record<string, { now: string | undefined; main: string | undefined }> = {};
      for (const k of keys) {
        if (now.result.layout[k] !== main.result.layout[k]) {
          layoutDiffs[k] = { now: now.result.layout[k], main: main.result.layout[k] };
        }
      }
      console.error('[mobile-integration] laptop parity mismatch (#5044/#5050):', {
        layoutDiffs,
        nowErrors: now.errorsText || '(none)',
        mainErrors: main.errorsText || '(none)',
      });
    }
    expect(
      now.result,
      `laptop layout mismatch (now errors: ${JSON.stringify(now.errorsText || 'none')}; main errors: ${JSON.stringify(main.errorsText || 'none')})`,
    ).toEqual(main.result);
  }, 90_000);
});
