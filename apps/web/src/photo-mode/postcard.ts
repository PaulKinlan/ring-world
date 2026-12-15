// Offscreen `captureFrame` + safe Canvas 2D Ring-Address postcard exporter (`0` `innerHTML`, `0` external URLs).
import type { RingPos, RingSpec, WorldAddress } from '@arcward/core';
import {
  composePostcardBlob,
  computePostcardSize,
  formatPostcardCaption,
  type PostcardCaption,
  postcardFilename,
} from '../postcard/compose.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { addressFromView } from '../world.ts';
import { wrapDayFraction } from './state.ts';

/**
 * Cancellable document event dispatched just before Photo Mode captures and composes a postcard
 * (#5019). Listeners can inspect the camera pose/time, push Canvas 2D decorators into `decorators`
 * (drawn over the frame before the address caption), optionally override `filename`, or call
 * `event.preventDefault()` to cancel the export.
 */
export const PHOTO_BEFORE_COMPOSE_EVENT = 'arcward:photo-before-compose';

/** Document event dispatched after Photo Mode finishes saving a postcard PNG (#5019). */
export const PHOTO_SAVED_EVENT = 'arcward:photo-saved';

/** Canvas 2D callback invoked over the captured frame before the address caption is drawn. */
export type PhotoPostcardDecorator = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) => void;

export interface PhotoBeforeComposeDetail {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly dayFraction?: number;
  /** Mutable list of Canvas 2D decorators drawn in order over the frame before captioning. */
  readonly decorators: PhotoPostcardDecorator[];
  /** Optional download filename override (e.g. a vista hunt's `arcward-vista-...png`). */
  filename?: string;
}

export interface PhotoSavedDetail {
  readonly filename: string;
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly dayFraction?: number;
  readonly caption: PostcardCaption;
  readonly bytes: number;
  readonly copiedUrl: boolean;
}

export interface PhotoPostcardMetaInput {
  readonly spec: RingSpec;
  readonly baseAddress: WorldAddress;
  readonly flags?: readonly string[];
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly dayFractionOverride?: number;
  readonly origin?: string;
}

export interface PhotoPostcardExportResult {
  readonly filename: string;
  readonly caption: PostcardCaption;
  readonly copiedUrl: boolean;
  readonly bytes: number;
}

export interface ExportPhotoPostcardDeps {
  readonly capture: WorkerFrameCaptureHandle;
  readonly meta: PhotoPostcardMetaInput;
  readonly doc?: Pick<Document, 'createElement' | 'body'>;
  readonly copyText?: (text: string) => Promise<void>;
  readonly scale?: 1 | 2;
  /** Optional Canvas 2D decorators drawn over the captured frame before the caption band (#5019). */
  readonly decorators?: readonly PhotoPostcardDecorator[];
  /** Optional download filename override (falls back to `postcardFilename(caption.title, caption.clock)`). */
  readonly filename?: string;
  /** Optional composer override (defaults to `composePostcardBlob`); primarily for Node unit tests. */
  readonly compose?: typeof composePostcardBlob;
}

function resolveSafeOrigin(raw: string | undefined): string {
  if (typeof raw !== 'string') return 'https://arcward.app';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return 'https://arcward.app';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // Reject non-URL or malformed origins cleanly.
  }
  return 'https://arcward.app';
}

/** Resolves a canonical Ring-Address caption (with zero external URLs and wrapped solar fraction). */
export function buildPhotoPostcardCaption(input: PhotoPostcardMetaInput): PostcardCaption {
  const safeOrigin = resolveSafeOrigin(input.origin);
  const viewAddr = addressFromView(
    input.spec,
    input.baseAddress,
    {
      pos: input.pos,
      look: [input.look[0], input.look[1]],
      timeS: input.timeS,
    },
    input.flags,
  );
  const dayFraction =
    input.dayFractionOverride !== undefined
      ? wrapDayFraction(input.dayFractionOverride)
      : viewAddr.t;
  const address: WorldAddress = {
    ...viewAddr,
    ...(dayFraction !== undefined ? { t: dayFraction } : {}),
  };
  return formatPostcardCaption({
    address,
    ringClass: input.spec.ringClass,
    dayFraction,
    origin: safeOrigin,
  });
}

function triggerBlobDownload(
  blob: Blob,
  filename: string,
  doc: Pick<Document, 'createElement' | 'body'>,
): void {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a') as HTMLAnchorElement;
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  try {
    doc.body?.appendChild(link);
    link.click();
  } finally {
    try {
      link.remove();
    } catch {
      // Ignore detached DOM removal issues.
    }
    setTimeout(() => {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    }, 1000);
  }
}

function sanitizePostcardFilename(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    const ch = raw[i] ?? '';
    if (ch === '/' || ch === '\\') continue;
    cleaned += ch;
  }
  const trimmed = cleaned.trim().replace(/^\.+/, '');
  if (!trimmed) return fallback;
  return /\.png$/i.test(trimmed) ? trimmed : `${trimmed}.png`;
}

/**
 * Captures a clean GPU frame via `captureFrame`, runs any optional Canvas 2D decorators over the
 * frame before captioning, stamps the Ring-Address caption cleanly in 2D `<canvas>`
 * (`ctx.fillText`, zero HTML markup / `<foreignObject>`), embeds PNG `tEXt` metadata, downloads
 * the PNG, and copies the canonical link when permitted.
 */
export async function exportPhotoPostcard(
  deps: ExportPhotoPostcardDeps,
): Promise<PhotoPostcardExportResult> {
  const scale: 1 | 2 = deps.scale === 2 ? 2 : 1;
  const caption = buildPhotoPostcardCaption(deps.meta);
  const compose = deps.compose ?? composePostcardBlob;
  const decorators = Array.isArray(deps.decorators)
    ? deps.decorators.filter((fn): fn is PhotoPostcardDecorator => typeof fn === 'function')
    : [];
  const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const frame = await deps.capture.provider({ scale });
  let decorCanvas: HTMLCanvasElement | null = null;
  try {
    let source: CanvasImageSource = frame.source;
    let sourceWidth = frame.width;
    let sourceHeight = frame.height;
    let composeScale: 1 | 2 = scale;

    if (decorators.length > 0 && doc && typeof doc.createElement === 'function') {
      const target = computePostcardSize(frame.width, frame.height, scale);
      decorCanvas = doc.createElement('canvas') as HTMLCanvasElement;
      decorCanvas.width = target.width;
      decorCanvas.height = target.height;
      const ctx2d = decorCanvas.getContext?.('2d');
      if (ctx2d) {
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.drawImage(frame.source, 0, 0, target.width, target.height);
        for (const decorate of decorators) {
          ctx2d.save();
          try {
            decorate(ctx2d, target.width, target.height);
          } catch {
            // Isolate listener decorator errors so the postcard still saves cleanly.
          } finally {
            ctx2d.restore();
          }
        }
        source = decorCanvas;
        sourceWidth = target.width;
        sourceHeight = target.height;
        composeScale = 1;
      }
    }

    const composed = await compose(source, sourceWidth, sourceHeight, {
      scale: composeScale,
      caption,
      embedUrl: caption.fullUrl,
    });
    const filename = sanitizePostcardFilename(
      deps.filename,
      postcardFilename(caption.title, caption.clock),
    );
    if (
      doc &&
      typeof doc.createElement === 'function' &&
      typeof URL.createObjectURL === 'function'
    ) {
      triggerBlobDownload(composed.blob, filename, doc);
    }
    let copiedUrl = false;
    if (typeof deps.copyText === 'function') {
      try {
        await deps.copyText(caption.fullUrl);
        copiedUrl = true;
      } catch {
        // Clipboard permission denied; download still succeeded cleanly.
      }
    }
    return {
      filename,
      caption,
      copiedUrl,
      bytes: composed.blob.size,
    };
  } finally {
    if (decorCanvas) {
      decorCanvas.width = 0;
      decorCanvas.height = 0;
    }
    frame.release?.();
  }
}
