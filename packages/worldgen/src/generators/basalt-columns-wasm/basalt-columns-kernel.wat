;; Zero-import deterministic worldgen terrain kernel for `basalt-columns-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047         GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095      GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159      H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223      H0_FBM[16] (i32 octave start hashes for local fbm field)
;;   4224..4231      H0_STACK[2] (i32 octave-0 hashes: [0]=stackRidge, [1]=stackFbm)
;;   4288..4351      OUT_MINMAX[2] (f64 minH, maxH)
;;   4352..4895      COL_MACRO_X[67] (f64)
;;   4896..5439      COL_LX[67] (f64)
;;   5440..5983      COL_SX[67] (f64)
;;   5984..6527      COL_COAST[67] (f64 precomputed coastline trig wave)
;;   6528..7071      ROW_MACRO_Y[67] (f64)
;;   7072..7615      ROW_LY[67] (f64)
;;   7616..8159      ROW_SY[67] (f64)
;;   8160..8703      WORK_X[67] (f64 wrapped column coords per octave)
;;   8704..9247      WORK_Y[67] (f64 scaled row coords per octave)
;;   9248..11391     COL_PREP[67] (67 * 32B: fxI, x1I, tx, sx, fadeTx)
;;   11456..47423    BUF_A[4489] (f64 macroFbm) / OUT_HEIGHTS[4489] (f32 @ 11456..29411)
;;   47424..83391    BUF_B[4489] (f64 detailFbm)
;;   83392..119359   BUF_C[4489] (f64 combined stackField)
;;   119360..123584  OUT_MAT[4225] (u8 65x65 materials)

(module
  (memory (export "mem") 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (local $t i32)
    (local.set $t (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (i32.mul (i32.rotl (local.get $t) (i32.const 17)) (i32.const 0x27d4eb2f))
  )

  (func $gDot (param $hx i32) (param $y i32) (param $dx f64) (param $dy f64) (result f64)
    (local $h i32)
    (local $idx i32)
    (local.set $h (i32.add (local.get $hx) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.mul (i32.rotl (local.get $h) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $idx (i32.shl (i32.shr_u (local.get $h) (i32.const 24)) (i32.const 3)))
    (f64.add
      (f64.mul (f64.load (local.get $idx)) (local.get $dx))
      (f64.mul (f64.load offset=2048 (local.get $idx)) (local.get $dy))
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
    (if (f64.gt (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x)
  )

  (func $clamp01 (param $x f64) (result f64)
    (call $clamp (local.get $x) (f64.const 0.0) (f64.const 1.0))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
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

  (func $sampleNoise (param $h0 i32) (param $fxI i32) (param $x1I i32) (param $fyI i32) (param $y1I i32) (param $tx f64) (param $sx f64) (param $u f64) (param $ty f64) (param $sy f64) (param $v f64) (result f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $a f64)
    (local $b f64)
    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
    (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
    (local.set $a
      (f64.add
        (call $gDot (local.get $hx0) (local.get $fyI) (local.get $tx) (local.get $ty))
        (f64.mul
          (local.get $u)
          (f64.sub
            (call $gDot (local.get $hx1) (local.get $fyI) (local.get $sx) (local.get $ty))
            (call $gDot (local.get $hx0) (local.get $fyI) (local.get $tx) (local.get $ty))
          )
        )
      )
    )
    (local.set $b
      (f64.add
        (call $gDot (local.get $hx0) (local.get $y1I) (local.get $tx) (local.get $sy))
        (f64.mul
          (local.get $u)
          (f64.sub
            (call $gDot (local.get $hx1) (local.get $y1I) (local.get $sx) (local.get $sy))
            (call $gDot (local.get $hx0) (local.get $y1I) (local.get $tx) (local.get $sy))
          )
        )
      )
    )
    (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a))))
  )

  ;; Separable 67x67 fbm2 evaluator (firstPeriodY = 0) matching @arcward/noise bit-for-bit.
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
    (local $row i32)
    (local $c8 i32)
    (local $h0 i32)
    (local $pOff i32)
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
    (local $rowOff i32)
    (local $outAddr i32)
    (local $n f64)
    (local $term f64)
    (local $one f64)
    (local $zero f64)

    (local.set $one (f64.const 1.0))
    (local.set $zero (f64.const 0.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=8160
          (local.get $c8)
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store offset=8704
          (local.get $c8)
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (local.get $c8))) (local.get $zero))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $norm (local.get $zero))
    (local.set $amp (local.get $one))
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
            (local.set $x (f64.load offset=8160 (local.get $c8)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (local.get $zero))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
            (i32.store offset=9248 (local.get $pOff) (call $toI32 (local.get $fx)))
            (i32.store offset=9252 (local.get $pOff) (call $toI32 (local.get $x1)))
            (f64.store offset=9256 (local.get $pOff) (local.get $tx))
            (f64.store offset=9264 (local.get $pOff) (f64.sub (local.get $tx) (local.get $one)))
            (f64.store offset=9272 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store offset=8160 (local.get $c8) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $row) (i32.const 3)))
            (local.set $y (f64.load offset=8704 (local.get $c8)))
            (f64.store offset=8704 (local.get $c8) (f64.mul (local.get $y) (f64.const 2.0)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (local.get $one))))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
                (local.set $n
                  (call $sampleNoise
                    (local.get $h0)
                    (i32.load offset=9248 (local.get $pOff))
                    (i32.load offset=9252 (local.get $pOff))
                    (local.get $fyI)
                    (local.get $y1I)
                    (f64.load offset=9256 (local.get $pOff))
                    (f64.load offset=9264 (local.get $pOff))
                    (f64.load offset=9272 (local.get $pOff))
                    (local.get $ty)
                    (local.get $sy)
                    (local.get $v)
                  )
                )
                (local.set $term (f64.mul (local.get $amp) (local.get $n)))
                (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if (i32.eqz (local.get $o))
                  (then (f64.store (local.get $outAddr) (f64.add (local.get $zero) (local.get $term))))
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
        (f64.store (local.get $outAddr) (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (local.get $one)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $normLp)
      )
    )
  )

  ;; Evaluates 1-octave stackRidge and stackFbm in a single pass into BUF_C (83392).
  (func $evalStackField (param $stackPeriod f64)
    (local $h0Ridge i32)
    (local $h0Fbm i32)
    (local $col i32)
    (local $row i32)
    (local $c8 i32)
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
    (local $fxI i32)
    (local $x1I i32)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $nRidge f64)
    (local $r f64)
    (local $stackRidge f64)
    (local $nFbm f64)
    (local $stackFbm f64)
    (local $one f64)
    (local $zero f64)
    (local $neg1 f64)

    (local.set $one (f64.const 1.0))
    (local.set $zero (f64.const 0.0))
    (local.set $neg1 (f64.const -1.0))
    (local.set $h0Ridge (i32.load (i32.const 4224)))
    (local.set $h0Fbm (i32.load (i32.const 4228)))

    (local.set $col (i32.const 0))
    (block $sPrepDone
      (loop $sPrepLp
        (br_if $sPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $c8 (i32.shl (local.get $col) (i32.const 3)))
        (local.set $x (call $wrapPeriod (f64.load offset=5440 (local.get $c8)) (local.get $stackPeriod)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
        (if (f64.eq (local.get $x1) (local.get $stackPeriod)) (then (local.set $x1 (local.get $zero))))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
        (i32.store offset=9248 (local.get $pOff) (call $toI32 (local.get $fx)))
        (i32.store offset=9252 (local.get $pOff) (call $toI32 (local.get $x1)))
        (f64.store offset=9256 (local.get $pOff) (local.get $tx))
        (f64.store offset=9264 (local.get $pOff) (f64.sub (local.get $tx) (local.get $one)))
        (f64.store offset=9272 (local.get $pOff) (call $fade (local.get $tx)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $sPrepLp)
      )
    )

    (local.set $row (i32.const 0))
    (block $sRowDone
      (loop $sRowLp
        (br_if $sRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $y (f64.add (f64.load offset=7616 (i32.shl (local.get $row) (i32.const 3))) (local.get $zero)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
        (local.set $v (call $fade (local.get $ty)))
        (local.set $fyI (call $toI32 (local.get $fy)))
        (local.set $y1I (call $toI32 (f64.add (local.get $fy) (local.get $one))))
        (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))

        (local.set $col (i32.const 0))
        (block $sColDone
          (loop $sColLp
            (br_if $sColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
            (local.set $fxI (i32.load offset=9248 (local.get $pOff)))
            (local.set $x1I (i32.load offset=9252 (local.get $pOff)))
            (local.set $tx (f64.load offset=9256 (local.get $pOff)))
            (local.set $sx (f64.load offset=9264 (local.get $pOff)))
            (local.set $u (f64.load offset=9272 (local.get $pOff)))

            (local.set $nRidge
              (call $sampleNoise (local.get $h0Ridge) (local.get $fxI) (local.get $x1I) (local.get $fyI) (local.get $y1I) (local.get $tx) (local.get $sx) (local.get $u) (local.get $ty) (local.get $sy) (local.get $v))
            )
            (local.set $r (f64.sub (local.get $one) (f64.abs (local.get $nRidge))))
            (local.set $stackRidge
              (call $clamp
                (f64.add (local.get $zero) (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (local.get $one)))
                (local.get $neg1)
                (local.get $one)
              )
            )

            (local.set $nFbm
              (call $clamp
                (f64.add
                  (local.get $zero)
                  (call $sampleNoise (local.get $h0Fbm) (local.get $fxI) (local.get $x1I) (local.get $fyI) (local.get $y1I) (local.get $tx) (local.get $sx) (local.get $u) (local.get $ty) (local.get $sy) (local.get $v))
                )
                (local.get $neg1)
                (local.get $one)
              )
            )
            (local.set $stackFbm (f64.add (f64.mul (local.get $nFbm) (f64.const 0.5)) (f64.const 0.5)))

            (f64.store offset=83392
              (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))
              (f64.add (f64.mul (local.get $stackRidge) (f64.const 0.58)) (f64.mul (local.get $stackFbm) (f64.const 0.42)))
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $sColLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $sRowLp)
      )
    )
  )

  ;; Evaluates a complete 67x67 basalt-columns-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalBasaltColumnsTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $stackScaleU f64)
    (param $stackPeriod f64)
    (param $coveBaseDepth f64)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)

    (local $row i32)
    (local $col i32)
    (local $r8 i32)
    (local $idx i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mPtr i32)
    (local $inMatRow i32)
    (local $hasDetail i32)
    (local $zero f64)
    (local $one f64)
    (local $half f64)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $macroFbm f64)
    (local $coastWave f64)
    (local $landCoord f64)
    (local $rawCliff f64)
    (local $scaledCliff f64)
    (local $tier f64)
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
    (local $matId i32)
    (local $minH f64)
    (local $maxH f64)

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $half (f64.const 0.5))

    (local.set $row (i32.const 0))
    (block $prepYDone
      (loop $prepYLp
        (br_if $prepYDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (local.get $one)))
        (local.set $r8 (i32.shl (local.get $row) (i32.const 3)))
        (f64.store offset=6528 (local.get $r8) (f64.mul (local.get $uNorm) (f64.const 2.2)))
        (f64.store offset=7072 (local.get $r8) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (f64.store offset=7616 (local.get $r8) (f64.mul (local.get $uM) (local.get $stackScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $prepYLp)
      )
    )

    ;; BUF_A@11456 = macroFbm, BUF_B@47424 = detailFbm, BUF_C@83392 = combined stackField.
    (call $accumFbm (i32.const 4096) (i32.const 4352) (i32.const 6528) (i32.const 11456)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct))
    (local.set $hasDetail (i32.gt_s (local.get $localOct) (i32.const 0)))
    (if (local.get $hasDetail)
      (then
        (call $accumFbm (i32.const 4160) (i32.const 4896) (i32.const 7072) (i32.const 47424)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct))
        (call $evalStackField (local.get $stackPeriod))
      )
    )

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))

    (local.set $row (i32.const 0))
    (block $evalRowDone
      (loop $evalRowLp
        (br_if $evalRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (local.get $one)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $inMatRow (i32.lt_u (local.get $mRow) (i32.const 65)))
        (local.set $mPtr (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $evalColDone
          (loop $evalColLp
            (br_if $evalColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx (i32.add (i32.mul (local.get $row) (i32.const 67)) (local.get $col)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $macroFbm (f64.load offset=11456 (local.get $idx8)))
            (local.set $coastWave
              (f64.add
                (f64.load offset=5984 (i32.shl (local.get $col) (i32.const 3)))
                (f64.mul (local.get $macroFbm) (f64.const 0.22))
              )
            )
            (local.set $landCoord (f64.sub (local.get $absU) (f64.add (f64.const 0.34) (local.get $coastWave))))

            (local.set $rawCliff (call $smoothstep (f64.const -0.04) (f64.const 0.36) (local.get $landCoord)))
            (local.set $scaledCliff (f64.mul (call $clamp01 (local.get $rawCliff)) (f64.const 4.0)))
            (local.set $tier (f64.floor (local.get $scaledCliff)))
            (local.set $steppedCliff
              (f64.mul
                (f64.add
                  (local.get $tier)
                  (call $smoothstep (f64.const 0.16) (f64.const 0.84) (f64.sub (local.get $scaledCliff) (local.get $tier)))
                )
                (f64.const 0.25)
              )
            )
            (local.set $plateauMask (call $smoothstep (f64.const 0.32) (f64.const 0.52) (local.get $landCoord)))

            (if (local.get $hasDetail)
              (then
                (local.set $detailH (f64.mul (f64.mul (f64.load offset=47424 (local.get $idx8)) (local.get $amp)) (f64.const 0.035)))
                (local.set $stackField (f64.load offset=83392 (local.get $idx8)))
              )
              (else
                (local.set $detailH (local.get $zero))
                (local.set $stackField (f64.const 0.35))
              )
            )

            (local.set $offshoreBelt
              (f64.mul
                (call $smoothstep (f64.const -0.28) (f64.const -0.06) (local.get $landCoord))
                (f64.sub (local.get $one) (call $smoothstep (f64.const 0.02) (f64.const 0.16) (local.get $landCoord)))
              )
            )
            (local.set $stackMask
              (f64.mul (call $smoothstep (f64.const 0.56) (f64.const 0.86) (local.get $stackField)) (local.get $offshoreBelt))
            )
            (local.set $stackH
              (f64.mul
                (f64.mul (local.get $stackMask) (f64.add (f64.const 0.28) (f64.mul (f64.const 0.16) (local.get $stackMask))))
                (local.get $amp)
              )
            )

            (local.set $seaMask (f64.sub (local.get $one) (call $smoothstep (f64.const -0.08) (f64.const 0.02) (local.get $landCoord))))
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
                      (f64.add (f64.const 0.14) (f64.mul (f64.const 0.12) (f64.add (f64.mul (local.get $macroFbm) (local.get $half)) (local.get $half))))
                    )
                  )
                  (local.get $amp)
                )
                (local.get $detailH)
              )
            )

            (local.set $baseH
              (f64.add
                (f64.mul (local.get $headlandH) (f64.sub (local.get $one) (local.get $seaMask)))
                (f64.mul (local.get $coveDepthH) (local.get $seaMask))
              )
            )
            (local.set $h
              (f64.add (local.get $baseH) (f64.mul (local.get $stackMask) (f64.max (local.get $zero) (f64.sub (local.get $stackH) (local.get $baseH)))))
            )

            (f32.store offset=11456 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and (local.get $inMatRow) (i32.lt_u (local.get $mCol) (i32.const 65)))
              (then
                (local.set $cliffMask (f64.mul (local.get $rawCliff) (f64.sub (local.get $one) (f64.mul (local.get $plateauMask) (f64.const 0.85)))))
                (block $matDone
                  (if (f64.le (local.get $h) (local.get $zero))
                    (then (local.set $matId (local.get $idWater)) (br $matDone))
                  )
                  (if (i32.or (f64.gt (local.get $stackMask) (f64.const 0.22)) (f64.gt (local.get $cliffMask) (f64.const 0.24)))
                    (then (local.set $matId (local.get $idRock)) (br $matDone))
                  )
                  (if (i32.and (f64.lt (local.get $h) (f64.const 3.2)) (f64.lt (local.get $plateauMask) (f64.const 0.2)))
                    (then (local.set $matId (local.get $idSand)) (br $matDone))
                  )
                  (if (f64.gt (local.get $plateauMask) (f64.const 0.45))
                    (then (local.set $matId (local.get $idGrass)))
                    (else (local.set $matId (local.get $idRock)))
                  )
                )
                (i32.store8 offset=119360 (i32.add (local.get $mPtr) (local.get $mCol)) (local.get $matId))
              )
            )

            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $evalColLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $evalRowLp)
      )
    )

    (f64.store (i32.const 4288) (local.get $minH))
    (f64.store (i32.const 4296) (local.get $maxH))
  )
)
