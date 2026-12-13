// Elementary batch Wasm runners split from `elem.ts` so scalar-only callers (`dexp`, `dlog`)
// avoid pulling batch scratch buffer helpers onto the cold-boot graph.
import { datan2 as tsAtan2 } from '../atan.ts';
import { dexp as tsExp } from '../exp.ts';
import { dlog as tsLog } from '../log.ts';
import {
  type BinaryBatchViews,
  CHUNK,
  PTR_A,
  PTR_B,
  PTR_OUT,
  resolveBinaryOut,
  resolveUnaryOut,
  runBinaryBatch,
  runBinaryTsBatch,
  runUnaryBatch,
  runUnaryTsBatch,
} from './batch-common.ts';
import { type ElemExports, getElem } from './elem.ts';

let elemViews: BinaryBatchViews | null = null;

function getElemViews(exports: ElemExports): BinaryBatchViews {
  const { buffer } = exports.mem;
  if (elemViews === null || elemViews.a.buffer !== buffer) {
    elemViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return elemViews;
}

/** Bulk deterministic exp over a Float64Array inside WebAssembly linear memory. */
export function dexpBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runUnaryTsBatch(xs, dst, tsExp);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsExp);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, elem.dexp_batch, tsExp);
}

/** Bulk deterministic natural log over a Float64Array inside WebAssembly linear memory. */
export function dlogBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runUnaryTsBatch(xs, dst, tsLog);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsLog);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, elem.dlog_batch, tsLog);
}

/** Bulk deterministic atan2(y, x) over Float64Arrays inside WebAssembly linear memory. */
export function datan2Batch(ys: Float64Array, xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveBinaryOut(ys, xs, out);
  if (ys.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runBinaryTsBatch(ys, xs, dst, tsAtan2);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runBinaryTsBatch(ys, xs, dst, tsAtan2);
  }
  return runBinaryBatch(ys, xs, dst, views.a, views.b, views.out, elem.datan2_batch, tsAtan2);
}
