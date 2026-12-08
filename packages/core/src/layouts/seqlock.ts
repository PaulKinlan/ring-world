// One writer, many readers, no blocking (plan section 6). Works on a SharedArrayBuffer,
// and on a plain ArrayBuffer for the copy fallback (where there is never a race).

/** Typed views over one snapshot buffer. Create once; reading and writing allocate nothing. */
export interface SnapshotViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

export function snapshotViews(buffer: ArrayBufferLike): SnapshotViews {
  return {
    buffer,
    i32: new Int32Array(buffer),
    u32: new Uint32Array(buffer),
    f32: new Float32Array(buffer),
    f64: new Float64Array(buffer),
  };
}

/** Byte 0 of every snapshot is the sequence counter: odd while a write is in progress. */
export const SEQ_INDEX = 0;

export function beginWrite(v: SnapshotViews): void {
  Atomics.add(v.i32, SEQ_INDEX, 1); // now odd
}

export function endWrite(v: SnapshotViews): void {
  Atomics.add(v.i32, SEQ_INDEX, 1); // now even
}

/**
 * Runs `read` until it sees a consistent snapshot. Returns false if the writer kept
 * interrupting for `maxTries` attempts (the caller keeps its previous values).
 */
export function readConsistent(v: SnapshotViews, read: () => void, maxTries = 8): boolean {
  for (let i = 0; i < maxTries; i++) {
    const before = Atomics.load(v.i32, SEQ_INDEX);
    if (before & 1) continue;
    read();
    // Use a no-op release-acquire RMW (`Atomics.or(..., 0)`) rather than `Atomics.load`:
    // on ARM64, `Atomics.load` emits `ldar`, which prevents later loads from hoisting
    // before it but allows earlier plain loads in `read()` to sink past it and observe
    // the next write. `Atomics.or(..., 0)` emits a release-acquire RMW (`ldsetal` /
    // `ldaxr`+`stlxr`), ordering all preceding plain loads in `read()` before the
    // sequence re-check without mutating `SEQ_INDEX`.
    if (Atomics.or(v.i32, SEQ_INDEX, 0) === before) return true;
  }
  return false;
}

/** The sequence number, for "has anything changed since I last looked". */
export function sequence(v: SnapshotViews): number {
  return Atomics.load(v.i32, SEQ_INDEX);
}
