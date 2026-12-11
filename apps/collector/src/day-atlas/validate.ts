// Strict zero-free-text input validation for Ring of the Day survey submissions and offered
// postcard image uploads (`apps/collector/src/day-atlas/validate.ts`, #4922).

/** Maximum JSON body size for `POST /day/:date/survey` (4 KiB). */
export const DAY_SURVEY_MAX_BODY_BYTES = 4_096;

/** Maximum image size for `POST /day/:date/postcard` (256 KiB). */
export const DAY_POSTCARD_MAX_BYTES = 262_144;

/** Minimum byte length for a structurally valid PNG/JPEG/WebP header. */
export const DAY_POSTCARD_MIN_BYTES = 16;

/** Maximum image width/height in pixels for an offered postcard. */
export const DAY_POSTCARD_MAX_DIM = 2_048;

/** Maximum unique postcards one server-issued identity may offer on a single day. */
export const DAY_POSTCARD_MAX_PER_IDENTITY = 4;

/** Maximum offered postcards retained for a single day's gallery. */
export const DAY_POSTCARD_MAX_PER_DAY = 64;

export const DAY_POSTCARD_CONTENT_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export type DayPostcardContentType = (typeof DAY_POSTCARD_CONTENT_TYPES)[number];

const ALLOWED_SURVEY_KEYS = new Set<string>(['sectorId', 'featureId']);
const POSTCARD_ID_RE = /^[0-9a-f]{64}$/;

export interface ParsedSurveyEnvelope {
  readonly sectorId: unknown;
  readonly featureId: unknown;
}

export type SurveyEnvelopeResult =
  | { readonly ok: true; readonly value: ParsedSurveyEnvelope }
  | {
      readonly ok: false;
      readonly code: 'invalid_input' | 'unexpected_field';
      readonly error: string;
    };

export type PostcardImageValidationResult =
  | {
      readonly ok: true;
      readonly contentType: DayPostcardContentType;
      readonly byteLength: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413 | 415;
      readonly code: 'invalid_input' | 'payload_too_large' | 'unsupported_media_type';
      readonly error: string;
    };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Validates the envelope shape of `POST /day/:date/survey`.
 * Enforces strictly closed keys (`sectorId` required, `featureId` optional/nullable) so no
 * free-text notes, player names, or client-supplied identities are ever accepted.
 */
export function parseSurveyEnvelope(raw: unknown): SurveyEnvelopeResult {
  if (!isPlainObject(raw)) {
    return { ok: false, code: 'invalid_input', error: 'body must be a JSON object' };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SURVEY_KEYS.has(key)) {
      return {
        ok: false,
        code: 'unexpected_field',
        error: 'survey accepts only sectorId and featureId',
      };
    }
  }
  if (!Object.hasOwn(raw, 'sectorId')) {
    return { ok: false, code: 'invalid_input', error: 'sectorId is required' };
  }
  return {
    ok: true,
    value: {
      sectorId: raw.sectorId,
      featureId: Object.hasOwn(raw, 'featureId') ? raw.featureId : undefined,
    },
  };
}

/** Validates a 64-character lowercase hex SHA-256 `postcardId`. */
export function parsePostcardId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return POSTCARD_ID_RE.test(trimmed) ? trimmed : null;
}

/** Normalizes a Content-Type header to an allowed raster image MIME type, or `null`. */
export function parsePostcardContentType(
  raw: string | null | undefined,
): DayPostcardContentType | null {
  const base = (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/webp' || base === 'image/jpeg' || base === 'image/png') return base;
  return null;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  const ihdrLen = readUint32BE(bytes, 8);
  // "IHDR" (49 48 44 52)
  if (
    ihdrLen !== 13 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  return {
    width: readUint32BE(bytes, 16),
    height: readUint32BE(bytes, 20),
  };
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 11) return null;
  // JPEG SOI marker: FF D8 FF
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;

  let pos = 2;
  let markersSeen = 0;
  while (pos + 1 < bytes.byteLength && markersSeen < 128) {
    markersSeen += 1;
    if (bytes[pos] !== 0xff) return null;
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.byteLength) return null;
    const marker = bytes[pos] as number;
    pos += 1;
    // EOI or Start of Scan without encountering SOF
    if (marker === 0xd9 || marker === 0xda) return null;
    // Standalone markers without length field (RST0-RST7, SOI, TEM)
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (pos + 2 > bytes.byteLength) return null;
    const segLen = readUint16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.byteLength) return null;
    if (isJpegSofMarker(marker)) {
      if (segLen < 7) return null;
      const height = readUint16BE(bytes, pos + 3);
      const width = readUint16BE(bytes, pos + 5);
      return { width, height };
    }
    pos += segLen;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 25) return null;
  // "RIFF" .... "WEBP"
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const c0 = bytes[12];
  const c1 = bytes[13];
  const c2 = bytes[14];
  const c3 = bytes[15];
  // VP8X extended header
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    if (bytes.byteLength < 30) return null;
    const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
    const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
    return { width, height };
  }
  // VP8  lossy bitstream
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes.byteLength < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return { width, height };
  }
  // VP8L lossless bitstream
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes.byteLength < 25 || bytes[20] !== 0x2f) return null;
    const bits =
      ((bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24)) >>>
      0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }
  return null;
}

/**
 * Validates an offered postcard image: strict MIME allowlist (`image/webp`, `image/jpeg`,
 * `image/png`), bounded byte length (`<= 256 KiB`), container magic bytes, and bounded raster
 * dimensions (`1..2048 px`).
 */
export function validatePostcardImage(
  contentTypeHeader: string | null | undefined,
  bytes: Uint8Array,
): PostcardImageValidationResult {
  const contentType = parsePostcardContentType(contentTypeHeader);
  if (!contentType) {
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      error: 'Content-Type must be image/webp, image/jpeg, or image/png',
    };
  }
  if (bytes.byteLength > DAY_POSTCARD_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'payload_too_large',
      error: `postcard image exceeds ${DAY_POSTCARD_MAX_BYTES} bytes (256 KiB)`,
    };
  }
  if (bytes.byteLength < DAY_POSTCARD_MIN_BYTES) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: 'postcard image is empty or truncated',
    };
  }

  let dims: { width: number; height: number } | null;
  if (contentType === 'image/png') {
    dims = parsePngDimensions(bytes);
  } else if (contentType === 'image/jpeg') {
    dims = parseJpegDimensions(bytes);
  } else {
    dims = parseWebpDimensions(bytes);
  }

  if (!dims) {
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      error: `${contentType} payload failed header magic-byte verification`,
    };
  }
  if (
    !Number.isSafeInteger(dims.width) ||
    !Number.isSafeInteger(dims.height) ||
    dims.width < 1 ||
    dims.height < 1 ||
    dims.width > DAY_POSTCARD_MAX_DIM ||
    dims.height > DAY_POSTCARD_MAX_DIM
  ) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: `postcard dimensions must be between 1x1 and ${DAY_POSTCARD_MAX_DIM}x${DAY_POSTCARD_MAX_DIM}`,
    };
  }

  return {
    ok: true,
    contentType,
    byteLength: bytes.byteLength,
    width: dims.width,
    height: dims.height,
  };
}
