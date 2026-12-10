// Offscreen `captureFrame` + safe Canvas 2D Ring-Address postcard exporter (`0` `innerHTML`, `0` external URLs).
import type { RingPos, RingSpec, WorldAddress } from '@arcward/core';
import {
  composePostcardBlob,
  formatPostcardCaption,
  type PostcardCaption,
  postcardFilename,
} from '../postcard/compose.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { addressFromView } from '../world.ts';
import { wrapDayFraction } from './state.ts';

export interface PhotoPostcardMetaInput {
  readonly spec: RingSpec;
  readonly baseAddress: WorldAddress;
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
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function resolveSafeOrigin(raw: string | undefined): string {
  if (typeof raw !== 'string') return 'https://arcward.app';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || hasControlChars(trimmed)) return 'https://arcward.app';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin === 'null' ? 'https://arcward.app' : parsed.origin;
    }
  } catch {
    // Reject non-URL or malformed origins cleanly.
  }
  return 'https://arcward.app';
}

/** Resolves a canonical Ring-Address caption (with zero external URLs and wrapped solar fraction). */
export function buildPhotoPostcardCaption(input: PhotoPostcardMetaInput): PostcardCaption {
  const safeOrigin = resolveSafeOrigin(input.origin);
  const viewAddr = addressFromView(input.spec, input.baseAddress, {
    pos: input.pos,
    look: [input.look[0], input.look[1]],
    timeS: input.timeS,
  });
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
    const revokeTimer = setTimeout(() => {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    }, 1000);
    (revokeTimer as unknown as { unref?: () => void }).unref?.();
  }
}

/**
 * Captures a clean GPU frame via `captureFrame`, stamps the Ring-Address caption cleanly in 2D
 * `<canvas>` (`ctx.fillText`, zero `innerHTML` / `<foreignObject>`), embeds PNG `tEXt` metadata,
 * downloads the PNG, and copies the canonical link when permitted.
 */
export async function exportPhotoPostcard(
  deps: ExportPhotoPostcardDeps,
): Promise<PhotoPostcardExportResult> {
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
    throw new TypeError('exportPhotoPostcard requires a deps object');
  }
  const scale: 1 | 2 = deps.scale === 2 ? 2 : 1;
  const caption = buildPhotoPostcardCaption(deps.meta);
  const frame = await deps.capture.provider({ scale });
  try {
    const composed = await composePostcardBlob(frame.source, frame.width, frame.height, {
      scale,
      caption,
      embedUrl: caption.fullUrl,
    });
    const filename = postcardFilename(caption.title, caption.clock);
    const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
    if (doc && typeof URL.createObjectURL === 'function') {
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
    frame.release?.();
  }
}
