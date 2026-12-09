;; Zero-import synchronous 4-channel Hadamard FDN CaveReverb DSP kernel (<= 4,096 B).
;; Linear memory layout (2 fixed pages = 131,072 bytes, zero growth / zero runtime allocations):
;;   0x00000 .. 0x0EFFF : Delay pool f32[0..15359] (61,440 bytes max, channels 0..3 packed)
;;   0x10000 (65536)    : f64[0] outL (scalar stepSample output)
;;   0x10008 (65544)    : f64[1] outR (scalar stepSample output)
;;   0x10010 (65552)    : f64[2] wet (current smoothed wet mix)
;;   0x10018 (65560)    : i32    tailActive (0 | 1)
;;   0x10100 (65792)    : f32[0..4095] left audio chunk buffer (16,384 bytes)
;;   0x14100 (82176)    : f32[0..4095] right audio chunk buffer (16,384 bytes)
(module
  (memory (export "mem") 2 2)

  (global $d0_bytes (mut i32) (i32.const 4))
  (global $d1_bytes (mut i32) (i32.const 4))
  (global $d2_bytes (mut i32) (i32.const 4))
  (global $d3_bytes (mut i32) (i32.const 4))
  (global $off1_bytes (mut i32) (i32.const 4))
  (global $off2_bytes (mut i32) (i32.const 8))
  (global $off3_bytes (mut i32) (i32.const 12))
  (global $total_bytes (mut i32) (i32.const 16))

  (global $idx0_bytes (mut i32) (i32.const 0))
  (global $idx1_bytes (mut i32) (i32.const 0))
  (global $idx2_bytes (mut i32) (i32.const 0))
  (global $idx3_bytes (mut i32) (i32.const 0))
  (global $tail_active (mut i32) (i32.const 0))

  (global $lp0 (mut f64) (f64.const 0))
  (global $lp1 (mut f64) (f64.const 0))
  (global $lp2 (mut f64) (f64.const 0))
  (global $lp3 (mut f64) (f64.const 0))
  (global $g0 (mut f64) (f64.const 0))
  (global $g1 (mut f64) (f64.const 0))
  (global $g2 (mut f64) (f64.const 0))
  (global $g3 (mut f64) (f64.const 0))
  (global $damp (mut f64) (f64.const 0.35))
  (global $metallic (mut f64) (f64.const 0))
  (global $wet (mut f64) (f64.const 0))
  (global $smooth_rate (mut f64) (f64.const 0))
  (global $out_l (mut f64) (f64.const 0))
  (global $out_r (mut f64) (f64.const 0))

  (func $safe_finite (param $x f64) (result f64)
    (select
      (local.get $x)
      (f64.const 0)
      (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
    )
  )

  (func $flush_denormal (param $x f64) (result f64)
    (select
      (local.get $x)
      (f64.const 0)
      (i32.and
        (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
        (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      )
    )
  )

  ;; Range-reduced f64 tanh(x) accurate to <= 1e-10 vs Math.tanh across (-Inf, +Inf), NaN -> 0.
  (func $tanh_f64 (param $x f64) (result f64)
    (local $ax f64)
    (local $z f64)
    (local $y f64)
    (local $k i32)
    (local $kf f64)
    (local $r f64)
    (local $er f64)
    (local $e2x f64)

    (if (f64.ne (local.get $x) (local.get $x))
      (then (return (f64.const 0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.ge (local.get $ax) (f64.const 11.0))
      (then (return (f64.copysign (f64.const 1.0) (local.get $x))))
    )
    (if (f64.lt (local.get $ax) (f64.const 0.05))
      (then
        (local.set $z (f64.mul (local.get $x) (local.get $x)))
        (return
          (f64.mul
            (local.get $x)
            (f64.sub
              (f64.const 1.0)
              (f64.mul
                (local.get $z)
                (f64.sub
                  (f64.const 0.3333333333333333)
                  (f64.mul
                    (local.get $z)
                    (f64.sub
                      (f64.const 0.13333333333333333)
                      (f64.mul
                        (local.get $z)
                        (f64.sub
                          (f64.const 0.05396825396825397)
                          (f64.mul (local.get $z) (f64.const 0.021869488536155203))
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

    ;; 0.05 <= |x| < 11.0 -> y = 2 * |x|, exp(y) = 2^k * exp(r), |r| <= ln(2)/2
    (local.set $y (f64.mul (local.get $ax) (f64.const 2.0)))
    (local.set $kf (f64.nearest (f64.mul (local.get $y) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $y) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $er
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $r)
          (f64.add
            (f64.const 1.0)
            (f64.mul
              (local.get $r)
              (f64.add
                (f64.const 0.5)
                (f64.mul
                  (local.get $r)
                  (f64.add
                    (f64.const 0.16666666666666666)
                    (f64.mul
                      (local.get $r)
                      (f64.add
                        (f64.const 0.041666666666666664)
                        (f64.mul
                          (local.get $r)
                          (f64.add
                            (f64.const 0.008333333333333333)
                            (f64.mul
                              (local.get $r)
                              (f64.add
                                (f64.const 0.001388888888888889)
                                (f64.mul
                                  (local.get $r)
                                  (f64.add
                                    (f64.const 0.0001984126984126984)
                                    (f64.mul (local.get $r) (f64.const 0.0000248015873015873))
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
    (local.set $e2x
      (f64.mul
        (f64.reinterpret_i64
          (i64.shl (i64.add (i64.extend_i32_s (local.get $k)) (i64.const 1023)) (i64.const 52))
        )
        (local.get $er)
      )
    )
    (f64.copysign
      (f64.div (f64.sub (local.get $e2x) (f64.const 1.0)) (f64.add (local.get $e2x) (f64.const 1.0)))
      (local.get $x)
    )
  )

  (func $write_state
    (f64.store (i32.const 65536) (global.get $out_l))
    (f64.store (i32.const 65544) (global.get $out_r))
    (f64.store (i32.const 65552) (global.get $wet))
    (i32.store (i32.const 65560) (global.get $tail_active))
  )

  (func $reset_internal
    (memory.fill (i32.const 0) (i32.const 0) (global.get $total_bytes))
    (global.set $idx0_bytes (i32.const 0))
    (global.set $idx1_bytes (i32.const 0))
    (global.set $idx2_bytes (i32.const 0))
    (global.set $idx3_bytes (i32.const 0))
    (global.set $lp0 (f64.const 0))
    (global.set $lp1 (f64.const 0))
    (global.set $lp2 (f64.const 0))
    (global.set $lp3 (f64.const 0))
    (global.set $wet (f64.const 0))
    (global.set $tail_active (i32.const 0))
    (global.set $out_l (f64.const 0))
    (global.set $out_r (f64.const 0))
    (call $write_state)
  )

  (func (export "init")
    (param $d0 i32) (param $d1 i32) (param $d2 i32) (param $d3 i32) (param $smooth_rate f64)
    (local $sum i32)
    (local.set $sum
      (i32.add
        (i32.add (local.get $d0) (local.get $d1))
        (i32.add (local.get $d2) (local.get $d3))
      )
    )
    ;; Guard bounds cleanly within Page 0 (< 65536 bytes).
    (if
      (i32.or
        (i32.or (i32.lt_s (local.get $d0) (i32.const 1)) (i32.lt_s (local.get $d1) (i32.const 1)))
        (i32.or
          (i32.or (i32.lt_s (local.get $d2) (i32.const 1)) (i32.lt_s (local.get $d3) (i32.const 1)))
          (i32.gt_s (local.get $sum) (i32.const 15360))
        )
      )
      (then (return))
    )
    (global.set $d0_bytes (i32.shl (local.get $d0) (i32.const 2)))
    (global.set $d1_bytes (i32.shl (local.get $d1) (i32.const 2)))
    (global.set $d2_bytes (i32.shl (local.get $d2) (i32.const 2)))
    (global.set $d3_bytes (i32.shl (local.get $d3) (i32.const 2)))
    (global.set $off1_bytes (global.get $d0_bytes))
    (global.set $off2_bytes (i32.add (global.get $off1_bytes) (global.get $d1_bytes)))
    (global.set $off3_bytes (i32.add (global.get $off2_bytes) (global.get $d2_bytes)))
    (global.set $total_bytes (i32.shl (local.get $sum) (i32.const 2)))
    (global.set $smooth_rate (local.get $smooth_rate))
    (call $reset_internal)
  )

  (func (export "reset")
    (call $reset_internal)
  )

  (func (export "setParams")
    (param $g0 f64) (param $g1 f64) (param $g2 f64) (param $g3 f64) (param $damp f64) (param $metallic f64)
    (global.set $g0 (local.get $g0))
    (global.set $g1 (local.get $g1))
    (global.set $g2 (local.get $g2))
    (global.set $g3 (local.get $g3))
    (global.set $damp (local.get $damp))
    (global.set $metallic (local.get $metallic))
  )

  (func $core_step (param $in_l f64) (param $in_r f64) (param $target_wet f64) (param $mono i32)
    (local $w f64)
    (local $p0 i32)
    (local $p1 i32)
    (local $p2 i32)
    (local $p3 i32)
    (local $r0 f64)
    (local $r1 f64)
    (local $r2 f64)
    (local $r3 f64)
    (local $damp f64)
    (local $lp0 f64)
    (local $lp1 f64)
    (local $lp2 f64)
    (local $lp3 f64)
    (local $f0 f64)
    (local $f1 f64)
    (local $f2 f64)
    (local $f3 f64)
    (local $h0 f64)
    (local $h1 f64)
    (local $h2 f64)
    (local $h3 f64)
    (local $safe_l f64)
    (local $safe_r f64)
    (local $mono_in f64)
    (local $dry_gain f64)
    (local $shimmer f64)
    (local $out_m f64)

    (local.set $w
      (f64.add
        (global.get $wet)
        (f64.mul (f64.sub (local.get $target_wet) (global.get $wet)) (global.get $smooth_rate))
      )
    )
    (if (i32.and (f64.le (local.get $target_wet) (f64.const 1e-6)) (f64.le (local.get $w) (f64.const 1e-6)))
      (then (local.set $w (f64.const 0)))
    )
    (global.set $wet (local.get $w))

    (local.set $p0 (global.get $idx0_bytes))
    (local.set $p1 (i32.add (global.get $off1_bytes) (global.get $idx1_bytes)))
    (local.set $p2 (i32.add (global.get $off2_bytes) (global.get $idx2_bytes)))
    (local.set $p3 (i32.add (global.get $off3_bytes) (global.get $idx3_bytes)))

    (local.set $r0 (f64.promote_f32 (f32.load (local.get $p0))))
    (local.set $r1 (f64.promote_f32 (f32.load (local.get $p1))))
    (local.set $r2 (f64.promote_f32 (f32.load (local.get $p2))))
    (local.set $r3 (f64.promote_f32 (f32.load (local.get $p3))))

    (local.set $damp (global.get $damp))
    (local.set $lp0
      (call $flush_denormal
        (f64.add (global.get $lp0) (f64.mul (local.get $damp) (f64.sub (local.get $r0) (global.get $lp0))))
      )
    )
    (local.set $lp1
      (call $flush_denormal
        (f64.add (global.get $lp1) (f64.mul (local.get $damp) (f64.sub (local.get $r1) (global.get $lp1))))
      )
    )
    (local.set $lp2
      (call $flush_denormal
        (f64.add (global.get $lp2) (f64.mul (local.get $damp) (f64.sub (local.get $r2) (global.get $lp2))))
      )
    )
    (local.set $lp3
      (call $flush_denormal
        (f64.add (global.get $lp3) (f64.mul (local.get $damp) (f64.sub (local.get $r3) (global.get $lp3))))
      )
    )
    (global.set $lp0 (local.get $lp0))
    (global.set $lp1 (local.get $lp1))
    (global.set $lp2 (local.get $lp2))
    (global.set $lp3 (local.get $lp3))

    (local.set $f0 (f64.mul (local.get $lp0) (global.get $g0)))
    (local.set $f1 (f64.mul (local.get $lp1) (global.get $g1)))
    (local.set $f2 (f64.mul (local.get $lp2) (global.get $g2)))
    (local.set $f3 (f64.mul (local.get $lp3) (global.get $g3)))

    ;; Energy-preserving 4x4 Hadamard mixing matrix (0.5 * H4).
    (local.set $h0
      (f64.mul (f64.const 0.5) (f64.add (f64.add (local.get $f0) (local.get $f1)) (f64.add (local.get $f2) (local.get $f3))))
    )
    (local.set $h1
      (f64.mul (f64.const 0.5) (f64.add (f64.sub (local.get $f0) (local.get $f1)) (f64.sub (local.get $f2) (local.get $f3))))
    )
    (local.set $h2
      (f64.mul (f64.const 0.5) (f64.sub (f64.add (local.get $f0) (local.get $f1)) (f64.add (local.get $f2) (local.get $f3))))
    )
    (local.set $h3
      (f64.mul (f64.const 0.5) (f64.add (f64.sub (local.get $f0) (local.get $f1)) (f64.sub (local.get $f3) (local.get $f2))))
    )

    (local.set $safe_l (call $safe_finite (local.get $in_l)))
    (local.set $safe_r (call $safe_finite (local.get $in_r)))
    (local.set $mono_in (f64.mul (f64.const 0.5) (f64.add (local.get $safe_l) (local.get $safe_r))))

    (f32.store (local.get $p0)
      (f32.demote_f64
        (call $flush_denormal
          (f64.add (local.get $h0) (f64.add (f64.mul (local.get $safe_l) (f64.const 0.7)) (f64.mul (local.get $mono_in) (f64.const 0.3))))
        )
      )
    )
    (f32.store (local.get $p1)
      (f32.demote_f64
        (call $flush_denormal
          (f64.add (local.get $h1) (f64.add (f64.mul (local.get $safe_r) (f64.const 0.7)) (f64.mul (local.get $mono_in) (f64.const 0.3))))
        )
      )
    )
    (f32.store (local.get $p2)
      (f32.demote_f64
        (call $flush_denormal
          (f64.add (local.get $h2) (f64.add (f64.mul (local.get $safe_r) (f64.const 0.65)) (f64.mul (local.get $mono_in) (f64.const 0.35))))
        )
      )
    )
    (f32.store (local.get $p3)
      (f32.demote_f64
        (call $flush_denormal
          (f64.add (local.get $h3) (f64.add (f64.mul (local.get $safe_l) (f64.const 0.65)) (f64.mul (local.get $mono_in) (f64.const 0.35))))
        )
      )
    )

    ;; Advance circular delay indices (byte offsets).
    (global.set $idx0_bytes
      (select
        (i32.const 0)
        (i32.add (global.get $idx0_bytes) (i32.const 4))
        (i32.ge_u (i32.add (global.get $idx0_bytes) (i32.const 4)) (global.get $d0_bytes))
      )
    )
    (global.set $idx1_bytes
      (select
        (i32.const 0)
        (i32.add (global.get $idx1_bytes) (i32.const 4))
        (i32.ge_u (i32.add (global.get $idx1_bytes) (i32.const 4)) (global.get $d1_bytes))
      )
    )
    (global.set $idx2_bytes
      (select
        (i32.const 0)
        (i32.add (global.get $idx2_bytes) (i32.const 4))
        (i32.ge_u (i32.add (global.get $idx2_bytes) (i32.const 4)) (global.get $d2_bytes))
      )
    )
    (global.set $idx3_bytes
      (select
        (i32.const 0)
        (i32.add (global.get $idx3_bytes) (i32.const 4))
        (i32.ge_u (i32.add (global.get $idx3_bytes) (i32.const 4)) (global.get $d3_bytes))
      )
    )

    (global.set $tail_active
      (i32.or
        (i32.or (f64.gt (local.get $w) (f64.const 1e-6)) (f64.ne (local.get $lp0) (f64.const 0)))
        (i32.or
          (i32.or (f64.ne (local.get $lp1) (f64.const 0)) (f64.ne (local.get $lp2) (f64.const 0)))
          (f64.ne (local.get $lp3) (f64.const 0))
        )
      )
    )

    (local.set $dry_gain (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.35) (local.get $w))))
    (local.set $shimmer
      (select
        (f64.mul
          (f64.mul (f64.const 0.14) (global.get $metallic))
          (f64.add (f64.sub (local.get $r0) (local.get $r1)) (f64.sub (local.get $r2) (local.get $r3)))
        )
        (f64.const 0)
        (f64.gt (global.get $metallic) (f64.const 0))
      )
    )

    (if (local.get $mono)
      (then
        (local.set $out_m
          (call $flush_denormal
            (call $tanh_f64
              (f64.add
                (f64.mul (local.get $mono_in) (local.get $dry_gain))
                (f64.mul
                  (f64.add
                    (f64.mul
                      (f64.add (f64.add (local.get $r0) (local.get $r1)) (f64.add (local.get $r2) (local.get $r3)))
                      (f64.const 0.3535533905932738)
                    )
                    (f64.mul (local.get $shimmer) (f64.const 0.5))
                  )
                  (local.get $w)
                )
              )
            )
          )
        )
        (global.set $out_l (local.get $out_m))
        (global.set $out_r (local.get $out_m))
      )
      (else
        (global.set $out_l
          (call $flush_denormal
            (call $tanh_f64
              (f64.add
                (f64.mul (local.get $safe_l) (local.get $dry_gain))
                (f64.mul
                  (f64.add (f64.mul (f64.add (local.get $r0) (local.get $r2)) (f64.const 0.5)) (local.get $shimmer))
                  (local.get $w)
                )
              )
            )
          )
        )
        (global.set $out_r
          (call $flush_denormal
            (call $tanh_f64
              (f64.add
                (f64.mul (local.get $safe_r) (local.get $dry_gain))
                (f64.mul
                  (f64.sub (f64.mul (f64.add (local.get $r1) (local.get $r3)) (f64.const 0.5)) (local.get $shimmer))
                  (local.get $w)
                )
              )
            )
          )
        )
      )
    )
  )

  (func (export "stepSample")
    (param $in_l f64) (param $in_r f64) (param $target_wet f64) (param $mono i32)
    (local $safe_l f64)
    (local $safe_r f64)
    (local $out_m f64)
    (if (i32.and (f64.le (local.get $target_wet) (f64.const 1e-6)) (f64.le (global.get $wet) (f64.const 1e-6)))
      (then
        (if (global.get $tail_active) (then (call $reset_internal)))
        (local.set $safe_l (call $safe_finite (local.get $in_l)))
        (local.set $safe_r (call $safe_finite (local.get $in_r)))
        (if (local.get $mono)
          (then
            (local.set $out_m
              (call $flush_denormal (call $tanh_f64 (f64.mul (f64.const 0.5) (f64.add (local.get $safe_l) (local.get $safe_r)))))
            )
            (global.set $out_l (local.get $out_m))
            (global.set $out_r (local.get $out_m))
          )
          (else
            (global.set $out_l (call $flush_denormal (call $tanh_f64 (local.get $safe_l))))
            (global.set $out_r (call $flush_denormal (call $tanh_f64 (local.get $safe_r))))
          )
        )
        (call $write_state)
        (return)
      )
    )
    (call $core_step (local.get $in_l) (local.get $in_r) (local.get $target_wet) (local.get $mono))
    (call $write_state)
  )

  ;; Processes `count` (<= 4096) stereo or mono frames in-place inside 0x10100 (left) and 0x14100 (right).
  (func (export "processBlock")
    (param $count i32) (param $has_right i32) (param $target_wet f64) (param $mono i32) (result i32)
    (local $i i32)
    (local $n i32)
    (local $off_l i32)
    (local $off_r i32)
    (local $in_l f64)
    (local $in_r f64)
    (local $safe_l f64)
    (local $safe_r f64)
    (local $out_m f64)

    (local.set $n (select (i32.const 4096) (local.get $count) (i32.gt_s (local.get $count) (i32.const 4096))))
    (if (i32.le_s (local.get $n) (i32.const 0))
      (then (return (global.get $tail_active)))
    )

    (local.set $i (i32.const 0))
    (loop $frame_loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off_l (i32.add (i32.const 65792) (i32.shl (local.get $i) (i32.const 2))))
          (local.set $off_r (i32.add (i32.const 82176) (i32.shl (local.get $i) (i32.const 2))))
          (local.set $in_l (f64.promote_f32 (f32.load (local.get $off_l))))
          (local.set $in_r
            (select
              (f64.promote_f32 (f32.load (local.get $off_r)))
              (local.get $in_l)
              (local.get $has_right)
            )
          )

          (if (i32.and (f64.le (local.get $target_wet) (f64.const 1e-6)) (f64.le (global.get $wet) (f64.const 1e-6)))
            (then
              (if (global.get $tail_active) (then (call $reset_internal)))
              (local.set $safe_l (call $safe_finite (local.get $in_l)))
              (local.set $safe_r (call $safe_finite (local.get $in_r)))
              (if (local.get $mono)
                (then
                  (local.set $out_m
                    (call $flush_denormal (call $tanh_f64 (f64.mul (f64.const 0.5) (f64.add (local.get $safe_l) (local.get $safe_r)))))
                  )
                  (f32.store (local.get $off_l) (f32.demote_f64 (local.get $out_m)))
                  (if (local.get $has_right)
                    (then (f32.store (local.get $off_r) (f32.demote_f64 (local.get $out_m))))
                  )
                )
                (else
                  (f32.store (local.get $off_l) (f32.demote_f64 (call $flush_denormal (call $tanh_f64 (local.get $safe_l)))))
                  (if (local.get $has_right)
                    (then (f32.store (local.get $off_r) (f32.demote_f64 (call $flush_denormal (call $tanh_f64 (local.get $safe_r))))))
                  )
                )
              )
            )
            (else
              (call $core_step (local.get $in_l) (local.get $in_r) (local.get $target_wet) (local.get $mono))
              (f32.store (local.get $off_l) (f32.demote_f64 (global.get $out_l)))
              (if (local.get $has_right)
                (then (f32.store (local.get $off_r) (f32.demote_f64 (global.get $out_r))))
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $frame_loop)
        )
      )
    )

    (if (i32.and (f64.le (local.get $target_wet) (f64.const 1e-6)) (i32.and (f64.le (global.get $wet) (f64.const 1e-6)) (global.get $tail_active)))
      (then (call $reset_internal))
      (else (call $write_state))
    )
    (global.get $tail_active)
  )
)
