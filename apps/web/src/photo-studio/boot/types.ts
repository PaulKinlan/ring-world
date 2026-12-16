import type { ChromeCapsTriggerHandle } from '../../chrome-caps/ui-triggers.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import type { CapturedFrame } from '../../postcard/capture.ts';
import type { WorkerFrameCaptureHandle } from '../../postcard/worker-capture.ts';
import type { PhotoStudioContextTag } from '../context-stamps.ts';
import type {
  PhotoStudioAspect,
  PhotoStudioGuide,
  PhotoStudioLightingId,
  PhotoStudioState,
  PostcardStampMeta,
} from '../model.ts';

export const STYLE_ID = 'aw-photo-studio-style';
export const PANEL_ID = 'aw-photo-studio-toolbar';
export const SVG_NS = 'http://www.w3.org/2000/svg';
export const COPY_FEEDBACK_MS = 2600;

export interface PhotoStudioExportResult {
  readonly canvas: HTMLCanvasElement;
  readonly filename: string;
  readonly stamp: PostcardStampMeta;
  readonly width: number;
  readonly height: number;
}

export interface PhotoStudioController {
  readonly state: PhotoStudioState;
  setOpen(open: boolean): void;
  setGuide(guide: PhotoStudioGuide): void;
  setAspect(aspect: PhotoStudioAspect): void;
  setLighting(presetId: PhotoStudioLightingId): boolean;
  setStampEnabled(enabled: boolean): void;
  getContextBadges(): readonly string[];
  getPostcardStamp(): PostcardStampMeta;
  getShotCardText(): string;
  capturePostcard(): Promise<PhotoStudioExportResult | null>;
  copyShotCard(): Promise<string | null>;
  stop(): void;
}

export interface AttachPhotoStudioOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly captureFrame?: () => Promise<CapturedFrame>;
  readonly onExport?: (result: PhotoStudioExportResult) => void;
  readonly copyText?: (text: string) => Promise<void>;
  readonly nowMs?: () => number;
}

export interface StudioDom {
  readonly stage: HTMLElement;
  readonly barTop: HTMLElement;
  readonly barBottom: HTMLElement;
  readonly barLeft: HTMLElement;
  readonly barRight: HTMLElement;
  readonly guideFrame: HTMLElement;
  readonly thirdsSvg: Element;
  readonly spiralSvg: Element;
  readonly crosshairSvg: Element;
  readonly dock: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly panel: HTMLElement;
  readonly stampPreviewEl: HTMLElement;
  readonly contextBarEl: HTMLElement;
  readonly stripBadgeEl: HTMLElement;
  readonly shelterChipEl: HTMLElement;
  readonly faunaChipEl: HTMLElement;
  readonly flightChipEl: HTMLElement;
  readonly copyShotBtn: HTMLButtonElement;
  readonly actionsEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly stampBtn: HTMLButtonElement;
  readonly stampBadge: HTMLElement;
  readonly guideBtns: Map<PhotoStudioGuide, HTMLButtonElement>;
  readonly aspectBtns: Map<PhotoStudioAspect, HTMLButtonElement>;
  readonly lightingBtns: Map<PhotoStudioLightingId, HTMLButtonElement>;
  readonly remove: () => void;
}

export interface StudioMountHandlers {
  readonly onToggleOpen: () => void;
  readonly onClose: () => void;
  readonly onGuide: (g: PhotoStudioGuide) => void;
  readonly onAspect: (a: PhotoStudioAspect) => void;
  readonly onLighting: (l: PhotoStudioLightingId) => void;
  readonly onToggleStamp: () => void;
  readonly onCopyShotCard: () => void;
  readonly onCapture: () => void;
}

export interface PhotoStudioBootState {
  stopped: boolean;
  capturing: boolean;
  copyResetTimer: ReturnType<typeof setTimeout> | null;
  contextTags: PhotoStudioContextTag[];
  readonly seenContextEvents: WeakSet<Event>;
  studioState: PhotoStudioState;
  dom: StudioDom | null;
  workerCapture: WorkerFrameCaptureHandle | null;
  clipCaptureHandle: ChromeCapsTriggerHandle | null;
}

export function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, channel, or download exceptions.
  }
}

function isAriaEditableRole(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as { getAttribute?: (name: string) => string | null };
  if (typeof el.getAttribute !== 'function') return false;
  try {
    const role = el.getAttribute('role');
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

function isPhotoStudioEditableNode(node: unknown): boolean {
  try {
    return isEditableKeyTarget(node as EventTarget | null | undefined) || isAriaEditableRole(node);
  } catch {
    return false;
  }
}

function isPhotoStudioEditableEvent(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (isPhotoStudioEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isPhotoStudioEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore synthetic composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isPhotoStudioEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore inaccessible activeElement in synthetic documents.
    }
  }
  return false;
}

function hasPhotoStudioOpenModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

export function isPhotoStudioCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore body classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on minimal stubs.
    }
  }
  return false;
}

export function shouldHandlePhotoStudioEscape(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!ev || !doc) return false;
  if (ev.code !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isPhotoStudioEditableEvent(ev, doc)) return false;
  if (hasPhotoStudioOpenModal(doc)) return false;
  if (isPhotoStudioCleanViewActive(doc)) return false;
  return true;
}
