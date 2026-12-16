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
  ;; Uses fixed-width f64x2/f32x4/v128 SIMD for paired rows and RGBA texel packing.
  ;; Expects width * height <= 16384. Returns texel count written.
  (func (export "buildAtmosLuts")
    (param $width i32) (param $height i32) (param $verticalTau f64)
    (param $tintR f64) (param $tintG f64) (param $tintB f64)
    (param $starR f64) (param $starG f64) (param $starB f64)
    (result i32)
    (local $x i32) (local $y i32) (local $pass i32) (local $pairLim i32)
    (local $wF f64) (local $hF f64)
    (local $u f64) (local $u2 f64) (local $m f64) (local $t f64)
    (local $T1 f64) (local $scatter f64)
    (local $hMix f64) (local $warmBase f64) (local $mieBase f64)
    (local $zenRG v128) (local $zenB f64)
    (local $horRG v128) (local $horB f64)
    (local $baseRG v128) (local $baseB f64)
    (local $starRG v128) (local $baseStarRG v128) (local $baseStarB f64)
    (local $nightRG v128) (local $nightB f64)
    (local $nightScRG v128) (local $nightScB f64)
    (local $scatterVec v128) (local $hMixVec v128)
    (local $warmTargetRG v128) (local $zeroF64v v128)
    (local $hFVec v128) (local $oneF64v v128) (local $twoF64v v128)
    (local $mieBaseVec v128) (local $warmBaseVec v128)
    (local $vVec v128) (local $sunCosVec v128) (local $posCosVec v128) (local $posCos3Vec v128)
    (local $phaseVec v128) (local $lsVec v128) (local $wAmtVec v128)
    (local $lightScale f64) (local $wAmt f64)
    (local $lsVecRow v128) (local $wAmtVecRow v128)
    (local $dayRG v128) (local $dayB f64)
    (local $warmSkyRG v128) (local $warmSkyB f64)
    (local $warmRG v128) (local $warmB f64)
    (local $t32 f32) (local $sc32 f32)
    (local $transVec v128) (local $zeroF32v v128) (local $warmZeroVec v128)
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

    (local.set $zeroF64v (f64x2.splat (f64.const 0.0)))
    (local.set $oneF64v (f64x2.splat (f64.const 1.0)))
    (local.set $twoF64v (f64x2.splat (f64.const 2.0)))
    (local.set $hFVec (f64x2.splat (local.get $hF)))
    (local.set $zeroF32v (v128.const i32x4 0 0 0 0))
    (local.set $warmZeroVec (v128.const f32x4 0.0 0.0 0.0 1.0))
    (local.set $warmTargetRG (v128.const f64x2 1.05 0.46))

    (local.set $starRG
      (f64x2.replace_lane 1 (f64x2.splat (local.get $starR)) (local.get $starG))
    )
    (local.set $zenRG
      (f64x2.mul
        (f64x2.replace_lane 1 (f64x2.splat (local.get $tintR)) (local.get $tintG))
        (v128.const f64x2 0.78 0.86)
      )
    )
    (local.set $zenB (f64.mul (local.get $tintB) (f64.const 0.94)))
    (local.set $horRG
      (f64x2.add
        (v128.const f64x2 0.54 0.615)
        (f64x2.mul
          (f64x2.replace_lane 1 (f64x2.splat (local.get $tintR)) (local.get $tintG))
          (f64x2.splat (f64.const 0.25))
        )
      )
    )
    (local.set $horB (f64.add (f64.const 0.72) (f64.mul (local.get $tintB) (f64.const 0.25))))
    (local.set $nightRG
      (f64x2.mul
        (f64x2.replace_lane 1 (f64x2.splat (local.get $tintR)) (local.get $tintG))
        (v128.const f64x2 0.008 0.011)
      )
    )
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
            (local.set $transVec (v128.const f32x4 1.0 1.0 1.0 1.0))
            (local.set $off (i32.mul (local.get $x) (i32.const 16)))
            (local.set $y (i32.const 0))
            (block $break_z
              (loop $loop_z
                (br_if $break_z (i32.ge_s (local.get $y) (local.get $height)))
                (v128.store align=4 (local.get $off) (local.get $transVec))
                (v128.store offset=0x40000 align=4 (local.get $off) (local.get $zeroF32v))
                (v128.store offset=0x80000 align=4 (local.get $off) (local.get $warmZeroVec))
                (local.set $off (i32.add (local.get $off) (local.get $rowStride)))
                (local.set $y (i32.add (local.get $y) (i32.const 1)))
                (br $loop_z)
              )
            )
          )
          (else
            (local.set $T1 (call $exp_neg (f64.neg (local.get $t))))
            (local.set $scatter (f64.sub (f64.const 1.0) (local.get $T1)))
            (local.set $scatterVec (f64x2.splat (local.get $scatter)))
            (local.set $t32 (f32.demote_f64 (local.get $T1)))
            (local.set $sc32 (f32.demote_f64 (local.get $scatter)))
            (local.set $transVec (f32x4.replace_lane 3 (f32x4.splat (local.get $t32)) (f32.const 1.0)))

            (local.set $hMix (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -1.15)))))
            (local.set $hMixVec (f64x2.splat (local.get $hMix)))
            (local.set $baseRG (f64x2.add (local.get $zenRG) (f64x2.mul (f64x2.sub (local.get $horRG) (local.get $zenRG)) (local.get $hMixVec))))
            (local.set $baseB (f64.add (local.get $zenB) (f64.mul (f64.sub (local.get $horB) (local.get $zenB)) (local.get $hMix))))
            (local.set $baseStarRG (f64x2.mul (local.get $baseRG) (local.get $starRG)))
            (local.set $baseStarB (f64.mul (local.get $baseB) (local.get $starB)))

            (local.set $warmBase (f64.mul (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -0.75)))) (f64.const 0.82)))
            (local.set $mieBase (f64.mul (f64.const 0.16) (f64.sub (f64.const 1.0) (call $exp_neg (f64.mul (local.get $t) (f64.const -1.4))))))
            (local.set $warmBaseVec (f64x2.splat (local.get $warmBase)))
            (local.set $mieBaseVec (f64x2.splat (local.get $mieBase)))
            (local.set $nightScRG (f64x2.max (local.get $zeroF64v) (f64x2.mul (local.get $nightRG) (local.get $scatterVec))))
            (local.set $nightScB (f64.max (f64.const 0.0) (f64.mul (local.get $nightB) (local.get $scatter))))

            (local.set $off (i32.mul (local.get $x) (i32.const 16)))
            (local.set $y (i32.const 0))
            (block $break_y
              (loop $loop_y
                (br_if $break_y (i32.ge_s (local.get $y) (local.get $height)))
                (local.set $vVec
                  (if (result v128) (i32.gt_s (local.get $height) (i32.const 1))
                    (then
                      (f64x2.div
                        (f64x2.convert_low_i32x4_s
                          (i32x4.replace_lane 1 (i32x4.splat (local.get $y)) (i32.add (local.get $y) (i32.const 1)))
                        )
                        (local.get $hFVec)
                      )
                    )
                    (else (f64x2.splat (f64.const 0.5)))
                  )
                )
                (local.set $sunCosVec (f64x2.sub (f64x2.mul (local.get $vVec) (local.get $twoF64v)) (local.get $oneF64v)))
                (local.set $posCosVec (f64x2.max (local.get $zeroF64v) (local.get $sunCosVec)))
                (local.set $posCos3Vec (f64x2.mul (local.get $posCosVec) (f64x2.mul (local.get $posCosVec) (local.get $posCosVec))))
                (local.set $phaseVec
                  (f64x2.add
                    (f64x2.add (f64x2.splat (f64.const 0.78)) (f64x2.mul (f64x2.mul (f64x2.splat (f64.const 0.22)) (local.get $sunCosVec)) (local.get $sunCosVec)))
                    (f64x2.mul (local.get $mieBaseVec) (f64x2.mul (local.get $posCos3Vec) (local.get $posCos3Vec)))
                  )
                )
                (local.set $lsVec (f64x2.mul (f64x2.splat (f64.const 1.45)) (local.get $phaseVec)))
                (local.set $wAmtVec
                  (f64x2.mul
                    (local.get $warmBaseVec)
                    (f64x2.add (f64x2.splat (f64.const 0.55)) (f64x2.mul (f64x2.splat (f64.const 0.45)) (local.get $posCosVec)))
                  )
                )

                (local.set $pairLim
                  (select (i32.const 2) (i32.const 1) (i32.lt_s (i32.add (local.get $y) (i32.const 1)) (local.get $height)))
                )
                (local.set $pass (i32.const 0))
                (block $break_pair
                  (loop $loop_pair
                    (br_if $break_pair (i32.ge_s (local.get $pass) (local.get $pairLim)))
                    (if (local.get $pass)
                      (then
                        (local.set $lightScale (f64x2.extract_lane 1 (local.get $lsVec)))
                        (local.set $wAmt (f64x2.extract_lane 1 (local.get $wAmtVec)))
                      )
                      (else
                        (local.set $lightScale (f64x2.extract_lane 0 (local.get $lsVec)))
                        (local.set $wAmt (f64x2.extract_lane 0 (local.get $wAmtVec)))
                      )
                    )
                    (local.set $lsVecRow (f64x2.splat (local.get $lightScale)))
                    (local.set $wAmtVecRow (f64x2.splat (local.get $wAmt)))

                    ;; Day inScatter (RG in f64x2, B scalar)
                    (local.set $dayRG
                      (f64x2.max (local.get $zeroF64v)
                        (f64x2.mul (f64x2.add (f64x2.mul (local.get $baseStarRG) (local.get $lsVecRow)) (local.get $nightRG)) (local.get $scatterVec))
                      )
                    )
                    (local.set $dayB
                      (f64.max (f64.const 0.0)
                        (f64.mul (f64.add (f64.mul (local.get $baseStarB) (local.get $lightScale)) (local.get $nightB)) (local.get $scatter))
                      )
                    )

                    ;; Warm inScatter
                    (local.set $warmSkyRG
                      (f64x2.add (local.get $baseRG) (f64x2.mul (f64x2.sub (local.get $warmTargetRG) (local.get $baseRG)) (local.get $wAmtVecRow)))
                    )
                    (local.set $warmSkyB (f64.add (local.get $baseB) (f64.mul (f64.sub (f64.const 0.2) (local.get $baseB)) (local.get $wAmt))))
                    (local.set $warmRG
                      (f64x2.max (local.get $zeroF64v)
                        (f64x2.mul (f64x2.add (f64x2.mul (f64x2.mul (local.get $warmSkyRG) (local.get $starRG)) (local.get $lsVecRow)) (local.get $nightRG)) (local.get $scatterVec))
                      )
                    )
                    (local.set $warmB
                      (f64.max (f64.const 0.0)
                        (f64.mul (f64.add (f64.mul (f64.mul (local.get $warmSkyB) (local.get $starB)) (local.get $lightScale)) (local.get $nightB)) (local.get $scatter))
                      )
                    )

                    ;; Store transmittance (T, T, T, 1)
                    (v128.store align=4 (local.get $off) (local.get $transVec))

                    ;; Store dayScatter (day - night, 1 - T)
                    (v128.store offset=0x40000 align=4 (local.get $off)
                      (f32x4.replace_lane 3
                        (f32x4.replace_lane 2
                          (f32x4.demote_f64x2_zero (f64x2.sub (local.get $dayRG) (local.get $nightScRG)))
                          (f32.demote_f64 (f64.sub (local.get $dayB) (local.get $nightScB)))
                        )
                        (local.get $sc32)
                      )
                    )

                    ;; Store warmDelta (warm - day, T)
                    (v128.store offset=0x80000 align=4 (local.get $off)
                      (f32x4.replace_lane 3
                        (f32x4.replace_lane 2
                          (f32x4.demote_f64x2_zero (f64x2.sub (local.get $warmRG) (local.get $dayRG)))
                          (f32.demote_f64 (f64.sub (local.get $warmB) (local.get $dayB)))
                        )
                        (local.get $t32)
                      )
                    )

                    (local.set $off (i32.add (local.get $off) (local.get $rowStride)))
                    (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
                    (br $loop_pair)
                  )
                )
                (local.set $y (i32.add (local.get $y) (local.get $pairLim)))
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
