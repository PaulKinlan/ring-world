;; Zero-import deterministic worldgen terrain kernel for `bioluminescent-fjords-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223     H0_LOCAL[16] (i32 octave start hashes for local detail field)
;;   4224..4287     H0_BENCH[16] (i32 octave start hash for bench fbm field)
;;   4288..4351     H0_RIDGE[16] (i32 octave start hash for fjord ridged field)
;;   4352..4367     OUT_MINMAX[2] (f64 minH, maxH)
;;   4416..4951     COL_MACRO_X[67] (f64)
;;   4960..5495     COL_LX[67] (f64)
;;   5504..6039     COL_FX[67] (f64)
;;   6048..6583     COL_TRUNK_WAVE[67] (f64)
;;   6592..7127     COL_SIDE_WAVE[67] (f64)
;;   7136..7671     COL_OPTB_VAL[67] (f64: windowH if isWin else shoulder)
;;   7680..8215     ROW_MACROY[67] (f64)
;;   8224..8759     ROW_LY[67] (f64)
;;   8768..9303     ROW_FY[67] (f64)
;;   9312..9847     WORK_X[67] (f64 wrapped column coords per octave; reused for row benchFbm)
;;   9856..10391    WORK_Y[67] (f64 row coords per octave)
;;   10400..10667   COL_SPAN_END[67] (i32 span end col for identical (fxI, x1I) runs)
;;   10672..11207   COL_HPAIR[67] (67 x 8 B: fxI:i32, x1I:i32)
;;   11216..11751   COL_TX[67] (f64 tx)
;;   11760..12295   COL_SX[67] (f64 tx - 1)
;;   12544..48455   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 12544..30499 in-place)
;;   48512..84423   BUF_B[4489] (f64 detail fbm2)
;;   84480..120391  BUF_C[4489] (f64 fjordRidge ridged2)
;;   120448..124672 OUT_MAT[4225] (u8 65x65 material IDs)
;;   124736..124802 COL_OPTB_FLAGS[67] (u8: bit 0 = isWindow, bit 1 = isMullion)
;;   124816..125351 COL_U[67] (f64 fade(tx))

(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f))
  )

  ;; Fixed-width i32x4 4-corner gradient index lookup matching @arcward/noise hashLane+gIdx bit-for-bit.
  ;; Returns v128 i32x4 of GX/GY byte offsets ((gradIdx & 255) << 3) for (00, 10, 01, 11).
  (func $hash4GradMix (param $h0 i32) (param $fxI i32) (param $x1I i32) (param $fyI i32) (param $y1I i32) (result v128)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $t v128)
    (local $h v128)
    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
    (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
    (local.set $t
      (i32x4.add
        (i32x4.replace_lane 3
          (i32x4.replace_lane 1 (i32x4.splat (local.get $hx0)) (local.get $hx1))
          (local.get $hx1)
        )
        (i32x4.mul
          (i32x4.replace_lane 3
            (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I))
            (local.get $y1I)
          )
          (i32x4.splat (i32.const 0xc2b2ae3d))
        )
      )
    )
    (local.set $h
      (i32x4.mul
        (v128.or
          (i32x4.shl (local.get $t) (i32.const 17))
          (i32x4.shr_u (local.get $t) (i32.const 15))
        )
        (i32x4.splat (i32.const 0x27d4eb2f))
      )
    )
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (i32x4.shl
      (i32x4.shr_u (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))) (i32.const 24))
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

  ;; Span-vectorized fixed-width f64x2 Perlin row evaluator across 67 columns.
  ;; Expects COL_SPAN_END@10400, COL_HPAIR@10672, COL_TX@11216, COL_SX@11760, COL_U@124816 populated.
  (func $evalPerlinRowSpan
    (param $h0 i32)
    (param $outRowPtr i32)
    (param $fyI i32)
    (param $y1I i32)
    (param $ty f64)
    (param $sy f64)
    (param $v f64)
    (param $amp f64)
    (param $o i32)
    (param $isRidged i32)

    (local $col i32)
    (local $spanEnd i32)
    (local $limit i32)
    (local $pOff i32)
    (local $gVec v128)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00 f64)
    (local $gx10 f64)
    (local $gx01 f64)
    (local $gx11 f64)
    (local $ky00 f64)
    (local $ky10 f64)
    (local $ky01 f64)
    (local $ky11 f64)
    (local $gx00v v128)
    (local $gx10v v128)
    (local $gx01v v128)
    (local $gx11v v128)
    (local $ky00v v128)
    (local $ky10v v128)
    (local $ky01v v128)
    (local $ky11v v128)
    (local $vVec v128)
    (local $ampVec v128)
    (local $oneVec v128)
    (local $twoVec v128)
    (local $zeroVec v128)
    (local $col8 i32)
    (local $txVec v128)
    (local $sxVec v128)
    (local $uVec v128)
    (local $d00v v128)
    (local $d10v v128)
    (local $d01v v128)
    (local $d11v v128)
    (local $nVec v128)
    (local $rVec v128)
    (local $termVec v128)
    (local $outAddr i32)
    (local $tx f64)
    (local $sx f64)
    (local $u f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $term f64)

    (local.set $vVec (f64x2.splat (local.get $v)))
    (local.set $ampVec (f64x2.splat (local.get $amp)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))
    (local.set $twoVec (f64x2.splat (f64.const 2.0)))
    (local.set $zeroVec (f64x2.splat (f64.const 0.0)))

    (local.set $col (i32.const 0))
    (block $spanDone
      (loop $spanLp
        (br_if $spanDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $spanEnd (i32.load (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 2)))))
        (local.set $pOff (i32.add (i32.const 10672) (i32.shl (local.get $col) (i32.const 3))))
        (local.set $gVec
          (call $hash4GradMix
            (local.get $h0)
            (i32.load offset=0 (local.get $pOff))
            (i32.load offset=4 (local.get $pOff))
            (local.get $fyI)
            (local.get $y1I)
          )
        )
        (local.set $i00 (i32x4.extract_lane 0 (local.get $gVec)))
        (local.set $i10 (i32x4.extract_lane 1 (local.get $gVec)))
        (local.set $i01 (i32x4.extract_lane 2 (local.get $gVec)))
        (local.set $i11 (i32x4.extract_lane 3 (local.get $gVec)))

        (local.set $gx00 (f64.load (local.get $i00)))
        (local.set $gx10 (f64.load (local.get $i10)))
        (local.set $gx01 (f64.load (local.get $i01)))
        (local.set $gx11 (f64.load (local.get $i11)))
        (local.set $ky00 (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
        (local.set $ky10 (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
        (local.set $ky01 (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
        (local.set $ky11 (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))

        (local.set $limit (i32.sub (local.get $spanEnd) (i32.const 1)))
        (if (i32.lt_s (local.get $col) (local.get $limit))
          (then
            (local.set $gx00v (f64x2.splat (local.get $gx00)))
            (local.set $gx10v (f64x2.splat (local.get $gx10)))
            (local.set $gx01v (f64x2.splat (local.get $gx01)))
            (local.set $gx11v (f64x2.splat (local.get $gx11)))
            (local.set $ky00v (f64x2.splat (local.get $ky00)))
            (local.set $ky10v (f64x2.splat (local.get $ky10)))
            (local.set $ky01v (f64x2.splat (local.get $ky01)))
            (local.set $ky11v (f64x2.splat (local.get $ky11)))
            (block $pairDone
              (loop $pairLp
                (br_if $pairDone (i32.ge_s (local.get $col) (local.get $limit)))
                (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $txVec (v128.load align=8 (i32.add (i32.const 11216) (local.get $col8))))
                (local.set $sxVec (v128.load align=8 (i32.add (i32.const 11760) (local.get $col8))))
                (local.set $uVec (v128.load align=8 (i32.add (i32.const 124816) (local.get $col8))))

                (local.set $d00v (f64x2.add (f64x2.mul (local.get $gx00v) (local.get $txVec)) (local.get $ky00v)))
                (local.set $d10v (f64x2.add (f64x2.mul (local.get $gx10v) (local.get $sxVec)) (local.get $ky10v)))
                (local.set $d01v (f64x2.add (f64x2.mul (local.get $gx01v) (local.get $txVec)) (local.get $ky01v)))
                (local.set $d11v (f64x2.add (f64x2.mul (local.get $gx11v) (local.get $sxVec)) (local.get $ky11v)))

                (local.set $d00v (f64x2.add (local.get $d00v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d10v) (local.get $d00v)))))
                (local.set $d01v (f64x2.add (local.get $d01v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d11v) (local.get $d01v)))))
                (local.set $nVec (f64x2.add (local.get $d00v) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $d01v) (local.get $d00v)))))

                (if (local.get $isRidged)
                  (then
                    (local.set $rVec (f64x2.sub (local.get $oneVec) (f64x2.abs (local.get $nVec))))
                    (local.set $nVec (f64x2.sub (f64x2.mul (f64x2.mul (local.get $twoVec) (local.get $rVec)) (local.get $rVec)) (local.get $oneVec)))
                  )
                )
                (local.set $termVec (f64x2.mul (local.get $ampVec) (local.get $nVec)))
                (local.set $outAddr (i32.add (local.get $outRowPtr) (local.get $col8)))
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
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $tx (f64.load (i32.add (i32.const 11216) (local.get $col8))))
            (local.set $sx (f64.load (i32.add (i32.const 11760) (local.get $col8))))
            (local.set $u (f64.load (i32.add (i32.const 124816) (local.get $col8))))
            (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $ky00)))
            (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $ky10)))
            (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $ky01)))
            (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $ky11)))
            (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
            (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
            (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
            (if (local.get $isRidged)
              (then
                (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
              )
            )
            (local.set $term (f64.mul (local.get $amp) (local.get $n)))
            (local.set $outAddr (i32.add (local.get $outRowPtr) (local.get $col8)))
            (if (i32.eqz (local.get $o))
              (then (f64.store (local.get $outAddr) (f64.add (f64.const 0.0) (local.get $term))))
              (else (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $term))))
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
          )
        )
        (br $spanLp)
      )
    )
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator (firstPeriodY = 0) matching @arcward/noise bit-for-bit.
  ;; Leaves COL_SPAN_END/COL_HPAIR/COL_TX/COL_SX/COL_U populated with the final octave's cell parameters.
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
    (local $row i32)
    (local $h0 i32)
    (local $pOff i32)
    (local $col8 i32)
    (local $x f64)
    (local $fx f64)
    (local $x1 f64)
    (local $tx f64)
    (local $fxI i32)
    (local $x1I i32)
    (local $spanStart i32)
    (local $curFx i32)
    (local $curX1 i32)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $outAddr i32)
    (local $normVec v128)
    (local $negOneVec v128)
    (local $oneVec v128)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (f64.store
          (i32.add (i32.const 9312) (i32.shl (local.get $col) (i32.const 3)))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $col) (i32.const 3)))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 9856) (i32.shl (local.get $col) (i32.const 3)))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (i32.shl (local.get $col) (i32.const 3)))) (f64.const 0.0))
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

        (local.set $spanStart (i32.const 0))
        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x (f64.load (i32.add (i32.const 9312) (local.get $col8))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $fxI (call $toI32 (local.get $fx)))
            (local.set $x1I (call $toI32 (local.get $x1)))
            (local.set $pOff (i32.add (i32.const 10672) (local.get $col8)))
            (i32.store offset=0 (local.get $pOff) (local.get $fxI))
            (i32.store offset=4 (local.get $pOff) (local.get $x1I))
            (f64.store (i32.add (i32.const 11216) (local.get $col8)) (local.get $tx))
            (f64.store (i32.add (i32.const 11760) (local.get $col8)) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store (i32.add (i32.const 124816) (local.get $col8)) (call $fade (local.get $tx)))
            (f64.store (i32.add (i32.const 9312) (local.get $col8)) (f64.mul (local.get $x) (f64.const 2.0)))

            (if (i32.eqz (local.get $col))
              (then
                (local.set $curFx (local.get $fxI))
                (local.set $curX1 (local.get $x1I))
              )
              (else
                (if (i32.or (i32.ne (local.get $fxI) (local.get $curFx)) (i32.ne (local.get $x1I) (local.get $curX1)))
                  (then
                    (i32.store (i32.add (i32.const 10400) (i32.shl (local.get $spanStart) (i32.const 2))) (local.get $col))
                    (local.set $spanStart (local.get $col))
                    (local.set $curFx (local.get $fxI))
                    (local.set $curX1 (local.get $x1I))
                  )
                )
              )
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )
        (i32.store (i32.add (i32.const 10400) (i32.shl (local.get $spanStart) (i32.const 2))) (i32.const 67))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 9856) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store
              (i32.add (i32.const 9856) (i32.shl (local.get $row) (i32.const 3)))
              (f64.mul (local.get $y) (f64.const 2.0))
            )
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))

            (call $evalPerlinRowSpan
              (local.get $h0)
              (i32.add (local.get $outBase) (i32.shl (local.get $rowOff) (i32.const 3)))
              (local.get $fyI) (local.get $y1I) (local.get $ty) (local.get $sy) (local.get $v)
              (local.get $amp) (local.get $o) (local.get $isRidged)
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

    (local.set $normVec (f64x2.splat (local.get $norm)))
    (local.set $negOneVec (f64x2.splat (f64.const -1.0)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))
    (local.set $col (i32.const 0))
    (block $normPairDone
      (loop $normPairLp
        (br_if $normPairDone (i32.ge_s (local.get $col) (i32.const 4488)))
        (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
        (v128.store align=8 (local.get $outAddr)
          (f64x2.min
            (f64x2.max
              (f64x2.div (v128.load align=8 (local.get $outAddr)) (local.get $normVec))
              (local.get $negOneVec)
            )
            (local.get $oneVec)
          )
        )
        (local.set $col (i32.add (local.get $col) (i32.const 2)))
        (br $normPairLp)
      )
    )
    (local.set $outAddr (i32.add (local.get $outBase) (i32.const 35904))) ;; 4488 * 8
    (f64.store (local.get $outAddr) (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0)))
  )

  ;; Evaluates a complete 67x67 bioluminescent-fjords-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalBioluminescentFjordsTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $fPeriod f64)
    (param $fScaleU f64)
    (param $baseBedH f64)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $optBActive i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idRock i32)
    (param $idGrass i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $row8 i32)
    (local $col8 i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mRowOff i32)
    (local $flags i32)
    (local $isWin i32)
    (local $isMul i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $rowTrunkFade f64)
    (local $rowSideFade f64)
    (local $fyCoord f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $h0Bench i32)
    (local $macroFbm f64)
    (local $trunkCenterU f64)
    (local $sideArmWave f64)
    (local $trunkDist f64)
    (local $detailH f64)
    (local $fjordRidge f64)
    (local $benchFbm f64)
    (local $trunkWater f64)
    (local $sideFjord f64)
    (local $fjordWaterMask f64)
    (local $benchLevel f64)
    (local $headlandRidge f64)
    (local $cirqueMask f64)
    (local $benchH f64)
    (local $cirqueH f64)
    (local $fjordBedH f64)
    (local $rawH f64)
    (local $h f64)
    (local $wallMask f64)
    (local $shoreMask f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

    (local.set $row (i32.const 0))
    (block $prepYDone
      (loop $prepYLp
        (br_if $prepYDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (f64.store (i32.add (i32.const 7680) (local.get $row8)) (f64.mul (local.get $uNorm) (f64.const 2.0)))
        (f64.store (i32.add (i32.const 8224) (local.get $row8)) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (f64.store (i32.add (i32.const 8768) (local.get $row8)) (f64.mul (local.get $uM) (local.get $fScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $prepYLp)
      )
    )

    ;; BUF_A@12544: macroFbm
    (call $accumField (i32.const 4096) (i32.const 4416) (i32.const 7680) (i32.const 12544)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    ;; BUF_B@48512: detail fbm2, BUF_C@84480: fjordRidge ridged2 (leaves COL_PREP set for colFx!)
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 4960) (i32.const 8224) (i32.const 48512)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4288) (i32.const 5504) (i32.const 8768) (i32.const 84480)
          (local.get $fPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
      )
    )

    (local.set $h0Bench (i32.load (i32.const 4224)))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowsDone
      (loop $rowsLp
        (br_if $rowsDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $rowTrunkFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.7) (f64.const 0.92) (local.get $absU))))
        (local.set $rowSideFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.56) (f64.const 0.78) (local.get $absU))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mRowOff (i32.mul (local.get $mRow) (i32.const 65)))

        (if (i32.gt_s (local.get $localOct) (i32.const 0))
          (then
            (local.set $fyCoord (f64.add (f64.load (i32.add (i32.const 8768) (i32.shl (local.get $row) (i32.const 3)))) (f64.const 0.0)))
            (local.set $fy (f64.floor (local.get $fyCoord)))
            (local.set $ty (f64.sub (local.get $fyCoord) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            ;; Vectorized span evaluation across 67 cols into WORK_X@9312 for colFx benchFbm.
            (call $evalPerlinRowSpan
              (local.get $h0Bench) (i32.const 9312)
              (local.get $fyI) (local.get $y1I) (local.get $ty) (local.get $sy) (local.get $v)
              (f64.const 1.0) (i32.const 0) (i32.const 0)
            )
          )
        )

        (local.set $col (i32.const 0))
        (block $colsDone
          (loop $colsLp
            (br_if $colsDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $isWin (i32.const 0))
            (local.set $isMul (i32.const 0))
            (if (local.get $optBActive)
              (then
                (local.set $flags (i32.load8_u (i32.add (i32.const 124736) (local.get $col))))
                (local.set $isWin (i32.and (local.get $flags) (i32.const 1)))
                (local.set $isMul (i32.and (i32.shr_u (local.get $flags) (i32.const 1)) (i32.const 1)))
              )
            )

            (local.set $wallMask (f64.const 0.0))
            (local.set $shoreMask (f64.const 0.0))
            (if (local.get $isWin)
              (then
                (local.set $h (f64.load (i32.add (i32.const 7136) (local.get $col8))))
              )
              (else
                (local.set $macroFbm (f64.load (i32.add (i32.const 12544) (local.get $idx8))))
                (local.set $trunkCenterU (f64.add (f64.load (i32.add (i32.const 6048) (local.get $col8))) (f64.mul (local.get $macroFbm) (f64.const 0.14))))
                (local.set $sideArmWave (f64.add (f64.load (i32.add (i32.const 6592) (local.get $col8))) (f64.mul (local.get $macroFbm) (f64.const 0.35))))
                (local.set $trunkDist (f64.abs (f64.sub (local.get $uNorm) (local.get $trunkCenterU))))

                (local.set $detailH (f64.const 0.0))
                (local.set $fjordRidge (f64.const 0.4))
                (local.set $benchFbm (f64.const 0.5))
                (if (i32.gt_s (local.get $localOct) (i32.const 0))
                  (then
                    (local.set $detailH
                      (f64.mul (f64.mul (f64.load (i32.add (i32.const 48512) (local.get $idx8))) (local.get $amp)) (f64.const 0.011))
                    )
                    (local.set $fjordRidge (f64.load (i32.add (i32.const 84480) (local.get $idx8))))
                    (local.set $benchFbm
                      (f64.add
                        (f64.mul
                          (call $clamp (f64.load (i32.add (i32.const 9312) (local.get $col8))) (f64.const -1.0) (f64.const 1.0))
                          (f64.const 0.5)
                        )
                        (f64.const 0.5)
                      )
                    )
                  )
                )

                (local.set $trunkWater
                  (f64.mul
                    (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.06) (f64.const 0.22) (local.get $trunkDist)))
                    (local.get $rowTrunkFade)
                  )
                )
                (local.set $sideFjord
                  (f64.mul
                    (f64.mul
                      (call $smoothstep (f64.const 0.42) (f64.const 0.82) (local.get $sideArmWave))
                      (call $smoothstep (f64.const 0.14) (f64.const 0.36) (local.get $trunkDist))
                    )
                    (local.get $rowSideFade)
                  )
                )
                (local.set $fjordWaterMask
                  (call $clamp
                    (f64.max (local.get $trunkWater) (f64.mul (local.get $sideFjord) (f64.const 0.92)))
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )

                (local.set $benchLevel
                  (f64.add
                    (f64.mul (call $smoothstep (f64.const 0.26) (f64.const 0.44) (local.get $benchFbm)) (f64.const 0.45))
                    (f64.mul (call $smoothstep (f64.const 0.62) (f64.const 0.8) (local.get $benchFbm)) (f64.const 0.55))
                  )
                )
                (local.set $headlandRidge
                  (f64.mul
                    (call $smoothstep (f64.const 0.56) (f64.const 0.9) (local.get $fjordRidge))
                    (f64.sub (f64.const 1.0) (f64.mul (local.get $fjordWaterMask) (f64.const 0.75)))
                  )
                )
                (local.set $cirqueMask
                  (call $smoothstep
                    (f64.const 0.52)
                    (f64.const 0.88)
                    (f64.add (local.get $absU) (f64.mul (local.get $macroFbm) (f64.const 0.08)))
                  )
                )

                (local.set $benchH
                  (f64.add
                    (f64.mul
                      (f64.add
                        (f64.add (f64.const 0.045) (f64.mul (f64.const 0.28) (local.get $benchLevel)))
                        (f64.mul (f64.const 0.16) (local.get $headlandRidge))
                      )
                      (local.get $amp)
                    )
                    (local.get $detailH)
                  )
                )
                (local.set $cirqueH
                  (f64.mul
                    (f64.mul
                      (local.get $cirqueMask)
                      (f64.add
                        (f64.const 0.26)
                        (f64.mul
                          (f64.const 0.46)
                          (f64.add
                            (f64.mul (f64.const 0.55) (local.get $benchFbm))
                            (f64.mul (f64.const 0.45) (local.get $fjordRidge))
                          )
                        )
                      )
                    )
                    (local.get $amp)
                  )
                )
                (local.set $fjordBedH
                  (f64.sub (local.get $baseBedH) (f64.mul (f64.const 4.0) (local.get $trunkWater)))
                )

                (local.set $rawH
                  (f64.add
                    (f64.add
                      (f64.mul (local.get $benchH) (f64.sub (f64.const 1.0) (local.get $fjordWaterMask)))
                      (f64.mul (local.get $fjordBedH) (local.get $fjordWaterMask))
                    )
                    (f64.mul (local.get $cirqueH) (f64.sub (f64.const 1.0) (f64.mul (local.get $fjordWaterMask) (f64.const 0.85))))
                  )
                )
                (if (local.get $optBActive)
                  (then
                    (local.set $h
                      (f64.add
                        (f64.const 2.5)
                        (f64.mul
                          (f64.sub (local.get $rawH) (f64.const 2.5))
                          (f64.load (i32.add (i32.const 7136) (local.get $col8)))
                        )
                      )
                    )
                  )
                  (else
                    (local.set $h (local.get $rawH))
                  )
                )

                (local.set $wallMask
                  (call $clamp
                    (f64.max
                      (f64.max
                        (f64.mul (local.get $headlandRidge) (f64.const 0.9))
                        (f64.mul (local.get $cirqueMask) (call $smoothstep (f64.const 0.35) (f64.const 0.75) (local.get $fjordRidge)))
                      )
                      (f64.mul
                        (f64.mul
                          (call $smoothstep (f64.const 0.16) (f64.const 0.52) (local.get $fjordWaterMask))
                          (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.52) (f64.const 0.78) (local.get $fjordWaterMask)))
                        )
                        (f64.const 0.7)
                      )
                    )
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )
                (local.set $shoreMask
                  (f64.mul
                    (call $smoothstep (f64.const 0.18) (f64.const 0.44) (local.get $fjordWaterMask))
                    (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.44) (f64.const 0.72) (local.get $fjordWaterMask)))
                  )
                )
              )
            )

            ;; Safe in-place overwrite: 12544 + 4*idx <= 12544 + 8*idx (macroFbm already read).
            (f32.store (i32.add (i32.const 12544) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if
              (i32.and
                (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65)))
              )
              (then
                (local.set $mat (local.get $idGrass))
                (if (i32.or (local.get $isWin) (local.get $isMul))
                  (then (local.set $mat (local.get $idFoundation)))
                  (else
                    (if (f64.le (local.get $h) (local.get $seaLevelM))
                      (then (local.set $mat (local.get $idWater)))
                      (else
                        (if (i32.and (f64.gt (local.get $shoreMask) (f64.const 0.18)) (f64.lt (local.get $h) (f64.const 9.5)))
                          (then (local.set $mat (local.get $idSand)))
                          (else
                            (if (f64.gt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.54)))
                              (then (local.set $mat (local.get $idSnow)))
                              (else
                                (if (i32.or (f64.gt (local.get $wallMask) (f64.const 0.34)) (f64.gt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.28))))
                                  (then (local.set $mat (local.get $idRock)))
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
                (i32.store8 (i32.add (i32.const 120448) (i32.add (local.get $mRowOff) (local.get $mCol))) (local.get $mat))
              )
            )

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colsLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowsLp)
      )
    )

    (f64.store (i32.const 4352) (local.get $minH))
    (f64.store (i32.const 4360) (local.get $maxH))
  )
)
