import type { emptyViewState, RingPos, Water, WorldAddress } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, PHYSICAL_ARTIFACTS_ACTION_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachPhysicalArtifacts } from '../artifacts/boot.ts';
import { createArtifactStore } from '../artifacts/store.ts';
import physicalArtifactsFlag from './physical-artifacts.ts';

function makeFakeUiApi(
  spec: ReturnType<typeof ringSpecFromName>['spec'],
  address: WorldAddress,
  viewPos: { ts0: number; s: number; u: number; h: number },
  yawRef: { value: number },
) {
  return {
    presets: [],
    dev: false,
    initial: {
      ring: {
        name: spec.name,
        ringClass: spec.ringClass,
        radiusM: spec.radiusM,
        circumferenceM: spec.circumferenceM,
        widthM: spec.widthM,
        dayLengthS: 30 * 3600,
        gravityG: spec.gravityG,
        totalSectors: 2048,
        spectacles: [],
      },
      address,
      dayFraction: 0.35,
      timeScale: 1,
      mode: 'walk' as const,
      survey: null,
    },
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    readViewSnapshot(out: ReturnType<typeof emptyViewState>) {
      out.ts0 = viewPos.ts0;
      out.s = viewPos.s;
      out.u = viewPos.u;
      out.h = viewPos.h;
      out.yaw = yawRef.value;
      out.pitch = 0;
      out.fovRad = 1.1;
      return true;
    },
  };
}

describe('physical-artifacts Chromium integration (#194)', () => {
  const cleanups: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    while (roots.length > 0) roots.pop()?.remove();
  });

  it('enforces KeyY guards, keeps chime sessions water-free, advects river bottles, persists across reload, and tracks waypoints', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const dbName = `arcward-artifacts-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const address: WorldAddress = {
      ring: spec.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['physical-artifacts'],
    };

    const viewPos: RingPos = { ts0: 10, s: 12, u: 0, h: 2 };
    const yawRef = { value: 0 };
    const simMessages: unknown[] = [];
    const viewHandlers = new Set<
      (m: { pos: RingPos; look: [number, number]; timeS: number }) => void
    >();
    const emitView = (pos: RingPos, timeS: number) => {
      Object.assign(viewPos, pos);
      for (const fn of viewHandlers) fn({ pos, look: [yawRef.value, 0], timeS });
    };

    const fakeApp = {
      spec,
      address,
      readLiveView: () => ({
        tick: 1,
        pos: { ...viewPos },
        look: [yawRef.value, 0] as [number, number],
      }),
      sim: {
        on(type: string, fn: (m: { pos: RingPos; look: [number, number]; timeS: number }) => void) {
          if (type === 'view') viewHandlers.add(fn);
          return () => viewHandlers.delete(fn);
        },
        send(msg: unknown) {
          simMessages.push(msg);
        },
      },
    } as unknown as App;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const ui = mountUi(root, makeFakeUiApi(spec, address, viewPos, yawRef), {
      panels: [artifactsPanel],
    });
    cleanups.push(() => ui.destroy());

    let waterBuilds = 0;
    const riverWater: Water = {
      waterAt(_ts0, s, u) {
        // River corridor between ts0 = 10 s + [0..80], transitioning to dry bank beyond 500 m.
        if (Math.abs(u) <= 40 && s >= 0 && s <= 50) {
          return { kind: 'river', surfaceM: 1, depthM: 1.2, flowS: 2.5, flowU: 0 };
        }
        return { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 };
      },
    };

    const store1 = createArtifactStore({ dbName, debounceMs: 5, getOpfsRoot: null });
    cleanups.push(() => store1.dispose());

    const ctrl1 = attachPhysicalArtifacts(fakeApp, {
      store: store1,
      initialSpawnAnchor: { ts0: 2, s: 0, u: 0, h: 2 },
      waterFactory: () => {
        waterBuilds++;
        return riverWater;
      },
      featureSourceFactory: () => ({
        featuresNear() {
          return [];
        },
      }),
    });
    cleanups.push(() => ctrl1.stop());

    const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
    await vi.waitFor(() => expect(host.hidden).toBe(false), { interval: 5 });

    // Guarded KeyY checks: Ctrl+Y ignored, clean KeyY opens composer.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyY', ctrlKey: true, bubbles: true }),
    );
    const dialog = host.querySelector<HTMLDialogElement>('.aw-artifact-dialog');
    expect(dialog?.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', bubbles: true }));
    expect(dialog?.open).toBe(true);

    // 1. Place a chime inside protected spawn anchor (35 m) -> rejected cleanly.
    emitView({ ts0: 2, s: 4, u: 0, h: 2 }, 1);
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'pentatonic', material: 'brass' },
      }),
    );
    expect(host.querySelector('.aw-artifact-status')?.getAttribute('data-kind')).toBe('error');
    expect(waterBuilds).toBe(0);

    // 2. Move outside 35 m protected zone and hang a wind chime -> zero water network builds!
    emitView({ ts0: 10, s: 12, u: 0, h: 2 }, 20);
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'lydian', material: 'glass' },
      }),
    );
    expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('1');
    expect(waterBuilds).toBe(0);

    // 3. Advance past the 10 s placement cooldown and drop a river bottle -> lazy water builds once and bottle drifts!
    emitView({ ts0: 10, s: 12, u: 0, h: 2 }, 32);
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: {
          type: 'place-bottle',
          phrase: { direction: 'spinward', subject: 'water', distance: '200m', glyph: 'wave' },
        },
      }),
    );
    expect(waterBuilds).toBe(1);
    expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('2');

    // Advance sim clock to drift the bottle downstream.
    emitView({ ts0: 10, s: 14, u: 0, h: 2 }, 40);
    await store1.flush();

    const snapAfter = await store1.load(key, spec.circumferenceM);
    expect(snapAfter?.bottles).toHaveLength(1);
    expect(snapAfter?.chimes).toHaveLength(1);
    expect(snapAfter?.bottles[0]?.traveledM).toBeGreaterThan(5);

    // Click bottle marker & verify Track as Waypoint sends setWaypoint.
    const markers = [...root.querySelectorAll<HTMLButtonElement>('.aw-artifact-marker')];
    markers[1]?.click();
    const inspectorBtns = [
      ...host.querySelectorAll<HTMLButtonElement>('.aw-artifact-inspector-actions button'),
    ];
    inspectorBtns[0]?.click();
    expect(simMessages.some((m) => (m as { type?: string }).type === 'setWaypoint')).toBe(true);

    // Simulate page reload into a fresh controller + store reading persisted snapshot.
    ctrl1.stop();
    const store2 = createArtifactStore({ dbName, debounceMs: 5, getOpfsRoot: null });
    cleanups.push(() => store2.dispose());
    const ctrl2 = attachPhysicalArtifacts(fakeApp, {
      store: store2,
      initialSpawnAnchor: { ts0: 2, s: 0, u: 0, h: 2 },
      waterFactory: () => riverWater,
      featureSourceFactory: () => ({ featuresNear: () => [] }),
    });
    cleanups.push(() => ctrl2.stop());

    await vi.waitFor(
      () => {
        expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('2');
      },
      { interval: 5 },
    );
  });

  it('hydrates late-mounted artifacts panel cleanly via PHYSICAL_ARTIFACTS_READY_EVENT and preserves ?artifact= across replaceState', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const address: WorldAddress = {
      ring: spec.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['physical-artifacts'],
    };
    const fakeApp = {
      spec,
      address,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 10, s: 10, u: 0, h: 2 },
        look: [0, 0] as [number, number],
      }),
      sim: {
        on: () => () => {},
        send() {},
      },
    } as unknown as App;

    // 1. Call configure() before URL cleanup strips ?artifact=.
    physicalArtifactsFlag.configure?.({
      location: { search: '?flags=physical-artifacts&artifact=chime.lydian.glass' } as Location,
    } as never);

    // 2. Apply flag BEFORE mountUi() attaches its listener (async startup race test!).
    const stopFlag = physicalArtifactsFlag.apply?.(fakeApp);
    if (stopFlag) cleanups.push(stopFlag);

    // Ensure the flag's dynamic import resolves and emits READY before mountUi() attaches.
    await import('../artifacts/boot.ts');
    await Promise.resolve();

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const ui = mountUi(
      root,
      makeFakeUiApi(spec, address, { ts0: 10, s: 10, u: 0, h: 2 }, { value: 0 }),
      { panels: [artifactsPanel] },
    );
    cleanups.push(() => ui.destroy());

    const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
    await vi.waitFor(
      () => {
        expect(host.hidden).toBe(false);
      },
      { interval: 5 },
    );
    const arrival = host.querySelector<HTMLElement>('.aw-artifact-arrival');
    expect(arrival?.hidden).toBe(false);
    expect(arrival?.textContent).toContain('Lydian · Glass Chime');
  });

  it('projects markers without api.readViewSnapshot, silences chimes onRingChange, and preserves early placements during async load (#1023)', async () => {
    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('solace-band', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const address: WorldAddress = {
      ring: specA.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['physical-artifacts'],
    };

    const viewPos: RingPos = { ts0: 10, s: 10, u: 0, h: 2 };
    const ringHandlers = new Set<(next: { spec: typeof specA; spawn: RingPos }) => void>();
    const fakeApp = {
      spec: specA,
      address,
      readLiveView: () => ({
        tick: 1,
        pos: { ...viewPos },
        look: [0, 0] as [number, number],
      }),
      onRingChange(fn: (next: { spec: typeof specA; spawn: RingPos }) => void) {
        ringHandlers.add(fn);
        return () => ringHandlers.delete(fn);
      },
      sim: {
        on: () => () => {},
        send() {},
      },
    } as unknown as App;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    // Mount UI WITHOUT readViewSnapshot (standalone ?flags=physical-artifacts).
    const baseApi = makeFakeUiApi(specA, address, viewPos, { value: 0 });
    const standaloneApi = { ...baseApi, readViewSnapshot: undefined };
    const ui = mountUi(root, standaloneApi, { panels: [artifactsPanel] });
    cleanups.push(() => ui.destroy());

    let resolveLoad: ((snap: null) => void) | null = null;
    const setParamsCalls: Array<Record<string, unknown>> = [];
    const deferredStore = {
      load: vi.fn(
        (rk: string) =>
          new Promise<null>((resolve) => {
            if (rk === keyA) resolveLoad = resolve;
            else resolve(null);
          }),
      ),
      save: vi.fn(),
      flush: vi.fn(async () => {}),
      backend: () => 'memory' as const,
      dispose: vi.fn(),
    };

    const ctrl = attachPhysicalArtifacts(fakeApp, {
      store: deferredStore,
      initialSpawnAnchor: { ts0: 2, s: 0, u: 0, h: 2 },
      featureSourceFactory: () => ({ featuresNear: () => [] }),
      startChimeAudioFn: () =>
        ({
          ready: Promise.resolve(),
          output: {} as GainNode,
          underruns: null,
          setVolume() {},
          setParams(patch: Record<string, unknown>) {
            setParamsCalls.push(patch);
          },
          stats: async () => ({
            blocks: 0,
            paramReads: 0,
            failedParamReads: 0,
            chimeLevel: 0,
            sharedParams: false,
            underruns: null,
          }),
          stop() {},
        }) as never,
    });
    cleanups.push(() => ctrl.stop());

    const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
    await vi.waitFor(() => expect(host.hidden).toBe(false), { interval: 5 });

    // Place a chime BEFORE store.load resolves -> must survive load resolution and project a visible marker!
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'dorian', material: 'brass' },
      }),
    );
    expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('1');
    const marker = root.querySelector<HTMLButtonElement>('.aw-artifact-marker');
    expect(marker?.hidden).toBe(false);

    // Resolve the deferred store load (returning a valid empty snapshot) -> early chime must be preserved!
    (resolveLoad as ((s: unknown) => void) | null)?.({
      version: 1,
      ringKey: keyA,
      nextSeq: 1,
      bottles: [],
      chimes: [],
      ops: [],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('1');

    // Trigger gesture to start chimeAudio, then switch rings -> audio immediately silences (gain: 0).
    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const fn of ringHandlers) fn({ spec: specB, spawn: { ts0: 0, s: 0, u: 0, h: 2 } });
    expect(setParamsCalls.some((p) => p.gain === 0)).toBe(true);
  });
});
