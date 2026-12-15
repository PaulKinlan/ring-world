;; Shared Fixed-Width v128 SIMD (f32x4) 4-Channel Hadamard FDN Reverb / Cylinder Tail Kernel
;; for `@arcward/audio` (`packages/audio/src/dsp-wasm/fdn-simd/`).
;; Strictly <= 4,096 B, 0 imports, static 2-page bounded memory (131,072 B), no relaxed SIMD.
;;
;; Memory map (131,072 B, FDN_MAX_FRAMES = 1024):
;;   0..15      i32: [0..3] len0..3 (samples >= 1)
;;   16..31     i32: [4..7] idx0..3 (cursor 0..len-1)
;;   32..47     i32: [8..11] off0..3 (byte offsets >= 32768)
;;   48..63     i32: [12]=mode (0=tanh reverb, 1=softLimit wet tail, 2=softLimit dry+wet tail),
;;                   [13]=mono, [14]=hasRight, [15]=tailActive(out)
;;   64..79     v128 f32: lp4
;;   80..95     v128 f32: fb4
;;   96..111    v128 f32: inLw4
;;   112..127   v128 f32: inRw4
;;   128..143   f32: [damp, metallic, wet, wetTarget]
;;   144..159   f32: [wetAlpha, dryMixScale, knee, ceil]
;;   160..175   f32: [stepOutL, stepOutR, peakAbs, 0]
;;   4096..8191    inL[1024]  (f32)
;;   8192..12287   inR[1024]  (f32)
;;   12288..16383  outL[1024] (f32)
;;   16384..20479  outR[1024] (f32)
;;   32768..131071 delayPool[24576] (f32)

(module
  (memory (export "mem") 2 2)

  ;; Pure-f32 Pade [7/6] tanh(u) accurate to < 3e-7 over |u| <= 2.5 (zero f64 / exp).
  (func $padeTanh (param $u f32) (result f32)
    (local $z f32)
    (local.set $z (f32.mul (local.get $u) (local.get $u)))
    (f32.div
      (f32.mul (local.get $u)
        (f32.add (f32.const 135135.0)
          (f32.mul (local.get $z)
            (f32.add (f32.const 17325.0)
              (f32.mul (local.get $z)
                (f32.add (f32.const 378.0) (local.get $z)))))))
      (f32.add (f32.const 135135.0)
        (f32.mul (local.get $z)
          (f32.add (f32.const 62370.0)
            (f32.mul (local.get $z)
              (f32.add (f32.const 3150.0)
                (f32.mul (local.get $z) (f32.const 28.0))))))))
  )

  ;; Fast pure-f32 tanh with 2x angle-doubling for 2.5 < |x| < 9.0 (< 3e-7 max error over all f32).
  (func $tanh1 (param $x f32) (result f32)
    (local $ax f32) (local $t f32)
    (if (f32.ne (local.get $x) (local.get $x)) (then (return (f32.const 0.0))))
    (local.set $ax (f32.abs (local.get $x)))
    (if (f32.lt (local.get $ax) (f32.const 1e-20)) (then (return (f32.const 0.0))))
    (if (f32.lt (local.get $ax) (f32.const 0.005)) (then (return (local.get $x))))
    (if (f32.le (local.get $ax) (f32.const 2.5)) (then (return (call $padeTanh (local.get $x)))))
    (if (f32.ge (local.get $ax) (f32.const 9.0)) (then (return (f32.copysign (f32.const 1.0) (local.get $x)))))
    (local.set $t (call $padeTanh (f32.mul (local.get $x) (f32.const 0.25))))
    (local.set $t (f32.div (f32.mul (f32.const 2.0) (local.get $t)) (f32.add (f32.const 1.0) (f32.mul (local.get $t) (local.get $t)))))
    (f32.div (f32.mul (f32.const 2.0) (local.get $t)) (f32.add (f32.const 1.0) (f32.mul (local.get $t) (local.get $t))))
  )

  (func $softLimit1 (param $x f32) (param $knee f32) (param $head f32) (result f32)
    (local $ax f32) (local $ex f32) (local $lim f32)
    (local.set $ax (f32.abs (local.get $x)))
    (if (f32.lt (local.get $ax) (f32.const 1e-20)) (then (return (f32.const 0.0))))
    (if (f32.le (local.get $ax) (local.get $knee)) (then (return (local.get $x))))
    (local.set $ex (f32.div (f32.sub (local.get $ax) (local.get $knee)) (local.get $head)))
    (local.set $lim (f32.add (local.get $knee) (f32.mul (local.get $head) (f32.div (local.get $ex) (f32.add (f32.const 1.0) (local.get $ex))))))
    (f32.copysign (local.get $lim) (local.get $x))
  )

  ;; Processes `frames` (1..1024) through 4-channel SIMD Hadamard FDN. Returns tailActive (0|1).
  (func (export "processBlock") (param $frames i32) (result i32)
    (local $n i32) (local $i4 i32) (local $endI4 i32)
    (local $mode i32) (local $mono i32) (local $hasR i32)
    (local $off0 i32) (local $off1 i32) (local $off2 i32) (local $off3 i32)
    (local $end0 i32) (local $end1 i32) (local $end2 i32) (local $end3 i32)
    (local $p0 i32) (local $p1 i32) (local $p2 i32) (local $p3 i32)
    (local $lp4 v128) (local $fb4 v128) (local $inLw4 v128) (local $inRw4 v128)
    (local $damp4 v128) (local $r4 v128) (local $f4 v128) (local $a4 v128)
    (local $zero4 v128) (local $tiny4 v128) (local $huge4 v128) (local $half4 v128)
    (local $signOdd v128) (local $signHi v128)
    (local $even4 v128) (local $odd4 v128) (local $u4 v128) (local $lo4 v128) (local $hi4 v128) (local $h4 v128) (local $wr4 v128)
    (local $damp f32) (local $metal f32) (local $wet f32) (local $wetTgt f32) (local $wetAlpha f32) (local $dryScale f32)
    (local $knee f32) (local $head f32) (local $peak f32)
    (local $xL f32) (local $xR f32) (local $r0 f32) (local $r1 f32) (local $r2 f32) (local $r3 f32)
    (local $dryG f32) (local $shim f32) (local $oL f32) (local $oR f32) (local $mIn f32)
    (local $tail i32)

    (local.set $n (local.get $frames))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return (i32.load offset=60 (i32.const 0)))))
    (if (i32.gt_s (local.get $n) (i32.const 1024)) (then (local.set $n (i32.const 1024))))
    (local.set $endI4 (i32.shl (local.get $n) (i32.const 2)))

    (local.set $off0 (i32.load offset=32 (i32.const 0)))
    (local.set $off1 (i32.load offset=36 (i32.const 0)))
    (local.set $off2 (i32.load offset=40 (i32.const 0)))
    (local.set $off3 (i32.load offset=44 (i32.const 0)))
    (local.set $end0 (i32.add (local.get $off0) (i32.shl (i32.load offset=0 (i32.const 0)) (i32.const 2))))
    (local.set $end1 (i32.add (local.get $off1) (i32.shl (i32.load offset=4 (i32.const 0)) (i32.const 2))))
    (local.set $end2 (i32.add (local.get $off2) (i32.shl (i32.load offset=8 (i32.const 0)) (i32.const 2))))
    (local.set $end3 (i32.add (local.get $off3) (i32.shl (i32.load offset=12 (i32.const 0)) (i32.const 2))))
    (local.set $p0 (i32.add (local.get $off0) (i32.shl (i32.load offset=16 (i32.const 0)) (i32.const 2))))
    (local.set $p1 (i32.add (local.get $off1) (i32.shl (i32.load offset=20 (i32.const 0)) (i32.const 2))))
    (local.set $p2 (i32.add (local.get $off2) (i32.shl (i32.load offset=24 (i32.const 0)) (i32.const 2))))
    (local.set $p3 (i32.add (local.get $off3) (i32.shl (i32.load offset=28 (i32.const 0)) (i32.const 2))))
    (local.set $mode (i32.load offset=48 (i32.const 0)))
    (local.set $mono (i32.load offset=52 (i32.const 0)))
    (local.set $hasR (i32.load offset=56 (i32.const 0)))

    (local.set $lp4   (v128.load offset=64  (i32.const 0)))
    (local.set $fb4   (v128.load offset=80  (i32.const 0)))
    (local.set $inLw4 (v128.load offset=96  (i32.const 0)))
    (local.set $inRw4 (v128.load offset=112 (i32.const 0)))

    (local.set $damp     (f32.load offset=128 (i32.const 0)))
    (local.set $metal    (f32.load offset=132 (i32.const 0)))
    (local.set $wet      (f32.load offset=136 (i32.const 0)))
    (local.set $wetTgt   (f32.load offset=140 (i32.const 0)))
    (local.set $wetAlpha (f32.load offset=144 (i32.const 0)))
    (local.set $dryScale (f32.load offset=148 (i32.const 0)))
    (local.set $knee     (f32.load offset=152 (i32.const 0)))
    (local.set $head     (f32.sub (f32.load offset=156 (i32.const 0)) (local.get $knee)))

    (local.set $damp4   (f32x4.splat (local.get $damp)))
    (local.set $zero4   (f32x4.splat (f32.const 0.0)))
    (local.set $tiny4   (f32x4.splat (f32.const 1e-20)))
    (local.set $huge4   (f32x4.splat (f32.const 1e20)))
    (local.set $half4   (f32x4.splat (f32.const 0.5)))
    (local.set $signOdd (v128.const i32x4 0 0x80000000 0 0x80000000))
    (local.set $signHi  (v128.const i32x4 0 0 0x80000000 0x80000000))
    (local.set $peak    (f32.const 0.0))

    (local.set $i4 (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i4) (local.get $endI4))
        (then
          (local.set $xL (f32.load offset=4096 (local.get $i4)))
          (if (f32.ne (local.get $xL) (local.get $xL)) (then (local.set $xL (f32.const 0.0))))
          (if (local.get $hasR)
            (then
              (local.set $xR (f32.load offset=8192 (local.get $i4)))
              (if (f32.ne (local.get $xR) (local.get $xR)) (then (local.set $xR (f32.const 0.0)))))
            (else (local.set $xR (local.get $xL))))

          (local.set $wet (f32.add (local.get $wet) (f32.mul (f32.sub (local.get $wetTgt) (local.get $wet)) (local.get $wetAlpha))))
          (if (i32.and (f32.le (local.get $wetTgt) (f32.const 1e-6)) (f32.le (local.get $wet) (f32.const 1e-6)))
            (then (local.set $wet (f32.const 0.0))))

          ;; Gather 4 delay taps into v128 f32x4 via direct byte pointers
          (local.set $r0 (f32.load (local.get $p0)))
          (local.set $r1 (f32.load (local.get $p1)))
          (local.set $r2 (f32.load (local.get $p2)))
          (local.set $r3 (f32.load (local.get $p3)))

          (local.set $r4 (f32x4.splat (local.get $r0)))
          (local.set $r4 (f32x4.replace_lane 1 (local.get $r4) (local.get $r1)))
          (local.set $r4 (f32x4.replace_lane 2 (local.get $r4) (local.get $r2)))
          (local.set $r4 (f32x4.replace_lane 3 (local.get $r4) (local.get $r3)))

          ;; 1-pole SIMD damping + inlined denormal/Inf flush
          (local.set $lp4 (f32x4.add (local.get $lp4) (f32x4.mul (local.get $damp4) (f32x4.sub (local.get $r4) (local.get $lp4)))))
          (local.set $a4 (f32x4.abs (local.get $lp4)))
          (local.set $lp4
            (v128.bitselect (local.get $lp4) (local.get $zero4)
              (v128.and (f32x4.gt (local.get $a4) (local.get $tiny4)) (f32x4.lt (local.get $a4) (local.get $huge4)))))

          ;; Feedback scaling & 4-instruction SIMD 4x4 Hadamard orthogonal mix
          (local.set $f4 (f32x4.mul (local.get $lp4) (local.get $fb4)))
          (local.set $even4 (i8x16.shuffle 0 1 2 3 0 1 2 3 8 9 10 11 8 9 10 11 (local.get $f4) (local.get $f4)))
          (local.set $odd4  (i8x16.shuffle 4 5 6 7 4 5 6 7 12 13 14 15 12 13 14 15 (local.get $f4) (local.get $f4)))
          (local.set $u4    (f32x4.add (local.get $even4) (v128.xor (local.get $odd4) (local.get $signOdd))))
          (local.set $lo4   (i8x16.shuffle 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 (local.get $u4) (local.get $u4)))
          (local.set $hi4   (i8x16.shuffle 8 9 10 11 12 13 14 15 8 9 10 11 12 13 14 15 (local.get $u4) (local.get $u4)))
          (local.set $h4    (f32x4.mul (f32x4.add (local.get $lo4) (v128.xor (local.get $hi4) (local.get $signHi))) (local.get $half4)))

          ;; Write back mixed signal + input injection + inlined flush
          (local.set $wr4
            (f32x4.add
              (local.get $h4)
              (f32x4.add
                (f32x4.mul (f32x4.splat (local.get $xL)) (local.get $inLw4))
                (f32x4.mul (f32x4.splat (local.get $xR)) (local.get $inRw4)))))
          (local.set $a4 (f32x4.abs (local.get $wr4)))
          (local.set $wr4
            (v128.bitselect (local.get $wr4) (local.get $zero4)
              (v128.and (f32x4.gt (local.get $a4) (local.get $tiny4)) (f32x4.lt (local.get $a4) (local.get $huge4)))))

          (f32.store (local.get $p0) (f32x4.extract_lane 0 (local.get $wr4)))
          (f32.store (local.get $p1) (f32x4.extract_lane 1 (local.get $wr4)))
          (f32.store (local.get $p2) (f32x4.extract_lane 2 (local.get $wr4)))
          (f32.store (local.get $p3) (f32x4.extract_lane 3 (local.get $wr4)))

          ;; Advance 4 circular byte pointers
          (local.set $p0 (i32.add (local.get $p0) (i32.const 4)))
          (if (i32.ge_s (local.get $p0) (local.get $end0)) (then (local.set $p0 (local.get $off0))))
          (local.set $p1 (i32.add (local.get $p1) (i32.const 4)))
          (if (i32.ge_s (local.get $p1) (local.get $end1)) (then (local.set $p1 (local.get $off1))))
          (local.set $p2 (i32.add (local.get $p2) (i32.const 4)))
          (if (i32.ge_s (local.get $p2) (local.get $end2)) (then (local.set $p2 (local.get $off2))))
          (local.set $p3 (i32.add (local.get $p3) (i32.const 4)))
          (if (i32.ge_s (local.get $p3) (local.get $end3)) (then (local.set $p3 (local.get $off3))))

          ;; Mix wet + optional dry + nonlinearity
          (if (local.get $mode)
            (then
              (local.set $oL (f32.mul (f32.mul (f32.add (f32x4.extract_lane 0 (local.get $lp4)) (f32x4.extract_lane 2 (local.get $lp4))) (f32.const 0.5)) (local.get $wet)))
              (local.set $oR (f32.mul (f32.mul (f32.add (f32x4.extract_lane 1 (local.get $lp4)) (f32x4.extract_lane 3 (local.get $lp4))) (f32.const 0.5)) (local.get $wet)))
              (if (i32.eq (local.get $mode) (i32.const 2))
                (then
                  ;; mode 2: dry + wet summed cylinder tail (HabitatAcousticsEngine)
                  (local.set $oL (call $softLimit1 (f32.add (local.get $xL) (local.get $oL)) (local.get $knee) (local.get $head)))
                  (local.set $oR (call $softLimit1 (f32.add (local.get $xR) (local.get $oR)) (local.get $knee) (local.get $head)))
                  (if (local.get $mono)
                    (then
                      (local.set $mIn (f32.mul (f32.const 0.5) (f32.add (local.get $oL) (local.get $oR))))
                      (if (f32.lt (f32.abs (local.get $mIn)) (f32.const 1e-20)) (then (local.set $mIn (f32.const 0.0))))
                      (local.set $oL (local.get $mIn))
                      (local.set $oR (local.get $mIn))))
                )
                (else
                  ;; mode 1: wet-only cylinder tail
                  (if (local.get $mono)
                    (then
                      (local.set $mIn (f32.mul (f32.const 0.5) (f32.add (local.get $oL) (local.get $oR))))
                      (local.set $oL (local.get $mIn))
                      (local.set $oR (local.get $mIn))))
                  (local.set $oL (call $softLimit1 (local.get $oL) (local.get $knee) (local.get $head)))
                  (local.set $oR (call $softLimit1 (local.get $oR) (local.get $knee) (local.get $head)))
                )
              )
            )
            (else
              ;; mode 0: CaveReverb (tanh of dry + wet + metallic shimmer)
              (local.set $dryG (f32.sub (f32.const 1.0) (f32.mul (local.get $dryScale) (local.get $wet))))
              (local.set $shim
                (if (result f32) (f32.gt (local.get $metal) (f32.const 0.0))
                  (then (f32.mul (f32.mul (f32.const 0.14) (local.get $metal)) (f32.add (f32.sub (local.get $r0) (local.get $r1)) (f32.sub (local.get $r2) (local.get $r3)))))
                  (else (f32.const 0.0))))
              (if (local.get $mono)
                (then
                  (local.set $mIn (f32.mul (f32.const 0.5) (f32.add (local.get $xL) (local.get $xR))))
                  (local.set $oL
                    (call $tanh1
                      (f32.add
                        (f32.mul (local.get $mIn) (local.get $dryG))
                        (f32.mul
                          (f32.add
                            (f32.mul (f32.add (f32.add (local.get $r0) (local.get $r1)) (f32.add (local.get $r2) (local.get $r3))) (f32.const 0.35355339059))
                            (f32.mul (local.get $shim) (f32.const 0.5)))
                          (local.get $wet)))))
                  (local.set $oR (local.get $oL))
                )
                (else
                  (local.set $oL
                    (call $tanh1
                      (f32.add
                        (f32.mul (local.get $xL) (local.get $dryG))
                        (f32.mul (f32.add (f32.mul (f32.add (local.get $r0) (local.get $r2)) (f32.const 0.5)) (local.get $shim)) (local.get $wet)))))
                  (local.set $oR
                    (call $tanh1
                      (f32.add
                        (f32.mul (local.get $xR) (local.get $dryG))
                        (f32.mul (f32.sub (f32.mul (f32.add (local.get $r1) (local.get $r3)) (f32.const 0.5)) (local.get $shim)) (local.get $wet)))))
                )
              )
            )
          )

          (f32.store offset=12288 (local.get $i4) (local.get $oL))
          (f32.store offset=16384 (local.get $i4) (local.get $oR))
          (local.set $peak (f32.max (local.get $peak) (f32.max (f32.abs (local.get $oL)) (f32.abs (local.get $oR)))))

          (local.set $i4 (i32.add (local.get $i4) (i32.const 4)))
          (br $L)
        )
      )
    )

    (i32.store offset=16 (i32.const 0) (i32.shr_u (i32.sub (local.get $p0) (local.get $off0)) (i32.const 2)))
    (i32.store offset=20 (i32.const 0) (i32.shr_u (i32.sub (local.get $p1) (local.get $off1)) (i32.const 2)))
    (i32.store offset=24 (i32.const 0) (i32.shr_u (i32.sub (local.get $p2) (local.get $off2)) (i32.const 2)))
    (i32.store offset=28 (i32.const 0) (i32.shr_u (i32.sub (local.get $p3) (local.get $off3)) (i32.const 2)))
    (v128.store offset=64 (i32.const 0) (local.get $lp4))
    (f32.store offset=136 (i32.const 0) (local.get $wet))
    (f32.store offset=160 (i32.const 0) (local.get $oL))
    (f32.store offset=164 (i32.const 0) (local.get $oR))
    (f32.store offset=168 (i32.const 0) (local.get $peak))

    (local.set $tail
      (i32.or
        (f32.gt (local.get $wet) (f32.const 1e-6))
        (v128.any_true (f32x4.ne (local.get $lp4) (local.get $zero4)))))
    (i32.store offset=60 (i32.const 0) (local.get $tail))
    (local.get $tail)
  )
)
