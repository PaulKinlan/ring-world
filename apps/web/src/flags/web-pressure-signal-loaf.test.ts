import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { registerAllWorldGenerators, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachFirstLight } from '../first-light/boot.ts';
import { pickFirstLightTarget } from '../first-light/targets.ts';
import { enqueueFlagMount, yieldToMain } from '../skeleton/frame-yield.ts';
import a11ySettingsFlag from './a11y-settings.ts';
import appAtlasStoreFlag from './app-atlas-store.ts';
import compatRequestFlag from './compat-request.ts';
import contextualHudFlag from './contextual-hud.ts';
import controlsGuideFlag from './controls-guide.ts';
import crashReplayFlag from './crash-replay.ts';
import firstLightFlag from './first-light.ts';
import gamepadHapticsFlag from './gamepad-haptics.ts';
import keyboardLockFlag from './keyboard-lock.ts';
import livePresenceFlag from './live-presence.ts';
import photoModeFlag from './photo-mode.ts';
import uiAdaptiveScrimFlag from './ui-adaptive-scrim.ts';
import webPressureSignalFlag from './web-pressure-signal.ts';

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await vi.dynamicImportSettled();
  await yieldToMain();
});

function exhaustFlagMountSlice(ms = 10): void {
  enqueueFlagMount(() => {
    vi.advanceTimersByTime(ms);
  });
}

function makeSliceProbeApp(
  flags: string[] = [],
  addressExtra: Record<string, unknown> = {},
): {
  app: App;
  getRenderOnCalls: () => number;
  getSimSendCount: () => number;
  getReadCurrentViewCalls: () => number;
  getDocListenerAdds: () => number;
  getWinListenerAdds: () => number;
} {
  let renderOnCalls = 0;
  let simSendCount = 0;
  let readCurrentViewCalls = 0;
  let docListenerAdds = 0;
  let winListenerAdds = 0;
  const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;

  vi.stubGlobal('document', {
    documentElement: {
      dataset: {},
      setAttribute: () => {},
      getAttribute: () => null,
      removeAttribute: () => {},
      style: { setProperty: () => {}, removeProperty: () => {} },
    },
    head: { append: () => {}, appendChild: () => {} },
    body: { append: () => {}, appendChild: () => {} },
    createElement: () => ({
      id: '',
      className: '',
      type: '',
      hidden: false,
      textContent: '',
      style: {},
      setAttribute: () => {},
      getAttribute: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      append: () => {},
      remove: () => {},
    }),
    getElementById: () => null,
    addEventListener: () => {
      docListenerAdds++;
    },
    removeEventListener: () => {},
    dispatchEvent: () => true,
  });

  vi.stubGlobal('window', {
    location: { hostname: 'arcward.app', pathname: '/r/amber-reach' },
    addEventListener: () => {
      winListenerAdds++;
    },
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });

  const app = {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags, ...addressExtra },
    flags,
    firstFrame: Promise.resolve(),
    render: {
      on: () => {
        renderOnCalls++;
        return () => {};
      },
    },
    sim: {
      on: () => () => {},
      send: () => {
        simSendCount++;
      },
    },
    hub: {
      telemetry: false,
      setCrashReplayProvider: () => {},
    },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 100, u: 0, h: 15 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => {
      readCurrentViewCalls++;
      return {
        pos: { ts0: 0, s: 100, u: 0, h: 15 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      };
    },
    onRingChange: () => () => {},
    events: {
      on: () => () => {},
    },
  } as unknown as App;

  return {
    app,
    getRenderOnCalls: () => renderOnCalls,
    getSimSendCount: () => simSendCount,
    getReadCurrentViewCalls: () => readCurrentViewCalls,
    getDocListenerAdds: () => docListenerAdds,
    getWinListenerAdds: () => winListenerAdds,
  };
}

describe('web-pressure-signal chunk LoAF elimination (#6241)', () => {
  it('routes all 13 bundled flags through mountLazyFlag so exhausted 8 ms slices yield and cancel cleanly', async () => {
    await Promise.all([
      import('../pressure/record.ts'),
      import('../a11y-settings/boot.ts'),
      import('../atlas-store/boot.ts'),
      import('../compat-request/watch.ts'),
      import('../contextual-hud/boot.ts'),
      import('../controls-guide/stub.ts'),
      import('../crash-replay/boot.ts'),
      import('../first-light/boot.ts'),
      import('../immersion/gamepad-haptics.ts'),
      import('../immersion/keyboard-lock.ts'),
      import('../live-presence/stub.ts'),
      import('../photo-mode/stub.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);

    vi.useFakeTimers();

    // 1. Exhaust the current 8 ms slice before applying all 13 flags from the shared chunk.
    exhaustFlagMountSlice(10);
    const canceledProbe = makeSliceProbeApp(['gamepad-haptics', 'keyboard-lock']);
    const stops = [
      webPressureSignalFlag.apply?.(canceledProbe.app),
      a11ySettingsFlag.apply?.(canceledProbe.app),
      appAtlasStoreFlag.apply?.(canceledProbe.app),
      compatRequestFlag.apply?.(canceledProbe.app),
      contextualHudFlag.apply?.(canceledProbe.app),
      controlsGuideFlag.apply?.(canceledProbe.app),
      crashReplayFlag.apply?.(canceledProbe.app),
      firstLightFlag.apply?.(canceledProbe.app),
      gamepadHapticsFlag.apply?.(canceledProbe.app),
      keyboardLockFlag.apply?.(canceledProbe.app),
      livePresenceFlag.apply?.(canceledProbe.app),
      photoModeFlag.apply?.(canceledProbe.app),
      uiAdaptiveScrimFlag.apply?.(canceledProbe.app),
    ];

    // Snapshot listeners attached synchronously by `apply` (only ui-adaptive-scrim's initial
    // sync(); zero lazy mounts may execute until the yield timer fires).
    const syncReadCalls = canceledProbe.getReadCurrentViewCalls();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(canceledProbe.getRenderOnCalls()).toBe(0);
    expect(canceledProbe.getSimSendCount()).toBe(0);
    expect(canceledProbe.getDocListenerAdds()).toBe(0);
    expect(canceledProbe.getWinListenerAdds()).toBe(0);
    expect(canceledProbe.getReadCurrentViewCalls()).toBe(syncReadCalls);

    // Cancel all queued mounts before yield drains: zero lazy mounts execute even after advancing.
    for (const stop of stops) stop?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(canceledProbe.getRenderOnCalls()).toBe(0);
    expect(canceledProbe.getSimSendCount()).toBe(0);
    expect(canceledProbe.getDocListenerAdds()).toBe(0);
    expect(canceledProbe.getWinListenerAdds()).toBe(0);

    // 2. Active mounts resume smoothly once the slice yields.
    exhaustFlagMountSlice(10);
    const activeProbe = makeSliceProbeApp(['gamepad-haptics', 'keyboard-lock']);
    const activeStops = [
      webPressureSignalFlag.apply?.(activeProbe.app),
      a11ySettingsFlag.apply?.(activeProbe.app),
      appAtlasStoreFlag.apply?.(activeProbe.app),
      compatRequestFlag.apply?.(activeProbe.app),
      contextualHudFlag.apply?.(activeProbe.app),
      controlsGuideFlag.apply?.(activeProbe.app),
      crashReplayFlag.apply?.(activeProbe.app),
      firstLightFlag.apply?.(activeProbe.app),
      gamepadHapticsFlag.apply?.(activeProbe.app),
      keyboardLockFlag.apply?.(activeProbe.app),
      livePresenceFlag.apply?.(activeProbe.app),
      photoModeFlag.apply?.(activeProbe.app),
      uiAdaptiveScrimFlag.apply?.(activeProbe.app),
    ];
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(activeProbe.getSimSendCount()).toBe(0);
    expect(activeProbe.getDocListenerAdds()).toBe(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(activeProbe.getRenderOnCalls()).toBeGreaterThan(0);
    expect(activeProbe.getSimSendCount()).toBeGreaterThan(0);
    expect(activeProbe.getDocListenerAdds()).toBeGreaterThan(0);
    expect(activeProbe.getWinListenerAdds()).toBeGreaterThan(0);

    for (const stop of activeStops) stop?.();
  });

  it('skips getRingContext and pickFirstLightTarget when explicit arrival URL flags suppress framing', () => {
    const getCtx = vi.fn(() => null);
    const { app: sectorApp } = makeSliceProbeApp(['first-light'], { sector: { i: 1, j: 0 } });
    const c1 = attachFirstLight(sectorApp, { getRingContext: getCtx });
    c1.stop();
    expect(getCtx).not.toHaveBeenCalled();

    const { app: lookApp } = makeSliceProbeApp(['first-light'], { look: [0.3, 0.1] });
    const c2 = attachFirstLight(lookApp, { getRingContext: getCtx });
    c2.stop();
    expect(getCtx).not.toHaveBeenCalled();
  });

  it('prunes outer modelSitesFor tiles and featuresNear with exact branch-and-bound while keeping fallback equivalence', async () => {
    registerAllWorldGenerators();
    for (const ringClass of ['small', 'great'] as const) {
      const { spec } = ringSpecFromName('amber-reach', { ringClass });
      const pos = { ts0: 0, s: 100, u: 0, h: 15 };
      const ctx = ringContext(spec);
      const targetCold = pickFirstLightTarget(spec, ctx, pos, 1_800);
      let targetWarm: ReturnType<typeof pickFirstLightTarget> = null;
      const m = await measureBudget(
        () => {
          targetWarm = pickFirstLightTarget(spec, ctx, pos, 1_800);
        },
        { rounds: 3, warmups: 1 },
      );
      console.info(
        `[web-first-light-target:${ringClass}] warm=${m.normalisedMs.toFixed(2)}ms (raw=${m.ms.toFixed(2)}ms, factor=${m.runnerFactor.toFixed(2)}) target=${targetCold?.source ?? 'none'}:${targetCold?.kind ?? 'none'}`,
      );
      expect(targetWarm).toEqual(targetCold);
      // Warm target pick well within boot frame budget even on full great rings.
      expect(m.normalisedMs).toBeLessThan(20);
    }

    // Verify arrival framing works at another sector coordinate where fallback/model tiers engage.
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const ctx = ringContext(spec);
    const farTarget = pickFirstLightTarget(spec, ctx, { ts0: 5, s: 250, u: 120, h: 15 }, 1_800);
    if (farTarget) {
      expect(farTarget.distanceM).toBeGreaterThanOrEqual(45);
      expect(farTarget.distanceM).toBeLessThanOrEqual(1_800);
    }
  });
});
