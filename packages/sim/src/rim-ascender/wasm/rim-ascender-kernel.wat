;; Zero-import WebAssembly Rim-Wall Vacuum Sky-Track & Spill-Mountain Ascender Physics Kernel
;; for packages/sim/src/rim-ascender (`solve_climb_profile`, `solve_reentry_profile`).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static memory layout (65,536 B total):
;;   0..151       f64[19]      scalar result header (climb: 17 f64, reentry: 11 f64)
;;   160..231     f64[9]       internal climb-eval scratch
;;   232..255     f64[3]       internal trapezoidal kinematics scratch (dist, speed, accel)
;;   256..9471    f64[128*9]   climb samples (stride 64 B) OR Pass-2 downsampled reentry samples (stride 72 B)
;;   9472..46335  f64[512*9]   Pass-1 raw reentry sample buffer (512 * 72 B = 36,864 B)
;;   46336..65535 unused headroom (19,200 B)
;;
;; Scalar header for `solve_climb_profile` (offsets 0..128):
;;   [0]  vPeak                    [1]  totalTimeS              [2]  peakGLoad
;;   [3]  peakCoriolisAccelMps2    [4]  peakMechanicalPowerW    [5]  peakElectricalPowerW
;;   [6]  peakDynamicPressurePa    [7]  totalGravityWorkJ       [8]  totalDragEnergyJ
;;   [9]  totalElectricalEnergyJ   [10] pressAlt                [11] pressTimeS
;;   [12] vacAlt                   [13] vacTimeS                [14] endInVacuum (0/1)
;;   [15] potentialEnergyRelErr    [16] withinComfortLimit (0/1)
;;
;; Scalar header for `solve_reentry_profile` (offsets 0..80):
;;   [0]  completed (0/1)          [1]  durationS               [2]  altitudeM
;;   [3]  finalSpeedMps            [4]  arcDistanceM            [5]  peakGLoad
;;   [6]  peakDynamicPressurePa    [7]  peakHeatFluxProxyWm2    [8]  regenEnergyRecoveredJ
;;   [9]  aeroDissipatedEnergyJ    [10] withinComfortLimit (0/1)
;; Return value of `solve_reentry_profile`:
;;   0      if sampleCap < 2 (no samples)
;;   > 0    rawCount (<= 512) stored in raw buffer at byte offset 9472 (stride 72 B)
;;   < 0    -outCount (Pass-2 already downsampled `outCount` entries at byte offset 256, stride 72 B)

(module
  (memory (export "memory") 1 1)

  ;; Shared immutable f64 constants
  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $TWO f64 (f64.const 2.0))
  (global $G0 f64 (f64.const 9.80665))
  (global $LN2H f64 (f64.const 0.6931471803691238))
  (global $LN2L f64 (f64.const 1.9082149292705877e-10))
  (global $VAC f64 (f64.const 0.01))
  (global $PRESS f64 (f64.const 0.65))

  ;; Climb invariant parameters
  (global $c_r (mut f64) (f64.const 0.0))
  (global $c_rim (mut f64) (f64.const 0.0))
  (global $c_g0 (mut f64) (f64.const 0.0))
  (global $c_om (mut f64) (f64.const 0.0))
  (global $c_sh (mut f64) (f64.const 0.0))
  (global $c_sd (mut f64) (f64.const 0.0))
  (global $c_st (mut f64) (f64.const 0.0))
  (global $c_ct (mut f64) (f64.const 0.0))
  (global $c_m (mut f64) (f64.const 0.0))
  (global $c_da (mut f64) (f64.const 0.0))
  (global $c_de (mut f64) (f64.const 0.0))
  (global $c_mc (mut f64) (f64.const 0.0))
  (global $c_ac (mut f64) (f64.const 0.0))
  (global $c_vp (mut f64) (f64.const 0.0))
  (global $c_ta (mut f64) (f64.const 0.0))
  (global $c_tc (mut f64) (f64.const 0.0))
  (global $c_tl (mut f64) (f64.const 0.0))
  (global $c_tt (mut f64) (f64.const 0.0))

  (func $sq (param $x f64) (result f64)
    (f64.mul (local.get $x) (local.get $x))
  )

  (func $pow2 (param $e i32) (result f64)
    (f64.reinterpret_i64
      (i64.shl (i64.extend_i32_s (i32.add (local.get $e) (i32.const 1023))) (i64.const 52))
    )
  )

  ;; Overflow-safe 3D Euclidean norm using native IEEE-754 f64.sqrt.
  (func $hypot3 (param $a f64) (param $b f64) (param $c f64) (result f64)
    (local $ax f64) (local $bx f64) (local $cx f64) (local $m f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $bx (f64.abs (local.get $b)))
    (local.set $cx (f64.abs (local.get $c)))
    (local.set $m (f64.max (local.get $ax) (f64.max (local.get $bx) (local.get $cx))))
    (if (f64.eq (local.get $m) (global.get $Z)) (then (return (global.get $Z))))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.add (call $sq (f64.div (local.get $ax) (local.get $m))) (call $sq (f64.div (local.get $bx) (local.get $m))))
          (call $sq (f64.div (local.get $cx) (local.get $m)))
        )
      )
    )
  )

  ;; Exact Cody-Waite ln(2) range-reduced exp(x) matching exactAscenderExp bit-for-bit.
  (func $exp (param $x f64) (result f64)
    (local $k i32) (local $kf f64) (local $r f64) (local $p f64) (local $rem i32)
    (if (f64.le (local.get $x) (f64.const -745.1332191019412)) (then (return (global.get $Z))))
    (if (f64.gt (local.get $x) (f64.const 709.782712893384)) (then (return (f64.const inf))))
    (if (f64.eq (local.get $x) (global.get $Z)) (then (return (global.get $ONE))))
    (local.set $k
      (i32.trunc_f64_s
        (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 1.4426950408889634)) (global.get $HALF)))
      )
    )
    (local.set $kf (f64.convert_i32_s (local.get $k)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $kf) (global.get $LN2H)))
        (f64.mul (local.get $kf) (global.get $LN2L))
      )
    )
    (local.set $p (f64.add (f64.const 2.505210838544172e-8) (f64.mul (local.get $r) (f64.const 2.08767569878681e-9))))
    (local.set $p (f64.add (f64.const 2.7557319223985893e-7) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.984126984126984e-4) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.388888888888889e-3) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 8.333333333333333e-3) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 4.1666666666666664e-2) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.6666666666666666e-1) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $HALF) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (if (i32.lt_s (local.get $k) (i32.const -1022))
      (then
        (local.set $rem (i32.add (local.get $k) (i32.const 1022)))
        (if (i32.lt_s (local.get $rem) (i32.const -54)) (then (return (global.get $Z))))
        (return (f64.mul (f64.mul (local.get $p) (call $pow2 (i32.const -1022))) (call $pow2 (local.get $rem))))
      )
    )
    (if (i32.gt_s (local.get $k) (i32.const 1023))
      (then
        (local.set $rem (i32.sub (local.get $k) (i32.const 512)))
        (if (i32.gt_s (local.get $rem) (i32.const 1023)) (then (return (f64.const inf))))
        (return (f64.mul (f64.mul (local.get $p) (call $pow2 (i32.const 512))) (call $pow2 (local.get $rem))))
      )
    )
    (f64.mul (local.get $p) (call $pow2 (local.get $k)))
  )

  ;; Exact IEEE-754 binary64 ln(x) matching exactAscenderLn bit-for-bit.
  (func $ln (param $x f64) (result f64)
    (local $v f64) (local $adj i32) (local $bits i64) (local $e i32)
    (local $m f64) (local $t f64) (local $t2 f64) (local $s f64) (local $ef f64)
    (if (f64.eq (local.get $x) (global.get $ONE)) (then (return (global.get $Z))))
    (local.set $v (local.get $x))
    (if (f64.lt (local.get $v) (f64.const 1e-300))
      (then
        (local.set $v (f64.mul (local.get $v) (call $pow2 (i32.const 64))))
        (local.set $adj (i32.const -64))
      )
    )
    (local.set $bits (i64.reinterpret_f64 (local.get $v)))
    (local.set $e
      (i32.add
        (i32.sub (i32.wrap_i64 (i64.and (i64.shr_u (local.get $bits) (i64.const 52)) (i64.const 0x7ff))) (i32.const 1023))
        (local.get $adj)
      )
    )
    (local.set $m
      (f64.reinterpret_i64
        (i64.or (i64.and (local.get $bits) (i64.const 0x000fffffffffffff)) (i64.const 0x3ff0000000000000))
      )
    )
    (if (f64.gt (local.get $m) (f64.const 1.4142135623730951))
      (then
        (local.set $m (f64.mul (local.get $m) (global.get $HALF)))
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
      )
    )
    (local.set $t (f64.div (f64.sub (local.get $m) (global.get $ONE)) (f64.add (local.get $m) (global.get $ONE))))
    (local.set $t2 (call $sq (local.get $t)))
    (local.set $s (f64.add (f64.const 0.06666666666666667) (f64.mul (local.get $t2) (f64.const 0.058823529411764705))))
    (local.set $s (f64.add (f64.const 0.07692307692307693) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.09090909090909091) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.1111111111111111) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.14285714285714285) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.2) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.3333333333333333) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (global.get $ONE) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $ef (f64.convert_i32_s (local.get $e)))
    (f64.add
      (f64.add (f64.mul (f64.mul (global.get $TWO) (local.get $t)) (local.get $s)) (f64.mul (local.get $ef) (global.get $LN2H)))
      (f64.mul (local.get $ef) (global.get $LN2L))
    )
  )

  ;; Computes trapezoidal (dist, speed, accel) at time $t into scratch [232, 240, 248].
  (func $trap_kin (param $t f64)
    (local $sRamp f64) (local $dtEnd f64) (local $d f64) (local $v f64) (local $a f64)
    (if (f64.le (local.get $t) (global.get $Z))
      (then (local.set $a (global.get $c_ac)))
      (else
        (if (f64.ge (local.get $t) (global.get $c_tt))
          (then (local.set $d (global.get $c_tl)))
          (else
            (if (f64.lt (local.get $t) (global.get $c_ta))
              (then
                (local.set $d (f64.mul (f64.mul (global.get $HALF) (global.get $c_ac)) (call $sq (local.get $t))))
                (local.set $v (f64.mul (global.get $c_ac) (local.get $t)))
                (local.set $a (global.get $c_ac))
              )
              (else
                (local.set $sRamp (f64.mul (f64.mul (global.get $HALF) (global.get $c_ac)) (call $sq (global.get $c_ta))))
                (if (f64.lt (local.get $t) (f64.add (global.get $c_ta) (global.get $c_tc)))
                  (then
                    (local.set $d (f64.add (local.get $sRamp) (f64.mul (global.get $c_vp) (f64.sub (local.get $t) (global.get $c_ta)))))
                    (local.set $v (global.get $c_vp))
                  )
                  (else
                    (local.set $dtEnd (f64.sub (global.get $c_tt) (local.get $t)))
                    (local.set $d (f64.max (global.get $Z) (f64.sub (global.get $c_tl) (f64.mul (f64.mul (global.get $HALF) (global.get $c_ac)) (call $sq (local.get $dtEnd))))))
                    (local.set $v (f64.mul (global.get $c_ac) (local.get $dtEnd)))
                    (local.set $a (f64.neg (global.get $c_ac)))
                  )
                )
              )
            )
          )
        )
      )
    )
    (f64.store offset=232 (i32.const 0) (local.get $d))
    (f64.store offset=240 (i32.const 0) (local.get $v))
    (f64.store offset=248 (i32.const 0) (local.get $a))
  )

  (func $trap_time (param $sTarget f64) (result f64)
    (local $sRamp f64) (local $sCruiseEnd f64)
    (if (f64.le (local.get $sTarget) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.ge (local.get $sTarget) (global.get $c_tl)) (then (return (global.get $c_tt))))
    (local.set $sRamp (f64.mul (f64.mul (global.get $HALF) (global.get $c_ac)) (call $sq (global.get $c_ta))))
    (if (f64.le (local.get $sTarget) (local.get $sRamp))
      (then (return (f64.sqrt (f64.div (f64.mul (global.get $TWO) (local.get $sTarget)) (global.get $c_ac)))))
    )
    (local.set $sCruiseEnd (f64.add (local.get $sRamp) (f64.mul (global.get $c_vp) (global.get $c_tc))))
    (if (f64.le (local.get $sTarget) (local.get $sCruiseEnd))
      (then (return (f64.add (global.get $c_ta) (f64.div (f64.sub (local.get $sTarget) (local.get $sRamp)) (global.get $c_vp)))))
    )
    (f64.sub (global.get $c_tt) (f64.sqrt (f64.div (f64.mul (global.get $TWO) (f64.max (global.get $Z) (f64.sub (global.get $c_tl) (local.get $sTarget)))) (global.get $c_ac))))
  )

  ;; Evaluates instantaneous climb state into scratch [160..224].
  (func $eval_climb (param $hRaw f64) (param $vRaw f64) (param $aInst f64)
    (local $h f64) (local $v f64) (local $earthRel f64) (local $localG f64) (local $corLat f64)
    (local $q f64) (local $aeroD f64) (local $gravF f64) (local $mechW f64)
    (local.set $h (f64.min (global.get $c_rim) (f64.max (global.get $Z) (local.get $hRaw))))
    (local.set $v (f64.max (global.get $Z) (local.get $vRaw)))
    (if (f64.gt (global.get $c_sd) (global.get $Z))
      (then (local.set $earthRel (f64.mul (global.get $c_sd) (call $exp (f64.div (f64.neg (local.get $h)) (global.get $c_sh))))))
    )
    (local.set $localG (f64.mul (global.get $c_g0) (f64.div (f64.max (global.get $Z) (f64.sub (global.get $c_r) (local.get $h))) (global.get $c_r))))
    (local.set $corLat (f64.mul (f64.mul (global.get $TWO) (global.get $c_om)) (f64.mul (local.get $v) (global.get $c_st))))
    (local.set $q (f64.mul (f64.mul (f64.const 0.6125) (local.get $earthRel)) (call $sq (local.get $v))))
    (local.set $aeroD (f64.mul (local.get $q) (global.get $c_da)))
    (local.set $gravF (f64.mul (f64.mul (global.get $c_m) (local.get $localG)) (global.get $c_st)))
    (local.set $mechW
      (f64.max (global.get $Z)
        (f64.mul
          (f64.add
            (f64.add (f64.add (local.get $gravF) (f64.mul (global.get $c_m) (local.get $aInst))) (local.get $aeroD))
            (f64.mul (f64.mul (global.get $c_m) (local.get $localG)) (global.get $c_mc))
          )
          (local.get $v)
        )
      )
    )
    (f64.store offset=160 (i32.const 0)
      (f64.div
        (call $hypot3
          (f64.add (f64.mul (local.get $localG) (global.get $c_st)) (local.get $aInst))
          (f64.mul (local.get $localG) (global.get $c_ct))
          (local.get $corLat)
        )
        (global.get $G0)
      )
    )
    (f64.store offset=168 (i32.const 0) (local.get $corLat))
    (f64.store offset=176 (i32.const 0) (local.get $mechW))
    (f64.store offset=184 (i32.const 0) (f64.div (local.get $mechW) (global.get $c_de)))
    (f64.store offset=192 (i32.const 0) (local.get $q))
    (f64.store offset=200 (i32.const 0) (local.get $gravF))
    (f64.store offset=208 (i32.const 0) (local.get $aeroD))
    (f64.store offset=216 (i32.const 0) (local.get $earthRel))
    (f64.store offset=224 (i32.const 0) (local.get $h))
  )

  ;; Solves a full magnetic funicular rim-wall climb profile + optional sampled telemetry.
  (func (export "solve_climb_profile")
    (param $radiusM f64) (param $rimWallHeightM f64) (param $gravityG f64)
    (param $surfDens f64) (param $startAlt f64) (param $targetAlt f64)
    (param $sinT f64) (param $massKg f64) (param $dragArea f64)
    (param $driveEff f64) (param $maglevC f64) (param $maxComfortG f64)
    (param $cruiseSpeed f64) (param $userMaxAccel f64)
    (param $segments i32) (param $sampleCount i32)
    (result i32)

    (local $vertGain f64) (local $pressAlt f64) (local $vacAlt f64)
    (local $budgetSq f64) (local $comfCap f64) (local $rampFull f64) (local $dt f64)
    (local $i i32) (local $fi f64) (local $dStart f64) (local $dEnd f64) (local $ds f64)
    (local $peakG f64) (local $peakCor f64) (local $peakMech f64) (local $peakElec f64) (local $peakQ f64)
    (local $totGravJ f64) (local $totDragJ f64) (local $totElecJ f64)
    (local $exactGravJ f64) (local $peErr f64) (local $pressT f64) (local $vacT f64)
    (local $endEarthRel f64) (local $ptr i32) (local $tS f64) (local $vS f64) (local $er f64)

    (global.set $c_r (local.get $radiusM))
    (global.set $c_rim (local.get $rimWallHeightM))
    (global.set $c_g0 (f64.mul (local.get $gravityG) (global.get $G0)))
    (global.set $c_om (f64.div (f64.sqrt (f64.mul (global.get $c_g0) (local.get $radiusM))) (local.get $radiusM)))
    (global.set $c_sh (f64.div (f64.const 8500.0) (local.get $gravityG)))
    (global.set $c_sd (local.get $surfDens))
    (global.set $c_st (local.get $sinT))
    (global.set $c_ct (f64.sqrt (f64.max (global.get $Z) (f64.sub (global.get $ONE) (call $sq (local.get $sinT))))))
    (global.set $c_m (local.get $massKg))
    (global.set $c_da (local.get $dragArea))
    (global.set $c_de (local.get $driveEff))
    (global.set $c_mc (local.get $maglevC))

    (local.set $vertGain (f64.max (global.get $Z) (f64.sub (local.get $targetAlt) (local.get $startAlt))))
    (global.set $c_tl (f64.div (local.get $vertGain) (local.get $sinT)))

    (if (f64.gt (local.get $surfDens) (global.get $PRESS))
      (then (local.set $pressAlt (f64.mul (global.get $c_sh) (call $ln (f64.div (local.get $surfDens) (global.get $PRESS))))))
    )
    (if (f64.gt (local.get $surfDens) (global.get $VAC))
      (then (local.set $vacAlt (f64.mul (global.get $c_sh) (call $ln (f64.div (local.get $surfDens) (global.get $VAC))))))
    )

    (local.set $budgetSq
      (f64.sub
        (f64.sub
          (call $sq (f64.mul (local.get $maxComfortG) (global.get $G0)))
          (call $sq (f64.mul (global.get $c_g0) (global.get $c_ct)))
        )
        (call $sq (f64.mul (f64.mul (global.get $TWO) (global.get $c_om)) (f64.mul (local.get $cruiseSpeed) (local.get $sinT))))
      )
    )
    (local.set $comfCap
      (select
        (f64.max (f64.const 0.2) (f64.sub (f64.sqrt (f64.max (global.get $Z) (local.get $budgetSq))) (f64.mul (global.get $c_g0) (local.get $sinT))))
        (f64.const 0.2)
        (f64.gt (local.get $budgetSq) (global.get $Z))
      )
    )
    (global.set $c_ac (f64.max (f64.const 0.1) (f64.min (local.get $userMaxAccel) (f64.mul (local.get $comfCap) (f64.const 0.96)))))

    (local.set $rampFull (f64.div (call $sq (local.get $cruiseSpeed)) (f64.mul (global.get $TWO) (global.get $c_ac))))
    (if (f64.ge (f64.mul (global.get $TWO) (local.get $rampFull)) (global.get $c_tl))
      (then
        (global.set $c_vp (f64.sqrt (f64.mul (global.get $c_ac) (global.get $c_tl))))
        (global.set $c_ta (f64.div (global.get $c_vp) (global.get $c_ac)))
        (global.set $c_tc (global.get $Z))
      )
      (else
        (global.set $c_vp (local.get $cruiseSpeed))
        (global.set $c_ta (f64.div (global.get $c_vp) (global.get $c_ac)))
        (global.set $c_tc (f64.div (f64.sub (global.get $c_tl) (f64.mul (global.get $TWO) (local.get $rampFull))) (global.get $c_vp)))
      )
    )
    (global.set $c_tt (f64.add (f64.mul (global.get $TWO) (global.get $c_ta)) (global.get $c_tc)))
    (local.set $dt (f64.div (global.get $c_tt) (f64.convert_i32_s (local.get $segments))))

    (block $seg_done
      (loop $seg_loop
        (br_if $seg_done (i32.ge_s (local.get $i) (local.get $segments)))
        (local.set $fi (f64.convert_i32_s (local.get $i)))
        (call $trap_kin (f64.mul (local.get $fi) (local.get $dt)))
        (local.set $dStart (f64.load offset=232 (i32.const 0)))
        (call $trap_kin (f64.mul (f64.add (local.get $fi) (global.get $ONE)) (local.get $dt)))
        (local.set $dEnd (f64.load offset=232 (i32.const 0)))
        (local.set $ds (f64.max (global.get $Z) (f64.sub (local.get $dEnd) (local.get $dStart))))
        (call $trap_kin (f64.mul (f64.add (local.get $fi) (global.get $HALF)) (local.get $dt)))
        (call $eval_climb
          (f64.add (local.get $startAlt) (f64.mul (f64.mul (global.get $HALF) (f64.add (local.get $dStart) (local.get $dEnd))) (local.get $sinT)))
          (f64.load offset=240 (i32.const 0)) (f64.load offset=248 (i32.const 0))
        )
        (local.set $peakG (f64.max (local.get $peakG) (f64.load offset=160 (i32.const 0))))
        (local.set $peakCor (f64.max (local.get $peakCor) (f64.load offset=168 (i32.const 0))))
        (local.set $peakMech (f64.max (local.get $peakMech) (f64.load offset=176 (i32.const 0))))
        (local.set $peakElec (f64.max (local.get $peakElec) (f64.load offset=184 (i32.const 0))))
        (local.set $peakQ (f64.max (local.get $peakQ) (f64.load offset=192 (i32.const 0))))
        (local.set $totGravJ (f64.add (local.get $totGravJ) (f64.mul (f64.load offset=200 (i32.const 0)) (local.get $ds))))
        (local.set $totDragJ (f64.add (local.get $totDragJ) (f64.mul (f64.load offset=208 (i32.const 0)) (local.get $ds))))
        (local.set $totElecJ (f64.add (local.get $totElecJ) (f64.mul (f64.load offset=184 (i32.const 0)) (local.get $dt))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $seg_loop)
      )
    )

    ;; Exact ramp-end corner (t = tAccel)
    (call $eval_climb
      (f64.add (local.get $startAlt) (f64.mul (f64.mul (f64.mul (global.get $HALF) (global.get $c_ac)) (call $sq (global.get $c_ta))) (local.get $sinT)))
      (global.get $c_vp) (global.get $c_ac)
    )
    (local.set $peakG (f64.max (local.get $peakG) (f64.load offset=160 (i32.const 0))))
    (local.set $peakCor (f64.max (local.get $peakCor) (f64.load offset=168 (i32.const 0))))
    (local.set $peakMech (f64.max (local.get $peakMech) (f64.load offset=176 (i32.const 0))))
    (local.set $peakElec (f64.max (local.get $peakElec) (f64.load offset=184 (i32.const 0))))
    (local.set $peakQ (f64.max (local.get $peakQ) (f64.load offset=192 (i32.const 0))))

    (local.set $exactGravJ
      (f64.mul (f64.mul (f64.mul (local.get $massKg) (global.get $c_g0)) (local.get $vertGain))
        (f64.sub (global.get $ONE) (f64.div (f64.mul (global.get $HALF) (f64.add (local.get $startAlt) (local.get $targetAlt))) (local.get $radiusM)))
      )
    )
    (if (f64.gt (local.get $exactGravJ) (f64.const 1e-9))
      (then (local.set $peErr (f64.div (f64.abs (f64.sub (local.get $totGravJ) (local.get $exactGravJ))) (local.get $exactGravJ))))
    )

    (local.set $pressT
      (select (global.get $Z)
        (select (call $trap_time (f64.div (f64.sub (local.get $pressAlt) (local.get $startAlt)) (local.get $sinT))) (f64.const -1.0) (f64.le (local.get $pressAlt) (local.get $targetAlt)))
        (f64.le (local.get $pressAlt) (local.get $startAlt))
      )
    )
    (local.set $vacT
      (select (global.get $Z)
        (select (call $trap_time (f64.div (f64.sub (local.get $vacAlt) (local.get $startAlt)) (local.get $sinT))) (f64.const -1.0) (f64.le (local.get $vacAlt) (local.get $targetAlt)))
        (f64.le (local.get $vacAlt) (local.get $startAlt))
      )
    )
    (if (f64.gt (local.get $surfDens) (global.get $Z))
      (then (local.set $endEarthRel (f64.mul (local.get $surfDens) (call $exp (f64.div (f64.neg (local.get $targetAlt)) (global.get $c_sh))))))
    )

    (f64.store offset=0 (i32.const 0) (global.get $c_vp))
    (f64.store offset=8 (i32.const 0) (global.get $c_tt))
    (f64.store offset=16 (i32.const 0) (local.get $peakG))
    (f64.store offset=24 (i32.const 0) (local.get $peakCor))
    (f64.store offset=32 (i32.const 0) (local.get $peakMech))
    (f64.store offset=40 (i32.const 0) (local.get $peakElec))
    (f64.store offset=48 (i32.const 0) (local.get $peakQ))
    (f64.store offset=56 (i32.const 0) (local.get $totGravJ))
    (f64.store offset=64 (i32.const 0) (local.get $totDragJ))
    (f64.store offset=72 (i32.const 0) (local.get $totElecJ))
    (f64.store offset=80 (i32.const 0) (local.get $pressAlt))
    (f64.store offset=88 (i32.const 0) (local.get $pressT))
    (f64.store offset=96 (i32.const 0) (local.get $vacAlt))
    (f64.store offset=104 (i32.const 0) (local.get $vacT))
    (f64.store offset=112 (i32.const 0) (select (global.get $ONE) (global.get $Z) (f64.lt (local.get $endEarthRel) (global.get $VAC))))
    (f64.store offset=120 (i32.const 0) (local.get $peErr))
    (f64.store offset=128 (i32.const 0) (select (global.get $ONE) (global.get $Z) (f64.le (local.get $peakG) (f64.add (local.get $maxComfortG) (f64.const 1e-6)))))

    (if (i32.lt_s (local.get $sampleCount) (i32.const 2)) (then (return (i32.const 0))))
    (local.set $i (i32.const 0))
    (block $smp_done
      (loop $smp_loop
        (br_if $smp_done (i32.ge_s (local.get $i) (local.get $sampleCount)))
        (local.set $tS (f64.mul (f64.div (f64.convert_i32_s (local.get $i)) (f64.convert_i32_s (i32.sub (local.get $sampleCount) (i32.const 1)))) (global.get $c_tt)))
        (call $trap_kin (local.get $tS))
        (local.set $vS (f64.max (global.get $Z) (f64.load offset=240 (i32.const 0))))
        (call $eval_climb
          (f64.add (local.get $startAlt) (f64.mul (f64.load offset=232 (i32.const 0)) (local.get $sinT)))
          (local.get $vS) (f64.load offset=248 (i32.const 0))
        )
        (local.set $er (f64.load offset=216 (i32.const 0)))
        (local.set $ptr (i32.add (i32.const 256) (i32.shl (local.get $i) (i32.const 6))))
        (f64.store offset=0 (local.get $ptr) (local.get $tS))
        (f64.store offset=8 (local.get $ptr) (f64.load offset=224 (i32.const 0)))
        (f64.store offset=16 (local.get $ptr) (local.get $vS))
        (f64.store offset=24 (local.get $ptr) (f64.load offset=160 (i32.const 0)))
        (f64.store offset=32 (local.get $ptr) (f64.load offset=184 (i32.const 0)))
        (f64.store offset=40 (local.get $ptr) (local.get $er))
        (f64.store offset=48 (local.get $ptr) (select (global.get $ONE) (global.get $Z) (f64.le (local.get $er) (global.get $PRESS))))
        (f64.store offset=56 (local.get $ptr) (select (global.get $ONE) (global.get $Z) (f64.lt (local.get $er) (global.get $VAC))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $smp_loop)
      )
    )
    (local.get $sampleCount)
  )

  (func $store_re
    (param $ptr i32)
    (param $t f64) (param $alt f64) (param $spd f64) (param $vDown f64)
    (param $feltG f64) (param $aeroD f64) (param $retroD f64) (param $q f64) (param $heat f64)
    (f64.store offset=0 (local.get $ptr) (local.get $t))
    (f64.store offset=8 (local.get $ptr) (local.get $alt))
    (f64.store offset=16 (local.get $ptr) (local.get $spd))
    (f64.store offset=24 (local.get $ptr) (local.get $vDown))
    (f64.store offset=32 (local.get $ptr) (local.get $feltG))
    (f64.store offset=40 (local.get $ptr) (local.get $aeroD))
    (f64.store offset=48 (local.get $ptr) (local.get $retroD))
    (f64.store offset=56 (local.get $ptr) (local.get $q))
    (f64.store offset=64 (local.get $ptr) (local.get $heat))
  )

  (func $round_idx (param $j i32) (param $cap i32) (param $raw i32) (result i32)
    (i32.trunc_f64_s
      (f64.floor
        (f64.add
          (f64.mul
            (f64.div (f64.convert_i32_s (local.get $j)) (f64.convert_i32_s (i32.sub (local.get $cap) (i32.const 1))))
            (f64.convert_i32_s (i32.sub (local.get $raw) (i32.const 1)))
          )
          (global.get $HALF)
        )
      )
    )
  )

  ;; Solves a full controlled rim-to-surface re-entry deceleration profile + optional samples.
  (func (export "solve_reentry_profile")
    (param $radiusM f64) (param $gravityG f64) (param $surfKgM3 f64)
    (param $startAlt f64) (param $targetAlt f64) (param $entrySpd f64) (param $targetSpd f64)
    (param $dirSign f64) (param $maxComfortG f64) (param $maxDescSpd f64)
    (param $massKg f64) (param $dragArea f64) (param $regenEff f64) (param $stepS f64)
    (param $sampleCap i32)
    (result i32)

    (local $g0 f64) (local $omega f64) (local $scaleH f64) (local $maxAccSq f64)
    (local $pass i32) (local $mode i32) (local $totalRaw i32)
    (local $active i32) (local $step i32) (local $rawCnt i32) (local $outIdx i32) (local $tgtIdx i32)
    (local $timeS f64) (local $altM f64) (local $spd f64) (local $arcM f64)
    (local $regenJ f64) (local $aeroJ f64) (local $peakG f64) (local $peakQ f64) (local $peakH f64)
    (local $h f64) (local $v f64) (local $rEff f64) (local $gEff f64)
    (local $tanSq f64) (local $tanB f64) (local $rho f64) (local $q f64)
    (local $aeroD f64) (local $safeCap f64) (local $needD f64) (local $retroD f64) (local $totD f64)
    (local $vNext f64) (local $hFlr f64) (local $allow f64) (local $seaN f64)
    (local $usedSq f64) (local $corH f64) (local $corCap f64) (local $dropM f64) (local $vDown f64) (local $hNext f64)
    (local $feltG f64) (local $heat f64) (local $ds f64)

    (local.set $g0 (f64.mul (local.get $gravityG) (global.get $G0)))
    (local.set $omega (f64.div (f64.sqrt (f64.mul (local.get $g0) (local.get $radiusM))) (local.get $radiusM)))
    (local.set $scaleH (f64.div (f64.const 8500.0) (local.get $gravityG)))
    (local.set $maxAccSq (call $sq (f64.mul (local.get $maxComfortG) (global.get $G0))))
    (local.set $mode (select (i32.const 1) (i32.const 0) (i32.ge_s (local.get $sampleCap) (i32.const 2))))

    (loop $pass_loop
      (local.set $active (i32.const 1))
      (local.set $step (i32.const 0))
      (local.set $rawCnt (i32.const 0))
      (local.set $outIdx (i32.const 0))
      (local.set $timeS (global.get $Z))
      (local.set $altM (local.get $startAlt))
      (local.set $spd (local.get $entrySpd))
      (local.set $arcM (global.get $Z))
      (local.set $regenJ (global.get $Z))
      (local.set $aeroJ (global.get $Z))
      (local.set $peakG (global.get $Z))
      (local.set $peakQ (global.get $Z))
      (local.set $peakH (global.get $Z))

      (if (local.get $mode)
        (then
          (call $store_re
            (select (i32.const 9472) (i32.const 256) (i32.eq (local.get $mode) (i32.const 1)))
            (global.get $Z) (local.get $altM) (local.get $spd)
            (global.get $Z) (global.get $Z) (global.get $Z) (global.get $Z) (global.get $Z) (global.get $Z)
          )
          (local.set $rawCnt (i32.const 1))
          (if (i32.eq (local.get $mode) (i32.const 2))
            (then
              (local.set $outIdx (i32.const 1))
              (local.set $tgtIdx (call $round_idx (i32.const 1) (local.get $sampleCap) (local.get $totalRaw)))
            )
          )
        )
      )

      (block $re_done
        (loop $re_loop
          (br_if $re_done (i32.ge_s (local.get $step) (i32.const 2000)))
          (br_if $re_done (i32.eqz (local.get $active)))

          (local.set $h (f64.max (local.get $targetAlt) (local.get $altM)))
          (local.set $v (f64.max (global.get $Z) (local.get $spd)))
          (local.set $rEff (f64.max (global.get $ONE) (f64.sub (local.get $radiusM) (local.get $h))))
          (local.set $gEff (f64.div (call $sq (f64.add (f64.mul (local.get $omega) (local.get $rEff)) (f64.mul (local.get $dirSign) (local.get $v)))) (local.get $rEff)))

          (local.set $tanSq (f64.sub (local.get $maxAccSq) (call $sq (local.get $gEff))))
          (local.set $tanB (select (f64.sqrt (f64.max (global.get $Z) (local.get $tanSq))) (global.get $Z) (f64.gt (local.get $tanSq) (global.get $Z))))

          (if (f64.gt (local.get $surfKgM3) (global.get $Z))
            (then (local.set $rho (f64.mul (local.get $surfKgM3) (call $exp (f64.div (f64.neg (local.get $h)) (local.get $scaleH))))))
            (else (local.set $rho (global.get $Z)))
          )
          (local.set $q (f64.mul (f64.mul (global.get $HALF) (local.get $rho)) (call $sq (local.get $v))))
          (local.set $aeroD (f64.div (f64.mul (local.get $q) (local.get $dragArea)) (local.get $massKg)))
          (local.set $safeCap (f64.mul (local.get $tanB) (f64.const 0.94)))
          (local.set $needD (select (f64.div (f64.sub (local.get $v) (local.get $targetSpd)) (local.get $stepS)) (global.get $Z) (f64.gt (local.get $v) (local.get $targetSpd))))
          (local.set $retroD
            (f64.min
              (f64.max (global.get $Z) (f64.sub (local.get $safeCap) (local.get $aeroD)))
              (f64.max (global.get $Z) (f64.sub (local.get $needD) (local.get $aeroD)))
            )
          )
          (local.set $totD (f64.add (local.get $aeroD) (local.get $retroD)))
          (local.set $vNext (f64.max (local.get $targetSpd) (f64.sub (local.get $v) (f64.mul (local.get $totD) (local.get $stepS)))))

          (local.set $hFlr (local.get $targetAlt))
          (local.set $allow (f64.max (global.get $HALF) (f64.mul (local.get $safeCap) (f64.const 0.55))))
          (if (i32.and (i32.and (f64.gt (local.get $surfKgM3) (global.get $Z)) (f64.gt (local.get $dragArea) (global.get $Z))) (f64.gt (local.get $vNext) (f64.add (local.get $targetSpd) (global.get $ONE))))
            (then
              (local.set $seaN (f64.div (f64.mul (f64.mul (f64.mul (global.get $HALF) (local.get $surfKgM3)) (call $sq (local.get $vNext))) (local.get $dragArea)) (local.get $massKg)))
              (if (f64.gt (local.get $seaN) (local.get $allow))
                (then (local.set $hFlr (f64.max (local.get $targetAlt) (f64.mul (local.get $scaleH) (call $ln (f64.div (local.get $seaN) (local.get $allow)))))))
              )
            )
          )

          (local.set $usedSq (f64.add (call $sq (local.get $gEff)) (call $sq (local.get $totD))))
          (local.set $corH (select (f64.sqrt (f64.max (global.get $Z) (f64.sub (local.get $maxAccSq) (local.get $usedSq)))) (global.get $Z) (f64.lt (local.get $usedSq) (local.get $maxAccSq))))
          (local.set $corCap (select (f64.div (f64.mul (local.get $corH) (f64.const 0.9)) (f64.mul (global.get $TWO) (local.get $omega))) (local.get $maxDescSpd) (f64.gt (local.get $omega) (f64.const 1e-12))))
          (local.set $dropM (f64.min (f64.max (global.get $Z) (f64.sub (local.get $h) (local.get $hFlr))) (f64.mul (f64.min (local.get $maxDescSpd) (local.get $corCap)) (local.get $stepS))))
          (local.set $vDown (f64.div (local.get $dropM) (local.get $stepS)))
          (local.set $hNext (f64.max (local.get $targetAlt) (f64.sub (local.get $h) (local.get $dropM))))

          (local.set $feltG (f64.div (call $hypot3 (local.get $gEff) (local.get $totD) (f64.mul (f64.mul (global.get $TWO) (local.get $omega)) (local.get $vDown))) (global.get $G0)))
          (local.set $heat (f64.mul (local.get $q) (local.get $v)))
          (local.set $ds (f64.mul (f64.mul (global.get $HALF) (f64.add (local.get $v) (local.get $vNext))) (local.get $stepS)))

          (local.set $timeS (f64.add (local.get $timeS) (local.get $stepS)))
          (local.set $altM (local.get $hNext))
          (local.set $spd (local.get $vNext))
          (local.set $arcM (f64.add (local.get $arcM) (local.get $ds)))
          (local.set $regenJ (f64.add (local.get $regenJ) (f64.mul (local.get $regenEff) (f64.add (f64.mul (f64.mul (local.get $massKg) (local.get $retroD)) (local.get $ds)) (f64.mul (f64.mul (local.get $massKg) (local.get $gEff)) (local.get $dropM))))))
          (local.set $aeroJ (f64.add (local.get $aeroJ) (f64.mul (f64.mul (local.get $massKg) (local.get $aeroD)) (local.get $ds))))
          (local.set $peakG (f64.max (local.get $peakG) (local.get $feltG)))
          (local.set $peakQ (f64.max (local.get $peakQ) (local.get $q)))
          (local.set $peakH (f64.max (local.get $peakH) (local.get $heat)))

          (if (i32.and (f64.le (local.get $hNext) (f64.add (local.get $targetAlt) (f64.const 1e-4))) (f64.le (local.get $vNext) (f64.add (local.get $targetSpd) (f64.const 1e-4))))
            (then
              (local.set $altM (local.get $targetAlt))
              (local.set $spd (local.get $targetSpd))
              (local.set $active (i32.const 0))
            )
          )

          (if (i32.eq (local.get $mode) (i32.const 1))
            (then
              (if (i32.lt_s (local.get $rawCnt) (i32.const 512))
                (then (call $store_re (i32.add (i32.const 9472) (i32.mul (local.get $rawCnt) (i32.const 72))) (local.get $timeS) (local.get $altM) (local.get $spd) (local.get $vDown) (local.get $feltG) (local.get $aeroD) (local.get $retroD) (local.get $q) (local.get $heat)))
              )
              (local.set $rawCnt (i32.add (local.get $rawCnt) (i32.const 1)))
            )
            (else
              (if (i32.eq (local.get $mode) (i32.const 2))
                (then
                  (if (i32.and (i32.lt_s (local.get $outIdx) (local.get $sampleCap)) (i32.eq (local.get $rawCnt) (local.get $tgtIdx)))
                    (then
                      (call $store_re (i32.add (i32.const 256) (i32.mul (local.get $outIdx) (i32.const 72))) (local.get $timeS) (local.get $altM) (local.get $spd) (local.get $vDown) (local.get $feltG) (local.get $aeroD) (local.get $retroD) (local.get $q) (local.get $heat))
                      (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
                      (if (i32.lt_s (local.get $outIdx) (local.get $sampleCap))
                        (then (local.set $tgtIdx (call $round_idx (local.get $outIdx) (local.get $sampleCap) (local.get $totalRaw))))
                      )
                    )
                  )
                  (local.set $rawCnt (i32.add (local.get $rawCnt) (i32.const 1)))
                )
              )
            )
          )

          (local.set $step (i32.add (local.get $step) (i32.const 1)))
          (br $re_loop)
        )
      )

      (if (i32.eqz (local.get $pass))
        (then
          (f64.store offset=0 (i32.const 0) (select (global.get $ONE) (global.get $Z) (i32.eqz (local.get $active))))
          (f64.store offset=8 (i32.const 0) (local.get $timeS))
          (f64.store offset=16 (i32.const 0) (local.get $altM))
          (f64.store offset=24 (i32.const 0) (local.get $spd))
          (f64.store offset=32 (i32.const 0) (local.get $arcM))
          (f64.store offset=40 (i32.const 0) (local.get $peakG))
          (f64.store offset=48 (i32.const 0) (local.get $peakQ))
          (f64.store offset=56 (i32.const 0) (local.get $peakH))
          (f64.store offset=64 (i32.const 0) (local.get $regenJ))
          (f64.store offset=72 (i32.const 0) (local.get $aeroJ))
          (f64.store offset=80 (i32.const 0) (select (global.get $ONE) (global.get $Z) (f64.le (local.get $peakG) (f64.add (local.get $maxComfortG) (f64.const 1e-4)))))
          (if (i32.eqz (local.get $mode)) (then (return (i32.const 0))))
          (if (i32.gt_s (local.get $rawCnt) (i32.const 512))
            (then
              (local.set $totalRaw (local.get $rawCnt))
              (local.set $mode (i32.const 2))
              (local.set $pass (i32.const 1))
              (br $pass_loop)
            )
          )
          (return (local.get $rawCnt))
        )
      )
    )
    (i32.sub (i32.const 0) (local.get $outIdx))
  )
)
