// Step 1 Browser E2E test for Wave 50 `web-survival-start` (#5967, Design 75):
// Start a survival save -> verify entry points (new-ring menu & settings, never first screen) ->
// Check yourself & 3 hints & survey danger & stop-at-camp -> make camp -> die & blackout ->
// wake at camp (never in-place) -> verify compass & map dropped-pack marker -> fetch pack ->
// verify shared-world `/w/` per-player switch taking effect at next camp.
import { type emptyViewState, type RingPos, TILE_BASE_M, type WorldAddress } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { INVENTORY_ACTION_EVENT } from '@arcward/sim';
import { discoverPanels, mountUi } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachSurvivalBridge } from './boot.ts';
import { buildSurvivalScopeKey, loadSurvivalSave } from './save-store.ts';
import { SURVIVAL_PREFS_KEY, SURVIVAL_SAVE_PREFIX } from './types.ts';

function makeUiApi(
  spec: ReturnType<typeof ringSpecFromName>['spec'],
  address: WorldAddress,
  getPos: () => RingPos,
) {
  return {
    presets: [{ id: 'small', name: 'Small' }],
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
      const p = getPos();
      out.ts0 = p.ts0;
      out.s = p.s;
      out.u = p.u;
      out.h = p.h;
      out.yaw = 0;
      out.pitch = 0;
      out.fovRad = 1.1;
      return true;
    },
  };
}

describe('web-survival-start Chromium E2E (#5967)', () => {
  const cleanups: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    while (roots.length > 0) roots.pop()?.remove();
    for (const key of Object.keys(window.localStorage)) {
      if (
        key.startsWith(SURVIVAL_SAVE_PREFIX) ||
        key === SURVIVAL_PREFS_KEY ||
        key.startsWith('test-explore')
      ) {
        window.localStorage.removeItem(key);
      }
    }
  });

  it('starts a survival save, makes camp, dies, wakes at camp, marks compass & map, and fetches the pack', async () => {
    const { spec } = ringSpecFromName('verdant-halo', { ringClass: 'small' });
    const key = ringKey(spec);

    // Pre-existing Explore progress key must remain untouched throughout survival play.
    window.localStorage.setItem('test-explore-atlas', '{"sectors":4}');
    cleanups.push(() => window.localStorage.removeItem('test-explore-atlas'));

    // Find both a daylight and night longitude at t = 0 so stop-at-camp dawn prompt triggers.
    const light = createLightSample();
    let dayS = 0;
    let nightS = 0;
    for (let i = 0; i < 64; i++) {
      const candS = (spec.circumferenceM * i) / 64;
      lightAtInto(spec, candS, 0, 0, light);
      if (dayS === 0 && light.sunVisible > 0.7) dayS = candS;
      if (nightS === 0 && light.sunVisible < 0.05) nightS = candS;
    }

    let pos: RingPos = {
      ts0: Math.floor(dayS / TILE_BASE_M),
      s: dayS % TILE_BASE_M,
      u: 0,
      h: 15,
    };
    let timeS = 0;
    const look: [number, number] = [0, 0];

    const sentSimMsgs: Array<Record<string, unknown>> = [];
    const simListeners = new Map<string, Set<(m: unknown) => void>>();

    const address: WorldAddress = {
      ring: spec.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['survival'],
    };

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    // Mount real @arcward/ui panels + a minimal SVG minimap host to verify all DOM integrations.
    const panelIds = new Set([
      'compass',
      'ring-picker',
      'survey-readout',
      'options',
      'survival',
      'inventory',
    ]);
    const panels = discoverPanels().filter((p) => panelIds.has(p.id));
    const ui = mountUi(
      root,
      makeUiApi(spec, address, () => pos),
      { panels },
    );
    cleanups.push(() => ui.destroy());

    const minimapHost = document.createElement('div');
    minimapHost.setAttribute('data-panel', 'ring-minimap');
    const minimapSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    minimapSvg.setAttribute('class', 'aw-rm-svg');
    minimapSvg.setAttribute('viewBox', '0 0 160 160');
    minimapHost.append(minimapSvg);
    document.body.append(minimapHost);
    cleanups.push(() => minimapHost.remove());

    const renderPortMsgs: Array<Record<string, unknown>> = [];
    const renderChannel = new MessageChannel();
    renderChannel.port2.addEventListener('message', (ev) => {
      renderPortMsgs.push(ev.data as Record<string, unknown>);
    });
    renderChannel.port2.start();
    cleanups.push(() => {
      renderChannel.port1.close();
      renderChannel.port2.close();
    });

    const app = {
      spec,
      address,
      flags: ['survival'],
      readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [...look] as const }),
      readCurrentView: () => ({
        pos: { ...pos },
        look: [...look] as const,
        timeS,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
      sim: {
        send(msg: Record<string, unknown>) {
          sentSimMsgs.push(msg);
          if (msg.type === 'teleport' && msg.pos && typeof msg.pos === 'object') {
            pos = { ...(msg.pos as RingPos) };
          }
        },
        on(type: string, fn: (m: unknown) => void) {
          let set = simListeners.get(type);
          if (!set) {
            set = new Set();
            simListeners.set(type, set);
          }
          set.add(fn);
          return () => set?.delete(fn);
        },
      },
    } as unknown as App;

    const ctrl = attachSurvivalBridge(app, {
      intervalMs: 0,
      audio: null,
      renderPort: renderChannel.port1,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
      pathname: `/r/${spec.name}`,
      playerId: 'local-player',
    });
    cleanups.push(() => ctrl.stop());

    // 1. Entry points: never blocks first screen; offered in ring-picker (New world) and Settings.
    expect(document.querySelector('[data-survival-first-screen]')).toBeNull();
    const ringPickerBody = root.querySelector('[data-panel="ring-picker"] .aw-body');
    expect(ringPickerBody?.querySelector('[data-survival-new-ring]')).not.toBeNull();

    // Open Settings options dialog and confirm Survival settings controls appear inside it.
    root.querySelector<HTMLButtonElement>('[data-panel="options"] button')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-survival-settings="true"]')).not.toBeNull();
    });

    // Separate survival save created; Explore key remains intact.
    const saved = loadSurvivalSave(
      buildSurvivalScopeKey(key, `/r/${spec.name}`, 'local-player'),
      window.localStorage,
    );
    expect(saved).not.toBeNull();
    expect(saved?.activeMode).toBe('survival');
    expect(window.localStorage.getItem('test-explore-atlas')).toBe('{"sectors":4}');

    // Quiet cues default: permanent meters card starts hidden until Check yourself / Always meters is on.
    const survHost = root.querySelector<HTMLElement>('[data-panel="survival"]');
    const checkCard = survHost?.querySelector<HTMLElement>('.aw-survival-check-card');
    expect(checkCard?.hidden).toBe(true);

    // First one-time hint visible and dismissible.
    const hintEl = document.querySelector<HTMLElement>('[data-survival-hint]');
    expect(hintEl?.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>('[data-survival-hint-dismiss]')?.click();

    // Survey message shows sector danger rating inside [data-panel="survey-readout"].
    ui.update({
      survey: {
        kind: 'ground',
        sector: 'basne-gen',
        material: 1,
        distanceM: 120,
      },
    });
    for (const fn of simListeners.get('survey') ?? []) {
      fn({
        v: 1,
        type: 'survey',
        kind: 'ground',
        sector: 'basne-gen',
        material: 1,
        distanceM: 120,
      });
    }
    await vi.waitFor(() => {
      const dangerCell = root.querySelector(
        '[data-panel="survey-readout"] [data-survival-survey-danger]',
      );
      expect(dangerCell?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    });

    // 2. Move into night longitude, open Check yourself, verify Stop-at-camp suggestion with dawn ETA,
    // gather/craft/make Camp #1.
    pos = {
      ts0: Math.floor(nightS / TILE_BASE_M),
      s: nightS % TILE_BASE_M,
      u: 25,
      h: 12,
    };
    const nightSnap = ctrl.sampleNow();
    expect(nightSnap.view.stopSuggestion.isNight).toBe(true);
    expect(nightSnap.view.stopSuggestion.message).toContain('dawn');

    ctrl.openCheckYourself(true);
    const checkDialog = document.querySelector<HTMLDialogElement>(
      'dialog[data-survival-check-dialog="true"]',
    );
    expect(checkDialog?.open).toBe(true);

    // Gather materials, craft fire-kit + lean-to, forage an item, and make Camp #1.
    for (let i = 0; i < 24; i++) ctrl.gatherMaterial();
    ctrl.forageNearest();
    document.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'fire-kit' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'lean-to' } }),
    );

    const campRes = ctrl.makeCampHere('Ridge Camp');
    expect(campRes.ok).toBe(true);
    const campPos = { ...pos };
    expect(ctrl.getSnapshot().view.camps).toHaveLength(1);
    expect(ctrl.getSnapshot().view.ladder.step).toBeGreaterThanOrEqual(2);

    // 3. Walk far away into thin cold air so vitals & health drop to blackout with items in pack.
    const fallPos: RingPos = {
      ts0: campPos.ts0 + 180,
      s: 40,
      u: 240,
      h: 12_000,
    };
    pos = { ...fallPos };
    ctrl.gatherMaterial();
    for (let i = 0; i < 60 && !ctrl.getSnapshot().survival.needsRespawn; i++) {
      timeS += 120;
      ctrl.sampleNow();
    }
    const deadSnap = ctrl.getSnapshot();
    expect(deadSnap.survival.needsRespawn).toBe(true);
    expect(deadSnap.view.droppedPackMarker).not.toBeNull();

    // Dropped pack marker appears on BOTH compass AND map.
    await vi.waitFor(() => {
      expect(document.querySelector('[data-survival-pack-compass="true"]')).not.toBeNull();
      expect(minimapSvg.querySelector('[data-survival-pack-map="true"]')).not.toBeNull();
    });

    // Screen cues render port received non-zero cues.
    await vi.waitFor(() => {
      expect(renderPortMsgs.some((m) => m.type === 'setCues')).toBe(true);
    });

    // 4. Wake from blackout -> MUST teleport back to Camp #1 at exact eye height (never in-place or +2*EYE_HEIGHT_M!).
    const respawnBtn = survHost?.querySelector<HTMLButtonElement>('button[data-action="respawn"]');
    expect(respawnBtn).not.toBeNull();
    respawnBtn?.click();

    const wokeSnap = ctrl.getSnapshot();
    expect(wokeSnap.survival.needsRespawn).toBe(false);
    expect(wokeSnap.survival.health).toBeGreaterThan(50);
    expect(sentSimMsgs.some((m) => m.type === 'teleport')).toBe(true);
    // Player is back near campPos with exact eye height restored (not double EYE_HEIGHT_M).
    expect(Math.abs(pos.ts0 - campPos.ts0)).toBeLessThan(5);
    expect(pos.h).toBeCloseTo(campPos.h, 2);
    expect(wokeSnap.view.droppedPackMarker).not.toBeNull();

    // Out-of-range Pick up pack button stays disabled while far from pack (#6086).
    ctrl.openCheckYourself(true);
    const fetchPackBtn = document.querySelector<HTMLButtonElement>(
      'button[data-survival-act="fetch-pack"]',
    );
    expect(fetchPackBtn?.hidden).toBe(false);
    expect(fetchPackBtn?.disabled).toBe(true);

    // Responsive 390x844 mobile & coarse pointer CSS shipped cleanly (#6085).
    const checkCss = document.getElementById('aw-survival-check-style')?.textContent ?? '';
    const overlayCss = document.getElementById('aw-survival-overlays-style')?.textContent ?? '';
    expect(checkCss).toContain('@media (pointer: coarse)');
    expect(checkCss).toContain('min-height: 44px');
    expect(overlayCss).toContain('@media (pointer: coarse)');
    expect(overlayCss).toContain('min-height: 44px');
    expect(overlayCss).toContain('@media (max-width: 760px)');

    // 5. Walk back to fallPos and fetch the dropped pack -> marker clears.
    pos = { ...fallPos };
    const afterFetchSnap = ctrl.sampleNow();
    expect(afterFetchSnap.view.droppedPackMarker).toBeNull();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-survival-pack-compass="true"]')).toBeNull();
      expect(minimapSvg.querySelector('[data-survival-pack-map="true"]')).toBeNull();
    });

    ctrl.stop();
    expect(document.querySelector('dialog[data-survival-check-dialog="true"]')).toBeNull();
  });

  it('queues shared-world /w/ mode switch per player until the next camp', () => {
    const { spec } = ringSpecFromName('amber-arc', { ringClass: 'small' });
    let pos: RingPos = { ts0: 2, s: 10, u: 0, h: 12 };
    const app = {
      spec,
      address: {
        ring: spec.name,
        shared: true,
        overrides: {},
        flags: ['survival'],
      },
      flags: ['survival'],
      readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ...pos },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachSurvivalBridge(app, {
      intervalMs: 0,
      audio: null,
      pathname: `/w/${spec.name}`,
      playerId: 'explorer-a',
      mountFieldHud: false,
    });
    cleanups.push(() => ctrl.stop());

    expect(ctrl.getSnapshot().view.sharedSwitch).toEqual({
      isSharedWorld: true,
      activeMode: 'survival',
      pendingMode: null,
    });

    // Move away from arrival point before requesting mode switch -> queued until next camp.
    pos = { ts0: 40, s: 10, u: 120, h: 12 };
    ctrl.sampleNow();
    const req = ctrl.requestModeSwitch('explore');
    expect(req.ok).toBe(true);
    expect(req.message).toMatch(/next camp/i);
    expect(ctrl.getSnapshot().view.sharedSwitch).toEqual({
      isSharedWorld: true,
      activeMode: 'survival',
      pendingMode: 'explore',
    });

    // Gather & craft camp supplies, then make camp -> applies queued per-player mode switch.
    for (let i = 0; i < 24; i++) ctrl.gatherMaterial();
    document.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'fire-kit' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'lean-to' } }),
    );
    const campRes = ctrl.makeCampHere('Shared Camp');
    expect(campRes.ok).toBe(true);
    expect(ctrl.getSnapshot().view.sharedSwitch).toEqual({
      isSharedWorld: true,
      activeMode: 'explore',
      pendingMode: null,
    });
    expect(ctrl.getSnapshot().view.active).toBe(false);
  });
});
