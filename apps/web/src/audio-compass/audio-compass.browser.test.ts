import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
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
  document.body.classList.remove('aw-clean');
  for (const el of document.querySelectorAll('[data-test-hud-sibling]')) {
    el.remove();
  }
});

describe('audio-compass — Chromium DOM, Alt+Shift+8, capture Escape & zero-overlap placement', () => {
  it('mounts accessible pill/drawer at 1440x900, 820x820 & 390x844 clear of all 4 live .aw-top-right panels (Share, Help, Options, Tool Dock), Compass, O’Neill pill, First Light, captions & toasts, filters Habitat/Nature cues, copies snapshot, and cleans up on stop()', async () => {
    await page.viewport(1440, 900);
    const copied: string[] = [];
    const app = {
      spec: {
        seed: 0x4242n,
        generator: 'oneill-banded-v1',
        ends: 'caps',
        bands: undefined,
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
      'position:fixed;top:64px;left:50%;transform:translateX(-50%);width:260px;height:36px;';
    document.body.appendChild(oneillPill);

    const firstLight = document.createElement('div');
    firstLight.className = 'aw-first-light';
    firstLight.setAttribute('data-test-hud-sibling', 'first-light');
    firstLight.textContent = 'First Light · O’Neill Banded';
    firstLight.style.cssText =
      'position:fixed;top:108px;left:50%;transform:translateX(-50%);width:240px;height:36px;';
    document.body.appendChild(firstLight);

    // Mount all 4 live `.aw-top-right` panels (`Share`, `Help`, `Options`, `Tool Dock`) at their
    // exact live vertical stack positions (`12..50`, `58..96`, `104..142`, `150..190`) + `.aw-p-compass`.
    const sharePill = document.createElement('div');
    sharePill.className = 'aw-panel aw-p-share';
    sharePill.setAttribute('data-test-hud-sibling', 'share');
    sharePill.setAttribute('data-panel', 'share');
    sharePill.textContent = 'Share | Photo | Live | Saved';
    sharePill.style.cssText = 'position:fixed;top:12px;right:12px;width:290px;height:38px;';
    document.body.appendChild(sharePill);

    const helpPill = document.createElement('div');
    helpPill.className = 'aw-panel aw-p-help';
    helpPill.setAttribute('data-test-hud-sibling', 'help');
    helpPill.setAttribute('data-panel', 'help');
    helpPill.textContent = '? Help';
    helpPill.style.cssText = 'position:fixed;top:58px;right:12px;width:96px;height:38px;';
    document.body.appendChild(helpPill);

    const optionsPill = document.createElement('div');
    optionsPill.className = 'aw-panel aw-p-options';
    optionsPill.setAttribute('data-test-hud-sibling', 'options');
    optionsPill.setAttribute('data-panel', 'options');
    optionsPill.textContent = '⚙ Options';
    optionsPill.style.cssText = 'position:fixed;top:104px;right:12px;width:118px;height:38px;';
    document.body.appendChild(optionsPill);

    const toolDockPill = document.createElement('div');
    toolDockPill.className = 'aw-panel aw-p-tool-dock';
    toolDockPill.setAttribute('data-test-hud-sibling', 'tool-dock');
    toolDockPill.setAttribute('data-panel', 'tool-dock');
    toolDockPill.textContent = 'Tools · Dig | Draw | Build';
    toolDockPill.style.cssText = 'position:fixed;top:150px;right:12px;width:220px;height:40px;';
    document.body.appendChild(toolDockPill);

    const compassPill = document.createElement('div');
    compassPill.className = 'aw-panel aw-p-compass';
    compassPill.setAttribute('data-test-hud-sibling', 'compass');
    compassPill.setAttribute('data-panel', 'compass');
    compassPill.textContent = 'N 0° · Spinward';
    compassPill.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:320px;height:36px;';
    document.body.appendChild(compassPill);

    const captionsBox = document.createElement('section');
    captionsBox.className = 'aw-p-audio-captions';
    captionsBox.setAttribute('data-test-hud-sibling', 'captions');
    captionsBox.style.cssText =
      'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);width:360px;';
    const capList = document.createElement('ul');
    capList.className = 'aw-cap-list';
    for (const label of ['[Surf] Coastal surf nearby', '[Wind] Breeze rising']) {
      const li = document.createElement('li');
      li.className = 'aw-cap-pill';
      li.textContent = label;
      li.style.cssText = 'height:28px;line-height:28px;';
      capList.appendChild(li);
    }
    const capToggle = document.createElement('button');
    capToggle.className = 'aw-cap-toggle';
    capToggle.textContent = 'Captions: On';
    capToggle.style.cssText = 'height:30px;';
    captionsBox.appendChild(capList);
    captionsBox.appendChild(capToggle);
    document.body.appendChild(captionsBox);

    const toastBox = document.createElement('div');
    toastBox.className = 'aw-toast aw-show';
    toastBox.setAttribute('data-test-hud-sibling', 'toast');
    toastBox.textContent = 'Saved viewpoint';
    toastBox.style.cssText =
      'position:fixed;bottom:152px;left:50%;transform:translateX(-50%);width:220px;height:34px;';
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

    // Desktop 1440x900: sits cleanly at top: 204px; right: 12px; below all 4 live `.aw-top-right`
    // panels (Share, Help, Options, Tool Dock), clear of Compass, O'Neill pill, First Light, captions & toast.
    const desktopStyle = window.getComputedStyle(host as HTMLElement);
    expect(desktopStyle.position).toBe('fixed');
    expect(desktopStyle.top).toBe('204px');
    expect(desktopStyle.right).toBe('12px');

    // Alt+Shift+8 opens drawer; verify v4 Habitat/Option-B + Soundscape badge + 5 Cue Category Filter chips + Radar list.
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
    expect(document.querySelectorAll('[data-ac-filter]').length).toBe(5);
    expect(document.querySelector('[data-ac-filter-count]')?.textContent).toBe(
      'Showing 4 All cues',
    );
    expect(document.querySelectorAll('[data-ac-radar] li[data-ac-cue]').length).toBe(4);

    // 1440x900 bounding-box zero-overlap check against all 4 live `.aw-top-right` panels, Compass, O'Neill pill, First Light, captions & toast.
    const drawer = document.querySelector<HTMLElement>('.aw-ac-drawer') as HTMLElement;
    const hostRect1440 = (host as HTMLElement).getBoundingClientRect();
    const drawerRect1440 = drawer.getBoundingClientRect();
    for (const panel of [
      sharePill,
      helpPill,
      optionsPill,
      toolDockPill,
      compassPill,
      oneillPill,
      firstLight,
    ]) {
      expect(rectsOverlap(hostRect1440, panel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect1440, panel.getBoundingClientRect())).toBe(false);
    }
    expect(rectsOverlap(drawerRect1440, captionsBox.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect1440, toastBox.getBoundingClientRect())).toBe(false);

    // Progressive desktop step-down as `.aw-top-right` panels hide: 204 -> 156 -> 108 -> 60px.
    toolDockPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('156px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        optionsPill.getBoundingClientRect(),
      ),
    ).toBe(false);
    optionsPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('108px');
    expect(
      rectsOverlap((host as HTMLElement).getBoundingClientRect(), helpPill.getBoundingClientRect()),
    ).toBe(false);
    helpPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('60px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        sharePill.getBoundingClientRect(),
      ),
    ).toBe(false);
    helpPill.hidden = false;
    optionsPill.hidden = false;
    toolDockPill.hidden = false;

    // Narrow 820x820 viewport: stays at top: 204px when all 4 `.aw-top-right` panels are visible
    // (never pulled up onto Options/Tool Dock by O'Neill/First Light!), and when Options/Tool Dock
    // hide, yields cleanly to 152px (both center pills) -> 108px (single pill / Help) -> 60px (Share only).
    await page.viewport(820, 820);
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('204px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        toolDockPill.getBoundingClientRect(),
      ),
    ).toBe(false);
    expect(rectsOverlap(drawer.getBoundingClientRect(), toastBox.getBoundingClientRect())).toBe(
      false,
    );
    toolDockPill.hidden = true;
    optionsPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('152px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        firstLight.getBoundingClientRect(),
      ),
    ).toBe(false);
    firstLight.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('108px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        oneillPill.getBoundingClientRect(),
      ),
    ).toBe(false);
    oneillPill.hidden = true;
    helpPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('60px');

    // Mobile 390x844 viewport: full-width drawer (`width > 340px`, 0 px horizontal/vertical overflow)
    // stays 0 px clear of ALL FOUR live `.aw-top-right` panels (`top: 204px`) + captions + toast!
    helpPill.hidden = false;
    optionsPill.hidden = false;
    toolDockPill.hidden = false;
    await page.viewport(390, 844);
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('204px');
    const hostRect390 = (host as HTMLElement).getBoundingClientRect();
    const drawerRect390 = drawer.getBoundingClientRect();
    expect(hostRect390.left).toBeGreaterThanOrEqual(0);
    expect(hostRect390.right).toBeLessThanOrEqual(390.5);
    expect(drawerRect390.left).toBeGreaterThanOrEqual(0);
    expect(drawerRect390.right).toBeLessThanOrEqual(390.5);
    expect(drawerRect390.width).toBeGreaterThan(340);
    expect(drawerRect390.top).toBeGreaterThanOrEqual(0);
    expect(drawerRect390.bottom).toBeLessThanOrEqual(844.5);
    for (const panel of [sharePill, helpPill, optionsPill, toolDockPill]) {
      expect(rectsOverlap(hostRect390, panel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect390, panel.getBoundingClientRect())).toBe(false);
    }
    expect(rectsOverlap(drawerRect390, captionsBox.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(drawerRect390, toastBox.getBoundingClientRect())).toBe(false);

    // When secondary `.aw-top-right` panels hide on mobile, collapses cleanly to 60px (or 108px with O'Neill pill).
    toolDockPill.hidden = true;
    optionsPill.hidden = true;
    helpPill.hidden = true;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('60px');
    oneillPill.hidden = false;
    expect(window.getComputedStyle(host as HTMLElement).top).toBe('108px');
    expect(
      rectsOverlap(
        (host as HTMLElement).getBoundingClientRect(),
        oneillPill.getBoundingClientRect(),
      ),
    ).toBe(false);
    oneillPill.hidden = true;
    helpPill.hidden = false;
    optionsPill.hidden = false;
    toolDockPill.hidden = false;

    await page.viewport(1440, 900);

    // Click 'Habitat' and 'Nature' filter buttons and verify aria-pressed + live count + filtered radar list.
    const habitatBtn = document.querySelector<HTMLButtonElement>('[data-ac-filter="habitat"]');
    expect(habitatBtn).not.toBeNull();
    habitatBtn?.click();
    expect(habitatBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-ac-filter-count]')?.textContent).toBe(
      'Showing 1 Habitat cue',
    );
    expect(
      document.querySelector('[data-ac-radar] li[data-ac-category="habitat"]')?.textContent,
    ).toContain('Coriolis Hull Bed');

    const natureBtn = document.querySelector<HTMLButtonElement>('[data-ac-filter="nature"]');
    expect(natureBtn).not.toBeNull();
    natureBtn?.click();
    expect(natureBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-ac-filter="habitat"]')?.getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(document.querySelector('[data-ac-filter-count]')?.textContent).toBe(
      'Showing 1 Nature cue',
    );
    expect(
      document.querySelector('[data-ac-radar] li[data-ac-category="nature"]')?.textContent,
    ).toContain('Glass Window Shimmer (Surface Muted)');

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

    const esc = new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);

    // Clean View (html.aw-clean & body.aw-clean) hides host and suppresses Alt+Shift+8.
    document.body.classList.add('aw-clean');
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
    document.body.classList.remove('aw-clean');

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

    ctrl.stop();
    expect(document.querySelector('[data-flag="audio-compass"]')).toBeNull();
    expect(document.getElementById('aw-audio-compass-style')).toBeNull();
    expect(
      (window as unknown as Record<string, unknown>)[AUDIO_COMPASS_GLOBAL_KEY],
    ).toBeUndefined();
  });
});
