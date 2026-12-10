;; Pure hand-written zero-import WebAssembly DSP kernel for `packages/audio/src/cave-drip/engine.ts`.
;; Static 1-page (65,536 B) linear memory, zero `memory.grow`, <= 4,096 B compiled binary.
;;
;; Memory layout (65,536 B total):
;;   0..255     stateF64[0..31]  (32 x f64 = 256 B): block params + mutable envelopes/phases/SVF states/peak
;;   320..343   voiceKindI32[0..5]   (6 x i32 = 24 B): 0 = drip chirp, 1 = rockfall rumble
;;   352..375   voiceAmpF32[0..5]    (6 x f32 = 24 B): voice amplitudes (f32-quantized to match JS Float32Array)
;;   384..407   voiceDecayF32[0..5]  (6 x f32 = 24 B): per-sample exponential decay multipliers
;;   416..439   voicePanLF32[0..5]   (6 x f32 = 24 B): left constant-power pan gains
;;   448..471   voicePanRF32[0..5]   (6 x f32 = 24 B): right constant-power pan gains
;;   480..527   voicePhaseF64[0..5]  (6 x f64 = 48 B): voice oscillator phases in [0, 1)
;;   528..575   voiceFreqF64[0..5]   (6 x f64 = 48 B): voice instantaneous frequencies (Hz)
;;   576..623   voiceSweepF64[0..5]  (6 x f64 = 48 B): drip chirp pitch sweep rates (Hz/s)
;;   640..655   stateI32[0..3]       (4 x i32 = 16 B): [0]=rngState, [1]=monoFlag, [2]=activeFlag, [3]=reserved
;;   1024..17407  outL (4096 x f32 = 16,384 B)
;;   17408..33791 outR (4096 x f32 = 16,384 B)
(module
  (memory (export "mem") 1 1)

  ;; Flush denormals (|x| <= 1e-20) and non-finite values to +0.0.
  (func $flushDenormal (param $x f64) (result f64)
    (local $ax f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (result f64)
      (i32.and
        (f64.gt (local.get $ax) (f64.const 1e-20))
        (f64.lt (local.get $ax) (f64.const 1e300)))
      (then (local.get $x))
      (else (f64.const 0)))
  )

  ;; Smooth C1 soft-clipper matching CaveDripEngine softClip (knee 0.72, headroom 0.26).
  (func $softClip (param $x f64) (result f64)
    (local $ax f64)
    (local $ex f64)
    (local $sh f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (result f64) (f64.le (local.get $ax) (f64.const 0.72))
      (then (local.get $x))
      (else
        (local.set $ex (f64.sub (local.get $ax) (f64.const 0.72)))
        (local.set $sh
          (f64.add
            (f64.const 0.72)
            (f64.div
              (f64.mul (f64.const 0.26) (local.get $ex))
              (f64.add (f64.const 0.26) (local.get $ex)))))
        (select
          (f64.neg (local.get $sh))
          (local.get $sh)
          (f64.lt (local.get $x) (f64.const 0)))))
  )

  ;; High-accuracy sin(2 * pi * turns) via quadrant reduction to [-pi/2, pi/2] + 9-term odd Horner series.
  (func $sinTurns (param $t f64) (result f64)
    (local $x f64)
    (local $u f64)
    (local $u2 f64)
    (local.set $t (f64.sub (local.get $t) (f64.floor (local.get $t))))
    (if (f64.lt (local.get $t) (f64.const 0.25))
      (then (local.set $x (local.get $t)))
      (else
        (if (f64.lt (local.get $t) (f64.const 0.75))
          (then (local.set $x (f64.sub (f64.const 0.5) (local.get $t))))
          (else (local.set $x (f64.sub (local.get $t) (f64.const 1.0)))))))
    (local.set $u (f64.mul (local.get $x) (f64.const 6.2831853071795864769)))
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (f64.mul
      (local.get $u)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $u2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $u2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $u2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $u2)
                      (f64.add
                        (f64.const 2.7557319223985893e-6)
                        (f64.mul
                          (local.get $u2)
                          (f64.add
                            (f64.const -2.505210838544172e-8)
                            (f64.mul
                              (local.get $u2)
                              (f64.add
                                (f64.const 1.6059043836821613e-10)
                                (f64.mul
                                  (local.get $u2)
                                  (f64.add
                                    (f64.const -7.647163731819816e-13)
                                    (f64.mul
                                      (local.get $u2)
                                      (f64.const 2.8114572543455206e-15))))))))))))))))))
  )

  ;; Render `frames` stereo/mono samples into outL (byte 1024) and outR (byte 17408).
  ;; If `flushEnd != 0`, applies end-of-block envelope zeroing and TPT SVF denormal flush.
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    ;; Block-invariant parameters
    (local $alpha f64)
    (local $dt f64)
    (local $maxDripFreq f64)
    (local $targetDraft f64)
    (local $targetHum f64)
    (local $targetGain f64)
    (local $masterFloor f64)
    (local $humHzADt f64)
    (local $humHzBDt f64)
    (local $humLfoDt f64)
    ;; TPT SVF coefficients
    (local $bpLa1 f64) (local $bpLa2 f64) (local $bpLa3 f64)
    (local $bpRa1 f64) (local $bpRa2 f64) (local $bpRa3 f64)
    (local $rmA1 f64)  (local $rmA2 f64)  (local $rmA3 f64)
    ;; Mutable scalar state
    (local $draftEnv f64)
    (local $humEnv f64)
    (local $gainEnv f64)
    (local $humPhaseA f64)
    (local $humPhaseB f64)
    (local $humLfoPhase f64)
    (local $bpLic1 f64) (local $bpLic2 f64)
    (local $bpRic1 f64) (local $bpRic2 f64)
    (local $rmIc1 f64)  (local $rmIc2 f64)
    (local $peak f64)
    (local $rng i32)
    (local $mono i32)
    (local $activeFlag i32)
    ;; Per-sample loop locals
    (local $i i32)
    (local $k i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $l f64)
    (local $r f64)
    (local $noise f64)
    (local $v3 f64) (local $v1 f64) (local $v2 f64)
    (local $g f64)
    (local $breathe f64)
    (local $hum f64)
    (local $amp f64)
    (local $panL f64) (local $panR f64)
    (local $freq f64) (local $ph f64)
    (local $drip f64)
    (local $master f64)
    (local $finalL f64) (local $finalR f64)
    (local $m f64)
    (local $a f64)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096))))

    ;; Load block parameters from stateF64[0..18]
    (local.set $alpha       (f64.load (i32.const 0)))
    (local.set $dt          (f64.load (i32.const 8)))
    (local.set $maxDripFreq (f64.load (i32.const 16)))
    (local.set $targetDraft (f64.load (i32.const 24)))
    (local.set $targetHum   (f64.load (i32.const 32)))
    (local.set $targetGain  (f64.load (i32.const 40)))
    (local.set $masterFloor (f64.load (i32.const 48)))
    (local.set $humHzADt    (f64.load (i32.const 56)))
    (local.set $humHzBDt    (f64.load (i32.const 64)))
    (local.set $humLfoDt    (f64.load (i32.const 72)))
    (local.set $bpLa1       (f64.load (i32.const 80)))
    (local.set $bpLa2       (f64.load (i32.const 88)))
    (local.set $bpLa3       (f64.load (i32.const 96)))
    (local.set $bpRa1       (f64.load (i32.const 104)))
    (local.set $bpRa2       (f64.load (i32.const 112)))
    (local.set $bpRa3       (f64.load (i32.const 120)))
    (local.set $rmA1        (f64.load (i32.const 128)))
    (local.set $rmA2        (f64.load (i32.const 136)))
    (local.set $rmA3        (f64.load (i32.const 144)))

    ;; Load mutable DSP state from stateF64[19..31] and stateI32[0..2]
    (local.set $draftEnv    (f64.load (i32.const 152)))
    (local.set $humEnv      (f64.load (i32.const 160)))
    (local.set $gainEnv     (f64.load (i32.const 168)))
    (local.set $humPhaseA   (f64.load (i32.const 176)))
    (local.set $humPhaseB   (f64.load (i32.const 184)))
    (local.set $humLfoPhase (f64.load (i32.const 192)))
    (local.set $bpLic1      (f64.load (i32.const 200)))
    (local.set $bpLic2      (f64.load (i32.const 208)))
    (local.set $bpRic1      (f64.load (i32.const 216)))
    (local.set $bpRic2      (f64.load (i32.const 224)))
    (local.set $rmIc1       (f64.load (i32.const 232)))
    (local.set $rmIc2       (f64.load (i32.const 240)))
    (local.set $peak        (f64.load (i32.const 248)))
    (local.set $rng         (i32.load (i32.const 640)))
    (local.set $mono        (i32.load (i32.const 644)))
    (local.set $activeFlag  (i32.load (i32.const 648)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        ;; Envelope smoothing
        (local.set $draftEnv
          (f64.add (local.get $draftEnv)
            (f64.mul (f64.sub (local.get $targetDraft) (local.get $draftEnv)) (local.get $alpha))))
        (local.set $humEnv
          (f64.add (local.get $humEnv)
            (f64.mul (f64.sub (local.get $targetHum) (local.get $humEnv)) (local.get $alpha))))
        (local.set $gainEnv
          (f64.add (local.get $gainEnv)
            (f64.mul (f64.sub (local.get $targetGain) (local.get $gainEnv)) (local.get $alpha))))

        (local.set $l (f64.const 0))
        (local.set $r (f64.const 0))

        ;; 1. Subterranean cavern air & draft breath (stereo TPT SVF bandpass)
        (if (f64.gt (local.get $draftEnv) (f64.const 1e-6))
          (then
            ;; Left draft noise + TPT SVF bandpass
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
            (local.set $noise
              (f64.sub
                (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.6566128730773926e-10))
                (f64.const 1.0)))
            (local.set $v3 (f64.sub (local.get $noise) (local.get $bpLic2)))
            (local.set $v1
              (f64.add
                (f64.mul (local.get $bpLa1) (local.get $bpLic1))
                (f64.mul (local.get $bpLa2) (local.get $v3))))
            (local.set $v2
              (f64.add
                (local.get $bpLic2)
                (f64.add
                  (f64.mul (local.get $bpLa2) (local.get $bpLic1))
                  (f64.mul (local.get $bpLa3) (local.get $v3)))))
            (if (i32.and
                  (f64.lt (f64.abs (local.get $v1)) (f64.const 1e300))
                  (f64.lt (f64.abs (local.get $v2)) (f64.const 1e300)))
              (then
                (local.set $bpLic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $bpLic1)))
                (local.set $bpLic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $bpLic2))))
              (else
                (local.set $bpLic1 (f64.const 0))
                (local.set $bpLic2 (f64.const 0))
                (local.set $v1 (f64.const 0))))
            (local.set $g (f64.mul (local.get $draftEnv) (f64.const 0.19)))
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $v1) (local.get $g))))

            ;; Right draft noise + TPT SVF bandpass
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
            (local.set $noise
              (f64.sub
                (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.6566128730773926e-10))
                (f64.const 1.0)))
            (local.set $v3 (f64.sub (local.get $noise) (local.get $bpRic2)))
            (local.set $v1
              (f64.add
                (f64.mul (local.get $bpRa1) (local.get $bpRic1))
                (f64.mul (local.get $bpRa2) (local.get $v3))))
            (local.set $v2
              (f64.add
                (local.get $bpRic2)
                (f64.add
                  (f64.mul (local.get $bpRa2) (local.get $bpRic1))
                  (f64.mul (local.get $bpRa3) (local.get $v3)))))
            (if (i32.and
                  (f64.lt (f64.abs (local.get $v1)) (f64.const 1e300))
                  (f64.lt (f64.abs (local.get $v2)) (f64.const 1e300)))
              (then
                (local.set $bpRic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $bpRic1)))
                (local.set $bpRic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $bpRic2))))
              (else
                (local.set $bpRic1 (f64.const 0))
                (local.set $bpRic2 (f64.const 0))
                (local.set $v1 (f64.const 0))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $v1) (local.get $g))))))

        ;; 2. Metallic Undercroft resonant fifth hum (WCAG-safe slow LFO)
        (if (f64.gt (local.get $humEnv) (f64.const 1e-6))
          (then
            (local.set $humPhaseA (f64.add (local.get $humPhaseA) (local.get $humHzADt)))
            (local.set $humPhaseA (f64.sub (local.get $humPhaseA) (f64.floor (local.get $humPhaseA))))
            (local.set $humPhaseB (f64.add (local.get $humPhaseB) (local.get $humHzBDt)))
            (local.set $humPhaseB (f64.sub (local.get $humPhaseB) (f64.floor (local.get $humPhaseB))))
            (local.set $humLfoPhase (f64.add (local.get $humLfoPhase) (local.get $humLfoDt)))
            (local.set $humLfoPhase (f64.sub (local.get $humLfoPhase) (f64.floor (local.get $humLfoPhase))))
            (local.set $breathe
              (f64.add
                (f64.const 0.74)
                (f64.mul (f64.const 0.26) (call $sinTurns (local.get $humLfoPhase)))))
            (local.set $hum
              (f64.mul
                (f64.mul
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.64) (call $sinTurns (local.get $humPhaseA)))
                      (f64.mul (f64.const 0.36) (call $sinTurns (local.get $humPhaseB))))
                    (f64.const 0.07))
                  (local.get $breathe))
                (local.get $humEnv)))
            (local.set $l (f64.add (local.get $l) (local.get $hum)))
            (local.set $r (f64.add (local.get $r) (local.get $hum)))))

        ;; 3. Fixed 6-voice stalactite drips & rockfall rumbles
        (local.set $k (i32.const 0))
        (block $voicesDone
          (loop $voiceLoop
            (br_if $voicesDone (i32.ge_s (local.get $k) (i32.const 6)))
            (local.set $off4 (i32.shl (local.get $k) (i32.const 2)))
            (local.set $amp (f64.promote_f32 (f32.load (i32.add (i32.const 352) (local.get $off4)))))
            (if (f64.le (local.get $amp) (f64.const 1e-6))
              (then
                (f32.store (i32.add (i32.const 352) (local.get $off4)) (f32.const 0)))
              (else
                (local.set $panL (f64.promote_f32 (f32.load (i32.add (i32.const 416) (local.get $off4)))))
                (local.set $panR (f64.promote_f32 (f32.load (i32.add (i32.const 448) (local.get $off4)))))
                (if (i32.eq (i32.load (i32.add (i32.const 320) (local.get $off4))) (i32.const 1))
                  (then
                    ;; Rockfall rumble: lowpass-filtered noise
                    (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
                    (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
                    (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
                    (local.set $noise
                      (f64.sub
                        (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.6566128730773926e-10))
                        (f64.const 1.0)))
                    (local.set $v3 (f64.sub (local.get $noise) (local.get $rmIc2)))
                    (local.set $v1
                      (f64.add
                        (f64.mul (local.get $rmA1) (local.get $rmIc1))
                        (f64.mul (local.get $rmA2) (local.get $v3))))
                    (local.set $v2
                      (f64.add
                        (local.get $rmIc2)
                        (f64.add
                          (f64.mul (local.get $rmA2) (local.get $rmIc1))
                          (f64.mul (local.get $rmA3) (local.get $v3)))))
                    (if (i32.and
                          (f64.lt (f64.abs (local.get $v1)) (f64.const 1e300))
                          (f64.lt (f64.abs (local.get $v2)) (f64.const 1e300)))
                      (then
                        (local.set $rmIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $rmIc1)))
                        (local.set $rmIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $rmIc2))))
                      (else
                        (local.set $rmIc1 (f64.const 0))
                        (local.set $rmIc2 (f64.const 0))
                        (local.set $v2 (f64.const 0))))
                    (local.set $drip (f64.mul (local.get $v2) (local.get $amp)))
                    (local.set $l (f64.add (local.get $l) (f64.mul (local.get $drip) (local.get $panL))))
                    (local.set $r (f64.add (local.get $r) (f64.mul (local.get $drip) (local.get $panR)))))
                  (else
                    ;; Rising-pitch stalactite water drip + opposite-ear cavern wall early reflection
                    (local.set $off8 (i32.shl (local.get $k) (i32.const 3)))
                    (local.set $freq
                      (f64.min
                        (local.get $maxDripFreq)
                        (f64.add
                          (f64.load (i32.add (i32.const 528) (local.get $off8)))
                          (f64.mul (f64.load (i32.add (i32.const 576) (local.get $off8))) (local.get $dt)))))
                    (f64.store (i32.add (i32.const 528) (local.get $off8)) (local.get $freq))
                    (local.set $ph
                      (f64.add
                        (f64.load (i32.add (i32.const 480) (local.get $off8)))
                        (f64.mul (local.get $freq) (local.get $dt))))
                    (local.set $ph (f64.sub (local.get $ph) (f64.floor (local.get $ph))))
                    (f64.store (i32.add (i32.const 480) (local.get $off8)) (local.get $ph))
                    (local.set $drip (f64.mul (call $sinTurns (local.get $ph)) (local.get $amp)))
                    (local.set $l
                      (f64.add
                        (local.get $l)
                        (f64.mul (local.get $drip)
                          (f64.add (local.get $panL) (f64.mul (local.get $panR) (f64.const 0.22))))))
                    (local.set $r
                      (f64.add
                        (local.get $r)
                        (f64.mul (local.get $drip)
                          (f64.add (local.get $panR) (f64.mul (local.get $panL) (f64.const 0.22))))))))
                ;; Decay voice amp (f32-quantized to match JS Float32Array)
                (f32.store
                  (i32.add (i32.const 352) (local.get $off4))
                  (f32.demote_f64
                    (f64.mul
                      (local.get $amp)
                      (f64.promote_f32 (f32.load (i32.add (i32.const 384) (local.get $off4)))))))))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $voiceLoop)))

        ;; Master gain, soft-clip, denormal flush, mono fold-down, peak tracking & f32 output write
        (local.set $master (f64.max (local.get $gainEnv) (local.get $masterFloor)))
        (local.set $finalL (call $flushDenormal (call $softClip (f64.mul (local.get $l) (local.get $master)))))
        (local.set $finalR (call $flushDenormal (call $softClip (f64.mul (local.get $r) (local.get $master)))))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (if (local.get $mono)
          (then
            (local.set $m (call $flushDenormal (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR)))))
            (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $m)))
            (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (local.get $m)))
            (local.set $a (f64.abs (local.get $m)))
            (if (f64.gt (local.get $a) (local.get $peak)) (then (local.set $peak (local.get $a)))))
          (else
            (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $finalL)))
            (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (local.get $finalR)))
            (local.set $a (f64.max (f64.abs (local.get $finalL)) (f64.abs (local.get $finalR))))
            (if (f64.gt (local.get $a) (local.get $peak)) (then (local.set $peak (local.get $a))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sampleLoop)))

    ;; End-of-block envelope cleanup and TPT SVF denormal flush
    (if (local.get $flushEnd)
      (then
        (if (i32.eqz (local.get $activeFlag))
          (then
            (if (f64.le (local.get $draftEnv) (f64.const 1e-6)) (then (local.set $draftEnv (f64.const 0))))
            (if (f64.le (local.get $humEnv) (f64.const 1e-6)) (then (local.set $humEnv (f64.const 0))))))
        (local.set $bpLic1 (call $flushDenormal (local.get $bpLic1)))
        (local.set $bpLic2 (call $flushDenormal (local.get $bpLic2)))
        (local.set $bpRic1 (call $flushDenormal (local.get $bpRic1)))
        (local.set $bpRic2 (call $flushDenormal (local.get $bpRic2)))
        (local.set $rmIc1  (call $flushDenormal (local.get $rmIc1)))
        (local.set $rmIc2  (call $flushDenormal (local.get $rmIc2)))))

    ;; Store updated mutable state back to stateF64[19..31] and stateI32[0]
    (f64.store (i32.const 152) (local.get $draftEnv))
    (f64.store (i32.const 160) (local.get $humEnv))
    (f64.store (i32.const 168) (local.get $gainEnv))
    (f64.store (i32.const 176) (local.get $humPhaseA))
    (f64.store (i32.const 184) (local.get $humPhaseB))
    (f64.store (i32.const 192) (local.get $humLfoPhase))
    (f64.store (i32.const 200) (local.get $bpLic1))
    (f64.store (i32.const 208) (local.get $bpLic2))
    (f64.store (i32.const 216) (local.get $bpRic1))
    (f64.store (i32.const 224) (local.get $bpRic2))
    (f64.store (i32.const 232) (local.get $rmIc1))
    (f64.store (i32.const 240) (local.get $rmIc2))
    (f64.store (i32.const 248) (local.get $peak))
    (i32.store (i32.const 640) (local.get $rng))
  )
)
