;; Zero-import deterministic worldgen terrain kernel for `fist-of-god-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223     H0_FBM[16] (i32 octave start hashes for local fbm field)
;;   4224..4287     H0_RIDGED[16] (i32 octave start hashes for local ridged field)
;;   4288..4351     OUT_MINMAX[2] (f64 minH, maxH)
;;   4352..4895     COL_MACRO_X[67] (f64)
;;   4896..5439     COL_LX[67] (f64)
;;   5440..5983     COL_DX[67] (f64)
;;   5984..6527     ROW_MACRO_Y[67] (f64)
;;   6528..7071     ROW_LY[67] (f64)
;;   7072..7615     WORK_X[67] (f64 wrapped column coords per octave)
;;   7616..8159     WORK_Y[67] (f64 scaled row coords per octave)
;;   8160..10303    COL_PREP[67] (67 * 32B: hx0, hx1, tx, sx, fadeTx)
;;   10304..10839   ROW_UNORM[67] (f64 clamped uNorm per row)
;;   10880..46847   BUF_A[4489] (f64 macroFbm) / OUT_HEIGHTS[4489] (f32 @ 10880..28835)
;;   46848..82815   BUF_B[4489] (f64 detailFbm)
;;   82816..118783  BUF_C[4489] (f64 ridgeVal)
;;   118784..123008 OUT_MAT[4225] (u8 65x65 materials)

(module
  (memory (export "mem") 2 2)

  (func $highWord (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl
      (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
      (i32.const 17)) (i32.const 0x27d4eb2f))
  )

  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (local $h i32)
    ;; y is already multiplied by the hash prime once per row.
    (local.set $h (i32.mul (i32.rotl (i32.add (local.get $hx) (local.get $y)) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    ;; Final xor with h >>> 16 cannot change the high byte.
    (i32.shl (i32.shr_u (local.get $h) (i32.const 24)) (i32.const 3))
  )

  ;; One lane per lattice row. Keep the two products separate before adding.
  (func $dots (param $hx i32) (param $y0 i32) (param $y1 i32)
    (param $dx v128) (param $dy v128) (result v128)
    (local $lo i32) (local $hi i32)
    (local.set $lo (call $gIdx (local.get $hx) (local.get $y0)))
    (local.set $hi (call $gIdx (local.get $hx) (local.get $y1)))
    (f64x2.add
      (f64x2.mul (v128.load64_lane 1 (local.get $hi) (v128.load64_zero (local.get $lo))) (local.get $dx))
      (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $hi) (v128.load64_zero offset=2048 (local.get $lo))) (local.get $dy)))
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

  (func $invSmooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64.sub (f64.const 1.0) (call $smoothstep (local.get $e0) (local.get $e1) (local.get $x)))
  )

  (func $bandMask (param $l0 f64) (param $l1 f64) (param $h0 f64) (param $h1 f64) (param $x f64) (result f64)
    (f64.mul
      (call $smoothstep (local.get $l0) (local.get $l1) (local.get $x))
      (call $invSmooth (local.get $h0) (local.get $h1) (local.get $x))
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

  ;; Shared Veltkamp square hi + lo helper: returns hx = x*x and writes lx to global $sqLo.
  (global $sqLo (mut f64) (f64.const 0.0))
  (func $splitSq (param $x f64) (result f64)
    (local $c f64)
    (local $h f64)
    (local $l f64)
    (local $hx f64)
    (local.set $c (f64.mul (local.get $x) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $x) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $x) (local.get $h)))
    (local.set $hx (f64.mul (local.get $x) (local.get $x)))
    (global.set $sqLo
      (f64.add
        (f64.add
          (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hx))
          (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l))
        )
        (f64.mul (local.get $l) (local.get $l))
      )
    )
    (local.get $hx)
  )

  ;; Deterministic hypot matching packages/detmath/src/hypot.ts for |x|, |y| <= 2.
  (func $dhypot (param $x f64) (param $y f64) (result f64)
    (local $t f64)
    (local $ex i32)
    (local $ey i32)
    (local $z f64)
    (local $hx f64)
    (local $lx f64)
    (local $hy f64)
    (local.set $x (f64.abs (local.get $x)))
    (local.set $y (f64.abs (local.get $y)))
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
    (if (i32.lt_s (local.get $ey) (i32.const 0x23d))
      (then
        (local.set $z (f64.const 1.90109156629516e-211))
        (local.set $x (f64.mul (local.get $x) (f64.const 5.260135901548374e210)))
        (local.set $y (f64.mul (local.get $y) (f64.const 5.260135901548374e210)))
      )
    )
    (local.set $hx (call $splitSq (local.get $x)))
    (local.set $lx (global.get $sqLo))
    (local.set $hy (call $splitSq (local.get $y)))
    (f64.mul
      (local.get $z)
      (f64.sqrt (f64.add (f64.add (f64.add (global.get $sqLo) (local.get $lx)) (local.get $hy)) (local.get $hx)))
    )
  )

  ;; sin(x) for |x| <= pi/4 matching @arcward/detmath dsin bit-for-bit.
  (func $smallSin (param $x f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (if (i32.lt_s (i32.and (call $highWord (local.get $x)) (i32.const 0x7fffffff)) (i32.const 0x3e500000))
      (then (return (local.get $x)))
    )
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0x1.111111110f8a6p-7)
          (f64.mul (local.get $z) (f64.add (f64.const -0x1.a01a019c161d5p-13) (f64.mul (local.get $z) (f64.const 0x1.71de357b1fe7dp-19))))
        )
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -0x1.ae5e68a2b9cebp-26) (f64.mul (local.get $z) (f64.const 0x1.5d93a5acfd57cp-33)))
        )
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.add
      (local.get $x)
      (f64.mul (local.get $v) (f64.add (f64.const -0x1.5555555555549p-3) (f64.mul (local.get $z) (local.get $r))))
    )
  )

  ;; cos(x) for |x| <= pi/4 matching @arcward/detmath dcos bit-for-bit.
  (func $smallCos (param $x f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local $one f64)
    (if (i32.lt_s (i32.and (call $highWord (local.get $x)) (i32.const 0x7fffffff)) (i32.const 0x3e46a09e))
      (then (return (f64.const 1.0)))
    )
    (local.set $one (f64.const 1.0))
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul
          (local.get $z)
          (f64.add (f64.const 0x1.555555555554cp-5)
            (f64.mul (local.get $z) (f64.add (f64.const -0x1.6c16c16c15177p-10) (f64.mul (local.get $z) (f64.const 0x1.a01a019cb1590p-16))))
          )
        )
        (f64.mul
          (f64.mul (local.get $w) (local.get $w))
          (f64.add (f64.const -0x1.27e4f809c52adp-22)
            (f64.mul (local.get $z) (f64.add (f64.const 0x1.1ee9ebdb4b1c4p-29) (f64.mul (local.get $z) (f64.const -0x1.8fae9be8838d4p-37))))
          )
        )
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (local.get $one) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (local.get $one) (local.get $w)) (local.get $hz))
        (f64.mul (local.get $z) (local.get $r))
      )
    )
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator (firstPeriodY = 0) matching @arcward/noise bit-for-bit.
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
    (local $dy v128)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $outAddr i32)
    (local $left v128) (local $right v128) (local $rows v128)
    (local $a f64)
    (local $n f64)
    (local $r f64)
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
        (f64.store offset=7072
          (local.get $c8)
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (local.get $c8))) (local.get $px))
        )
        (f64.store offset=7616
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
            (local.set $x (f64.load offset=7072 (local.get $c8)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (local.get $zero))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
            ;; Hash each column once per octave, not once per row.
            (i32.store offset=8160 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store offset=8164 (local.get $pOff) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store offset=8168 (local.get $pOff) (local.get $tx))
            (f64.store offset=8176 (local.get $pOff) (f64.sub (local.get $tx) (local.get $one)))
            (f64.store offset=8184 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store offset=7072 (local.get $c8) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $c8 (i32.shl (local.get $row) (i32.const 3)))
            (local.set $y (f64.load offset=7616 (local.get $c8)))
            (f64.store offset=7616 (local.get $c8) (f64.mul (local.get $y) (f64.const 2.0)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $dy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (local.get $one))))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (i32.mul (call $toI32 (local.get $fy)) (i32.const 0xc2b2ae3d)))
            (local.set $y1I (i32.mul (call $toI32 (f64.add (local.get $fy) (local.get $one))) (i32.const 0xc2b2ae3d)))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $pOff (i32.shl (local.get $col) (i32.const 5)))
                (local.set $left (call $dots (i32.load offset=8160 (local.get $pOff)) (local.get $fyI) (local.get $y1I)
                  (v128.load64_splat offset=8168 (local.get $pOff)) (local.get $dy)))
                (local.set $right (call $dots (i32.load offset=8164 (local.get $pOff)) (local.get $fyI) (local.get $y1I)
                  (v128.load64_splat offset=8176 (local.get $pOff)) (local.get $dy)))
                (local.set $rows (f64x2.add (local.get $left)
                  (f64x2.mul (v128.load64_splat offset=8184 (local.get $pOff)) (f64x2.sub (local.get $right) (local.get $left)))))
                (local.set $a (f64x2.extract_lane 0 (local.get $rows)))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v)
                  (f64.sub (f64x2.extract_lane 1 (local.get $rows)) (local.get $a)))))
                (if (local.get $isRidged)
                  (then
                    (local.set $r (f64.sub (local.get $one) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (local.get $one)))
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

  ;; Evaluates either the 3 noise grids only (`fieldsOnly != 0`, for rim flank tiles)
  ;; or the complete 67x67 heightfield + 65x65 materials + minH/maxH (`fieldsOnly == 0`).
  (func (export "evalFistOfGodTile")
    (param $fieldsOnly i32)
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $impactCount i32)
    (param $rotC f64)
    (param $rotS f64)
    (param $seaFloorBase f64)
    (param $isCylinder i32)
    (param $capCeiling f64)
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
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $r8 i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mPtr i32)
    (local $inMatRow i32)
    (local $zero f64)
    (local $one f64)
    (local $two f64)
    (local $three f64)
    (local $four f64)
    (local $half f64)
    (local $c02 f64)
    (local $c08 f64)
    (local $c14 f64)
    (local $c16 f64)
    (local $c22 f64)
    (local $c24 f64)
    (local $c28 f64)
    (local $c30 f64)
    (local $c45 f64)
    (local $c55 f64)
    (local $c65 f64)
    (local $c68 f64)
    (local $c72 f64)
    (local $c76 f64)
    (local $c92 f64)
    (local $c94 f64)
    (local $c98 f64)
    (local $amp14 f64)
    (local $amp22 f64)
    (local $uM f64)
    (local $uNorm f64)
    (local $dy f64)
    (local $rowSnowLine f64)
    (local $hasDetail i32)
    (local $dx f64)
    (local $macroFbm f64)
    (local $detailFbm f64)
    (local $ridgeVal f64)
    (local $r f64)
    (local $rWarp f64)
    (local $canyonWave f64)
    (local $fluteWave f64)
    (local $invR f64)
    (local $cx f64)
    (local $cy f64)
    (local $c3 f64)
    (local $s3 f64)
    (local $c6 f64)
    (local $s6 f64)
    (local $c6Rot f64)
    (local $s6Rot f64)
    (local $twist f64)
    (local $spireBase f64)
    (local $spireSharp f64)
    (local $spireH f64)
    (local $rawRing f64)
    (local $wallScaled f64)
    (local $wallStep f64)
    (local $wallFrac f64)
    (local $terraceRiser f64)
    (local $calderaWallH f64)
    (local $moatMask f64)
    (local $canyonRadialEnv f64)
    (local $canyonCore f64)
    (local $canyonWall f64)
    (local $deltaScaled f64)
    (local $deltaStep f64)
    (local $impactApron f64)
    (local $invApron f64)
    (local $baseTerrainH f64)
    (local $positiveImpactH f64)
    (local $detailScale f64)
    (local $heightM f64)
    (local $tarnMoatW f64)
    (local $tarnBlend f64)
    (local $tarnTargetH f64)
    (local $riverBlend f64)
    (local $riverTargetH f64)
    (local $isGlacialWater i32)
    (local $matId i32)
    (local $minH f64)
    (local $maxH f64)

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))
    (local.set $three (f64.const 3.0))
    (local.set $four (f64.const 4.0))
    (local.set $half (f64.const 0.5))

    (local.set $row (i32.const 0))
    (block $prepYDone
      (loop $prepYLp
        (br_if $prepYDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (local.get $one)))
        (local.set $r8 (i32.shl (local.get $row) (i32.const 3)))
        (f64.store offset=10304 (local.get $r8) (local.get $uNorm))
        (f64.store offset=5984 (local.get $r8) (f64.mul (local.get $uNorm) (local.get $three)))
        (f64.store offset=6528 (local.get $r8) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $prepYLp)
      )
    )

    ;; Evaluate BUF_A (macroFbm), BUF_B (detailFbm), BUF_C (ridgeVal).
    (call $accumField (i32.const 4096) (i32.const 4352) (i32.const 5984) (i32.const 10880)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (local.set $hasDetail (i32.gt_s (local.get $localOct) (i32.const 0)))
    (if (local.get $hasDetail)
      (then
        (call $accumField (i32.const 4160) (i32.const 4896) (i32.const 6528) (i32.const 46848)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4224) (i32.const 4896) (i32.const 6528) (i32.const 82816)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 1))
      )
    )

    (if (local.get $fieldsOnly) (then (return)))

    (local.set $c02 (f64.const 0.02))
    (local.set $c08 (f64.const 0.08))
    (local.set $c14 (f64.const 0.14))
    (local.set $c16 (f64.const 0.16))
    (local.set $c22 (f64.const 0.22))
    (local.set $c24 (f64.const 0.24))
    (local.set $c28 (f64.const 0.28))
    (local.set $c30 (f64.const 0.3))
    (local.set $c45 (f64.const 0.45))
    (local.set $c55 (f64.const 0.55))
    (local.set $c65 (f64.const 0.65))
    (local.set $c68 (f64.const 0.68))
    (local.set $c72 (f64.const 0.72))
    (local.set $c76 (f64.const 0.76))
    (local.set $c92 (f64.const 0.92))
    (local.set $c94 (f64.const 0.94))
    (local.set $c98 (f64.const 0.98))
    (local.set $amp14 (f64.mul (local.get $amp) (local.get $c14)))
    (local.set $amp22 (f64.mul (local.get $amp) (local.get $c22)))

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))

    (local.set $row (i32.const 0))
    (block $evalRowDone
      (loop $evalRowLp
        (br_if $evalRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uNorm (f64.load offset=10304 (i32.shl (local.get $row) (i32.const 3))))
        (local.set $dy (f64.mul (local.get $uNorm) (f64.const 1.48)))
        (local.set $rowSnowLine (f64.mul (local.get $amp) (f64.sub (f64.const 0.58) (f64.mul (f64.const 0.06) (f64.abs (local.get $uNorm))))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $inMatRow (i32.lt_u (local.get $mRow) (i32.const 65)))
        (local.set $mPtr (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $evalColDone
          (loop $evalColLp
            (br_if $evalColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx (i32.add (i32.mul (local.get $row) (i32.const 67)) (local.get $col)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $dx (f64.load offset=5440 (i32.shl (local.get $col) (i32.const 3))))
            (local.set $macroFbm (f64.load offset=10880 (local.get $idx8)))
            (if (local.get $hasDetail)
              (then
                (local.set $detailFbm (f64.load offset=46848 (local.get $idx8)))
                (local.set $ridgeVal (f64.load offset=82816 (local.get $idx8)))
              )
              (else
                (local.set $detailFbm (local.get $zero))
                (local.set $ridgeVal (f64.const 0.4))
              )
            )

            (local.set $r (call $dhypot (local.get $dx) (local.get $dy)))
            (local.set $rWarp
              (f64.max
                (local.get $zero)
                (f64.add
                  (local.get $r)
                  (f64.mul
                    (f64.mul (local.get $macroFbm) (f64.const 0.055))
                    (call $bandMask (f64.const 0.05) (local.get $c22) (local.get $c76) (local.get $c94) (local.get $r))
                  )
                )
              )
            )

            (local.set $canyonWave (local.get $zero))
            (local.set $fluteWave (local.get $zero))
            (if (i32.and (f64.gt (local.get $r) (f64.const 1e-4)) (f64.lt (local.get $r) (f64.const 0.95)))
              (then
                (local.set $invR (f64.div (local.get $one) (local.get $r)))
                (local.set $cx (f64.mul (local.get $dx) (local.get $invR)))
                (local.set $cy (f64.mul (local.get $dy) (local.get $invR)))
                (local.set $c3 (f64.mul (local.get $cx) (f64.sub (f64.mul (f64.mul (local.get $four) (local.get $cx)) (local.get $cx)) (local.get $three))))
                (local.set $s3 (f64.mul (local.get $cy) (f64.sub (local.get $three) (f64.mul (f64.mul (local.get $four) (local.get $cy)) (local.get $cy)))))
                (local.set $c6 (f64.sub (f64.mul (f64.mul (local.get $two) (local.get $c3)) (local.get $c3)) (local.get $one)))
                (local.set $s6 (f64.mul (f64.mul (local.get $two) (local.get $s3)) (local.get $c3)))
                (local.set $c6Rot (f64.sub (f64.mul (local.get $c6) (local.get $rotC)) (f64.mul (local.get $s6) (local.get $rotS))))
                (local.set $s6Rot (f64.add (f64.mul (local.get $s6) (local.get $rotC)) (f64.mul (local.get $c6) (local.get $rotS))))
                (local.set $fluteWave (f64.add (local.get $half) (f64.mul (local.get $half) (local.get $c6Rot))))
                (local.set $twist (f64.add (f64.mul (local.get $c28) (local.get $r)) (f64.mul (local.get $c22) (local.get $macroFbm))))
                (local.set $canyonWave
                  (f64.sub
                    (f64.mul (local.get $c6Rot) (call $smallCos (local.get $twist)))
                    (f64.mul (local.get $s6Rot) (call $smallSin (local.get $twist)))
                  )
                )
              )
            )

            (local.set $spireBase (call $invSmooth (local.get $zero) (f64.const 0.26) (local.get $rWarp)))
            (local.set $spireSharp
              (f64.mul
                (f64.mul (local.get $spireBase) (local.get $spireBase))
                (f64.add (local.get $c45) (f64.mul (local.get $c55) (local.get $spireBase)))
              )
            )
            (local.set $spireH
              (f64.mul
                (local.get $amp)
                (f64.add
                  (f64.mul (f64.const 1.38) (local.get $spireSharp))
                  (f64.mul
                    (f64.mul (local.get $c14) (local.get $fluteWave))
                    (call $bandMask (local.get $c02) (local.get $c14) (f64.const 0.18) (local.get $c28) (local.get $rWarp))
                  )
                )
              )
            )

            (local.set $rawRing
              (call $invSmooth (f64.const 0.03) (local.get $c22) (f64.abs (f64.sub (local.get $rWarp) (local.get $c45))))
            )
            (local.set $wallScaled (f64.mul (local.get $rawRing) (f64.const 5.0)))
            (local.set $wallStep (f64.floor (local.get $wallScaled)))
            (local.set $wallFrac (f64.sub (local.get $wallScaled) (local.get $wallStep)))
            (local.set $calderaWallH
              (f64.mul
                (f64.mul (local.get $amp) (local.get $c72))
                (f64.mul
                  (f64.add (local.get $wallStep) (call $smoothstep (local.get $c68) (local.get $c94) (local.get $wallFrac)))
                  (f64.const 0.2)
                )
              )
            )

            (local.set $moatMask
              (call $invSmooth (local.get $c02) (f64.const 0.095) (f64.abs (f64.sub (local.get $rWarp) (f64.const 0.27))))
            )

            (local.set $canyonRadialEnv
              (call $bandMask (local.get $c14) (local.get $c24) (local.get $c76) (local.get $c92) (local.get $r))
            )
            (local.set $canyonCore
              (f64.mul (call $smoothstep (f64.const 0.74) (f64.const 0.96) (local.get $canyonWave)) (local.get $canyonRadialEnv))
            )

            (local.set $deltaScaled
              (f64.mul
                (f64.mul
                  (f64.mul
                    (call $smoothstep (f64.const 0.36) (f64.const 0.86) (local.get $canyonWave))
                    (call $smoothstep (f64.const 0.54) (f64.const 0.66) (local.get $rWarp)))
                  (call $invSmooth (f64.const 0.74) (f64.const 0.88) (local.get $rWarp))
                )
                (local.get $three)
              )
            )
            (local.set $deltaStep (f64.floor (local.get $deltaScaled)))

            (local.set $impactApron (call $invSmooth (f64.const 0.52) (local.get $c76) (local.get $rWarp)))
            (local.set $invApron (f64.sub (local.get $one) (local.get $impactApron)))
            (local.set $baseTerrainH
              (f64.add
                (f64.add
                  (f64.mul (local.get $seaFloorBase) (local.get $invApron))
                  (f64.mul (f64.mul (local.get $amp) (f64.add (local.get $c14) (f64.mul (local.get $c08) (local.get $macroFbm)))) (local.get $impactApron))
                )
                (f64.mul
                  (f64.mul (f64.mul (local.get $macroFbm) (local.get $amp)) (local.get $c16))
                  (f64.add (local.get $c55) (f64.mul (local.get $c45) (local.get $invApron)))
                )
              )
            )

            (local.set $positiveImpactH (f64.add (local.get $spireH) (local.get $calderaWallH)))
            (local.set $detailScale (local.get $zero))
            (if (local.get $hasDetail)
              (then
                (local.set $detailScale
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.mul (local.get $detailFbm) (f64.const 0.34))
                        (f64.mul (f64.sub (local.get $ridgeVal) (f64.const 0.34)) (f64.const 0.66))
                      )
                      (local.get $amp)
                    )
                    (f64.const 0.34)
                  )
                )
              )
            )

            ;; Interior rows have flankEnv == 0 so spillMountainH == 0 identically.
            (local.set $heightM
              (f64.add
                (f64.add
                  (f64.sub
                    (f64.sub
                      (f64.add (local.get $baseTerrainH) (local.get $positiveImpactH))
                      (f64.mul
                        (local.get $canyonCore)
                        (f64.add (f64.mul (local.get $positiveImpactH) (f64.const 0.82)) (local.get $amp14))
                      )
                    )
                    (f64.mul (f64.mul (f64.mul (local.get $moatMask) (local.get $amp)) (local.get $c16)) (f64.sub (local.get $one) (local.get $spireSharp)))
                  )
                  (f64.mul
                    (f64.mul
                      (f64.mul
                        (f64.add (local.get $deltaStep) (call $smoothstep (local.get $c65) (local.get $c92) (f64.sub (local.get $deltaScaled) (local.get $deltaStep))))
                        (f64.const 0x1.5555555555555p-2)
                      )
                      (local.get $amp22)
                    )
                    (f64.sub (local.get $one) (f64.mul (local.get $canyonCore) (f64.const 0.85)))
                  )
                )
                (f64.mul
                  (local.get $detailScale)
                  (f64.mul
                    (f64.add
                      (local.get $c22)
                      (f64.mul
                        (f64.const 0.78)
                        (call $clamp01 (f64.add (local.get $impactApron) (local.get $spireBase)))
                      )
                    )
                    (f64.sub (local.get $one) (f64.mul (local.get $canyonCore) (local.get $c55)))
                  )
                )
              )
            )

            (local.set $tarnMoatW (call $smoothstep (local.get $half) (f64.const 0.85) (local.get $moatMask)))
            (local.set $tarnBlend
              (f64.mul
                (f64.mul
                  (f64.mul
                    (local.get $tarnMoatW)
                    (call $invSmooth (f64.const 0.15) (f64.const 0.35) (local.get $canyonCore))
                  )
                  (call $invSmooth (local.get $c45) (f64.const 0.62) (local.get $ridgeVal))
                )
                (call $bandMask (f64.mul (local.get $amp) (local.get $c02)) (f64.mul (local.get $amp) (local.get $c08)) (local.get $amp22) (f64.mul (local.get $amp) (f64.const 0.32)) (local.get $heightM))
              )
            )
            (if (f64.gt (local.get $tarnBlend) (local.get $zero))
              (then
                (local.set $tarnTargetH
                  (f64.min
                    (local.get $heightM)
                    (f64.sub (f64.mul (local.get $amp) (f64.const 0.09)) (f64.mul (local.get $tarnMoatW) (f64.const 8.0)))
                  )
                )
                (local.set $heightM
                  (f64.add
                    (f64.mul (local.get $heightM) (f64.sub (local.get $one) (local.get $tarnBlend)))
                    (f64.mul (local.get $tarnTargetH) (local.get $tarnBlend))
                  )
                )
              )
            )

            (local.set $riverBlend
              (f64.mul
                (f64.mul
                  (f64.mul
                    (call $smoothstep (local.get $c68) (local.get $c92) (local.get $canyonCore))
                    (call $bandMask (local.get $c24) (local.get $c30) (local.get $c72) (f64.const 0.8) (local.get $rWarp))
                  )
                  (call $bandMask (f64.const -2.0) (f64.const 6.0) (local.get $amp14) (local.get $amp22) (local.get $heightM))
                )
                (f64.sub (local.get $one) (local.get $tarnBlend))
              )
            )
            (if (f64.gt (local.get $riverBlend) (local.get $zero))
              (then
                (local.set $riverTargetH
                  (f64.max (f64.const -4.0) (f64.sub (local.get $heightM) (f64.mul (local.get $amp) (f64.const 0.06))))
                )
                (local.set $heightM
                  (f64.add
                    (f64.mul (local.get $heightM) (f64.sub (local.get $one) (local.get $riverBlend)))
                    (f64.mul (local.get $riverTargetH) (local.get $riverBlend))
                  )
                )
              )
            )
            (local.set $isGlacialWater
              (i32.or (f64.gt (local.get $tarnBlend) (local.get $c55)) (f64.gt (local.get $riverBlend) (local.get $c45)))
            )

            (if (local.get $isCylinder)
              (then
                (if (f64.gt (local.get $heightM) (local.get $capCeiling))
                  (then (local.set $heightM (local.get $capCeiling)))
                )
              )
            )

            (f32.store offset=10880 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $heightM)))
            (if (f64.lt (local.get $heightM) (local.get $minH)) (then (local.set $minH (local.get $heightM))))
            (if (f64.gt (local.get $heightM) (local.get $maxH)) (then (local.set $maxH (local.get $heightM))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and (local.get $inMatRow) (i32.lt_u (local.get $mCol) (i32.const 65)))
              (then
                (block $matDone
                  (if (i32.or (f64.le (local.get $heightM) (local.get $zero)) (local.get $isGlacialWater))
                    (then (local.set $matId (local.get $idWater)) (br $matDone))
                  )
                  (if
                    (i32.and
                      (i32.and (f64.lt (local.get $rWarp) (f64.const 0.048)) (f64.gt (local.get $heightM) (f64.mul (local.get $amp) (f64.const 0.95))))
                      (i32.ge_s (local.get $impactCount) (i32.const 2))
                    )
                    (then (local.set $matId (local.get $idFoundation)) (br $matDone))
                  )
                  (local.set $terraceRiser
                    (call $clamp01
                      (f64.mul
                        (call $bandMask (f64.const 0.64) (f64.const 0.8) (f64.const 0.9) (local.get $c98) (local.get $wallFrac))
                        (call $smoothstep (local.get $c08) (local.get $c22) (local.get $rawRing))
                      )
                    )
                  )
                  (local.set $canyonWall
                    (call $clamp01
                      (f64.mul
                        (call $bandMask (f64.const 0.56) (f64.const 0.78) (f64.const 0.86) (local.get $c98) (local.get $canyonWave))
                        (local.get $canyonRadialEnv)
                      )
                    )
                  )
                  (if
                    (i32.and
                      (i32.and (f64.lt (local.get $heightM) (f64.const 7.5)) (f64.lt (local.get $terraceRiser) (local.get $c30)))
                      (f64.lt (local.get $canyonWall) (local.get $c30))
                    )
                    (then (local.set $matId (local.get $idSand)) (br $matDone))
                  )
                  (if
                    (i32.and
                      (i32.and (f64.gt (local.get $heightM) (local.get $rowSnowLine)) (f64.lt (local.get $canyonWall) (local.get $c68)))
                      (f64.lt (local.get $terraceRiser) (local.get $c65))
                    )
                    (then (local.set $matId (local.get $idSnow)) (br $matDone))
                  )
                  (if
                    (i32.or
                      (i32.or (f64.gt (local.get $terraceRiser) (local.get $c28)) (f64.gt (local.get $canyonWall) (f64.const 0.32)))
                      (f64.gt (local.get $heightM) (f64.mul (local.get $amp) (f64.const 0.38)))
                    )
                    (then (local.set $matId (local.get $idRock)))
                    (else (local.set $matId (local.get $idGrass)))
                  )
                )
                (i32.store8 offset=118784 (i32.add (local.get $mPtr) (local.get $mCol)) (local.get $matId))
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
