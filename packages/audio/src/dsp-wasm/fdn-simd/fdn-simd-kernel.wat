;; Shared Fixed-Width v128 SIMD (f32x4) 4-Channel Hadamard FDN Reverb / Cylinder Tail Kernel
;; for `@arcward/audio` (`packages/audio/src/dsp-wasm/fdn-simd/`).
;; Strictly <= 4,096 B, 0 imports, static 2-page bounded memory (131,072 B), no relaxed SIMD.
;;
;; Memory map (131,072 B, FDN_MAX_FRAMES = 1024):
;;   0..15      i32: [0..3] len0..3 (samples >= 1)
;;   16..31     i32: [4..7] idx0..3 (cursor 0..len-1)
;;   32..47     i32: [8..11] off0..3 (byte offsets >= 32768)
;;   48..63     i32: [12]=mode (0=tanh reverb, 1=softLimit tail), [13]=mono, [14]=hasRight, [15]=tailActive(out)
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

  ;; Fast rational tanh approximation in f32 accurate for FDN soft saturation.
  ;; Uses scalar exact padé/exp reduction for parity with CaveReverb < 1e-6.
  (func $tanh1 (param $x f32) (result f32)
    (local $ax f32) (local $e2x f32)
    (if (f32.ne (local.get $x) (local.get $x)) (then (return (f32.const 0.0))))
    (local.set $ax (f32.abs (local.get $x)))
    (if (f32.lt (local.get $ax) (f32.const 1e-20)) (then (return (f32.const 0.0))))
    (if (f32.lt (local.get $ax) (f32.const 0.005)) (then (return (local.get $x))))
    (if (f32.ge (local.get $ax) (f32.const 10.0)) (then (return (f32.copysign (f32.const 1.0) (local.get $x)))))
    ;; Range-reduced exp(-2|x|) via binary scaling e^u = (1 + u/n)^n or accurate minimax:
    ;; For |x| < 10, (e^(2x)-1)/(e^(2x)+1) with fast minimax exp(y) via k=floor(y/ln2)
    (local.set $e2x (call $exp1 (f32.mul (f32.const -2.0) (local.get $ax))))
    (f32.copysign
      (f32.div (f32.sub (f32.const 1.0) (local.get $e2x)) (f32.add (f32.const 1.0) (local.get $e2x)))
      (local.get $x))
  )

  (func $exp1 (param $y f32) (result f32)
    (local $kf f64) (local $k i32) (local $r f64) (local $er f64) (local $bits i64)
    (local.set $kf (f64.nearest (f64.mul (f64.promote_f32 (local.get $y)) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (f64.promote_f32 (local.get $y)) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082149292705877e-10))))
    (local.set $er
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r)
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r)
              (f64.add (f64.const 0.5)
                (f64.mul (local.get $r)
                  (f64.add (f64.const 0.16666666666666666)
                    (f64.mul (local.get $r)
                      (f64.add (f64.const 0.041666666666666664)
                        (f64.mul (local.get $r) (f64.const 0.008333333333333333))))))))))))
    (local.set $bits (i64.shl (i64.add (i64.extend_i32_s (local.get $k)) (i64.const 1023)) (i64.const 52)))
    (f32.demote_f64 (f64.mul (local.get $er) (f64.reinterpret_i64 (local.get $bits))))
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

  (func $flush4 (param $v v128) (result v128)
    (local $a v128)
    (local.set $a (f32x4.abs (local.get $v)))
    (v128.bitselect
      (local.get $v)
      (f32x4.splat (f32.const 0.0))
      (v128.and (f32x4.gt (local.get $a) (f32x4.splat (f32.const 1e-20))) (f32x4.lt (local.get $a) (f32x4.splat (f32.const 1e20)))))
  )

  ;; Processes `frames` (1..1024) through 4-channel SIMD Hadamard FDN. Returns tailActive (0|1).
  (func (export "processBlock") (param $frames i32) (result i32)
    (local $n i32) (local $i i32) (local $i4 i32)
    (local $mode i32) (local $mono i32) (local $hasR i32)
    (local $len0 i32) (local $len1 i32) (local $len2 i32) (local $len3 i32)
    (local $idx0 i32) (local $idx1 i32) (local $idx2 i32) (local $idx3 i32)
    (local $off0 i32) (local $off1 i32) (local $off2 i32) (local $off3 i32)
    (local $p0 i32) (local $p1 i32) (local $p2 i32) (local $p3 i32)
    (local $lp4 v128) (local $fb4 v128) (local $inLw4 v128) (local $inRw4 v128)
    (local $damp4 v128) (local $r4 v128) (local $f4 v128)
    (local $even4 v128) (local $odd4 v128) (local $u4 v128) (local $lo4 v128) (local $hi4 v128) (local $h4 v128) (local $wr4 v128)
    (local $damp f32) (local $metal f32) (local $wet f32) (local $wetTgt f32) (local $wetAlpha f32) (local $dryScale f32)
    (local $knee f32) (local $head f32) (local $peak f32)
    (local $xL f32) (local $xR f32) (local $r0 f32) (local $r1 f32) (local $r2 f32) (local $r3 f32)
    (local $dryG f32) (local $shim f32) (local $oL f32) (local $oR f32) (local $mIn f32)
    (local $tail i32)

    (local.set $n (local.get $frames))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return (i32.load offset=60 (i32.const 0)))))
    (if (i32.gt_s (local.get $n) (i32.const 1024)) (then (local.set $n (i32.const 1024))))

    (local.set $len0 (i32.load offset=0  (i32.const 0)))
    (local.set $len1 (i32.load offset=4  (i32.const 0)))
    (local.set $len2 (i32.load offset=8  (i32.const 0)))
    (local.set $len3 (i32.load offset=12 (i32.const 0)))
    (local.set $idx0 (i32.load offset=16 (i32.const 0)))
    (local.set $idx1 (i32.load offset=20 (i32.const 0)))
    (local.set $idx2 (i32.load offset=24 (i32.const 0)))
    (local.set $idx3 (i32.load offset=28 (i32.const 0)))
    (local.set $off0 (i32.load offset=32 (i32.const 0)))
    (local.set $off1 (i32.load offset=36 (i32.const 0)))
    (local.set $off2 (i32.load offset=40 (i32.const 0)))
    (local.set $off3 (i32.load offset=44 (i32.const 0)))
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
    (local.set $damp4    (f32x4.splat (local.get $damp)))
    (local.set $peak     (f32.const 0.0))

    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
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

          ;; Gather 4 delay taps into v128 f32x4
          (local.set $p0 (i32.add (local.get $off0) (i32.shl (local.get $idx0) (i32.const 2))))
          (local.set $p1 (i32.add (local.get $off1) (i32.shl (local.get $idx1) (i32.const 2))))
          (local.set $p2 (i32.add (local.get $off2) (i32.shl (local.get $idx2) (i32.const 2))))
          (local.set $p3 (i32.add (local.get $off3) (i32.shl (local.get $idx3) (i32.const 2))))

          (local.set $r0 (f32.load (local.get $p0)))
          (local.set $r1 (f32.load (local.get $p1)))
          (local.set $r2 (f32.load (local.get $p2)))
          (local.set $r3 (f32.load (local.get $p3)))

          (local.set $r4 (f32x4.replace_lane 0 (f32x4.splat (local.get $r0)) (local.get $r0)))
          (local.set $r4 (f32x4.replace_lane 1 (local.get $r4) (local.get $r1)))
          (local.set $r4 (f32x4.replace_lane 2 (local.get $r4) (local.get $r2)))
          (local.set $r4 (f32x4.replace_lane 3 (local.get $r4) (local.get $r3)))

          ;; 1-pole SIMD damping + denormal flush
          (local.set $lp4 (call $flush4 (f32x4.add (local.get $lp4) (f32x4.mul (local.get $damp4) (f32x4.sub (local.get $r4) (local.get $lp4))))))

          ;; Feedback scaling & 4-instruction SIMD 4x4 Hadamard orthogonal mix
          (local.set $f4 (f32x4.mul (local.get $lp4) (local.get $fb4)))
          (local.set $even4 (i8x16.shuffle 0 1 2 3 0 1 2 3 8 9 10 11 8 9 10 11 (local.get $f4) (local.get $f4)))
          (local.set $odd4  (i8x16.shuffle 4 5 6 7 4 5 6 7 12 13 14 15 12 13 14 15 (local.get $f4) (local.get $f4)))
          (local.set $u4    (f32x4.add (local.get $even4) (v128.xor (local.get $odd4) (v128.const i32x4 0 0x80000000 0 0x80000000))))
          (local.set $lo4   (i8x16.shuffle 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 (local.get $u4) (local.get $u4)))
          (local.set $hi4   (i8x16.shuffle 8 9 10 11 12 13 14 15 8 9 10 11 12 13 14 15 (local.get $u4) (local.get $u4)))
          (local.set $h4    (f32x4.mul (f32x4.add (local.get $lo4) (v128.xor (local.get $hi4) (v128.const i32x4 0 0 0x80000000 0x80000000))) (f32x4.splat (f32.const 0.5))))

          ;; Write back mixed signal + input injection
          (local.set $wr4
            (call $flush4
              (f32x4.add
                (local.get $h4)
                (f32x4.add
                  (f32x4.mul (f32x4.splat (local.get $xL)) (local.get $inLw4))
                  (f32x4.mul (f32x4.splat (local.get $xR)) (local.get $inRw4))))))
          (f32.store (local.get $p0) (f32x4.extract_lane 0 (local.get $wr4)))
          (f32.store (local.get $p1) (f32x4.extract_lane 1 (local.get $wr4)))
          (f32.store (local.get $p2) (f32x4.extract_lane 2 (local.get $wr4)))
          (f32.store (local.get $p3) (f32x4.extract_lane 3 (local.get $wr4)))

          ;; Advance 4 circular cursors
          (local.set $idx0 (i32.add (local.get $idx0) (i32.const 1)))
          (if (i32.ge_s (local.get $idx0) (local.get $len0)) (then (local.set $idx0 (i32.const 0))))
          (local.set $idx1 (i32.add (local.get $idx1) (i32.const 1)))
          (if (i32.ge_s (local.get $idx1) (local.get $len1)) (then (local.set $idx1 (i32.const 0))))
          (local.set $idx2 (i32.add (local.get $idx2) (i32.const 1)))
          (if (i32.ge_s (local.get $idx2) (local.get $len2)) (then (local.set $idx2 (i32.const 0))))
          (local.set $idx3 (i32.add (local.get $idx3) (i32.const 1)))
          (if (i32.ge_s (local.get $idx3) (local.get $len3)) (then (local.set $idx3 (i32.const 0))))

          ;; Mix wet + optional dry + nonlinearity
          (if (local.get $mode)
            (then
              ;; mode 1: cylinder tail (softLimit of lp pairs * wet)
              (local.set $oL (f32.mul (f32.mul (f32.add (f32x4.extract_lane 0 (local.get $lp4)) (f32x4.extract_lane 2 (local.get $lp4))) (f32.const 0.5)) (local.get $wet)))
              (local.set $oR (f32.mul (f32.mul (f32.add (f32x4.extract_lane 1 (local.get $lp4)) (f32x4.extract_lane 3 (local.get $lp4))) (f32.const 0.5)) (local.get $wet)))
              (if (local.get $mono)
                (then
                  (local.set $mIn (f32.mul (f32.const 0.5) (f32.add (local.get $oL) (local.get $oR))))
                  (local.set $oL (local.get $mIn))
                  (local.set $oR (local.get $mIn))))
              (local.set $oL (call $softLimit1 (local.get $oL) (local.get $knee) (local.get $head)))
              (local.set $oR (call $softLimit1 (local.get $oR) (local.get $knee) (local.get $head)))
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

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )

    (i32.store offset=16 (i32.const 0) (local.get $idx0))
    (i32.store offset=20 (i32.const 0) (local.get $idx1))
    (i32.store offset=24 (i32.const 0) (local.get $idx2))
    (i32.store offset=28 (i32.const 0) (local.get $idx3))
    (v128.store offset=64 (i32.const 0) (local.get $lp4))
    (f32.store offset=136 (i32.const 0) (local.get $wet))
    (f32.store offset=160 (i32.const 0) (local.get $oL))
    (f32.store offset=164 (i32.const 0) (local.get $oR))
    (f32.store offset=168 (i32.const 0) (local.get $peak))

    (local.set $tail
      (i32.or
        (f32.gt (local.get $wet) (f32.const 1e-6))
        (v128.any_true (f32x4.ne (local.get $lp4) (f32x4.splat (f32.const 0.0))))))
    (i32.store offset=60 (i32.const 0) (local.get $tail))
    (local.get $tail)
  )
)
