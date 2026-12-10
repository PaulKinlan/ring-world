// Real Chromium DOM, privacy-consent, retry, form & accessibility test for `?flags=shared-directory`.
import { ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachSharedDirectory, type SharedDirectoryController } from './boot.ts';
import { JOIN_WORLD_FLAGS, SHARED_DIRECTORY_FLAG, SHARED_DIRECTORY_HOTKEY_CODE } from './model.ts';

const active: SharedDirectoryController[] = [];

function parseRgba(raw: string): [number, number, number, number] {
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const ch = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const [br, bg, bb, ba] = parseRgba(bgCss);
  const bgRgb: [number, number, number] = [
    br * ba + 10 * (1 - ba),
    bg * ba + 16 * (1 - ba),
    bb * ba + 28 * (1 - ba),
  ];
  const [fr, fg, fb, fa] = parseRgba(fgCss);
  const fgRgb: [number, number, number] = [
    fr * fa + bgRgb[0] * (1 - fa),
    fg * fa + bgRgb[1] * (1 - fa),
    fb * fa + bgRgb[2] * (1 - fa),
  ];
  const l1 = relLuminance(fgRgb);
  const l2 = relLuminance(bgRgb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

afterEach(() => {
  while (active.length > 0) active.pop()?.stop();
  document.querySelectorAll('.aw-ui, .aw-oneill-pill, .aw-first-light').forEach((el) => {
    el.remove();
  });
  document.getElementById('aw-sd-yield-fixture-style')?.remove();
});

function makeApp(): App {
  return {
    spec: ringSpecFromSeed(77n, 'small').spec,
    flags: [SHARED_DIRECTORY_FLAG],
    exitPointerLock: vi.fn(),
  } as unknown as App;
}

describe('shared-directory Chromium modal, privacy consent & teardown (?flags=shared-directory)', () => {
  it('enforces /r/ consent before fetching, renders cards + AI badge, handles 503 retry, custom world form, Escape, .aw-clean & stop()', async () => {
    let callCount = 0;
    const fetchFn = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          worlds: [
            {
              ringKey: 'solstice-bay',
              worldOpCount: 24,
              editOpCount: 9,
              regionCount: 3,
              lastActivityMs: 1_700_000_000_000,
              hasAgentActivity: true,
            },
            {
              ringKey: 'island-three-banded',
              ends: 'caps',
              bands: 6,
              generator: 'oneill-banded-v1',
              worldOpCount: 11,
              editOpCount: 4,
              regionCount: 2,
              lastActivityMs: 1_699_999_000_000,
              hasAgentActivity: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const navigated: string[] = [];
    const copied: string[] = [];
    const ctrl = attachSharedDirectory(makeApp(), {
      doc: document,
      win: window,
      pathname: '/r/private-ring',
      fetchFn,
      nowMs: () => 1_700_000_120_000,
      navigate: (url) => navigated.push(url),
      copyText: async (text) => {
        copied.push(text);
      },
    });
    active.push(ctrl);

    const host = document.querySelector<HTMLElement>('.aw-sd-host[data-panel="shared-directory"]');
    if (!host) throw new Error('expected shared-directory host');
    expect(document.getElementById('aw-shared-directory-styles')).not.toBeNull();
    expect(getComputedStyle(host).top).toBe('60px');
    const hostRect = host.getBoundingClientRect();
    expect(Math.abs((hostRect.left + hostRect.right) / 2 - window.innerWidth / 2)).toBeLessThan(2);
    expect(fetchFn).not.toHaveBeenCalled();

    // Open via Alt+Shift+7 -> still 0 network fetches on /r/ until user clicks Browse Live Worlds!
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();

    const browseBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Browse Live Worlds',
    );
    browseBtn?.click();
    await vi.waitFor(() => expect(ctrl.loadState).toBe('error'));

    // Click Retry -> succeeds and renders cards with habitat/generator/AI badges, filter chips & Copy MCP Join CLI.
    const retryBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Retry',
    );
    retryBtn?.click();
    await vi.waitFor(() => expect(ctrl.loadState).toBe('loaded'));
    expect(host.querySelector('.aw-sd-agent-badge')?.textContent).toBe('AI Explorers Active');
    expect(host.querySelectorAll('.aw-sd-card')).toHaveLength(2);
    expect(host.querySelector('[data-habitat="Island Three"]')?.textContent).toBe('Island Three');
    expect(host.querySelector('[data-generator="oneill-banded-v1"]')?.textContent).toBe(
      "O'Neill Island Three",
    );

    const joinLink = host.querySelector<HTMLAnchorElement>('.aw-sd-join');
    expect(joinLink?.getAttribute('href')).toBe(`/w/solstice-bay?flags=${JOIN_WORLD_FLAGS}`);
    joinLink?.click();
    expect(navigated).toEqual([`/w/solstice-bay?flags=${JOIN_WORLD_FLAGS}`]);

    // Filter chips (`O'Neill Cylinders`) + live aria-live result count + WCAG AA contrast.
    const oneillFilter = host.querySelector<HTMLButtonElement>(
      'button[data-sd-filter="oneill-cylinders"]',
    );
    const allFilter = host.querySelector<HTMLButtonElement>('button[data-sd-filter="all"]');
    const resultCount = host.querySelector<HTMLElement>('[data-sd-result-count]');
    expect(resultCount?.getAttribute('aria-live')).toBe('polite');
    oneillFilter?.click();
    expect(oneillFilter?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('.aw-sd-card')).toHaveLength(1);
    expect(resultCount?.textContent).toBe('1 of 2 worlds');
    if (oneillFilter) {
      const fCs = getComputedStyle(oneillFilter);
      expect(contrastRatio(fCs.color, fCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // 1-click Copy MCP Join CLI button copies safe command & meets WCAG AA contrast.
    const copyMcpBtn = host.querySelector<HTMLButtonElement>(
      'button[data-action="copy-mcp-join"][data-ring="island-three-banded"]',
    );
    const copyStatus = host.querySelector<HTMLElement>('[data-sd-copy-status]');
    expect(copyMcpBtn).not.toBeNull();
    if (copyMcpBtn) {
      const cCs = getComputedStyle(copyMcpBtn);
      expect(contrastRatio(cCs.color, cCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    copyMcpBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('node tools/mcp-explorer/src/cli.ts explore --url ');
    expect(copied[0]).toContain('--ring island-three-banded --world-mode shared');
    expect(copyStatus?.textContent).toContain('island-three-banded');

    // Search filter with zero matches shows Reset Filters button; clicking restores full list.
    const searchEl = host.querySelector<HTMLInputElement>('.aw-sd-search-input');
    if (searchEl) {
      searchEl.value = 'no-such-world-zzz';
      searchEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(host.querySelectorAll('.aw-sd-card')).toHaveLength(0);
    host.querySelector<HTMLButtonElement>('button[data-action="reset-filters"]')?.click();
    expect(allFilter?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('.aw-sd-card')).toHaveLength(2);

    // Start a New Shared World form validates and navigates cleanly.
    const input = host.querySelector<HTMLInputElement>('.aw-sd-input');
    const form = host.querySelector<HTMLFormElement>('.aw-sd-form');
    if (!input || !form) throw new Error('expected new-world form');
    input.value = 'Emerald Arch';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(navigated.at(-1)).toBe(`/w/emerald-arch?flags=${JOIN_WORLD_FLAGS}`);

    // Capture-phase Escape closes modal cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);

    // Clean View hides host via CSS.
    const clean = document.createElement('div');
    clean.className = 'aw-ui aw-clean';
    document.body.appendChild(clean);
    expect(getComputedStyle(host).display).toBe('none');
    clean.remove();

    // Idempotent stop() removes DOM & ref-counted <style>.
    ctrl.stop();
    expect(document.querySelector('.aw-sd-host')).toBeNull();
    expect(document.getElementById('aw-shared-directory-styles')).toBeNull();
  });

  it('yields .aw-sd-host cleanly below .aw-oneill-pill and .aw-first-light with 0 bounding-box overlap (#3087)', () => {
    const fixtureStyle = document.createElement('style');
    fixtureStyle.id = 'aw-sd-yield-fixture-style';
    fixtureStyle.textContent = `
      .aw-oneill-pill {
        position: fixed;
        top: 64px;
        left: 50%;
        transform: translateX(-50%);
        width: 220px;
        height: 36px;
      }
      .aw-first-light {
        position: fixed;
        top: 64px;
        left: 50%;
        transform: translateX(-50%);
        width: 220px;
        height: 38px;
      }
      body:has(.aw-oneill-pill:not([hidden])) .aw-first-light {
        top: 108px;
      }
    `;
    document.head.appendChild(fixtureStyle);

    const ctrl = attachSharedDirectory(makeApp(), {
      doc: document,
      win: window,
      pathname: '/r/private-ring',
    });
    active.push(ctrl);

    const host = document.querySelector<HTMLElement>('.aw-sd-host[data-panel="shared-directory"]');
    if (!host) throw new Error('expected shared-directory host');

    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    // 1. Standalone: top 60px.
    expect(getComputedStyle(host).top).toBe('60px');

    // 2. Visible .aw-oneill-pill: yields to 108px with 0 overlap.
    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.textContent = "O'Neill Banded";
    document.body.appendChild(oneillPill);

    expect(getComputedStyle(host).top).toBe('108px');
    expect(overlaps(host.getBoundingClientRect(), oneillPill.getBoundingClientRect())).toBe(false);
    expect(host.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      oneillPill.getBoundingClientRect().bottom + 4,
    );

    // 3. Hidden .aw-oneill-pill restores to 60px.
    oneillPill.hidden = true;
    expect(getComputedStyle(host).top).toBe('60px');

    // 4. Visible .aw-first-light alone: yields to 108px with 0 overlap.
    const firstLight = document.createElement('div');
    firstLight.className = 'aw-first-light';
    firstLight.textContent = 'First Light';
    document.body.appendChild(firstLight);

    expect(getComputedStyle(host).top).toBe('108px');
    expect(overlaps(host.getBoundingClientRect(), firstLight.getBoundingClientRect())).toBe(false);
    expect(host.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      firstLight.getBoundingClientRect().bottom + 4,
    );

    // 5. Both .aw-oneill-pill and .aw-first-light visible: yields to 152px with 0 overlap against both.
    oneillPill.hidden = false;
    expect(getComputedStyle(host).top).toBe('152px');
    expect(overlaps(host.getBoundingClientRect(), oneillPill.getBoundingClientRect())).toBe(false);
    expect(overlaps(host.getBoundingClientRect(), firstLight.getBoundingClientRect())).toBe(false);
    expect(host.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      firstLight.getBoundingClientRect().bottom + 4,
    );

    // 6. Removing both restores to 60px cleanly.
    oneillPill.remove();
    firstLight.remove();
    fixtureStyle.remove();
    expect(getComputedStyle(host).top).toBe('60px');

    // 7. Forced Colors Mode CSSOM covers (0,2,0) :hover/:focus-visible, ButtonFace/Highlight/Field/GrayText.
    const sdStyle = document.getElementById(
      'aw-shared-directory-styles',
    ) as HTMLStyleElement | null;
    expect(sdStyle?.sheet).not.toBeNull();
    const fcRule = Array.from(sdStyle?.sheet?.cssRules ?? []).find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCss = (fcRule?.cssText ?? '').toLowerCase();
    expect(fcCss).toContain('.aw-sd-pill:hover');
    expect(fcCss).toContain('.aw-sd-btn:hover');
    expect(fcCss).toContain('.aw-sd-copy-mcp:hover');
    expect(fcCss).toContain(':focus-visible');
    expect(fcCss).toContain('buttonface');
    expect(fcCss).toContain('buttontext');
    expect(fcCss).toContain('highlight');
    expect(fcCss).toContain('fieldtext');
    expect(fcCss).toContain('graytext');
    expect(fcCss).toContain('forced-color-adjust');
  });

  it('v3: clears wide bare-/ Share/Help/Options/Live Presence with 0 px overlap at 1440x900, clamps dialog with 0 horizontal overflow on 390x844 mobile, and hides dialog on body.aw-clean', async () => {
    await page.viewport(1440, 900);
    const ctrl = attachSharedDirectory(makeApp(), {
      doc: document,
      win: window,
      pathname: '/r/private-ring',
    });
    active.push(ctrl);

    const host = document.querySelector<HTMLElement>('.aw-sd-host[data-panel="shared-directory"]');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-sd-dialog');
    expect(host).toBeTruthy();
    expect(dialog).toBeTruthy();
    if (!host || !dialog) return;

    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    // Co-mounted .aw-live-presence (top-center 60px) yields .aw-sd-host cleanly to 108px with 0 px overlap
    // and clears wide 340px Share + ? Help + Options + Compass at 1440x900.
    const stubs: HTMLElement[] = [];
    const addStub = (cls: string, css: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.cssText = css;
      document.body.appendChild(el);
      stubs.push(el);
      return el;
    };
    const livePresence = addStub(
      'aw-live-presence',
      'position:fixed;top:60px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
    );
    const wideShare = addStub(
      'aw-panel aw-p-share',
      'position:fixed;top:12px;right:12px;width:340px;height:38px;',
    );
    const helpBtn = addStub(
      'aw-panel aw-p-help',
      'position:fixed;top:58px;right:12px;width:84px;height:36px;',
    );
    const optBtn = addStub(
      'aw-panel aw-p-options',
      'position:fixed;top:102px;right:12px;width:96px;height:36px;',
    );
    const compass = addStub(
      'aw-panel aw-p-compass',
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;',
    );

    try {
      expect(getComputedStyle(host).top).toBe('108px');
      const hr = host.getBoundingClientRect();
      for (const peer of [livePresence, wideShare, helpBtn, optBtn, compass]) {
        expect(overlaps(hr, peer.getBoundingClientRect())).toBe(false);
      }

      // Stacking .aw-oneill-pill + .aw-live-presence yields to 152px; all 3 (+ .aw-first-light) yield to 196px.
      const oneillPill = addStub(
        'aw-oneill-pill',
        'position:fixed;top:108px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
      );
      expect(getComputedStyle(host).top).toBe('152px');
      expect(overlaps(host.getBoundingClientRect(), oneillPill.getBoundingClientRect())).toBe(
        false,
      );
      const firstLight = addStub(
        'aw-first-light',
        'position:fixed;top:152px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
      );
      expect(getComputedStyle(host).top).toBe('196px');
      expect(overlaps(host.getBoundingClientRect(), firstLight.getBoundingClientRect())).toBe(
        false,
      );
      oneillPill.hidden = true;
      firstLight.hidden = true;

      // Open dialog on 390x844 mobile: box-sizing: border-box + mobile clamp -> strictly within 8..382px (0 overflow).
      await page.viewport(390, 844);
      ctrl.setOpen(true);
      expect(dialog.open).toBe(true);
      const dr = dialog.getBoundingClientRect();
      expect(dr.width).toBeGreaterThan(280);
      expect(dr.left).toBeGreaterThanOrEqual(8);
      expect(dr.right).toBeLessThanOrEqual(382);
      expect(dr.top).toBeGreaterThanOrEqual(0);
      expect(dr.bottom).toBeLessThanOrEqual(844);

      // body.aw-clean hides BOTH host and open dialog cleanly.
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(host).display).toBe('none');
      expect(getComputedStyle(dialog).display).toBe('none');
      document.body.classList.remove('aw-clean');
    } finally {
      for (const el of stubs) el.remove();
      document.body.classList.remove('aw-clean');
      await page.viewport(1440, 900);
    }
  });
});
