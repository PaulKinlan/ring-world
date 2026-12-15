// Walking skeleton status line, default-flag opt-outs, hud:false, and feature-flag discovery.
import { describe, expect, it } from 'vitest';
import { allFlags } from './flags.ts';
import {
  installSkeletonTestLifecycle,
  makeNoopWorker,
  PLUMBING,
  RING,
  until,
} from './skeleton-test-helpers.ts';
import { statusText, viewSpeedMps } from './status-line.ts';
import {
  M15_HIFI_VISUAL_FLAGS,
  SKELETON_DEFAULT_FLAGS,
  SKELETON_HINT,
  startSkeleton,
} from './wire.ts';

const state = installSkeletonTestLifecycle();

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
    state.sk = startSkeleton(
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
    expect(await state.sk.app.started).toBe(false);
    expect(await state.sk.applied).toBe(false);
    state.sk.stop();
    state.sk = undefined;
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
    state.sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: true,
      workers: makeFakeWorker,
      location: { pathname: `/r/${RING}/ba-bil`, search: `?flags=${PLUMBING.join(',')}`, hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await state.sk.applied).toBe(true);
    state.sk.stop();
    state.sk = undefined;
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
    // Explicit place slug skips redundant start-view worker searches while exercising full flag resolution.
    state.sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: true,
      genWorkers: 1,
      workers: makeNoopWorker,
      location: { pathname: `/r/${RING}/ba-bil`, search: '', hash: '' },
      history: { state: null, replaceState: (_s, _u, url) => urls.push(String(url)) },
      telemetry: false,
      reload: null,
    });
    expect(await state.sk.app.started).toBe(true);
    expect(state.sk.app.flags).not.toContain('debug-grid');
    expect(state.sk.app.flags).toContain('render-terrain');
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(state.sk.app.flags).toContain(f);
    }
    // atmo-hifi replaces legacy M1 sky & atmosphere by default.
    expect(state.sk.app.flags).not.toContain('render-sky');
    expect(state.sk.app.flags).not.toContain('render-atmosphere');
    expect(urls.some((u) => u.includes('flags='))).toBe(false);
    state.sk.stop();
    state.sk = startSkeleton({
      canvas: document.body.appendChild(document.createElement('canvas')),
      message,
      hasWebGPU: true,
      genWorkers: 1,
      workers: makeNoopWorker,
      location: {
        pathname: `/r/${RING}/ba-bil`,
        search: '?flags=debug-grid,no-render-hifi',
        hash: '',
      },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await state.sk.app.started).toBe(true);
    expect(state.sk.app.flags).toContain('debug-grid');
    expect(state.sk.app.flags).not.toContain('render-hifi');
    expect(state.sk.app.flags).toContain('render-sky');
    expect(state.sk.app.flags).toContain('render-atmosphere');
  });

  it('has every default feature switched on with working no-<flag> / -<flag> opt-outs and render-hifi umbrella', async () => {
    // Only atmo-hifi mutates boot.workerFlags in configure(); full configure/apply hooks across
    // all default flags are already exercised by the default-boot test above. Keeping the full flag
    // descriptors without per-iteration DOM/MessageChannel mounts (and using an explicit place slug
    // to skip 26 redundant start-view worker searches) keeps all 26 opt-out checks fast and exact.
    const optOutFlags = allFlags().map((f) => ({
      name: f.name,
      task: f.task,
      turnsOn: f.turnsOn,
      ...(f.replacesSkeletonHud ? { replacesSkeletonHud: f.replacesSkeletonHud } : {}),
      ...(f.name === 'atmo-hifi' && f.bootStripWorkerFlags
        ? { bootStripWorkerFlags: f.bootStripWorkerFlags }
        : {}),
    }));
    const bootOptOut = (search: string) => {
      state.sk?.stop();
      const canvas = document.createElement('canvas');
      const message = document.createElement('div');
      document.body.append(canvas, message);
      state.sk = startSkeleton(
        {
          canvas,
          message,
          hasWebGPU: true,
          genWorkers: 1,
          workers: makeNoopWorker,
          location: { pathname: `/r/${RING}/ba-bil`, search, hash: '' },
          history: { state: null, replaceState: () => {} },
          telemetry: false,
          reload: null,
        },
        optOutFlags,
      );
      return {
        app: state.sk.app,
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
        state.sk?.stop();
        state.sk = undefined;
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
        state.sk?.stop();
        state.sk = undefined;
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
      state.sk?.stop();
      state.sk = undefined;
      umbrella.cleanup();
    }
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-sky');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-atmosphere');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-terrain');
    expect(SKELETON_DEFAULT_FLAGS).toContain('render-hifi');
    expect(SKELETON_DEFAULT_FLAGS).toContain('ui-onboarding-and-privacy');
  }, 30_000);

  it('leaves out its hint and status line with hud: false (bench screenshots, #275)', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    let simWorker: EventTarget | undefined;
    let renderWorker: EventTarget | undefined;
    const makeFakeWorker = (kind: string) => {
      const target = new EventTarget();
      const w = Object.assign(target, {
        postMessage: () => {},
        terminate: () => {},
      }) as unknown as Worker;
      if (kind === 'sim') simWorker = target;
      if (kind === 'render') renderWorker = target;
      return w;
    };
    state.sk?.stop();
    state.sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: true,
      quality: 'low',
      genWorkers: 1,
      workers: makeFakeWorker,
      location: { pathname: `/r/${RING}/ba-bil`, search: `?flags=${PLUMBING.join(',')}`, hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
      hud: false,
    });
    let sawView = false;
    state.sk.app.sim?.on('view', () => {
      sawView = true;
    });
    expect(await state.sk.applied).toBe(true);
    simWorker?.dispatchEvent(
      new MessageEvent('message', {
        data: {
          v: 1,
          type: 'view',
          pos: { ts0: 0, s: 10, u: 0, h: 1.65 },
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
        },
      }),
    );
    renderWorker?.dispatchEvent(
      new MessageEvent('message', { data: { v: 1, type: 'firstFrame' } }),
    );
    await Promise.all([
      until(() => sawView, 5_000, 'sim view message under hud: false'),
      state.sk.app.firstFrame,
    ]);
    expect(document.getElementById('skeleton-status')).toBeNull();
    expect(message.textContent).not.toBe(SKELETON_HINT);
  }, 10_000);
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
