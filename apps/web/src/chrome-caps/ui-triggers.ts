// Lazy, strictly progressive UI triggers for Chrome Capabilities (`Refs #4800`, `Refs #4801`):
// - Document Picture-in-Picture Telemetry Mini-HUD (Options Drawer)
// - AudioContext.setSinkId() Output Device Picker (Options Drawer)
// - WebCodecs 60 fps Flight Clip Capture (Photo Studio)
// - Built-in AI On-Device Trip Summarizer (Expedition Journal)
// - Built-in AI On-Device Field Guide Translator (Field Guide)
//
// Zero static imports of `../pip-hud/*`, `../clip-capture/*`, `../audio/output-device.ts`, or
// `../builtin-ai/*` — every backing module loads strictly via dynamic `import(...)` on demand
// so bare `/` cold boot stays 0 B unchanged (#4765).
import type { App } from '../app.ts';
import type { AudioOutputContextLike } from '../audio/output-device.ts';
import type { BuiltinAiEnvironment, ExpeditionDigestEntry } from '../builtin-ai/index.ts';
import type {
  ClipCaptureCanvasLike,
  ClipCaptureResult,
  ClipCaptureRuntimeGlobals,
  ClipCaptureSession,
} from '../clip-capture/index.ts';
import type { PipHudHandle, PipOpenerWindowLike } from '../pip-hud/index.ts';
import {
  type SharedRafHandle,
  type SharedRafWindowLike,
  subscribeSharedRaf,
} from '../shared/raf-loop.ts';

export const AUDIO_SINK_CHANGE_EVENT = 'arcward:audio-sink-change';

export interface AudioSinkChangeDetail {
  readonly sinkId: string;
  readonly label: string;
  readonly muted: boolean;
}

export interface ChromeCapsTriggerHandle {
  /** Called lazily when the hosting panel/dialog opens (pre-warms supported capabilities). */
  onOpen(): void;
  /** Cleans up active sessions, listeners, and DOM nodes idempotently. */
  dispose(): void;
}

export const TRANSLATION_TARGET_LANGUAGES: ReadonlyArray<{
  readonly code: string;
  readonly label: string;
}> = [
  { code: 'es', label: 'Español (es)' },
  { code: 'fr', label: 'Français (fr)' },
  { code: 'de', label: 'Deutsch (de)' },
  { code: 'ja', label: '日本語 (ja)' },
  { code: 'pt', label: 'Português (pt)' },
];

type RuntimeGlobalsLike = Record<string, unknown>;

function resolveGlobals(win?: unknown): RuntimeGlobalsLike | null {
  if (win && typeof win === 'object') return win as RuntimeGlobalsLike;
  return typeof globalThis === 'object' && globalThis
    ? (globalThis as unknown as RuntimeGlobalsLike)
    : null;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown / callback errors.
  }
}

function clearElement(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

// ---------------------------------------------------------------------------
// Zero-allocation synchronous feature detection probes (0 B backing imports)
// ---------------------------------------------------------------------------

/** `true` iff Chrome's Document Picture-in-Picture API is available on `win`. */
export function hasDocumentPipFeature(win?: unknown): boolean {
  const g = resolveGlobals(win);
  if (!g) return false;
  try {
    if (!('documentPictureInPicture' in g)) return false;
    const pip = g.documentPictureInPicture as { requestWindow?: unknown } | null | undefined;
    return Boolean(pip && typeof pip === 'object' && typeof pip.requestWindow === 'function');
  } catch {
    return false;
  }
}

/** `true` iff `AudioContext.prototype.setSinkId` is supported without allocating an AudioContext. */
export function hasAudioOutputSelectionFeature(win?: unknown): boolean {
  const g = resolveGlobals(win);
  if (!g) return false;
  try {
    const ctor = g.AudioContext as
      | { readonly prototype?: { readonly setSinkId?: unknown } }
      | undefined;
    return typeof ctor?.prototype?.setSinkId === 'function';
  } catch {
    return false;
  }
}

/** `true` iff WebCodecs (`VideoEncoder` + `VideoFrame`) canvas flight clip capture is available. */
export function hasFlightClipCaptureFeature(win?: unknown): boolean {
  const g = resolveGlobals(win);
  if (!g) return false;
  try {
    return typeof g.VideoEncoder === 'function' && typeof g.VideoFrame === 'function';
  } catch {
    return false;
  }
}

/** `true` iff Chrome's Built-in AI `Summarizer` API (top-level or legacy `ai.summarizer`) exists. */
export function hasBuiltinSummarizerFeature(win?: unknown): boolean {
  const g = resolveGlobals(win);
  if (!g) return false;
  try {
    const top = g.Summarizer as { create?: unknown } | undefined;
    if (top && typeof top.create === 'function') return true;
    const legacy = (g.ai as { summarizer?: { create?: unknown } } | undefined)?.summarizer;
    return Boolean(legacy && typeof legacy.create === 'function');
  } catch {
    return false;
  }
}

/** `true` iff Chrome's Built-in AI `Translator` API (top-level or legacy `ai.translator`) exists. */
export function hasBuiltinTranslatorFeature(win?: unknown): boolean {
  const g = resolveGlobals(win);
  if (!g) return false;
  try {
    const top = g.Translator as { create?: unknown } | undefined;
    if (top && typeof top.create === 'function') return true;
    const legacy = (g.ai as { translator?: { create?: unknown } } | undefined)?.translator;
    return Boolean(legacy && typeof legacy.create === 'function');
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 1. Options Drawer: Document PiP Mini-HUD + AudioContext.setSinkId() Picker
// ---------------------------------------------------------------------------

export interface OptionsChromeCapsOptions {
  readonly app: App | null | undefined;
  readonly doc: Document;
  readonly win?: PipOpenerWindowLike | null;
  /** Container row for the progressive "Pop out Mini-HUD" button (e.g. Comfort/HUD row). */
  readonly pipHost?: HTMLElement | null;
  /** Container section for the progressive Audio Output device selector. */
  readonly audioHost?: HTMLElement | null;
  /** Optional active AudioContexts to update directly alongside `arcward:audio-sink-change`. */
  readonly getAudioContexts?: () => readonly AudioOutputContextLike[];
  /** Status callback wired to the Options Drawer's polite live region. */
  readonly onStatus?: (text: string) => void;
  /** Optional lazy module loaders for deterministic unit tests. */
  readonly loadPipHud?: () => Promise<typeof import('../pip-hud/index.ts')>;
  readonly loadOutputDevice?: () => Promise<typeof import('../audio/output-device.ts')>;
}

export function attachOptionsChromeCaps(opts: OptionsChromeCapsOptions): ChromeCapsTriggerHandle {
  const { doc, app } = opts;
  const win =
    opts.win ?? (typeof window !== 'undefined' ? (window as unknown as PipOpenerWindowLike) : null);
  const loadPip = opts.loadPipHud ?? (() => import('../pip-hud/index.ts'));
  const loadAudioOut = opts.loadOutputDevice ?? (() => import('../audio/output-device.ts'));

  let disposed = false;
  const cleanups: Array<() => void> = [];
  const onOpenHooks: Array<() => void> = [];

  // (A) Progressive Document Picture-in-Picture Mini-HUD button.
  if (opts.pipHost && hasDocumentPipFeature(win)) {
    const pipBtn = doc.createElement('button');
    pipBtn.type = 'button';
    pipBtn.className = 'aw-opt-btn';
    pipBtn.dataset.chromeCap = 'pip-hud';
    pipBtn.setAttribute('aria-pressed', 'false');
    pipBtn.textContent = 'Pop out Mini-HUD';
    pipBtn.title =
      'Pop out live telemetry & compass into an always-on-top Picture-in-Picture window';

    let pipCtrl: PipHudHandle | null = null;
    let loadingPip: Promise<PipHudHandle | null> | null = null;

    const syncPipBtn = (state: string): void => {
      if (disposed) return;
      const isOpen = state === 'open';
      pipBtn.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
      pipBtn.disabled = state === 'opening';
      pipBtn.textContent = isOpen ? 'Return Mini-HUD' : 'Pop out Mini-HUD';
    };

    const ensurePipController = (): Promise<PipHudHandle | null> => {
      if (disposed) return Promise.resolve(null);
      if (pipCtrl) return Promise.resolve(pipCtrl);
      if (loadingPip) return loadingPip;
      loadingPip = loadPip()
        .then((mod) => {
          if (disposed) return null;
          pipCtrl = mod.createPipHudController(app, {
            win,
            doc,
            onStateChange(next) {
              syncPipBtn(next);
            },
            onRestore() {
              opts.onStatus?.('Mini-HUD returned to main tab.');
            },
            onError() {
              opts.onStatus?.(
                'Picture-in-Picture requires a direct click on a supported desktop browser.',
              );
            },
          });
          syncPipBtn(pipCtrl.state);
          return pipCtrl;
        })
        .catch(() => {
          loadingPip = null;
          return null;
        });
      return loadingPip;
    };

    // Pre-warm lazy PiP module when Options Drawer opens so click -> requestWindow() stays synchronous.
    onOpenHooks.push(() => {
      void ensurePipController();
    });

    const onPipClick = (): void => {
      if (disposed) return;
      if (pipCtrl) {
        void pipCtrl.toggle().then((opened) => {
          if (!disposed && opened) {
            opts.onStatus?.('Popped out live telemetry Mini-HUD.');
          }
        });
        return;
      }
      void ensurePipController().then((ctrl) => {
        if (!ctrl || disposed) return;
        return ctrl.toggle().then((opened) => {
          if (!disposed && opened) {
            opts.onStatus?.('Popped out live telemetry Mini-HUD.');
          }
        });
      });
    };

    pipBtn.addEventListener('click', onPipClick);
    opts.pipHost.appendChild(pipBtn);
    cleanups.push(() => {
      pipBtn.removeEventListener('click', onPipClick);
      pipBtn.remove();
      safeCall(() => pipCtrl?.dispose());
      pipCtrl = null;
    });
  }

  // (B) Progressive AudioContext.setSinkId() Output Device Picker.
  if (opts.audioHost && hasAudioOutputSelectionFeature(win)) {
    const row = doc.createElement('div');
    row.className = 'aw-opt-quick-row';
    row.dataset.chromeCap = 'audio-output';

    const label = doc.createElement('label');
    label.className = 'aw-opt-item-desc';
    const selectId = 'aw-opt-audio-sink';
    label.setAttribute('for', selectId);
    label.textContent = 'Audio Output';

    const select = doc.createElement('select');
    select.id = selectId;
    select.className = 'aw-opt-select';
    select.dataset.chromeCap = 'audio-output-select';
    select.setAttribute('aria-label', 'Audio Output Device');

    const appendOpt = (value: string, text: string): void => {
      const o = doc.createElement('option');
      o.value = value;
      o.textContent = text;
      select.appendChild(o);
    };
    appendOpt('default', 'System Default Output');
    appendOpt('silent', 'Silent (No Audio Output)');

    let selectedSink = 'default';
    let audioModPromise: Promise<typeof import('../audio/output-device.ts')> | null = null;
    let stopWatch: (() => void) | null = null;
    let populatedOnce = false;

    const getAudioMod = () => {
      if (!audioModPromise) {
        audioModPromise = loadAudioOut();
      }
      return audioModPromise;
    };

    const refreshDevices = async (): Promise<void> => {
      if (disposed) return;
      try {
        const mod = await getAudioMod();
        if (disposed) return;
        const nav = (win as { navigator?: Parameters<typeof mod.listAudioOutputDevices>[0] } | null)
          ?.navigator;
        const devices = await mod.listAudioOutputDevices(nav);
        if (disposed) return;
        clearElement(select);
        appendOpt('default', 'System Default Output');
        appendOpt(mod.SILENT_AUDIO_SINK_ID, 'Silent (No Audio Output)');
        let hasSelected = selectedSink === 'default' || selectedSink === mod.SILENT_AUDIO_SINK_ID;
        for (const d of devices) {
          if (!d.deviceId || d.isDefault) continue;
          appendOpt(d.deviceId, d.label);
          if (d.deviceId === selectedSink) hasSelected = true;
        }
        select.value = hasSelected ? selectedSink : 'default';
        if (!stopWatch) {
          stopWatch = mod.watchAudioOutputChanges(
            () => {
              void refreshDevices();
            },
            { nav },
          );
        }
      } catch {
        // Keep System Default & Silent options if device enumeration fails.
      }
    };

    const onSelectChange = (): void => {
      if (disposed) return;
      const nextSink = select.value || 'default';
      selectedSink = nextSink;
      const chosenOption = select.options?.[select.selectedIndex];
      const chosenLabel = chosenOption?.textContent || nextSink;
      void getAudioMod()
        .then(async (mod) => {
          if (disposed) return;
          const contexts = opts.getAudioContexts?.() ?? [];
          let anyError = '';
          for (const ctx of contexts) {
            const outcome = await mod.setAudioContextSinkId(ctx, nextSink);
            if (!outcome.ok && outcome.reason !== 'closed') {
              anyError = outcome.message;
            }
          }
          if (disposed) return;
          const detail: AudioSinkChangeDetail = {
            sinkId: nextSink,
            label: chosenLabel,
            muted: nextSink === mod.SILENT_AUDIO_SINK_ID,
          };
          if (typeof CustomEvent === 'function') {
            try {
              doc.dispatchEvent?.(new CustomEvent(AUDIO_SINK_CHANGE_EVENT, { detail }));
            } catch {
              // Ignore synthetic dispatch failures in minimal mocks.
            }
          }
          opts.onStatus?.(
            anyError
              ? `Audio output switch failed: ${anyError}`
              : `Audio output set to ${chosenLabel}.`,
          );
        })
        .catch(() => {
          if (!disposed) opts.onStatus?.('Audio output switcher unavailable.');
        });
    };

    select.addEventListener('change', onSelectChange);
    row.appendChild(label);
    row.appendChild(select);
    opts.audioHost.appendChild(row);

    onOpenHooks.push(() => {
      if (!populatedOnce) {
        populatedOnce = true;
        void refreshDevices();
      }
    });

    cleanups.push(() => {
      select.removeEventListener('change', onSelectChange);
      safeCall(stopWatch);
      stopWatch = null;
      row.remove();
    });
  }

  return {
    onOpen() {
      if (disposed) return;
      for (const fn of onOpenHooks) safeCall(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of cleanups.splice(0).reverse()) safeCall(fn);
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Photo Studio: WebCodecs 60 fps Flight Clip Capture
// ---------------------------------------------------------------------------

export interface PhotoStudioClipCaptureOptions {
  readonly doc: Document;
  readonly win?: unknown;
  /** Action row inside Photo Studio panel (`.aw-ps-actions`). */
  readonly actionsHost: HTMLElement;
  /** Returns the active game `<canvas>` element to capture frames from. */
  readonly getCanvas: () => ClipCaptureCanvasLike | null;
  /** Returns a safe filename slug for the current ring (e.g. `'amber-hollow'`). */
  readonly getRingSlug: () => string;
  /** Updates Photo Studio's polite status line. */
  readonly onStatus: (text: string) => void;
  /** Optional callback receiving completed clips (defaults to downloading `.webm`). */
  readonly onClipCaptured?: (
    result: Extract<ClipCaptureResult, { ok: true }>,
    filename: string,
  ) => void;
  /** Optional max clip duration in ms (default `15_000`). */
  readonly maxDurationMs?: number;
  /** Optional lazy module loader for unit tests. */
  readonly loadClipCapture?: () => Promise<typeof import('../clip-capture/index.ts')>;
}

export function attachPhotoStudioClipCapture(
  opts: PhotoStudioClipCaptureOptions,
): ChromeCapsTriggerHandle {
  const { doc } = opts;
  const g = resolveGlobals(opts.win);
  if (!hasFlightClipCaptureFeature(g)) {
    return { onOpen() {}, dispose() {} };
  }

  const loadClip = opts.loadClipCapture ?? (() => import('../clip-capture/index.ts'));
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'aw-ps-secondary';
  btn.dataset.action = 'record-clip';
  btn.dataset.chromeCap = 'clip-capture';
  btn.setAttribute('aria-pressed', 'false');
  btn.textContent = 'Record Flight Clip';

  let disposed = false;
  let recording = false;
  let busy = false;
  let activeSession: ClipCaptureSession | null = null;
  let rafHandle: SharedRafHandle | null = null;

  const stopRaf = (): void => {
    safeCall(() => rafHandle?.dispose());
    rafHandle = null;
  };

  const syncBtn = (): void => {
    if (disposed) return;
    btn.setAttribute('aria-pressed', recording ? 'true' : 'false');
    btn.disabled = busy;
    btn.textContent = recording ? 'Stop Flight Clip' : 'Record Flight Clip';
  };

  const saveClipBlob = (blob: Blob, filename: string): void => {
    const urlApi =
      (g as { URL?: typeof URL } | null)?.URL ?? (typeof URL !== 'undefined' ? URL : null);
    if (!urlApi || typeof urlApi.createObjectURL !== 'function') return;
    const href = urlApi.createObjectURL(blob);
    try {
      const a = doc.createElement('a');
      a.href = href;
      a.download = filename;
      a.style.display = 'none';
      doc.body?.appendChild?.(a);
      a.click?.();
      a.remove?.();
    } finally {
      try {
        urlApi.revokeObjectURL?.(href);
      } catch {
        // Ignore URL revoke errors in mocks.
      }
    }
  };

  const finishRecording = async (): Promise<void> => {
    const session = activeSession;
    if (!session || busy) return;
    activeSession = null;
    recording = false;
    busy = true;
    stopRaf();
    syncBtn();
    opts.onStatus('Finalizing flight clip…');
    try {
      const result = await session.finish();
      if (disposed) return;
      if (result.ok) {
        const safeSlug =
          opts
            .getRingSlug()
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'arcward';
        const filename = `arcward-clip-${safeSlug}.webm`;
        if (opts.onClipCaptured) {
          opts.onClipCaptured(result, filename);
        } else {
          saveClipBlob(result.blob, filename);
        }
        const secs = (result.durationMs / 1000).toFixed(1);
        const kb = Math.max(1, Math.round(result.blob.size / 1024));
        opts.onStatus(`Saved flight clip (${secs} s · ${kb} KB · ${result.backend}).`);
      } else {
        opts.onStatus(result.message || 'Flight clip capture did not produce a clip.');
      }
    } catch {
      if (!disposed) opts.onStatus('Flight clip capture failed.');
    } finally {
      busy = false;
      syncBtn();
    }
  };

  const startRecording = async (): Promise<void> => {
    if (disposed || recording || busy) return;
    const canvas = opts.getCanvas();
    if (!canvas) {
      opts.onStatus('No active canvas available for flight clip capture.');
      return;
    }
    busy = true;
    syncBtn();
    opts.onStatus('Starting flight clip capture…');
    try {
      const mod = await loadClip();
      if (disposed) return;
      const session = await mod.createFlightClipCapture({
        canvas,
        fps: 60,
        ...(opts.maxDurationMs !== undefined ? { maxDurationMs: opts.maxDurationMs } : {}),
        globals: g as unknown as ClipCaptureRuntimeGlobals,
      });
      if (disposed) {
        session.abort();
        return;
      }
      if (session.backend === 'unsupported') {
        opts.onStatus('Hardware flight clip capture is unavailable on this device.');
        return;
      }
      activeSession = session;
      recording = true;
      opts.onStatus(`Recording flight clip (${session.backend})… Click again to save.`);
      if (session.backend === 'webcodecs') {
        const rafWin = g as unknown as SharedRafWindowLike;
        if (typeof rafWin.requestAnimationFrame === 'function') {
          rafHandle = subscribeSharedRaf(
            (nowMs) => {
              if (!activeSession || disposed) return;
              const keepGoing = activeSession.captureFrame(nowMs);
              if (!keepGoing) {
                void finishRecording();
              }
            },
            { win: rafWin, doc, intervalMs: Math.floor(1000 / Math.max(1, session.fps)) },
          );
        } else {
          session.captureFrame(0);
        }
      }
    } catch {
      if (!disposed) opts.onStatus('Could not start flight clip capture.');
    } finally {
      busy = false;
      syncBtn();
    }
  };

  const onClick = (): void => {
    if (recording) {
      void finishRecording();
    } else {
      void startRecording();
    }
  };

  btn.addEventListener('click', onClick);
  opts.actionsHost.appendChild(btn);

  return {
    onOpen() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      recording = false;
      busy = false;
      stopRaf();
      safeCall(() => activeSession?.abort());
      activeSession = null;
      btn.removeEventListener('click', onClick);
      btn.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Expedition Journal: On-Device Built-in AI Trip Summarizer
// ---------------------------------------------------------------------------

export interface JournalAiSummaryOptions {
  readonly doc: Document;
  readonly win?: unknown;
  /** Actions row inside Expedition Journal dialog (`.aw-ej-actions`). */
  readonly actionsHost: HTMLElement;
  /** Parent container to insert the dismissible summary card before `statusEl`. */
  readonly summaryParent: HTMLElement;
  readonly insertBeforeEl?: HTMLElement | null;
  /** Supplies current journal entries or markdown fallback to summarize. */
  readonly getDigestInput: () => string | readonly ExpeditionDigestEntry[];
  /** Updates Expedition Journal's polite status element. */
  readonly onStatus: (text: string) => void;
  /** Optional lazy loader for unit tests. */
  readonly loadBuiltinAi?: () => Promise<typeof import('../builtin-ai/index.ts')>;
}

export function attachJournalAiSummary(opts: JournalAiSummaryOptions): ChromeCapsTriggerHandle {
  const { doc } = opts;
  const g = resolveGlobals(opts.win);
  if (!hasBuiltinSummarizerFeature(g)) {
    return { onOpen() {}, dispose() {} };
  }

  const loadAi = opts.loadBuiltinAi ?? (() => import('../builtin-ai/index.ts'));
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'aw-ej-secondary';
  btn.dataset.action = 'summarize-trip';
  btn.dataset.chromeCap = 'builtin-ai-summarizer';
  btn.textContent = 'Summarize Trip';

  const card = doc.createElement('section');
  card.className = 'aw-ej-ai-summary';
  card.dataset.chromeCap = 'ai-summary-card';
  card.setAttribute('aria-label', 'On-device trip summary');
  card.hidden = true;

  const cardHead = doc.createElement('div');
  cardHead.className = 'aw-ej-ai-head';
  const cardTitle = doc.createElement('strong');
  cardTitle.textContent = 'On-Device Trip Summary';
  const dismissBtn = doc.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'aw-ej-secondary';
  dismissBtn.dataset.action = 'dismiss-ai-summary';
  dismissBtn.textContent = 'Dismiss';
  cardHead.appendChild(cardTitle);
  cardHead.appendChild(dismissBtn);

  const cardBody = doc.createElement('p');
  cardBody.className = 'aw-ej-ai-body';
  card.appendChild(cardHead);
  card.appendChild(cardBody);

  let disposed = false;
  let activeAbort: AbortController | null = null;

  const onDismiss = (): void => {
    card.hidden = true;
    cardBody.textContent = '';
  };

  const onSummarizeClick = (): void => {
    if (disposed) return;
    activeAbort?.abort();
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    activeAbort = ac;
    btn.disabled = true;
    opts.onStatus('Summarizing trip on device…');

    void loadAi()
      .then((mod) =>
        mod.summarizeExpedition(opts.getDigestInput(), {
          env: g as unknown as BuiltinAiEnvironment,
          type: 'key-points',
          format: 'plain-text',
          length: 'short',
          ...(ac ? { signal: ac.signal } : {}),
          onDownloadProgress(p) {
            if (!disposed) {
              const pct = Math.min(
                100,
                Math.max(0, Math.round((p.total > 0 ? p.loaded / p.total : p.loaded) * 100)),
              );
              opts.onStatus(`Downloading on-device summary model (${pct}%)…`);
            }
          },
        }),
      )
      .then((result) => {
        if (disposed || activeAbort !== ac) return;
        if (result.ok) {
          cardBody.textContent = result.summary;
          card.hidden = false;
          opts.onStatus('On-device trip summary ready.');
        } else if (result.reason === 'empty') {
          opts.onStatus('Log at least one journal entry before summarizing.');
        } else if (result.reason !== 'aborted') {
          opts.onStatus(result.error || 'On-device trip summarizer is currently unavailable.');
        }
      })
      .catch(() => {
        if (!disposed && activeAbort === ac) {
          opts.onStatus('Could not summarize trip on device.');
        }
      })
      .finally(() => {
        if (!disposed && activeAbort === ac) {
          activeAbort = null;
          btn.disabled = false;
        }
      });
  };

  dismissBtn.addEventListener('click', onDismiss);
  btn.addEventListener('click', onSummarizeClick);
  opts.actionsHost.appendChild(btn);
  if (opts.insertBeforeEl && opts.insertBeforeEl.parentNode === opts.summaryParent) {
    opts.summaryParent.insertBefore(card, opts.insertBeforeEl);
  } else {
    opts.summaryParent.appendChild(card);
  }

  return {
    onOpen() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      activeAbort?.abort();
      activeAbort = null;
      dismissBtn.removeEventListener('click', onDismiss);
      btn.removeEventListener('click', onSummarizeClick);
      btn.remove();
      card.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Field Guide: On-Device Built-in AI Translator
// ---------------------------------------------------------------------------

export interface FieldGuideAiTranslateOptions {
  readonly doc: Document;
  readonly win?: unknown;
  /** Header action row inside Field Guide dialog (`.aw-fg-head-actions`). */
  readonly actionsHost: HTMLElement;
  /** Parent container to insert the dismissible translation card into. */
  readonly cardParent: HTMLElement;
  readonly insertBeforeEl?: HTMLElement | null;
  /** Supplies the active Field Guide note text to translate. */
  readonly getNoteText: () => string;
  /** Updates Field Guide's polite status line. */
  readonly onStatus: (text: string) => void;
  /** Optional lazy loader for unit tests. */
  readonly loadBuiltinAi?: () => Promise<typeof import('../builtin-ai/index.ts')>;
}

export function attachFieldGuideAiTranslate(
  opts: FieldGuideAiTranslateOptions,
): ChromeCapsTriggerHandle {
  const { doc } = opts;
  const g = resolveGlobals(opts.win);
  if (!hasBuiltinTranslatorFeature(g)) {
    return { onOpen() {}, dispose() {} };
  }

  const loadAi = opts.loadBuiltinAi ?? (() => import('../builtin-ai/index.ts'));
  const langSelect = doc.createElement('select');
  langSelect.className = 'aw-fg-select';
  langSelect.dataset.chromeCap = 'translate-lang';
  langSelect.setAttribute('aria-label', 'Translate field note language');
  for (const lang of TRANSLATION_TARGET_LANGUAGES) {
    const o = doc.createElement('option');
    o.value = lang.code;
    o.textContent = lang.label;
    langSelect.appendChild(o);
  }

  const translateBtn = doc.createElement('button');
  translateBtn.type = 'button';
  translateBtn.className = 'aw-fg-btn';
  translateBtn.dataset.action = 'translate-field-note';
  translateBtn.dataset.chromeCap = 'builtin-ai-translator';
  translateBtn.textContent = 'Translate';

  const card = doc.createElement('section');
  card.className = 'aw-fg-translation';
  card.dataset.chromeCap = 'ai-translation-card';
  card.setAttribute('aria-label', 'On-device translated field note');
  card.hidden = true;

  const cardHead = doc.createElement('div');
  cardHead.className = 'aw-fg-translation-head';
  const cardTitle = doc.createElement('strong');
  cardTitle.textContent = 'Translated Field Note';
  const dismissBtn = doc.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'aw-fg-btn';
  dismissBtn.dataset.action = 'dismiss-translation';
  dismissBtn.textContent = 'Hide';
  cardHead.appendChild(cardTitle);
  cardHead.appendChild(dismissBtn);

  const cardBody = doc.createElement('p');
  cardBody.className = 'aw-fg-translation-body';
  card.appendChild(cardHead);
  card.appendChild(cardBody);

  let disposed = false;
  let activeAbort: AbortController | null = null;

  const onDismiss = (): void => {
    card.hidden = true;
    cardBody.textContent = '';
  };

  const onTranslateClick = (): void => {
    if (disposed) return;
    const targetLanguage = langSelect.value || 'es';
    const noteText = opts.getNoteText();
    activeAbort?.abort();
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    activeAbort = ac;
    translateBtn.disabled = true;
    opts.onStatus(`Translating field note to ${targetLanguage} on device…`);

    void loadAi()
      .then((mod) =>
        mod.translateFieldText(noteText, {
          sourceLanguage: 'en',
          targetLanguage,
          env: g as unknown as BuiltinAiEnvironment,
          ...(ac ? { signal: ac.signal } : {}),
          onDownloadProgress(p) {
            if (!disposed) {
              const pct = Math.min(
                100,
                Math.max(0, Math.round((p.total > 0 ? p.loaded / p.total : p.loaded) * 100)),
              );
              opts.onStatus(`Downloading translation pack (${pct}%)…`);
            }
          },
        }),
      )
      .then((result) => {
        if (disposed || activeAbort !== ac) return;
        if (result.ok) {
          cardTitle.textContent = `Translated Field Note (${result.targetLanguage.toUpperCase()})`;
          cardBody.textContent = result.translatedText;
          card.hidden = false;
          opts.onStatus(
            `Translated field note to ${result.targetLanguage.toUpperCase()} on device.`,
          );
        } else if (result.reason !== 'aborted') {
          opts.onStatus(result.error || 'On-device translator is currently unavailable.');
        }
      })
      .catch(() => {
        if (!disposed && activeAbort === ac) {
          opts.onStatus('Could not translate field note on device.');
        }
      })
      .finally(() => {
        if (!disposed && activeAbort === ac) {
          activeAbort = null;
          translateBtn.disabled = false;
        }
      });
  };

  dismissBtn.addEventListener('click', onDismiss);
  translateBtn.addEventListener('click', onTranslateClick);
  const firstChild = opts.actionsHost.firstChild ?? null;
  const lastChild = opts.actionsHost.lastChild ?? null;
  const anchor = firstChild && lastChild && firstChild !== lastChild ? lastChild : null;
  if (anchor && typeof opts.actionsHost.insertBefore === 'function') {
    opts.actionsHost.insertBefore(langSelect, anchor);
    opts.actionsHost.insertBefore(translateBtn, anchor);
  } else {
    opts.actionsHost.appendChild(langSelect);
    opts.actionsHost.appendChild(translateBtn);
  }
  if (opts.insertBeforeEl && opts.insertBeforeEl.parentNode === opts.cardParent) {
    opts.cardParent.insertBefore(card, opts.insertBeforeEl);
  } else {
    opts.cardParent.appendChild(card);
  }

  return {
    onOpen() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      activeAbort?.abort();
      activeAbort = null;
      dismissBtn.removeEventListener('click', onDismiss);
      translateBtn.removeEventListener('click', onTranslateClick);
      langSelect.remove();
      translateBtn.remove();
      card.remove();
    },
  };
}
