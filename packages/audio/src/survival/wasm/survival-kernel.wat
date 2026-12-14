;; Zero-import WAT/WASM DSP synthesis kernel for `@arcward/audio` `SurvivalVoice`
;; (`packages/audio/src/survival/voice.ts`).
;;
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously in
;; `AudioWorkletGlobalScope`, Web Workers, and Node with zero dynamic allocation per block.
;;
;; Linear memory layout (1 page = 65,536 bytes):
;;   i32 / u32 header (bytes 0..15):
;;     0: rngState (u32 XorShift32 state, non-zero)
;;     4: hasAir   (i32 0 | 1)
;;     8: mono     (i32 0 | 1)
;;     12: anyCue  (i32 0 | 1)
;;   f64 scalars & SVF state (bytes 16..271, 8-byte aligned, view index i = (byte - 16)/8):
;;     0  (16):  dt
;;     1  (24):  breathPhase
;;     2  (32):  breathInc    (breathHz * dt)
;;     3  (40):  bAmp
;;     4  (48):  heartPhase
;;     5  (56):  heartInc     (heartHz * dt)
;;     6  (64):  hAmp
;;     7  (72):  hearthPhaseA
;;     8  (80):  hearthPhaseB
;;     9  (88):  hearthIncA   (hearthHzA * dt)
;;     10 (96):  hearthIncB   (hearthHzB * dt)
;;     11 (104): shAmp
;;     12..16 (112..144): breathBp   [ic1, ic2, a1, a2, a3]
;;     17..21 (152..184): shelterLp  [ic1, ic2, a1, a2, a3]
;;     22..26 (192..224): cueNoiseBp [ic1, ic2, a1, a2, a3]
;;   f64 cue profiles table (bytes 272..511, 6 profiles * 40 B):
;;     +0 baseFreqHz, +8 freqDelta, +16 harmonicRatio, +24 harmonicMix, +32 noiseMix
;;   SoA cue slots (POOL_SIZE = 8, bytes 512..815):
;;     512 + s:    slotCode      (u8)
;;     520 + s:    slotInternal  (u8)
;;     528 + 4*s:  slotAgeS      (f32)
;;     560 + 4*s:  slotDecayS    (f32)
;;     592 + 4*s:  slotAmp       (f32)
;;     624 + 4*s:  slotLeftGain  (f32)
;;     656 + 4*s:  slotRightGain (f32)
;;     688 + 8*s:  slotPhaseA    (f64)
;;     752 + 8*s:  slotPhaseB    (f64)
;;   f32 outputs (up to 4,096 frames per invocation):
;;     1024..17407:  outL (4096 * f32)
;;     17408..33791: outR (4096 * f32)

(module
  (memory (export "mem") 1 1)

  (func $flush (param $v f64) (result f64)
    (select
      (local.get $v)
      (f64.const 0.0)
      (f64.gt (f64.abs (local.get $v)) (f64.const 1e-20))
    )
  )

  (func $wrapUnit (param $p f64) (result f64)
    (f64.sub (local.get $p) (f64.floor (local.get $p)))
  )

  ;; XorShift32 PRNG matching `XorShift32.next()` in `packages/audio/src/soundscape/dsp.ts`.
  (func $nextRng (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 0) (local.get $x))
    (f64.sub
      (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 4.656612873077393e-10))
      (f64.const 1.0)
    )
  )

  ;; TPT Zavalishin SVF step (`isLow = 0` -> bandpass `v1`; `isLow = 1` -> lowpass `v2`).
  (func $stepSvf (param $base i32) (param $x f64) (param $isLow i32) (result f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $a2 f64)
    (if (f64.ne (local.get $x) (local.get $x)) (then (local.set $x (f64.const 0.0))))
    (local.set $ic1 (f64.load (local.get $base)))
    (local.set $ic2 (f64.load offset=8 (local.get $base)))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $a2 (f64.load offset=24 (local.get $base)))
    (local.set $v1
      (f64.add
        (f64.mul (f64.load offset=16 (local.get $base)) (local.get $ic1))
        (f64.mul (local.get $a2) (local.get $v3))
      )
    )
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add
          (f64.mul (local.get $a2) (local.get $ic1))
          (f64.mul (f64.load offset=32 (local.get $base)) (local.get $v3))
        )
      )
    )
    (f64.store (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (select (local.get $v2) (local.get $v1) (local.get $isLow))
  )

  (func $flushSvf (param $base i32)
    (f64.store (local.get $base) (call $flush (f64.load (local.get $base))))
    (f64.store offset=8 (local.get $base) (call $flush (f64.load offset=8 (local.get $base))))
  )

  ;; Cody-Waite range-reduced exp(x) accurate to < 1e-11 across [-40, 40].
  (func $exp (param $x f64) (result f64)
    (local $nf f64)
    (local $r f64)
    (local $p f64)
    (if (f64.ne (local.get $x) (local.get $x)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $x) (f64.const -40.0)) (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $x) (f64.const 40.0)) (then (return (f64.const 2.3538526683702e17))))
    (local.set $nf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $nf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $nf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (f64.const 2.48015873015873e-5))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.add (i64.trunc_f64_s (local.get $nf)) (i64.const 1023)) (i64.const 52)))
    )
  )

  ;; Quadrant-reduced sin(x) accurate to < 2e-11 for bounded angles (NaN-safe).
  (func $sin (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $r2 f64)
    (local $p f64)
    (if (f64.ne (local.get $x) (local.get $x)) (then (return (f64.const 0.0))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $k (i32.and (i32.wrap_i64 (i64.trunc_f64_s (local.get $kf))) (i32.const 3)))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963267948966))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (if (i32.and (local.get $k) (i32.const 1))
      (then
        (local.set $p (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r2) (f64.const -2.7557319223985893e-7))))
        (local.set $p (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.5) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p))))
      )
      (else
        (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))))
        (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.mul (local.get $r) (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p)))))
      )
    )
    (select (f64.neg (local.get $p)) (local.get $p) (i32.and (local.get $k) (i32.const 2)))
  )

  ;; Renders `count` samples (1..4096) into outL/outR using preloaded memory state.
  ;; Returns rendered sample count, or 0 if `count` is out of range.
  (func (export "renderBlock") (param $count i32) (result i32)
    (local $i i32)
    (local $s i32)
    (local $hasAir i32)
    (local $mono i32)
    (local $anyCue i32)
    (local $hasBreath i32)
    (local $hasHeart i32)
    (local $hasShelter i32)

    (local $dt f64)
    (local $bPhase f64)
    (local $bInc f64)
    (local $bGain f64)
    (local $hPhase f64)
    (local $hInc f64)
    (local $hGain f64)
    (local $hPhaseA f64)
    (local $hPhaseB f64)
    (local $hIncA f64)
    (local $hIncB f64)
    (local $shAmp f64)

    (local $l f64)
    (local $r f64)
    (local $env f64)
    (local $d f64)
    (local $sample f64)
    (local $amp f64)
    (local $age f64)
    (local $decay f64)
    (local $pitchT f64)
    (local $freq f64)
    (local $pA f64)
    (local $pB f64)
    (local $hMix f64)
    (local $nMix f64)
    (local $lg f64)
    (local $rg f64)
    (local $profOff i32)
    (local $s4 i32)
    (local $s8 i32)
    (local $off i32)
    (local $vL v128)
    (local $vR v128)
    (local $eps4 v128)
    (local $half4 v128)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.gt_s (local.get $count) (i32.const 4096)))
      (then (return (i32.const 0)))
    )

    (local.set $hasAir (i32.load (i32.const 4)))
    (local.set $mono (i32.load (i32.const 8)))
    (local.set $anyCue (i32.load (i32.const 12)))

    (local.set $dt (f64.load (i32.const 16)))
    (local.set $bPhase (f64.load (i32.const 24)))
    (local.set $bInc (f64.load (i32.const 32)))
    (local.set $bGain (f64.load (i32.const 40)))
    (local.set $hasBreath (f64.gt (local.get $bGain) (f64.const 1e-4)))
    (local.set $bGain (f64.mul (local.get $bGain) (f64.const 0.48)))

    (local.set $hPhase (f64.load (i32.const 48)))
    (local.set $hInc (f64.load (i32.const 56)))
    (local.set $hGain (f64.load (i32.const 64)))
    (local.set $hasHeart (f64.gt (local.get $hGain) (f64.const 1e-4)))
    (local.set $hGain (f64.mul (local.get $hGain) (f64.const 0.34)))

    (local.set $hPhaseA (f64.load (i32.const 72)))
    (local.set $hPhaseB (f64.load (i32.const 80)))
    (local.set $hIncA (f64.load (i32.const 88)))
    (local.set $hIncB (f64.load (i32.const 96)))
    (local.set $shAmp (f64.load (i32.const 104)))
    (local.set $hasShelter (f64.gt (local.get $shAmp) (f64.const 1e-4)))

    (local.set $i (i32.const 0))
    (loop $frame_loop
      (local.set $l (f64.const 0.0))
      (local.set $r (f64.const 0.0))

      ;; 1. Suit/visor breath cycle.
      (if (local.get $hasBreath)
        (then
          (local.set $bPhase (call $wrapUnit (f64.add (local.get $bPhase) (local.get $bInc))))
          (local.set $env (f64.const 0.0))
          (if (f64.lt (local.get $bPhase) (f64.const 0.44))
            (then
              (local.set $env (call $sin (f64.mul (f64.div (local.get $bPhase) (f64.const 0.44)) (f64.const 3.141592653589793))))
            )
            (else
              (if (i32.and (f64.ge (local.get $bPhase) (f64.const 0.5)) (f64.lt (local.get $bPhase) (f64.const 0.92)))
                (then
                  (local.set $env
                    (f64.mul
                      (f64.const 0.72)
                      (call $sin
                        (f64.mul
                          (f64.div (f64.sub (local.get $bPhase) (f64.const 0.5)) (f64.const 0.42))
                          (f64.const 3.141592653589793)
                        )
                      )
                    )
                  )
                )
              )
            )
          )
          (local.set $sample
            (f64.mul
              (f64.mul (call $stepSvf (i32.const 112) (call $nextRng) (i32.const 0)) (local.get $env))
              (local.get $bGain)
            )
          )
          (local.set $l (f64.add (local.get $l) (local.get $sample)))
          (local.set $r (f64.add (local.get $r) (local.get $sample)))
        )
      )

      ;; 2. Two-impulse cardiac lub-dub thump (S1 at 0.04, S2 at 0.25).
      (if (local.get $hasHeart)
        (then
          (local.set $hPhase (call $wrapUnit (f64.add (local.get $hPhase) (local.get $hInc))))
          (local.set $env (f64.const 0.0))
          (if (f64.lt (local.get $hPhase) (f64.const 0.12))
            (then
              (local.set $d (f64.div (f64.sub (local.get $hPhase) (f64.const 0.04)) (f64.const 0.035)))
              (local.set $env
                (f64.mul
                  (call $exp (f64.neg (f64.mul (local.get $d) (local.get $d))))
                  (call $sin (f64.mul (f64.div (local.get $hPhase) (f64.const 0.12)) (f64.const 7.853981633974483)))
                )
              )
            )
            (else
              (if (i32.and (f64.ge (local.get $hPhase) (f64.const 0.2)) (f64.lt (local.get $hPhase) (f64.const 0.34)))
                (then
                  (local.set $d (f64.div (f64.sub (local.get $hPhase) (f64.const 0.25)) (f64.const 0.028)))
                  (local.set $env
                    (f64.mul
                      (f64.const 0.72)
                      (f64.mul
                        (call $exp (f64.neg (f64.mul (local.get $d) (local.get $d))))
                        (call $sin
                          (f64.mul
                            (f64.div (f64.sub (local.get $hPhase) (f64.const 0.2)) (f64.const 0.14))
                            (f64.const 7.853981633974483)
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
          (local.set $sample (f64.mul (local.get $env) (local.get $hGain)))
          (local.set $l (f64.add (local.get $l) (local.get $sample)))
          (local.set $r (f64.add (local.get $r) (local.get $sample)))
        )
      )

      ;; 3. Warm enclosed shelter hearth drone.
      (if (local.get $hasShelter)
        (then
          (local.set $hPhaseA (call $wrapUnit (f64.add (local.get $hPhaseA) (local.get $hIncA))))
          (local.set $hPhaseB (call $wrapUnit (f64.add (local.get $hPhaseB) (local.get $hIncB))))
          (local.set $sample
            (f64.mul
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.mul (f64.const 0.58) (call $sin (f64.mul (local.get $hPhaseA) (f64.const 6.283185307179586))))
                    (f64.mul (f64.const 0.28) (call $sin (f64.mul (local.get $hPhaseB) (f64.const 6.283185307179586))))
                  )
                  (f64.const 0.065)
                )
                (f64.mul (call $stepSvf (i32.const 152) (call $nextRng) (i32.const 1)) (f64.const 0.22))
              )
              (local.get $shAmp)
            )
          )
          (local.set $l (f64.add (local.get $l) (local.get $sample)))
          (local.set $r (f64.add (local.get $r) (local.get $sample)))
        )
      )

      ;; 4. Polyphonic cue slots (0..7).
      (if (local.get $anyCue)
        (then
          (local.set $s (i32.const 0))
          (loop $slot_loop
            (block $slot_next
              (local.set $s4 (i32.shl (local.get $s) (i32.const 2)))
              (local.set $amp (f64.promote_f32 (f32.load offset=592 (local.get $s4))))
              (if (f64.le (local.get $amp) (f64.const 1e-4))
                (then (br $slot_next))
              )
              (if (i32.and
                    (i32.eqz (i32.load8_u offset=520 (local.get $s)))
                    (i32.eqz (local.get $hasAir))
                  )
                (then
                  (f32.store offset=592 (local.get $s4) (f32.const 0.0))
                  (br $slot_next)
                )
              )

              (local.set $age (f64.promote_f32 (f32.load offset=528 (local.get $s4))))
              (local.set $decay (f64.promote_f32 (f32.load offset=560 (local.get $s4))))
              (local.set $env (call $exp (f64.mul (f64.div (f64.neg (local.get $age)) (local.get $decay)) (f64.const 3.8))))
              (if (i32.or (f64.lt (local.get $env) (f64.const 1e-3)) (f64.gt (local.get $age) (f64.mul (local.get $decay) (f64.const 1.8))))
                (then
                  (f32.store offset=592 (local.get $s4) (f32.const 0.0))
                  (br $slot_next)
                )
              )

              (local.set $profOff
                (i32.add (i32.const 272) (i32.mul (i32.load8_u offset=512 (local.get $s)) (i32.const 40)))
              )
              (local.set $pitchT (f64.div (local.get $age) (local.get $decay)))
              (if (f64.lt (local.get $pitchT) (f64.const 0.0)) (then (local.set $pitchT (f64.const 0.0))))
              (if (f64.gt (local.get $pitchT) (f64.const 1.0)) (then (local.set $pitchT (f64.const 1.0))))
              (local.set $freq
                (f64.add
                  (f64.load offset=0 (local.get $profOff))
                  (f64.mul (f64.load offset=8 (local.get $profOff)) (local.get $pitchT))
                )
              )

              (local.set $s8 (i32.shl (local.get $s) (i32.const 3)))
              (local.set $pA
                (call $wrapUnit (f64.add (f64.load offset=688 (local.get $s8)) (f64.mul (local.get $freq) (local.get $dt))))
              )
              (local.set $pB
                (call $wrapUnit
                  (f64.add
                    (f64.load offset=752 (local.get $s8))
                    (f64.mul (f64.mul (local.get $freq) (f64.load offset=16 (local.get $profOff))) (local.get $dt))
                  )
                )
              )
              (f64.store offset=688 (local.get $s8) (local.get $pA))
              (f64.store offset=752 (local.get $s8) (local.get $pB))
              (f32.store offset=528 (local.get $s4) (f32.demote_f64 (f64.add (local.get $age) (local.get $dt))))

              (local.set $hMix (f64.load offset=24 (local.get $profOff)))
              (local.set $nMix (f64.load offset=32 (local.get $profOff)))
              (local.set $sample
                (f64.add
                  (f64.mul (call $sin (f64.mul (local.get $pA) (f64.const 6.283185307179586))) (f64.sub (f64.const 1.0) (local.get $hMix)))
                  (f64.mul (call $sin (f64.mul (local.get $pB) (f64.const 6.283185307179586))) (local.get $hMix))
                )
              )
              (if (f64.gt (local.get $nMix) (f64.const 0.0))
                (then
                  (local.set $sample
                    (f64.add
                      (local.get $sample)
                      (f64.mul (call $stepSvf (i32.const 192) (call $nextRng) (i32.const 0)) (local.get $nMix))
                    )
                  )
                )
              )
              (local.set $sample (f64.mul (local.get $sample) (f64.mul (local.get $amp) (local.get $env))))
              (if (local.get $mono)
                (then
                  (local.set $lg (f64.const 0.7071067811865476))
                  (local.set $rg (f64.const 0.7071067811865476))
                )
                (else
                  (local.set $lg (f64.promote_f32 (f32.load offset=624 (local.get $s4))))
                  (local.set $rg (f64.promote_f32 (f32.load offset=656 (local.get $s4))))
                )
              )
              (local.set $l (f64.add (local.get $l) (f64.mul (local.get $sample) (local.get $lg))))
              (local.set $r (f64.add (local.get $r) (f64.mul (local.get $sample) (local.get $rg))))
            )
            (local.set $s (i32.add (local.get $s) (i32.const 1)))
            (br_if $slot_loop (i32.lt_s (local.get $s) (i32.const 8)))
          )
        )
      )

      (local.set $off (i32.shl (local.get $i) (i32.const 2)))
      (f32.store offset=1024 (local.get $off) (f32.demote_f64 (local.get $l)))
      (f32.store offset=17408 (local.get $off) (f32.demote_f64 (local.get $r)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $frame_loop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Fixed-Width v128 SIMD f32x4 stereo/mono fold & denormal flush across 4-frame lanes.
    (local.set $eps4 (f32x4.splat (f32.const 1e-20)))
    (local.set $half4 (f32x4.splat (f32.const 0.5)))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vL (v128.load offset=1024 (local.get $off)))
        (local.set $vR (v128.load offset=17408 (local.get $off)))
        (if (local.get $mono)
          (then
            (local.set $vL (f32x4.mul (local.get $half4) (f32x4.add (local.get $vL) (local.get $vR))))
            (local.set $vL (v128.and (local.get $vL) (f32x4.gt (f32x4.abs (local.get $vL)) (local.get $eps4))))
            (v128.store offset=1024 (local.get $off) (local.get $vL))
            (v128.store offset=17408 (local.get $off) (local.get $vL))
          )
          (else
            (local.set $vL (v128.and (local.get $vL) (f32x4.gt (f32x4.abs (local.get $vL)) (local.get $eps4))))
            (local.set $vR (v128.and (local.get $vR) (f32x4.gt (f32x4.abs (local.get $vR)) (local.get $eps4))))
            (v128.store offset=1024 (local.get $off) (local.get $vL))
            (v128.store offset=17408 (local.get $off) (local.get $vR))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)
      )
    )
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $l (f64.promote_f32 (f32.load offset=1024 (local.get $off))))
        (local.set $r (f64.promote_f32 (f32.load offset=17408 (local.get $off))))
        (if (local.get $mono)
          (then
            (local.set $sample (call $flush (f64.mul (f64.const 0.5) (f64.add (local.get $l) (local.get $r)))))
            (f32.store offset=1024 (local.get $off) (f32.demote_f64 (local.get $sample)))
            (f32.store offset=17408 (local.get $off) (f32.demote_f64 (local.get $sample)))
          )
          (else
            (f32.store offset=1024 (local.get $off) (f32.demote_f64 (call $flush (local.get $l))))
            (f32.store offset=17408 (local.get $off) (f32.demote_f64 (call $flush (local.get $r))))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; Persist updated phase scalars & flush all 3 SVF state pairs at block end.
    (f64.store (i32.const 24) (local.get $bPhase))
    (f64.store (i32.const 48) (local.get $hPhase))
    (f64.store (i32.const 72) (local.get $hPhaseA))
    (f64.store (i32.const 80) (local.get $hPhaseB))
    (call $flushSvf (i32.const 112))
    (call $flushSvf (i32.const 152))
    (call $flushSvf (i32.const 192))

    (local.get $count)
  )
)
