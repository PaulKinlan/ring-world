(module
  ;; Synchronous <= 4,096 B zero-import WAT/WASM point kernel for worldgen weatherInto().
  ;; Computes bit-exact (0-ULP) evaluateCore + nearestStormCore + synoptic/gust fbm2 + dexp.
  ;;
  ;; Memory layout (1 page = 64 KiB, all aligned):
  ;;   0    .. 2047 : GX[256] (f64)
  ;;   2048 .. 4095 : GY[256] (f64)
  ;;   4096 .. 4111 : OCT_START[4] (i32: [0]=syn0, [1]=syn1, [2]=gust0)
  ;;   4112 .. 4239 : RING_F64[16] (f64)
  ;;     +0   (4112): halfWidthM
  ;;     +8   (4120): invScaleHeightM
  ;;     +16  (4128): thinAirHeightM
  ;;     +24  (4136): rimFadeStartM
  ;;     +32  (4144): rimEffectM
  ;;     +40  (4152): circM
  ;;     +48  (4160): halfCircM
  ;;     +56  (4168): hazeNorm
  ;;     +64  (4176): seasonTempAmpC
  ;;     +72  (4184): seasonWetAmp
  ;;     +80  (4192): windSign
  ;;     +88  (4200): aspectU
  ;;     +96  (4208): stormCellSizeS
  ;;     +104 (4216): stormCellSizeU
  ;;     +112 (4224): stormRangeM
  ;;     +120 (4232): stormCoreM
  ;;   4256 .. 4275 : RING_I32[5] (i32)
  ;;     +0   (4256): synPeriodS
  ;;     +4   (4260): gustPeriodS
  ;;     +8   (4264): stormCellsS
  ;;     +12  (4268): stormCellsU
  ;;     +16  (4272): stormSeed
  ;;   4288 .. 4359 : OUT[9] (f64)
  ;;     +0   (4288): precipCode (0=none, 1=rain, 2=snow, 3=dust)
  ;;     +8   (4296): precipRate
  ;;     +16  (4304): windS_mps
  ;;     +24  (4312): windU_mps
  ;;     +32  (4320): cloudCover
  ;;     +40  (4328): visibilityM
  ;;     +48  (4336): stormCellDistM
  ;;     +56  (4344): tempC
  ;;     +64  (4352): airDensity
  (memory (export "mem") 1 1)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (local $t f64)
    (local.set $t (select (local.get $lo) (local.get $x) (f64.lt (local.get $x) (local.get $lo))))
    (select (local.get $hi) (local.get $t) (f64.gt (local.get $t) (local.get $hi)))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div
          (f64.sub (local.get $x) (local.get $edge0))
          (f64.sub (local.get $edge1) (local.get $edge0))
        )
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  ;; Bit-exact port of @arcward/detmath dexp (FreeBSD fdlibm e_exp.c).
  (func $dexp (param $x f64) (result f64)
    (local $hx0 i32)
    (local $neg i32)
    (local $hx i32)
    (local $hi f64)
    (local $lo f64)
    (local $k i32)
    (local $kf f64)
    (local $t f64)
    (local $c f64)
    (local $y f64)

    (local.set $hx0 (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32))))
    (local.set $neg (i32.lt_s (local.get $hx0) (i32.const 0)))
    (local.set $hx (i32.and (local.get $hx0) (i32.const 0x7fffffff)))

    (if (i32.ge_s (local.get $hx) (i32.const 0x40862e42))
      (then
        (if (i32.ge_s (local.get $hx) (i32.const 0x7ff00000))
          (then
            (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
            (return (select (f64.const 0.0) (local.get $x) (local.get $neg)))
          )
        )
        (if (f64.gt (local.get $x) (f64.const 0x1.62e42fefa39efp+9))
          (then (return (f64.const inf)))
        )
        (if (f64.lt (local.get $x) (f64.const -0x1.74910d52d3051p+9))
          (then (return (f64.const 0.0)))
        )
      )
    )

    (local.set $hi (f64.const 0.0))
    (local.set $lo (f64.const 0.0))
    (local.set $k (i32.const 0))

    (if (i32.gt_s (local.get $hx) (i32.const 0x3fd62e42))
      (then
        (if (i32.lt_s (local.get $hx) (i32.const 0x3ff0a2b2))
          (then
            (if (local.get $neg)
              (then
                (local.set $hi (f64.add (local.get $x) (f64.const 0x1.62e42feep-1)))
                (local.set $lo (f64.const -0x1.a39ef35793c76p-33))
                (local.set $k (i32.const -1))
              )
              (else
                (local.set $hi (f64.sub (local.get $x) (f64.const 0x1.62e42feep-1)))
                (local.set $lo (f64.const 0x1.a39ef35793c76p-33))
                (local.set $k (i32.const 1))
              )
            )
          )
          (else
            (local.set $k
              (i32.trunc_f64_s
                (f64.add
                  (f64.mul (f64.const 0x1.71547652b82fep+0) (local.get $x))
                  (select (f64.const -0.5) (f64.const 0.5) (local.get $neg))
                )
              )
            )
            (local.set $kf (f64.convert_i32_s (local.get $k)))
            (local.set $hi (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0x1.62e42feep-1))))
            (local.set $lo (f64.mul (local.get $kf) (f64.const 0x1.a39ef35793c76p-33)))
          )
        )
        (local.set $x (f64.sub (local.get $hi) (local.get $lo)))
      )
      (else
        (if (i32.lt_s (local.get $hx) (i32.const 0x3e300000))
          (then (return (f64.add (f64.const 1.0) (local.get $x))))
        )
      )
    )

    (local.set $t (f64.mul (local.get $x) (local.get $x)))
    (local.set $c
      (f64.sub
        (local.get $x)
        (f64.mul
          (local.get $t)
          (f64.add
            (f64.const 0x1.555555555553ep-3)
            (f64.mul
              (local.get $t)
              (f64.add
                (f64.const -0x1.6c16c16bebd93p-9)
                (f64.mul
                  (local.get $t)
                  (f64.add
                    (f64.const 0x1.1566aaf25de2cp-14)
                    (f64.mul
                      (local.get $t)
                      (f64.add
                        (f64.const -0x1.bbd41c5d26bf1p-20)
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
      (then
        (return
          (f64.sub
            (f64.const 1.0)
            (f64.sub
              (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (local.get $c) (f64.const 2.0)))
              (local.get $x)
            )
          )
        )
      )
    )

    (local.set $y
      (f64.sub
        (f64.const 1.0)
        (f64.sub
          (f64.sub
            (local.get $lo)
            (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (f64.const 2.0) (local.get $c)))
          )
          (local.get $hi)
        )
      )
    )

    ;; scalbn(y, k)
    (if (i32.gt_s (local.get $k) (i32.const 1023))
      (then
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p1023)))
        (local.set $k (i32.sub (local.get $k) (i32.const 1023)))
        (if (i32.gt_s (local.get $k) (i32.const 1023))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p1023)))
            (local.set $k (i32.sub (local.get $k) (i32.const 1023)))
            (if (i32.gt_s (local.get $k) (i32.const 1023))
              (then (local.set $k (i32.const 1023)))
            )
          )
        )
      )
      (else
        (if (i32.lt_s (local.get $k) (i32.const -1022))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
            (local.set $k (i32.add (local.get $k) (i32.const 969)))
            (if (i32.lt_s (local.get $k) (i32.const -1022))
              (then
                (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
                (local.set $k (i32.add (local.get $k) (i32.const 969)))
                (if (i32.lt_s (local.get $k) (i32.const -1022))
                  (then (local.set $k (i32.const -1022)))
                )
              )
            )
          )
        )
      )
    )
    (f64.mul
      (local.get $y)
      (f64.reinterpret_i64 (i64.shl (i64.extend_i32_s (i32.add (i32.const 0x3ff) (local.get $k))) (i64.const 52)))
    )
  )

  (func $fade_x2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul
          (local.get $t)
          (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0)))
        )
        (f64x2.splat (f64.const 10.0))
      )
    )
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17)
      )
      (i32.const 668265263)
    )
  )

  (func $avalanche (param $acc i32) (result i32)
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 15))))
    (local.set $acc (i32.mul (local.get $acc) (i32.const -2048144777)))
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 13))))
    (local.set $acc (i32.mul (local.get $acc) (i32.const -1028477379)))
    (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 16)))
  )

  (func $hash2Unit (param $seed i32) (param $x i32) (param $y i32) (result f64)
    (f64.mul
      (f64.convert_i32_u
        (call $avalanche
          (call $hashLane
            (call $hashLane (i32.add (local.get $seed) (i32.const 374761401)) (local.get $x))
            (local.get $y)
          )
        )
      )
      (f64.const 0x1p-32)
    )
  )

  (func $hashYIdx (param $hx i32) (param $y i32) (result i32)
    (i32.shl
      (i32.shr_u (call $avalanche (call $hashLane (local.get $hx) (local.get $y))) (i32.const 24))
      (i32.const 3)
    )
  )

  (func $wrap (param $x f64) (param $period i32) (result f64)
    (local $pf f64)
    (local $r f64)
    (if (i32.eqz (local.get $period))
      (then (return (local.get $x)))
    )
    (local.set $pf (f64.convert_i32_s (local.get $period)))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $pf)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $pf))) (local.get $pf))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $pf))))
    )
    (if (f64.ge (local.get $r) (local.get $pf))
      (then (local.set $r (f64.sub (local.get $r) (local.get $pf))))
    )
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $gradOctave
    (param $h0 i32)
    (param $x f64)
    (param $y f64)
    (param $px i32)
    (param $py i32)
    (result f64)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $x0 i32)
    (local $y0 i32)
    (local $x1 i32)
    (local $y1 i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $o00 i32)
    (local $o10 i32)
    (local $o01 i32)
    (local $o11 i32)
    (local $sx f64)
    (local $sy f64)
    (local $vty v128)
    (local $vd0 v128)
    (local $vd1 v128)
    (local $vuv v128)
    (local $vab v128)
    (local $a f64)
    (local $b f64)

    (local.set $fx (f64.floor (local.get $x)))
    (local.set $fy (f64.floor (local.get $y)))
    (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
    (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
    (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
    (local.set $y0 (i32.trunc_f64_s (local.get $fy)))
    (local.set $x1 (i32.add (local.get $x0) (i32.const 1)))
    (local.set $y1 (i32.add (local.get $y0) (i32.const 1)))
    (if (i32.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (i32.const 0))))
    (if (i32.eq (local.get $y1) (local.get $py)) (then (local.set $y1 (i32.const 0))))

    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $x0)))
    (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1)))
    (local.set $o00 (call $hashYIdx (local.get $hx0) (local.get $y0)))
    (local.set $o10 (call $hashYIdx (local.get $hx1) (local.get $y0)))
    (local.set $o01 (call $hashYIdx (local.get $hx0) (local.get $y1)))
    (local.set $o11 (call $hashYIdx (local.get $hx1) (local.get $y1)))

    (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
    (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
    (local.set $vty (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
    (local.set $vd0
      (f64x2.add
        (f64x2.mul
          (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o00))) (f64.load (local.get $o01)))
          (f64x2.splat (local.get $tx)))
        (f64x2.mul
          (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o00))) (f64.load offset=2048 (local.get $o01)))
          (local.get $vty))))
    (local.set $vd1
      (f64x2.add
        (f64x2.mul
          (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o10))) (f64.load (local.get $o11)))
          (f64x2.splat (local.get $sx)))
        (f64x2.mul
          (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o10))) (f64.load offset=2048 (local.get $o11)))
          (local.get $vty))))
    (local.set $vuv (call $fade_x2 (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $ty))))
    (local.set $vab
      (f64x2.add (local.get $vd0)
        (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $vuv))) (f64x2.sub (local.get $vd1) (local.get $vd0)))))
    (local.set $a (f64x2.extract_lane 0 (local.get $vab)))
    (local.set $b (f64x2.extract_lane 1 (local.get $vab)))
    (f64.add (local.get $a) (f64.mul (f64x2.extract_lane 1 (local.get $vuv)) (f64.sub (local.get $b) (local.get $a))))
  )

  ;; Evaluates local weather point into OUT[0..8] at offset 4288.
  (func (export "evalWeatherPoint")
    (param $sNorm f64)
    (param $uNorm f64)
    (param $h f64)
    (param $lit f64)
    (param $litGradS f64)
    (param $climateWetness f64)
    (param $climateTempC f64)
    (param $seasonSin f64)
    (param $synShiftNorm f64)
    (param $gustShiftNorm f64)
    (param $stormAdvectNorm f64)
    (param $uDrift f64)
    (param $rimProx f64)

    (local $airDensity f64)
    (local $absGrad f64)
    (local $terminator f64)
    (local $litGradSign f64)
    (local $tempC f64)
    (local $synPeriod i32)
    (local $gustPeriod i32)
    (local $synX f64)
    (local $synY f64)
    (local $synSum f64)
    (local $synoptic f64)
    (local $gustX f64)
    (local $gustY f64)
    (local $gust f64)
    (local $wetness f64)
    (local $baseSpeedS f64)
    (local $termWindGain f64)
    (local $windS f64)
    (local $uAbsM f64)
    (local $uInwardSign f64)
    (local $kataU f64)
    (local $eddyU f64)
    (local $frontU f64)
    (local $windU f64)
    (local $tropFade f64)
    (local $sShifted f64)
    (local $sampleSM f64)
    (local $sampleUM f64)
    (local $cellsS i32)
    (local $cellsU i32)
    (local $cellS f64)
    (local $cellU f64)
    (local $circM f64)
    (local $halfCircM f64)
    (local $ix0 i32)
    (local $iy0 i32)
    (local $dy i32)
    (local $dx i32)
    (local $cy i32)
    (local $cx i32)
    (local $stormSeed i32)
    (local $activeBias f64)
    (local $bestDistSq f64)
    (local $found i32)
    (local $jx f64)
    (local $jy f64)
    (local $dsM f64)
    (local $duM f64)
    (local $d2 f64)
    (local $stormDistM f64)
    (local $stormIntensity f64)
    (local $syn01 f64)
    (local $baseCloud f64)
    (local $cloudCover f64)
    (local $wetDrive f64)
    (local $wetRate f64)
    (local $precipCode f64)
    (local $precipRate f64)
    (local $windSpeed f64)
    (local $rawRate f64)
    (local $precipExt f64)
    (local $hazeTau f64)
    (local $optDepth f64)
    (local $visM f64)

    (local.set $airDensity
      (call $dexp
        (f64.mul
          (f64.neg (f64.max (local.get $h) (f64.const 0.0)))
          (f64.load offset=4120 (i32.const 0))
        )
      )
    )
    (local.set $absGrad
      (if (result f64) (f64.lt (local.get $litGradS) (f64.const 0.0))
        (then (f64.neg (local.get $litGradS)))
        (else (local.get $litGradS))
      )
    )
    (local.set $terminator (f64.div (local.get $absGrad) (f64.add (local.get $absGrad) (f64.const 4e-5))))
    (local.set $litGradSign
      (if (result f64) (f64.eq (local.get $litGradS) (f64.const 0.0))
        (then (f64.const 0.0))
        (else
          (select (f64.const 1.0) (f64.const -1.0) (f64.gt (local.get $litGradS) (f64.const 0.0)))
        )
      )
    )
    (local.set $tempC
      (f64.add
        (f64.add
          (local.get $climateTempC)
          (f64.mul (f64.load offset=4176 (i32.const 0)) (local.get $seasonSin))
        )
        (f64.mul (f64.sub (local.get $lit) (f64.const 0.5)) (f64.const 4.5))
      )
    )

    ;; Synoptic 2-octave fbm2
    (local.set $synPeriod (i32.load offset=4256 (i32.const 0)))
    (local.set $synX
      (call $wrap
        (f64.mul
          (call $wrap (f64.sub (local.get $sNorm) (local.get $synShiftNorm)) (i32.const 1))
          (f64.convert_i32_s (local.get $synPeriod))
        )
        (local.get $synPeriod)
      )
    )
    (local.set $synY
      (f64.add
        (f64.mul (f64.mul (local.get $uNorm) (f64.load offset=4200 (i32.const 0))) (f64.const 0.5))
        (local.get $uDrift)
      )
    )
    (local.set $synSum
      (f64.add
        (f64.const 0.0)
        (call $gradOctave
          (i32.load offset=4096 (i32.const 0))
          (local.get $synX)
          (local.get $synY)
          (local.get $synPeriod)
          (i32.const 0)
        )
      )
    )
    (local.set $synSum
      (f64.add
        (local.get $synSum)
        (f64.mul
          (f64.const 0.5)
          (call $gradOctave
            (i32.load offset=4100 (i32.const 0))
            (f64.mul (local.get $synX) (f64.const 2.0))
            (f64.mul (local.get $synY) (f64.const 2.0))
            (i32.shl (local.get $synPeriod) (i32.const 1))
            (i32.const 0)
          )
        )
      )
    )
    (local.set $synoptic (call $clamp (f64.div (local.get $synSum) (f64.const 1.5)) (f64.const -1.0) (f64.const 1.0)))

    ;; Gust 1-octave fbm2
    (local.set $gustPeriod (i32.load offset=4260 (i32.const 0)))
    (local.set $gustX
      (call $wrap
        (f64.mul
          (call $wrap (f64.sub (local.get $sNorm) (local.get $gustShiftNorm)) (i32.const 1))
          (f64.convert_i32_s (local.get $gustPeriod))
        )
        (local.get $gustPeriod)
      )
    )
    (local.set $gustY
      (f64.sub
        (f64.mul (local.get $uNorm) (f64.load offset=4200 (i32.const 0)))
        (f64.mul (local.get $uDrift) (f64.const 0.7))
      )
    )
    (local.set $gust
      (call $clamp
        (f64.add
          (f64.const 0.0)
          (call $gradOctave
            (i32.load offset=4104 (i32.const 0))
            (local.get $gustX)
            (local.get $gustY)
            (local.get $gustPeriod)
            (i32.const 0)
          )
        )
        (f64.const -1.0)
        (f64.const 1.0)
      )
    )

    (local.set $wetness
      (call $clamp
        (f64.add
          (local.get $climateWetness)
          (f64.mul (f64.mul (f64.load offset=4184 (i32.const 0)) (local.get $seasonSin)) (f64.const 0.25))
        )
        (f64.const 0.01)
        (f64.const 0.99)
      )
    )

    ;; Horizontal wind field
    (local.set $baseSpeedS
      (f64.add
        (f64.add
          (f64.add (f64.const 6.0) (f64.mul (f64.const 4.0) (local.get $wetness)))
          (f64.mul (f64.const 4.0) (local.get $synoptic))
        )
        (f64.mul (f64.const 3.5) (local.get $gust))
      )
    )
    (local.set $termWindGain
      (f64.add
        (f64.const 4.0)
        (f64.mul (f64.const 8.0) (call $smoothstep (f64.const 2e-5) (f64.const 2e-4) (local.get $absGrad)))
      )
    )
    (local.set $windS
      (f64.add
        (f64.mul
          (f64.mul (f64.load offset=4192 (i32.const 0)) (local.get $baseSpeedS))
          (f64.add (f64.const 1.0) (f64.mul (f64.const 0.45) (local.get $terminator)))
        )
        (f64.mul
          (f64.mul (f64.mul (local.get $litGradSign) (local.get $terminator)) (local.get $termWindGain))
          (f64.const 0.7)
        )
      )
    )

    (local.set $uAbsM
      (f64.mul
        (if (result f64) (f64.lt (local.get $uNorm) (f64.const 0.0))
          (then (f64.neg (local.get $uNorm)))
          (else (local.get $uNorm))
        )
        (f64.load offset=4112 (i32.const 0))
      )
    )
    (local.set $uInwardSign
      (if (result f64) (f64.eq (local.get $uNorm) (f64.const 0.0))
        (then (f64.const 0.0))
        (else
          (select (f64.const -1.0) (f64.const 1.0) (f64.gt (local.get $uNorm) (f64.const 0.0)))
        )
      )
    )
    (local.set $kataU
      (f64.mul
        (f64.mul
          (f64.mul
            (local.get $uInwardSign)
            (call $clamp (f64.div (local.get $uAbsM) (f64.const 4000.0)) (f64.const 0.0) (f64.const 1.0))
          )
          (local.get $rimProx)
        )
        (f64.add
          (f64.const 7.5)
          (f64.mul (f64.const 3.0) (f64.sub (f64.const 1.0) (f64.mul (local.get $lit) (f64.const 0.4))))
        )
      )
    )
    (local.set $eddyU
      (f64.mul
        (f64.add
          (f64.mul (local.get $gust) (f64.const 2.5))
          (f64.mul (local.get $synoptic) (f64.const 2.0))
        )
        (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.65) (local.get $rimProx)))
      )
    )
    (local.set $frontU
      (f64.mul
        (f64.mul
          (select (f64.const -1.0) (f64.const 1.0) (f64.ge (local.get $uNorm) (f64.const 0.0)))
          (local.get $terminator)
        )
        (f64.add
          (f64.const 5.5)
          (f64.mul (f64.const 3.5) (call $smoothstep (f64.const 2e-5) (f64.const 2e-4) (local.get $absGrad)))
        )
      )
    )
    (local.set $windU (f64.add (f64.add (local.get $kataU) (local.get $eddyU)) (local.get $frontU)))

    ;; Always write windS, windU, tempC, airDensity
    (v128.store offset=4304 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $windS)) (local.get $windU)))
    (v128.store offset=4344 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $tempC)) (local.get $airDensity)))

    ;; High-altitude thin air suppression
    (if
      (i32.or
        (f64.gt (local.get $h) (f64.load offset=4128 (i32.const 0)))
        (f64.lt (local.get $airDensity) (f64.const 0.007))
      )
      (then
        (v128.store offset=4288 (i32.const 0) (f64x2.splat (f64.const 0.0)))
        (f64.store offset=4320 (i32.const 0) (f64.const 0.0))
        (v128.store offset=4328 (i32.const 0) (f64x2.splat (f64.const inf)))
        (return)
      )
    )

    (local.set $tropFade
      (f64.sub
        (f64.const 1.0)
        (call $smoothstep
          (f64.load offset=4136 (i32.const 0))
          (f64.load offset=4128 (i32.const 0))
          (local.get $h)
        )
      )
    )

    ;; nearestStormCore 3x3 lattice evaluation
    (local.set $cellsS (i32.load offset=4264 (i32.const 0)))
    (local.set $cellsU (i32.load offset=4268 (i32.const 0)))
    (local.set $cellS (f64.load offset=4208 (i32.const 0)))
    (local.set $cellU (f64.load offset=4216 (i32.const 0)))
    (local.set $circM (f64.load offset=4152 (i32.const 0)))
    (local.set $halfCircM (f64.load offset=4160 (i32.const 0)))
    (local.set $stormSeed (i32.load offset=4272 (i32.const 0)))

    (local.set $sShifted (call $wrap (f64.sub (local.get $sNorm) (local.get $stormAdvectNorm)) (i32.const 1)))
    (local.set $sampleSM (f64.mul (local.get $sShifted) (local.get $circM)))
    (local.set $sampleUM
      (f64.mul
        (f64.add (local.get $uNorm) (f64.const 1.0))
        (f64.mul (f64.mul (f64.convert_i32_s (local.get $cellsU)) (local.get $cellU)) (f64.const 0.5))
      )
    )
    (local.set $ix0 (i32.trunc_f64_s (f64.floor (f64.mul (local.get $sShifted) (f64.convert_i32_s (local.get $cellsS))))))
    (local.set $iy0
      (i32.trunc_f64_s
        (f64.floor
          (f64.mul
            (f64.mul (f64.add (local.get $uNorm) (f64.const 1.0)) (f64.const 0.5))
            (f64.convert_i32_s (local.get $cellsU))
          )
        )
      )
    )
    (local.set $activeBias
      (call $clamp
        (f64.add
          (f64.add (f64.const 0.18) (f64.mul (local.get $wetness) (f64.const 0.42)))
          (f64.mul (local.get $rimProx) (f64.const 0.22))
        )
        (f64.const 0.12)
        (f64.const 0.82)
      )
    )
    (local.set $bestDistSq (f64.const inf))
    (local.set $found (i32.const 0))

    (local.set $dy (i32.const -1))
    (block $doneY
      (loop $loopY
        (br_if $doneY (i32.gt_s (local.get $dy) (i32.const 1)))
        (local.set $cy (i32.add (local.get $iy0) (local.get $dy)))
        (if (i32.and (i32.ge_s (local.get $cy) (i32.const 0)) (i32.lt_s (local.get $cy) (local.get $cellsU)))
          (then
            (local.set $dx (i32.const -1))
            (block $doneX
              (loop $loopX
                (br_if $doneX (i32.gt_s (local.get $dx) (i32.const 1)))
                (local.set $cx (i32.rem_s (i32.add (local.get $ix0) (local.get $dx)) (local.get $cellsS)))
                (if (i32.lt_s (local.get $cx) (i32.const 0))
                  (then (local.set $cx (i32.add (local.get $cx) (local.get $cellsS))))
                )
                (if
                  (f64.le
                    (call $hash2Unit (local.get $stormSeed) (local.get $cx) (local.get $cy))
                    (local.get $activeBias)
                  )
                  (then
                    (local.set $jx
                      (f64.add
                        (f64.const 0.2)
                        (f64.mul
                          (f64.const 0.6)
                          (call $hash2Unit
                            (i32.xor (local.get $stormSeed) (i32.const -1640531527))
                            (local.get $cx)
                            (local.get $cy)
                          )
                        )
                      )
                    )
                    (local.set $jy
                      (f64.add
                        (f64.const 0.2)
                        (f64.mul
                          (f64.const 0.6)
                          (call $hash2Unit
                            (i32.xor (local.get $stormSeed) (i32.const -2048144789))
                            (local.get $cx)
                            (local.get $cy)
                          )
                        )
                      )
                    )
                    (local.set $dsM
                      (f64.sub
                        (f64.mul (f64.add (f64.convert_i32_s (local.get $cx)) (local.get $jx)) (local.get $cellS))
                        (local.get $sampleSM)
                      )
                    )
                    (if (f64.gt (local.get $dsM) (local.get $halfCircM))
                      (then (local.set $dsM (f64.sub (local.get $dsM) (local.get $circM))))
                      (else
                        (if (f64.lt (local.get $dsM) (f64.neg (local.get $halfCircM)))
                          (then (local.set $dsM (f64.add (local.get $dsM) (local.get $circM))))
                        )
                      )
                    )
                    (local.set $duM
                      (f64.sub
                        (f64.mul (f64.add (f64.convert_i32_s (local.get $cy)) (local.get $jy)) (local.get $cellU))
                        (local.get $sampleUM)
                      )
                    )
                    (local.set $d2 (f64.add (f64.mul (local.get $dsM) (local.get $dsM)) (f64.mul (local.get $duM) (local.get $duM))))
                    (if (f64.lt (local.get $d2) (local.get $bestDistSq))
                      (then
                        (local.set $bestDistSq (local.get $d2))
                        (local.set $found (i32.const 1))
                      )
                    )
                  )
                )
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $loopX)
              )
            )
          )
        )
        (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
        (br $loopY)
      )
    )

    (local.set $stormDistM (f64.const inf))
    (local.set $stormIntensity (f64.const 0.0))
    (if (local.get $found)
      (then
        (local.set $stormDistM (f64.sqrt (local.get $bestDistSq)))
        (if (f64.le (local.get $stormDistM) (f64.load offset=4224 (i32.const 0)))
          (then
            (local.set $stormIntensity
              (call $smoothstep
                (f64.load offset=4224 (i32.const 0))
                (f64.load offset=4232 (i32.const 0))
                (local.get $stormDistM)
              )
            )
          )
          (else (local.set $stormDistM (f64.const inf)))
        )
      )
    )

    (local.set $syn01 (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (local.get $synoptic))))
    (local.set $baseCloud
      (call $clamp
        (f64.sub
          (f64.add
            (f64.mul (local.get $syn01) (f64.const 0.45))
            (f64.mul (local.get $wetness) (f64.const 0.35))
          )
          (f64.const 0.08)
        )
        (f64.const 0.0)
        (f64.const 0.82)
      )
    )
    (local.set $cloudCover
      (call $clamp
        (f64.mul
          (f64.add
            (f64.add
              (f64.add (local.get $baseCloud) (f64.mul (f64.const 0.42) (local.get $rimProx)))
              (f64.mul (f64.const 0.28) (local.get $terminator))
            )
            (f64.mul (f64.const 0.45) (local.get $stormIntensity))
          )
          (local.get $tropFade)
        )
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )

    (local.set $wetDrive
      (f64.add
        (f64.add
          (f64.add
            (f64.add
              (f64.mul (local.get $syn01) (f64.const 0.55))
              (f64.mul (local.get $wetness) (f64.const 0.65))
            )
            (f64.mul (local.get $stormIntensity) (f64.const 0.35))
          )
          (f64.mul (local.get $terminator) (f64.const 0.16))
        )
        (f64.mul (local.get $rimProx) (f64.const 0.12))
      )
    )
    (local.set $wetRate (f64.const 0.0))
    (if (f64.gt (local.get $wetDrive) (f64.const 0.72))
      (then
        (local.set $rawRate
          (f64.mul
            (call $clamp
              (f64.mul (f64.sub (local.get $wetDrive) (f64.const 0.72)) (f64.const 2.2))
              (f64.const 0.02)
              (f64.const 1.0)
            )
            (local.get $tropFade)
          )
        )
        (if (f64.ge (local.get $rawRate) (f64.const 1e-4))
          (then (local.set $wetRate (local.get $rawRate)))
        )
      )
    )

    (local.set $precipCode (f64.const 0.0))
    (local.set $precipRate (f64.const 0.0))
    (if (f64.gt (local.get $wetRate) (f64.const 0.0))
      (then
        (local.set $precipCode (select (f64.const 2.0) (f64.const 1.0) (f64.le (local.get $tempC) (f64.const 0.5))))
        (local.set $precipRate (local.get $wetRate))
      )
      (else
        (if (i32.and (f64.lt (local.get $wetness) (f64.const 0.28)) (f64.gt (local.get $airDensity) (f64.const 0.2)))
          (then
            (local.set $windSpeed (f64.sqrt (f64.add (f64.mul (local.get $windS) (local.get $windS)) (f64.mul (local.get $windU) (local.get $windU)))))
            (if (i32.and (f64.gt (local.get $windSpeed) (f64.const 8.5)) (f64.gt (local.get $gust) (f64.const 0.12)))
              (then
                (local.set $rawRate
                  (f64.mul
                    (call $clamp
                      (f64.mul
                        (f64.mul (f64.sub (local.get $gust) (f64.const 0.12)) (f64.const 1.1))
                        (f64.sub (f64.const 1.0) (f64.div (local.get $wetness) (f64.const 0.28)))
                      )
                      (f64.const 0.02)
                      (f64.const 1.0)
                    )
                    (local.get $tropFade)
                  )
                )
                (if (f64.ge (local.get $rawRate) (f64.const 1e-4))
                  (then
                    (local.set $precipCode (f64.const 3.0))
                    (local.set $precipRate (local.get $rawRate))
                  )
                )
              )
            )
          )
        )
      )
    )

    (local.set $precipExt
      (if (result f64) (f64.eq (local.get $precipCode) (f64.const 0.0))
        (then (f64.const 0.0))
        (else
          (f64.mul
            (local.get $precipRate)
            (if (result f64) (f64.eq (local.get $precipCode) (f64.const 1.0))
              (then (f64.const 4.2))
              (else
                (select (f64.const 5.2) (f64.const 5.8) (f64.eq (local.get $precipCode) (f64.const 2.0)))
              )
            )
          )
        )
      )
    )
    (local.set $hazeTau
      (f64.add
        (f64.add
          (f64.mul (f64.load offset=4168 (i32.const 0)) (f64.const 0.04))
          (f64.mul (local.get $cloudCover) (f64.const 0.03))
        )
        (f64.mul (local.get $stormIntensity) (f64.const 0.35))
      )
    )
    (local.set $optDepth (f64.mul (f64.add (local.get $precipExt) (local.get $hazeTau)) (local.get $airDensity)))
    (local.set $visM
      (call $clamp
        (f64.mul (f64.const 120000.0) (call $dexp (f64.neg (local.get $optDepth))))
        (f64.const 400.0)
        (f64.const 120000.0)
      )
    )

    (v128.store offset=4288 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $precipCode)) (local.get $precipRate)))
    (v128.store offset=4320 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $cloudCover)) (local.get $visM)))
    (f64.store offset=4336 (i32.const 0) (local.get $stormDistM))
  )
)
