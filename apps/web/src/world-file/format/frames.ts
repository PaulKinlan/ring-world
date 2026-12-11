// Frames: the pieces inside the compressed part of a world file.
//   frame  = type (u8) | length (u32 LE) | body
//   header, section start, end: body is JSON
//   record: body = meta length (u32 LE) | meta JSON | data bytes
import type { SaveRecord } from '../../save-registry/index.ts';
import { WorldFileError } from './errors.ts';
import {
  FRAME_RECORD,
  MAX_FRAME_BYTES,
  MAX_HEADER_RINGS,
  MAX_HEADER_TEXT_CHARS,
  MAX_META_BYTES,
} from './limits.ts';
import { decodeValue, encodeValue } from './value-codec.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** First frame of a file. */
export interface WorldFileHeader {
  readonly app: 'arcward';
  /** Container version, repeated from the first bytes. */
  readonly format: number;
  /** Game build that wrote the file. */
  readonly build: string;
  /** ISO date the file was written. */
  readonly savedAt: string;
  /** Present when the file holds only these rings. */
  readonly rings?: readonly string[];
  /** Sections that follow, in order. */
  readonly sections: readonly string[];
}

export interface SectionStart {
  readonly name: string;
  readonly version: number;
  readonly records: number;
}

export interface EndFrame {
  readonly sections: number;
  readonly records: number;
}

const damaged = (why: string): never => {
  throw new WorldFileError('damaged', `This world file is damaged (${why}).`);
};

export function frame(type: number, body: Uint8Array): Uint8Array {
  if (body.byteLength > MAX_FRAME_BYTES) {
    throw new WorldFileError('cannot-export', 'One saved record is too large to go in a file.');
  }
  const out = new Uint8Array(5 + body.byteLength);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, body.byteLength, true);
  out.set(body, 5);
  return out;
}

export const jsonFrame = (type: number, value: unknown): Uint8Array =>
  frame(type, encoder.encode(JSON.stringify(value)));

export function parseJsonBody(body: Uint8Array): Record<string, unknown> {
  if (body.byteLength > MAX_META_BYTES) damaged('a heading is too long');
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(body));
  } catch {
    damaged('a heading cannot be read');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    damaged('a heading is not a list of fields');
  return value as Record<string, unknown>;
}

const isText = (v: unknown, max = MAX_HEADER_TEXT_CHARS): v is string =>
  typeof v === 'string' && v.length <= max;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export function parseHeader(body: Uint8Array): WorldFileHeader {
  const h = parseJsonBody(body);
  if (h.app !== 'arcward') damaged('the header names another program');
  if (!isCount(h.format) || !isText(h.build) || !isText(h.savedAt))
    damaged('the header is incomplete');
  if (!Array.isArray(h.sections) || !h.sections.every((s) => isText(s, 64)))
    damaged('the header lists no sections');
  let rings: string[] | undefined;
  if (h.rings !== undefined) {
    if (
      !Array.isArray(h.rings) ||
      h.rings.length > MAX_HEADER_RINGS ||
      !h.rings.every((r) => isText(r))
    ) {
      damaged('the header ring list cannot be read');
    }
    rings = h.rings as string[];
  }
  return {
    app: 'arcward',
    format: h.format as number,
    build: h.build as string,
    savedAt: h.savedAt as string,
    sections: h.sections as string[],
    ...(rings ? { rings } : {}),
  };
}

export function parseSectionStart(body: Uint8Array): SectionStart {
  const s = parseJsonBody(body);
  if (!isText(s.name, 64) || !isCount(s.version) || !isCount(s.records))
    damaged('a section heading is incomplete');
  return { name: s.name as string, version: s.version as number, records: s.records as number };
}

export function parseEnd(body: Uint8Array): EndFrame {
  const e = parseJsonBody(body);
  if (!isCount(e.sections) || !isCount(e.records)) damaged('the ending is incomplete');
  return { sections: e.sections as number, records: e.records as number };
}

/** One record as a frame. */
export function recordFrame(rec: SaveRecord): Uint8Array {
  let meta: Record<string, unknown>;
  let data: Uint8Array;
  if (rec.area === 'local') {
    meta = { a: 'l', k: rec.key };
    data = encoder.encode(rec.value);
  } else if (rec.area === 'opfs') {
    meta = { a: 'o', p: rec.path };
    data = rec.bytes;
  } else {
    meta = { a: 'i', d: rec.db, s: rec.store, k: rec.key };
    data = encoder.encode(JSON.stringify(encodeValue(rec.value)));
  }
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const body = new Uint8Array(4 + metaBytes.byteLength + data.byteLength);
  new DataView(body.buffer).setUint32(0, metaBytes.byteLength, true);
  body.set(metaBytes, 4);
  body.set(data, 4 + metaBytes.byteLength);
  return frame(FRAME_RECORD, body);
}

/** The body of a record frame back to a record. The store's own `validate` runs later. */
export function parseRecord(body: Uint8Array): SaveRecord {
  if (body.byteLength < 4) damaged('a record is cut short');
  const metaLen = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true);
  if (metaLen > MAX_META_BYTES || 4 + metaLen > body.byteLength)
    damaged('a record name is cut short');
  const meta = parseJsonBody(body.subarray(4, 4 + metaLen));
  // Copy: the frame buffer is reused by the reader.
  const data = body.slice(4 + metaLen);
  if (meta.a === 'l') {
    if (typeof meta.k !== 'string') damaged('a record has no key');
    let value = '';
    try {
      value = decoder.decode(data);
    } catch {
      damaged('a record is not text');
    }
    return { area: 'local', key: meta.k as string, value };
  }
  if (meta.a === 'o') {
    if (typeof meta.p !== 'string') damaged('a record has no path');
    return { area: 'opfs', path: meta.p as string, bytes: data };
  }
  if (meta.a === 'i') {
    const keyOk =
      typeof meta.k === 'string' || (typeof meta.k === 'number' && Number.isFinite(meta.k));
    if (typeof meta.d !== 'string' || typeof meta.s !== 'string' || !keyOk)
      damaged('a record has no name');
    let json: unknown;
    try {
      json = JSON.parse(decoder.decode(data));
    } catch {
      damaged('a record cannot be read');
    }
    return {
      area: 'idb',
      db: meta.d as string,
      store: meta.s as string,
      key: meta.k as string | number,
      value: decodeValue(json),
    };
  }
  return damaged('a record is of an unknown kind');
}
