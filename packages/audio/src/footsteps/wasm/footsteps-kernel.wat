;; Zero-import WebAssembly DSP kernel for packages/audio/src/footsteps/voice.ts.
;; Renders up to 4,096 stereo/mono samples across 4 polyphonic material-aware slots per call
;; synchronously inside AudioWorklet, workers, Node, and browser main threads (<= 4,096 B).
;;
;; Memory layout (single 64 KiB page):
;;   0x0000 .. 0x003F : Header globals
;;     0x0000 (f64) currentGain
;;     0x0008 (f64) targetGain
;;     0x0010 (f64) gainAlpha
;;     0x0018 (f64) twoPiOverSr
;;     0x0020 (f64) nyquistSafe
;;     0x0028 (i32) noiseRng (u32)
;;     0x002C (i32) activeVoices (0..4)
;;     0x0030 (i32) count (1..4096)
;;     0x0034 (i32) mono (0|1)
;;     0x0038 (i32) hasRight (0|1)
;;
;;   0x0040 .. 0x033F : 4 slots x 192 bytes (stride 0xC0)
;;     +0   (i32) active (0|1)
;;     +4   (i32) age
;;     +8   (i32) attackSamples
;;     +12  (i32) bubbleChirp (0|1)
;;     +16  (f64) thumpPhase
;;     +24  (f64) thumpHz
;;     +32  (f64) thumpEnv
;;     +40  (f64) thumpDecay
;;     +48  (f64) noiseEnv
;;     +56  (f64) noiseDecay
;;     +64  (f64) noisePulseRate
;;     +72  (f64) mode1Phase
;;     +80  (f64) mode2Phase
;;     +88  (f64) mode1Hz
;;     +96  (f64) mode2Hz
;;     +104 (f64) modeEnv
;;     +112 (f64) modeDecay
;;     +120 (f64) panL
;;     +128 (f64) panR
;;     +136 (f64) svfIc1
;;     +144 (f64) svfIc2
;;     +152 (f64) svfA1
;;     +160 (f64) svfA2
;;     +168 (f64) svfA3
;;
;;   0x0400 .. 0x43FF : outL f32[4096] (byte offset 1024)
;;   0x4400 .. 0x83FF : outR f32[4096] (byte offset 17408)

(module
  (memory (export "mem") 1 1)

  (func $flush_denormal (param $x f64) (result f64)
    (if (result f64)
      (i32.or
        (f64.gt (local.get $x) (f64.const 1e-20))
        (f64.lt (local.get $x) (f64.const -1e-20)))
      (then (local.get $x))
      (else (f64.const 0.0))))

  (func $soft_limit (param $raw f64) (result f64)
    (local $limited f64)
    (if (f64.eq (local.get $raw) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $limited
      (f64.div
        (f64.mul (f64.const 0.85) (local.get $raw))
        (f64.add (f64.const 0.85) (f64.abs (local.get $raw)))))
    (call $flush_denormal (local.get $limited)))

  ;; Degree-15 odd Taylor/Horner sin(x) for x in [-pi/2, pi/2] (max abs error < 1e-12).
  (func $sin_half_pi (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $x2)
          (f64.add (f64.const -0.16666666666666666)
            (f64.mul (local.get $x2)
              (f64.add (f64.const 0.008333333333333333)
                (f64.mul (local.get $x2)
                  (f64.add (f64.const -0.0001984126984126984)
                    (f64.mul (local.get $x2)
                      (f64.add (f64.const 0.0000027557319223985893)
                        (f64.mul (local.get $x2)
                          (f64.add (f64.const -2.505210838544172e-8)
                            (f64.mul (local.get $x2)
                              (f64.add (f64.const 1.6059043836821613e-10)
                                (f64.mul (local.get $x2) (f64.const -7.647163731819816e-13)))))))))))))))))

  ;; sin(x) for x in [0, 2*pi].
  (func $sin_two_pi (param $x f64) (result f64)
    (local $r f64)
    (local.set $r (local.get $x))
    (if (f64.gt (local.get $r) (f64.const 3.141592653589793))
      (then (local.set $r (f64.sub (local.get $r) (f64.const 6.283185307179586)))))
    (if (f64.gt (local.get $r) (f64.const 1.5707963267948966))
      (then (local.set $r (f64.sub (f64.const 3.141592653589793) (local.get $r))))
      (else
        (if (f64.lt (local.get $r) (f64.const -1.5707963267948966))
          (then (local.set $r (f64.sub (f64.const -3.141592653589793) (local.get $r)))))))
    (call $sin_half_pi (local.get $r)))

  ;; sin(x) for arbitrary x >= 0.
  (func $sin_pos (param $x f64) (result f64)
    (local $q f64)
    (local.set $q (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535))))
    (call $sin_two_pi (f64.sub (local.get $x) (f64.mul (local.get $q) (f64.const 6.283185307179586)))))

  ;; Allocation-free FootstepVoice render block over count <= 4,096 samples.
  (func (export "renderBlock")
    (local $count i32)
    (local $mono i32)
    (local $hasRight i32)
    (local $targetGain f64)
    (local $alpha f64)
    (local $twoPiOverSr f64)
    (local $nyquistSafe f64)
    (local $g f64)
    (local $rng i32)
    (local $i i32)
    (local $v i32)
    (local $base i32)
    (local $alive i32)
    (local $sumL f64)
    (local $sumR f64)
    (local $tEnv f64)
    (local $nEnv f64)
    (local $mEnv f64)
    (local $age i32)
    (local $atkLen i32)
    (local $atk f64)
    (local $sample f64)
    (local $fThump f64)
    (local $pT f64)
    (local $nIn f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $a1 f64)
    (local $a2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $pulseRate f64)
    (local $grainMod f64)
    (local $f1 f64)
    (local $f2 f64)
    (local $p1 f64)
    (local $p2 f64)
    (local $voiced f64)
    (local $m f64)
    (local $outL f64)
    (local $outR f64)
    (local $off4 i32)
    (local $v4 v128)
    (local $c85 v128)
    (local $eps4 v128)

    (local.set $g (f64.load align=8 (i32.const 0)))
    (local.set $targetGain (f64.load align=8 (i32.const 8)))
    (local.set $alpha (f64.load align=8 (i32.const 16)))
    (local.set $twoPiOverSr (f64.load align=8 (i32.const 24)))
    (local.set $nyquistSafe (f64.load align=8 (i32.const 32)))
    (local.set $rng (i32.load align=4 (i32.const 40)))
    (local.set $count (i32.load align=4 (i32.const 48)))
    (local.set $mono (i32.load align=4 (i32.const 52)))
    (local.set $hasRight (i32.load align=4 (i32.const 56)))
    (local.set $alive (i32.load align=4 (i32.const 44)))

    (local.set $i (i32.const 0))
    (block $done_samples
      (loop $sample_loop
        (br_if $done_samples (i32.ge_s (local.get $i) (local.get $count)))

        (local.set $g
          (f64.add (local.get $g)
            (f64.mul (f64.sub (local.get $targetGain) (local.get $g)) (local.get $alpha))))
        (local.set $sumL (f64.const 0.0))
        (local.set $sumR (f64.const 0.0))
        (local.set $alive (i32.const 0))

        (local.set $v (i32.const 0))
        (local.set $base (i32.const 64))
        (block $done_slots
          (loop $slot_loop
            (br_if $done_slots (i32.ge_s (local.get $v) (i32.const 4)))

            (if (i32.ne (i32.load align=4 (local.get $base)) (i32.const 0))
              (then
                (local.set $tEnv (f64.load offset=32 align=8 (local.get $base)))
                (local.set $nEnv (f64.load offset=48 align=8 (local.get $base)))
                (local.set $mEnv (f64.load offset=104 align=8 (local.get $base)))
                (if
                  (i32.and
                    (f64.lt (local.get $tEnv) (f64.const 1e-5))
                    (i32.and
                      (f64.lt (local.get $nEnv) (f64.const 1e-5))
                      (f64.lt (local.get $mEnv) (f64.const 1e-5))))
                  (then
                    (i32.store align=4 (local.get $base) (i32.const 0))
                    (f64.store offset=136 align=8 (local.get $base) (f64.const 0.0))
                    (f64.store offset=144 align=8 (local.get $base) (f64.const 0.0)))
                  (else
                    (local.set $alive (i32.add (local.get $alive) (i32.const 1)))

                    (local.set $age (i32.load offset=4 align=4 (local.get $base)))
                    (local.set $atkLen (i32.load offset=8 align=4 (local.get $base)))
                    (if (i32.lt_s (local.get $age) (local.get $atkLen))
                      (then
                        (local.set $atk
                          (f64.sub (f64.const 0.5)
                            (f64.mul (f64.const 0.5)
                              (call $sin_half_pi
                                (f64.sub
                                  (f64.const 1.5707963267948966)
                                  (f64.div
                                    (f64.mul (f64.const 3.141592653589793) (f64.convert_i32_s (local.get $age)))
                                    (f64.convert_i32_s (local.get $atkLen)))))))))
                      (else
                        (local.set $atk (f64.const 1.0))))
                    (i32.store offset=4 align=4 (local.get $base) (i32.add (local.get $age) (i32.const 1)))

                    (local.set $sample (f64.const 0.0))

                    ;; 1. Impact thump oscillator with downward pitch glide.
                    (if (f64.ge (local.get $tEnv) (f64.const 1e-5))
                      (then
                        (local.set $fThump
                          (f64.min (local.get $nyquistSafe) (f64.load offset=24 align=8 (local.get $base))))
                        (local.set $pT
                          (f64.add (f64.load offset=16 align=8 (local.get $base))
                            (f64.mul (local.get $fThump) (local.get $twoPiOverSr))))
                        (if (f64.ge (local.get $pT) (f64.const 6.283185307179586))
                          (then (local.set $pT (f64.sub (local.get $pT) (f64.const 6.283185307179586)))))
                        (f64.store offset=16 align=8 (local.get $base) (local.get $pT))
                        (f64.store offset=24 align=8 (local.get $base)
                          (f64.max (f64.const 45.0) (f64.mul (local.get $fThump) (f64.const 0.9994))))
                        (local.set $sample
                          (f64.add (local.get $sample)
                            (f64.mul (call $sin_two_pi (local.get $pT)) (local.get $tEnv))))
                        (f64.store offset=32 align=8 (local.get $base)
                          (f64.mul (local.get $tEnv) (f64.load offset=40 align=8 (local.get $base))))))

                    ;; 2. Band-shaped surface texture noise + granular crunch modulation.
                    (if (f64.ge (local.get $nEnv) (f64.const 1e-5))
                      (then
                        ;; XorShift32 PRNG -> [-1, 1)
                        (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
                        (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
                        (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
                        (local.set $nIn
                          (f64.sub
                            (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.656612873077392578125e-10))
                            (f64.const 1.0)))

                        ;; TptSvf bandpass step
                        (local.set $ic1 (f64.load offset=136 align=8 (local.get $base)))
                        (local.set $ic2 (f64.load offset=144 align=8 (local.get $base)))
                        (local.set $a1 (f64.load offset=152 align=8 (local.get $base)))
                        (local.set $a2 (f64.load offset=160 align=8 (local.get $base)))
                        (local.set $v3 (f64.sub (local.get $nIn) (local.get $ic2)))
                        (local.set $v1
                          (f64.add (f64.mul (local.get $a1) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3))))
                        (local.set $v2
                          (f64.add (local.get $ic2)
                            (f64.add
                              (f64.mul (local.get $a2) (local.get $ic1))
                              (f64.mul (f64.load offset=168 align=8 (local.get $base)) (local.get $v3)))))
                        (f64.store offset=136 align=8 (local.get $base)
                          (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
                        (f64.store offset=144 align=8 (local.get $base)
                          (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))

                        (local.set $pulseRate (f64.load offset=64 align=8 (local.get $base)))
                        (if (f64.gt (local.get $pulseRate) (f64.const 0.0))
                          (then
                            (local.set $grainMod
                              (f64.add (f64.const 0.45)
                                (f64.mul (f64.const 0.55)
                                  (f64.abs (call $sin_pos (f64.mul (f64.convert_i32_s (local.get $age)) (local.get $pulseRate))))))))
                          (else
                            (local.set $grainMod (f64.const 1.0))))
                        (local.set $sample
                          (f64.add (local.get $sample)
                            (f64.mul (f64.mul (local.get $v1) (local.get $nEnv)) (local.get $grainMod))))
                        (f64.store offset=48 align=8 (local.get $base)
                          (f64.mul (local.get $nEnv) (f64.load offset=56 align=8 (local.get $base))))))

                    ;; 3. Modal resonances / rising bubble chirp.
                    (if (f64.ge (local.get $mEnv) (f64.const 1e-5))
                      (then
                        (local.set $f1
                          (f64.min (local.get $nyquistSafe) (f64.load offset=88 align=8 (local.get $base))))
                        (local.set $f2
                          (f64.min (local.get $nyquistSafe) (f64.load offset=96 align=8 (local.get $base))))
                        (if (f64.gt (local.get $f1) (f64.const 0.0))
                          (then
                            (local.set $p1
                              (f64.add (f64.load offset=72 align=8 (local.get $base))
                                (f64.mul (local.get $f1) (local.get $twoPiOverSr))))
                            (if (f64.ge (local.get $p1) (f64.const 6.283185307179586))
                              (then (local.set $p1 (f64.sub (local.get $p1) (f64.const 6.283185307179586)))))
                            (f64.store offset=72 align=8 (local.get $base) (local.get $p1))

                            (local.set $p2
                              (f64.add (f64.load offset=80 align=8 (local.get $base))
                                (f64.mul (local.get $f2) (local.get $twoPiOverSr))))
                            (if (f64.ge (local.get $p2) (f64.const 6.283185307179586))
                              (then (local.set $p2 (f64.sub (local.get $p2) (f64.const 6.283185307179586)))))
                            (f64.store offset=80 align=8 (local.get $base) (local.get $p2))

                            (if (i32.eq (i32.load offset=12 align=4 (local.get $base)) (i32.const 1))
                              (then
                                (f64.store offset=88 align=8 (local.get $base)
                                  (f64.min (local.get $nyquistSafe) (f64.mul (local.get $f1) (f64.const 1.0005))))
                                (f64.store offset=96 align=8 (local.get $base)
                                  (f64.min (local.get $nyquistSafe) (f64.mul (local.get $f2) (f64.const 1.0007))))))

                            (local.set $sample
                              (f64.add (local.get $sample)
                                (f64.mul
                                  (f64.add
                                    (f64.mul (f64.const 0.62) (call $sin_two_pi (local.get $p1)))
                                    (f64.mul (f64.const 0.38) (call $sin_two_pi (local.get $p2))))
                                  (local.get $mEnv))))))
                        (f64.store offset=104 align=8 (local.get $base)
                          (f64.mul (local.get $mEnv) (f64.load offset=112 align=8 (local.get $base))))))

                    (local.set $voiced (f64.mul (local.get $sample) (local.get $atk)))
                    (if (i32.ne (local.get $mono) (i32.const 0))
                      (then
                        (local.set $m (f64.mul (local.get $voiced) (f64.const 0.7071067811865476)))
                        (local.set $sumL (f64.add (local.get $sumL) (local.get $m)))
                        (local.set $sumR (f64.add (local.get $sumR) (local.get $m))))
                      (else
                        (local.set $sumL
                          (f64.add (local.get $sumL)
                            (f64.mul (local.get $voiced) (f64.load offset=120 align=8 (local.get $base)))))
                        (local.set $sumR
                          (f64.add (local.get $sumR)
                            (f64.mul (local.get $voiced) (f64.load offset=128 align=8 (local.get $base)))))))))))

            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (local.set $base (i32.add (local.get $base) (i32.const 192)))
            (br $slot_loop)))

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=1024 align=4 (local.get $off4) (f32.demote_f64 (f64.mul (local.get $sumL) (local.get $g))))
        (if (i32.ne (local.get $hasRight) (i32.const 0))
          (then
            (if (i32.eq (local.get $mono) (i32.const 0))
              (then
                (f32.store offset=17408 align=4 (local.get $off4) (f32.demote_f64 (f64.mul (local.get $sumR) (local.get $g))))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sample_loop)))

    ;; Fixed-Width v128 SIMD f32x4 soft-limit (0.85 * x / (0.85 + |x|)) + denormal flush.
    (local.set $c85 (f32x4.splat (f32.const 0.85)))
    (local.set $eps4 (f32x4.splat (f32.const 1e-20)))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $v4 (v128.load offset=1024 (local.get $off4)))
        (local.set $v4 (f32x4.div (f32x4.mul (local.get $c85) (local.get $v4)) (f32x4.add (local.get $c85) (f32x4.abs (local.get $v4)))))
        (local.set $v4 (v128.and (local.get $v4) (f32x4.gt (f32x4.abs (local.get $v4)) (local.get $eps4))))
        (v128.store offset=1024 (local.get $off4) (local.get $v4))
        (if (i32.ne (local.get $hasRight) (i32.const 0))
          (then
            (if (i32.ne (local.get $mono) (i32.const 0))
              (then (v128.store offset=17408 (local.get $off4) (local.get $v4)))
              (else
                (local.set $v4 (v128.load offset=17408 (local.get $off4)))
                (local.set $v4 (f32x4.div (f32x4.mul (local.get $c85) (local.get $v4)) (f32x4.add (local.get $c85) (f32x4.abs (local.get $v4)))))
                (local.set $v4 (v128.and (local.get $v4) (f32x4.gt (f32x4.abs (local.get $v4)) (local.get $eps4))))
                (v128.store offset=17408 (local.get $off4) (local.get $v4))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)
      )
    )
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $outL (call $soft_limit (f64.promote_f32 (f32.load offset=1024 align=4 (local.get $off4)))))
        (f32.store offset=1024 align=4 (local.get $off4) (f32.demote_f64 (local.get $outL)))
        (if (i32.ne (local.get $hasRight) (i32.const 0))
          (then
            (if (i32.ne (local.get $mono) (i32.const 0))
              (then (local.set $outR (local.get $outL)))
              (else (local.set $outR (call $soft_limit (f64.promote_f32 (f32.load offset=17408 align=4 (local.get $off4))))))
            )
            (f32.store offset=17408 align=4 (local.get $off4) (f32.demote_f64 (local.get $outR)))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; End-of-block denormal flush & activeVoices/noiseRng persistence.
    (local.set $v (i32.const 0))
    (local.set $base (i32.const 64))
    (block $done_flush
      (loop $flush_loop
        (br_if $done_flush (i32.ge_s (local.get $v) (i32.const 4)))
        (if (i32.ne (i32.load align=4 (local.get $base)) (i32.const 0))
          (then
            (f64.store offset=136 align=8 (local.get $base)
              (call $flush_denormal (f64.load offset=136 align=8 (local.get $base))))
            (f64.store offset=144 align=8 (local.get $base)
              (call $flush_denormal (f64.load offset=144 align=8 (local.get $base))))))
        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (local.set $base (i32.add (local.get $base) (i32.const 192)))
        (br $flush_loop)))

    (if (i32.and (f64.le (local.get $g) (f64.const 1e-6)) (f64.eq (local.get $targetGain) (f64.const 0.0)))
      (then (f64.store align=8 (i32.const 0) (f64.const 0.0)))
      (else (f64.store align=8 (i32.const 0) (call $flush_denormal (local.get $g)))))
    (i32.store align=4 (i32.const 40) (local.get $rng))
    (i32.store align=4 (i32.const 44) (local.get $alive))))
