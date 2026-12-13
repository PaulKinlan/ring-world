;; Hand-written zero-import Fixed-Width v128 SIMD WebAssembly Text (WAT) climate kernel
;; for @arcward/worldgen (issue #1479, #5376; Design 64 + Design 70).
;;
;; Strictly <= 4,096 bytes compiled, 0 imports, bounded 4-page memory (256 KiB, maxPages = 4).
;; Uses ONLY IEEE-754 Fixed-Width v128 SIMD (i32x4, f64x2 — NEVER Relaxed SIMD).
;; Bit-exact (0-ULP vs `golden/1-dev/climate.json` & pure TS) acceleration for:
;;   1. `fillHeightGrid`: octave-outer, row-coherent (y0, y1) i32x4 gradient-offset cache,
;;      column-deduped i32x4 4-corner xxHash32 + f64x2 gradient dot/lerp, and in-place
;;      BUF_SUM aliasing over MEM_HEIGHT+MEM_RAIN.
;;   2. `marchAndBlurGrid`: cyclic moisture fixed-point row march (`<= 400` laps) with inlined
;;      0-ULP fdlibm `dexp` (k=+-1 fast branch), row-major outward onshore march, and in-place
;;      [1, 2, 1]/4 vertical row blur (eliminating 102.4 KiB MEM_TMP & 204.8 KiB BUF_SUM).
;;   3. `evalClimateSample`: fused single scalar bilinear lookup + scalar 2-octave province fbm2
;;      (zero GPR<->NEON transfer penalty on single-point samples) + inlined 0-ULP `dexp`.
;;
;; Memory layout (4 bounded pages = 262,144 B, all f64/v128 slots 16-B aligned):
;;   0      ..   2047 : GX[256] (f64, 2,048 B)
;;   2048   ..   4095 : GY[256] (f64, 2,048 B)
;;   4096   ..   4127 : OCT_START[8] (i32)  ([0..2]=builder octaves, [3..4]=climate octaves)
;;   4128   ..   4327 : ROW_YB[25] (f64)
;;   4328   ..   4527 : ROW_BANDS[25] (f64)
;;   4528   ..   4727 : ROW_RIM_SCALE[25] (f64)
;;   4736   ..   4767 : OUT_SAMPLE[4] (f64: [0]=rainMm, [1]=tempC, [2]=wetness)
;;   4800   ..  12991 : SCRATCH_A (8 KiB: COL_HX0+COL_HX1 / LIFT_SCRATCH / CUR_Q / BLUR_PREV+CURR)
;;   12992  ..  21183 : SCRATCH_B (8 KiB: COL_TX / Q_CENTRE)
;;   21184  ..  29375 : COL_U[1024] (f64, 8 KiB)
;;   29376  ..  45759 : ROW_GOFF[1024] (i32x4 = 16 B/col, 16 KiB cached GX/GY byte offsets per lattice row)
;;   57344  .. 159743 : MEM_HEIGHT[25600] (f32, 102,400 B)
;;   159744 .. 262143 : MEM_RAIN[25600] (f32, 102,400 B; aliased w/ MEM_HEIGHT as BUF_SUM f64[25600])

(module
  (memory (export "mem") 4 4)

  (global $ZERO f64 (f64.const 0.0))
  (global $HALF f64 (f64.const 0.5))
  (global $ONE f64 (f64.const 1.0))
  (global $NEG1 f64 (f64.const -1.0))
  (global $TWO f64 (f64.const 2.0))
  (global $FLOOR f64 (f64.const 0.06))
  (global $LN2_HI f64 (f64.const 0x1.62e42fee00000p-1))
  (global $LN2_LO f64 (f64.const 0x1.a39ef35793c76p-33))
  (global $stepRain (mut f64) (f64.const 0.0))

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.min (f64.max (local.get $x) (local.get $lo)) (local.get $hi))
  )

  ;; Bit-exact translation of @arcward/detmath `dexp` (fdlibm e_exp.c / musl scalbn).
  (func $dexp (param $x f64) (result f64)
    (local $hx0 i32) (local $neg i32) (local $hx i32) (local $k i32)
    (local $hi f64) (local $lo f64) (local $t f64) (local $c f64) (local $y f64)

    (local.set $neg (i32.lt_s (local.tee $hx0 (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))) (i32.const 0)))
    (if (i32.ge_s (local.tee $hx (i32.and (local.get $hx0) (i32.const 0x7fffffff))) (i32.const 0x40862e42))
      (then
        (if (i32.ge_s (local.get $hx) (i32.const 0x7ff00000))
          (then
            (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
            (return (select (global.get $ZERO) (local.get $x) (local.get $neg)))
          )
        )
        (if (f64.gt (local.get $x) (f64.const 0x1.62e42fefa39efp+9)) (then (return (f64.const inf))))
        (if (f64.lt (local.get $x) (f64.const -0x1.74910d52d3051p+9)) (then (return (global.get $ZERO))))
      )
    )

    (if (i32.gt_s (local.get $hx) (i32.const 0x3fd62e42))
      (then
        (if (i32.lt_s (local.get $hx) (i32.const 0x3ff0a2b2))
          (then
            (local.set $hi (f64.sub (local.get $x) (select (f64.neg (global.get $LN2_HI)) (global.get $LN2_HI) (local.get $neg))))
            (local.set $lo (select (f64.neg (global.get $LN2_LO)) (global.get $LN2_LO) (local.get $neg)))
            (local.set $k (select (i32.const -1) (i32.const 1) (local.get $neg)))
          )
          (else
            (local.set $k (i32.trunc_f64_s (f64.add (f64.mul (f64.const 0x1.71547652b82fep+0) (local.get $x)) (select (f64.neg (global.get $HALF)) (global.get $HALF) (local.get $neg)))))
            (local.set $hi (f64.sub (local.get $x) (f64.mul (f64.convert_i32_s (local.get $k)) (global.get $LN2_HI))))
            (local.set $lo (f64.mul (f64.convert_i32_s (local.get $k)) (global.get $LN2_LO)))
          )
        )
        (local.set $x (f64.sub (local.get $hi) (local.get $lo)))
      )
      (else
        (if (i32.lt_s (local.get $hx) (i32.const 0x3e300000))
          (then (return (f64.add (global.get $ONE) (local.get $x))))
        )
      )
    )

    (local.set $t (f64.mul (local.get $x) (local.get $x)))
    (local.set $c
      (f64.sub (local.get $x)
        (f64.mul (local.get $t)
          (f64.add (f64.const 0x1.555555555553ep-3)
            (f64.mul (local.get $t)
              (f64.add (f64.const -0x1.6c16c16bebd93p-9)
                (f64.mul (local.get $t)
                  (f64.add (f64.const 0x1.1566aaf25de2cp-14)
                    (f64.mul (local.get $t)
                      (f64.add (f64.const -0x1.bbd41c5d26bf1p-20)
                        (f64.mul (local.get $t) (f64.const 0x1.6376972bea4d0p-25))
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
    (if (i32.eqz (local.get $k))
      (then (return (f64.sub (global.get $ONE) (f64.sub (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (local.get $c) (global.get $TWO))) (local.get $x)))))
    )
    (local.set $y (f64.sub (global.get $ONE) (f64.sub (f64.sub (local.get $lo) (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (global.get $TWO) (local.get $c)))) (local.get $hi))))
    (if (i32.gt_s (local.get $k) (i32.const 1023))
      (then
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p+1023)))
        (local.set $k (i32.sub (local.get $k) (i32.const 1023)))
      )
      (else
        (if (i32.lt_s (local.get $k) (i32.const -1022))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
            (local.set $k (i32.add (local.get $k) (i32.const 969)))
          )
        )
      )
    )
    (f64.mul (local.get $y) (f64.reinterpret_i64 (i64.shl (i64.extend_i32_u (i32.add (local.get $k) (i32.const 1023))) (i64.const 52))))
  )

  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.promote_f32 (f32.const 6.0))) (f64.promote_f32 (f32.const 15.0)))) (f64.promote_f32 (f32.const 10.0)))
    )
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))) (i32.const 17)) (i32.const 668265263))
  )

  (func $hashYOff (param $hx i32) (param $y i32) (result i32)
    (local $a i32)
    (local.set $a (i32.mul (i32.xor (local.tee $a (call $hashLane (local.get $hx) (local.get $y))) (i32.shr_u (local.get $a) (i32.const 15))) (i32.const -2048144777)))
    (local.set $a (i32.mul (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 13))) (i32.const -1028477379)))
    (i32.shl (i32.shr_u (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 16))) (i32.const 24)) (i32.const 3))
  )

  (func $oroLift (param $rise f64) (result f64)
    (call $dexp (f64.div (f64.neg (local.get $rise)) (f64.promote_f32 (f32.const 2500.0))))
  )

  (func $wrap (param $x f64) (param $period i32) (result f64)
    (local $pf f64) (local $r f64)
    (if (i32.eqz (local.get $period)) (then (return (local.get $x))))
    (local.set $pf (f64.convert_i32_s (local.get $period)))
    (if (i32.and (f64.ge (local.get $x) (global.get $ZERO)) (f64.lt (local.get $x) (local.get $pf)))
      (then (return (f64.add (local.get $x) (global.get $ZERO))))
    )
    (if (f64.lt (local.tee $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $pf))) (local.get $pf)))) (global.get $ZERO))
      (then (local.set $r (f64.add (local.get $r) (local.get $pf))))
    )
    (if (f64.ge (local.get $r) (local.get $pf)) (then (local.set $r (f64.sub (local.get $r) (local.get $pf)))))
    (f64.add (local.get $r) (global.get $ZERO))
  )

  ;; Pure scalar single-octave gradient noise for single-point `evalClimateSample` (zero NEON transfer overhead).
  (func $gradOctave (param $h0 i32) (param $x f64) (param $y f64) (param $px i32) (result f64)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $sx f64) (local $sy f64)
    (local $u f64) (local $x0 i32) (local $y0 i32) (local $x1 i32) (local $y1 i32)
    (local $hx0 i32) (local $hx1 i32) (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $d00 f64) (local $d01 f64) (local $a f64)

    (local.set $tx (f64.sub (local.get $x) (local.tee $fx (f64.floor (local.get $x)))))
    (local.set $ty (f64.sub (local.get $y) (local.tee $fy (f64.floor (local.get $y)))))
    (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
    (local.set $y0 (i32.trunc_f64_s (local.get $fy)))
    (local.set $x1 (select (i32.const 0) (local.tee $x1 (i32.add (local.get $x0) (i32.const 1))) (i32.eq (local.get $x1) (local.get $px))))
    (local.set $y1 (i32.add (local.get $y0) (i32.const 1)))

    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $x0)))
    (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1)))
    (local.set $o00 (call $hashYOff (local.get $hx0) (local.get $y0)))
    (local.set $o10 (call $hashYOff (local.get $hx1) (local.get $y0)))
    (local.set $o01 (call $hashYOff (local.get $hx0) (local.get $y1)))
    (local.set $o11 (call $hashYOff (local.get $hx1) (local.get $y1)))

    (local.set $sx (f64.sub (local.get $tx) (global.get $ONE)))
    (local.set $sy (f64.sub (local.get $ty) (global.get $ONE)))
    (local.set $u (call $fade (local.get $tx)))
    (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o00)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o00)) (local.get $ty))))
    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (f64.load (local.get $o10)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o10)) (local.get $ty))) (local.get $d00)))))
    (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o01)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o01)) (local.get $sy))))
    (f64.add (local.get $a) (f64.mul (call $fade (local.get $ty)) (f64.sub (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (f64.load (local.get $o11)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o11)) (local.get $sy))) (local.get $d01)))) (local.get $a))))
  )

  (func $stepMoisture
    (param $cur f64) (param $l f64)
    (param $landKeep f64) (param $seaKeep f64) (param $landMeanK f64) (param $seaMeanK f64) (param $perLength f64)
    (result f64)
    (local $qF f64)
    (if (f64.lt (local.get $l) (global.get $ZERO))
      (then
        (global.set $stepRain (f64.mul (global.get $HALF) (f64.sub (global.get $ONE) (f64.mul (f64.sub (global.get $ONE) (local.get $cur)) (local.get $seaMeanK)))))
        (return (f64.sub (global.get $ONE) (f64.mul (f64.sub (global.get $ONE) (local.get $cur)) (local.get $seaKeep))))
      )
    )
    (local.set $qF (f64.sub (local.get $cur) (global.get $FLOOR)))
    (global.set $stepRain
      (f64.min
        (f64.mul (f64.promote_f32 (f32.const 4.0)) (f64.max (local.get $cur) (global.get $FLOOR)))
        (f64.add
          (f64.add (global.get $FLOOR) (f64.mul (local.get $qF) (local.get $landMeanK)))
          (f64.mul (f64.mul (f64.mul (local.get $qF) (local.get $landKeep)) (f64.sub (global.get $ONE) (local.get $l))) (local.get $perLength))
        )
      )
    )
    (f64.add (global.get $FLOOR) (f64.mul (f64.mul (local.get $qF) (local.get $landKeep)) (local.get $l)))
  )

  (func $bilerp4
    (param $base i32) (param $o00 i32) (param $o10 i32) (param $o01 i32) (param $o11 i32)
    (param $oFx f64) (param $fx f64) (param $oFy f64) (param $fy f64) (result f64)
    (f64.add
      (f64.mul
        (f64.add (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $base) (local.get $o00)))) (local.get $oFx))
                 (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $base) (local.get $o10)))) (local.get $fx)))
        (local.get $oFy)
      )
      (f64.mul
        (f64.add (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $base) (local.get $o01)))) (local.get $oFx))
                 (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $base) (local.get $o11)))) (local.get $fx)))
        (local.get $fy)
      )
    )
  )

  ;; Fixed-width v128 SIMD octave-outer, row-coherent 3-octave builder fbm2 + rim height fill.
  (func (export "fillHeightGrid")
    (param $ns i32) (param $nu i32) (param $builderPeriodS i32) (param $builderSeaOffset f64)
    (local $oct i32) (local $px i32) (local $h0 i32)
    (local $scale f64) (local $amp f64) (local $nsF64 f64) (local $perF64 f64)
    (local $i i32) (local $j i32) (local $p4 i32) (local $end4 i32) (local $p8 i32) (local $sumPtr i32) (local $gOffPtr i32)
    (local $x f64) (local $fx f64) (local $tx f64) (local $x0 i32) (local $x1 i32)
    (local $y f64) (local $fy f64) (local $ty f64) (local $y0 i32) (local $y1 i32) (local $prevY0 i32) (local $prevY1 i32) (local $hasRow i32)
    (local $v f64) (local $hx0 i32) (local $hx1 i32) (local $prevHx0 i32) (local $prevHx1 i32) (local $hasCol i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $vp2 v128) (local $vp3 v128) (local $vp4 v128) (local $vOne v128)
    (local $yv v128) (local $hv v128) (local $tysy v128) (local $vTx v128)
    (local $gx0 v128) (local $gy0t v128) (local $gx1 v128) (local $gy1t v128)
    (local $d0 v128) (local $d1 v128) (local $ab v128)
    (local $nVal f64) (local $raw f64) (local $rimScale f64) (local $rimH f64) (local $bands f64)

    (local.set $vp2 (i32x4.splat (i32.const 0x85ebca77)))
    (local.set $vp3 (i32x4.splat (i32.const 0xc2b2ae3d)))
    (local.set $vp4 (i32x4.splat (i32.const 0x27d4eb2f)))
    (local.set $vOne (f64x2.splat (global.get $ONE)))
    (local.set $end4 (i32.add (i32.const 4800) (i32.shl (local.get $ns) (i32.const 2))))
    (local.set $nsF64 (f64.convert_i32_s (local.get $ns)))
    (local.set $perF64 (f64.convert_i32_s (local.get $builderPeriodS)))
    (local.set $scale (global.get $ONE))
    (local.set $amp (global.get $ONE))

    (loop $octLoop
      (if (i32.lt_s (local.get $oct) (i32.const 3))
        (then
          (local.set $px (i32.shl (local.get $builderPeriodS) (local.get $oct)))
          (local.set $h0 (i32.load offset=4096 (i32.shl (local.get $oct) (i32.const 2))))

          (local.set $p4 (i32.const 4800))
          (local.set $p8 (i32.const 12992))
          (local.set $i (i32.const 0))
          (loop $colLoop
            (if (i32.lt_s (local.get $i) (local.get $ns))
              (then
                (local.set $x (call $wrap (f64.mul (f64.mul (f64.div (f64.convert_i32_s (local.get $i)) (local.get $nsF64)) (local.get $perF64)) (local.get $scale)) (local.get $px)))
                (local.set $tx (f64.sub (local.get $x) (local.tee $fx (f64.floor (local.get $x)))))
                (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
                (local.set $x1 (select (i32.const 0) (local.tee $x1 (i32.add (local.get $x0) (i32.const 1))) (i32.eq (local.get $x1) (local.get $px))))
                (i32.store offset=0 (local.get $p4) (call $hashLane (local.get $h0) (local.get $x0)))
                (i32.store offset=4096 (local.get $p4) (call $hashLane (local.get $h0) (local.get $x1)))
                (f64.store offset=0 (local.get $p8) (local.get $tx))
                (f64.store offset=8192 (local.get $p8) (call $fade (local.get $tx)))
                (local.set $p4 (i32.add (local.get $p4) (i32.const 4)))
                (local.set $p8 (i32.add (local.get $p8) (i32.const 8)))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $colLoop)
              )
            )
          )

          (local.set $hasRow (i32.const 0))
          (local.set $sumPtr (i32.const 57344))
          (local.set $j (i32.const 0))
          (loop $rowLoop
            (if (i32.lt_s (local.get $j) (local.get $nu))
              (then
                (local.set $y (f64.mul (f64.load offset=4128 (i32.shl (local.get $j) (i32.const 3))) (local.get $scale)))
                (local.set $ty (f64.sub (local.get $y) (local.tee $fy (f64.floor (local.get $y)))))
                (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (global.get $ONE))))
                (local.set $y1 (i32.add (local.tee $y0 (i32.trunc_f64_s (local.get $fy))) (i32.const 1)))
                (local.set $v (call $fade (local.get $ty)))

                (if (i32.eqz (i32.and (local.get $hasRow) (i32.and (i32.eq (local.get $y0) (local.get $prevY0)) (i32.eq (local.get $y1) (local.get $prevY1)))))
                  (then
                    (local.set $yv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $y0)) (local.get $y1)) (local.get $y1)))
                    (local.set $hasCol (i32.const 0))
                    (local.set $p4 (i32.const 4800))
                    (local.set $gOffPtr (i32.const 29376))
                    (loop $gFill
                      (if (i32.lt_u (local.get $p4) (local.get $end4))
                        (then
                          (local.set $hx0 (i32.load offset=0 (local.get $p4)))
                          (local.set $hx1 (i32.load offset=4096 (local.get $p4)))
                          (if (i32.eqz (i32.and (local.get $hasCol) (i32.and (i32.eq (local.get $hx0) (local.get $prevHx0)) (i32.eq (local.get $hx1) (local.get $prevHx1)))))
                            (then
                              (local.set $hv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx0)) (local.get $hx1)))
                              (local.set $hv (i32x4.add (local.get $hv) (i32x4.mul (local.get $yv) (local.get $vp3))))
                              (local.set $hv (i32x4.mul (v128.or (i32x4.shl (local.get $hv) (i32.const 17)) (i32x4.shr_u (local.get $hv) (i32.const 15))) (local.get $vp4)))
                              (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 15))) (local.get $vp2)))
                              (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 13))) (local.get $vp3)))
                              (local.set $hv (i32x4.shl (i32x4.shr_u (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 16))) (i32.const 24)) (i32.const 3)))
                              (local.set $prevHx0 (local.get $hx0))
                              (local.set $prevHx1 (local.get $hx1))
                              (local.set $hasCol (i32.const 1))
                            )
                          )
                          (v128.store (local.get $gOffPtr) (local.get $hv))
                          (local.set $p4 (i32.add (local.get $p4) (i32.const 4)))
                          (local.set $gOffPtr (i32.add (local.get $gOffPtr) (i32.const 16)))
                          (br $gFill)
                        )
                      )
                    )
                    (local.set $prevY0 (local.get $y0))
                    (local.set $prevY1 (local.get $y1))
                    (local.set $hasRow (i32.const 1))
                  )
                )

                (local.set $hasCol (i32.const 0))
                (local.set $p4 (i32.const 4800))
                (local.set $gOffPtr (i32.const 29376))
                (local.set $p8 (i32.const 12992))
                (loop $iLoop
                  (if (i32.lt_u (local.get $p4) (local.get $end4))
                    (then
                      (local.set $hx0 (i32.load offset=0 (local.get $p4)))
                      (local.set $hx1 (i32.load offset=4096 (local.get $p4)))
                      (if (i32.eqz (i32.and (local.get $hasCol) (i32.and (i32.eq (local.get $hx0) (local.get $prevHx0)) (i32.eq (local.get $hx1) (local.get $prevHx1)))))
                        (then
                          (local.set $o00 (i32.load offset=0 (local.get $gOffPtr)))
                          (local.set $o10 (i32.load offset=4 (local.get $gOffPtr)))
                          (local.set $o01 (i32.load offset=8 (local.get $gOffPtr)))
                          (local.set $o11 (i32.load offset=12 (local.get $gOffPtr)))
                          (local.set $gx0 (v128.load64_lane 1 (local.get $o01) (v128.load64_splat (local.get $o00))))
                          (local.set $gy0t (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $o01) (v128.load64_splat offset=2048 (local.get $o00))) (local.get $tysy)))
                          (local.set $gx1 (v128.load64_lane 1 (local.get $o11) (v128.load64_splat (local.get $o10))))
                          (local.set $gy1t (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $o11) (v128.load64_splat offset=2048 (local.get $o10))) (local.get $tysy)))
                          (local.set $prevHx0 (local.get $hx0))
                          (local.set $prevHx1 (local.get $hx1))
                          (local.set $hasCol (i32.const 1))
                        )
                      )
                      (local.set $d0 (f64x2.add (f64x2.mul (local.get $gx0) (local.tee $vTx (v128.load64_splat offset=0 (local.get $p8)))) (local.get $gy0t)))
                      (local.set $d1 (f64x2.add (f64x2.mul (local.get $gx1) (f64x2.sub (local.get $vTx) (local.get $vOne))) (local.get $gy1t)))
                      (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (v128.load64_splat offset=8192 (local.get $p8)) (f64x2.sub (local.get $d1) (local.get $d0)))))
                      (local.set $nVal (f64.mul (local.get $amp) (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab)))))))
                      (f64.store (local.get $sumPtr) (f64.add (select (global.get $ZERO) (f64.load (local.get $sumPtr)) (i32.eqz (local.get $oct))) (local.get $nVal)))
                      (local.set $p4 (i32.add (local.get $p4) (i32.const 4)))
                      (local.set $gOffPtr (i32.add (local.get $gOffPtr) (i32.const 16)))
                      (local.set $p8 (i32.add (local.get $p8) (i32.const 8)))
                      (local.set $sumPtr (i32.add (local.get $sumPtr) (i32.const 8)))
                      (br $iLoop)
                    )
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $rowLoop)
              )
            )
          )
          (local.set $scale (f64.mul (local.get $scale) (global.get $TWO)))
          (local.set $amp (f64.mul (local.get $amp) (global.get $HALF)))
          (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
          (br $octLoop)
        )
      )
    )

    ;; Finalize BUF_SUM (f64 @ 57344) -> MEM_HEIGHT (f32 @ 57344) in-place forward.
    (local.set $sumPtr (i32.const 57344))
    (local.set $p4 (i32.const 57344))
    (local.set $j (i32.const 0))
    (loop $finRow
      (if (i32.lt_s (local.get $j) (local.get $nu))
        (then
          (local.set $bands (f64.load offset=4328 (i32.shl (local.get $j) (i32.const 3))))
          (local.set $rimScale (f64.load offset=4528 (i32.shl (local.get $j) (i32.const 3))))
          (local.set $end4 (i32.add (local.get $p4) (i32.shl (local.get $ns) (i32.const 2))))
          (loop $finCol
            (if (i32.lt_u (local.get $p4) (local.get $end4))
              (then
                (local.set $raw (f64.add (call $clamp (f64.div (f64.load (local.get $sumPtr)) (f64.promote_f32 (f32.const 1.75))) (global.get $NEG1) (global.get $ONE)) (local.get $bands)))
                (local.set $rimH
                  (if (result f64) (f64.eq (local.get $rimScale) (global.get $ZERO))
                    (then (global.get $ZERO))
                    (else (f64.mul (local.get $rimScale) (f64.add (f64.promote_f32 (f32.const 2600.0)) (f64.mul (f64.promote_f32 (f32.const 600.0)) (call $clamp (local.get $raw) (global.get $NEG1) (global.get $ONE))))))
                  )
                )
                (f32.store (local.get $p4) (f32.demote_f64 (f64.add (f64.mul (f64.sub (local.get $raw) (local.get $builderSeaOffset)) (f64.promote_f32 (f32.const 900.0))) (local.get $rimH))))
                (local.set $sumPtr (i32.add (local.get $sumPtr) (i32.const 8)))
                (local.set $p4 (i32.add (local.get $p4) (i32.const 4)))
                (br $finCol)
              )
            )
          )
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $finRow)
        )
      )
    )
  )

  ;; Marches one periodic row from MEM_HEIGHT (57344) -> MEM_RAIN (159744) (+ optional Q_CENTRE 12992).
  (func $marchRowAt
    (param $ns i32) (param $windSign i32) (param $waterM f64)
    (param $landKeep f64) (param $seaKeep f64) (param $landMeanK f64) (param $seaMeanK f64) (param $perLength f64)
    (param $rowOffset i32) (param $saveQ i32)
    (local $n i32) (local $i i32) (local $iUp i32) (local $lap i32) (local $rowByte i32) (local $p8 i32) (local $end8 i32) (local $ns1 i32) (local $isPos i32)
    (local $h f64) (local $rise f64) (local $l f64) (local $q f64) (local $cur f64) (local $d f64)

    (local.set $ns1 (i32.sub (local.get $ns) (i32.const 1)))
    (local.set $isPos (i32.eq (local.get $windSign) (i32.const 1)))
    (local.set $rowByte (i32.shl (local.get $rowOffset) (i32.const 2)))
    (local.set $end8 (i32.add (i32.const 4800) (i32.shl (local.get $ns) (i32.const 3))))
    (local.set $p8 (i32.const 4800))
    (loop $prepLoop
      (if (i32.lt_s (local.get $n) (local.get $ns))
        (then
          (local.set $i (select (local.get $n) (i32.sub (local.get $ns1) (local.get $n)) (local.get $isPos)))
          (if (f64.le (local.tee $h (f64.promote_f32 (f32.load offset=57344 (i32.add (local.get $rowByte) (i32.shl (local.get $i) (i32.const 2)))))) (local.get $waterM))
            (then (local.set $l (global.get $NEG1)))
            (else
              (local.set $iUp
                (if (result i32) (local.get $isPos)
                  (then (select (local.get $ns1) (i32.sub (local.get $n) (i32.const 1)) (i32.eqz (local.get $n))))
                  (else (select (i32.const 0) (i32.add (local.get $i) (i32.const 1)) (i32.eqz (local.get $n))))
                )
              )
              (local.set $rise (f64.sub (local.get $h) (f64.max (f64.promote_f32 (f32.load offset=57344 (i32.add (local.get $rowByte) (i32.shl (local.get $iUp) (i32.const 2))))) (local.get $waterM))))
              (local.set $l
                (if (result f64) (f64.gt (local.get $rise) (global.get $ZERO))
                  (then (call $oroLift (local.get $rise)))
                  (else (global.get $ONE))
                )
              )
            )
          )
          (f64.store (local.get $p8) (local.get $l))
          (local.set $p8 (i32.add (local.get $p8) (i32.const 8)))
          (local.set $n (i32.add (local.get $n) (i32.const 1)))
          (br $prepLoop)
        )
      )
    )

    ;; Fixed-point cyclic lap convergence (up to 400 laps, tol 1e-12).
    (local.set $q (global.get $HALF))
    (block $lapDone
      (loop $lapLoop
        (br_if $lapDone (i32.ge_s (local.get $lap) (i32.const 400)))
        (local.set $cur (local.get $q))
        (local.set $p8 (i32.const 4800))
        (loop $cellLoop
          (if (i32.lt_u (local.get $p8) (local.get $end8))
            (then
              (if (f64.lt (local.tee $l (f64.load (local.get $p8))) (global.get $ZERO))
                (then (local.set $cur (f64.sub (global.get $ONE) (f64.mul (f64.sub (global.get $ONE) (local.get $cur)) (local.get $seaKeep)))))
                (else (local.set $cur (f64.add (global.get $FLOOR) (f64.mul (f64.mul (f64.sub (local.get $cur) (global.get $FLOOR)) (local.get $landKeep)) (local.get $l)))))
              )
              (local.set $p8 (i32.add (local.get $p8) (i32.const 8)))
              (br $cellLoop)
            )
          )
        )
        (local.set $d (f64.sub (local.get $cur) (local.get $q)))
        (local.set $q (local.get $cur))
        (br_if $lapDone (f64.lt (f64.abs (local.get $d)) (f64.const 1e-12)))
        (local.set $lap (i32.add (local.get $lap) (i32.const 1)))
        (br $lapLoop)
      )
    )

    (local.set $cur (local.get $q))
    (local.set $p8 (i32.const 4800))
    (local.set $n (i32.const 0))
    (loop $outLoop
      (if (i32.lt_s (local.get $n) (local.get $ns))
        (then
          (local.set $i (select (local.get $n) (i32.sub (local.get $ns1) (local.get $n)) (local.get $isPos)))
          (if (local.get $saveQ) (then (f64.store offset=12992 (i32.shl (local.get $i) (i32.const 3)) (local.get $cur))))
          (local.set $cur
            (call $stepMoisture (local.get $cur) (f64.load (local.get $p8))
              (local.get $landKeep) (local.get $seaKeep) (local.get $landMeanK) (local.get $seaMeanK) (local.get $perLength)
            )
          )
          (f32.store offset=159744 (i32.add (local.get $rowByte) (i32.shl (local.get $i) (i32.const 2))) (f32.demote_f64 (global.get $stepRain)))
          (local.set $p8 (i32.add (local.get $p8) (i32.const 8)))
          (local.set $n (i32.add (local.get $n) (i32.const 1)))
          (br $outLoop)
        )
      )
    )
  )

  ;; Row-major outward moisture march from centre row toward both rims (100% sequential access).
  (func $marchAcrossOutward
    (param $ns i32) (param $nu i32) (param $waterM f64)
    (param $landKeep f64) (param $seaKeep f64) (param $landMeanK f64) (param $seaMeanK f64) (param $perLength f64)
    (local $centre i32) (local $dir i32) (local $j i32) (local $i i32)
    (local $rowByte i32) (local $prevByte i32) (local $qPtr i32) (local $p4 i32) (local $rOff i32)
    (local $h f64) (local $qIn f64) (local $rise f64) (local $l f64) (local $v f64)

    (local.set $centre (i32.shr_s (i32.sub (local.get $nu) (i32.const 1)) (i32.const 1)))
    (local.set $dir (i32.const -1))
    (loop $dirLoop
      (if (i32.le_s (local.get $dir) (i32.const 1))
        (then
          (memory.copy (i32.const 4800) (i32.const 12992) (i32.shl (local.get $ns) (i32.const 3)))
          (local.set $j (i32.add (local.get $centre) (local.get $dir)))
          (loop $rLoop
            (if (i32.and (i32.ge_s (local.get $j) (i32.const 0)) (i32.lt_s (local.get $j) (local.get $nu)))
              (then
                (local.set $rowByte (i32.shl (i32.mul (local.get $j) (local.get $ns)) (i32.const 2)))
                (local.set $prevByte (i32.shl (i32.mul (i32.sub (local.get $j) (local.get $dir)) (local.get $ns)) (i32.const 2)))
                (local.set $p4 (i32.const 0))
                (local.set $qPtr (i32.const 4800))
                (local.set $i (i32.shl (local.get $ns) (i32.const 2)))
                (loop $cLoop
                  (if (i32.lt_u (local.get $p4) (local.get $i))
                    (then
                      (local.set $rOff (i32.add (local.get $rowByte) (local.get $p4)))
                      (local.set $qIn (f64.load (local.get $qPtr)))
                      (if (f64.le (local.tee $h (f64.promote_f32 (f32.load offset=57344 (local.get $rOff)))) (local.get $waterM))
                        (then (local.set $l (global.get $NEG1)))
                        (else
                          (local.set $rise (f64.sub (local.get $h) (f64.max (f64.promote_f32 (f32.load offset=57344 (i32.add (local.get $prevByte) (local.get $p4)))) (local.get $waterM))))
                          (local.set $l
                            (if (result f64) (i32.and (f64.gt (local.get $rise) (global.get $ZERO)) (f64.gt (local.get $qIn) (global.get $FLOOR)))
                              (then (call $oroLift (local.get $rise)))
                              (else (global.get $ONE))
                            )
                          )
                        )
                      )
                      (f64.store (local.get $qPtr)
                        (call $stepMoisture (local.get $qIn) (local.get $l)
                          (local.get $landKeep) (local.get $seaKeep) (local.get $landMeanK) (local.get $seaMeanK) (local.get $perLength)
                        )
                      )
                      (if (f64.gt (local.tee $v (f64.mul (f64.const 0.45) (global.get $stepRain))) (f64.promote_f32 (f32.load offset=159744 (local.get $rOff))))
                        (then (f32.store offset=159744 (local.get $rOff) (f32.demote_f64 (local.get $v))))
                      )
                      (local.set $p4 (i32.add (local.get $p4) (i32.const 4)))
                      (local.set $qPtr (i32.add (local.get $qPtr) (i32.const 8)))
                      (br $cLoop)
                    )
                  )
                )
                (local.set $j (i32.add (local.get $j) (local.get $dir)))
                (br $rLoop)
              )
            )
          )
          (local.set $dir (i32.add (local.get $dir) (i32.const 2)))
          (br $dirLoop)
        )
      )
    )
  )

  ;; In-place [1, 2, 1]/4 vertical row blur over MEM_RAIN (159744) using two 4 KiB ping-pong row buffers.
  (func $blurRowsInPlace (param $ns i32) (param $nu i32)
    (local $j i32) (local $rowBytes i32) (local $off i32)
    (local $prevPtr i32) (local $currPtr i32) (local $nextPtr i32) (local $dstPtr i32) (local $swapTmp i32)
    (local $cVal f32)

    (local.set $rowBytes (i32.shl (local.get $ns) (i32.const 2)))
    (memory.copy (local.tee $prevPtr (i32.const 4800)) (i32.const 159744) (local.get $rowBytes))
    (memory.copy (local.tee $currPtr (i32.const 8896)) (i32.const 159744) (local.get $rowBytes))

    (loop $rLoop
      (if (i32.lt_s (local.get $j) (local.get $nu))
        (then
          (local.set $dstPtr (i32.add (i32.const 159744) (i32.mul (local.get $j) (local.get $rowBytes))))
          (local.set $nextPtr
            (i32.add (i32.const 159744)
              (i32.mul (select (i32.add (local.get $j) (i32.const 1)) (i32.sub (local.get $nu) (i32.const 1)) (i32.lt_s (local.get $j) (i32.sub (local.get $nu) (i32.const 1)))) (local.get $rowBytes))
            )
          )
          (local.set $off (i32.const 0))
          (loop $cLoop
            (if (i32.lt_u (local.get $off) (local.get $rowBytes))
              (then
                (local.set $cVal (f32.load (i32.add (local.get $nextPtr) (local.get $off))))
                (f32.store (i32.add (local.get $dstPtr) (local.get $off))
                  (f32.demote_f64
                    (f64.mul
                      (f64.add
                        (f64.add
                          (f64.promote_f32 (f32.load (i32.add (local.get $prevPtr) (local.get $off))))
                          (f64.mul (global.get $TWO) (f64.promote_f32 (f32.load (i32.add (local.get $currPtr) (local.get $off)))))
                        )
                        (f64.promote_f32 (local.get $cVal))
                      )
                      (f64.promote_f32 (f32.const 0.25))
                    )
                  )
                )
                (f32.store (i32.add (local.get $prevPtr) (local.get $off)) (local.get $cVal))
                (local.set $off (i32.add (local.get $off) (i32.const 4)))
                (br $cLoop)
              )
            )
          )
          (local.set $swapTmp (local.get $prevPtr))
          (local.set $prevPtr (local.get $currPtr))
          (local.set $currPtr (local.get $swapTmp))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $rLoop)
        )
      )
    )
  )

  ;; Runs row march, row-major outward column march, and two in-place vertical blurs.
  (func (export "marchAndBlurGrid")
    (param $ns i32) (param $nu i32) (param $windSign i32) (param $waterM f64)
    (param $landKeep f64) (param $seaKeep f64) (param $landMeanK f64) (param $seaMeanK f64) (param $perLength f64)
    (param $uLandKeep f64) (param $uSeaKeep f64) (param $uLandMeanK f64) (param $uSeaMeanK f64) (param $uPerLength f64)
    (local $centre i32) (local $j i32)

    (local.set $centre (i32.shr_s (i32.sub (local.get $nu) (i32.const 1)) (i32.const 1)))
    (loop $rowLoop
      (if (i32.lt_s (local.get $j) (local.get $nu))
        (then
          (call $marchRowAt
            (local.get $ns) (local.get $windSign) (local.get $waterM)
            (local.get $landKeep) (local.get $seaKeep) (local.get $landMeanK) (local.get $seaMeanK) (local.get $perLength)
            (i32.mul (local.get $j) (local.get $ns))
            (i32.eq (local.get $j) (local.get $centre))
          )
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $rowLoop)
        )
      )
    )
    (call $marchAcrossOutward
      (local.get $ns) (local.get $nu) (local.get $waterM)
      (local.get $uLandKeep) (local.get $uSeaKeep) (local.get $uLandMeanK) (local.get $uSeaMeanK) (local.get $uPerLength)
    )
    (call $blurRowsInPlace (local.get $ns) (local.get $nu))
    (call $blurRowsInPlace (local.get $ns) (local.get $nu))
  )

  ;; Evaluates climateInto(sNorm, uNorm, groundM) using fused scalar bilinear + 2-octave fbm2 + inline dexp.
  ;; Writes [rainMm, tempC, wetness] into OUT_SAMPLE (byte offset 4736).
  (func (export "evalClimateSample")
    (param $ns i32) (param $nu i32) (param $waterM f64) (param $seaTempC f64) (param $firstPeriodX i32)
    (param $sNorm f64) (param $uNorm f64) (param $groundM f64) (param $hasGround i32)
    (local $s f64) (local $u f64) (local $h f64)
    (local $bx f64) (local $by f64) (local $bfx f64) (local $fx f64) (local $fy f64) (local $oFx f64) (local $oFy f64)
    (local $j0 i32) (local $ia i32) (local $ib i32) (local $r0 i32) (local $r1 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $x f64) (local $y f64) (local $n f64) (local $tRim f64) (local $tempC f64) (local $rainMm f64)

    (local.set $s
      (if (result f64) (i32.and (f64.ge (local.get $sNorm) (global.get $ZERO)) (f64.lt (local.get $sNorm) (global.get $ONE)))
        (then (local.get $sNorm))
        (else (call $wrap (local.get $sNorm) (i32.const 1)))
      )
    )
    (local.set $u (call $clamp (local.get $uNorm) (global.get $NEG1) (global.get $ONE)))

    (local.set $bx (f64.mul (local.get $s) (f64.convert_i32_s (local.get $ns))))
    (local.set $by (f64.mul (f64.mul (f64.add (local.get $u) (global.get $ONE)) (global.get $HALF)) (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 1)))))
    (local.set $bfx (f64.floor (local.get $bx)))
    (local.set $j0 (i32.trunc_f64_s (f64.min (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 2))) (f64.floor (local.get $by)))))
    (local.set $oFx (f64.sub (global.get $ONE) (local.tee $fx (f64.sub (local.get $bx) (local.get $bfx)))))
    (local.set $oFy (f64.sub (global.get $ONE) (local.tee $fy (f64.sub (local.get $by) (f64.convert_i32_s (local.get $j0))))))

    (if (i32.lt_s (local.tee $ia (i32.rem_s (i32.trunc_f64_s (local.get $bfx)) (local.get $ns))) (i32.const 0))
      (then (local.set $ia (i32.add (local.get $ia) (local.get $ns))))
    )
    (local.set $ib (select (i32.const 0) (local.tee $ib (i32.add (local.get $ia) (i32.const 1))) (i32.eq (local.get $ib) (local.get $ns))))
    (local.set $r1 (i32.add (local.tee $r0 (i32.shl (i32.mul (local.get $j0) (local.get $ns)) (i32.const 2))) (i32.shl (local.get $ns) (i32.const 2))))
    (local.set $ia (i32.shl (local.get $ia) (i32.const 2)))
    (local.set $ib (i32.shl (local.get $ib) (i32.const 2)))
    (local.set $o00 (i32.add (local.get $r0) (local.get $ia)))
    (local.set $o10 (i32.add (local.get $r0) (local.get $ib)))
    (local.set $o01 (i32.add (local.get $r1) (local.get $ia)))
    (local.set $o11 (i32.add (local.get $r1) (local.get $ib)))

    (local.set $h
      (if (result f64) (local.get $hasGround)
        (then (local.get $groundM))
        (else (call $bilerp4 (i32.const 57344) (local.get $o00) (local.get $o10) (local.get $o01) (local.get $o11) (local.get $oFx) (local.get $fx) (local.get $oFy) (local.get $fy)))
      )
    )

    ;; 2-octave scalar province noise fbm2 (octaves=2, gain=0.5, firstPeriodX, firstPeriodY=0).
    (local.set $x (call $wrap (f64.mul (local.get $s) (f64.convert_i32_s (local.get $firstPeriodX))) (local.get $firstPeriodX)))
    (local.set $y (f64.mul (local.get $u) (global.get $TWO)))
    (local.set $n
      (call $clamp
        (f64.div
          (f64.add
            (f64.add (global.get $ZERO) (call $gradOctave (i32.load offset=4108 (i32.const 0)) (local.get $x) (local.get $y) (local.get $firstPeriodX)))
            (f64.mul (global.get $HALF) (call $gradOctave (i32.load offset=4112 (i32.const 0)) (f64.mul (local.get $x) (global.get $TWO)) (f64.mul (local.get $y) (global.get $TWO)) (i32.shl (local.get $firstPeriodX) (i32.const 1))))
          )
          (f64.promote_f32 (f32.const 1.5))
        )
        (global.get $NEG1)
        (global.get $ONE)
      )
    )

    (local.set $tRim (call $clamp (f64.div (f64.sub (f64.abs (local.get $u)) (f64.const 0.8)) (f64.const 0.19999999999999996)) (global.get $ZERO) (global.get $ONE)))
    (local.set $tempC
      (f64.add
        (f64.sub
          (f64.sub (local.get $seaTempC) (f64.mul (f64.const 0.0065) (select (f64.sub (local.get $h) (local.get $waterM)) (global.get $ZERO) (f64.gt (local.get $h) (local.get $waterM)))))
          (f64.mul (f64.promote_f32 (f32.const 4.0)) (f64.mul (f64.mul (local.get $tRim) (local.get $tRim)) (f64.sub (f64.promote_f32 (f32.const 3.0)) (f64.mul (global.get $TWO) (local.get $tRim)))))
        )
        (f64.mul (f64.promote_f32 (f32.const 1.5)) (local.get $n))
      )
    )
    (local.set $rainMm
      (call $clamp
        (f64.mul
          (f64.mul
            (f64.promote_f32 (f32.const 1100.0))
            (call $bilerp4 (i32.const 159744) (local.get $o00) (local.get $o10) (local.get $o01) (local.get $o11) (local.get $oFx) (local.get $fx) (local.get $oFy) (local.get $fy))
          )
          (call $dexp
            (f64.add
              (f64.mul (f64.const 1.1) (local.get $n))
              (call $clamp (f64.mul (global.get $FLOOR) (f64.sub (local.get $tempC) (f64.promote_f32 (f32.const 14.0)))) (f64.const -1.6) (f64.const 0.9))
            )
          )
        )
        (f64.promote_f32 (f32.const 15.0))
        (f64.promote_f32 (f32.const 6000.0))
      )
    )
    (f64.store offset=4736 (i32.const 0) (local.get $rainMm))
    (f64.store offset=4736 (i32.const 8) (local.get $tempC))
    (f64.store offset=4736 (i32.const 16)
      (f64.div (local.get $rainMm) (f64.add (local.get $rainMm) (f64.add (f64.promote_f32 (f32.const 350.0)) (f64.mul (f64.promote_f32 (f32.const 45.0)) (f64.max (local.get $tempC) (global.get $ZERO))))))
    )
  )
)
