import type { emptyViewState, MainToSim, RingPos, SurveyResult, WorldAddress } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, FIELD_JOURNAL_ACTION_EVENT, mountUi } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachFieldJournal } from '../journal/boot.ts';
import { createFieldJournalStore } from '../journal/store.ts';
import fieldJournalFlag from './field-journal.ts';

function makeFakeUiApi(
  spec: ReturnType<typeof ringSpecFromName>['spec'],
  address: WorldAddress,
  viewPos: RingPos,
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
      out.yaw = 0;
      out.pitch = 0;
      out.fovRad = 1.1;
      return true;
    },
  };
}

describe('field-journal Chromium integration (#1109)', () => {
  const cleanups: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    while (roots.length > 0) roots.pop()?.remove();
  });

  it('stays dormant when off, activates on flag, enforces KeyJ guards, captures provinces/surveys/logs, jumps, copies links, and isolates rings across reload', async () => {
    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cedar-halo', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const idbName = `arcward-journal-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const addressA: WorldAddress = {
      ring: specA.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['field-journal'],
    };

    const viewPos: RingPos = { ts0: 2, s: 10, u: 0, h: 14 };
    const sent: MainToSim[] = [];
    const copied: string[] = [];
    const viewHandlers = new Set<
      (m: { pos: RingPos; look: [number, number]; timeS: number; mode: 'walk' | 'fly' }) => void
    >();
    const surveyHandlers = new Set<(m: SurveyResult) => void>();
    const ringChangeHandlers = new Set<(next: AppRingUpdate) => void>();

    const fakeApp = {
      spec: specA,
      address: addressA,
      readLiveView: () => ({
        tick: 1,
        pos: { ...viewPos },
        look: [0.25, -0.05] as [number, number],
      }),
      sim: {
        on(type: string, fn: (m: never) => void) {
          if (type === 'view') {
            viewHandlers.add(fn as never);
            return () => viewHandlers.delete(fn as never);
          }
          if (type === 'survey') {
            surveyHandlers.add(fn as never);
            return () => surveyHandlers.delete(fn as never);
          }
          return () => {};
        },
        send(msg: MainToSim) {
          sent.push(msg);
        },
      },
      onRingChange(fn: (next: AppRingUpdate) => void) {
        ringChangeHandlers.add(fn);
        return () => ringChangeHandlers.delete(fn);
      },
    } as unknown as App;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);
    const journalPanel = discoverPanels().find((p) => p.id === 'field-journal');
    expect(journalPanel).toBeDefined();
    if (!journalPanel) return;

    const ui = mountUi(root, makeFakeUiApi(specA, addressA, viewPos), {
      panels: [journalPanel],
    });
    cleanups.push(() => ui.destroy());

    // Dormant before flag activates: hidden and zero child DOM nodes.
    const host = root.querySelector('[data-panel="field-journal"]') as HTMLElement;
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    const store1 = await createFieldJournalStore({
      forceBackend: 'idb',
      idbName,
      debounceMs: 5,
    });
    cleanups.push(() => store1.dispose());

    const ctrl1 = attachFieldJournal(fakeApp, {
      store: store1,
      origin: 'https://arcward.app',
      provinceIdAt: (_spec, pos) => Math.max(0, Math.floor(pos.ts0)),
      copyText: async (text) => {
        copied.push(text);
      },
    });
    cleanups.push(() => ctrl1.stop());

    await vi.waitFor(() => expect(host.hidden).toBe(false), { interval: 5 });

    // KeyJ guards: Ctrl+J ignored, bare KeyJ opens dialog with zero free-text inputs.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyJ', ctrlKey: true, bubbles: true }),
    );
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-journal-dialog');
    expect(dialog?.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', bubbles: true }));
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    // Initial view in province 2, walk 120 m inside province 2, then teleport 1792 m (excluded from odometer) into province 30.
    for (const fn of viewHandlers) {
      fn({ pos: { ...viewPos }, look: [0.25, -0.05], timeS: 5, mode: 'walk' });
    }
    viewPos.s = 130;
    for (const fn of viewHandlers) {
      fn({ pos: { ...viewPos }, look: [0.25, -0.05], timeS: 10, mode: 'walk' });
    }
    viewPos.ts0 = 30;
    viewPos.s = 130;
    for (const fn of viewHandlers) {
      fn({ pos: { ...viewPos }, look: [0.25, -0.05], timeS: 20, mode: 'fly' });
    }

    // Survey hit auto-captures a structured survey entry.
    for (const fn of surveyHandlers) {
      fn({
        kind: 'ground',
        sector: 'basne-gen',
        distanceM: 42,
        water: { kind: 'river', depthM: 1.1 },
      });
    }

    // Manual closed-tag + glyph observation log entry.
    document.dispatchEvent(
      new CustomEvent(FIELD_JOURNAL_ACTION_EVENT, {
        detail: {
          action: 'log-entry',
          kind: 'postcard',
          tags: ['vista', 'glyph-sighting'],
          glyph: 'water',
          pinned: true,
        },
      }),
    );

    await store1.flush();
    const savedA = await store1.load(keyA);
    expect(savedA).not.toBeNull();
    // Initial province 2 + province 8 + survey + postcard = 4 entries, odometer excludes 1500 m hop!
    expect(savedA?.entries.length).toBeGreaterThanOrEqual(4);
    expect(savedA?.distanceTraveledM).toBeCloseTo(120, 0);

    // Jump & Copy Link on the top entry.
    const jumpBtn = host.querySelector<HTMLButtonElement>('button[data-action="jump"]');
    jumpBtn?.click();
    expect(sent.some((m) => m.type === 'teleport')).toBe(true);
    expect(sent.some((m) => m.type === 'debugHop' && m.kind === 'ground')).toBe(true);

    const copyBtn = host.querySelector<HTMLButtonElement>('button[data-action="copy-link"]');
    copyBtn?.click();
    await vi.waitFor(() => expect(copied).toHaveLength(1), { interval: 5 });
    expect(copied[0]).toContain('https://arcward.app/');

    // Ring switch isolates ring B from ring A's entries (re-open dialog since Jump closed it).
    for (const fn of ringChangeHandlers) {
      fn({
        spec: specB,
        address: { ...addressA, ring: specB.name },
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: specA.ringClass,
        toClass: specB.ringClass,
        keepView: false,
      });
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', bubbles: true }));
    await vi.waitFor(
      () => {
        const sub = host.querySelector('.aw-journal-sub')?.textContent ?? '';
        expect(sub).toContain(specB.name);
      },
      { interval: 5 },
    );
    expect(Number(host.querySelector('.aw-journal-count')?.textContent ?? '99')).toBeLessThan(4);

    // Reload back on ring A using a fresh store reading the persisted IDB record.
    ctrl1.stop();
    const store2 = await createFieldJournalStore({
      forceBackend: 'idb',
      idbName,
      debounceMs: 5,
    });
    cleanups.push(() => store2.dispose());
    const ctrl2 = attachFieldJournal(fakeApp, {
      store: store2,
      origin: 'https://arcward.app',
      provinceIdAt: (_spec, pos) => Math.max(0, Math.floor(pos.ts0)),
    });
    cleanups.push(() => ctrl2.stop());

    await vi.waitFor(
      () => {
        const countText = host.querySelector('.aw-journal-count')?.textContent ?? '0';
        expect(Number(countText)).toBeGreaterThanOrEqual(4);
      },
      { interval: 5 },
    );
    expect(fieldJournalFlag.name).toBe('field-journal');
  });
});
