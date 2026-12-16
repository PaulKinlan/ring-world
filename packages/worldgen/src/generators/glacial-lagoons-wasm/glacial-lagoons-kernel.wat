;; Zero-import deterministic worldgen terrain kernel for `glacial-lagoons-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223     H0_LOCAL[16] (i32 octave start hashes for local gravel ripple field)
;;   4224..4287     H0_BROAD[16] (i32 octave start hash for broad moraine fbm field)
;;   4288..4351     H0_RIDGE[16] (i32 octave start hash for ridged moraine field)
;;   4352..4367     OUT_MINMAX[2] (f64 minH, maxH)
;;   4416..4951     COL_MACRO_X[67] (f64)
;;   4960..5495     COL_LX[67] (f64)
;;   5504..6039     COL_MX[67] (f64)
;;   6048..6583     COL_CENTER_WAVE[67] (f64)
;;   6592..7127     COL_POCKET_BASE[67] (f64)
;;   7136..7671     COL_BREACH_COS[67] (f64)
;;   7680..8215     ROW_MACROY[67] (f64)
;;   8224..8759     ROW_LY[67] (f64)
;;   8768..9303     ROW_MY[67] (f64)
;;   9312..9847     WORK_X[67] (f64 wrapped column coords per octave)
;;   9856..10391    WORK_Y[67] (f64 row coords per octave)
;;   10400..10667   COL_SPAN_END[67] (i32 per-column same-cell end index)
;;   10672..11207   COL_HPAIR[67] (67 x 8 B: hx0:i32, hx1:i32)
;;   11216..11751   COL_TX[67] (f64 fractional X)
;;   11760..12295   COL_SX[67] (f64 tx - 1.0)
;;   12544..48455   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 12544..30499 in-place)
;;   48512..84423   BUF_B[4489] (f64 gravelRipple)
;;   84480..120391  BUF_C[4489] (f64 ridgeField)
;;   120448..124672 OUT_MAT[4225] (u8 65x65 material IDs)
;;   124688..125223 COL_U[67] (f64 fade(tx))
;;   125232..125767 COL_FPAIR[67] (67 x 8 B: fxI:i32, x1I:i32)
;;   125776..126311 ROW_BROAD[67] (f64 per-row broad moraine field)

(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f))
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

  (func $smoothstep2 (param $e0 f64) (param $e1 f64) (param $x v128) (result v128)
    (local $t v128)
    (local.set $t
      (f64x2.min
        (f64x2.max
          (f64x2.div
            (f64x2.sub (local.get $x) (f64x2.splat (local.get $e0)))
            (f64x2.splat (f64.sub (local.get $e1) (local.get $e0)))
          )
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

  ;; Evaluates a 67-sample Perlin row at coordinate $y using cell-span grouping + i32x4 hashing + f64x2 pair streams.
  (func $evalNoiseRow
    (param $outRowBase i32)
    (param $y f64)
    (param $amp f64)
    (param $isRidged i32)
    (param $addMode i32)

    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $yMixVec v128)
    (local $col i32)
    (local $c8 i32)
    (local $spanEnd i32)
    (local $pairLimit i32)
    (local $outAddr i32)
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
    (local $tx f64)
    (local $sx f64)
    (local $u f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $posOneVec v128)
    (local $twoVec v128)
    (local $vVec v128)
    (local $ampVec v128)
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

    (local.set $fy (f64.floor (local.get $y)))
    (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
    (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
    (local.set $v (call $fade (local.get $ty)))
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
    (local.set $posOneVec (f64x2.splat (f64.const 1.0)))
    (local.set $twoVec (f64x2.splat (f64.const 2.0)))
    (local.set $vVec (f64x2.splat (local.get $v)))
    (local.set $ampVec (f64x2.splat (local.get $amp)))

    (local.set $col (i32.const 0))
    (block $colDone
      (loop $colLp
        (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $spanEnd (i32.load (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 2)))))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (local.set $gIdxVec (call $hash4GradMix (i32.add (i32.const 10672) (local.get $c8)) (local.get $yMixVec)))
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
                (local.set $txVec (v128.load align=8 (i32.add (i32.const 11216) (local.get $c8))))
                (local.set $sxVec (v128.load align=8 (i32.add (i32.const 11760) (local.get $c8))))
                (local.set $uVec (v128.load align=8 (i32.add (i32.const 124688) (local.get $c8))))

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
                (if (local.get $addMode)
                  (then (v128.store align=8 (local.get $outAddr) (f64x2.add (v128.load align=8 (local.get $outAddr)) (local.get $nVec))))
                  (else (v128.store align=8 (local.get $outAddr) (local.get $nVec)))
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
            (local.set $tx (f64.load (i32.add (i32.const 11216) (local.get $c8))))
            (local.set $sx (f64.load (i32.add (i32.const 11760) (local.get $c8))))
            (local.set $u (f64.load (i32.add (i32.const 124688) (local.get $c8))))
            (local.set $a
              (f64.add
                (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00ty))
                (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10ty)) (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00ty))))
              )
            )
            (local.set $b
              (f64.add
                (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01sy))
                (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11sy)) (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01sy))))
              )
            )
            (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
            (if (local.get $isRidged)
              (then
                (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
              )
            )
            (local.set $n (f64.mul (local.get $amp) (local.get $n)))
            (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
            (if (local.get $addMode)
              (then (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $n))))
              (else (f64.store (local.get $outAddr) (local.get $n)))
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
          )
        )
        (br $colLp)
      )
    )
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator leaving COL_FPAIR/COL_TX/COL_SX/COL_U/COL_SPAN_END ready for reuse.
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
    (local $fxI i32)
    (local $x1I i32)
    (local $y f64)
    (local $f64Pair i64)
    (local $prevF64Pair i64)
    (local $spanEnd i32)
    (local $outAddr i32)
    (local $normVec v128)
    (local $negOneVec v128)
    (local $posOneVec v128)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (f64.store
          (i32.add (i32.const 9312) (local.get $c8))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 9856) (local.get $c8))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (local.get $c8))) (f64.const 0.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $norm (f64.const 0.0))
    (local.set $amp (f64.const 1.0))
    (local.set $o (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $o) (local.get $octCount)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $o) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x (f64.load (i32.add (i32.const 9312) (local.get $c8))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $fxI (call $toI32 (local.get $fx)))
            (local.set $x1I (call $toI32 (local.get $x1)))
            (i32.store (i32.add (i32.const 125232) (local.get $c8)) (local.get $fxI))
            (i32.store (i32.add (i32.const 125236) (local.get $c8)) (local.get $x1I))
            (i32.store (i32.add (i32.const 10672) (local.get $c8)) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store (i32.add (i32.const 10676) (local.get $c8)) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store (i32.add (i32.const 11216) (local.get $c8)) (local.get $tx))
            (f64.store (i32.add (i32.const 11760) (local.get $c8)) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store (i32.add (i32.const 124688) (local.get $c8)) (call $fade (local.get $tx)))
            (f64.store (i32.add (i32.const 9312) (local.get $c8)) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $spanEnd (i32.const 67))
        (i32.store (i32.add (i32.const 10400) (i32.const 264)) (local.get $spanEnd))
        (local.set $prevF64Pair (i64.load (i32.add (i32.const 125232) (i32.const 528))))
        (local.set $col (i32.const 65))
        (block $spanScanDone
          (loop $spanScanLp
            (br_if $spanScanDone (i32.lt_s (local.get $col) (i32.const 0)))
            (local.set $f64Pair (i64.load (i32.add (i32.const 125232) (i32.shl (local.get $col) (i32.const 3)))))
            (if (i64.ne (local.get $f64Pair) (local.get $prevF64Pair))
              (then
                (local.set $spanEnd (i32.add (local.get $col) (i32.const 1)))
                (local.set $prevF64Pair (local.get $f64Pair))
              )
            )
            (i32.store (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 2))) (local.get $spanEnd))
            (local.set $col (i32.add (local.get $col) (i32.const -1)))
            (br $spanScanLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 9856) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store (i32.add (i32.const 9856) (i32.shl (local.get $row) (i32.const 3))) (f64.mul (local.get $y) (f64.const 2.0)))
            (call $evalNoiseRow
              (i32.add (local.get $outBase) (i32.shl (i32.mul (local.get $row) (i32.const 67)) (i32.const 3)))
              (local.get $y)
              (local.get $amp)
              (local.get $isRidged)
              (i32.ne (local.get $o) (i32.const 0))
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
    (local.set $negOneVec (f64x2.splat (f64.const -1.0)))
    (local.set $posOneVec (f64x2.splat (f64.const 1.0)))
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
    (f64.store (local.get $outAddr) (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0)))
  )

  (func $classifyLagoonsMat
    (param $h f64)
    (param $spitMask f64)
    (param $glacierIceMask f64)
    (param $moraineMask f64)
    (param $seaLevelM f64)
    (param $snowHThr f64)
    (param $rockHThr f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idSnow i32)
    (param $idRock i32)
    (param $idGrass i32)
    (result i32)
    (select
      (local.get $idWater)
      (select
        (local.get $idSand)
        (select
          (local.get $idSnow)
          (select
            (local.get $idRock)
            (local.get $idGrass)
            (i32.or (f64.gt (local.get $moraineMask) (f64.const 0.25)) (f64.gt (local.get $h) (local.get $rockHThr)))
          )
          (i32.or (f64.gt (local.get $glacierIceMask) (f64.const 0.32)) (f64.gt (local.get $h) (local.get $snowHThr)))
        )
        (i32.and (f64.gt (local.get $spitMask) (f64.const 0.32)) (f64.lt (local.get $h) (f64.const 14.0)))
      )
      (f64.le (local.get $h) (local.get $seaLevelM))
    )
  )

  ;; Evaluates a complete 67x67 glacial-lagoons-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalGlacialLagoonsTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $morainePeriod f64)
    (param $moraineScaleU f64)
    (param $baseLagoonBedH f64)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idSnow i32)
    (param $idRock i32)
    (param $idGrass i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $row8 i32)
    (local $col8 i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mRowOff i32)
    (local $matRowValid i32)
    (local $hasLocal i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $h0Broad i32)
    (local $snowHThr f64)
    (local $rockHThr f64)
    (local $h f64)
    (local $zeroV v128)
    (local $oneV v128)
    (local $negOneV v128)
    (local $halfV v128)
    (local $defaultMoraineV v128)
    (local $defaultRidgeV v128)
    (local $ampV v128)
    (local $baseLagoonBedHV v128)
    (local $detailScaleV v128)
    (local $uNormV v128)
    (local $macroV v128)
    (local $absUV v128)
    (local $pocketWaveV v128)
    (local $spitMaskV v128)
    (local $lagoonMaskV v128)
    (local $moraineMaskV v128)
    (local $gravelV v128)
    (local $moraineFieldV v128)
    (local $ridgeV v128)
    (local $broadFbmV v128)
    (local $coastHV v128)
    (local $hV v128)
    (local $iceMaskV v128)
    (local $minHV v128)
    (local $maxHV v128)

    (local.set $row (i32.const 0))
    (block $prepYDone
      (loop $prepYLp
        (br_if $prepYDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (f64.store (i32.add (i32.const 7680) (local.get $row8)) (f64.mul (local.get $uNorm) (f64.const 2.0)))
        (f64.store (i32.add (i32.const 8224) (local.get $row8)) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (f64.store (i32.add (i32.const 8768) (local.get $row8)) (f64.mul (local.get $uM) (local.get $moraineScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $prepYLp)
      )
    )

    ;; BUF_A@12544: macroFbm
    (call $accumField (i32.const 4096) (i32.const 4416) (i32.const 7680) (i32.const 12544)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    ;; BUF_B@48512: gravel fbm2, BUF_C@84480: moraine ridged2 (leaves COL_FPAIR/SPAN_END/TX/SX/U set for colMx!)
    (local.set $hasLocal (i32.gt_s (local.get $localOct) (i32.const 0)))
    (local.set $h0Broad (i32.load (i32.const 4224)))
    (if (local.get $hasLocal)
      (then
        (call $accumField (i32.const 4160) (i32.const 4960) (i32.const 8224) (i32.const 48512)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4288) (i32.const 5504) (i32.const 8768) (i32.const 84480)
          (local.get $morainePeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))

        (local.set $col (i32.const 0))
        (block $rehashDone
          (loop $rehashLp
            (br_if $rehashDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (i32.store (i32.add (i32.const 10672) (local.get $col8)) (call $hashLane (local.get $h0Broad) (i32.load (i32.add (i32.const 125232) (local.get $col8)))))
            (i32.store (i32.add (i32.const 10676) (local.get $col8)) (call $hashLane (local.get $h0Broad) (i32.load (i32.add (i32.const 125236) (local.get $col8)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $rehashLp)
          )
        )
      )
    )

    (local.set $zeroV (f64x2.splat (f64.const 0.0)))
    (local.set $oneV (f64x2.splat (f64.const 1.0)))
    (local.set $negOneV (f64x2.splat (f64.const -1.0)))
    (local.set $halfV (f64x2.splat (f64.const 0.5)))
    (local.set $defaultMoraineV (f64x2.splat (f64.const 0.4)))
    (local.set $defaultRidgeV (f64x2.splat (f64.const 0.35)))
    (local.set $ampV (f64x2.splat (local.get $amp)))
    (local.set $baseLagoonBedHV (f64x2.splat (local.get $baseLagoonBedH)))
    (local.set $detailScaleV (f64x2.splat (f64.const 0.014)))
    (local.set $snowHThr (f64.mul (local.get $amp) (f64.const 0.42)))
    (local.set $rockHThr (f64.mul (local.get $amp) (f64.const 0.16)))
    (local.set $minHV (f64x2.splat (f64.const inf)))
    (local.set $maxHV (f64x2.splat (f64.const -inf)))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowsDone
      (loop $rowsLp
        (br_if $rowsDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $uNormV (f64x2.splat (local.get $uNorm)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $matRowValid (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65))))
        (local.set $mRowOff (i32.add (i32.const 120448) (i32.mul (local.get $mRow) (i32.const 65))))

        (if (local.get $hasLocal)
          (then
            (call $evalNoiseRow
              (i32.const 125776)
              (f64.add (f64.load (i32.add (i32.const 8768) (i32.shl (local.get $row) (i32.const 3)))) (f64.const 0.0))
              (f64.const 1.0)
              (i32.const 0)
              (i32.const 0)
            )
          )
        )

        (local.set $col (i32.const 0))
        (block $colsDone
          (loop $colsLp
            (br_if $colsDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $macroV (v128.load align=8 (i32.add (i32.const 12544) (local.get $idx8))))

            (local.set $absUV
              (f64x2.abs
                (f64x2.sub
                  (local.get $uNormV)
                  (f64x2.add (v128.load align=8 (i32.add (i32.const 6048) (local.get $col8))) (f64x2.mul (local.get $macroV) (f64x2.splat (f64.const 0.12))))
                )
              )
            )
            (local.set $pocketWaveV (f64x2.add (v128.load align=8 (i32.add (i32.const 6592) (local.get $col8))) (f64x2.mul (local.get $macroV) (f64x2.splat (f64.const 0.45)))))
            (local.set $spitMaskV
              (f64x2.mul
                (f64x2.sub (local.get $oneV) (call $smoothstep2 (f64.const 0.05) (f64.const 0.16) (local.get $absUV)))
                (f64x2.sub
                  (local.get $oneV)
                  (f64x2.mul
                    (call $smoothstep2
                      (f64.const 0.56)
                      (f64.const 0.86)
                      (f64x2.add (v128.load align=8 (i32.add (i32.const 7136) (local.get $col8))) (f64x2.mul (local.get $macroV) (f64x2.splat (f64.const 0.3))))
                    )
                    (f64x2.splat (f64.const 0.82))
                  )
                )
              )
            )
            (local.set $lagoonMaskV
              (f64x2.mul
                (f64x2.mul
                  (f64x2.mul
                    (call $smoothstep2 (f64.const 0.08) (f64.const 0.2) (local.get $absUV))
                    (f64x2.sub (local.get $oneV) (call $smoothstep2 (f64.const 0.42) (f64.const 0.56) (local.get $absUV)))
                  )
                  (call $smoothstep2 (f64.const -0.48) (f64.const 0.18) (local.get $pocketWaveV))
                )
                (f64x2.sub (local.get $oneV) (f64x2.mul (local.get $spitMaskV) (f64x2.splat (f64.const 0.9))))
              )
            )
            (local.set $moraineMaskV
              (call $smoothstep2
                (f64.const 0.44)
                (f64.const 0.72)
                (f64x2.add (local.get $absUV) (f64x2.mul (local.get $macroV) (f64x2.splat (f64.const 0.08))))
              )
            )

            (local.set $gravelV (local.get $zeroV))
            (local.set $moraineFieldV (local.get $defaultMoraineV))
            (local.set $ridgeV (local.get $defaultRidgeV))
            (if (local.get $hasLocal)
              (then
                (local.set $gravelV
                  (f64x2.mul (f64x2.mul (v128.load align=8 (i32.add (i32.const 48512) (local.get $idx8))) (local.get $ampV)) (local.get $detailScaleV))
                )
                (local.set $broadFbmV
                  (f64x2.add
                    (f64x2.mul
                      (f64x2.min (f64x2.max (v128.load align=8 (i32.add (i32.const 125776) (local.get $col8))) (local.get $negOneV)) (local.get $oneV))
                      (local.get $halfV)
                    )
                    (local.get $halfV)
                  )
                )
                (local.set $ridgeV (v128.load align=8 (i32.add (i32.const 84480) (local.get $idx8))))
                (local.set $moraineFieldV
                  (f64x2.add
                    (f64x2.mul (local.get $broadFbmV) (f64x2.splat (f64.const 0.56)))
                    (f64x2.mul (local.get $ridgeV) (f64x2.splat (f64.const 0.44)))
                  )
                )
              )
            )

            (local.set $coastHV
              (f64x2.add
                (f64x2.mul
                  (f64x2.add
                    (f64x2.mul
                      (f64x2.add
                        (f64x2.splat (f64.const 0.022))
                        (f64x2.mul (f64x2.splat (f64.const 0.024)) (f64x2.add (f64x2.mul (local.get $macroV) (local.get $halfV)) (local.get $halfV)))
                      )
                      (local.get $ampV)
                    )
                    (f64x2.mul (local.get $gravelV) (local.get $halfV))
                  )
                  (f64x2.sub (local.get $oneV) (local.get $spitMaskV))
                )
                (f64x2.mul
                  (f64x2.add
                    (f64x2.add
                      (f64x2.splat (f64.const 3.5))
                      (f64x2.mul (f64x2.splat (f64.const 6.5)) (call $smoothstep2 (f64.const 0.15) (f64.const 0.85) (local.get $moraineFieldV)))
                    )
                    (f64x2.mul (local.get $gravelV) (f64x2.splat (f64.const 0.2)))
                  )
                  (local.get $spitMaskV)
                )
              )
            )
            (local.set $hV
              (f64x2.add
                (f64x2.add
                  (f64x2.mul (local.get $coastHV) (f64x2.sub (local.get $oneV) (local.get $lagoonMaskV)))
                  (f64x2.mul
                    (f64x2.sub
                      (local.get $baseLagoonBedHV)
                      (f64x2.mul (f64x2.splat (f64.const 3.0)) (call $smoothstep2 (f64.const 0.1) (f64.const 0.8) (local.get $pocketWaveV)))
                    )
                    (local.get $lagoonMaskV)
                  )
                )
                (f64x2.add
                  (f64x2.mul
                    (f64x2.mul
                      (local.get $moraineMaskV)
                      (f64x2.add (f64x2.splat (f64.const 0.28)) (f64x2.mul (f64x2.splat (f64.const 0.58)) (local.get $moraineFieldV)))
                    )
                    (local.get $ampV)
                  )
                  (f64x2.mul (local.get $moraineMaskV) (local.get $gravelV))
                )
              )
            )
            (local.set $iceMaskV
              (f64x2.mul
                (f64x2.mul
                  (local.get $moraineMaskV)
                  (call $smoothstep2 (f64.const 0.28) (f64.const 0.62) (local.get $moraineFieldV))
                )
                (f64x2.sub (local.get $oneV) (f64x2.mul (local.get $ridgeV) (local.get $defaultRidgeV)))
              )
            )

            (if (i32.lt_s (local.get $col) (i32.const 66))
              (then
                (v128.store64_lane align=4 0
                  (i32.add (i32.const 12544) (i32.shl (local.get $idx) (i32.const 2)))
                  (f32x4.demote_f64x2_zero (local.get $hV))
                )
                (local.set $minHV (f64x2.min (local.get $minHV) (local.get $hV)))
                (local.set $maxHV (f64x2.max (local.get $maxHV) (local.get $hV)))

                (if (local.get $matRowValid)
                  (then
                    (if (i32.gt_s (local.get $col) (i32.const 0))
                      (then
                        (i32.store8
                          (i32.add (local.get $mRowOff) (i32.sub (local.get $col) (i32.const 1)))
                          (call $classifyLagoonsMat
                            (f64x2.extract_lane 0 (local.get $hV))
                            (f64x2.extract_lane 0 (local.get $spitMaskV))
                            (f64x2.extract_lane 0 (local.get $iceMaskV))
                            (f64x2.extract_lane 0 (local.get $moraineMaskV))
                            (local.get $seaLevelM) (local.get $snowHThr) (local.get $rockHThr)
                            (local.get $idWater) (local.get $idSand) (local.get $idSnow) (local.get $idRock) (local.get $idGrass)
                          )
                        )
                      )
                    )
                    (i32.store8
                      (i32.add (local.get $mRowOff) (local.get $col))
                      (call $classifyLagoonsMat
                        (f64x2.extract_lane 1 (local.get $hV))
                        (f64x2.extract_lane 1 (local.get $spitMaskV))
                        (f64x2.extract_lane 1 (local.get $iceMaskV))
                        (f64x2.extract_lane 1 (local.get $moraineMaskV))
                        (local.get $seaLevelM) (local.get $snowHThr) (local.get $rockHThr)
                        (local.get $idWater) (local.get $idSand) (local.get $idSnow) (local.get $idRock) (local.get $idGrass)
                      )
                    )
                  )
                )
                (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
              )
              (else
                (local.set $h (f64x2.extract_lane 0 (local.get $hV)))
                (f32.store (i32.add (i32.const 12544) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
                (local.set $minHV (f64x2.min (local.get $minHV) (f64x2.splat (local.get $h))))
                (local.set $maxHV (f64x2.max (local.get $maxHV) (f64x2.splat (local.get $h))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
              )
            )
            (local.set $col (i32.add (local.get $col) (i32.const 2)))
            (br $colsLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowsLp)
      )
    )

    (f64.store (i32.const 4352) (f64.min (f64x2.extract_lane 0 (local.get $minHV)) (f64x2.extract_lane 1 (local.get $minHV))))
    (f64.store (i32.const 4360) (f64.max (f64x2.extract_lane 0 (local.get $maxHV)) (f64x2.extract_lane 1 (local.get $maxHV))))
  )
)
