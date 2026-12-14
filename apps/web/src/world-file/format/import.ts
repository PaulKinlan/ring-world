// Reads a world file, checks all of it, and only then writes it into the game's stores.
import {
  createGameSaveRegistry,
  type RestoreMode,
  recordId,
  type SaveDefinition,
  type SaveRecord,
  type SaveRegistry,
} from '../../save-registry/index.ts';
import { WorldFileError } from './errors.ts';
import {
  parseEnd,
  parseHeader,
  parseRecord,
  parseSectionStart,
  recordFrame,
  type WorldFileHeader,
} from './frames.ts';
import {
  FRAME_END,
  FRAME_HEADER,
  FRAME_RECORD,
  FRAME_SECTION,
  MAX_FRAME_BYTES,
  MAX_SECTION_BYTES,
  MAX_SECTIONS,
  MAX_WORLD_FILE_BYTES,
  MAX_WORLD_UNPACKED_BYTES,
  WORLD_FILE_COMPRESSION_GZIP,
  WORLD_FILE_FORMAT_VERSION,
  WORLD_FILE_MAGIC,
  WORLD_FILE_PREFIX_BYTES,
} from './limits.ts';

export interface WorldFileSection {
  readonly name: string;
  readonly version: number;
  readonly records: SaveRecord[];
  /** Size of the section once unpacked. */
  readonly bytes: number;
}

/** A world file, read and structurally checked, with nothing written anywhere yet. */
export interface WorldFileContents {
  /** Container version the file was written in (before any upgrade). */
  readonly formatVersion: number;
  readonly header: WorldFileHeader;
  readonly sections: WorldFileSection[];
}

/** Turns the contents of a file of format `n` into format `n + 1`. */
export type WorldFileUpgrader = (contents: WorldFileContents) => WorldFileContents;

/** One entry per format version that came before the current one. None yet. */
export const WORLD_FILE_UPGRADERS: Readonly<Record<number, WorldFileUpgrader>> = {};

export interface ReadWorldFileOptions {
  /** For tests: the version this reader treats as current, and how to reach it. */
  readonly formatVersion?: number;
  readonly upgraders?: Readonly<Record<number, WorldFileUpgrader>>;
}

export interface ImportProgress {
  readonly phase: 'reading' | 'checking' | 'writing';
  /** `writing`: the section being written, its place from 1, and how many there are. */
  readonly section?: string;
  readonly index?: number;
  readonly total?: number;
}

export interface ImportWorldOptions extends ReadWorldFileOptions {
  /** `replace`: stores end up as the file has them. `merge`: add what the player lacks. */
  readonly mode: RestoreMode;
  readonly registry?: SaveRegistry;
  /** Leave sections out (for example settings from someone else's file). Default: all. */
  readonly include?: (save: SaveDefinition) => boolean;
  readonly onProgress?: (progress: ImportProgress) => void;
}

export interface ImportSectionReport {
  readonly name: string;
  /** How this section was applied. A store that cannot merge is replaced even in a merge. */
  readonly mode: RestoreMode;
  readonly written: number;
  readonly kept: number;
  readonly removed: number;
  /** True when the store can hold text a person typed: treat it as someone else's words. */
  readonly holdsText: boolean;
}

export interface ImportReport {
  readonly mode: RestoreMode;
  readonly header: WorldFileHeader;
  readonly sections: ImportSectionReport[];
  /** Sections in the file this game does not know (from a store that no longer exists). */
  readonly skipped: string[];
  /** Sections left out by `include`. */
  readonly excluded: string[];
  readonly records: number;
}

const damaged = (why: string, cause?: unknown): never => {
  throw new WorldFileError('damaged', `This world file is damaged (${why}).`, { cause });
};

/** Collects stream chunks and hands back exact byte counts. */
class ByteQueue {
  private chunks: Uint8Array[] = [];
  private head = 0;
  size = 0;
  push(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
  }
  /** The next `n` bytes, removed from the queue. Call only when `size >= n`. */
  take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let filled = 0;
    while (filled < n) {
      const first = this.chunks[0] as Uint8Array;
      const available = first.byteLength - this.head;
      const want = Math.min(available, n - filled);
      out.set(first.subarray(this.head, this.head + want), filled);
      filled += want;
      this.head += want;
      if (this.head === first.byteLength) {
        this.chunks.shift();
        this.head = 0;
      }
    }
    this.size -= n;
    return out;
  }
  /** Looks at the next `n` bytes without removing them. */
  peek(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let filled = 0;
    let head = this.head;
    for (const chunk of this.chunks) {
      const want = Math.min(chunk.byteLength - head, n - filled);
      out.set(chunk.subarray(head, head + want), filled);
      filled += want;
      head = 0;
      if (filled === n) break;
    }
    return out;
  }
}

function asBytes(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk))
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  throw new WorldFileError('not-a-world-file', 'This is not a world file.');
}

/**
 * Reads and checks the layout of a world file. Writes nothing. Throws `WorldFileError`
 * for anything that is not a complete, well-formed file within the size limits.
 */
export async function readWorldFile(
  stream: ReadableStream<Uint8Array>,
  options: ReadWorldFileOptions = {},
): Promise<WorldFileContents> {
  const current = options.formatVersion ?? WORLD_FILE_FORMAT_VERSION;
  const upgraders = options.upgraders ?? WORLD_FILE_UPGRADERS;
  const fileReader = stream.getReader();
  let fileBytes = 0;
  const readFile = async (): Promise<Uint8Array | null> => {
    const next = await fileReader.read();
    if (next.done) return null;
    const chunk = asBytes(next.value);
    fileBytes += chunk.byteLength;
    if (fileBytes > MAX_WORLD_FILE_BYTES) {
      throw new WorldFileError('too-large', 'This file is too large to be a world file.');
    }
    return chunk;
  };

  try {
    // The first twelve bytes are not compressed: what this is, and which version.
    const start = new ByteQueue();
    while (start.size < WORLD_FILE_PREFIX_BYTES) {
      const chunk = await readFile();
      if (!chunk) break;
      start.push(chunk);
    }
    if (start.size < WORLD_FILE_MAGIC.byteLength) {
      throw new WorldFileError('not-a-world-file', 'This is not a world file.');
    }
    const magic = start.peek(WORLD_FILE_MAGIC.byteLength);
    if (!magic.every((b, i) => b === WORLD_FILE_MAGIC[i])) {
      throw new WorldFileError('not-a-world-file', 'This is not a world file.');
    }
    if (start.size < WORLD_FILE_PREFIX_BYTES) damaged('it is cut short');
    const prefix = new DataView(start.take(WORLD_FILE_PREFIX_BYTES).buffer);
    const formatVersion = prefix.getUint16(8, true);
    if (formatVersion > current) {
      throw new WorldFileError(
        'newer-version',
        'This world file was made by a newer version of the game. Update the game, then load it again.',
      );
    }
    if (formatVersion < 1) damaged('its version is not usable');
    if (prefix.getUint16(10, true) !== WORLD_FILE_COMPRESSION_GZIP)
      damaged('its packing is not known');

    // The rest is one gzip stream of frames.
    const rest = start.size > 0 ? start.take(start.size) : null;
    const packed = new ReadableStream<Uint8Array>({
      start(controller) {
        if (rest) controller.enqueue(rest);
      },
      async pull(controller) {
        const chunk = await readFile();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const plain = packed
      .pipeThrough(
        new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
      )
      .getReader();

    const queue = new ByteQueue();
    let unpacked = 0;
    let ended = false;
    const fill = async (n: number): Promise<boolean> => {
      while (queue.size < n) {
        if (ended) return false;
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await plain.read();
        } catch (e) {
          if (e instanceof WorldFileError) throw e;
          return damaged('it cannot be unpacked', e);
        }
        if (next.done) {
          ended = true;
          continue;
        }
        unpacked += next.value.byteLength;
        if (unpacked > MAX_WORLD_UNPACKED_BYTES) {
          await plain.cancel().catch(() => {});
          throw new WorldFileError(
            'too-large',
            'This world file unpacks to more than the game accepts.',
          );
        }
        queue.push(next.value);
      }
      return true;
    };
    const nextFrame = async (): Promise<{ type: number; body: Uint8Array } | null> => {
      if (!(await fill(1))) return null;
      if (!(await fill(5))) return damaged('it is cut short');
      const head = queue.take(5);
      const length = new DataView(head.buffer).getUint32(1, true);
      if (length > MAX_FRAME_BYTES) {
        throw new WorldFileError(
          'too-large',
          'This world file holds a record larger than the game accepts.',
        );
      }
      if (!(await fill(length))) return damaged('it is cut short');
      return { type: head[0] as number, body: queue.take(length) };
    };

    const first = await nextFrame();
    if (!first || first.type !== FRAME_HEADER) return damaged('it does not start with a header');
    const header = parseHeader(first.body);
    if (header.format !== formatVersion) damaged('its two version numbers disagree');
    if (header.sections.length > MAX_SECTIONS) {
      throw new WorldFileError(
        'too-large',
        'This world file lists more sections than the game accepts.',
      );
    }
    if (new Set(header.sections).size !== header.sections.length)
      damaged('a section is listed twice');

    const sections: WorldFileSection[] = [];
    let open: {
      name: string;
      version: number;
      expect: number;
      records: SaveRecord[];
      bytes: number;
    } | null = null;
    let total = 0;
    const closeSection = (): void => {
      if (!open) return;
      if (open.records.length !== open.expect) damaged('a section is missing records');
      sections.push({
        name: open.name,
        version: open.version,
        records: open.records,
        bytes: open.bytes,
      });
      open = null;
    };
    for (;;) {
      const f = await nextFrame();
      if (!f) return damaged('it has no ending');
      if (f.type === FRAME_SECTION) {
        closeSection();
        const s = parseSectionStart(f.body);
        if (header.sections[sections.length] !== s.name) damaged('its sections are out of order');
        open = { name: s.name, version: s.version, expect: s.records, records: [], bytes: 0 };
      } else if (f.type === FRAME_RECORD) {
        if (!open) return damaged('a record is outside any section');
        if (open.records.length >= open.expect) damaged('a section has extra records');
        open.bytes += f.body.byteLength;
        if (open.bytes > MAX_SECTION_BYTES) {
          throw new WorldFileError(
            'too-large',
            `The "${open.name}" part of this world file is larger than the game accepts.`,
          );
        }
        open.records.push(parseRecord(f.body));
        total += 1;
      } else if (f.type === FRAME_END) {
        closeSection();
        const end = parseEnd(f.body);
        if (end.sections !== sections.length || end.records !== total)
          damaged('its totals do not add up');
        if (sections.length !== header.sections.length) damaged('a section is missing');
        if (await fill(1)) damaged('there is data after the ending');
        break;
      } else {
        return damaged('it holds a part of an unknown kind');
      }
    }

    let contents: WorldFileContents = { formatVersion, header, sections };
    for (let v = formatVersion; v < current; v++) {
      const upgrade = upgraders[v];
      if (!upgrade) {
        throw new WorldFileError(
          'damaged',
          'This world file is from a version of the game that can no longer be read.',
        );
      }
      contents = upgrade(contents);
    }
    return contents;
  } catch (e) {
    await fileReader.cancel().catch(() => {});
    if (e instanceof WorldFileError) throw e;
    return damaged('it cannot be read', e);
  } finally {
    try {
      fileReader.releaseLock();
    } catch {
      // Still locked by a pending read; the stream is finished with either way.
    }
  }
}

interface Backup {
  save: SaveDefinition;
  backup: SaveRecord[];
}

// Storage enumeration order may change when a record is removed and restored.
// Compare the file representation so binary and structured values are checked too.
function matchesBackup(records: SaveRecord[], backup: SaveRecord[]): boolean {
  if (records.length !== backup.length) return false;
  const original = new Map(backup.map((record) => [recordId(record), record]));
  for (const record of records) {
    const id = recordId(record);
    const expected = original.get(id);
    if (!expected) return false;
    original.delete(id);
    const a = recordFrame(expected);
    const b = recordFrame(record);
    if (a.length !== b.length || !a.every((byte, i) => byte === b[i])) return false;
  }
  return original.size === 0;
}

/** Keep only unverified sections in memory for another attempt on this page. */
export class WorldRecoveryError extends WorldFileError {
  private readonly pending: Backup[];

  constructor(pending: Backup[], cause: unknown) {
    super(
      'recovery-failed',
      'Some saves may have changed. Keep this page open, free up storage without clearing site data, then retry recovery. Closing the page loses the backup.',
      { cause },
    );
    this.pending = pending;
  }

  async retry(): Promise<boolean> {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      if (!entry) continue;
      const { save, backup } = entry;
      try {
        if (!matchesBackup(await save.dump(), backup)) {
          await save.restore(backup, 'replace');
          if (!matchesBackup(await save.dump(), backup)) continue;
        }
        this.pending.splice(i, 1);
      } catch {
        // Continue recovering independent stores, retaining this backup for retry.
      }
    }
    return this.pending.length === 0;
  }
}

/**
 * Loads a world file into the game's stores. All of the file is read and every section is
 * checked by its store before anything is written; if storage fails part-way, the stores
 * already written are checked after rollback. A WorldRecoveryError allows retry.
 * Reload after success because stores keep data in memory.
 */
export async function importWorld(
  stream: ReadableStream<Uint8Array>,
  options: ImportWorldOptions,
): Promise<ImportReport> {
  const mode = options?.mode;
  if (mode !== 'replace' && mode !== 'merge')
    throw new TypeError('importWorld: mode must be replace or merge');
  const registry = options.registry ?? createGameSaveRegistry();
  options.onProgress?.({ phase: 'reading' });
  const contents = await readWorldFile(stream, options);
  options.onProgress?.({ phase: 'checking' });

  const plan: { save: SaveDefinition; records: SaveRecord[]; mode: RestoreMode }[] = [];
  const skipped: string[] = [];
  const excluded: string[] = [];
  for (const section of contents.sections) {
    const save = registry.getSave(section.name);
    if (!save || !registry.listSaves({ exportedOnly: true }).includes(save)) {
      skipped.push(section.name);
      continue;
    }
    if (options.include && !options.include(save)) {
      excluded.push(section.name);
      continue;
    }
    if (section.version > save.version) {
      throw new WorldFileError(
        'newer-version',
        `The "${save.name}" part of this world file was made by a newer version of the game.`,
      );
    }
    if (section.version < save.version) {
      throw new WorldFileError(
        'invalid',
        `The "${save.name}" part of this world file is from an older version that can no longer be read.`,
      );
    }
    const check = save.validate(section.records);
    if (!check.ok) {
      throw new WorldFileError(
        'invalid',
        `This world file was not loaded: the "${save.name}" part is not valid (${check.problems[0]}).`,
      );
    }
    plan.push({
      save,
      records: section.records,
      mode: mode === 'merge' && save.canMerge ? 'merge' : 'replace',
    });
  }
  // A file limited to some rings must not wipe the player's other rings.
  if (contents.header.rings && mode === 'replace') {
    for (const step of plan) step.mode = step.save.canMerge ? 'merge' : step.mode;
  }

  const done: Backup[] = [];
  const reports: ImportSectionReport[] = [];
  try {
    for (const [i, step] of plan.entries()) {
      options.onProgress?.({
        phase: 'writing',
        section: step.save.name,
        index: i + 1,
        total: plan.length,
      });
      const backup = await step.save.dump();
      done.push({ save: step.save, backup });
      const r = await step.save.restore(step.records, step.mode);
      reports.push({ name: step.save.name, mode: step.mode, holdsText: step.save.holdsText, ...r });
    }
  } catch (e) {
    const recovery = new WorldRecoveryError(done, e);
    if (!(await recovery.retry())) throw recovery;
    throw new WorldFileError(
      'write-failed',
      'The world file could not be written to this browser. Your saves were put back as they were.',
      { cause: e },
    );
  }
  return {
    mode,
    header: contents.header,
    sections: reports,
    skipped,
    excluded,
    records: reports.reduce((n, r) => n + r.written, 0),
  };
}
