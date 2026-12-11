// Writes everything in the save registry to one compressed stream.
import {
  createGameSaveRegistry,
  type SaveDefinition,
  type SaveRecord,
  type SaveRegistry,
} from '../../save-registry/index.ts';
import { WorldFileError } from './errors.ts';
import { jsonFrame, recordFrame, type WorldFileHeader } from './frames.ts';
import {
  FRAME_END,
  FRAME_HEADER,
  FRAME_SECTION,
  MAX_HEADER_RINGS,
  MAX_HEADER_TEXT_CHARS,
  MAX_WORLD_UNPACKED_BYTES,
  WORLD_FILE_COMPRESSION_GZIP,
  WORLD_FILE_FORMAT_VERSION,
  WORLD_FILE_MAGIC,
  WORLD_FILE_PREFIX_BYTES,
} from './limits.ts';

export interface ExportProgress {
  /** Section being written. */
  readonly section: string;
  /** Its place in the list, from 1. */
  readonly index: number;
  readonly total: number;
  /** Bytes written so far, before compression. */
  readonly bytes: number;
}

export interface ExportWorldOptions {
  /** Only these rings: per-ring stores only, and only their records for these rings. */
  readonly rings?: readonly string[];
  /** Game build to write in the header. */
  readonly build?: string;
  /** Clock, for the header date. */
  readonly now?: () => Date;
  readonly onProgress?: (progress: ExportProgress) => void;
  /** The list of stores. Default: the game's. */
  readonly registry?: SaveRegistry;
  /** Leave stores out (for example settings). Default: every exported store. */
  readonly include?: (save: SaveDefinition) => boolean;
}

const textDecoder = new TextDecoder();

/**
 * The ring a record belongs to, or `undefined` when it cannot be told. Per-ring stores
 * keep the ring key inside the record (`ringKey`) or at the end of the storage key.
 */
export function recordRing(save: SaveDefinition, rec: SaveRecord): string | undefined {
  const fromObject = (v: unknown): string | undefined => {
    const ring =
      v !== null && typeof v === 'object' ? (v as { ringKey?: unknown }).ringKey : undefined;
    return typeof ring === 'string' ? ring : undefined;
  };
  const fromJson = (text: string): string | undefined => {
    try {
      return fromObject(JSON.parse(text));
    } catch {
      return undefined;
    }
  };
  if (rec.area === 'idb') {
    return (
      fromObject(rec.value) ?? (typeof rec.value === 'string' ? fromJson(rec.value) : undefined)
    );
  }
  if (rec.area === 'opfs') return fromJson(textDecoder.decode(rec.bytes));
  const inside = fromJson(rec.value);
  if (inside !== undefined) return inside;
  const loc = save.locations.find(
    (l) => l.area === 'local' && l.match === 'prefix' && rec.key.startsWith(l.name),
  );
  return loc ? rec.key.slice(loc.name.length) : undefined;
}

function prefixBytes(): Uint8Array {
  const out = new Uint8Array(WORLD_FILE_PREFIX_BYTES);
  out.set(WORLD_FILE_MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint16(8, WORLD_FILE_FORMAT_VERSION, true);
  view.setUint16(10, WORLD_FILE_COMPRESSION_GZIP, true);
  return out;
}

/**
 * Everything the game has saved, as the bytes of a `.arcward` file. The stream is produced
 * section by section as it is read, so a large save never sits in memory twice.
 */
export function exportWorld(options: ExportWorldOptions = {}): ReadableStream<Uint8Array> {
  const registry = options.registry ?? createGameSaveRegistry();
  const rings = options.rings ? [...new Set(options.rings)] : undefined;
  if (rings && (rings.length === 0 || rings.length > MAX_HEADER_RINGS)) {
    throw new WorldFileError('cannot-export', `Choose between 1 and ${MAX_HEADER_RINGS} rings.`);
  }
  if (
    rings?.some((r) => typeof r !== 'string' || r.length === 0 || r.length > MAX_HEADER_TEXT_CHARS)
  ) {
    throw new WorldFileError('cannot-export', 'A ring name is not usable.');
  }
  const saves = registry
    .listSaves({ exportedOnly: true })
    .filter((s) => (rings ? s.perRing : true))
    .filter((s) => (options.include ? options.include(s) : true));
  const header: WorldFileHeader = {
    app: 'arcward',
    format: WORLD_FILE_FORMAT_VERSION,
    build: (options.build ?? 'unknown').slice(0, MAX_HEADER_TEXT_CHARS),
    savedAt: (options.now?.() ?? new Date()).toISOString(),
    ...(rings ? { rings } : {}),
    sections: saves.map((s) => s.name),
  };

  async function* frames(): AsyncGenerator<Uint8Array> {
    let bytes = 0;
    let records = 0;
    const count = (chunk: Uint8Array): Uint8Array => {
      bytes += chunk.byteLength;
      if (bytes > MAX_WORLD_UNPACKED_BYTES) {
        throw new WorldFileError('too-large', 'This world is too large to save to one file.');
      }
      return chunk;
    };
    yield count(jsonFrame(FRAME_HEADER, header));
    for (const [i, save] of saves.entries()) {
      let recs = await save.dump();
      if (rings) {
        recs = recs.filter((r) => {
          const ring = recordRing(save, r);
          // Some keys carry more after the ring ("<ring>:<class>").
          return ring !== undefined && rings.some((x) => ring === x || ring.startsWith(`${x}:`));
        });
      }
      const check = save.validate(recs);
      if (!check.ok) {
        // Never write a file this same game would refuse to load.
        throw new WorldFileError(
          'cannot-export',
          `The saved "${save.name}" data cannot go in a file: ${check.problems[0]}.`,
        );
      }
      yield count(
        jsonFrame(FRAME_SECTION, { name: save.name, version: save.version, records: recs.length }),
      );
      for (const rec of recs) yield count(recordFrame(rec));
      records += recs.length;
      options.onProgress?.({ section: save.name, index: i + 1, total: saves.length, bytes });
    }
    yield count(jsonFrame(FRAME_END, { sections: saves.length, records }));
  }

  const source = frames();
  const plain = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await source.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await source.return(undefined);
    },
  });
  const packed = plain
    .pipeThrough(
      new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    )
    .getReader();
  let sentPrefix = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentPrefix) {
        sentPrefix = true;
        controller.enqueue(prefixBytes());
        return;
      }
      const next = await packed.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => packed.cancel(reason),
  });
}
