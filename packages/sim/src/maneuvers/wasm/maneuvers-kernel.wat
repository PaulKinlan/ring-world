;; Zero-import f64 WebAssembly overdrive, aerobatic & sonic-cone kernel for `@arcward/sim/maneuvers`
;; (`packages/sim/src/maneuvers/overdrive.ts`, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page linear memory (65,536 B),
;; zero host imports, bit-exact IEEE-754 f64 parity with the pure-TS fallback.
;;
;; Linear memory ABI (1 x 64 KiB page = 65,536 bytes):
;;   0..303    : flycycle profile table (38 f64s)
;;   304..607  : ship profile table (38 f64s)
;;   640..65151: up to 126 craft maneuver slots (stride = 64 f64s = 512 bytes)
;;
;; Input flags (slot index 6):
;;   bit 0 (1): boostHeld
;;   bit 1 (2): reducedMotion
;;   bit 2 (4): skipCooldownDecay (set when caller already decayed cooldowns before rising-edge trigger)
;;   bit 4 (16): tierIsShip

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $HALF_PI f64 (f64.const 1.5707963267948966))
  (global $EPS f64 (f64.const 1e-6))
  (global $C002 f64 (f64.const 0.02))
  (global $C022 f64 (f64.const 0.22))
  (global $C025 f64 (f64.const 0.25))
  (global $C035 f64 (f64.const 0.35))
  (global $C085 f64 (f64.const 0.85))

  (func $cz (param $x f64) (result f64)
    (select (global.get $Z) (local.get $x) (f64.eq (local.get $x) (global.get $Z)))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (call $cz (f64.min (f64.max (local.get $v) (local.get $lo)) (local.get $hi)))
  )

  (func $clamp01 (param $v f64) (result f64)
    (call $clamp (local.get $v) (global.get $Z) (global.get $ONE))
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (call $cz (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
  )

  ;; Smoothstep angular rate derivative: (pi / (span * dur)) * 6 * t * (1 - t)
  (func $ss_rate (param $t f64) (param $span f64) (param $dur f64) (result f64)
    (call $cz
      (f64.mul
        (f64.mul (f64.mul (f64.div (global.get $PI) (f64.mul (local.get $span) (local.get $dur))) (f64.const 6.0)) (local.get $t))
        (f64.sub (global.get $ONE) (local.get $t))
      )
    )
  )

  ;; Deterministic exp(x) for x <= 0 (Cody-Waite range reduction + degree-10 Taylor, < 2e-13 err).
  (func $exp_neg (param $x f64) (result f64)
    (local $kf f64) (local $k i32) (local $r f64) (local $p f64)
    (if (f64.le (local.get $x) (f64.const -708.0)) (then (return (global.get $Z))))
    (if (f64.ge (local.get $x) (global.get $Z)) (then (return (global.get $ONE))))
    (local.set $kf (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 1.4426950408889634)) (global.get $HALF))))
    (local.set $k (i32.trunc_sat_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082146973659064e-10))
      )
    )
    (local.set $p (f64.const 2.755731922398589e-7))
    (local.set $p (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $HALF) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1023))) (i64.const 52)))
    )
  )

  ;; Odd Taylor sin(t) for t in [0, pi/4] (< 4e-14 err vs Math.sin).
  (func $sin_oct (param $t f64) (result f64)
    (local $s2 f64) (local $p f64)
    (local.set $s2 (f64.mul (local.get $t) (local.get $t)))
    (local.set $p (f64.const 1.6059043836821613e-10))
    (local.set $p (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $s2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $s2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $s2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $s2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $s2) (local.get $p))))
    (f64.add (local.get $t) (f64.mul (local.get $t) (f64.mul (local.get $s2) (local.get $p))))
  )

  ;; Deterministic sin(t) for t in [0, pi/2] via single octant poly + sqrt(1 - s^2).
  (func $sin_q1 (param $t f64) (result f64)
    (local $s f64)
    (if (f64.le (local.get $t) (f64.const 0.7853981633974483))
      (then (return (call $sin_oct (local.get $t))))
    )
    (local.set $s (call $sin_oct (f64.sub (global.get $HALF_PI) (local.get $t))))
    (f64.sqrt (f64.max (global.get $Z) (f64.sub (global.get $ONE) (f64.mul (local.get $s) (local.get $s)))))
  )

  ;; sin(u * 2pi) for u in [0, 1]
  (func $sin_2pi (param $u f64) (result f64)
    (local $neg i32) (local $w f64) (local $s f64)
    (local.set $neg (f64.gt (local.get $u) (global.get $HALF)))
    (local.set $w (select (f64.sub (local.get $u) (global.get $HALF)) (local.get $u) (local.get $neg)))
    (local.set $w (select (local.get $w) (f64.sub (global.get $HALF) (local.get $w)) (f64.le (local.get $w) (global.get $C025))))
    (local.set $s (call $sin_q1 (f64.mul (local.get $w) (global.get $TWO_PI))))
    (select (f64.neg (local.get $s)) (local.get $s) (local.get $neg))
  )

  ;; cos(u * 2pi) for u in [0, 1] via sin_2pi((u + 0.25) % 1)
  (func $cos_2pi (param $u f64) (result f64)
    (local $v f64)
    (local.set $v (f64.add (local.get $u) (global.get $C025)))
    (call $sin_2pi (f64.sub (local.get $v) (f64.floor (local.get $v))))
  )

  ;; Deterministic asin(x) for x in [0, 1] via atan(x / sqrt(1 - x^2)) + pi/6 split (< 1e-13 err).
  (func $asin_unit (param $x f64) (result f64)
    (local $adj f64) (local $swap i32) (local $t f64) (local $u f64) (local $u2 f64) (local $off f64) (local $p f64) (local $ang f64)
    (if (f64.le (local.get $x) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.ge (local.get $x) (global.get $ONE)) (then (return (global.get $HALF_PI))))
    (local.set $adj (f64.sqrt (f64.max (global.get $Z) (f64.sub (global.get $ONE) (f64.mul (local.get $x) (local.get $x))))))
    (local.set $swap (f64.gt (local.get $x) (local.get $adj)))
    (local.set $t (select (f64.div (local.get $adj) (local.get $x)) (f64.div (local.get $x) (local.get $adj)) (local.get $swap)))
    (if (f64.gt (local.get $t) (f64.const 0.2679491924311227))
      (then
        (local.set $u (f64.div (f64.sub (f64.mul (local.get $t) (f64.const 1.7320508075688772)) (global.get $ONE)) (f64.add (local.get $t) (f64.const 1.7320508075688772))))
        (local.set $off (f64.const 0.5235987755982989))
      )
      (else (local.set $u (local.get $t)) (local.set $off (global.get $Z)))
    )
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $p (f64.const 0.058823529411764705))
    (local.set $p (f64.add (f64.const -0.06666666666666667) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.07692307692307693) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.09090909090909091) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.1111111111111111) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.14285714285714285) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.2) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.3333333333333333) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $ang (f64.add (local.get $off) (f64.add (local.get $u) (f64.mul (local.get $u) (f64.mul (local.get $u2) (local.get $p))))))
    (select (f64.sub (global.get $HALF_PI) (local.get $ang)) (local.get $ang) (local.get $swap))
  )

  ;; Decay $n contiguous timers starting at $addr by $dt in place.
  (func $dec_n (param $addr i32) (param $n i32) (param $dt f64)
    (block $d
      (loop $l
        (br_if $d (i32.le_s (local.get $n) (i32.const 0)))
        (f64.store (local.get $addr) (call $cz (f64.max (global.get $Z) (f64.sub (f64.load (local.get $addr)) (local.get $dt)))))
        (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $l)
      )
    )
  )

  ;; Reset neutral aerobatic outputs on slot $base (offsets 184..232, gLoad=1 at 216).
  (func $reset_ab (param $base i32)
    (local $a i32) (local $end i32)
    (local.set $a (i32.add (local.get $base) (i32.const 184)))
    (local.set $end (i32.add (local.get $base) (i32.const 240)))
    (block $d
      (loop $l
        (br_if $d (i32.ge_s (local.get $a) (local.get $end)))
        (f64.store (local.get $a) (global.get $Z))
        (local.set $a (i32.add (local.get $a) (i32.const 8)))
        (br $l)
      )
    )
    (f64.store offset=216 (local.get $base) (global.get $ONE))
  )

  ;; Surge envelope peak * sin(clamp01(rem / tot) * pi/2).
  (func $surge (param $rem f64) (param $tot f64) (param $peak f64) (result f64)
    (if (result f64) (f64.gt (local.get $tot) (global.get $Z))
      (then (f64.mul (local.get $peak) (call $sin_q1 (f64.mul (call $clamp01 (f64.div (local.get $rem) (local.get $tot))) (global.get $HALF_PI)))))
      (else (global.get $Z))
    )
  )

  ;; Award combo event directly on slot $base; kind: 1=canyon-skim, 2=slingshot, 3=barrel-evade, 4=split-s.
  (func $award_combo (param $base i32) (param $prof i32) (param $kind i32)
    (local $chain f64) (local $mult f64) (local $pts f64) (local $score f64) (local $cScore f64)
    (local.set $chain (f64.add (f64.load offset=296 (local.get $base)) (global.get $ONE)))
    (local.set $mult (f64.min (f64.const 8.0) (f64.max (global.get $ONE) (local.get $chain))))
    (f64.store offset=296 (local.get $base) (local.get $chain))
    (f64.store offset=288 (local.get $base) (local.get $mult))
    (local.set $pts (f64.load offset=296 (local.get $prof)))
    (f64.store offset=304 (local.get $base) (local.get $pts))
    (f64.store offset=312 (local.get $base) (local.get $pts))

    (local.set $pts
      (select (f64.const 200.0)
        (select (f64.const 180.0)
          (select (f64.const 150.0) (f64.const 120.0) (i32.eq (local.get $kind) (i32.const 3)))
          (i32.eq (local.get $kind) (i32.const 4)))
        (i32.eq (local.get $kind) (i32.const 2)))
    )
    (local.set $pts (f64.floor (f64.add (f64.mul (local.get $pts) (local.get $mult)) (global.get $HALF))))
    (local.set $score (f64.add (f64.load offset=320 (local.get $base)) (local.get $pts)))
    (local.set $cScore (f64.add (f64.load offset=328 (local.get $base)) (local.get $pts)))
    (f64.store offset=320 (local.get $base) (local.get $score))
    (f64.store offset=328 (local.get $base) (local.get $cScore))
    (f64.store offset=336 (local.get $base) (f64.max (local.get $score) (f64.load offset=336 (local.get $base))))
    (f64.store offset=344 (local.get $base) (f64.max (local.get $cScore) (f64.load offset=344 (local.get $base))))
    (f64.store offset=352 (local.get $base) (f64.max (local.get $mult) (f64.load offset=352 (local.get $base))))
    (f64.store offset=376 (local.get $base) (f64.convert_i32_s (local.get $kind)))
    (if (i32.ge_s (local.get $kind) (i32.const 2))
      (then
        (local.set $prof (i32.add (local.get $base) (i32.add (i32.const 384) (i32.shl (i32.sub (local.get $kind) (i32.const 2)) (i32.const 3)))))
        (f64.store (local.get $prof) (f64.add (f64.load (local.get $prof)) (global.get $ONE)))
      )
    )
  )

  ;; Step one craft maneuver slot at byte offset $base (640, 1152, ...).
  (func $step_slot (export "stepSlot") (param $base i32)
    (local $dt f64) (local $speed f64) (local $altM f64) (local $altAgl f64) (local $rho f64) (local $updraft f64)
    (local $inFlags i32) (local $prof i32) (local $stFlags i32)
    (local $heat f64) (local $energy f64) (local $pulseRem f64) (local $shock f64) (local $slingAct f64)
    (local $abKind i32) (local $overheated i32) (local $depleted i32) (local $boostEff i32) (local $evade i32) (local $skimming i32)
    (local $comboEvent i32) (local $eventFlags i32) (local $splitSExit f64) (local $doneSplitS i32)
    (local $t1 f64) (local $t2 f64) (local $u f64) (local $sinEnv f64) (local $localC f64) (local $mach f64)
    (local $odTier i32) (local $coneAng f64) (local $condAlpha f64) (local $highDrive i32) (local $recThresh f64)

    (if (i32.or (i32.lt_s (local.get $base) (i32.const 640)) (i32.gt_s (i32.add (local.get $base) (i32.const 512)) (i32.const 65536)))
      (then (return))
    )

    ;; Load inputs
    (local.set $dt (f64.load offset=0 (local.get $base)))
    (local.set $speed (f64.load offset=8 (local.get $base)))
    (local.set $altM (f64.load offset=16 (local.get $base)))
    (local.set $altAgl (f64.load offset=24 (local.get $base)))
    (local.set $rho (f64.load offset=32 (local.get $base)))
    (local.set $updraft (f64.load offset=40 (local.get $base)))
    (local.set $inFlags (i32.trunc_sat_f64_s (f64.load offset=48 (local.get $base))))
    (local.set $prof (select (i32.const 304) (i32.const 0) (i32.and (local.get $inFlags) (i32.const 16))))

    ;; Load core hot state
    (local.set $heat (f64.load offset=72 (local.get $base)))
    (local.set $energy (f64.load offset=80 (local.get $base)))
    (local.set $pulseRem (f64.load offset=96 (local.get $base)))
    (local.set $abKind (i32.trunc_sat_f64_s (f64.load offset=152 (local.get $base))))
    (local.set $slingAct (f64.load offset=240 (local.get $base)))
    (local.set $shock (f64.load offset=408 (local.get $base)))
    (local.set $stFlags (i32.trunc_sat_f64_s (f64.load offset=416 (local.get $base))))

    (local.set $overheated (i32.and (local.get $stFlags) (i32.const 1)))
    (local.set $depleted (i32.and (i32.shr_u (local.get $stFlags) (i32.const 1)) (i32.const 1)))
    (local.set $boostEff (i32.and (i32.shr_u (local.get $stFlags) (i32.const 2)) (i32.const 1)))
    (local.set $evade (i32.and (i32.shr_u (local.get $stFlags) (i32.const 3)) (i32.const 1)))
    (local.set $skimming (i32.and (i32.shr_u (local.get $stFlags) (i32.const 4)) (i32.const 1)))
    (local.set $recThresh (f64.load offset=112 (local.get $prof)))
    (local.set $comboEvent (i32.const -1))

    (if (f64.gt (local.get $dt) (global.get $Z))
      (then
        ;; 1. Decay timers, cooldowns, shockwave pulse & combo expiry
        (if (i32.eqz (i32.and (local.get $inFlags) (i32.const 4)))
          (then
            (f64.store offset=64 (local.get $base) (f64.add (f64.load offset=64 (local.get $base)) (local.get $dt)))
            (call $dec_n (i32.add (local.get $base) (i32.const 120)) (i32.const 2) (local.get $dt))
            (call $dec_n (i32.add (local.get $base) (i32.const 264)) (i32.const 3) (local.get $dt))
            (if (f64.gt (local.get $shock) (global.get $Z))
              (then
                (local.set $t1 (f64.mul (local.get $shock) (call $exp_neg (f64.mul (f64.const -3.2) (local.get $dt)))))
                (local.set $shock (select (global.get $Z) (local.get $t1) (f64.lt (local.get $t1) (f64.const 1e-4))))
              )
            )
            (if (f64.gt (f64.load offset=304 (local.get $base)) (global.get $Z))
              (then
                (call $dec_n (i32.add (local.get $base) (i32.const 304)) (i32.const 1) (local.get $dt))
                (if (f64.eq (f64.load offset=304 (local.get $base)) (global.get $Z))
                  (then
                    (f64.store offset=296 (local.get $base) (global.get $Z))
                    (f64.store offset=288 (local.get $base) (global.get $ONE))
                    (f64.store offset=328 (local.get $base) (global.get $Z))
                  )
                )
              )
            )
          )
        )

        ;; 3. Sustained boost capacitor drain & thermal load / cooling
        (if (f64.ge (local.get $energy) (f64.load offset=72 (local.get $prof))) (then (local.set $depleted (i32.const 0))))
        (local.set $boostEff
          (i32.and (i32.ne (i32.and (local.get $inFlags) (i32.const 1)) (i32.const 0))
            (i32.and (i32.eqz (local.get $overheated)) (i32.and (i32.eqz (local.get $depleted)) (f64.gt (local.get $energy) (global.get $Z)))))
        )
        (local.set $t1 (call $clamp01 (f64.div (local.get $rho) (global.get $C025))))
        (local.set $t2 (call $clamp01 (f64.div (local.get $altM) (f64.const 11000.0))))
        (if (local.get $boostEff)
          (then
            (local.set $energy
              (call $clamp01 (f64.sub (local.get $energy) (f64.mul (f64.mul (f64.load offset=64 (local.get $prof)) (select (f64.const 0.65) (global.get $ONE) (f64.lt (local.get $rho) (f64.const 0.05)))) (local.get $dt))))
            )
            (f64.store offset=128 (local.get $base) (f64.load offset=128 (local.get $prof)))
            (if (f64.le (local.get $energy) (global.get $Z)) (then (local.set $energy (global.get $Z)) (local.set $depleted (i32.const 1))))
            (local.set $heat
              (call $clamp01
                (f64.add (local.get $heat) (f64.mul (f64.mul (f64.load offset=56 (local.get $prof)) (f64.sub (global.get $ONE) (f64.mul (f64.mul (local.get $t2) (local.get $t1)) (global.get $C022)))) (local.get $dt)))
              )
            )
            (if (f64.ge (local.get $heat) (global.get $ONE))
              (then
                (local.set $heat (global.get $ONE))
                (local.set $overheated (i32.const 1))
                (local.set $pulseRem (global.get $Z))
                (f64.store offset=104 (local.get $base) (global.get $Z))
                (local.set $boostEff (i32.const 0))
              )
            )
          )
          (else
            (local.set $sinEnv (f64.load offset=96 (local.get $prof)))
            (local.set $localC (f64.mul (f64.load offset=88 (local.get $prof)) (local.get $t2)))
            (local.set $u (f64.add (local.get $sinEnv) (f64.mul (f64.add (f64.sub (f64.load offset=80 (local.get $prof)) (local.get $sinEnv)) (local.get $localC)) (local.get $t1))))
            (if (local.get $overheated)
              (then (local.set $u (f64.add (f64.max (local.get $u) (f64.load offset=104 (local.get $prof))) (f64.mul (f64.mul (global.get $C035) (local.get $localC)) (local.get $t1)))))
            )
            (local.set $heat (call $clamp01 (f64.sub (local.get $heat) (f64.mul (call $cz (local.get $u)) (local.get $dt)))))
            (if (f64.le (local.get $heat) (local.get $recThresh)) (then (local.set $overheated (i32.const 0))))
            (if (i32.and (f64.le (f64.load offset=128 (local.get $base)) (global.get $Z)) (f64.le (local.get $pulseRem) (global.get $Z)))
              (then
                (local.set $energy (call $clamp01 (f64.add (local.get $energy) (f64.mul (f64.load offset=120 (local.get $prof)) (local.get $dt)))))
                (if (f64.ge (local.get $energy) (f64.load offset=72 (local.get $prof))) (then (local.set $depleted (i32.const 0))))
              )
            )
          )
        )

        ;; 4. Advance boost-pulse surge window
        (if (f64.gt (local.get $pulseRem) (global.get $Z))
          (then
            (local.set $pulseRem (call $cz (f64.max (global.get $Z) (f64.sub (local.get $pulseRem) (local.get $dt)))))
            (if (f64.eq (local.get $pulseRem) (global.get $Z))
              (then (f64.store offset=104 (local.get $base) (global.get $Z)) (f64.store offset=112 (local.get $base) (global.get $Z)))
            )
          )
        )

        ;; 5. Thermal Slingshot ignition
        (local.set $u (f64.load offset=240 (local.get $prof)))
        (if (i32.and (i32.or (local.get $boostEff) (f64.gt (local.get $pulseRem) (global.get $Z)))
              (i32.and (f64.gt (local.get $rho) (f64.const 0.05))
                (i32.and (f64.ge (local.get $updraft) (local.get $u))
                  (f64.le (f64.load offset=280 (local.get $base)) (global.get $Z)))))
          (then
            (local.set $t1 (call $clamp (f64.div (local.get $updraft) (f64.mul (local.get $u) (f64.const 2.0))) (f64.const 0.75) (f64.const 1.5)))
            (local.set $energy (call $clamp01 (f64.add (local.get $energy) (f64.mul (f64.load offset=256 (local.get $prof)) (local.get $t1)))))
            (local.set $depleted (i32.const 0))
            (local.set $heat (call $clamp01 (f64.sub (local.get $heat) (f64.load offset=264 (local.get $prof)))))
            (if (f64.le (local.get $heat) (local.get $recThresh)) (then (local.set $overheated (i32.const 0))))
            (local.set $slingAct (f64.load offset=280 (local.get $prof)))
            (f64.store offset=248 (local.get $base) (local.get $slingAct))
            (f64.store offset=256 (local.get $base) (f64.mul (f64.load offset=272 (local.get $prof)) (local.get $t1)))
            (f64.store offset=280 (local.get $base) (f64.load offset=248 (local.get $prof)))
            (local.set $shock (f64.max (local.get $shock) (global.get $C085)))
            (if (i32.eqz (local.get $abKind))
              (then
                (local.set $abKind (i32.const 3))
                (f64.store offset=168 (local.get $base) (global.get $Z))
                (f64.store offset=176 (local.get $base) (local.get $slingAct))
              )
            )
            (local.set $eventFlags (i32.or (local.get $eventFlags) (i32.const 1)))
            (call $award_combo (local.get $base) (local.get $prof) (i32.const 2))
            (local.set $comboEvent (i32.const 2))
          )
        )

        ;; 6. Advance Thermal Slingshot timer
        (if (f64.gt (local.get $slingAct) (global.get $Z))
          (then
            (local.set $slingAct (f64.max (global.get $Z) (f64.sub (local.get $slingAct) (local.get $dt))))
            (if (f64.eq (local.get $slingAct) (global.get $Z))
              (then
                (f64.store offset=256 (local.get $base) (global.get $Z))
                (f64.store offset=248 (local.get $base) (global.get $Z))
                (if (i32.eq (local.get $abKind) (i32.const 3))
                  (then (local.set $abKind (i32.const 0)) (f64.store offset=168 (local.get $base) (global.get $Z)) (f64.store offset=176 (local.get $base) (global.get $Z)))
                )
              )
            )
          )
        )

        ;; 7. Advance active aerobatic maneuver
        (if (i32.or (i32.eq (local.get $abKind) (i32.const 1)) (i32.eq (local.get $abKind) (i32.const 2)))
          (then
            (local.set $t2 (f64.add (f64.load offset=168 (local.get $base)) (local.get $dt)))
            (f64.store offset=168 (local.get $base) (local.get $t2))
            (local.set $t1 (f64.max (global.get $EPS) (f64.load offset=176 (local.get $base))))
            (call $reset_ab (local.get $base))
            (local.set $evade (i32.const 0))
            (if (f64.ge (local.get $t2) (local.get $t1))
              (then
                (if (i32.eq (local.get $abKind) (i32.const 1))
                  (then
                    (if (f64.ge (local.get $speed) (f64.const 20.0))
                      (then (call $award_combo (local.get $base) (local.get $prof) (i32.const 3)) (local.set $comboEvent (i32.const 3)))
                    )
                  )
                  (else
                    (local.set $splitSExit (f64.load offset=232 (local.get $prof)))
                    (local.set $doneSplitS (i32.const 1))
                    (call $award_combo (local.get $base) (local.get $prof) (i32.const 4))
                    (local.set $comboEvent (i32.const 4))
                  )
                )
                (local.set $abKind (select (i32.const 3) (i32.const 0) (f64.gt (local.get $slingAct) (global.get $Z))))
                (f64.store offset=160 (local.get $base) (global.get $Z))
                (f64.store offset=168 (local.get $base) (global.get $Z))
                (f64.store offset=176 (local.get $base) (select (f64.load offset=248 (local.get $base)) (global.get $Z) (f64.gt (local.get $slingAct) (global.get $Z))))
              )
              (else
                (local.set $u (call $clamp01 (f64.div (local.get $t2) (local.get $t1))))
                (local.set $sinEnv (call $sin_2pi (f64.mul (local.get $u) (global.get $HALF))))
                (if (i32.eq (local.get $abKind) (i32.const 1))
                  (then
                    (local.set $t2 (select (f64.const -1.0) (global.get $ONE) (f64.lt (f64.load offset=160 (local.get $base)) (global.get $Z))))
                    (f64.store offset=192 (local.get $base) (call $cz (f64.mul (f64.mul (local.get $t2) (global.get $TWO_PI)) (f64.sub (local.get $u) (f64.div (call $sin_2pi (local.get $u)) (global.get $TWO_PI))))))
                    (f64.store offset=184 (local.get $base) (call $cz (f64.mul (f64.mul (local.get $t2) (f64.div (global.get $TWO_PI) (local.get $t1))) (f64.sub (global.get $ONE) (call $cos_2pi (local.get $u))))))
                    (local.set $evade (i32.and (f64.ge (local.get $u) (f64.load offset=160 (local.get $prof))) (f64.le (local.get $u) (f64.load offset=168 (local.get $prof)))))
                    (f64.store offset=224 (local.get $base) (f64.mul (f64.load offset=176 (local.get $prof)) (local.get $sinEnv)))
                    (f64.store offset=232 (local.get $base) (call $cz (f64.mul (f64.mul (local.get $t2) (f64.load offset=184 (local.get $prof))) (local.get $sinEnv))))
                    (f64.store offset=216 (local.get $base) (f64.add (global.get $ONE) (f64.mul (f64.const 1.4) (local.get $sinEnv))))
                  )
                  (else
                    (f64.store offset=192 (local.get $base) (f64.mul (global.get $PI) (call $smoothstep (global.get $Z) (global.get $C022) (local.get $u))))
                    (if (f64.lt (local.get $u) (global.get $C022))
                      (then (f64.store offset=184 (local.get $base) (call $ss_rate (f64.div (local.get $u) (global.get $C022)) (global.get $C022) (local.get $t1))))
                    )
                    (local.set $t2 (call $clamp01 (f64.div (f64.sub (local.get $u) (f64.const 0.15)) (f64.const 0.7999999999999999))))
                    (f64.store offset=208 (local.get $base) (call $smoothstep (global.get $Z) (global.get $ONE) (local.get $t2)))
                    (if (i32.and (f64.ge (local.get $u) (f64.const 0.15)) (f64.le (local.get $u) (f64.const 0.95)))
                      (then (f64.store offset=200 (local.get $base) (call $ss_rate (local.get $t2) (f64.const 0.7999999999999999) (local.get $t1))))
                    )
                    (f64.store offset=216 (local.get $base) (f64.add (global.get $ONE) (f64.mul (f64.sub (f64.load offset=216 (local.get $prof)) (global.get $ONE)) (local.get $sinEnv))))
                  )
                )
              )
            )
          )
          (else (call $reset_ab (local.get $base)) (local.set $evade (i32.const 0)))
        )

        ;; 8. Canyon-skim combo progression
        (local.set $skimming (i32.and (f64.gt (local.get $altAgl) (global.get $Z)) (i32.and (f64.lt (local.get $altAgl) (f64.const 35.0)) (f64.gt (local.get $speed) (f64.const 90.0)))))
        (if (local.get $skimming)
          (then
            (f64.store offset=360 (local.get $base) (f64.add (f64.load offset=360 (local.get $base)) (local.get $dt)))
            (local.set $t2 (f64.add (f64.load offset=368 (local.get $base)) (local.get $dt)))
            (local.set $t1 (f64.load offset=288 (local.get $prof)))
            (block $skDone
              (loop $skLp
                (br_if $skDone (f64.lt (local.get $t2) (local.get $t1)))
                (local.set $t2 (call $cz (f64.sub (local.get $t2) (local.get $t1))))
                (call $award_combo (local.get $base) (local.get $prof) (i32.const 1))
                (local.set $comboEvent (i32.const 1))
                (br $skLp)
              )
            )
            (f64.store offset=368 (local.get $base) (local.get $t2))
          )
          (else (f64.store offset=360 (local.get $base) (global.get $Z)) (f64.store offset=368 (local.get $base) (global.get $Z)))
        )
      )
    )

    ;; 9. Combine overdrive surge speed, Mach crossing, overdrive tier & sonic-cone telemetry
    (f64.store offset=432 (local.get $base)
      (f64.add
        (f64.add
          (call $surge (local.get $pulseRem) (f64.load offset=112 (local.get $base)) (f64.load offset=104 (local.get $base)))
          (call $surge (local.get $slingAct) (f64.load offset=248 (local.get $base)) (f64.load offset=256 (local.get $base)))
        )
        (local.get $splitSExit)
      )
    )

    (local.set $highDrive (i32.or (local.get $boostEff) (i32.or (f64.gt (local.get $pulseRem) (global.get $Z)) (f64.gt (local.get $slingAct) (global.get $Z)))))
    (f64.store offset=424 (local.get $base)
      (f64.add
        (select (f64.load offset=8 (local.get $prof)) (global.get $ONE) (local.get $highDrive))
        (select (f64.mul (f64.sub (f64.load offset=288 (local.get $base)) (global.get $ONE)) (global.get $C002)) (global.get $Z) (i32.or (local.get $highDrive) (local.get $skimming)))
      )
    )

    ;; Local speed of sound & Mach ratio
    (local.set $localC
      (f64.max (f64.const 295.07)
        (f64.mul (f64.const 340.3) (f64.sqrt (f64.div (f64.max (f64.const 216.65) (f64.sub (f64.const 288.15) (f64.mul (f64.const 0.0065) (local.get $altM)))) (f64.const 288.15))))
      )
    )
    (local.set $mach (f64.div (local.get $speed) (local.get $localC)))
    (if (f64.gt (local.get $dt) (global.get $Z))
      (then
        (if (i32.and (f64.gt (local.get $rho) (global.get $C002))
              (i32.and (f64.lt (f64.load offset=144 (local.get $base)) (global.get $ONE)) (f64.ge (local.get $mach) (global.get $ONE))))
          (then
            (local.set $eventFlags (i32.or (local.get $eventFlags) (i32.const 2)))
            (local.set $shock (f64.max (local.get $shock) (f64.const 0.95)))
          )
        )
        (f64.store offset=144 (local.get $base) (local.get $mach))
      )
    )

    ;; Overdrive tier
    (local.set $t1 (f64.load offset=0 (local.get $prof)))
    (if (i32.or (f64.gt (local.get $pulseRem) (global.get $Z)) (i32.or (f64.gt (local.get $slingAct) (global.get $Z)) (i32.and (local.get $boostEff) (f64.ge (local.get $mach) (f64.const 1.8)))))
      (then (local.set $odTier (i32.const 3)))
      (else
        (if (i32.or
              (i32.and (local.get $boostEff)
                (i32.or (f64.ge (local.get $mach) (f64.const 0.95))
                  (i32.or (f64.ge (local.get $speed) (f64.mul (local.get $t1) (f64.const 1.05)))
                    (f64.ge (f64.load offset=288 (local.get $base)) (f64.const 4.0)))))
              (f64.ge (local.get $mach) (global.get $ONE)))
          (then (local.set $odTier (i32.const 2)))
          (else
            (if (i32.or (local.get $boostEff) (f64.ge (local.get $speed) (f64.mul (local.get $t1) (f64.const 0.7))))
              (then (local.set $odTier (i32.const 1)))
            )
          )
        )
      )
    )

    ;; Sonic cone telemetry
    (if (i32.and (f64.gt (local.get $rho) (global.get $C002)) (f64.ge (local.get $mach) (global.get $C085)))
      (then
        (local.set $coneAng (call $asin_unit (call $clamp (f64.div (global.get $ONE) (f64.max (local.get $mach) (global.get $EPS))) (global.get $C022) (f64.const 0.82))))
        (local.set $condAlpha
          (call $clamp01
            (f64.mul
              (f64.add
                (f64.mul (f64.mul (call $smoothstep (global.get $C085) (f64.const 1.02) (local.get $mach)) (f64.sub (global.get $ONE) (f64.mul (f64.const 0.55) (call $smoothstep (f64.const 2.2) (f64.const 4.5) (local.get $mach))))) (global.get $C085))
                (f64.mul (local.get $shock) (global.get $C035))
              )
              (call $clamp01 (local.get $rho))
            )
          )
        )
      )
    )

    ;; Store core hot state & outputs
    (f64.store offset=72 (local.get $base) (local.get $heat))
    (f64.store offset=80 (local.get $base) (local.get $energy))
    (f64.store offset=88 (local.get $base)
      (if (result f64) (local.get $overheated)
        (then (call $clamp01 (f64.div (f64.sub (global.get $ONE) (local.get $heat)) (f64.max (global.get $EPS) (f64.sub (global.get $ONE) (local.get $recThresh))))))
        (else (global.get $Z))
      )
    )
    (f64.store offset=96 (local.get $base) (local.get $pulseRem))
    (f64.store offset=136 (local.get $base) (f64.convert_i32_s (local.get $odTier)))
    (f64.store offset=152 (local.get $base) (f64.convert_i32_s (local.get $abKind)))
    (f64.store offset=240 (local.get $base) (local.get $slingAct))
    (f64.store offset=408 (local.get $base) (local.get $shock))
    (f64.store offset=416 (local.get $base)
      (f64.convert_i32_s
        (i32.or (local.get $overheated)
          (i32.or (i32.shl (local.get $depleted) (i32.const 1))
            (i32.or (i32.shl (local.get $boostEff) (i32.const 2))
              (i32.or (i32.shl (local.get $evade) (i32.const 3))
                (i32.shl (local.get $skimming) (i32.const 4))))))
      )
    )

    (if (i32.ne (i32.and (local.get $inFlags) (i32.const 2)) (i32.const 0))
      (then
        (f64.store offset=440 (local.get $base) (call $clamp (f64.mul (f64.load offset=184 (local.get $base)) (global.get $C002)) (f64.const -0.35) (global.get $C035)))
        (f64.store offset=448 (local.get $base) (call $clamp (f64.mul (f64.load offset=192 (local.get $base)) (global.get $C002)) (f64.const -0.055) (f64.const 0.055)))
      )
      (else
        (f64.store offset=440 (local.get $base) (f64.load offset=184 (local.get $base)))
        (f64.store offset=448 (local.get $base) (f64.load offset=192 (local.get $base)))
      )
    )
    (f64.store offset=456 (local.get $base) (select (global.get $ONE) (f64.load offset=208 (local.get $base)) (local.get $doneSplitS)))
    (f64.store offset=464 (local.get $base) (local.get $mach))
    (f64.store offset=472 (local.get $base) (local.get $coneAng))
    (f64.store offset=480 (local.get $base) (local.get $condAlpha))
    (f64.store offset=488 (local.get $base) (local.get $localC))
    (f64.store offset=496 (local.get $base) (f64.convert_i32_s (local.get $comboEvent)))
    (f64.store offset=504 (local.get $base) (f64.convert_i32_s (local.get $eventFlags)))
  )

  ;; Step $count contiguous maneuver slots starting at byte 640 (clamped to [0, 126]).
  (func (export "stepBatch") (param $count i32)
    (local $i i32) (local $n i32)
    (local.set $n (local.get $count))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $n) (i32.const 126)) (then (local.set $n (i32.const 126))))
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (call $step_slot (i32.add (i32.const 640) (i32.mul (local.get $i) (i32.const 512))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
  )
)
