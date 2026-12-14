;; Hand-written zero-import synchronous WebAssembly kernel for
;; `packages/worldgen/src/water/network/tree.ts` (#736, #6131):
;;   - `fillProvinceMask`: Fixed-Width f64x2 SIMD + row-hoisted 5x5 Voronoi membership (`CELL_IN`)
;;   - `applyRouteNoise`: deterministic xxHash32 + smoothstep routing noise + `CELL_SEA`
;;   - `solvePriorityFlood`: i32x4 SIMD tie-breaker init, binary min-heap priority flood, & closed basins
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
    (local.set $x
      (i32x4.add
        (i32x4.splat (local.get $x0))
        (v128.const i32x4 0 1 2 3)
      )
    )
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

  ;; uint32 -> [0, 1) as h / 2^32 (exact IEEE-754 exponent shift matching `@arcward/rng` `toUnit`).
  (func $toUnit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 0x1p-32))
  )

  (func $wrapInt (param $i i32) (param $period i32) (result i32)
    (local $r i32)
    (local.set $r (i32.rem_s (local.get $i) (local.get $period)))
    (if (i32.lt_s (local.get $r) (i32.const 0))
      (then (local.set $r (i32.add (local.get $r) (local.get $period))))
    )
    (local.get $r)
  )

  ;; Sets `flags[rowOff + i] = 1` (CELL_IN) where `selfIdx` is the nearest of the 25 5x5 sites.
  ;; Caller reserves 200 scratch bytes at `syPtr + 200` for row-hoisted `ddy2[0..24]`.
  (func (export "fillProvinceMask")
    (param $nx i32) (param $ny i32)
    (param $originS f64) (param $originU f64) (param $cellM f64)
    (param $half f64) (param $Ls f64) (param $Lu f64)
    (param $selfIdx i32)
    (param $sxPtr i32) (param $syPtr i32) (param $flagsPtr i32)
    (local $j i32) (local $i i32) (local $k i32)
    (local $u0 f64) (local $uC f64) (local $uSample f64) (local $y f64)
    (local $x f64) (local $x1 f64) (local $ddx f64) (local $ddy f64) (local $d2 f64) (local $bestD f64)
    (local $best i32) (local $rowOff i32) (local $kOff i32) (local $ddy2Ptr i32)
    (local $xVec v128) (local $bestDVec v128) (local $bestKVec v128) (local $kVec v128)
    (local $oneVec v128) (local $ddxVec v128) (local $d2Vec v128) (local $ltVec v128)

    (local.set $ddy2Ptr (i32.add (local.get $syPtr) (i32.const 200)))
    (local.set $oneVec (v128.const i64x2 1 1))
    (local.set $j (i32.const 0))
    (loop $rows
      (if (i32.lt_s (local.get $j) (local.get $ny))
        (then
          (local.set $u0 (f64.add (local.get $originU) (f64.mul (f64.convert_i32_s (local.get $j)) (local.get $cellM))))
          (if
            (i32.and
              (f64.gt (f64.add (local.get $u0) (local.get $cellM)) (f64.neg (local.get $half)))
              (f64.lt (local.get $u0) (local.get $half))
            )
            (then
              (local.set $uC (f64.add (local.get $u0) (f64.mul (f64.const 0.5) (local.get $cellM))))
              (local.set $uSample
                (select
                  (f64.neg (local.get $half))
                  (f64.min (local.get $uC) (local.get $half))
                  (f64.lt (local.get $uC) (f64.neg (local.get $half)))
                )
              )
              (local.set $y (f64.div (local.get $uSample) (local.get $Lu)))
              ;; Hoist ddy^2[0..24] once per row.
              (local.set $k (i32.const 0))
              (loop $prepDdy
                (if (i32.lt_s (local.get $k) (i32.const 25))
                  (then
                    (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                    (local.set $ddy (f64.sub (local.get $y) (f64.load (i32.add (local.get $syPtr) (local.get $kOff)))))
                    (f64.store (i32.add (local.get $ddy2Ptr) (local.get $kOff)) (f64.mul (local.get $ddy) (local.get $ddy)))
                    (local.set $k (i32.add (local.get $k) (i32.const 1)))
                    (br $prepDdy)
                  )
                )
              )

              (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
              (local.set $i (i32.const 0))
              (loop $cols2
                (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
                  (then
                    (local.set $x
                      (f64.div
                        (f64.add
                          (local.get $originS)
                          (f64.mul (f64.add (f64.convert_i32_s (local.get $i)) (f64.const 0.5)) (local.get $cellM))
                        )
                        (local.get $Ls)
                      )
                    )
                    (local.set $x1
                      (f64.div
                        (f64.add
                          (local.get $originS)
                          (f64.mul (f64.add (f64.convert_i32_s (i32.add (local.get $i) (i32.const 1))) (f64.const 0.5)) (local.get $cellM))
                        )
                        (local.get $Ls)
                      )
                    )
                    (local.set $xVec (f64x2.replace_lane 1 (f64x2.splat (local.get $x)) (local.get $x1)))
                    (local.set $bestDVec (v128.const f64x2 inf inf))
                    (local.set $bestKVec (v128.const i64x2 0 0))
                    (local.set $kVec (v128.const i64x2 0 0))
                    (local.set $k (i32.const 0))
                    (loop $sites2
                      (if (i32.lt_s (local.get $k) (i32.const 25))
                        (then
                          (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                          (local.set $ddxVec (f64x2.sub (local.get $xVec) (v128.load64_splat (i32.add (local.get $sxPtr) (local.get $kOff)))))
                          (local.set $d2Vec
                            (f64x2.add
                              (f64x2.mul (local.get $ddxVec) (local.get $ddxVec))
                              (v128.load64_splat (i32.add (local.get $ddy2Ptr) (local.get $kOff)))
                            )
                          )
                          (local.set $ltVec (f64x2.lt (local.get $d2Vec) (local.get $bestDVec)))
                          (local.set $bestDVec (v128.bitselect (local.get $d2Vec) (local.get $bestDVec) (local.get $ltVec)))
                          (local.set $bestKVec (v128.bitselect (local.get $kVec) (local.get $bestKVec) (local.get $ltVec)))
                          (local.set $kVec (i64x2.add (local.get $kVec) (local.get $oneVec)))
                          (local.set $k (i32.add (local.get $k) (i32.const 1)))
                          (br $sites2)
                        )
                      )
                    )
                    (if (i32.eq (i32.wrap_i64 (i64x2.extract_lane 0 (local.get $bestKVec))) (local.get $selfIdx))
                      (then
                        (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (local.get $i))) (i32.const 1))
                      )
                    )
                    (if (i32.eq (i32.wrap_i64 (i64x2.extract_lane 1 (local.get $bestKVec))) (local.get $selfIdx))
                      (then
                        (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (i32.add (local.get $i) (i32.const 1)))) (i32.const 1))
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 2)))
                    (br $cols2)
                  )
                )
              )
              ;; Scalar tail for odd nx.
              (if (i32.lt_s (local.get $i) (local.get $nx))
                (then
                  (local.set $x
                    (f64.div
                      (f64.add
                        (local.get $originS)
                        (f64.mul (f64.add (f64.convert_i32_s (local.get $i)) (f64.const 0.5)) (local.get $cellM))
                      )
                      (local.get $Ls)
                    )
                  )
                  (local.set $best (i32.const 0))
                  (local.set $bestD (f64.const inf))
                  (local.set $k (i32.const 0))
                  (loop $sites1
                    (if (i32.lt_s (local.get $k) (i32.const 25))
                      (then
                        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                        (local.set $ddx (f64.sub (local.get $x) (f64.load (i32.add (local.get $sxPtr) (local.get $kOff)))))
                        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load (i32.add (local.get $ddy2Ptr) (local.get $kOff)))))
                        (if (f64.lt (local.get $d2) (local.get $bestD))
                          (then
                            (local.set $bestD (local.get $d2))
                            (local.set $best (local.get $k))
                          )
                        )
                        (local.set $k (i32.add (local.get $k) (i32.const 1)))
                        (br $sites1)
                      )
                    )
                  )
                  (if (i32.eq (local.get $best) (local.get $selfIdx))
                    (then
                      (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (local.get $i))) (i32.const 1))
                    )
                  )
                )
              )
            )
          )
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $rows)
        )
      )
    )
  )

  ;; Applies sub-metre jitter + smooth routing noise + `CELL_SEA` classification over `CELL_IN` cells.
  (func (export "applyRouteNoise")
    (param $nx i32) (param $ny i32)
    (param $originU f64) (param $cellM f64) (param $half f64)
    (param $netSeed i32) (param $routeSeed i32)
    (param $period i32) (param $step f64) (param $amp f64)
    (param $colSwPtr i32) (param $colGiPtr i32)
    (param $flagsPtr i32) (param $groundPtr i32)
    (local $j i32) (local $i i32) (local $idx i32) (local $rowOff i32)
    (local $gj i32) (local $gi i32) (local $ix0 i32) (local $ix1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $u0 f64) (local $uC f64) (local $uSample f64) (local $y f64) (local $y0f f64) (local $fy f64) (local $sy f64)
    (local $sw f64) (local $x f64) (local $x0f f64) (local $fx f64) (local $sx f64)
    (local $v00 f64) (local $v10 f64) (local $v01 f64) (local $v11 f64) (local $a f64) (local $b2 f64) (local $h f64)

    (local.set $j (i32.const 0))
    (loop $rows
      (if (i32.lt_s (local.get $j) (local.get $ny))
        (then
          (local.set $u0 (f64.add (local.get $originU) (f64.mul (f64.convert_i32_s (local.get $j)) (local.get $cellM))))
          (if
            (i32.and
              (f64.gt (f64.add (local.get $u0) (local.get $cellM)) (f64.neg (local.get $half)))
              (f64.lt (local.get $u0) (local.get $half))
            )
            (then
              (local.set $uC (f64.add (local.get $u0) (f64.mul (f64.const 0.5) (local.get $cellM))))
              (local.set $uSample
                (select
                  (f64.neg (local.get $half))
                  (f64.min (local.get $uC) (local.get $half))
                  (f64.lt (local.get $uC) (f64.neg (local.get $half)))
                )
              )
              (local.set $gj (i32.trunc_sat_f64_s (f64.floor (f64.div (local.get $uSample) (f64.const 512.0)))))
              (local.set $y (f64.div (local.get $uSample) (local.get $step)))
              (local.set $y0f (f64.floor (local.get $y)))
              (local.set $fy (f64.sub (local.get $y) (local.get $y0f)))
              (local.set $sy
                (f64.mul
                  (f64.mul (local.get $fy) (local.get $fy))
                  (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fy)))
                )
              )
              (local.set $iy0 (i32.trunc_sat_f64_s (local.get $y0f)))
              (local.set $iy1 (i32.add (local.get $iy0) (i32.const 1)))
              (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
              (local.set $i (i32.const 0))
              (loop $cols
                (if (i32.lt_s (local.get $i) (local.get $nx))
                  (then
                    (local.set $idx (i32.add (local.get $rowOff) (local.get $i)))
                    (if (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx)))
                      (then
                        (local.set $sw (f64.load (i32.add (local.get $colSwPtr) (i32.shl (local.get $i) (i32.const 3)))))
                        (local.set $gi (i32.load (i32.add (local.get $colGiPtr) (i32.shl (local.get $i) (i32.const 2)))))
                        (local.set $x (f64.div (local.get $sw) (local.get $step)))
                        (local.set $x0f (f64.floor (local.get $x)))
                        (local.set $fx (f64.sub (local.get $x) (local.get $x0f)))
                        (local.set $sx
                          (f64.mul
                            (f64.mul (local.get $fx) (local.get $fx))
                            (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fx)))
                          )
                        )
                        (local.set $ix0 (call $wrapInt (i32.trunc_sat_f64_s (local.get $x0f)) (local.get $period)))
                        (local.set $ix1 (call $wrapInt (i32.add (local.get $ix0) (i32.const 1)) (local.get $period)))
                        (local.set $v00 (f64.sub (f64.mul (call $toUnit (call $hash2 (local.get $routeSeed) (local.get $ix0) (local.get $iy0))) (f64.const 2.0)) (f64.const 1.0)))
                        (local.set $v10 (f64.sub (f64.mul (call $toUnit (call $hash2 (local.get $routeSeed) (local.get $ix1) (local.get $iy0))) (f64.const 2.0)) (f64.const 1.0)))
                        (local.set $v01 (f64.sub (f64.mul (call $toUnit (call $hash2 (local.get $routeSeed) (local.get $ix0) (local.get $iy1))) (f64.const 2.0)) (f64.const 1.0)))
                        (local.set $v11 (f64.sub (f64.mul (call $toUnit (call $hash2 (local.get $routeSeed) (local.get $ix1) (local.get $iy1))) (f64.const 2.0)) (f64.const 1.0)))
                        (local.set $a (f64.add (local.get $v00) (f64.mul (f64.sub (local.get $v10) (local.get $v00)) (local.get $sx))))
                        (local.set $b2 (f64.add (local.get $v01) (f64.mul (f64.sub (local.get $v11) (local.get $v01)) (local.get $sx))))
                        (local.set $h
                          (f64.add
                            (f64.add
                              (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3))))
                              (f64.mul
                                (f64.sub (call $toUnit (call $hash2 (local.get $netSeed) (local.get $gi) (local.get $gj))) (f64.const 0.5))
                                (f64.const 0.5)
                              )
                            )
                            (f64.mul (f64.add (local.get $a) (f64.mul (f64.sub (local.get $b2) (local.get $a)) (local.get $sy))) (local.get $amp))
                          )
                        )
                        (f64.store (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3))) (local.get $h))
                        (if (f64.le (local.get $h) (f64.const 0.0))
                          (then (i32.store8 (i32.add (local.get $flagsPtr) (local.get $idx)) (i32.const 3)))
                        )
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $cols)
                  )
                )
              )
            )
          )
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $rows)
        )
      )
    )
  )

  ;; Binary min-heap comparator matching TS `Heap.less(a, b)` bit-for-bit.
  (func $heapLess
    (param $keysPtr i32) (param $idsPtr i32) (param $tiePtr i32) (param $a i32) (param $b i32)
    (result i32)
    (local $ka f64) (local $kb f64) (local $ia i32) (local $ib i32) (local $ta i32) (local $tb i32)
    (local.set $ka (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $a) (i32.const 3)))))
    (local.set $kb (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $b) (i32.const 3)))))
    (if (f64.ne (local.get $ka) (local.get $kb))
      (then (return (f64.lt (local.get $ka) (local.get $kb))))
    )
    (local.set $ia (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $a) (i32.const 2)))))
    (local.set $ib (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $b) (i32.const 2)))))
    (local.set $ta (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ia) (i32.const 2)))))
    (local.set $tb (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ib) (i32.const 2)))))
    (if (i32.ne (local.get $ta) (local.get $tb))
      (then (return (i32.lt_u (local.get $ta) (local.get $tb))))
    )
    (i32.lt_s (local.get $ia) (local.get $ib))
  )

  (func $heapSwap
    (param $keysPtr i32) (param $idsPtr i32) (param $a i32) (param $b i32)
    (local $kaOff i32) (local $kbOff i32) (local $iaOff i32) (local $ibOff i32)
    (local $tk f64) (local $ti i32)
    (local.set $kaOff (i32.add (local.get $keysPtr) (i32.shl (local.get $a) (i32.const 3))))
    (local.set $kbOff (i32.add (local.get $keysPtr) (i32.shl (local.get $b) (i32.const 3))))
    (local.set $tk (f64.load (local.get $kaOff)))
    (f64.store (local.get $kaOff) (f64.load (local.get $kbOff)))
    (f64.store (local.get $kbOff) (local.get $tk))
    (local.set $iaOff (i32.add (local.get $idsPtr) (i32.shl (local.get $a) (i32.const 2))))
    (local.set $ibOff (i32.add (local.get $idsPtr) (i32.shl (local.get $b) (i32.const 2))))
    (local.set $ti (i32.load (local.get $iaOff)))
    (i32.store (local.get $iaOff) (i32.load (local.get $ibOff)))
    (i32.store (local.get $ibOff) (local.get $ti))
  )

  (func $heapPush
    (param $keysPtr i32) (param $idsPtr i32) (param $tiePtr i32) (param $heapSize i32)
    (param $key f64) (param $id i32)
    (result i32)
    (local $i i32) (local $p i32)
    (local.set $i (local.get $heapSize))
    (f64.store (i32.add (local.get $keysPtr) (i32.shl (local.get $i) (i32.const 3))) (local.get $key))
    (i32.store (i32.add (local.get $idsPtr) (i32.shl (local.get $i) (i32.const 2))) (local.get $id))
    (block $done
      (loop $up
        (br_if $done (i32.le_s (local.get $i) (i32.const 0)))
        (local.set $p (i32.shr_s (i32.sub (local.get $i) (i32.const 1)) (i32.const 1)))
        (br_if $done
          (i32.eqz (call $heapLess (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $i) (local.get $p)))
        )
        (call $heapSwap (local.get $keysPtr) (local.get $idsPtr) (local.get $i) (local.get $p))
        (local.set $i (local.get $p))
        (br $up)
      )
    )
    (i32.add (local.get $heapSize) (i32.const 1))
  )

  ;; Drains the current priority-flood min-heap, updating `mem[0]` (orderLen) and `mem[4]` (lakeCount).
  (func $floodFromHeap
    (param $nx i32) (param $ny i32) (param $dirsPtr i32)
    (param $flagsPtr i32) (param $downPtr i32) (param $groundPtr i32) (param $levelPtr i32)
    (param $lakeRawPtr i32) (param $orderPtr i32) (param $tiePtr i32) (param $visitedPtr i32)
    (param $keysPtr i32) (param $idsPtr i32) (param $lakeOutletPtr i32)
    (param $heapSize i32)
    (local $orderLen i32) (local $lakeCount i32)
    (local $p i32) (local $pi i32) (local $pj i32) (local $d i32) (local $i i32) (local $j i32)
    (local $k i32) (local $lake i32) (local $l i32) (local $r i32) (local $m i32) (local $hi i32)
    (local $lp f64) (local $gk f64)

    (local.set $orderLen (i32.load (i32.const 0)))
    (local.set $lakeCount (i32.load (i32.const 4)))
    (block $floodDone
      (loop $floodLoop
        (br_if $floodDone (i32.le_s (local.get $heapSize) (i32.const 0)))
        (local.set $p (i32.load (local.get $idsPtr)))
        (local.set $heapSize (i32.sub (local.get $heapSize) (i32.const 1)))
        (if (i32.gt_s (local.get $heapSize) (i32.const 0))
          (then
            (f64.store (local.get $keysPtr) (f64.load (i32.add (local.get $keysPtr) (i32.shl (local.get $heapSize) (i32.const 3)))))
            (i32.store (local.get $idsPtr) (i32.load (i32.add (local.get $idsPtr) (i32.shl (local.get $heapSize) (i32.const 2)))))
            (local.set $hi (i32.const 0))
            (block $siftDone
              (loop $sift
                (local.set $l (i32.add (i32.shl (local.get $hi) (i32.const 1)) (i32.const 1)))
                (local.set $r (i32.add (local.get $l) (i32.const 1)))
                (local.set $m (local.get $hi))
                (if (i32.lt_s (local.get $l) (local.get $heapSize))
                  (then
                    (if (call $heapLess (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $l) (local.get $m))
                      (then (local.set $m (local.get $l)))
                    )
                  )
                )
                (if (i32.lt_s (local.get $r) (local.get $heapSize))
                  (then
                    (if (call $heapLess (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $r) (local.get $m))
                      (then (local.set $m (local.get $r)))
                    )
                  )
                )
                (br_if $siftDone (i32.eq (local.get $m) (local.get $hi)))
                (call $heapSwap (local.get $keysPtr) (local.get $idsPtr) (local.get $hi) (local.get $m))
                (local.set $hi (local.get $m))
                (br $sift)
              )
            )
          )
        )

        (i32.store (i32.add (local.get $orderPtr) (i32.shl (local.get $orderLen) (i32.const 2))) (local.get $p))
        (local.set $orderLen (i32.add (local.get $orderLen) (i32.const 1)))
        (local.set $pi (i32.rem_u (local.get $p) (local.get $nx)))
        (local.set $pj (i32.div_u (local.get $p) (local.get $nx)))
        (local.set $lp (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $p) (i32.const 3)))))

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
                  (if
                    (i32.and
                      (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $k))))
                      (i32.and (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $k))) (i32.const 1))
                    )
                    (then
                      (i32.store8 (i32.add (local.get $visitedPtr) (local.get $k)) (i32.const 1))
                      (i32.store8 (i32.add (local.get $downPtr) (local.get $k)) (i32.and (i32.add (local.get $d) (i32.const 4)) (i32.const 7)))
                      (local.set $gk (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $k) (i32.const 3)))))
                      (if (f64.lt (local.get $gk) (local.get $lp))
                        (then
                          (local.set $gk (local.get $lp))
                          (local.set $lake (i32.load (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $p) (i32.const 2)))))
                          (if (i32.lt_s (local.get $lake) (i32.const 0))
                            (then
                              (local.set $lake (local.get $lakeCount))
                              (i32.store (i32.add (local.get $lakeOutletPtr) (i32.shl (local.get $lake) (i32.const 2))) (local.get $p))
                              (local.set $lakeCount (i32.add (local.get $lakeCount) (i32.const 1)))
                            )
                          )
                          (i32.store (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $k) (i32.const 2))) (local.get $lake))
                        )
                      )
                      (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3))) (local.get $gk))
                      (local.set $heapSize
                        (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (local.get $gk) (local.get $k))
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
        (br $floodLoop)
      )
    )
    (i32.store (i32.const 0) (local.get $orderLen))
    (i32.store (i32.const 4) (local.get $lakeCount))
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
    (local $idx i32) (local $heapSize i32) (local $basinCount i32) (local $hasSea i32)
    (local $k i32) (local $seed i32) (local $start i32)
    (local $seedG f64) (local $curG f64)

    ;; Bulk zero/fill visited=0, down=255, level=0, lakeRaw=-1 and SIMD i32x4 tie hashes.
    (memory.fill (local.get $visitedPtr) (i32.const 0) (local.get $n))
    (memory.fill (local.get $downPtr) (i32.const 255) (local.get $n))
    (memory.fill (local.get $levelPtr) (i32.const 0) (i32.shl (local.get $n) (i32.const 3)))
    (memory.fill (local.get $lakeRawPtr) (i32.const 255) (i32.shl (local.get $n) (i32.const 2)))

    (local.set $idx (i32.const 0))
    (loop $initTie4
      (if (i32.le_s (i32.add (local.get $idx) (i32.const 4)) (local.get $n))
        (then
          (if (i32.load (i32.add (local.get $flagsPtr) (local.get $idx)))
            (then
              (v128.store
                (i32.add (local.get $tiePtr) (i32.shl (local.get $idx) (i32.const 2)))
                (call $hash2_x4 (local.get $tieSeed) (local.get $idx) (local.get $provinceId))
              )
            )
          )
          (local.set $idx (i32.add (local.get $idx) (i32.const 4)))
          (br $initTie4)
        )
      )
    )
    (loop $initTie1
      (if (i32.lt_s (local.get $idx) (local.get $n))
        (then
          (i32.store
            (i32.add (local.get $tiePtr) (i32.shl (local.get $idx) (i32.const 2)))
            (call $hash2 (local.get $tieSeed) (local.get $idx) (local.get $provinceId))
          )
          (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
          (br $initTie1)
        )
      )
    )

    (i32.store (i32.const 0) (i32.const 0))
    (i32.store (i32.const 4) (i32.const 0))
    (local.set $heapSize (i32.const 0))
    (local.set $basinCount (i32.const 0))
    (local.set $hasSea (i32.const 0))

    ;; Outflow outlet
    (if (i32.ge_s (local.get $outCell) (i32.const 0))
      (then
        (i32.store
          (i32.add (local.get $tiePtr) (i32.shl (local.get $outCell) (i32.const 2)))
          (call $hash2 (local.get $tieSeed) (local.get $outCell) (local.get $provinceId))
        )
        (i32.store8 (i32.add (local.get $flagsPtr) (local.get $outCell)) (i32.const 129))
        (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $outCell) (i32.const 3))) (local.get $outHeightM))
        (i32.store8 (i32.add (local.get $downPtr) (local.get $outCell)) (i32.const 8))
        (i32.store8 (i32.add (local.get $visitedPtr) (local.get $outCell)) (i32.const 1))
        (local.set $heapSize
          (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (local.get $outHeightM) (local.get $outCell))
        )
      )
    )

    ;; Sea outlets
    (local.set $idx (i32.const 0))
    (loop $seaLoop
      (if (i32.lt_s (local.get $idx) (local.get $n))
        (then
          (if
            (i32.and
              (i32.ne (local.get $idx) (local.get $outCell))
              (i32.ne (i32.and (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))) (i32.const 2)) (i32.const 0))
            )
            (then
              (local.set $hasSea (i32.const 1))
              (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $idx) (i32.const 3))) (f64.const 0.0))
              (i32.store8
                (i32.add (local.get $flagsPtr) (local.get $idx))
                (i32.or (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))) (i32.const 128))
              )
              (i32.store8 (i32.add (local.get $visitedPtr) (local.get $idx)) (i32.const 1))
              (local.set $heapSize
                (call $heapPush (local.get $keysPtr) (local.get $idsPtr) (local.get $tiePtr) (local.get $heapSize) (f64.const 0.0) (local.get $idx))
              )
            )
          )
          (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
          (br $seaLoop)
        )
      )
    )

    ;; Flood from main outlets, then seed lowest unvisited CELL_IN cell for each closed basin.
    (block $allDone
      (loop $basinLoop
        (call $floodFromHeap
          (local.get $nx) (local.get $ny) (local.get $dirsPtr)
          (local.get $flagsPtr) (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr)
          (local.get $lakeRawPtr) (local.get $orderPtr) (local.get $tiePtr) (local.get $visitedPtr)
          (local.get $keysPtr) (local.get $idsPtr) (local.get $lakeOutletPtr)
          (local.get $heapSize)
        )
        (local.set $heapSize (i32.const 0))

        (local.set $seed (i32.const -1))
        (local.set $seedG (f64.const 0.0))
        (local.set $idx (i32.const 0))
        (loop $findSeed
          (if (i32.lt_s (local.get $idx) (local.get $n))
            (then
              (if
                (i32.and
                  (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $idx))))
                  (i32.and (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))) (i32.const 1))
                )
                (then
                  (local.set $curG (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3)))))
                  (if
                    (i32.or (i32.lt_s (local.get $seed) (i32.const 0)) (f64.lt (local.get $curG) (local.get $seedG)))
                    (then
                      (local.set $seed (local.get $idx))
                      (local.set $seedG (local.get $curG))
                    )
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
          (local.get $flagsPtr) (local.get $downPtr) (local.get $groundPtr) (local.get $levelPtr)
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
    (local $cArea i32) (local $dArea i32)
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
              (local.set $d
                (i32.add
                  (i32.mul
                    (i32.add
                      (i32.div_u (local.get $c) (local.get $nx))
                      (i32.load (i32.add (local.get $dirsPtr) (i32.add (i32.const 32) (i32.shl (local.get $code) (i32.const 2)))))
                    )
                    (local.get $nx)
                  )
                  (i32.add
                    (i32.rem_u (local.get $c) (local.get $nx))
                    (i32.load (i32.add (local.get $dirsPtr) (i32.shl (local.get $code) (i32.const 2))))
                  )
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
