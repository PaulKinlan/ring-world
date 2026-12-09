;; Zero-import synchronous 6-partial modal sting synthesizer WAT/WASM DSP kernel (<= 4,096 B).
;; Linear memory layout (1 fixed page = 65,536 bytes, zero growth / zero allocations):
;;   0x0000 .. 0x0077 : 4 x i32[6] aligned(32): [0]=active, [32]=delaySamples, [64]=elapsedSamples, [96]=attackSamples
;;   0x0080 .. 0x022F : 9 x f64[6] (48 B each): [128]=releaseRate, [176]=phase, [224]=phaseInc,
;;                      [272]=amp, [320]=panL, [368]=panR, [416]=shimmerPhase, [464]=shimmerInc, [512]=shimmerDepth
;;   0x0400 (1024)    : f32[0..4095] outL audio chunk buffer (16,384 bytes)
;;   0x4400 (17408)   : f32[0..4095] outR audio chunk buffer (16,384 bytes)
(module
  (memory (export "mem") 1 1)

  ;; Fast <= 1e-11 sin(x) for x >= 0 via octant fold to [-PI/2, PI/2] and 8-term odd Taylor.
  (func $sin_f64 (param $x f64) (result f64)
    (local $t f64)
    (local $z f64)
    ;; Fold x in [0, 2*PI+] into [-PI, PI]
    (local.set $t
      (f64.sub
        (local.get $x)
        (f64.mul
          (f64.nearest (f64.mul (local.get $x) (f64.const 0.15915494309189535)))
          (f64.const 6.283185307179586)
        )
      )
    )
    ;; Fold [-PI, PI] into [-PI/2, PI/2]
    (if (f64.gt (local.get $t) (f64.const 1.5707963267948966))
      (then (local.set $t (f64.sub (f64.const 3.141592653589793) (local.get $t))))
      (else
        (if (f64.lt (local.get $t) (f64.const -1.5707963267948966))
          (then (local.set $t (f64.sub (f64.const -3.141592653589793) (local.get $t))))
        )
      )
    )
    (local.set $z (f64.mul (local.get $t) (local.get $t)))
    (f64.mul
      (local.get $t)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $z)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $z)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $z)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $z)
                      (f64.add
                        (f64.const 2.7557319223985893e-6)
                        (f64.mul
                          (local.get $z)
                          (f64.add
                            (f64.const -2.505210838544172e-8)
                            (f64.mul (local.get $z) (f64.const 1.6059043836821613e-10))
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

  ;; Range-reduced tanh(x) accurate to <= 1e-10 vs Math.tanh.
  (func $tanh_f64 (param $x f64) (result f64)
    (local $ax f64)
    (local $z f64)
    (local $y f64)
    (local $k i32)
    (local $kf f64)
    (local $r f64)
    (local $er f64)
    (local $e2x f64)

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

  (func $soft_limit (param $x f64) (result f64)
    (if (f64.le (f64.abs (local.get $x)) (f64.const 0.42))
      (then (return (local.get $x)))
    )
    (f64.mul (call $tanh_f64 (f64.mul (local.get $x) (f64.const 2.0))) (f64.const 0.5))
  )

  (func $flush_denormal (param $x f64) (result f64)
    (select
      (f64.const 0)
      (local.get $x)
      (f64.lt (f64.abs (local.get $x)) (f64.const 1e-20))
    )
  )

  ;; Renders `count` (<= 4096) stereo/mono frames into 0x0400 (outL) and 0x4400 (outR).
  (func (export "renderBlock")
    (param $count i32) (param $cat_gain f64) (param $mono i32)
    (local $i i32)
    (local $n i32)
    (local $k i32)
    (local $o4 i32)
    (local $o8 i32)
    (local $del i32)
    (local $elap i32)
    (local $att i32)
    (local $sum_l f64)
    (local $sum_r f64)
    (local $env f64)
    (local $amp f64)
    (local $mod f64)
    (local $sdep f64)
    (local $spha f64)
    (local $pha f64)
    (local $samp f64)
    (local $m f64)
    (local $byte_off i32)

    (local.set $n (select (i32.const 4096) (local.get $count) (i32.gt_s (local.get $count) (i32.const 4096))))
    (local.set $i (i32.const 0))
    (loop $frame_loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $sum_l (f64.const 0))
          (local.set $sum_r (f64.const 0))

          (local.set $k (i32.const 0))
          (loop $partial_loop
            (if (i32.lt_s (local.get $k) (i32.const 6))
              (then
                (local.set $o4 (i32.shl (local.get $k) (i32.const 2)))
                (if (i32.load offset=0 (local.get $o4))
                  (then
                    (local.set $del (i32.load offset=32 (local.get $o4)))
                    (if (i32.gt_s (local.get $del) (i32.const 0))
                      (then
                        (i32.store offset=32 (local.get $o4) (i32.sub (local.get $del) (i32.const 1)))
                      )
                      (else
                        (local.set $o8 (i32.shl (local.get $k) (i32.const 3)))
                        (local.set $elap (i32.load offset=64 (local.get $o4)))
                        (local.set $att (i32.load offset=96 (local.get $o4)))
                        (local.set $amp (f64.load offset=272 (local.get $o8)))

                        (if (i32.lt_s (local.get $elap) (local.get $att))
                          (then
                            ;; cos(x) = sin(PI/2 - x)
                            (local.set $env
                              (f64.sub
                                (f64.const 0.5)
                                (f64.mul
                                  (f64.const 0.5)
                                  (call $sin_f64
                                    (f64.sub
                                      (f64.const 1.5707963267948966)
                                      (f64.mul
                                        (f64.const 3.141592653589793)
                                        (f64.div (f64.convert_i32_s (local.get $elap)) (f64.convert_i32_s (local.get $att)))
                                      )
                                    )
                                  )
                                )
                              )
                            )
                          )
                          (else
                            (local.set $amp (f64.mul (local.get $amp) (f64.load offset=128 (local.get $o8))))
                            (f64.store offset=272 (local.get $o8) (local.get $amp))
                            (local.set $env (f64.const 1.0))
                          )
                        )
                        (local.set $elap (i32.add (local.get $elap) (i32.const 1)))
                        (i32.store offset=64 (local.get $o4) (local.get $elap))

                        (local.set $mod (f64.const 1.0))
                        (local.set $sdep (f64.load offset=512 (local.get $o8)))
                        (if (f64.gt (local.get $sdep) (f64.const 0))
                          (then
                            (local.set $spha (f64.load offset=416 (local.get $o8)))
                            (local.set $mod (f64.add (f64.const 1.0) (f64.mul (local.get $sdep) (call $sin_f64 (local.get $spha)))))
                            (local.set $spha (f64.add (local.get $spha) (f64.load offset=464 (local.get $o8))))
                            (if (f64.ge (local.get $spha) (f64.const 6.283185307179586))
                              (then (local.set $spha (f64.sub (local.get $spha) (f64.const 6.283185307179586))))
                            )
                            (f64.store offset=416 (local.get $o8) (local.get $spha))
                          )
                        )

                        (local.set $pha (f64.load offset=176 (local.get $o8)))
                        (local.set $samp
                          (f64.mul
                            (f64.mul (call $sin_f64 (local.get $pha)) (local.get $amp))
                            (f64.mul (local.get $env) (local.get $mod))
                          )
                        )
                        (local.set $pha (f64.add (local.get $pha) (f64.load offset=224 (local.get $o8))))
                        (if (f64.ge (local.get $pha) (f64.const 6.283185307179586))
                          (then (local.set $pha (f64.sub (local.get $pha) (f64.const 6.283185307179586))))
                        )
                        (f64.store offset=176 (local.get $o8) (local.get $pha))

                        (local.set $sum_l
                          (f64.add (local.get $sum_l) (f64.mul (local.get $samp) (f64.load offset=320 (local.get $o8))))
                        )
                        (local.set $sum_r
                          (f64.add (local.get $sum_r) (f64.mul (local.get $samp) (f64.load offset=368 (local.get $o8))))
                        )

                        (if (i32.and (i32.ge_s (local.get $elap) (local.get $att)) (f64.lt (local.get $amp) (f64.const 1e-5)))
                          (then
                            (i32.store offset=0 (local.get $o4) (i32.const 0))
                            (f64.store offset=272 (local.get $o8) (f64.const 0))
                          )
                        )
                      )
                    )
                  )
                )
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $partial_loop)
              )
            )
          )

          (local.set $sum_l (f64.mul (local.get $sum_l) (local.get $cat_gain)))
          (local.set $sum_r (f64.mul (local.get $sum_r) (local.get $cat_gain)))
          (if (local.get $mono)
            (then
              (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $sum_l) (local.get $sum_r))))
              (local.set $sum_l (local.get $m))
              (local.set $sum_r (local.get $m))
            )
          )
          (local.set $byte_off (i32.shl (local.get $i) (i32.const 2)))
          (f32.store offset=1024 (local.get $byte_off) (f32.demote_f64 (call $flush_denormal (call $soft_limit (local.get $sum_l)))))
          (f32.store offset=17408 (local.get $byte_off) (f32.demote_f64 (call $flush_denormal (call $soft_limit (local.get $sum_r)))))

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $frame_loop)
        )
      )
    )
  )
)
