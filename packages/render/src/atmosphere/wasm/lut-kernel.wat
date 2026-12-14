(module
  ;; Zero-import synchronous WASM kernel for `render/atmosphere` CPU LUT generation (#736).
  ;; Strictly <= 4,096 B; computes transmittance, dayScatter, and warmDelta RGBA LUTs
  ;; with zero per-texel heap allocations and O(width) exp() evaluations.
  ;;
  ;; Memory layout (12 pages = 786,432 B = 3 * 256 * 64 * 4 * f32):
  ;;   0x00000..0x3FFFF : transmittance (up to 16,384 texels * 16 B)
  ;;   0x40000..0x7FFFF : dayScatter    (up to 16,384 texels * 16 B)
  ;;   0x80000..0xBFFFF : warmDelta     (up to 16,384 texels * 16 B)
  (memory (export "mem") 12 12)

  ;; High-accuracy exp(z) for z <= 0 (< 2e-11 rel error -> exact f32 output).
  (func $exp_neg (param $z f64) (result f64)
    (local $k i64)
    (local $kf f64)
    (local $r f64)
    (local $p f64)
    (if (f64.lt (local.get $z) (f64.const -105.0)) (then (return (f64.const 0.0))))
    (local.set $k (i64.trunc_sat_f64_s (f64.nearest (f64.mul (local.get $z) (f64.const 1.4426950408889634)))))
    (local.set $kf (f64.convert_i64_s (local.get $k)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $z) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r)
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r)
              (f64.add (f64.const 0.5)
                (f64.mul (local.get $r)
                  (f64.add (f64.const 0.16666666666666666)
                    (f64.mul (local.get $r)
                      (f64.add (f64.const 0.041666666666666664)
                        (f64.mul (local.get $r)
                          (f64.add (f64.const 0.008333333333333333)
                            (f64.mul (local.get $r)
                              (f64.add (f64.const 0.001388888888888889)
                                (f64.mul (local.get $r) (f64.const 0.0001984126984126984))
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
    (f64.mul (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.add (i64.const 1023) (local.get $k)) (i64.const 52)))
    )
  )

  ;; Generates all texels [0..width) x [0..height) into transmittance/dayScatter/warmDelta.
  ;; Expects width * height <= 16384. Returns texel count written.
  (func (export "buildAtmosLuts")
    (param $width i32) (param $height i32) (param $verticalTau f64)
    (param $tintR f64) (param $tintG f64) (param $tintB f64)
    (param $starR f64) (param $starG f64) (param $starB f64)
    (result i32)
    (local $x i32) (local $y i32)
    (local $wF f64) (local $hF f64)
    (local $u f64) (local $u2 f64) (local $m f64) (local $t f64)
    (local $T1 f64) (local $scatter f64)
    (local $hMix f64) (local $warmBase f64) (local $mieBase f64)
    (local $zenR f64) (local $zenG f64) (local $zenB f64)
    (local $horR f64) (local $horG f64) (local $horB f64)
    (local $baseR f64) (local $baseG f64) (local $baseB f64)
    (local $nightR f64) (local $nightG f64) (local $nightB f64)
    (local $nightScR f64) (local $nightScG f64) (local $nightScB f64)
    (local $v f64) (local $sunCos f64) (local $posCos f64) (local $posCos3 f64)
    (local $rayleigh f64) (local $phase f64) (local $lightScale f64)
    (local $wAmt f64) (local $warmSkyR f64) (local $warmSkyG f64) (local $warmSkyB f64)
    (local $dayR f64) (local $dayG f64) (local $dayB f64)
    (local $warmR f64) (local $warmG f64) (local $warmB f64)
    (local $t32 f32) (local $sc32 f32)
    (local $off i32) (local $rowStride i32)

    (if (i32.or (i32.le_s (local.get $width) (i32.const 0)) (i32.le_s (local.get $height) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (i32.mul (local.get $width) (local.get $height)) (i32.const 16384))
      (then (return (i32.const 0)))
    )

    (local.set $wF (f64.convert_i32_s (i32.sub (local.get $width) (i32.const 1))))
    (local.set $hF (f64.convert_i32_s (i32.sub (local.get $height) (i32.const 1))))
    (local.set $rowStride (i32.mul (local.get $width) (i32.const 16)))

    (local.set $zenR (f64.mul (local.get $tintR) (f64.const 0.78)))
    (local.set $zenG (f64.mul (local.get $tintG) (f64.const 0.86)))
    (local.set $zenB (f64.mul (local.get $tintB) (f64.const 0.94)))
    (local.set $horR (f64.add (f64.const 0.54) (f64.mul (local.get $tintR) (f64.const 0.25))))
    (local.set $horG (f64.add (f64.const 0.615) (f64.mul (local.get $tintG) (f64.const 0.25))))
    (local.set $horB (f64.add (f64.const 0.72) (f64.mul (local.get $tintB) (f64.const 0.25))))
    (local.set $nightR (f64.mul (local.get $tintR) (f64.const 0.008)))
    (local.set $nightG (f64.mul (local.get $tintG) (f64.const 0.011)))
    (local.set $nightB (f64.mul (local.get $tintB) (f64.const 0.016)))

    ;; Outer loop along airmass column `x`: evaluates exp() only 4 * width times total.
    (local.set $x (i32.const 0))
    (block $break_x
      (loop $loop_x
        (br_if $break_x (i32.ge_s (local.get $x) (local.get $width)))
        (local.set $u
          (if (result f64) (i32.gt_s (local.get $width) (i32.const 1))
            (then (f64.div (f64.convert_i32_s (local.get $x)) (local.get $wF)))
            (else (f64.const 0.0))
          )
        )
        (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
        (local.set $m
          (f64.div
            (f64.mul (f64.const 2.0) (local.get $u2))
            (f64.max (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.992) (local.get $u2))) (f64.const 1e-6))
          )
        )
        (local.set $t (f64.mul (local.get $m) (local.get $verticalTau)))

        (if (f64.le (local.get $t) (f64.const 0.0))
          (then
            ;; Zero optical depth -> T = 1, all scatter channels = 0.
            (local.set $off (i32.mul (local.get $x) (i32.const 16)))
            (local.set $y (i32.const 0))
            (block $break_z
              (loop $loop_z
                (br_if $break_z (i32.ge_s (local.get $y) (local.get $height)))
                (f32.store (local.get $off) (f32.const 1.0))
                (f32.store (i32.add (local.get $off) (i32.const 4)) (f32.const 1.0))
                (f32.store (i32.add (local.get $off) (i32.const 8)) (f32.const 1.0))
                (f32.store (i32.add (local.get $off) (i32.const 12)) (f32.const 1.0))
                (i64.store (i32.add (local.get $off) (i32.const 0x40000)) (i64.const 0))
                (i64.store (i32.add (local.get $off) (i32.const 0x40008)) (i64.const 0))
                (i64.store (i32.add (local.get $off) (i32.const 0x80000)) (i64.const 0))
                (f32.store (i32.add (local.get $off) (i32.const 0x80008)) (f32.const 0.0))
                (f32.store (i32.add (local.get $off) (i32.const 0x8000C)) (f32.const 1.0))
                (local.set $off (i32.add (local.get $off) (local.get $rowStride)))
                (local.set $y (i32.add (local.get $y) (i32.const 1)))
                (br $loop_z)
              )
            )
          )
          (else
            (local.set $T1 (call $exp_neg (f64.neg (local.get $t))))
            (local.set $scatter (f64.sub (f64.const 1.0) (local.get $T1)))
            (local.set $t32 (f32.demote_f64 (local.get $T1)))
            (local.set $sc32 (f32.demote_f64 (local.get $scatter)))

            (local.set $hMix (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -1.15)))))
            (local.set $baseR (f64.add (local.get $zenR) (f64.mul (f64.sub (local.get $horR) (local.get $zenR)) (local.get $hMix))))
            (local.set $baseG (f64.add (local.get $zenG) (f64.mul (f64.sub (local.get $horG) (local.get $zenG)) (local.get $hMix))))
            (local.set $baseB (f64.add (local.get $zenB) (f64.mul (f64.sub (local.get $horB) (local.get $zenB)) (local.get $hMix))))

            (local.set $warmBase (f64.mul (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -0.75)))) (f64.const 0.82)))
            (local.set $mieBase (f64.mul (f64.const 0.16) (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -1.4))))))
            (local.set $nightScR (f64.max (f64.const 0.0) (f64.mul (local.get $nightR) (local.get $scatter))))
            (local.set $nightScG (f64.max (f64.const 0.0) (f64.mul (local.get $nightG) (local.get $scatter))))
            (local.set $nightScB (f64.max (f64.const 0.0) (f64.mul (local.get $nightB) (local.get $scatter))))

            (local.set $off (i32.mul (local.get $x) (i32.const 16)))
            (local.set $y (i32.const 0))
            (block $break_y
              (loop $loop_y
                (br_if $break_y (i32.ge_s (local.get $y) (local.get $height)))
                (local.set $v
                  (if (result f64) (i32.gt_s (local.get $height) (i32.const 1))
                    (then (f64.div (f64.convert_i32_s (local.get $y)) (local.get $hF)))
                    (else (f64.const 0.5))
                  )
                )
                (local.set $sunCos (f64.sub (f64.mul (local.get $v) (f64.const 2.0)) (f64.const 1.0)))
                (local.set $posCos (f64.max (f64.const 0.0) (local.get $sunCos)))
                (local.set $posCos3 (f64.mul (local.get $posCos) (f64.mul (local.get $posCos) (local.get $posCos))))
                (local.set $rayleigh (f64.add (f64.const 0.78) (f64.mul (f64.mul (f64.const 0.22) (local.get $sunCos)) (local.get $sunCos))))
                (local.set $phase (f64.add (local.get $rayleigh) (f64.mul (local.get $mieBase) (f64.mul (local.get $posCos3) (local.get $posCos3)))))
                (local.set $lightScale (f64.mul (f64.const 1.45) (local.get $phase)))

                ;; Day inScatter
                (local.set $dayR
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $baseR) (local.get $starR)) (local.get $lightScale)) (local.get $nightR)) (local.get $scatter))
                  )
                )
                (local.set $dayG
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $baseG) (local.get $starG)) (local.get $lightScale)) (local.get $nightG)) (local.get $scatter))
                  )
                )
                (local.set $dayB
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $baseB) (local.get $starB)) (local.get $lightScale)) (local.get $nightB)) (local.get $scatter))
                  )
                )

                ;; Warm inScatter
                (local.set $wAmt (f64.mul (local.get $warmBase) (f64.add (f64.const 0.55) (f64.mul (f64.const 0.45) (local.get $posCos)))))
                (local.set $warmSkyR (f64.add (local.get $baseR) (f64.mul (f64.sub (f64.const 1.05) (local.get $baseR)) (local.get $wAmt))))
                (local.set $warmSkyG (f64.add (local.get $baseG) (f64.mul (f64.sub (f64.const 0.46) (local.get $baseG)) (local.get $wAmt))))
                (local.set $warmSkyB (f64.add (local.get $baseB) (f64.mul (f64.sub (f64.const 0.2) (local.get $baseB)) (local.get $wAmt))))

                (local.set $warmR
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $warmSkyR) (local.get $starR)) (local.get $lightScale)) (local.get $nightR)) (local.get $scatter))
                  )
                )
                (local.set $warmG
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $warmSkyG) (local.get $starG)) (local.get $lightScale)) (local.get $nightG)) (local.get $scatter))
                  )
                )
                (local.set $warmB
                  (f64.max (f64.const 0.0)
                    (f64.mul (f64.add (f64.mul (f64.mul (local.get $warmSkyB) (local.get $starB)) (local.get $lightScale)) (local.get $nightB)) (local.get $scatter))
                  )
                )

                ;; Store transmittance (T, T, T, 1)
                (f32.store (local.get $off) (local.get $t32))
                (f32.store (i32.add (local.get $off) (i32.const 4)) (local.get $t32))
                (f32.store (i32.add (local.get $off) (i32.const 8)) (local.get $t32))
                (f32.store (i32.add (local.get $off) (i32.const 12)) (f32.const 1.0))

                ;; Store dayScatter (day - night, 1 - T)
                (f32.store (i32.add (local.get $off) (i32.const 0x40000)) (f32.demote_f64 (f64.sub (local.get $dayR) (local.get $nightScR))))
                (f32.store (i32.add (local.get $off) (i32.const 0x40004)) (f32.demote_f64 (f64.sub (local.get $dayG) (local.get $nightScG))))
                (f32.store (i32.add (local.get $off) (i32.const 0x40008)) (f32.demote_f64 (f64.sub (local.get $dayB) (local.get $nightScB))))
                (f32.store (i32.add (local.get $off) (i32.const 0x4000C)) (local.get $sc32))

                ;; Store warmDelta (warm - day, T)
                (f32.store (i32.add (local.get $off) (i32.const 0x80000)) (f32.demote_f64 (f64.sub (local.get $warmR) (local.get $dayR))))
                (f32.store (i32.add (local.get $off) (i32.const 0x80004)) (f32.demote_f64 (f64.sub (local.get $warmG) (local.get $dayG))))
                (f32.store (i32.add (local.get $off) (i32.const 0x80008)) (f32.demote_f64 (f64.sub (local.get $warmB) (local.get $dayB))))
                (f32.store (i32.add (local.get $off) (i32.const 0x8000C)) (local.get $t32))

                (local.set $off (i32.add (local.get $off) (local.get $rowStride)))
                (local.set $y (i32.add (local.get $y) (i32.const 1)))
                (br $loop_y)
              )
            )
          )
        )
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $loop_x)
      )
    )
    (i32.mul (local.get $width) (local.get $height))
  )
)
