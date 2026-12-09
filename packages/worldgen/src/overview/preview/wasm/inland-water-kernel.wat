;; Hand-written WebAssembly kernel for @arcward/worldgen overview inland water accumulation
;; (`addPackedNetworkToOverview`) and band stamping (`applyInlandWater`), issue #1587.
;; Strictly <= 4,096 bytes with zero external imports for synchronous `new WebAssembly.Module`.
(module
  ;; 2 initial pages (128 KB), up to 1024 pages (64 MB) for Great Ring 16384x32 overview + work buffers.
  (memory (export "mem") 2 1024)

  (func $floorModI (param $a i32) (param $n i32) (result i32)
    (local $r i32)
    (local.set $r (i32.rem_s (local.get $a) (local.get $n)))
    (if (i32.lt_s (local.get $r) (i32.const 0))
      (then (local.set $r (i32.add (local.get $r) (local.get $n))))
    )
    (local.get $r)
  )

  ;; Accumulates one packed WaterNetwork buffer directly into resident coverM2[W*H] & levelM[W*H],
  ;; recording unique modified texel indices via `epoch` into touchedPtr.
  ;; Writes [touchedCount, r0, r1] to outStatsPtr (3 x i32).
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

    (local $i i32) (local $j i32) (local $idx i32) (local $rowOff i32)
    (local $f i32) (local $lakeIdx i32) (local $lakeFlags i32)
    (local $ua f64) (local $ub f64) (local $ya i32) (local $yb i32)
    (local $sa f64) (local $sb f64) (local $xaF f64) (local $xbF f64)
    (local $xa i32) (local $xb i32) (local $y i32) (local $xu i32) (local $x i32)
    (local $ty0 f64) (local $du f64) (local $tx0 f64) (local $ds f64)
    (local $areaM2 f64) (local $riverW f64) (local $lvl f64)
    (local $t i32) (local $rowBase i32) (local $off i32)
    (local $touchedCount i32) (local $r0 i32) (local $r1 i32) (local $curCov f32)

    (local.set $touchedCount (i32.const 0))
    (local.set $r0 (local.get $wHeight))
    (local.set $r1 (i32.const -1))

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
                    (f64.mul (f64.div (f64.add (local.get $ua) (local.get $halfM)) (local.get $specWidthM)) (f64.convert_i32_s (local.get $wHeight))))))
              (if (i32.lt_s (local.get $ya) (i32.const 0)) (then (local.set $ya (i32.const 0))))
              (if (i32.ge_s (local.get $ya) (local.get $wHeight)) (then (local.set $ya (i32.sub (local.get $wHeight) (i32.const 1)))))

              (local.set $yb
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.sub
                      (f64.mul (f64.div (f64.add (local.get $ub) (local.get $halfM)) (local.get $specWidthM)) (f64.convert_i32_s (local.get $wHeight)))
                      (f64.const 1e-9)))))
              (if (i32.ge_s (local.get $yb) (local.get $wHeight)) (then (local.set $yb (i32.sub (local.get $wHeight) (i32.const 1)))))

              (if (i32.ge_s (local.get $yb) (local.get $ya))
                (then
                  (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
                  (local.set $i (i32.const 0))
                  (loop $iLoop
                    (local.set $idx (i32.add (local.get $rowOff) (local.get $i)))
                    (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
                    ;; CELL_IN (1) required, CELL_SEA (2) excluded
                    (if (i32.eq (i32.and (local.get $f) (i32.const 3)) (i32.const 1))
                      (then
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
                            (if (i32.eq (i32.and (local.get $f) (i32.const 40)) (i32.const 8))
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
                            (local.set $sa (f64.add (local.get $originS) (f64.mul (f64.convert_i32_s (local.get $i)) (local.get $cellM))))
                            (local.set $sb (f64.add (local.get $sa) (local.get $cellM)))
                            (if (f64.gt (local.get $sb) (local.get $sa))
                              (then
                                (local.set $xaF (f64.floor (f64.mul (local.get $sa) (local.get $invTexelS))))
                                (local.set $xbF (f64.max (local.get $xaF) (f64.floor (f64.sub (f64.mul (local.get $sb) (local.get $invTexelS)) (f64.const 1e-9)))))
                                (if (i32.and
                                      (i32.and (f64.ge (local.get $xaF) (f64.const -2147483640.0)) (f64.le (local.get $xbF) (f64.const 2147483640.0)))
                                      (f64.le (f64.sub (local.get $xbF) (local.get $xaF)) (f64.convert_i32_s (local.get $wWidth))))
                                  (then
                                    (local.set $xa (i32.trunc_f64_s (local.get $xaF)))
                                    (local.set $xb (i32.trunc_f64_s (local.get $xbF)))
                                    (local.set $lvl (f64.promote_f32 (f32.load align=1 (i32.add (local.get $levelPtr) (i32.shl (local.get $idx) (i32.const 2))))))
                                    (local.set $y (local.get $ya))
                                    (loop $yLoop
                                      (local.set $ty0 (f64.sub (f64.mul (f64.convert_i32_s (local.get $y)) (local.get $texelU)) (local.get $halfM)))
                                      (local.set $du (f64.sub (f64.min (local.get $ub) (f64.add (local.get $ty0) (local.get $texelU))) (f64.max (local.get $ua) (local.get $ty0))))
                                      (if (f64.gt (local.get $du) (f64.const 0.0))
                                        (then
                                          (local.set $rowBase (i32.mul (local.get $y) (local.get $wWidth)))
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
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br_if $iLoop (i32.lt_s (local.get $i) (local.get $nx)))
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

  ;; Stamps inland water RGBA & heights across [yStart, yEnd) x [0, width) in one tight loop.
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

    (local $y i32) (local $x i32) (local $t i32) (local $hOff i32)
    (local $tOff i32) (local $bOff i32) (local $alpha i32)
    (local $lvl f32) (local $changed i32)

    (local.set $changed (i32.const 0))
    (local.set $y (local.get $yStart))
    (if (i32.ge_s (local.get $y) (local.get $yEnd)) (then (return (i32.const 0))))

    (loop $yLoop
      (local.set $t (i32.mul (local.get $y) (local.get $width)))
      (local.set $hOff (i32.mul (i32.sub (local.get $y) (local.get $r0)) (local.get $width)))
      (local.set $x (i32.const 0))
      (loop $xLoop
        (local.set $tOff (i32.shl (local.get $t) (i32.const 2)))
        (if (f64.ge (f64.promote_f32 (f32.load (i32.add (local.get $coverPtr) (local.get $tOff)))) (local.get $need))
          (then
            (local.set $bOff (i32.shl (local.get $hOff) (i32.const 2)))
            (local.set $alpha (i32.load8_u (i32.add (local.get $bandAlbedoPtr) (i32.add (local.get $bOff) (i32.const 3)))))
            ;; Preserve coarse sea (alpha === 255 && stamped === 0)
            (if (i32.or (i32.ne (local.get $alpha) (i32.const 255)) (i32.ne (i32.load8_u (i32.add (local.get $stampedPtr) (local.get $t))) (i32.const 0)))
              (then
                (if (i32.ne (local.get $alpha) (i32.const 255))
                  (then
                    (i32.store (i32.add (local.get $bandAlbedoPtr) (local.get $bOff)) (local.get $rgbaPack))
                    (i32.store8 (i32.add (local.get $stampedPtr) (local.get $t)) (i32.const 1))
                    (local.set $changed (i32.const 1))
                  )
                )
                (local.set $lvl (f32.load (i32.add (local.get $levelPtr) (local.get $tOff))))
                (if (f32.lt (local.get $lvl) (f32.load (i32.add (local.get $bandHeightsPtr) (local.get $bOff))))
                  (then
                    (f32.store (i32.add (local.get $bandHeightsPtr) (local.get $bOff)) (local.get $lvl))
                    (local.set $changed (i32.const 1))
                  )
                )
              )
            )
          )
        )
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (local.set $hOff (i32.add (local.get $hOff) (i32.const 1)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br_if $xLoop (i32.lt_s (local.get $x) (local.get $width)))
      )
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br_if $yLoop (i32.lt_s (local.get $y) (local.get $yEnd)))
    )
    (local.get $changed)
  )
)
