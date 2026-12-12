import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('share', () => {
  it('renders as a compact floating pill and copies a link with place, view and time', async () => {
    const { panel, api, root, ui } = mountFake();
    const shareEl = panel('share');
    expect(getComputedStyle(shareEl).paddingTop).toBe('0px');
    ui.update({
      address: { ...api.initial.address, t: 0.6, look: [180, -10] },
    });
    shareEl.querySelector('button')?.click();
    await tick();
    expect(api.callsOf('copyText')).toEqual([
      ['https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.6&look=180,-10&flags=hud'],
    ]);
    const toast = root.querySelector('[role="status"].aw-toast');
    expect(toast?.textContent).toBe('Link copied');
    expect(toast?.classList.contains('aw-show')).toBe(true);
  });

  it('expands to show the link when the clipboard refuses and closes on Escape', async () => {
    const { panel, root } = mountFake({
      copyText: () => Promise.reject(new Error('denied')),
    });
    const shareEl = panel('share');
    const button = shareEl.querySelector('button') as HTMLButtonElement;
    button.click();
    await tick();
    await tick();
    const field = shareEl.querySelector('input') as HTMLInputElement;
    expect(field.hidden).toBe(false);
    expect(field.value).toBe(
      'https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud',
    );
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(getComputedStyle(field).pointerEvents).toBe('auto');
    expect(parseFloat(getComputedStyle(shareEl).paddingTop)).toBeGreaterThan(0);
    expect(root.querySelector('.aw-toast')?.textContent).toBe('Copy the link from the box');
    await userEvent.keyboard('{Escape}');
    expect(field.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('saves vista bookmarks via B or drawer, navigates on click, exports Markdown, and removes entries (#301)', async () => {
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storeMap.set(k, v),
    };
    const { panel, api, root, ui } = mountFake({ storage });
    const shareEl = panel('share');
    const toggle = shareEl.querySelector<HTMLButtonElement>('.aw-bm-toggle');
    expect(toggle?.textContent).toBe('Saved');

    // Pressing B outside editable controls saves the current vista immediately.
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true }));
    await vi.waitFor(() => expect(toggle?.textContent).toBe('Saved (1)'));
    expect(root.querySelector('.aw-toast')?.textContent).toContain('Saved brightwater');

    // Opening drawer reveals saved list, preserves focus/aria-controls, and exports Markdown.
    toggle?.focus();
    toggle?.click();
    const drawer = shareEl.querySelector<HTMLElement>('.aw-bm-drawer');
    expect(drawer?.id).toBeTruthy();
    expect(toggle?.getAttribute('aria-controls')).toBe(drawer?.id);
    expect(drawer?.hidden).toBe(false);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle);

    // Save a second vista at a different time so deleting the first keeps keyboard focus inside the drawer.
    ui.update({ address: { ...api.initial.address, t: 0.6 }, dayFraction: 0.6 });
    ui.flush();
    const noteInput = shareEl.querySelector<HTMLInputElement>('.aw-bm-note');
    if (noteInput) noteInput.value = 'Second';
    shareEl.querySelector<HTMLButtonElement>('.aw-bm-save')?.click();
    expect(toggle?.textContent).toBe('Saved (2)');

    const jumpBtn = shareEl.querySelector<HTMLButtonElement>('.aw-bm-jump');
    expect(jumpBtn?.textContent).toBe('Second');
    jumpBtn?.click();
    expect(api.callsOf('navigate')).toEqual([
      ['/r/brightwater/kalo/1.5,-2?t=0.6&look=90,5&flags=hud'],
    ]);

    shareEl.querySelector<HTMLButtonElement>('.aw-bm-md')?.click();
    await tick();
    expect(api.callsOf('copyText')).toEqual([
      [
        '- [Second](https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.6&look=90,5&flags=hud)\n- [brightwater · kalo](https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud)',
      ],
    ]);

    // Deleting the first bookmark moves focus to the remaining delete button rather than dropping to body.
    const firstDel = shareEl.querySelector<HTMLButtonElement>('.aw-bm-del');
    firstDel?.focus();
    firstDel?.click();
    expect(toggle?.textContent).toBe('Saved (1)');
    expect(document.activeElement).toBe(shareEl.querySelector('.aw-bm-del'));

    // Deleting the last bookmark returns focus cleanly inside the drawer (not document.body).
    const lastDel = shareEl.querySelector<HTMLButtonElement>('.aw-bm-del');
    lastDel?.focus();
    lastDel?.click();
    expect(toggle?.textContent).toBe('Saved');
    expect(shareEl.querySelector('.aw-bm-jump')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(shareEl.contains(document.activeElement)).toBe(true);
  });

  it('skips KeyB inside open dialogs and ignores clipboard continuation after destroy (#717)', async () => {
    let rejectCopy!: (err: Error) => void;
    const { panel, root, ui } = mountFake({
      copyText: () =>
        new Promise<void>((_resolve, reject) => {
          rejectCopy = reject;
        }),
    });
    const shareEl = panel('share');
    const toggle = shareEl.querySelector<HTMLButtonElement>('.aw-bm-toggle');
    const dialog = document.createElement('dialog');
    root.append(dialog);
    dialog.showModal();

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true }));
    expect(toggle?.textContent).toBe('Saved');
    dialog.close();
    dialog.remove();

    const button = shareEl.querySelector('button') as HTMLButtonElement;
    button.click();
    ui.destroy();
    rejectCopy(new Error('denied'));
    await tick();

    const field = shareEl.querySelector('input') as HTMLInputElement;
    expect(field.hidden).toBe(true);
  });

  it('yields KeyB without calling preventDefault when signal-cairns panel or flag is active (#974)', async () => {
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storeMap.set(k, v),
    };
    const { panel } = mountFake({ storage });
    const shareEl = panel('share');
    const cairnsEl = panel('cairns');
    const toggle = shareEl.querySelector<HTMLButtonElement>('.aw-bm-toggle');

    // Dormant cairns panel (hidden): KeyB still saves a vista bookmark on default pages.
    expect(cairnsEl.hidden).toBe(true);
    const defaultEv = new KeyboardEvent('keydown', {
      code: 'KeyB',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(defaultEv);
    expect(defaultEv.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(toggle?.textContent).toBe('Saved (1)'));

    // Active cairns panel (not hidden): share yields KeyB without calling preventDefault().
    cairnsEl.hidden = false;
    const cairnsEv = new KeyboardEvent('keydown', {
      code: 'KeyB',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(cairnsEv);
    expect(cairnsEv.defaultPrevented).toBe(false);
    expect(toggle?.textContent).toBe('Saved (1)');
  });

  it('guards KeyB against defaultPrevented, html.aw-clean, focused editable activeElement, and post-destroy clicks (#1054)', async () => {
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storeMap.set(k, v),
    };
    const navigate = vi.fn();
    const { ui, panel } = mountFake({ storage, navigate });
    const shareEl = panel('share');
    const toggle = shareEl.querySelector<HTMLButtonElement>('.aw-bm-toggle') as HTMLButtonElement;
    const saveBtn = shareEl.querySelector<HTMLButtonElement>('.aw-bm-save') as HTMLButtonElement;

    // defaultPrevented KeyB is ignored.
    const prevEv = new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true, cancelable: true });
    prevEv.preventDefault();
    document.dispatchEvent(prevEv);
    expect(toggle.textContent).toBe('Saved');

    // html.aw-clean suppresses KeyB.
    document.documentElement.classList.add('aw-clean');
    try {
      const cleanEv = new KeyboardEvent('keydown', {
        code: 'KeyB',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(cleanEv);
      expect(cleanEv.defaultPrevented).toBe(false);
      expect(toggle.textContent).toBe('Saved');
    } finally {
      document.documentElement.classList.remove('aw-clean');
    }

    // Editable activeElement suppresses KeyB even when dispatched on document.
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    try {
      const inputEv = new KeyboardEvent('keydown', {
        code: 'KeyB',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(inputEv);
      expect(inputEv.defaultPrevented).toBe(false);
      expect(toggle.textContent).toBe('Saved');
    } finally {
      input.remove();
    }

    // Save one bookmark, open drawer, capture buttons, destroy, then click -> must be ignored.
    saveBtn.click();
    toggle.click();
    await vi.waitFor(() => expect(shareEl.querySelector('.aw-bm-jump')).not.toBeNull());
    const jumpBtn = shareEl.querySelector<HTMLButtonElement>('.aw-bm-jump') as HTMLButtonElement;
    const delBtn = shareEl.querySelector<HTMLButtonElement>('.aw-bm-del') as HTMLButtonElement;
    const savedBeforeDestroy = storeMap.get('arcward:bookmarks:v1');
    ui.destroy();
    jumpBtn.click();
    delBtn.click();
    saveBtn.click();
    expect(navigate).not.toHaveBeenCalled();
    expect(storeMap.get('arcward:bookmarks:v1')).toBe(savedBeforeDestroy);
  });

  it('captures & shares screenshots via Photo button and activates live /w/ location via Live button with 0px overlap at 1440x900 & mobile', async () => {
    await page.viewport(1440, 900);
    const shareScreenshot = vi.fn(async () => ({
      outcome: 'shared-file' as const,
      filename: 'arcward-brightwater.png',
      url: 'https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud',
    }));
    const shareLiveLocation = vi.fn(async () => ({
      outcome: 'copied' as const,
      url: 'https://arcward.test/w/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud,live-presence,shared-edits',
      liveSyncActivated: true,
    }));

    const { panel, root } = mountFake({ shareScreenshot, shareLiveLocation });
    const shareEl = panel('share');
    const photoBtn = shareEl.querySelector<HTMLButtonElement>('.aw-share-photo');
    const liveBtn = shareEl.querySelector<HTMLButtonElement>('.aw-share-live');
    expect(photoBtn).not.toBeNull();
    expect(liveBtn).not.toBeNull();
    expect(liveBtn?.getAttribute('aria-pressed')).toBe('false');

    // Verify 0px horizontal overlap between top-right Share pill and center compass / top-left panels at 1440x900.
    const shareRect = shareEl.getBoundingClientRect();
    expect(shareRect.right).toBeLessThanOrEqual(1440);
    expect(shareRect.width).toBeGreaterThan(100);
    for (const peer of root.querySelectorAll<HTMLElement>('.aw-panel')) {
      if (peer === shareEl || peer.hidden) continue;
      const r = peer.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const overlapX = Math.max(
        0,
        Math.min(shareRect.right, r.right) - Math.max(shareRect.left, r.left),
      );
      const overlapY = Math.max(
        0,
        Math.min(shareRect.bottom, r.bottom) - Math.max(shareRect.top, r.top),
      );
      expect(overlapX * overlapY).toBe(0);
    }

    // 1-click Photo invokes shareScreenshot and shows toast.
    photoBtn?.click();
    await vi.waitFor(() => {
      expect(shareScreenshot).toHaveBeenCalledOnce();
      expect(root.querySelector('.aw-toast')?.textContent).toBe('Screenshot shared');
    });

    // 1-click Live invokes shareLiveLocation, flips aria-pressed="true", and shows toast.
    liveBtn?.click();
    await vi.waitFor(() => {
      expect(shareLiveLocation).toHaveBeenCalledOnce();
      expect(liveBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('.aw-toast')?.textContent).toBe('Live /w/ link copied');
    });

    // Mobile 390x844 viewport collapses compact labels and stays inside viewport bounds.
    await page.viewport(390, 844);
    root.style.width = '390px';
    root.style.height = '844px';
    const mobileRect = shareEl.getBoundingClientRect();
    expect(mobileRect.right).toBeLessThanOrEqual(390);
    expect(mobileRect.left).toBeGreaterThanOrEqual(0);
    const compactLabel = photoBtn?.querySelector<HTMLElement>('.aw-share-compact-label');
    expect(compactLabel ? getComputedStyle(compactLabel).display : '').toBe('none');
    await page.viewport(1440, 900);
  });
});
