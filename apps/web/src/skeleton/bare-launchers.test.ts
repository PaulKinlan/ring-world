import { type CraftTier, parseFlags } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import type { CraftController } from '../craft/controller.ts';
import type { DiggingController } from '../digging/boot.ts';
import type { FlightAutopilotController } from '../flight-autopilot/boot.ts';
import type { WorldMarkingsController } from '../world-markings/boot.ts';
import {
  attachBareRootLaunchers,
  BARE_LAUNCHER_CSS,
  BARE_ROOT_LAZY_WORKER_FLAGS,
  BARE_TOOL_HINTS,
  type BareRenderPortToken,
  type BareSimPortToken,
} from './bare-launchers.ts';
import bareLaunchersSrc from './bare-launchers.ts?raw';
import { resolveBareRootWorkerFlags } from './wire.ts';
import wireSrc from './wire.ts?raw';

const FORBIDDEN_EAGER_IMPORTS = [
  '@arcward/audio',
  '@arcward/render',
  '@arcward/sim',
  '@arcward/terrain',
  '@arcward/ui',
  '@arcward/worldgen',
  '../flight-autopilot/boot.ts',
  '../craft/controller.ts',
  '../craft/audio.ts',
  '../craft/craft-models.ts',
  '../digging/boot.ts',
  '../world-markings/boot.ts',
  '../building/boot.ts',
];

function extractStaticValueImports(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const out: string[] = [];
  const re = /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;/gm;
  for (const m of stripped.matchAll(re)) {
    const clause = m[1]?.trim() ?? '';
    const spec = m[2] ?? '';
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const parts = clause
        .slice(1, -1)
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) continue;
    }
    out.push(spec);
  }
  return out;
}

describe('bare-root lazy launchers (Items #3, #6, #7)', () => {
  it('enables idle worker flags on bare / and honors hud:false and individual opt-outs', () => {
    expect(resolveBareRootWorkerFlags(parseFlags(''))).toEqual([...BARE_ROOT_LAZY_WORKER_FLAGS]);
    expect(resolveBareRootWorkerFlags(parseFlags('?flags=no-craft,-digging'))).toEqual([
      'world-markings',
      'building',
    ]);
    expect(resolveBareRootWorkerFlags(parseFlags(''), false)).toEqual([]);
    expect(resolveBareRootWorkerFlags(parseFlags('?flags=no-ui-onboarding-and-privacy'))).toEqual(
      [],
    );
  });

  it('keeps zero static eager imports of heavy packages or feature boots in bare-launchers.ts and wire.ts', () => {
    const files: readonly [string, string][] = [
      ['bare-launchers.ts', bareLaunchersSrc],
      ['wire.ts', wireSrc],
    ];
    for (const [file, src] of files) {
      const staticImports = extractStaticValueImports(src);
      for (const forbidden of FORBIDDEN_EAGER_IMPORTS) {
        expect(staticImports, `${file} must not statically import ${forbidden}`).not.toContain(
          forbidden,
        );
      }
    }
  });

  it('lazy-loads Autopilot, Craft, Dig, Draw, and Build on demand with port transfer, dedupe, and clean teardown', async () => {
    const simMessages: unknown[] = [];
    const app = {
      sim: { send: (msg: unknown) => simMessages.push(msg) },
    } as unknown as App;

    const autopilotState = { open: false, active: false };
    const autopilotCtrl = {
      get open() {
        return autopilotState.open;
      },
      get active() {
        return autopilotState.active;
      },
      setOpen: vi.fn((next: boolean) => {
        autopilotState.open = next;
      }),
      setPreset: vi.fn(() => {
        autopilotState.active = true;
      }),
      setContourFollow: vi.fn(),
      startScenicCircuit: vi.fn(() => {
        autopilotState.active = true;
      }),
      startOrbitalClimb: vi.fn(() => {
        autopilotState.active = true;
      }),
      stop: vi.fn(),
    } as unknown as FlightAutopilotController;

    const craftTiers: CraftTier[] = [];
    const craftCtrl = {
      setCraftTier: vi.fn((t: CraftTier) => craftTiers.push(t)),
      setCraftReducedMotion: vi.fn(),
      getFlightEnvelope: () => null,
      stop: vi.fn(),
    } as unknown as CraftController;
    const craftStop = vi.fn();

    let digOpen = false;
    const diggingCtrl = {
      get panelOpen() {
        return digOpen;
      },
      setPanelOpen: vi.fn((open: boolean) => {
        digOpen = open;
      }),
      stop: vi.fn(),
    } as unknown as DiggingController;

    const markingsCtrl = {
      toggleKit: vi.fn(),
      stop: vi.fn(),
    } as unknown as WorldMarkingsController;

    let buildOpen = false;
    const buildingCtrl = {
      get panelOpen() {
        return buildOpen;
      },
      setPanelOpen: vi.fn((open: boolean) => {
        buildOpen = open;
      }),
      stop: vi.fn(),
    } as unknown as BuildingBridgeController;

    const portsOpened: BareRenderPortToken[] = [];
    const simPortsOpened: BareSimPortToken[] = [];
    const fakePort = () => ({ close: vi.fn() }) as unknown as MessagePort;

    const loadFlightAutopilot = vi.fn(async () => autopilotCtrl);
    const loadCraft = vi.fn(async () => ({ ctrl: craftCtrl, stop: craftStop }));
    const loadDigging = vi.fn(
      async (_app: App, _renderPort: MessagePort | null, _simPort?: MessagePort | null) =>
        diggingCtrl,
    );
    const loadWorldMarkings = vi.fn(async () => markingsCtrl);
    const loadBuilding = vi.fn(async () => buildingCtrl);

    const ctrl = attachBareRootLaunchers(app, {
      openRenderPort: (token) => {
        portsOpened.push(token);
        return fakePort();
      },
      openSimPort: (token) => {
        simPortsOpened.push(token);
        return fakePort();
      },
      loaders: {
        loadFlightAutopilot,
        loadCraft,
        loadDigging,
        loadWorldMarkings,
        loadBuilding,
      },
    });

    // Zero eager loads before user interaction.
    expect(loadFlightAutopilot).not.toHaveBeenCalled();
    expect(loadCraft).not.toHaveBeenCalled();
    expect(loadDigging).not.toHaveBeenCalled();
    expect(loadWorldMarkings).not.toHaveBeenCalled();
    expect(loadBuilding).not.toHaveBeenCalled();
    expect(ctrl.loaded.size).toBe(0);

    // Concurrent clicks on Craft deduplicate into a single lazy load and mount Flycycle immediately.
    const [c1, c2] = await Promise.all([ctrl.launch('craft'), ctrl.launch('craft')]);
    expect(c1).toBe(true);
    expect(c2).toBe(true);
    expect(loadCraft).toHaveBeenCalledOnce();
    expect(craftTiers).toEqual(['flycycle']);

    // Explicit tier switch to Ship and Foot.
    await ctrl.launch('craft', { craftTier: 'ship' });
    await ctrl.launch('craft', { craftTier: 'none' });
    expect(craftTiers).toEqual(['flycycle', 'ship', 'none']);

    // Autopilot modes: panel, cruise, tour, terrain-follow, orbital-climb.
    await ctrl.launch('flight-autopilot', { autopilotMode: 'panel' });
    expect(loadFlightAutopilot).toHaveBeenCalledOnce();
    expect(autopilotCtrl.setOpen).toHaveBeenCalledWith(true);

    await ctrl.launch('flight-autopilot', { autopilotMode: 'cruise' });
    expect(autopilotCtrl.setPreset).toHaveBeenCalledWith('scenic');
    await ctrl.launch('flight-autopilot', { autopilotMode: 'tour' });
    expect(autopilotCtrl.startScenicCircuit).toHaveBeenCalledOnce();
    await ctrl.launch('flight-autopilot', { autopilotMode: 'terrain-follow' });
    expect(autopilotCtrl.setContourFollow).toHaveBeenCalledWith(true);
    expect(autopilotCtrl.setPreset).toHaveBeenCalledWith('low-skim');
    await ctrl.launch('flight-autopilot', { autopilotMode: 'orbital-climb' });
    expect(autopilotCtrl.startOrbitalClimb).toHaveBeenCalledOnce();
    expect(simMessages.length).toBeGreaterThan(0);

    // Dig, Draw, Build open dedicated render/sim MessagePorts and surface exact 1-line hints.
    await ctrl.launch('digging');
    expect(loadDigging).toHaveBeenCalledOnce();
    expect(loadDigging.mock.calls[0]?.[1]).toBeTruthy();
    expect(loadDigging.mock.calls[0]?.[2]).toBeTruthy();
    expect(simPortsOpened).toEqual(['__arcwardDiggingSimPort']);
    expect(diggingCtrl.setPanelOpen).toHaveBeenCalledWith(true);
    expect(ctrl.getActiveHint()).toBe(BARE_TOOL_HINTS.digging);

    await ctrl.launch('world-markings');
    expect(loadWorldMarkings).toHaveBeenCalledOnce();
    expect(markingsCtrl.toggleKit).toHaveBeenCalledOnce();
    expect(ctrl.getActiveHint()).toBe(BARE_TOOL_HINTS['world-markings']);
    // One tool at a time (decided 2026-12-11): opening Draw puts the Dig brush away.
    expect(diggingCtrl.panelOpen).toBe(false);
    await ctrl.launch('digging');
    expect(diggingCtrl.panelOpen).toBe(true);

    await ctrl.launch('building');
    expect(loadBuilding).toHaveBeenCalledOnce();
    expect(buildingCtrl.setPanelOpen).toHaveBeenCalledWith(true);
    expect(ctrl.getActiveHint()).toBe(BARE_TOOL_HINTS.building);
    // Tools are one at a time (#4828): opening Build put Dig away, and Dig puts Build away.
    expect(diggingCtrl.setPanelOpen).toHaveBeenLastCalledWith(false);
    expect(diggingCtrl.panelOpen).toBe(false);
    await ctrl.launch('digging');
    expect(diggingCtrl.panelOpen).toBe(true);
    expect(buildingCtrl.panelOpen).toBe(false);
    expect(ctrl.getActiveHint()).toBe(BARE_TOOL_HINTS.digging);

    expect(portsOpened).toEqual([
      '__arcwardDiggingRenderPort',
      '__arcwardWorldMarkingsPort',
      '__arcwardBuildingRenderPort',
    ]);
    expect(ctrl.loaded.size).toBe(5);

    // Idempotent stop tears down every lazily loaded runtime cleanly.
    ctrl.stop();
    ctrl.stop();
    expect(autopilotCtrl.stop).toHaveBeenCalledOnce();
    expect(craftStop).toHaveBeenCalledOnce();
    expect(diggingCtrl.stop).toHaveBeenCalledOnce();
    expect(markingsCtrl.stop).toHaveBeenCalledOnce();
    expect(buildingCtrl.stop).toHaveBeenCalledOnce();
  });

  it('respects already-active URL flags without double-loading a second controller', async () => {
    const loadDigging = vi.fn();
    const ctrl = attachBareRootLaunchers({} as App, {
      activeFlagNames: new Set(['digging']),
      loaders: { loadDigging },
    });
    expect(await ctrl.launch('digging')).toBe(true);
    expect(loadDigging).not.toHaveBeenCalled();
    expect(ctrl.getActiveHint()).toBe(BARE_TOOL_HINTS.digging);
    ctrl.stop();
  });

  it('meets Clean View, zero-!important, and forced-colors CSS hygiene rules', () => {
    expect(BARE_LAUNCHER_CSS).not.toMatch(/!important/i);
    expect(BARE_LAUNCHER_CSS).not.toContain('.aw-ui[hidden]');
    expect(BARE_LAUNCHER_CSS).toContain('html.aw-clean');
    expect(BARE_LAUNCHER_CSS).toContain('body.aw-clean');
    expect(BARE_LAUNCHER_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(BARE_LAUNCHER_CSS).toContain('.aw-ui.aw-clean');
    expect(BARE_LAUNCHER_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(BARE_LAUNCHER_CSS).toContain('@media (forced-colors: active)');
    expect(BARE_LAUNCHER_CSS).toContain('background: Canvas');
    expect(BARE_LAUNCHER_CSS).toContain('color: CanvasText');
    expect(BARE_LAUNCHER_CSS).toContain('background: ButtonFace');
    expect(BARE_LAUNCHER_CSS).toContain('color: ButtonText');
    expect(BARE_LAUNCHER_CSS).toContain('background: Highlight');
    expect(BARE_LAUNCHER_CSS).toContain('color: HighlightText');
    expect(BARE_LAUNCHER_CSS).toContain('color: GrayText');
    expect(BARE_LAUNCHER_CSS).toContain('opacity: 1');
    expect(BARE_LAUNCHER_CSS).toContain(':hover:not(:disabled)');
    expect(BARE_LAUNCHER_CSS).toContain('.aw-clean .aw-bare-dock-strip');
    expect(BARE_LAUNCHER_CSS).toContain('overflow-wrap: anywhere');
    expect(BARE_LAUNCHER_CSS).toContain('@media (max-width: 600px)');
  });

  it('rejects unknown/prototype launcher IDs and isolates throwing onStateChange, action hooks & nullish opts', async () => {
    const loadBuilding = vi.fn();
    const ctrl = attachBareRootLaunchers({} as App, {
      onStateChange() {
        throw new Error('state listener boom');
      },
      loaders: {
        loadBuilding,
        loadWorldMarkings: async () =>
          ({
            toggleKit() {
              throw new Error('toggleKit boom');
            },
            stop: vi.fn(),
          }) as unknown as WorldMarkingsController,
      },
    });

    // Regression: unknown or prototype launcher IDs must return false rather than falling into 'building'.
    expect(await ctrl.launch('toString' as never)).toBe(false);
    expect(await ctrl.launch('unknown-tool' as never)).toBe(false);
    expect(loadBuilding).not.toHaveBeenCalled();

    // Throwing onStateChange and throwing post-load controller actions must resolve cleanly without unhandled rejections.
    expect(await ctrl.launch('world-markings')).toBe(false);
    expect(ctrl.isLoaded('world-markings')).toBe(true);
    ctrl.stop();

    // If loadDigging rejects, both opened render & sim ports are closed cleanly without leaks.
    const leakedRender = { close: vi.fn() } as unknown as MessagePort;
    const leakedSim = { close: vi.fn() } as unknown as MessagePort;
    const failDigCtrl = attachBareRootLaunchers({} as App, {
      openRenderPort: () => leakedRender,
      openSimPort: () => leakedSim,
      loaders: {
        loadDigging: async () => {
          throw new Error('dig load boom');
        },
      },
    });
    expect(await failDigCtrl.launch('digging')).toBe(false);
    expect(leakedRender.close).toHaveBeenCalledOnce();
    expect(leakedSim.close).toHaveBeenCalledOnce();
    failDigCtrl.stop();

    // Nullish opts bag degrades cleanly.
    const fallback = attachBareRootLaunchers(
      {} as App,
      null as unknown as Parameters<typeof attachBareRootLaunchers>[1],
    );
    expect(() => fallback.stop()).not.toThrow();

    // Launches craft without 'models' flag -> opens __arcwardModelsPort lazily ONLY on craft activation.
    const openedTokens: BareRenderPortToken[] = [];
    const lazyCraftPort = { postMessage: vi.fn(), close: vi.fn() } as unknown as MessagePort;
    const lowApp = {
      spec: {
        name: 'small',
        radiusM: 100_000,
        circumferenceM: 65_536,
        widthM: 10_000,
        rotationPeriodS: 3600,
        gSurface: 9.81,
        ends: 'rim',
        bands: 1,
        seed: 1,
        generator: 'default',
      },
      flags: [],
      sim: { on: () => () => {}, send: vi.fn() },
      render: { send: vi.fn() },
    } as unknown as App;
    const lowCtrl = attachBareRootLaunchers(lowApp, {
      activeFlagNames: new Set<string>(),
      openRenderPort: (tok) => {
        openedTokens.push(tok);
        return tok === '__arcwardModelsPort' ? lazyCraftPort : null;
      },
    });
    expect(openedTokens).toEqual([]);
    expect(await lowCtrl.launch('craft', { craftTier: 'flycycle' })).toBe(true);
    expect(openedTokens).toEqual(['__arcwardModelsPort']);
    lowCtrl.stop();
  });

  it('defaults injectDomUi to false on bare / and delegates flight-autopilot via arcward:open-flight-autopilot without duplicate controllers (#5224)', async () => {
    expect(wireSrc).toContain('injectDomUi: false');
    expect(wireSrc).toContain('activeFlagNames: explicitFlagNames');

    const headEls: Array<{ id: string }> = [];
    const bodyEls: unknown[] = [];
    const autopilotEvents: Array<{ mode?: unknown }> = [];
    const docTarget = new EventTarget();
    docTarget.addEventListener('arcward:open-flight-autopilot', (ev) => {
      autopilotEvents.push((ev as CustomEvent<{ mode?: unknown }>).detail ?? {});
      ev.preventDefault();
    });
    const fakeDoc = Object.assign(docTarget, {
      head: { appendChild: (el: { id: string }) => headEls.push(el) },
      body: { appendChild: (el: unknown) => bodyEls.push(el) },
      createElement: () => ({}),
      getElementById: () => null,
      querySelector: () => null,
    }) as unknown as Document;

    const loadAutopilotSpy = vi.fn();
    const bareCtrl = attachBareRootLaunchers({} as App, {
      doc: fakeDoc,
      activeFlagNames: new Set<string>(),
      loaders: { loadFlightAutopilot: loadAutopilotSpy },
    });

    expect(headEls).toHaveLength(0);
    expect(bodyEls).toHaveLength(0);
    expect(await bareCtrl.launch('flight-autopilot', { autopilotMode: 'cruise' })).toBe(true);
    expect(autopilotEvents).toEqual([{ open: true, mode: 'cruise' }]);
    expect(loadAutopilotSpy).not.toHaveBeenCalled();
    bareCtrl.stop();
  });

  it('launches digging directly via Q / Shift+Q on bare / without visiting Tools menu, while respecting editable/modal/clean/opt-out guards (#5781)', async () => {
    const win = new EventTarget() as unknown as Window;
    const doc = Object.assign(new EventTarget(), {
      activeElement: null as unknown,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    }) as unknown as Document;

    let panelOpen = false;
    const digAtView = vi.fn(() => ({
      applied: true,
      entry: null,
      result: null,
      dirtyChunks: [],
    }));
    const setPanelOpen = vi.fn((open: boolean) => {
      panelOpen = open;
    });
    const stop = vi.fn();
    const loadDigging = vi.fn(async () => ({
      get panelOpen() {
        return panelOpen;
      },
      setPanelOpen,
      digAtView,
      stop,
    })) as unknown as NonNullable<
      Parameters<typeof attachBareRootLaunchers>[1]
    >['loaders'] extends { loadDigging?: infer F }
      ? F
      : never;

    const app = { flags: ['digging', 'ui-onboarding-and-privacy'] } as unknown as App;
    const ctrl = attachBareRootLaunchers(app, {
      doc,
      win,
      activeFlagNames: new Set<string>(),
      loaders: { loadDigging },
    });

    // Editable target must ignore Q without loading digging.
    const editEv = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyQ',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
    });
    Object.defineProperty(editEv, 'target', {
      value: { tagName: 'INPUT', isContentEditable: false },
    });
    win.dispatchEvent(editEv);
    expect(editEv.defaultPrevented).toBe(false);
    expect(loadDigging).not.toHaveBeenCalled();

    // Direct unshifted Q on bare / lazy-loads digging, opens HUD, and immediately carves at gaze!
    const qEv = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyQ',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
    });
    win.dispatchEvent(qEv);
    expect(qEv.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(digAtView).toHaveBeenCalledOnce());
    expect(loadDigging).toHaveBeenCalledOnce();
    expect(setPanelOpen).toHaveBeenCalledWith(true);
    ctrl.stop();
    expect(stop).toHaveBeenCalledOnce();

    // Shift+Q on bare / opens HUD without carving immediately; explicit opt-out ignores Q.
    const shiftSetPanelOpen = vi.fn();
    const shiftDigAtView = vi.fn();
    const shiftStop = vi.fn();
    const loadShift = vi.fn(async () => ({
      panelOpen: false,
      setPanelOpen: shiftSetPanelOpen,
      digAtView: shiftDigAtView,
      stop: shiftStop,
    }));
    const shiftCtrl = attachBareRootLaunchers(app, {
      doc,
      win,
      activeFlagNames: new Set<string>(),
      loaders: { loadDigging: loadShift as unknown as typeof loadDigging },
    });
    const shiftQ = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyQ',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
    });
    win.dispatchEvent(shiftQ);
    await vi.waitFor(() => expect(shiftSetPanelOpen).toHaveBeenCalledWith(true));
    expect(loadShift).toHaveBeenCalledOnce();
    expect(shiftDigAtView).not.toHaveBeenCalled();
    shiftCtrl.stop();
    expect(shiftStop).toHaveBeenCalledOnce();

    const optOutLoad = vi.fn() as unknown as typeof loadDigging;
    const optOutCtrl = attachBareRootLaunchers(
      { flags: ['ui-onboarding-and-privacy'] } as unknown as App,
      {
        doc,
        win,
        activeFlagNames: new Set<string>(),
        loaders: { loadDigging: optOutLoad },
      },
    );
    const optOutQ = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyQ',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
    });
    win.dispatchEvent(optOutQ);
    expect(optOutQ.defaultPrevented).toBe(false);
    expect(optOutLoad).not.toHaveBeenCalled();
    optOutCtrl.stop();
  });
});
