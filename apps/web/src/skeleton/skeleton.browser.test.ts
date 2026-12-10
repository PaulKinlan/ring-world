// The walking skeleton end to end (task walking-skeleton): the real page starts the real
// render and sim workers, keyboard, mouse and gamepad input reach sim through the input
// snapshot, sim's view moves, and render presents frames. vitest.config.ts runs this
// cross-origin isolated (shared memory, and once more with ?flags=copy-snapshots);
// vitest.copy.config.ts runs it again on a page that is not isolated.
import type { SimToMain } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { defaultWorkers } from '../app.ts';
import { allFlags } from './flags.ts';
import {
  M15_HIFI_VISUAL_FLAGS,
  SKELETON_DEFAULT_FLAGS,
  SKELETON_HINT,
  type Skeleton,
  startSkeleton,
  statusText,
  viewSpeedMps,
} from './wire.ts';

type View = Extract<SimToMain, { type: 'view' }>;

const RING = 'tessaly-dawn';

let sk: Skeleton | undefined;
let restorePads: (() => void) | undefined;
beforeEach(() => setTelemetry(false));
afterEach(async () => {
  try {
    if (document.pointerLockElement) document.exitPointerLock?.();
  } catch {
    // Ignore if browser already exited pointer lock.
  }
  await sk?.stopAsync?.();
  sk?.stop();
  sk = undefined;
  restorePads?.();
  restorePads = undefined;
  document.body.replaceChildren();
});

async function until<T>(
  f: () => T | undefined | false,
  ms = 20_000,
  what = 'condition',
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether this browser can present WebGPU frames to a canvas (cached once per worker run). */
let canPresentPromise: Promise<boolean> | undefined;
function canPresent(): Promise<boolean> {
  if (canPresentPromise) return canPresentPromise;
  canPresentPromise = (async () => {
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
      device.destroy();
    }
  })();
  return canPresentPromise;
}

function makeNoopWorker(): Worker {
  return Object.assign(new EventTarget(), {
    postMessage: () => {},
    terminate: () => {},
  }) as unknown as Worker;
}

interface Page {
  sk: Skeleton;
  canvas: HTMLCanvasElement;
  message: HTMLElement;
  views: View[];
  render: string[];
  latest(): View;
}

function boot(flags: string[]): Page {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:320px;height:200px';
  canvas.tabIndex = 0;
  const message = document.createElement('div');
  message.hidden = true;
  document.body.append(canvas, message);
  const search = flags.length > 0 ? `?flags=${flags.join(',')}` : '';
  sk = startSkeleton({
    canvas,
    message,
    location: { pathname: `/r/${RING}`, search, hash: '' },
    history: { state: null, replaceState: () => {} },
    quality: 'low',
    genWorkers: 1,
    telemetry: false,
    reload: null,
    random: () => 0.5,
  });
  const views: View[] = [];
  const render: string[] = [];
  sk.app.sim?.on('view', (m) => views.push(m));
  sk.app.render?.on('ready', () => render.push('ready'));
  sk.app.render?.on('fatal', (m) => render.push(`fatal: ${m.reason}`));
  return {
    sk,
    canvas,
    message,
    views,
    render,
    latest: () => views[views.length - 1] as View,
  };
}

/** Waits for a `view` message sent after this call (sim sends two a second). */
async function nextView(p: Page): Promise<View> {
  const n = p.views.length;
  return until(() => p.views[n], 20_000, 'a view message');
}

function key(type: 'keydown' | 'keyup', code: string): void {
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

const distance = (a: View, b: View) => Math.hypot(a.pos.s - b.pos.s, a.pos.u - b.pos.u);

const modes: { label: string; flags: string[]; shared: boolean }[] = crossOriginIsolated
  ? [
      { label: 'shared memory', flags: [], shared: true },
      { label: 'copy fallback by flag', flags: ['copy-snapshots'], shared: false },
    ]
  : [{ label: 'copy fallback, page not isolated', flags: [], shared: false }];

/**
 * The plumbing tests below check workers, input, snapshots and presenting, not the
 * picture: they draw the debug grid instead of terrain and aerial perspective, which in
 * software WebGPU slow the page's frames enough to time out a canvas screenshot. The
 * defaults themselves are covered under 'defaults'.
 */
const PLUMBING = [
  'debug-grid',
  // Disables the entire default M1.5 visual stack (including atmo-hifi, micro-life, sky-delighters).
  'no-render-hifi',
  'no-render-terrain',
  'no-render-atmosphere',
  // Opt out of default-on procedural soundscape so `sk.flags` stays exact for plumbing tests.
  'no-audio-soundscape',
  // Default-on page flag (task lighter-graphics-offer, #4569); left out for the same reason.
  'no-lighter-graphics-offer',
  // The skeleton's own hint and status line are what these tests read.
  'no-ui-onboarding-and-privacy',
  // A page flag that only acts on touch devices; left out so `sk.flags` is the link's.
  'no-mobile-shell',
  // Only acts on coarse-pointer devices, but the flag list read below must stay exact.
  'no-mobile-quality-tier',
  // Phone defaults (task mobile-integration, #476): page flags with files, so left out
  // for the same reason as mobile-shell.
  'no-input-touch-and-drag-look',
  'no-ui-mobile-layout',
];

describe.each(modes)('walking skeleton ($label)', ({ flags, shared }) => {
  it('starts both workers, moves under keyboard and mouse, and presents a frame', async () => {
    const present = await canPresent();
    const p = boot([...flags, ...PLUMBING]);
    expect(await p.sk.app.started).toBe(true);
    expect(await p.sk.applied).toBe(true);
    expect(p.sk.app.shared).toBe(shared);
    expect(p.sk.flags.map((f) => f.name)).toEqual(flags);
    // This plumbing test draws the debug grid instead of terrain (see PLUMBING).
    expect(p.sk.app.flags).toContain('debug-grid');
    expect(p.sk.app.flags).not.toContain('render-terrain');

    // Sim is running when its view messages arrive, with the eye above the grid (#144):
    // the player controller stands you on the ground.
    const start = await nextView(p);
    expect(start.mode).toBe('walk');
    expect(start.pos.h).toBeGreaterThan(1);

    // W walks forward; release as soon as a view confirms displacement (avoids extra 500 ms wait).
    key('keydown', 'KeyW');
    let walked: View;
    try {
      walked = await until(
        () => {
          const v = p.latest();
          return v && v.mode === 'walk' && distance(v, start) > 0.5 && v;
        },
        20_000,
        'walking displacement',
      );
    } finally {
      key('keyup', 'KeyW');
    }
    expect(walked.mode).toBe('walk');
    expect(distance(walked, start)).toBeGreaterThan(0.5);
    await until(
      () => document.getElementById('skeleton-status')?.textContent?.startsWith('Walking'),
      20_000,
      'the status line',
    );

    // Where this browser can present (not GitHub's runners), wait for the first frame and
    // keep a picture of it: render must draw sim's moved and turned view, not a still.
    const shot = () => page.screenshot({ element: p.canvas, save: false });
    let before = '';
    if (present) {
      const ms = await Promise.race([p.sk.app.firstFrame, sleep(20_000).then(() => -1)]);
      expect(ms).toBeGreaterThan(0);
      before = await shot();
    }

    // F switches to fly (walking needs the player controller, which is not here yet).
    key('keydown', 'KeyF');
    const flying = await until(() => p.latest().mode === 'fly' && p.latest(), 20_000, 'fly mode');
    key('keyup', 'KeyF');
    // The status line says so, so F visibly does something on a grid that looks the same.
    const status = () => document.getElementById('skeleton-status')?.textContent ?? '';
    await until(() => status().startsWith('Flying'), 20_000, 'the status line to say Flying');

    // W flies forward.
    key('keydown', 'KeyW');
    let moved: View;
    try {
      moved = await until(
        () => {
          const v = p.latest();
          return v && v.mode === 'fly' && distance(v, flying) > 1 && v;
        },
        20_000,
        'flying displacement',
      );
    } finally {
      key('keyup', 'KeyW');
    }
    expect(distance(moved, flying)).toBeGreaterThan(1);

    // Mouse look needs pointer lock, which a click asks for. Wait for both browser pointerLockElement
    // AND capture.ts's pointerlockchange handler (`input.isLooking()`) before sending look deltas (#2311).
    await userEvent.click(p.canvas);
    await until(
      () => document.pointerLockElement === p.canvas && (p.sk.app.input?.isLooking() ?? true),
      10_000,
      'pointer lock',
    );
    const unturned = p.latest() ?? (await nextView(p));
    const move = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';
    // Feed look deltas at ~60 Hz (not every 5 ms poll) so slow CI or dropped bursts cannot stall
    // without flooding copy-snapshots workers with structured-clone transfers (#2311).
    let lastSendMs = -Infinity;
    let lastLockReqMs = -Infinity;
    const turned = await until(
      () => {
        const now = Date.now();
        if (document.pointerLockElement !== p.canvas || !(p.sk.app.input?.isLooking() ?? true)) {
          if (now - lastLockReqMs >= 250) {
            lastLockReqMs = now;
            p.sk.app.input?.requestPointerLock();
          }
        } else if (now - lastSendMs >= 16) {
          lastSendMs = now;
          p.canvas.dispatchEvent(
            new PointerEvent(move, { movementX: 24, movementY: 6, bubbles: true }),
          );
        }
        return p.latest().look[0] !== unturned.look[0] && p.latest();
      },
      20_000,
      'the view to turn',
    );
    expect(turned.look[0]).not.toBe(unturned.look[0]);
    document.exitPointerLock();

    if (present) {
      // The view reached render through the snapshot (shared or copied): the picture moved.
      let afterShot = before;
      const deadline = Date.now() + 2_000;
      while (afterShot === before && Date.now() < deadline) {
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        afterShot = await shot();
      }
      expect(afterShot).not.toBe(before);
      expect(p.render).toContain('ready');
      expect(p.render.filter((r) => r.startsWith('fatal'))).toEqual([]);
      // The hint shows once a frame is drawn (it hid again at the first key press here).
      expect(p.message.textContent).toBe(SKELETON_HINT);
    } else {
      console.warn('frame presentation not checked: this browser cannot present WebGPU frames');
    }
  }, 60_000);

  it('moves and turns under a gamepad', async () => {
    // A standard-mapping pad that the test drives. Y (button 3) toggles fly.
    const buttons = Array.from({ length: 17 }, () => ({
      pressed: false,
      touched: false,
      value: 0,
    }));
    const pad = {
      id: 'skeleton test pad',
      index: 0,
      connected: true,
      mapping: 'standard',
      timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons,
    };
    const real = Object.getOwnPropertyDescriptor(Navigator.prototype, 'getGamepads');
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [pad as unknown as Gamepad],
    });
    restorePads = () => {
      delete (navigator as { getGamepads?: unknown }).getGamepads;
      if (real && !('getGamepads' in navigator))
        Object.defineProperty(Navigator.prototype, 'getGamepads', real);
    };

    const p = boot([...flags, ...PLUMBING]);
    expect(await p.sk.app.started).toBe(true);
    await nextView(p);

    // Hold Y until sim reports fly mode: the pad is polled once per animation frame, and
    // with terrain on, software WebGPU can hold a frame longer than a quick tap (the toggle
    // fires on the press edge, so holding it does not toggle twice).
    (buttons[3] as { pressed: boolean }).pressed = true;
    const flying = await until(() => p.latest().mode === 'fly' && p.latest(), 20_000, 'fly mode');
    (buttons[3] as { pressed: boolean }).pressed = false;

    // Left stick forward, right stick right, held until sim has moved and turned (polled
    // per animation frame, which software WebGPU with terrain on can slow right down).
    pad.axes = [0, -1, 1, 0];
    const after = await until(
      () => {
        const v = p.latest();
        return distance(v, flying) > 1 && v.look[0] !== flying.look[0] && v;
      },
      20_000,
      'the pad to move and turn the view',
    );
    pad.axes = [0, 0, 0, 0];
    expect(distance(after, flying)).toBeGreaterThan(1);
    expect(after.look[0]).not.toBe(flying.look[0]);
  }, 60_000);
});

describe('status line', () => {
  it('reads walk or fly, speed and height', () => {
    expect(statusText('walk', 0, 1.7, 'ba-bil 1.000, 0.000 km')).toBe(
      'Walking · ba-bil 1.000, 0.000 km · F flies',
    );
    expect(statusText('fly', 12, 35.04, 'x')).toBe(
      'Flying 12 m/s · height 35.0 m · x · scroll changes speed, F walks',
    );
    expect(statusText('fly', 1500, 2, 'x')).toContain('1.5 km/s');
    expect(statusText('fly', 250_000, 2, 'x')).toContain('250 km/s');
  });

  it('wraps viewSpeedMps across the s = 0 ring seam and guards invalid dt (#613)', () => {
    const circumferenceM = 60_000_000;
    // Moving 10 m across the s = 0 seam in 500 ms -> 20 m/s (not 120,000 km/s).
    const speed = viewSpeedMps(
      { pos: { ts0: 0, s: circumferenceM - 5, u: 0, h: 10 }, t: 1000 },
      { pos: { ts0: 0, s: 5, u: 0, h: 10 }, t: 1500 },
      circumferenceM,
    );
    expect(speed).toBeCloseTo(20, 6);
    expect(
      viewSpeedMps(
        { pos: { ts0: 0, s: 0, u: 0, h: 0 }, t: 1000 },
        { pos: { ts0: 0, s: 10, u: 0, h: 0 }, t: 1000 },
        circumferenceM,
      ),
    ).toBe(0);
  });

  it('runs configure() cleanups on early stop and on no-WebGPU boot failure (#613)', async () => {
    let cleaned = 0;
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    sk = startSkeleton(
      {
        canvas,
        message,
        hasWebGPU: false,
        location: { pathname: `/r/${RING}`, search: '?flags=test-configure-cleanup', hash: '' },
        history: { state: null, replaceState: () => {} },
        telemetry: false,
        reload: null,
      },
      [
        {
          name: 'test-configure-cleanup',
          task: 'test',
          turnsOn: 'test configure cleanup',
          configure() {
            return () => {
              cleaned++;
            };
          },
        },
      ],
    );
    expect(await sk.app.started).toBe(false);
    expect(await sk.applied).toBe(false);
    sk.stop();
    sk = undefined;
    expect(cleaned).toBe(1);
  });

  it('does not show SKELETON_HINT if firstFrame arrives after skeleton.stop() (#613)', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    let renderWorker: EventTarget | undefined;
    const makeFakeWorker = (kind: string) => {
      const target = new EventTarget();
      const w = Object.assign(target, {
        postMessage: () => {},
        terminate: () => {},
      }) as unknown as Worker;
      if (kind === 'render') renderWorker = target;
      return w;
    };
    sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: true,
      workers: makeFakeWorker,
      location: { pathname: `/r/${RING}/ba-bil`, search: `?flags=${PLUMBING.join(',')}`, hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await sk.applied).toBe(true);
    sk.stop();
    sk = undefined;
    // Simulate a late firstFrame message arriving right after stop().
    renderWorker?.dispatchEvent(
      new MessageEvent('message', { data: { v: 1, type: 'firstFrame' } }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(message.hidden).toBe(true);
    expect(message.textContent).toBe('');
  });
});

describe('defaults', () => {
  it('draws the debug grid only when asked, and keeps the defaults out of the link', async () => {
    const urls: string[] = [];
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: true,
      genWorkers: 1,
      workers: makeNoopWorker,
      location: { pathname: `/r/${RING}`, search: '', hash: '' },
      history: { state: null, replaceState: (_s, _u, url) => urls.push(String(url)) },
      telemetry: false,
      reload: null,
    });
    expect(await sk.app.started).toBe(true);
    expect(sk.app.flags).not.toContain('debug-grid');
    expect(sk.app.flags).toContain('render-terrain');
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(sk.app.flags).toContain(f);
    }
    // atmo-hifi replaces legacy M1 sky & atmosphere by default.
    expect(sk.app.flags).not.toContain('render-sky');
    expect(sk.app.flags).not.toContain('render-atmosphere');
    expect(urls.some((u) => u.includes('flags='))).toBe(false);
    sk.stop();
    sk = startSkeleton({
      canvas: document.body.appendChild(document.createElement('canvas')),
      message,
      hasWebGPU: true,
      genWorkers: 1,
      workers: makeNoopWorker,
      location: { pathname: `/r/${RING}`, search: '?flags=debug-grid,no-render-hifi', hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await sk.app.started).toBe(true);
    expect(sk.app.flags).toContain('debug-grid');
    expect(sk.app.flags).not.toContain('render-hifi');
    expect(sk.app.flags).toContain('render-sky');
    expect(sk.app.flags).toContain('render-atmosphere');
  });

  it('has every default feature switched on with working no-<flag> / -<flag> opt-outs and render-hifi umbrella', async () => {
    // Only atmo-hifi mutates boot.workerFlags in configure(); full configure/apply hooks across
    // all default flags are already exercised by the default-boot test above. Keeping the full flag
    // descriptors without per-iteration DOM/MessageChannel mounts avoids 29 redundant UI boots.
    const optOutFlags = allFlags().map((f) => ({
      name: f.name,
      task: f.task,
      turnsOn: f.turnsOn,
      ...(f.replacesSkeletonHud ? { replacesSkeletonHud: f.replacesSkeletonHud } : {}),
      ...(f.name === 'atmo-hifi' && f.configure ? { configure: f.configure } : {}),
    }));
    const bootOptOut = (search: string) => {
      sk?.stop();
      const canvas = document.createElement('canvas');
      const message = document.createElement('div');
      document.body.append(canvas, message);
      sk = startSkeleton(
        {
          canvas,
          message,
          hasWebGPU: true,
          genWorkers: 1,
          workers: makeNoopWorker,
          location: { pathname: `/r/${RING}`, search, hash: '' },
          history: { state: null, replaceState: () => {} },
          telemetry: false,
          reload: null,
        },
        optOutFlags,
      );
      return {
        app: sk.app,
        cleanup: () => {
          canvas.remove();
          message.remove();
        },
      };
    };

    // Single off-switch (`no-render-hifi` and `-render-hifi`) turns off the whole M1.5 bundle
    // and falls back cleanly to M1 `render-sky` + `render-atmosphere`.
    for (const off of ['no-render-hifi', '-render-hifi']) {
      const { app, cleanup } = bootOptOut(`?flags=${off}`);
      try {
        expect(await app.started).toBe(true);
        for (const f of M15_HIFI_VISUAL_FLAGS) expect(app.flags).not.toContain(f);
        expect(app.flags).toContain('render-sky');
        expect(app.flags).toContain('render-atmosphere');
        expect(app.flags).toContain('render-terrain');
      } finally {
        sk?.stop();
        sk = undefined;
        cleanup();
      }
    }

    // Individual opt-outs work for every default flag.
    const m1SupersededByAtmoHifi = new Set(['render-sky', 'render-atmosphere']);
    for (const f of SKELETON_DEFAULT_FLAGS) {
      const { app, cleanup } = bootOptOut(`?flags=no-${f}`);
      try {
        expect(await app.started).toBe(true);
        expect(app.flags).not.toContain(f);
        if (f === 'render-hifi') {
          for (const hf of M15_HIFI_VISUAL_FLAGS) expect(app.flags).not.toContain(hf);
          expect(app.flags).toContain('render-sky');
          expect(app.flags).toContain('render-atmosphere');
          continue;
        }
        const atmoHifiOn = f !== 'atmo-hifi';
        for (const other of SKELETON_DEFAULT_FLAGS) {
          if (other === f) continue;
          if (atmoHifiOn && m1SupersededByAtmoHifi.has(other)) {
            expect(app.flags).not.toContain(other);
          } else {
            expect(app.flags).toContain(other);
          }
        }
      } finally {
        sk?.stop();
        sk = undefined;
        cleanup();
      }
    }

    // Explicit ?flags=render-hifi expands the full M1.5 umbrella preset (respecting sub-flag opt-outs).
    const umbrella = bootOptOut('?flags=render-hifi,-render-clouds');
    try {
      expect(await umbrella.app.started).toBe(true);
      expect(umbrella.app.flags).not.toContain('render-clouds');
      for (const f of M15_HIFI_VISUAL_FLAGS) {
        if (f !== 'render-clouds') expect(umbrella.app.flags).toContain(f);
      }
    } finally {
      sk?.stop();
      sk = undefined;
      umbrella.cleanup();
    }
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-sky');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-atmosphere');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-terrain');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-hifi');
    expect(SKELETON_DEFAULT_FLAGS).toContain('ui-onboarding-and-privacy');
    // About 20 s alone on a software GPU; the full web run shares the machine, so allow 90 s.
  }, 90_000);

  it('leaves out its hint and status line with hud: false (bench screenshots, #275)', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    sk?.stop();
    sk = startSkeleton({
      canvas,
      message,
      quality: 'low',
      genWorkers: 1,
      workers: (kind, index) =>
        kind === 'render' ? makeNoopWorker() : defaultWorkers(kind, index),
      location: { pathname: `/r/${RING}`, search: `?flags=${PLUMBING.join(',')}`, hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
      hud: false,
    });
    let sawView = false;
    sk.app.sim?.on('view', () => {
      sawView = true;
    });
    expect(await sk.applied).toBe(true);
    await Promise.all([
      until(() => sawView, 20_000, 'sim view message under hud: false'),
      Promise.race([sk.app.firstFrame, sleep(250)]),
    ]);
    expect(document.getElementById('skeleton-status')).toBeNull();
    expect(message.textContent).not.toBe(SKELETON_HINT);
  }, 30_000);
});

describe('feature flags', () => {
  it('finds the flag files, each with a task and a unique name', () => {
    const flags = allFlags();
    expect(flags.map((f) => f.name)).toContain('copy-snapshots');
    for (const f of flags) {
      expect(f.task).toMatch(/^[a-z0-9-]+$/);
      expect(f.turnsOn.length).toBeGreaterThan(0);
    }
  });

  it('rejects a duplicate name and a missing default export', () => {
    const f = { name: 'x', task: 't', turnsOn: 'x' };
    expect(() => allFlags({ 'a.ts': f, 'b.ts': f })).toThrow(/already defined/);
    expect(() => allFlags({ 'a.ts': undefined })).toThrow(/default-export/);
    expect(() => allFlags({ 'a.ts': { ...f, name: 'Bad Name' } })).toThrow(/bad flag name/);
  });
});
