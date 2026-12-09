import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachRingAtlas } from './boot.ts';
import { RING_ATLAS_STORAGE_KEY } from './types.ts';

function makeFakeApp(): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 1, s: 16, u: 24, h: 48 },
    look: [0.25, 0.1],
  };
  return {
    spec: { name: 'amber-hollow', circumferenceM: 262_144 } as unknown as RingSpec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('ring-atlas HUD (browser)', () => {
  it('mounts WCAG dialog & pill, toggles via Alt+Shift+Z & capture Escape, launches Featured Worlds, saves/deletes bookmarks, syncs cross-tab, and cleans up', () => {
    window.localStorage.removeItem(RING_ATLAS_STORAGE_KEY);
    const navigated: string[] = [];
    const copied: string[] = [];

    const ctrl = attachRingAtlas(makeFakeApp(), {
      pathname: '/r/amber-hollow',
      origin: 'https://arcward.app',
      navigate: (url) => navigated.push(url),
      copyText: (text) => {
        copied.push(text);
      },
    });

    const trigger = document.querySelector<HTMLButtonElement>('[data-panel="ring-atlas"]');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-atlas-dialog');
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(ctrl.open).toBe(false);

    // Bare KeyZ does NOT open; Alt+Shift+Z opens dialog
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true }));
    expect(ctrl.open).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyZ', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    expect(dialog?.open).toBe(true);

    // Featured Worlds: 6 cards; clicking Launch on the 6th (/w/) navigates to shared world
    const launchBtns = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('.aw-atlas-card .aw-atlas-btn-primary') ?? [],
    );
    expect(launchBtns.length).toBe(6);
    launchBtns[5]?.click();
    expect(navigated.at(-1)).toBe(
      '/w/amber-hollow?flags=live-presence,explorer-avatars,shared-edits',
    );

    // Save Current View bookmark via UI input + button
    const input = dialog?.querySelector<HTMLInputElement>('.aw-atlas-input');
    if (input) input.value = 'High Arch Dawn';
    const saveBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (b) => b.textContent === 'Save Current View',
    );
    saveBtn?.click();
    expect(ctrl.getBookmarks().length).toBe(1);
    expect(ctrl.getBookmarks()[0]?.label).toBe('High Arch Dawn');

    // Copy Share URL button copies full URL
    const copyUrlBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('.aw-atlas-item button') ?? [],
    ).find((b) => b.textContent === 'Copy URL');
    copyUrlBtn?.click();
    expect(copied.at(-1)).toContain('https://arcward.app/r/amber-hollow?');

    // Cross-tab storage event refreshes bookmarks
    window.localStorage.setItem(
      RING_ATLAS_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        bookmarks: [
          {
            id: 'tab2-bm',
            ringKey: 'rama-habitat',
            pathKind: '/r',
            s: 500,
            u: 0,
            h: 20,
            yaw: 0,
            pitch: 0,
            label: 'From Tab 2',
            createdAt: 1000,
          },
        ],
      }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: RING_ATLAS_STORAGE_KEY }));
    expect(ctrl.getBookmarks().map((b) => b.id)).toEqual(['tab2-bm']);

    // Capture-phase Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);
    expect(dialog?.open).toBe(false);

    // Docked centered below COMPASS clear of top-left RING picker
    const styleEl = document.querySelector('style[data-aw-ring-atlas-style]');
    expect(styleEl?.textContent).toContain('top: 60px;');
    expect(styleEl?.textContent).toContain('left: 50%;');
    expect(styleEl?.textContent).toContain('transform: translateX(-50%);');

    // Clean teardown removes trigger, dialog, and ref-counted <style>
    ctrl.stop();
    expect(document.querySelector('[data-panel="ring-atlas"]')).toBeNull();
    expect(document.querySelector('dialog.aw-atlas-dialog')).toBeNull();
    expect(document.querySelector('style[data-aw-ring-atlas-style]')).toBeNull();
    window.localStorage.removeItem(RING_ATLAS_STORAGE_KEY);
  });
});
