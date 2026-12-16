;; Pure hand-written zero-import WebAssembly RK4 rotating-frame ballistic Coriolis hop solver
;; (packages/sim/src/coriolis-hops/wasm/coriolis-hops-kernel.wat, Refs #173).
;; Static 1-page (65,536 B) linear memory, zero memory.grow, zero imports, strictly <= 4,096 B.
;;
;; Memory layout (all 8-byte aligned f64):
;;   [0..127]      16 x f64 result block:
;;                   0:  landed (0.0 | 1.0)
;;                   8:  weightlessEscape (0.0 | 1.0)
;;                   16: airtimeS
;;                   24: apexHeightM
;;                   32: rangeSM (dsTotal)
;;                   40: rangeUM (duTotal)
;;                   48: finalH
;;                   56: finalVs
;;                   64: finalVh
;;                   72: launchGRatio
;;                   80: apexGRatio
;;                   88: minGRatio
;;                   96: maxGRatio
;;                   104: angularMomentumDriftRel
;;                   112: horizontalRangeM (overflow-safe hypot2)
;;                   120: landingSpeedMps (overflow-safe hypot3)
;;   [128..16511]  up to 256 trajectory samples (64 B each = 8 x f64):
;;                   +0:  timeS
;;                   +8:  deltaSM
;;                   +16: deltaUM
;;                   +24: heightM
;;                   +32: velSMps
;;                   +40: velUMps
;;                   +48: velHMps
;;                   +56: gRatio

(module
  (memory (export "memory") 1 1)

  ;; Register-resident v128 RK4 step outputs: $g_dsh = [ds, dh], $g_dvsh = [dvs, dvh].
  (global $g_dsh (mut v128) (v128.const f64x2 0.0 0.0))
  (global $g_dvsh (mut v128) (v128.const f64x2 0.0 0.0))

  ;; NaN-safe clamp: maps NaN -> lo, otherwise clamps v to [lo, hi].
  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (local.get $v) (local.get $v))
      (then (return (local.get $lo)))
    )
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (local.get $v)
  )

  ;; Clamps radial distance from spin axis to >= CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M (10.0 m).
  (func $r_eff (param $r f64) (param $h f64) (result f64)
    (local $d f64)
    (local.set $d (f64.sub (local.get $r) (local.get $h)))
    (if (result f64) (f64.gt (local.get $d) (f64.const 10.0))
      (then (local.get $d))
      (else (f64.const 10.0))
    )
  )

  ;; Overflow-safe 2D Euclidean norm using native hardware f64.sqrt.
  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $bx f64)
    (local $m f64)
    (local $ra f64)
    (local $rb f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $bx (f64.abs (local.get $b)))
    (local.set $m
      (if (result f64) (f64.ge (local.get $ax) (local.get $bx))
        (then (local.get $ax))
        (else (local.get $bx))
      )
    )
    (if (f64.eq (local.get $m) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ra (f64.div (local.get $ax) (local.get $m)))
    (local.set $rb (f64.div (local.get $bx) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.mul (local.get $ra) (local.get $ra))
          (f64.mul (local.get $rb) (local.get $rb))
        )
      )
    )
  )

  ;; Overflow-safe 3D Euclidean norm using native hardware f64.sqrt.
  (func $hypot3 (param $a f64) (param $b f64) (param $c f64) (result f64)
    (local $ax f64)
    (local $bx f64)
    (local $cx f64)
    (local $m f64)
    (local $ra f64)
    (local $rb f64)
    (local $rc f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $bx (f64.abs (local.get $b)))
    (local.set $cx (f64.abs (local.get $c)))
    (local.set $m
      (if (result f64) (f64.ge (local.get $ax) (local.get $bx))
        (then (local.get $ax))
        (else (local.get $bx))
      )
    )
    (if (f64.gt (local.get $cx) (local.get $m))
      (then (local.set $m (local.get $cx)))
    )
    (if (f64.eq (local.get $m) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ra (f64.div (local.get $ax) (local.get $m)))
    (local.set $rb (f64.div (local.get $bx) (local.get $m)))
    (local.set $rc (f64.div (local.get $cx) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.add
            (f64.mul (local.get $ra) (local.get $ra))
            (f64.mul (local.get $rb) (local.get $rb))
          )
          (f64.mul (local.get $rc) (local.get $rc))
        )
      )
    )
  )

  ;; Advances (h, vs, vh) by one exact 4th-order Runge-Kutta step in the rotating cylinder frame
  ;; using paired f64x2 SIMD state integration and derivative accumulation.
  (func $rk4_step
    (param $r f64)
    (param $omega f64)
    (param $h f64)
    (param $vs f64)
    (param $vh f64)
    (param $dt f64)
    (local $twoOmega f64)
    (local $halfDt2 v128)
    (local $dt2 v128)
    (local $two2 v128)
    (local $sixth2 v128)
    (local $v0 v128)
    (local $r1 f64) (local $vt1 f64) (local $k1A v128) (local $k1B v128)
    (local $v2 v128) (local $h2 f64) (local $vs2 f64) (local $vh2 f64) (local $r2 f64) (local $vt2 f64) (local $k2A v128) (local $k2B v128)
    (local $v3 v128) (local $h3 f64) (local $vs3 f64) (local $vh3 f64) (local $r3 f64) (local $vt3 f64) (local $k3A v128) (local $k3B v128)
    (local $v4 v128) (local $h4 f64) (local $vs4 f64) (local $vh4 f64) (local $r4 f64) (local $vt4 f64) (local $k4A v128) (local $k4B v128)

    (local.set $twoOmega (f64.mul (f64.const 2.0) (local.get $omega)))
    (local.set $halfDt2 (f64x2.splat (f64.mul (f64.const 0.5) (local.get $dt))))
    (local.set $dt2 (f64x2.splat (local.get $dt)))
    (local.set $two2 (f64x2.splat (f64.const 2.0)))
    (local.set $v0 (f64x2.replace_lane 1 (f64x2.splat (local.get $vs)) (local.get $vh)))

    ;; Stage 1: kA = [ds, dh], kB = [dvs, dvh]
    (local.set $r1 (call $r_eff (local.get $r) (local.get $h)))
    (local.set $vt1 (f64.add (f64.mul (local.get $omega) (local.get $r1)) (local.get $vs)))
    (local.set $k1A (f64x2.replace_lane 1 (f64x2.splat (f64.mul (local.get $vs) (f64.div (local.get $r) (local.get $r1)))) (local.get $vh)))
    (local.set $k1B
      (f64x2.replace_lane 1
        (f64x2.splat (f64.add (f64.mul (local.get $twoOmega) (local.get $vh)) (f64.div (f64.mul (local.get $vs) (local.get $vh)) (local.get $r1))))
        (f64.neg (f64.div (f64.mul (local.get $vt1) (local.get $vt1)) (local.get $r1)))
      )
    )

    ;; Stage 2
    (local.set $h2 (f64.add (local.get $h) (f64.mul (f64x2.extract_lane 0 (local.get $halfDt2)) (f64x2.extract_lane 1 (local.get $k1A)))))
    (local.set $v2 (f64x2.add (local.get $v0) (f64x2.mul (local.get $halfDt2) (local.get $k1B))))
    (local.set $vs2 (f64x2.extract_lane 0 (local.get $v2)))
    (local.set $vh2 (f64x2.extract_lane 1 (local.get $v2)))
    (local.set $r2 (call $r_eff (local.get $r) (local.get $h2)))
    (local.set $vt2 (f64.add (f64.mul (local.get $omega) (local.get $r2)) (local.get $vs2)))
    (local.set $k2A (f64x2.replace_lane 1 (f64x2.splat (f64.mul (local.get $vs2) (f64.div (local.get $r) (local.get $r2)))) (local.get $vh2)))
    (local.set $k2B
      (f64x2.replace_lane 1
        (f64x2.splat (f64.add (f64.mul (local.get $twoOmega) (local.get $vh2)) (f64.div (f64.mul (local.get $vs2) (local.get $vh2)) (local.get $r2))))
        (f64.neg (f64.div (f64.mul (local.get $vt2) (local.get $vt2)) (local.get $r2)))
      )
    )

    ;; Stage 3
    (local.set $h3 (f64.add (local.get $h) (f64.mul (f64x2.extract_lane 0 (local.get $halfDt2)) (f64x2.extract_lane 1 (local.get $k2A)))))
    (local.set $v3 (f64x2.add (local.get $v0) (f64x2.mul (local.get $halfDt2) (local.get $k2B))))
    (local.set $vs3 (f64x2.extract_lane 0 (local.get $v3)))
    (local.set $vh3 (f64x2.extract_lane 1 (local.get $v3)))
    (local.set $r3 (call $r_eff (local.get $r) (local.get $h3)))
    (local.set $vt3 (f64.add (f64.mul (local.get $omega) (local.get $r3)) (local.get $vs3)))
    (local.set $k3A (f64x2.replace_lane 1 (f64x2.splat (f64.mul (local.get $vs3) (f64.div (local.get $r) (local.get $r3)))) (local.get $vh3)))
    (local.set $k3B
      (f64x2.replace_lane 1
        (f64x2.splat (f64.add (f64.mul (local.get $twoOmega) (local.get $vh3)) (f64.div (f64.mul (local.get $vs3) (local.get $vh3)) (local.get $r3))))
        (f64.neg (f64.div (f64.mul (local.get $vt3) (local.get $vt3)) (local.get $r3)))
      )
    )

    ;; Stage 4
    (local.set $h4 (f64.add (local.get $h) (f64.mul (local.get $dt) (f64x2.extract_lane 1 (local.get $k3A)))))
    (local.set $v4 (f64x2.add (local.get $v0) (f64x2.mul (local.get $dt2) (local.get $k3B))))
    (local.set $vs4 (f64x2.extract_lane 0 (local.get $v4)))
    (local.set $vh4 (f64x2.extract_lane 1 (local.get $v4)))
    (local.set $r4 (call $r_eff (local.get $r) (local.get $h4)))
    (local.set $vt4 (f64.add (f64.mul (local.get $omega) (local.get $r4)) (local.get $vs4)))
    (local.set $k4A (f64x2.replace_lane 1 (f64x2.splat (f64.mul (local.get $vs4) (f64.div (local.get $r) (local.get $r4)))) (local.get $vh4)))
    (local.set $k4B
      (f64x2.replace_lane 1
        (f64x2.splat (f64.add (f64.mul (local.get $twoOmega) (local.get $vh4)) (f64.div (f64.mul (local.get $vs4) (local.get $vh4)) (local.get $r4))))
        (f64.neg (f64.div (f64.mul (local.get $vt4) (local.get $vt4)) (local.get $r4)))
      )
    )

    ;; Combine with exact dt / 6.0 weight in f64x2.
    (local.set $sixth2 (f64x2.splat (f64.div (local.get $dt) (f64.const 6.0))))
    (global.set $g_dsh
      (f64x2.mul
        (local.get $sixth2)
        (f64x2.add
          (f64x2.add (local.get $k1A) (f64x2.mul (local.get $two2) (local.get $k2A)))
          (f64x2.add (f64x2.mul (local.get $two2) (local.get $k3A)) (local.get $k4A))
        )
      )
    )
    (global.set $g_dvsh
      (f64x2.mul
        (local.get $sixth2)
        (f64x2.add
          (f64x2.add (local.get $k1B) (f64x2.mul (local.get $two2) (local.get $k2B)))
          (f64x2.add (f64x2.mul (local.get $two2) (local.get $k3B)) (local.get $k4B))
        )
      )
    )
  )

  ;; Stores one 8-f64 trajectory sample at byte offset 128 + idx * 64 (bounds-checked [0..255]).
  (func $write_sample
    (param $idx i32)
    (param $t f64)
    (param $ds f64)
    (param $du f64)
    (param $h f64)
    (param $vs f64)
    (param $vu f64)
    (param $vh f64)
    (param $gRatio f64)
    (local $addr i32)
    (if (i32.or (i32.lt_s (local.get $idx) (i32.const 0)) (i32.ge_s (local.get $idx) (i32.const 256)))
      (then (return))
    )
    (local.set $addr (i32.add (i32.const 128) (i32.shl (local.get $idx) (i32.const 6))))
    (f64.store offset=0 (local.get $addr) (local.get $t))
    (f64.store offset=8 (local.get $addr) (local.get $ds))
    (f64.store offset=16 (local.get $addr) (local.get $du))
    (f64.store offset=24 (local.get $addr) (local.get $h))
    (f64.store offset=32 (local.get $addr) (local.get $vs))
    (f64.store offset=40 (local.get $addr) (local.get $vu))
    (f64.store offset=48 (local.get $addr) (local.get $vh))
    (f64.store offset=56 (local.get $addr) (local.get $gRatio))
  )

  ;; Full RK4 ballistic Coriolis hop solver with exact apex probe & secant touchdown refinement.
  ;; Returns recorded sample count (0..256) and writes 16 f64 results at byte offset 0.
  (func (export "solve_hop")
    (param $radiusM f64)
    (param $g0 f64)
    (param $startH f64)
    (param $velSMps f64)
    (param $velUMps f64)
    (param $velHMps f64)
    (param $groundH f64)
    (param $maxTimeS f64)
    (param $dt f64)
    (param $maxSteps i32)
    (param $recordSamples i32)
    (result i32)

    (local $vSpin f64)
    (local $omega f64)
    (local $h f64)
    (local $vs f64)
    (local $vh f64)
    (local $dsTotal f64)
    (local $duTotal f64)
    (local $t f64)
    (local $r0 f64)
    (local $vt0 f64)
    (local $launchL f64)
    (local $launchGRatio f64)
    (local $apexHeightM f64)
    (local $apexGRatio f64)
    (local $minGRatio f64)
    (local $maxGRatio f64)
    (local $landed i32)
    (local $weightlessEscape i32)
    (local $sampleCount i32)
    (local $sampleStride i32)
    (local $recLimit i32)
    (local $step i32)
    (local $stepLimit i32)
    (local $axisCeilingH f64)
    (local $stepDt f64)
    (local $remT f64)
    (local $fullDs f64)
    (local $fullDh f64)
    (local $fullDvs f64)
    (local $fullDvh f64)
    (local $nextH f64)
    (local $nextVs f64)
    (local $nextVh f64)
    (local $apexFrac f64)
    (local $hApex f64)
    (local $vsApex f64)
    (local $rApex f64)
    (local $vtApex f64)
    (local $span f64)
    (local $frac f64)
    (local $errH f64)
    (local $slopeH f64)
    (local $hitDt f64)
    (local $rCur f64)
    (local $vtCur f64)
    (local $gCur f64)
    (local $rEnd f64)
    (local $vtEnd f64)
    (local $endL f64)
    (local $endGRatio f64)
    (local $denomL f64)
    (local $absLaunchL f64)
    (local $driftRel f64)

    ;; Clamp integer bounds defensively for direct WASM callers.
    (local.set $stepLimit (local.get $maxSteps))
    (if (i32.lt_s (local.get $stepLimit) (i32.const 0))
      (then (local.set $stepLimit (i32.const 0)))
    )
    (if (i32.gt_s (local.get $stepLimit) (i32.const 4096))
      (then (local.set $stepLimit (i32.const 4096)))
    )
    (local.set $recLimit (local.get $recordSamples))
    (if (i32.lt_s (local.get $recLimit) (i32.const 0))
      (then (local.set $recLimit (i32.const 0)))
    )
    (if (i32.gt_s (local.get $recLimit) (i32.const 256))
      (then (local.set $recLimit (i32.const 256)))
    )

    ;; Exact native hardware f64.sqrt for spin speed and angular velocity.
    (local.set $vSpin (f64.sqrt (f64.mul (local.get $g0) (local.get $radiusM))))
    (local.set $omega (f64.div (local.get $vSpin) (local.get $radiusM)))

    (local.set $h (local.get $startH))
    (local.set $vs (local.get $velSMps))
    (local.set $vh (local.get $velHMps))
    (local.set $dsTotal (f64.const 0.0))
    (local.set $duTotal (f64.const 0.0))
    (local.set $t (f64.const 0.0))

    (local.set $r0 (call $r_eff (local.get $radiusM) (local.get $h)))
    (local.set $vt0 (f64.add (f64.mul (local.get $omega) (local.get $r0)) (local.get $vs)))
    (local.set $launchL (f64.mul (local.get $r0) (local.get $vt0)))
    (local.set $launchGRatio
      (f64.div
        (f64.mul (local.get $vt0) (local.get $vt0))
        (f64.mul (local.get $r0) (local.get $g0))
      )
    )

    (local.set $apexHeightM (local.get $h))
    (local.set $apexGRatio (local.get $launchGRatio))
    (local.set $minGRatio (local.get $launchGRatio))
    (local.set $maxGRatio (local.get $launchGRatio))
    (local.set $landed (i32.const 0))
    (local.set $weightlessEscape (i32.const 0))
    (local.set $sampleCount (i32.const 0))

    (if (i32.gt_s (local.get $recLimit) (i32.const 0))
      (then
        (call $write_sample
          (i32.const 0)
          (f64.const 0.0)
          (f64.const 0.0)
          (f64.const 0.0)
          (local.get $h)
          (local.get $vs)
          (local.get $velUMps)
          (local.get $vh)
          (local.get $launchGRatio)
        )
        (local.set $sampleCount (i32.const 1))
      )
    )

    ;; Immediate landing when already on/below datum with non-positive upward speed.
    (if
      (i32.and
        (f64.le (local.get $vh) (f64.const 0.0))
        (f64.le (local.get $h) (local.get $groundH))
      )
      (then
        (local.set $landed (i32.const 1))
      )
      (else
        (local.set $axisCeilingH (f64.sub (local.get $radiusM) (f64.const 10.0)))
        (local.set $sampleStride (i32.const 1))
        (if (i32.gt_s (local.get $recLimit) (i32.const 1))
          (then
            (local.set $sampleStride (i32.div_s (i32.const 64) (local.get $recLimit)))
            (if (i32.lt_s (local.get $sampleStride) (i32.const 1))
              (then (local.set $sampleStride (i32.const 1)))
            )
          )
        )
        (local.set $step (i32.const 0))

        (block $loop_exit
          (loop $loop_body
            (br_if $loop_exit
              (i32.or
                (i32.ge_s (local.get $step) (local.get $stepLimit))
                (f64.ge (local.get $t) (local.get $maxTimeS))
              )
            )
            (local.set $step (i32.add (local.get $step) (i32.const 1)))

            (local.set $remT (f64.sub (local.get $maxTimeS) (local.get $t)))
            (local.set $stepDt
              (if (result f64) (f64.le (local.get $dt) (local.get $remT))
                (then (local.get $dt))
                (else (local.get $remT))
              )
            )

            (call $rk4_step
              (local.get $radiusM)
              (local.get $omega)
              (local.get $h)
              (local.get $vs)
              (local.get $vh)
              (local.get $stepDt)
            )
            (local.set $fullDs (f64x2.extract_lane 0 (global.get $g_dsh)))
            (local.set $fullDh (f64x2.extract_lane 1 (global.get $g_dsh)))
            (local.set $fullDvs (f64x2.extract_lane 0 (global.get $g_dvsh)))
            (local.set $fullDvh (f64x2.extract_lane 1 (global.get $g_dvsh)))

            (local.set $nextH (f64.add (local.get $h) (local.get $fullDh)))
            (local.set $nextVs (f64.add (local.get $vs) (local.get $fullDvs)))
            (local.set $nextVh (f64.add (local.get $vh) (local.get $fullDvh)))

            ;; Exact apex detection when radial velocity crosses from + to <= 0.
            (if
              (i32.and
                (f64.gt (local.get $vh) (f64.const 0.0))
                (f64.le (local.get $nextVh) (f64.const 0.0))
              )
              (then
                (local.set $apexFrac
                  (call $clamp
                    (f64.div (local.get $vh) (f64.sub (local.get $vh) (local.get $nextVh)))
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )
                (call $rk4_step
                  (local.get $radiusM)
                  (local.get $omega)
                  (local.get $h)
                  (local.get $vs)
                  (local.get $vh)
                  (f64.mul (local.get $stepDt) (local.get $apexFrac))
                )
                (local.set $hApex (f64.add (local.get $h) (f64x2.extract_lane 1 (global.get $g_dsh))))
                (local.set $vsApex (f64.add (local.get $vs) (f64x2.extract_lane 0 (global.get $g_dvsh))))
                (local.set $rApex (call $r_eff (local.get $radiusM) (local.get $hApex)))
                (local.set $vtApex
                  (f64.add (f64.mul (local.get $omega) (local.get $rApex)) (local.get $vsApex))
                )
                (if (f64.gt (local.get $hApex) (local.get $apexHeightM))
                  (then
                    (local.set $apexHeightM (local.get $hApex))
                    (local.set $apexGRatio
                      (f64.div
                        (f64.mul (local.get $vtApex) (local.get $vtApex))
                        (f64.mul (local.get $rApex) (local.get $g0))
                      )
                    )
                  )
                )
              )
            )

            ;; Touchdown bracket with RK4 secant refinement.
            (if
              (i32.and
                (f64.le (local.get $nextH) (local.get $groundH))
                (i32.or
                  (f64.gt (local.get $h) (local.get $groundH))
                  (f64.le (local.get $nextVh) (f64.const 0.0))
                )
              )
              (then
                (local.set $span (f64.sub (local.get $h) (local.get $nextH)))
                (local.set $frac
                  (if (result f64) (f64.gt (local.get $span) (f64.const 1e-9))
                    (then
                      (call $clamp
                        (f64.div (f64.sub (local.get $h) (local.get $groundH)) (local.get $span))
                        (f64.const 0.0)
                        (f64.const 1.0)
                      )
                    )
                    (else (f64.const 1.0))
                  )
                )
                (call $rk4_step
                  (local.get $radiusM)
                  (local.get $omega)
                  (local.get $h)
                  (local.get $vs)
                  (local.get $vh)
                  (f64.mul (local.get $stepDt) (local.get $frac))
                )
                (local.set $errH (f64.sub (f64.add (local.get $h) (f64x2.extract_lane 1 (global.get $g_dsh))) (local.get $groundH)))
                (local.set $slopeH (f64.add (local.get $vh) (f64x2.extract_lane 1 (global.get $g_dvsh))))
                (if (f64.gt (f64.abs (local.get $slopeH)) (f64.const 1e-6))
                  (then
                    (local.set $frac
                      (call $clamp
                        (f64.sub
                          (local.get $frac)
                          (f64.div (local.get $errH) (f64.mul (local.get $slopeH) (local.get $stepDt)))
                        )
                        (f64.const 0.0)
                        (f64.const 1.0)
                      )
                    )
                    (call $rk4_step
                      (local.get $radiusM)
                      (local.get $omega)
                      (local.get $h)
                      (local.get $vs)
                      (local.get $vh)
                      (f64.mul (local.get $stepDt) (local.get $frac))
                    )
                  )
                )
                (local.set $hitDt (f64.mul (local.get $stepDt) (local.get $frac)))
                (local.set $t (f64.add (local.get $t) (local.get $hitDt)))
                (local.set $dsTotal (f64.add (local.get $dsTotal) (f64x2.extract_lane 0 (global.get $g_dsh))))
                (local.set $duTotal (f64.add (local.get $duTotal) (f64.mul (local.get $velUMps) (local.get $hitDt))))
                (local.set $h (local.get $groundH))
                (local.set $vs (f64.add (local.get $vs) (f64x2.extract_lane 0 (global.get $g_dvsh))))
                (local.set $vh (f64.add (local.get $vh) (f64x2.extract_lane 1 (global.get $g_dvsh))))
                (local.set $landed (i32.const 1))
                (br $loop_exit)
              )
            )

            ;; Commit full RK4 step.
            (local.set $t (f64.add (local.get $t) (local.get $stepDt)))
            (local.set $dsTotal (f64.add (local.get $dsTotal) (local.get $fullDs)))
            (local.set $duTotal (f64.add (local.get $duTotal) (f64.mul (local.get $velUMps) (local.get $stepDt))))
            (local.set $h (local.get $nextH))
            (local.set $vs (local.get $nextVs))
            (local.set $vh (local.get $nextVh))

            (if (f64.gt (local.get $h) (local.get $apexHeightM))
              (then (local.set $apexHeightM (local.get $h)))
            )

            (local.set $rCur (call $r_eff (local.get $radiusM) (local.get $h)))
            (local.set $vtCur (f64.add (f64.mul (local.get $omega) (local.get $rCur)) (local.get $vs)))
            (local.set $gCur
              (f64.div
                (f64.mul (local.get $vtCur) (local.get $vtCur))
                (f64.mul (local.get $rCur) (local.get $g0))
              )
            )
            (if (f64.lt (local.get $gCur) (local.get $minGRatio))
              (then (local.set $minGRatio (local.get $gCur)))
            )
            (if (f64.gt (local.get $gCur) (local.get $maxGRatio))
              (then (local.set $maxGRatio (local.get $gCur)))
            )

            ;; Optional strided intermediate sample recording.
            (if
              (i32.and
                (i32.and
                  (i32.gt_s (local.get $recLimit) (i32.const 1))
                  (i32.eq (i32.rem_s (local.get $step) (local.get $sampleStride)) (i32.const 0))
                )
                (i32.lt_s (local.get $sampleCount) (i32.sub (local.get $recLimit) (i32.const 1)))
              )
              (then
                (call $write_sample
                  (local.get $sampleCount)
                  (local.get $t)
                  (local.get $dsTotal)
                  (local.get $duTotal)
                  (local.get $h)
                  (local.get $vs)
                  (local.get $velUMps)
                  (local.get $vh)
                  (local.get $gCur)
                )
                (local.set $sampleCount (i32.add (local.get $sampleCount) (i32.const 1)))
              )
            )

            (if (f64.ge (local.get $h) (local.get $axisCeilingH))
              (then
                (local.set $weightlessEscape (i32.const 1))
                (br $loop_exit)
              )
            )

            (br $loop_body)
          )
        )

        (if (i32.eqz (local.get $landed))
          (then (local.set $weightlessEscape (i32.const 1)))
        )
      )
    )

    ;; Final endpoint gravity & angular-momentum conservation drift.
    (local.set $rEnd (call $r_eff (local.get $radiusM) (local.get $h)))
    (local.set $vtEnd (f64.add (f64.mul (local.get $omega) (local.get $rEnd)) (local.get $vs)))
    (local.set $endL (f64.mul (local.get $rEnd) (local.get $vtEnd)))
    (local.set $endGRatio
      (f64.div
        (f64.mul (local.get $vtEnd) (local.get $vtEnd))
        (f64.mul (local.get $rEnd) (local.get $g0))
      )
    )
    (if (f64.lt (local.get $endGRatio) (local.get $minGRatio))
      (then (local.set $minGRatio (local.get $endGRatio)))
    )
    (if (f64.gt (local.get $endGRatio) (local.get $maxGRatio))
      (then (local.set $maxGRatio (local.get $endGRatio)))
    )

    (local.set $absLaunchL (f64.abs (local.get $launchL)))
    (local.set $denomL
      (if (result f64) (f64.gt (local.get $absLaunchL) (f64.const 1.0))
        (then (local.get $absLaunchL))
        (else (f64.const 1.0))
      )
    )
    (local.set $driftRel
      (f64.div (f64.abs (f64.sub (local.get $endL) (local.get $launchL))) (local.get $denomL))
    )

    ;; Final endpoint sample (matches TS: appends final point whenever recordSamples > 0).
    (if (i32.and (i32.gt_s (local.get $recLimit) (i32.const 0)) (i32.lt_s (local.get $sampleCount) (i32.const 256)))
      (then
        (call $write_sample
          (local.get $sampleCount)
          (local.get $t)
          (local.get $dsTotal)
          (local.get $duTotal)
          (local.get $h)
          (local.get $vs)
          (local.get $velUMps)
          (local.get $vh)
          (local.get $endGRatio)
        )
        (local.set $sampleCount (i32.add (local.get $sampleCount) (i32.const 1)))
      )
    )

    ;; Write 16-f64 result block at offset 0.
    (f64.store offset=0 (i32.const 0) (f64.convert_i32_s (local.get $landed)))
    (f64.store offset=8 (i32.const 0) (f64.convert_i32_s (local.get $weightlessEscape)))
    (f64.store offset=16 (i32.const 0) (local.get $t))
    (f64.store offset=24 (i32.const 0) (local.get $apexHeightM))
    (f64.store offset=32 (i32.const 0) (local.get $dsTotal))
    (f64.store offset=40 (i32.const 0) (local.get $duTotal))
    (f64.store offset=48 (i32.const 0) (local.get $h))
    (f64.store offset=56 (i32.const 0) (local.get $vs))
    (f64.store offset=64 (i32.const 0) (local.get $vh))
    (f64.store offset=72 (i32.const 0) (local.get $launchGRatio))
    (f64.store offset=80 (i32.const 0) (local.get $apexGRatio))
    (f64.store offset=88 (i32.const 0) (local.get $minGRatio))
    (f64.store offset=96 (i32.const 0) (local.get $maxGRatio))
    (f64.store offset=104 (i32.const 0) (local.get $driftRel))
    (f64.store offset=112 (i32.const 0) (call $hypot2 (local.get $dsTotal) (local.get $duTotal)))
    (f64.store offset=120 (i32.const 0) (call $hypot3 (local.get $vs) (local.get $velUMps) (local.get $vh)))

    (local.get $sampleCount)
  )
)
