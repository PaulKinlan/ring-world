;; Zero-import deterministic worldgen terrain kernel for `volcanic-caldera-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macroFbm)
;;   4160..4223     H0_LOCAL_FBM[16] (i32 octave start hashes for local fbm)
;;   4224..4287     H0_LOCAL_RIDGE[16] (i32 octave start hashes for local ridged)
;;   4288..4303     OUT_MINMAX[2] (f64 minH, maxH)
;;   4352..7231     CELL_TBL[120 x 24 B] (((cy+1)*20 + wCx) -> jx, jy, rimRadius f64)
;;   7232..7767     COL_SNORM[67] (f64)
;;   7776..8311     COL_MACRO_X[67] (f64)
;;   8320..8855     COL_LX[67] (f64)
;;   8864..9399     ROW_UNORM[67] (f64)
;;   9408..9943     ROW_MACRO_Y[67] (f64)
;;   9952..10487    ROW_LY[67] (f64)
;;   10496..11031   ROW_EDGE_LIFT[67] (f64)
;;   11040..11575   WORK_X[67] (f64)
;;   11584..12119   WORK_Y[67] (f64)
;;   12160..12427   COL_SPAN_END[67] (i32 per-column same-cell end index)
;;   12432..12967   COL_HPAIR[67] (67 x 8 B: hx0:i32, hx1:i32)
;;   12976..13511   COL_TX[67] (f64)
;;   13520..14055   COL_SX[67] (f64)
;;   14336..50247   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 14336..32291 in-place)
;;   50304..86215   BUF_B[4489] (f64 fbmLocal)
;;   86272..122183  BUF_C[4489] (f64 ridgeLocal)
;;   122240..126464 OUT_MAT[4225] (u8 65x65 material IDs)
;;   126480..127015 COL_U[67] (f64 fade(tx))

(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17)
      )
      (i32.const 0x27d4eb2f)
    )
  )

  ;; Fixed-width i32x4 4-corner xxHash32 avalanche -> GX/GY byte offsets [i00, i10, i01, i11].
  (func $hash4GradMix (param $hxPairPtr i32) (param $yMixVec v128) (result v128)
    (local $h v128)
    (local.set $h
      (i32x4.add
        (v128.load64_splat align=8 (local.get $hxPairPtr))
        (local.get $yMixVec)
      )
    )
    (local.set $h
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15)))
        (i32x4.splat (i32.const 0x27d4eb2f))
      )
    )
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15)))
        (i32x4.splat (i32.const 0x85ebca77))
      )
    )
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13)))
        (i32x4.splat (i32.const 0xc2b2ae3d))
      )
    )
    (i32x4.shl
      (i32x4.shr_u
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
        (i32.const 24)
      )
      (i32.const 3)
    )
  )

  (func $fade (param $t f64) (result f64)
    (local $t2 f64)
    (local.set $t2 (f64.mul (local.get $t) (local.get $t)))
    (f64.mul
      (f64.mul (local.get $t2) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0)
      )
    )
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (f64.min (local.get $x) (local.get $hi))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  (func $nsmooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64.sub (f64.const 1.0) (call $smoothstep (local.get $e0) (local.get $e1) (local.get $x)))
  )

  (func $scr (param $a f64) (param $b f64) (result f64)
    (f64.add (local.get $a) (f64.sub (local.get $b) (f64.mul (local.get $a) (local.get $b))))
  )

  ;; Exact Veltkamp-splitting dhypot matching packages/detmath/src/hypot.ts bit-for-bit using f64x2 for (x, y).
  (func $dhypot (param $xIn f64) (param $yIn f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $t f64)
    (local $ex i32)
    (local $ey i32)
    (local $z f64)
    (local $xyV v128)
    (local $cV v128)
    (local $hV v128)
    (local $lV v128)
    (local $sqV v128)
    (local $loV v128)

    (local.set $x (f64.abs (local.get $xIn)))
    (local.set $y (f64.abs (local.get $yIn)))
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $t (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $t))
      )
    )
    (if (f64.eq (local.get $y) (f64.const 0.0)) (then (return (local.get $x))))
    (local.set $ex (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 52))))
    (local.set $ey (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y)) (i64.const 52))))
    (if (i32.gt_s (i32.sub (local.get $ex) (local.get $ey)) (i32.const 64))
      (then (return (f64.add (local.get $x) (local.get $y))))
    )
    (local.set $z (f64.const 1.0))
    (if (i32.gt_s (local.get $ex) (i32.const 1533))
      (then
        (local.set $z (f64.const 5.260135901548374e210))
        (local.set $x (f64.mul (local.get $x) (f64.const 1.90109156629516e-211)))
        (local.set $y (f64.mul (local.get $y) (f64.const 1.90109156629516e-211)))
      )
      (else
        (if (i32.lt_s (local.get $ey) (i32.const 573))
          (then
            (local.set $z (f64.const 1.90109156629516e-211))
            (local.set $x (f64.mul (local.get $x) (f64.const 5.260135901548374e210)))
            (local.set $y (f64.mul (local.get $y) (f64.const 5.260135901548374e210)))
          )
        )
      )
    )
    (local.set $xyV (f64x2.replace_lane 1 (f64x2.splat (local.get $x)) (local.get $y)))
    (local.set $cV (f64x2.mul (local.get $xyV) (f64x2.splat (f64.const 134217729.0))))
    (local.set $hV (f64x2.add (f64x2.sub (local.get $xyV) (local.get $cV)) (local.get $cV)))
    (local.set $lV (f64x2.sub (local.get $xyV) (local.get $hV)))
    (local.set $sqV (f64x2.mul (local.get $xyV) (local.get $xyV)))
    (local.set $loV
      (f64x2.add
        (f64x2.add
          (f64x2.sub (f64x2.mul (local.get $hV) (local.get $hV)) (local.get $sqV))
          (f64x2.mul (f64x2.mul (f64x2.splat (f64.const 2.0)) (local.get $hV)) (local.get $lV))
        )
        (f64x2.mul (local.get $lV) (local.get $lV))
      )
    )
    (f64.mul
      (local.get $z)
      (f64.sqrt
        (f64.add
          (f64.add
            (f64.add (f64x2.extract_lane 1 (local.get $loV)) (f64x2.extract_lane 0 (local.get $loV)))
            (f64x2.extract_lane 1 (local.get $sqV))
          )
          (f64x2.extract_lane 0 (local.get $sqV))
        )
      )
    )
  )

  (func $wrapPeriod (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (i32.or (f64.eq (local.get $px) (f64.const 0.0)) (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px))))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator using cell-span grouping + i32x4 hashing + unified f64x2 streams.
  (func $accumField
    (param $h0Base i32)
    (param $colXPtr i32)
    (param $rowYPtr i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $isRidged i32)

    (local $norm f64)
    (local $amp f64)
    (local $px f64)
    (local $o i32)
    (local $col i32)
    (local $c8 i32)
    (local $row i32)
    (local $h0 i32)
    (local $x f64)
    (local $fx f64)
    (local $x1 f64)
    (local $tx f64)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $outRowBase i32)
    (local $outAddr i32)
    (local $hxPair i64)
    (local $prevHxPair i64)
    (local $spanEnd i32)
    (local $pairLimit i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $n f64)
    (local $yMixVec v128)
    (local $gIdxVec v128)
    (local $posOneVec v128)
    (local $twoVec v128)
    (local $vVec v128)
    (local $ampVec v128)
    (local $gx00v v128)
    (local $gy00tyV v128)
    (local $gx10v v128)
    (local $gy10tyV v128)
    (local $gx01v v128)
    (local $gy01syV v128)
    (local $gx11v v128)
    (local $gy11syV v128)
    (local $txVec v128)
    (local $sxVec v128)
    (local $uVec v128)
    (local $d00v v128)
    (local $d10v v128)
    (local $d01v v128)
    (local $d11v v128)
    (local $av v128)
    (local $bv v128)
    (local $nVec v128)
    (local $rVec v128)
    (local $normVec v128)
    (local $negOneVec v128)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (f64.store
          (i32.add (i32.const 11040) (local.get $c8))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 11584) (local.get $c8))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (local.get $c8))) (f64.const 0.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $posOneVec (f64x2.splat (f64.const 1.0)))
    (local.set $twoVec (f64x2.splat (f64.const 2.0)))
    (local.set $norm (f64.const 0.0))
    (local.set $amp (f64.const 1.0))
    (local.set $o (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $o) (local.get $octCount)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $o) (i32.const 2)))))
        (local.set $ampVec (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x (f64.load (i32.add (i32.const 11040) (local.get $c8))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (i32.store (i32.add (i32.const 12432) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store (i32.add (i32.const 12436) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store (i32.add (i32.const 12976) (local.get $c8)) (local.get $tx))
            (f64.store (i32.add (i32.const 13520) (local.get $c8)) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store (i32.add (i32.const 126480) (local.get $c8)) (call $fade (local.get $tx)))
            (f64.store (i32.add (i32.const 11040) (local.get $c8)) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $spanEnd (i32.const 67))
        (i32.store (i32.add (i32.const 12160) (i32.const 264)) (local.get $spanEnd))
        (local.set $prevHxPair (i64.load (i32.add (i32.const 12432) (i32.const 528))))
        (local.set $col (i32.const 65))
        (block $spanScanDone
          (loop $spanScanLp
            (br_if $spanScanDone (i32.lt_s (local.get $col) (i32.const 0)))
            (local.set $hxPair (i64.load (i32.add (i32.const 12432) (i32.shl (local.get $col) (i32.const 3)))))
            (if (i64.ne (local.get $hxPair) (local.get $prevHxPair))
              (then
                (local.set $spanEnd (i32.add (local.get $col) (i32.const 1)))
                (local.set $prevHxPair (local.get $hxPair))
              )
            )
            (i32.store (i32.add (i32.const 12160) (i32.shl (local.get $col) (i32.const 2))) (local.get $spanEnd))
            (local.set $col (i32.add (local.get $col) (i32.const -1)))
            (br $spanScanLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 11584) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store (i32.add (i32.const 11584) (i32.shl (local.get $row) (i32.const 3))) (f64.mul (local.get $y) (f64.const 2.0)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $vVec (f64x2.splat (local.get $v)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            (local.set $yMixVec
              (i32x4.mul
                (i32x4.replace_lane 3
                  (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I))
                  (local.get $y1I)
                )
                (i32x4.splat (i32.const 0xc2b2ae3d))
              )
            )
            (local.set $outRowBase (i32.add (local.get $outBase) (i32.shl (i32.mul (local.get $row) (i32.const 67)) (i32.const 3))))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $spanEnd (i32.load (i32.add (i32.const 12160) (i32.shl (local.get $col) (i32.const 2)))))
                (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $gIdxVec (call $hash4GradMix (i32.add (i32.const 12432) (local.get $c8)) (local.get $yMixVec)))
                (local.set $i00 (i32x4.extract_lane 0 (local.get $gIdxVec)))
                (local.set $i10 (i32x4.extract_lane 1 (local.get $gIdxVec)))
                (local.set $i01 (i32x4.extract_lane 2 (local.get $gIdxVec)))
                (local.set $i11 (i32x4.extract_lane 3 (local.get $gIdxVec)))

                (local.set $gx00v (v128.load64_splat align=8 (local.get $i00)))
                (local.set $gy00tyV (f64x2.splat (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i00))) (local.get $ty))))
                (local.set $gx10v (v128.load64_splat align=8 (local.get $i10)))
                (local.set $gy10tyV (f64x2.splat (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i10))) (local.get $ty))))
                (local.set $gx01v (v128.load64_splat align=8 (local.get $i01)))
                (local.set $gy01syV (f64x2.splat (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i01))) (local.get $sy))))
                (local.set $gx11v (v128.load64_splat align=8 (local.get $i11)))
                (local.set $gy11syV (f64x2.splat (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i11))) (local.get $sy))))

                (local.set $pairLimit (i32.sub (local.get $spanEnd) (i32.const 1)))
                (block $pairDone
                  (loop $pairLp
                    (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $txVec (v128.load align=8 (i32.add (i32.const 12976) (local.get $c8))))
                    (local.set $sxVec (v128.load align=8 (i32.add (i32.const 13520) (local.get $c8))))
                    (local.set $uVec (v128.load align=8 (i32.add (i32.const 126480) (local.get $c8))))

                    (local.set $d00v (f64x2.add (f64x2.mul (local.get $gx00v) (local.get $txVec)) (local.get $gy00tyV)))
                    (local.set $d10v (f64x2.add (f64x2.mul (local.get $gx10v) (local.get $sxVec)) (local.get $gy10tyV)))
                    (local.set $d01v (f64x2.add (f64x2.mul (local.get $gx01v) (local.get $txVec)) (local.get $gy01syV)))
                    (local.set $d11v (f64x2.add (f64x2.mul (local.get $gx11v) (local.get $sxVec)) (local.get $gy11syV)))

                    (local.set $av (f64x2.add (local.get $d00v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d10v) (local.get $d00v)))))
                    (local.set $bv (f64x2.add (local.get $d01v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d11v) (local.get $d01v)))))
                    (local.set $nVec (f64x2.add (local.get $av) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bv) (local.get $av)))))
                    (if (local.get $isRidged)
                      (then
                        (local.set $rVec (f64x2.sub (local.get $posOneVec) (f64x2.abs (local.get $nVec))))
                        (local.set $nVec (f64x2.sub (f64x2.mul (f64x2.mul (local.get $twoVec) (local.get $rVec)) (local.get $rVec)) (local.get $posOneVec)))
                      )
                    )
                    (local.set $nVec (f64x2.mul (local.get $ampVec) (local.get $nVec)))
                    (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
                    (if (i32.lt_s (local.get $col) (local.get $pairLimit))
                      (then
                        (if (i32.eqz (local.get $o))
                          (then (v128.store align=8 (local.get $outAddr) (local.get $nVec)))
                          (else (v128.store align=8 (local.get $outAddr) (f64x2.add (v128.load align=8 (local.get $outAddr)) (local.get $nVec))))
                        )
                        (local.set $col (i32.add (local.get $col) (i32.const 2)))
                      )
                      (else
                        (local.set $n (f64x2.extract_lane 0 (local.get $nVec)))
                        (if (i32.eqz (local.get $o))
                          (then (f64.store (local.get $outAddr) (local.get $n)))
                          (else (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $n))))
                        )
                        (local.set $col (i32.add (local.get $col) (i32.const 1)))
                      )
                    )
                    (br_if $pairLp (i32.lt_s (local.get $col) (local.get $spanEnd)))
                  )
                )
                (br $colLp)
              )
            )
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)
          )
        )

        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $o (i32.add (local.get $o) (i32.const 1)))
        (br $octLp)
      )
    )

    ;; Unified f64x2 normalization across 4489 samples (col 4488 uses lane 0 store).
    (local.set $normVec (f64x2.splat (local.get $norm)))
    (local.set $negOneVec (f64x2.splat (f64.const -1.0)))
    (local.set $col (i32.const 0))
    (block $normPairDone
      (loop $normPairLp
        (br_if $normPairDone (i32.ge_s (local.get $col) (i32.const 4489)))
        (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
        (local.set $nVec
          (f64x2.min
            (f64x2.max
              (f64x2.div (v128.load align=8 (local.get $outAddr)) (local.get $normVec))
              (local.get $negOneVec)
            )
            (local.get $posOneVec)
          )
        )
        (if (i32.lt_s (local.get $col) (i32.const 4488))
          (then (v128.store align=8 (local.get $outAddr) (local.get $nVec)))
          (else (f64.store (local.get $outAddr) (f64x2.extract_lane 0 (local.get $nVec))))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 2)))
        (br $normPairLp)
      )
    )
  )

  ;; Evaluates a complete 67x67 volcanic-caldera-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalVolcanicCalderaTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $cellsS i32)
    (param $riftWaterBias f64)
    (param $lakeSurfaceH f64)
    (param $isCaps i32)
    (param $capLift f64)
    (param $builderFirstPeriodX f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localFirstPeriodX f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idSnow i32)
    (param $idRock i32)
    (param $idSand i32)
    (param $idGrass i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $edgeScale f64)
    (local $edgeLift f64)
    (local $zeroF f64)
    (local $oneF f64)
    (local $cellsSF f64)
    (local $gy f64)
    (local $iy0 i32)
    (local $gx f64)
    (local $ix0 i32)
    (local $macroFbm f64)
    (local $warp f64)
    (local $rimPeak f64)
    (local $rimPeakSq f64)
    (local $insideCaldera f64)
    (local $outerSlope f64)
    (local $craterDip f64)
    (local $lakeWeight f64)
    (local $innerRimMask f64)
    (local $dyCell i32)
    (local $dxCell i32)
    (local $cy i32)
    (local $rawCx i32)
    (local $wCx i32)
    (local $rawDy f64)
    (local $rawDx f64)
    (local $cOff i32)
    (local $dx f64)
    (local $dy f64)
    (local $dist f64)
    (local $rimRadius f64)
    (local $rWarped f64)
    (local $cellOuter f64)
    (local $cellRim f64)
    (local $cellRimSq f64)
    (local $cellInside f64)
    (local $cellDip f64)
    (local $cellLake f64)
    (local $cellInnerRim f64)
    (local $shelfRaw f64)
    (local $shelfIdx f64)
    (local $shelfFrac f64)
    (local $shelfHeight f64)
    (local $isGeoShelf i32)
    (local $detailH f64)
    (local $shieldBase f64)
    (local $craterFloorH f64)
    (local $h f64)
    (local $lakeDepthBlend f64)
    (local $targetLakeFloorH f64)
    (local $isCraterLake i32)
    (local $rimWallMask f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)
    (local $snowThr f64)
    (local $rockThr f64)
    (local $sandThr f64)

    (local.set $zeroF (f64.const 0.0))
    (local.set $oneF (f64.const 1.0))
    (local.set $edgeScale (select (local.get $capLift) (f64.mul (local.get $amp) (f64.const 0.28)) (local.get $isCaps)))

    ;; Precompute row arrays (ROW_UNORM, ROW_MACRO_Y, ROW_LY, ROW_EDGE_LIFT).
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (local.get $oneF)))
        (f64.store (i32.add (i32.const 8864) (local.get $idx8)) (local.get $uNorm))
        (f64.store (i32.add (i32.const 9408) (local.get $idx8)) (f64.mul (local.get $uNorm) (f64.const 2.8)))
        (f64.store (i32.add (i32.const 9952) (local.get $idx8)) (f64.mul (local.get $uM) (f64.const 0x1p-12)))

        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $edgeLift (local.get $zeroF))
        (if (f64.gt (local.get $absU) (f64.const 0.86))
          (then
            (local.set $edgeLift (f64.mul (call $smoothstep (f64.const 0.86) (local.get $oneF) (local.get $absU)) (local.get $edgeScale)))
          )
        )
        (f64.store (i32.add (i32.const 10496) (local.get $idx8)) (local.get $edgeLift))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Evaluate macroFbm -> BUF_A, and optional local fbm/ridged -> BUF_B/C.
    (call $accumField (i32.const 4096) (i32.const 7776) (i32.const 9408) (i32.const 14336) (local.get $builderFirstPeriodX) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 8320) (i32.const 9952) (i32.const 50304) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4224) (i32.const 8320) (i32.const 9952) (i32.const 86272) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 1))
      )
    )

    (local.set $cellsSF (f64.convert_i32_s (local.get $cellsS)))
    (local.set $snowThr (f64.mul (local.get $amp) (f64.const 0.88)))
    (local.set $rockThr (f64.mul (local.get $amp) (f64.const 0.42)))
    (local.set $sandThr (f64.mul (local.get $amp) (f64.const 0.18)))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uNorm (f64.load (i32.add (i32.const 8864) (i32.shl (local.get $row) (i32.const 3)))))
        (local.set $edgeLift (f64.load (i32.add (i32.const 10496) (i32.shl (local.get $row) (i32.const 3)))))
        (local.set $gy (f64.mul (f64.add (f64.mul (local.get $uNorm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 3.0)))
        (local.set $iy0 (call $toI32 (f64.floor (local.get $gy))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $macroFbm (f64.load (i32.add (i32.const 14336) (local.get $idx8))))
            (local.set $gx (f64.mul (f64.load (i32.add (i32.const 7232) (i32.shl (local.get $col) (i32.const 3)))) (local.get $cellsSF)))
            (local.set $ix0 (call $toI32 (f64.floor (local.get $gx))))
            (local.set $warp (call $clamp (f64.mul (local.get $macroFbm) (f64.const 0.03)) (f64.const -0.035) (f64.const 0.035)))

            ;; 3x3 caldera cell evaluation using precomputed CELL_TBL[(cy+1)*20 + wCx].
            (local.set $rimPeak (local.get $zeroF))
            (local.set $rimPeakSq (local.get $zeroF))
            (local.set $insideCaldera (local.get $zeroF))
            (local.set $outerSlope (local.get $zeroF))
            (local.set $craterDip (local.get $zeroF))
            (local.set $lakeWeight (local.get $zeroF))
            (local.set $innerRimMask (local.get $zeroF))

            (local.set $dyCell (i32.const -1))
            (block $dyDone
              (loop $dyLp
                (br_if $dyDone (i32.gt_s (local.get $dyCell) (i32.const 1)))
                (local.set $cy (i32.add (local.get $iy0) (local.get $dyCell)))
                (local.set $rawDy (f64.sub (local.get $gy) (f64.convert_i32_s (local.get $cy))))
                (if (i32.and (f64.gt (local.get $rawDy) (f64.const -0.3)) (f64.lt (local.get $rawDy) (f64.const 1.3)))
                  (then
                    (local.set $dxCell (i32.const -1))
                    (block $dxDone
                      (loop $dxLp
                        (br_if $dxDone (i32.gt_s (local.get $dxCell) (i32.const 1)))
                        (local.set $rawCx (i32.add (local.get $ix0) (local.get $dxCell)))
                        (local.set $rawDx (f64.sub (local.get $gx) (f64.convert_i32_s (local.get $rawCx))))
                        (if (i32.and (f64.gt (local.get $rawDx) (f64.const -0.3)) (f64.lt (local.get $rawDx) (f64.const 1.3)))
                          (then
                            (local.set $wCx (i32.rem_s (local.get $rawCx) (local.get $cellsS)))
                            (local.set $wCx (select (i32.add (local.get $wCx) (local.get $cellsS)) (local.get $wCx) (i32.lt_s (local.get $wCx) (i32.const 0))))
                            (local.set $cOff
                              (i32.add
                                (i32.const 4352)
                                (i32.mul (i32.add (i32.mul (i32.add (local.get $cy) (i32.const 1)) (i32.const 20)) (local.get $wCx)) (i32.const 24))
                              )
                            )
                            (local.set $dx (f64.sub (local.get $rawDx) (f64.load offset=0 (local.get $cOff))))
                            (if (f64.lt (f64.abs (local.get $dx)) (f64.const 0.65))
                              (then
                                (local.set $dy (f64.sub (local.get $rawDy) (f64.load offset=8 (local.get $cOff))))
                                (if (f64.lt (f64.abs (local.get $dy)) (f64.const 0.65))
                                  (then
                                    (local.set $dist (call $dhypot (local.get $dx) (local.get $dy)))
                                    (local.set $rimRadius (f64.load offset=16 (local.get $cOff)))
                                    (local.set $rWarped (f64.add (local.get $dist) (local.get $warp)))
                                    (local.set $cellOuter (call $nsmooth (local.get $rimRadius) (f64.add (local.get $rimRadius) (f64.const 0.28)) (local.get $rWarped)))
                                    (if (f64.gt (local.get $cellOuter) (local.get $zeroF))
                                      (then
                                        (local.set $cellRim (call $nsmooth (local.get $zeroF) (f64.const 0.13) (f64.abs (f64.sub (local.get $rWarped) (local.get $rimRadius)))))
                                        (local.set $cellRimSq (f64.mul (local.get $cellRim) (local.get $cellRim)))
                                        (local.set $cellInside (call $nsmooth (f64.sub (local.get $rimRadius) (f64.const 0.08)) (f64.sub (local.get $rimRadius) (f64.const 0.01)) (local.get $rWarped)))
                                        (local.set $cellDip (f64.mul (local.get $cellInside) (call $nsmooth (local.get $zeroF) (f64.mul (local.get $rimRadius) (f64.const 0.65)) (local.get $rWarped))))
                                        (local.set $cellLake
                                          (f64.mul
                                            (call $smoothstep (f64.const 0.55) (f64.const 0.85) (local.get $cellInside))
                                            (call $nsmooth (f64.mul (local.get $rimRadius) (f64.const 0.42)) (f64.mul (local.get $rimRadius) (f64.const 0.68)) (local.get $rWarped))
                                          )
                                        )
                                        (local.set $cellInnerRim (f64.mul (call $smoothstep (f64.sub (local.get $rimRadius) (f64.const 0.1)) (local.get $rimRadius) (local.get $rWarped)) (local.get $cellInside)))

                                        (local.set $outerSlope (call $scr (local.get $outerSlope) (local.get $cellOuter)))
                                        (local.set $rimPeak (call $scr (local.get $rimPeak) (local.get $cellRim)))
                                        (local.set $rimPeakSq (call $scr (local.get $rimPeakSq) (local.get $cellRimSq)))
                                        (local.set $insideCaldera (call $scr (local.get $insideCaldera) (local.get $cellInside)))
                                        (local.set $craterDip (call $scr (local.get $craterDip) (local.get $cellDip)))
                                        (local.set $lakeWeight (call $scr (local.get $lakeWeight) (local.get $cellLake)))
                                        (local.set $innerRimMask (call $scr (local.get $innerRimMask) (local.get $cellInnerRim)))
                                      )
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                        (local.set $dxCell (i32.add (local.get $dxCell) (i32.const 1)))
                        (br $dxLp)
                      )
                    )
                  )
                )
                (local.set $dyCell (i32.add (local.get $dyCell) (i32.const 1)))
                (br $dyLp)
              )
            )

            ;; Geothermal shelf + local detail + caldera shield/crater/lake combine.
            (local.set $shelfRaw (call $clamp (f64.mul (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 4.0)) (local.get $zeroF) (f64.const 4.0)))
            (local.set $shelfIdx (f64.floor (local.get $shelfRaw)))
            (local.set $shelfFrac (f64.sub (local.get $shelfRaw) (local.get $shelfIdx)))
            (local.set $shelfHeight
              (f64.mul
                (f64.mul
                  (f64.div (f64.add (local.get $shelfIdx) (call $smoothstep (f64.const 0.7) (f64.const 0.95) (local.get $shelfFrac))) (f64.const 4.0))
                  (local.get $amp)
                )
                (f64.const 0.24)
              )
            )
            (local.set $isGeoShelf
              (i32.and
                (i32.and (f64.lt (local.get $insideCaldera) (f64.const 0.1)) (f64.lt (local.get $rimPeak) (f64.const 0.25)))
                (f64.lt (local.get $shelfFrac) (f64.const 0.65))
              )
            )

            (local.set $detailH (local.get $zeroF))
            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $detailH
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.mul (f64.load (i32.add (i32.const 50304) (local.get $idx8))) (f64.const 0.35))
                        (f64.mul (f64.sub (f64.load (i32.add (i32.const 86272) (local.get $idx8))) (f64.const 0.3)) (f64.const 0.65))
                      )
                      (local.get $amp)
                    )
                    (f64.const 0.32)
                  )
                )
              )
            )

            (local.set $shieldBase
              (f64.add
                (f64.add (local.get $shelfHeight) (f64.mul (f64.mul (local.get $outerSlope) (local.get $amp)) (f64.const 0.42)))
                (f64.mul (f64.mul (local.get $rimPeakSq) (local.get $amp)) (f64.const 0.68))
              )
            )
            (local.set $craterFloorH
              (f64.sub
                (f64.mul (local.get $amp) (f64.const 0.07))
                (f64.mul (f64.mul (f64.const 0.14) (local.get $amp)) (local.get $craterDip))
              )
            )
            (local.set $h
              (f64.add
                (f64.add
                  (f64.add
                    (f64.add
                      (f64.mul (local.get $shieldBase) (f64.sub (local.get $oneF) (local.get $insideCaldera)))
                      (f64.mul (local.get $craterFloorH) (local.get $insideCaldera))
                    )
                    (f64.mul
                      (local.get $detailH)
                      (f64.add (f64.const 0.2) (f64.mul (f64.const 0.8) (f64.sub (local.get $oneF) (f64.mul (local.get $insideCaldera) (f64.const 0.75)))))
                    )
                  )
                  (f64.mul (local.get $riftWaterBias) (f64.sub (local.get $oneF) (local.get $outerSlope)))
                )
                (local.get $edgeLift)
              )
            )

            (local.set $lakeDepthBlend
              (f64.mul
                (local.get $lakeWeight)
                (call $nsmooth (f64.sub (local.get $lakeSurfaceH) (f64.const 2.0)) (f64.add (local.get $lakeSurfaceH) (f64.const 10.0)) (local.get $h))
              )
            )
            (local.set $targetLakeFloorH (f64.sub (local.get $lakeSurfaceH) (f64.mul (f64.const 4.0) (local.get $lakeWeight))))
            (local.set $h
              (f64.add
                (local.get $h)
                (f64.mul (f64.mul (f64.sub (local.get $targetLakeFloorH) (local.get $h)) (local.get $lakeDepthBlend)) (f64.const 0.85))
              )
            )
            (local.set $isCraterLake (i32.and (f64.gt (local.get $lakeWeight) (f64.const 0.35)) (f64.le (local.get $h) (local.get $lakeSurfaceH))))
            (local.set $rimWallMask (call $clamp (f64.add (f64.mul (local.get $rimPeak) (f64.const 1.15)) (local.get $innerRimMask)) (local.get $zeroF) (local.get $oneF)))

            (f32.store (i32.add (i32.const 14336) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if
              (i32.and
                (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65)))
              )
              (then
                (local.set $mat
                  (select
                    (local.get $idWater)
                    (select
                      (local.get $idSnow)
                      (select
                        (local.get $idRock)
                        (select
                          (local.get $idSand)
                          (local.get $idGrass)
                          (i32.and (local.get $isGeoShelf) (f64.lt (local.get $h) (local.get $sandThr)))
                        )
                        (i32.or (f64.gt (local.get $rimWallMask) (f64.const 0.32)) (f64.gt (local.get $h) (local.get $rockThr)))
                      )
                      (i32.and (f64.gt (local.get $h) (local.get $snowThr)) (f64.lt (local.get $rimWallMask) (f64.const 0.7)))
                    )
                    (i32.or (f64.le (local.get $h) (local.get $seaLevelM)) (local.get $isCraterLake))
                  )
                )
                (i32.store8
                  (i32.add (i32.const 122240) (i32.add (i32.mul (local.get $mRow) (i32.const 65)) (local.get $mCol)))
                  (local.get $mat)
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $outColLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $outRowLp)
      )
    )
    (f64.store (i32.const 4288) (local.get $minH))
    (f64.store (i32.const 4296) (local.get $maxH))
  )
)
