import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';
import { WORLD_LAB_STYLE_ID } from './panel.ts';
import {
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_EVENT,
  type WorldLabApplyDetail,
  type WorldLabDetail,
} from './types.ts';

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

describe('world-lab panel', () => {
  it('stays dormant until activated, opens on Alt+Shift+0 with guards, switches presets/bands/generators, and launches', async () => {
    await page.viewport(1440, 900);
    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const copyText = vi.fn().mockResolvedValue(undefined);
    const { panel, ui } = mountFake({ exitPointerLock, releaseGameInput, copyText });
    const el = panel('world-lab');

    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).toBeNull();

    const detail: WorldLabDetail = {
      active: true,
      currentHref: 'https://arcward.app/w/brightwater?flags=world-lab',
      selection: { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' },
    };
    document.dispatchEvent(new CustomEvent(WORLD_LAB_EVENT, { detail }));
    expect(el.hidden).toBe(false);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).not.toBeNull();

    const openBtn = el.querySelector<HTMLButtonElement>('.aw-worldlab-open') as HTMLButtonElement;
    const dialog = el.querySelector<HTMLDialogElement>(
      'dialog.aw-worldlab-dialog',
    ) as HTMLDialogElement;
    expect(openBtn).not.toBeNull();
    expect(openBtn.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+0');
    expect(dialog.open).toBe(false);

    const openCs = getComputedStyle(openBtn);
    expect(contrastRatio(openCs.color, openCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

    // Legacy Alt+Shift+W must NOT open World Lab (moved to collision-free Alt+Shift+0).
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyW',
        key: 'W',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);

    // Clean View (via .aw-ui.aw-clean and html.aw-clean) blocks Alt+Shift+0.
    ui.toggleCleanView?.(true);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    ui.toggleCleanView?.(false);

    document.documentElement.classList.add('aw-clean');
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    // Non-native aria-modal dialog and IME keyCode 229 block Alt+Shift+0.
    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(ariaModal);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    ariaModal.remove();

    const imeKeyDown = new KeyboardEvent('keydown', {
      code: 'Digit0',
      key: '0',
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeKeyDown, 'keyCode', { value: 229 });
    document.dispatchEvent(imeKeyDown);
    expect(dialog.open).toBe(false);

    // Alt+Shift+0 opens modal dialog, exits pointer lock, and releases input.
    openBtn.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Open Ring disables cylinder band buttons and hides rotational physics readout initially.
    const band6Btn = dialog.querySelector<HTMLButtonElement>(
      'button[data-bands="6"]',
    ) as HTMLButtonElement;
    const physicsSection = dialog.querySelector<HTMLElement>(
      '[data-section="cylinder-physics"]',
    ) as HTMLElement;
    expect(band6Btn.disabled).toBe(true);
    expect(physicsSection.hidden).toBe(true);

    // All 26 pluggable world generators are selectable in the grouped <select> with style badges.
    const genOptions = [
      ...dialog.querySelectorAll<HTMLOptionElement>('.aw-worldlab-select option'),
    ].map((o) => o.value);
    expect(genOptions.length).toBeGreaterThanOrEqual(26);
    expect(genOptions).toEqual(
      expect.arrayContaining([
        'ring-v1',
        'oneill-habitat-v1',
        'oneill-banded-v1',
        'archipelago-v1',
        'canyon-rift-v1',
        'alpine-fjord-v1',
        'terraced-garden-v1',
        'volcanic-caldera-v1',
        'coral-atoll-v1',
        'desert-dunes-v1',
        'glacial-icecap-v1',
        'karst-towers-v1',
        'braided-delta-v1',
        'fist-of-god-v1',
        'mesa-buttes-v1',
        'basalt-columns-v1',
        'salt-flats-v1',
        'cloud-forest-v1',
        'badlands-hoodoos-v1',
        'glacial-lagoons-v1',
        'sea-stacks-v1',
        'limestone-cenotes-v1',
        'mangrove-deltas-v1',
        'obsidian-steppes-v1',
        'bioluminescent-fjords-v1',
        'redwood-calderas-v1',
      ]),
    );
    const optGroupLabels = [
      ...dialog.querySelectorAll<HTMLOptGroupElement>('.aw-worldlab-select optgroup'),
    ].map((g) => g.label);
    expect(optGroupLabels).toEqual(['Classic', "O'Neill Habitat", 'Biomes']);
    const totalShowcases = dialog.querySelectorAll('button.aw-worldlab-showcase').length;
    expect(totalShowcases).toBeGreaterThanOrEqual(26);
    expect(dialog.querySelectorAll('button.aw-worldlab-showcase-copy')).toHaveLength(
      totalShowcases,
    );

    // Showcase Category Filter (`All | Habitats | Oceans & Ice | Peaks & Canyons | Arid & Volcanic | Lush & Wetlands`) filters cards cleanly with WCAG AA contrast.
    const catFilterBtns = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-cat-filter'),
    ];
    expect(catFilterBtns.map((b) => b.dataset.showcaseCategory)).toEqual([
      'all',
      'habitats',
      'oceans-ice',
      'peaks-canyons',
      'arid-volcanic',
      'lush-wetlands',
    ]);
    const peaksFilter = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase-category="peaks-canyons"]',
    ) as HTMLButtonElement;
    const oceansFilter = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase-category="oceans-ice"]',
    ) as HTMLButtonElement;
    const aridFilter = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase-category="arid-volcanic"]',
    ) as HTMLButtonElement;
    const lushFilter = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase-category="lush-wetlands"]',
    ) as HTMLButtonElement;
    const allFilter = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase-category="all"]',
    ) as HTMLButtonElement;
    const showcaseCount = dialog.querySelector<HTMLElement>('[data-showcase-count]') as HTMLElement;
    expect(showcaseCount.getAttribute('aria-live')).toBe('polite');
    expect(showcaseCount.textContent).toBe(`${totalShowcases} showcases`);

    peaksFilter.click();
    expect(peaksFilter.getAttribute('aria-pressed')).toBe('true');
    expect(allFilter.getAttribute('aria-pressed')).toBe('false');
    const peaksFilterCs = getComputedStyle(peaksFilter);
    expect(
      contrastRatio(peaksFilterCs.color, peaksFilterCs.backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);
    const visiblePeaks = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-showcase'),
    ].filter((b) => !b.hidden);
    expect(visiblePeaks.map((b) => b.dataset.showcase)).toEqual([
      'glaciated-fjords',
      'red-rock-canyons',
      'karst-spires',
      'fist-of-god',
      'mesa-buttes',
    ]);
    expect(showcaseCount.textContent).toContain(`5 of ${totalShowcases}`);

    const mesaShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="mesa-buttes"]',
    ) as HTMLButtonElement;
    const genSelect = dialog.querySelector<HTMLSelectElement>(
      '.aw-worldlab-select',
    ) as HTMLSelectElement;
    const catBadge = dialog.querySelector<HTMLElement>('.aw-worldlab-cat-badge') as HTMLElement;
    mesaShowcase.click();
    expect(mesaShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('mesa-buttes-v1');
    expect(catBadge.textContent).toBe('Biomes');

    oceansFilter.click();
    const visibleOceans = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-showcase'),
    ].filter((b) => !b.hidden);
    expect(visibleOceans.map((b) => b.dataset.showcase)).toEqual([
      'volcanic-archipelago',
      'emerald-coral-atolls',
      'polar-icecap',
      'basalt-columns',
      'iceberg-glacial-lagoons',
      'sea-stack-headlands',
      'bioluminescent-fjords',
    ]);
    const seaStacksShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="sea-stack-headlands"]',
    ) as HTMLButtonElement;
    seaStacksShowcase.click();
    expect(seaStacksShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('sea-stacks-v1');
    const fjordsShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="bioluminescent-fjords"]',
    ) as HTMLButtonElement;
    fjordsShowcase.click();
    expect(fjordsShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('bioluminescent-fjords-v1');

    aridFilter.click();
    const visibleArid = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-showcase'),
    ].filter((b) => !b.hidden);
    expect(visibleArid.map((b) => b.dataset.showcase)).toEqual([
      'volcanic-calderas',
      'golden-dune-ergs',
      'salar-salt-flats',
      'painted-badlands-hoodoos',
      'obsidian-basalt-steppes',
    ]);
    const obsidianShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="obsidian-basalt-steppes"]',
    ) as HTMLButtonElement;
    obsidianShowcase.click();
    expect(genSelect.value).toBe('obsidian-steppes-v1');

    lushFilter.click();
    const visibleLush = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-showcase'),
    ].filter((b) => !b.hidden);
    expect(visibleLush.map((b) => b.dataset.showcase)).toEqual([
      'terraced-canals',
      'braided-delta',
      'tepui-cloud-forest',
      'turquoise-cenotes',
      'tidal-mangrove-deltas',
      'redwood-mist-calderas',
    ]);
    const cenotesShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="turquoise-cenotes"]',
    ) as HTMLButtonElement;
    cenotesShowcase.click();
    expect(genSelect.value).toBe('limestone-cenotes-v1');
    const mangroveShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="tidal-mangrove-deltas"]',
    ) as HTMLButtonElement;
    mangroveShowcase.click();
    expect(genSelect.value).toBe('mangrove-deltas-v1');
    const redwoodShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="redwood-mist-calderas"]',
    ) as HTMLButtonElement;
    redwoodShowcase.click();
    expect(redwoodShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('redwood-calderas-v1');

    allFilter.click();
    expect(showcaseCount.textContent).toBe(`${totalShowcases} showcases`);

    // Showcase Searchbox filters cards live, shows empty state on no matches, and Clear restores all 14.
    const showcaseSearch = dialog.querySelector<HTMLInputElement>(
      'input.aw-worldlab-search',
    ) as HTMLInputElement;
    const showcaseClearBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-action="clear-showcase-search"]',
    ) as HTMLButtonElement;
    const showcaseEmpty = dialog.querySelector<HTMLElement>(
      '[data-showcase-empty="true"]',
    ) as HTMLElement;
    expect(showcaseSearch.getAttribute('role')).toBe('searchbox');
    expect(showcaseClearBtn.hidden).toBe(true);
    expect(showcaseEmpty.hidden).toBe(true);
    expect(
      contrastRatio(
        getComputedStyle(showcaseSearch).color,
        getComputedStyle(showcaseSearch).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    showcaseSearch.value = 'fist';
    showcaseSearch.dispatchEvent(new Event('input', { bubbles: true }));
    expect(showcaseClearBtn.hidden).toBe(false);
    expect(showcaseEmpty.hidden).toBe(true);
    const visibleSearch = [
      ...dialog.querySelectorAll<HTMLButtonElement>('button.aw-worldlab-showcase'),
    ].filter((b) => !b.hidden);
    expect(visibleSearch.map((b) => b.dataset.showcase)).toEqual(['fist-of-god']);
    expect(showcaseCount.textContent).toContain(`1 of ${totalShowcases}`);

    // Per-card 1-click Copy Link button meets WCAG AA contrast and copies that card's shareable URL.
    const fistCopyBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-action="copy-showcase-link"][data-showcase-copy="fist-of-god"]',
    ) as HTMLButtonElement;
    const fistCopyCs = getComputedStyle(fistCopyBtn);
    expect(contrastRatio(fistCopyCs.color, fistCopyCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    const copyStatusEl = dialog.querySelector<HTMLElement>('[data-status="copy"]') as HTMLElement;
    fistCopyBtn.click();
    await vi.waitFor(
      () => {
        expect(copyText).toHaveBeenCalledTimes(1);
        expect(copyStatusEl.textContent).toContain('Copied Fist-of-God Spire link.');
      },
      { timeout: 3000 },
    );
    expect(copyText.mock.calls[0]?.[0]).toContain('gen=fist-of-god-v1');
    expect(copyText.mock.calls[0]?.[0]).toContain('living-explore');

    showcaseSearch.value = 'zzz-no-match';
    showcaseSearch.dispatchEvent(new Event('input', { bubbles: true }));
    expect(showcaseEmpty.hidden).toBe(false);
    expect(showcaseCount.textContent).toContain(`0 of ${totalShowcases}`);

    showcaseClearBtn.click();
    expect(showcaseSearch.value).toBe('');
    expect(showcaseClearBtn.hidden).toBe(true);
    expect(showcaseEmpty.hidden).toBe(true);
    expect(showcaseCount.textContent).toBe(`${totalShowcases} showcases`);

    // Open button clears top-center pills, and top-layer dialog stays full calc(100dvh - 36px) height
    // without shrinking by 328px when captions + toast are present.
    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.style.cssText =
      'position:fixed;top:64px;left:50%;transform:translateX(-50%);width:220px;height:36px;';
    const captions = document.createElement('div');
    captions.className = 'aw-p-audio-captions';
    const c1 = document.createElement('div');
    c1.className = 'aw-cap-pill';
    const c2 = document.createElement('div');
    c2.className = 'aw-cap-pill';
    captions.append(c1, c2);
    const toast = document.createElement('div');
    toast.className = 'aw-toast aw-show';
    document.body.append(oneillPill, captions, toast);
    const openRect = openBtn.getBoundingClientRect();
    const pillRect = oneillPill.getBoundingClientRect();
    const overlapsPill =
      openRect.left < pillRect.right &&
      openRect.right > pillRect.left &&
      openRect.top < pillRect.bottom &&
      openRect.bottom > pillRect.top;
    expect(overlapsPill).toBe(false);
    const dialogHeight = dialog.getBoundingClientRect().height;
    expect(dialogHeight).toBeLessThanOrEqual(900 - 35);
    expect(dialogHeight).toBeGreaterThanOrEqual(840);
    oneillPill.remove();
    captions.remove();
    toast.remove();

    // 1-Click Showcase Presets (incl. Golden Dune Ergs & Polar Icecap) pre-fill cleanly with WCAG 2.2 AA contrast.
    const dunesShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="golden-dune-ergs"]',
    ) as HTMLButtonElement;
    const icecapShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="polar-icecap"]',
    ) as HTMLButtonElement;
    expect(dunesShowcase).not.toBeNull();
    expect(icecapShowcase).not.toBeNull();
    dunesShowcase.click();
    expect(dunesShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('desert-dunes-v1');
    expect(catBadge.textContent).toBe('Biomes');

    icecapShowcase.click();
    expect(icecapShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(dunesShowcase.getAttribute('aria-pressed')).toBe('false');
    expect(genSelect.value).toBe('glacial-icecap-v1');

    const atollShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="emerald-coral-atolls"]',
    ) as HTMLButtonElement;
    expect(atollShowcase).not.toBeNull();
    const scCs = getComputedStyle(atollShowcase);
    expect(contrastRatio(scCs.color, scCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    atollShowcase.click();
    expect(atollShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(genSelect.value).toBe('coral-atoll-v1');
    expect(catBadge.textContent).toBe('Biomes');

    // Selecting volcanic-caldera-v1 via showcase updates generator & keeps Biomes badge.
    const calderaShowcase = dialog.querySelector<HTMLButtonElement>(
      'button[data-showcase="volcanic-calderas"]',
    ) as HTMLButtonElement;
    calderaShowcase.click();
    expect(calderaShowcase.getAttribute('aria-pressed')).toBe('true');
    expect(atollShowcase.getAttribute('aria-pressed')).toBe('false');
    expect(genSelect.value).toBe('volcanic-caldera-v1');
    expect(catBadge.textContent).toBe('Biomes');
    expect(
      contrastRatio(getComputedStyle(catBadge).color, getComputedStyle(catBadge).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);

    // 1-click Island Three · Banded preset selects ends=caps, bands=6, oneill-banded-v1 & shows physics!
    const bandedBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-preset="island-three-banded"]',
    ) as HTMLButtonElement;
    bandedBtn.click();
    expect(catBadge.textContent).toBe("O'Neill Habitat");
    expect(band6Btn.disabled).toBe(false);
    expect(band6Btn.getAttribute('aria-pressed')).toBe('true');
    expect(physicsSection.hidden).toBe(false);
    expect(physicsSection.querySelector('[data-metric="gravity"]')?.textContent).toBe('1.00 g');
    expect(physicsSection.querySelector('[data-metric="diameter"]')?.textContent).toBe('6.4 km');
    expect(physicsSection.querySelector('[data-metric="zero-g"]')?.textContent).toBe('3.20 km');

    // "Launch with Living Explore" switch defaults to ON (aria-checked="true") and adds living-explore to URL.
    const livingSwitch = dialog.querySelector<HTMLButtonElement>(
      'button[data-action="toggle-living-explore"]',
    ) as HTMLButtonElement;
    expect(livingSwitch.getAttribute('role')).toBe('switch');
    expect(livingSwitch.getAttribute('aria-checked')).toBe('true');

    // WCAG 2.2 AA contrast on cylinder physics readout.
    const physicsBox = physicsSection.querySelector<HTMLElement>(
      '.aw-worldlab-physics',
    ) as HTMLElement;
    const metricVal = physicsSection.querySelector<HTMLElement>(
      '[data-metric="gravity"]',
    ) as HTMLElement;
    expect(
      contrastRatio(
        getComputedStyle(metricVal).color,
        getComputedStyle(physicsBox).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const urlPreview = dialog.querySelector<HTMLElement>('.aw-worldlab-url') as HTMLElement;
    expect(urlPreview.textContent).toContain('ends=caps');
    expect(urlPreview.textContent).toContain('bands=6');
    expect(urlPreview.textContent).toContain('gen=oneill-banded-v1');
    expect(urlPreview.textContent).toContain('oneill-cylinder');
    expect(urlPreview.textContent).toContain('living-explore');

    // 1-click Copy Shareable World Link updates aria-live="polite" status & copies full link.
    const copyBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-action="copy-link"]',
    ) as HTMLButtonElement;
    const copyStatus = dialog.querySelector<HTMLElement>('[data-status="copy"]') as HTMLElement;
    expect(copyStatus.getAttribute('aria-live')).toBe('polite');
    const prevCopyCalls = copyText.mock.calls.length;
    copyBtn.click();
    await vi.waitFor(
      () => {
        expect(copyText).toHaveBeenCalledTimes(prevCopyCalls + 1);
        expect(copyStatus.textContent).toContain('Copied');
      },
      { timeout: 3000 },
    );
    expect(copyText.mock.calls.at(-1)?.[0]).toContain('living-explore');

    // Toggling Living Explore OFF removes living-explore from preview, then back ON restores it.
    livingSwitch.click();
    expect(livingSwitch.getAttribute('aria-checked')).toBe('false');
    expect(urlPreview.textContent).not.toContain('living-explore');
    livingSwitch.click();
    expect(livingSwitch.getAttribute('aria-checked')).toBe('true');
    expect(urlPreview.textContent).toContain('living-explore');

    // Seed input + 1-click "Randomize Seed" button roll a fresh slug, announce via aria-live, and respect WCAG AA.
    const seedInput = dialog.querySelector<HTMLInputElement>(
      '.aw-worldlab-seed-input',
    ) as HTMLInputElement;
    const rollBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-action="randomize-seed"]',
    ) as HTMLButtonElement;
    expect(seedInput.value).toBe('brightwater');
    expect(
      contrastRatio(getComputedStyle(seedInput).color, getComputedStyle(seedInput).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(getComputedStyle(rollBtn).color, getComputedStyle(rollBtn).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);

    rollBtn.click();
    const rolledSeed = seedInput.value;
    expect(rolledSeed).toMatch(/^[a-z]+-[a-z]+$/);
    expect(rolledSeed).not.toBe('brightwater');
    expect(urlPreview.textContent).toContain(`/w/${rolledSeed}?`);
    expect(copyStatus.textContent).toContain(rolledSeed);

    // Resetting seed input back to active ring restores clean base URL for downstream launch test.
    seedInput.value = 'brightwater';
    seedInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(urlPreview.textContent).toContain('/w/brightwater?');

    // Capture-phase Escape inside <select class="aw-worldlab-select"> must NOT close the dialog.
    genSelect.focus();
    genSelect.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(true);

    // Capture-phase Escape on a non-editable control closes dialog cleanly and restores focus.
    bandedBtn.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(openBtn);

    // Re-open via trigger button; native dialog.close() syncs aria-expanded and restores focus via 'close' event.
    openBtn.click();
    expect(dialog.open).toBe(true);
    expect(openBtn.getAttribute('aria-expanded')).toBe('true');
    dialog.close();
    await vi.waitFor(
      () => {
        expect(openBtn.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(openBtn);
      },
      { timeout: 3000 },
    );

    // Re-open via trigger button and launch.
    openBtn.click();
    expect(dialog.open).toBe(true);

    // Launch dispatches WORLD_LAB_APPLY_EVENT, closes dialog, and restores focus.
    const applied: WorldLabApplyDetail[] = [];
    const onApply = (e: Event) => applied.push((e as CustomEvent<WorldLabApplyDetail>).detail);
    document.addEventListener(WORLD_LAB_APPLY_EVENT, onApply);
    try {
      dialog.querySelector<HTMLButtonElement>('button[data-action="launch"]')?.click();
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);
      expect(applied).toHaveLength(1);
      expect(applied[0]?.selection).toEqual({
        preset: 'island-three-banded',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
        livingExplore: true,
      });
      expect(applied[0]?.url).toContain('/w/brightwater?');
      expect(applied[0]?.url).toContain('ends=caps');
      expect(applied[0]?.url).toContain('bands=6');
      expect(applied[0]?.url).toContain('living-explore');
    } finally {
      document.removeEventListener(WORLD_LAB_APPLY_EVENT, onApply);
    }

    // Verify #3075 forced-colors CSSOM rules parse cleanly in Chromium with matching specificity.
    const styleEl = document.getElementById(WORLD_LAB_STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const fcRule = [...(styleEl?.sheet?.cssRules ?? [])].find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCssText = [...(fcRule?.cssRules ?? [])].map((r) => r.cssText).join('\n');
    expect(fcCssText).toContain('button.aw-worldlab-open:hover:not(:disabled)');
    expect(fcCssText).toContain('button.aw-worldlab-showcase-copy:hover');
    expect(fcCssText).toContain('button.aw-worldlab-band:disabled');
    expect(fcCssText).toContain('.aw-worldlab-search::placeholder');
    expect(fcCssText).toContain(':focus-visible');

    // Deactivating clears DOM & removes ref-counted style cleanly.
    document.dispatchEvent(new CustomEvent(WORLD_LAB_EVENT, { detail: { active: false } }));
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).toBeNull();
  });

  it('keeps dialog.aw-worldlab-dialog full calc(100dvh - 36px) height at 844x390 landscape even with captions, toast, and banners', async () => {
    await page.viewport(844, 390);
    const extras: HTMLElement[] = [];
    const { panel, root, ui } = mountFake();
    try {
      const toastEl = root.querySelector<HTMLElement>('.aw-toast');
      if (toastEl) {
        toastEl.textContent = 'Preset loaded';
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
        const extra = document.createElement('div');
        extra.className = cls;
        document.body.append(extra);
        extras.push(extra);
      }

      document.dispatchEvent(
        new CustomEvent<WorldLabDetail>(WORLD_LAB_EVENT, {
          detail: {
            active: true,
            open: true,
            currentHref: 'https://arcward.app/w/brightwater?flags=world-lab',
            selection: { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' },
          },
        }),
      );

      const dialog = panel('world-lab').querySelector<HTMLDialogElement>(
        'dialog.aw-worldlab-dialog',
      );
      expect(dialog?.open).toBe(true);
      expect(getComputedStyle(dialog as Element).maxHeight).toBe('354px');
      const rect = dialog?.getBoundingClientRect();
      expect(Math.round(rect?.height ?? 0)).toBeGreaterThanOrEqual(340);
    } finally {
      ui.destroy();
      for (const extra of extras) extra.remove();
      await page.viewport(1280, 720);
    }
  });
});
