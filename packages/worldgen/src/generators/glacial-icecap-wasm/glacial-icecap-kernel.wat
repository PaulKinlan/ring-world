;; Zero-import deterministic worldgen terrain kernel for `glacial-icecap-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macroFbm)
;;   4160..4223     H0_LOCAL_FBM[16] (i32 octave start hashes for local snowDrift fbm)
;;   4224..4239     H0_NUNATAK[4] (i32 1-octave start hash for nunatak massif ridged)
;;   4240..4255     OUT_MINMAX[2] (f64 minH, maxH)
;;   4288..4823     COL_SNORM[67] (f64)
;;   4832..5367     COL_MACRO_X[67] (f64)
;;   5376..5911     COL_LX[67] (f64)
;;   5920..6455     COL_NX[67] (f64)
;;   6464..6999     ROW_OUTLET_WARP[67] (f64, precomputed via @arcward/detmath dsin)
;;   7008..7543     ROW_ABS_U[67] (f64)
;;   7552..8087     ROW_MACRO_Y[67] (f64)
;;   8096..8631     ROW_LY[67] (f64)
;;   8640..9175     ROW_NY[67] (f64)
;;   9184..9719     ROW_DOME[67] (f64)
;;   9728..10263    ROW_OUTLET_REACH[67] (f64)
;;   10272..10807   WORK_X[67] (f64)
;;   10816..11351   WORK_Y[67] (f64)
;;   11392..13535   COL_PREP[67] (67 x 32 B: hx0:i32, hx1:i32, tx:f64, sx:f64, u:f64)
;;   13568..49479   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 13568..31523 in-place)
;;   49536..85447   BUF_B[4489] (f64 localFbm)
;;   85504..121415  BUF_C[4489] (f64 massifRidge)
;;   121472..125696 OUT_MAT[4225] (u8 65x65 material IDs)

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

  ;; Exact floorMod(a, 1) matching packages/core/src/coords.ts bit-for-bit.
  (func $floorMod1 (param $a f64) (result f64)
    (local $r f64)
    (local $w f64)
    (local.set $r (f64.sub (local.get $a) (f64.trunc (local.get $a))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.ge (local.get $w) (f64.const 1.0)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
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
          (i32.add (i32.const 10272) (i32.shl (local.get $col) (i32.const 3)))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $col) (i32.const 3)))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 10816) (i32.shl (local.get $col) (i32.const 3)))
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
            (local.set $x (f64.load (i32.add (i32.const 10272) (i32.shl (local.get $col) (i32.const 3)))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.add (i32.const 11392) (i32.shl (local.get $col) (i32.const 5))))
            (i32.store offset=0 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store offset=4 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store offset=8 (local.get $pOff) (local.get $tx))
            (f64.store offset=16 (local.get $pOff) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=24 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store
              (i32.add (i32.const 10272) (i32.shl (local.get $col) (i32.const 3)))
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
            (local.set $y (f64.load (i32.add (i32.const 10816) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store
              (i32.add (i32.const 10816) (i32.shl (local.get $row) (i32.const 3)))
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
                (local.set $pOff (i32.add (i32.const 11392) (i32.shl (local.get $col) (i32.const 5))))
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

  ;; Evaluates a complete 67x67 glacial-icecap-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalGlacialIcecapTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $outlets f64)
    (param $nunatakPeriodS f64)
    (param $nunatakScaleU f64)
    (param $bayFloorH f64)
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
    (param $idSnow i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $domeProfile f64)
    (local $rowOutletWarp f64)
    (local $outletReach f64)
    (local $macroFbm f64)
    (local $coastalBay f64)
    (local $outletPhase f64)
    (local $outletDist f64)
    (local $outletMask f64)
    (local $snowDriftH f64)
    (local $massifRidge f64)
    (local $nunatakSignal f64)
    (local $nunatakMask f64)
    (local $nunatakShoulder f64)
    (local $nunatakSpireH f64)
    (local $iceDomeH f64)
    (local $outletFloorH f64)
    (local $cutMask f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

    ;; Precompute row arrays (ROW_ABS_U, ROW_MACRO_Y, ROW_LY, ROW_NY, ROW_DOME, ROW_OUTLET_REACH).
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (f64.store (i32.add (i32.const 7008) (local.get $idx8)) (local.get $absU))
        (f64.store (i32.add (i32.const 7552) (local.get $idx8)) (f64.mul (local.get $uNorm) (f64.const 2.4)))
        (f64.store (i32.add (i32.const 8096) (local.get $idx8)) (f64.mul (local.get $uM) (f64.const 0.000244140625)))
        (f64.store (i32.add (i32.const 8640) (local.get $idx8)) (f64.mul (local.get $uM) (local.get $nunatakScaleU)))
        (f64.store (i32.add (i32.const 9184) (local.get $idx8)) (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.54) (f64.const 0.94) (local.get $absU))))
        (f64.store (i32.add (i32.const 9728) (local.get $idx8)) (call $smoothstep (f64.const 0.18) (f64.const 0.55) (local.get $absU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Evaluate macroFbm -> BUF_A, and optional localFbm -> BUF_B + 1-octave massifRidge -> BUF_C.
    (call $accumField (i32.const 4096) (i32.const 4832) (i32.const 7552) (i32.const 13568) (local.get $builderFirstPeriodX) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 5376) (i32.const 8096) (i32.const 49536) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4224) (i32.const 5920) (i32.const 8640) (i32.const 85504) (local.get $nunatakPeriodS) (f64.const 0.5) (i32.const 1) (i32.const 1))
      )
    )

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $rowOutletWarp (f64.load (i32.add (i32.const 6464) (local.get $idx8))))
        (local.set $absU (f64.load (i32.add (i32.const 7008) (local.get $idx8))))
        (local.set $domeProfile (f64.load (i32.add (i32.const 9184) (local.get $idx8))))
        (local.set $outletReach (f64.load (i32.add (i32.const 9728) (local.get $idx8))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $macroFbm (f64.load (i32.add (i32.const 13568) (local.get $idx8))))
            (local.set $coastalBay
              (call $smoothstep (f64.const 0.76) (f64.const 0.96) (f64.add (local.get $absU) (f64.mul (local.get $macroFbm) (f64.const 0.14))))
            )
            (local.set $outletPhase
              (call $floorMod1
                (f64.add
                  (f64.add
                    (f64.mul (f64.load (i32.add (i32.const 4288) (i32.shl (local.get $col) (i32.const 3)))) (local.get $outlets))
                    (local.get $rowOutletWarp)
                  )
                  (f64.mul (f64.const 0.25) (local.get $macroFbm))
                )
              )
            )
            (local.set $outletDist (f64.mul (f64.abs (f64.sub (local.get $outletPhase) (f64.const 0.5))) (f64.const 2.0)))
            (local.set $outletMask
              (f64.mul
                (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.06) (f64.const 0.24) (local.get $outletDist)))
                (local.get $outletReach)
              )
            )

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $snowDriftH
                  (f64.mul (f64.mul (f64.load (i32.add (i32.const 49536) (local.get $idx8))) (local.get $amp)) (f64.const 0.08))
                )
                (local.set $massifRidge (f64.load (i32.add (i32.const 85504) (local.get $idx8))))
              )
              (else
                (local.set $snowDriftH (f64.const 0.0))
                (local.set $massifRidge (f64.const 0.35))
              )
            )

            (local.set $nunatakSignal
              (f64.add
                (f64.mul (local.get $massifRidge) (f64.const 0.65))
                (f64.mul (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 0.35))
              )
            )
            (local.set $nunatakMask
              (f64.mul
                (f64.mul
                  (call $smoothstep (f64.const 0.48) (f64.const 0.92) (local.get $nunatakSignal))
                  (f64.sub (f64.const 1.0) (local.get $outletMask))
                )
                (f64.sub (f64.const 1.0) (f64.mul (local.get $coastalBay) (f64.const 0.8)))
              )
            )
            (local.set $nunatakShoulder
              (f64.mul (local.get $nunatakMask) (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $nunatakMask))))
            )
            (local.set $nunatakSpireH
              (f64.add
                (f64.mul (f64.mul (local.get $nunatakShoulder) (local.get $amp)) (f64.const 0.44))
                (f64.mul (f64.mul (local.get $nunatakMask) (local.get $snowDriftH)) (f64.const 0.4))
              )
            )

            (local.set $iceDomeH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.18) (f64.mul (f64.const 0.44) (local.get $domeProfile)))
                    (f64.mul (local.get $macroFbm) (f64.const 0.14))
                  )
                  (local.get $amp)
                )
                (local.get $snowDriftH)
              )
            )
            (local.set $outletFloorH
              (f64.add
                (f64.mul (f64.const -0.18) (local.get $amp))
                (f64.mul (local.get $snowDriftH) (f64.const 0.25))
              )
            )
            (local.set $cutMask (f64.max (f64.mul (local.get $outletMask) (f64.const 0.88)) (local.get $coastalBay)))
            (local.set $h
              (f64.add
                (f64.mul (f64.add (local.get $iceDomeH) (local.get $nunatakSpireH)) (f64.sub (f64.const 1.0) (local.get $cutMask)))
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $outletFloorH) (f64.sub (f64.const 1.0) (local.get $coastalBay)))
                    (f64.mul (local.get $bayFloorH) (local.get $coastalBay))
                  )
                  (local.get $cutMask)
                )
              )
            )

            (f32.store (i32.add (i32.const 13568) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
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
                    (if (f64.gt (local.get $nunatakMask) (f64.const 0.32))
                      (then (local.set $mat (local.get $idRock)))
                      (else
                        (if (i32.and (f64.lt (local.get $h) (f64.const 3.5)) (f64.gt (local.get $outletMask) (f64.const 0.25)))
                          (then (local.set $mat (local.get $idSand)))
                          (else
                            (if (i32.and (f64.gt (local.get $outletMask) (f64.const 0.48)) (f64.lt (local.get $h) (f64.const 36.0)))
                              (then (local.set $mat (local.get $idRock)))
                              (else (local.set $mat (local.get $idSnow)))
                            )
                          )
                        )
                      )
                    )
                  )
                )
                (i32.store8
                  (i32.add (i32.const 121472) (i32.add (i32.mul (local.get $mRow) (i32.const 65)) (local.get $mCol)))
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
    (f64.store (i32.const 4240) (local.get $minH))
    (f64.store (i32.const 4248) (local.get $maxH))
  )
)
