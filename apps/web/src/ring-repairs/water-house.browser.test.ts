import {
  absS,
  floorMod,
  fromAbsS,
  type MainToRender,
  type MainToSim,
  type RingFaultId,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi } from '@arcward/ui';
import { describeRingFaults, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { App } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { attachRingRepairs } from './boot.ts';
import type { RingRepairStorage } from './model.ts';
import { WATER_HOUSE_DOOR_OFFSET_S, WATER_HOUSE_REPLAY_PATH } from './water-house.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
});

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function sillWeirSpec(condition: 'failing' | 'pristine' = 'failing'): RingSpec {
  const { spec } = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  );
  return { ...spec, condition };
}

function otherSpec(): RingSpec {
  const { spec } = ringSpecFromName(
    'amber-hollow',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  );
  return { ...spec, condition: 'failing' };
}

function makeHarness(
  initialSpec: RingSpec,
  opts: {
    readonly flags?: readonly string[];
    readonly shared?: boolean;
    readonly ringRealTime?: boolean;
    readonly addressTimeT?: number;
    readonly storage?: RingRepairStorage | null;
  } = {},
) {
  let activeSpec = initialSpec;
  const renderSent: MainToRender[] = [];
  const simSent: MainToSim[] = [];
  const viewListeners = new Set<
    (m: {
      type: 'view';
      pos: RingPos;
      look: [number, number];
      timeS: number;
      previewing?: boolean;
    }) => void
  >();
  const ringListeners = new Set<
    (next: { spec: RingSpec; spawn?: RingPos; timeS?: number }) => void
  >();
  let curPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let curLook: [number, number] = [Math.PI, 0];
  let curTimeS = 0;
  const map = new Map<string, string>();
  const storage: RingRepairStorage | null =
    opts.storage !== undefined
      ? opts.storage
      : {
          getItem: (k) => map.get(k) ?? null,
          setItem: (k, v) => void map.set(k, v),
          removeItem: (k) => void map.delete(k),
        };

  const app = {
    flags: [...(opts.flags ?? ['hero-landmarks', 'ring-repairs'])],
    spec: activeSpec,
    ringRealTime: opts.ringRealTime ?? false,
    address: {
      shared: opts.shared ?? false,
      ...(opts.addressTimeT !== undefined ? { t: opts.addressTimeT } : {}),
    },
    render: { send: (msg: MainToRender) => void renderSent.push(msg) },
    sim: {
      send: (msg: MainToSim) => void simSent.push(msg),
      on: (type: string, cb: (m: unknown) => void) => {
        if (type === 'view') {
          const fn = cb as (m: {
            type: 'view';
            pos: RingPos;
            look: [number, number];
            timeS: number;
            previewing?: boolean;
          }) => void;
          viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        }
        return () => {};
      },
    },
    readLiveView: () => ({ pos: curPos, look: curLook }),
    readCurrentView: () => ({ pos: curPos, look: curLook, timeS: curTimeS }),
    onRingChange: (cb: (next: { spec: RingSpec; spawn?: RingPos; timeS?: number }) => void) => {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
  } as unknown as App;

  return {
    app,
    storage,
    renderSent,
    simSent,
    emitView(
      pos: RingPos,
      timeS: number,
      extra: { look?: [number, number]; previewing?: boolean } = {},
    ) {
      curPos = pos;
      if (extra.look) curLook = extra.look;
      if (!extra.previewing) curTimeS = timeS;
      const msg = {
        type: 'view' as const,
        pos,
        look: curLook,
        timeS,
        ...(extra.previewing !== undefined ? { previewing: extra.previewing } : {}),
      };
      for (const fn of viewListeners) fn(msg);
    },
    switchRing(nextSpec: RingSpec) {
      activeSpec = nextSpec;
      (app as { spec: RingSpec }).spec = nextSpec;
      for (const fn of ringListeners) fn({ spec: nextSpec, timeS: curTimeS });
    },
  };
}

function siteDoorPos(
  spec: RingSpec,
  faultId: RingFaultId,
  extraS = WATER_HOUSE_DOOR_OFFSET_S + 2,
): RingPos {
  const detail = describeRingFaults(ringContext(spec)).find((d) => d.fault.id === faultId);
  if (!detail) throw new Error(`missing fault ${faultId}`);
  const pos = detail.fault.site.pos;
  return fromAbsS(
    floorMod(absS(pos) + extraS, spec.circumferenceM),
    spec.circumferenceM,
    pos.u,
    pos.h,
  );
}

describe('water-house encounter browser integration (#6499)', () => {
  it('mounts zero water-house DOM and zero cues on bare / or flags off or /w/ shared world', () => {
    const spec = sillWeirSpec('failing');
    const audioCues: unknown[] = [];
    const onCue = (ev: Event) => audioCues.push((ev as CustomEvent).detail);
    document.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue);
    cleanups.push(() => document.removeEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue));

    // Flags missing hero-landmarks
    const hNoHero = makeHarness(spec, { flags: ['ring-repairs'] });
    const c1 = attachRingRepairs(hNoHero.app, { storage: hNoHero.storage });
    cleanups.push(() => c1.stop());
    expect(document.querySelector('.aw-water-house')).toBeNull();
    c1.stop();

    // Shared world (/w/ / shared: true)
    const hShared = makeHarness(spec, {
      flags: ['hero-landmarks', 'ring-repairs'],
      shared: true,
    });
    const c2 = attachRingRepairs(hShared.app, { storage: hShared.storage });
    cleanups.push(() => c2.stop());
    expect(document.querySelector('.aw-water-house')).toBeNull();
    expect(hShared.renderSent.some((m) => m.type === 'setWaterHouseSite')).toBe(false);
    expect(audioCues).toHaveLength(0);
    c2.stop();
  });

  it('keeps one prompt and announces changed work conditions within the threshold', () => {
    const spec = sillWeirSpec('failing');
    const h = makeHarness(spec);
    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());
    const door = siteDoorPos(spec, 'ls-8');
    h.emitView(siteDoorPos(spec, 'ls-8', 0), 0);
    const status = document.querySelector('[data-role="wh-status"]');
    expect(status?.textContent).toContain('Step outside');
    h.emitView(door, 1);
    expect.soft(status?.textContent).toContain('Isolate bus');
    expect.soft(document.querySelector('[data-role="site-prompt"]:not([hidden])')).toBeNull();
    h.emitView(door, 2, { previewing: true });
    expect.soft(status?.textContent).toContain('Time preview active');
    h.emitView(door, 3, { previewing: false });
    expect.soft(status?.textContent).toContain('Isolate bus');
    const message = status?.firstChild;
    h.emitView(door, 4);
    expect(status?.firstChild).toBe(message);
    document.querySelector<HTMLButtonElement>('[data-action="wh-scan"]')?.click();
    h.switchRing(otherSpec());
    h.switchRing(spec);
    h.emitView(door, 5);
    expect(document.querySelector('[data-action="wh-scan"]')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  it('supports ridge discovery, doorway threshold distance rejection, leave-early/return, keyboard repair without camera hijack, audio cue once, and revisit state', async () => {
    const spec = sillWeirSpec('failing');
    const ridgePos = siteDoorPos(spec, 'ls-8', 900);
    const wallPos = siteDoorPos(spec, 'ls-8', 0);
    const doorPos = siteDoorPos(spec, 'ls-8');
    const h = makeHarness(spec);

    const soundscapeCues: Array<{ kind?: string; label?: string }> = [];
    const stingCaptions: Array<{ kind?: string; label?: string }> = [];
    const onCue = (ev: Event) => soundscapeCues.push((ev as CustomEvent).detail ?? {});
    const onStingCaption = (ev: Event) => stingCaptions.push((ev as CustomEvent).detail ?? {});
    document.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue);
    document.addEventListener('arcward:audio-sting-caption', onStingCaption);
    cleanups.push(
      () => document.removeEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue),
      () => document.removeEventListener('arcward:audio-sting-caption', onStingCaption),
    );

    const ctrl = attachRingRepairs(h.app, { storage: h.storage });
    cleanups.push(() => ctrl.stop());

    // Approach from ridge (900 m): visible, waypoint action present, work hidden away from threshold.
    h.emitView(ridgePos, 0, { look: [Math.PI, -0.01] });
    const card = document.querySelector<HTMLElement>('.aw-water-house');
    expect(card?.hidden).toBe(false);
    expect(card?.dataset.phase).toBe('distant');

    const scanBtn = card?.querySelector<HTMLButtonElement>('button[data-action="wh-scan"]');
    const wpBtn = card?.querySelector<HTMLButtonElement>('button[data-action="wh-waypoint"]');
    const workBtn = card?.querySelector<HTMLButtonElement>('button[data-action="wh-work"]');
    expect(workBtn?.hidden).toBe(true);
    expect(wpBtn?.hidden).toBe(false);
    if (!scanBtn || !wpBtn || !workBtn) throw new Error('expected water-house controls');

    // Keyboard activation of Scan explains blocked inlet & circuit relation.
    scanBtn.focus();
    await userEvent.keyboard('{Enter}');
    const readout = card?.querySelector<HTMLElement>('[data-role="wh-scan-readout"]');
    expect(readout?.hidden).toBe(false);
    expect(readout?.textContent).toContain('inlet shutter');
    expect(readout?.textContent).toContain('Sky Segment #9 (Solo)');

    // Inside stone walls: repair buttons stay blocked and guide player outside doorway.
    h.emitView(wallPos, 3);
    expect(card?.dataset.phase).toBe('threshold');
    expect(workBtn.hidden).toBe(false);
    expect(workBtn.getAttribute('aria-disabled')).toBe('true');
    expect(workBtn.textContent).toBe('Step outside doorway');
    workBtn.focus();
    await userEvent.keyboard('{Enter}');
    workBtn.click();
    document
      .querySelector<HTMLButtonElement>(
        '.aw-ring-repairs [data-role="site-prompt"] button[data-action="work"]',
      )
      ?.click();
    expect(card?.querySelector('[data-role="wh-status"]')?.textContent).toContain(
      'doorway threshold',
    );
    expect(h.simSent.some((m) => m.type === 'repairArtificialSegment')).toBe(false);

    // Move to doorway threshold (inside siteRadiusM, outside stone walls).
    h.emitView(doorPos, 5);
    expect(card?.dataset.phase).toBe('threshold');
    expect(workBtn.hidden).toBe(false);
    expect(workBtn.getAttribute('aria-disabled')).toBe('false');

    // Step 1 via pointer click, then leave early -> paused-away preserves step 1.
    await userEvent.click(workBtn);
    h.emitView(ridgePos, 25);
    expect(card?.dataset.phase).toBe('paused-away');
    expect(card?.textContent).toContain('1/4 steps saved');

    // Return to doorway threshold; preview clock blocks work!
    h.emitView(doorPos, 45, { previewing: true });
    expect(workBtn.getAttribute('aria-disabled')).toBe('true');
    expect(workBtn.textContent).toBe('Exit preview to repair');
    workBtn.click();
    expect(h.simSent.some((m) => m.type === 'repairArtificialSegment')).toBe(false);

    // Exit preview clock and finish all remaining steps cleanly with keyboard Enter!
    h.emitView(doorPos, 45, { previewing: false });
    workBtn.focus();
    let t = 65;
    for (let i = 0; i < 6 && !workBtn.hidden; i++) {
      await userEvent.keyboard('{Enter}');
      t += 20;
      h.emitView(doorPos, t, { previewing: false });
    }

    // Completed: NO automatic followPath camera hijack, Look at arch optional, replay link visible, audio cue emitted ONCE!
    expect(card?.dataset.phase).toBe('repaired');
    expect(card?.querySelector('[data-role="wh-status"]')?.textContent).toContain(
      'Water House restored',
    );
    expect(document.querySelector('[data-role="completion-banner"]:not([hidden])')).toBeNull();
    expect(h.simSent.filter((m) => m.type === 'followPath')).toHaveLength(0);
    expect(stingCaptions).toHaveLength(1);
    expect(stingCaptions[0]?.kind).toBe('discovery');
    expect(soundscapeCues).toHaveLength(1);
    expect(soundscapeCues[0]?.kind).toBe('sting-discovery');

    const lookArchBtn = card?.querySelector<HTMLButtonElement>(
      'button[data-action="wh-look-arch"]',
    );
    const replayLink = card?.querySelector<HTMLAnchorElement>('a[data-action="wh-replay"]');
    expect(lookArchBtn?.hidden).toBe(false);
    expect(replayLink?.hidden).toBe(false);
    expect(replayLink?.getAttribute('href')).toBe(WATER_HOUSE_REPLAY_PATH);

    // Optional Look at arch triggers followPath only when clicked.
    if (!lookArchBtn) throw new Error('expected look arch button');
    await userEvent.click(lookArchBtn);
    expect(h.simSent.filter((m) => m.type === 'followPath')).toHaveLength(1);

    // Duplicate views never emit another audio cue; moving away & back marks revisiting/running state.
    h.emitView(ridgePos, t + 5);
    h.emitView(doorPos, t + 10);
    expect(card?.dataset.phase).toBe('revisiting');
    expect(card?.textContent).toContain('Running');
    expect(stingCaptions).toHaveLength(1);
    expect(soundscapeCues).toHaveLength(1);

    // Clean View hides panel cleanly.
    document.documentElement.classList.add('aw-clean');
    expect(card && getComputedStyle(card).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');

    // Reloading preserves completion without re-firing audio cue.
    ctrl.stop();
    const hReload = makeHarness(spec, { storage: h.storage });
    const cReload = attachRingRepairs(hReload.app, { storage: hReload.storage });
    cleanups.push(() => cReload.stop());
    hReload.emitView(ridgePos, 0);
    expect(document.querySelector<HTMLElement>('.aw-water-house')?.dataset.phase).toBe(
      'revisiting',
    );
    expect(stingCaptions).toHaveLength(1);
    expect(soundscapeCues).toHaveLength(1);

    // Switching ring removes water-house card cleanly.
    hReload.switchRing(otherSpec());
    expect(document.querySelector('.aw-water-house')).toBeNull();
  });

  it('clears first-visit privacy and HUD at 768x432 and 390x844 with denied storage', async () => {
    await page.viewport(768, 432);

    const spec = sillWeirSpec('failing');
    const host = document.createElement('div');
    document.body.append(host);
    cleanups.push(() => host.remove());

    const freshMap = new Map<string, string>();
    const panels = discoverPanels().filter((p) =>
      ['telemetry-notice', 'time', 'mode', 'compass'].includes(p.id),
    );
    const ui = mountUi(
      host,
      {
        presets: [],
        dev: false,
        telemetry: true,
        gpc: false,
        storage: {
          getItem: (k) => freshMap.get(k) ?? null,
          setItem: (k, v) => void freshMap.set(k, v),
        },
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
          address: {
            ring: spec.name,
            sector: 'fon-bol',
            x: 21.855,
            y: -29.768,
            t: 0.35,
            look: [180, -0.6],
            overrides: {},
            flags: ['hero-landmarks', 'ring-repairs'],
          },
          dayFraction: 0.35,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      { panels },
    );
    cleanups.push(() => ui.destroy());
    ui.flush();

    const denyingStorage: RingRepairStorage = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('storage blocked');
      },
      removeItem: () => {
        throw new Error('storage blocked');
      },
    };
    const h = makeHarness(spec, { storage: denyingStorage });
    const ctrl = attachRingRepairs(h.app, { storage: denyingStorage });
    cleanups.push(() => ctrl.stop());

    h.emitView(siteDoorPos(spec, 'ls-8'), 0);
    const bottomLeft = host.querySelector<HTMLElement>('.aw-area.aw-bottom-left');
    const topLeft = host.querySelector<HTMLElement>('.aw-area.aw-top-left');
    const wh = document.querySelector<HTMLElement>('.aw-water-house');
    const privacy = host.querySelector<HTMLElement>('[data-panel="telemetry-notice"]');
    const privacyCard = privacy?.querySelector<HTMLElement>('.aw-privacy-card');
    const timePanel = host.querySelector<HTMLElement>('[data-panel="time"]');
    expect(wh?.parentElement).toBe(bottomLeft);
    expect(privacyCard?.hidden).toBe(false);
    expect(wh && privacy && topLeft && timePanel).toBeTruthy();
    if (!wh || !privacy || !topLeft || !timePanel) return;

    const whRect = wh.getBoundingClientRect();
    const privRect = privacy.getBoundingClientRect();
    const tlRect = topLeft.getBoundingClientRect();
    const timeRect = timePanel.getBoundingClientRect();
    expect(rectsOverlap(whRect, privRect)).toBe(false);
    expect(rectsOverlap(whRect, tlRect)).toBe(false);
    expect(rectsOverlap(whRect, timeRect)).toBe(false);
    expect(whRect.left).toBeGreaterThanOrEqual(0);
    expect(whRect.right).toBeLessThanOrEqual(768);
    expect(whRect.bottom).toBeLessThanOrEqual(432);

    // The HUD styles inline buttons. Verify actual layout, not only the hidden property.
    const visibleActions = () =>
      Array.from(wh.querySelectorAll<HTMLElement>('[data-action]'))
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => el.dataset.action);
    expect(visibleActions()).toEqual(['wh-scan', 'wh-work']);
    const actionEls = Array.from(
      wh.querySelectorAll<HTMLElement>('button:not([hidden]), a:not([hidden])'),
    );
    expect(actionEls.length).toBeGreaterThan(0);
    for (const el of actionEls) {
      expect(el.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }

    await page.viewport(390, 844);
    // Stand in for the rest of the arrival HUD (roughly 458px total top rail, #6781).
    const arrival = document.createElement('div');
    arrival.style.minHeight = `${458 - topLeft.getBoundingClientRect().height}px`;
    topLeft.append(arrival);
    // Leave space below the encounter for Time and the route caption.
    const caption = document.createElement('div');
    caption.style.minHeight = '60px';
    bottomLeft?.append(caption);
    const card = wh.getBoundingClientRect();
    expect(card.top).toBeGreaterThanOrEqual(0);
    expect(card.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(privacy.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(card.top).toBeGreaterThanOrEqual(privacy.getBoundingClientRect().bottom);
    expect(privacy.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      topLeft.getBoundingClientRect().bottom,
    );
    const grid = wh.closest('.aw-ui');
    expect(grid?.scrollHeight).toBe(grid?.clientHeight);
    expect(grid?.clientHeight).toBe(window.innerHeight);
    for (const el of actionEls) {
      const rect = el.getBoundingClientRect();
      expect(rect.top).toBeGreaterThanOrEqual(card.top);
      expect(rect.bottom).toBeLessThanOrEqual(card.bottom);
    }

    const work = wh.querySelector<HTMLButtonElement>('[data-action="wh-work"]');
    for (let step = 1; step <= 4; step++) {
      work?.click();
      h.emitView(siteDoorPos(spec, 'ls-8'), step * 20);
    }
    expect(visibleActions()).toEqual(['wh-scan', 'wh-look-arch', 'wh-replay']);
  });
});
