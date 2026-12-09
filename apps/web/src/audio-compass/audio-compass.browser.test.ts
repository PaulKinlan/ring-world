import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_COMPASS_GLOBAL_KEY, attachAudioCompass } from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function parseRgb(color: string): readonly [number, number, number] {
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

afterEach(() => {
  document.documentElement.classList.remove('aw-clean');
  for (const el of document.querySelectorAll('[data-test-hud-sibling]')) {
    el.remove();
  }
});

describe('audio-compass — Chromium DOM, Alt+Shift+8, capture Escape & zero-overlap placement', () => {
  it('mounts accessible pill/drawer at top-right clear of Share, O’Neill pill, captions & toasts, copies snapshot, and cleans up on stop()', async () => {
    const copied: string[] = [];
    const app = {
      spec: {
        seed: 0x4242n,
        generator: 'oneill-banded-v1',
        ends: 'caps',
        bands: 3,
        circumferenceM: 20_480,
        radiusM: 3_200,
        widthM: 32_000,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      },
      sim: { on: () => () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: (20_480 / 6) * 1.5, u: 0, h: 5 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: (20_480 / 6) * 1.5, u: 0, h: 5 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    // Mount sibling HUD fixtures matching live desktop Arcward positions so Chromium checks real rects.
    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.setAttribute('data-test-hud-sibling', 'oneill');
    oneillPill.textContent = "O'Neill Cylinder · Land Strip 1/3";
    oneillPill.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:36px;';
    document.body.appendChild(oneillPill);

    const sharePill = document.createElement('div');
    sharePill.setAttribute('data-test-hud-sibling', 'share');
    sharePill.textContent = 'Share | Saved';
    sharePill.style.cssText = 'position:fixed;top:12px;right:12px;width:156px;height:36px;';
    document.body.appendChild(sharePill);

    const captionsBox = document.createElement('div');
    captionsBox.className = 'aw-p-audio-captions';
    captionsBox.setAttribute('data-test-hud-sibling', 'captions');
    captionsBox.textContent = '[Surf] Coastal surf nearby';
    captionsBox.style.cssText =
      'position:fixed;bottom:64px;left:50%;transform:translateX(-50%);width:360px;height:44px;';
    document.body.appendChild(captionsBox);

    const toastBox = document.createElement('div');
    toastBox.className = 'aw-toast aw-show';
    toastBox.setAttribute('data-test-hud-sibling', 'toast');
    toastBox.textContent = 'Saved viewpoint';
    toastBox.style.cssText =
      'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);width:220px;height:34px;';
    document.body.appendChild(toastBox);

    const ctrl = attachAudioCompass(app, {
      context: null,
      copyText: async (text) => {
        copied.push(text);
      },
    });
    const host = document.querySelector<HTMLElement>('[data-flag="audio-compass"]');
    expect(host).not.toBeNull();
    expect(document.getElementById('aw-audio-compass-style')).not.toBeNull();

    // Verify top-right placement clears Share | Saved & PERFORMANCE (right: 12px) and yields
    // below .aw-oneill-pill on narrow viewports (<= 980px) while sitting at top: 12px otherwise.
    const style = window.getComputedStyle(host as HTMLElement);
    expect(style.position).toBe('fixed');
    expect(style.top).toBe(window.innerWidth <= 980 ? '108px' : '12px');
    expect(style.right).toBe('184px');

    // Hiding the top-center pill immediately restores top: 12px on narrow viewports too.
    oneillPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('12px');
    oneillPill.hidden = false;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe(
      window.innerWidth <= 980 ? '108px' : '12px',
    );

    // Alt+Shift+8 opens drawer; verify v3 Habitat/Option-B + Soundscape badge + Cue Category Filter + Radar list.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit8',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    expect(document.querySelector('[data-ac-habitat-mode]')?.textContent).toBe('Atmospheric');
    expect(document.querySelector('[data-ac-habitat-detail]')?.textContent).toBe(
      'Glass Window Strip 1/3',
    );
    const soundscapeBadge = document.querySelector<HTMLElement>('[data-ac-soundscape]');
    expect(soundscapeBadge?.textContent).toBe("O'Neill Banded Interior · Muted");
    const badgeStyle = window.getComputedStyle(soundscapeBadge as HTMLElement);
    expect(contrastRatio(badgeStyle.color, badgeStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    expect(document.querySelectorAll('[data-ac-radar] li[data-ac-cue]').length).toBe(3);

    // Real Chromium bounding-box zero-overlap check against Share, O'Neill pill, captions & toast.
    const drawer = document.querySelector<HTMLElement>('.aw-ac-drawer') as HTMLElement;
    const hostRect = (host as HTMLElement).getBoundingClientRect();
    const drawerRect = drawer.getBoundingClientRect();
    expect(rectsOverlap(hostRect, sharePill.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect, sharePill.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(hostRect, oneillPill.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect, oneillPill.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect, captionsBox.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect, toastBox.getBoundingClientRect())).toBe(false);

    // Click 1-click Copy Acoustic Snapshot button and verify copied snapshot + polite live region.
    const copyBtn = document.querySelector<HTMLButtonElement>('[data-ac-action="copy-snapshot"]');
    expect(copyBtn).not.toBeNull();
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Arcward Acoustic Snapshot — O'Neill Banded Interior");
    expect(copied[0]).toContain('Zone: Glass Window · Muted');
    expect(document.querySelector('.aw-ac-live')?.textContent).toBe(
      'Copied acoustic snapshot to clipboard.',
    );

    // Click 'Nature' filter button and verify aria-pressed + filtered radar list + polite status update.
    const natureBtn = document.querySelector<HTMLButtonElement>('[data-ac-filter="nature"]');
    expect(natureBtn).not.toBeNull();
    natureBtn?.click();
    expect(natureBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-ac-filter="all"]')?.getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(document.querySelectorAll('[data-ac-radar] li[data-ac-cue]').length).toBe(1);
    expect(
      document.querySelector('[data-ac-radar] li[data-ac-category="nature"]')?.textContent,
    ).toContain('Glass Window Shimmer (Surface Muted)');

    const esc = new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);

    // Clean View hides host and suppresses Alt+Shift+8.
    document.documentElement.classList.add('aw-clean');
    expect(window.getComputedStyle(host as HTMLElement).display).toBe('none');
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit8',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(false);

    // Verify Forced Colors Mode CSSOM rules cover (0,2,0) hover/focus-visible + ButtonFace/Highlight system colors.
    const styleEl = document.getElementById('aw-audio-compass-style') as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const fcRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCss = (fcRule?.cssText ?? '').toLowerCase();
    expect(fcCss).toContain('.aw-ac-pill:hover');
    expect(fcCss).toContain('.aw-ac-btn:hover');
    expect(fcCss).toContain('.aw-ac-btn-primary:focus-visible');
    expect(fcCss).toContain('.aw-ac-btn[aria-pressed="true"]');
    expect(fcCss).toContain('.aw-ac-filter-btn:hover');
    expect(fcCss).toContain(':focus-visible');
    expect(fcCss).toContain('buttonface');
    expect(fcCss).toContain('buttontext');
    expect(fcCss).toContain('highlight');
    expect(fcCss).toContain('highlighttext');
    expect(fcCss).toContain('canvastext');

    ctrl.stop();
    expect(document.querySelector('[data-flag="audio-compass"]')).toBeNull();
    expect(document.getElementById('aw-audio-compass-style')).toBeNull();
    expect(
      (window as unknown as Record<string, unknown>)[AUDIO_COMPASS_GLOBAL_KEY],
    ).toBeUndefined();
  });
});
