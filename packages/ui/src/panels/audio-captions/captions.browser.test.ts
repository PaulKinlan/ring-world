import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { inThumbZone, overlaps } from '../../mobile-layout.ts';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import {
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  CAPTION_BUILDING_ENCLOSURE_EVENT,
  CAPTION_CRAFT_ENVELOPE_EVENT,
  CAPTION_GEAR_BEACON_EVENT,
  CAPTION_TRANSIT_RELAY_EVENT,
} from './captions.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
  };
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(css: string): Rgba | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/.exec(css);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}

function relLuminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function effectiveBackground(el: HTMLElement, backdrop: Rgba): Rgba {
  const chain: Rgba[] = [];
  let cur: HTMLElement | null = el;
  while (cur && !cur.classList.contains('aw-ui')) {
    const bg = parseColor(getComputedStyle(cur).backgroundColor);
    if (bg && bg.a > 0) chain.push(bg);
    cur = cur.parentElement;
  }
  let acc = backdrop;
  for (let i = chain.length - 1; i >= 0; i--) {
    const layer = chain[i];
    if (layer) acc = composite(layer, acc);
  }
  return acc;
}

describe('audio-captions panel accessibility and budget (#178)', () => {
  it('stays completely dormant (zero DOM nodes) unless audio-soundscape flag or cue event is active', () => {
    const { panel, ui } = mountFake({
      initial: fakeState(),
    });
    const el = panel('audio-captions');
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');
    ui.destroy();
  });

  it('meets WCAG 2.2 AA contrast, polite ARIA live region, toggle persistence, reduced motion, CLS=0, and < 0.2 ms update budget', async () => {
    const storage = memoryStorage();
    const { panel, root, ui } = mountFake({
      storage,
      initial: fakeState({
        address: { ring: 'r', overrides: {}, flags: ['audio-soundscape'] },
      }),
    });
    const el = panel('audio-captions');
    const toggle = el.querySelector<HTMLButtonElement>('.aw-cap-toggle');
    const live = el.querySelector<HTMLElement>('[role="status"]');
    expect(toggle).not.toBeNull();
    expect(live).not.toBeNull();
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.getAttribute('aria-atomic')).toBe('false');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');

    // Measure zero-reflow positional stability & < 0.2 ms DOM update time across rapid cues.
    const modePanel = panel('mode');
    const beforeModeRect = modePanel.getBoundingClientRect();
    const beforeRect = el.getBoundingClientRect();
    const N = 60;
    let cueSeq = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          const step = cueSeq++;
          document.dispatchEvent(
            new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
              detail: {
                kind: step % 2 === 0 ? 'rim-shear' : 'cave-drips',
                label: step % 2 === 0 ? 'Rim-wall shear' : 'Water drips echoing',
                direction: step % 2 === 0 ? 'left' : 'right',
                tsMs: 10_000 + step * 500,
              },
            }),
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / N;
    const normMs = m.normalisedMs / N;
    console.info(
      `[audio-captions bench] DOM cue update: raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget < 0.20 ms)`,
    );
    // Real budget: < 0.2 ms; CI guard at 10x = 2.0 ms per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(2.0);

    const pills = [...el.querySelectorAll<HTMLElement>('.aw-cap-pill')].filter((p) => !p.hidden);
    expect(pills).toHaveLength(2);
    expect(el.textContent).toContain('Rim-wall shear');
    expect(el.textContent).toContain('Water drips echoing');

    const afterRect = el.getBoundingClientRect();
    const afterModeRect = modePanel.getBoundingClientRect();
    expect(afterRect.bottom).toBe(beforeRect.bottom);
    expect(afterRect.left).toBe(beforeRect.left);
    expect(afterModeRect.top).toBe(beforeModeRect.top);
    expect(afterModeRect.left).toBe(beforeModeRect.left);

    if (!toggle || !live) throw new Error('expected caption controls');

    // WCAG 2.2 AA contrast (>= 4.5:1) over both worst-case pure white and pure black backdrops.
    const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
    for (const node of [toggle, ...pills]) {
      const fg = parseColor(getComputedStyle(node).color);
      if (!fg) throw new Error(`missing computed color on ${node.outerHTML}`);
      expect(contrastRatio(fg, effectiveBackground(node, WHITE))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(fg, effectiveBackground(node, BLACK))).toBeGreaterThanOrEqual(4.5);
    }

    // Target size >= 24x24 (WCAG 2.5.8).
    const btnRect = toggle.getBoundingClientRect();
    expect(btnRect.width).toBeGreaterThanOrEqual(24);
    expect(btnRect.height).toBeGreaterThanOrEqual(24);

    // Reduced-motion style rule declared cleanly inside panel CSS.
    const styleText = el.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('transition: none');

    // Toggle disables captions and persists state cleanly.
    toggle.click();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(storage.getItem(AUDIO_CAPTIONS_STORAGE_KEY)).toBe('off');
    expect(
      [...el.querySelectorAll<HTMLElement>('.aw-cap-pill')].filter((p) => !p.hidden),
    ).toHaveLength(0);

    // Clean unmount.
    expect(root.contains(el)).toBe(true);
    ui.destroy();
  });

  it('mounts accessible Sound mute + Captions toggles via core soundscape activation and persists mute cleanly (#10443)', () => {
    const storage = memoryStorage();
    storage.setItem(AUDIO_MUTE_STORAGE_KEY, 'muted');
    const { panel, ui } = mountFake({
      storage,
      initial: fakeState({
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      }),
    });
    const el = panel('audio-captions');
    expect(el.childElementCount).toBe(0);

    // Core default-on audio-soundscape activates the HUD via custom event even when flags=[] in URL.
    document.dispatchEvent(
      new CustomEvent(AUDIO_SOUNDSCAPE_STATE_EVENT, { detail: { active: true } }),
    );
    const muteBtn = el.querySelector<HTMLButtonElement>('.aw-cap-mute');
    const toggleBtn = el.querySelector<HTMLButtonElement>('.aw-cap-toggle');
    expect(muteBtn).not.toBeNull();
    expect(toggleBtn).not.toBeNull();
    expect(muteBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(muteBtn?.textContent).toBe('Sound: Muted');

    // WCAG 2.2 AA contrast & target size >= 24x24 over both white and black backdrops.
    if (!muteBtn) throw new Error('expected mute button');
    const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
    const fg = parseColor(getComputedStyle(muteBtn).color);
    if (!fg) throw new Error('expected computed color on mute button');
    expect(contrastRatio(fg, effectiveBackground(muteBtn, WHITE))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, effectiveBackground(muteBtn, BLACK))).toBeGreaterThanOrEqual(4.5);
    const muteRect = muteBtn.getBoundingClientRect();
    expect(muteRect.width).toBeGreaterThanOrEqual(24);
    expect(muteRect.height).toBeGreaterThanOrEqual(24);

    // Clicking mute toggles back to Sound: On, persists, and emits AUDIO_MUTE_CHANGE_EVENT.
    const events: boolean[] = [];
    const onMuteEv = (e: Event) => {
      events.push(Boolean((e as CustomEvent<{ muted?: boolean }>).detail?.muted));
    };
    document.addEventListener(AUDIO_MUTE_CHANGE_EVENT, onMuteEv);
    try {
      muteBtn.click();
      expect(muteBtn.getAttribute('aria-pressed')).toBe('false');
      expect(muteBtn.textContent).toBe('Sound: On');
      expect(storage.getItem(AUDIO_MUTE_STORAGE_KEY)).toBe('on');
      expect(events).toEqual([false]);
    } finally {
      document.removeEventListener(AUDIO_MUTE_CHANGE_EVENT, onMuteEv);
      document.documentElement.removeAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
      ui.destroy();
    }
  });

  it('hydrates from AUDIO_SOUNDSCAPE_ACTIVE_ATTR when soundscape boots before UI panel (#10443)', () => {
    const storage = memoryStorage();
    document.documentElement.setAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR, 'on');
    const { panel, ui } = mountFake({
      storage,
      initial: fakeState({
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      }),
    });
    try {
      const el = panel('audio-captions');
      expect(el.querySelector('.aw-cap-mute')).not.toBeNull();
      expect(el.querySelector('.aw-cap-toggle')).not.toBeNull();
    } finally {
      document.documentElement.removeAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
      ui.destroy();
    }
  });

  it('bridges M4/M5/M6 cross-feature events into transition-only WCAG caption pills with doc->win dedup and forced-colors parity', () => {
    const storage = memoryStorage();
    const state = fakeState({
      address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
    });
    const { panel, ui } = mountFake({ initial: state, storage });
    const el = panel('audio-captions');

    // Bubble-deduplicated M5 shelter hearth + M5 beacon events render cleanly in DOM.
    document.dispatchEvent(
      new CustomEvent(CAPTION_BUILDING_ENCLOSURE_EVENT, {
        bubbles: true,
        detail: { enclosure: 0.9, hearthWarmth: 0.85, dominantMaterial: 'timber' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(CAPTION_GEAR_BEACON_EVENT, {
        bubbles: true,
        detail: { active: true },
      }),
    );
    expect(el.textContent).toContain('Shelter hearth crackling — exterior wind muffled');
    expect(el.textContent).toContain('Shelter beacon pulsing');

    // M4/M5 transit relay online + M6 craft vacuum boundary captions.
    document.dispatchEvent(
      new CustomEvent(CAPTION_TRANSIT_RELAY_EVENT, {
        bubbles: true,
        detail: { stage: 'online', stationId: 'rim-north' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(CAPTION_CRAFT_ENVELOPE_EVENT, {
        bubbles: true,
        detail: { aeroAuthority: 0.01, rcsAuthority: 0.99, orbitalHandoffReady: true },
      }),
    );
    expect(el.textContent).toContain('Transit relay chime online');
    expect(el.textContent).toContain('Vacuum boundary reached — exterior silent');

    // Forced-colors button rules present in panel CSS.
    const styleText = el.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('background: ButtonFace;');
    expect(styleText).toContain('color: ButtonText;');
    expect(styleText).toContain('outline: 2px solid Highlight;');

    ui.destroy();
  });

  it('stays inside the middle third and clear of phone thumb zones across landscape and portrait (#3807)', async () => {
    const viewports: readonly (readonly [number, number])[] = [
      [844, 390],
      [740, 360],
      [390, 844],
    ];
    try {
      for (const [w, h] of viewports) {
        await page.viewport(w, h);
        const { panel, root, ui } = mountFake({
          storage: memoryStorage(),
          initial: fakeState({
            address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
          }),
        });
        root.querySelector('.aw-ui')?.classList.add('aw-phone');
        document.dispatchEvent(
          new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
            detail: {
              kind: 'rim-shear',
              label: 'Rim-wall shear echoing across the canyon',
              direction: 'left',
              tsMs: 12_000,
            },
          }),
        );
        const el = panel('audio-captions');
        const boxes = [el, ...el.querySelectorAll<HTMLElement>('*')].filter((node) => {
          const cs = getComputedStyle(node);
          return !node.hidden && cs.display !== 'none' && cs.visibility !== 'hidden';
        });
        expect(boxes.length).toBeGreaterThan(2);
        for (const node of boxes) {
          const rect = node.getBoundingClientRect();
          expect(inThumbZone(rect, w, h), `${w}x${h} ${node.className}`).toBe(false);
        }
        ui.destroy();
      }
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it('stays inside the desktop bottom-center corridor at 960x768 clear of mode and telemetry-notice', async () => {
    try {
      await page.viewport(960, 768);
      const { panel, ui } = mountFake({
        storage: memoryStorage(),
        telemetry: true,
        gpc: false,
        initial: fakeState({
          address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
        }),
      });
      document.dispatchEvent(
        new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
          detail: {
            kind: 'rim-shear',
            label: 'Shadow-edge stillness (ahead or ambient)',
            direction: 'ahead',
            tsMs: 12_000,
          },
        }),
      );
      ui.flush();
      const capRect = panel('audio-captions').getBoundingClientRect();
      const modeRect = panel('mode').getBoundingClientRect();
      const privacyRect = panel('telemetry-notice').getBoundingClientRect();
      expect(capRect.width).toBeGreaterThan(100);
      expect(overlaps(capRect, modeRect), '960x768 captions vs mode').toBe(false);
      expect(overlaps(capRect, privacyRect), '960x768 captions vs privacy').toBe(false);
      ui.destroy();
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it('stays clear of craft, time, telemetry-notice, and top-left panels at 844x390 and 1024x768 without .aw-phone (#6592)', async () => {
    try {
      for (const [w, h] of [
        [844, 390],
        [1024, 768],
      ] as const) {
        await page.viewport(w, h);
        const { panel, root, ui } = mountFake({
          storage: memoryStorage(),
          telemetry: true,
          gpc: false,
          setCraftTier: () => {},
          initial: fakeState({
            address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
          }),
        });
        root.style.width = `${w}px`;
        root.style.height = `${h}px`;
        try {
          document.dispatchEvent(
            new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
              detail: {
                kind: 'rim-shear',
                label: 'Shadow-edge stillness (ahead or ambient)',
                direction: 'ahead',
                tsMs: 12_000,
              },
            }),
          );
          ui.flush();
          await new Promise((r) => setTimeout(r, 40));

          const capRect = panel('audio-captions').getBoundingClientRect();
          expect(capRect.width).toBeGreaterThan(100);
          expect(capRect.height).toBeGreaterThan(20);
          expect(capRect.right).toBeLessThanOrEqual(w);
          expect(capRect.bottom).toBeLessThanOrEqual(h);

          for (const otherId of [
            'craft',
            'time',
            'telemetry-notice',
            'mode',
            'compass',
            'ring-picker',
          ]) {
            const otherRect = panel(otherId).getBoundingClientRect();
            if (otherRect.width <= 1 || otherRect.height <= 1) continue;
            expect(
              overlaps(capRect, otherRect),
              `${w}x${h} audio-captions (${JSON.stringify(capRect)}) overlapped ${otherId} (${JSON.stringify(otherRect)})`,
            ).toBe(false);
          }
        } finally {
          ui.destroy();
          root.remove();
        }
      }
    } finally {
      await page.viewport(1280, 720);
    }
  });
});
