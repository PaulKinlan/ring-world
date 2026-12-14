// Deterministic in-place rank introsort for candidate placement indices (#6076 / life placement).

function isLessRank(
  a: number,
  b: number,
  candRank: Uint32Array,
  candSpecies: Uint16Array,
  candCell: Uint16Array,
): boolean {
  const ra = candRank[a] as number;
  const rb = candRank[b] as number;
  if (ra !== rb) return ra < rb;
  const sa = candSpecies[a] as number;
  const sb = candSpecies[b] as number;
  if (sa !== sb) return sa < sb;
  return (candCell[a] as number) < (candCell[b] as number);
}

function sortRange(
  arr: Int32Array,
  loInit: number,
  hiInit: number,
  candRank: Uint32Array,
  candSpecies: Uint16Array,
  candCell: Uint16Array,
): void {
  let lo = loInit;
  let hi = hiInit;
  while (hi - lo > 16) {
    const mid = (lo + hi) >> 1;
    const a = arr[lo] as number;
    const b = arr[mid] as number;
    const c = arr[hi] as number;
    let pivotIdx = mid;
    if (isLessRank(a, b, candRank, candSpecies, candCell)) {
      if (isLessRank(b, c, candRank, candSpecies, candCell)) pivotIdx = mid;
      else pivotIdx = isLessRank(a, c, candRank, candSpecies, candCell) ? hi : lo;
    } else {
      if (isLessRank(a, c, candRank, candSpecies, candCell)) pivotIdx = lo;
      else pivotIdx = isLessRank(b, c, candRank, candSpecies, candCell) ? hi : mid;
    }
    const pivot = arr[pivotIdx] as number;
    arr[pivotIdx] = arr[hi] as number;
    arr[hi] = pivot;

    let i = lo;
    for (let j = lo; j < hi; j++) {
      const cur = arr[j] as number;
      if (isLessRank(cur, pivot, candRank, candSpecies, candCell)) {
        arr[j] = arr[i] as number;
        arr[i] = cur;
        i++;
      }
    }
    arr[hi] = arr[i] as number;
    arr[i] = pivot;

    if (i - lo < hi - i) {
      sortRange(arr, lo, i - 1, candRank, candSpecies, candCell);
      lo = i + 1;
    } else {
      sortRange(arr, i + 1, hi, candRank, candSpecies, candCell);
      hi = i - 1;
    }
  }
  for (let i = lo + 1; i <= hi; i++) {
    const key = arr[i] as number;
    let j = i - 1;
    while (j >= lo && isLessRank(key, arr[j] as number, candRank, candSpecies, candCell)) {
      arr[j + 1] = arr[j] as number;
      j--;
    }
    arr[j + 1] = key;
  }
}

/** Sorts `arr[0..len)` by ascending `(rank, species, cell)` without allocating closures. */
export function sortPlantRankOrder(
  arr: Int32Array,
  len: number,
  candRank: Uint32Array,
  candSpecies: Uint16Array,
  candCell: Uint16Array,
): void {
  sortRange(arr, 0, len - 1, candRank, candSpecies, candCell);
}
