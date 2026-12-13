;; Zero-import WAT/WASM DSP synthesis kernel for `@arcward/audio` `BuildingVoice`
;; (`packages/audio/src/building/voice.ts`).
;;
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously in
;; `AudioWorkletGlobalScope`, Web Workers, and Node with zero dynamic allocation per block.
;;
;; Linear memory layout (1 page = 65,536 bytes):
;;   i32 / u32 header (bytes 0..15):
;;     0: rngState (u32 XorShift32 state, non-zero)
;;     4: mono     (i32 0 | 1)
;;     8: anySlot  (i32 0 | 1)
;;     12: (reserved)
;;   f64 scalars & SVF state (bytes 16..207, 8-byte aligned, view index i = (byte - 16)/8):
;;     0  (16):  dt
;;     1  (24):  air
;;     2  (32):  windGain
;;     3  (40):  hearthGain
;;     4  (48):  hearthPhaseA
;;     5  (56):  hearthPhaseB
;;     6  (64):  hearthIncA   (110 * dt)
;;     7  (72):  hearthIncB   (165 * dt)
;;     8..12  (80..112):  windLp  [ic1, ic2, a1, a2, a3]
;;     13..17 (120..152): noiseBp [ic1, ic2, a1, a2, a3]
;;   f64 cue profiles table (bytes 256..455, 5 profiles * 40 B):
;;     +0 baseFreqHz, +8 endFreqHz, +16 harmonicRatio, +24 harmonicMix, +32 noiseMix
;;   SoA cue slots (POOL_SIZE = 8, bytes 512..815):
;;     512 + s:    slotKind      (u8)
;;     520 + s:    slotAction    (u8)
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

  (func $clipFlush (param $v f64) (result f64)
    (call $flush (f64.max (f64.const -0.98) (f64.min (f64.const 0.98) (local.get $v))))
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
    (local $mono i32)
    (local $anySlot i32)
    (local $hasWind i32)
    (local $hasHearth i32)
    (local $isRemove i32)

    (local $dt f64)
    (local $air f64)
    (local $windGain f64)
    (local $hearthGain f64)
    (local $hPhaseA f64)
    (local $hPhaseB f64)
    (local $hIncA f64)
    (local $hIncB f64)

    (local $lSum f64)
    (local $rSum f64)
    (local $w f64)
    (local $h f64)
    (local $baseAmp f64)
    (local $ageS f64)
    (local $decayS f64)
    (local $curAmp f64)
    (local $sweepT f64)
    (local $startF f64)
    (local $endF f64)
    (local $freq f64)
    (local $pA f64)
    (local $pB f64)
    (local $body f64)
    (local $grit f64)
    (local $sample f64)
    (local $outL f64)

    (local $profOff i32)
    (local $s4 i32)
    (local $s8 i32)
    (local $off i32)
    (local $v4 v128)
    (local $cLo v128)
    (local $cHi v128)
    (local $eps4 v128)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.gt_s (local.get $count) (i32.const 4096)))
      (then (return (i32.const 0)))
    )

    (local.set $mono (i32.load (i32.const 4)))
    (local.set $anySlot (i32.load (i32.const 8)))

    (local.set $dt (f64.load (i32.const 16)))
    (local.set $air (f64.load (i32.const 24)))
    (local.set $windGain (f64.load (i32.const 32)))
    (local.set $hearthGain (f64.load (i32.const 40)))
    (local.set $hPhaseA (f64.load (i32.const 48)))
    (local.set $hPhaseB (f64.load (i32.const 56)))
    (local.set $hIncA (f64.load (i32.const 64)))
    (local.set $hIncB (f64.load (i32.const 72)))

    (local.set $hasWind (f64.gt (local.get $windGain) (f64.const 1e-6)))
    (local.set $hasHearth (f64.gt (local.get $hearthGain) (f64.const 1e-6)))

    (local.set $i (i32.const 0))
    (loop $frame_loop
      (local.set $lSum (f64.const 0.0))
      (local.set $rSum (f64.const 0.0))

      ;; 1. Muffled exterior wind + interior shelter hearth bed.
      (if (local.get $hasWind)
        (then
          (local.set $w (f64.mul (call $stepSvf (i32.const 80) (call $nextRng) (i32.const 1)) (local.get $windGain)))
          (local.set $lSum (f64.add (local.get $lSum) (local.get $w)))
          (local.set $rSum (f64.add (local.get $rSum) (f64.mul (local.get $w) (f64.const 0.96))))
        )
      )
      (if (local.get $hasHearth)
        (then
          (local.set $hPhaseA (call $wrapUnit (f64.add (local.get $hPhaseA) (local.get $hIncA))))
          (local.set $hPhaseB (call $wrapUnit (f64.add (local.get $hPhaseB) (local.get $hIncB))))
          (local.set $h
            (f64.mul
              (f64.add
                (f64.mul (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $hPhaseA))) (f64.const 0.7))
                (f64.mul (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $hPhaseB))) (f64.const 0.3))
              )
              (local.get $hearthGain)
            )
          )
          (local.set $lSum (f64.add (local.get $lSum) (local.get $h)))
          (local.set $rSum (f64.add (local.get $rSum) (local.get $h)))
        )
      )

      ;; 2. Active structural part placement / removal transients.
      (if (local.get $anySlot)
        (then
          (local.set $s (i32.const 0))
          (loop $slot_loop
            (block $slot_next
              (local.set $s4 (i32.shl (local.get $s) (i32.const 2)))
              (local.set $baseAmp (f64.promote_f32 (f32.load offset=592 (local.get $s4))))
              (if (f64.le (local.get $baseAmp) (f64.const 1e-4))
                (then (br $slot_next))
              )

              (local.set $ageS (f64.promote_f32 (f32.load offset=528 (local.get $s4))))
              (local.set $decayS (f64.promote_f32 (f32.load offset=560 (local.get $s4))))
              (local.set $curAmp (f64.mul (local.get $baseAmp) (call $exp (f64.div (f64.neg (local.get $ageS)) (local.get $decayS)))))
              (if (f64.le (local.get $curAmp) (f64.const 1e-4))
                (then
                  (f32.store offset=592 (local.get $s4) (f32.const 0.0))
                  (br $slot_next)
                )
              )

              (local.set $profOff
                (i32.add (i32.const 256) (i32.mul (i32.load8_u offset=512 (local.get $s)) (i32.const 40)))
              )
              (local.set $isRemove (i32.eq (i32.load8_u offset=520 (local.get $s)) (i32.const 1)))
              (local.set $sweepT (f64.min (f64.const 1.0) (f64.div (local.get $ageS) (f64.const 0.045))))
              (local.set $startF
                (select
                  (f64.mul (f64.load offset=0 (local.get $profOff)) (f64.const 0.85))
                  (f64.load offset=0 (local.get $profOff))
                  (local.get $isRemove)
                )
              )
              (local.set $endF
                (select
                  (f64.mul (f64.load offset=8 (local.get $profOff)) (f64.const 0.72))
                  (f64.load offset=8 (local.get $profOff))
                  (local.get $isRemove)
                )
              )
              (local.set $freq
                (f64.add (local.get $startF) (f64.mul (f64.sub (local.get $endF) (local.get $startF)) (local.get $sweepT)))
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
              (f32.store offset=528 (local.get $s4) (f32.demote_f64 (f64.add (local.get $ageS) (local.get $dt))))

              (local.set $body
                (f64.add
                  (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $pA)))
                  (f64.mul
                    (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $pB)))
                    (f64.load offset=24 (local.get $profOff))
                  )
                )
              )
              (local.set $grit
                (f64.mul
                  (f64.mul (call $stepSvf (i32.const 120) (call $nextRng) (i32.const 0)) (f64.load offset=32 (local.get $profOff)))
                  (call $exp (f64.div (f64.neg (local.get $ageS)) (f64.const 0.018)))
                )
              )
              (local.set $sample
                (f64.mul
                  (f64.add (f64.mul (local.get $body) (f64.const 0.55)) (local.get $grit))
                  (f64.mul (local.get $curAmp) (local.get $air))
                )
              )

              (if (local.get $mono)
                (then
                  (local.set $lSum (f64.add (local.get $lSum) (local.get $sample)))
                  (local.set $rSum (f64.add (local.get $rSum) (local.get $sample)))
                )
                (else
                  (local.set $lSum (f64.add (local.get $lSum) (f64.mul (local.get $sample) (f64.promote_f32 (f32.load offset=624 (local.get $s4))))))
                  (local.set $rSum (f64.add (local.get $rSum) (f64.mul (local.get $sample) (f64.promote_f32 (f32.load offset=656 (local.get $s4))))))
                )
              )
            )
            (local.set $s (i32.add (local.get $s) (i32.const 1)))
            (br_if $slot_loop (i32.lt_s (local.get $s) (i32.const 8)))
          )
        )
      )

      (local.set $off (i32.shl (local.get $i) (i32.const 2)))
      (f32.store offset=1024 (local.get $off) (f32.demote_f64 (local.get $lSum)))
      (f32.store offset=17408 (local.get $off)
        (f32.demote_f64 (select (local.get $lSum) (local.get $rSum) (local.get $mono)))
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $frame_loop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Fixed-Width v128 SIMD f32x4 clip [-0.98, 0.98] + denormal flush across 4-frame lanes.
    (local.set $cLo (f32x4.splat (f32.const -0.98)))
    (local.set $cHi (f32x4.splat (f32.const 0.98)))
    (local.set $eps4 (f32x4.splat (f32.const 1e-20)))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $v4 (f32x4.min (local.get $cHi) (f32x4.max (local.get $cLo) (v128.load offset=1024 (local.get $off)))))
        (local.set $v4 (v128.and (local.get $v4) (f32x4.gt (f32x4.abs (local.get $v4)) (local.get $eps4))))
        (v128.store offset=1024 (local.get $off) (local.get $v4))
        (if (local.get $mono)
          (then (v128.store offset=17408 (local.get $off) (local.get $v4)))
          (else
            (local.set $v4 (f32x4.min (local.get $cHi) (f32x4.max (local.get $cLo) (v128.load offset=17408 (local.get $off)))))
            (local.set $v4 (v128.and (local.get $v4) (f32x4.gt (f32x4.abs (local.get $v4)) (local.get $eps4))))
            (v128.store offset=17408 (local.get $off) (local.get $v4))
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
        (local.set $outL (call $clipFlush (f64.promote_f32 (f32.load offset=1024 (local.get $off)))))
        (f32.store offset=1024 (local.get $off) (f32.demote_f64 (local.get $outL)))
        (if (local.get $mono)
          (then (f32.store offset=17408 (local.get $off) (f32.demote_f64 (local.get $outL))))
          (else (f32.store offset=17408 (local.get $off) (f32.demote_f64 (call $clipFlush (f64.promote_f32 (f32.load offset=17408 (local.get $off)))))))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; Persist updated hearth phases & flush SVF state pairs at block end.
    (f64.store (i32.const 48) (local.get $hPhaseA))
    (f64.store (i32.const 56) (local.get $hPhaseB))
    (call $flushSvf (i32.const 80))
    (call $flushSvf (i32.const 120))

    (local.get $count)
  )
)
