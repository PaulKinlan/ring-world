// Shared helpers for the split walking-skeleton browser suites (`skeleton-*.browser.test.ts`).
import type { SimToMain } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, expect } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { allFlags } from './flags.ts';
import {
  DOCKED_TOOLS_DEFAULT_FLAGS,
  SKELETON_HINT,
  type Skeleton,
  startSkeleton,
  WORLD_OBJECTS_DEFAULT_FLAGS,
} from './wire.ts';

export type View = Extract<SimToMain, { type: 'view' }>;

export const RING = 'tessaly-dawn';

export interface SkeletonTestState {
  sk: Skeleton | undefined;
  restorePads: (() => void) | undefined;
}

export function installSkeletonTestLifecycle(): SkeletonTestState {
  const state: SkeletonTestState = { sk: undefined, restorePads: undefined };
  beforeEach(() => setTelemetry(false));
  afterEach(async () => {
    try {
      if (document.pointerLockElement) document.exitPointerLock?.();
    } catch {
      // Ignore if browser already exited pointer lock.
    }
    await state.sk?.stopAsync?.();
    state.sk?.stop();
    state.sk = undefined;
    state.restorePads?.();
    state.restorePads = undefined;
    document.body.replaceChildren();
  });
  return state;
}

export async function until<T>(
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

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether this browser can present WebGPU frames to a canvas (cached once per worker run). */
let canPresentPromise: Promise<boolean> | undefined;
export function canPresent(): Promise<boolean> {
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

export function makeNoopWorker(): Worker {
  return Object.assign(new EventTarget(), {
    postMessage: () => {},
    terminate: () => {},
  }) as unknown as Worker;
}

export interface Page {
  sk: Skeleton;
  canvas: HTMLCanvasElement;
  message: HTMLElement;
  views: View[];
  render: string[];
  latest(): View;
}

// Use a fixed place slug (`/r/<ring>/ba-bil`) so skeleton E2E tests exercise real sim/render
// workers, snapshots, input, and WebGPU presentation without spawning redundant start-view
// search workers (covered separately by `src/integration/start-view.test.ts`).
export function boot(
  state: SkeletonTestState,
  flags: string[],
  pathname = `/r/${RING}/ba-bil`,
): Page {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:320px;height:200px';
  canvas.tabIndex = 0;
  const message = document.createElement('div');
  message.hidden = true;
  document.body.append(canvas, message);
  const search = flags.length > 0 ? `?flags=${flags.join(',')}` : '';
  state.sk = startSkeleton({
    canvas,
    message,
    location: { pathname, search, hash: '' },
    history: { state: null, replaceState: () => {} },
    quality: 'low',
    genWorkers: 1,
    telemetry: false,
    reload: null,
    random: () => 0.5,
  });
  const views: View[] = [];
  const render: string[] = [];
  state.sk.app.sim?.on('view', (m) => views.push(m));
  state.sk.app.render?.on('ready', () => render.push('ready'));
  state.sk.app.render?.on('fatal', (m) => render.push(`fatal: ${m.reason}`));
  return {
    sk: state.sk,
    canvas,
    message,
    views,
    render,
    latest: () => views[views.length - 1] as View,
  };
}

/** Waits for a `view` message sent after this call (sim sends two a second). */
export async function nextView(p: Page): Promise<View> {
  const n = p.views.length;
  return until(() => p.views[n], 20_000, 'a view message');
}

export function key(type: 'keydown' | 'keyup', code: string): void {
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

export const distance = (a: View, b: View) => Math.hypot(a.pos.s - b.pos.s, a.pos.u - b.pos.u);

/**
 * The plumbing tests below check workers, input, snapshots and presenting, not the
 * picture: they draw the debug grid instead of terrain and aerial perspective, which in
 * software WebGPU slow the page's frames enough to time out a canvas screenshot. The
 * defaults themselves are covered under 'defaults'.
 */
export const PLUMBING = [
  'debug-grid',
  // Disables the entire default M1.5 visual stack (including atmo-hifi, micro-life, sky-delighters).
  'no-render-hifi',
  'no-render-terrain',
  'no-render-atmosphere',
  // Opt out of all `defaultEnabled` page flags (`audio-soundscape`, `lighter-graphics-offer`,
  // Wave 2 craft/exploration tools, etc.) so `sk.flags` stays exact for plumbing tests.
  ...allFlags()
    .filter((f) => f.defaultEnabled)
    .map((f) => `no-${f.name}`),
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
  // A default with a flag file that changes only the ring spec; left out for the same reason.
  'no-class-atmosphere',
  // M2 world objects are default page + render flags that do not depend on the M1.5 stack.
  ...WORLD_OBJECTS_DEFAULT_FLAGS.map((f) => `no-${f}`),
  // Tool-docked panels default on for High quality (#5006); keep plumbing tests clean.
  ...DOCKED_TOOLS_DEFAULT_FLAGS.map((f) => `no-${f}`),
  // Keep traversal-feel opt-out explicit in plumbing fixture expectations.
  'no-traversal-feel',
];

export async function runWalkingSkeletonInputTest(
  state: SkeletonTestState,
  flags: string[],
  shared: boolean,
): Promise<void> {
  // Gamepad test verifies pad fly-toggle + stick movement/turning, not bare-ring start-view search.
  const present = await canPresent();
  const p = boot(state, [...flags, ...PLUMBING], `/r/${RING}/ba-bil`);
  expect(await p.sk.app.started).toBe(true);
  expect(await p.sk.applied).toBe(true);
  expect(p.sk.app.shared).toBe(shared);
  expect(p.sk.flags.map((f) => f.name)).toEqual(flags);
  // This plumbing test draws the debug grid instead of terrain (see PLUMBING).
  expect(p.sk.app.flags).toContain('debug-grid');
  expect(p.sk.app.flags).not.toContain('render-terrain');
  expect(p.sk.app.flags).not.toContain('render-sky');
  expect(p.sk.app.flags).not.toContain('render-atmosphere');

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
}

export async function runWalkingSkeletonGamepadTest(
  state: SkeletonTestState,
  flags: string[],
): Promise<void> {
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
  state.restorePads = () => {
    delete (navigator as { getGamepads?: unknown }).getGamepads;
    if (real && !('getGamepads' in navigator))
      Object.defineProperty(Navigator.prototype, 'getGamepads', real);
  };

  // Gamepad test verifies pad fly-toggle + stick movement/turning, not bare-ring start-view search.
  const p = boot(state, [...flags, ...PLUMBING], `/r/${RING}/ba-bil`);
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
}
