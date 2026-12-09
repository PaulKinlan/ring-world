import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachOfflineCache, OFFLINE_CACHE_GLOBAL_KEY } from './boot.ts';
import { clearResumeSpot, writeResumeSpot } from './session.ts';

afterEach(() => {
  clearResumeSpot();
  document.documentElement.classList.remove('aw-clean');
});

describe('offline-cache — Chromium DOM, Alt+Shift+Q, Escape & Resume Last Spot toast', () => {
  it('mounts accessible pill/drawer/toast, toggles via Alt+Shift+Q & capture Escape, resumes via sim teleport, and cleans up on stop()', async () => {
    writeResumeSpot({
      v: 1,
      savedAtMs: Date.now() - 120_000,
      ringName: 'dawn-arc',
      ringClass: 'great',
      preset: null,
      ends: 'rim',
      path: '/r/dawn-arc?flags=offline-cache',
      pos: { ts0: 0, s: 310, u: 25, h: 18 },
      look: [0.4, -0.05],
      mode: 'walk',
    });

    const sent: Array<Record<string, unknown>> = [];
    const app = {
      address: { ring: 'dawn-arc' },
      spec: { name: 'dawn-arc', ringClass: 'great', ends: 'rim', generator: 'ring-v1' },
      sim: {
        send(msg: Record<string, unknown>) {
          sent.push(msg);
        },
        on: () => () => {},
      },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 2 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 2 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachOfflineCache(app, {
      caches: null,
      fetchFn: null,
      autoPrewarm: false,
      currentPath: '/r/dawn-arc?flags=offline-cache',
    });

    const host = document.querySelector<HTMLElement>('[data-flag="offline-cache"]');
    expect(host).not.toBeNull();
    const styleEl = document.getElementById('aw-offline-cache-style');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('left:50%;bottom:14px;transform:translateX(-50%);');

    // Quick-resume boot toast is visible because prior saved spot is > 5 m away.
    const toast = host?.querySelector<HTMLElement>('.aw-oc-toast');
    expect(toast?.hidden).toBe(false);

    // Alt+Shift+Q opens the drawer; capture-phase Escape closes it and restores pill focus.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyQ',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(true);

    const esc = new KeyboardEvent('keydown', {
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);

    // Clicking "Resume Last Spot" in the toast sends a sim teleport and hides the toast.
    const resumeBtn = toast?.querySelector<HTMLButtonElement>('button');
    expect(resumeBtn?.textContent).toBe('Resume Last Spot');
    resumeBtn?.click();
    expect(sent).toEqual([
      { v: 1, type: 'teleport', pos: { ts0: 0, s: 310, u: 25, h: 18 }, look: [0.4, -0.05] },
    ]);
    expect(toast?.hidden).toBe(true);

    // Clean View suppresses Alt+Shift+Q cleanly.
    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyQ',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(false);

    // Full idempotent teardown removes DOM, <style>, and global handle.
    const stopSpy = vi.spyOn(ctrl, 'stop');
    ctrl.stop();
    expect(stopSpy).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-flag="offline-cache"]')).toBeNull();
    expect(document.getElementById('aw-offline-cache-style')).toBeNull();
    expect(
      (window as unknown as Record<string, unknown>)[OFFLINE_CACHE_GLOBAL_KEY],
    ).toBeUndefined();
  });
});
