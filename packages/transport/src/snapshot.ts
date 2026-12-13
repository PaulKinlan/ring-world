// Snapshots: state one thread writes and others read every frame (docs/design/14).
//
// When the page is cross-origin isolated the buffer is a SharedArrayBuffer and readers see
// writes directly, guarded by the seqlock in core's layouts. Otherwise the writer posts a
// copy over a port after each write and the reader keeps the latest copy. Game code uses
// the same calls either way:
//
//   const { buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
//   const w = new SnapshotWriter(buffer, { name: 'view', ports: [toRender] });
//   w.write(writeView, state);
//
//   const r = new SnapshotReader(sharedOrNull, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });
//   r.listen(snapshotPort);               // only does anything in copy mode
//   r.read(readView, out);
//
// ONE WRITER: every snapshot buffer has exactly one writer thread. Two writers would break
// the seqlock and readers would see torn values.
import {
  PROTOCOL_VERSION,
  type SnapshotCopy,
  type SnapshotViews,
  sequence,
  snapshotViews,
} from '@arcward/core';
import { listen, type PortLike } from './port.ts';

export type SnapshotName = SnapshotCopy['name'];

function sharedMemoryAvailable(): boolean {
  return globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
}

export function isShared(buffer: ArrayBufferLike): buffer is SharedArrayBuffer {
  return typeof SharedArrayBuffer === 'function' && buffer instanceof SharedArrayBuffer;
}

function assertSnapshotBytes(fn: string, bytes: number): number {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new RangeError(`${fn}: expected non-negative safe integer byte length, got ${bytes}`);
  }
  return bytes;
}

/** A SharedArrayBuffer when this context is cross-origin isolated, otherwise a plain ArrayBuffer. */
export function createSnapshotBuffer(bytes: number): {
  shared: boolean;
  buffer: SharedArrayBuffer | ArrayBuffer;
} {
  const safeBytes = assertSnapshotBytes('createSnapshotBuffer', bytes);
  return sharedMemoryAvailable()
    ? { shared: true, buffer: new SharedArrayBuffer(safeBytes) }
    : { shared: false, buffer: new ArrayBuffer(safeBytes) };
}

export interface SnapshotWriterOptions {
  name: SnapshotName;
  /** Where copies go when the buffer is not shared. Ignored for shared buffers. */
  ports?: PortLike[];
}

export class SnapshotWriter {
  readonly views: SnapshotViews;
  readonly shared: boolean;
  readonly #name: SnapshotName;
  readonly #ports: readonly PortLike[];
  readonly #buffer: SharedArrayBuffer | ArrayBuffer;

  constructor(buffer: SharedArrayBuffer | ArrayBuffer, opts: SnapshotWriterOptions) {
    if (!(buffer instanceof ArrayBuffer) && !isShared(buffer)) {
      throw new RangeError('SnapshotWriter: expected ArrayBuffer or SharedArrayBuffer');
    }
    if (
      !opts ||
      typeof opts !== 'object' ||
      typeof opts.name !== 'string' ||
      opts.name.length === 0
    ) {
      throw new RangeError('SnapshotWriter: expected options with non-empty name');
    }
    this.#buffer = buffer;
    this.views = snapshotViews(buffer);
    this.shared = isShared(buffer);
    this.#name = opts.name;
    this.#ports = Array.isArray(opts.ports)
      ? opts.ports.filter((p): p is PortLike => p != null && typeof p.postMessage === 'function')
      : [];
  }

  /**
   * Runs a layout's write function (for example core's `writeView`, which takes the
   * seqlock itself), then publishes. No closure is needed, so nothing is allocated in
   * shared mode.
   */
  write<S>(fn: (v: SnapshotViews, s: S) => void, state: S): void {
    if (typeof fn !== 'function') {
      throw new RangeError('SnapshotWriter.write: expected writer function');
    }
    fn(this.views, state);
    if (!this.shared) this.publish();
  }

  /** Copy mode: posts the current bytes to every port. Shared mode: does nothing. */
  publish(): void {
    if (this.shared) return;
    let firstError: unknown;
    let hasError = false;
    for (let i = 0; i < this.#ports.length; i++) {
      const copy = (this.#buffer as ArrayBuffer).slice(0);
      const msg: SnapshotCopy = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        name: this.#name,
        buffer: copy,
      };
      try {
        (this.#ports[i] as PortLike).postMessage(msg, [copy]);
      } catch (err) {
        if (!hasError) {
          firstError = err;
          hasError = true;
        }
      }
    }
    if (hasError) throw firstError;
  }
}

export interface SnapshotReaderOptions {
  name: SnapshotName;
  bytes: number;
  /** Called for malformed or mismatched snapshot copy frames (development). Default silent no-op. */
  onError?(error: Error, detail?: unknown): void;
}

export class SnapshotReader {
  readonly views: SnapshotViews;
  readonly shared: boolean;
  readonly #name: SnapshotName;
  readonly #bytes: Uint8Array;
  readonly #onError: (error: Error, detail?: unknown) => void;
  #received = 0;

  /** Pass the shared buffer (or an in-process ArrayBuffer), or null to read copies that arrive by `receive` or `listen`. */
  constructor(source: SharedArrayBuffer | ArrayBuffer | null, opts: SnapshotReaderOptions) {
    if (source !== null && !(source instanceof ArrayBuffer) && !isShared(source)) {
      throw new RangeError(
        'SnapshotReader: source must be a SharedArrayBuffer, ArrayBuffer, or null',
      );
    }
    if (
      !opts ||
      typeof opts !== 'object' ||
      typeof opts.name !== 'string' ||
      opts.name.length === 0
    ) {
      throw new RangeError('SnapshotReader: expected options with non-empty name');
    }
    this.#name = opts.name;
    this.#onError = opts.onError ?? (() => {});
    this.shared = source !== null && isShared(source);
    const safeBytes = assertSnapshotBytes('SnapshotReader', opts.bytes);
    if (source !== null && source.byteLength !== safeBytes) {
      throw new RangeError(
        `SnapshotReader: buffer length (${source.byteLength}) does not match expected bytes (${safeBytes})`,
      );
    }
    const buffer = source ?? new ArrayBuffer(safeBytes);
    this.#bytes = new Uint8Array(buffer);
    this.views = snapshotViews(buffer);
  }

  /** Runs a layout's read function (for example core's `readView`). False if no consistent read. */
  read<S>(fn: (v: SnapshotViews, out: S) => boolean, out: S): boolean {
    if (typeof fn !== 'function') {
      throw new RangeError('SnapshotReader.read: expected reader function');
    }
    return fn(this.views, out);
  }

  /** The seqlock counter: changes on every write. */
  sequence(): number {
    return sequence(this.views);
  }

  /** Copies received so far (copy mode). */
  get received(): number {
    return this.#received;
  }

  #reportError(error: Error, detail?: unknown): void {
    try {
      this.#onError(error, detail);
    } catch {
      // Error callback failures must never propagate out of snapshot receive.
    }
  }

  /** Takes a copy message meant for this snapshot. Returns false if it was for another one. */
  receive(msg: SnapshotCopy): boolean {
    if (typeof msg !== 'object' || msg === null || msg.name !== this.#name) return false;
    if (msg.v !== PROTOCOL_VERSION) {
      if (import.meta.env.DEV) {
        this.#reportError(new Error(`snapshot copy without v: ${PROTOCOL_VERSION}`), msg);
      }
      return false;
    }
    // Shared mode: the owner writes the buffer directly; a copy here would make this
    // reader a second writer (see the one-writer rule).
    if (this.shared) return true;
    // A copy of another size is not this layout; taking part of it would mix two snapshots.
    if (!(msg.buffer instanceof ArrayBuffer) || msg.buffer.byteLength !== this.#bytes.byteLength) {
      if (import.meta.env.DEV) {
        this.#reportError(new Error('snapshot copy of the wrong size'), msg);
      }
      return false;
    }
    this.#bytes.set(new Uint8Array(msg.buffer));
    this.#received++;
    return true;
  }

  /**
   * Listens on a port that carries only snapshot copies (core's `snapshotPort`). On a port
   * that a Channel also uses, call `channel.on('snapshot', (m) => reader.receive(m))` instead.
   */
  listen(port: PortLike): () => void {
    return listen(port, (ev) => {
      const m = ev?.data as SnapshotCopy | null;
      if (m && typeof m === 'object' && m.type === 'snapshot') this.receive(m);
    });
  }
}
