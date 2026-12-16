;; Zero-import synchronous WASM kernel for @arcward/render water tiles (#1930):
;;   - `pack_water_tile`: 65x65 wet-tile stats, 4-neighbor surface slope, bank 1-ring apron
;;     extrapolation, flow dequantisation (q * 0.05), and Float32/RGBA8 buffer packing.
;;   - `bake_water_ripples`: seamless 256x256 periodic capillary-ripple texture + 9-level mip
;;     pyramid (349,524 bytes contiguous in linear memory).
;;
;; Static 8-page (524,288 B) linear memory map:
;;   0..7         NEIGHBOR_DX[8]   (i8)
;;   8..15        NEIGHBOR_DY[8]   (i8)
;;   64..95       kindCounts[8]    (i32)
;;   128..159     stats out: wetCount, minWetX, maxWetX, minWetY, maxWetY, dominantKind (i32),
;;                           minSurfaceM, maxSurfaceM (f32)
;;   1024         IN_SURF          (4225 * f32 = 16,900 B)
;;   18432        IN_HEIGHTS       (4489 * f32 = 17,956 B)
;;   36864        IN_FLOW          (8450 * i8  =  8,450 B)
;;   46080        IN_KIND          (4225 * u8  =  4,225 B)
;;   51200        IS_WET           (4225 * u8  =  4,225 B)
;;   56320        OUT_SURFACE_BED  (16900 * f32 = 67,600 B)
;;   124928       OUT_META         (16900 * u8  = 16,900 B)
;;   147456       OUT_RIPPLES      (mip0..mip8  = 349,524 B -> ends 496,980 <= 524,288)
(module
  (memory (export "mem") 8 8)
  (data (i32.const 0) "\ff\00\01\ff\01\ff\00\01")
  (data (i32.const 8) "\ff\ff\ff\00\00\01\01\01")

  ;; Fast scalar clamped [0, 255] rounding for `pack_water_tile` slope byte.
  (func $round_u8 (param $v f64) (result i32)
    (local $r i32)
    (if (result i32) (f64.gt (local.get $v) (f64.const 0.0))
      (then
        (if (result i32) (f64.ge (local.get $v) (f64.const 255.0))
          (then (i32.const 255))
          (else
            (local.set $r (i32.trunc_sat_f64_s (f64.floor (f64.add (local.get $v) (f64.const 0.5)))))
            (select (i32.const 255) (local.get $r) (i32.gt_s (local.get $r) (i32.const 255)))
          )
        )
      )
      (else (i32.const 0))
    )
  )

  ;; Signed Int8 (fs, fu) waterFlow pair dequantisation matching `q * 0.05` (`f64x2` precision).
  (func $flow_mps2 (param $pairIdx i32) (result v128)
    (local $off i32)
    (local.set $off (i32.add (i32.const 36864) (i32.shl (local.get $pairIdx) (i32.const 1))))
    (f64x2.mul
      (f64x2.convert_low_i32x4_s
        (i32x4.replace_lane 1
          (i32x4.splat (i32.load8_s (local.get $off)))
          (i32.load8_s offset=1 (local.get $off))
        )
      )
      (f64x2.splat (f64.const 0.05))
    )
  )

  ;; Read finite waterSurface as f64 for slope and neighbor averaging.
  (func $surf_f64 (param $idx i32) (result f64)
    (f64.promote_f32 (f32.load (i32.add (i32.const 1024) (i32.shl (local.get $idx) (i32.const 2)))))
  )

  (func (export "pack_water_tile") (param $stepM f64) (param $hasFlow i32) (result i32)
    (local $x i32)
    (local $y i32)
    (local $m i32)
    (local $k i32)
    (local $bucket i32)
    (local $wetCount i32)
    (local $minWetX i32)
    (local $maxWetX i32)
    (local $minWetY i32)
    (local $maxWetY i32)
    (local $minSurf f32)
    (local $maxSurf f32)
    (local $s f32)
    (local $bed f32)
    (local $bestCount i32)
    (local $domKind i32)
    (local $sbBase i32)
    (local $metaBase i32)
    (local $hasW i32)
    (local $hasE i32)
    (local $hasS i32)
    (local $hasN i32)
    (local $dsSlope f64)
    (local $duSlope f64)
    (local $surf64 f64)
    (local $slopeMag f64)
    (local $d i32)
    (local $nx i32)
    (local $ny i32)
    (local $nm i32)
    (local $cnt i32)
    (local $nKind i32)
    (local $sumSurf f64)
    (local $sumFlow v128)
    (local $cnt64 f64)
    (local $sbBaseVec v128)
    (local $flowF32 v128)

    ;; Zero kindCounts[0..7] with two 128-bit stores.
    (v128.store align=4 (i32.const 64) (v128.const i32x4 0 0 0 0))
    (v128.store align=4 (i32.const 80) (v128.const i32x4 0 0 0 0))

    ;; Pass 1: stats + wet mask
    (local.set $wetCount (i32.const 0))
    (local.set $minWetX (i32.const 64))
    (local.set $maxWetX (i32.const 0))
    (local.set $minWetY (i32.const 64))
    (local.set $maxWetY (i32.const 0))
    (local.set $minSurf (f32.const inf))
    (local.set $maxSurf (f32.const -inf))

    (local.set $m (i32.const 0))
    (local.set $y (i32.const 0))
    (loop $yLoop1
      (local.set $x (i32.const 0))
      (loop $xLoop1
        (local.set $k (i32.load8_u (i32.add (i32.const 46080) (local.get $m))))
        (local.set $s (f32.load (i32.add (i32.const 1024) (i32.shl (local.get $m) (i32.const 2)))))
        (if
          (i32.and
            (i32.ne (local.get $k) (i32.const 0))
            (f32.eq (f32.sub (local.get $s) (local.get $s)) (f32.const 0.0))
          )
          (then
            (i32.store8 (i32.add (i32.const 51200) (local.get $m)) (i32.const 1))
            (local.set $wetCount (i32.add (local.get $wetCount) (i32.const 1)))
            (if (f32.lt (local.get $s) (local.get $minSurf))
              (then (local.set $minSurf (local.get $s)))
            )
            (if (f32.gt (local.get $s) (local.get $maxSurf))
              (then (local.set $maxSurf (local.get $s)))
            )
            (if (i32.lt_s (local.get $x) (local.get $minWetX))
              (then (local.set $minWetX (local.get $x)))
            )
            (if (i32.gt_s (local.get $x) (local.get $maxWetX))
              (then (local.set $maxWetX (local.get $x)))
            )
            (if (i32.lt_s (local.get $y) (local.get $minWetY))
              (then (local.set $minWetY (local.get $y)))
            )
            (if (i32.gt_s (local.get $y) (local.get $maxWetY))
              (then (local.set $maxWetY (local.get $y)))
            )
            (local.set $bucket
              (select (local.get $k) (i32.const 0) (i32.lt_u (local.get $k) (i32.const 8)))
            )
            (local.set $bucket (i32.add (i32.const 64) (i32.shl (local.get $bucket) (i32.const 2))))
            (i32.store (local.get $bucket) (i32.add (i32.load (local.get $bucket)) (i32.const 1)))
          )
          (else
            (i32.store8 (i32.add (i32.const 51200) (local.get $m)) (i32.const 0))
          )
        )
        (local.set $m (i32.add (local.get $m) (i32.const 1)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br_if $xLoop1 (i32.lt_s (local.get $x) (i32.const 65)))
      )
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br_if $yLoop1 (i32.lt_s (local.get $y) (i32.const 65)))
    )

    (if (i32.eq (local.get $wetCount) (i32.const 0))
      (then
        (i32.store (i32.const 128) (i32.const 0))
        (return (i32.const 0))
      )
    )

    ;; Compute dominantKind (k = 1..7)
    (local.set $domKind (i32.const 1))
    (local.set $bestCount (i32.const 0))
    (local.set $k (i32.const 1))
    (loop $domLoop
      (local.set $bucket (i32.load (i32.add (i32.const 64) (i32.shl (local.get $k) (i32.const 2)))))
      (if (i32.gt_s (local.get $bucket) (local.get $bestCount))
        (then
          (local.set $bestCount (local.get $bucket))
          (local.set $domKind (local.get $k))
        )
      )
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $domLoop (i32.lt_s (local.get $k) (i32.const 8)))
    )

    (i32.store (i32.const 128) (local.get $wetCount))
    (i32.store (i32.const 132) (local.get $minWetX))
    (i32.store (i32.const 136) (local.get $maxWetX))
    (i32.store (i32.const 140) (local.get $minWetY))
    (i32.store (i32.const 144) (local.get $maxWetY))
    (i32.store (i32.const 148) (local.get $domKind))
    (f32.store (i32.const 152) (local.get $minSurf))
    (f32.store (i32.const 156) (local.get $maxSurf))

    ;; Pass 2: pack surfaceBed (f32 x 4) and meta (u8 x 4)
    (local.set $m (i32.const 0))
    (local.set $y (i32.const 0))
    (loop $yLoop2
      (local.set $x (i32.const 0))
      (loop $xLoop2
        (local.set $bed
          (f32.load
            (i32.add
              (i32.const 18432)
              (i32.shl
                (i32.add
                  (i32.mul (i32.add (local.get $y) (i32.const 1)) (i32.const 67))
                  (i32.add (local.get $x) (i32.const 1))
                )
                (i32.const 2)
              )
            )
          )
        )
        (if (f32.ne (f32.sub (local.get $bed) (local.get $bed)) (f32.const 0.0))
          (then (local.set $bed (f32.const 0.0)))
        )

        (local.set $sbBase (i32.add (i32.const 56320) (i32.shl (local.get $m) (i32.const 4))))
        (local.set $metaBase (i32.add (i32.const 124928) (i32.shl (local.get $m) (i32.const 2))))

        (if (i32.load8_u (i32.add (i32.const 51200) (local.get $m)))
          (then
            (local.set $s (f32.load (i32.add (i32.const 1024) (i32.shl (local.get $m) (i32.const 2)))))
            (local.set $surf64 (f64.promote_f32 (local.get $s)))
            (local.set $sbBaseVec (f32x4.replace_lane 1 (f32x4.splat (local.get $s)) (local.get $bed)))
            (if (local.get $hasFlow)
              (then
                (local.set $flowF32 (f32x4.demote_f64x2_zero (call $flow_mps2 (local.get $m))))
                (v128.store align=4 (local.get $sbBase)
                  (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $sbBaseVec) (local.get $flowF32))
                )
              )
              (else
                (v128.store align=4 (local.get $sbBase)
                  (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $sbBaseVec) (v128.const i32x4 0 0 0 0))
                )
              )
            )

            ;; dsSlope
            (local.set $hasW
              (if (result i32) (i32.gt_s (local.get $x) (i32.const 0))
                (then (i32.load8_u (i32.add (i32.const 51199) (local.get $m))))
                (else (i32.const 0))
              )
            )
            (local.set $hasE
              (if (result i32) (i32.lt_s (local.get $x) (i32.const 64))
                (then (i32.load8_u (i32.add (i32.const 51201) (local.get $m))))
                (else (i32.const 0))
              )
            )
            (local.set $dsSlope (f64.const 0.0))
            (if (i32.and (local.get $hasW) (local.get $hasE))
              (then
                (local.set $dsSlope
                  (f64.div
                    (f64.sub
                      (call $surf_f64 (i32.add (local.get $m) (i32.const 1)))
                      (call $surf_f64 (i32.sub (local.get $m) (i32.const 1)))
                    )
                    (f64.mul (f64.const 2.0) (local.get $stepM))
                  )
                )
              )
              (else
                (if (local.get $hasE)
                  (then
                    (local.set $dsSlope
                      (f64.div
                        (f64.sub (call $surf_f64 (i32.add (local.get $m) (i32.const 1))) (local.get $surf64))
                        (local.get $stepM)
                      )
                    )
                  )
                  (else
                    (if (local.get $hasW)
                      (then
                        (local.set $dsSlope
                          (f64.div
                            (f64.sub (local.get $surf64) (call $surf_f64 (i32.sub (local.get $m) (i32.const 1))))
                            (local.get $stepM)
                          )
                        )
                      )
                    )
                  )
                )
              )
            )

            ;; duSlope
            (local.set $hasS
              (if (result i32) (i32.gt_s (local.get $y) (i32.const 0))
                (then (i32.load8_u (i32.add (i32.const 51135) (local.get $m))))
                (else (i32.const 0))
              )
            )
            (local.set $hasN
              (if (result i32) (i32.lt_s (local.get $y) (i32.const 64))
                (then (i32.load8_u (i32.add (i32.const 51265) (local.get $m))))
                (else (i32.const 0))
              )
            )
            (local.set $duSlope (f64.const 0.0))
            (if (i32.and (local.get $hasS) (local.get $hasN))
              (then
                (local.set $duSlope
                  (f64.div
                    (f64.sub
                      (call $surf_f64 (i32.add (local.get $m) (i32.const 65)))
                      (call $surf_f64 (i32.sub (local.get $m) (i32.const 65)))
                    )
                    (f64.mul (f64.const 2.0) (local.get $stepM))
                  )
                )
              )
              (else
                (if (local.get $hasN)
                  (then
                    (local.set $duSlope
                      (f64.div
                        (f64.sub (call $surf_f64 (i32.add (local.get $m) (i32.const 65))) (local.get $surf64))
                        (local.get $stepM)
                      )
                    )
                  )
                  (else
                    (if (local.get $hasS)
                      (then
                        (local.set $duSlope
                          (f64.div
                            (f64.sub (local.get $surf64) (call $surf_f64 (i32.sub (local.get $m) (i32.const 65))))
                            (local.get $stepM)
                          )
                        )
                      )
                    )
                  )
                )
              )
            )

            (local.set $slopeMag
              (f64.sqrt
                (f64.add
                  (f64.mul (local.get $dsSlope) (local.get $dsSlope))
                  (f64.mul (local.get $duSlope) (local.get $duSlope))
                )
              )
            )
            (i32.store8 offset=0 (local.get $metaBase) (i32.const 255))
            (i32.store8 offset=1 (local.get $metaBase)
              (i32.load8_u (i32.add (i32.const 46080) (local.get $m)))
            )
            (i32.store8 offset=2 (local.get $metaBase)
              (call $round_u8
                (f64.mul
                  (f64.min (f64.const 1.0) (f64.div (local.get $slopeMag) (f64.const 0.35)))
                  (f64.const 255.0)
                )
              )
            )
            (i32.store8 offset=3 (local.get $metaBase) (i32.const 0))
          )
          (else
            ;; Dry vertex: check 8-connected wet bank neighbors
            (local.set $sumSurf (f64.const 0.0))
            (local.set $sumFlow (f64x2.splat (f64.const 0.0)))
            (local.set $cnt (i32.const 0))
            (local.set $nKind (i32.const 0))
            (local.set $d (i32.const 0))
            (loop $nbrLoop
              (local.set $nx (i32.add (local.get $x) (i32.load8_s (local.get $d))))
              (local.set $ny (i32.add (local.get $y) (i32.load8_s (i32.add (i32.const 8) (local.get $d)))))
              (if
                (i32.and
                  (i32.lt_u (local.get $nx) (i32.const 65))
                  (i32.lt_u (local.get $ny) (i32.const 65))
                )
                (then
                  (local.set $nm (i32.add (i32.mul (local.get $ny) (i32.const 65)) (local.get $nx)))
                  (if (i32.load8_u (i32.add (i32.const 51200) (local.get $nm)))
                    (then
                      (local.set $sumSurf (f64.add (local.get $sumSurf) (call $surf_f64 (local.get $nm))))
                      (if (local.get $hasFlow)
                        (then
                          (local.set $sumFlow (f64x2.add (local.get $sumFlow) (call $flow_mps2 (local.get $nm))))
                        )
                      )
                      (if (i32.eq (local.get $nKind) (i32.const 0))
                        (then (local.set $nKind (i32.load8_u (i32.add (i32.const 46080) (local.get $nm)))))
                      )
                      (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))
                    )
                  )
                )
              )
              (local.set $d (i32.add (local.get $d) (i32.const 1)))
              (br_if $nbrLoop (i32.lt_s (local.get $d) (i32.const 8)))
            )

            (if (i32.gt_s (local.get $cnt) (i32.const 0))
              (then
                (local.set $cnt64 (f64.convert_i32_s (local.get $cnt)))
                (local.set $sbBaseVec
                  (f32x4.replace_lane 1
                    (f32x4.splat (f32.demote_f64 (f64.div (local.get $sumSurf) (local.get $cnt64))))
                    (local.get $bed)
                  )
                )
                (local.set $flowF32
                  (f32x4.demote_f64x2_zero (f64x2.div (local.get $sumFlow) (f64x2.splat (local.get $cnt64))))
                )
                (v128.store align=4 (local.get $sbBase)
                  (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $sbBaseVec) (local.get $flowF32))
                )
                (i32.store8 offset=0 (local.get $metaBase) (i32.const 0))
                (i32.store8 offset=1 (local.get $metaBase) (local.get $nKind))
                (i32.store8 offset=2 (local.get $metaBase) (i32.const 0))
                (i32.store8 offset=3 (local.get $metaBase) (i32.const 0))
              )
              (else
                (v128.store align=4 (local.get $sbBase)
                  (f32x4.replace_lane 1
                    (f32x4.replace_lane 0 (v128.const f32x4 0.0 0.0 0.0 0.0) (f32.sub (local.get $bed) (f32.const 20.0)))
                    (local.get $bed)
                  )
                )
                (i32.store (local.get $metaBase) (i32.const 0))
              )
            )
          )
        )

        (local.set $m (i32.add (local.get $m) (i32.const 1)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br_if $xLoop2 (i32.lt_s (local.get $x) (i32.const 65)))
      )
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br_if $yLoop2 (i32.lt_s (local.get $y) (i32.const 65)))
    )

    (local.get $wetCount)
  )

  ;; 4-corner i32x4 ripple corner hash returning raw 24-bit unsigned ints [u00, u10, u01, u11].
  (func $ripple_hash4 (param $ix0 i32) (param $ix1 i32) (param $iy0 i32) (param $iy1 i32) (param $seed i32) (result v128)
    (local $nVec v128)
    (local.set $nVec
      (i32x4.add
        (i32x4.add
          (i32x4.mul
            (i32x4.replace_lane 3 (i32x4.replace_lane 1 (i32x4.splat (local.get $ix0)) (local.get $ix1)) (local.get $ix1))
            (i32x4.splat (i32.const 374761393))
          )
          (i32x4.mul
            (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $iy0)) (local.get $iy1)) (local.get $iy1))
            (i32x4.splat (i32.const 668265263))
          )
        )
        (i32x4.splat (local.get $seed))
      )
    )
    (local.set $nVec
      (i32x4.mul
        (v128.xor (local.get $nVec) (i32x4.shr_u (local.get $nVec) (i32.const 13)))
        (i32x4.splat (i32.const 1274126177))
      )
    )
    (v128.and
      (v128.xor (local.get $nVec) (i32x4.shr_u (local.get $nVec) (i32.const 16)))
      (i32x4.splat (i32.const 0x00ffffff))
    )
  )

  ;; Generates 256x256 seamless periodic ripple mip0 + full 9-level mipmap pyramid at OUT_RIPPLES (147456).
  ;; Uses 4-pixel-wide f32x4 SIMD evaluation for Mip 0 and u16x8 SIMD 2x2 box downsample for Mips 1..8.
  (func (export "bake_water_ripples")
    (local $x i32)
    (local $y i32)
    (local $ix0 i32)
    (local $ix1 i32)
    (local $iy0 i32)
    (local $iy1 i32)
    (local $fy f32)
    (local $uy f32)
    (local $duy f32)
    (local $ux4 v128)
    (local $invUx4 v128)
    (local $dux4 v128)
    (local $uy4 v128)
    (local $invUy4 v128)
    (local $duy4 v128)
    (local $c255 v128)
    (local $c128 v128)
    (local $c63 v128)
    (local $cHalf v128)
    (local $cZero v128)
    (local $scale24 v128)
    (local $h4 v128)
    (local $h00 f32)
    (local $h10 f32)
    (local $h01 f32)
    (local $h11 f32)
    (local $k1 f32)
    (local $k2 f32)
    (local $k3 f32)
    (local $base4 v128)
    (local $slopeX4 v128)
    (local $k2_4 v128)
    (local $k3_4 v128)
    (local $val4 v128)
    (local $gx4 v128)
    (local $gy4 v128)
    (local $jit4 v128)
    (local $r4 v128)
    (local $g4 v128)
    (local $b4 v128)
    (local $a4 v128)
    (local $o i32)
    (local $srcPtr i32)
    (local $dstPtr i32)
    (local $srcSize i32)
    (local $nextSize i32)
    (local $rowStride i32)
    (local $s i32)
    (local $r0 v128)
    (local $r1 v128)
    (local $even v128)
    (local $odd v128)
    (local $sum16 v128)
    (local $out8 v128)

    (local.set $ux4 (v128.const f32x4 0.0 0.103515625 0.5 0.896484375))
    (local.set $invUx4 (v128.const f32x4 1.0 0.896484375 0.5 0.103515625))
    (local.set $dux4 (v128.const f32x4 0.0 1.0546875 1.875 1.0546875))
    (local.set $c255 (f32x4.splat (f32.const 255.0)))
    (local.set $c128 (f32x4.splat (f32.const 128.0)))
    (local.set $c63 (f32x4.splat (f32.const 63.0)))
    (local.set $cHalf (f32x4.splat (f32.const 0.5)))
    (local.set $cZero (f32x4.splat (f32.const 0.0)))
    (local.set $scale24 (f32x4.splat (f32.const 0x1p-24)))

    ;; Mip 0: 256x256 RGBA8 evaluated 4 horizontal pixels per iteration (shared ix0/ix1).
    (local.set $o (i32.const 147456))
    (local.set $y (i32.const 0))
    (loop $ry
      (local.set $iy0 (i32.and (i32.shr_u (local.get $y) (i32.const 2)) (i32.const 63)))
      (local.set $iy1 (i32.and (i32.add (local.get $iy0) (i32.const 1)) (i32.const 63)))
      (local.set $fy (f32.mul (f32.convert_i32_u (i32.and (local.get $y) (i32.const 3))) (f32.const 0.25)))
      (local.set $uy
        (f32.mul
          (f32.mul (f32.mul (local.get $fy) (local.get $fy)) (local.get $fy))
          (f32.add
            (f32.mul (local.get $fy) (f32.sub (f32.mul (local.get $fy) (f32.const 6.0)) (f32.const 15.0)))
            (f32.const 10.0)
          )
        )
      )
      (local.set $duy
        (f32.mul
          (f32.mul (f32.const 30.0) (f32.mul (local.get $fy) (local.get $fy)))
          (f32.mul (f32.sub (local.get $fy) (f32.const 1.0)) (f32.sub (local.get $fy) (f32.const 1.0)))
        )
      )
      (local.set $uy4 (f32x4.splat (local.get $uy)))
      (local.set $invUy4 (f32x4.splat (f32.sub (f32.const 1.0) (local.get $uy))))
      (local.set $duy4 (f32x4.splat (local.get $duy)))

      (local.set $x (i32.const 0))
      (loop $rx
        (local.set $ix0 (i32.and (i32.shr_u (local.get $x) (i32.const 2)) (i32.const 63)))
        (local.set $ix1 (i32.and (i32.add (local.get $ix0) (i32.const 1)) (i32.const 63)))

        ;; Field 1 (seed 0)
        (local.set $h4
          (f32x4.mul
            (f32x4.convert_i32x4_u (call $ripple_hash4 (local.get $ix0) (local.get $ix1) (local.get $iy0) (local.get $iy1) (i32.const 0)))
            (local.get $scale24)
          )
        )
        (local.set $h00 (f32x4.extract_lane 0 (local.get $h4)))
        (local.set $h10 (f32x4.extract_lane 1 (local.get $h4)))
        (local.set $h01 (f32x4.extract_lane 2 (local.get $h4)))
        (local.set $h11 (f32x4.extract_lane 3 (local.get $h4)))
        (local.set $k1 (f32.sub (local.get $h10) (local.get $h00)))
        (local.set $k2 (f32.sub (local.get $h01) (local.get $h00)))
        (local.set $k3 (f32.add (f32.sub (f32.sub (local.get $h00) (local.get $h10)) (local.get $h01)) (local.get $h11)))

        (local.set $base4 (f32x4.splat (f32.add (local.get $h00) (f32.mul (local.get $k2) (local.get $uy)))))
        (local.set $slopeX4 (f32x4.splat (f32.add (local.get $k1) (f32.mul (local.get $k3) (local.get $uy)))))
        (local.set $k2_4 (f32x4.splat (local.get $k2)))
        (local.set $k3_4 (f32x4.splat (local.get $k3)))

        (local.set $val4 (f32x4.add (local.get $base4) (f32x4.mul (local.get $slopeX4) (local.get $ux4))))
        (local.set $gx4 (f32x4.mul (local.get $slopeX4) (local.get $dux4)))
        (local.set $gy4 (f32x4.mul (f32x4.add (local.get $k2_4) (f32x4.mul (local.get $k3_4) (local.get $ux4))) (local.get $duy4)))

        ;; Field 2 (seed -1640531527 = 0x9e3779b9)
        (local.set $h4
          (f32x4.mul
            (f32x4.convert_i32x4_u (call $ripple_hash4 (local.get $ix0) (local.get $ix1) (local.get $iy0) (local.get $iy1) (i32.const -1640531527)))
            (local.get $scale24)
          )
        )
        (local.set $jit4
          (f32x4.add
            (f32x4.mul
              (f32x4.add
                (f32x4.mul (f32x4.splat (f32x4.extract_lane 0 (local.get $h4))) (local.get $invUx4))
                (f32x4.mul (f32x4.splat (f32x4.extract_lane 1 (local.get $h4))) (local.get $ux4))
              )
              (local.get $invUy4)
            )
            (f32x4.mul
              (f32x4.add
                (f32x4.mul (f32x4.splat (f32x4.extract_lane 2 (local.get $h4))) (local.get $invUx4))
                (f32x4.mul (f32x4.splat (f32x4.extract_lane 3 (local.get $h4))) (local.get $ux4))
              )
              (local.get $uy4)
            )
          )
        )

        ;; Quantize all 4 pixels [0..255] and pack RGBA8 via bitwise OR.
        (local.set $r4
          (i32x4.trunc_sat_f32x4_s
            (f32x4.floor
              (f32x4.add (f32x4.min (f32x4.max (f32x4.mul (local.get $val4) (local.get $c255)) (local.get $cZero)) (local.get $c255)) (local.get $cHalf))
            )
          )
        )
        (local.set $g4
          (i32x4.trunc_sat_f32x4_s
            (f32x4.floor
              (f32x4.add (f32x4.min (f32x4.max (f32x4.add (local.get $c128) (f32x4.mul (local.get $gx4) (local.get $c63))) (local.get $cZero)) (local.get $c255)) (local.get $cHalf))
            )
          )
        )
        (local.set $b4
          (i32x4.trunc_sat_f32x4_s
            (f32x4.floor
              (f32x4.add (f32x4.min (f32x4.max (f32x4.add (local.get $c128) (f32x4.mul (local.get $gy4) (local.get $c63))) (local.get $cZero)) (local.get $c255)) (local.get $cHalf))
            )
          )
        )
        (local.set $a4
          (i32x4.trunc_sat_f32x4_s
            (f32x4.floor
              (f32x4.add (f32x4.min (f32x4.max (f32x4.mul (local.get $jit4) (local.get $c255)) (local.get $cZero)) (local.get $c255)) (local.get $cHalf))
            )
          )
        )

        (v128.store align=4 (local.get $o)
          (v128.or
            (v128.or (local.get $r4) (i32x4.shl (local.get $g4) (i32.const 8)))
            (v128.or (i32x4.shl (local.get $b4) (i32.const 16)) (i32x4.shl (local.get $a4) (i32.const 24)))
          )
        )
        (local.set $o (i32.add (local.get $o) (i32.const 16)))
        (local.set $x (i32.add (local.get $x) (i32.const 4)))
        (br_if $rx (i32.lt_s (local.get $x) (i32.const 256)))
      )
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br_if $ry (i32.lt_s (local.get $y) (i32.const 256)))
    )

    ;; Box-filter downsample mip 1..8 (128x128 down to 1x1) with SIMD u16x8 averaging.
    (local.set $srcPtr (i32.const 147456))
    (local.set $dstPtr (local.get $o))
    (local.set $srcSize (i32.const 256))
    (loop $mipLoop
      (local.set $nextSize (i32.shr_u (local.get $srcSize) (i32.const 1)))
      (local.set $rowStride (i32.shl (local.get $srcSize) (i32.const 2)))
      (if (i32.ge_s (local.get $nextSize) (i32.const 2))
        (then
          (local.set $y (i32.const 0))
          (loop $my
            (local.set $x (i32.const 0))
            (loop $mx
              (local.set $s
                (i32.add
                  (local.get $srcPtr)
                  (i32.shl
                    (i32.add
                      (i32.mul (i32.shl (local.get $y) (i32.const 1)) (local.get $srcSize))
                      (i32.shl (local.get $x) (i32.const 1))
                    )
                    (i32.const 2)
                  )
                )
              )
              (local.set $r0 (v128.load align=4 (local.get $s)))
              (local.set $r1 (v128.load align=4 (i32.add (local.get $s) (local.get $rowStride))))
              (local.set $even (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $r0) (local.get $r1)))
              (local.set $odd (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $r0) (local.get $r1)))
              (local.set $sum16
                (i16x8.add
                  (i16x8.add (i16x8.extend_low_i8x16_u (local.get $even)) (i16x8.extend_low_i8x16_u (local.get $odd)))
                  (i16x8.add (i16x8.extend_high_i8x16_u (local.get $even)) (i16x8.extend_high_i8x16_u (local.get $odd)))
                )
              )
              (local.set $out8
                (i8x16.narrow_i16x8_u
                  (i16x8.shr_u (i16x8.add (local.get $sum16) (i16x8.splat (i32.const 2))) (i32.const 2))
                  (i16x8.splat (i32.const 0))
                )
              )
              (i64.store align=4 (local.get $dstPtr) (i64x2.extract_lane 0 (local.get $out8)))
              (local.set $dstPtr (i32.add (local.get $dstPtr) (i32.const 8)))
              (local.set $x (i32.add (local.get $x) (i32.const 2)))
              (br_if $mx (i32.lt_s (local.get $x) (local.get $nextSize)))
            )
            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br_if $my (i32.lt_s (local.get $y) (local.get $nextSize)))
          )
        )
        (else
          ;; 1x1 final mip (mip 8)
          (local.set $r0 (v128.load64_zero align=4 (local.get $srcPtr)))
          (local.set $r1 (v128.load64_zero align=4 (i32.add (local.get $srcPtr) (local.get $rowStride))))
          (i32.store align=4 (local.get $dstPtr)
            (i32x4.extract_lane 0
              (i8x16.narrow_i16x8_u
                (i16x8.shr_u
                  (i16x8.add
                    (i16x8.add
                      (i16x8.extend_low_i8x16_u (local.get $r0))
                      (i16x8.extend_low_i8x16_u (local.get $r1))
                    )
                    (i16x8.add
                      (i16x8.extend_low_i8x16_u (i8x16.shuffle 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 (local.get $r0) (local.get $r0)))
                      (i16x8.add
                        (i16x8.extend_low_i8x16_u (i8x16.shuffle 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 (local.get $r1) (local.get $r1)))
                        (i16x8.splat (i32.const 2))
                      )
                    )
                  )
                  (i32.const 2)
                )
                (i16x8.splat (i32.const 0))
              )
            )
          )
          (local.set $dstPtr (i32.add (local.get $dstPtr) (i32.const 4)))
        )
      )
      (local.set $srcPtr
        (i32.add (local.get $srcPtr) (i32.shl (i32.mul (local.get $srcSize) (local.get $srcSize)) (i32.const 2)))
      )
      (local.set $srcSize (local.get $nextSize))
      (br_if $mipLoop (i32.gt_s (local.get $srcSize) (i32.const 1)))
    )
  )
)
