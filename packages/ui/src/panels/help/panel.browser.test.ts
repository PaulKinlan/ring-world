import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';
import { HELP_STYLE_ID } from './types.ts';

function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

afterEach(() => {
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
});

describe('panels/help browser (Chromium 1440×900)', () => {
  it('renders bare-/ ? Help button with 0 px overlap beside Share, opens on click & ?, displays clickable hosted commit & /health links, and enforces Clean View & Escape guards', async () => {
    await page.viewport(1440, 900);
    const fullSha = '74289afe1234567890abcdef1234567890abcdef';
    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const { panel, ui } = mountFake({
      exitPointerLock,
      releaseGameInput,
      buildInfo: {
        commit: fullSha,
        shortCommit: '74289af',
        commitUrl: `https://github.com/PaulKinlan/ring-world/commit/${fullSha}`,
        healthUrl: '/health',
      },
    });

    const helpEl = panel('help');
    const shareEl = panel('share');
    expect(helpEl.hidden).toBe(false);
    expect(document.getElementById(HELP_STYLE_ID)).not.toBeNull();

    const trigger = helpEl.querySelector<HTMLButtonElement>('.aw-help-trigger');
    const dialog = helpEl.querySelector<HTMLDialogElement>('dialog.aw-help-dialog');
    expect(trigger).not.toBeNull();
    expect(dialog).not.toBeNull();
    if (!trigger || !dialog) return;
    expect(dialog.getAttribute('closedby')).toBe('any');

    // 0 px overlap against top-right Share panel at 1440×900
    expect(rectsOverlap(helpEl.getBoundingClientRect(), shareEl.getBoundingClientRect())).toBe(
      false,
    );

    // WCAG 2.2 AA contrast >= 4.5:1 on trigger
    const trCs = getComputedStyle(trigger);
    expect(contrastRatio(trCs.color, trCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

    // ? hotkey ignored in body.aw-clean
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(helpEl).display).toBe('none');
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, bubbles: true }),
    );
    expect(dialog.open).toBe(false);
    document.body.classList.remove('aw-clean');

    // A mounted searchable guide claims ? without also opening the fallback.
    const claim = vi.fn((event: Event) => event.preventDefault());
    document.addEventListener('arcward:open-controls-guide', claim, { once: true });
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, cancelable: true }),
    );
    expect(claim).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);

    // Open via ? hotkey
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(dialog.open).toBe(true);
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // All 6 control sections render with crisp content
    expect(dialog.querySelectorAll('.aw-help-section')).toHaveLength(6);
    expect(dialog.textContent).toContain('Walk, Run & Jump');
    expect(dialog.textContent).toContain('Fly & Autopilot');
    expect(dialog.textContent).toContain('Flying Craft');
    expect(dialog.textContent).toContain('Dig, Draw & Build');
    expect(dialog.textContent).toContain('Share & Live Location');

    // Hosted build commit clickable link + /health link
    const commitLink = dialog.querySelector<HTMLAnchorElement>('.aw-help-commit-link');
    const healthLink = dialog.querySelector<HTMLAnchorElement>('.aw-help-health-link');
    expect(commitLink?.textContent).toBe('74289af');
    expect(commitLink?.href).toBe(`https://github.com/PaulKinlan/ring-world/commit/${fullSha}`);
    expect(commitLink?.target).toBe('_blank');
    expect(commitLink?.rel).toContain('noopener');
    expect(healthLink?.getAttribute('href')).toBe('/health');

    // WCAG contrast on dialog close button & hosted commit link
    const closeBtn = dialog.querySelector<HTMLButtonElement>('.aw-help-close');
    if (closeBtn) {
      const cCs = getComputedStyle(closeBtn);
      expect(contrastRatio(cCs.color, cCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // body.aw-clean hides open dialog & blocks Escape
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(dialog).display).toBe('none');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog.open).toBe(true);
    document.body.classList.remove('aw-clean');

    // Stacked foreign modal blocks Escape for Help dialog
    const higher = document.createElement('dialog');
    higher.setAttribute('open', '');
    document.body.appendChild(higher);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog.open).toBe(true);
    higher.remove();

    // Plain Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog.open).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Clean teardown removes ref-counted style
    ui.destroy();
    expect(document.getElementById(HELP_STYLE_ID)).toBeNull();
  });

  it('keeps dialog.aw-help-dialog full calc(100dvh - 36px) height in 844x390 landscape even with active captions, toast, and banners', async () => {
    await page.viewport(844, 390);
    const extras: HTMLElement[] = [];
    const { root, ui } = mountFake();
    try {
      const toastEl = root.querySelector<HTMLElement>('.aw-toast');
      if (toastEl) {
        toastEl.textContent = 'Link copied';
        toastEl.classList.add('aw-show');
      }
      const captions = root.querySelector<HTMLElement>('[data-panel="audio-captions"]');
      if (captions) {
        captions.hidden = false;
        for (const text of ['Arch horizon chord', 'Canopy breeze']) {
          const pill = document.createElement('div');
          pill.className = 'aw-cap-pill';
          pill.textContent = text;
          captions.append(pill);
          extras.push(pill);
        }
      }
      for (const cls of ['aw-oneill-pill', 'aw-first-light']) {
        const el = document.createElement('div');
        el.className = cls;
        document.body.append(el);
        extras.push(el);
      }

      root.querySelector<HTMLButtonElement>('.aw-help-trigger')?.click();
      const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-help-dialog');
      await vi.waitFor(() => {
        expect(dialog?.open).toBe(true);
      });
      const rect = dialog?.getBoundingClientRect();
      expect(Math.round(rect?.height ?? 0)).toBeGreaterThanOrEqual(340);
    } finally {
      ui.destroy();
      for (const el of extras) el.remove();
      await page.viewport(1280, 720);
    }
  });
});
