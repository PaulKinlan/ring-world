;; Hand-written Fixed-Width SIMD WebAssembly kernel for @arcward/worldgen overview inland water
;; accumulation (`addPackedNetworkToOverview`) and band stamping (`applyInlandWater`), #1587, #6707.
;; Strictly <= 4,096 bytes, zero external imports, zero Relaxed SIMD opcodes.
(module
  ;; 1 initial page (64 KiB), up to 512 pages (32 MiB) for Great Ring 16384x64 overview + work buffers.
  (memory (export "mem") 1 512)

  (func $floorModI (param $a i32) (param $n i32) (result i32)
    (local $r i32)
    (local.set $r (i32.rem_s (local.get $a) (local.get $n)))
    (if (i32.lt_s (local.get $r) (i32.const 0))
      (then (local.set $r (i32.add (local.get $r) (local.get $n))))
    )
    (local.get $r)
  )

  ;; Computes exact smallest f32 >= need so f32(c) >= needCeilF32 iff f64(c) >= need (0-ULP).
  (func $needCeilF32 (param $need f64) (result f32)
    (local $nf f32)
    (local $bits i32)
    (local.set $nf (f32.demote_f64 (local.get $need)))
    (if (f64.lt (f64.promote_f32 (local.get $nf)) (local.get $need))
      (then
        (local.set $bits (i32.reinterpret_f32 (local.get $nf)))
        (local.set $nf
          (if (result f32) (f32.lt (local.get $nf) (f32.const 0))
            (then (f32.reinterpret_i32 (i32.sub (local.get $bits) (i32.const 1))))
            (else
              (if (result f32) (f32.eq (local.get $nf) (f32.const 0))
                (then (f32.reinterpret_i32 (i32.const 1)))
                (else (f32.reinterpret_i32 (i32.add (local.get $bits) (i32.const 1))))
              )
            )
          )
        )
      )
    )
    (local.get $nf)
  )

  ;; Fast 4-texel f32x4 SIMD pre-check on resident coverM2: returns 1 iff any texel in
  ;; [yStart, yEnd) x [0, width) has cover >= need, letting JS skip band copies on dry slices.
  (func (export "hasAnyWetInBand")
    (param $yStart i32)
    (param $yEnd i32)
    (param $width i32)
    (param $need f64)
    (param $coverPtr i32)
    (result i32)
    (local $rem i32)
    (local $tPtr i32)
    (local $needF32 f32)
    (local $vNeed v128)
    (if (i32.ge_s (local.get $yStart) (local.get $yEnd)) (then (return (i32.const 0))))
    (local.set $rem (i32.mul (i32.sub (local.get $yEnd) (local.get $yStart)) (local.get $width)))
    (if (i32.le_s (local.get $rem) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $needF32 (call $needCeilF32 (local.get $need)))
    (local.set $vNeed (f32x4.splat (local.get $needF32)))
    (local.set $tPtr (i32.add (local.get $coverPtr) (i32.shl (i32.mul (local.get $yStart) (local.get $width)) (i32.const 2))))
    (if (i32.ge_s (local.get $rem) (i32.const 4))
      (then
        (loop $vLoop
          (if (v128.any_true (f32x4.ge (v128.load align=4 (local.get $tPtr)) (local.get $vNeed)))
            (then (return (i32.const 1)))
          )
          (local.set $tPtr (i32.add (local.get $tPtr) (i32.const 16)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 4)))
          (br_if $vLoop (i32.ge_s (local.get $rem) (i32.const 4)))
        )
      )
    )
    (if (i32.gt_s (local.get $rem) (i32.const 0))
      (then
        (loop $tLoop
          (if (f32.ge (f32.load (local.get $tPtr)) (local.get $needF32))
            (then (return (i32.const 1)))
          )
          (local.set $tPtr (i32.add (local.get $tPtr) (i32.const 4)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 1)))
          (br_if $tLoop (i32.gt_s (local.get $rem) (i32.const 0)))
        )
      )
    )
    (i32.const 0)
  )

  ;; Accumulates one packed WaterNetwork buffer directly into resident coverM2[W*H] & levelM[W*H],
  ;; using 16-lane i8x16 SIMD flag scanning to skip dry/sea cells in bulk and recording unique
  ;; modified texel indices via `epoch` into touchedPtr. Writes [touchedCount, r0, r1] to outStatsPtr.
  (func (export "accumulatePackedNetwork")
    (param $nx i32)
    (param $ny i32)
    (param $nl i32)
    (param $wWidth i32)
    (param $wHeight i32)
    (param $specWidthM f64)
    (param $halfM f64)
    (param $texelS f64)
    (param $texelU f64)
    (param $invTexelS f64)
    (param $originS f64)
    (param $originU f64)
    (param $cellM f64)
    (param $cellA f64)
    (param $flagsPtr i32)
    (param $levelPtr i32)
    (param $widthPtr i32)
    (param $lakeIdxPtr i32)
    (param $lakeAtPtr i32)
    (param $coverPtr i32)
    (param $outLevelPtr i32)
    (param $seenEpochPtr i32)
    (param $touchedPtr i32)
    (param $epoch i32)
    (param $maxTouched i32)
    (param $outStatsPtr i32)

    (local $i i32) (local $j i32) (local $cellI i32) (local $idx i32) (local $rowOff i32)
    (local $bits i32) (local $chunkBase i32) (local $lane i32)
    (local $f i32) (local $lakeIdx i32) (local $lakeFlags i32)
    (local $ua f64) (local $ub f64) (local $ya i32) (local $yb i32)
    (local $sa f64) (local $sb f64) (local $xaF f64) (local $xbF f64)
    (local $xa i32) (local $xb i32) (local $y i32) (local $xu i32) (local $x i32)
    (local $ty0 f64) (local $du f64) (local $tx0 f64) (local $ds f64)
    (local $areaM2 f64) (local $riverW f64) (local $lvl f64)
    (local $t i32) (local $rowBase i32) (local $off i32)
    (local $touchedCount i32) (local $r0 i32) (local $r1 i32) (local $curCov f32)
    (local $wHeightF f64) (local $wWidthF f64) (local $singleY i32) (local $duSingle f64) (local $rowBaseSingle i32)
    (local $vF v128) (local $vMask3 v128) (local $vMask1 v128) (local $vMask12 v128) (local $vZero v128)

    (local.set $touchedCount (i32.const 0))
    (local.set $r0 (local.get $wHeight))
    (local.set $r1 (i32.const -1))
    (local.set $wHeightF (f64.convert_i32_s (local.get $wHeight)))
    (local.set $wWidthF (f64.convert_i32_s (local.get $wWidth)))
    (local.set $vMask3 (v128.const i8x16 3 3 3 3 3 3 3 3 3 3 3 3 3 3 3 3))
    (local.set $vMask1 (v128.const i8x16 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1))
    (local.set $vMask12 (v128.const i8x16 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12))
    (local.set $vZero (v128.const i8x16 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))

    (local.set $j (i32.const 0))
    (if (i32.and (i32.gt_s (local.get $ny) (i32.const 0)) (i32.gt_s (local.get $nx) (i32.const 0)))
      (then
        (loop $jLoop
          (local.set $ua (f64.max (f64.add (local.get $originU) (f64.mul (f64.convert_i32_s (local.get $j)) (local.get $cellM))) (f64.neg (local.get $halfM))))
          (local.set $ub (f64.min (f64.add (local.get $originU) (f64.mul (f64.convert_i32_s (i32.add (local.get $j) (i32.const 1))) (local.get $cellM))) (local.get $halfM)))
          (if (f64.gt (local.get $ub) (local.get $ua))
            (then
              (local.set $ya
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.mul (f64.div (f64.add (local.get $ua) (local.get $halfM)) (local.get $specWidthM)) (local.get $wHeightF)))))
              (if (i32.lt_s (local.get $ya) (i32.const 0)) (then (local.set $ya (i32.const 0))))
              (if (i32.ge_s (local.get $ya) (local.get $wHeight)) (then (local.set $ya (i32.sub (local.get $wHeight) (i32.const 1)))))

              (local.set $yb
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.sub
                      (f64.mul (f64.div (f64.add (local.get $ub) (local.get $halfM)) (local.get $specWidthM)) (local.get $wHeightF))
                      (f64.const 1e-9)))))
              (if (i32.ge_s (local.get $yb) (local.get $wHeight)) (then (local.set $yb (i32.sub (local.get $wHeight) (i32.const 1)))))

              (if (i32.ge_s (local.get $yb) (local.get $ya))
                (then
                  (local.set $singleY (i32.eq (local.get $ya) (local.get $yb)))
                  (local.set $duSingle (f64.const 1.0))
                  (if (local.get $singleY)
                    (then
                      (local.set $ty0 (f64.sub (f64.mul (f64.convert_i32_s (local.get $ya)) (local.get $texelU)) (local.get $halfM)))
                      (local.set $duSingle (f64.sub (f64.min (local.get $ub) (f64.add (local.get $ty0) (local.get $texelU))) (f64.max (local.get $ua) (local.get $ty0))))
                      (local.set $rowBaseSingle (i32.mul (local.get $ya) (local.get $wWidth)))
                    )
                  )
                  (if (f64.gt (local.get $duSingle) (f64.const 0.0))
                    (then
                      (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
                      (local.set $i (i32.const 0))
                      (local.set $bits (i32.const 0))
                      (local.set $chunkBase (i32.const 0))
                      (block $rowDone
                        (loop $iLoop
                      ;; Unified 16-lane SIMD flag scanner + <16 scalar tail in ascending cell order.
                      (if (local.get $bits)
                        (then
                          (local.set $lane (i32.ctz (local.get $bits)))
                          (local.set $bits (i32.and (local.get $bits) (i32.sub (local.get $bits) (i32.const 1))))
                          (local.set $cellI (i32.add (local.get $chunkBase) (local.get $lane)))
                          (local.set $idx (i32.add (local.get $rowOff) (local.get $cellI)))
                          (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
                        )
                        (else
                          (br_if $rowDone (i32.ge_s (local.get $i) (local.get $nx)))
                          (if (i32.le_s (i32.add (local.get $i) (i32.const 16)) (local.get $nx))
                            (then
                              (local.set $vF (v128.load align=1 (i32.add (local.get $flagsPtr) (i32.add (local.get $rowOff) (local.get $i)))))
                              (local.set $bits
                                (i8x16.bitmask
                                  (v128.and
                                    (i8x16.eq (v128.and (local.get $vF) (local.get $vMask3)) (local.get $vMask1))
                                    (i8x16.ne (v128.and (local.get $vF) (local.get $vMask12)) (local.get $vZero))
                                  )
                                )
                              )
                              (local.set $chunkBase (local.get $i))
                              (local.set $i (i32.add (local.get $i) (i32.const 16)))
                              (br_if $iLoop (i32.eqz (local.get $bits)))
                              (local.set $lane (i32.ctz (local.get $bits)))
                              (local.set $bits (i32.and (local.get $bits) (i32.sub (local.get $bits) (i32.const 1))))
                              (local.set $cellI (i32.add (local.get $chunkBase) (local.get $lane)))
                              (local.set $idx (i32.add (local.get $rowOff) (local.get $cellI)))
                              (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
                            )
                            (else
                              (local.set $cellI (local.get $i))
                              (local.set $i (i32.add (local.get $i) (i32.const 1)))
                              (local.set $idx (i32.add (local.get $rowOff) (local.get $cellI)))
                              (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
                              (br_if $iLoop
                                (i32.or
                                  (i32.ne (i32.and (local.get $f) (i32.const 3)) (i32.const 1))
                                  (i32.eqz (i32.and (local.get $f) (i32.const 12)))
                                )
                              )
                            )
                          )
                        )
                      )

                      (local.set $areaM2 (f64.const 0.0))
                      ;; CELL_LAKE (4)
                      (if (i32.ne (i32.and (local.get $f) (i32.const 4)) (i32.const 0))
                        (then
                          (local.set $lakeIdx (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (local.get $idx) (i32.const 1)))))
                          (if (i32.lt_u (local.get $lakeIdx) (local.get $nl))
                            (then
                              ;; PACKED_LAKE_BYTES = 32, PACKED_LAKE_FLAGS_OFFSET = 28, LAKE_EPHEMERAL = 4
                              (local.set $lakeFlags (i32.load8_u (i32.add (local.get $lakeAtPtr) (i32.add (i32.shl (local.get $lakeIdx) (i32.const 5)) (i32.const 28)))))
                              (if (i32.eqz (i32.and (local.get $lakeFlags) (i32.const 4)))
                                (then (local.set $areaM2 (local.get $cellA)))
                              )
                            )
                          )
                        )
                        (else
                          ;; CELL_RIVER (8) && !CELL_EPHEMERAL (32)
                          (if (i32.eqz (i32.and (local.get $f) (i32.const 32)))
                            (then
                              (local.set $riverW (f64.promote_f32 (f32.load align=1 (i32.add (local.get $widthPtr) (i32.shl (local.get $idx) (i32.const 2))))))
                              ;; Finite check (riverW == riverW) & > 0
                              (if (i32.and (f64.eq (local.get $riverW) (local.get $riverW)) (f64.gt (local.get $riverW) (f64.const 0.0)))
                                (then (local.set $areaM2 (f64.mul (f64.min (local.get $riverW) (local.get $cellM)) (local.get $cellM))))
                              )
                            )
                          )
                        )
                      )

                      (if (f64.gt (local.get $areaM2) (f64.const 0.0))
                        (then
                          (local.set $sa (f64.add (local.get $originS) (f64.mul (f64.convert_i32_s (local.get $cellI)) (local.get $cellM))))
                          (local.set $sb (f64.add (local.get $sa) (local.get $cellM)))
                          (if (f64.gt (local.get $sb) (local.get $sa))
                            (then
                              (local.set $xaF (f64.floor (f64.mul (local.get $sa) (local.get $invTexelS))))
                              (local.set $xbF (f64.max (local.get $xaF) (f64.floor (f64.sub (f64.mul (local.get $sb) (local.get $invTexelS)) (f64.const 1e-9)))))
                              (if (i32.and
                                    (i32.and (f64.ge (local.get $xaF) (f64.const -2147483640.0)) (f64.le (local.get $xbF) (f64.const 2147483640.0)))
                                    (f64.le (f64.sub (local.get $xbF) (local.get $xaF)) (local.get $wWidthF)))
                                (then
                                  (local.set $xa (i32.trunc_f64_s (local.get $xaF)))
                                  (local.set $xb (i32.trunc_f64_s (local.get $xbF)))
                                  (local.set $lvl (f64.promote_f32 (f32.load align=1 (i32.add (local.get $levelPtr) (i32.shl (local.get $idx) (i32.const 2))))))
                                  (local.set $y (local.get $ya))
                                  (loop $yLoop
                                    (if (local.get $singleY)
                                      (then
                                        (local.set $du (local.get $duSingle))
                                        (local.set $rowBase (local.get $rowBaseSingle))
                                      )
                                      (else
                                        (local.set $ty0 (f64.sub (f64.mul (f64.convert_i32_s (local.get $y)) (local.get $texelU)) (local.get $halfM)))
                                        (local.set $du (f64.sub (f64.min (local.get $ub) (f64.add (local.get $ty0) (local.get $texelU))) (f64.max (local.get $ua) (local.get $ty0))))
                                        (local.set $rowBase (i32.mul (local.get $y) (local.get $wWidth)))
                                      )
                                    )
                                    (if (f64.gt (local.get $du) (f64.const 0.0))
                                      (then
                                        (local.set $xu (local.get $xa))
                                        (loop $xLoop
                                          (local.set $tx0 (f64.mul (f64.convert_i32_s (local.get $xu)) (local.get $texelS)))
                                          (local.set $ds (f64.sub (f64.min (local.get $sb) (f64.add (local.get $tx0) (local.get $texelS))) (f64.max (local.get $sa) (local.get $tx0))))
                                          (if (f64.gt (local.get $ds) (f64.const 0.0))
                                            (then
                                              (local.set $x
                                                (if (result i32) (i32.and (i32.ge_s (local.get $xu) (i32.const 0)) (i32.lt_s (local.get $xu) (local.get $wWidth)))
                                                  (then (local.get $xu))
                                                  (else (call $floorModI (local.get $xu) (local.get $wWidth)))))
                                              (local.set $t (i32.add (local.get $rowBase) (local.get $x)))
                                              (local.set $off (i32.shl (local.get $t) (i32.const 2)))
                                              (local.set $curCov (f32.load (i32.add (local.get $coverPtr) (local.get $off))))
                                              (f32.store (i32.add (local.get $coverPtr) (local.get $off))
                                                (f32.demote_f64
                                                  (f64.add
                                                    (f64.promote_f32 (local.get $curCov))
                                                    (f64.div (f64.mul (f64.mul (local.get $areaM2) (local.get $ds)) (local.get $du)) (local.get $cellA)))))
                                              ;; Finite check (lvl - lvl == 0.0) prevents NaN/+Inf/-Inf poisoning levelM
                                              (if (f64.eq (f64.sub (local.get $lvl) (local.get $lvl)) (f64.const 0.0))
                                                (then
                                                  (if (f64.lt (local.get $lvl) (f64.promote_f32 (f32.load (i32.add (local.get $outLevelPtr) (local.get $off)))))
                                                    (then (f32.store (i32.add (local.get $outLevelPtr) (local.get $off)) (f32.demote_f64 (local.get $lvl))))
                                                  )
                                                )
                                              )
                                              (if (i32.ne (i32.load (i32.add (local.get $seenEpochPtr) (local.get $off))) (local.get $epoch))
                                                (then
                                                  (i32.store (i32.add (local.get $seenEpochPtr) (local.get $off)) (local.get $epoch))
                                                  (if (i32.lt_s (local.get $touchedCount) (local.get $maxTouched))
                                                    (then (i32.store (i32.add (local.get $touchedPtr) (i32.shl (local.get $touchedCount) (i32.const 2))) (local.get $t)))
                                                  )
                                                  (local.set $touchedCount (i32.add (local.get $touchedCount) (i32.const 1)))
                                                )
                                              )
                                              (if (i32.lt_s (local.get $y) (local.get $r0)) (then (local.set $r0 (local.get $y))))
                                              (if (i32.gt_s (i32.add (local.get $y) (i32.const 1)) (local.get $r1)) (then (local.set $r1 (i32.add (local.get $y) (i32.const 1)))))
                                            )
                                          )
                                          (local.set $xu (i32.add (local.get $xu) (i32.const 1)))
                                          (br_if $xLoop (i32.le_s (local.get $xu) (local.get $xb)))
                                        )
                                      )
                                    )
                                    (local.set $y (i32.add (local.get $y) (i32.const 1)))
                                    (br_if $yLoop (i32.le_s (local.get $y) (local.get $yb)))
                                  )
                                )
                              )
                            )
                          )
                        )
                      )

                      (br $iLoop)
                    )
                  )
                    )
                  )
                )
              )
            )
          )
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br_if $jLoop (i32.lt_s (local.get $j) (local.get $ny)))
        )
      )
    )

    (i32.store (local.get $outStatsPtr) (local.get $touchedCount))
    (i32.store (i32.add (local.get $outStatsPtr) (i32.const 4)) (local.get $r0))
    (i32.store (i32.add (local.get $outStatsPtr) (i32.const 8)) (local.get $r1))
  )

  ;; Stamps inland water RGBA & heights across [yStart, yEnd) x [0, width) in a flat 4-texel
  ;; f32x4/i32x4 Fixed-Width SIMD loop with scalar tail.
  ;; `stampedPtr` points to the slice base aligned with `r0` (index `hOff = (y - r0) * width + x`).
  ;; rgbaPack = r | (g << 8) | (b << 16) | (255 << 24) (little-endian). Returns changed (0 or 1).
  (func (export "applyInlandWaterBand")
    (param $yStart i32)
    (param $yEnd i32)
    (param $r0 i32)
    (param $width i32)
    (param $need f64)
    (param $rgbaPack i32)
    (param $coverPtr i32)
    (param $levelPtr i32)
    (param $stampedPtr i32)
    (param $bandAlbedoPtr i32)
    (param $bandHeightsPtr i32)
    (result i32)

    (local $rem i32) (local $tPtr i32) (local $lPtr i32) (local $sPtr i32) (local $aPtr i32) (local $hPtr i32)
    (local $needF32 f32) (local $alpha i32) (local $lvl f32) (local $changed i32)
    (local $vNeed v128) (local $vRgba v128) (local $v255 v128) (local $vZero v128) (local $vOne v128)
    (local $vWet v128) (local $vAlb v128) (local $vSt v128) (local $vNot255 v128)
    (local $vElig v128) (local $vStampAlb v128) (local $vNewSt v128) (local $vLvl v128) (local $vH v128) (local $vLower v128)

    (if (i32.ge_s (local.get $yStart) (local.get $yEnd)) (then (return (i32.const 0))))
    (local.set $rem (i32.mul (i32.sub (local.get $yEnd) (local.get $yStart)) (local.get $width)))
    (if (i32.le_s (local.get $rem) (i32.const 0)) (then (return (i32.const 0))))

    ;; Exact smallest f32 >= need so f32(c) >= needF32 iff f64(c) >= need (0-ULP equivalence).
    (local.set $needF32 (call $needCeilF32 (local.get $need)))

    (local.set $changed (i32.const 0))
    (local.set $tPtr (i32.add (local.get $coverPtr) (i32.shl (i32.mul (local.get $yStart) (local.get $width)) (i32.const 2))))
    (local.set $lPtr (i32.add (local.get $levelPtr) (i32.shl (i32.mul (local.get $yStart) (local.get $width)) (i32.const 2))))
    (local.set $sPtr (i32.add (local.get $stampedPtr) (i32.mul (i32.sub (local.get $yStart) (local.get $r0)) (local.get $width))))
    (local.set $aPtr (i32.add (local.get $bandAlbedoPtr) (i32.shl (i32.mul (i32.sub (local.get $yStart) (local.get $r0)) (local.get $width)) (i32.const 2))))
    (local.set $hPtr (i32.add (local.get $bandHeightsPtr) (i32.shl (i32.mul (i32.sub (local.get $yStart) (local.get $r0)) (local.get $width)) (i32.const 2))))

    (local.set $vNeed (f32x4.splat (local.get $needF32)))
    (local.set $vRgba (i32x4.splat (local.get $rgbaPack)))
    (local.set $v255 (v128.const i32x4 255 255 255 255))
    (local.set $vZero (v128.const i32x4 0 0 0 0))
    (local.set $vOne (v128.const i32x4 1 1 1 1))

    (if (i32.ge_s (local.get $rem) (i32.const 4))
      (then
        (loop $vecLoop
          (local.set $vWet (f32x4.ge (v128.load align=4 (local.get $tPtr)) (local.get $vNeed)))
          (if (v128.any_true (local.get $vWet))
            (then
              (local.set $vAlb (v128.load align=4 (local.get $aPtr)))
              (local.set $vSt
                (i32x4.extend_low_i16x8_u
                  (i16x8.extend_low_i8x16_u
                    (v128.load32_zero align=1 (local.get $sPtr))
                  )
                )
              )
              (local.set $vNot255 (i32x4.ne (i32x4.shr_u (local.get $vAlb) (i32.const 24)) (local.get $v255)))
              (local.set $vElig
                (v128.and
                  (local.get $vWet)
                  (v128.or (local.get $vNot255) (i32x4.ne (local.get $vSt) (local.get $vZero)))
                )
              )
              (local.set $vStampAlb (v128.and (local.get $vElig) (local.get $vNot255)))
              (if (v128.any_true (local.get $vStampAlb))
                (then
                  (v128.store align=4 (local.get $aPtr) (v128.bitselect (local.get $vRgba) (local.get $vAlb) (local.get $vStampAlb)))
                  (local.set $vNewSt (v128.or (local.get $vSt) (v128.and (local.get $vStampAlb) (local.get $vOne))))
                  (i32.store align=1
                    (local.get $sPtr)
                    (i32x4.extract_lane 0
                      (i8x16.narrow_i16x8_u
                        (i16x8.narrow_i32x4_u (local.get $vNewSt) (local.get $vZero))
                        (local.get $vZero)
                      )
                    )
                  )
                  (local.set $changed (i32.const 1))
                )
              )
              (local.set $vLvl (v128.load align=4 (local.get $lPtr)))
              (local.set $vH (v128.load align=4 (local.get $hPtr)))
              (local.set $vLower (v128.and (local.get $vElig) (f32x4.lt (local.get $vLvl) (local.get $vH))))
              (if (v128.any_true (local.get $vLower))
                (then
                  (v128.store align=4 (local.get $hPtr) (v128.bitselect (local.get $vLvl) (local.get $vH) (local.get $vLower)))
                  (local.set $changed (i32.const 1))
                )
              )
            )
          )
          (local.set $tPtr (i32.add (local.get $tPtr) (i32.const 16)))
          (local.set $lPtr (i32.add (local.get $lPtr) (i32.const 16)))
          (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 4)))
          (local.set $aPtr (i32.add (local.get $aPtr) (i32.const 16)))
          (local.set $hPtr (i32.add (local.get $hPtr) (i32.const 16)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 4)))
          (br_if $vecLoop (i32.ge_s (local.get $rem) (i32.const 4)))
        )
      )
    )

    ;; Scalar tail (0..3 texels).
    (if (i32.gt_s (local.get $rem) (i32.const 0))
      (then
        (loop $tailLoop
          (if (f32.ge (f32.load (local.get $tPtr)) (local.get $needF32))
            (then
              (local.set $alpha (i32.load8_u (i32.add (local.get $aPtr) (i32.const 3))))
              (if (i32.or (i32.ne (local.get $alpha) (i32.const 255)) (i32.ne (i32.load8_u (local.get $sPtr)) (i32.const 0)))
                (then
                  (if (i32.ne (local.get $alpha) (i32.const 255))
                    (then
                      (i32.store (local.get $aPtr) (local.get $rgbaPack))
                      (i32.store8 (local.get $sPtr) (i32.const 1))
                      (local.set $changed (i32.const 1))
                    )
                  )
                  (local.set $lvl (f32.load (local.get $lPtr)))
                  (if (f32.lt (local.get $lvl) (f32.load (local.get $hPtr)))
                    (then
                      (f32.store (local.get $hPtr) (local.get $lvl))
                      (local.set $changed (i32.const 1))
                    )
                  )
                )
              )
            )
          )
          (local.set $tPtr (i32.add (local.get $tPtr) (i32.const 4)))
          (local.set $lPtr (i32.add (local.get $lPtr) (i32.const 4)))
          (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 1)))
          (local.set $aPtr (i32.add (local.get $aPtr) (i32.const 4)))
          (local.set $hPtr (i32.add (local.get $hPtr) (i32.const 4)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 1)))
          (br_if $tailLoop (i32.gt_s (local.get $rem) (i32.const 0)))
        )
      )
    )
    (local.get $changed)
  )
)
