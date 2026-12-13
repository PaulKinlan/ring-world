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

  ;; Round finite non-negative f64 to [0, 255] byte matching `Math.max(0, Math.min(255, Math.round(v)))`.
  (func $round_u8 (param $v f64) (result i32)
    (local $r i32)
    (if (result i32) (f64.eq (local.get $v) (local.get $v))
      (then
        (if (f64.le (local.get $v) (f64.const 0.0))
          (then (return (i32.const 0)))
        )
        (if (f64.ge (local.get $v) (f64.const 255.0))
          (then (return (i32.const 255)))
        )
        (local.set $r (i32.trunc_f64_s (f64.floor (f64.add (local.get $v) (f64.const 0.5)))))
        (if (i32.gt_s (local.get $r) (i32.const 255))
          (then (local.set $r (i32.const 255)))
        )
        (local.get $r)
      )
      (else (i32.const 0))
    )
  )

  ;; Signed Int8 waterFlow dequantisation matching `q * 0.05` (`f64` precision prior to f32 store).
  (func $flow_mps (param $byteOff i32) (result f64)
    (f64.mul
      (f64.convert_i32_s (i32.load8_s (i32.add (i32.const 36864) (local.get $byteOff))))
      (f64.const 0.05)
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
    (local $sumFs f64)
    (local $sumFu f64)
    (local $cnt64 f64)

    ;; Zero kindCounts[0..7]
    (local.set $k (i32.const 0))
    (loop $clr
      (i32.store (i32.add (i32.const 64) (i32.shl (local.get $k) (i32.const 2))) (i32.const 0))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $clr (i32.lt_s (local.get $k) (i32.const 8)))
    )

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
            (f32.store offset=0 (local.get $sbBase) (local.get $s))
            (f32.store offset=4 (local.get $sbBase) (local.get $bed))
            (if (local.get $hasFlow)
              (then
                (f32.store offset=8 (local.get $sbBase)
                  (f32.demote_f64 (call $flow_mps (i32.shl (local.get $m) (i32.const 1))))
                )
                (f32.store offset=12 (local.get $sbBase)
                  (f32.demote_f64 (call $flow_mps (i32.add (i32.shl (local.get $m) (i32.const 1)) (i32.const 1))))
                )
              )
              (else
                (f32.store offset=8 (local.get $sbBase) (f32.const 0.0))
                (f32.store offset=12 (local.get $sbBase) (f32.const 0.0))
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
            (local.set $sumFs (f64.const 0.0))
            (local.set $sumFu (f64.const 0.0))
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
                          (local.set $sumFs
                            (f64.add (local.get $sumFs) (call $flow_mps (i32.shl (local.get $nm) (i32.const 1))))
                          )
                          (local.set $sumFu
                            (f64.add
                              (local.get $sumFu)
                              (call $flow_mps (i32.add (i32.shl (local.get $nm) (i32.const 1)) (i32.const 1)))
                            )
                          )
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
                (f32.store offset=0 (local.get $sbBase) (f32.demote_f64 (f64.div (local.get $sumSurf) (local.get $cnt64))))
                (f32.store offset=4 (local.get $sbBase) (local.get $bed))
                (f32.store offset=8 (local.get $sbBase) (f32.demote_f64 (f64.div (local.get $sumFs) (local.get $cnt64))))
                (f32.store offset=12 (local.get $sbBase) (f32.demote_f64 (f64.div (local.get $sumFu) (local.get $cnt64))))
                (i32.store8 offset=0 (local.get $metaBase) (i32.const 0))
                (i32.store8 offset=1 (local.get $metaBase) (local.get $nKind))
                (i32.store8 offset=2 (local.get $metaBase) (i32.const 0))
                (i32.store8 offset=3 (local.get $metaBase) (i32.const 0))
              )
              (else
                (f32.store offset=0 (local.get $sbBase) (f32.sub (local.get $bed) (f32.const 20.0)))
                (f32.store offset=4 (local.get $sbBase) (local.get $bed))
                (f32.store offset=8 (local.get $sbBase) (f32.const 0.0))
                (f32.store offset=12 (local.get $sbBase) (f32.const 0.0))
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

  ;; Periodic rippleCornerHash(ix, iy, seed) in [0, 1)
  (func $ripple_hash (param $ix i32) (param $iy i32) (param $seed i32) (result f64)
    (local $n i32)
    (local.set $n
      (i32.add
        (i32.add
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iy) (i32.const 668265263))
        )
        (local.get $seed)
      )
    )
    (local.set $n
      (i32.mul
        (i32.xor (local.get $n) (i32.shr_u (local.get $n) (i32.const 13)))
        (i32.const 1274126177)
      )
    )
    (local.set $n (i32.xor (local.get $n) (i32.shr_u (local.get $n) (i32.const 16))))
    (f64.div
      (f64.convert_i32_u (i32.and (local.get $n) (i32.const 0x00ffffff)))
      (f64.const 16777216.0)
    )
  )

  ;; Generates 256x256 seamless periodic ripple mip0 + full 9-level mipmap pyramid at OUT_RIPPLES (147456).
  (func (export "bake_water_ripples")
    (local $x i32)
    (local $y i32)
    (local $ix0 i32)
    (local $ix1 i32)
    (local $iy0 i32)
    (local $iy1 i32)
    (local $fx f64)
    (local $fy f64)
    (local $ux f64)
    (local $uy f64)
    (local $dux f64)
    (local $duy f64)
    (local $h00 f64)
    (local $h10 f64)
    (local $h01 f64)
    (local $h11 f64)
    (local $k1 f64)
    (local $k2 f64)
    (local $k3 f64)
    (local $val f64)
    (local $gx f64)
    (local $gy f64)
    (local $jit f64)
    (local $o i32)
    (local $srcPtr i32)
    (local $dstPtr i32)
    (local $srcSize i32)
    (local $nextSize i32)
    (local $rowStride i32)
    (local $s i32)
    (local $c i32)

    ;; Mip 0: 256x256 RGBA8
    (local.set $o (i32.const 147456))
    (local.set $y (i32.const 0))
    (loop $ry
      (local.set $iy0 (i32.and (i32.shr_u (local.get $y) (i32.const 2)) (i32.const 63)))
      (local.set $iy1 (i32.and (i32.add (local.get $iy0) (i32.const 1)) (i32.const 63)))
      (local.set $fy (f64.mul (f64.convert_i32_u (i32.and (local.get $y) (i32.const 3))) (f64.const 0.25)))
      ;; uy = fy^3 * (fy * (fy * 6 - 15) + 10)
      (local.set $uy
        (f64.mul
          (f64.mul (f64.mul (local.get $fy) (local.get $fy)) (local.get $fy))
          (f64.add
            (f64.mul (local.get $fy) (f64.sub (f64.mul (local.get $fy) (f64.const 6.0)) (f64.const 15.0)))
            (f64.const 10.0)
          )
        )
      )
      ;; duy = 30 * fy^2 * (fy - 1)^2
      (local.set $duy
        (f64.mul
          (f64.mul (f64.const 30.0) (f64.mul (local.get $fy) (local.get $fy)))
          (f64.mul (f64.sub (local.get $fy) (f64.const 1.0)) (f64.sub (local.get $fy) (f64.const 1.0)))
        )
      )

      (local.set $x (i32.const 0))
      (loop $rx
        (local.set $ix0 (i32.and (i32.shr_u (local.get $x) (i32.const 2)) (i32.const 63)))
        (local.set $ix1 (i32.and (i32.add (local.get $ix0) (i32.const 1)) (i32.const 63)))
        (local.set $fx (f64.mul (f64.convert_i32_u (i32.and (local.get $x) (i32.const 3))) (f64.const 0.25)))
        (local.set $ux
          (f64.mul
            (f64.mul (f64.mul (local.get $fx) (local.get $fx)) (local.get $fx))
            (f64.add
              (f64.mul (local.get $fx) (f64.sub (f64.mul (local.get $fx) (f64.const 6.0)) (f64.const 15.0)))
              (f64.const 10.0)
            )
          )
        )
        (local.set $dux
          (f64.mul
            (f64.mul (f64.const 30.0) (f64.mul (local.get $fx) (local.get $fx)))
            (f64.mul (f64.sub (local.get $fx) (f64.const 1.0)) (f64.sub (local.get $fx) (f64.const 1.0)))
          )
        )

        (local.set $h00 (call $ripple_hash (local.get $ix0) (local.get $iy0) (i32.const 0)))
        (local.set $h10 (call $ripple_hash (local.get $ix1) (local.get $iy0) (i32.const 0)))
        (local.set $h01 (call $ripple_hash (local.get $ix0) (local.get $iy1) (i32.const 0)))
        (local.set $h11 (call $ripple_hash (local.get $ix1) (local.get $iy1) (i32.const 0)))
        (local.set $k1 (f64.sub (local.get $h10) (local.get $h00)))
        (local.set $k2 (f64.sub (local.get $h01) (local.get $h00)))
        (local.set $k3
          (f64.add
            (f64.sub (f64.sub (local.get $h00) (local.get $h10)) (local.get $h01))
            (local.get $h11)
          )
        )
        (local.set $val
          (f64.add
            (f64.add
              (f64.add (local.get $h00) (f64.mul (local.get $k1) (local.get $ux)))
              (f64.mul (local.get $k2) (local.get $uy))
            )
            (f64.mul (local.get $k3) (f64.mul (local.get $ux) (local.get $uy)))
          )
        )
        (local.set $gx
          (f64.mul
            (f64.add (local.get $k1) (f64.mul (local.get $k3) (local.get $uy)))
            (local.get $dux)
          )
        )
        (local.set $gy
          (f64.mul
            (f64.add (local.get $k2) (f64.mul (local.get $k3) (local.get $ux)))
            (local.get $duy)
          )
        )

        ;; Seed 0x9e3779b9 | 0 = -1640531527
        (local.set $h00 (call $ripple_hash (local.get $ix0) (local.get $iy0) (i32.const -1640531527)))
        (local.set $h10 (call $ripple_hash (local.get $ix1) (local.get $iy0) (i32.const -1640531527)))
        (local.set $h01 (call $ripple_hash (local.get $ix0) (local.get $iy1) (i32.const -1640531527)))
        (local.set $h11 (call $ripple_hash (local.get $ix1) (local.get $iy1) (i32.const -1640531527)))
        (local.set $jit
          (f64.add
            (f64.mul
              (f64.add
                (f64.mul (local.get $h00) (f64.sub (f64.const 1.0) (local.get $ux)))
                (f64.mul (local.get $h10) (local.get $ux))
              )
              (f64.sub (f64.const 1.0) (local.get $uy))
            )
            (f64.mul
              (f64.add
                (f64.mul (local.get $h01) (f64.sub (f64.const 1.0) (local.get $ux)))
                (f64.mul (local.get $h11) (local.get $ux))
              )
              (local.get $uy)
            )
          )
        )

        (i32.store8 offset=0 (local.get $o) (call $round_u8 (f64.mul (local.get $val) (f64.const 255.0))))
        (i32.store8 offset=1 (local.get $o)
          (call $round_u8 (f64.add (f64.const 128.0) (f64.mul (local.get $gx) (f64.const 63.0))))
        )
        (i32.store8 offset=2 (local.get $o)
          (call $round_u8 (f64.add (f64.const 128.0) (f64.mul (local.get $gy) (f64.const 63.0))))
        )
        (i32.store8 offset=3 (local.get $o) (call $round_u8 (f64.mul (local.get $jit) (f64.const 255.0))))
        (local.set $o (i32.add (local.get $o) (i32.const 4)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br_if $rx (i32.lt_s (local.get $x) (i32.const 256)))
      )
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br_if $ry (i32.lt_s (local.get $y) (i32.const 256)))
    )

    ;; Box-filter downsample mip 1..8 (128x128 down to 1x1)
    (local.set $srcPtr (i32.const 147456))
    (local.set $dstPtr (local.get $o))
    (local.set $srcSize (i32.const 256))
    (loop $mipLoop
      (local.set $nextSize (i32.shr_u (local.get $srcSize) (i32.const 1)))
      (local.set $rowStride (i32.shl (local.get $srcSize) (i32.const 2)))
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
          (local.set $c (i32.const 0))
          (loop $mc
            (i32.store8 (local.get $dstPtr)
              (i32.shr_u
                (i32.add
                  (i32.add
                    (i32.add
                      (i32.load8_u (i32.add (local.get $s) (local.get $c)))
                      (i32.load8_u (i32.add (local.get $s) (i32.add (local.get $c) (i32.const 4))))
                    )
                    (i32.add
                      (i32.load8_u (i32.add (local.get $s) (i32.add (local.get $rowStride) (local.get $c))))
                      (i32.load8_u
                        (i32.add (local.get $s) (i32.add (i32.add (local.get $rowStride) (local.get $c)) (i32.const 4)))
                      )
                    )
                  )
                  (i32.const 2)
                )
                (i32.const 2)
              )
            )
            (local.set $dstPtr (i32.add (local.get $dstPtr) (i32.const 1)))
            (local.set $c (i32.add (local.get $c) (i32.const 1)))
            (br_if $mc (i32.lt_s (local.get $c) (i32.const 4)))
          )
          (local.set $x (i32.add (local.get $x) (i32.const 1)))
          (br_if $mx (i32.lt_s (local.get $x) (local.get $nextSize)))
        )
        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br_if $my (i32.lt_s (local.get $y) (local.get $nextSize)))
      )
      (local.set $srcPtr
        (i32.add (local.get $srcPtr) (i32.shl (i32.mul (local.get $srcSize) (local.get $srcSize)) (i32.const 2)))
      )
      (local.set $srcSize (local.get $nextSize))
      (br_if $mipLoop (i32.gt_s (local.get $srcSize) (i32.const 1)))
    )
  )
)
