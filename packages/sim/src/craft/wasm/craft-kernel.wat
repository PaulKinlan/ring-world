;; Hand-written WebAssembly Text (WAT) deterministic RK2 flight physics & boost/drag kernel
;; for packages/sim/src/craft/ (issue #1941, keeping chord/** untouched).
;;
;; Zero external imports, strictly <= 4,096 bytes for synchronous compilation everywhere.
;; Linear memory ABI (1 x 64 KiB page, f64[0..70]):
;;   0..13  : [R, C, tilesAround, omega, gMps2, maxU, maxH, atmoD0, topM, scaleH, fadeStart, maxSpeed, dtS, isFly]
;;   14..35 : [minClr, cruiseSpeed, boostSpeed, thrustAccel, boostThrustAccel, minTrim, maxTrim, trimRate,
;;             hoverOmega, hoverDamping, hopVel, lateralGrip, dragPerS, maxRoll, boostDrain, boostMinE,
;;             rechDelayParam, rechRateGround, rechRateAir, pulseThrust, shipBaseThrust, shipBoostThrust]
;;   36..49 : [fwd, str, wishFwd, wishStr, cy, sy, yaw, ascend, descend, wantBoost, hasThrust, dirS, dirU, dirH]
;;   50..70 : [ts0, s, u, h, vS, vU, vH, roll, energy, boostActive, rechDelay, grounded,
;;             airDensity, effectiveG, altAglM, discontinuity, hoverTrim, prevYaw, hasPrevYaw, prevAscend, hopCd]

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))

  (global $g_aSU (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_aH (mut f64) (f64.const 0.0))
  (global $g_rotAH (mut f64) (f64.const 0.0))
  (global $g_ts0 (mut f64) (f64.const 0.0))
  (global $g_s (mut f64) (f64.const 0.0))
  (global $g_axisFloor (mut f64) (f64.const 1000.0))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $Z)))

  (func $safe0 (param $x f64) (result f64)
    (select (local.get $x) (global.get $Z) (call $is_fin (local.get $x))))

  (func $is_fin2 (param $v v128) (result v128)
    (f64x2.eq (f64x2.sub (local.get $v) (local.get $v)) (f64x2.splat (global.get $Z))))

  (func $safe0_2 (param $v v128) (result v128)
    (v128.and (local.get $v) (call $is_fin2 (local.get $v))))

  (func $cubic (param $t f64) (result f64)
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $clamp_vel2 (param $v v128) (result v128)
    (f64x2.max (f64x2.splat (f64.const -10000000.0))
      (f64x2.min (f64x2.splat (f64.const 10000000.0)) (v128.and (local.get $v) (call $is_fin2 (local.get $v))))))

  (func $clamp_vel (param $v f64) (result f64)
    (if (i32.eqz (call $is_fin (local.get $v)))
      (then (return (global.get $Z))))
    (f64.max (f64.const -10000000.0) (f64.min (f64.const 10000000.0) (local.get $v))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $m))) (local.get $m))))
    (if (i32.or (f64.lt (local.get $r) (global.get $Z)) (f64.ge (local.get $r) (local.get $m)))
      (then (return (global.get $Z))))
    (f64.add (local.get $r) (global.get $Z)))

  (func $wrap_pos (param $ts0 f64) (param $s f64) (param $tilesAround f64)
    (local $ts0F f64)
    (local $sTot f64)
    (local $carry f64)
    (local $sOut f64)
    (if (i32.and
          (i32.and (f64.ge (local.get $s) (global.get $Z)) (f64.lt (local.get $s) (f64.const 64.0)))
          (i32.and
            (f64.eq (local.get $ts0) (f64.floor (local.get $ts0)))
            (i32.and (f64.ge (local.get $ts0) (global.get $Z)) (f64.lt (local.get $ts0) (local.get $tilesAround)))))
      (then
        (global.set $g_ts0 (local.get $ts0))
        (global.set $g_s (local.get $s))
        (return)))
    (local.set $ts0F (f64.floor (local.get $ts0)))
    (local.set $sTot
      (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $ts0F)) (f64.const 64.0))))
    (local.set $carry (f64.floor (f64.div (local.get $sTot) (f64.const 64.0))))
    (local.set $sOut (f64.sub (local.get $sTot) (f64.mul (local.get $carry) (f64.const 64.0))))
    (if (f64.ge (local.get $sOut) (f64.const 64.0))
      (then
        (local.set $sOut (global.get $Z))
        (local.set $carry (f64.add (local.get $carry) (global.get $ONE))))
      (else
        (if (f64.lt (local.get $sOut) (global.get $Z))
          (then (local.set $sOut (global.get $Z))))))
    (global.set $g_ts0 (call $floor_mod (f64.add (local.get $ts0F) (local.get $carry)) (local.get $tilesAround)))
    (global.set $g_s (f64.add (local.get $sOut) (global.get $Z))))

  ;; Accurate IEEE-754 exp(x) via Cody-Waite ln(2) split + degree-11 Horner poly + i64 exp bias.
  (func $exp (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $p f64)
    (if (i32.eqz (call $is_fin (local.get $x)))
      (then (return (select (global.get $Z) (local.get $x) (f64.lt (local.get $x) (global.get $Z))))))
    (if (f64.le (local.get $x) (f64.const -708.0)) (then (return (global.get $Z))))
    (if (f64.ge (local.get $x) (f64.const 709.0)) (then (return (f64.const inf))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082146973659064e-10))))
    (local.set $p (f64.const 2.08767569878681e-9))
    (local.set $p (f64.add (f64.const 2.505210838544172e-8) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.755731922398589e-7) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1023))) (i64.const 52)))))

  (func $air_density (param $h f64) (param $d0 f64) (param $topM f64) (param $scaleH f64) (param $fadeStart f64) (result f64)
    (local $base f64)
    (if (i32.or
          (i32.or (f64.le (local.get $d0) (global.get $Z)) (f64.le (local.get $topM) (global.get $Z)))
          (f64.ge (local.get $h) (local.get $topM)))
      (then (return (global.get $Z))))
    (local.set $base
      (f64.mul (local.get $d0) (call $exp (f64.div (f64.neg (f64.max (global.get $Z) (local.get $h))) (local.get $scaleH)))))
    (if (f64.le (local.get $h) (local.get $fadeStart)) (then (return (local.get $base))))
    (f64.mul
      (local.get $base)
      (f64.sub (global.get $ONE)
        (call $cubic (f64.div (f64.sub (local.get $h) (local.get $fadeStart)) (f64.sub (local.get $topM) (local.get $fadeStart)))))))

  (func $wrap_angle (param $a f64) (result f64)
    (local $r f64)
    (if (i32.eqz (call $is_fin (local.get $a))) (then (return (global.get $Z))))
    (local.set $r (f64.add (local.get $a) (f64.const 3.141592653589793)))
    (local.set $r
      (f64.sub (local.get $r)
        (f64.mul (f64.trunc (f64.div (local.get $r) (f64.const 6.283185307179586))) (f64.const 6.283185307179586))))
    (if (f64.le (local.get $r) (global.get $Z))
      (then (local.set $r (f64.add (local.get $r) (f64.const 6.283185307179586)))))
    (f64.sub (local.get $r) (f64.const 3.141592653589793)))

  (func $eval_accel
    (param $h f64) (param $vSU v128) (param $vH f64)
    (param $isFly i32) (param $boostActive i32) (param $hoverTrimM f64) (param $hopCd f64)
    (local $R f64) (local $omega f64) (local $rEff f64) (local $vT f64)
    (local $vS f64) (local $vU f64)
    (local $aSU v128) (local $cySy v128) (local $negSyCy v128) (local $aH f64)
    (local $targetSpeed f64) (local $cy f64) (local $sy f64) (local $vFwd f64) (local $vLat f64)
    (local $maxFwdA f64) (local $aFwd f64) (local $aLat f64) (local $altAbove f64)
    (local $cushionW f64) (local $hOmega f64) (local $rawHover f64) (local $minHover f64)
    (local $rho f64) (local $drag f64) (local $liftAuth f64)
    (local $thrustMag f64) (local $pulseMag f64) (local $boostMag f64) (local $hasThrust i32)

    (local.set $vS (f64x2.extract_lane 0 (local.get $vSU)))
    (local.set $vU (f64x2.extract_lane 1 (local.get $vSU)))
    (local.set $R (f64.load (i32.const 0)))
    (local.set $omega (f64.load (i32.const 24)))
    (local.set $rEff (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (local.get $h))))
    (local.set $vT (f64.add (f64.mul (local.get $omega) (local.get $rEff)) (local.get $vS)))
    (local.set $aSU
      (f64x2.replace_lane 1
        (f64x2.splat
          (f64.add
            (f64.mul (f64.mul (f64.const 2.0) (local.get $omega)) (local.get $vH))
            (f64.div (f64.mul (local.get $vS) (local.get $vH)) (local.get $rEff))))
        (global.get $Z)))
    (local.set $aH (f64.div (f64.neg (f64.mul (local.get $vT) (local.get $vT))) (local.get $rEff)))
    (global.set $g_rotAH (local.get $aH))

    (if (local.get $isFly)
      (then
        (local.set $targetSpeed
          (select (f64.load (i32.const 128)) (f64.load (i32.const 120)) (local.get $boostActive)))
        (local.set $cySy (v128.load (i32.const 320)))
        (local.set $cy (f64x2.extract_lane 0 (local.get $cySy)))
        (local.set $sy (f64x2.extract_lane 1 (local.get $cySy)))
        (local.set $vFwd (f64.add (f64.mul (local.get $vS) (local.get $cy)) (f64.mul (local.get $vU) (local.get $sy))))
        (local.set $vLat (f64.add (f64.mul (f64.neg (local.get $vS)) (local.get $sy)) (f64.mul (local.get $vU) (local.get $cy))))
        (local.set $maxFwdA
          (select (f64.load (i32.const 144)) (f64.load (i32.const 136)) (local.get $boostActive)))
        (local.set $aFwd
          (f64.max (f64.neg (local.get $maxFwdA))
            (f64.min (local.get $maxFwdA)
              (f64.mul
                (f64.sub (f64.mul (f64.load (i32.const 304)) (local.get $targetSpeed)) (local.get $vFwd))
                (select (f64.const 3.2) (f64.const 2.2) (local.get $boostActive))))))
        (local.set $aLat
          (f64.mul
            (f64.sub (f64.mul (f64.load (i32.const 312)) (local.get $targetSpeed)) (local.get $vLat))
            (f64.load (i32.const 200))))
        (local.set $negSyCy (f64x2.replace_lane 1 (f64x2.splat (f64.neg (local.get $sy))) (local.get $cy)))
        (local.set $aSU
          (f64x2.add (local.get $aSU)
            (f64x2.add
              (f64x2.mul (f64x2.splat (local.get $aFwd)) (local.get $cySy))
              (f64x2.mul (f64x2.splat (local.get $aLat)) (local.get $negSyCy)))))

        (local.set $altAbove (f64.sub (local.get $h) (local.get $hoverTrimM)))
        (if (f64.lt (local.get $altAbove) (f64.const 6.5))
          (then
            (local.set $cushionW (global.get $ONE))
            (if (f64.gt (local.get $altAbove) (f64.const 2.5))
              (then
                (local.set $cushionW
                  (f64.sub (global.get $ONE)
                    (call $cubic (f64.mul (f64.sub (local.get $altAbove) (f64.const 2.5)) (f64.const 0.25)))))))
            (local.set $hOmega (f64.load (i32.const 176)))
            (local.set $rawHover
              (f64.add
                (f64.add
                  (select (f64.neg (local.get $aH)) (global.get $Z) (call $is_fin (local.get $aH)))
                  (f64.mul (f64.mul (local.get $hOmega) (local.get $hOmega)) (f64.sub (local.get $hoverTrimM) (local.get $h))))
                (f64.mul (f64.mul (f64.mul (f64.const 2.0) (f64.load (i32.const 184))) (local.get $hOmega)) (f64.neg (local.get $vH)))))
            (local.set $minHover
              (select
                (global.get $Z)
                (f64.mul (f64.const -0.5) (f64.load (i32.const 32)))
                (i32.and (f64.gt (local.get $hopCd) (f64.const 0.15)) (f64.gt (local.get $vH) (global.get $Z)))))
            (local.set $aH
              (f64.add (local.get $aH) (f64.mul (f64.max (local.get $minHover) (local.get $rawHover)) (local.get $cushionW)))))))
      (else
        (local.set $hasThrust (f64.ne (f64.load (i32.const 368)) (global.get $Z)))
        (local.set $rho
          (call $air_density (local.get $h) (f64.load (i32.const 56)) (f64.load (i32.const 64))
            (f64.load (i32.const 72)) (f64.load (i32.const 80))))
        (if (f64.gt (local.get $rho) (global.get $Z))
          (then
            (local.set $drag (f64.mul (f64.load (i32.const 208)) (local.get $rho)))
            (local.set $aSU (f64x2.sub (local.get $aSU) (f64x2.mul (f64x2.splat (local.get $drag)) (local.get $vSU))))
            (local.set $aH (f64.sub (local.get $aH) (f64.mul (local.get $drag) (local.get $vH))))
            (if (i32.and (f64.eq (f64.load (i32.const 352)) (global.get $Z)) (call $is_fin (global.get $g_rotAH)))
              (then
                (local.set $liftAuth (f64.min (global.get $ONE) (f64.div (local.get $rho) (f64.const 0.1))))
                (local.set $aH (f64.add (local.get $aH) (f64.mul (f64.neg (global.get $g_rotAH)) (local.get $liftAuth))))
                (if (i32.eqz (local.get $hasThrust))
                  (then (local.set $aH (f64.sub (local.get $aH) (f64.mul (f64.mul (local.get $vH) (f64.const 2.4)) (local.get $liftAuth))))))))))
        (if (local.get $hasThrust)
          (then
            (local.set $thrustMag (f64.load (i32.const 272)))
            (if (local.get $boostActive)
              (then
                (local.set $boostMag (f64.load (i32.const 280)))
                (if (f64.lt (local.get $rho) (f64.const 0.05))
                  (then
                    (local.set $pulseMag (f64.load (i32.const 264)))
                    (local.set $thrustMag
                      (f64.add (local.get $boostMag)
                        (f64.mul (f64.sub (local.get $pulseMag) (local.get $boostMag))
                          (call $cubic (f64.sub (global.get $ONE) (f64.div (local.get $rho) (f64.const 0.05))))))))
                  (else (local.set $thrustMag (local.get $boostMag))))))
            (local.set $aSU (f64x2.add (local.get $aSU) (f64x2.mul (v128.load (i32.const 376)) (f64x2.splat (local.get $thrustMag)))))
            (local.set $aH (f64.add (local.get $aH) (f64.mul (f64.load (i32.const 392)) (local.get $thrustMag))))))))

    (global.set $g_aSU (local.get $aSU))
    (global.set $g_aH (local.get $aH)))

  ;; Steps state in f64[50..70] forward `ticks` ticks (ground === null && water === null).
  (func (export "stepCraftTicks") (param $ticks i32)
    (local $tick i32)
    (local $R f64) (local $tilesAround f64) (local $omega f64) (local $maxU f64) (local $maxH f64)
    (local $d0 f64) (local $topM f64) (local $scaleH f64) (local $fadeStart f64)
    (local $maxSpeed f64) (local $dtS f64) (local $isFly i32) (local $minClr f64)
    (local $ts0 f64) (local $s f64) (local $u f64) (local $h f64)
    (local $vS f64) (local $vU f64) (local $vH f64)
    (local $vSU v128) (local $midVSU v128) (local $ts0_s v128) (local $u_h v128) (local $su2 v128)
    (local $rollRad f64) (local $energy f64) (local $boostActive i32) (local $rechDelay f64)
    (local $grounded i32) (local $hoverTrimM f64) (local $prevYaw f64)
    (local $hasPrevYaw i32) (local $prevAscend i32) (local $hopCd f64)
    (local $initRho f64) (local $drainScale f64)
    (local $ascend i32) (local $descend i32) (local $wantBoost i32)
    (local $steps i32) (local $i i32) (local $stepCap f64) (local $candSteps i32)
    (local $hDt f64) (local $halfDt f64) (local $rEff0 f64) (local $rEffMid f64)
    (local $midVS f64) (local $midVU f64) (local $midVH f64) (local $midH f64)
    (local $spd f64) (local $scl f64) (local $prevVS f64) (local $prevVU f64) (local $prevVH f64)
    (local $yaw f64) (local $str f64) (local $maxRoll f64) (local $targetRoll f64)
    (local $rollBlend f64) (local $yawRate f64) (local $hSpd f64) (local $hOmega f64) (local $trimRate f64)

    (if (i32.le_s (local.get $ticks) (i32.const 0)) (then (return)))

    (local.set $R (f64.load (i32.const 0)))
    (local.set $tilesAround (f64.load (i32.const 16)))
    (local.set $omega (f64.load (i32.const 24)))
    (local.set $maxU (f64.load (i32.const 40)))
    (local.set $maxH (f64.load (i32.const 48)))
    (local.set $d0 (f64.load (i32.const 56)))
    (local.set $topM (f64.load (i32.const 64)))
    (local.set $scaleH (f64.load (i32.const 72)))
    (local.set $fadeStart (f64.load (i32.const 80)))
    (local.set $maxSpeed (f64.load (i32.const 88)))
    (local.set $dtS (f64.load (i32.const 96)))
    (local.set $isFly (f64.ne (f64.load (i32.const 104)) (global.get $Z)))
    (local.set $minClr (f64.load (i32.const 112)))
    (local.set $trimRate (f64.load (i32.const 168)))
    (local.set $hOmega (f64.load (i32.const 176)))
    (local.set $maxRoll (f64.load (i32.const 216)))

    (local.set $str (f64.load (i32.const 296)))
    (local.set $yaw (f64.load (i32.const 336)))
    (local.set $ascend (f64.ne (f64.load (i32.const 344)) (global.get $Z)))
    (local.set $descend (f64.ne (f64.load (i32.const 352)) (global.get $Z)))
    (local.set $wantBoost (f64.ne (f64.load (i32.const 360)) (global.get $Z)))
    (local.set $rollBlend (f64.sub (global.get $ONE) (call $exp (f64.mul (f64.const -10.0) (local.get $dtS)))))
    (global.set $g_axisFloor
      (select (f64.load (i32.const 592)) (f64.const 1000.0)
        (f64.gt (f64.load (i32.const 592)) (global.get $Z))))

    (local.set $ts0 (f64.load (i32.const 400)))
    (local.set $s (f64.load (i32.const 408)))
    (local.set $u (f64.load (i32.const 416)))
    (local.set $h (f64.load (i32.const 424)))
    (local.set $vS (f64.load (i32.const 432)))
    (local.set $vU (f64.load (i32.const 440)))
    (local.set $vH (f64.load (i32.const 448)))
    (local.set $rollRad (f64.load (i32.const 456)))
    (local.set $energy (f64.load (i32.const 464)))
    (local.set $boostActive (f64.ne (f64.load (i32.const 472)) (global.get $Z)))
    (local.set $rechDelay (f64.load (i32.const 480)))
    (local.set $grounded (f64.ne (f64.load (i32.const 488)) (global.get $Z)))
    (local.set $hoverTrimM (f64.load (i32.const 528)))
    (local.set $prevYaw (f64.load (i32.const 536)))
    (local.set $hasPrevYaw (f64.ne (f64.load (i32.const 544)) (global.get $Z)))
    (local.set $prevAscend (f64.ne (f64.load (i32.const 552)) (global.get $Z)))
    (local.set $hopCd (f64.load (i32.const 560)))

    (loop $tickLoop
      (if (i32.lt_s (local.get $tick) (local.get $ticks))
        (then
          (local.set $ts0_s (call $safe0_2 (f64x2.replace_lane 1 (f64x2.splat (local.get $ts0)) (local.get $s))))
          (local.set $ts0 (f64x2.extract_lane 0 (local.get $ts0_s)))
          (local.set $s (f64x2.extract_lane 1 (local.get $ts0_s)))
          (local.set $u_h (call $safe0_2 (f64x2.replace_lane 1 (f64x2.splat (local.get $u)) (local.get $h))))
          (local.set $u (f64x2.extract_lane 0 (local.get $u_h)))
          (local.set $h (f64x2.extract_lane 1 (local.get $u_h)))
          (local.set $vSU (call $clamp_vel2 (f64x2.replace_lane 1 (f64x2.splat (local.get $vS)) (local.get $vU))))
          (local.set $vS (f64x2.extract_lane 0 (local.get $vSU)))
          (local.set $vU (f64x2.extract_lane 1 (local.get $vSU)))
          (local.set $vH (call $clamp_vel (local.get $vH)))
          (local.set $rollRad (call $safe0 (local.get $rollRad)))
          (local.set $energy
            (select
              (f64.min (global.get $ONE) (f64.max (global.get $Z) (local.get $energy)))
              (global.get $ONE)
              (call $is_fin (local.get $energy))))
          (if (i32.or (i32.eqz (call $is_fin (local.get $rechDelay))) (f64.lt (local.get $rechDelay) (global.get $Z)))
            (then (local.set $rechDelay (global.get $Z))))
          (call $wrap_pos (local.get $ts0) (local.get $s) (local.get $tilesAround))
          (local.set $ts0 (global.get $g_ts0))
          (local.set $s (global.get $g_s))

          (local.set $prevVS (local.get $vS))
          (local.set $prevVU (local.get $vU))
          (local.set $prevVH (local.get $vH))

          (local.set $drainScale (global.get $ONE))
          (if (i32.eqz (local.get $isFly))
            (then
              (local.set $initRho (call $air_density (local.get $h) (local.get $d0) (local.get $topM) (local.get $scaleH) (local.get $fadeStart)))
              (if (f64.lt (local.get $initRho) (f64.const 0.05))
                (then
                  (local.set $drainScale
                    (f64.sub (global.get $ONE)
                      (f64.mul (f64.sub (global.get $ONE) (f64.div (local.get $initRho) (f64.const 0.05))) (f64.const 0.45))))))))

          (if (i32.and
                (local.get $wantBoost)
                (select (f64.gt (local.get $energy) (global.get $Z)) (f64.ge (local.get $energy) (f64.load (i32.const 232))) (local.get $boostActive)))
            (then
              (local.set $boostActive (i32.const 1))
              (local.set $energy
                (f64.max (global.get $Z)
                  (f64.sub (local.get $energy) (f64.mul (f64.mul (f64.load (i32.const 224)) (local.get $drainScale)) (local.get $dtS)))))
              (local.set $rechDelay (f64.load (i32.const 240)))
              (if (f64.le (local.get $energy) (global.get $Z)) (then (local.set $boostActive (i32.const 0)))))
            (else
              (local.set $boostActive (i32.const 0))
              (if (f64.gt (local.get $rechDelay) (global.get $Z))
                (then (local.set $rechDelay (f64.max (global.get $Z) (f64.sub (local.get $rechDelay) (local.get $dtS)))))
                (else
                  (if (f64.lt (local.get $energy) (global.get $ONE))
                    (then
                      (local.set $energy
                        (f64.min (global.get $ONE)
                          (f64.add (local.get $energy)
                            (f64.mul
                              (select (f64.load (i32.const 248)) (f64.load (i32.const 256)) (local.get $grounded))
                              (local.get $dtS)))))))))))

          (if (local.get $isFly)
            (then
              (if (i32.and (local.get $ascend) (i32.eqz (local.get $descend)))
                (then (local.set $hoverTrimM (f64.min (f64.load (i32.const 160)) (f64.add (local.get $hoverTrimM) (f64.mul (local.get $trimRate) (local.get $dtS))))))
                (else
                  (if (i32.and (local.get $descend) (i32.eqz (local.get $ascend)))
                    (then (local.set $hoverTrimM (f64.max (f64.load (i32.const 152)) (f64.sub (local.get $hoverTrimM) (f64.mul (local.get $trimRate) (local.get $dtS)))))))))
              (if (i32.and
                    (i32.and (local.get $ascend) (i32.eqz (local.get $prevAscend)))
                    (i32.and (f64.le (local.get $hopCd) (global.get $Z)) (f64.le (local.get $h) (f64.add (local.get $hoverTrimM) (f64.const 1.5)))))
                (then
                  (local.set $vH (f64.max (local.get $vH) (f64.load (i32.const 192))))
                  (local.set $hopCd (f64.const 0.6))))))

          (local.set $rEff0 (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (local.get $h))))
          (local.set $steps (i32.const 1))
          (if (i32.and (local.get $isFly) (f64.gt (local.get $hOmega) (global.get $Z)))
            (then
              (local.set $stepCap (f64.ceil (f64.div (f64.mul (local.get $dtS) (local.get $hOmega)) (f64.const 0.25))))
              (if (f64.ge (local.get $stepCap) (f64.const 16.0))
                (then (local.set $steps (i32.const 16)))
                (else (if (f64.gt (local.get $stepCap) (global.get $ONE)) (then (local.set $steps (i32.trunc_f64_s (local.get $stepCap)))))))))
          (local.set $stepCap
            (f64.ceil (f64.div (f64.mul (f64.abs (local.get $vS)) (local.get $dtS)) (f64.mul (local.get $rEff0) (f64.const 0.002)))))
          (if (f64.ge (local.get $stepCap) (f64.const 16.0))
            (then (local.set $steps (i32.const 16)))
            (else
              (if (f64.gt (local.get $stepCap) (global.get $Z))
                (then
                  (local.set $candSteps (i32.trunc_f64_s (local.get $stepCap)))
                  (if (i32.gt_s (local.get $candSteps) (local.get $steps)) (then (local.set $steps (local.get $candSteps))))))))

          (local.set $hDt (f64.div (local.get $dtS) (f64.convert_i32_s (local.get $steps))))
          (local.set $halfDt (f64.mul (f64.const 0.5) (local.get $hDt)))

          (local.set $i (i32.const 0))
          (loop $subLoop
            (local.set $vSU (f64x2.replace_lane 1 (f64x2.splat (local.get $vS)) (local.get $vU)))
            (call $eval_accel (local.get $h) (local.get $vSU) (local.get $vH)
              (local.get $isFly) (local.get $boostActive) (local.get $hoverTrimM) (local.get $hopCd))

            (local.set $midVSU (call $clamp_vel2 (f64x2.add (local.get $vSU) (f64x2.mul (global.get $g_aSU) (f64x2.splat (local.get $halfDt))))))
            (local.set $midVS (f64x2.extract_lane 0 (local.get $midVSU)))
            (local.set $midVU (f64x2.extract_lane 1 (local.get $midVSU)))
            (local.set $midVH (call $clamp_vel (f64.add (local.get $vH) (f64.mul (global.get $g_aH) (local.get $halfDt)))))
            (local.set $midH (f64.min (local.get $maxH) (f64.add (local.get $h) (f64.mul (local.get $vH) (local.get $halfDt)))))
            (if (i32.eqz (call $is_fin (local.get $midH))) (then (local.set $midH (local.get $h))))

            (call $eval_accel (local.get $midH) (local.get $midVSU) (local.get $midVH)
              (local.get $isFly) (local.get $boostActive) (local.get $hoverTrimM) (local.get $hopCd))

            (local.set $rEffMid (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (local.get $midH))))
            (local.set $su2
              (call $safe0_2
                (f64x2.add
                  (f64x2.replace_lane 1 (f64x2.splat (local.get $s)) (local.get $u))
                  (f64x2.mul
                    (f64x2.splat (local.get $hDt))
                    (f64x2.replace_lane 1
                      (f64x2.splat (f64.mul (f64.div (local.get $R) (local.get $rEffMid)) (local.get $midVS)))
                      (local.get $midVU))))))
            (local.set $s (f64x2.extract_lane 0 (local.get $su2)))
            (local.set $u (f64x2.extract_lane 1 (local.get $su2)))
            (local.set $h (select (f64.add (local.get $h) (f64.mul (local.get $midVH) (local.get $hDt))) (local.get $h) (call $is_fin (f64.add (local.get $h) (f64.mul (local.get $midVH) (local.get $hDt))))))
            (call $wrap_pos (local.get $ts0) (local.get $s) (local.get $tilesAround))
            (local.set $ts0 (global.get $g_ts0))
            (local.set $s (global.get $g_s))

            (local.set $vSU (call $clamp_vel2 (f64x2.add (local.get $vSU) (f64x2.mul (global.get $g_aSU) (f64x2.splat (local.get $hDt))))))
            (local.set $vS (f64x2.extract_lane 0 (local.get $vSU)))
            (local.set $vU (f64x2.extract_lane 1 (local.get $vSU)))
            (local.set $vH (call $clamp_vel (f64.add (local.get $vH) (f64.mul (global.get $g_aH) (local.get $hDt)))))

            (if (f64.lt (local.get $h) (local.get $minClr))
              (then (local.set $h (local.get $minClr)) (if (f64.lt (local.get $vH) (global.get $Z)) (then (local.set $vH (global.get $Z))))))
            (if (f64.gt (local.get $h) (local.get $maxH))
              (then (local.set $h (local.get $maxH)) (if (f64.gt (local.get $vH) (global.get $Z)) (then (local.set $vH (global.get $Z))))))
            (if (f64.gt (local.get $u) (local.get $maxU))
              (then (local.set $u (local.get $maxU)) (if (f64.gt (local.get $vU) (global.get $Z)) (then (local.set $vU (global.get $Z)))))
              (else
                (if (f64.lt (local.get $u) (f64.neg (local.get $maxU)))
                  (then (local.set $u (f64.neg (local.get $maxU))) (if (f64.lt (local.get $vU) (global.get $Z)) (then (local.set $vU (global.get $Z))))))))
            (local.set $spd
              (f64.sqrt (f64.add (f64.mul (local.get $vS) (local.get $vS))
                (f64.add (f64.mul (local.get $vU) (local.get $vU)) (f64.mul (local.get $vH) (local.get $vH))))))
            (if (i32.eqz (call $is_fin (local.get $spd)))
              (then (local.set $vS (global.get $Z)) (local.set $vU (global.get $Z)) (local.set $vH (global.get $Z)))
              (else
                (if (i32.and (f64.gt (local.get $maxSpeed) (global.get $Z)) (f64.gt (local.get $spd) (local.get $maxSpeed)))
                  (then
                    (local.set $scl (f64.div (local.get $maxSpeed) (local.get $spd)))
                    (local.set $vS (f64.mul (local.get $vS) (local.get $scl)))
                    (local.set $vU (f64.mul (local.get $vU) (local.get $scl)))
                    (local.set $vH (f64.mul (local.get $vH) (local.get $scl)))))))

            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $subLoop (i32.lt_s (local.get $i) (local.get $steps))))

          (if (local.get $isFly)
            (then (local.set $grounded (f64.le (f64.max (global.get $Z) (local.get $h)) (f64.add (local.get $hoverTrimM) (f64.const 0.6)))))
            (else
              (local.set $grounded
                (i32.and
                  (f64.le (f64.max (global.get $Z) (local.get $h)) (f64.add (local.get $minClr) (f64.const 0.05)))
                  (f64.lt (f64.abs (local.get $vH)) (f64.const 0.5))))))

          (local.set $hSpd (f64.sqrt (f64.add (f64.mul (local.get $vS) (local.get $vS)) (f64.mul (local.get $vU) (local.get $vU)))))
          (local.set $targetRoll (global.get $Z))
          (if (i32.and (f64.ge (local.get $hSpd) (f64.const 0.5)) (f64.gt (local.get $maxRoll) (global.get $Z)))
            (then
              (local.set $yawRate
                (select
                  (f64.div (call $wrap_angle (f64.sub (local.get $yaw) (local.get $prevYaw))) (local.get $dtS))
                  (global.get $Z)
                  (local.get $hasPrevYaw)))
              (local.set $targetRoll
                (f64.max (f64.neg (local.get $maxRoll))
                  (f64.min (local.get $maxRoll)
                    (f64.mul
                      (f64.add (f64.mul (local.get $yawRate) (f64.const 0.18)) (f64.mul (local.get $str) (f64.const 0.16)))
                      (f64.min (global.get $ONE) (f64.mul (local.get $hSpd) (f64.const 0.1)))))))))
          (local.set $rollRad
            (f64.add (local.get $rollRad) (f64.mul (f64.sub (local.get $targetRoll) (local.get $rollRad)) (local.get $rollBlend))))
          (if (i32.and (f64.lt (local.get $hSpd) (f64.const 0.5)) (f64.lt (f64.abs (local.get $rollRad)) (f64.const 0.0001)))
            (then (local.set $rollRad (global.get $Z))))
          (if (f64.gt (f64.abs (local.get $rollRad)) (local.get $maxRoll))
            (then (local.set $rollRad (select (local.get $maxRoll) (f64.neg (local.get $maxRoll)) (f64.gt (local.get $rollRad) (global.get $Z))))))

          (local.set $prevYaw (local.get $yaw))
          (local.set $hasPrevYaw (i32.const 1))
          (local.set $prevAscend (local.get $ascend))
          (local.set $hopCd (f64.max (global.get $Z) (f64.sub (local.get $hopCd) (local.get $dtS))))

          (local.set $tick (i32.add (local.get $tick) (i32.const 1)))
          (br $tickLoop))))

    (local.set $rEff0 (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (local.get $h))))
    (local.set $midVS (f64.add (f64.mul (local.get $omega) (local.get $rEff0)) (local.get $vS)))
    (f64.store (i32.const 400) (local.get $ts0))
    (f64.store (i32.const 408) (local.get $s))
    (f64.store (i32.const 416) (local.get $u))
    (f64.store (i32.const 424) (local.get $h))
    (f64.store (i32.const 432) (local.get $vS))
    (f64.store (i32.const 440) (local.get $vU))
    (f64.store (i32.const 448) (local.get $vH))
    (f64.store (i32.const 456) (local.get $rollRad))
    (f64.store (i32.const 464) (local.get $energy))
    (f64.store (i32.const 472) (select (global.get $ONE) (global.get $Z) (local.get $boostActive)))
    (f64.store (i32.const 480) (local.get $rechDelay))
    (f64.store (i32.const 488) (select (global.get $ONE) (global.get $Z) (local.get $grounded)))
    (f64.store (i32.const 496)
      (call $air_density (local.get $h) (local.get $d0) (local.get $topM) (local.get $scaleH) (local.get $fadeStart)))
    (f64.store (i32.const 504)
      (f64.div (f64.div (f64.mul (local.get $midVS) (local.get $midVS)) (local.get $rEff0)) (f64.const 9.80665)))
    (f64.store (i32.const 512) (f64.max (global.get $Z) (local.get $h)))
    (f64.store (i32.const 520)
      (select (global.get $ONE) (global.get $Z)
        (f64.gt
          (f64.sqrt
            (f64.add (f64.mul (f64.sub (local.get $vS) (local.get $prevVS)) (f64.sub (local.get $vS) (local.get $prevVS)))
              (f64.add (f64.mul (f64.sub (local.get $vU) (local.get $prevVU)) (f64.sub (local.get $vU) (local.get $prevVU)))
                (f64.mul (f64.sub (local.get $vH) (local.get $prevVH)) (f64.sub (local.get $vH) (local.get $prevVH))))))
          (f64.const 15.0))))
    (f64.store (i32.const 528) (local.get $hoverTrimM))
    (f64.store (i32.const 536) (local.get $prevYaw))
    (f64.store (i32.const 544) (select (global.get $ONE) (global.get $Z) (local.get $hasPrevYaw)))
    (f64.store (i32.const 552) (select (global.get $ONE) (global.get $Z) (local.get $prevAscend)))
    (f64.store (i32.const 560) (local.get $hopCd)))
)
