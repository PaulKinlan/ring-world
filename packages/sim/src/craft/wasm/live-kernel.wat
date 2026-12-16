;; Hand-written fixed-width SIMD WebAssembly Text (WAT) live terrain/water-coupled craft RK2 kernel
;; for packages/sim/src/craft/step.ts (issues #736, #2329, #6811).
;; Uses f64x2/v128 fixed-width SIMD (0 Relaxed SIMD opcodes) on horizontal [S, U] accel/vel/clamp/stores.
;; Zero external imports, strictly <= 4,096 bytes for synchronous compilation everywhere.
;; Linear memory ABI (1 x 64 KiB page, f64[0..90]):
;;   0..13  : [R, C, tilesAround, omega, gMps2, maxU, maxH, atmoD0, topM, scaleH, fadeStart, maxSpeed, dtS, isFly]
;;   14..35 : [minClr, cruiseSpeed, boostSpeed, thrustAccel, boostThrustAccel, minTrim, maxTrim, trimRate,
;;             hoverOmega, hoverDamping, hopVel, lateralGrip, dragPerS, maxRoll, boostDrain, boostMinE,
;;             rechDelayParam, rechRateGround, rechRateAir, pulseThrust, shipBaseThrust, shipBoostThrust]
;;   36..49 : [fwd, str, wishFwd, wishStr, cy, sy, yaw, ascend, descend, wantBoost, hasThrust, dirS, dirU, dirH]
;;   50..70 : [ts0, s, u, h, vS, vU, vH, roll, energy, boostActive, rechDelay, grounded,
;;             airDensity, effectiveG, altAglM, discontinuity, hoverTrim, prevYaw, hasPrevYaw, prevAscend, hopCd]
;;   71..73 : [hasSupport, minSubH, steps]
;;   78..79 : [rawRollBase, rollBlend]
;;   83..90 : [midVS, midVU, midVH, (unused), midTs0, midS, midU, midH]

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $Z2 v128 (v128.const f64x2 0.0 0.0))

  (global $g_aSU (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_aH (mut f64) (f64.const 0.0))
  (global $g_rotAH (mut f64) (f64.const 0.0))
  (global $g_wTs0 (mut f64) (f64.const 0.0))
  (global $g_wS (mut f64) (f64.const 0.0))

  (global $g_ts0 (mut f64) (f64.const 0.0))
  (global $g_s (mut f64) (f64.const 0.0))
  (global $g_u (mut f64) (f64.const 0.0))
  (global $g_h (mut f64) (f64.const 0.0))
  (global $g_vSU (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_vH (mut f64) (f64.const 0.0))
  (global $g_prevVSU (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_prevVH (mut f64) (f64.const 0.0))
  (global $g_mH (mut f64) (f64.const 0.0))
  (global $g_mVSU (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_mVH (mut f64) (f64.const 0.0))
  (global $g_isFly (mut i32) (i32.const 0))
  (global $g_boost (mut i32) (i32.const 0))
  (global $g_trim (mut f64) (f64.const 0.0))
  (global $g_hopCd (mut f64) (f64.const 0.0))
  (global $g_R (mut f64) (f64.const 0.0))
  (global $g_dtS (mut f64) (f64.const 0.0))
  (global $g_energy (mut f64) (f64.const 0.0))
  (global $g_rechDelay (mut f64) (f64.const 0.0))
  (global $g_axisFloor (mut f64) (f64.const 1000.0))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $Z)))

  (func $safe0 (param $x f64) (result f64)
    (select (local.get $x) (global.get $Z) (call $is_fin (local.get $x))))

  (func $cubic (param $t f64) (result f64)
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $clamp_vel (param $v f64) (result f64)
    (f64x2.extract_lane 0 (call $clamp_vel2 (f64x2.splat (local.get $v)))))

  (func $clamp_vel2 (param $v v128) (result v128)
    (local $lim v128)
    (local.set $lim (f64x2.splat (f64.const 10000000.0)))
    (v128.bitselect
      (f64x2.max (f64x2.neg (local.get $lim)) (f64x2.min (local.get $lim) (local.get $v)))
      (global.get $Z2)
      (f64x2.eq (f64x2.sub (local.get $v) (local.get $v)) (global.get $Z2))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $m))) (local.get $m))))
    (if (i32.or (f64.lt (local.get $r) (global.get $Z)) (f64.ge (local.get $r) (local.get $m)))
      (then (return (global.get $Z))))
    (f64.add (local.get $r) (global.get $Z)))

  (func $wrap_pos (param $ts0 f64) (param $s f64) (param $tilesAround f64)
    (local $ts0F f64) (local $sTot f64) (local $carry f64) (local $sOut f64)
    (if (i32.and
          (i32.and (f64.ge (local.get $s) (global.get $Z)) (f64.lt (local.get $s) (f64.const 64.0)))
          (i32.and
            (f64.eq (local.get $ts0) (f64.floor (local.get $ts0)))
            (i32.and (f64.ge (local.get $ts0) (global.get $Z)) (f64.lt (local.get $ts0) (local.get $tilesAround)))))
      (then
        (global.set $g_wTs0 (local.get $ts0))
        (global.set $g_wS (local.get $s))
        (return)))
    (local.set $ts0F (f64.floor (local.get $ts0)))
    (local.set $sTot (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $ts0F)) (f64.const 64.0))))
    (local.set $carry (f64.floor (f64.div (local.get $sTot) (f64.const 64.0))))
    (local.set $sOut (f64.sub (local.get $sTot) (f64.mul (local.get $carry) (f64.const 64.0))))
    (if (f64.ge (local.get $sOut) (f64.const 64.0))
      (then (local.set $sOut (global.get $Z)) (local.set $carry (f64.add (local.get $carry) (global.get $ONE))))
      (else (if (f64.lt (local.get $sOut) (global.get $Z)) (then (local.set $sOut (global.get $Z))))))
    (global.set $g_wTs0 (call $floor_mod (f64.add (local.get $ts0F) (local.get $carry)) (local.get $tilesAround)))
    (global.set $g_wS (f64.add (local.get $sOut) (global.get $Z))))

  (func $exp (param $x f64) (result f64)
    (local $kf f64) (local $k i32) (local $r f64) (local $p f64)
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

  (func $air_density (param $h f64) (result f64)
    (local $d0 f64) (local $topM f64) (local $fadeStart f64) (local $base f64)
    (local.set $d0 (f64.load (i32.const 56)))
    (local.set $topM (f64.load (i32.const 64)))
    (if (i32.or (i32.or (f64.le (local.get $d0) (global.get $Z)) (f64.le (local.get $topM) (global.get $Z))) (f64.ge (local.get $h) (local.get $topM)))
      (then (return (global.get $Z))))
    (local.set $fadeStart (f64.load (i32.const 80)))
    (local.set $base (f64.mul (local.get $d0) (call $exp (f64.div (f64.neg (f64.max (global.get $Z) (local.get $h))) (f64.load (i32.const 72))))))
    (if (f64.le (local.get $h) (local.get $fadeStart)) (then (return (local.get $base))))
    (f64.mul (local.get $base)
      (f64.sub (global.get $ONE)
        (call $cubic (f64.div (f64.sub (local.get $h) (local.get $fadeStart)) (f64.sub (local.get $topM) (local.get $fadeStart)))))))

  (func $eval_accel (param $h f64) (param $vSU v128) (param $vH f64) (param $supH f64) (param $aheadSupH f64)
    (local $R f64) (local $omega f64) (local $rEff f64) (local $vS f64) (local $vU f64) (local $vT f64)
    (local $aSU v128) (local $aH f64)
    (local $targetSpeed f64) (local $cy f64) (local $sy f64) (local $vFwd f64) (local $vLat f64)
    (local $maxFwdA f64) (local $aFwd f64) (local $aLat f64)
    (local $effSupH f64) (local $slopeVelH f64) (local $vSq v128) (local $hSpd f64) (local $leadM f64) (local $rawRise f64) (local $rawSlope f64) (local $effSlope f64)
    (local $targetH f64) (local $altAbove f64) (local $cushionW f64) (local $hOmega f64) (local $rawHover f64) (local $minHover f64)
    (local $rho f64) (local $drag f64) (local $liftAuth f64) (local $thrustMag f64) (local $boostMag f64) (local $hasThrust i32)

    (local.set $R (global.get $g_R))
    (local.set $omega (f64.load (i32.const 24)))
    (local.set $rEff (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (local.get $h))))
    (local.set $vS (f64x2.extract_lane 0 (local.get $vSU)))
    (local.set $vU (f64x2.extract_lane 1 (local.get $vSU)))
    (local.set $vT (f64.add (f64.mul (local.get $omega) (local.get $rEff)) (local.get $vS)))
    (local.set $aSU
      (f64x2.replace_lane 0
        (global.get $Z2)
        (f64.add (f64.mul (f64.mul (f64.const 2.0) (local.get $omega)) (local.get $vH))
          (f64.div (f64.mul (local.get $vS) (local.get $vH)) (local.get $rEff)))))
    (local.set $aH (f64.div (f64.neg (f64.mul (local.get $vT) (local.get $vT))) (local.get $rEff)))
    (global.set $g_rotAH (local.get $aH))

    (if (global.get $g_isFly)
      (then
        (local.set $targetSpeed (select (f64.load (i32.const 128)) (f64.load (i32.const 120)) (global.get $g_boost)))
        (local.set $cy (f64.load (i32.const 320)))
        (local.set $sy (f64.load (i32.const 328)))
        (local.set $vFwd (f64.add (f64.mul (local.get $vS) (local.get $cy)) (f64.mul (local.get $vU) (local.get $sy))))
        (local.set $vLat (f64.add (f64.mul (f64.neg (local.get $vS)) (local.get $sy)) (f64.mul (local.get $vU) (local.get $cy))))
        (local.set $maxFwdA (select (f64.load (i32.const 144)) (f64.load (i32.const 136)) (global.get $g_boost)))
        (local.set $aFwd
          (f64.max (f64.neg (local.get $maxFwdA))
            (f64.min (local.get $maxFwdA)
              (f64.mul (f64.sub (f64.mul (f64.load (i32.const 304)) (local.get $targetSpeed)) (local.get $vFwd))
                (select (f64.const 3.2) (f64.const 2.2) (global.get $g_boost))))))
        (local.set $aLat (f64.mul (f64.sub (f64.mul (f64.load (i32.const 312)) (local.get $targetSpeed)) (local.get $vLat)) (f64.load (i32.const 200))))
        (local.set $aSU
          (f64x2.add
            (local.get $aSU)
            (f64x2.sub
              (f64x2.mul (v128.load (i32.const 320)) (f64x2.splat (local.get $aFwd)))
              (f64x2.mul
                (f64x2.replace_lane 1
                  (f64x2.splat (local.get $sy))
                  (f64.neg (local.get $cy)))
                (f64x2.splat (local.get $aLat))))))

        (local.set $effSupH (local.get $supH))
        (local.set $slopeVelH (global.get $Z))
        (if (f64.ne (f64.load (i32.const 568)) (global.get $Z))
          (then
            (local.set $vSq (f64x2.mul (local.get $vSU) (local.get $vSU)))
            (local.set $hSpd (f64.sqrt (f64.add (f64x2.extract_lane 0 (local.get $vSq)) (f64x2.extract_lane 1 (local.get $vSq)))))
            (if (i32.and (i32.and (call $is_fin (local.get $hSpd)) (f64.gt (local.get $hSpd) (f64.const 5.0)))
                  (f64.gt (local.get $aheadSupH) (local.get $supH)))
              (then
                (local.set $leadM (f64.min (f64.const 14.0) (f64.mul (local.get $hSpd) (f64.const 0.16))))
                (local.set $rawRise (f64.sub (local.get $aheadSupH) (local.get $supH)))
                (local.set $effSupH (f64.add (local.get $supH) (f64.mul (f64.min (local.get $rawRise) (f64.const 6.0)) (f64.const 0.35))))
                (local.set $rawSlope (f64.div (local.get $rawRise) (local.get $leadM)))
                (local.set $effSlope (if (result f64) (f64.le (local.get $rawSlope) (f64.const 0.65)) (then (f64.min (local.get $rawSlope) (f64.const 0.35))) (else (f64.const 0.15))))
                (local.set $slopeVelH
                  (f64.mul
                    (f64.min (f64.const 16.0) (f64.mul (local.get $effSlope) (local.get $hSpd)))
                    (f64.max (global.get $Z) (f64.sub (global.get $ONE) (f64.max (global.get $Z) (f64.sub (local.get $h) (f64.add (local.get $effSupH) (global.get $g_trim))))))))))))

        (local.set $targetH (f64.add (local.get $effSupH) (global.get $g_trim)))
        (local.set $altAbove (f64.sub (local.get $h) (local.get $targetH)))
        (if (f64.lt (local.get $altAbove) (f64.const 6.5))
          (then
            (local.set $cushionW (global.get $ONE))
            (if (f64.gt (local.get $altAbove) (f64.const 2.5))
              (then (local.set $cushionW (f64.sub (global.get $ONE) (call $cubic (f64.mul (f64.sub (local.get $altAbove) (f64.const 2.5)) (f64.const 0.25)))))))
            (local.set $hOmega (f64.load (i32.const 176)))
            (local.set $rawHover
              (f64.add
                (f64.add (select (f64.neg (local.get $aH)) (global.get $Z) (call $is_fin (local.get $aH)))
                  (f64.mul (f64.mul (local.get $hOmega) (local.get $hOmega)) (f64.sub (local.get $targetH) (local.get $h))))
                (f64.mul (f64.mul (f64.mul (f64.const 2.0) (f64.load (i32.const 184))) (local.get $hOmega)) (f64.sub (local.get $slopeVelH) (local.get $vH)))))
            (local.set $minHover
              (select (global.get $Z) (f64.mul (f64.const -0.5) (f64.load (i32.const 32)))
                (i32.and (f64.gt (global.get $g_hopCd) (f64.const 0.15)) (f64.gt (local.get $vH) (global.get $Z)))))
            (local.set $aH (f64.add (local.get $aH) (f64.mul (f64.max (local.get $minHover) (local.get $rawHover)) (local.get $cushionW)))))))
      (else
        (local.set $hasThrust (f64.ne (f64.load (i32.const 368)) (global.get $Z)))
        (local.set $rho (call $air_density (local.get $h)))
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
            (if (global.get $g_boost)
              (then
                (local.set $boostMag (f64.load (i32.const 280)))
                (local.set $thrustMag
                  (if (result f64) (f64.lt (local.get $rho) (f64.const 0.05))
                    (then (f64.add (local.get $boostMag) (f64.mul (f64.sub (f64.load (i32.const 264)) (local.get $boostMag)) (call $cubic (f64.sub (global.get $ONE) (f64.div (local.get $rho) (f64.const 0.05)))))))
                    (else (local.get $boostMag))))))
            (local.set $aSU (f64x2.add (local.get $aSU) (f64x2.mul (v128.load (i32.const 376)) (f64x2.splat (local.get $thrustMag)))))
            (local.set $aH (f64.add (local.get $aH) (f64.mul (f64.load (i32.const 392)) (local.get $thrustMag))))))))
    (global.set $g_aSU (local.get $aSU))
    (global.set $g_aH (local.get $aH)))

  (func $prep_tick (param $supH0 f64) (result i32)
    (local $energy f64) (local $rechDelay f64) (local $grounded i32)
    (local $prevAscend i32) (local $dtS f64) (local $ascend i32) (local $descend i32) (local $wantBoost i32)
    (local $initRho f64) (local $drainScale f64)
    (local $rEff0 f64) (local $steps i32) (local $stepCap f64) (local $candSteps i32)

    (local.set $dtS (f64.load (i32.const 96)))
    (global.set $g_dtS (local.get $dtS))
    (global.set $g_R (f64.load (i32.const 0)))
    (global.set $g_axisFloor
      (select (f64.load (i32.const 592)) (f64.const 1000.0)
        (f64.gt (f64.load (i32.const 592)) (global.get $Z))))
    (global.set $g_isFly (f64.ne (f64.load (i32.const 104)) (global.get $Z)))
    (local.set $ascend (f64.ne (f64.load (i32.const 344)) (global.get $Z)))
    (local.set $descend (f64.ne (f64.load (i32.const 352)) (global.get $Z)))
    (local.set $wantBoost (f64.ne (f64.load (i32.const 360)) (global.get $Z)))

    (call $wrap_pos (call $safe0 (f64.load (i32.const 400))) (call $safe0 (f64.load (i32.const 408))) (f64.load (i32.const 16)))
    (global.set $g_ts0 (global.get $g_wTs0))
    (global.set $g_s (global.get $g_wS))
    (global.set $g_u (call $safe0 (f64.load (i32.const 416))))
    (global.set $g_h (call $safe0 (f64.load (i32.const 424))))
    (global.set $g_vSU (call $clamp_vel2 (v128.load (i32.const 432))))
    (global.set $g_vH (call $clamp_vel (f64.load (i32.const 448))))
    (global.set $g_prevVSU (global.get $g_vSU))
    (global.set $g_prevVH (global.get $g_vH))

    (local.set $energy (f64.load (i32.const 464)))
    (local.set $energy (select (f64.min (global.get $ONE) (f64.max (global.get $Z) (local.get $energy))) (global.get $ONE) (call $is_fin (local.get $energy))))
    (local.set $rechDelay (f64.load (i32.const 480)))
    (if (i32.or (i32.eqz (call $is_fin (local.get $rechDelay))) (f64.lt (local.get $rechDelay) (global.get $Z)))
      (then (local.set $rechDelay (global.get $Z))))

    (global.set $g_boost (f64.ne (f64.load (i32.const 472)) (global.get $Z)))
    (local.set $grounded (f64.ne (f64.load (i32.const 488)) (global.get $Z)))
    (global.set $g_trim (f64.load (i32.const 528)))
    (local.set $prevAscend (f64.ne (f64.load (i32.const 552)) (global.get $Z)))
    (global.set $g_hopCd (f64.load (i32.const 560)))

    (local.set $drainScale (global.get $ONE))
    (if (i32.eqz (global.get $g_isFly))
      (then
        (local.set $initRho (call $air_density (global.get $g_h)))
        (if (f64.lt (local.get $initRho) (f64.const 0.05))
          (then (local.set $drainScale (f64.sub (global.get $ONE) (f64.mul (f64.sub (global.get $ONE) (f64.div (local.get $initRho) (f64.const 0.05))) (f64.const 0.45))))))))

    (if (i32.and (local.get $wantBoost)
          (select (f64.gt (local.get $energy) (global.get $Z)) (f64.ge (local.get $energy) (f64.load (i32.const 232))) (global.get $g_boost)))
      (then
        (global.set $g_boost (i32.const 1))
        (local.set $energy (f64.max (global.get $Z) (f64.sub (local.get $energy) (f64.mul (f64.mul (f64.load (i32.const 224)) (local.get $drainScale)) (local.get $dtS)))))
        (local.set $rechDelay (f64.load (i32.const 240)))
        (if (f64.le (local.get $energy) (global.get $Z)) (then (global.set $g_boost (i32.const 0)))))
      (else
        (global.set $g_boost (i32.const 0))
        (if (f64.gt (local.get $rechDelay) (global.get $Z))
          (then (local.set $rechDelay (f64.max (global.get $Z) (f64.sub (local.get $rechDelay) (local.get $dtS)))))
          (else
            (if (f64.lt (local.get $energy) (global.get $ONE))
              (then (local.set $energy (f64.min (global.get $ONE) (f64.add (local.get $energy) (f64.mul (select (f64.load (i32.const 248)) (f64.load (i32.const 256)) (local.get $grounded)) (local.get $dtS)))))))))))

    (if (global.get $g_isFly)
      (then
        (if (i32.and (local.get $ascend) (i32.eqz (local.get $descend)))
          (then (global.set $g_trim (f64.min (f64.load (i32.const 160)) (f64.add (global.get $g_trim) (f64.mul (f64.load (i32.const 168)) (local.get $dtS))))))
          (else
            (if (i32.and (local.get $descend) (i32.eqz (local.get $ascend)))
              (then (global.set $g_trim (f64.max (f64.load (i32.const 152)) (f64.sub (global.get $g_trim) (f64.mul (f64.load (i32.const 168)) (local.get $dtS)))))))))
        (if (i32.and (i32.and (local.get $ascend) (i32.eqz (local.get $prevAscend)))
              (i32.and (f64.le (global.get $g_hopCd) (global.get $Z)) (f64.le (f64.sub (global.get $g_h) (local.get $supH0)) (f64.add (global.get $g_trim) (f64.const 1.5)))))
          (then
            (global.set $g_vH (f64.max (global.get $g_vH) (f64.load (i32.const 192))))
            (global.set $g_hopCd (f64.const 0.6))))))

    (global.set $g_energy (local.get $energy))
    (global.set $g_rechDelay (local.get $rechDelay))

    (local.set $rEff0 (f64.max (global.get $g_axisFloor) (f64.sub (global.get $g_R) (global.get $g_h))))
    (local.set $steps (i32.const 1))
    (if (i32.and (global.get $g_isFly) (f64.gt (f64.load (i32.const 176)) (global.get $Z)))
      (then
        (local.set $stepCap (f64.ceil (f64.div (f64.mul (local.get $dtS) (f64.load (i32.const 176))) (f64.const 0.25))))
        (if (f64.ge (local.get $stepCap) (f64.const 16.0)) (then (local.set $steps (i32.const 16)))
          (else (if (f64.gt (local.get $stepCap) (global.get $ONE)) (then (local.set $steps (i32.trunc_f64_s (local.get $stepCap)))))))))
    (local.set $stepCap (f64.ceil (f64.div (f64.mul (f64.abs (f64x2.extract_lane 0 (global.get $g_vSU))) (local.get $dtS)) (f64.mul (local.get $rEff0) (f64.const 0.002)))))
    (if (f64.ge (local.get $stepCap) (f64.const 16.0)) (then (local.set $steps (i32.const 16)))
      (else
        (if (f64.gt (local.get $stepCap) (global.get $Z))
          (then
            (local.set $candSteps (i32.trunc_f64_s (local.get $stepCap)))
            (if (i32.gt_s (local.get $candSteps) (local.get $steps)) (then (local.set $steps (local.get $candSteps))))))))
    (f64.store (i32.const 584) (f64.convert_i32_s (local.get $steps)))
    (local.get $steps))

  (func $rk2_half1 (param $hDt f64) (param $supH f64) (param $aheadH f64)
    (local $halfDt f64) (local $midH f64)
    (local.set $halfDt (f64.mul (f64.const 0.5) (local.get $hDt)))
    (call $eval_accel (global.get $g_h) (global.get $g_vSU) (global.get $g_vH) (local.get $supH) (local.get $aheadH))
    (global.set $g_mVSU (call $clamp_vel2 (f64x2.add (global.get $g_vSU) (f64x2.mul (global.get $g_aSU) (f64x2.splat (local.get $halfDt))))))
    (global.set $g_mVH (call $clamp_vel (f64.add (global.get $g_vH) (f64.mul (global.get $g_aH) (local.get $halfDt)))))
    (local.set $midH (f64.min (f64.load (i32.const 48)) (f64.add (global.get $g_h) (f64.mul (global.get $g_vH) (local.get $halfDt)))))
    (global.set $g_mH (select (local.get $midH) (global.get $g_h) (call $is_fin (local.get $midH)))))

  (func $rk2_half2 (param $hDt f64) (param $midSupH f64) (param $aheadH2 f64)
    (local $R f64) (local $rEffMid f64) (local $newH f64)
    (local.set $R (global.get $g_R))
    (call $eval_accel (global.get $g_mH) (global.get $g_mVSU) (global.get $g_mVH) (local.get $midSupH) (local.get $aheadH2))
    (local.set $rEffMid (f64.max (global.get $g_axisFloor) (f64.sub (local.get $R) (global.get $g_mH))))
    (call $wrap_pos (global.get $g_ts0)
      (call $safe0 (f64.add (global.get $g_s) (f64.mul (f64.mul (f64.div (local.get $R) (local.get $rEffMid)) (f64x2.extract_lane 0 (global.get $g_mVSU))) (local.get $hDt))))
      (f64.load (i32.const 16)))
    (global.set $g_ts0 (global.get $g_wTs0))
    (global.set $g_s (global.get $g_wS))
    (global.set $g_u (call $safe0 (f64.add (global.get $g_u) (f64.mul (f64x2.extract_lane 1 (global.get $g_mVSU)) (local.get $hDt)))))
    (local.set $newH (f64.add (global.get $g_h) (f64.mul (global.get $g_mVH) (local.get $hDt))))
    (global.set $g_h (select (local.get $newH) (global.get $g_h) (call $is_fin (local.get $newH))))
    (global.set $g_vSU (call $clamp_vel2 (f64x2.add (global.get $g_vSU) (f64x2.mul (global.get $g_aSU) (f64x2.splat (local.get $hDt))))))
    (global.set $g_vH (call $clamp_vel (f64.add (global.get $g_vH) (f64.mul (global.get $g_aH) (local.get $hDt))))))

  (func $enforce_env (param $supH f64)
    (local $minH f64) (local $maxH f64) (local $maxU f64) (local $maxSpeed f64)
    (local $vSq v128) (local $spd f64) (local $scl f64)
    (local.set $minH (f64.add (local.get $supH) (f64.load (i32.const 112))))
    (local.set $maxH (f64.load (i32.const 48)))
    (local.set $maxU (f64.load (i32.const 40)))
    (local.set $maxSpeed (f64.load (i32.const 88)))
    (if (f64.lt (global.get $g_h) (local.get $minH))
      (then (global.set $g_h (local.get $minH)) (if (f64.lt (global.get $g_vH) (global.get $Z)) (then (global.set $g_vH (global.get $Z))))))
    (if (f64.gt (global.get $g_h) (local.get $maxH))
      (then (global.set $g_h (local.get $maxH)) (if (f64.gt (global.get $g_vH) (global.get $Z)) (then (global.set $g_vH (global.get $Z))))))
    (if (f64.gt (global.get $g_u) (local.get $maxU))
      (then
        (global.set $g_u (local.get $maxU))
        (if (f64.gt (f64x2.extract_lane 1 (global.get $g_vSU)) (global.get $Z))
          (then (global.set $g_vSU (f64x2.replace_lane 1 (global.get $g_vSU) (global.get $Z))))))
      (else
        (if (f64.lt (global.get $g_u) (f64.neg (local.get $maxU)))
          (then
            (global.set $g_u (f64.neg (local.get $maxU)))
            (if (f64.lt (f64x2.extract_lane 1 (global.get $g_vSU)) (global.get $Z))
              (then (global.set $g_vSU (f64x2.replace_lane 1 (global.get $g_vSU) (global.get $Z)))))))))
    (local.set $vSq (f64x2.mul (global.get $g_vSU) (global.get $g_vSU)))
    (local.set $spd
      (f64.sqrt
        (f64.add
          (f64.add (f64x2.extract_lane 0 (local.get $vSq)) (f64x2.extract_lane 1 (local.get $vSq)))
          (f64.mul (global.get $g_vH) (global.get $g_vH)))))
    (if (i32.eqz (call $is_fin (local.get $spd)))
      (then (global.set $g_vSU (global.get $Z2)) (global.set $g_vH (global.get $Z)))
      (else
        (if (i32.and (f64.gt (local.get $maxSpeed) (global.get $Z)) (f64.gt (local.get $spd) (local.get $maxSpeed)))
          (then
            (local.set $scl (f64.div (local.get $maxSpeed) (local.get $spd)))
            (global.set $g_vSU (f64x2.mul (global.get $g_vSU) (f64x2.splat (local.get $scl))))
            (global.set $g_vH (f64.mul (global.get $g_vH) (local.get $scl))))))))

  (func $finalize_live (export "finalizeLive") (param $endSupH f64)
    (local $alt f64) (local $rEff f64) (local $vT f64)
    (local $dvSU v128) (local $dvH f64)

    (call $enforce_env (local.get $endSupH))
    (f64.store (i32.const 400) (global.get $g_ts0))
    (f64.store (i32.const 408) (global.get $g_s))
    (f64.store (i32.const 416) (global.get $g_u))
    (f64.store (i32.const 424) (global.get $g_h))
    (v128.store (i32.const 432) (global.get $g_vSU))
    (f64.store (i32.const 448) (global.get $g_vH))
    (f64.store (i32.const 464) (global.get $g_energy))
    (f64.store (i32.const 472) (select (global.get $ONE) (global.get $Z) (global.get $g_boost)))
    (f64.store (i32.const 480) (global.get $g_rechDelay))
    (f64.store (i32.const 528) (global.get $g_trim))

    (local.set $alt (f64.sub (global.get $g_h) (local.get $endSupH)))
    (local.set $alt (select (f64.max (global.get $Z) (local.get $alt)) (global.get $Z) (call $is_fin (local.get $alt))))
    (f64.store (i32.const 512) (local.get $alt))
    (f64.store (i32.const 488)
      (select (global.get $ONE) (global.get $Z)
        (if (result i32) (global.get $g_isFly)
          (then (f64.le (local.get $alt) (f64.add (global.get $g_trim) (f64.const 0.6))))
          (else (i32.and (f64.le (local.get $alt) (f64.add (f64.load (i32.const 112)) (f64.const 0.05))) (f64.lt (f64.abs (global.get $g_vH)) (f64.const 0.5)))))))
    (f64.store (i32.const 496) (call $air_density (global.get $g_h)))

    (local.set $rEff (f64.max (global.get $g_axisFloor) (f64.sub (global.get $g_R) (global.get $g_h))))
    (local.set $vT (f64.add (f64.mul (f64.load (i32.const 24)) (local.get $rEff)) (f64x2.extract_lane 0 (global.get $g_vSU))))
    (f64.store (i32.const 504) (f64.div (f64.div (f64.mul (local.get $vT) (local.get $vT)) (local.get $rEff)) (f64.const 9.80665)))

    (local.set $dvSU (f64x2.sub (global.get $g_vSU) (global.get $g_prevVSU)))
    (local.set $dvSU (f64x2.mul (local.get $dvSU) (local.get $dvSU)))
    (local.set $dvH (f64.sub (global.get $g_vH) (global.get $g_prevVH)))
    (f64.store (i32.const 520)
      (select (global.get $ONE) (global.get $Z)
        (f64.gt
          (f64.add
            (f64.add (f64x2.extract_lane 0 (local.get $dvSU)) (f64x2.extract_lane 1 (local.get $dvSU)))
            (f64.mul (local.get $dvH) (local.get $dvH)))
          (f64.const 225.0))))
    (f64.store (i32.const 560) (f64.max (global.get $Z) (f64.sub (global.get $g_hopCd) (global.get $g_dtS)))))

  (func (export "stepLiveConstant") (param $supH f64) (result i32)
    (local $steps i32) (local $i i32) (local $hDt f64) (local $minSubH f64)
    (local.set $steps (call $prep_tick (local.get $supH)))
    (local.set $hDt (f64.div (global.get $g_dtS) (f64.convert_i32_s (local.get $steps))))
    (local.set $minSubH (f64.const inf))
    (loop $L
      (call $rk2_half1 (local.get $hDt) (local.get $supH) (local.get $supH))
      (call $rk2_half2 (local.get $hDt) (local.get $supH) (local.get $supH))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (if (i32.lt_s (local.get $i) (local.get $steps))
        (then
          (local.set $minSubH (f64.min (local.get $minSubH) (global.get $g_h)))
          (call $enforce_env (local.get $supH))
          (br $L))))
    (f64.store (i32.const 576) (local.get $minSubH))
    (call $finalize_live (local.get $supH))
    (local.get $steps))

  (func (export "stepFlycyclePhase1") (param $supH0 f64) (param $aheadH1 f64) (result i32)
    (local $steps i32) (local $rEff0 f64)
    (local.set $steps (call $prep_tick (local.get $supH0)))
    (if (i32.ne (local.get $steps) (i32.const 1)) (then (return (i32.const 0))))
    (call $rk2_half1 (global.get $g_dtS) (local.get $supH0) (local.get $aheadH1))
    (local.set $rEff0 (f64.max (global.get $g_axisFloor) (f64.sub (global.get $g_R) (global.get $g_h))))
    (v128.store (i32.const 664) (global.get $g_mVSU))
    (f64.store (i32.const 696) (global.get $g_ts0))
    (f64.store (i32.const 704)
      (call $safe0 (f64.add (global.get $g_s) (f64.mul (f64.mul (f64.div (global.get $g_R) (local.get $rEff0)) (f64x2.extract_lane 0 (global.get $g_vSU))) (f64.mul (f64.const 0.5) (global.get $g_dtS))))))
    (f64.store (i32.const 712) (call $safe0 (f64.add (global.get $g_u) (f64.mul (f64x2.extract_lane 1 (global.get $g_vSU)) (f64.mul (f64.const 0.5) (global.get $g_dtS))))))
    (f64.store (i32.const 720) (global.get $g_mH))
    (i32.const 1))

  (func (export "stepFlycyclePhase2") (param $midSupH f64) (param $aheadH2 f64)
    (call $rk2_half2 (global.get $g_dtS) (local.get $midSupH) (local.get $aheadH2))
    (f64.store (i32.const 400) (global.get $g_ts0))
    (f64.store (i32.const 408) (global.get $g_s))
    (f64.store (i32.const 416) (global.get $g_u))
    (f64.store (i32.const 424) (global.get $g_h)))
)
