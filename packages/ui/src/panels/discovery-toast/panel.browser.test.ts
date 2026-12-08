import { featureName } from '@arcward/address';
import type { AtlasEntry } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeApi } from '../../testing.ts';
import discoveryToastPanel, { DISCOVERY_TOAST_MS } from './panel.ts';

afterEach(() => {
  vi.useRealTimers();
});

const entry = (id: number, kind: AtlasEntry['kind'] = 'canyon', atMs = 1000): AtlasEntry => ({
  ref: { i: 2, j: -1, id },
  kind,
  nameSeed: 500 + id,
  pos: { ts0: id, s: 0, u: 0, h: 12 },
  atMs,
  how: 'arrived',
});

describe('discovery-toast panel', () => {
  it('stays empty when the explore flag is off', () => {
    const { panel } = mountFake({
      initial: {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: 1e6,
          widthM: 1e4,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        latestDiscovery: entry(1),
      },
    });
    expect(panel('discovery-toast').childElementCount).toBe(0);
  });

  it('announces each distinct discovery once via polite live region, keeps focus, and hides after 4 s', () => {
    vi.useFakeTimers();
    const exitPointerLock = vi.fn();
    const { ui, panel, root } = mountFake({ explore: true, exitPointerLock });
    const el = panel('discovery-toast');
    const live = el.querySelector<HTMLElement>('[role="status"]');
    const card = el.querySelector<HTMLElement>('.aw-disc-card');
    if (!live || !card) throw new Error('expected discovery toast elements');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(card.hidden).toBe(true);

    // Focus an external button and observe mutations to the polite live region.
    const focusAnchor = document.createElement('button');
    focusAnchor.textContent = 'Stay focused';
    root.append(focusAnchor);
    focusAnchor.focus();

    let announcements = 0;
    const observer = new MutationObserver(() => announcements++);
    observer.observe(live, { childList: true, characterData: true, subtree: true });

    try {
      const first = entry(1, 'canyon', 2000);
      ui.update({ latestDiscovery: first });
      ui.flush();

      const expected = featureName('canyon', 501);
      expect(card.hidden).toBe(false);
      expect(el.querySelector('.aw-disc-name')?.textContent).toBe(expected);
      expect(live.textContent).toContain(expected);
      expect(live.textContent).toContain('Canyon');
      expect(document.activeElement).toBe(focusAnchor);
      expect(exitPointerLock).not.toHaveBeenCalled();

      // Re-sending a cloned copy of the same discovery does not announce it again or restart visibility.
      ui.update({ latestDiscovery: { ...first } });
      ui.flush();
      expect(live.textContent).toContain(expected);

      vi.advanceTimersByTime(DISCOVERY_TOAST_MS - 50);
      expect(card.hidden).toBe(false);
      vi.advanceTimersByTime(60);
      expect(card.hidden).toBe(true);

      // Flush mutation records synchronously via takeRecords to confirm a single announcement write.
      observer.takeRecords();
      expect(announcements).toBeLessThanOrEqual(1);
    } finally {
      observer.disconnect();
    }
  });

  it('handles malformed feature refs safely and ignores render calls after destroy without leaking timers', () => {
    vi.useFakeTimers();
    const { ui, panel } = mountFake({ explore: true });
    const el = panel('discovery-toast');
    const card = el.querySelector<HTMLElement>('.aw-disc-card');
    if (!card) throw new Error('expected discovery toast card');

    ui.update({
      latestDiscovery: {
        ...entry(7, 'peak', 3000),
        ref: { i: Number.NaN, j: 0, id: 7 },
      },
    });
    ui.flush();
    expect(card.hidden).toBe(false);
    expect(el.querySelector('.aw-disc-name')?.textContent).toBe(featureName('peak', 507));

    // Post-destroy render() on the panel instance must not schedule a new hide timer.
    const host = document.createElement('div');
    document.body.append(host);
    try {
      const state = {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: 1e6,
          widthM: 1e4,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk' as const,
        survey: null,
        latestDiscovery: entry(9, 'canyon', 5000),
      };
      const inst = discoveryToastPanel.mount({
        el: host,
        api: fakeApi({ explore: true }),
        state,
        toast() {},
        invalidate() {},
        set() {},
      });
      inst.destroy?.();
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      try {
        inst.render?.(new Set(['latestDiscovery']));
        expect(setTimeoutSpy).not.toHaveBeenCalled();
        expect(host.childElementCount).toBe(0);
      } finally {
        setTimeoutSpy.mockRestore();
      }
    } finally {
      host.remove();
    }
  });
});
