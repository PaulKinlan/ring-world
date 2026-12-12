import type { CraftTier } from '@arcward/core';
import { mountUi, type UiHandle } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import type { CraftController } from '../craft/controller.ts';
import type { DiggingController } from '../digging/boot.ts';
import type { FlightAutopilotController } from '../flight-autopilot/boot.ts';
import { attachToolDock } from '../tool-dock/boot.ts';
import type { WorldMarkingsController } from '../world-markings/boot.ts';
import {
  attachBareRootLaunchers,
  BARE_LAUNCHER_STYLE_ID,
  BARE_TOOL_HINTS,
  type BareLaunchersController,
  type BareRenderPortToken,
} from './bare-launchers.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  const pad = 1;
  return (
    a.right - pad > b.left &&
    b.right - pad > a.left &&
    a.bottom - pad > b.top &&
    b.bottom - pad > a.top
  );
}

function visibleCornerPanels(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.aw-panel')].filter((el) => {
    if (el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  });
}

function assertZeroPanelOverlap(root: ParentNode, label: string): void {
  const panels = visibleCornerPanels(root);
  expect(panels.length, `${label}: expected visible panels`).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < panels.length; i++) {
    const a = panels[i];
    if (!a) continue;
    const ra = a.getBoundingClientRect();
    for (let j = i + 1; j < panels.length; j++) {
      const b = panels[j];
      if (!b) continue;
      const rb = b.getBoundingClientRect();
      expect(
        rectsOverlap(ra, rb),
        `${label}: overlap between ${a.className} and ${b.className}`,
      ).toBe(false);
    }
  }
}

function mustQuery<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Expected element matching ${selector}`);
  return el;
}

describe('bare-root lazy launchers browser verification (1440×900 + mobile 390×844)', () => {
  let ui: UiHandle | undefined;
  let launchers: BareLaunchersController | undefined;
  let detachDock: (() => void) | undefined;
  let root: HTMLDivElement | undefined;

  afterEach(() => {
    detachDock?.();
    detachDock = undefined;
    launchers?.stop();
    launchers = undefined;
    ui?.destroy();
    ui = undefined;
    root?.remove();
    root = undefined;
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    document.body.replaceChildren();
  });

  it('mounts Craft beside Walk|Fly, Autopilot in Fly bar, and Dig|Draw|Build in Tool Dock with 0 px overlap and lazy loads on click', async () => {
    await page.viewport(1440, 900);

    root = document.createElement('div');
    root.id = 'arcward-ui';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    document.body.append(root);

    ui = mountUi(root, {
      presets: [{ id: 'standard', name: 'Standard' }],
      dev: false,
      arrival: 'shared',
      showLockHint: false,
      initial: {
        ring: {
          name: 'tessaly-dawn',
          ringClass: 'standard',
          radiusM: 6_371_000,
          widthM: 64_000,
          dayLengthS: 86_400,
          gravityG: 1,
          spectacles: [],
        },
        address: {
          ring: 'tessaly-dawn',
          sector: 'kalo',
          x: 0,
          y: 0,
          overrides: {},
          flags: [],
        },
        dayFraction: 0.38,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      setTimeScale: () => {},
      setTimeOfDay: () => {},
      setMode: (m) => ui?.update({ mode: m }),
      setFlySpeedLog10: () => {},
      adjustFlySpeedDecade: () => {},
      debugHop: () => {},
      navigate: () => {},
      exitPointerLock: () => {},
      releaseGameInput: () => {},
    });

    const app = {
      flags: [],
      started: Promise.resolve(true),
      sim: { send: vi.fn() },
    } as unknown as App;

    const loadedEvents: string[] = [];
    const openedPorts: BareRenderPortToken[] = [];
    const craftTiers: CraftTier[] = [];
    let digOpen = false;
    let buildOpen = false;
    let apOpen = false;
    let apActive = false;

    const fakeAutopilot = {
      get open() {
        return apOpen;
      },
      get active() {
        return apActive;
      },
      setOpen(next: boolean) {
        apOpen = next;
      },
      setPreset() {
        apActive = true;
      },
      setContourFollow() {},
      startScenicCircuit() {
        apActive = true;
      },
      startOrbitalClimb() {
        apActive = true;
      },
      stop: vi.fn(),
    } as unknown as FlightAutopilotController;

    const activeLaunchers = attachBareRootLaunchers(app, {
      injectDomUi: true,
      openRenderPort: (token) => {
        openedPorts.push(token);
        return { close: vi.fn() } as unknown as MessagePort;
      },
      loaders: {
        loadFlightAutopilot: async () => {
          loadedEvents.push('flight-autopilot');
          return fakeAutopilot;
        },
        loadCraft: async () => {
          loadedEvents.push('craft');
          const ctrl = {
            setCraftTier: (t: CraftTier) => craftTiers.push(t),
            setCraftReducedMotion: () => {},
            getFlightEnvelope: () => null,
            stop: vi.fn(),
          } as unknown as CraftController;
          return { ctrl, stop: vi.fn() };
        },
        loadDigging: async () => {
          loadedEvents.push('digging');
          return {
            get panelOpen() {
              return digOpen;
            },
            setPanelOpen: (open: boolean) => {
              digOpen = open;
            },
            stop: vi.fn(),
          } as unknown as DiggingController;
        },
        loadWorldMarkings: async () => {
          loadedEvents.push('world-markings');
          return {
            toggleKit: vi.fn(),
            stop: vi.fn(),
          } as unknown as WorldMarkingsController;
        },
        loadBuilding: async () => {
          loadedEvents.push('building');
          return {
            get panelOpen() {
              return buildOpen;
            },
            setPanelOpen: (open: boolean) => {
              buildOpen = open;
            },
            stop: vi.fn(),
          } as unknown as BuildingBridgeController;
        },
      },
    });
    launchers = activeLaunchers;

    detachDock = attachToolDock(app, {
      lazyLaunchers: {
        'flight-autopilot': () => activeLaunchers.launch('flight-autopilot'),
        craft: () => activeLaunchers.launch('craft'),
        digging: () => activeLaunchers.launch('digging'),
        'world-markings': () => activeLaunchers.launch('world-markings'),
        building: () => activeLaunchers.launch('building'),
      },
      isLazyLoaded: (id) =>
        activeLaunchers.isLoaded(
          id as 'flight-autopilot' | 'craft' | 'digging' | 'world-markings' | 'building',
        ),
    });

    await app.started;
    await new Promise((r) => setTimeout(r, 30));

    // Zero eager loads before user clicks.
    expect(loadedEvents).toEqual([]);
    expect(document.getElementById(BARE_LAUNCHER_STYLE_ID)).not.toBeNull();

    // 1. Craft button sits directly inside Movement row beside Walk | Fly.
    const craftBtn = mustQuery<HTMLButtonElement>('[data-aw-launcher="craft"]');
    expect(craftBtn.closest('.aw-row[aria-label="Movement"]')).not.toBeNull();

    // 2. Dig, Draw, Build sit directly inside Tool Dock panel.
    const digBtn = mustQuery<HTMLButtonElement>('[data-aw-launcher="digging"]');
    const drawBtn = mustQuery<HTMLButtonElement>('[data-aw-launcher="world-markings"]');
    const buildBtn = mustQuery<HTMLButtonElement>('[data-aw-launcher="building"]');
    expect(digBtn.closest('.aw-panel.aw-p-tool-dock')).not.toBeNull();
    expect(drawBtn.closest('.aw-panel.aw-p-tool-dock')).not.toBeNull();
    expect(buildBtn.closest('.aw-panel.aw-p-tool-dock')).not.toBeNull();

    assertZeroPanelOverlap(root, 'desktop 1440x900 initial');

    // Click Craft -> lazy loads Craft, mounts Flycycle, reveals inline tier bar.
    craftBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(loadedEvents).toEqual(['craft']);
    expect(craftTiers).toEqual(['flycycle']);
    const craftBar = mustQuery<HTMLElement>('[data-role="bare-craft-bar"]');
    expect(craftBar.hidden).toBe(false);

    // Switch to Ship tier via inline button.
    mustQuery<HTMLButtonElement>('[data-aw-craft-tier="ship"]').click();
    await new Promise((r) => setTimeout(r, 15));
    expect(craftTiers).toEqual(['flycycle', 'ship']);

    // Switch to Fly mode -> Autopilot + Cruise/Tour/Terrain-Follow/Orbital Climb visible in Fly bar.
    const flyBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('.aw-p-mode .aw-row button'),
    ].find((b) => b.textContent === 'Fly');
    expect(flyBtn).toBeDefined();
    flyBtn?.click();
    await new Promise((r) => setTimeout(r, 270));

    const autopilotBtn = mustQuery<HTMLButtonElement>('[data-aw-launcher="flight-autopilot"]');
    const tourBtn = mustQuery<HTMLButtonElement>('[data-aw-autopilot-mode="tour"]');
    expect(autopilotBtn.closest('[data-role="fly-tools"]')).not.toBeNull();
    expect(getComputedStyle(autopilotBtn).display).not.toBe('none');

    tourBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(loadedEvents).toContain('flight-autopilot');
    expect(tourBtn.getAttribute('role')).toBe('radio');
    expect(tourBtn.hasAttribute('aria-pressed')).toBe(false);
    expect(tourBtn.getAttribute('aria-checked')).toBe('true');
    expect(tourBtn.tabIndex).toBe(0);
    expect(tourBtn.closest('[role="radiogroup"]')?.getAttribute('aria-label')).toBe(
      'Flight autopilot mode',
    );
    expect(autopilotBtn.getAttribute('aria-pressed')).toBe('true');

    // Click Dig, Draw, Build -> lazy loads each with live render port + crisp 1-line hint.
    const dockStripCheck = mustQuery<HTMLElement>('.aw-bare-dock-strip');
    expect(dockStripCheck.getAttribute('role')).toBe('radiogroup');
    expect(digBtn.getAttribute('role')).toBe('radio');
    expect(digBtn.hasAttribute('aria-pressed')).toBe(false);
    expect(digBtn.tabIndex).toBe(0);
    expect(drawBtn.tabIndex).toBe(-1);

    digBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    const hintEl = mustQuery<HTMLElement>('.aw-bare-dock-hint');
    expect(hintEl.hidden).toBe(false);
    expect(hintEl.textContent).toBe(BARE_TOOL_HINTS.digging);
    expect(digBtn.getAttribute('aria-checked')).toBe('true');

    // ArrowRight navigates World tools radiogroup -> Draw cleanly (#4843).
    digBtn.focus();
    digBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await new Promise((r) => setTimeout(r, 15));
    expect(document.activeElement).toBe(drawBtn);
    expect(hintEl.textContent).toBe(BARE_TOOL_HINTS['world-markings']);
    expect(drawBtn.getAttribute('aria-checked')).toBe('true');

    buildBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(hintEl.textContent).toBe(BARE_TOOL_HINTS.building);
    expect(buildBtn.getAttribute('aria-checked')).toBe('true');
    expect(digBtn.getAttribute('aria-checked')).toBe('false');
    expect(
      [...document.querySelectorAll('[data-aw-kind="choice"]')].some((el) =>
        el.hasAttribute('aria-pressed'),
      ),
    ).toBe(false);
    expect(openedPorts).toEqual([
      '__arcwardDiggingRenderPort',
      '__arcwardWorldMarkingsPort',
      '__arcwardBuildingRenderPort',
    ]);

    assertZeroPanelOverlap(root, 'desktop 1440x900 all active');

    // Clean View (`body.aw-clean`) hides all launcher strips & hints cleanly.
    const dockStrip = mustQuery<HTMLElement>('.aw-bare-dock-strip');
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(dockStrip).display).toBe('none');
    expect(getComputedStyle(craftBar).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Escape collapses the inline Craft bar cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(craftBar.hidden).toBe(true);

    // Mobile viewport (`390×844`) — 0 px overlap across all visible corner panels.
    await page.viewport(390, 844);
    await new Promise((r) => setTimeout(r, 30));
    assertZeroPanelOverlap(root, 'mobile 390x844');

    // Clean teardown removes style & all injected launcher DOM.
    activeLaunchers.stop();
    expect(document.getElementById(BARE_LAUNCHER_STYLE_ID)).toBeNull();
    expect(document.querySelector('[data-aw-launcher="craft"]')).toBeNull();
    expect(document.querySelector('.aw-bare-dock-strip')).toBeNull();

    // Default bare `/` mode (`injectDomUi` omitted / false) injects zero DOM strips or styles (#5224).
    const bareDefault = attachBareRootLaunchers(app, {
      activeFlagNames: new Set<string>(),
    });
    expect(document.querySelector('[data-aw-launcher="craft"]')).toBeNull();
    expect(document.querySelector('.aw-bare-dock-strip')).toBeNull();
    expect(document.getElementById(BARE_LAUNCHER_STYLE_ID)).toBeNull();
    bareDefault.stop();
  });
});
