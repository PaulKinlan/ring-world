;; Zero-import f64 WebAssembly guidance kernel for `@arcward/sim/autopilot`
;; (`packages/sim/src/autopilot/autopilot.ts`, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page linear memory (65,536 B),
;; zero host imports, bit-exact IEEE-754 f64 parity with the pure-TS fallback.
;;
;; Linear memory ABI (1 x 64 KiB page = 65,536 bytes):
;;   Stride = 56 f64 values = 448 bytes per slot (up to 144 slots = 64,512 bytes).
;;   Slot offsets (in f64 indices from slot base):
;;     Inputs (0..34):
;;       0: safeDt           1: C                2: R                3: W
;;       4: posTs0           5: posS             6: posU             7: posH
;;       8: yaw              9: speed           10: targetAgl       11: targetSpeed
;;      12: desiredHeading  13: h0              14: h30             15: h90
;;      16: h220            17: flagsIn         18: bandPairs       19: reqMode
;;      20: wpCount         21: wp0Ts0          22: wp0S            23: wp0U
;;      24: wp0H            25: wp0ArrivalR     26: wp0OrbitR       27: wp0TargetAgl
;;      28: wp0TargetSpeed  29: wp1Ts0          30: wp1S            31: wp1U
;;      32: wp1H            33: wp1TargetAgl    34: wp1TargetSpeed
;;     Mutable State In/Out (35..48) + Extra Input (49):
;;      35: activeMode      36: cmdYawRate      37: cmdBank         38: cmdPitch
;;      39: cmdClimb        40: cmdThrottle     41: targetAlt       42: contourTargetAlt
;;      43: lookaheadMaxG   44: distToTarget    45: waypointIndex   46: completedLaps
;;      47: stateFlags      48: steps           49: weightedSurfaceH

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $HALF_PI f64 (f64.const 1.5707963267948966))
  (global $G0 f64 (f64.const 9.80665))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $Z))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.le (local.get $v) (local.get $lo))
      (then (local.get $lo))
      (else
        (if (result f64) (f64.ge (local.get $v) (local.get $hi))
          (then (local.get $hi))
          (else (local.get $v))
        )
      )
    )
  )

  (func $clamp01 (param $v f64) (result f64)
    (call $clamp (local.get $v) (global.get $Z) (global.get $ONE))
  )

  (func $clamp2 (param $v v128) (param $lo v128) (param $hi v128) (result v128)
    (v128.bitselect (local.get $lo)
      (v128.bitselect (local.get $hi) (local.get $v) (f64x2.ge (local.get $v) (local.get $hi)))
      (f64x2.le (local.get $v) (local.get $lo))
    )
  )

  ;; Exact IEEE-754 fmod(x, y) matching JavaScript `%` for positive finite y.
  (func $fmod (param $x f64) (param $y f64) (result f64)
    (local $sx i32) (local $ax f64) (local $hx i64) (local $hy i64)
    (local $ix i32) (local $iy i32) (local $mx i64) (local $my i64)
    (local $lz i32) (local $n i32) (local $hz i64)
    (local $mask i64) (local $imp i64)

    (if (i32.or
          (i32.eqz (call $is_fin (local.get $x)))
          (i32.or (i32.eqz (call $is_fin (local.get $y))) (f64.le (local.get $y) (global.get $Z)))
        )
      (then (return (f64.const nan)))
    )
    (local.set $sx (i64.lt_s (i64.reinterpret_f64 (local.get $x)) (i64.const 0)))
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.eq (local.get $ax) (local.get $y))
      (then (return (select (f64.const -0.0) (global.get $Z) (local.get $sx))))
    )
    (local.set $hx (i64.reinterpret_f64 (local.get $ax)))
    (local.set $hy (i64.reinterpret_f64 (local.get $y)))
    (local.set $ix (i32.wrap_i64 (i64.shr_u (local.get $hx) (i64.const 52))))
    (local.set $iy (i32.wrap_i64 (i64.shr_u (local.get $hy) (i64.const 52))))
    (local.set $mask (i64.const 0x000fffffffffffff))
    (local.set $imp (i64.const 0x0010000000000000))
    (if (i32.gt_s (local.get $ix) (i32.const 0))
      (then (local.set $mx (i64.or (i64.and (local.get $hx) (local.get $mask)) (local.get $imp))))
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $hx))) (i32.const 11)))
        (local.set $ix (i32.sub (i32.const 1) (local.get $lz)))
        (local.set $mx (i64.shl (local.get $hx) (i64.extend_i32_u (local.get $lz))))
      )
    )
    (if (i32.gt_s (local.get $iy) (i32.const 0))
      (then (local.set $my (i64.or (i64.and (local.get $hy) (local.get $mask)) (local.get $imp))))
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $hy))) (i32.const 11)))
        (local.set $iy (i32.sub (i32.const 1) (local.get $lz)))
        (local.set $my (i64.shl (local.get $hy) (i64.extend_i32_u (local.get $lz))))
      )
    )
    (local.set $n (i32.sub (local.get $ix) (local.get $iy)))
    (block $done
      (loop $lp
        (br_if $done (i32.lt_s (local.get $n) (i32.const 0)))
        (local.set $hz (i64.sub (local.get $mx) (local.get $my)))
        (if (i64.ge_s (local.get $hz) (i64.const 0))
          (then
            (if (i64.eqz (local.get $hz))
              (then (return (select (f64.const -0.0) (global.get $Z) (local.get $sx))))
            )
            (local.set $mx (local.get $hz))
          )
        )
        (if (i32.gt_s (local.get $n) (i32.const 0))
          (then (local.set $mx (i64.shl (local.get $mx) (i64.const 1))))
        )
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $lp)
      )
    )
    (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $mx))) (i32.const 11)))
    (local.set $mx (i64.shl (local.get $mx) (i64.extend_i32_u (local.get $lz))))
    (local.set $iy (i32.sub (local.get $iy) (local.get $lz)))
    (if (i32.ge_s (local.get $iy) (i32.const 1))
      (then
        (local.set $mx
          (i64.or
            (i64.shl (i64.extend_i32_u (local.get $iy)) (i64.const 52))
            (i64.and (local.get $mx) (local.get $mask))
          )
        )
      )
      (else
        (local.set $n (i32.sub (i32.const 1) (local.get $iy)))
        (local.set $mx
          (if (result i64) (i32.lt_u (local.get $n) (i32.const 53))
            (then (i64.shr_u (local.get $mx) (i64.extend_i32_u (local.get $n))))
            (else (i64.const 0))
          )
        )
      )
    )
    (if (local.get $sx)
      (then (local.set $mx (i64.or (local.get $mx) (i64.const -9223372036854775808))))
    )
    (f64.reinterpret_i64 (local.get $mx))
  )

  ;; Exact `@arcward/core` floorMod(a, n).
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.lt (local.get $r) (global.get $Z))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (return (select (global.get $Z) (local.get $w) (f64.ge (local.get $w) (local.get $n))))
      )
    )
    (local.get $r)
  )

  (func $wrap_angle (param $d f64) (result f64)
    (f64.sub (call $floor_mod (f64.add (local.get $d) (global.get $PI)) (global.get $TWO_PI)) (global.get $PI))
  )

  ;; Exact `@arcward/core` deltaPosS(a, b, C).
  (func $delta_pos_s (export "deltaPosS")
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64)
    (result f64)
    (local $tiles f64) (local $halfT f64) (local $dt f64) (local $d f64) (local $halfC f64)
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $dt (call $fmod (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $halfT (f64.div (local.get $tiles) (f64.const 2.0)))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $fmod
        (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS)))
        (local.get $C)
      )
    )
    (local.set $halfC (f64.div (local.get $C) (f64.const 2.0)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (select (global.get $Z) (local.get $d) (f64.eq (local.get $d) (global.get $Z)))
  )

  ;; Overflow-safe deterministic hypot2 matching TS detHypot2 bit-for-bit.
  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $ax f64) (local $ay f64) (local $m f64) (local $rx f64) (local $ry f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (local.set $m (select (local.get $ax) (local.get $ay) (f64.ge (local.get $ax) (local.get $ay))))
    (if (f64.eq (local.get $m) (global.get $Z)) (then (return (global.get $Z))))
    (local.set $rx (f64.div (local.get $ax) (local.get $m)))
    (local.set $ry (f64.div (local.get $ay) (local.get $m)))
    (f64.mul (local.get $m) (f64.sqrt (f64.add (f64.mul (local.get $rx) (local.get $rx)) (f64.mul (local.get $ry) (local.get $ry)))))
  )

  ;; Deterministic IEEE-754 atan2(y, x) via octant symmetry + pi/6 split + degree-25 Taylor.
  (func $atan2 (param $y f64) (param $x f64) (result f64)
    (local $ax f64) (local $ay f64) (local $t f64) (local $u f64)
    (local $u2 f64) (local $off f64) (local $p f64) (local $ang f64) (local $swap i32)

    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (if (i32.and (f64.eq (local.get $ax) (global.get $Z)) (f64.eq (local.get $ay) (global.get $Z)))
      (then (return (local.get $y)))
    )
    (local.set $swap (f64.gt (local.get $ay) (local.get $ax)))
    (if (local.get $swap)
      (then (local.set $t (f64.div (local.get $ax) (local.get $ay))))
      (else (local.set $t (f64.div (local.get $ay) (local.get $ax))))
    )
    (if (f64.gt (local.get $t) (f64.const 0.2679491924311227))
      (then
        (local.set $u
          (f64.div
            (f64.sub (f64.mul (local.get $t) (f64.const 1.7320508075688772)) (global.get $ONE))
            (f64.add (local.get $t) (f64.const 1.7320508075688772))
          )
        )
        (local.set $off (f64.const 0.5235987755982989))
      )
      (else
        (local.set $u (local.get $t))
        (local.set $off (global.get $Z))
      )
    )
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $p (f64.const 0.04))
    (local.set $p (f64.add (f64.const -0.043478260869565216) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.047619047619047616) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.05263157894736842) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.058823529411764705) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.06666666666666667) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.07692307692307693) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.09090909090909091) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.1111111111111111) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.14285714285714285) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.2) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.3333333333333333) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $ang
      (f64.add (local.get $off)
        (f64.add (local.get $u) (f64.mul (local.get $u) (f64.mul (local.get $u2) (local.get $p))))
      )
    )
    (if (local.get $swap)
      (then (local.set $ang (f64.sub (global.get $HALF_PI) (local.get $ang))))
    )
    (if (f64.lt (local.get $x) (global.get $Z))
      (then (local.set $ang (f64.sub (global.get $PI) (local.get $ang))))
    )
    (select (f64.neg (local.get $ang)) (local.get $ang) (f64.lt (local.get $y) (global.get $Z)))
  )

  (func $orbit_yaw (param $ds f64) (param $du f64) (param $dist f64) (param $orbitR f64) (param $dir f64) (result f64)
    (local $rad f64)
    (local.set $rad
      (if (result f64) (f64.gt (local.get $dist) (f64.const 1e-3))
        (then (call $atan2 (f64.neg (local.get $du)) (f64.neg (local.get $ds))))
        (else (global.get $Z))
      )
    )
    (f64.add
      (f64.add (local.get $rad) (f64.mul (local.get $dir) (global.get $HALF_PI)))
      (f64.mul
        (local.get $dir)
        (call $atan2 (f64.sub (local.get $dist) (local.get $orbitR)) (f64.max (f64.const 40.0) (f64.mul (local.get $orbitR) (f64.const 0.65))))
      )
    )
  )

  (func $cyl_orbit_r (param $raw f64) (param $isCyl i32) (param $C f64) (param $halfW f64) (result f64)
    (if (result f64) (local.get $isCyl)
      (then (f64.min (local.get $raw) (f64.min (f64.mul (local.get $C) (f64.const 0.12)) (f64.mul (local.get $halfW) (f64.const 0.35)))))
      (else (local.get $raw))
    )
  )

  (func $safe_floor_alt (param $surfH0 f64) (param $surfAhead f64) (param $targetAgl f64) (result f64)
    (local $pad f64)
    (local.set $pad (f64.max (f64.const 25.0) (f64.mul (local.get $targetAgl) (f64.const 0.55))))
    (f64.max
      (f64.add (local.get $surfH0) (local.get $pad))
      (f64.add (local.get $surfAhead) (local.get $pad))
    )
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $d f64) (local $t f64)
    (local.set $d (f64.max (f64.const 1e-9) (f64.sub (local.get $edge1) (local.get $edge0))))
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $edge0)) (local.get $d))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Step one autopilot slot at byte offset $base (0, 448, 896, ...).
  (func $step_slot (export "stepSlot") (param $base i32)
    (local $safeDt f64) (local $C f64) (local $R f64) (local $W f64) (local $halfW f64)
    (local $posTs0 f64) (local $posS f64) (local $posU f64) (local $posH f64) (local $posAbsS f64)
    (local $yaw f64) (local $speed f64) (local $targetAgl f64) (local $targetSpeed f64)
    (local $h0 f64) (local $h30 f64) (local $h90 f64) (local $h220 f64) (local $weightedSurfaceH f64)
    (local $aheadMax f64) (local $lookaheadMax f64) (local $surfaceH0 f64) (local $surfaceAheadMax f64)
    (local $safeFloorAlt f64)
    (local $flagsIn i32) (local $bandPairs f64) (local $reqMode i32) (local $wpCount i32)
    (local $isCylinder i32) (local $reduced i32)
    (local $activeMode i32) (local $stateFlags i32) (local $waypointIndex i32) (local $completedLaps f64) (local $steps f64)
    (local $cmdYawRate f64) (local $cmdBank f64) (local $cmdPitch f64) (local $cmdClimb f64)
    (local $contourTargetAlt f64) (local $desiredYaw f64) (local $desiredAlt f64) (local $distToTarget f64)
    (local $ds f64) (local $du f64) (local $dist f64) (local $arrivalR f64) (local $orbitR f64)
    (local $useWp1 i32) (local $wpFloorAlt f64) (local $wpExplicitH f64)
    (local $contourEnabled i32) (local $ceilingM f64) (local $absU f64) (local $turnStartU f64)
    (local $p f64) (local $maxBank f64) (local $maxYawRate f64) (local $maxClimb f64) (local $maxPitch f64)
    (local $slewAlpha f64) (local $effMaxClimb f64) (local $climbGain f64) (local $slopeFf f64) (local $climbAlpha f64)
    (local $t1 f64)
    (local $hPairA v128) (local $hPairB v128) (local $surf2 v128)
    (local $cmdBP v128) (local $maxBP v128) (local $rawBP v128)

    (if (i32.or (i32.lt_s (local.get $base) (i32.const 0)) (i32.gt_s (i32.add (local.get $base) (i32.const 448)) (i32.const 65536)))
      (then (return))
    )

    ;; Load inputs
    (local.set $safeDt (f64.load offset=0 (local.get $base)))
    (local.set $C (f64.load offset=8 (local.get $base)))
    (local.set $R (f64.load offset=16 (local.get $base)))
    (local.set $W (f64.load offset=24 (local.get $base)))
    (local.set $halfW (f64.mul (local.get $W) (f64.const 0.5)))
    (local.set $posTs0 (f64.load offset=32 (local.get $base)))
    (local.set $posS (f64.load offset=40 (local.get $base)))
    (local.set $posU (f64.load offset=48 (local.get $base)))
    (local.set $posH (f64.load offset=56 (local.get $base)))
    (local.set $yaw (f64.load offset=64 (local.get $base)))
    (local.set $speed (f64.load offset=72 (local.get $base)))
    (local.set $targetAgl (f64.load offset=80 (local.get $base)))
    (local.set $targetSpeed (f64.load offset=88 (local.get $base)))
    (local.set $desiredYaw (f64.load offset=96 (local.get $base)))
    (local.set $hPairA (v128.load offset=104 (local.get $base)))
    (local.set $hPairB (v128.load offset=120 (local.get $base)))
    (local.set $h0 (f64x2.extract_lane 0 (local.get $hPairA)))
    (local.set $h30 (f64x2.extract_lane 1 (local.get $hPairA)))
    (local.set $h90 (f64x2.extract_lane 0 (local.get $hPairB)))
    (local.set $h220 (f64x2.extract_lane 1 (local.get $hPairB)))
    (local.set $flagsIn (i32.trunc_sat_f64_s (f64.load offset=136 (local.get $base))))
    (local.set $bandPairs (f64.load offset=144 (local.get $base)))
    (local.set $reqMode (i32.trunc_sat_f64_s (f64.load offset=152 (local.get $base))))
    (local.set $wpCount (i32.trunc_sat_f64_s (f64.load offset=160 (local.get $base))))

    (local.set $isCylinder (i32.and (local.get $flagsIn) (i32.const 1)))
    (local.set $reduced (i32.and (local.get $flagsIn) (i32.const 2)))

    ;; Load mutable state
    (local.set $activeMode (i32.trunc_sat_f64_s (f64.load offset=280 (local.get $base))))
    (local.set $cmdYawRate (f64.load offset=288 (local.get $base)))
    (local.set $cmdBank (f64.load offset=296 (local.get $base)))
    (local.set $cmdPitch (f64.load offset=304 (local.get $base)))
    (local.set $cmdClimb (f64.load offset=312 (local.get $base)))
    (local.set $contourTargetAlt (f64.load offset=336 (local.get $base)))
    (local.set $waypointIndex (i32.trunc_sat_f64_s (f64.load offset=360 (local.get $base))))
    (local.set $completedLaps (f64.load offset=368 (local.get $base)))
    (local.set $stateFlags (i32.trunc_sat_f64_s (f64.load offset=376 (local.get $base))))
    (local.set $steps (f64.load offset=384 (local.get $base)))
    (local.set $weightedSurfaceH (f64.load offset=392 (local.get $base)))

    (local.set $posAbsS
      (call $floor_mod
        (f64.add (f64.mul (local.get $posTs0) (f64.const 64.0)) (local.get $posS))
        (local.get $C)
      )
    )

    ;; 1. Sync active mode
    (if (i32.eq (local.get $reqMode) (i32.const 0))
      (then
        (local.set $activeMode (i32.const 0))
        (local.set $stateFlags (i32.and (local.get $stateFlags) (i32.const -67)))
      )
      (else
        (if (i32.eq (local.get $reqMode) (i32.const 2))
          (then (local.set $activeMode (i32.const 2)))
          (else
            (if (i32.eq (local.get $reqMode) (i32.const 3))
              (then (local.set $activeMode (i32.const 3)))
              (else
                (if (i32.or (i32.ne (local.get $activeMode) (i32.const 2)) (i32.eqz (i32.and (local.get $stateFlags) (i32.const 64))))
                  (then (local.set $activeMode (i32.const 1)))
                )
              )
            )
          )
        )
      )
    )

    ;; 2. Terrain lookahead maxima (f64x2)
    (local.set $aheadMax (f64.max (local.get $h30) (f64.max (local.get $h90) (local.get $h220))))
    (local.set $lookaheadMax (f64.max (local.get $h0) (local.get $aheadMax)))
    (local.set $surf2
      (f64x2.max (f64x2.splat (global.get $Z))
        (f64x2.replace_lane 1 (f64x2.splat (local.get $h0)) (local.get $lookaheadMax))
      )
    )
    (local.set $surfaceH0 (f64x2.extract_lane 0 (local.get $surf2)))
    (local.set $surfaceAheadMax (f64x2.extract_lane 1 (local.get $surf2)))

    ;; 3. Nominal weighted-average desired altitude & safety floor
    (local.set $safeFloorAlt (call $safe_floor_alt (local.get $surfaceH0) (local.get $surfaceAheadMax) (local.get $targetAgl)))
    (local.set $desiredAlt (f64.max (f64.add (local.get $weightedSurfaceH) (local.get $targetAgl)) (local.get $safeFloorAlt)))
    (local.set $distToTarget (global.get $Z))

    ;; 3a. Circuit mode
    (if (i32.and (i32.eq (local.get $activeMode) (i32.const 3)) (i32.and (i32.gt_s (local.get $wpCount) (i32.const 0)) (i32.ne (i32.and (local.get $flagsIn) (i32.const 256)) (i32.const 0))))
      (then
        (if (i32.or (i32.lt_s (local.get $waypointIndex) (i32.const 0)) (i32.ge_s (local.get $waypointIndex) (local.get $wpCount)))
          (then (local.set $waypointIndex (i32.const 0)))
        )
        (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=168 (local.get $base)) (f64.load offset=176 (local.get $base)) (local.get $C)))
        (local.set $du (f64.sub (f64.load offset=184 (local.get $base)) (local.get $posU)))
        (local.set $dist (call $hypot2 (local.get $ds) (local.get $du)))
        (local.set $arrivalR (f64.load offset=200 (local.get $base)))
        (local.set $useWp1 (i32.const 0))

        (if (i32.and (i32.eqz (i32.and (local.get $stateFlags) (i32.const 2))) (f64.le (local.get $dist) (local.get $arrivalR)))
          (then
            (if (i32.lt_s (i32.add (local.get $waypointIndex) (i32.const 1)) (local.get $wpCount))
              (then
                (local.set $waypointIndex (i32.add (local.get $waypointIndex) (i32.const 1)))
                (local.set $useWp1 (i32.const 1))
              )
              (else
                (if (i32.and (local.get $flagsIn) (i32.const 64))
                  (then
                    (local.set $waypointIndex (i32.const 0))
                    (local.set $completedLaps (f64.add (local.get $completedLaps) (global.get $ONE)))
                    (local.set $useWp1 (i32.const 1))
                  )
                  (else (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 66))))
                )
              )
            )
            (if (local.get $useWp1)
              (then
                (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=232 (local.get $base)) (f64.load offset=240 (local.get $base)) (local.get $C)))
                (local.set $du (f64.sub (f64.load offset=248 (local.get $base)) (local.get $posU)))
                (local.set $dist (call $hypot2 (local.get $ds) (local.get $du)))
              )
            )
          )
        )

        (local.set $distToTarget (local.get $dist))
        (if (local.get $useWp1)
          (then
            (if (i32.and (local.get $flagsIn) (i32.const 32768))
              (then (local.set $targetAgl (f64.max (f64.const 10.0) (f64.load offset=264 (local.get $base)))))
            )
            (if (i32.and (local.get $flagsIn) (i32.const 65536))
              (then (local.set $targetSpeed (f64.max (f64.const 8.0) (f64.load offset=272 (local.get $base)))))
            )
          )
          (else
            (if (i32.and (local.get $flagsIn) (i32.const 8192))
              (then (local.set $targetAgl (f64.max (f64.const 10.0) (f64.load offset=216 (local.get $base)))))
            )
            (if (i32.and (local.get $flagsIn) (i32.const 16384))
              (then (local.set $targetSpeed (f64.max (f64.const 8.0) (f64.load offset=224 (local.get $base)))))
            )
          )
        )

        (local.set $safeFloorAlt (call $safe_floor_alt (local.get $surfaceH0) (local.get $surfaceAheadMax) (local.get $targetAgl)))
        (local.set $wpFloorAlt (f64.max (f64.add (local.get $weightedSurfaceH) (local.get $targetAgl)) (local.get $safeFloorAlt)))
        (local.set $wpExplicitH
          (if (result f64) (local.get $useWp1)
            (then (select (f64.load offset=256 (local.get $base)) (local.get $wpFloorAlt) (i32.and (local.get $flagsIn) (i32.const 2048))))
            (else (select (f64.load offset=192 (local.get $base)) (local.get $wpFloorAlt) (i32.and (local.get $flagsIn) (i32.const 1024))))
          )
        )
        (local.set $desiredAlt
          (if (result f64) (i32.and (local.get $flagsIn) (i32.const 32))
            (then (f64.max (local.get $wpExplicitH) (f64.add (local.get $surfaceAheadMax) (f64.const 25.0))))
            (else (f64.max (local.get $wpFloorAlt) (local.get $wpExplicitH)))
          )
        )

        (if (i32.and (local.get $stateFlags) (i32.const 2))
          (then
            (local.set $orbitR
              (call $cyl_orbit_r
                (call $clamp (f64.mul (local.get $arrivalR) (f64.const 1.1)) (f64.const 140.0) (f64.const 320.0))
                (local.get $isCylinder) (local.get $C) (local.get $halfW)
              )
            )
            (local.set $desiredYaw (call $orbit_yaw (local.get $ds) (local.get $du) (local.get $dist) (local.get $orbitR) (global.get $ONE)))
          )
          (else
            (if (f64.gt (local.get $dist) (global.get $ONE))
              (then (local.set $desiredYaw (call $atan2 (local.get $du) (local.get $ds))))
            )
          )
        )
      )
    )

    ;; 3b. Intercept / Orbit mode
    (if (i32.and
          (i32.ne (i32.and (local.get $flagsIn) (i32.const 128)) (i32.const 0))
          (i32.or (i32.eq (local.get $activeMode) (i32.const 1)) (i32.eq (local.get $activeMode) (i32.const 2)))
        )
      (then
        (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=168 (local.get $base)) (f64.load offset=176 (local.get $base)) (local.get $C)))
        (local.set $du (f64.sub (f64.load offset=184 (local.get $base)) (local.get $posU)))
        (local.set $dist (call $hypot2 (local.get $ds) (local.get $du)))
        (local.set $distToTarget (local.get $dist))
        (local.set $orbitR (call $cyl_orbit_r (f64.load offset=208 (local.get $base)) (local.get $isCylinder) (local.get $C) (local.get $halfW)))
        (local.set $arrivalR (f64.load offset=200 (local.get $base)))
        (if (i32.and (i32.eq (local.get $activeMode) (i32.const 1)) (f64.le (local.get $dist) (local.get $arrivalR)))
          (then
            (local.set $activeMode (i32.const 2))
            (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 64)))
          )
        )
        (local.set $t1
          (select (f64.load offset=192 (local.get $base)) (f64.add (local.get $weightedSurfaceH) (local.get $targetAgl)) (i32.and (local.get $flagsIn) (i32.const 4096)))
        )
        (local.set $safeFloorAlt (f64.add (local.get $surfaceAheadMax) (f64.max (f64.const 25.0) (f64.mul (local.get $targetAgl) (f64.const 0.5)))))
        (local.set $desiredAlt (f64.max (local.get $t1) (local.get $safeFloorAlt)))
        (if (i32.eq (local.get $activeMode) (i32.const 1))
          (then
            (if (f64.gt (local.get $dist) (global.get $ONE))
              (then (local.set $desiredYaw (call $atan2 (local.get $du) (local.get $ds))))
            )
          )
          (else
            (local.set $desiredYaw
              (call $orbit_yaw
                (local.get $ds) (local.get $du) (local.get $dist) (local.get $orbitR)
                (select (f64.const -1.0) (global.get $ONE) (i32.and (local.get $flagsIn) (i32.const 512)))
              )
            )
          )
        )
      )
    )

    ;; 3c. Smooth Terrain-Contour Following
    (local.set $contourEnabled
      (i32.and
        (i32.ne (i32.and (local.get $flagsIn) (i32.const 8)) (i32.const 0))
        (i32.or
          (i32.ne (i32.and (local.get $flagsIn) (i32.const 16)) (i32.const 0))
          (i32.and
            (i32.eqz (i32.and (local.get $flagsIn) (i32.const 32)))
            (i32.or (i32.eq (local.get $activeMode) (i32.const 0)) (i32.eq (local.get $activeMode) (i32.const 3)))
          )
        )
      )
    )
    (if (local.get $contourEnabled)
      (then
        (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 1)))
        (if (f64.eq (local.get $steps) (global.get $Z))
          (then (local.set $contourTargetAlt (local.get $desiredAlt)))
          (else
            (if (f64.ge (local.get $desiredAlt) (local.get $contourTargetAlt))
              (then
                (local.set $contourTargetAlt
                  (f64.max
                    (f64.add
                      (local.get $contourTargetAlt)
                      (f64.mul
                        (f64.sub (local.get $desiredAlt) (local.get $contourTargetAlt))
                        (call $clamp01 (f64.mul (local.get $safeDt) (select (f64.const 0.9) (f64.const 1.5) (local.get $reduced))))
                      )
                    )
                    (local.get $safeFloorAlt)
                  )
                )
              )
              (else
                (local.set $contourTargetAlt
                  (f64.add
                    (local.get $contourTargetAlt)
                    (f64.mul
                      (f64.sub (local.get $desiredAlt) (local.get $contourTargetAlt))
                      (call $clamp01 (f64.mul (local.get $safeDt) (select (f64.const 0.45) (f64.const 0.85) (local.get $reduced))))
                    )
                  )
                )
              )
            )
          )
        )
        (local.set $desiredAlt (local.get $contourTargetAlt))
      )
      (else
        (local.set $stateFlags (i32.and (local.get $stateFlags) (i32.const -2)))
        (local.set $contourTargetAlt (local.get $desiredAlt))
      )
    )

    ;; 4. O'Neill Cylinder Corridor Safety Guards
    (local.set $stateFlags (i32.and (local.get $stateFlags) (i32.const -61)))
    (if (local.get $isCylinder)
      (then
        (local.set $ceilingM (f64.mul (local.get $R) (f64.const 0.85)))
        (if (f64.gt (local.get $desiredAlt) (local.get $ceilingM))
          (then
            (local.set $desiredAlt (local.get $ceilingM))
            (local.set $contourTargetAlt (f64.min (local.get $contourTargetAlt) (local.get $ceilingM)))
            (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 8)))
          )
        )
        (local.set $absU (f64.abs (local.get $posU)))
        (local.set $turnStartU (f64.mul (local.get $W) (f64.const 0.36)))
        (if (f64.gt (local.get $absU) (local.get $turnStartU))
          (then
            (local.set $desiredYaw
              (f64.add
                (local.get $desiredYaw)
                (f64.mul
                  (call $wrap_angle (f64.sub (select (f64.neg (global.get $HALF_PI)) (global.get $HALF_PI) (f64.gt (local.get $posU) (global.get $Z))) (local.get $desiredYaw)))
                  (call $smoothstep (local.get $turnStartU) (f64.mul (local.get $W) (f64.const 0.42)) (local.get $absU))
                )
              )
            )
            (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 4)))
          )
        )
        (if (i32.and (i32.ne (i32.and (local.get $flagsIn) (i32.const 4)) (i32.const 0)) (f64.gt (local.get $bandPairs) (global.get $Z)))
          (then
            (local.set $p (call $floor_mod (f64.mul (f64.div (local.get $posAbsS) (local.get $C)) (local.get $bandPairs)) (global.get $ONE)))
            (if (i32.or (f64.lt (local.get $p) (f64.const 0.1)) (f64.gt (local.get $p) (f64.const 0.4)))
              (then
                (local.set $desiredYaw
                  (f64.add
                    (local.get $desiredYaw)
                    (f64.mul
                      (call $wrap_angle
                        (f64.sub
                          (select (global.get $Z) (global.get $PI) (i32.or (f64.ge (local.get $p) (f64.const 0.75)) (f64.lt (local.get $p) (f64.const 0.1))))
                          (local.get $desiredYaw)
                        )
                      )
                      (select (global.get $ONE) (f64.const 0.72) (i32.and (f64.ge (local.get $p) (f64.const 0.48)) (f64.le (local.get $p) (f64.const 0.98))))
                    )
                  )
                )
                (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 16)))
              )
            )
          )
        )
      )
    )

    ;; 5. Rate-limited heading, bank, climb, pitch & throttle commands
    (local.set $maxBank (select (f64.const 0.28) (f64.const 0.56) (local.get $reduced)))
    (local.set $maxYawRate (select (f64.const 0.45) (f64.const 0.95) (local.get $reduced)))
    (local.set $maxClimb (select (f64.const 14.0) (f64.const 32.0) (local.get $reduced)))
    (local.set $maxPitch (select (f64.const 0.22) (f64.const 0.42) (local.get $reduced)))
    (local.set $slewAlpha (call $clamp01 (f64.mul (local.get $safeDt) (select (f64.const 3.5) (f64.const 6.0) (local.get $reduced)))))

    (local.set $cmdYawRate
      (f64.add
        (local.get $cmdYawRate)
        (f64.mul
          (f64.sub
            (call $clamp (f64.mul (call $wrap_angle (f64.sub (local.get $desiredYaw) (local.get $yaw))) (f64.const 1.4)) (f64.neg (local.get $maxYawRate)) (local.get $maxYawRate))
            (local.get $cmdYawRate)
          )
          (local.get $slewAlpha)
        )
      )
    )

    ;; Altitude & genuine-cliff climb control
    (if (i32.and
          (f64.gt (f64.sub (local.get $aheadMax) (local.get $surfaceH0)) (f64.const 28.0))
          (f64.gt (local.get $aheadMax) (f64.sub (local.get $posH) (f64.max (f64.const 22.0) (f64.min (f64.const 48.0) (f64.mul (local.get $targetAgl) (f64.const 0.45))))))
        )
      (then
        (local.set $stateFlags (i32.or (local.get $stateFlags) (i32.const 32)))
        (local.set $effMaxClimb (f64.max (local.get $maxClimb) (f64.min (f64.mul (local.get $speed) (f64.const 1.6)) (select (f64.const 28.0) (f64.const 85.0) (local.get $reduced)))))
        (local.set $climbGain (f64.const 1.25))
        (local.set $slopeFf (f64.max (global.get $Z) (f64.div (f64.mul (f64.sub (local.get $aheadMax) (local.get $surfaceH0)) (local.get $speed)) (f64.const 140.0))))
        (local.set $climbAlpha (call $clamp01 (f64.mul (local.get $safeDt) (f64.const 8.0))))
      )
      (else
        (local.set $effMaxClimb (local.get $maxClimb))
        (local.set $climbGain (f64.const 0.34))
        (local.set $slopeFf (global.get $Z))
        (local.set $climbAlpha (call $clamp01 (f64.mul (local.get $safeDt) (select (f64.const 1.8) (f64.const 2.8) (local.get $reduced)))))
      )
    )
    (local.set $cmdClimb
      (f64.add
        (local.get $cmdClimb)
        (f64.mul
          (f64.sub
            (call $clamp
              (f64.add (f64.mul (f64.sub (local.get $desiredAlt) (local.get $posH)) (local.get $climbGain)) (local.get $slopeFf))
              (f64.mul (f64.neg (local.get $maxClimb)) (f64.const 0.65))
              (local.get $effMaxClimb)
            )
            (local.get $cmdClimb)
          )
          (local.get $climbAlpha)
        )
      )
    )

    ;; Paired bank + pitch clamp & slew in f64x2
    (local.set $cmdBP (f64x2.replace_lane 1 (f64x2.splat (local.get $cmdBank)) (local.get $cmdPitch)))
    (local.set $maxBP (f64x2.replace_lane 1 (f64x2.splat (local.get $maxBank)) (local.get $maxPitch)))
    (local.set $rawBP
      (f64x2.replace_lane 1
        (f64x2.splat (call $atan2 (f64.mul (local.get $speed) (local.get $cmdYawRate)) (global.get $G0)))
        (call $atan2 (local.get $cmdClimb) (local.get $speed))
      )
    )
    (local.set $cmdBP
      (f64x2.add
        (local.get $cmdBP)
        (f64x2.mul
          (f64x2.sub (call $clamp2 (local.get $rawBP) (f64x2.neg (local.get $maxBP)) (local.get $maxBP)) (local.get $cmdBP))
          (f64x2.splat (local.get $slewAlpha))
        )
      )
    )
    (local.set $cmdBank (f64x2.extract_lane 0 (local.get $cmdBP)))
    (local.set $cmdPitch (f64x2.extract_lane 1 (local.get $cmdBP)))

    ;; Store updated state
    (f64.store offset=280 (local.get $base) (f64.convert_i32_s (local.get $activeMode)))
    (f64.store offset=288 (local.get $base) (local.get $cmdYawRate))
    (v128.store offset=296 (local.get $base) (local.get $cmdBP))
    (f64.store offset=312 (local.get $base) (local.get $cmdClimb))
    (f64.store offset=320 (local.get $base)
      (call $clamp
        (f64.add
          (f64.add (f64.const 0.55) (f64.mul (f64.sub (local.get $targetSpeed) (local.get $speed)) (f64.const 0.015)))
          (f64.mul (f64.max (global.get $Z) (local.get $cmdClimb)) (f64.const 0.012))
        )
        (f64.const 0.1)
        (global.get $ONE)
      )
    )
    (v128.store offset=328 (local.get $base) (f64x2.replace_lane 1 (f64x2.splat (local.get $desiredAlt)) (local.get $contourTargetAlt)))
    (v128.store offset=344 (local.get $base) (f64x2.replace_lane 1 (f64x2.splat (local.get $lookaheadMax)) (local.get $distToTarget)))
    (f64.store offset=360 (local.get $base) (f64.convert_i32_s (local.get $waypointIndex)))
    (f64.store offset=368 (local.get $base) (local.get $completedLaps))
    (f64.store offset=376 (local.get $base) (f64.convert_i32_s (local.get $stateFlags)))
    (f64.store offset=384 (local.get $base) (f64.add (local.get $steps) (global.get $ONE)))
  )

  ;; Step $count contiguous slots starting at byte 0 (clamped to [0, 144]).
  (func (export "stepBatch") (param $count i32)
    (local $i i32) (local $n i32)
    (local.set $n (local.get $count))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $n) (i32.const 144)) (then (local.set $n (i32.const 144))))
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (call $step_slot (i32.mul (local.get $i) (i32.const 448)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
  )
)
