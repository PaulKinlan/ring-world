;; Hand-written zero-import synchronous WebAssembly kernel for province grid prep & classification
;; (`packages/worldgen/src/water/network/tree.ts`, #6401).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load), Fixed-Width `v128`
;; SIMD only, bit-exact 0-ULP IEEE-754 parity with `tree.ts`.
;;
;; Memory layout: caller-managed aligned workspace slices >= byte offset 128.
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

  ;; Fixed-Width i32x4 SIMD xxHash32 over arbitrary (vx, vy) vectors.
  (func $hash2Vec4 (param $seed i32) (param $vx v128) (param $vy v128) (result v128)
    (local $h v128) (local $mulLane v128) (local $mulFin v128)
    (local.set $mulLane (i32x4.splat (i32.const 0xc2b2ae3d)))
    (local.set $mulFin (i32x4.splat (i32.const 0x27d4eb2f)))
    (local.set $h (i32x4.splat (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8))))
    (local.set $h (i32x4.add (local.get $h) (i32x4.mul (local.get $vx) (local.get $mulLane))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulFin)))
    (local.set $h (i32x4.add (local.get $h) (i32x4.mul (local.get $vy) (local.get $mulLane))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulFin)))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulLane)))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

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
  ;; Uses nearest-first sorted neighbor checks with 2-lane SIMD early-out + `memory.fill` clearing.
  ;; Caller reserves 960 bytes at `syPtr + 200` for sorted neighbor buffers & row-hoisted `ddy^2[0..23]`.
  (func (export "fillProvinceMask")
    (param $nx i32) (param $ny i32)
    (param $originS f64) (param $originU f64) (param $cellM f64)
    (param $half f64) (param $Ls f64) (param $Lu f64)
    (param $selfIdx i32)
    (param $sxPtr i32) (param $syPtr i32) (param $flagsPtr i32) (param $colXPtr i32)
    (local $j i32) (local $i i32) (local $k i32) (local $m i32) (local $p i32)
    (local $u0 f64) (local $uC f64) (local $uSample f64) (local $y f64)
    (local $x f64) (local $ddx f64) (local $ddy f64) (local $d2 f64)
    (local $selfSx f64) (local $selfSy f64) (local $selfDdy2 f64) (local $selfD2S f64)
    (local $rowOff i32) (local $mOff i32) (local $kOff i32)
    (local $ddy2Ptr i32) (local $ordSxPtr i32) (local $ordSyPtr i32) (local $ordLePtr i32) (local $ordDistPtr i32)
    (local $xVec v128) (local $selfD2Vec v128) (local $failVec v128) (local $ddxVec v128) (local $d2Vec v128)
    (local $tmpF f64) (local $tmpSx f64) (local $tmpSy f64) (local $tmpLe i32) (local $inFlag i32)

    (memory.fill (local.get $flagsPtr) (i32.const 0) (i32.mul (local.get $nx) (local.get $ny)))

    (local.set $ddy2Ptr (i32.add (local.get $syPtr) (i32.const 200)))
    (local.set $ordSxPtr (i32.add (local.get $ddy2Ptr) (i32.const 192)))
    (local.set $ordSyPtr (i32.add (local.get $ordSxPtr) (i32.const 192)))
    (local.set $ordDistPtr (i32.add (local.get $ordSyPtr) (i32.const 192)))
    (local.set $ordLePtr (i32.add (local.get $ordDistPtr) (i32.const 192)))

    (local.set $selfSx (f64.load (i32.add (local.get $sxPtr) (i32.shl (local.get $selfIdx) (i32.const 3)))))
    (local.set $selfSy (f64.load (i32.add (local.get $syPtr) (i32.shl (local.get $selfIdx) (i32.const 3)))))

    ;; Pack the 24 non-self sites sorted closest-first from self so outside cells early-reject in ~2-4 sites.
    (local.set $m (i32.const 0))
    (local.set $k (i32.const 0))
    (loop $packSites
      (if (i32.lt_s (local.get $k) (i32.const 25))
        (then
          (if (i32.ne (local.get $k) (local.get $selfIdx))
            (then
              (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
              (local.set $tmpSx (f64.load (i32.add (local.get $sxPtr) (local.get $kOff))))
              (local.set $tmpSy (f64.load (i32.add (local.get $syPtr) (local.get $kOff))))
              (local.set $ddx (f64.sub (local.get $tmpSx) (local.get $selfSx)))
              (local.set $ddy (f64.sub (local.get $tmpSy) (local.get $selfSy)))
              (local.set $tmpF (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
              (local.set $tmpLe (i32.lt_s (local.get $k) (local.get $selfIdx)))
              (local.set $p (local.get $m))
              (block $insDone
                (loop $insLoop
                  (br_if $insDone (i32.le_s (local.get $p) (i32.const 0)))
                  (local.set $mOff (i32.shl (i32.sub (local.get $p) (i32.const 1)) (i32.const 3)))
                  (br_if $insDone (f64.le (f64.load (i32.add (local.get $ordDistPtr) (local.get $mOff))) (local.get $tmpF)))
                  (f64.store (i32.add (local.get $ordDistPtr) (i32.shl (local.get $p) (i32.const 3)))
                    (f64.load (i32.add (local.get $ordDistPtr) (local.get $mOff))))
                  (f64.store (i32.add (local.get $ordSxPtr) (i32.shl (local.get $p) (i32.const 3)))
                    (f64.load (i32.add (local.get $ordSxPtr) (local.get $mOff))))
                  (f64.store (i32.add (local.get $ordSyPtr) (i32.shl (local.get $p) (i32.const 3)))
                    (f64.load (i32.add (local.get $ordSyPtr) (local.get $mOff))))
                  (i32.store (i32.add (local.get $ordLePtr) (i32.shl (local.get $p) (i32.const 2)))
                    (i32.load (i32.add (local.get $ordLePtr) (i32.shl (i32.sub (local.get $p) (i32.const 1)) (i32.const 2)))))
                  (local.set $p (i32.sub (local.get $p) (i32.const 1)))
                  (br $insLoop)
                )
              )
              (local.set $mOff (i32.shl (local.get $p) (i32.const 3)))
              (f64.store (i32.add (local.get $ordDistPtr) (local.get $mOff)) (local.get $tmpF))
              (f64.store (i32.add (local.get $ordSxPtr) (local.get $mOff)) (local.get $tmpSx))
              (f64.store (i32.add (local.get $ordSyPtr) (local.get $mOff)) (local.get $tmpSy))
              (i32.store (i32.add (local.get $ordLePtr) (i32.shl (local.get $p) (i32.const 2))) (local.get $tmpLe))
              (local.set $m (i32.add (local.get $m) (i32.const 1)))
            )
          )
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $packSites)
        )
      )
    )

    ;; Hoist normalized province X coordinates once per column (`nx` divides instead of `nx * ny`).
    (local.set $i (i32.const 0))
    (loop $prepX
      (if (i32.lt_s (local.get $i) (local.get $nx))
        (then
          (f64.store
            (i32.add (local.get $colXPtr) (i32.shl (local.get $i) (i32.const 3)))
            (f64.div
              (f64.add
                (local.get $originS)
                (f64.mul (f64.add (f64.convert_i32_s (local.get $i)) (f64.const 0.5)) (local.get $cellM))
              )
              (local.get $Ls)
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $prepX)
        )
      )
    )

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
              (local.set $ddy (f64.sub (local.get $y) (local.get $selfSy)))
              (local.set $selfDdy2 (f64.mul (local.get $ddy) (local.get $ddy)))
              (local.set $m (i32.const 0))
              (loop $prepDdy
                (if (i32.lt_s (local.get $m) (i32.const 24))
                  (then
                    (local.set $mOff (i32.shl (local.get $m) (i32.const 3)))
                    (local.set $ddy (f64.sub (local.get $y) (f64.load (i32.add (local.get $ordSyPtr) (local.get $mOff)))))
                    (f64.store (i32.add (local.get $ddy2Ptr) (local.get $mOff)) (f64.mul (local.get $ddy) (local.get $ddy)))
                    (local.set $m (i32.add (local.get $m) (i32.const 1)))
                    (br $prepDdy)
                  )
                )
              )

              (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
              (local.set $i (i32.const 0))
              (loop $cols2
                (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
                  (then
                    (local.set $xVec (v128.load (i32.add (local.get $colXPtr) (i32.shl (local.get $i) (i32.const 3)))))
                    (local.set $ddxVec (f64x2.sub (local.get $xVec) (f64x2.splat (local.get $selfSx))))
                    (local.set $selfD2Vec (f64x2.add (f64x2.mul (local.get $ddxVec) (local.get $ddxVec)) (f64x2.splat (local.get $selfDdy2))))
                    (local.set $failVec (v128.const i64x2 0 0))
                    (local.set $m (i32.const 0))
                    (block $rej2
                      (loop $sites2
                        (if (i32.lt_s (local.get $m) (i32.const 24))
                          (then
                            (local.set $mOff (i32.shl (local.get $m) (i32.const 3)))
                            (local.set $ddxVec (f64x2.sub (local.get $xVec) (v128.load64_splat (i32.add (local.get $ordSxPtr) (local.get $mOff)))))
                            (local.set $d2Vec
                              (f64x2.add
                                (f64x2.mul (local.get $ddxVec) (local.get $ddxVec))
                                (v128.load64_splat (i32.add (local.get $ddy2Ptr) (local.get $mOff)))
                              )
                            )
                            (local.set $failVec
                              (v128.or
                                (local.get $failVec)
                                (if (result v128) (i32.load (i32.add (local.get $ordLePtr) (i32.shl (local.get $m) (i32.const 2))))
                                  (then (f64x2.le (local.get $d2Vec) (local.get $selfD2Vec)))
                                  (else (f64x2.lt (local.get $d2Vec) (local.get $selfD2Vec)))
                                )
                              )
                            )
                            (br_if $rej2 (i64x2.all_true (local.get $failVec)))
                            (local.set $m (i32.add (local.get $m) (i32.const 1)))
                            (br $sites2)
                          )
                        )
                      )
                      (if (i64.eqz (i64x2.extract_lane 0 (local.get $failVec)))
                        (then (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (local.get $i))) (i32.const 1)))
                      )
                      (if (i64.eqz (i64x2.extract_lane 1 (local.get $failVec)))
                        (then (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (i32.add (local.get $i) (i32.const 1)))) (i32.const 1)))
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 2)))
                    (br $cols2)
                  )
                )
              )
              (if (i32.lt_s (local.get $i) (local.get $nx))
                (then
                  (local.set $x (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $i) (i32.const 3)))))
                  (local.set $ddx (f64.sub (local.get $x) (local.get $selfSx)))
                  (local.set $selfD2S (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (local.get $selfDdy2)))
                  (local.set $inFlag (i32.const 1))
                  (local.set $m (i32.const 0))
                  (block $rej1
                    (loop $sites1
                      (if (i32.lt_s (local.get $m) (i32.const 24))
                        (then
                          (local.set $mOff (i32.shl (local.get $m) (i32.const 3)))
                          (local.set $ddx (f64.sub (local.get $x) (f64.load (i32.add (local.get $ordSxPtr) (local.get $mOff)))))
                          (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load (i32.add (local.get $ddy2Ptr) (local.get $mOff)))))
                          (if
                            (if (result i32) (i32.load (i32.add (local.get $ordLePtr) (i32.shl (local.get $m) (i32.const 2))))
                              (then (f64.le (local.get $d2) (local.get $selfD2S)))
                              (else (f64.lt (local.get $d2) (local.get $selfD2S)))
                            )
                            (then
                              (local.set $inFlag (i32.const 0))
                              (br $rej1)
                            )
                          )
                          (local.set $m (i32.add (local.get $m) (i32.const 1)))
                          (br $sites1)
                        )
                      )
                    )
                  )
                  (if (local.get $inFlag)
                    (then (i32.store8 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (local.get $i))) (i32.const 1)))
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

  ;; Applies sub-metre jitter + smooth routing noise + `CELL_SEA` marking using column-hoisted
  ;; smoothstep X coordinates (`colIx0`, `colIx1`, `colSx`) and 4-corner i32x4 + f64x2 SIMD.
  (func (export "applyRouteNoise")
    (param $nx i32) (param $ny i32)
    (param $originU f64) (param $cellM f64) (param $half f64)
    (param $netSeed i32) (param $routeSeed i32)
    (param $period i32) (param $step f64) (param $amp f64)
    (param $colSwPtr i32) (param $colGiPtr i32) (param $flagsPtr i32) (param $groundPtr i32)
    (param $colIx0Ptr i32) (param $colIx1Ptr i32) (param $colSxPtr i32)
    (local $j i32) (local $i i32) (local $idx i32) (local $rowOff i32)
    (local $gj i32) (local $gi i32) (local $ix0 i32) (local $ix1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $u0 f64) (local $uC f64) (local $uSample f64) (local $y f64) (local $y0f f64) (local $fy f64) (local $sy f64)
    (local $sw f64) (local $x f64) (local $x0f f64) (local $fx f64) (local $sx f64) (local $h f64)
    (local $vx v128) (local $vy v128) (local $vh v128)
    (local $vLo v128) (local $vHi v128) (local $v0Col v128) (local $v1Col v128) (local $ab v128)
    (local $unitScale v128) (local $twoVec v128) (local $oneVec v128)

    (local.set $unitScale (f64x2.splat (f64.const 0x1p-32)))
    (local.set $twoVec (f64x2.splat (f64.const 2.0)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))

    ;; Hoist x0, ix0, ix1, sx once per column (nx divisions instead of ~nx*ny/4).
    (local.set $i (i32.const 0))
    (loop $prepCol
      (if (i32.lt_s (local.get $i) (local.get $nx))
        (then
          (local.set $sw (f64.load (i32.add (local.get $colSwPtr) (i32.shl (local.get $i) (i32.const 3)))))
          (local.set $x (f64.div (local.get $sw) (local.get $step)))
          (local.set $x0f (f64.floor (local.get $x)))
          (local.set $fx (f64.sub (local.get $x) (local.get $x0f)))
          (f64.store
            (i32.add (local.get $colSxPtr) (i32.shl (local.get $i) (i32.const 3)))
            (f64.mul (f64.mul (local.get $fx) (local.get $fx)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fx))))
          )
          (local.set $ix0 (call $wrapInt (i32.trunc_sat_f64_s (local.get $x0f)) (local.get $period)))
          (i32.store (i32.add (local.get $colIx0Ptr) (i32.shl (local.get $i) (i32.const 2))) (local.get $ix0))
          (i32.store
            (i32.add (local.get $colIx1Ptr) (i32.shl (local.get $i) (i32.const 2)))
            (call $wrapInt (i32.add (local.get $ix0) (i32.const 1)) (local.get $period))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $prepCol)
        )
      )
    )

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
              (local.set $vy
                (i32x4.replace_lane 3
                  (i32x4.replace_lane 2 (i32x4.splat (local.get $iy0)) (local.get $iy1))
                  (local.get $iy1)
                )
              )
              (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
              (local.set $i (i32.const 0))
              (loop $cols
                (if (i32.lt_s (local.get $i) (local.get $nx))
                  (then
                    (local.set $idx (i32.add (local.get $rowOff) (local.get $i)))
                    (if (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx)))
                      (then
                        (local.set $gi (i32.load (i32.add (local.get $colGiPtr) (i32.shl (local.get $i) (i32.const 2)))))
                        (local.set $ix0 (i32.load (i32.add (local.get $colIx0Ptr) (i32.shl (local.get $i) (i32.const 2)))))
                        (local.set $ix1 (i32.load (i32.add (local.get $colIx1Ptr) (i32.shl (local.get $i) (i32.const 2)))))
                        (local.set $sx (f64.load (i32.add (local.get $colSxPtr) (i32.shl (local.get $i) (i32.const 3)))))

                        (local.set $vx
                          (i32x4.replace_lane 3
                            (i32x4.replace_lane 1 (i32x4.splat (local.get $ix0)) (local.get $ix1))
                            (local.get $ix1)
                          )
                        )
                        (local.set $vh (call $hash2Vec4 (local.get $routeSeed) (local.get $vx) (local.get $vy)))
                        (local.set $vLo
                          (f64x2.sub
                            (f64x2.mul (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $vh)) (local.get $unitScale)) (local.get $twoVec))
                            (local.get $oneVec)
                          )
                        )
                        (local.set $vHi
                          (f64x2.sub
                            (f64x2.mul
                              (f64x2.mul
                                (f64x2.convert_low_i32x4_u
                                  (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vh) (local.get $vh))
                                )
                                (local.get $unitScale)
                              )
                              (local.get $twoVec)
                            )
                            (local.get $oneVec)
                          )
                        )
                        ;; v0Col = [v00, v01], v1Col = [v10, v11]
                        (local.set $v0Col (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $vLo) (local.get $vHi)))
                        (local.set $v1Col (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $vLo) (local.get $vHi)))
                        (local.set $ab
                          (f64x2.add (local.get $v0Col) (f64x2.mul (f64x2.sub (local.get $v1Col) (local.get $v0Col)) (f64x2.splat (local.get $sx))))
                        )

                        (local.set $h
                          (f64.add
                            (f64.add
                              (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3))))
                              (f64.mul
                                (f64.sub (call $toUnit (call $hash2 (local.get $netSeed) (local.get $gi) (local.get $gj))) (f64.const 0.5))
                                (f64.const 0.5)
                              )
                            )
                            (f64.mul
                              (f64.add
                                (f64x2.extract_lane 0 (local.get $ab))
                                (f64.mul (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))) (local.get $sy))
                              )
                              (local.get $amp)
                            )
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

)
