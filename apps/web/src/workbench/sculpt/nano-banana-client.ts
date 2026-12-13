// Client for Wave 43-D dev-only Nano Banana 3 bridge (`/_/sculpt/nano-banana/*`) + 100% offline
// local PNG/JPG image fallback and Sobel height-to-tangent-normal PBR relief converter (#5860).
export type NanoBananaMode = 'blueprint' | 'pbr-relief' | 'relief-stamp';

export interface NanoBananaStatus {
  readonly available: boolean;
  readonly configured: boolean;
  readonly offlineFallback: boolean;
  readonly model?: string;
}

interface NanoBananaGenerateResult {
  readonly ok: boolean;
  readonly mode: NanoBananaMode;
  readonly imageDataUrl?: string;
  readonly alreadyTangentNormal?: boolean;
  readonly mrDataUrl?: string;
  readonly seamlessSummary?: string;
  readonly offline?: boolean;
  readonly error?: string;
}

export interface NanoBananaGenerateOptions {
  readonly prompt?: string;
  readonly subject?: string;
  readonly mode: NanoBananaMode;
  readonly offlinePlateBase64?: string;
  readonly offlinePlateMimeType?: string;
  readonly repairSeam?: boolean;
  readonly size?: number;
}

const NANO_BANANA_STATUS_URL = '/_/sculpt/nano-banana/status';
const NANO_BANANA_GENERATE_URL = '/_/sculpt/nano-banana';

/** Probes `/_/sculpt/nano-banana/status`; degrades cleanly to offline-only fallback if unmounted. */
export async function fetchNanoBananaStatus(
  fetchImpl: typeof fetch = fetch,
): Promise<NanoBananaStatus> {
  try {
    const res = await fetchImpl(NANO_BANANA_STATUS_URL, { method: 'GET' });
    if (!res.ok) {
      return { available: false, configured: false, offlineFallback: true };
    }
    const data = (await res.json()) as Partial<NanoBananaStatus>;
    return {
      available: true,
      configured: Boolean(data.configured),
      offlineFallback: data.offlineFallback ?? !data.configured,
      ...(typeof data.model === 'string' ? { model: data.model } : {}),
    };
  } catch {
    return { available: false, configured: false, offlineFallback: true };
  }
}

function toPngDataUrl(b64: string | undefined, mime = 'image/png'): string | undefined {
  if (!b64) return undefined;
  return b64.startsWith('data:') ? b64 : `data:${mime};base64,${b64}`;
}

/** Calls `POST /_/sculpt/nano-banana` supporting full `#5859` blueprint, PBR-relief & stamp payloads. */
export async function requestNanoBananaImage(
  promptOrOptions: string | NanoBananaGenerateOptions,
  modeArg?: NanoBananaMode,
  fetchImpl: typeof fetch = fetch,
): Promise<NanoBananaGenerateResult> {
  const reqObj: NanoBananaGenerateOptions =
    typeof promptOrOptions === 'string'
      ? { prompt: promptOrOptions, mode: modeArg ?? 'blueprint' }
      : promptOrOptions;
  const mode = reqObj.mode;
  const cleanPrompt = reqObj.prompt?.trim() ?? '';
  const hasOfflinePlate = Boolean(reqObj.offlinePlateBase64?.trim());
  if (!cleanPrompt && !reqObj.subject?.trim() && !hasOfflinePlate) {
    return { ok: false, mode, error: 'Prompt or offline image plate required.' };
  }
  try {
    const res = await fetchImpl(NANO_BANANA_GENERATE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        ...(cleanPrompt ? { prompt: cleanPrompt } : {}),
        ...(reqObj.subject?.trim() ? { subject: reqObj.subject.trim() } : {}),
        ...(hasOfflinePlate ? { offlinePlateBase64: reqObj.offlinePlateBase64 } : {}),
        ...(reqObj.offlinePlateMimeType
          ? { offlinePlateMimeType: reqObj.offlinePlateMimeType }
          : {}),
        ...(reqObj.repairSeam !== undefined
          ? { repairSeam: reqObj.repairSeam }
          : mode === 'pbr-relief'
            ? { repairSeam: true }
            : {}),
        ...(typeof reqObj.size === 'number' ? { size: reqObj.size } : {}),
      }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      offline?: boolean;
      imageDataUrl?: string;
      imageBase64?: string;
      rawImageBase64?: string;
      mimeType?: string;
      pbrRelief?: {
        normalPngBase64?: string;
        mrPngBase64?: string;
        seamless?: { seamRatioH?: number; seamRatioV?: number };
      };
      reliefStamp?: {
        stampPngBase64?: string;
      };
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        mode,
        error: json.error ?? `HTTP ${res.status}`,
      };
    }

    const mime = json.mimeType ?? 'image/png';
    if (mode === 'pbr-relief' && json.pbrRelief?.normalPngBase64) {
      const s = json.pbrRelief.seamless;
      const seamlessSummary =
        s && typeof s.seamRatioH === 'number' && typeof s.seamRatioV === 'number'
          ? `seam ${s.seamRatioH.toFixed(2)}/${s.seamRatioV.toFixed(2)}`
          : undefined;
      return {
        ok: true,
        mode,
        imageDataUrl: toPngDataUrl(json.pbrRelief.normalPngBase64, 'image/png'),
        alreadyTangentNormal: true,
        mrDataUrl: toPngDataUrl(json.pbrRelief.mrPngBase64, 'image/png'),
        seamlessSummary,
        offline: json.offline,
      };
    }

    if (mode === 'relief-stamp' && json.reliefStamp?.stampPngBase64) {
      return {
        ok: true,
        mode,
        imageDataUrl: toPngDataUrl(json.reliefStamp.stampPngBase64, 'image/png'),
        alreadyTangentNormal: false,
        offline: json.offline,
      };
    }

    const dataUrl =
      json.imageDataUrl ??
      toPngDataUrl(json.imageBase64, mime) ??
      toPngDataUrl(json.rawImageBase64, mime);
    if (!dataUrl) {
      return { ok: false, mode, error: json.error ?? 'Bridge returned no image payload' };
    }
    return {
      ok: true,
      mode,
      imageDataUrl: dataUrl,
      alreadyTangentNormal: false,
      offline: json.offline,
    };
  } catch (err) {
    return { ok: false, mode, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Converts RGBA grayscale heightfield image pixels into a tangent-space PBR relief RGBA texture
 * (`R,G`: encoded tangent normal `X,Y`; `B`: normal `Z`; `A`: cavity/AO modulation `[0..255]`)
 * for instant WebGPU previewing on 3D meshes (`#5860`).
 */
export function buildReliefNormalRgbaFromHeights(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  strength = 2.4,
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const luma = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width;
    const wy = ((y % height) + height) % height;
    const o = (wy * width + wx) * 4;
    const r = rgba[o] ?? 128;
    const g = rgba[o + 1] ?? 128;
    const b = rgba[o + 2] ?? 128;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tl = luma(x - 1, y - 1);
      const t = luma(x, y - 1);
      const tr = luma(x + 1, y - 1);
      const l = luma(x - 1, y);
      const c = luma(x, y);
      const r = luma(x + 1, y);
      const bl = luma(x - 1, y + 1);
      const b = luma(x, y + 1);
      const br = luma(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);

      const o = (y * width + x) * 4;
      out[o] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      // Local cavity/AO factor boosted gently by height & neighbor occlusion.
      const avg = (tl + t + tr + l + r + bl + b + br) * 0.125;
      const cavity = Math.max(0.25, Math.min(1.0, 0.85 + (c - avg) * 1.4));
      out[o + 3] = Math.round(cavity * 255);
    }
  }
  return out;
}

/** Creates a deterministic neutral tangent-space flat normal RGBA (`128, 128, 255, 255`) 1x1 fallback. */
export function createNeutralReliefRgba(): Uint8Array {
  return new Uint8Array([128, 128, 255, 255]);
}

/** Decodes an HTML File/Blob or data URL into an `HTMLImageElement` + sampled pixel buffer. */
export async function loadImageRgbaPixels(
  src: string,
  maxDim = 512,
): Promise<{
  readonly image: HTMLImageElement;
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}> {
  const image = await new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
    const img = new Image();
    img.onload = () => resolveImg(img);
    img.onerror = () => rejectImg(new Error('Failed to decode reference/relief image'));
    img.src = src;
  });
  const scale = Math.min(1, maxDim / Math.max(1, image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable for image decode');
  ctx.drawImage(image, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  return { image, rgba: data, width, height };
}
