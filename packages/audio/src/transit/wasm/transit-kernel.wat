;; Zero-import WebAssembly DSP kernel for `@arcward/audio` `TransitVoice` (`#736`, `#1598`).
;; Fits strictly <= 4,096 bytes so synchronous `new WebAssembly.Module` succeeds in AudioWorklet,
;; Web Workers, browser main thread, and Node with zero allocations in `renderBlock`.
(module
  (memory (export "mem") 1 1)

  ;; Constants
  ;; TWO_PI      = 6.283185307179586
  ;; PI          = 3.141592653589793
  ;; HALF_PI     = 1.5707963267948966
  ;; INV_TWO_PI  = 0.15915494309189535
  ;; SQRT1_2     = 0.7071067811865476
  ;; PI_QUARTER  = 0.7853981633974483

  ;; Accurate f64 sin(x) for x >= 0 via modulo 2*pi + quadrant fold + degree-11 Taylor (< 6e-8 error).
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $s f64)
    (local $u f64)
    (local.set $x
      (f64.sub
        (local.get $x)
        (f64.mul
          (f64.const 6.283185307179586)
          (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535))))))
    (if (f64.lt (local.get $x) (f64.const 0))
      (then (local.set $x (f64.add (local.get $x) (f64.const 6.283185307179586)))))
    (local.set $s (f64.const 1.0))
    (if (f64.gt (local.get $x) (f64.const 3.141592653589793))
      (then
        (local.set $x (f64.sub (local.get $x) (f64.const 3.141592653589793)))
        (local.set $s (f64.const -1.0))))
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
      (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x)))))
    (local.set $u (f64.mul (local.get $x) (local.get $x)))
    ;; x * (1 + u * (-1/6 + u * (1/120 + u * (-1/5040 + u * (1/362880 - u/39916800)))))
    (f64.mul
      (local.get $s)
      (f64.mul
        (local.get $x)
        (f64.add
          (f64.const 1.0)
          (f64.mul
            (local.get $u)
            (f64.add
              (f64.const -0.16666666666666666)
              (f64.mul
                (local.get $u)
                (f64.add
                  (f64.const 0.008333333333333333)
                  (f64.mul
                    (local.get $u)
                    (f64.add
                      (f64.const -0.0001984126984126984)
                      (f64.mul
                        (local.get $u)
                        (f64.add
                          (f64.const 2.7557319223985893e-6)
                          (f64.mul (local.get $u) (f64.const -2.505210838544172e-8))))))))))))))

  ;; Accurate f64 exp(x) for x <= 0 via 2^k * P(r), |r| <= ln(2)/2 (< 1e-8 error).
  (func $exp_neg (param $x f64) (result f64)
    (local $kf f64)
    (local $r f64)
    (local $ki i64)
    (local $poly f64)
    (if (f64.le (local.get $x) (f64.const -700.0))
      (then (return (f64.const 0.0))))
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (return (f64.const 1.0))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471805599453))))
    (local.set $poly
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
                                (f64.mul (local.get $r) (f64.const 0.0001984126984126984))))))))))))))))
    (local.set $ki (i64.add (i64.trunc_f64_s (local.get $kf)) (i64.const 1023)))
    (f64.mul (local.get $poly) (f64.reinterpret_i64 (i64.shl (local.get $ki) (i64.const 52)))))

  (func $flush (param $x f64) (result f64)
    (if (result f64) (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))))

  ;; XorShift32 returning [-1, 1) while persisting updated state at byte 264.
  (func $rng_next (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 264)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 264) (local.get $x))
    (f64.sub
      (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0))
      (f64.const 1.0)))

  ;; Wraps phase in [0, TWO_PI) once after adding step.
  (func $wrap_2pi (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 6.283185307179586))
      (then (f64.sub (local.get $p) (f64.const 6.283185307179586)))
      (else (local.get $p))))

  ;; Renders `frames` samples (up to 4096) into `outL` (byte 19408) & `outR` (byte 35792).
  ;; Returns number of samples rendered (>= 0). Early vacuum exits zero remaining outL/outR.
  (func (export "renderBlock") (param $frames i32) (result i32)
    (local $i i32)
    (local $k i32)
    (local $s i32)
    (local $in_vac i32)
    (local $mono i32)
    (local $collapse i32)
    (local $dt f64)
    (local $step_slew f64)
    (local $air_slew f64)
    (local $t_air f64)
    (local $t_ride f64)
    (local $t_speed f64)
    (local $t_viaduct f64)
    (local $t_tunnel f64)
    (local $t_rim f64)
    (local $t_pan f64)
    (local $air f64)
    (local $ride f64)
    (local $speed f64)
    (local $viaduct f64)
    (local $tunnel f64)
    (local $rim f64)
    (local $pan f64)
    (local $ph1 f64)
    (local $ph2 f64)
    (local $ph3 f64)
    (local $phRim f64)
    (local $wind_ic1 f64)
    (local $wind_ic2 f64)
    (local $hum_ic1 f64)
    (local $hum_ic2 f64)
    (local $wind_a1 f64)
    (local $wind_a2 f64)
    (local $wind_a3 f64)
    (local $hum_a1 f64)
    (local $hum_a2 f64)
    (local $hum_a3 f64)
    (local $d_idx_l i32)
    (local $d_idx_r i32)
    (local $base_hz f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $v3 f64)
    (local $hum_out f64)
    (local $wind_out f64)
    (local $angle f64)
    (local $pan_l f64)
    (local $pan_r f64)
    (local $mix_l f64)
    (local $mix_r f64)
    (local $age f64)
    (local $dur f64)
    (local $t f64)
    (local $pscale f64)
    (local $p0 f64)
    (local $p1 f64)
    (local $p2 f64)
    (local $env1 f64)
    (local $env2 f64)
    (local $env3 f64)
    (local $sample f64)
    (local $dl f64)
    (local $dr f64)
    (local $out_l f64)
    (local $out_r f64)
    (local $off i32)
    (local $vL v128)
    (local $vR v128)
    (local $vEps v128)
    (local $vHalf v128)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096))))

    ;; Load block config & persistent state into locals
    (local.set $dt (f64.load (i32.const 0)))
    (local.set $step_slew (f64.load (i32.const 8)))
    (local.set $in_vac (i32.load (i32.const 256)))
    (local.set $mono (i32.load (i32.const 260)))
    (local.set $collapse (i32.load (i32.const 276)))
    (local.set $air_slew
      (if (result f64) (local.get $in_vac)
        (then (f64.load (i32.const 16)))
        (else (local.get $step_slew))))

    (local.set $t_air (f64.load (i32.const 24)))
    (local.set $t_ride (f64.load (i32.const 32)))
    (local.set $t_speed (f64.load (i32.const 40)))
    (local.set $t_viaduct (f64.load (i32.const 48)))
    (local.set $t_tunnel (f64.load (i32.const 56)))
    (local.set $t_rim (f64.load (i32.const 64)))
    (local.set $t_pan (f64.load (i32.const 72)))

    (local.set $air (f64.load (i32.const 80)))
    (local.set $ride (f64.load (i32.const 88)))
    (local.set $speed (f64.load (i32.const 96)))
    (local.set $viaduct (f64.load (i32.const 104)))
    (local.set $tunnel (f64.load (i32.const 112)))
    (local.set $rim (f64.load (i32.const 120)))
    (local.set $pan (f64.load (i32.const 128)))
    (local.set $ph1 (f64.load (i32.const 136)))
    (local.set $ph2 (f64.load (i32.const 144)))
    (local.set $ph3 (f64.load (i32.const 152)))
    (local.set $phRim (f64.load (i32.const 160)))

    (local.set $wind_ic1 (f64.load (i32.const 168)))
    (local.set $wind_ic2 (f64.load (i32.const 176)))
    (local.set $wind_a1 (f64.load (i32.const 184)))
    (local.set $wind_a2 (f64.load (i32.const 192)))
    (local.set $wind_a3 (f64.load (i32.const 200)))
    (local.set $hum_ic1 (f64.load (i32.const 208)))
    (local.set $hum_ic2 (f64.load (i32.const 216)))
    (local.set $hum_a1 (f64.load (i32.const 224)))
    (local.set $hum_a2 (f64.load (i32.const 232)))
    (local.set $hum_a3 (f64.load (i32.const 240)))

    (local.set $d_idx_l (i32.load (i32.const 268)))
    (local.set $d_idx_r (i32.load (i32.const 272)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $frame_loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        ;; Smooth parameters
        (local.set $air (f64.add (local.get $air) (f64.mul (f64.sub (local.get $t_air) (local.get $air)) (local.get $air_slew))))
        (local.set $ride (f64.add (local.get $ride) (f64.mul (f64.sub (local.get $t_ride) (local.get $ride)) (local.get $step_slew))))
        (local.set $speed (f64.add (local.get $speed) (f64.mul (f64.sub (local.get $t_speed) (local.get $speed)) (local.get $step_slew))))
        (local.set $viaduct (f64.add (local.get $viaduct) (f64.mul (f64.sub (local.get $t_viaduct) (local.get $viaduct)) (local.get $step_slew))))
        (local.set $tunnel (f64.add (local.get $tunnel) (f64.mul (f64.sub (local.get $t_tunnel) (local.get $tunnel)) (local.get $step_slew))))
        (local.set $rim (f64.add (local.get $rim) (f64.mul (f64.sub (local.get $t_rim) (local.get $rim)) (local.get $step_slew))))
        (local.set $pan (f64.add (local.get $pan) (f64.mul (f64.sub (local.get $t_pan) (local.get $pan)) (local.get $step_slew))))

        ;; Vacuum early cutoff mid-block
        (if (i32.and (local.get $in_vac) (f64.lt (local.get $air) (f64.const 1e-5)))
          (then
            (local.set $air (f64.const 0.0))
            (i64.store (i32.const 320) (i64.const 0))
            (memory.fill (i32.const 1024) (i32.const 0) (i32.const 7996))
            (memory.fill (i32.const 9024) (i32.const 0) (i32.const 10372))
            (local.set $wind_ic1 (f64.const 0.0))
            (local.set $wind_ic2 (f64.const 0.0))
            (local.set $hum_ic1 (f64.const 0.0))
            (local.set $hum_ic2 (f64.const 0.0))
            ;; Zero remaining [i..frames) samples in outL & outR
            (local.set $k (i32.shl (local.get $i) (i32.const 2)))
            (local.set $off (i32.shl (i32.sub (local.get $frames) (local.get $i)) (i32.const 2)))
            (memory.fill (i32.add (i32.const 19408) (local.get $k)) (i32.const 0) (local.get $off))
            (memory.fill (i32.add (i32.const 35792) (local.get $k)) (i32.const 0) (local.get $off))
            (br $done)))

        ;; 1. Maglev traction harmonics
        (local.set $base_hz (f64.add (f64.const 54.0) (f64.mul (local.get $speed) (f64.const 158.0))))
        (local.set $v1 (f64.mul (f64.const 6.283185307179586) (local.get $dt)))
        (local.set $ph1 (call $wrap_2pi (f64.add (local.get $ph1) (f64.mul (local.get $v1) (local.get $base_hz)))))
        (local.set $ph2 (call $wrap_2pi (f64.add (local.get $ph2) (f64.mul (local.get $v1) (f64.mul (local.get $base_hz) (f64.const 1.997))))))
        (local.set $ph3 (call $wrap_2pi (f64.add (local.get $ph3) (f64.mul (local.get $v1) (f64.mul (local.get $base_hz) (f64.const 3.01))))))
        (local.set $phRim (call $wrap_2pi (f64.add (local.get $phRim) (f64.mul (local.get $v1) (f64.add (f64.mul (local.get $base_hz) (f64.const 4.5)) (f64.const 140.0))))))

        (local.set $sample
          (f64.mul
            (f64.mul
              (f64.add
                (f64.add
                  (f64.mul (call $sin (local.get $ph1)) (f64.const 0.55))
                  (f64.mul (call $sin (local.get $ph2)) (f64.add (f64.const 0.24) (f64.mul (f64.const 0.16) (local.get $speed)))))
                (f64.add
                  (f64.mul (call $sin (local.get $ph3)) (f64.add (f64.const 0.1) (f64.mul (f64.const 0.12) (local.get $speed))))
                  (f64.mul (call $sin (local.get $phRim)) (f64.mul (f64.const 0.16) (local.get $rim)))))
              (local.get $ride))
            (f64.add (f64.const 0.14) (f64.mul (f64.const 0.22) (local.get $speed)))))

        ;; #humFilter.stepLow(sample)
        (local.set $v3 (f64.sub (local.get $sample) (local.get $hum_ic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $hum_a1) (local.get $hum_ic1)) (f64.mul (local.get $hum_a2) (local.get $v3))))
        (local.set $v2 (f64.add (local.get $hum_ic2) (f64.add (f64.mul (local.get $hum_a2) (local.get $hum_ic1)) (f64.mul (local.get $hum_a3) (local.get $v3)))))
        (local.set $hum_ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $hum_ic1)))
        (local.set $hum_ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $hum_ic2)))
        (local.set $hum_out (local.get $v2))

        ;; 2. Viaduct crosswind slipstream: #windFilter.stepBand(rng.next()) * windGain
        (local.set $sample (call $rng_next))
        (local.set $v3 (f64.sub (local.get $sample) (local.get $wind_ic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $wind_a1) (local.get $wind_ic1)) (f64.mul (local.get $wind_a2) (local.get $v3))))
        (local.set $v2 (f64.add (local.get $wind_ic2) (f64.add (f64.mul (local.get $wind_a2) (local.get $wind_ic1)) (f64.mul (local.get $wind_a3) (local.get $v3)))))
        (local.set $wind_ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wind_ic1)))
        (local.set $wind_ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wind_ic2)))
        (local.set $wind_out
          (f64.mul
            (local.get $v1)
            (f64.mul
              (local.get $ride)
              (f64.mul (local.get $viaduct) (f64.add (f64.const 0.04) (f64.mul (f64.const 0.12) (local.get $speed)))))))

        ;; Constant-power bed pan
        (if (local.get $mono)
          (then
            (local.set $pan_l (f64.const 0.7071067811865476))
            (local.set $pan_r (f64.const 0.7071067811865476)))
          (else
            (local.set $v1 (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $pan))))
            (local.set $angle (f64.mul (f64.add (local.get $v1) (f64.const 1.0)) (f64.const 0.7853981633974483)))
            (local.set $pan_l (call $sin (f64.add (local.get $angle) (f64.const 1.5707963267948966))))
            (local.set $pan_r (call $sin (local.get $angle)))
            (if (f64.lt (local.get $pan_l) (f64.const 1e-7)) (then (local.set $pan_l (f64.const 0.0))))
            (if (f64.lt (local.get $pan_r) (f64.const 1e-7)) (then (local.set $pan_r (f64.const 0.0))))))

        (local.set $v1 (f64.add (local.get $hum_out) (local.get $wind_out)))
        (local.set $mix_l (f64.mul (local.get $v1) (local.get $pan_l)))
        (local.set $mix_r (f64.mul (local.get $v1) (local.get $pan_r)))

        ;; 3. Polyphonic station chimes / cue triggers (8 slots)
        (local.set $s (i32.const 0))
        (block $slots_done
          (loop $slot_loop
            (br_if $slots_done (i32.ge_s (local.get $s) (i32.const 8)))
            (if (i32.ne (i32.load8_u (i32.add (i32.const 320) (local.get $s))) (i32.const 0))
              (then
                (local.set $off (i32.shl (local.get $s) (i32.const 2)))
                (local.set $age (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 336) (local.get $off)))) (local.get $dt)))
                (local.set $dur (f64.promote_f32 (f32.load (i32.add (i32.const 368) (local.get $off)))))
                (if (f64.ge (local.get $age) (local.get $dur))
                  (then (i32.store8 (i32.add (i32.const 320) (local.get $s)) (i32.const 0)))
                  (else
                    (f32.store (i32.add (i32.const 336) (local.get $off)) (f32.demote_f64 (local.get $age)))
                    (local.set $k (i32.load8_u (i32.add (i32.const 328) (local.get $s))))
                    (local.set $pscale (f64.promote_f32 (f32.load (i32.add (i32.const 592) (local.get $off)))))
                    (local.set $t (f64.div (local.get $age) (local.get $dur)))
                    (local.set $v1 (f64.mul (f64.const 6.283185307179586) (local.get $dt)))
                    (local.set $v2 (f64.mul (local.get $v1) (local.get $pscale)))
                    (local.set $sample (f64.const 0.0))

                    (block $kind_done
                      (if (i32.eq (local.get $k) (i32.const 0))
                        (then
                          ;; departure-chime
                          (local.set $env1 (call $exp_neg (f64.mul (local.get $age) (f64.const -7.5))))
                          (local.set $env2
                            (if (result f64) (f64.gt (local.get $age) (f64.const 0.11))
                              (then (call $exp_neg (f64.mul (f64.sub (local.get $age) (f64.const 0.11)) (f64.const -6.5))))
                              (else (f64.const 0.0))))
                          (local.set $p0 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 496) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 523.25))))
                          (local.set $p1 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 528) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 783.99))))
                          (f32.store (i32.add (i32.const 496) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p0))))
                          (f32.store (i32.add (i32.const 528) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p1))))
                          (local.set $sample
                            (f64.mul
                              (f64.add
                                (f64.mul (call $sin (local.get $p0)) (f64.mul (local.get $env1) (f64.const 0.6)))
                                (f64.mul (call $sin (local.get $p1)) (f64.mul (local.get $env2) (f64.const 0.75))))
                              (f64.const 0.28)))
                          (br $kind_done)))
                      (if (i32.eq (local.get $k) (i32.const 1))
                        (then
                          ;; arrival-chime
                          (local.set $env1 (call $exp_neg (f64.mul (local.get $age) (f64.const -7.5))))
                          (local.set $env2
                            (if (result f64) (f64.gt (local.get $age) (f64.const 0.12))
                              (then (call $exp_neg (f64.mul (f64.sub (local.get $age) (f64.const 0.12)) (f64.const -7.0))))
                              (else (f64.const 0.0))))
                          (local.set $env3
                            (if (result f64) (f64.gt (local.get $age) (f64.const 0.24))
                              (then (call $exp_neg (f64.mul (f64.sub (local.get $age) (f64.const 0.24)) (f64.const -5.2))))
                              (else (f64.const 0.0))))
                          (local.set $p0 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 496) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 783.99))))
                          (local.set $p1 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 528) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 659.25))))
                          (local.set $p2 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 560) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 523.25))))
                          (f32.store (i32.add (i32.const 496) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p0))))
                          (f32.store (i32.add (i32.const 528) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p1))))
                          (f32.store (i32.add (i32.const 560) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p2))))
                          (local.set $sample
                            (f64.mul
                              (f64.add
                                (f64.add
                                  (f64.mul (call $sin (local.get $p0)) (f64.mul (local.get $env1) (f64.const 0.45)))
                                  (f64.mul (call $sin (local.get $p1)) (f64.mul (local.get $env2) (f64.const 0.55))))
                                (f64.mul (call $sin (local.get $p2)) (f64.mul (local.get $env3) (f64.const 0.75))))
                              (f64.const 0.26)))
                          (br $kind_done)))
                      (if (i32.eq (local.get $k) (i32.const 2))
                        (then
                          ;; tunnel-entry
                          (local.set $env1
                            (f64.mul
                              (call $sin (f64.mul (f64.const 3.141592653589793) (f64.min (f64.const 1.0) (local.get $t))))
                              (call $exp_neg (f64.mul (local.get $age) (f64.const -5.5)))))
                          (local.set $v3 (f64.sub (f64.const 135.0) (f64.mul (f64.const 65.0) (local.get $t))))
                          (local.set $p0 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 496) (local.get $off)))) (f64.mul (local.get $v1) (local.get $v3))))
                          (f32.store (i32.add (i32.const 496) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p0))))
                          (local.set $sample
                            (f64.mul
                              (f64.mul
                                (f64.add
                                  (f64.mul (call $sin (local.get $p0)) (f64.const 0.75))
                                  (f64.mul (call $rng_next) (f64.const 0.22)))
                                (local.get $env1))
                              (f64.const 0.34)))
                          (br $kind_done)))
                      (if (i32.eq (local.get $k) (i32.const 3))
                        (then
                          ;; rim-express
                          (local.set $env1
                            (f64.mul
                              (call $exp_neg (f64.mul (local.get $age) (f64.const -4.8)))
                              (f64.min (f64.const 1.0) (f64.mul (local.get $age) (f64.const 45.0)))))
                          (local.set $v3 (f64.add (f64.const 330.0) (f64.mul (f64.const 380.0) (local.get $t))))
                          (local.set $p0 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 496) (local.get $off)))) (f64.mul (local.get $v1) (local.get $v3))))
                          (local.set $p1 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 528) (local.get $off)))) (f64.mul (local.get $v1) (f64.mul (local.get $v3) (f64.const 1.5)))))
                          (f32.store (i32.add (i32.const 496) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p0))))
                          (f32.store (i32.add (i32.const 528) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p1))))
                          (local.set $sample
                            (f64.mul
                              (f64.mul
                                (f64.add
                                  (f64.mul (call $sin (local.get $p0)) (f64.const 0.55))
                                  (f64.mul (call $sin (local.get $p1)) (f64.const 0.45)))
                                (local.get $env1))
                              (f64.const 0.24)))
                          (br $kind_done)))
                      ;; station-beacon
                      (local.set $env1 (call $exp_neg (f64.mul (local.get $age) (f64.const -9.0))))
                      (local.set $env2
                        (if (result f64) (f64.gt (local.get $age) (f64.const 0.14))
                          (then (call $exp_neg (f64.mul (f64.sub (local.get $age) (f64.const 0.14)) (f64.const -8.0))))
                          (else (f64.const 0.0))))
                      (local.set $p0 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 496) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 587.33))))
                      (local.set $p1 (f64.add (f64.promote_f32 (f32.load (i32.add (i32.const 528) (local.get $off)))) (f64.mul (local.get $v2) (f64.const 880.0))))
                      (f32.store (i32.add (i32.const 496) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p0))))
                      (f32.store (i32.add (i32.const 528) (local.get $off)) (f32.demote_f64 (call $wrap_2pi (local.get $p1))))
                      (local.set $sample
                        (f64.mul
                          (f64.add
                            (f64.mul (call $sin (local.get $p0)) (local.get $env1))
                            (f64.mul (call $sin (local.get $p1)) (f64.mul (local.get $env2) (f64.const 0.8))))
                          (f64.const 0.18))))

                    (local.set $v1 (f64.mul (local.get $sample) (f64.promote_f32 (f32.load (i32.add (i32.const 400) (local.get $off))))))
                    (local.set $mix_l (f64.add (local.get $mix_l) (f64.mul (local.get $v1) (f64.promote_f32 (f32.load (i32.add (i32.const 432) (local.get $off)))))))
                    (local.set $mix_r (f64.add (local.get $mix_r) (f64.mul (local.get $v1) (f64.promote_f32 (f32.load (i32.add (i32.const 464) (local.get $off)))))))))))
            (local.set $s (i32.add (local.get $s) (i32.const 1)))
            (br $slot_loop)))

        ;; 4. Pre-allocated tunnel echo feedback delay
        (local.set $k (i32.add (i32.const 1024) (i32.shl (local.get $d_idx_l) (i32.const 2))))
        (local.set $off (i32.add (i32.const 9024) (i32.shl (local.get $d_idx_r) (i32.const 2))))
        (local.set $dl (f64.promote_f32 (f32.load (local.get $k))))
        (local.set $dr (f64.promote_f32 (f32.load (local.get $off))))
        (local.set $v1 (f64.mul (local.get $tunnel) (f64.const 0.34)))
        (f32.store (local.get $k) (f32.demote_f64 (call $flush (f64.add (local.get $mix_l) (f64.mul (local.get $dr) (local.get $v1))))))
        (f32.store (local.get $off) (f32.demote_f64 (call $flush (f64.add (local.get $mix_r) (f64.mul (local.get $dl) (local.get $v1))))))

        (local.set $d_idx_l (i32.add (local.get $d_idx_l) (i32.const 1)))
        (if (i32.ge_s (local.get $d_idx_l) (i32.const 1999)) (then (local.set $d_idx_l (i32.const 0))))
        (local.set $d_idx_r (i32.add (local.get $d_idx_r) (i32.const 1)))
        (if (i32.ge_s (local.get $d_idx_r) (i32.const 2593)) (then (local.set $d_idx_r (i32.const 0))))

        (local.set $v2 (f64.mul (local.get $tunnel) (f64.const 0.36)))
        (local.set $k (i32.shl (local.get $i) (i32.const 2)))
        (f32.store
          (i32.add (i32.const 19408) (local.get $k))
          (f32.demote_f64 (f64.mul (f64.add (local.get $mix_l) (f64.mul (local.get $dl) (local.get $v2))) (local.get $air)))
        )
        (f32.store
          (i32.add (i32.const 35792) (local.get $k))
          (f32.demote_f64 (f64.mul (f64.add (local.get $mix_r) (f64.mul (local.get $dr) (local.get $v2))) (local.get $air)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $frame_loop)))

    ;; Vectorized v128 f32x4 collapse + denormal flush post-pass.
    (local.set $vEps (f32x4.splat (f32.const 1e-20)))
    (local.set $vHalf (f32x4.splat (f32.const 0.5)))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $frames)))
        (local.set $k (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vL (v128.load (i32.add (i32.const 19408) (local.get $k))))
        (local.set $vR (v128.load (i32.add (i32.const 35792) (local.get $k))))
        (if (local.get $collapse)
          (then
            (local.set $vL (f32x4.mul (f32x4.add (local.get $vL) (local.get $vR)) (local.get $vHalf)))
            (local.set $vR (local.get $vL))))
        (local.set $vL (v128.and (local.get $vL) (f32x4.gt (f32x4.abs (local.get $vL)) (local.get $vEps))))
        (local.set $vR (v128.and (local.get $vR) (f32x4.gt (f32x4.abs (local.get $vR)) (local.get $vEps))))
        (v128.store (i32.add (i32.const 19408) (local.get $k)) (local.get $vL))
        (v128.store (i32.add (i32.const 35792) (local.get $k)) (local.get $vR))
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)))
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $frames)))
        (local.set $k (i32.shl (local.get $i) (i32.const 2)))
        (local.set $out_l (f64.promote_f32 (f32.load (i32.add (i32.const 19408) (local.get $k)))))
        (local.set $out_r (f64.promote_f32 (f32.load (i32.add (i32.const 35792) (local.get $k)))))
        (if (local.get $collapse)
          (then
            (local.set $out_l (f64.mul (f64.add (local.get $out_l) (local.get $out_r)) (f64.const 0.5)))
            (local.set $out_r (local.get $out_l))))
        (f32.store (i32.add (i32.const 19408) (local.get $k)) (f32.demote_f64 (call $flush (local.get $out_l))))
        (f32.store (i32.add (i32.const 35792) (local.get $k)) (f32.demote_f64 (call $flush (local.get $out_r))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)))

    ;; Flush filters & persist state back to linear memory
    (f64.store (i32.const 80) (local.get $air))
    (f64.store (i32.const 88) (local.get $ride))
    (f64.store (i32.const 96) (local.get $speed))
    (f64.store (i32.const 104) (local.get $viaduct))
    (f64.store (i32.const 112) (local.get $tunnel))
    (f64.store (i32.const 120) (local.get $rim))
    (f64.store (i32.const 128) (local.get $pan))
    (f64.store (i32.const 136) (local.get $ph1))
    (f64.store (i32.const 144) (local.get $ph2))
    (f64.store (i32.const 152) (local.get $ph3))
    (f64.store (i32.const 160) (local.get $phRim))
    (f64.store (i32.const 168) (call $flush (local.get $wind_ic1)))
    (f64.store (i32.const 176) (call $flush (local.get $wind_ic2)))
    (f64.store (i32.const 208) (call $flush (local.get $hum_ic1)))
    (f64.store (i32.const 216) (call $flush (local.get $hum_ic2)))
    (i32.store (i32.const 268) (local.get $d_idx_l))
    (i32.store (i32.const 272) (local.get $d_idx_r))
    (local.get $frames))
)
