;; Zero-import deterministic worldgen terrain kernel for `redwood-calderas-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223     H0_LOCAL[16] (i32 octave start hashes for local detail field)
;;   4224..4287     H0_FLOOR[16] (i32 octave start hash for floor fbm field)
;;   4288..4351     H0_RIDGE[16] (i32 octave start hash for gully ridged field)
;;   4352..4367     OUT_MINMAX[2] (f64 minH, maxH)
;;   4416..4951     COL_MACRO_X[67] (f64)
;;   4960..5495     COL_LX[67] (f64)
;;   5504..6039     COL_CX[67] (f64)
;;   6048..6583     COL_RING_WAVE[67] (f64)
;;   6592..7127     COL_CENTER_WAVE[67] (f64)
;;   7136..7671     COL_OPTB_VAL[67] (f64: windowH if isWin else shoulder)
;;   7680..8215     ROW_MACROY[67] (f64)
;;   8224..8759     ROW_LY[67] (f64)
;;   8768..9303     ROW_CY[67] (f64)
;;   9312..9847     WORK_X[67] (f64 wrapped column coords per octave)
;;   9856..10391    WORK_Y[67] (f64 row coords per octave)
;;   10400..12543   COL_PREP[67] (67 x 32 B: fxI:i32, x1I:i32, tx:f64, sx:f64, u:f64)
;;   12544..48455   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 12544..30499 in-place)
;;   48512..84423   BUF_B[4489] (f64 detail fbm2)
;;   84480..120391  BUF_C[4489] (f64 gullyRidge ridged2)
;;   120448..124672 OUT_MAT[4225] (u8 65x65 material IDs)
;;   124736..124802 COL_OPTB_FLAGS[67] (u8: bit 0 = isWindow, bit 1 = isMullion)

(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $highWord (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  ;; Exact Veltkamp-splitting hypotenuse matching @arcward/detmath dhypot bit-for-bit.
  (func $dhypot (param $xIn f64) (param $yIn f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $t f64)
    (local $ex i32)
    (local $ey i32)
    (local $z f64)
    (local $c f64)
    (local $h f64)
    (local $l f64)
    (local $hx f64)
    (local $lx f64)
    (local $hy f64)
    (local $ly f64)

    (local.set $x (f64.abs (local.get $xIn)))
    (local.set $y (f64.abs (local.get $yIn)))
    (if (i32.or (f64.eq (local.get $x) (f64.const inf)) (f64.eq (local.get $y) (f64.const inf)))
      (then (return (f64.const inf)))
    )
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ne (local.get $y) (local.get $y)))
      (then (return (f64.const nan)))
    )
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $t (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $t))
      )
    )
    (if (f64.eq (local.get $y) (f64.const 0.0)) (then (return (local.get $x))))
    (local.set $ex (i32.shr_s (call $highWord (local.get $x)) (i32.const 20)))
    (local.set $ey (i32.shr_s (call $highWord (local.get $y)) (i32.const 20)))
    (if (i32.gt_s (i32.sub (local.get $ex) (local.get $ey)) (i32.const 64))
      (then (return (f64.add (local.get $x) (local.get $y))))
    )
    (local.set $z (f64.const 1.0))
    (if (i32.gt_s (local.get $ex) (i32.const 1533))
      (then
        (local.set $z (f64.const 0x1.0000000000000p+700))
        (local.set $x (f64.mul (local.get $x) (f64.const 0x1.0000000000000p-700)))
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1.0000000000000p-700)))
      )
      (else
        (if (i32.lt_s (local.get $ey) (i32.const 573))
          (then
            (local.set $z (f64.const 0x1.0000000000000p-700))
            (local.set $x (f64.mul (local.get $x) (f64.const 0x1.0000000000000p+700)))
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1.0000000000000p+700)))
          )
        )
      )
    )
    (local.set $c (f64.mul (local.get $x) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $x) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $x) (local.get $h)))
    (local.set $hx (f64.mul (local.get $x) (local.get $x)))
    (local.set $lx
      (f64.add
        (f64.add
          (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hx))
          (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l))
        )
        (f64.mul (local.get $l) (local.get $l))
      )
    )
    (local.set $c (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $y) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $y) (local.get $h)))
    (local.set $hy (f64.mul (local.get $y) (local.get $y)))
    (local.set $ly
      (f64.add
        (f64.add
          (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hy))
          (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l))
        )
        (f64.mul (local.get $l) (local.get $l))
      )
    )
    (f64.mul
      (local.get $z)
      (f64.sqrt
        (f64.add
          (f64.add (f64.add (local.get $ly) (local.get $lx)) (local.get $hy))
          (local.get $hx)
        )
      )
    )
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f))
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

  (func $perlinCell
    (param $h0 i32)
    (param $pOff i32)
    (param $fyI i32)
    (param $y1I i32)
    (param $ty f64)
    (param $sy f64)
    (param $v f64)
    (result f64)

    (local $hx0 i32)
    (local $hx1 i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $tx f64)
    (local $sx f64)
    (local $u f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)

    (local.set $hx0 (call $hashLane (local.get $h0) (i32.load offset=0 (local.get $pOff))))
    (local.set $hx1 (call $hashLane (local.get $h0) (i32.load offset=4 (local.get $pOff))))
    (local.set $i00 (call $gIdx (local.get $hx0) (local.get $fyI)))
    (local.set $i10 (call $gIdx (local.get $hx1) (local.get $fyI)))
    (local.set $i01 (call $gIdx (local.get $hx0) (local.get $y1I)))
    (local.set $i11 (call $gIdx (local.get $hx1) (local.get $y1I)))
    (local.set $tx (f64.load offset=8 (local.get $pOff)))
    (local.set $sx (f64.load offset=16 (local.get $pOff)))
    (local.set $u (f64.load offset=24 (local.get $pOff)))

    (local.set $d00 (f64.add (f64.mul (f64.load (local.get $i00)) (local.get $tx)) (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i00))) (local.get $ty))))
    (local.set $d10 (f64.add (f64.mul (f64.load (local.get $i10)) (local.get $sx)) (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i10))) (local.get $ty))))
    (local.set $d01 (f64.add (f64.mul (f64.load (local.get $i01)) (local.get $tx)) (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i01))) (local.get $sy))))
    (local.set $d11 (f64.add (f64.mul (f64.load (local.get $i11)) (local.get $sx)) (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i11))) (local.get $sy))))

    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
    (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a))))
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator (firstPeriodY = 0) matching @arcward/noise bit-for-bit.
  ;; Leaves COL_PREP[0..66] populated with the final octave's cell parameters.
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
    (local $r f64)
    (local $term f64)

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

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $x (f64.load (i32.add (i32.const 9312) (i32.shl (local.get $col) (i32.const 3)))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 5))))
            (i32.store offset=0 (local.get $pOff) (call $toI32 (local.get $fx)))
            (i32.store offset=4 (local.get $pOff) (call $toI32 (local.get $x1)))
            (f64.store offset=8 (local.get $pOff) (local.get $tx))
            (f64.store offset=16 (local.get $pOff) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=24 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store
              (i32.add (i32.const 9312) (i32.shl (local.get $col) (i32.const 3)))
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

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $n
                  (call $perlinCell
                    (local.get $h0)
                    (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 5)))
                    (local.get $fyI) (local.get $y1I) (local.get $ty) (local.get $sy) (local.get $v)
                  )
                )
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
        (f64.store (local.get $outAddr) (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $normLp)
      )
    )
  )

  ;; Evaluates a complete 67x67 redwood-calderas-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalRedwoodCalderasTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $cPeriod f64)
    (param $cScaleU f64)
    (param $baseLakeBedH f64)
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
    (local $rowLakeFade f64)
    (local $rowSpringFade f64)
    (local $rimBackdrop f64)
    (local $cyCoord f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $h0Floor i32)
    (local $macroFbm f64)
    (local $centerU f64)
    (local $radialDist f64)
    (local $detailH f64)
    (local $gullyRidge f64)
    (local $floorFbm f64)
    (local $centralLake f64)
    (local $springPool f64)
    (local $lakeMask f64)
    (local $craterCollar f64)
    (local $amphitheaterStep f64)
    (local $rimWallMask f64)
    (local $shoreMask f64)
    (local $mistFloorH f64)
    (local $craterRimH f64)
    (local $lakeBedH f64)
    (local $rawH f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

    ;; Precompute per-row noise coordinates into ROW_MACROY, ROW_LY, ROW_CY.
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (f64.store (i32.add (i32.const 7680) (local.get $row8)) (f64.mul (local.get $uNorm) (f64.const 2.0)))
        (f64.store (i32.add (i32.const 8224) (local.get $row8)) (f64.mul (local.get $uM) (f64.const 0x1.0p-12)))
        (f64.store (i32.add (i32.const 8768) (local.get $row8)) (f64.mul (local.get $uM) (local.get $cScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Bulk noise fields: macroFbm -> BUF_A, detail -> BUF_B, gullyRidge -> BUF_C (leaving COL_PREP for cx).
    (call $accumField (i32.const 4096) (i32.const 4416) (i32.const 7680) (i32.const 12544) (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 4960) (i32.const 8224) (i32.const 48512) (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4288) (i32.const 5504) (i32.const 8768) (i32.const 84480) (local.get $cPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
      )
    )

    (local.set $h0Floor (i32.load (i32.const 4224)))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))

    (block $rowsDone
      (loop $rowsLp
        (br_if $rowsDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $rowLakeFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.68) (f64.const 0.9) (local.get $absU))))
        (local.set $rowSpringFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.7) (f64.const 0.92) (local.get $absU))))
        (local.set $rimBackdrop (call $smoothstep (f64.const 0.68) (f64.const 0.96) (local.get $absU)))

        (if (i32.gt_s (local.get $localOct) (i32.const 0))
          (then
            (local.set $cyCoord (f64.add (f64.load (i32.add (i32.const 8768) (local.get $row8))) (f64.const 0.0)))
            (local.set $fy (f64.floor (local.get $cyCoord)))
            (local.set $ty (f64.sub (local.get $cyCoord) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
          )
        )

        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mRowOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colsDone
          (loop $colsLp
            (br_if $colsDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $flags (i32.load8_u (i32.add (i32.const 124736) (local.get $col))))
            (local.set $isWin (i32.and (local.get $optBActive) (i32.and (local.get $flags) (i32.const 1))))
            (local.set $isMul (i32.and (local.get $optBActive) (i32.ne (i32.and (local.get $flags) (i32.const 2)) (i32.const 0))))

            (if (local.get $isWin)
              (then
                (local.set $h (f64.load (i32.add (i32.const 7136) (local.get $col8))))
                (local.set $rimWallMask (f64.const 0.0))
                (local.set $shoreMask (f64.const 0.0))
              )
              (else
                (local.set $macroFbm (f64.load (i32.add (i32.const 12544) (local.get $idx8))))
                (local.set $centerU
                  (f64.add
                    (f64.load (i32.add (i32.const 6592) (local.get $col8)))
                    (f64.mul (local.get $macroFbm) (f64.const 0.14))
                  )
                )
                (local.set $radialDist
                  (call $dhypot
                    (f64.load (i32.add (i32.const 6048) (local.get $col8)))
                    (f64.mul (f64.sub (local.get $uNorm) (local.get $centerU)) (f64.const 1.32))
                  )
                )

                (if (i32.gt_s (local.get $localOct) (i32.const 0))
                  (then
                    (local.set $detailH
                      (f64.mul
                        (f64.mul (f64.load (i32.add (i32.const 48512) (local.get $idx8))) (local.get $amp))
                        (f64.const 0.01)
                      )
                    )
                    (local.set $gullyRidge (f64.load (i32.add (i32.const 84480) (local.get $idx8))))
                    (local.set $floorFbm
                      (f64.add
                        (f64.mul
                          (call $clamp
                            (call $perlinCell
                              (local.get $h0Floor)
                              (i32.add (i32.const 10400) (i32.shl (local.get $col) (i32.const 5)))
                              (local.get $fyI) (local.get $y1I) (local.get $ty) (local.get $sy) (local.get $v)
                            )
                            (f64.const -1.0)
                            (f64.const 1.0)
                          )
                          (f64.const 0.5)
                        )
                        (f64.const 0.5)
                      )
                    )
                  )
                  (else
                    (local.set $detailH (f64.const 0.0))
                    (local.set $gullyRidge (f64.const 0.4))
                    (local.set $floorFbm (f64.const 0.5))
                  )
                )

                (local.set $centralLake
                  (f64.mul
                    (f64.mul
                      (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.1) (f64.const 0.27) (local.get $radialDist)))
                      (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.32) (f64.const 0.56) (local.get $floorFbm)))
                    )
                    (local.get $rowLakeFade)
                  )
                )
                (local.set $springPool
                  (f64.mul
                    (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.06) (f64.const 0.15) (local.get $radialDist)))
                    (local.get $rowSpringFade)
                  )
                )
                (local.set $lakeMask
                  (call $clamp
                    (f64.max (local.get $centralLake) (f64.mul (local.get $springPool) (f64.const 0.95)))
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )

                (local.set $craterCollar
                  (f64.mul
                    (call $smoothstep (f64.const 0.34) (f64.const 0.56) (local.get $radialDist))
                    (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.64) (f64.const 0.92) (local.get $radialDist)))
                  )
                )
                (local.set $amphitheaterStep
                  (f64.add
                    (f64.mul (call $smoothstep (f64.const 0.28) (f64.const 0.46) (local.get $craterCollar)) (f64.const 0.52))
                    (f64.mul (call $smoothstep (f64.const 0.58) (f64.const 0.78) (local.get $craterCollar)) (f64.const 0.48))
                  )
                )
                (local.set $rimWallMask
                  (call $clamp
                    (f64.mul
                      (f64.max
                        (f64.mul (local.get $amphitheaterStep) (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $gullyRidge))))
                        (f64.mul (local.get $rimBackdrop) (call $smoothstep (f64.const 0.36) (f64.const 0.78) (local.get $gullyRidge)))
                      )
                      (f64.sub (f64.const 1.0) (local.get $lakeMask))
                    )
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )

                (local.set $mistFloorH
                  (f64.add
                    (f64.mul
                      (f64.add
                        (f64.add
                          (f64.const 0.036)
                          (f64.mul (f64.const 0.064) (call $smoothstep (f64.const 0.2) (f64.const 0.85) (local.get $floorFbm)))
                        )
                        (f64.mul (f64.const 0.028) (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)))
                      )
                      (local.get $amp)
                    )
                    (local.get $detailH)
                  )
                )
                (local.set $craterRimH
                  (f64.add
                    (f64.mul
                      (f64.mul
                        (local.get $amphitheaterStep)
                        (f64.add
                          (f64.const 0.36)
                          (f64.mul
                            (f64.const 0.3)
                            (f64.add
                              (f64.mul (f64.const 0.55) (local.get $floorFbm))
                              (f64.mul (f64.const 0.45) (local.get $gullyRidge))
                            )
                          )
                        )
                      )
                      (local.get $amp)
                    )
                    (f64.mul
                      (f64.mul
                        (local.get $rimBackdrop)
                        (f64.add (f64.const 0.28) (f64.mul (f64.const 0.26) (local.get $floorFbm)))
                      )
                      (local.get $amp)
                    )
                  )
                )
                (local.set $lakeBedH
                  (f64.sub (local.get $baseLakeBedH) (f64.mul (f64.const 3.5) (local.get $springPool)))
                )

                (local.set $rawH
                  (f64.add
                    (f64.mul
                      (f64.add (local.get $mistFloorH) (local.get $craterRimH))
                      (f64.sub (f64.const 1.0) (local.get $lakeMask))
                    )
                    (f64.mul (local.get $lakeBedH) (local.get $lakeMask))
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
                (local.set $shoreMask
                  (f64.mul
                    (call $smoothstep (f64.const 0.16) (f64.const 0.42) (local.get $lakeMask))
                    (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.42) (f64.const 0.7) (local.get $lakeMask)))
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
                        (if (i32.and (f64.gt (local.get $shoreMask) (f64.const 0.16)) (f64.lt (local.get $h) (f64.const 10.5)))
                          (then (local.set $mat (local.get $idSand)))
                          (else
                            (if (i32.or (f64.gt (local.get $rimWallMask) (f64.const 0.36)) (f64.gt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.48))))
                              (then (local.set $mat (local.get $idRock)))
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
