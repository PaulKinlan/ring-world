;; Zero-import deterministic worldgen terrain kernel for `terraced-garden-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macroFbm)
;;   4160..4223     H0_LOCAL_FBM[16] (i32 octave start hashes for local parkland fbm)
;;   4224..4239     OUT_MINMAX[2] (f64 minH, maxH)
;;   4288..4823     COL_MACRO_X[67] (f64)
;;   4832..5367     COL_LX[67] (f64)
;;   5376..5911     COL_ORCHARD_SIN_S[67] (f64, precomputed via @arcward/detmath dsin)
;;   5920..6455     COL_FEEDER_DIST[67] (f64, precomputed via floorMod)
;;   6464..6999     ROW_ORCHARD_COS_U[67] (f64, precomputed via @arcward/detmath dcos)
;;   7008..7543     ROW_ABS_U[67] (f64)
;;   7552..8087     ROW_MACRO_Y[67] (f64)
;;   8096..8631     ROW_LY[67] (f64)
;;   8640..9175     ROW_VALLEY_SLOPE[67] (f64)
;;   9184..9719     ROW_MAIN_CANAL_CUT[67] (f64)
;;   9728..10263    ROW_FEEDER_REACH[67] (f64)
;;   10272..10807   ROW_MAIN_BANK_LIP[67] (f64)
;;   10816..11351   WORK_X[67] (f64)
;;   11360..11895   WORK_Y[67] (f64)
;;   11904..12171   COL_SPAN_END[67] (i32 per-column same-cell end index)
;;   12176..12711   COL_HPAIR[67] (67 x 8 B: hx0:i32, hx1:i32)
;;   12720..13255   COL_TX[67] (f64)
;;   13264..13799   COL_SX[67] (f64)
;;   14080..49991   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 14080..32035 in-place)
;;   50048..85959   BUF_B[4489] (f64 localFbm)
;;   86016..90240   OUT_MAT[4225] (u8 65x65 material IDs)
;;   90256..90791   COL_U[67] (f64 fade(tx))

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

  ;; Separable 67x67 fbm2 evaluator using cell-span grouping + i32x4 hashing + f64x2 pair streams.
  (func $accumFbm
    (param $h0Base i32)
    (param $colXPtr i32)
    (param $rowYPtr i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)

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
    (local $hxPair i64)
    (local $prevHxPair i64)
    (local $spanEnd i32)
    (local $pairLimit i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00 f64)
    (local $gy00ty f64)
    (local $gx10 f64)
    (local $gy10ty f64)
    (local $gx01 f64)
    (local $gy01sy f64)
    (local $gx11 f64)
    (local $gy11sy f64)
    (local $a f64)
    (local $b f64)
    (local $term f64)
    (local $yMixVec v128)
    (local $gIdxVec v128)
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
    (local $tVec v128)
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
          (i32.add (i32.const 10816) (local.get $c8))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 11360) (local.get $c8))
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
        (local.set $ampVec (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x (f64.load (i32.add (i32.const 10816) (local.get $c8))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (i32.store (i32.add (i32.const 12176) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store (i32.add (i32.const 12180) (local.get $c8)) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store (i32.add (i32.const 12720) (local.get $c8)) (local.get $tx))
            (f64.store (i32.add (i32.const 13264) (local.get $c8)) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store (i32.add (i32.const 90256) (local.get $c8)) (call $fade (local.get $tx)))
            (f64.store (i32.add (i32.const 10816) (local.get $c8)) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $spanEnd (i32.const 67))
        (i32.store (i32.add (i32.const 11904) (i32.const 264)) (local.get $spanEnd))
        (local.set $prevHxPair (i64.load (i32.add (i32.const 12176) (i32.const 528))))
        (local.set $col (i32.const 65))
        (block $spanScanDone
          (loop $spanScanLp
            (br_if $spanScanDone (i32.lt_s (local.get $col) (i32.const 0)))
            (local.set $hxPair (i64.load (i32.add (i32.const 12176) (i32.shl (local.get $col) (i32.const 3)))))
            (if (i64.ne (local.get $hxPair) (local.get $prevHxPair))
              (then
                (local.set $spanEnd (i32.add (local.get $col) (i32.const 1)))
                (local.set $prevHxPair (local.get $hxPair))
              )
            )
            (i32.store (i32.add (i32.const 11904) (i32.shl (local.get $col) (i32.const 2))) (local.get $spanEnd))
            (local.set $col (i32.add (local.get $col) (i32.const -1)))
            (br $spanScanLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 11360) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store (i32.add (i32.const 11360) (i32.shl (local.get $row) (i32.const 3))) (f64.mul (local.get $y) (f64.const 2.0)))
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
                (local.set $spanEnd (i32.load (i32.add (i32.const 11904) (i32.shl (local.get $col) (i32.const 2)))))
                (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $gIdxVec (call $hash4GradMix (i32.add (i32.const 12176) (local.get $c8)) (local.get $yMixVec)))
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
                        (local.set $txVec (v128.load align=8 (i32.add (i32.const 12720) (local.get $c8))))
                        (local.set $sxVec (v128.load align=8 (i32.add (i32.const 13264) (local.get $c8))))
                        (local.set $uVec (v128.load align=8 (i32.add (i32.const 90256) (local.get $c8))))

                        (local.set $d00v (f64x2.add (f64x2.mul (local.get $gx00v) (local.get $txVec)) (local.get $gy00tyV)))
                        (local.set $d10v (f64x2.add (f64x2.mul (local.get $gx10v) (local.get $sxVec)) (local.get $gy10tyV)))
                        (local.set $d01v (f64x2.add (f64x2.mul (local.get $gx01v) (local.get $txVec)) (local.get $gy01syV)))
                        (local.set $d11v (f64x2.add (f64x2.mul (local.get $gx11v) (local.get $sxVec)) (local.get $gy11syV)))

                        (local.set $av (f64x2.add (local.get $d00v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d10v) (local.get $d00v)))))
                        (local.set $bv (f64x2.add (local.get $d01v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d11v) (local.get $d01v)))))
                        (local.set $tVec (f64x2.mul (local.get $ampVec) (f64x2.add (local.get $av) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bv) (local.get $av))))))
                        (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
                        (if (i32.eqz (local.get $o))
                          (then (v128.store align=8 (local.get $outAddr) (local.get $tVec)))
                          (else (v128.store align=8 (local.get $outAddr) (f64x2.add (v128.load align=8 (local.get $outAddr)) (local.get $tVec))))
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
                    (local.set $tx (f64.load (i32.add (i32.const 12720) (local.get $c8))))
                    (local.set $sx (f64.load (i32.add (i32.const 13264) (local.get $c8))))
                    (local.set $u (f64.load (i32.add (i32.const 90256) (local.get $c8))))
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
                    (local.set $term (f64.mul (local.get $amp) (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a))))))
                    (local.set $outAddr (i32.add (local.get $outRowBase) (local.get $c8)))
                    (if (i32.eqz (local.get $o))
                      (then (f64.store (local.get $outAddr) (local.get $term)))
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

  (func $classifyTerracedMat
    (param $h f64)
    (param $canalMask f64)
    (param $combinedRiser f64)
    (param $seaLevelM f64)
    (param $snowThr f64)
    (param $isCaps i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idGrass i32)
    (result i32)
    (select
      (local.get $idWater)
      (select
        (local.get $idSand)
        (select
          (local.get $idRock)
          (select
            (local.get $idSnow)
            (local.get $idGrass)
            (i32.and (i32.eqz (local.get $isCaps)) (f64.gt (local.get $h) (local.get $snowThr)))
          )
          (f64.gt (local.get $combinedRiser) (f64.const 0.36))
        )
        (i32.or (f64.gt (local.get $canalMask) (f64.const 0.18)) (f64.lt (local.get $h) (f64.const 3.4)))
      )
      (f64.le (local.get $h) (local.get $seaLevelM))
    )
  )

  ;; Evaluates a complete 67x67 terraced-garden-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalTerracedGardenTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $circumferenceM f64)
    (param $landingRadiusM f64)
    (param $amp f64)
    (param $canalBedH f64)
    (param $isCaps i32)
    (param $builderFirstPeriodX f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localFirstPeriodX f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idGrass i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $col8 i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mRowOff i32)
    (local $matRowValid i32)
    (local $hasLocal i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $absUM f64)
    (local $inOrchardBand i32)
    (local $nearLanding i32)
    (local $snowThr f64)
    (local $h f64)
    (local $absUV v128)
    (local $zeroV v128)
    (local $oneV v128)
    (local $halfV v128)
    (local $ampV v128)
    (local $canalBedHV v128)
    (local $circMV v128)
    (local $landRadMV v128)
    (local $orchardCosUV v128)
    (local $valleySlopeV v128)
    (local $mainCanalCutV v128)
    (local $feederReachV v128)
    (local $mainBankLipV v128)
    (local $absUMV v128)
    (local $rawProfileV v128)
    (local $scaledV v128)
    (local $stepIdxV v128)
    (local $stepFracV v128)
    (local $terracedNormV v128)
    (local $riserMaskV v128)
    (local $orchardWaveV v128)
    (local $orchardSinkV v128)
    (local $orchardCondV v128)
    (local $feederDistV v128)
    (local $canalMaskV v128)
    (local $feederBankLipV v128)
    (local $combinedRiserV v128)
    (local $detailHV v128)
    (local $benchBaseHV v128)
    (local $sWrapMV v128)
    (local $distV v128)
    (local $landMaskV v128)
    (local $hV v128)
    (local $minHV v128)
    (local $maxHV v128)

    ;; Precompute row arrays.
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $absUV (f64x2.splat (local.get $absU)))
        (f64.store (i32.add (i32.const 7008) (local.get $idx8)) (local.get $absU))
        (f64.store (i32.add (i32.const 7552) (local.get $idx8)) (f64.mul (local.get $uNorm) (f64.const 2.5)))
        (f64.store (i32.add (i32.const 8096) (local.get $idx8)) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (f64.store (i32.add (i32.const 8640) (local.get $idx8)) (f64x2.extract_lane 0 (call $smoothstep2 (f64.const 0.06) (f64.const 0.96) (local.get $absUV))))
        (f64.store (i32.add (i32.const 9184) (local.get $idx8)) (f64.sub (f64.const 1.0) (f64x2.extract_lane 0 (call $smoothstep2 (f64.const 0.045) (f64.const 0.085) (local.get $absUV)))))
        (f64.store (i32.add (i32.const 9728) (local.get $idx8)) (f64.sub (f64.const 1.0) (f64x2.extract_lane 0 (call $smoothstep2 (f64.const 0.72) (f64.const 0.86) (local.get $absUV)))))
        (f64.store
          (i32.add (i32.const 10272) (local.get $idx8))
          (f64.mul
            (f64x2.extract_lane 0 (call $smoothstep2 (f64.const 0.04) (f64.const 0.075) (local.get $absUV)))
            (f64.sub (f64.const 1.0) (f64x2.extract_lane 0 (call $smoothstep2 (f64.const 0.085) (f64.const 0.115) (local.get $absUV))))
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Evaluate macroFbm -> BUF_A, and optional localFbm -> BUF_B.
    (call $accumFbm (i32.const 4096) (i32.const 4288) (i32.const 7552) (i32.const 14080) (local.get $builderFirstPeriodX) (local.get $builderGain) (local.get $builderOct))
    (local.set $hasLocal (i32.gt_s (local.get $localOct) (i32.const 0)))
    (if (local.get $hasLocal)
      (then
        (call $accumFbm (i32.const 4160) (i32.const 4832) (i32.const 8096) (i32.const 50048) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct))
      )
    )

    (local.set $zeroV (f64x2.splat (f64.const 0.0)))
    (local.set $oneV (f64x2.splat (f64.const 1.0)))
    (local.set $halfV (f64x2.splat (f64.const 0.5)))
    (local.set $ampV (f64x2.splat (local.get $amp)))
    (local.set $canalBedHV (f64x2.splat (local.get $canalBedH)))
    (local.set $circMV (f64x2.splat (local.get $circumferenceM)))
    (local.set $landRadMV (f64x2.splat (local.get $landingRadiusM)))
    (local.set $snowThr (f64.mul (local.get $amp) (f64.const 0.96)))
    (local.set $minHV (f64x2.splat (f64.const inf)))
    (local.set $maxHV (f64x2.splat (f64.const -inf)))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $orchardCosUV (f64x2.splat (f64.load (i32.add (i32.const 6464) (local.get $idx8)))))
        (local.set $absU (f64.load (i32.add (i32.const 7008) (local.get $idx8))))
        (local.set $absUM (f64.abs (f64.mul (f64.const 4096.0) (f64.load (i32.add (i32.const 8096) (local.get $idx8))))))
        (local.set $absUMV (f64x2.splat (local.get $absUM)))
        (local.set $inOrchardBand (i32.and (f64.gt (local.get $absU) (f64.const 0.2)) (f64.lt (local.get $absU) (f64.const 0.82))))
        (local.set $nearLanding (f64.lt (local.get $absUM) (local.get $landingRadiusM)))
        (local.set $valleySlopeV (f64x2.splat (f64.load (i32.add (i32.const 8640) (local.get $idx8)))))
        (local.set $mainCanalCutV (f64x2.splat (f64.load (i32.add (i32.const 9184) (local.get $idx8)))))
        (local.set $feederReachV (f64x2.splat (f64.load (i32.add (i32.const 9728) (local.get $idx8)))))
        (local.set $mainBankLipV (f64x2.splat (f64.load (i32.add (i32.const 10272) (local.get $idx8)))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $matRowValid (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65))))
        (local.set $mRowOff (i32.add (i32.const 86016) (i32.mul (local.get $mRow) (i32.const 65))))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $rawProfileV
              (f64x2.min
                (f64x2.max
                  (f64x2.add
                    (f64x2.mul (local.get $valleySlopeV) (f64x2.splat (f64.const 0.72)))
                    (f64x2.mul
                      (f64x2.add
                        (f64x2.mul (v128.load align=8 (i32.add (i32.const 14080) (local.get $idx8))) (local.get $halfV))
                        (local.get $halfV)
                      )
                      (f64x2.splat (f64.const 0.28))
                    )
                  )
                  (local.get $zeroV)
                )
                (local.get $oneV)
              )
            )
            (local.set $scaledV (f64x2.mul (local.get $rawProfileV) (f64x2.splat (f64.const 8.0))))
            (local.set $stepIdxV (f64x2.floor (local.get $scaledV)))
            (local.set $stepFracV (f64x2.sub (local.get $scaledV) (local.get $stepIdxV)))
            (local.set $terracedNormV
              (f64x2.div
                (f64x2.add (local.get $stepIdxV) (call $smoothstep2 (f64.const 0.76) (f64.const 0.96) (local.get $stepFracV)))
                (f64x2.splat (f64.const 8.0))
              )
            )
            (local.set $riserMaskV
              (f64x2.mul
                (call $smoothstep2 (f64.const 0.72) (f64.const 0.84) (local.get $stepFracV))
                (f64x2.sub (local.get $oneV) (call $smoothstep2 (f64.const 0.92) (f64.const 0.99) (local.get $stepFracV)))
              )
            )

            (local.set $orchardSinkV (local.get $zeroV))
            (if (local.get $inOrchardBand)
              (then
                (local.set $orchardWaveV (f64x2.mul (v128.load align=8 (i32.add (i32.const 5376) (local.get $col8))) (local.get $orchardCosUV)))
                (local.set $orchardCondV
                  (v128.and
                    (f64x2.lt (local.get $riserMaskV) (f64x2.splat (f64.const 0.2)))
                    (f64x2.gt (local.get $orchardWaveV) (f64x2.splat (f64.const 0.52)))
                  )
                )
                (local.set $orchardSinkV
                  (v128.bitselect
                    (f64x2.mul (f64x2.mul (f64x2.sub (local.get $orchardWaveV) (f64x2.splat (f64.const 0.52))) (local.get $ampV)) (f64x2.splat (f64.const 0.08)))
                    (local.get $zeroV)
                    (local.get $orchardCondV)
                  )
                )
              )
            )

            (local.set $feederDistV (v128.load align=8 (i32.add (i32.const 5920) (local.get $col8))))
            (local.set $canalMaskV
              (f64x2.max
                (local.get $mainCanalCutV)
                (f64x2.mul
                  (f64x2.sub (local.get $oneV) (call $smoothstep2 (f64.const 0.035) (f64.const 0.085) (local.get $feederDistV)))
                  (local.get $feederReachV)
                )
              )
            )
            (local.set $feederBankLipV
              (f64x2.mul
                (f64x2.mul
                  (call $smoothstep2 (f64.const 0.03) (f64.const 0.07) (local.get $feederDistV))
                  (f64x2.sub (local.get $oneV) (call $smoothstep2 (f64.const 0.085) (f64.const 0.12) (local.get $feederDistV)))
                )
                (local.get $feederReachV)
              )
            )
            (local.set $combinedRiserV
              (f64x2.min
                (f64x2.max
                  (f64x2.max (local.get $riserMaskV) (f64x2.mul (f64x2.add (local.get $mainBankLipV) (local.get $feederBankLipV)) (f64x2.splat (f64.const 0.7))))
                  (local.get $zeroV)
                )
                (local.get $oneV)
              )
            )

            (local.set $detailHV (local.get $zeroV))
            (if (local.get $hasLocal)
              (then
                (local.set $detailHV
                  (f64x2.mul
                    (f64x2.mul
                      (f64x2.mul (v128.load align=8 (i32.add (i32.const 50048) (local.get $idx8))) (local.get $ampV))
                      (f64x2.splat (f64.const 0.045))
                    )
                    (f64x2.sub (local.get $oneV) (f64x2.mul (local.get $riserMaskV) (f64x2.splat (f64.const 0.65))))
                  )
                )
              )
            )

            (local.set $benchBaseHV
              (f64x2.add
                (f64x2.sub
                  (f64x2.add (f64x2.splat (f64.const 6.0)) (f64x2.mul (local.get $terracedNormV) (local.get $ampV)))
                  (local.get $orchardSinkV)
                )
                (local.get $detailHV)
              )
            )
            ;; Square landing terrace at s = 0/C, u = 0. COL_LX uses 4096 m cells.
            (if (local.get $nearLanding)
              (then
                (local.set $sWrapMV (f64x2.mul (f64x2.splat (f64.const 4096.0)) (v128.load align=8 (i32.add (i32.const 4832) (local.get $col8)))))
                (local.set $distV
                  (f64x2.max
                    (local.get $absUMV)
                    (f64x2.min (local.get $sWrapMV) (f64x2.sub (local.get $circMV) (local.get $sWrapMV)))
                  )
                )
                (local.set $landMaskV (f64x2.lt (local.get $distV) (local.get $landRadMV)))
                (local.set $benchBaseHV (v128.bitselect (f64x2.splat (f64.const 12.0)) (local.get $benchBaseHV) (local.get $landMaskV)))
                (local.set $combinedRiserV (v128.bitselect (local.get $zeroV) (local.get $combinedRiserV) (local.get $landMaskV)))
                (local.set $canalMaskV
                  (v128.bitselect
                    (call $smoothstep2 (f64.mul (f64.const 0.5) (local.get $landingRadiusM)) (local.get $landingRadiusM) (local.get $distV))
                    (local.get $canalMaskV)
                    (local.get $landMaskV)
                  )
                )
              )
            )
            (local.set $hV
              (f64x2.add
                (f64x2.mul (local.get $benchBaseHV) (f64x2.sub (local.get $oneV) (local.get $canalMaskV)))
                (f64x2.mul (local.get $canalBedHV) (local.get $canalMaskV))
              )
            )

            (if (i32.lt_s (local.get $col) (i32.const 66))
              (then
                (v128.store64_lane align=4 0
                  (i32.add (i32.const 14080) (i32.shl (local.get $idx) (i32.const 2)))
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
                          (call $classifyTerracedMat
                            (f64x2.extract_lane 0 (local.get $hV))
                            (f64x2.extract_lane 0 (local.get $canalMaskV))
                            (f64x2.extract_lane 0 (local.get $combinedRiserV))
                            (local.get $seaLevelM) (local.get $snowThr) (local.get $isCaps)
                            (local.get $idWater) (local.get $idSand) (local.get $idRock) (local.get $idSnow) (local.get $idGrass)
                          )
                        )
                      )
                    )
                    (i32.store8
                      (i32.add (local.get $mRowOff) (local.get $col))
                      (call $classifyTerracedMat
                        (f64x2.extract_lane 1 (local.get $hV))
                        (f64x2.extract_lane 1 (local.get $canalMaskV))
                        (f64x2.extract_lane 1 (local.get $combinedRiserV))
                        (local.get $seaLevelM) (local.get $snowThr) (local.get $isCaps)
                        (local.get $idWater) (local.get $idSand) (local.get $idRock) (local.get $idSnow) (local.get $idGrass)
                      )
                    )
                  )
                )
                (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
              )
              (else
                (local.set $h (f64x2.extract_lane 0 (local.get $hV)))
                (f32.store (i32.add (i32.const 14080) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
                (local.set $minHV (f64x2.min (local.get $minHV) (f64x2.splat (local.get $h))))
                (local.set $maxHV (f64x2.max (local.get $maxHV) (f64x2.splat (local.get $h))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
              )
            )
            (local.set $col (i32.add (local.get $col) (i32.const 2)))
            (br $outColLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $outRowLp)
      )
    )
    (f64.store (i32.const 4224) (f64.min (f64x2.extract_lane 0 (local.get $minHV)) (f64x2.extract_lane 1 (local.get $minHV))))
    (f64.store (i32.const 4232) (f64.max (f64x2.extract_lane 0 (local.get $maxHV)) (f64x2.extract_lane 1 (local.get $maxHV))))
  )
)
