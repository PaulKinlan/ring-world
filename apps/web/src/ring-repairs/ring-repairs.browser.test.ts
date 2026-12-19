// Step 1 real-DOM browser tests for `?flags=ring-repairs` (`web-ring-repairs`, #4938):
// 1. A pristine ring shows NO Faults page in the Atlas and NO standalone Faults panel.
// 2. A faulted ring mounts the "Faults" page inside `.aw-p-atlas .aw-atlas-sheet` (and a fallback
//    drawer when no Atlas panel is mounted), shows waypoint buttons, site work prompts on arrival,
//    emits `setArtificialRepairs` + `repairArtificialSegment` + `followPath` camera nudge toward
//    the overhead arch upon completion, and tears down cleanly on Clean View & `stop()`.
import type { Condition, MainToRender, MainToSim, RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  getWorldGenerator,
  registerWorldGenerator,
  ringContext,
  ringFaults,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachRingRepairs, RING_REPAIRS_STYLE_ID } from './boot.ts';
import type { RingRepairStorage } from './model.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(RING_REPAIRS_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.body.innerHTML = '';
});

function memoryStorage(): RingRepairStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeSpec(
  condition: Condition,
  lightKind: 'artificial' | 'squares' = 'artificial',
): RingSpec {
  const presetKey = lightKind === 'squares' ? 'great' : 'small';
  const base = ringSpecFromName('amber-hollow', { ...presets[presetKey], light: lightKind }).spec;
  return { ...base, condition };
}

function buildFakeAtlasDom(doc: Document): HTMLElement {
  const panel = doc.createElement('div');
  panel.className = 'aw-panel aw-p-atlas';
  panel.dataset.panel = 'atlas';
  const sheet = doc.createElement('div');
  sheet.className = 'aw-atlas-sheet';
  const empty = doc.createElement('p');
  empty.className = 'aw-atlas-empty';
  empty.textContent = 'No discoveries recorded on this ring yet.';
  sheet.append(empty);
  panel.append(sheet);
  doc.body.append(panel);
  return sheet;
}

function harness(initialSpec: RingSpec, flags: string[] = [], shared = false) {
  const masks = new Set<(m: unknown) => void>();
  const simSent: MainToSim[] = [];
  const renderSent: MainToRender[] = [];
  const viewListeners = new Set<
    (m: { pos: RingPos; timeS: number; mode: 'walk' | 'fly' }) => void
  >();
  const ringListeners = new Set<(u: { spec: RingSpec; timeS: number }) => void>();
  const storage = memoryStorage();
  const state: { spec: RingSpec; pos: RingPos; look: [number, number]; timeS: number } = {
    spec: initialSpec,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    look: [0, 0],
    timeS: 0,
  };

  const app = {
    flags,
    address: { shared },
    get spec() {
      return state.spec;
    },
    sim: {
      send: (msg: MainToSim) => void simSent.push(msg),
      on: (type: string, fn: (m: unknown) => void) => {
        if (type === 'artificialRepairs') {
          masks.add(fn);
          return () => masks.delete(fn);
        }
        if (type === 'view') {
          const cb = fn as (m: { pos: RingPos; timeS: number; mode: 'walk' | 'fly' }) => void;
          viewListeners.add(cb);
          return () => viewListeners.delete(cb);
        }
        return () => {};
      },
    },
    render: {
      send: (msg: MainToRender) => void renderSent.push(msg),
    },
    readLiveView: () => ({ tick: 1, pos: state.pos, look: state.look }),
    readCurrentView: () => ({
      pos: state.pos,
      look: state.look,
      timeS: state.timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (u: { spec: RingSpec; timeS: number }) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;

  const emitView = (pos: RingPos, timeS: number) => {
    state.pos = pos;
    state.timeS = timeS;
    for (const cb of viewListeners) cb({ pos, timeS, mode: 'walk' });
  };

  const switchRing = (next: RingSpec, pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 }) => {
    state.spec = next;
    state.pos = pos;
    for (const cb of ringListeners) cb({ spec: next, timeS: state.timeS });
  };

  const simulateMask = (repairedMask: number) => {
    for (const fn of masks) fn({ repairedMask });
  };
  return { app, state, simSent, renderSent, storage, emitView, switchRing, simulateMask };
}

it('waits for selected terrain before binding repairs and ignores superseded loads', async () => {
  const generator = 'oneill-habitat-v1';
  const previous = getWorldGenerator(generator);
  unregisterWorldGenerator(generator);
  const spec = {
    ...ringSpecFromName('island-repair', cylinderPresets.islandThree).spec,
    condition: 'failing' as const,
  };
  const h = harness(spec);
  const surveyed: RingSpec[] = [];
  const ctrl = attachRingRepairs(h.app, {
    storage: h.storage,
    contextFor(ring) {
      surveyed.push(ring);
      return ringContext(ring);
    },
  });
  try {
    expect(surveyed).toEqual([]);
    const next = { ...spec };
    h.switchRing(next);
    await ensureGeneratorForSpec(spec);
    await Promise.resolve();
    expect(surveyed).toHaveLength(1);
    expect(surveyed[0]).toBe(next);
  } finally {
    ctrl.stop();
    unregisterWorldGenerator(generator);
    if (previous.id === generator) registerWorldGenerator(previous);
  }
});

describe('solo water-house producer (#6583)', () => {
  const spec = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  ).spec;
  const flags = ['ring-repairs', 'hero-landmarks'];

  it('publishes one saved transition, ignores simulated lighting, and restores once per visit', () => {
    const h = harness(spec, flags);
    const updates = () => h.renderSent.filter((m) => m.type === 'setWaterHouseSite');
    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());
    const target = ringFaults(ringContext(spec)).find((f) => f.id === 'ls-8');
    if (!target) throw new Error('missing #6497 primary');
    const pos = target.site.pos;
    expect(updates()).toEqual([
      {
        v: 1,
        type: 'setWaterHouseSite',
        ringKey: '1-dev:d1257431e23b586d:31e89f3b6ec5d7af',
        site: { faultId: target.id, pos, completed: false },
      },
    ]);
    const doorPos = { ...pos, s: pos.s + 5 };
    h.simulateMask(1 << 8);
    h.emitView(doorPos, 0);
    expect(h.renderSent.at(-1)).toMatchObject({
      type: 'setArtificialRepairs',
      repairedMask: 1 << 8,
    });
    expect(updates()).toHaveLength(1);
    for (let step = 1; step <= 120 && updates().length === 1; step++) {
      document
        .querySelector<HTMLButtonElement>('.aw-water-house button[data-action="wh-work"]')
        ?.click();
      h.emitView(doorPos, step * 20);
    }
    h.simulateMask(0);
    expect(updates().map((m) => m.site?.completed)).toEqual([false, true]);
    h.switchRing(makeSpec('failing'));
    expect(updates().at(-1)?.site).toBeNull();
    h.switchRing(spec);
    expect(updates().map((m) => m.site?.completed)).toEqual([false, true, undefined, true]);
    ctrl.stop();
    h.renderSent.length = 0;
    const reload = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => reload.stop());
    expect(updates().map((m) => m.site?.completed)).toEqual([true]);
    h.switchRing(ringSpecFromName('sill-weir', { ringClass: 'small' }, { terrainVersion: 2 }).spec);
    expect(updates().at(-1)).toMatchObject({
      ringKey: '1-dev:d1257431e23b586d:4905dbdbb0bf4874',
      site: { completed: false },
    });
  });

  it('does not activate in shared worlds, on another ring, or with the flag off', () => {
    for (const h of [
      harness(spec, flags, true),
      harness(makeSpec('failing'), flags),
      harness(spec, ['ring-repairs']),
      harness(spec, ['hero-landmarks']),
    ]) {
      const ctrl = attachRingRepairs(h.app, { storage: h.storage });
      h.simulateMask(1 << 8);
      ctrl.stop();
      expect(h.renderSent.some((m) => m.type === 'setWaterHouseSite')).toBe(false);
    }
  });
});

describe('web-ring-repairs UI & Atlas integration (#4938)', () => {
  it('pristine ring shows no Faults page in the Atlas and no standalone Faults panel', () => {
    const sheet = buildFakeAtlasDom(document);
    const h = harness(makeSpec('pristine'));
    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());

    expect(sheet.querySelector('[data-ring-repairs-faults]')).toBeNull();
    expect(sheet.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('.aw-ring-repairs')).toBeNull();
    expect(sheet.querySelector<HTMLElement>('.aw-atlas-empty')?.hidden).toBe(false);
  });

  it('mounts the Faults page in Atlas on faulted rings, removes it cleanly when switching to a pristine ring', () => {
    const sheet = buildFakeAtlasDom(document);
    const faulted = makeSpec('failing');
    const faults = ringFaults(ringContext(faulted));
    const h = harness(faulted);
    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());

    const faultsTab = sheet.querySelector<HTMLButtonElement>('button[data-atlas-tab="faults"]');
    const faultsPage = sheet.querySelector<HTMLElement>('[data-ring-repairs-faults]');
    expect(faultsTab).not.toBeNull();
    expect(faultsPage).not.toBeNull();
    expect(faultsPage?.querySelectorAll('li').length).toBe(faults.length);

    // Switching to the Faults tab shows Faults and hides Discoveries; Waypoint retains focus across ticks.
    faultsTab?.click();
    expect(faultsPage?.hidden).toBe(false);
    expect(sheet.querySelector<HTMLElement>('.aw-atlas-empty')?.hidden).toBe(true);
    const wpBtn = faultsPage?.querySelector<HTMLButtonElement>('button[data-action="waypoint"]');
    wpBtn?.focus();
    h.emitView({ ts0: 1, s: 12, u: 0, h: 0 }, 5);
    expect(document.activeElement).toBe(wpBtn);
    wpBtn?.click();
    expect(h.simSent.some((m) => m.type === 'setWaypoint')).toBe(true);

    // Switching back to Discoveries restores Discoveries cleanly.
    const discTab = sheet.querySelector<HTMLButtonElement>('button[data-atlas-tab="discoveries"]');
    discTab?.click();
    expect(faultsPage?.hidden).toBe(true);
    expect(sheet.querySelector<HTMLElement>('.aw-atlas-empty')?.hidden).toBe(false);

    // Traveling to a pristine ring removes the Faults tab and Faults page from the Atlas entirely.
    h.switchRing(makeSpec('pristine'));
    expect(sheet.querySelector('[data-ring-repairs-faults]')).toBeNull();
    expect(sheet.querySelector('button[data-atlas-tab="faults"]')).toBeNull();
    expect(sheet.querySelector<HTMLElement>('.aw-atlas-empty')?.hidden).toBe(false);
  });

  it('shows site work prompt on arrival, updates sky lighting, and nudges camera to overhead arch on completion', () => {
    const faulted = makeSpec('failing', 'artificial');
    const faults = ringFaults(ringContext(faulted));
    const target = faults.find((f) => f.kind === 'light-segment') ?? faults[0];
    expect(target).toBeDefined();
    if (!target) return;

    const h = harness(faulted);
    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());

    // Standalone fallback drawer exists when .aw-p-atlas is absent; prompt hidden away from site.
    const promptSection = () =>
      document.querySelector<HTMLElement>('.aw-ring-repairs [data-role="site-prompt"]');
    expect(promptSection()?.hidden).toBe(true);

    // Move inside site radius -> work prompt becomes visible.
    h.emitView(target.site.pos, 0);
    expect(promptSection()?.hidden).toBe(false);

    // Complete all work steps by advancing ring time between steps.
    let nowS = 0;
    let guard = 0;
    while (guard < 120) {
      const workBtn = promptSection()?.querySelector<HTMLButtonElement>(
        'button[data-action="work"]',
      );
      if (!workBtn || workBtn.hidden) break;
      workBtn.click();
      nowS += 20;
      h.emitView(target.site.pos, nowS);
      guard++;
    }

    // Completed -> artificial sky mask sent to render + sim, and followPath camera nudge sent skyward.
    const renderRepairs = h.renderSent.filter((m) => m.type === 'setArtificialRepairs');
    expect(renderRepairs.length).toBeGreaterThan(0);
    const simRepairs = h.simSent.filter((m) => m.type === 'repairArtificialSegment');
    expect(simRepairs.length).toBeGreaterThan(0);

    const pathMsgs = h.simSent.filter((m) => m.type === 'followPath');
    expect(pathMsgs.length).toBe(1);
    const lastKf = pathMsgs[0]?.type === 'followPath' ? pathMsgs[0].keyframes.at(-1) : undefined;
    expect(lastKf?.look[1]).toBeGreaterThan(0.55);

    // Clean View hides UI and stop() removes all DOM cleanly.
    document.documentElement.classList.add('aw-clean');
    const host = document.querySelector<HTMLElement>('.aw-ring-repairs');
    expect(host && getComputedStyle(host).display).toBe('none');
    ctrl.stop();
    expect(document.querySelector('.aw-ring-repairs')).toBeNull();
  });
});
