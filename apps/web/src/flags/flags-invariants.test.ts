// Standalone invariant tests auditing `apps/web/src/flags/` auto-discovery, Flag Hub
// showcase/preset alignment, and safe configure()/apply()/teardown lifecycles.
import { ringSpecFromName } from '@arcward/ringspec';
import { FLAG_HUB_CATALOG, FLAG_HUB_PRESETS, normalizeFlagHubDetail } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, WorkerFactory } from '../app.ts';
import { allFlags, type FeatureFlag } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

function makeStubElement(tag = 'DIV'): HTMLElement {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const style: Record<string, string> = {};
  const el = Object.assign(new EventTarget(), {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    hidden: false,
    className: '',
    style,
    dataset: {} as Record<string, string>,
    classList: {
      add: (...names: string[]) => {
        for (const n of names) classes.add(n);
      },
      remove: (...names: string[]) => {
        for (const n of names) classes.delete(n);
      },
      contains: (name: string) => classes.has(name),
      toggle: (name: string, force?: boolean) => {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    append: () => {},
    appendChild: <T>(child: T) => child,
    replaceChildren: () => {},
    remove: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      toJSON: () => ({}),
    }),
    getContext: () => ({
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fillRect: () => {},
      fillText: () => {},
      measureText: () => ({ width: 40 }),
    }),
    focus: () => {},
    blur: () => {},
  });
  return el as unknown as HTMLElement;
}

function installHostStubs(): () => void {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    addEventListener: g.addEventListener,
    removeEventListener: g.removeEventListener,
    dispatchEvent: g.dispatchEvent,
    matchMedia: g.matchMedia,
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    ResizeObserver: g.ResizeObserver,
    CustomEvent: g.CustomEvent,
  };

  const docTarget = new EventTarget();
  const docEl = makeStubElement('HTML');
  const bodyEl = makeStubElement('BODY');
  const headEl = makeStubElement('HEAD');

  const doc = Object.assign(docTarget, {
    documentElement: docEl,
    body: bodyEl,
    head: headEl,
    activeElement: null as Element | null,
    fullscreenElement: null as Element | null,
    visibilityState: 'visible' as DocumentVisibilityState,
    createElement: (tag: string) => makeStubElement(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  const matchMedia = (q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  });

  const win = Object.assign(new EventTarget(), {
    location: {
      origin: 'https://arcward.app',
      hostname: 'localhost',
      pathname: '/r/amber-reach',
      search: '',
      hash: '',
    },
    history: {
      state: null,
      replaceState: () => {},
    },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  g.window = win;
  g.document = doc;
  g.addEventListener = win.addEventListener.bind(win);
  g.removeEventListener = win.removeEventListener.bind(win);
  g.dispatchEvent = win.dispatchEvent.bind(win);
  g.matchMedia = matchMedia;
  g.requestAnimationFrame = win.requestAnimationFrame;
  g.cancelAnimationFrame = win.cancelAnimationFrame;
  if (typeof g.ResizeObserver !== 'function') {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof g.CustomEvent !== 'function') {
    g.CustomEvent = class<T = unknown> extends Event {
      readonly detail: T | undefined;
      constructor(type: string, init?: CustomEventInit<T>) {
        super(type, init);
        this.detail = init?.detail;
      }
    };
  }

  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
}

function makeFakeBootOptions(flagName: string): AppOptions {
  const baseWorkers: WorkerFactory = () =>
    ({
      postMessage: vi.fn(),
      terminate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as Worker;

  return {
    canvas: makeStubElement('CANVAS') as unknown as HTMLCanvasElement,
    message: makeStubElement('DIV'),
    location: { pathname: '/r/amber-reach', search: `?flags=${flagName}`, hash: '' },
    history: { state: null, replaceState: () => {} },
    hasWebGPU: false,
    workerFlags: [flagName],
    workers: baseWorkers,
    telemetry: false,
    dev: false,
  };
}

function makeFakeApp(flagName: string, canvas: HTMLCanvasElement): App {
  const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
  const pos = { ts0: 0, s: 100, u: 0, h: 20 };
  const look = [0, 0] as const;

  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [flagName] },
    flags: [flagName],
    dev: false,
    shared: false,
    canvas,
    quality: 'high',
    setQuality: vi.fn(),
    started: Promise.resolve(true),
    firstFrame: Promise.resolve(16),
    sim: {
      send: vi.fn(),
      on: () => () => {},
    },
    render: {
      send: vi.fn(),
      on: () => () => {},
    },
    hub: {
      telemetry: false,
      ctx: {
        build: 'test',
        gen: '1-dev',
        address: 'seed:0000000000000001',
        quality: 'high',
        gpu: 'test',
        session: 's-flags',
      },
      setContext: vi.fn(),
      addSink: vi.fn(),
      removeSink: vi.fn(),
      addPort: vi.fn(),
      flush: vi.fn(),
      stop: vi.fn(),
      setCrashReplayProvider: vi.fn(),
    },
    readLiveView: () => ({ tick: 1, pos, look }),
    readCurrentView: () => ({ pos, look, timeS: 0, mode: 'walk' as const }),
    onRingChange: () => () => {},
    stop: vi.fn(),
  } as unknown as App;
}

describe('flags registry & lifecycle invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers unique lowercase flag names, non-empty task/turnsOn metadata, and valid hooks', () => {
    const flags = allFlags();
    expect(flags.length).toBeGreaterThan(20);

    const seenNames = new Set<string>();
    for (const f of flags) {
      expect(f.name).toMatch(/^[a-z0-9-]+$/);
      expect(seenNames.has(f.name)).toBe(false);
      seenNames.add(f.name);

      expect(typeof f.task).toBe('string');
      expect(f.task.trim().length).toBeGreaterThan(0);
      expect(typeof f.turnsOn).toBe('string');
      expect(f.turnsOn.trim().length).toBeGreaterThan(0);

      if (f.configure !== undefined) expect(typeof f.configure).toBe('function');
      if (f.apply !== undefined) expect(typeof f.apply).toBe('function');
    }

    // Skeleton default flags stay valid tokens; Flag Hub catalog/presets stay aligned with registered flags.
    for (const defName of SKELETON_DEFAULT_FLAGS) {
      expect(defName).toMatch(/^[a-z0-9-]+$/);
    }

    const catalogIds = new Set<string>();
    for (const entry of FLAG_HUB_CATALOG) {
      expect(seenNames.has(entry.id)).toBe(true);
      expect(catalogIds.has(entry.id)).toBe(false);
      catalogIds.add(entry.id);
    }

    const presetIds = new Set<string>();
    for (const preset of FLAG_HUB_PRESETS) {
      expect(preset.id.trim().length).toBeGreaterThan(0);
      expect(preset.label.trim().length).toBeGreaterThan(0);
      expect(presetIds.has(preset.id)).toBe(false);
      presetIds.add(preset.id);
      expect(preset.flags.length).toBeGreaterThan(0);
      for (const name of preset.flags) {
        expect(seenNames.has(name)).toBe(true);
      }
    }

    for (const ctrl of normalizeFlagHubDetail({ visible: true }).controls) {
      if (ctrl.flag !== undefined) {
        expect(seenNames.has(ctrl.flag)).toBe(true);
      }
    }
  });

  it('configure(), apply(), and returned disposers boot and clean up with zero unhandled rejections across all flags', async () => {
    const restoreHost = installHostStubs();
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    const proc = (
      globalThis as {
        process?: {
          on(ev: string, fn: (reason: unknown) => void): void;
          off(ev: string, fn: (reason: unknown) => void): void;
        };
      }
    ).process;
    proc?.on('unhandledRejection', onRejection);

    try {
      const flags: readonly FeatureFlag[] = allFlags();
      for (const flag of flags) {
        const opts = makeFakeBootOptions(flag.name);
        let offConfigure: (() => void) | undefined;
        expect(() => {
          offConfigure = flag.configure?.(opts);
        }).not.toThrow();
        if (offConfigure !== undefined) {
          expect(typeof offConfigure).toBe('function');
        }

        // Exercise any worker wrapper attached during configure() before apply()/teardown.
        expect(() => {
          opts.workers?.('render', 0);
          opts.workers?.('sim', 0);
          opts.workers?.('worldgen', 0);
        }).not.toThrow();

        const app = makeFakeApp(flag.name, opts.canvas);
        let offApply: (() => void) | undefined;
        try {
          offApply = flag.apply?.(app);
        } catch (err) {
          throw new Error(`flag "${flag.name}" apply() threw: ${String(err)}`, { cause: err });
        }
        if (offApply !== undefined) {
          expect(typeof offApply).toBe('function');
        }

        expect(() => {
          offApply?.();
          offConfigure?.();
        }).not.toThrow();
      }

      // Let lazy dynamic import() continuations settle before environment teardown.
      await new Promise((r) => setTimeout(r, 300));
      expect(rejections).toEqual([]);
    } finally {
      await new Promise((r) => setTimeout(r, 50));
      proc?.off('unhandledRejection', onRejection);
      restoreHost();
    }
  });
});
