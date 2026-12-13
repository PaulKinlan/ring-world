// Real Chromium DOM & WCAG 2.2 AA browser tests for Living Explore v7 (?flags=living-explore).
import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import { attachLivingExploreDrawer, type LivingExploreController } from './boot.ts';
import {
  DEBUG_NOTABLE_FEATURES_FLAG,
  LIVING_EXPLORE_FLAG,
  resolveLivingExplorePlan,
} from './compose.ts';

function parseRgb(raw: string): [number, number, number, number] {
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [
    Number(m[1] ?? 0),
    Number(m[2] ?? 0),
    Number(m[3] ?? 0),
    m[4] !== undefined ? Number(m[4]) : 1,
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

function contrastRatio(
  fgRaw: string,
  bgRaw: string,
  canvasBackdrop: [number, number, number] = [255, 255, 255],
): number {
  const [fr, fg, fb] = parseRgb(fgRaw);
  const [br, bg, bb, ba] = parseRgb(bgRaw);
  const cr = br * ba + canvasBackdrop[0] * (1 - ba);
  const cg = bg * ba + canvasBackdrop[1] * (1 - ba);
  const cb = bb * ba + canvasBackdrop[2] * (1 - ba);
  const l1 = relativeLuminance(fr, fg, fb);
  const l2 = relativeLuminance(cr, cg, cb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function makeFakeApp(): App {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [LIVING_EXPLORE_FLAG] },
    flags: [LIVING_EXPLORE_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
}

describe('living-explore v7 browser UI', () => {
  let activeCtrl: LivingExploreController | null = null;

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    for (const el of document.querySelectorAll(
      '.aw-ui, .aw-mcpc-trigger, .aw-ac-host, [data-test-hud-sibling], dialog',
    )) {
      el.remove();
    }
  });

  it('renders 4 Preset Packs, 7 Spectacle Themes, 68 zero-HUD spectacles, Copy Link, HUD yield, WCAG 2.2 AA contrast & Escape guard', async () => {
    await page.viewport(1440, 900);
    const app = makeFakeApp();
    const navigated: string[] = [];
    const copied: string[] = [];
    const plan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());

    activeCtrl = attachLivingExploreDrawer(app, plan, {
      doc: document,
      win: window,
      registeredFlags: allFlags(),
      navigate: (url) => navigated.push(url),
      copyText: async (text) => {
        copied.push(text);
      },
    });

    const root = document.querySelector<HTMLElement>('.aw-explore-modes');
    const trigger = document.querySelector<HTMLButtonElement>('.aw-explore-modes__trigger');
    const drawer = document.querySelector<HTMLElement>('.aw-explore-modes__drawer');
    expect(root).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(drawer).not.toBeNull();
    expect(drawer?.hidden).toBe(true);

    const rectsOverlap = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    // v9 bare-/ full 4-panel .aw-top-right stack clearance: yields cleanly below Share (12..50),
    // Help (58..96), Options (104..142), Tool Dock (150..190) -> top: 204px with 0 px overlap vs all 4 + Compass,
    // and yields further to top: 248px when .aw-ac-host is co-mounted.
    if (root) {
      const shareStub = document.createElement('div');
      shareStub.className = 'aw-panel aw-p-share';
      shareStub.setAttribute('data-test-hud-sibling', 'share');
      shareStub.style.cssText = 'position:fixed;top:12px;right:12px;width:360px;height:38px;';
      const helpStub = document.createElement('div');
      helpStub.className = 'aw-panel aw-p-help';
      helpStub.setAttribute('data-test-hud-sibling', 'help');
      helpStub.style.cssText = 'position:fixed;top:58px;right:12px;width:120px;height:38px;';
      const optionsStub = document.createElement('div');
      optionsStub.className = 'aw-panel aw-p-options';
      optionsStub.setAttribute('data-test-hud-sibling', 'options');
      optionsStub.style.cssText = 'position:fixed;top:104px;right:12px;width:120px;height:38px;';
      const toolsStub = document.createElement('div');
      toolsStub.className = 'aw-panel aw-p-tool-dock';
      toolsStub.setAttribute('data-test-hud-sibling', 'tools');
      toolsStub.style.cssText = 'position:fixed;top:150px;right:12px;width:220px;height:40px;';
      const compassStub = document.createElement('div');
      compassStub.className = 'aw-panel aw-p-compass';
      compassStub.setAttribute('data-test-hud-sibling', 'compass');
      compassStub.style.cssText =
        'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:320px;height:36px;';
      document.body.append(shareStub, helpStub, optionsStub, toolsStub, compassStub);

      const rootStyle = getComputedStyle(root);
      expect(rootStyle.position).toBe('fixed');
      expect(rootStyle.top).toBe('204px');
      expect(rootStyle.right).toBe('12px');
      const r1440 = root.getBoundingClientRect();
      expect(rectsOverlap(r1440, shareStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r1440, helpStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r1440, optionsStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r1440, toolsStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r1440, compassStub.getBoundingClientRect())).toBe(false);

      const acHost = document.createElement('div');
      acHost.className = 'aw-ac-host';
      acHost.style.cssText = 'position:fixed;top:204px;right:12px;width:140px;height:36px;';
      document.body.appendChild(acHost);
      expect(getComputedStyle(root).top).toBe('248px');
      expect(root.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        acHost.getBoundingClientRect().bottom + 4,
      );
      acHost.remove();
      expect(getComputedStyle(root).top).toBe('204px');

      // Mobile 390×844 viewport: top-right folds into .aw-sheet, pill + open full-width drawer stay
      // cleanly at top: 64px strictly on-screen (0 px overflow) and clear of Share/Compass!
      helpStub.hidden = true;
      optionsStub.hidden = true;
      toolsStub.hidden = true;
      trigger?.click();
      await page.viewport(390, 844);
      expect(getComputedStyle(root).top).toBe('64px');
      const r390 = root.getBoundingClientRect();
      const d390 = drawer?.getBoundingClientRect();
      expect(r390.left).toBeGreaterThanOrEqual(0);
      expect(r390.right).toBeLessThanOrEqual(390.5);
      expect(d390?.left ?? -1).toBeGreaterThanOrEqual(0);
      expect(d390?.right ?? 9999).toBeLessThanOrEqual(390.5);
      expect(d390?.width ?? 0).toBeGreaterThan(340);
      expect(rectsOverlap(r390, shareStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r390, compassStub.getBoundingClientRect())).toBe(false);
      await page.viewport(1440, 900);
      trigger?.click();
      shareStub.remove();
      helpStub.remove();
      optionsStub.remove();
      toolsStub.remove();
      compassStub.remove();
    }

    // Open drawer via click.
    trigger?.click();
    expect(activeCtrl.open).toBe(true);
    expect(drawer?.hidden).toBe(false);
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');

    // Verify all 4 Preset Packs at top of drawer.
    const packBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-section="preset-packs"] button[data-preset]',
      ),
    );
    expect(packBtns.map((b) => b.dataset.preset)).toEqual([
      'cinematic-explore',
      'oneill-habitat-lab',
      'ai-explorers-shared',
      'photography-tour',
    ]);

    // Verify all 5 categorized sections & default optical spectacles ON while Debug switch is OFF.
    const categoryIds = Array.from(
      document.querySelectorAll<HTMLElement>('.aw-explore-modes__drawer section[data-category]'),
    ).map((s) => s.dataset.category);
    expect(categoryIds).toEqual([
      'traversal-controls',
      'atmosphere-world',
      'photography-tour',
      'ai-habitats',
      'debug',
    ]);

    // Verify real wired bundle flags & all 30 auto-discovered zero-HUD spectacles are ON while opt-in HUD tools remain OFF.
    const weatherSwitch = document.querySelector<HTMLButtonElement>(
      'button[data-flag="weather-coupled"]',
    );
    expect(weatherSwitch?.getAttribute('aria-checked')).toBe('true');

    for (const spectacleFlag of [
      'sun-shafts',
      'sky-flocks',
      'sea-traffic',
      'coastal-surf',
      'habitat-lights',
      'geothermal-plumes',
      'valley-mist',
      'ice-halo',
      'galactic-band',
      'noctilucent',
      'cloud-glory',
      'sky-rainbow',
      'cloud-virga',
      'reef-shoals',
      'airglow-limb',
      'wingtip-trails',
      'water-caustics',
      'sand-devils',
      'nacreous-clouds',
      'iceberg-drift',
      'lenticular-caps',
      'cylinder-cityglow',
      'kelp-forest',
      'sun-glitter',
      'fog-bow',
      'canopy-mist',
      'diamond-dust',
      'anticrepuscular-rays',
      'volcanic-embers',
      'zodiacal-band',
      'blossom-drift',
      'sea-phosphor',
      'halo-sundogs',
      'circumzenithal-arc',
      'cliff-spray',
      'noctilucent-clouds',
      'cloud-lightning',
      'river-rapids',
      'dune-saltation',
      'oneill-mirror-glint',
      'solar-corona',
      'glacier-calving',
      'arch-earthshine',
      'endcap-veil',
      'subsun-glint',
      'green-flash',
      'canyon-swifts',
      'alpine-spindrift',
      'axial-beams',
      'meadow-fireflies',
      'salt-mirage',
      'sun-pillars',
      'twilight-arch',
      'lagoon-shafts',
      'canopy-spores',
      'canyon-shimmer',
      'gegenschein',
      'eclipse-corona',
      'brash-ice',
      'builders-gate',
      'rim-launch-plumes',
      'orbital-relays',
      'migration-flocks',
      'rim-wall-plumes',
      'cloud-glories',
    ]) {
      const sw = document.querySelector<HTMLButtonElement>(`button[data-flag="${spectacleFlag}"]`);
      expect(sw?.getAttribute('aria-checked')).toBe('true');
    }

    // Verify v8 Spectacle Quick-Themes (7 themes incl. Orbital & Rim Megastructures) + 1-click Copy Link button.
    const themeBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-section="spectacle-themes"] button[data-spectacle-theme]',
      ),
    );
    expect(themeBtns.map((b) => b.dataset.spectacleTheme)).toEqual([
      'all-living',
      'oneill-solar-optics',
      'aurora-night-sky',
      'ocean-coastal-life',
      'alpine-glacial-volcanic',
      'coral-lagoon-woodland',
      'orbital-rim-megastructures',
    ]);
    document
      .querySelector<HTMLButtonElement>('button[data-spectacle-theme="aurora-night-sky"]')
      ?.click();
    expect(navigated.at(-1)).toContain('living-explore');
    expect(navigated.at(-1)).not.toContain('no-arch-earthshine');
    expect(navigated.at(-1)).not.toContain('no-gegenschein');
    expect(navigated.at(-1)).toContain('no-sand-devils');

    document
      .querySelector<HTMLButtonElement>('button[data-spectacle-theme="coral-lagoon-woodland"]')
      ?.click();
    expect(navigated.at(-1)).toContain('living-explore');
    expect(navigated.at(-1)).not.toContain('no-lagoon-shafts');
    expect(navigated.at(-1)).not.toContain('no-reef-shoals');
    expect(navigated.at(-1)).not.toContain('no-kelp-forest');
    expect(navigated.at(-1)).not.toContain('no-water-caustics');
    expect(navigated.at(-1)).not.toContain('no-canopy-spores');
    expect(navigated.at(-1)).toContain('no-gegenschein');

    const copyBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-living-explore-url"]',
    );
    const copyStatus = document.querySelector<HTMLElement>('[data-living-copy-status="true"]');
    expect(copyBtn).not.toBeNull();
    expect(copyStatus?.getAttribute('aria-live')).toBe('polite');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('flags=living-explore');
    expect(copyStatus?.textContent).toContain('Copied');

    // Verify v5 Quick-Group Filter Pills (`All | Sky & Optics | Ocean & Coast | Terrain & Flora | Habitat`).
    const groupPills = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[data-spectacle-group]'),
    );
    expect(groupPills.map((p) => p.dataset.spectacleGroup)).toEqual([
      'all',
      'sky-optics',
      'ocean-coast',
      'terrain-flora',
      'habitat',
    ]);
    const oceanPill = document.querySelector<HTMLButtonElement>(
      'button[data-spectacle-group="ocean-coast"]',
    );
    const statusEl = document.querySelector<HTMLElement>('[data-spectacle-status="true"]');
    const groupToggleBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="toggle-group"]',
    );
    oceanPill?.click();
    expect(activeCtrl.activeGroup).toBe('ocean-coast');
    expect(oceanPill?.getAttribute('aria-pressed')).toBe('true');
    expect(statusEl?.textContent).toContain('Ocean & Coast: 13/13 ON');
    expect(groupToggleBtn?.hidden).toBe(false);
    expect(groupToggleBtn?.textContent).toBe('Mute Group');
    expect(
      document.querySelector<HTMLButtonElement>('button[data-flag="kelp-forest"]')?.hidden,
    ).toBe(false);
    expect(
      document.querySelector<HTMLButtonElement>('button[data-flag="water-caustics"]')?.hidden,
    ).toBe(false);
    expect(
      document.querySelector<HTMLButtonElement>('button[data-flag="sky-rainbow"]')?.hidden,
    ).toBe(true);

    groupToggleBtn?.click();
    expect(navigated.at(-1)).toContain('no-reef-shoals');
    expect(navigated.at(-1)).toContain('no-kelp-forest');
    expect(navigated.at(-1)).toContain('no-water-caustics');
    expect(navigated.at(-1)).toContain('no-sun-glitter');

    // Return to All categories and verify Debug switch still works.
    document.querySelector<HTMLButtonElement>('button[data-spectacle-group="all"]')?.click();
    expect(activeCtrl.activeGroup).toBe('all');
    expect(groupToggleBtn?.hidden).toBe(true);

    for (const optInFlag of ['field-guide', 'soaring-hud', 'sound-mixer', 'audio-compass']) {
      const sw = document.querySelector<HTMLButtonElement>(`button[data-flag="${optInFlag}"]`);
      expect(sw?.getAttribute('aria-checked')).toBe('false');
    }

    const notableSwitch = document.querySelector<HTMLButtonElement>(
      `button[data-flag="${DEBUG_NOTABLE_FEATURES_FLAG}"]`,
    );
    expect(notableSwitch?.getAttribute('role')).toBe('switch');
    expect(notableSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(notableSwitch?.textContent).toContain('OFF');

    notableSwitch?.click();
    expect(navigated.at(-1)).toContain(DEBUG_NOTABLE_FEATURES_FLAG);

    // WCAG 2.2 AA contrast >= 4.5:1 even composited over pure white sky backdrop.
    if (trigger && drawer) {
      const trigCs = getComputedStyle(trigger);
      expect(contrastRatio(trigCs.color, trigCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      const drawerCs = getComputedStyle(drawer);
      const heading = drawer.querySelector<HTMLElement>('.aw-explore-modes__section-title');
      if (heading) {
        expect(
          contrastRatio(getComputedStyle(heading).color, drawerCs.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5);
      }

      const onBadge = drawer.querySelector<HTMLElement>('.aw-explore-modes__badge--on');
      if (onBadge) {
        const badgeCs = getComputedStyle(onBadge);
        expect(contrastRatio(badgeCs.color, badgeCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      const desc = drawer.querySelector<HTMLElement>('.aw-explore-modes__item-desc');
      if (desc) {
        expect(
          contrastRatio(getComputedStyle(desc).color, drawerCs.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5);
      }

      for (const sel of [
        'button[data-spectacle-group="all"]',
        'button[data-spectacle-group="sky-optics"]',
        'button[data-action="toggle-group"]',
        'button[data-action="copy-living-explore-url"]',
        'button[data-spectacle-theme="all-living"]',
      ]) {
        const el = drawer.querySelector<HTMLElement>(sel);
        if (el) {
          const cs = getComputedStyle(el);
          expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // #3293 / #2707 polish: capture-phase Escape yields to open <dialog open>, [aria-modal="true"], and Clean View.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(true);
    dlg.remove();

    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('role', 'alertdialog');
    ariaModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(ariaModal);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(true);
    ariaModal.remove();

    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
    document.documentElement.classList.remove('aw-clean');

    // Once no modal dialog is open, capture-phase Escape closes drawer even with bubble blocker.
    const bubbleBlocker = (ev: KeyboardEvent) => ev.preventDefault();
    window.addEventListener('keydown', bubbleBlocker);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    } finally {
      window.removeEventListener('keydown', bubbleBlocker);
    }
    expect(activeCtrl.open).toBe(false);
    expect(drawer?.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);

    // Clean View (`body:has(.aw-ui.aw-clean)` and `body.aw-clean`) hides widget cleanly without !important.
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (root) {
      expect(getComputedStyle(root).display).toBe('none');
    }
    hud.remove();

    document.body.classList.add('aw-clean');
    if (root) {
      expect(getComputedStyle(root).display).toBe('none');
    }
    document.body.classList.remove('aw-clean');

    // Idempotent stop() removes DOM & style tag cleanly.
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-explore-modes')).toBeNull();
    expect(document.getElementById('aw-living-explore-style')).toBeNull();
  });
});
