// Pure PNG `tEXt` chunk codec for embedding canonical Arcward world-link metadata (#175).
// Uses Web-standard Uint8Array / DataView + IEEE CRC-32 with zero third-party dependencies.

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const KEY_URL = 'Arcward-URL';
const KEY_SOURCE = 'Source';
const KEY_SOFTWARE = 'Software';
const KEY_TITLE = 'Title';
const KEY_DESCRIPTION = 'Description';

const MANAGED_KEYS = new Set([KEY_URL, KEY_SOURCE, KEY_SOFTWARE, KEY_TITLE, KEY_DESCRIPTION]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export interface PostcardPngMetadata {
  readonly url: string;
  readonly source?: string;
  readonly software?: string;
  readonly title?: string;
  readonly description?: string;
}

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    c = (c >>> 8) ^ (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function readChunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

export const MAX_PNG_TEXT_VALUE_CHARS = 2048;
const MAX_PNG_CHUNKS = 4096;
const MAX_PNG_TEXT_CHUNK_BYTES = 65_536;

/** Sanitizes text into printable ISO-8859-1 bytes accepted by PNG `tEXt` chunks. */
function sanitizeLatin1(raw: string): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < MAX_PNG_TEXT_VALUE_CHARS; i += 1) {
    const ch = raw[i] ?? '';
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0) continue;
    if (ch === '\u2014' || ch === '\u2013') {
      out += '-';
      continue;
    }
    if (ch === '\u2026') {
      out += '...';
      continue;
    }
    // Skip low/high surrogate pairs as a unit so non-BMP emoji become a single fallback or skip.
    if (code >= 0xd800 && code <= 0xdfff) continue;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += ch;
    }
  }
  return out.trim().slice(0, MAX_PNG_TEXT_VALUE_CHARS);
}

function encodeLatin1(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function buildTextChunk(keyword: string, value: string): Uint8Array {
  const keyBytes = encodeLatin1(keyword);
  const valBytes = encodeLatin1(value);
  const dataLen = keyBytes.length + 1 + valBytes.length;
  const chunk = new Uint8Array(12 + dataLen);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, dataLen, false);
  chunk[4] = 0x74; // 't'
  chunk[5] = 0x45; // 'E'
  chunk[6] = 0x58; // 'X'
  chunk[7] = 0x74; // 't'
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0;
  chunk.set(valBytes, 8 + keyBytes.length + 1);
  dv.setUint32(8 + dataLen, crc32(chunk, 4, 8 + dataLen), false);
  return chunk;
}

function parseTextKeyword(data: Uint8Array): { keyword: string; value: string } | null {
  const sep = data.indexOf(0);
  if (sep <= 0) return null;
  return {
    keyword: decodeLatin1(data.subarray(0, sep)),
    value: decodeLatin1(data.subarray(sep + 1)),
  };
}

/**
 * Inserts sanitized Arcward world-link `tEXt` chunks (`Arcward-URL`, `Source`, `Software`, and
 * optional `Title` / `Description`) immediately before the PNG `IEND` chunk, stripping any prior
 * managed keys.
 */
export function embedPostcardPngMetadata(
  pngBytes: Uint8Array,
  meta: PostcardPngMetadata,
): Uint8Array {
  if (!(pngBytes instanceof Uint8Array) || !hasPngSignature(pngBytes)) {
    throw new RangeError('Expected a valid PNG signature before embedding postcard metadata');
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new RangeError('Expected metadata object before embedding postcard metadata');
  }
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const keptParts: Uint8Array[] = [PNG_SIGNATURE];
  let sawIend = false;
  let offset = PNG_SIGNATURE.length;
  let chunks = 0;

  while (offset + 12 <= pngBytes.length) {
    chunks += 1;
    if (chunks > MAX_PNG_CHUNKS) {
      throw new RangeError(
        'Excessive PNG chunk count encountered while embedding postcard metadata',
      );
    }
    const len = view.getUint32(offset, false);
    const total = 12 + len;
    if (len > 0x7fffffff || offset + total > pngBytes.length) {
      throw new RangeError('Truncated PNG chunk encountered while embedding postcard metadata');
    }
    const type = readChunkType(pngBytes, offset + 4);
    if (type === 'IEND') {
      if (len !== 0) {
        throw new RangeError('Invalid non-empty PNG IEND chunk while embedding postcard metadata');
      }
      sawIend = true;
      break;
    }
    if (type === 'tEXt') {
      const parsed = parseTextKeyword(pngBytes.subarray(offset + 8, offset + 8 + len));
      if (parsed && MANAGED_KEYS.has(parsed.keyword)) {
        offset += total;
        continue;
      }
    }
    keptParts.push(pngBytes.subarray(offset, offset + total));
    offset += total;
  }

  if (!sawIend) {
    throw new RangeError('Missing PNG IEND trailer while embedding postcard metadata');
  }

  const rawUrl = Object.hasOwn(meta, 'url') ? meta.url : '';
  const rawSource = Object.hasOwn(meta, 'source') ? meta.source : rawUrl;
  const rawSoftware = Object.hasOwn(meta, 'software') ? meta.software : 'Arcward';
  const rawTitle = Object.hasOwn(meta, 'title') ? meta.title : '';
  const rawDescription = Object.hasOwn(meta, 'description') ? meta.description : '';

  const safeUrl = typeof rawUrl === 'string' ? sanitizeLatin1(rawUrl) : '';
  const safeSource = typeof rawSource === 'string' ? sanitizeLatin1(rawSource) : '';
  const safeSoftware = typeof rawSoftware === 'string' ? sanitizeLatin1(rawSoftware) : '';
  const safeTitle = typeof rawTitle === 'string' ? sanitizeLatin1(rawTitle) : '';
  const safeDescription = typeof rawDescription === 'string' ? sanitizeLatin1(rawDescription) : '';

  const textChunks: Uint8Array[] = [];
  if (safeUrl) textChunks.push(buildTextChunk(KEY_URL, safeUrl));
  if (safeSource) textChunks.push(buildTextChunk(KEY_SOURCE, safeSource));
  if (safeSoftware) textChunks.push(buildTextChunk(KEY_SOFTWARE, safeSoftware));
  if (safeTitle) textChunks.push(buildTextChunk(KEY_TITLE, safeTitle));
  if (safeDescription) textChunks.push(buildTextChunk(KEY_DESCRIPTION, safeDescription));

  const iendChunk = pngBytes.subarray(offset, offset + 12);
  let totalBytes = 0;
  for (const part of keptParts) totalBytes += part.length;
  for (const chunk of textChunks) totalBytes += chunk.length;
  totalBytes += iendChunk.length;

  const out = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const part of keptParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const chunk of textChunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  out.set(iendChunk, cursor);
  return out;
}

/**
 * Decodes embedded Arcward `tEXt` metadata from a PNG byte buffer, returning `null` safely on
 * non-PNG, truncated, CRC-corrupted, or metadata-free inputs.
 */
export function readPostcardPngMetadata(pngBytes: Uint8Array): PostcardPngMetadata | null {
  if (!(pngBytes instanceof Uint8Array) || !hasPngSignature(pngBytes)) return null;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let sawIend = false;
  let url = '';
  let source: string | undefined;
  let software: string | undefined;
  let title: string | undefined;
  let description: string | undefined;

  let chunks = 0;
  while (offset + 12 <= pngBytes.length) {
    chunks += 1;
    if (chunks > MAX_PNG_CHUNKS) return null;
    const len = view.getUint32(offset, false);
    const total = 12 + len;
    if (len > 0x7fffffff || offset + total > pngBytes.length) return null;
    const actualCrc = view.getUint32(offset + 8 + len, false);
    if (actualCrc !== crc32(pngBytes, offset + 4, offset + 8 + len)) return null;

    const type = readChunkType(pngBytes, offset + 4);
    if (type === 'tEXt' && len <= MAX_PNG_TEXT_CHUNK_BYTES) {
      const parsed = parseTextKeyword(pngBytes.subarray(offset + 8, offset + 8 + len));
      if (parsed) {
        if (parsed.keyword === KEY_URL) url = parsed.value;
        else if (parsed.keyword === KEY_SOURCE) source = parsed.value;
        else if (parsed.keyword === KEY_SOFTWARE) software = parsed.value;
        else if (parsed.keyword === KEY_TITLE) title = parsed.value;
        else if (parsed.keyword === KEY_DESCRIPTION) description = parsed.value;
      }
    } else if (type === 'IEND') {
      if (len !== 0) return null;
      sawIend = true;
      break;
    }
    offset += total;
  }

  if (!sawIend) return null;
  const resolvedUrl = url || source || '';
  if (!resolvedUrl) return null;
  return {
    url: resolvedUrl,
    ...(source ? { source } : {}),
    ...(software ? { software } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  };
}
