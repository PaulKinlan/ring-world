// Real-Chromium DOM & viewport geometry tests for Exploration History core-shell wiring (#6111).
import type { RingKey } from '@arcward/core';
import { FieldJournalLog } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import uiOnboardingFlag from '../flags/ui-onboarding-and-privacy.ts';
import { createFieldJournalStore } from '../journal/store.ts';
import { createGameSaveRegistry } from '../save-registry/stores.ts';
import { ringSpecFromName } from '../world.ts';
import {
  attachExplorationHistoryShell,
  loadDayPostcardObjectUrl,
  readExplorationSnapshotFromBrowser,
} from './public.ts';

const cleanups: Array<() => void> = [];

function rectsOverlap(a: DOMRect, b: DOMRect, tol = 0.5): boolean {
  return !(
    a.right <= b.left + tol ||
    b.right <= a.left + tol ||
    a.bottom <= b.top + tol ||
    b.bottom <= a.top + tol
  );
}

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    try {
      fn();
    } catch {
      // Ignore cleanup errors.
    }
  }
  document.body.replaceChildren();
  document.documentElement.classList.remove('aw-clean');
  await page.viewport(1440, 900);
});

describe('exploration-history real Chromium wiring & mobile layout (#6111)', () => {
  it('mounts unobtrusive launcher without eager DOM/storage churn, elevates on open, avoids 390x844 collisions, and tracks live onRingChange', async () => {
    const { spec: specA } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const { spec: specB } = ringSpecFromName('velvet-ridge', { ringClass: 'small' });
    let activeSpec = specA;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: [],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 120, u: 5, h: 12 },
        look: [0.1, 0] as const,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    // Sibling HUD fixtures matching #arcward-ui .aw-top-left, PR #6083 .aw-fg-host (top: 422px), and touch pad.
    const uiRoot = document.createElement('div');
    uiRoot.id = 'arcward-ui';
    uiRoot.className = 'aw-ui';
    uiRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:30';
    const topLeft = document.createElement('div');
    topLeft.className = 'aw-area aw-top-left';
    topLeft.style.cssText = 'position:fixed;top:12px;left:12px;width:228px;height:280px';
    const touchPad = document.createElement('div');
    touchPad.dataset.panel = 'touch-controls';
    touchPad.style.cssText = 'position:fixed;right:12px;bottom:12px;width:152px;height:152px';
    const fgHost = document.createElement('div');
    fgHost.className = 'aw-fg-host';
    fgHost.style.cssText = 'position:fixed;left:14px;top:422px;width:140px;height:44px';
    uiRoot.append(topLeft, touchPad);
    document.body.append(uiRoot, fgHost);

    const dispose = attachExplorationHistoryShell(app);
    cleanups.push(dispose);

    const host = document.querySelector<HTMLElement>('.aw-eh-host');
    const trigger = document.querySelector<HTMLButtonElement>('.aw-eh-trigger');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-eh-dialog');
    expect(host).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(dialog?.children).toHaveLength(0);
    expect(host ? getComputedStyle(host).zIndex : '').toBe('15');

    // Desktop 1440x900: clears top-left HUD & phone/field-guide boxes cleanly.
    await page.viewport(1440, 900);
    if (host) {
      const hRect = host.getBoundingClientRect();
      expect(rectsOverlap(hRect, topLeft.getBoundingClientRect())).toBe(false);
    }

    // Mobile 390x844: 44px touch target, 0 overlap with #arcward-ui, .aw-fg-host (422px), or touch controls.
    await page.viewport(390, 844);
    if (trigger && host) {
      const tRect = trigger.getBoundingClientRect();
      const hRect = host.getBoundingClientRect();
      expect(tRect.height).toBeGreaterThanOrEqual(43.5);
      expect(tRect.left).toBeGreaterThanOrEqual(0);
      expect(tRect.right).toBeLessThanOrEqual(390.5);
      expect(rectsOverlap(hRect, topLeft.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(hRect, fgHost.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(hRect, touchPad.getBoundingClientRect())).toBe(false);
    }

    // Phone UI (.aw-ui.aw-phone) keeps History launcher completely outside left/right bottom 60% thumb zones.
    uiRoot.classList.add('aw-phone');
    if (trigger) {
      const pRect = trigger.getBoundingClientRect();
      expect(pRect.left).toBeGreaterThanOrEqual(130);
      expect(pRect.right).toBeLessThanOrEqual(260);
    }
    await page.viewport(844, 390);
    if (trigger) {
      const lRect = trigger.getBoundingClientRect();
      expect(lRect.bottom).toBeLessThanOrEqual(390 * 0.4);
    }
    uiRoot.classList.remove('aw-phone');
    await page.viewport(390, 844);

    // Clicking History trigger lazily builds dialog, loads live session, and elevates z-index to 50.
    trigger?.click();
    await vi.waitFor(
      () => {
        expect(dialog?.open).toBe(true);
        expect(dialog?.textContent).toContain('Amber Hollow');
      },
      { interval: 10, timeout: 5_000 },
    );
    expect(dialog && dialog.children.length > 0).toBe(true);
    expect(host ? getComputedStyle(host).zIndex : '').toBe('50');
    expect(dialog ? getComputedStyle(dialog).zIndex : '').toBe('50');

    // Live ring switch while dialog is open immediately refreshes rendered ring without page reload.
    activeSpec = specB;
    for (const fn of ringListeners) fn({ spec: specB } as AppRingUpdate);
    await vi.waitFor(
      () => {
        expect(dialog?.textContent).toContain('Velvet Ridge');
      },
      { interval: 10, timeout: 5_000 },
    );

    dispose();
    expect(ringListeners.size).toBe(0);
    expect(document.querySelector('.aw-eh-host')).toBeNull();
  });

  it('wires ui-onboarding-and-privacy flag lazily cleanly without eager boot errors or leaked hosts', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: ['ui-onboarding-and-privacy'],
      hub: {
        telemetry: false,
        event: () => {},
        span: () => ({ end: () => {} }),
        addSink: () => {},
        removeSink: () => {},
      },
      quality: 'high',
      qualityPreset: 'high',
      backingSize: { width: 640, height: 360 },
      shared: false,
      started: Promise.resolve(true),
      firstFrame: Promise.resolve(1),
      setQuality: () => {},
      adjustSpeed: () => {},
      exitPointerLock: () => {},
      stop: () => {},
      onQualityChange: () => () => {},
      readLiveView: () => ({ tick: 0, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const cleanup = uiOnboardingFlag.apply?.(app);
    await vi.waitFor(
      () => {
        const trigger = document.querySelector<HTMLButtonElement>('.aw-eh-trigger');
        if (!trigger) throw new Error('waiting for lazy Exploration History launcher');
      },
      { interval: 10, timeout: 10_000 },
    );
    expect(document.querySelector('dialog.aw-eh-dialog')?.children).toHaveLength(0);

    cleanup?.();
    expect(document.querySelector('.aw-eh-host')).toBeNull();
  });

  it('readIdbSections never creates empty v1 IndexedDB schemas that break FieldJournal IDB backend (#6161)', async () => {
    const deleteDb = (name: string) =>
      new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(name);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      });

    const probeDbs = ['arcward-atlas', 'arcward-field-journal-v1', 'arcward-day-postcards'];
    for (const name of probeDbs) await deleteDb(name);

    const testRing = 'eh-idb-probe-ring' as RingKey;
    try {
      await readExplorationSnapshotFromBrowser({ indexedDB });
      await loadDayPostcardObjectUrl('day-postcard:2026-12-14:0', indexedDB);

      const dbsAfterRead = new Set((await indexedDB.databases()).map((d) => d.name));
      for (const name of probeDbs) {
        expect(dbsAfterRead.has(name)).toBe(false);
      }

      const log = new FieldJournalLog(testRing, 262_144);
      log.recordEntry({
        kind: 'postcard',
        pos: { ts0: 1, s: 10, u: -12, h: 20 },
        tags: ['vista'],
        glyph: 'star',
        pinned: true,
        simTimeS: 42,
      });

      const store = await createFieldJournalStore({ forceBackend: 'idb' });
      try {
        expect(store.backend).toBe('idb');
        expect(await store.save(testRing, log.exportSnapshot())).toBe(true);
      } finally {
        store.dispose();
      }

      const records = (await createGameSaveRegistry().getSave('field-journal')?.dump()) ?? [];
      expect(
        records.filter((r) => r.area === 'idb' && JSON.stringify(r).includes(testRing)).length,
      ).toBe(1);
    } finally {
      await deleteDb('arcward-field-journal-v1');
    }
  });
});
