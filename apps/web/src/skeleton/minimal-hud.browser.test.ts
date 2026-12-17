// Real Chromium verification for #5224 minimal default HUD on bare `/`:
// - Removes bottom-center `#aw-hud-dock` and bare-launcher DOM strips
// - Suppresses duplicate triggers and resting secondary pills on bare `/`
// - Preserves standalone triggers under explicit `?flags=<name>` deep links
// - Verifies zero overlaps at desktop, narrow landscape and portrait viewport sizes
// - Opens tucked secondary tools in-page from Tools & Options (`arcward:open-tool`) without reload
import { PROTOCOL_VERSION } from '@arcward/core';
import {
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  OPTIONS_OPEN_TOOL_EVENT,
} from '@arcward/ui';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { attachFirstLight } from '../first-light/boot.ts';
import audioSoundscapeFlag from '../flags/audio-soundscape.ts';
import contextualHudFlag from '../flags/contextual-hud.ts';
import controlsGuideFlag from '../flags/controls-guide.ts';
import craftFlag from '../flags/craft.ts';
import echoStonesFlag from '../flags/echo-stones.ts';
import expeditionJournalFlag from '../flags/expedition-journal.ts';
import faunaFlag from '../flags/fauna.ts';
import fieldGuideFlag from '../flags/field-guide.ts';
import fieldJournalFlag from '../flags/field-journal.ts';
import flagHubFlag from '../flags/flag-hub.ts';
import flightAutopilotFlag from '../flags/flight-autopilot.ts';
import habitatLightsFlag from '../flags/habitat-lights.ts';
import heroLandmarksFlag from '../flags/hero-landmarks.ts';
import livePresenceFlag from '../flags/live-presence.ts';
import physicalArtifactsFlag from '../flags/physical-artifacts.ts';
import ringAtlasFlag from '../flags/ring-atlas.ts';
import ringMinimapFlag from '../flags/ring-minimap.ts';
import sharedEditsFlag from '../flags/shared-edits.ts';
import signalCairnsFlag from '../flags/signal-cairns.ts';
import soundMixerFlag from '../flags/sound-mixer.ts';
import uiMobileLayoutFlag from '../flags/ui-mobile-layout.ts';
import uiFlag from '../flags/ui-onboarding-and-privacy.ts';
import firstLapFlag from '../flags/web-first-lap.ts';
import seasonLookFlag from '../flags/web-season-look.ts';
import vistaHuntsFlag from '../flags/web-vista-hunts.ts';
import worldLabFlag from '../flags/world-lab.ts';
import { attachLivePresence } from '../live-presence/boot.ts';
import { installMobileShell } from '../mobile/shell.ts';
import { mountReportPanel } from '../player-reports/panel.ts';
import { mountWaterHouseUi } from '../ring-repairs/water-house-ui.ts';
import { type Skeleton, startSkeleton } from './wire.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    const m = data as { type?: string };
    if (m.type === 'init' && (this.kind === 'render' || this.kind === 'sim')) {
      queueMicrotask(() => {
        this.emit({
          v: PROTOCOL_VERSION,
          type: 'ready',
          adapter: { vendor: 'test', description: 'fake' },
        });
      });
    }
    if (m.type === 'setRing' && this.kind === 'render') {
      queueMicrotask(() => this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' }));
    }
  }

  terminate(): void {}
}

function visibleRect(el: Element | null): DOMRect | null {
  if (!el) return null;
  if (el.closest('[hidden], .aw-clean')) return null;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? r : null;
}

function rectsOverlap(a: DOMRect, b: DOMRect, tol = 2): boolean {
  return !(
    a.right <= b.left + tol ||
    b.right <= a.left + tol ||
    a.bottom <= b.top + tol ||
    b.bottom <= a.top + tol
  );
}

const BARE_HUD_FLAGS = [
  uiFlag,
  audioSoundscapeFlag,
  controlsGuideFlag,
  contextualHudFlag,
  craftFlag,
  ringMinimapFlag,
  ringAtlasFlag,
  fieldGuideFlag,
  expeditionJournalFlag,
  flightAutopilotFlag,
  soundMixerFlag,
  livePresenceFlag,
  sharedEditsFlag,
  fieldJournalFlag,
  flagHubFlag,
  signalCairnsFlag,
  physicalArtifactsFlag,
  echoStonesFlag,
  faunaFlag,
  heroLandmarksFlag,
  habitatLightsFlag,
  seasonLookFlag,
  vistaHuntsFlag,
  firstLapFlag,
  worldLabFlag,
] as const;

let sk: Skeleton | undefined;

afterEach(async () => {
  sk?.stop();
  sk = undefined;
  try {
    localStorage.removeItem(AUDIO_MUTE_STORAGE_KEY);
    localStorage.removeItem(AUDIO_CAPTIONS_STORAGE_KEY);
  } catch {
    // Ignore restricted storage cleanup errors.
  }
  document.documentElement.removeAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
  document.documentElement.removeAttribute('data-arcward-audio-controls');
  document.body.replaceChildren();
  await page.viewport(1440, 900);
});

async function bootRoute(
  search: string,
  { settle = true, pathname = '/' } = {},
): Promise<Skeleton> {
  const canvas = document.createElement('canvas');
  const message = document.createElement('div');
  document.body.append(canvas, message);
  const workers: WorkerFactory = (kind) => new FakeWorker(kind) as unknown as Worker;
  const skeleton = startSkeleton(
    {
      canvas,
      message,
      location: { pathname, search, hash: '' },
      history: { replaceState: () => {}, state: null },
      workers,
      hasWebGPU: true,
      workerFlags: [],
      dev: false,
      telemetry: false,
      reload: null,
      genWorkers: 1,
    },
    BARE_HUD_FLAGS,
  );
  await expect(skeleton.app.started).resolves.toBe(true);
  await expect(skeleton.applied).resolves.toBe(true);
  await vi.waitFor(
    () => {
      if (!document.querySelector('[data-panel="help"] .aw-help-trigger')) {
        throw new Error('waiting for UI mount');
      }
      if (!document.querySelector('[data-panel="tool-dock"] .aw-tooldock-open')) {
        throw new Error('waiting for tool-dock activation');
      }
    },
    { interval: 10, timeout: 15_000 },
  );
  // Allow deferred lazy flag microtasks/timers to finish settling.
  if (settle) await new Promise((r) => setTimeout(r, 80));
  return skeleton;
}

function checkHud(label: string): void {
  const boxes = [
    ...document.querySelectorAll(
      '.aw-panel, .aw-first-light, .aw-water-house, .aw-lock-hint.aw-show, .aw-sw-entry__pill, .aw-report-trigger, .aw-eh-trigger, .aw-sd-pill, .aw-se-pill, .aw-live-presence',
    ),
  ].flatMap((el) => {
    const rect = visibleRect(el);
    return rect ? [{ id: el.getAttribute('data-panel') ?? el.className, rect }] : [];
  });
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      expect
        .soft(rectsOverlap(a.rect, b.rect, 0), `${label}: ${a.id} intersects ${b.id}`)
        .toBe(false);
    }
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '.aw-water-house button, .aw-privacy-trigger, .aw-privacy-card button, .aw-tooldock-open, .aw-fl-dismiss, .aw-report-trigger, .aw-sw-entry__pill, .aw-live-presence button',
  )) {
    const r = visibleRect(button);
    if (!r) continue;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    expect
      .soft(button.contains(hit), `${label}: ${button.textContent} blocked by ${hit?.className}`)
      .toBe(true);
  }
}

describe('minimal default HUD on bare / (#5224)', () => {
  it('prioritizes the doorway over tips and keeps Privacy reachable with captions (#6894)', async () => {
    sk = await bootRoute('?telemetry=off');
    const fl = attachFirstLight(sk.app, { getRingContext: () => null });
    const task = mountWaterHouseUi(document, {
      onScan: vi.fn(),
      onWork: vi.fn(),
      onWaypoint: vi.fn(),
      onLookArch: vi.fn(),
    });
    try {
      const privacy = document.querySelector<HTMLButtonElement>('.aw-privacy-trigger');
      const captions = document.querySelector<HTMLElement>('.aw-p-audio-captions');
      const cue = captions?.querySelector<HTMLElement>('.aw-cap-pill');
      assert(privacy && captions && cue);
      captions.hidden = cue.hidden = false;
      cue.textContent = 'Water flowing nearby';
      if (privacy.getAttribute('aria-expanded') !== 'true') privacy.click();
      task.update({
        visible: true,
        phase: 'threshold',
        ringKey: 'sill-weir',
        faultId: 'weir',
        heading: 'Water House',
        segmentTitle: 'Inlet',
        subtitle: 'Isolate the bus to begin repairs.',
        distanceLabel: '',
        directionLabel: '',
        atDoorThreshold: true,
        inSiteRadius: true,
        insideWalls: true,
        previewBlocked: false,
        scanned: false,
        scanSummary: 'Inlet scan',
        completed: false,
        stepsDone: 0,
        stepsTotal: 3,
        nextStepLabel: 'Isolate bus',
        cooldownLeftS: 0,
        canWork: true,
        workActionLabel: 'Isolate bus',
        showLookArch: false,
        replayUrl: '',
        statusMessage: 'Ready',
      });
      for (const [w, h] of [
        [1440, 900],
        [768, 432],
        [390, 844],
      ] as const) {
        await page.viewport(w, h);
        await new Promise((r) => setTimeout(r, 60));
        expect.soft(visibleRect(document.querySelector('.aw-first-light'))).toBeNull();
        expect(visibleRect(task.root)).not.toBeNull();
        expect(visibleRect(captions)).not.toBeNull();
        checkHud(`${w}x${h}`);
      }
      task.update(null);
      privacy.focus();
      privacy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.activeElement).toBe(privacy);
      expect(visibleRect(document.querySelector('.aw-first-light'))).not.toBeNull();
    } finally {
      task.destroy();
      fl.stop();
    }
  });
  it('mounts only compact corner essentials with zero #aw-hud-dock, duplicates, or overlaps at desktop, landscape and portrait sizes', async () => {
    await page.viewport(1440, 900);
    sk = await bootRoute('?telemetry=off');

    // Bottom launcher dock and injected launcher strips are completely gone.
    expect(document.getElementById('aw-hud-dock')).toBeNull();
    expect(document.querySelectorAll('.aw-bare-dock-strip, [data-aw-launcher]')).toHaveLength(0);

    // Core essentials remain mounted and compact.
    expect(visibleRect(document.querySelector('[data-panel="compass"]'))).not.toBeNull();
    expect(
      visibleRect(document.querySelector('[data-panel="help"] .aw-help-trigger')),
    ).not.toBeNull();
    expect(visibleRect(document.querySelector('[data-panel="options"] button'))).not.toBeNull();
    expect(
      visibleRect(document.querySelector('[data-panel="tool-dock"] .aw-tooldock-open')),
    ).not.toBeNull();
    expect(visibleRect(document.querySelector('[data-panel="mode"]'))).not.toBeNull();
    expect(visibleRect(document.querySelector('[data-panel="ring-picker"]'))).not.toBeNull();
    expect(
      document
        .querySelector('[data-panel="ring-picker"] button.aw-collapse')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(visibleRect(document.querySelector('[data-panel="time"]'))).not.toBeNull();
    expect(
      document
        .querySelector('[data-panel="time"] button.aw-collapse')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    // Survey remains hidden until a surface hit arrives, and starts collapsed once populated.
    expect(document.querySelector('[data-panel="survey-readout"]')).not.toBeNull();
    expect(visibleRect(document.querySelector('[data-panel="share"]'))).not.toBeNull();
    expect(visibleRect(document.querySelector('[data-panel="telemetry-notice"]'))).not.toBeNull();

    // Every secondary resting pill/trigger is absent or hidden on bare `/`.
    const secondarySelectors = [
      '.aw-cg-trigger',
      '.aw-rm-trigger',
      '.aw-atlas-trigger',
      '.aw-fg-pill',
      '.aw-ej-trigger',
      '.aw-fa-pill',
      '.aw-sm-pill',
      '.aw-se-pill',
      '.aw-live-presence',
      '[data-panel="cairns"] button',
      '[data-panel="artifacts"] button',
      '[data-panel="echo-stones"] button',
      '[data-panel="fauna-guide"] button',
      '[data-panel="field-journal"] button',
      '.aw-flaghub-open',
      '.aw-cap-mute',
      '.aw-cap-toggle',
    ];
    for (const sel of secondarySelectors) {
      expect(
        visibleRect(document.querySelector(sel)),
        `${sel} must stay hidden on bare /`,
      ).toBeNull();
    }

    // Zero duplicate visible `?` / Journal / Autopilot / Mute triggers at rest.
    const visibleButtons = [...document.querySelectorAll('button')].filter(
      (b) => visibleRect(b) !== null,
    );
    const helpTriggers = visibleButtons.filter((b) => (b.textContent ?? '').includes('?'));
    expect(helpTriggers).toHaveLength(1);
    expect(
      visibleButtons.filter((b) =>
        /\b(Journal|Autopilot|Ring Map|Sound:)\b/.test(b.textContent ?? ''),
      ),
    ).toHaveLength(0);

    // Fine pointer, no ui-mobile-layout: both panels must stay visible. Check the
    // compass against every panel; lower HUD collisions are tracked in #6592.
    const compass = document.querySelector('[data-panel="compass"]');
    const picker = document.querySelector('[data-panel="ring-picker"]');
    const toggle = picker?.querySelector<HTMLButtonElement>('button.aw-collapse');
    for (const width of [721, 730, 745, 761, 844]) {
      await page.viewport(width, 390);
      const tape = visibleRect(compass);
      const share = visibleRect(document.querySelector('[data-panel="share"]'));
      assert(tape && share && picker && toggle);
      expect.soft(share.left - tape.right, `Share gap at ${width}`).toBeGreaterThanOrEqual(4);
      expect(visibleRect(picker)).not.toBeNull();
      for (const panel of document.querySelectorAll('#arcward-ui .aw-panel')) {
        const rect = visibleRect(panel);
        if (panel === compass || !rect) continue;
        expect(
          rectsOverlap(tape, rect),
          `compass overlapped ${panel.getAttribute('data-panel')} at ${width}x390`,
        ).toBe(false);
      }
      toggle.click();
      expect(visibleRect(picker.querySelector('.aw-body'))).not.toBeNull();
      const classSelect = visibleRect(picker.querySelector('select'));
      assert(classSelect);
      expect(classSelect.width).toBeGreaterThanOrEqual(80);
      const gap = tape.left - picker.getBoundingClientRect().right;
      expect.soft(gap, `expanded picker gap at ${width}`).toBeGreaterThanOrEqual(4);
      expect
        .soft(picker.scrollWidth, `picker overflow at ${width}`)
        .toBeLessThanOrEqual(picker.clientWidth);
      toggle.click();
    }

    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.viewport(w, h);
      await new Promise((r) => setTimeout(r, 40));
      const panels = [...document.querySelectorAll('#arcward-ui .aw-panel')]
        .map((el) => ({ id: el.getAttribute('data-panel') ?? 'unknown', rect: visibleRect(el) }))
        .filter((item): item is { id: string; rect: DOMRect } => item.rect !== null);
      for (let i = 0; i < panels.length; i++) {
        for (let j = i + 1; j < panels.length; j++) {
          const a = panels[i];
          const b = panels[j];
          if (!a || !b) continue;
          expect(rectsOverlap(a.rect, b.rect), `${a.id} and ${b.id} overlapped at ${w}x${h}`).toBe(
            false,
          );
        }
      }
    }
  });

  it('keeps Report and Back to solo in reach on a shared arrival (#6894)', async () => {
    const pathname = '/w/sill-weir/fon-bol/21.855,-29.768';
    sk = await bootRoute('?flags=no-live-presence,shared-edits&telemetry=off', { pathname });
    // Presence reads the window pathname rather than the skeleton's injected location.
    const presence = attachLivePresence(sk.app, {
      pathname,
      manualTickOnly: true,
      createSocket: vi.fn(),
    });
    const report = mountReportPanel({ doc: document, candidates: () => [], send: vi.fn() });
    try {
      const back = await vi.waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '.aw-sw-entry[data-mode="shared"] button',
        );
        assert(button);
        return button;
      });
      for (const [w, h] of [
        [1440, 900],
        [768, 432],
        [390, 844],
      ] as const) {
        await page.viewport(w, h);
        await new Promise((r) => setTimeout(r, 60));
        expect(visibleRect(document.querySelector('.aw-live-presence'))).not.toBeNull();
        expect(visibleRect(back)).not.toBeNull();
        expect(visibleRect(report.trigger)).not.toBeNull();
        checkHud(`shared ${w}x${h}`);
        if (w === 390) {
          // Exercise a wrapped mode panel, independent of font metrics and lazy tools.
          const mode = document.querySelector<HTMLElement>('.aw-top-right > .aw-p-mode');
          assert(mode);
          mode.style.minHeight = '160px';
          checkHud('shared with expanded mode controls');
        }
      }
      report.trigger.focus();
      report.trigger.click();
      expect(report.dialog.open).toBe(true);
      report.dialog.close();
      await vi.waitFor(() => expect(document.activeElement).toBe(report.trigger));
    } finally {
      report.destroy();
      presence.stop();
    }
  });

  it('offers the vehicle cycle directly on Explore and keeps Tools keyboard access', async () => {
    sk = await bootRoute('?telemetry=off');
    const tools = document.querySelector<HTMLButtonElement>('.aw-tooldock-open');
    const craft = document.querySelector<HTMLButtonElement>('.aw-p-craft .aw-collapse');
    assert(tools && craft);
    await vi.waitFor(() => expect(document.documentElement.dataset.chudCraft).toBe('hide'));
    expect(visibleRect(craft)).not.toBeNull();
    expect(craft.textContent).toContain('Choose vehicle');
    craft.click();
    const choices = document.querySelectorAll<HTMLButtonElement>('.aw-p-craft [data-craft-tier]');
    expect([...choices].map((button) => button.textContent)).toEqual([
      'Foot',
      'Suit',
      'Flycycle',
      'Ship',
    ]);
    for (const choice of choices) expect(visibleRect(choice)).not.toBeNull();
    craft.click();
    tools.focus();
    tools.click();
    const action = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        'dialog[open] button[data-tool-id="craft"]',
      );
      assert(button);
      return button;
    });
    action.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(craft));
    expect(visibleRect(craft)).not.toBeNull();
    craft.click();
    expect(visibleRect(craft)).not.toBeNull();
    expect(craft.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(craft);
  });

  it('opens tucked History from Tools search and returns keyboard focus (#6894)', async () => {
    sk = await bootRoute('?telemetry=off');
    const tools = document.querySelector<HTMLButtonElement>('.aw-tooldock-open');
    assert(tools);
    await vi.waitFor(() => expect(document.querySelector('.aw-eh-trigger')).not.toBeNull());
    expect(visibleRect(document.querySelector('.aw-eh-trigger'))).toBeNull();
    tools.focus();
    tools.click();
    const search = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('dialog[open] .aw-tooldock-search');
      assert(input);
      return input;
    });
    search.value = 'Exploration History';
    search.dispatchEvent(new Event('input'));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const history = document.querySelector<HTMLDialogElement>('.aw-eh-dialog[open]');
    assert(history);
    history.close();
    await vi.waitFor(() => expect(document.activeElement).toBe(tools));
  });

  it('opens tucked bare-core & lazy panels cleanly via Tools and Options arcward:open-tool without page reload', async () => {
    sk = await bootRoute('?telemetry=off');

    // Open lazy-launched Flight Autopilot via Options quick launcher event (`arcward:open-tool`) cleanly without reload.
    const openAutopilot = new CustomEvent(OPTIONS_OPEN_TOOL_EVENT, {
      cancelable: true,
      detail: { id: 'flight-autopilot', flag: 'flight-autopilot' },
    });
    expect(document.dispatchEvent(openAutopilot)).toBe(false);
    await vi.waitFor(
      () => {
        const dlg = document.querySelector<HTMLDialogElement>('dialog.aw-fa-dialog');
        if (!dlg?.open) throw new Error('waiting for flight-autopilot dialog open');
      },
      { interval: 10, timeout: 10_000 },
    );
    document.querySelector<HTMLDialogElement>('dialog.aw-fa-dialog')?.close();

    // Open Flag Hub via Tools dock button cleanly without page reload.
    const tdTrigger = document.querySelector<HTMLButtonElement>(
      '[data-panel="tool-dock"] .aw-tooldock-open',
    );
    tdTrigger?.click();
    const tdDialog = await vi.waitFor(
      () => {
        const d = document.querySelector<HTMLDialogElement>('dialog.aw-tooldock-dialog');
        if (!d?.open) throw new Error('waiting for tool-dock dialog');
        return d;
      },
      { interval: 10, timeout: 5_000 },
    );
    const flagHubBtn = tdDialog.querySelector<HTMLButtonElement>('button[data-tool-id="flag-hub"]');
    expect(flagHubBtn).not.toBeNull();
    flagHubBtn?.click();
    await vi.waitFor(
      () => {
        const dlg = document.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog');
        if (!dlg?.open) throw new Error('waiting for flag-hub dialog open');
      },
      { interval: 10, timeout: 5_000 },
    );
    document.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog')?.close();

    // Verify demoted secondary panels (`world-lab`, `ring-minimap`, `sound-mixer`) stay off on bare /
    // and activate cleanly when opted in via `?flags=world-lab,ring-minimap,sound-mixer`.
    sk.stop();
    // Open as soon as Tools is available, without a head start for the bridge import.
    sk = await bootRoute('?flags=world-lab,ring-minimap,sound-mixer&telemetry=off', {
      settle: false,
    });
    const openWorldLab = new CustomEvent(OPTIONS_OPEN_TOOL_EVENT, {
      cancelable: true,
      detail: { id: 'world-lab', flag: 'world-lab' },
    });
    // The dock consumes open-tool even if no World Lab listener accepted its request.
    const requests: Event[] = [];
    const capture = (event: Event) => requests.push(event);
    document.addEventListener('arcward:open-world-lab', capture);
    try {
      expect(document.dispatchEvent(openWorldLab)).toBe(false);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.defaultPrevented).toBe(true);
    } finally {
      document.removeEventListener('arcward:open-world-lab', capture);
    }
    await vi.waitFor(
      () => {
        const dlg = document.querySelector<HTMLDialogElement>('dialog.aw-worldlab-dialog');
        if (!dlg) throw new Error('waiting for opt-in world-lab dialog mount');
        if (!dlg.open) throw new Error('waiting for mounted world-lab dialog to open');
      },
      { interval: 10, timeout: 10_000 },
    );
    document.querySelector<HTMLDialogElement>('dialog.aw-worldlab-dialog')?.close();

    const openMap = new CustomEvent(OPTIONS_OPEN_TOOL_EVENT, {
      cancelable: true,
      detail: { id: 'ring-minimap', flag: 'ring-minimap' },
    });
    expect(document.dispatchEvent(openMap)).toBe(false);
    await vi.waitFor(
      () => {
        const card = document.querySelector<HTMLElement>('.aw-rm-card');
        if (!card || card.hidden) throw new Error('waiting for opt-in ring-minimap card open');
      },
      { interval: 10, timeout: 5_000 },
    );
  });

  it('preserves visible standalone triggers when flags are explicitly listed in ?flags=<name>', async () => {
    sk = await bootRoute(
      '?flags=ring-minimap,flight-autopilot,signal-cairns,audio-soundscape&telemetry=off',
    );

    await vi.waitFor(
      () => {
        expect(visibleRect(document.querySelector('.aw-rm-trigger'))).not.toBeNull();
        expect(visibleRect(document.querySelector('.aw-fa-pill'))).not.toBeNull();
        expect(visibleRect(document.querySelector('[data-panel="cairns"] button'))).not.toBeNull();
        expect(visibleRect(document.querySelector('.aw-cap-mute'))).not.toBeNull();
      },
      { interval: 10, timeout: 15_000 },
    );
  });

  it('graduates vista-hunts & first-lap on bare / tucked inside Discovery & Goals in Tools and Clean-View safe (#5375)', async () => {
    sk = await bootRoute('?telemetry=off');

    await vi.waitFor(
      () => {
        const names = new Set(sk?.flags.map((f) => f.name));
        expect(names.has('hero-landmarks')).toBe(true);
        expect(names.has('habitat-lights')).toBe(true);
        expect(names.has('season-look')).toBe(true);
        expect(names.has('vista-hunts')).toBe(true);
        expect(names.has('first-lap')).toBe(true);
        expect(names.has('arch-telescope')).toBe(false);
      },
      { interval: 10, timeout: 10_000 },
    );

    // At rest on bare /, vista-hunts, first-lap, and post-first-light banner stay tucked off screen.
    expect(visibleRect(document.querySelector('.aw-vista-hunt'))).toBeNull();
    expect(visibleRect(document.querySelector('.aw-fl-host'))).toBeNull();
    expect(visibleRect(document.querySelector('.aw-fl-next'))).toBeNull();

    // Opening Tools shows Discovery & Goals collapsed by default, then opens Vista Hunt cleanly.
    document
      .querySelector<HTMLButtonElement>('[data-panel="tool-dock"] .aw-tooldock-open')
      ?.click();
    const details = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLDetailsElement>(
          'dialog.aw-tooldock-dialog details.aw-tooldock-discovery',
        );
        if (!el) throw new Error('waiting for Discovery & Goals details inside Tools');
        return el;
      },
      { interval: 10, timeout: 5_000 },
    );
    expect(details.open).toBe(false);
    details.querySelector('summary')?.click();
    expect(details.open).toBe(true);

    const vistaBtn = details.querySelector<HTMLButtonElement>('button[data-tool-id="vista-hunts"]');
    expect(vistaBtn).not.toBeNull();
    vistaBtn?.click();
    await vi.waitFor(
      () => {
        expect(visibleRect(document.querySelector('.aw-vista-hunt'))).not.toBeNull();
      },
      { interval: 10, timeout: 5_000 },
    );

    // Clean view hides revealed vista-hunts, first-lap, and post-first-light continuation prompt.
    document.dispatchEvent(new CustomEvent('arcward:open-first-lap', { cancelable: true }));
    window.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: 'amber-reach',
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          target: null,
          discoveredName: 'Monolith',
          suggestions: ['vista-hunts', 'first-lap', 'lore-decoder'],
        },
      }),
    );
    const nextPrompt = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('.aw-fl-next');
        if (!el) throw new Error('waiting for .aw-fl-next prompt');
        return el;
      },
      { interval: 10, timeout: 5_000 },
    );
    document.documentElement.classList.add('aw-clean');
    const vistaRoot = document.querySelector('.aw-vista-hunt');
    expect(vistaRoot).not.toBeNull();
    expect(getComputedStyle(vistaRoot as Element).display).toBe('none');
    expect(getComputedStyle(nextPrompt).display).toBe('none');
    const lapHost = document.querySelector('.aw-fl-host');
    if (lapHost) {
      expect(getComputedStyle(lapHost).display).toBe('none');
    }
    document.documentElement.classList.remove('aw-clean');
  });

  it('preserves visible standalone vista-hunts trigger when explicitly requested via ?flags=vista-hunts', async () => {
    sk = await bootRoute('?flags=vista-hunts&telemetry=off');
    await vi.waitFor(
      () => {
        expect(visibleRect(document.querySelector('.aw-vista-hunt'))).not.toBeNull();
      },
      { interval: 10, timeout: 10_000 },
    );
  });

  it('defers .aw-first-light behind .aw-mobile-start and keeps mobile-shell overlays clear in phone layout at 390x844 and 844x390 (#6551)', async () => {
    const dev = cdp() as unknown as {
      send(method: string, params?: Record<string, unknown>): Promise<unknown>;
    };
    const setPhone = async (width: number, height: number) => {
      await page.viewport(width, height);
      await dev.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await dev.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await vi.waitFor(
        () => {
          if (!matchMedia('(pointer: coarse)').matches || innerWidth !== width) {
            throw new Error(`waiting for ${width}x${height} phone emulation`);
          }
        },
        { interval: 10, timeout: 5_000 },
      );
    };
    await setPhone(390, 844);
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    const workers: WorkerFactory = (kind) => new FakeWorker(kind) as unknown as Worker;
    sk = startSkeleton(
      {
        canvas,
        message,
        location: { pathname: '/', search: '?flags=ui-mobile-layout&telemetry=off', hash: '' },
        history: { replaceState: () => {}, state: null },
        workers,
        hasWebGPU: true,
        workerFlags: [],
        dev: false,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [...BARE_HUD_FLAGS, uiMobileLayoutFlag],
    );
    await expect(sk.app.started).resolves.toBe(true);
    await expect(sk.applied).resolves.toBe(true);
    await vi.waitFor(
      () => {
        if (!document.querySelector('#arcward-ui .aw-phone .aw-menu-btn')) {
          throw new Error('waiting for phone layout Menu button');
        }
      },
      { interval: 10, timeout: 10_000 },
    );
    const shell = installMobileShell(document, {
      canvas,
      portraitHintHideMs: 0,
      report: () => {},
    });
    const fl = attachFirstLight(sk.app, { getRingContext: () => null });
    try {
      const start = document.querySelector<HTMLButtonElement>('.aw-mobile-start');
      const flEl = document.querySelector<HTMLElement>('.aw-first-light');
      expect(start).not.toBeNull();
      expect(flEl?.hidden).toBe(true);

      start?.click();
      await shell.start();
      expect(flEl?.hidden).toBe(false);

      for (const [w, h] of [
        [390, 844],
        [844, 390],
      ] as const) {
        await setPhone(w, h);
        await new Promise((r) => setTimeout(r, 40));
        const hintEl = document.querySelector<HTMLElement>('.aw-mobile-hint');
        if (h > w) expect(visibleRect(hintEl)).not.toBeNull();
        else expect(visibleRect(hintEl)).toBeNull();

        const flRect = visibleRect(flEl);
        expect(flRect).not.toBeNull();
        if (!flRect) continue;
        const items = [
          hintEl,
          document.querySelector<HTMLElement>('.aw-mobile-full'),
          document.querySelector<HTMLElement>('#arcward-ui .aw-phone .aw-menu-btn'),
          ...document.querySelectorAll('#arcward-ui .aw-panel'),
        ]
          .map((el) => ({
            el,
            label: el?.getAttribute('data-panel') ?? el?.className ?? 'unknown',
            rect: visibleRect(el),
          }))
          .filter(
            (item): item is { el: Element; label: string; rect: DOMRect } =>
              item.el !== null && item.rect !== null,
          );
        for (const item of items) {
          expect(
            rectsOverlap(flRect, item.rect),
            `.aw-first-light overlapped ${item.label} at ${w}x${h}`,
          ).toBe(false);
        }
        // Also verify zero pairwise overlap among visible phone HUD panels at landscape/portrait.
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i];
            const b = items[j];
            if (!a || !b || a.el.contains(b.el) || b.el.contains(a.el)) continue;
            expect(
              rectsOverlap(a.rect, b.rect),
              `${a.label} overlapped ${b.label} at ${w}x${h}`,
            ).toBe(false);
          }
        }
      }
    } finally {
      fl.stop();
      shell.dispose();
      await dev.send('Emulation.clearDeviceMetricsOverride');
      await dev.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
  });
});
