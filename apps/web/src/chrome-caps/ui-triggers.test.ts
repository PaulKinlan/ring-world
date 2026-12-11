// Unit tests for progressive, zero-cold-boot Chrome Capabilities UI triggers
// (`Refs #4800`, `Refs #4801`).
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { AudioOutputContextLike } from '../audio/output-device.ts';
import type { ClipCaptureCanvasLike, ClipCaptureSession } from '../clip-capture/types.ts';
import type { PipHudHandle, PipOpenerWindowLike } from '../pip-hud/types.ts';
import {
  AUDIO_SINK_CHANGE_EVENT,
  attachFieldGuideAiTranslate,
  attachJournalAiSummary,
  attachOptionsChromeCaps,
  attachPhotoStudioClipCapture,
  hasAudioOutputSelectionFeature,
  hasBuiltinSummarizerFeature,
  hasBuiltinTranslatorFeature,
  hasDocumentPipFeature,
  hasFlightClipCaptureFeature,
} from './index.ts';

// ---------------------------------------------------------------------------
// Minimal deterministic Fake DOM for Node testing
// ---------------------------------------------------------------------------

class FakeNode {
  readonly tagName: string;
  id = '';
  className = '';
  type = '';
  value = '';
  textContent = '';
  title = '';
  hidden = false;
  disabled = false;
  href = '';
  download = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentNode: FakeNode | null = null;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<EventListener>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
  }

  get options(): FakeNode[] {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }

  get selectedIndex(): number {
    const opts = this.options;
    const idx = opts.findIndex((o) => o.value === this.value);
    return Math.max(idx, 0);
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION' && this.children.length === 1) {
      this.value = child.value;
    }
    return child;
  }

  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.children.splice(idx, 0, child);
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(type: string, fn: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) fn({ type, target: this } as unknown as Event);
  }

  click(): void {
    if (!this.disabled) this.dispatch('click');
  }

  queryByAttr(attr: string, value: string): FakeNode | null {
    for (const c of this.children) {
      if (c.attrs.get(attr) === value) return c;
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        if (c.dataset[camel] === value) return c;
      }
      const nested = c.queryByAttr(attr, value);
      if (nested) return nested;
    }
    return null;
  }
}

function makeFakeDoc() {
  const body = new FakeNode('body');
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const doc = {
    body,
    createElement(tag: string) {
      return new FakeNode(tag);
    },
    dispatchEvent(ev: Event) {
      dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
      return true;
    },
  };
  return { doc: doc as unknown as Document, body, dispatched };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------
// 1. Synchronous feature-detection probes
// ---------------------------------------------------------------------------

describe('Chrome Capabilities feature-detection probes', () => {
  it('detects supported APIs cleanly and degrades to false on unsupported or throwing hosts', () => {
    expect(hasDocumentPipFeature({})).toBe(false);
    expect(
      hasDocumentPipFeature({
        documentPictureInPicture: { requestWindow: () => Promise.resolve({}) },
      }),
    ).toBe(true);

    expect(hasAudioOutputSelectionFeature({})).toBe(false);
    class FakeAudioCtx {
      setSinkId() {
        return Promise.resolve();
      }
    }
    expect(hasAudioOutputSelectionFeature({ AudioContext: FakeAudioCtx })).toBe(true);

    expect(hasFlightClipCaptureFeature({})).toBe(false);
    expect(hasFlightClipCaptureFeature({ VideoEncoder: () => {}, VideoFrame: () => {} })).toBe(
      true,
    );

    expect(hasBuiltinSummarizerFeature({})).toBe(false);
    expect(hasBuiltinSummarizerFeature({ Summarizer: { create: () => Promise.resolve({}) } })).toBe(
      true,
    );
    expect(
      hasBuiltinSummarizerFeature({ ai: { summarizer: { create: () => Promise.resolve({}) } } }),
    ).toBe(true);

    expect(hasBuiltinTranslatorFeature({})).toBe(false);
    expect(hasBuiltinTranslatorFeature({ Translator: { create: () => Promise.resolve({}) } })).toBe(
      true,
    );
    expect(
      hasBuiltinTranslatorFeature({ ai: { translator: { create: () => Promise.resolve({}) } } }),
    ).toBe(true);

    const hostile = Object.defineProperties(
      {},
      {
        documentPictureInPicture: {
          get: () => {
            throw new Error('denied');
          },
        },
        AudioContext: {
          get: () => {
            throw new Error('denied');
          },
        },
        VideoEncoder: {
          get: () => {
            throw new Error('denied');
          },
        },
        Summarizer: {
          get: () => {
            throw new Error('denied');
          },
        },
        Translator: {
          get: () => {
            throw new Error('denied');
          },
        },
      },
    );
    expect(hasDocumentPipFeature(hostile)).toBe(false);
    expect(hasAudioOutputSelectionFeature(hostile)).toBe(false);
    expect(hasFlightClipCaptureFeature(hostile)).toBe(false);
    expect(hasBuiltinSummarizerFeature(hostile)).toBe(false);
    expect(hasBuiltinTranslatorFeature(hostile)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Options Drawer (Document PiP + AudioContext.setSinkId)
// ---------------------------------------------------------------------------

describe('attachOptionsChromeCaps', () => {
  it('mounts 0 DOM and invokes 0 lazy loaders when unsupported', () => {
    const { doc } = makeFakeDoc();
    const pipHost = new FakeNode('div');
    const audioHost = new FakeNode('section');
    const loadPipHud = vi.fn();
    const loadOutputDevice = vi.fn();

    const handle = attachOptionsChromeCaps({
      app: null,
      doc,
      win: {} as PipOpenerWindowLike,
      pipHost: pipHost as unknown as HTMLElement,
      audioHost: audioHost as unknown as HTMLElement,
      loadPipHud,
      loadOutputDevice,
    });
    handle.onOpen();
    expect(pipHost.children).toHaveLength(0);
    expect(audioHost.children).toHaveLength(0);
    expect(loadPipHud).not.toHaveBeenCalled();
    expect(loadOutputDevice).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('pre-warms lazy PiP & Audio Output on drawer open, toggles PiP, switches sink, and cleans up', async () => {
    const { doc, dispatched } = makeFakeDoc();
    const pipHost = new FakeNode('div');
    const audioHost = new FakeNode('section');
    const statuses: string[] = [];

    let pipOpen = false;
    let onStateChangeCb: ((s: 'closed' | 'open') => void) | undefined;
    const pipDispose = vi.fn();
    const fakePipHandle: PipHudHandle = {
      supported: true,
      get state() {
        return pipOpen ? 'open' : 'closed';
      },
      pipWindow: null,
      async open() {
        pipOpen = true;
        onStateChangeCb?.('open');
        return true;
      },
      close() {
        pipOpen = false;
        onStateChangeCb?.('closed');
      },
      async toggle() {
        if (pipOpen) {
          this.close();
          return false;
        }
        return this.open();
      },
      update: () => ({}) as ReturnType<PipHudHandle['update']>,
      dispose: pipDispose,
    };

    const loadPipHud = vi.fn(async () => ({
      createPipHudController: (
        _app: App | null | undefined,
        opts?: { onStateChange?: (s: 'closed' | 'open') => void },
      ) => {
        onStateChangeCb = opts?.onStateChange;
        return fakePipHandle;
      },
    })) as unknown as NonNullable<Parameters<typeof attachOptionsChromeCaps>[0]['loadPipHud']>;

    const stopWatch = vi.fn();
    const setSinkCalls: Array<{ ctx: AudioOutputContextLike; sinkId: string }> = [];
    const loadOutputDevice = vi.fn(async () => ({
      SILENT_AUDIO_SINK_ID: 'silent',
      listAudioOutputDevices: async () => [
        { deviceId: 'default', label: 'System Default', groupId: 'g0', isDefault: true },
        { deviceId: 'usb-dac', label: 'Studio USB DAC', groupId: 'g1', isDefault: false },
      ],
      setAudioContextSinkId: async (ctx: AudioOutputContextLike, sinkId: string) => {
        setSinkCalls.push({ ctx, sinkId });
        return { ok: true as const, sinkId, muted: sinkId === 'silent' };
      },
      watchAudioOutputChanges: () => stopWatch,
    })) as unknown as NonNullable<
      Parameters<typeof attachOptionsChromeCaps>[0]['loadOutputDevice']
    >;

    class FakeAudioCtx {
      setSinkId() {
        return Promise.resolve();
      }
    }
    const fakeCtx: AudioOutputContextLike = { state: 'running', setSinkId: async () => {} };
    const win = {
      documentPictureInPicture: { requestWindow: async () => ({}) },
      AudioContext: FakeAudioCtx,
    } as unknown as PipOpenerWindowLike;

    const handle = attachOptionsChromeCaps({
      app: null,
      doc,
      win,
      pipHost: pipHost as unknown as HTMLElement,
      audioHost: audioHost as unknown as HTMLElement,
      getAudioContexts: () => [fakeCtx],
      onStatus: (s) => statuses.push(s),
      loadPipHud,
      loadOutputDevice,
    });

    // Strictly lazy before drawer opens!
    expect(loadPipHud).not.toHaveBeenCalled();
    expect(loadOutputDevice).not.toHaveBeenCalled();

    const pipBtn = pipHost.queryByAttr('data-chrome-cap', 'pip-hud');
    const select = audioHost.queryByAttr('data-chrome-cap', 'audio-output-select');
    expect(pipBtn).not.toBeNull();
    expect(select).not.toBeNull();

    handle.onOpen();
    await flushMicrotasks();
    expect(loadPipHud).toHaveBeenCalledTimes(1);
    expect(loadOutputDevice).toHaveBeenCalledTimes(1);
    expect(select?.options.map((o) => o.value)).toEqual(['default', 'silent', 'usb-dac']);

    // Click Pop out Mini-HUD -> toggles open cleanly.
    pipBtn?.click();
    await flushMicrotasks();
    expect(pipBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(pipBtn?.textContent).toBe('Return Mini-HUD');
    expect(statuses.some((s) => s.includes('Popped out live telemetry Mini-HUD'))).toBe(true);

    // Switch Audio Output to USB DAC -> updates AudioContext & dispatches event.
    if (select) {
      select.value = 'usb-dac';
      select.dispatch('change');
    }
    await flushMicrotasks();
    expect(setSinkCalls).toEqual([{ ctx: fakeCtx, sinkId: 'usb-dac' }]);
    expect(dispatched.some((d) => d.type === AUDIO_SINK_CHANGE_EVENT)).toBe(true);
    expect(statuses.some((s) => s.includes('Studio USB DAC'))).toBe(true);

    handle.dispose();
    expect(pipDispose).toHaveBeenCalledTimes(1);
    expect(stopWatch).toHaveBeenCalledTimes(1);
    expect(pipHost.children).toHaveLength(0);
    expect(audioHost.children).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Photo Studio: WebCodecs Flight Clip Capture
// ---------------------------------------------------------------------------

describe('attachPhotoStudioClipCapture', () => {
  it('hides when unsupported and lazily captures + saves a clip when supported', async () => {
    const { doc } = makeFakeDoc();
    const actionsHost = new FakeNode('div');
    const statuses: string[] = [];

    // Unsupported host -> 0 DOM.
    const unsupported = attachPhotoStudioClipCapture({
      doc,
      win: {},
      actionsHost: actionsHost as unknown as HTMLElement,
      getCanvas: () => null,
      getRingSlug: () => 'alder',
      onStatus: (s) => statuses.push(s),
    });
    expect(actionsHost.children).toHaveLength(0);
    unsupported.dispose();

    // Supported WebCodecs host -> lazy import only on click!
    const abortSpy = vi.fn();
    const fakeSession: ClipCaptureSession = {
      backend: 'webcodecs',
      width: 640,
      height: 360,
      fps: 60,
      maxDurationMs: 15_000,
      maxBytes: 1_000_000,
      captureFrame: () => true,
      async finish() {
        return {
          ok: true,
          backend: 'webcodecs',
          blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          mimeType: 'video/webm',
          codec: 'vp09.00.10.08',
          width: 640,
          height: 360,
          durationMs: 2_500,
          framesCaptured: 150,
          framesDropped: 0,
        };
      },
      abort: abortSpy,
    };
    const loadClipCapture = vi.fn(async () => ({
      createFlightClipCapture: async () => fakeSession,
    })) as unknown as NonNullable<
      Parameters<typeof attachPhotoStudioClipCapture>[0]['loadClipCapture']
    >;

    const captured: string[] = [];
    const handle = attachPhotoStudioClipCapture({
      doc,
      win: { VideoEncoder: () => {}, VideoFrame: () => {} },
      actionsHost: actionsHost as unknown as HTMLElement,
      getCanvas: () => ({ width: 640, height: 360 }) as ClipCaptureCanvasLike,
      getRingSlug: () => 'Amber Hollow',
      onStatus: (s) => statuses.push(s),
      onClipCaptured: (_res, filename) => captured.push(filename),
      loadClipCapture,
    });

    const btn = actionsHost.queryByAttr('data-action', 'record-clip');
    expect(btn).not.toBeNull();
    expect(loadClipCapture).not.toHaveBeenCalled();

    btn?.click();
    await flushMicrotasks();
    expect(loadClipCapture).toHaveBeenCalledTimes(1);
    expect(btn?.getAttribute('aria-pressed')).toBe('true');
    expect(btn?.textContent).toBe('Stop Flight Clip');

    btn?.click();
    await flushMicrotasks();
    expect(btn?.getAttribute('aria-pressed')).toBe('false');
    expect(captured).toEqual(['arcward-clip-amber-hollow.webm']);
    expect(statuses.some((s) => s.includes('Saved flight clip (2.5 s'))).toBe(true);

    handle.dispose();
    expect(actionsHost.children).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 4. Expedition Journal (Summarizer) & Field Guide (Translator) + 0 B Guard
// ---------------------------------------------------------------------------

describe('Built-in AI Journal Summarizer & Field Guide Translator', () => {
  it('lazily summarizes journal entries, translates field notes, and degrades cleanly on failure', async () => {
    const { doc } = makeFakeDoc();
    const ejActions = new FakeNode('div');
    const ejDialog = new FakeNode('dialog');
    const ejStatus = new FakeNode('p');
    ejDialog.appendChild(ejStatus);
    const ejStatuses: string[] = [];

    // Unsupported -> 0 DOM.
    const noSum = attachJournalAiSummary({
      doc,
      win: {},
      actionsHost: ejActions as unknown as HTMLElement,
      summaryParent: ejDialog as unknown as HTMLElement,
      insertBeforeEl: ejStatus as unknown as HTMLElement,
      getDigestInput: () => [],
      onStatus: (s) => ejStatuses.push(s),
    });
    expect(ejActions.children).toHaveLength(0);
    noSum.dispose();

    const loadAi = vi.fn(async () => ({
      summarizeExpedition: async () => ({
        ok: true as const,
        summary: '• Explored Alder canyon at 420 m AGL.',
        availability: 'available' as const,
      }),
      translateFieldText: async (_text: string, opts: { targetLanguage: string }) => ({
        ok: true as const,
        translatedText: 'Nota de campo traducida.',
        sourceLanguage: 'en',
        targetLanguage: opts.targetLanguage,
        availability: 'available' as const,
      }),
    })) as unknown as NonNullable<Parameters<typeof attachJournalAiSummary>[0]['loadBuiltinAi']>;

    const sumHandle = attachJournalAiSummary({
      doc,
      win: { Summarizer: { create: async () => ({}) } },
      actionsHost: ejActions as unknown as HTMLElement,
      summaryParent: ejDialog as unknown as HTMLElement,
      insertBeforeEl: ejStatus as unknown as HTMLElement,
      getDigestInput: () => [{ title: 'Canyon rim', ring: 'Alder', altitudeM: 420 }],
      onStatus: (s) => ejStatuses.push(s),
      loadBuiltinAi: loadAi,
    });

    const sumBtn = ejActions.queryByAttr('data-action', 'summarize-trip');
    const sumCard = ejDialog.queryByAttr('data-chrome-cap', 'ai-summary-card');
    expect(sumBtn).not.toBeNull();
    expect(sumCard?.hidden).toBe(true);
    expect(loadAi).not.toHaveBeenCalled();

    sumBtn?.click();
    await flushMicrotasks();
    expect(loadAi).toHaveBeenCalledTimes(1);
    expect(sumCard?.hidden).toBe(false);
    expect(sumCard?.children[1]?.textContent).toBe('• Explored Alder canyon at 420 m AGL.');

    sumCard?.queryByAttr('data-action', 'dismiss-ai-summary')?.click();
    expect(sumCard?.hidden).toBe(true);
    sumHandle.dispose();
    expect(ejActions.children).toHaveLength(0);

    // Field Guide Translator.
    const fgActions = new FakeNode('div');
    const fgDialog = new FakeNode('dialog');
    const fgBanner = new FakeNode('div');
    fgDialog.appendChild(fgBanner);
    const fgStatuses: string[] = [];

    const trHandle = attachFieldGuideAiTranslate({
      doc,
      win: { Translator: { create: async () => ({}) } },
      actionsHost: fgActions as unknown as HTMLElement,
      cardParent: fgDialog as unknown as HTMLElement,
      insertBeforeEl: fgBanner as unknown as HTMLElement,
      getNoteText: () => 'Alder Open Ring · 0.99 g',
      onStatus: (s) => fgStatuses.push(s),
      loadBuiltinAi: loadAi,
    });

    const trBtn = fgActions.queryByAttr('data-action', 'translate-field-note');
    const trSelect = fgActions.queryByAttr('data-chrome-cap', 'translate-lang');
    const trCard = fgDialog.queryByAttr('data-chrome-cap', 'ai-translation-card');
    expect(trBtn).not.toBeNull();
    expect(trSelect).not.toBeNull();
    expect(trCard?.hidden).toBe(true);

    if (trSelect) trSelect.value = 'es';
    trBtn?.click();
    await flushMicrotasks();
    expect(trCard?.hidden).toBe(false);
    expect(trCard?.children[1]?.textContent).toBe('Nota de campo traducida.');
    expect(fgStatuses.some((s) => s.includes('ES on device'))).toBe(true);

    trCard?.queryByAttr('data-action', 'dismiss-translation')?.click();
    expect(trCard?.hidden).toBe(true);
    trHandle.dispose();
    expect(fgActions.children).toHaveLength(0);
  });

  it('keeps 0 B cold-boot static imports across bare / entries and lazy ui-triggers', () => {
    const triggerSources = import.meta.glob(['./ui-triggers.ts'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    const uiTriggersSrc = triggerSources['./ui-triggers.ts'] ?? '';
    expect(uiTriggersSrc.length).toBeGreaterThan(100);
    // Must never statically import runtime values from heavy capability packages.
    expect(uiTriggersSrc).not.toMatch(
      /^\s*import\s+(?!type\b)[^'"]*['"]\.\.\/(?:pip-hud|clip-capture|builtin-ai|audio\/output-device)/m,
    );

    const coldBootSources = import.meta.glob(
      ['../main.ts', '../app.ts', '../skeleton/wire.ts', '../skeleton/flags.ts'],
      { query: '?raw', import: 'default', eager: true },
    ) as Record<string, string>;
    expect(Object.keys(coldBootSources).length).toBeGreaterThanOrEqual(4);
    for (const [path, src] of Object.entries(coldBootSources)) {
      expect(src, `${path} must not statically import chrome-caps`).not.toMatch(
        /^\s*import\s+[^'"]*['"][^'"]*(?:chrome-caps|pip-hud|clip-capture|builtin-ai|output-device)/m,
      );
    }
  });
});
