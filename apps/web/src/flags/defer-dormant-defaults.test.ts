// Unit tests for #4765 Slice 2a: dormant default-on flags (`hydro-skimmer`, `coriolis-hops`,
// `rim-ascender`, `world-lab`, `craft`) stay zero-import on bare `/` cold boots and wake
// seamlessly on explicit `?flags=<name>`, hotkeys, custom events, or Craft activation.
import { CRAFT_FLAG, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { craftUiApi, publishCraftTelemetry } from '../craft/bridge.ts';

const attachHydroSkimmerSpy = vi.fn();
const attachCoriolisHopsSpy = vi.fn();
const attachRimAscenderSpy = vi.fn();
const attachWorldLabSpy = vi.fn();
const createCraftControllerSpy = vi.fn();
const attachCraftAudioSpy = vi.fn();

vi.mock('../hydro-skimmer/boot.ts', () => ({
  attachHydroSkimmer: (...args: unknown[]) => attachHydroSkimmerSpy(...args),
}));
vi.mock('../coriolis-hops/boot.ts', () => ({
  attachCoriolisHops: (...args: unknown[]) => attachCoriolisHopsSpy(...args),
}));
vi.mock('../rim-ascender/boot.ts', () => ({
  attachRimAscender: (...args: unknown[]) => attachRimAscenderSpy(...args),
}));
vi.mock('../world-lab/boot.ts', () => ({
  attachWorldLab: (...args: unknown[]) => attachWorldLabSpy(...args),
}));
vi.mock('../craft/controller.ts', () => ({
  createCraftController: (...args: unknown[]) => createCraftControllerSpy(...args),
}));
vi.mock('../craft/audio.ts', () => ({
  attachCraftAudio: (...args: unknown[]) => attachCraftAudioSpy(...args),
}));

import coriolisHopsFlag, { CORIOLIS_HOPS_FLAG } from './coriolis-hops.ts';
import craftFlag from './craft.ts';
import hydroSkimmerFlag, { HYDRO_SKIMMER_FLAG } from './hydro-skimmer.ts';
import rimAscenderFlag, { RIM_ASCENDER_FLAG } from './rim-ascender.ts';
import worldLabFlag from './world-lab.ts';

interface FakeEventHost {
  readonly win: EventTarget;
  readonly doc: EventTarget & {
    activeElement: unknown;
    documentElement: { classList: { contains: (t: string) => boolean } };
    body: { classList: { contains: (t: string) => boolean } };
    querySelector: (sel: string) => unknown;
  };
  clean: boolean;
  modalOpen: boolean;
  key(
    target: 'win' | 'doc',
    code: string,
    opts?: Partial<
      KeyboardEventInit & { keyCode?: number; target?: unknown; defaultPrevented?: boolean }
    >,
  ): { prevented: boolean };
}

function makeFakeHost(): FakeEventHost {
  const win = new EventTarget();
  const docTarget = new EventTarget();
  const host: FakeEventHost = {
    win,
    clean: false,
    modalOpen: false,
    doc: Object.assign(docTarget, {
      activeElement: null as unknown,
      documentElement: {
        classList: { contains: (t: string) => t === 'aw-clean' && host.clean },
      },
      body: {
        classList: { contains: (t: string) => t === 'aw-clean' && host.clean },
      },
      querySelector: (sel: string) => {
        if (sel.includes('dialog[open]') && host.modalOpen) return {};
        return null;
      },
    }),
    key(target, code, opts = {}) {
      const ev = Object.assign(new Event('keydown', { cancelable: true }), {
        code,
        key: opts.key ?? '',
        altKey: opts.altKey ?? true,
        shiftKey: opts.shiftKey ?? true,
        ctrlKey: opts.ctrlKey ?? false,
        metaKey: opts.metaKey ?? false,
        repeat: opts.repeat ?? false,
        isComposing: opts.isComposing ?? false,
        keyCode: opts.keyCode ?? 0,
      });
      if (opts.defaultPrevented) ev.preventDefault();
      if (opts.target !== undefined) {
        Object.defineProperty(ev, 'target', { value: opts.target });
      }
      (target === 'win' ? win : host.doc).dispatchEvent(ev);
      return { prevented: ev.defaultPrevented };
    },
  };
  return host;
}

function makeApp(explicitFlags: readonly string[] = []): {
  readonly app: App;
  readonly emitSim: (type: string, msg: unknown) => void;
} {
  const simHandlers = new Map<string, Set<(m: unknown) => void>>();
  const app = {
    spec: { name: 'amber-reach', circumferenceM: 1_000_000 } as RingSpec,
    address: { ring: 'amber-reach', overrides: {}, flags: [...explicitFlags] },
    flags: [HYDRO_SKIMMER_FLAG, CORIOLIS_HOPS_FLAG, RIM_ASCENDER_FLAG, 'world-lab', CRAFT_FLAG],
    started: Promise.resolve(true),
    sim: {
      send: vi.fn(),
      on: (type: string, cb: (m: unknown) => void) => {
        let set = simHandlers.get(type);
        if (!set) {
          set = new Set();
          simHandlers.set(type, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
    },
    render: { send: vi.fn(), on: () => () => {} },
    onRingChange: () => () => {},
  } as unknown as App;
  return {
    app,
    emitSim(type, msg) {
      for (const cb of [...(simHandlers.get(type) ?? [])]) cb(msg);
    },
  };
}

const origWin = globalThis.window;
const origDoc = globalThis.document;
let host: FakeEventHost;

beforeEach(() => {
  vi.clearAllMocks();
  host = makeFakeHost();
  globalThis.window = host.win as unknown as Window & typeof globalThis;
  globalThis.document = host.doc as unknown as Document;
});

afterEach(async () => {
  await vi.dynamicImportSettled();
  if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
  else globalThis.window = origWin;
  if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = origDoc;
});

describe('Slice 2a: dormant default-on flags defer heavy boot chunks off bare / (#4765)', () => {
  it('keeps all 5 flags zero-import on bare / boot and cleans up listeners on stop()', async () => {
    const { app } = makeApp([]);
    const stops = [
      hydroSkimmerFlag.apply?.(app),
      coriolisHopsFlag.apply?.(app),
      rimAscenderFlag.apply?.(app),
      worldLabFlag.apply?.(app),
      craftFlag.apply?.(app),
    ];
    await vi.dynamicImportSettled();

    expect(attachHydroSkimmerSpy).not.toHaveBeenCalled();
    expect(attachCoriolisHopsSpy).not.toHaveBeenCalled();
    expect(attachRimAscenderSpy).not.toHaveBeenCalled();
    expect(attachWorldLabSpy).not.toHaveBeenCalled();
    expect(createCraftControllerSpy).not.toHaveBeenCalled();
    expect(attachCraftAudioSpy).not.toHaveBeenCalled();

    // Hotkey guards (Clean View, modal dialog, editable target, wrong modifier) keep stubs dormant.
    host.clean = true;
    host.key('win', 'Home');
    host.key('win', 'Backslash');
    host.key('win', 'Quote');
    host.key('doc', 'Digit0');
    host.clean = false;

    host.modalOpen = true;
    host.key('win', 'Home');
    host.key('doc', 'Digit0');
    host.modalOpen = false;

    host.key('win', 'Home', { target: { tagName: 'INPUT', type: 'text' } });
    host.key('doc', 'Digit0', { ctrlKey: true });
    await vi.dynamicImportSettled();

    expect(attachHydroSkimmerSpy).not.toHaveBeenCalled();
    expect(attachCoriolisHopsSpy).not.toHaveBeenCalled();
    expect(attachRimAscenderSpy).not.toHaveBeenCalled();
    expect(attachWorldLabSpy).not.toHaveBeenCalled();

    for (const stop of stops) stop?.();
    host.key('win', 'Home');
    host.key('win', 'Backslash');
    host.key('win', 'Quote');
    host.key('doc', 'Digit0');
    await vi.dynamicImportSettled();

    expect(attachHydroSkimmerSpy).not.toHaveBeenCalled();
    expect(attachCoriolisHopsSpy).not.toHaveBeenCalled();
    expect(attachRimAscenderSpy).not.toHaveBeenCalled();
    expect(attachWorldLabSpy).not.toHaveBeenCalled();
  });

  it('wakes hydro-skimmer, coriolis-hops, and rim-ascender on toggle & preview hotkeys and loads eagerly for explicit ?flags=', async () => {
    const hydroPreview = vi.fn();
    const hydroStop = vi.fn();
    attachHydroSkimmerSpy.mockReturnValue({
      visible: true,
      toggleVisible: vi.fn(),
      triggerPreviewSkim: hydroPreview,
      stop: hydroStop,
    });
    const coriolisPreview = vi.fn();
    const coriolisStop = vi.fn();
    attachCoriolisHopsSpy.mockReturnValue({
      visible: true,
      toggleVisible: vi.fn(),
      triggerPreviewHop: coriolisPreview,
      stop: coriolisStop,
    });
    const rimPreview = vi.fn();
    const rimStop = vi.fn();
    attachRimAscenderSpy.mockReturnValue({
      visible: true,
      toggleVisible: vi.fn(),
      triggerPreviewTrip: rimPreview,
      stop: rimStop,
    });

    const { app } = makeApp([]);
    const stopHydro = hydroSkimmerFlag.apply?.(app);
    const stopCoriolis = coriolisHopsFlag.apply?.(app);
    const stopRim = rimAscenderFlag.apply?.(app);

    // Preview hotkeys wake each module visibly and immediately fire the preview action.
    expect(host.key('win', 'Slash').prevented).toBe(true);
    expect(host.key('win', 'Minus').prevented).toBe(true);
    expect(host.key('win', 'Backquote').prevented).toBe(true);
    await vi.dynamicImportSettled();

    expect(attachHydroSkimmerSpy).toHaveBeenCalledWith(app, { initialVisible: true });
    expect(hydroPreview).toHaveBeenCalledTimes(1);
    expect(attachCoriolisHopsSpy).toHaveBeenCalledWith(app, { initialVisible: true });
    expect(coriolisPreview).toHaveBeenCalledWith('anti-spin');
    expect(attachRimAscenderSpy).toHaveBeenCalledWith(app, { initialVisible: true });
    expect(rimPreview).toHaveBeenCalledWith('anti-spin');

    stopHydro?.();
    stopCoriolis?.();
    stopRim?.();
    expect(hydroStop).toHaveBeenCalledTimes(1);
    expect(coriolisStop).toHaveBeenCalledTimes(1);
    expect(rimStop).toHaveBeenCalledTimes(1);

    // Explicit ?flags=<name> still loads immediately on apply().
    vi.clearAllMocks();
    const explicit = makeApp([HYDRO_SKIMMER_FLAG, CORIOLIS_HOPS_FLAG, RIM_ASCENDER_FLAG]).app;
    const stopEx1 = hydroSkimmerFlag.apply?.(explicit);
    const stopEx2 = coriolisHopsFlag.apply?.(explicit);
    const stopEx3 = rimAscenderFlag.apply?.(explicit);
    await vi.dynamicImportSettled();

    expect(attachHydroSkimmerSpy).toHaveBeenCalledWith(explicit, { initialVisible: true });
    expect(attachCoriolisHopsSpy).toHaveBeenCalledWith(explicit, { initialVisible: true });
    expect(attachRimAscenderSpy).toHaveBeenCalledWith(explicit, { initialVisible: true });
    stopEx1?.();
    stopEx2?.();
    stopEx3?.();
  });

  it('accepts a World Lab open while the explicit flag import is pending (#5592)', async () => {
    const { app } = makeApp(['world-lab']);
    attachWorldLabSpy.mockReturnValue(vi.fn());
    const stop = worldLabFlag.apply?.(app);
    const open = () => new CustomEvent('arcward:open-world-lab', { cancelable: true });
    try {
      const accepted = !host.doc.dispatchEvent(open());
      await vi.dynamicImportSettled();
      expect(accepted).toBe(true);
      expect(attachWorldLabSpy).toHaveBeenCalledExactlyOnceWith(app, { openOnStart: true });
      // The mock bridge has no listeners: the temporary handler must be gone.
      expect(host.doc.dispatchEvent(open())).toBe(true);
    } finally {
      stop?.();
    }
  });

  it('wakes world-lab on Alt+Shift+0, arcward:open-world-lab, and replays arcward:world-lab-apply', async () => {
    const detachSpy = vi.fn();
    attachWorldLabSpy.mockReturnValue(detachSpy);

    // 1. Hotkey Alt+Shift+0 wakes with openOnStart: true.
    const { app } = makeApp([]);
    const stop1 = worldLabFlag.apply?.(app);
    expect(attachWorldLabSpy).not.toHaveBeenCalled();
    expect(host.key('doc', 'Digit0', { key: ')' }).prevented).toBe(true);
    await vi.dynamicImportSettled();
    expect(attachWorldLabSpy).toHaveBeenCalledWith(app, { openOnStart: true });
    stop1?.();
    expect(detachSpy).toHaveBeenCalledTimes(1);

    // 2. Explicit ?flags=world-lab loads immediately without forcing openOnStart.
    vi.clearAllMocks();
    attachWorldLabSpy.mockReturnValue(vi.fn());
    const explicitApp = makeApp(['world-lab']).app;
    const stop2 = worldLabFlag.apply?.(explicitApp);
    await vi.dynamicImportSettled();
    expect(attachWorldLabSpy).toHaveBeenCalledWith(explicitApp, undefined);
    stop2?.();

    // 3. arcward:world-lab-apply wakes world-lab and replays the apply detail after start.
    vi.clearAllMocks();
    const replayed: unknown[] = [];
    attachWorldLabSpy.mockImplementation(() => {
      const onApply = (ev: Event) => replayed.push((ev as CustomEvent).detail);
      host.doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => host.doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    const { app: app3 } = makeApp([]);
    const stop3 = worldLabFlag.apply?.(app3);
    host.doc.dispatchEvent(
      new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/amber-reach' } }),
    );
    await vi.dynamicImportSettled();
    await Promise.resolve();
    expect(replayed).toEqual([{ url: '/r/amber-reach' }]);
    stop3?.();

    // 4. Rejected app.started during apply replay is isolated cleanly without unhandled rejection.
    vi.clearAllMocks();
    attachWorldLabSpy.mockReturnValue(vi.fn());
    const rejectedStarted = Promise.reject(new Error('boot failed'));
    rejectedStarted.catch(() => {});
    const { app: app4 } = makeApp([]);
    (app4 as { started: Promise<boolean> }).started = rejectedStarted;
    const stop4 = worldLabFlag.apply?.(app4);
    host.doc.dispatchEvent(
      new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/amber-reach' } }),
    );
    await vi.dynamicImportSettled();
    await Promise.resolve();
    expect(attachWorldLabSpy).toHaveBeenCalledTimes(1);
    stop4?.();
  });

  it('defers craft controller and @arcward/audio off bare / until activation and keeps audio deferred on explicit ?flags=craft', async () => {
    const setCraftTierSpy = vi.fn();
    const setCraftReducedMotionSpy = vi.fn();
    const ctrlStopSpy = vi.fn();
    const audioStopSpy = vi.fn();
    createCraftControllerSpy.mockReturnValue({
      setCraftTier: setCraftTierSpy,
      setCraftReducedMotion: setCraftReducedMotionSpy,
      stop: ctrlStopSpy,
    });
    attachCraftAudioSpy.mockReturnValue({ stop: audioStopSpy });

    // 1. Bare / boot: zero controller or audio import; idle 'none' sim frame stays dormant.
    const { app, emitSim } = makeApp([]);
    const stopBare = craftFlag.apply?.(app);
    emitSim('craft', { v: PROTOCOL_VERSION, type: 'craft', tier: 'none', mounted: false });
    await vi.dynamicImportSettled();
    expect(createCraftControllerSpy).not.toHaveBeenCalled();
    expect(attachCraftAudioSpy).not.toHaveBeenCalled();

    // Reduced-motion toggle loads controller only, not audio.
    const ui = craftUiApi(app);
    ui.setCraftReducedMotion?.(true);
    await vi.dynamicImportSettled();
    expect(createCraftControllerSpy).toHaveBeenCalledTimes(1);
    expect(setCraftReducedMotionSpy).toHaveBeenCalledWith(true);
    expect(attachCraftAudioSpy).not.toHaveBeenCalled();

    // Mounting a non-none craft tier loads craft/audio.ts with unlockOnAttach: true.
    ui.setCraftTier?.('flycycle');
    await vi.dynamicImportSettled();
    expect(setCraftTierSpy).toHaveBeenCalledWith('flycycle');
    expect(attachCraftAudioSpy).toHaveBeenCalledWith(app, { unlockOnAttach: true });

    stopBare?.();
    expect(ctrlStopSpy).toHaveBeenCalledTimes(1);
    expect(audioStopSpy).toHaveBeenCalledTimes(1);

    // 2. Explicit ?flags=craft loads controller eagerly, keeps craft/audio.ts deferred until
    // active telemetry publishes (e.g., sim-side equip), then wakes craft/audio.ts cleanly.
    vi.clearAllMocks();
    createCraftControllerSpy.mockReturnValue({
      setCraftTier: vi.fn(),
      setCraftReducedMotion: vi.fn(),
      stop: vi.fn(),
    });
    attachCraftAudioSpy.mockReturnValue({ stop: vi.fn() });
    const explicitApp = makeApp([CRAFT_FLAG]).app;
    const stopExplicit = craftFlag.apply?.(explicitApp);
    await vi.dynamicImportSettled();
    expect(createCraftControllerSpy).toHaveBeenCalledTimes(1);
    expect(attachCraftAudioSpy).not.toHaveBeenCalled();

    publishCraftTelemetry(explicitApp, {
      tier: 'ship',
      mounted: true,
      speedMps: 120,
      velS: 120,
      velU: 0,
      velH: 0,
      altAglM: 50,
      energy: 0.9,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    await vi.dynamicImportSettled();
    expect(attachCraftAudioSpy).toHaveBeenCalledTimes(1);
    stopExplicit?.();
  });
});
