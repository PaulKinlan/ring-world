(module
  ;; Pure deterministic float64 rotating-frame ballistic chord solver & coast RK2 kernel
  ;; for @arcward/sim (packages/sim/src/craft/chord/solver.ts & step.ts).
  ;;
  ;; Zero host imports, strictly <= 4,096 bytes for synchronous compilation everywhere.
  ;; Linear memory ABI (1 x 64 KiB page):
  ;;   0 .. 191  : inputs (f64[0..23])
  ;;   256 .. 383: scalar outputs (f64[32..47])
  ;;   512 .. 2559: 32 arc samples x 64 bytes (8 x f64: ts0, s, u, h, velS, velU, velH, effG)
  (memory (export "mem") 1 1)

  ;; Canonical floorMod(x, m) matching @arcward/core (handles boundary rounding & -0).
  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $m))) (local.get $m))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.const 0.0)))
    )
    (if (f64.ge (local.get $r) (local.get $m))
      (then (local.set $r (f64.const 0.0)))
    )
    (f64.add (local.get $r) (f64.const 0.0))
  )

  ;; Normalises -0.0 to +0.0 without branching.
  (func $pos_zero (param $x f64) (result f64)
    (f64.add (local.get $x) (f64.const 0.0))
  )

  ;; Evaluate (sin(x), cos(x)) via Cody-Waite pi/2 range reduction + minimax Taylor on [-pi/4, pi/4].
  ;; Returns sin(x + q_off * pi/2) so q_off=0 computes sin(x) and q_off=1 computes cos(x).
  (func $sin_shifted (param $x f64) (param $q_off i32) (result f64)
    (local $xa f64)
    (local $n f64)
    (local $r f64)
    (local $r2 f64)
    (local $q i32)
    (local $res f64)

    ;; Fold extreme angles (> 1e6 rad) modulo 2*pi first so i32 truncation never traps.
    (local.set $xa (local.get $x))
    (if (f64.gt (f64.abs (local.get $xa)) (f64.const 1000000.0))
      (then
        (local.set $xa
          (f64.sub
            (local.get $xa)
            (f64.mul
              (f64.nearest (f64.mul (local.get $xa) (f64.const 0.15915494309189535)))
              (f64.const 6.283185307179586)
            )
          )
        )
      )
    )

    ;; Guard NaN / Inf cleanly: return NaN for sin/cos on non-finite input.
    (if (i32.eqz (f64.eq (local.get $xa) (local.get $xa)))
      (then (return (local.get $xa)))
    )

    (local.set $n (f64.nearest (f64.mul (local.get $xa) (f64.const 0.6366197723675814))))
    (local.set $q (i32.add (i32.trunc_f64_s (local.get $n)) (local.get $q_off)))

    ;; Cody-Waite split pi/2: P1 + P2 + P3 where P1, P2 carry trailing zero mantissa bits.
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $xa) (f64.mul (local.get $n) (f64.const 0x1.921fb544p+0)))
          (f64.mul (local.get $n) (f64.const 0x1.0b4611a6p-34))
        )
        (f64.mul (local.get $n) (f64.const 0x1.3198a2e037073p-69))
      )
    )
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))

    (if (i32.and (local.get $q) (i32.const 1))
      (then
        ;; cos(r) polynomial up to r^16 / 16! (< 2e-17 error on [-pi/4, pi/4]).
        (local.set $res
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r2)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const 0.041666666666666664)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const -0.001388888888888889)
                        (f64.mul (local.get $r2)
                          (f64.add (f64.const 0.0000248015873015873)
                            (f64.mul (local.get $r2)
                              (f64.add (f64.const -2.755731922398589e-7)
                                (f64.mul (local.get $r2)
                                  (f64.add (f64.const 2.08767569878681e-9)
                                    (f64.mul (local.get $r2)
                                      (f64.add (f64.const -1.1470745597729725e-11)
                                        (f64.mul (local.get $r2) (f64.const 4.779477332387385e-14))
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
                  )
                )
              )
            )
          )
        )
      )
      (else
        ;; sin(r) polynomial up to r^15 / 15! (< 4.5e-17 error on [-pi/4, pi/4]).
        (local.set $res
          (f64.add (local.get $r)
            (f64.mul (local.get $r)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.16666666666666666)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 0.008333333333333333)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -0.0001984126984126984)
                          (f64.mul (local.get $r2)
                            (f64.add (f64.const 2.755731922398589e-6)
                              (f64.mul (local.get $r2)
                                (f64.add (f64.const -2.505210838544172e-8)
                                  (f64.mul (local.get $r2)
                                    (f64.add (f64.const 1.6059043836821613e-10)
                                      (f64.mul (local.get $r2) (f64.const -7.647163731819816e-13))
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
                )
              )
            )
          )
        )
      )
    )

    (if (i32.and (local.get $q) (i32.const 2))
      (then (local.set $res (f64.neg (local.get $res))))
    )
    (local.get $res)
  )

  ;; Cancellation-free sin(x) - x matching solver.ts verbatim.
  (func $sin_minus_x (param $x f64) (result f64)
    (local $x2 f64)
    (if (f64.lt (f64.abs (local.get $x)) (f64.const 0.001))
      (then
        (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
        (return
          (f64.mul (local.get $x)
            (f64.mul (local.get $x2)
              (f64.add (f64.const -0.16666666666666666)
                (f64.mul (local.get $x2)
                  (f64.sub (f64.const 0.008333333333333333)
                    (f64.div (local.get $x2) (f64.const 5040.0))
                  )
                )
              )
            )
          )
        )
      )
    )
    (f64.sub (call $sin_shifted (local.get $x) (i32.const 0)) (local.get $x))
  )

  ;; Accurate IEEE-754 atan2(y, x) via octant symmetry + pi/6 split (|u| <= tan(pi/12)) + degree-25 Taylor.
  (func $atan2 (param $y f64) (param $x f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $t f64)
    (local $u f64)
    (local $u2 f64)
    (local $off f64)
    (local $ang f64)
    (local $swap i32)

    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (if (i32.and (f64.eq (local.get $ax) (f64.const 0.0)) (f64.eq (local.get $ay) (f64.const 0.0)))
      (then (return (local.get $y)))
    )

    (local.set $swap (f64.gt (local.get $ay) (local.get $ax)))
    (if (local.get $swap)
      (then (local.set $t (f64.div (local.get $ax) (local.get $ay))))
      (else (local.set $t (f64.div (local.get $ay) (local.get $ax))))
    )

    ;; Fold [tan(pi/12), 1] into [-tan(pi/12), +tan(pi/12)] centered at pi/6.
    (if (f64.gt (local.get $t) (f64.const 0.2679491924311227))
      (then
        (local.set $u
          (f64.div
            (f64.sub (f64.mul (local.get $t) (f64.const 1.7320508075688772)) (f64.const 1.0))
            (f64.add (local.get $t) (f64.const 1.7320508075688772))
          )
        )
        (local.set $off (f64.const 0.5235987755982989))
      )
      (else
        (local.set $u (local.get $t))
        (local.set $off (f64.const 0.0))
      )
    )

    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $ang
      (f64.add (local.get $off)
        (f64.add (local.get $u)
          (f64.mul (local.get $u)
            (f64.mul (local.get $u2)
              (f64.add (f64.const -0.3333333333333333)
                (f64.mul (local.get $u2)
                  (f64.add (f64.const 0.2)
                    (f64.mul (local.get $u2)
                      (f64.add (f64.const -0.14285714285714285)
                        (f64.mul (local.get $u2)
                          (f64.add (f64.const 0.1111111111111111)
                            (f64.mul (local.get $u2)
                              (f64.add (f64.const -0.09090909090909091)
                                (f64.mul (local.get $u2)
                                  (f64.add (f64.const 0.07692307692307693)
                                    (f64.mul (local.get $u2)
                                      (f64.add (f64.const -0.06666666666666667)
                                        (f64.mul (local.get $u2)
                                          (f64.add (f64.const 0.058823529411764705)
                                            (f64.mul (local.get $u2)
                                              (f64.add (f64.const -0.05263157894736842)
                                                (f64.mul (local.get $u2)
                                                  (f64.add (f64.const 0.047619047619047616)
                                                    (f64.mul (local.get $u2)
                                                      (f64.add (f64.const -0.043478260869565216)
                                                        (f64.mul (local.get $u2) (f64.const 0.04))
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
              )
            )
          )
        )
      )
    )

    (if (local.get $swap)
      (then (local.set $ang (f64.sub (f64.const 1.5707963267948966) (local.get $ang))))
    )
    (if (f64.lt (local.get $x) (f64.const 0.0))
      (then (local.set $ang (f64.sub (f64.const 3.141592653589793) (local.get $ang))))
    )
    (if (f64.lt (local.get $y) (f64.const 0.0))
      (then (local.set $ang (f64.neg (local.get $ang))))
    )
    (local.get $ang)
  )

  ;; Positive zero normalization in f64x2 (eliminates -0.0 without branches).
  (func $pos_zero2 (param $v v128) (result v128)
    (f64x2.add (local.get $v) (f64x2.splat (f64.const 0.0)))
  )

  ;; Solves analytical ballistic chord and writes [velS, velU, velH, phi, dx, dy, rMin, apexAltM] to out[256..312] using f64x2 SIMD.
  (func $solve_ballistic_internal
    (param $R f64) (param $omega f64) (param $deltaSM f64) (param $deltaUM f64)
    (param $h0 f64) (param $h1 f64) (param $T f64)
    (local $r2 v128) (local $dxy v128) (local $star v128) (local $starSq v128)
    (local $r0 f64) (local $r1 f64) (local $phi f64) (local $halfSin f64)
    (local $dx f64) (local $dy f64) (local $velH f64) (local $velS f64) (local $velU f64)
    (local $d2 f64) (local $tauStar f64) (local $yStar f64)
    (local $rMin f64) (local $hTilde f64) (local $apexAltM f64)

    (local.set $r2 (f64x2.sub (f64x2.splat (local.get $R)) (f64x2.replace_lane 1 (f64x2.splat (local.get $h0)) (local.get $h1))))
    (local.set $r0 (f64x2.extract_lane 0 (local.get $r2)))
    (local.set $r1 (f64x2.extract_lane 1 (local.get $r2)))
    (local.set $phi (f64.add (f64.div (local.get $deltaSM) (local.get $R)) (f64.mul (local.get $omega) (local.get $T))))
    (local.set $halfSin (call $sin_shifted (f64.mul (f64.const 0.5) (local.get $phi)) (i32.const 0)))

    (local.set $dx
      (f64.sub
        (f64.neg (f64.sub (local.get $h1) (local.get $h0)))
        (f64.mul (local.get $r1) (f64.mul (f64.const 2.0) (f64.mul (local.get $halfSin) (local.get $halfSin))))
      )
    )
    (local.set $dy (f64.mul (local.get $r1) (call $sin_shifted (local.get $phi) (i32.const 0))))
    (local.set $dxy (f64x2.replace_lane 1 (f64x2.splat (local.get $dx)) (local.get $dy)))

    (local.set $velH (f64.div (f64.neg (local.get $dx)) (local.get $T)))
    (local.set $velS
      (f64.div
        (f64.add
          (f64.add
            (f64.mul (local.get $r1) (call $sin_minus_x (local.get $phi)))
            (f64.mul (f64.div (local.get $r1) (local.get $R)) (local.get $deltaSM))
          )
          (f64.mul (f64.mul (local.get $omega) (local.get $T)) (f64.sub (local.get $h0) (local.get $h1)))
        )
        (local.get $T)
      )
    )
    (local.set $velU (f64.div (local.get $deltaUM) (local.get $T)))

    (local.set $starSq (f64x2.mul (local.get $dxy) (local.get $dxy)))
    (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $starSq)) (f64x2.extract_lane 1 (local.get $starSq))))
    (if (f64.gt (local.get $d2) (f64.const 0.0))
      (then
        (local.set $tauStar
          (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (f64.div (f64.neg (f64.mul (local.get $r0) (local.get $dx))) (local.get $d2))))
        )
      )
      (else (local.set $tauStar (f64.const 0.0)))
    )

    (local.set $star
      (f64x2.add
        (f64x2.replace_lane 1 (f64x2.splat (local.get $r0)) (f64.const 0.0))
        (f64x2.mul (f64x2.splat (local.get $tauStar)) (local.get $dxy))
      )
    )
    (local.set $starSq (f64x2.mul (local.get $star) (local.get $star)))
    (local.set $yStar (f64x2.extract_lane 1 (local.get $star)))
    (local.set $rMin (f64.sqrt (f64.add (f64x2.extract_lane 0 (local.get $starSq)) (f64x2.extract_lane 1 (local.get $starSq)))))
    (local.set $hTilde (f64.sub (local.get $h0) (f64.mul (local.get $tauStar) (local.get $dx))))
    (local.set $apexAltM
      (f64.div
        (f64.sub
          (f64.sub
            (f64.mul (f64.mul (f64.const 2.0) (local.get $R)) (local.get $hTilde))
            (f64.mul (local.get $hTilde) (local.get $hTilde))
          )
          (f64x2.extract_lane 1 (local.get $starSq))
        )
        (f64.add (local.get $R) (local.get $rMin))
      )
    )

    (v128.store (i32.const 256) (call $pos_zero2 (f64x2.replace_lane 1 (f64x2.splat (local.get $velS)) (local.get $velU))))
    (v128.store (i32.const 272) (f64x2.replace_lane 1 (f64x2.splat (call $pos_zero (local.get $velH))) (local.get $phi)))
    (v128.store (i32.const 288) (local.get $dxy))
    (v128.store (i32.const 304) (f64x2.replace_lane 1 (f64x2.splat (local.get $rMin)) (call $pos_zero (local.get $apexAltM))))
  )

  ;; Exported direct solver reading args from f64[0..6] and writing outputs to 256..312.
  (func (export "solveBallistic")
    (call $solve_ballistic_internal
      (f64.load (i32.const 0)) (f64.load (i32.const 8)) (f64.load (i32.const 16))
      (f64.load (i32.const 24)) (f64.load (i32.const 32)) (f64.load (i32.const 40))
      (f64.load (i32.const 48))
    )
  )

  ;; Full planChord solver + 32-sample arc evaluation.
  ;; Inputs at 0..136, returns 1 if valid or 0 if axis-clearance fails.
  (func (export "planChord") (result i32)
    (local $R f64) (local $omega f64) (local $h0 f64) (local $h1 f64)
    (local $maxSafeAltM f64) (local $axisCeilingM f64)
    (local $deltaSM f64) (local $deltaUM f64)
    (local $launchTs0 f64) (local $launchS f64) (local $launchU f64)
    (local $targetTs0 f64) (local $targetS f64) (local $targetU f64)
    (local $flightTimeS f64) (local $tilesAround f64)
    (local $r0 f64) (local $r1 f64) (local $rMin f64) (local $apexAltM f64)
    (local $candidateT f64) (local $dx f64) (local $dy f64)
    (local $vx f64) (local $vy f64) (local $vu f64) (local $angMom f64)
    (local $isZeroG i32)
    (local $peakSpeed f64) (local $minEffG f64)
    (local $i i32) (local $addr i32)
    (local $tNorm f64) (local $t f64) (local $x f64) (local $y f64) (local $r f64)
    (local $hTilde f64) (local $hSample f64) (local $uSample f64)
    (local $dsSample f64) (local $rawS f64) (local $carry f64) (local $s f64) (local $ts0 f64)
    (local $vTheta f64) (local $vS f64) (local $vH f64) (local $effG f64) (local $speed f64)
    (local $lVelS f64) (local $lVelH f64) (local $rMax f64) (local $anMinG f64)
    (local $dxy v128) (local $vxy v128) (local $xy v128) (local $xySq v128) (local $r0_0 v128)

    (local.set $R (f64.load (i32.const 0)))
    (local.set $omega (f64.load (i32.const 16)))
    (local.set $h0 (f64.load (i32.const 24)))
    (local.set $h1 (f64.load (i32.const 32)))
    (local.set $maxSafeAltM (f64.load (i32.const 40)))
    (local.set $axisCeilingM (f64.load (i32.const 48)))
    (local.set $deltaSM (f64.load (i32.const 56)))
    (local.set $deltaUM (f64.load (i32.const 64)))
    (local.set $launchTs0 (f64.load (i32.const 72)))
    (local.set $launchS (f64.load (i32.const 80)))
    (local.set $launchU (f64.load (i32.const 88)))
    (local.set $targetTs0 (f64.load (i32.const 96)))
    (local.set $targetS (f64.load (i32.const 104)))
    (local.set $targetU (f64.load (i32.const 112)))
    (local.set $flightTimeS (f64.load (i32.const 120)))
    (local.set $tilesAround (f64.load (i32.const 136)))

    (local.set $r0 (f64.sub (local.get $R) (local.get $h0)))
    (local.set $r1 (f64.sub (local.get $R) (local.get $h1)))

    (call $solve_ballistic_internal
      (local.get $R) (local.get $omega) (local.get $deltaSM) (local.get $deltaUM)
      (local.get $h0) (local.get $h1) (local.get $flightTimeS)
    )
    (local.set $rMin (f64.load (i32.const 304)))

    ;; Axis dead-zone nudge matching solver.ts lines 370-378 verbatim.
    (if
      (i32.and
        (f64.le (local.get $rMin) (f64.const 1000.0))
        (i32.and (f64.ne (f64.load (i32.const 128)) (f64.const 0.0)) (f64.gt (local.get $omega) (f64.const 0.0)))
      )
      (then
        (local.set $candidateT
          (f64.add
            (local.get $flightTimeS)
            (f64.max
              (f64.mul (local.get $flightTimeS) (f64.const 0.15))
              (f64.div (f64.const 4000.0) (f64.mul (local.get $omega) (local.get $r0)))
            )
          )
        )
        (call $solve_ballistic_internal
          (local.get $R) (local.get $omega) (local.get $deltaSM) (local.get $deltaUM)
          (local.get $h0) (local.get $h1) (local.get $candidateT)
        )
        (local.set $rMin (f64.load (i32.const 304)))
        (if (f64.gt (local.get $rMin) (f64.const 1000.0))
          (then (local.set $flightTimeS (local.get $candidateT)))
        )
      )
    )

    (local.set $apexAltM (f64.load (i32.const 312)))
    ;; Reject if !Number.isFinite(rMin) || rMin <= 1000 || apexAltM >= axisCeilingM.
    (if
      (i32.or
        (i32.eqz (f64.gt (local.get $rMin) (f64.const 1000.0)))
        (i32.eqz (f64.lt (local.get $apexAltM) (local.get $axisCeilingM)))
      )
      (then
        (f64.store (i32.const 312) (f64.min (f64.max (f64.const 0.0) (local.get $apexAltM)) (local.get $maxSafeAltM)))
        (return (i32.const 0))
      )
    )

    (local.set $lVelS (f64.load (i32.const 256)))
    (local.set $vu (f64.load (i32.const 264)))
    (local.set $lVelH (f64.load (i32.const 272)))
    (local.set $dxy (v128.load (i32.const 288)))
    (local.set $dx (f64x2.extract_lane 0 (local.get $dxy)))
    (local.set $dy (f64x2.extract_lane 1 (local.get $dxy)))
    (local.set $r0_0 (f64x2.replace_lane 1 (f64x2.splat (local.get $r0)) (f64.const 0.0)))
    (local.set $vxy (f64x2.div (local.get $dxy) (f64x2.splat (local.get $flightTimeS))))
    (local.set $vx (f64x2.extract_lane 0 (local.get $vxy)))
    (local.set $vy (f64x2.extract_lane 1 (local.get $vxy)))
    (local.set $angMom (f64.mul (local.get $r0) (local.get $vy)))
    (local.set $isZeroG (f64.lt (f64.abs (f64.load (i32.const 280))) (f64.const 1e-13)))

    (local.set $peakSpeed (f64.const 0.0))
    (local.set $minEffG (f64.const inf))

    (local.set $i (i32.const 0))
    (loop $arc
      (local.set $addr (i32.add (i32.const 512) (i32.shl (local.get $i) (i32.const 6))))
      (local.set $tNorm (f64.div (f64.convert_i32_s (local.get $i)) (f64.const 31.0)))
      (local.set $t (f64.mul (local.get $tNorm) (local.get $flightTimeS)))
      (local.set $xy (f64x2.add (local.get $r0_0) (f64x2.mul (f64x2.splat (local.get $tNorm)) (local.get $dxy))))
      (local.set $xySq (f64x2.mul (local.get $xy) (local.get $xy)))
      (local.set $x (f64x2.extract_lane 0 (local.get $xy)))
      (local.set $y (f64x2.extract_lane 1 (local.get $xy)))
      (local.set $r
        (f64.max (f64.const 1000.0) (f64.sqrt (f64.add (f64x2.extract_lane 0 (local.get $xySq)) (f64x2.extract_lane 1 (local.get $xySq)))))
      )

      (if (i32.eq (local.get $i) (i32.const 0))
        (then
          (local.set $ts0 (local.get $launchTs0))
          (local.set $s (local.get $launchS))
          (local.set $uSample (local.get $launchU))
          (local.set $hSample (local.get $h0))
        )
        (else
          (if (i32.eq (local.get $i) (i32.const 31))
            (then
              (local.set $ts0 (local.get $targetTs0))
              (local.set $s (local.get $targetS))
              (local.set $uSample (local.get $targetU))
              (local.set $hSample (local.get $h1))
            )
            (else
              (local.set $hTilde (f64.sub (local.get $h0) (f64.mul (local.get $tNorm) (local.get $dx))))
              (local.set $hSample
                (f64.min
                  (local.get $maxSafeAltM)
                  (f64.div
                    (f64.sub
                      (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $R)) (local.get $hTilde)) (f64.mul (local.get $hTilde) (local.get $hTilde)))
                      (f64.mul (local.get $y) (local.get $y))
                    )
                    (f64.add (local.get $R) (local.get $r))
                  )
                )
              )
              (local.set $uSample (f64.add (local.get $launchU) (f64.mul (local.get $tNorm) (local.get $deltaUM))))
              (local.set $dsSample
                (f64.mul
                  (local.get $R)
                  (f64.sub (call $atan2 (local.get $y) (local.get $x)) (f64.mul (local.get $omega) (local.get $t)))
                )
              )
              (local.set $rawS (f64.add (local.get $launchS) (local.get $dsSample)))
              (local.set $carry (f64.floor (f64.div (local.get $rawS) (f64.const 64.0))))
              (local.set $s (f64.sub (local.get $rawS) (f64.mul (local.get $carry) (f64.const 64.0))))
              (local.set $ts0 (call $floor_mod (f64.add (local.get $launchTs0) (local.get $carry)) (local.get $tilesAround)))
              (if (i32.or (f64.ge (local.get $s) (f64.const 64.0)) (f64.lt (local.get $s) (f64.const 0.0)))
                (then
                  (local.set $s (f64.const 0.0))
                  (if (f64.lt (local.get $rawS) (f64.const 0.0))
                    (then (local.set $ts0 (call $floor_mod (f64.add (local.get $ts0) (f64.const 1.0)) (local.get $tilesAround))))
                  )
                )
              )
            )
          )
        )
      )

      (if (local.get $isZeroG)
        (then
          (local.set $vTheta (f64.const 0.0))
          (local.set $effG (f64.const 0.0))
        )
        (else
          (local.set $vTheta (f64.div (local.get $angMom) (local.get $r)))
          (local.set $effG (f64.div (f64.mul (local.get $vTheta) (local.get $vTheta)) (f64.mul (local.get $r) (f64.const 9.80665))))
        )
      )

      (if (i32.eq (local.get $i) (i32.const 0))
        (then
          (local.set $vS (local.get $lVelS))
          (local.set $vH (local.get $lVelH))
        )
        (else
          (local.set $vS (f64.sub (local.get $vTheta) (f64.mul (local.get $omega) (local.get $r))))
          (local.set $vH
            (f64.div
              (f64.neg (f64.add (f64.mul (local.get $x) (local.get $vx)) (f64.mul (local.get $y) (local.get $vy))))
              (local.get $r)
            )
          )
        )
      )

      (v128.store offset=0 (local.get $addr) (call $pos_zero2 (f64x2.replace_lane 1 (f64x2.splat (local.get $ts0)) (local.get $s))))
      (v128.store offset=16 (local.get $addr) (call $pos_zero2 (f64x2.replace_lane 1 (f64x2.splat (local.get $uSample)) (local.get $hSample))))
      (v128.store offset=32 (local.get $addr) (call $pos_zero2 (f64x2.replace_lane 1 (f64x2.splat (local.get $vS)) (local.get $vu))))
      (v128.store offset=48 (local.get $addr) (call $pos_zero2 (f64x2.replace_lane 1 (f64x2.splat (local.get $vH)) (local.get $effG))))

      (local.set $speed
        (f64.sqrt
          (f64.add (f64.mul (local.get $vS) (local.get $vS))
            (f64.add (f64.mul (local.get $vu) (local.get $vu)) (f64.mul (local.get $vH) (local.get $vH)))
          )
        )
      )
      (if (f64.gt (local.get $speed) (local.get $peakSpeed))
        (then (local.set $peakSpeed (local.get $speed)))
      )
      (if (f64.lt (local.get $effG) (local.get $minEffG))
        (then (local.set $minEffG (local.get $effG)))
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $arc (i32.lt_s (local.get $i) (i32.const 32)))
    )

    (local.set $rMax (f64.max (local.get $r0) (local.get $r1)))
    (if (i32.eqz (local.get $isZeroG))
      (then
        (local.set $anMinG
          (f64.div
            (f64.mul (local.get $angMom) (local.get $angMom))
            (f64.mul (f64.mul (local.get $rMax) (local.get $rMax)) (f64.mul (local.get $rMax) (f64.const 9.80665)))
          )
        )
        (if (f64.lt (local.get $anMinG) (local.get $minEffG))
          (then (local.set $minEffG (local.get $anMinG)))
        )
      )
      (else (local.set $minEffG (f64.const 0.0)))
    )

    (f64.store (i32.const 320) (local.get $flightTimeS))
    (f64.store (i32.const 328) (local.get $peakSpeed))
    (f64.store (i32.const 336) (call $pos_zero (local.get $minEffG)))
    (i32.const 1)
  )

  ;; Batched RK2 rotatingFrameAccel ballistic-coast integrator for step.ts.
  ;; Inputs in f64[0..13]: [R, omega, hDt, maxSafeAltM, maxU, handoffH, tilesAround, ts0, s, u, h, velS, velU, velH].
  ;; Updates f64[7..13] (byte offsets 56..104) in place for `steps` substeps.
  (func (export "stepCoast") (param $steps i32)
    (local $R f64) (local $omega f64) (local $hDt f64) (local $halfDt f64)
    (local $maxSafe f64) (local $maxU f64) (local $handoffH f64) (local $tilesAround f64)
    (local $ts0 f64) (local $s f64) (local $u f64) (local $h f64)
    (local $vS f64) (local $vU f64) (local $vH f64)
    (local $rEff f64) (local $vT f64) (local $aS1 f64) (local $aH1 f64)
    (local $midVS f64) (local $midVH f64) (local $midH f64)
    (local $aS2 f64) (local $aH2 f64) (local $nextH f64) (local $carry f64)
    (local $i i32)
    (local $vel2 v128) (local $mid2 v128) (local $su2 v128)

    (if (i32.le_s (local.get $steps) (i32.const 0)) (then (return)))

    (local.set $R (f64.load (i32.const 0)))
    (local.set $omega (f64.load (i32.const 8)))
    (local.set $hDt (f64.load (i32.const 16)))
    (local.set $halfDt (f64.mul (f64.const 0.5) (local.get $hDt)))
    (local.set $maxSafe (f64.load (i32.const 24)))
    (local.set $maxU (f64.load (i32.const 32)))
    (local.set $handoffH (f64.load (i32.const 40)))
    (local.set $tilesAround (f64.load (i32.const 48)))

    (local.set $ts0 (f64.load (i32.const 56)))
    (local.set $s (f64.load (i32.const 64)))
    (local.set $u (f64.load (i32.const 72)))
    (local.set $h (f64.load (i32.const 80)))
    (local.set $vS (f64.load (i32.const 88)))
    (local.set $vU (f64.load (i32.const 96)))
    (local.set $vH (f64.load (i32.const 104)))

    (local.set $i (i32.const 0))
    (loop $rk2
      (local.set $rEff (f64.max (f64.const 1000.0) (f64.sub (local.get $R) (local.get $h))))
      (local.set $vT (f64.add (f64.mul (local.get $omega) (local.get $rEff)) (local.get $vS)))
      (local.set $aS1 (f64.add (f64.mul (f64.mul (f64.const 2.0) (local.get $omega)) (local.get $vH)) (f64.div (f64.mul (local.get $vS) (local.get $vH)) (local.get $rEff))))
      (local.set $aH1 (f64.div (f64.neg (f64.mul (local.get $vT) (local.get $vT))) (local.get $rEff)))

      (local.set $vel2 (f64x2.replace_lane 1 (f64x2.splat (local.get $vS)) (local.get $vH)))
      (local.set $mid2
        (f64x2.add
          (local.get $vel2)
          (f64x2.mul
            (f64x2.splat (local.get $halfDt))
            (f64x2.replace_lane 1 (f64x2.splat (local.get $aS1)) (local.get $aH1))
          )
        )
      )
      (local.set $midVS (f64x2.extract_lane 0 (local.get $mid2)))
      (local.set $midVH (f64x2.extract_lane 1 (local.get $mid2)))
      (local.set $midH (f64.min (local.get $maxSafe) (f64.max (local.get $handoffH) (f64.add (local.get $h) (f64.mul (local.get $vH) (local.get $halfDt))))))

      (local.set $rEff (f64.max (f64.const 1000.0) (f64.sub (local.get $R) (local.get $midH))))
      (local.set $vT (f64.add (f64.mul (local.get $omega) (local.get $rEff)) (local.get $midVS)))
      (local.set $aS2 (f64.add (f64.mul (f64.mul (f64.const 2.0) (local.get $omega)) (local.get $midVH)) (f64.div (f64.mul (local.get $midVS) (local.get $midVH)) (local.get $rEff))))
      (local.set $aH2 (f64.div (f64.neg (f64.mul (local.get $vT) (local.get $vT))) (local.get $rEff)))

      (local.set $su2
        (f64x2.add
          (f64x2.replace_lane 1 (f64x2.splat (local.get $s)) (local.get $u))
          (f64x2.mul
            (f64x2.splat (local.get $hDt))
            (f64x2.replace_lane 1 (f64x2.splat (f64.mul (f64.div (local.get $R) (local.get $rEff)) (local.get $midVS))) (local.get $vU))
          )
        )
      )
      (local.set $s (f64x2.extract_lane 0 (local.get $su2)))
      (local.set $u (f64.max (f64.neg (local.get $maxU)) (f64.min (local.get $maxU) (f64x2.extract_lane 1 (local.get $su2)))))

      (local.set $nextH (f64.add (local.get $h) (f64.mul (local.get $midVH) (local.get $hDt))))
      (if (f64.gt (local.get $nextH) (local.get $maxSafe))
        (then
          (local.set $h (local.get $maxSafe))
          (local.set $vH (f64.min (f64.const 0.0) (f64.add (local.get $vH) (f64.mul (local.get $aH2) (local.get $hDt)))))
        )
        (else
          (if (f64.lt (local.get $nextH) (local.get $handoffH))
            (then
              (local.set $h (local.get $handoffH))
              (local.set $vH (f64.max (f64.const 0.0) (f64.add (local.get $vH) (f64.mul (local.get $aH2) (local.get $hDt)))))
            )
            (else
              (local.set $h (local.get $nextH))
              (local.set $vH (f64.add (local.get $vH) (f64.mul (local.get $aH2) (local.get $hDt))))
            )
          )
        )
      )

      ;; Wrap tile-s modulo 64 m cleanly into [0, 64) when crossing a tile boundary.
      (if (i32.or (f64.lt (local.get $s) (f64.const 0.0)) (f64.ge (local.get $s) (f64.const 64.0)))
        (then
          (local.set $nextH (local.get $s))
          (local.set $carry (f64.floor (f64.div (local.get $nextH) (f64.const 64.0))))
          (local.set $s (f64.sub (local.get $nextH) (f64.mul (local.get $carry) (f64.const 64.0))))
          (local.set $ts0 (call $floor_mod (f64.add (local.get $ts0) (local.get $carry)) (local.get $tilesAround)))
          (if (i32.or (f64.lt (local.get $s) (f64.const 0.0)) (f64.ge (local.get $s) (f64.const 64.0)))
            (then
              (local.set $s (f64.const 0.0))
              (if (f64.lt (local.get $nextH) (f64.const 0.0))
                (then (local.set $ts0 (call $floor_mod (f64.add (local.get $ts0) (f64.const 1.0)) (local.get $tilesAround))))
              )
            )
          )
        )
      )

      (local.set $vS (f64.add (local.get $vS) (f64.mul (local.get $aS2) (local.get $hDt))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $rk2 (i32.lt_s (local.get $i) (local.get $steps)))
    )

    (f64.store (i32.const 56) (local.get $ts0))
    (f64.store (i32.const 64) (local.get $s))
    (f64.store (i32.const 72) (local.get $u))
    (f64.store (i32.const 80) (local.get $h))
    (f64.store (i32.const 88) (local.get $vS))
    (f64.store (i32.const 104) (local.get $vH))
  )
)
