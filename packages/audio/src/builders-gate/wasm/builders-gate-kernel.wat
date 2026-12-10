;; Zero-import 48 kHz AudioWorklet DSP kernel for `BuildersGateEngine`
;; (`packages/audio/src/builders-gate/engine.ts`).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (`memory (export "mem") 1 1`):
;;   0..519       f64 S[0..64]:
;;                  [0..13]  dt, alpha, lfoRate, gatePanL, gatePanR, targetChoir, targetHush,
;;                           targetRail, targetGain, targetRailHz, surgeMasterFloor,
;;                           svfA1, svfA2, svfA3
;;                  [14..17] choirFreq[0..3]
;;                  [18..21] surgeFreqA[0..3]
;;                  [22..25] surgeFreqB[0..3]
;;                  [26..33] choirEnv, hushEnv, railEnv, railHzEnv, gainEnv,
;;                           choirLfoPhase, railPhase, gyroPhase
;;                  [34..37] choirPhases[0..3]
;;                  [38..40] svfIc1, svfIc2, peakAbs
;;                  [41..44] surgePhaseA[0..3]
;;                  [45..48] surgePhaseB[0..3]
;;                  [49..52] surgeAmp[0..3]
;;                  [53..56] surgeDecay[0..3]
;;                  [57..60] surgePanL[0..3]
;;                  [61..64] surgePanR[0..3]
;;   576..587     i32 I[0..2]:
;;                  [0]=rngState(u32), [1]=mono(0|1), [2]=targetActive(0|1)
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

  (func $wrap01 (param $p f64) (result f64)
    (f64.sub (local.get $p) (f64.floor (local.get $p)))
  )

  (func $flush (param $x f64) (result f64)
    (if (result f64)
      (i32.and
        (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
        (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20)))
      (then (local.get $x))
      (else (f64.const 0.0)))
  )

  (func $softClip (param $x f64) (result f64)
    (local $ax f64)
    (local $ex f64)
    (local $shaped f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.72))
      (then (return (local.get $x))))
    (local.set $ex (f64.sub (local.get $ax) (f64.const 0.72)))
    (local.set $shaped
      (f64.add
        (f64.const 0.72)
        (f64.div
          (f64.mul (f64.const 0.26) (local.get $ex))
          (f64.add (f64.const 0.26) (local.get $ex)))))
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $shaped)))
      (else (local.get $shaped)))
  )

  ;; Evaluates sin(p * 2 * PI) using range reduction onto [0, 0.25] turns ([0, pi/2] rad)
  ;; and a 15th-order odd Taylor polynomial (|error| < 1e-11 across all finite turns).
  (func $sinTurns (param $p f64) (result f64)
    (local $t f64)
    (local $sgn f64)
    (local $x f64)
    (local $u f64)
    (local $poly f64)
    (local.set $t (f64.sub (local.get $p) (f64.floor (local.get $p))))
    (local.set $sgn (f64.const 1.0))
    (if (f64.ge (local.get $t) (f64.const 0.5))
      (then
        (local.set $t (f64.sub (local.get $t) (f64.const 0.5)))
        (local.set $sgn (f64.const -1.0))))
    (if (f64.gt (local.get $t) (f64.const 0.25))
      (then (local.set $t (f64.sub (f64.const 0.5) (local.get $t)))))
    (local.set $x (f64.mul (local.get $t) (f64.const 6.283185307179586)))
    (local.set $u (f64.mul (local.get $x) (local.get $x)))
    (local.set $poly
      (f64.mul (local.get $x)
        (f64.add (f64.const 1.0)
          (f64.mul (local.get $u)
            (f64.add (f64.const -0.16666666666666666)
              (f64.mul (local.get $u)
                (f64.add (f64.const 0.008333333333333333)
                  (f64.mul (local.get $u)
                    (f64.add (f64.const -0.0001984126984126984)
                      (f64.mul (local.get $u)
                        (f64.add (f64.const 2.7557319223985893e-6)
                          (f64.mul (local.get $u)
                            (f64.add (f64.const -2.505210838544172e-8)
                              (f64.mul (local.get $u)
                                (f64.add (f64.const 1.6059043836821615e-10)
                                  (f64.mul (local.get $u) (f64.const -7.647163731819816e-13)))))))))))))))))
    (f64.mul (local.get $sgn) (local.get $poly))
  )

  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $i i32)
    (local $k i32)
    (local $kOff i32)
    (local $outOff i32)
    (local $dt f64)
    (local $alpha f64)
    (local $lfoRate f64)
    (local $gatePanL f64)
    (local $gatePanR f64)
    (local $targetChoir f64)
    (local $targetHush f64)
    (local $targetRail f64)
    (local $targetGain f64)
    (local $targetRailHz f64)
    (local $surgeFloor f64)
    (local $svfA1 f64)
    (local $svfA2 f64)
    (local $svfA3 f64)
    (local $cf0 f64)
    (local $cf1 f64)
    (local $cf2 f64)
    (local $cf3 f64)
    (local $choirEnv f64)
    (local $hushEnv f64)
    (local $railEnv f64)
    (local $railHzEnv f64)
    (local $gainEnv f64)
    (local $lfoPhase f64)
    (local $railPhase f64)
    (local $gyroPhase f64)
    (local $cp0 f64)
    (local $cp1 f64)
    (local $cp2 f64)
    (local $cp3 f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $peak f64)
    (local $rng i32)
    (local $mono i32)
    (local $l f64)
    (local $r f64)
    (local $swell f64)
    (local $sig f64)
    (local $noise f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $amp f64)
    (local $pa f64)
    (local $pb f64)
    (local $master f64)
    (local $finalL f64)
    (local $finalR f64)
    (local $m f64)
    (local $a f64)

    (if (i32.or (i32.le_s (local.get $frames) (i32.const 0)) (i32.gt_s (local.get $frames) (i32.const 4096)))
      (then (return)))

    (local.set $dt (f64.load offset=0 (i32.const 0)))
    (local.set $alpha (f64.load offset=8 (i32.const 0)))
    (local.set $lfoRate (f64.load offset=16 (i32.const 0)))
    (local.set $gatePanL (f64.load offset=24 (i32.const 0)))
    (local.set $gatePanR (f64.load offset=32 (i32.const 0)))
    (local.set $targetChoir (f64.load offset=40 (i32.const 0)))
    (local.set $targetHush (f64.load offset=48 (i32.const 0)))
    (local.set $targetRail (f64.load offset=56 (i32.const 0)))
    (local.set $targetGain (f64.load offset=64 (i32.const 0)))
    (local.set $targetRailHz (f64.load offset=72 (i32.const 0)))
    (local.set $surgeFloor (f64.load offset=80 (i32.const 0)))
    (local.set $svfA1 (f64.load offset=88 (i32.const 0)))
    (local.set $svfA2 (f64.load offset=96 (i32.const 0)))
    (local.set $svfA3 (f64.load offset=104 (i32.const 0)))
    (local.set $cf0 (f64.load offset=112 (i32.const 0)))
    (local.set $cf1 (f64.load offset=120 (i32.const 0)))
    (local.set $cf2 (f64.load offset=128 (i32.const 0)))
    (local.set $cf3 (f64.load offset=136 (i32.const 0)))

    (local.set $choirEnv (f64.load offset=208 (i32.const 0)))
    (local.set $hushEnv (f64.load offset=216 (i32.const 0)))
    (local.set $railEnv (f64.load offset=224 (i32.const 0)))
    (local.set $railHzEnv (f64.load offset=232 (i32.const 0)))
    (local.set $gainEnv (f64.load offset=240 (i32.const 0)))
    (local.set $lfoPhase (f64.load offset=248 (i32.const 0)))
    (local.set $railPhase (f64.load offset=256 (i32.const 0)))
    (local.set $gyroPhase (f64.load offset=264 (i32.const 0)))
    (local.set $cp0 (f64.load offset=272 (i32.const 0)))
    (local.set $cp1 (f64.load offset=280 (i32.const 0)))
    (local.set $cp2 (f64.load offset=288 (i32.const 0)))
    (local.set $cp3 (f64.load offset=296 (i32.const 0)))
    (local.set $ic1 (f64.load offset=304 (i32.const 0)))
    (local.set $ic2 (f64.load offset=312 (i32.const 0)))
    (local.set $peak (f64.load offset=320 (i32.const 0)))

    (local.set $rng (i32.load offset=576 (i32.const 0)))
    (local.set $mono (i32.load offset=580 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        (local.set $choirEnv (f64.add (local.get $choirEnv) (f64.mul (f64.sub (local.get $targetChoir) (local.get $choirEnv)) (local.get $alpha))))
        (local.set $hushEnv (f64.add (local.get $hushEnv) (f64.mul (f64.sub (local.get $targetHush) (local.get $hushEnv)) (local.get $alpha))))
        (local.set $railEnv (f64.add (local.get $railEnv) (f64.mul (f64.sub (local.get $targetRail) (local.get $railEnv)) (local.get $alpha))))
        (local.set $railHzEnv (f64.add (local.get $railHzEnv) (f64.mul (f64.sub (local.get $targetRailHz) (local.get $railHzEnv)) (local.get $alpha))))
        (local.set $gainEnv (f64.add (local.get $gainEnv) (f64.mul (f64.sub (local.get $targetGain) (local.get $gainEnv)) (local.get $alpha))))

        (local.set $l (f64.const 0.0))
        (local.set $r (f64.const 0.0))

        ;; 1. Celestial Harmonic Choir (4-partial ring-seeded pad with stereo gate pan)
        (if (f64.gt (local.get $choirEnv) (f64.const 1e-6))
          (then
            (local.set $lfoPhase (call $wrap01 (f64.add (local.get $lfoPhase) (f64.mul (local.get $lfoRate) (local.get $dt)))))
            (local.set $swell (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sinTurns (local.get $lfoPhase)))))
            (local.set $cp0 (call $wrap01 (f64.add (local.get $cp0) (f64.mul (local.get $cf0) (local.get $dt)))))
            (local.set $cp1 (call $wrap01 (f64.add (local.get $cp1) (f64.mul (local.get $cf1) (local.get $dt)))))
            (local.set $cp2 (call $wrap01 (f64.add (local.get $cp2) (f64.mul (local.get $cf2) (local.get $dt)))))
            (local.set $cp3 (call $wrap01 (f64.add (local.get $cp3) (f64.mul (local.get $cf3) (local.get $dt)))))
            (local.set $sig
              (f64.mul
                (f64.mul
                  (f64.mul
                    (f64.add
                      (f64.add
                        (f64.mul (f64.const 0.36) (call $sinTurns (local.get $cp0)))
                        (f64.mul (f64.const 0.3) (call $sinTurns (local.get $cp1))))
                      (f64.add
                        (f64.mul (f64.const 0.2) (call $sinTurns (local.get $cp2)))
                        (f64.mul (f64.const 0.14) (call $sinTurns (local.get $cp3)))))
                    (f64.const 0.16))
                  (local.get $swell))
                (local.get $choirEnv)))
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $sig) (local.get $gatePanL))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $sig) (local.get $gatePanR))))))

        ;; 2. Orbital Cabin Vacuum-Boundary Hush (TptSvf bandpass noise + 62 Hz gyro sine)
        (if (f64.gt (local.get $hushEnv) (f64.const 1e-6))
          (then
            (local.set $gyroPhase (call $wrap01 (f64.add (local.get $gyroPhase) (f64.mul (f64.const 62.0) (local.get $dt)))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
            (local.set $noise (f64.sub (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 0x1p-31)) (f64.const 1.0)))
            (local.set $v3 (f64.sub (local.get $noise) (local.get $ic2)))
            (local.set $v1 (f64.add (f64.mul (local.get $svfA1) (local.get $ic1)) (f64.mul (local.get $svfA2) (local.get $v3))))
            (local.set $v2 (f64.add (local.get $ic2) (f64.add (f64.mul (local.get $svfA2) (local.get $ic1)) (f64.mul (local.get $svfA3) (local.get $v3)))))
            (local.set $ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
            (local.set $ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
            (local.set $sig
              (f64.mul
                (f64.add
                  (f64.mul (local.get $v1) (f64.const 0.045))
                  (f64.mul (call $sinTurns (local.get $gyroPhase)) (f64.const 0.022)))
                (local.get $hushEnv)))
            (local.set $l (f64.add (local.get $l) (local.get $sig)))
            (local.set $r (f64.add (local.get $r) (local.get $sig)))))

        ;; 3. Rim Launch Port Magnetic Rail Resonance (fundamental + 3rd harmonic)
        (if (f64.gt (local.get $railEnv) (f64.const 1e-6))
          (then
            (local.set $railPhase (call $wrap01 (f64.add (local.get $railPhase) (f64.mul (local.get $railHzEnv) (local.get $dt)))))
            (local.set $sig
              (f64.mul
                (f64.mul
                  (f64.add
                    (f64.mul (f64.const 0.72) (call $sinTurns (local.get $railPhase)))
                    (f64.mul (f64.const 0.28) (call $sinTurns (f64.mul (local.get $railPhase) (f64.const 3.0)))))
                  (f64.const 0.14))
                (local.get $railEnv)))
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $sig) (local.get $gatePanL))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $sig) (local.get $gatePanR))))))

        ;; 4. Polyphonic gate-crossing shimmer surges (4 fixed voices)
        (local.set $k (i32.const 0))
        (block $surgeDone
          (loop $surgeLoop
            (br_if $surgeDone (i32.ge_s (local.get $k) (i32.const 4)))
            (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
            (local.set $amp (f64.load offset=392 (local.get $kOff)))
            (if (f64.le (local.get $amp) (f64.const 1e-6))
              (then
                (f64.store offset=392 (local.get $kOff) (f64.const 0.0)))
              (else
                (local.set $pa
                  (call $wrap01
                    (f64.add
                      (f64.load offset=328 (local.get $kOff))
                      (f64.mul (f64.load offset=144 (local.get $kOff)) (local.get $dt)))))
                (local.set $pb
                  (call $wrap01
                    (f64.add
                      (f64.load offset=360 (local.get $kOff))
                      (f64.mul (f64.load offset=176 (local.get $kOff)) (local.get $dt)))))
                (f64.store offset=328 (local.get $kOff) (local.get $pa))
                (f64.store offset=360 (local.get $kOff) (local.get $pb))
                (local.set $sig
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.58) (call $sinTurns (local.get $pa)))
                      (f64.mul (f64.const 0.42) (call $sinTurns (local.get $pb))))
                    (local.get $amp)))
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $sig) (f64.load offset=456 (local.get $kOff)))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $sig) (f64.load offset=488 (local.get $kOff)))))
                (f64.store offset=392 (local.get $kOff)
                  (f64.promote_f32 (f32.demote_f64 (f64.mul (local.get $amp) (f64.load offset=424 (local.get $kOff))))))))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $surgeLoop)))

        (local.set $master (f64.max (local.get $gainEnv) (local.get $surgeFloor)))
        (local.set $finalL (call $flush (call $softClip (f64.mul (local.get $l) (local.get $master)))))
        (local.set $finalR (call $flush (call $softClip (f64.mul (local.get $r) (local.get $master)))))
        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))

        (if (local.get $mono)
          (then
            (local.set $m (call $flush (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR)))))
            (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $m)))
            (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (local.get $m)))
            (local.set $a (f64.abs (local.get $m)))
            (if (f64.gt (local.get $a) (local.get $peak))
              (then (local.set $peak (local.get $a)))))
          (else
            (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $finalL)))
            (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (local.get $finalR)))
            (local.set $a (f64.max (f64.abs (local.get $finalL)) (f64.abs (local.get $finalR))))
            (if (f64.gt (local.get $a) (local.get $peak))
              (then (local.set $peak (local.get $a))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sampleLoop)))

    (if (local.get $flushEnd)
      (then
        (if (i32.eqz (i32.load offset=584 (i32.const 0)))
          (then
            (if (f64.le (local.get $choirEnv) (f64.const 1e-6)) (then (local.set $choirEnv (f64.const 0.0))))
            (if (f64.le (local.get $hushEnv) (f64.const 1e-6)) (then (local.set $hushEnv (f64.const 0.0))))
            (if (f64.le (local.get $railEnv) (f64.const 1e-6)) (then (local.set $railEnv (f64.const 0.0))))))
        (local.set $ic1 (call $flush (local.get $ic1)))
        (local.set $ic2 (call $flush (local.get $ic2)))))

    (f64.store offset=208 (i32.const 0) (local.get $choirEnv))
    (f64.store offset=216 (i32.const 0) (local.get $hushEnv))
    (f64.store offset=224 (i32.const 0) (local.get $railEnv))
    (f64.store offset=232 (i32.const 0) (local.get $railHzEnv))
    (f64.store offset=240 (i32.const 0) (local.get $gainEnv))
    (f64.store offset=248 (i32.const 0) (local.get $lfoPhase))
    (f64.store offset=256 (i32.const 0) (local.get $railPhase))
    (f64.store offset=264 (i32.const 0) (local.get $gyroPhase))
    (f64.store offset=272 (i32.const 0) (local.get $cp0))
    (f64.store offset=280 (i32.const 0) (local.get $cp1))
    (f64.store offset=288 (i32.const 0) (local.get $cp2))
    (f64.store offset=296 (i32.const 0) (local.get $cp3))
    (f64.store offset=304 (i32.const 0) (local.get $ic1))
    (f64.store offset=312 (i32.const 0) (local.get $ic2))
    (f64.store offset=320 (i32.const 0) (local.get $peak))
    (i32.store offset=576 (i32.const 0) (local.get $rng))
  )
)
