;; Zero-import synchronous 5-tube modal wind-chime DSP kernel (<= 4,096 B).
;; Linear memory layout (1 fixed page = 65,536 bytes, zero growth / zero allocations):
;;   0x0000 .. 0x018F : 10 x f64[5] resonator coeff/state arrays (400 bytes total):
;;                      [0]=a1, [40]=a2, [80]=sinW, [120]=y1, [160]=y2,
;;                      [200]=oa1, [240]=oa2, [280]=oSinW, [320]=oy1, [360]=oy2
;;   0x0190 .. 0x01B7 : 2 x f32[5] panning gain arrays (40 bytes): [400]=panL, [420]=panR
;;   0x0200 (512)     : f64 currentGain, [520] f64 chimeLevel, [528] i32 nextStrikeSamples
;;   0x0400 (1024)    : f32[0..4095] left audio chunk buffer (16,384 bytes)
;;   0x4400 (17408)   : f32[0..4095] right audio chunk buffer (16,384 bytes)
(module
  (memory (export "mem") 1 1)

  (global $sample_rate (mut f64) (f64.const 48000))
  (global $gain_alpha (mut f64) (f64.const 0))
  (global $current_gain (mut f64) (f64.const 0))
  (global $rng (mut i32) (i32.const 1))
  (global $next_strike (mut i32) (i32.const 0))

  (func $flush_denormal (param $x f64) (result f64)
    (select
      (local.get $x)
      (f64.const 0)
      (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
    )
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (result f64) (f64.gt (local.get $v) (f64.const 0))
      (then (f64.min (local.get $v) (f64.const 1.0)))
      (else (f64.const 0))
    )
  )

  ;; Bit-exact XorShift32.nextUnit() matching dsp.ts.
  (func $next_unit (result f64)
    (local $x i32)
    (local.set $x (global.get $rng))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (global.set $rng (local.get $x))
    (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 4294967296.0))
  )

  ;; Exact Math.round(x) for non-negative finite x.
  (func $round_nonneg_i32 (param $x f64) (result i32)
    (local $fl f64)
    (local.set $fl (f64.floor (local.get $x)))
    (i32.trunc_f64_s
      (select
        (f64.add (local.get $fl) (f64.const 1.0))
        (local.get $fl)
        (f64.ge (f64.sub (local.get $x) (local.get $fl)) (f64.const 0.5))
      )
    )
  )

  (func $trigger_strike (param $strike_drive f64) (param $attack_mix f64) (param $overtone_mix f64)
    (local $tube i32)
    (local $u f64)
    (local $vel f64)
    (local $over_vel f64)
    (local $off i32)

    (local.set $u (call $next_unit))
    (local.set $tube (i32.rem_u (i32.trunc_f64_u (f64.floor (f64.mul (local.get $u) (f64.const 5.0)))) (i32.const 5)))
    (local.set $vel
      (f64.mul
        (f64.mul
          (f64.add (f64.const 0.12) (f64.mul (f64.const 0.16) (call $next_unit)))
          (local.get $strike_drive)
        )
        (local.get $attack_mix)
      )
    )
    (local.set $off (i32.shl (local.get $tube) (i32.const 3)))
    (f64.store offset=120
      (local.get $off)
      (f64.add
        (f64.load offset=120 (local.get $off))
        (f64.mul (local.get $vel) (f64.load offset=80 (local.get $off)))
      )
    )
    (local.set $over_vel (f64.mul (local.get $vel) (local.get $overtone_mix)))
    (f64.store offset=320
      (local.get $off)
      (f64.add
        (f64.load offset=320 (local.get $off))
        (f64.mul (local.get $over_vel) (f64.load offset=280 (local.get $off)))
      )
    )
  )

  (func $schedule_next_strike (param $strike_drive f64)
    (local $drive f64)
    (local $min_s f64)
    (local $max_s f64)
    (local $wait_s f64)
    (local $samples i32)

    (local.set $drive (call $clamp01 (local.get $strike_drive)))
    (if (f64.le (local.get $drive) (f64.const 0))
      (then
        (global.set $next_strike (i32.const -1))
        (return)
      )
    )
    (local.set $min_s (f64.add (f64.const 0.08) (f64.mul (f64.const 0.65) (f64.sub (f64.const 1.0) (local.get $drive)))))
    (local.set $max_s (f64.add (f64.const 0.24) (f64.mul (f64.const 1.45) (f64.sub (f64.const 1.0) (local.get $drive)))))
    (local.set $wait_s
      (f64.add
        (local.get $min_s)
        (f64.mul (f64.sub (local.get $max_s) (local.get $min_s)) (call $next_unit))
      )
    )
    (local.set $samples (call $round_nonneg_i32 (f64.mul (local.get $wait_s) (global.get $sample_rate))))
    (global.set $next_strike
      (select (i32.const 64) (local.get $samples) (i32.lt_s (local.get $samples) (i32.const 64)))
    )
  )

  (func (export "init")
    (param $sample_rate f64) (param $rng_seed i32) (param $gain_alpha f64) (param $current_gain f64)
    (global.set $sample_rate (local.get $sample_rate))
    (global.set $rng (select (i32.const 1) (local.get $rng_seed) (i32.eqz (local.get $rng_seed))))
    (global.set $gain_alpha (local.get $gain_alpha))
    (global.set $current_gain (local.get $current_gain))
    (global.set $next_strike (i32.const 0))
    (f64.store (i32.const 512) (local.get $current_gain))
    (f64.store (i32.const 520) (f64.const 0))
    (i32.store (i32.const 528) (i32.const 0))
  )

  (func (export "syncMeta") (param $current_gain f64) (param $next_strike i32)
    (global.set $current_gain (local.get $current_gain))
    (global.set $next_strike (local.get $next_strike))
  )

  ;; Renders `count` (<= 4096) stereo/mono frames into 0x0400 (left) and 0x4400 (right).
  (func (export "renderBlock")
    (param $count i32)
    (param $has_right i32)
    (param $mono i32)
    (param $target_gain f64)
    (param $strike_drive f64)
    (param $attack_mix f64)
    (param $overtone_mix f64)
    (param $is_last i32)
    (result f64)

    (local $i i32)
    (local $n i32)
    (local $k i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $g f64)
    (local $alpha f64)
    (local $max_out f64)
    (local $sum_l f64)
    (local $sum_r f64)
    (local $y1k f64)
    (local $y2k f64)
    (local $yn f64)
    (local $oy1k f64)
    (local $oy2k f64)
    (local $oyn f64)
    (local $tube_sig f64)
    (local $raw f64)
    (local $out_v f64)
    (local $clean f64)
    (local $abs_v f64)
    (local $ns i32)

    (local.set $n (select (i32.const 4096) (local.get $count) (i32.gt_s (local.get $count) (i32.const 4096))))
    (local.set $g (global.get $current_gain))
    (local.set $alpha (global.get $gain_alpha))
    (local.set $max_out (f64.const 0))

    (local.set $i (i32.const 0))
    (loop $sample_loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $g
            (f64.add (local.get $g) (f64.mul (f64.sub (local.get $target_gain) (local.get $g)) (local.get $alpha)))
          )
          (local.set $ns (global.get $next_strike))
          (if (i32.ge_s (local.get $ns) (i32.const 0))
            (then
              (if (i32.eqz (local.get $ns))
                (then
                  (call $trigger_strike (local.get $strike_drive) (local.get $attack_mix) (local.get $overtone_mix))
                  (call $schedule_next_strike (local.get $strike_drive))
                )
                (else (global.set $next_strike (i32.sub (local.get $ns) (i32.const 1))))
              )
            )
          )

          (local.set $sum_l (f64.const 0))
          (local.set $sum_r (f64.const 0))
          (local.set $k (i32.const 0))
          (loop $tube_loop
            (if (i32.lt_s (local.get $k) (i32.const 5))
              (then
                (local.set $off8 (i32.shl (local.get $k) (i32.const 3)))
                (local.set $off4 (i32.shl (local.get $k) (i32.const 2)))

                (local.set $y1k (f64.load offset=120 (local.get $off8)))
                (local.set $y2k (f64.load offset=160 (local.get $off8)))
                (local.set $yn
                  (f64.add
                    (f64.mul (f64.load offset=0 (local.get $off8)) (local.get $y1k))
                    (f64.mul (f64.load offset=40 (local.get $off8)) (local.get $y2k))
                  )
                )
                (f64.store offset=160 (local.get $off8) (local.get $y1k))
                (f64.store offset=120 (local.get $off8) (local.get $yn))

                (local.set $oy1k (f64.load offset=320 (local.get $off8)))
                (local.set $oy2k (f64.load offset=360 (local.get $off8)))
                (local.set $oyn
                  (f64.add
                    (f64.mul (f64.load offset=200 (local.get $off8)) (local.get $oy1k))
                    (f64.mul (f64.load offset=240 (local.get $off8)) (local.get $oy2k))
                  )
                )
                (f64.store offset=360 (local.get $off8) (local.get $oy1k))
                (f64.store offset=320 (local.get $off8) (local.get $oyn))

                (local.set $tube_sig (f64.add (local.get $yn) (local.get $oyn)))
                (local.set $sum_l
                  (f64.add (local.get $sum_l) (f64.mul (local.get $tube_sig) (f64.promote_f32 (f32.load offset=400 (local.get $off4)))))
                )
                (local.set $sum_r
                  (f64.add (local.get $sum_r) (f64.mul (local.get $tube_sig) (f64.promote_f32 (f32.load offset=420 (local.get $off4)))))
                )

                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $tube_loop)
              )
            )
          )

          (local.set $raw (f64.mul (local.get $sum_l) (local.get $g)))
          (local.set $out_v
            (select
              (f64.const 0)
              (f64.div (f64.mul (f64.const 0.5) (local.get $raw)) (f64.add (f64.const 0.5) (f64.abs (local.get $raw))))
              (f64.eq (local.get $raw) (f64.const 0))
            )
          )
          (local.set $clean (call $flush_denormal (local.get $out_v)))
          (f32.store offset=1024 (i32.shl (local.get $i) (i32.const 2)) (f32.demote_f64 (local.get $clean)))
          (local.set $abs_v (f64.abs (local.get $clean)))
          (if (f64.gt (local.get $abs_v) (local.get $max_out)) (then (local.set $max_out (local.get $abs_v))))

          (if (local.get $has_right)
            (then
              (if (local.get $mono)
                (then
                  (f32.store offset=17408 (i32.shl (local.get $i) (i32.const 2)) (f32.demote_f64 (local.get $clean)))
                )
                (else
                  (local.set $raw (f64.mul (local.get $sum_r) (local.get $g)))
                  (local.set $out_v
                    (select
                      (f64.const 0)
                      (f64.div (f64.mul (f64.const 0.5) (local.get $raw)) (f64.add (f64.const 0.5) (f64.abs (local.get $raw))))
                      (f64.eq (local.get $raw) (f64.const 0))
                    )
                  )
                  (local.set $clean (call $flush_denormal (local.get $out_v)))
                  (f32.store offset=17408 (i32.shl (local.get $i) (i32.const 2)) (f32.demote_f64 (local.get $clean)))
                  (local.set $abs_v (f64.abs (local.get $clean)))
                  (if (f64.gt (local.get $abs_v) (local.get $max_out)) (then (local.set $max_out (local.get $abs_v))))
                )
              )
            )
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $sample_loop)
        )
      )
    )

    (if (local.get $is_last)
      (then
        (local.set $k (i32.const 0))
        (loop $flush_loop
          (if (i32.lt_s (local.get $k) (i32.const 5))
            (then
              (local.set $off8 (i32.shl (local.get $k) (i32.const 3)))
              (f64.store offset=120 (local.get $off8) (call $flush_denormal (f64.load offset=120 (local.get $off8))))
              (f64.store offset=160 (local.get $off8) (call $flush_denormal (f64.load offset=160 (local.get $off8))))
              (f64.store offset=320 (local.get $off8) (call $flush_denormal (f64.load offset=320 (local.get $off8))))
              (f64.store offset=360 (local.get $off8) (call $flush_denormal (f64.load offset=360 (local.get $off8))))
              (local.set $k (i32.add (local.get $k) (i32.const 1)))
              (br $flush_loop)
            )
          )
        )
        (if (i32.and (f64.le (local.get $g) (f64.const 1e-7)) (f64.eq (local.get $target_gain) (f64.const 0)))
          (then (local.set $g (f64.const 0)))
        )
      )
    )

    (global.set $current_gain (local.get $g))
    (f64.store (i32.const 512) (local.get $g))
    (f64.store (i32.const 520) (local.get $max_out))
    (i32.store (i32.const 528) (global.get $next_strike))
    (local.get $max_out)
  )
)
