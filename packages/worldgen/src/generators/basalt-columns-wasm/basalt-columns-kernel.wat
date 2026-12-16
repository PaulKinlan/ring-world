;; Zero-import deterministic worldgen terrain kernel for `basalt-columns-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macroFbm)
;;   4160..4223     H0_LOCAL_FBM[16] (i32 octave start hashes for local fbm)
;;   4224..4287     H0_STACK_RIDGE[16] (i32 1-oct start hash for ridged stack field)
;;   4288..4351     H0_STACK_FBM[16] (i32 1-oct start hash for fbm stack field)
;;   4352..4367     OUT_MINMAX[2] (f64 minH, maxH)
;;   4416..4951     COL_MACRO_X[67] (f64)
;;   4960..5495     COL_LX[67] (f64)
;;   5504..6039     COL_SX[67] (f64)
;;   6048..6583     COL_COAST_WAVE[67] (f64)
;;   6592..7127     ROW_ABSU[67] (f64)
;;   7136..7671     ROW_MACRO_Y[67] (f64)
;;   7680..8215     ROW_LY[67] (f64)
;;   8224..8759     ROW_SY[67] (f64)
;;   8768..9303     WORK_X[67] (f64)
;;   9312..9847     WORK_Y[67] (f64)
;;   9856..10123    COL_SPAN_END[67] (i32 per-column same-cell end index)
;;   10128..10663   COL_HPAIR[67] (67 x 8 B: hx0:i32, hx1:i32)
;;   10672..11207   COL_TX[67] (f64 fractional X)
;;   11216..11751   COL_SX[67] (f64 tx - 1.0)
;;   12032..47943   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 12032..29987 in-place)
;;   48000..83911   BUF_B[4489] (f64 stackRidge -> detailFbm)
;;   83968..119879  BUF_C[4489] (f64 stackFbm -> stackField)
;;   119936..124160 OUT_MAT[4225] (u8 65x65 material IDs)
;;   124176..124711 COL_U[67] (f64 fade(tx))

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

  (func $smoothstep2 (param $e0 v128) (param $e1 v128) (param $x v128) (result v128)
    (local $t v128)
    (local.set $t
      (f64x2.min
        (f64x2.max
          (f64x2.div (f64x2.sub (local.get $x) (local.get $e0)) (f64x2.sub (local.get $e1) (local.get $e0)))
          (f64x2.splat (f64.const 0.0))
        )
        (f64x2.splat (f64.const 1.0))
      )
    )
    (f64x2.mul
      (f64x2.mul (local.get $t) (local.get $t))
      (f64x2.sub (f64x2.splat (f64.const 3.0)) (f64x2.mul (f64x2.splat (f64.const 2.0)) (local.get $t)))
    )
  )

  (func $wrapPeriod (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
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

  ;; Separable 67x67 fbm2 / ridged2 evaluator with cell-span grouping and fixed-width 128-bit SIMD.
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
    (local $sx f64)
    (local $u f64)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $outRowBase i32)
    (local $outAddr i32)
    (local $h64 i64)
    (local $prevH64 i64)
    (local $spanEnd i32)
    (local $pairLimit i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00 f64)
    (local $gx10 f64)
    (local $gx01 f64)
    (local $gx11 f64)
    (local $gy00ty f64)
    (local $gy10ty f64)
    (local $gy01sy f64)
    (local $gy11sy f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $term f64)
    (local $ampVec v128)
    (local $zeroVec v128)
    (local $posOneVec v128)
    (local $negOneVec v128)
    (local $twoVec v128)
    (local $yMixVec v128)
    (local $vVec v128)
    (local $gIdxVec v128)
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
    (local $termVec v128)
    (local $normVec v128)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (f64.store
          (i32.add (i32.const 8768) (local.get $c8))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 9312) (local.get $c8))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (local.get $c8))) (f64.const 0.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $zeroVec (f64x2.splat (f64.const 0.0)))
    (local.set $posOneVec (f64x2.splat (f64.const 1.0)))
    (local.set $negOneVec (f64x2.splat (f64.const -1.0)))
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
            (local.set $x (f64.load (i32.add (i32.const 8768) (local.get $c8))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (i32.store (i32.add (i32.const 10128) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store (i32.add (i32.const 10132) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store (i32.add (i32.const 10672) (local.get $c8)) (local.get $tx))
            (f64.store (i32.add (i32.const 11216) (local.get $c8)) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store (i32.add (i32.const 124176) (local.get $c8)) (call $fade (local.get $tx)))
            (f64.store (i32.add (i32.const 8768) (local.get $c8)) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $spanEnd (i32.const 67))
        (i32.store (i32.add (i32.const 9856) (i32.const 264)) (local.get $spanEnd))
        (local.set $prevH64 (i64.load (i32.add (i32.const 10128) (i32.const 528))))
        (local.set $col (i32.const 65))
        (block $spanScanDone
          (loop $spanScanLp
            (br_if $spanScanDone (i32.lt_s (local.get $col) (i32.const 0)))
            (local.set $h64 (i64.load (i32.add (i32.const 10128) (i32.shl (local.get $col) (i32.const 3)))))
            (if (i64.ne (local.get $h64) (local.get $prevH64))
              (then
                (local.set $spanEnd (i32.add (local.get $col) (i32.const 1)))
                (local.set $prevH64 (local.get $h64))
              )
            )
            (i32.store (i32.add (i32.const 9856) (i32.shl (local.get $col) (i32.const 2))) (local.get $spanEnd))
            (local.set $col (i32.add (local.get $col) (i32.const -1)))
            (br $spanScanLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 9312) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store (i32.add (i32.const 9312) (i32.shl (local.get $row) (i32.const 3))) (f64.mul (local.get $y) (f64.const 2.0)))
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
                (local.set $spanEnd (i32.load (i32.add (i32.const 9856) (i32.shl (local.get $col) (i32.const 2)))))
                (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $gIdxVec (call $hash4GradMix (i32.add (i32.const 10128) (local.get $c8)) (local.get $yMixVec)))
                (local.set $i00 (i32x4.extract_lane 0 (local.get $gIdxVec)))
                (local.set $i10 (i32x4.extract_lane 1 (local.get $gIdxVec)))
                (local.set $i01 (i32x4.extract_lane 2 (local.get $gIdxVec)))
                (local.set $i11 (i32x4.extract_lane 3 (local.get $gIdxVec)))

                (local.set $gx00 (f64.load (local.get $i00)))
                (local.set $gy00ty (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i00))) (local.get $ty)))
                (local.set $gx10 (f64.load (local.get $i10)))
                (local.set $gy10ty (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i10))) (local.get $ty)))
                (local.set $gx01 (f64.load (local.get $i01)))
                (local.set $gy01sy (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i01))) (local.get $sy)))
                (local.set $gx11 (f64.load (local.get $i11)))
                (local.set $gy11sy (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i11))) (local.get $sy)))

                (local.set $pairLimit (i32.sub (local.get $spanEnd) (i32.const 1)))
                (if (i32.lt_s (local.get $col) (local.get $pairLimit))
                  (then
                    (local.set $gx00v (f64x2.splat (local.get $gx00)))
                    (local.set $gy00tyV (f64x2.splat (local.get $gy00ty)))
                    (local.set $gx10v (f64x2.splat (local.get $gx10)))
                    (local.set $gy10tyV (f64x2.splat (local.get $gy10ty)))
                    (local.set $gx01v (f64x2.splat (local.get $gx01)))
                    (local.set $gy01syV (f64x2.splat (local.get $gy01sy)))
                    (local.set $gx11v (f64x2.splat (local.get $gx11)))
                    (local.set $gy11syV (f64x2.splat (local.get $gy11sy)))
                    (block $pairDone
                      (loop $pairLp
                        (br_if $pairDone (i32.ge_s (local.get $col) (local.get $pairLimit)))
                        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                        (local.set $txVec (v128.load align=8 (i32.add (i32.const 10672) (local.get $c8))))
                        (local.set $sxVec (v128.load align=8 (i32.add (i32.const 11216) (local.get $c8))))
                        (local.set $uVec (v128.load align=8 (i32.add (i32.const 124176) (local.get $c8))))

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
                        (local.set $termVec (f64x2.mul (local.get $ampVec) (local.get $nVec)))
                        (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
                        (if (i32.eqz (local.get $o))
                          (then (v128.store align=8 (local.get $outAddr) (f64x2.add (local.get $zeroVec) (local.get $termVec))))
                          (else (v128.store align=8 (local.get $outAddr) (f64x2.add (v128.load align=8 (local.get $outAddr)) (local.get $termVec))))
                        )
                        (local.set $col (i32.add (local.get $col) (i32.const 2)))
                        (br $pairLp)
                      )
                    )
                  )
                )

                (if (i32.lt_s (local.get $col) (local.get $spanEnd))
                  (then
                    (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $tx (f64.load (i32.add (i32.const 10672) (local.get $c8))))
                    (local.set $sx (f64.load (i32.add (i32.const 11216) (local.get $c8))))
                    (local.set $u (f64.load (i32.add (i32.const 124176) (local.get $c8))))
                    (local.set $d00v
                      (f64x2.add
                        (f64x2.mul
                          (f64x2.replace_lane 1 (f64x2.splat (local.get $gx00)) (local.get $gx01))
                          (f64x2.splat (local.get $tx))
                        )
                        (f64x2.replace_lane 1 (f64x2.splat (local.get $gy00ty)) (local.get $gy01sy))
                      )
                    )
                    (local.set $d10v
                      (f64x2.add
                        (f64x2.mul
                          (f64x2.replace_lane 1 (f64x2.splat (local.get $gx10)) (local.get $gx11))
                          (f64x2.splat (local.get $sx))
                        )
                        (f64x2.replace_lane 1 (f64x2.splat (local.get $gy10ty)) (local.get $gy11sy))
                      )
                    )
                    (local.set $av
                      (f64x2.add
                        (local.get $d00v)
                        (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $d10v) (local.get $d00v)))
                      )
                    )
                    (local.set $a (f64x2.extract_lane 0 (local.get $av)))
                    (local.set $b (f64x2.extract_lane 1 (local.get $av)))
                    (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
                    (if (local.get $isRidged)
                      (then
                        (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                        (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
                      )
                    )
                    (local.set $term (f64.mul (local.get $amp) (local.get $n)))
                    (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
                    (if (i32.eqz (local.get $o))
                      (then (f64.store (local.get $outAddr) (f64.add (f64.const 0.0) (local.get $term))))
                      (else (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $term))))
                    )
                    (local.set $col (i32.add (local.get $col) (i32.const 1)))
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

    ;; Vectorized f64x2 normalization across 4488 samples + 1 trailing sample.
    (local.set $normVec (f64x2.splat (local.get $norm)))
    (local.set $col (i32.const 0))
    (block $normPairDone
      (loop $normPairLp
        (br_if $normPairDone (i32.ge_s (local.get $col) (i32.const 4488)))
        (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
        (v128.store align=8
          (local.get $outAddr)
          (f64x2.min
            (f64x2.max
              (f64x2.div (v128.load align=8 (local.get $outAddr)) (local.get $normVec))
              (local.get $negOneVec)
            )
            (local.get $posOneVec)
          )
        )
        (local.set $col (i32.add (local.get $col) (i32.const 2)))
        (br $normPairLp)
      )
    )
    (local.set $outAddr (i32.add (local.get $outBase) (i32.const 35904)))
    (f64.store
      (local.get $outAddr)
      (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0))
    )
  )

  (func $classifyBasaltMat
    (param $h f64)
    (param $stackMask f64)
    (param $cliffMask f64)
    (param $plateauMask f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idRock i32)
    (param $idSand i32)
    (param $idGrass i32)
    (result i32)
    (select
      (local.get $idWater)
      (select
        (local.get $idRock)
        (select
          (local.get $idSand)
          (select
            (local.get $idGrass)
            (local.get $idRock)
            (f64.gt (local.get $plateauMask) (f64.const 0.45))
          )
          (i32.and (f64.lt (local.get $h) (f64.const 3.2)) (f64.lt (local.get $plateauMask) (f64.const 0.2)))
        )
        (i32.or (f64.gt (local.get $stackMask) (f64.const 0.22)) (f64.gt (local.get $cliffMask) (f64.const 0.24)))
      )
      (f64.le (local.get $h) (local.get $seaLevelM))
    )
  )

  ;; Evaluates a 2-lane basalt tile pixel batch -> (h, stackMask, cliffMask, plateauMask) with 0-ULP parity.
  (func $evalBasaltH2
    (param $macroFbm v128)
    (param $coastWaveCol v128)
    (param $detailH v128)
    (param $stackField v128)
    (param $absUV v128)
    (param $ampV v128)
    (param $coveBaseDepthV v128)
    (result v128 v128 v128 v128)

    (local $zero v128)
    (local $one v128)
    (local $half v128)
    (local $landCoord v128)
    (local $rawCliff v128)
    (local $scaled v128)
    (local $tier v128)
    (local $steppedCliff v128)
    (local $plateauMask v128)
    (local $offshoreBelt v128)
    (local $stackMask v128)
    (local $stackH v128)
    (local $seaMask v128)
    (local $coveDepthH v128)
    (local $headlandH v128)
    (local $baseH v128)

    (local.set $zero (f64x2.splat (f64.const 0.0)))
    (local.set $one (f64x2.splat (f64.const 1.0)))
    (local.set $half (f64x2.splat (f64.const 0.5)))

    (local.set $landCoord
      (f64x2.sub
        (local.get $absUV)
        (f64x2.add
          (f64x2.splat (f64.const 0.34))
          (f64x2.add (local.get $coastWaveCol) (f64x2.mul (local.get $macroFbm) (f64x2.splat (f64.const 0.22))))
        )
      )
    )
    (local.set $rawCliff (call $smoothstep2 (f64x2.splat (f64.const -0.04)) (f64x2.splat (f64.const 0.36)) (local.get $landCoord)))
    (local.set $scaled
      (f64x2.mul
        (f64x2.min (f64x2.max (local.get $rawCliff) (local.get $zero)) (local.get $one))
        (f64x2.splat (f64.const 4.0))
      )
    )
    (local.set $tier (f64x2.floor (local.get $scaled)))
    (local.set $steppedCliff
      (f64x2.mul
        (f64x2.add
          (local.get $tier)
          (call $smoothstep2 (f64x2.splat (f64.const 0.16)) (f64x2.splat (f64.const 0.84)) (f64x2.sub (local.get $scaled) (local.get $tier)))
        )
        (f64x2.splat (f64.const 0.25))
      )
    )
    (local.set $plateauMask (call $smoothstep2 (f64x2.splat (f64.const 0.32)) (f64x2.splat (f64.const 0.52)) (local.get $landCoord)))

    (local.set $offshoreBelt
      (f64x2.mul
        (call $smoothstep2 (f64x2.splat (f64.const -0.28)) (f64x2.splat (f64.const -0.06)) (local.get $landCoord))
        (f64x2.sub (local.get $one) (call $smoothstep2 (f64x2.splat (f64.const 0.02)) (f64x2.splat (f64.const 0.16)) (local.get $landCoord)))
      )
    )
    (local.set $stackMask
      (f64x2.mul
        (call $smoothstep2 (f64x2.splat (f64.const 0.56)) (f64x2.splat (f64.const 0.86)) (local.get $stackField))
        (local.get $offshoreBelt)
      )
    )
    (local.set $stackH
      (f64x2.mul
        (f64x2.mul (local.get $stackMask) (f64x2.add (f64x2.splat (f64.const 0.28)) (f64x2.mul (f64x2.splat (f64.const 0.16)) (local.get $stackMask))))
        (local.get $ampV)
      )
    )
    (local.set $seaMask (f64x2.sub (local.get $one) (call $smoothstep2 (f64x2.splat (f64.const -0.08)) (f64x2.splat (f64.const 0.02)) (local.get $landCoord))))
    (local.set $coveDepthH
      (f64x2.add
        (f64x2.mul (local.get $coveBaseDepthV) (f64x2.add (f64x2.splat (f64.const 0.45)) (f64x2.mul (f64x2.splat (f64.const 0.55)) (local.get $seaMask))))
        (f64x2.mul (local.get $detailH) (f64x2.splat (f64.const 0.25)))
      )
    )
    (local.set $headlandH
      (f64x2.add
        (f64x2.mul
          (f64x2.add
            (f64x2.add (f64x2.splat (f64.const 0.02)) (f64x2.mul (local.get $steppedCliff) (f64x2.splat (f64.const 0.68))))
            (f64x2.mul
              (local.get $plateauMask)
              (f64x2.add
                (f64x2.splat (f64.const 0.14))
                (f64x2.mul (f64x2.splat (f64.const 0.12)) (f64x2.add (f64x2.mul (local.get $macroFbm) (local.get $half)) (local.get $half)))
              )
            )
          )
          (local.get $ampV)
        )
        (local.get $detailH)
      )
    )
    (local.set $baseH
      (f64x2.add
        (f64x2.mul (local.get $headlandH) (f64x2.sub (local.get $one) (local.get $seaMask)))
        (f64x2.mul (local.get $coveDepthH) (local.get $seaMask))
      )
    )
    (f64x2.add
      (local.get $baseH)
      (f64x2.mul (local.get $stackMask) (f64x2.max (local.get $zero) (f64x2.sub (local.get $stackH) (local.get $baseH))))
    )
    (local.get $stackMask)
    (f64x2.mul (local.get $rawCliff) (f64x2.sub (local.get $one) (f64x2.mul (local.get $plateauMask) (f64x2.splat (f64.const 0.85)))))
    (local.get $plateauMask)
  )

  ;; Evaluates a complete 67x67 basalt-columns-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalBasaltColumnsTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $stackPeriod f64)
    (param $stackScaleU f64)
    (param $coveBaseDepth f64)
    (param $builderFirstPeriodX f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localFirstPeriodX f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idRock i32)
    (param $idSand i32)
    (param $idGrass i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $idx8 i32)
    (local $r8 i32)
    (local $c8 i32)
    (local $mRow i32)
    (local $matRowValid i32)
    (local $matRowBase i32)
    (local $hasLocal i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $h f64)
    (local $zeroV v128)
    (local $c05V v128)
    (local $c058V v128)
    (local $c042V v128)
    (local $c035V v128)
    (local $ampV v128)
    (local $coveBaseDepthV v128)
    (local $detailScaleV v128)
    (local $defaultStackV v128)
    (local $absUV v128)
    (local $detailV v128)
    (local $stackFieldV v128)
    (local $hV v128)
    (local $smV v128)
    (local $cmV v128)
    (local $pmV v128)
    (local $minHV v128)
    (local $maxHV v128)

    ;; Precompute per-row coords.
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $r8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (f64.store (i32.add (i32.const 6592) (local.get $r8)) (f64.abs (local.get $uNorm)))
        (f64.store (i32.add (i32.const 7136) (local.get $r8)) (f64.mul (local.get $uNorm) (f64.const 2.2)))
        (f64.store (i32.add (i32.const 7680) (local.get $r8)) (f64.mul (local.get $uM) (f64.const 0.000244140625)))
        (f64.store (i32.add (i32.const 8224) (local.get $r8)) (f64.mul (local.get $uM) (local.get $stackScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Evaluate macroFbm -> BUF_A.
    (call $accumField (i32.const 4096) (i32.const 4416) (i32.const 7136) (i32.const 12032) (local.get $builderFirstPeriodX) (local.get $builderGain) (local.get $builderOct) (i32.const 0))

    ;; If localOct > 0, evaluate stackRidge -> BUF_B, stackFbm -> BUF_C, collapse stackField -> BUF_C (f64x2), then detailFbm -> BUF_B.
    (local.set $hasLocal (i32.gt_s (local.get $localOct) (i32.const 0)))
    (local.set $c05V (f64x2.splat (f64.const 0.5)))
    (if (local.get $hasLocal)
      (then
        (call $accumField (i32.const 4224) (i32.const 5504) (i32.const 8224) (i32.const 48000) (local.get $stackPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
        (call $accumField (i32.const 4288) (i32.const 5504) (i32.const 8224) (i32.const 83968) (local.get $stackPeriod) (f64.const 0.5) (i32.const 1) (i32.const 0))
        (local.set $c058V (f64x2.splat (f64.const 0.58)))
        (local.set $c042V (f64x2.splat (f64.const 0.42)))
        (local.set $idx (i32.const 0))
        (block $stkDone
          (loop $stkLp
            (br_if $stkDone (i32.ge_s (local.get $idx) (i32.const 4488)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (v128.store align=8
              (i32.add (i32.const 83968) (local.get $idx8))
              (f64x2.add
                (f64x2.mul (v128.load align=8 (i32.add (i32.const 48000) (local.get $idx8))) (local.get $c058V))
                (f64x2.mul
                  (f64x2.add (f64x2.mul (v128.load align=8 (i32.add (i32.const 83968) (local.get $idx8))) (local.get $c05V)) (local.get $c05V))
                  (local.get $c042V)
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
            (br $stkLp)
          )
        )
        (f64.store
          (i32.const 119872) ;; 83968 + 4488*8
          (f64.add
            (f64.mul (f64.load (i32.const 83904)) (f64.const 0.58)) ;; 48000 + 4488*8
            (f64.mul (f64.add (f64.mul (f64.load (i32.const 119872)) (f64.const 0.5)) (f64.const 0.5)) (f64.const 0.42))
          )
        )
        (call $accumField (i32.const 4160) (i32.const 4960) (i32.const 7680) (i32.const 48000) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 0))
      )
    )

    ;; Final combine, in-place f32 height write, minH/maxH tracking, and 65x65 material classification.
    (local.set $zeroV (f64x2.splat (f64.const 0.0)))
    (local.set $ampV (f64x2.splat (local.get $amp)))
    (local.set $coveBaseDepthV (f64x2.splat (local.get $coveBaseDepth)))
    (local.set $detailScaleV (f64x2.splat (f64.const 0.035)))
    (local.set $defaultStackV (f64x2.splat (f64.const 0.35)))
    (local.set $minHV (f64x2.splat (f64.const inf)))
    (local.set $maxHV (f64x2.splat (f64.const -inf)))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $absUV (v128.load64_splat align=8 (i32.add (i32.const 6592) (i32.shl (local.get $row) (i32.const 3)))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $matRowValid (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65))))
        (local.set $matRowBase (i32.add (i32.const 119936) (i32.mul (local.get $mRow) (i32.const 65))))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 66)))
            (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $detailV (local.get $zeroV))
            (local.set $stackFieldV (local.get $defaultStackV))
            (if (local.get $hasLocal)
              (then
                (local.set $detailV
                  (f64x2.mul
                    (f64x2.mul (v128.load align=8 (i32.add (i32.const 48000) (local.get $idx8))) (local.get $ampV))
                    (local.get $detailScaleV)
                  )
                )
                (local.set $stackFieldV (v128.load align=8 (i32.add (i32.const 83968) (local.get $idx8))))
              )
            )
            (call $evalBasaltH2
              (v128.load align=8 (i32.add (i32.const 12032) (local.get $idx8)))
              (v128.load align=8 (i32.add (i32.const 6048) (local.get $c8)))
              (local.get $detailV)
              (local.get $stackFieldV)
              (local.get $absUV)
              (local.get $ampV)
              (local.get $coveBaseDepthV)
            )
            (local.set $pmV)
            (local.set $cmV)
            (local.set $smV)
            (local.set $hV)

            (v128.store64_lane align=4 0
              (i32.add (i32.const 12032) (i32.shl (local.get $idx) (i32.const 2)))
              (f32x4.demote_f64x2_zero (local.get $hV))
            )
            (local.set $minHV (f64x2.min (local.get $minHV) (local.get $hV)))
            (local.set $maxHV (f64x2.max (local.get $maxHV) (local.get $hV)))

            (if (local.get $matRowValid)
              (then
                (if (i32.gt_s (local.get $col) (i32.const 0))
                  (then
                    (i32.store8
                      (i32.add (local.get $matRowBase) (i32.sub (local.get $col) (i32.const 1)))
                      (call $classifyBasaltMat
                        (f64x2.extract_lane 0 (local.get $hV))
                        (f64x2.extract_lane 0 (local.get $smV))
                        (f64x2.extract_lane 0 (local.get $cmV))
                        (f64x2.extract_lane 0 (local.get $pmV))
                        (local.get $seaLevelM) (local.get $idWater) (local.get $idRock) (local.get $idSand) (local.get $idGrass)
                      )
                    )
                  )
                )
                (i32.store8
                  (i32.add (local.get $matRowBase) (local.get $col))
                  (call $classifyBasaltMat
                    (f64x2.extract_lane 1 (local.get $hV))
                    (f64x2.extract_lane 1 (local.get $smV))
                    (f64x2.extract_lane 1 (local.get $cmV))
                    (f64x2.extract_lane 1 (local.get $pmV))
                    (local.get $seaLevelM) (local.get $idWater) (local.get $idRock) (local.get $idSand) (local.get $idGrass)
                  )
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
            (local.set $col (i32.add (local.get $col) (i32.const 2)))
            (br $outColLp)
          )
        )

        ;; Trailing column col = 66 (border halo sample).
        (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $detailV (local.get $zeroV))
        (local.set $stackFieldV (local.get $defaultStackV))
        (if (local.get $hasLocal)
          (then
            (local.set $detailV
              (f64x2.splat (f64.mul (f64.mul (f64.load (i32.add (i32.const 48000) (local.get $idx8))) (local.get $amp)) (f64.const 0.035)))
            )
            (local.set $stackFieldV (v128.load64_splat align=8 (i32.add (i32.const 83968) (local.get $idx8))))
          )
        )
        (call $evalBasaltH2
          (v128.load64_splat align=8 (i32.add (i32.const 12032) (local.get $idx8)))
          (v128.load64_splat align=8 (i32.const 6576)) ;; 6048 + 66*8
          (local.get $detailV)
          (local.get $stackFieldV)
          (local.get $absUV)
          (local.get $ampV)
          (local.get $coveBaseDepthV)
        )
        (drop)
        (drop)
        (drop)
        (local.set $h (f64x2.extract_lane 0))
        (f32.store (i32.add (i32.const 12032) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
        (local.set $minHV (f64x2.min (local.get $minHV) (f64x2.splat (local.get $h))))
        (local.set $maxHV (f64x2.max (local.get $maxHV) (f64x2.splat (local.get $h))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $outRowLp)
      )
    )
    (f64.store (i32.const 4352) (f64.min (f64x2.extract_lane 0 (local.get $minHV)) (f64x2.extract_lane 1 (local.get $minHV))))
    (f64.store (i32.const 4360) (f64.max (f64x2.extract_lane 0 (local.get $maxHV)) (f64x2.extract_lane 1 (local.get $maxHV))))
  )
)
