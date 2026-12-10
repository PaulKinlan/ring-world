// Real Chromium browser test for `?flags=sound-mixer`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), top-center zero-overlap placement, Alt+Shift+4 toggle,
// slider + mono + mute persistence, capture-phase Escape, Clean View hiding, and stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachSoundMixer } from './boot.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  SOUND_MIXER_STORAGE_KEY,
} from './model.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function compositeOverWhite([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverWhite(parseRgba(bgCss));
  const fgRgba = parseRgba(fgCss);
  const fg: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bg[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bg[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bg[2] * (1 - fgRgba[3]),
  ];
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe('sound-mixer (Chromium)', () => {
  it('mounts WCAG AA mixer, toggles via Alt+Shift+4, updates sliders/mono/mute, yields cleanly across all 8 caption/toast states, copies mix snapshot, and cleans up on stop()', async () => {
    // Desktop layout: below 720 px the mixer uses its phone offsets (right: 12px).
    await page.viewport(1440, 900);
    localStorage.removeItem(SOUND_MIXER_STORAGE_KEY);
    const baseSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const circM = 20_480;
    const stripLen = circM / 6;
    const spec = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 3,
      circumferenceM: circM,
      generator: 'oneill-banded-v1',
    };
    const copied: string[] = [];
    const viewListeners = new Set<
      (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void
    >();
    const app = {
      spec,
      sim: {
        on(
          type: string,
          fn: (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void,
        ) {
          if (type === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
    } as unknown as App;
    const a11yPatches: Array<Record<string, unknown>> = [];
    const onPatch = (ev: Event) => {
      a11yPatches.push((ev as CustomEvent<Record<string, unknown>>).detail);
    };
    document.addEventListener(A11Y_SETTINGS_CHANGE_EVENT_NAME, onPatch);

    const ctrl = attachSoundMixer(app, {
      copyText: async (text) => {
        copied.push(text);
      },
    });
    try {
      const root = document.querySelector('.aw-sm-root') as HTMLElement | null;
      const pill = document.querySelector('.aw-sm-pill') as HTMLButtonElement | null;
      const panel = document.querySelector('.aw-sm-panel') as HTMLElement | null;
      expect(root).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(panel?.hidden).toBe(true);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Toggle open via Alt+Shift+4
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit4',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.expanded).toBe(true);
      expect(panel?.hidden).toBe(false);
      expect(panel?.textContent).toContain("O'Neill Enclosed FDN Hall");

      const panelStyle = getComputedStyle(panel as HTMLElement);
      expect(contrastRatio(panelStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // 5 sliders present with linked labels + mono switch dispatches monoAudio on a11y-settings-change
      const ranges = panel?.querySelectorAll('input[type="range"]') ?? [];
      const labels = panel?.querySelectorAll('label.aw-sm-row-label') ?? [];
      expect(ranges.length).toBe(5);
      expect(labels.length).toBe(5);
      for (let i = 0; i < 5; i++) {
        expect((labels[i] as HTMLLabelElement).htmlFor).toBe((ranges[i] as HTMLInputElement).id);
      }
      const monoSwitch = panel?.querySelector('[role="switch"]') as HTMLButtonElement | null;
      monoSwitch?.click();
      expect(ctrl.getState().mono).toBe(true);
      expect(a11yPatches.some((p) => p.monoAudio === true)).toBe(true);

      // Live Habitat & Option B Acoustic Status Strip (Atmospheric + Land Strip 1/3 -> Glass Window Strip 1/3)
      const atmoPill = panel?.querySelector('.aw-sm-atmo-pill') as HTMLElement | null;
      const stripPill = panel?.querySelector('.aw-sm-strip-pill') as HTMLElement | null;
      expect(atmoPill?.textContent).toBe('Atmospheric');
      expect(stripPill?.hidden).toBe(false);
      expect(stripPill?.textContent).toBe('Land Strip 1/3');
      const atmoStyle = getComputedStyle(atmoPill as HTMLElement);
      const stripStyle = getComputedStyle(stripPill as HTMLElement);
      expect(contrastRatio(atmoStyle.color, atmoStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(stripStyle.color, stripStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      for (const fn of viewListeners) {
        fn({ pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 } });
      }
      expect(stripPill?.textContent).toBe('Glass Window Strip 1/3');
      expect(stripPill?.dataset.strip).toBe('window-strip');
      const winStripStyle = getComputedStyle(stripPill as HTMLElement);
      expect(
        contrastRatio(winStripStyle.color, winStripStyle.backgroundColor),
      ).toBeGreaterThanOrEqual(4.5);

      // Generator Soundscape Inspector renders active procedural layers with WCAG AA contrast
      // and updates to Glass Window · Muted on Option B window strips.
      const layersWrap = panel?.querySelector('[data-sm-layers="true"]') as HTMLElement | null;
      expect(layersWrap?.textContent).toContain('cylinder-resonance');
      const firstLayerChip = layersWrap?.querySelector('.aw-sm-layer-chip') as HTMLElement | null;
      expect(firstLayerChip).not.toBeNull();
      const layerStyle = getComputedStyle(firstLayerChip as HTMLElement);
      expect(contrastRatio(layerStyle.color, layerStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(panel?.querySelector('.aw-sm-soundscape-head')?.textContent).toContain(
        'Glass Window · Muted',
      );

      // 9 acoustic preset buttons with WCAG AA contrast + aria-live announcement (incl. Volcanic, Glacial, Shelter & Orbital)
      const presetButtons = panel?.querySelectorAll('.aw-sm-preset-btn') ?? [];
      expect(presetButtons.length).toBe(9);
      const shelterBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="shelter"]',
      ) as HTMLButtonElement | null;
      expect(shelterBtn).not.toBeNull();
      shelterBtn?.click();
      expect(ctrl.getState().preset).toBe('shelter');
      const liveRegion = panel?.querySelector('.aw-sm-live[aria-live="polite"]');
      expect(liveRegion?.textContent).toContain('Shelter Hearth');

      const orbitalBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="orbital"]',
      ) as HTMLButtonElement | null;
      expect(orbitalBtn).not.toBeNull();
      orbitalBtn?.click();
      expect(ctrl.getState().preset).toBe('orbital');
      expect(liveRegion?.textContent).toContain('Orbital Cabin');

      const volcanicBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="volcanic"]',
      ) as HTMLButtonElement | null;
      expect(volcanicBtn).not.toBeNull();
      volcanicBtn?.click();
      expect(ctrl.getState().preset).toBe('volcanic');
      expect(liveRegion?.textContent).toContain('Volcanic Caldera');

      const glacialBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="glacial"]',
      ) as HTMLButtonElement | null;
      expect(glacialBtn).not.toBeNull();
      glacialBtn?.click();
      expect(ctrl.getState().preset).toBe('glacial');
      expect(liveRegion?.textContent).toContain('Glacial Sanctuary');

      const natureBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="nature"]',
      ) as HTMLButtonElement | null;
      expect(natureBtn).not.toBeNull();
      natureBtn?.click();
      expect(natureBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(ctrl.getState().preset).toBe('nature');
      expect(liveRegion?.textContent).toContain('Nature Focus');
      const natureStyle = getComputedStyle(natureBtn as HTMLElement);
      expect(contrastRatio(natureStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      const silentBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="silent"]',
      ) as HTMLButtonElement | null;
      silentBtn?.click();
      expect(ctrl.getState().preset).toBe('silent');
      expect(ctrl.getState().muted).toBe(true);
      expect(liveRegion?.textContent).toContain('Silent');
      const balancedBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="balanced"]',
      ) as HTMLButtonElement | null;
      balancedBtn?.click();
      expect(ctrl.getState().preset).toBe('balanced');
      expect(ctrl.getState().muted).toBe(false);

      // 1-click Copy Mix Snapshot button copies snapshot & announces via aria-live="polite"
      const copyBtn = panel?.querySelector(
        '[data-sm-action="copy-snapshot"]',
      ) as HTMLButtonElement | null;
      expect(copyBtn).not.toBeNull();
      copyBtn?.click();
      await new Promise((r) => setTimeout(r, 0));
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain("Arcward Sound Mixer Snapshot — O'Neill Banded Interior");
      expect(copied[0]).toContain('Zone: Glass Window · Muted');
      expect(liveRegion?.textContent).toBe('Copied mix preset snapshot to clipboard.');

      // Live engine telemetry chips update on audio-director status event (incl. optional M3/M4/M5/M6 chips)
      const excChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="excavation"]',
      ) as HTMLElement | null;
      const caveChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="cave-drip"]',
      ) as HTMLElement | null;
      const auroraChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="aurora-choir"]',
      ) as HTMLElement | null;
      const tidalChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="tidal-estuary"]',
      ) as HTMLElement | null;
      const redwoodChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="redwood-canopy"]',
      ) as HTMLElement | null;
      const obsidianChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="obsidian-steppe"]',
      ) as HTMLElement | null;
      const coralChipBefore = panel?.querySelector(
        '.aw-sm-chip[data-chip="coral-lagoon"]',
      ) as HTMLElement | null;
      expect(excChipBefore?.hidden).toBe(true);
      expect(caveChipBefore?.hidden).toBe(true);
      expect(auroraChipBefore?.hidden).toBe(true);
      expect(tidalChipBefore?.hidden).toBe(true);
      expect(redwoodChipBefore?.hidden).toBe(true);
      expect(obsidianChipBefore?.hidden).toBe(true);
      expect(coralChipBefore?.hidden).toBe(true);
      document.dispatchEvent(
        new CustomEvent(AUDIO_DIRECTOR_STATUS_EVENT_NAME, {
          detail: {
            muted: false,
            habitat: { active: true, isEnclosedCylinder: true, rt60S: 2.2 },
            traversal: { active: true, mode: 'fly' },
            storm: { active: true, precipitation: 'rain', intensity: 0.8 },
            maglev: { active: true, speedMps: 120 },
            soaringWind: {
              active: true,
              airspeedMps: 55,
              thermalLift: 0.7,
              cloudMoisture: 0.1,
              vacuumSilent: false,
            },
            excavation: { active: true, stratum: 'builderAlloy', digIntensity: 0.72 },
            caveDrip: {
              active: true,
              theme: 'karst-cenote',
              enclosure: 0.84,
              undercroft: 0.2,
              inOptionBWindow: false,
              vacuumSilent: false,
            },
            auroraChoir: {
              active: true,
              mode: 'fjord-phosphor',
              auroraIntensity: 0.78,
              eclipseDepth: 0,
              choirLevel: 0.3,
              inOptionBWindow: true,
              vacuumSilent: false,
            },
            tidalEstuary: {
              active: true,
              mode: 'tidal-flats',
              wetlandPresence: 0.76,
              inOptionBWindow: false,
              optionBSilent: false,
              vacuumSilent: false,
            },
            redwoodCanopy: {
              active: true,
              mode: 'redwood-grove',
              canopyDensity: 0.88,
              inOptionBWindow: false,
              optionBSilent: false,
              vacuumSilent: false,
            },
            obsidianSteppe: {
              active: true,
              mode: 'basalt-harp',
              steppePresence: 0.82,
              inOptionBWindow: false,
              optionBSilent: false,
              vacuumSilent: false,
            },
            coralLagoon: {
              active: true,
              mode: 'atoll-reef',
              lagoonPresence: 0.88,
              inOptionBWindow: false,
              optionBSilent: false,
              vacuumSilent: false,
            },
          },
        }),
      );
      const stormChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="storm"]',
      ) as HTMLElement | null;
      expect(stormChip?.dataset.active).toBe('true');
      expect(stormChip?.textContent).toContain('rain 80%');
      const chipStyle = getComputedStyle(stormChip as HTMLElement);
      expect(contrastRatio(chipStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      const transitChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="transit"]',
      ) as HTMLElement | null;
      const soaringChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="soaring"]',
      ) as HTMLElement | null;
      const excChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="excavation"]',
      ) as HTMLElement | null;
      const caveChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="cave-drip"]',
      ) as HTMLElement | null;
      const auroraChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="aurora-choir"]',
      ) as HTMLElement | null;
      const tidalChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="tidal-estuary"]',
      ) as HTMLElement | null;
      const redwoodChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="redwood-canopy"]',
      ) as HTMLElement | null;
      const obsidianChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="obsidian-steppe"]',
      ) as HTMLElement | null;
      const coralChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="coral-lagoon"]',
      ) as HTMLElement | null;
      expect(transitChip?.hidden).toBe(false);
      expect(transitChip?.textContent).toContain('120 m/s');
      expect(soaringChip?.hidden).toBe(false);
      expect(soaringChip?.textContent).toContain('Thermal');
      expect(excChip?.hidden).toBe(false);
      expect(excChip?.textContent).toContain('Alloy 72%');
      expect(caveChip?.hidden).toBe(false);
      expect(caveChip?.textContent).toContain('Karst 84%');
      expect(auroraChip?.hidden).toBe(false);
      expect(auroraChip?.textContent).toContain('Fjord Phosphor · Skylight');
      expect(tidalChip?.hidden).toBe(false);
      expect(tidalChip?.textContent).toContain('Tidal Flats 76%');
      expect(redwoodChip?.hidden).toBe(false);
      expect(redwoodChip?.textContent).toContain('Redwood Grove 88%');
      expect(obsidianChip?.hidden).toBe(false);
      expect(obsidianChip?.textContent).toContain('Basalt Harp 82%');
      expect(coralChip?.hidden).toBe(false);
      expect(coralChip?.textContent).toContain('Atoll Reef 88%');

      // 4-selector Clean View (`html.aw-clean` + `body.aw-clean`) hides the HUD and suppresses capture-phase Escape
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.expanded).toBe(true);
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.expanded).toBe(true);
      document.body.classList.remove('aw-clean');

      // Progressive #3053-aligned 8-state bottom-center yield + real Chromium bounding-box 0-overlap verification
      const rootStyle = getComputedStyle(root as HTMLElement);
      expect(rootStyle.bottom).toBe('14px');
      expect(rootStyle.right).toBe('372px');
      expect(rootStyle.flexDirection).toBe('column-reverse');

      const fixtureStyle = document.createElement('style');
      fixtureStyle.textContent = [
        '.aw-p-audio-captions{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;display:flex;flex-direction:column;align-items:center;gap:6px;}',
        '.aw-cap-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;}',
        '.aw-cap-pill{height:28px;padding:0 10px;line-height:28px;}',
        '.aw-cap-toggle{height:30px;padding:0 10px;}',
        '.aw-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;height:32px;padding:0 12px;display:none;}',
        '.aw-toast.aw-show{display:flex;align-items:center;}',
        'body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-toast{bottom:64px;}',
        'body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-toast{bottom:116px;}',
        'body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-toast{bottom:152px;}',
      ].join('\n');
      document.head.appendChild(fixtureStyle);

      const toast = document.createElement('div');
      toast.className = 'aw-toast';
      toast.textContent = 'Viewpoint saved';
      document.body.appendChild(toast);

      const captions = document.createElement('section');
      captions.className = 'aw-p-audio-captions';
      document.body.appendChild(captions);

      // 1. Empty captions container keeps bottom: 14px (no false lift)
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');

      // 2. Toast only -> 68px (0 overlap with toast)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('68px');
      expect(
        rectsOverlap((root as HTMLElement).getBoundingClientRect(), toast.getBoundingClientRect()),
      ).toBe(false);

      // 3. Bare non-empty captions (toggle button only) without toast -> 64px
      toast.classList.remove('aw-show');
      const capList = document.createElement('ul');
      capList.className = 'aw-cap-list';
      const capToggle = document.createElement('button');
      capToggle.className = 'aw-cap-toggle';
      capToggle.textContent = 'Captions: On';
      captions.appendChild(capList);
      captions.appendChild(capToggle);
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('64px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);

      // 4. Bare non-empty captions + toast -> 112px
      toast.classList.add('aw-show');
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('112px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);
      expect(
        rectsOverlap((root as HTMLElement).getBoundingClientRect(), toast.getBoundingClientRect()),
      ).toBe(false);

      // 5. 1 live .aw-cap-pill without toast -> 116px
      toast.classList.remove('aw-show');
      const pill1 = document.createElement('li');
      pill1.className = 'aw-cap-pill';
      pill1.textContent = '[Wind] Coastal breeze';
      capList.appendChild(pill1);
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('116px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);

      // 6. 1 live .aw-cap-pill + toast -> 162px
      toast.classList.add('aw-show');
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('162px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);
      expect(
        rectsOverlap((root as HTMLElement).getBoundingClientRect(), toast.getBoundingClientRect()),
      ).toBe(false);

      // 7. 2 live .aw-cap-pills without toast -> 152px
      toast.classList.remove('aw-show');
      const pill2 = document.createElement('li');
      pill2.className = 'aw-cap-pill';
      pill2.textContent = '[Surf] Shoreline waves';
      capList.appendChild(pill2);
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('152px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);

      // 8. 2 live .aw-cap-pills + toast -> 198px
      toast.classList.add('aw-show');
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('198px');
      expect(
        rectsOverlap(
          (root as HTMLElement).getBoundingClientRect(),
          captions.getBoundingClientRect(),
        ),
      ).toBe(false);
      expect(
        rectsOverlap((root as HTMLElement).getBoundingClientRect(), toast.getBoundingClientRect()),
      ).toBe(false);

      toast.classList.remove('aw-show');
      captions.hidden = true;
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');
      captions.remove();
      toast.remove();
      fixtureStyle.remove();

      // Capture-phase Escape yields to [aria-modal="true"], then closes cleanly when clear
      const modal = document.createElement('div');
      modal.setAttribute('role', 'alertdialog');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.expanded).toBe(true);
      modal.remove();

      // Background input outside .aw-sm-root must NOT trap capture-phase Escape (NO_ACTIVE_DOC isolation).
      const bgInput = document.createElement('input');
      bgInput.type = 'text';
      document.body.appendChild(bgInput);
      bgInput.focus();
      const escEv = new KeyboardEvent('keydown', {
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(escEv);
      bgInput.remove();
      expect(escEv.defaultPrevented).toBe(true);
      expect(ctrl.expanded).toBe(false);
      expect(panel?.hidden).toBe(true);

      // Forced Colors Mode CSSOM covers forced-color-adjust, :hover:not(:disabled), :disabled (GrayText), ButtonFace/ButtonText, and Highlight outline.
      const styleEl = document.getElementById('aw-sound-mixer-style') as HTMLStyleElement | null;
      expect(styleEl?.sheet).not.toBeNull();
      const fcRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
        (r): r is CSSMediaRule =>
          r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
      );
      expect(fcRule).toBeDefined();
      const fcCss = (fcRule?.cssText ?? '').toLowerCase();
      expect(fcCss).toContain('forced-color-adjust');
      expect(fcCss).toContain('.aw-sm-pill:hover');
      expect(fcCss).toContain('.aw-sm-btn:hover');
      expect(fcCss).toContain('.aw-sm-preset-btn:hover');
      expect(fcCss).toContain(':disabled');
      expect(fcCss).toContain('graytext');
      expect(fcCss).toContain(':focus-visible');
      expect(fcCss).toContain('buttonface');
      expect(fcCss).toContain('buttontext');
      expect(fcCss).toContain('highlight');
      expect(fcCss).toContain('highlighttext');
    } finally {
      document.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT_NAME, onPatch);
      ctrl.stop();
      localStorage.removeItem(SOUND_MIXER_STORAGE_KEY);
    }

    expect(document.querySelector('.aw-sm-root')).toBeNull();
    expect(document.getElementById('aw-sound-mixer-style')).toBeNull();
  });
});
