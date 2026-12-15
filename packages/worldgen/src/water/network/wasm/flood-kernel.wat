;; Hand-written zero-import synchronous WebAssembly kernel for
;; `packages/worldgen/src/water/network/tree.ts` (#736, #6131, #6401):
;;   - `solvePriorityFlood`: fused 4-byte tie/sea scan, 4-ary hole-sifting min-heap, bounded basin seed scan
;;   - `accumulateDischarge`: downstream topological accumulation + f64x2 SIMD discharge saturation
;;
;; Memory layout:
;;   [0..16)   i32[4] output summary: [orderLength, lakeCount, basinCount, hasSea]
;;   [16..16)  caller-managed workspace slices
(module
  (memory (export "mem") 2 256)

  (func $lane (param $h i32) (param $v i32) (result i32)
    (local.set $h (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.rotl (local.get $h) (i32.const 17)))
    (i32.mul (local.get $h) (i32.const 0x27d4eb2f))
  )

  ;; Exact xxHash32 two-lane lattice hash matching `@arcward/rng` `hash2` bit-for-bit.
  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Fixed-Width i32x4 SIMD xxHash32 over 4 sequential x lanes (x0 + [0,1,2,3]).
  (func $hash2_x4 (param $seed i32) (param $x0 i32) (param $y i32) (result v128)
    (local $h v128) (local $x v128)
    (local.set $h (i32x4.splat (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8))))
    (local.set $x (i32x4.add (i32x4.splat (local.get $x0)) (v128.const i32x4 0 1 2 3)))
    (local.set $h (i32x4.add (local.get $h) (i32x4.mul (local.get $x) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0x27d4eb2f))))
    (local.set $h (i32x4.add (local.get $h) (i32x4.splat (i32.mul (local.get $y) (i32.const 0xc2b2ae3d)))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0x27d4eb2f))))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Cold exact tie-breaker when two heap keys are equal: `(tie[ia] < tie[ib]) || (tie[ia] == tie[ib] && ia < ib)`.
  (func $tieLess (param $tiePtr i32) (param $ia i32) (param $ib i32) (result i32)
    (local $ta i32) (local $tb i32)
    (local.set $ta (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ia) (i32.const 2)))))
    (local.set $tb (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ib) (i32.const 2)))))
    (if (i32.ne (local.get $ta) (local.get $tb))
      (then (return (i32.lt_u (local.get $ta) (local.get $tb))))
    )
    (i32.lt_s (local.get $ia) (local.get $ib))
  )

  ;; 4-ary hole-sifting heap push (no intermediate swaps; inline fast key compare).
  (func $heapPush
    (param $keysPtr i32) (param $idsPtr i32) (param $tiePtr i32) (param $heapSize i32)
    (param $key f64) (param $id i32)
    (result i32)
    (local $i i32) (local $p i32) (local $kp f64) (local $idp i32)
    (local.set $i (local.get $heapSize))
    (block $done
      (loop $up
        (br_if $done (i32.le_s (local.get $i) (i32.const 0)))
        (local.set $p (i32.shr_s (i32.sub (local.get $i) (i32.const 1)) (i32.const 2)))
        (local.set $kp (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $p) (i32.const 3)))))
        (br_if $done (f64.gt (local.get $key) (local.get $kp)))
        (local.set $idp (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $p) (i32.const 2)))))
        (if (f64.eq (local.get $key) (local.get $kp))
          (then
            (br_if $done (i32.eqz (call $tieLess (local.get $tiePtr) (local.get $id) (local.get $idp))))
          )
        )
        (f64.store (i32.add (local.get $keysPtr) (i32.shl (local.get $i) (i32.const 3))) (local.get $kp))
        (i32.store (i32.add (local.get $idsPtr) (i32.shl (local.get $i) (i32.const 2))) (local.get $idp))
        (local.set $i (local.get $p))
        (br $up)
      )
    )
    (f64.store (i32.add (local.get $keysPtr) (i32.shl (local.get $i) (i32.const 3))) (local.get $key))
    (i32.store (i32.add (local.get $idsPtr) (i32.shl (local.get $i) (i32.const 2))) (local.get $id))
    (i32.add (local.get $heapSize) (i32.const 1))
  )

  ;; Marks neighbor `k` visited from `p` (at water level `lp`, direction `d`) and pushes it onto the heap.
  ;; Returns updated `(heapSize << 32) | ...`? Simpler: updates `mem[4]` (`lakeCount`) and returns `heapSize`.
  (func $pushNbr
    (param $p i32) (param $k i32) (param $d i32) (param $lp f64)
    (param $downPtr i32) (param $groundPtr i32) (param $levelPtr i32) (param $lakeRawPtr i32)
    (param $tiePtr i32) (param $visitedPtr i32) (param $keysPtr i32) (param $idsPtr i32)
    (param $lakeOutletPtr i32) (param $heapSize i32)
    (result i32)
    (local $gk f64) (local $lake i32) (local $lakeCount i32)
    (i32.store8 (i32.add (local.get $visitedPtr) (local.get $k)) (i32.const 1))
    (i32.store8 (i32.add (local.get $downPtr) (local.get $k)) (i32.and (i32.add (local.get $d) (i32.const 4)) (i32.const 7)))
    (local.set $gk (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $k) (i32.const 3)))))
    (if (f64.lt (local.get $gk) (local.get $lp))
      (then
        (local.set $gk (local.get $lp))
        (local.set $lake (i32.load (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $p) (i32.const 2)))))
        (if (i32.lt_s (local.get $lake) (i32.const 0))
          (then
            (local.set $lakeCount (i32.load (i32.const 4)))
            (local.set $lake (local.get $lakeCount))
            (i32.store (i32.add (local.get $lakeOutletPtr) (i32.shl (local.get $lake) (i32.const 2))) (local.get $p))
            (i32.store (i32.const 4) (i32.add (local.get $lakeCount) (i32.const 1)))
          )
        )
        (i32.store (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $k) (i32.const 2))) (local.get $lake))
      )
    )
    (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3))) (local.get $gk))
    (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (local.get $gk) (local.get $k))
  )

  ;; Drains the current 4-ary priority-flood min-heap using hole-sifting down.
  ;; Uses inverted `visited` sentinel (`1` = out-of-province or visited, `0` = unvisited CELL_IN)
  ;; and precomputed `mem[16..48)` offsets for bounds-free interior cells.
  ;; Updates `mem[0]` (orderLen) and `mem[4]` (lakeCount).
  (func $floodFromHeap
    (param $nx i32) (param $ny i32) (param $dirsPtr i32)
    (param $downPtr i32) (param $groundPtr i32) (param $levelPtr i32)
    (param $lakeRawPtr i32) (param $orderPtr i32) (param $tiePtr i32) (param $visitedPtr i32)
    (param $keysPtr i32) (param $idsPtr i32) (param $lakeOutletPtr i32)
    (param $heapSize i32)
    (local $orderLen i32) (local $nxM1 i32) (local $nyM1 i32)
    (local $p i32) (local $pi i32) (local $pj i32) (local $d i32) (local $i i32) (local $j i32)
    (local $k i32) (local $c i32) (local $end i32) (local $m i32) (local $hi i32)
    (local $idBot i32) (local $idM i32) (local $idC i32)
    (local $lp f64) (local $kBot f64) (local $kM f64) (local $kC f64)

    (local.set $orderLen (i32.load (i32.const 0)))
    (local.set $nxM1 (i32.sub (local.get $nx) (i32.const 1)))
    (local.set $nyM1 (i32.sub (local.get $ny) (i32.const 1)))

    ;; Cache signed neighbor index offsets in [16..48) once per flood invocation.
    (local.set $d (i32.const 0))
    (loop $offLoop
      (if (i32.lt_s (local.get $d) (i32.const 8))
        (then
          (i32.store
            (i32.add (i32.const 16) (i32.shl (local.get $d) (i32.const 2)))
            (i32.add
              (i32.mul
                (i32.load (i32.add (local.get $dirsPtr) (i32.add (i32.const 32) (i32.shl (local.get $d) (i32.const 2)))))
                (local.get $nx)
              )
              (i32.load (i32.add (local.get $dirsPtr) (i32.shl (local.get $d) (i32.const 2))))
            )
          )
          (local.set $d (i32.add (local.get $d) (i32.const 1)))
          (br $offLoop)
        )
      )
    )

    (block $floodDone
      (loop $floodLoop
        (br_if $floodDone (i32.le_s (local.get $heapSize) (i32.const 0)))
        (local.set $p (i32.load (local.get $idsPtr)))
        (local.set $heapSize (i32.sub (local.get $heapSize) (i32.const 1)))
        (if (i32.gt_s (local.get $heapSize) (i32.const 0))
          (then
            (local.set $kBot (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $heapSize) (i32.const 3)))))
            (local.set $idBot (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $heapSize) (i32.const 2)))))
            (local.set $hi (i32.const 0))
            (block $siftDone
              (loop $sift
                (local.set $c (i32.add (i32.shl (local.get $hi) (i32.const 2)) (i32.const 1)))
                (br_if $siftDone (i32.ge_s (local.get $c) (local.get $heapSize)))
                (local.set $m (local.get $c))
                (local.set $kM (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $m) (i32.const 3)))))
                (local.set $idM (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $m) (i32.const 2)))))
                (local.set $end (i32.add (local.get $c) (i32.const 4)))
                (if (i32.gt_s (local.get $end) (local.get $heapSize))
                  (then (local.set $end (local.get $heapSize)))
                )
                (local.set $c (i32.add (local.get $c) (i32.const 1)))
                (loop $cLoop
                  (if (i32.lt_s (local.get $c) (local.get $end))
                    (then
                      (local.set $kC (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $c) (i32.const 3)))))
                      (if (f64.le (local.get $kC) (local.get $kM))
                        (then
                          (local.set $idC (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $c) (i32.const 2)))))
                          (if
                            (if (result i32) (f64.lt (local.get $kC) (local.get $kM))
                              (then (i32.const 1))
                              (else (call $tieLess (local.get $tiePtr) (local.get $idC) (local.get $idM)))
                            )
                            (then
                              (local.set $m (local.get $c))
                              (local.set $kM (local.get $kC))
                              (local.set $idM (local.get $idC))
                            )
                          )
                        )
                      )
                      (local.set $c (i32.add (local.get $c) (i32.const 1)))
                      (br $cLoop)
                    )
                  )
                )
                (br_if $siftDone (f64.lt (local.get $kBot) (local.get $kM)))
                (if (f64.eq (local.get $kBot) (local.get $kM))
                  (then
                    (br_if $siftDone (call $tieLess (local.get $tiePtr) (local.get $idBot) (local.get $idM)))
                  )
                )
                (f64.store (i32.add (local.get $keysPtr) (i32.shl (local.get $hi) (i32.const 3))) (local.get $kM))
                (i32.store (i32.add (local.get $idsPtr) (i32.shl (local.get $hi) (i32.const 2))) (local.get $idM))
                (local.set $hi (local.get $m))
                (br $sift)
              )
            )
            (f64.store (i32.add (local.get $keysPtr) (i32.shl (local.get $hi) (i32.const 3))) (local.get $kBot))
            (i32.store (i32.add (local.get $idsPtr) (i32.shl (local.get $hi) (i32.const 2))) (local.get $idBot))
          )
        )

        (i32.store (i32.add (local.get $orderPtr) (i32.shl (local.get $orderLen) (i32.const 2))) (local.get $p))
        (local.set $orderLen (i32.add (local.get $orderLen) (i32.const 1)))
        (local.set $pj (i32.div_u (local.get $p) (local.get $nx)))
        (local.set $pi (i32.sub (local.get $p) (i32.mul (local.get $pj) (local.get $nx))))
        (local.set $lp (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $p) (i32.const 3)))))

        (if
          (i32.and
            (i32.and (i32.gt_s (local.get $pi) (i32.const 0)) (i32.lt_s (local.get $pi) (local.get $nxM1)))
            (i32.and (i32.gt_s (local.get $pj) (i32.const 0)) (i32.lt_s (local.get $pj) (local.get $nyM1)))
          )
          (then
            ;; Interior cell fast-path: zero bounds checks, precomputed offsets, single visited byte check.
            (local.set $d (i32.const 0))
            (loop $inNbr
              (if (i32.lt_s (local.get $d) (i32.const 8))
                (then
                  (local.set $k (i32.add (local.get $p) (i32.load (i32.add (i32.const 16) (i32.shl (local.get $d) (i32.const 2))))))
                  (if (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $k))))
                    (then
                      (local.set $heapSize
                        (call $pushNbr (local.get $p) (local.get $k) (local.get $d) (local.get $lp)
                          (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr) (local.get $lakeRawPtr)
                          (local.get $tiePtr) (local.get $visitedPtr) (local.get $keysPtr) (local.get $idsPtr)
                          (local.get $lakeOutletPtr) (local.get $heapSize)
                        )
                      )
                    )
                  )
                  (local.set $d (i32.add (local.get $d) (i32.const 1)))
                  (br $inNbr)
                )
              )
            )
          )
          (else
            (local.set $d (i32.const 0))
            (loop $nbrLoop
              (if (i32.lt_s (local.get $d) (i32.const 8))
                (then
                  (local.set $i (i32.add (local.get $pi) (i32.load (i32.add (local.get $dirsPtr) (i32.shl (local.get $d) (i32.const 2))))))
                  (local.set $j (i32.add (local.get $pj) (i32.load (i32.add (local.get $dirsPtr) (i32.add (i32.const 32) (i32.shl (local.get $d) (i32.const 2)))))))
                  (if
                    (i32.and
                      (i32.and (i32.ge_s (local.get $i) (i32.const 0)) (i32.lt_s (local.get $i) (local.get $nx)))
                      (i32.and (i32.ge_s (local.get $j) (i32.const 0)) (i32.lt_s (local.get $j) (local.get $ny)))
                    )
                    (then
                      (local.set $k (i32.add (i32.mul (local.get $j) (local.get $nx)) (local.get $i)))
                      (if (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $k))))
                        (then
                          (local.set $heapSize
                            (call $pushNbr (local.get $p) (local.get $k) (local.get $d) (local.get $lp)
                              (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr) (local.get $lakeRawPtr)
                              (local.get $tiePtr) (local.get $visitedPtr) (local.get $keysPtr) (local.get $idsPtr)
                              (local.get $lakeOutletPtr) (local.get $heapSize)
                            )
                          )
                        )
                      )
                    )
                  )
                  (local.set $d (i32.add (local.get $d) (i32.const 1)))
                  (br $nbrLoop)
                )
              )
            )
          )
        )
        (br $floodLoop)
      )
    )
    (i32.store (i32.const 0) (local.get $orderLen))
  )

  ;; Runs priority flood from outlets + closed-basin seeding, storing summary at mem[0..16).
  (func (export "solvePriorityFlood")
    (param $nx i32) (param $ny i32) (param $n i32)
    (param $tieSeed i32) (param $provinceId i32)
    (param $outCell i32) (param $outHeightM f64)
    (param $dirsPtr i32)
    (param $flagsPtr i32) (param $downPtr i32) (param $groundPtr i32) (param $levelPtr i32)
    (param $lakeRawPtr i32) (param $orderPtr i32) (param $tiePtr i32) (param $visitedPtr i32)
    (param $keysPtr i32) (param $idsPtr i32) (param $lakeOutletPtr i32) (param $basinsPtr i32)
    (local $idx i32) (local $end i32) (local $f i32) (local $heapSize i32)
    (local $basinCount i32) (local $hasSea i32) (local $inCount i32)
    (local $minInIdx i32) (local $maxInIdx i32) (local $advancing i32)
    (local $k i32) (local $seed i32) (local $start i32)
    (local $seedG f64) (local $curG f64)

    (memory.fill (local.get $visitedPtr) (i32.const 1) (local.get $n))
    (memory.fill (local.get $downPtr) (i32.const 255) (local.get $n))
    (memory.fill (local.get $levelPtr) (i32.const 0) (i32.shl (local.get $n) (i32.const 3)))
    (memory.fill (local.get $lakeRawPtr) (i32.const 255) (i32.shl (local.get $n) (i32.const 2)))

    (i32.store (i32.const 0) (i32.const 0))
    (i32.store (i32.const 4) (i32.const 0))
    (local.set $heapSize (i32.const 0))
    (local.set $basinCount (i32.const 0))
    (local.set $hasSea (i32.const 0))
    (local.set $inCount (i32.const 0))
    (local.set $minInIdx (local.get $n))
    (local.set $maxInIdx (i32.const -1))

    ;; Seed outflow outlet before sea/tie scan so outCell stays marked CELL_OUTLET cleanly.
    (if (i32.ge_s (local.get $outCell) (i32.const 0))
      (then
        (i32.store8 (i32.add (local.get $flagsPtr) (local.get $outCell)) (i32.const 129))
        (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $outCell) (i32.const 3))) (local.get $outHeightM))
        (i32.store8 (i32.add (local.get $downPtr) (local.get $outCell)) (i32.const 8))
        (local.set $inCount (i32.const 1))
      )
    )

    ;; Single fused pass: 4-byte zero-skip + i32x4 tie hashes + active range + unvisited/sea marking.
    (local.set $idx (i32.const 0))
    (loop $initLoop
      (if (i32.lt_s (local.get $idx) (local.get $n))
        (then
          (if (i32.and (i32.le_s (i32.add (local.get $idx) (i32.const 4)) (local.get $n))
                       (i32.eqz (i32.load (i32.add (local.get $flagsPtr) (local.get $idx)))))
            (then
              (local.set $idx (i32.add (local.get $idx) (i32.const 4)))
              (br $initLoop)
            )
          )
          (if (i32.le_s (i32.add (local.get $idx) (i32.const 4)) (local.get $n))
            (then
              (v128.store
                (i32.add (local.get $tiePtr) (i32.shl (local.get $idx) (i32.const 2)))
                (call $hash2_x4 (local.get $tieSeed) (local.get $idx) (local.get $provinceId))
              )
            )
            (else
              (local.set $k (local.get $idx))
              (loop $tailTie
                (if (i32.lt_s (local.get $k) (local.get $n))
                  (then
                    (i32.store
                      (i32.add (local.get $tiePtr) (i32.shl (local.get $k) (i32.const 2)))
                      (call $hash2 (local.get $tieSeed) (local.get $k) (local.get $provinceId))
                    )
                    (local.set $k (i32.add (local.get $k) (i32.const 1)))
                    (br $tailTie)
                  )
                )
              )
            )
          )
          (local.set $end (i32.add (local.get $idx) (i32.const 4)))
          (if (i32.gt_s (local.get $end) (local.get $n))
            (then (local.set $end (local.get $n)))
          )
          (loop $byteLoop
            (if (i32.lt_s (local.get $idx) (local.get $end))
              (then
                (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
                (if (i32.and (local.get $f) (i32.const 1))
                  (then
                    (if (i32.lt_s (local.get $idx) (local.get $minInIdx))
                      (then (local.set $minInIdx (local.get $idx)))
                    )
                    (local.set $maxInIdx (local.get $idx))
                    (if (i32.ne (local.get $idx) (local.get $outCell))
                      (then
                        (local.set $inCount (i32.add (local.get $inCount) (i32.const 1)))
                        (if (i32.and (local.get $f) (i32.const 2))
                          (then
                            (local.set $hasSea (i32.const 1))
                            (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $idx) (i32.const 3))) (f64.const 0.0))
                            (i32.store8 (i32.add (local.get $flagsPtr) (local.get $idx)) (i32.or (local.get $f) (i32.const 128)))
                            (local.set $heapSize
                              (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (f64.const 0.0) (local.get $idx))
                            )
                          )
                          (else
                            (i32.store8 (i32.add (local.get $visitedPtr) (local.get $idx)) (i32.const 0))
                          )
                        )
                      )
                    )
                  )
                )
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                (br $byteLoop)
              )
            )
          )
          (br $initLoop)
        )
      )
    )

    ;; Push outCell after its tie hash is populated so heapPush sees exact tie[outCell].
    (if (i32.ge_s (local.get $outCell) (i32.const 0))
      (then
        (local.set $heapSize
          (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (local.get $outHeightM) (local.get $outCell))
        )
      )
    )

    (block $allDone
      (loop $basinLoop
        (call $floodFromHeap
          (local.get $nx) (local.get $ny) (local.get $dirsPtr)
          (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr)
          (local.get $lakeRawPtr) (local.get $orderPtr) (local.get $tiePtr) (local.get $visitedPtr)
          (local.get $keysPtr) (local.get $idsPtr) (local.get $lakeOutletPtr)
          (local.get $heapSize)
        )
        (local.set $heapSize (i32.const 0))
        (br_if $allDone (i32.ge_s (i32.load (i32.const 0)) (local.get $inCount)))

        (local.set $seed (i32.const -1))
        (local.set $seedG (f64.const 0.0))
        (local.set $advancing (i32.const 1))
        (local.set $idx (local.get $minInIdx))
        (loop $findSeed
          (if (i32.le_s (local.get $idx) (local.get $maxInIdx))
            (then
              (if (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $idx))))
                (then
                  (local.set $advancing (i32.const 0))
                  (local.set $curG (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3)))))
                  (if
                    (i32.or (i32.lt_s (local.get $seed) (i32.const 0)) (f64.lt (local.get $curG) (local.get $seedG)))
                    (then
                      (local.set $seed (local.get $idx))
                      (local.set $seedG (local.get $curG))
                    )
                  )
                )
                (else
                  (if (local.get $advancing)
                    (then (local.set $minInIdx (i32.add (local.get $idx) (i32.const 1))))
                  )
                )
              )
              (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
              (br $findSeed)
            )
          )
        )
        (br_if $allDone (i32.lt_s (local.get $seed) (i32.const 0)))

        (i32.store8 (i32.add (local.get $visitedPtr) (local.get $seed)) (i32.const 1))
        (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $seed) (i32.const 3))) (local.get $seedG))
        (i32.store8
          (i32.add (local.get $flagsPtr) (local.get $seed))
          (i32.or (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $seed))) (i32.const 128))
        )
        (local.set $start (i32.load (i32.const 0)))
        (local.set $heapSize
          (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (i32.const 0) (local.get $seedG) (local.get $seed))
        )
        (call $floodFromHeap
          (local.get $nx) (local.get $ny) (local.get $dirsPtr)
          (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr)
          (local.get $lakeRawPtr) (local.get $orderPtr) (local.get $tiePtr) (local.get $visitedPtr)
          (local.get $keysPtr) (local.get $idsPtr) (local.get $lakeOutletPtr)
          (local.get $heapSize)
        )
        (local.set $heapSize (i32.const 0))

        (local.set $k (i32.mul (local.get $basinCount) (i32.const 12)))
        (i32.store (i32.add (local.get $basinsPtr) (local.get $k)) (local.get $start))
        (i32.store (i32.add (local.get $basinsPtr) (i32.add (local.get $k) (i32.const 4))) (i32.load (i32.const 0)))
        (i32.store (i32.add (local.get $basinsPtr) (i32.add (local.get $k) (i32.const 8))) (local.get $seed))
        (local.set $basinCount (i32.add (local.get $basinCount) (i32.const 1)))
        (br $basinLoop)
      )
    )

    (i32.store (i32.const 8) (local.get $basinCount))
    (i32.store (i32.const 12) (local.get $hasSea))
  )

  ;; Accumulates discharge and area downstream along `order[orderLen - 1 .. 0]`, and when
  ;; `maxQ > 0` applies Fixed-Width f64x2 SIMD `saturateDischarge` in place (`0` extra pass).
  (func (export "accumulateDischarge")
    (param $orderLen i32) (param $nx i32) (param $n i32) (param $maxQ f64)
    (param $dirsPtr i32) (param $orderPtr i32) (param $downPtr i32)
    (param $qPtr i32) (param $qExtPtr i32) (param $qPerPtr i32) (param $areaPtr i32)
    (local $k i32) (local $c i32) (local $code i32) (local $d i32) (local $cOff i32) (local $dOff i32)
    (local $pj i32) (local $pi i32) (local $cArea i32) (local $dArea i32)
    (local $idx i32) (local $off i32)
    (local $raw f64) (local $sat f64) (local $scale f64)
    (local $maxQVec v128) (local $zeroVec v128) (local $oneVec v128)
    (local $rawVec v128) (local $maskVec v128) (local $safeVec v128) (local $satVec v128) (local $scaleVec v128)
    (local $qExtVec v128) (local $qPerVec v128)

    (local.set $k (i32.sub (local.get $orderLen) (i32.const 1)))
    (loop $acc
      (if (i32.ge_s (local.get $k) (i32.const 0))
        (then
          (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $k) (i32.const 2)))))
          (local.set $code (i32.load8_u (i32.add (local.get $downPtr) (local.get $c))))
          (if (i32.lt_s (local.get $code) (i32.const 8))
            (then
              (local.set $pj (i32.div_u (local.get $c) (local.get $nx)))
              (local.set $pi (i32.sub (local.get $c) (i32.mul (local.get $pj) (local.get $nx))))
              (local.set $d
                (i32.add
                  (i32.mul
                    (i32.add (local.get $pj) (i32.load (i32.add (local.get $dirsPtr) (i32.add (i32.const 32) (i32.shl (local.get $code) (i32.const 2))))))
                    (local.get $nx)
                  )
                  (i32.add (local.get $pi) (i32.load (i32.add (local.get $dirsPtr) (i32.shl (local.get $code) (i32.const 2)))))
                )
              )
              (local.set $cOff (i32.shl (local.get $c) (i32.const 3)))
              (local.set $dOff (i32.shl (local.get $d) (i32.const 3)))
              (f64.store (i32.add (local.get $qPtr) (local.get $dOff))
                (f64.add (f64.load (i32.add (local.get $qPtr) (local.get $dOff))) (f64.load (i32.add (local.get $qPtr) (local.get $cOff))))
              )
              (f64.store (i32.add (local.get $qExtPtr) (local.get $dOff))
                (f64.add (f64.load (i32.add (local.get $qExtPtr) (local.get $dOff))) (f64.load (i32.add (local.get $qExtPtr) (local.get $cOff))))
              )
              (f64.store (i32.add (local.get $qPerPtr) (local.get $dOff))
                (f64.add (f64.load (i32.add (local.get $qPerPtr) (local.get $dOff))) (f64.load (i32.add (local.get $qPerPtr) (local.get $cOff))))
              )
              (local.set $cArea (i32.add (local.get $areaPtr) (i32.shl (local.get $c) (i32.const 2))))
              (local.set $dArea (i32.add (local.get $areaPtr) (i32.shl (local.get $d) (i32.const 2))))
              (i32.store (local.get $dArea) (i32.add (i32.load (local.get $dArea)) (i32.load (local.get $cArea))))
            )
          )
          (local.set $k (i32.sub (local.get $k) (i32.const 1)))
          (br $acc)
        )
      )
    )

    (if (f64.gt (local.get $maxQ) (f64.const 0.0))
      (then
        (local.set $maxQVec (f64x2.splat (local.get $maxQ)))
        (local.set $zeroVec (v128.const f64x2 0.0 0.0))
        (local.set $oneVec (v128.const f64x2 1.0 1.0))
        (local.set $idx (i32.const 0))
        (loop $sat2
          (if (i32.le_s (i32.add (local.get $idx) (i32.const 2)) (local.get $n))
            (then
              (local.set $off (i32.shl (local.get $idx) (i32.const 3)))
              (local.set $rawVec (v128.load (i32.add (local.get $qPtr) (local.get $off))))
              (local.set $maskVec (f64x2.gt (local.get $rawVec) (local.get $zeroVec)))
              (if (v128.any_true (local.get $maskVec))
                (then
                  (local.set $safeVec (v128.bitselect (local.get $rawVec) (local.get $oneVec) (local.get $maskVec)))
                  (local.set $satVec (f64x2.div (f64x2.mul (local.get $safeVec) (local.get $maxQVec)) (f64x2.add (local.get $safeVec) (local.get $maxQVec))))
                  (local.set $scaleVec (f64x2.div (local.get $satVec) (local.get $safeVec)))
                  (v128.store (i32.add (local.get $qPtr) (local.get $off)) (v128.bitselect (local.get $satVec) (local.get $rawVec) (local.get $maskVec)))
                  (local.set $qExtVec (v128.load (i32.add (local.get $qExtPtr) (local.get $off))))
                  (v128.store (i32.add (local.get $qExtPtr) (local.get $off)) (v128.bitselect (f64x2.mul (local.get $qExtVec) (local.get $scaleVec)) (local.get $qExtVec) (local.get $maskVec)))
                  (local.set $qPerVec (v128.load (i32.add (local.get $qPerPtr) (local.get $off))))
                  (v128.store (i32.add (local.get $qPerPtr) (local.get $off)) (v128.bitselect (f64x2.mul (local.get $qPerVec) (local.get $scaleVec)) (local.get $qPerVec) (local.get $maskVec)))
                )
              )
              (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
              (br $sat2)
            )
          )
        )
        (if (i32.lt_s (local.get $idx) (local.get $n))
          (then
            (local.set $off (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $raw (f64.load (i32.add (local.get $qPtr) (local.get $off))))
            (if (f64.gt (local.get $raw) (f64.const 0.0))
              (then
                (local.set $sat (f64.div (f64.mul (local.get $raw) (local.get $maxQ)) (f64.add (local.get $raw) (local.get $maxQ))))
                (local.set $scale (f64.div (local.get $sat) (local.get $raw)))
                (f64.store (i32.add (local.get $qPtr) (local.get $off)) (local.get $sat))
                (f64.store (i32.add (local.get $qExtPtr) (local.get $off)) (f64.mul (f64.load (i32.add (local.get $qExtPtr) (local.get $off))) (local.get $scale)))
                (f64.store (i32.add (local.get $qPerPtr) (local.get $off)) (f64.mul (f64.load (i32.add (local.get $qPerPtr) (local.get $off))) (local.get $scale)))
              )
            )
          )
        )
      )
    )
  )
)
