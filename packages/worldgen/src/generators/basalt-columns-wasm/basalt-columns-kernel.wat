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
;;   9856..11999    COL_PREP[67] (67 x 32 B: hx0:i32, hx1:i32, tx:f64, sx:f64, u:f64)
;;   12032..47943   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 12032..29987 in-place)
;;   48000..83911   BUF_B[4489] (f64 stackRidge -> detailFbm)
;;   83968..119879  BUF_C[4489] (f64 stackFbm -> stackField)
;;   119936..124160 OUT_MAT[4225] (u8 65x65 material IDs)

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

  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (call $hashLane (local.get $hx) (local.get $y)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.shl (i32.shr_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))) (i32.const 24)) (i32.const 3))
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

  ;; Separable 67x67 fbm2 / ridged2 evaluator with precomputed column hx0/hx1 and 4-corner cache.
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
    (local $rowOff i32)
    (local $outAddr i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $prevHx0 i32)
    (local $prevHx1 i32)
    (local $hasPrev i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00 f64)
    (local $gy00 f64)
    (local $gx10 f64)
    (local $gy10 f64)
    (local $gx01 f64)
    (local $gy01 f64)
    (local $gx11 f64)
    (local $gy11 f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $term f64)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (f64.store
          (i32.add (i32.const 8768) (i32.shl (local.get $col) (i32.const 3)))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $col) (i32.const 3)))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 9312) (i32.shl (local.get $col) (i32.const 3)))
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

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $x (f64.load (i32.add (i32.const 8768) (i32.shl (local.get $col) (i32.const 3)))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.add (i32.const 9856) (i32.shl (local.get $col) (i32.const 5))))
            (i32.store offset=0 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store offset=4 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store offset=8 (local.get $pOff) (local.get $tx))
            (f64.store offset=16 (local.get $pOff) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=24 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store
              (i32.add (i32.const 8768) (i32.shl (local.get $col) (i32.const 3)))
              (f64.mul (local.get $x) (f64.const 2.0))
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 9312) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store
              (i32.add (i32.const 9312) (i32.shl (local.get $row) (i32.const 3)))
              (f64.mul (local.get $y) (f64.const 2.0))
            )
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $pOff (i32.add (i32.const 9856) (i32.shl (local.get $col) (i32.const 5))))
                (local.set $hx0 (i32.load offset=0 (local.get $pOff)))
                (local.set $hx1 (i32.load offset=4 (local.get $pOff)))
                (if
                  (i32.or
                    (i32.eqz (local.get $hasPrev))
                    (i32.or
                      (i32.ne (local.get $hx0) (local.get $prevHx0))
                      (i32.ne (local.get $hx1) (local.get $prevHx1))
                    )
                  )
                  (then
                    (local.set $i00 (call $gIdx (local.get $hx0) (local.get $fyI)))
                    (local.set $i10 (call $gIdx (local.get $hx1) (local.get $fyI)))
                    (local.set $i01 (call $gIdx (local.get $hx0) (local.get $y1I)))
                    (local.set $i11 (call $gIdx (local.get $hx1) (local.get $y1I)))
                    (local.set $gx00 (f64.load (local.get $i00)))
                    (local.set $gy00 (f64.load (i32.add (i32.const 2048) (local.get $i00))))
                    (local.set $gx10 (f64.load (local.get $i10)))
                    (local.set $gy10 (f64.load (i32.add (i32.const 2048) (local.get $i10))))
                    (local.set $gx01 (f64.load (local.get $i01)))
                    (local.set $gy01 (f64.load (i32.add (i32.const 2048) (local.get $i01))))
                    (local.set $gx11 (f64.load (local.get $i11)))
                    (local.set $gy11 (f64.load (i32.add (i32.const 2048) (local.get $i11))))
                    (local.set $prevHx0 (local.get $hx0))
                    (local.set $prevHx1 (local.get $hx1))
                    (local.set $hasPrev (i32.const 1))
                  )
                )
                (local.set $tx (f64.load offset=8 (local.get $pOff)))
                (local.set $sx (f64.load offset=16 (local.get $pOff)))
                (local.set $u (f64.load offset=24 (local.get $pOff)))
                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (f64.mul (local.get $gy00) (local.get $ty))))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (f64.mul (local.get $gy10) (local.get $ty))))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (f64.mul (local.get $gy01) (local.get $sy))))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (f64.mul (local.get $gy11) (local.get $sy))))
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
                (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if (i32.eqz (local.get $o))
                  (then (f64.store (local.get $outAddr) (f64.add (f64.const 0.0) (local.get $term))))
                  (else (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $term))))
                )
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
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

    (local.set $col (i32.const 0))
    (block $normDone
      (loop $normLp
        (br_if $normDone (i32.ge_s (local.get $col) (i32.const 4489)))
        (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
        (f64.store
          (local.get $outAddr)
          (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $normLp)
      )
    )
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
    (local $mCol i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $macroFbm f64)
    (local $coastWave f64)
    (local $landCoord f64)
    (local $rawCliff f64)
    (local $scaled f64)
    (local $tier f64)
    (local $frac f64)
    (local $steppedCliff f64)
    (local $plateauMask f64)
    (local $detailH f64)
    (local $stackField f64)
    (local $offshoreBelt f64)
    (local $stackMask f64)
    (local $stackH f64)
    (local $seaMask f64)
    (local $coveDepthH f64)
    (local $headlandH f64)
    (local $baseH f64)
    (local $h f64)
    (local $cliffMask f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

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

    ;; If localOct > 0, evaluate stackRidge -> BUF_B, stackFbm -> BUF_C, collapse stackField -> BUF_C, then detailFbm -> BUF_B.
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4224) (i32.const 5504) (i32.const 8224) (i32.const 48000) (local.get $stackPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
        (call $accumField (i32.const 4288) (i32.const 5504) (i32.const 8224) (i32.const 83968) (local.get $stackPeriod) (f64.const 0.5) (i32.const 1) (i32.const 0))
        (local.set $idx (i32.const 0))
        (block $stkDone
          (loop $stkLp
            (br_if $stkDone (i32.ge_s (local.get $idx) (i32.const 4489)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store
              (i32.add (i32.const 83968) (local.get $idx8))
              (f64.add
                (f64.mul (f64.load (i32.add (i32.const 48000) (local.get $idx8))) (f64.const 0.58))
                (f64.mul
                  (f64.add (f64.mul (f64.load (i32.add (i32.const 83968) (local.get $idx8))) (f64.const 0.5)) (f64.const 0.5))
                  (f64.const 0.42)
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $stkLp)
          )
        )
        (call $accumField (i32.const 4160) (i32.const 4960) (i32.const 7680) (i32.const 48000) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 0))
      )
    )

    ;; Final combine, in-place f32 height write, minH/maxH tracking, and 65x65 material classification.
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $absU (f64.load (i32.add (i32.const 6592) (i32.shl (local.get $row) (i32.const 3)))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $macroFbm (f64.load (i32.add (i32.const 12032) (local.get $idx8))))
            (local.set $coastWave (f64.add (f64.load (i32.add (i32.const 6048) (local.get $c8))) (f64.mul (local.get $macroFbm) (f64.const 0.22))))
            (local.set $landCoord (f64.sub (local.get $absU) (f64.add (f64.const 0.34) (local.get $coastWave))))

            (local.set $rawCliff (call $smoothstep (f64.const -0.04) (f64.const 0.36) (local.get $landCoord)))
            (local.set $scaled (f64.mul (call $clamp (local.get $rawCliff) (f64.const 0.0) (f64.const 1.0)) (f64.const 4.0)))
            (local.set $tier (f64.floor (local.get $scaled)))
            (local.set $frac (f64.sub (local.get $scaled) (local.get $tier)))
            (local.set $steppedCliff (f64.mul (f64.add (local.get $tier) (call $smoothstep (f64.const 0.16) (f64.const 0.84) (local.get $frac))) (f64.const 0.25)))
            (local.set $plateauMask (call $smoothstep (f64.const 0.32) (f64.const 0.52) (local.get $landCoord)))

            (local.set $detailH (f64.const 0.0))
            (local.set $stackField (f64.const 0.35))
            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $detailH (f64.mul (f64.mul (f64.load (i32.add (i32.const 48000) (local.get $idx8))) (local.get $amp)) (f64.const 0.035)))
                (local.set $stackField (f64.load (i32.add (i32.const 83968) (local.get $idx8))))
              )
            )

            (local.set $offshoreBelt
              (f64.mul
                (call $smoothstep (f64.const -0.28) (f64.const -0.06) (local.get $landCoord))
                (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.02) (f64.const 0.16) (local.get $landCoord)))
              )
            )
            (local.set $stackMask (f64.mul (call $smoothstep (f64.const 0.56) (f64.const 0.86) (local.get $stackField)) (local.get $offshoreBelt)))
            (local.set $stackH
              (f64.mul
                (f64.mul (local.get $stackMask) (f64.add (f64.const 0.28) (f64.mul (f64.const 0.16) (local.get $stackMask))))
                (local.get $amp)
              )
            )

            (local.set $seaMask (f64.sub (f64.const 1.0) (call $smoothstep (f64.const -0.08) (f64.const 0.02) (local.get $landCoord))))
            (local.set $coveDepthH
              (f64.add
                (f64.mul (local.get $coveBaseDepth) (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $seaMask))))
                (f64.mul (local.get $detailH) (f64.const 0.25))
              )
            )
            (local.set $headlandH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.02) (f64.mul (local.get $steppedCliff) (f64.const 0.68)))
                    (f64.mul
                      (local.get $plateauMask)
                      (f64.add (f64.const 0.14) (f64.mul (f64.const 0.12) (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5))))
                    )
                  )
                  (local.get $amp)
                )
                (local.get $detailH)
              )
            )

            (local.set $baseH
              (f64.add
                (f64.mul (local.get $headlandH) (f64.sub (f64.const 1.0) (local.get $seaMask)))
                (f64.mul (local.get $coveDepthH) (local.get $seaMask))
              )
            )
            (local.set $h
              (f64.add
                (local.get $baseH)
                (f64.mul (local.get $stackMask) (f64.max (f64.const 0.0) (f64.sub (local.get $stackH) (local.get $baseH))))
              )
            )
            (local.set $cliffMask (f64.mul (local.get $rawCliff) (f64.sub (f64.const 1.0) (f64.mul (local.get $plateauMask) (f64.const 0.85)))))

            (f32.store (i32.add (i32.const 12032) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if
              (i32.and
                (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65)))
              )
              (then
                (if (f64.le (local.get $h) (local.get $seaLevelM))
                  (then (local.set $mat (local.get $idWater)))
                  (else
                    (if (i32.or (f64.gt (local.get $stackMask) (f64.const 0.22)) (f64.gt (local.get $cliffMask) (f64.const 0.24)))
                      (then (local.set $mat (local.get $idRock)))
                      (else
                        (if (i32.and (f64.lt (local.get $h) (f64.const 3.2)) (f64.lt (local.get $plateauMask) (f64.const 0.2)))
                          (then (local.set $mat (local.get $idSand)))
                          (else
                            (if (f64.gt (local.get $plateauMask) (f64.const 0.45))
                              (then (local.set $mat (local.get $idGrass)))
                              (else (local.set $mat (local.get $idRock)))
                            )
                          )
                        )
                      )
                    )
                  )
                )
                (i32.store8
                  (i32.add (i32.const 119936) (i32.add (i32.mul (local.get $mRow) (i32.const 65)) (local.get $mCol)))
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
    (f64.store (i32.const 4352) (local.get $minH))
    (f64.store (i32.const 4360) (local.get $maxH))
  )
)
