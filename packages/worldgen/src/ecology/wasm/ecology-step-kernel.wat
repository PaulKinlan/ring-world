;; Hand-written v128 SIMD WAT kernel for synchronous ecology grid column stepping
;; (issue #1339, Wave 45-D #5886). Strictly <= 4,096 bytes with zero external imports so
;; `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
;; and Node with bit-exact integer parity vs pure-TS `stepEcologyColsTs`.
;;
;; Linear memory layout:
;;   0..4095    : Fixed per-step species & trophic-link tables + per-cell scratch:
;;     0..31    : roleIds             (u8[32])
;;     64..127  : optTempTenths       (i16[32])
;;     128..191 : invTempTolQ16       (u16[32])
;;     192..255 : carryingScaleQ16    (u16[32])
;;     256..319 : scratchMigRate      (u16[32])
;;     320..383 : scratchEffGrowth    (u16[32])
;;     384..447 : scratchBaseMort     (u16[32])
;;     448..575 : scratchMigrated     (i32[32])
;;     576..703 : scratchDynSuit      (i32[32])
;;     704..831 : scratchGain         (i32[32])
;;     832..959 : scratchLoss         (i32[32])
;;     960..1023: SIMD lane tail/headroom scratch
;;     1024..1279 : linkCons          (u8[256])
;;     1280..1535 : linkRes           (u8[256])
;;     1536..2047 : linkIntakeEff     (u16[256])
;;     2048..2559 : linkEff           (u16[256])
;;   4096+      : Dynamic band buffers passed by byte offset to `stepEcologyBand`.
(module
  (memory (export "mem") 8 512)

  ;; Stores 4 clamped u16 lanes (or `spCount - sp` tail lanes when < 4) from `$vI32` to `$dst`.
  (func $storeU16x4
    (param $dst i32)
    (param $sp i32)
    (param $spCount i32)
    (param $vI32 v128)
    (local $rem i32)
    (local $k i32)
    (local.set $rem (i32.sub (local.get $spCount) (local.get $sp)))
    (if (i32.ge_s (local.get $rem) (i32.const 4))
      (then
        (v128.store64_lane 0 (local.get $dst) (i16x8.narrow_i32x4_u (local.get $vI32) (local.get $vI32)))
      )
      (else
        (v128.store (i32.const 960) (local.get $vI32))
        (local.set $k (i32.const 0))
        (loop $tailStore
          (if (i32.lt_s (local.get $k) (local.get $rem))
            (then
              (i32.store16
                (i32.add (local.get $dst) (i32.shl (local.get $k) (i32.const 1)))
                (i32.load (i32.add (i32.const 960) (i32.shl (local.get $k) (i32.const 2))))
              )
              (local.set $k (i32.add (local.get $k) (i32.const 1)))
              (br $tailStore)
            )
          )
        )
      )
    )
  )

  ;; 4-lane v128 i32x4 bidirectional orthogonal migration net delta: +inFlow - outFlow.
  (func $migFlowPair4
    (param $vCur v128)
    (param $vNbr v128)
    (param $vSC v128)
    (param $vSN v128)
    (param $vMRate v128)
    (result v128)
    (local $vBOut v128)
    (local $vBIn v128)
    (local $vMin v128)
    (local $vMax v128)
    (local $vMid v128)
    (local.set $vMin (i32x4.splat (i32.const 8192)))
    (local.set $vMax (i32x4.splat (i32.const 57344)))
    (local.set $vMid (i32x4.splat (i32.const 32768)))
    (local.set $vBOut
      (i32x4.min_s
        (local.get $vMax)
        (i32x4.max_s
          (local.get $vMin)
          (i32x4.add (local.get $vMid) (i32x4.shr_s (i32x4.sub (local.get $vSN) (local.get $vSC)) (i32.const 1)))
        )
      )
    )
    (local.set $vBIn
      (i32x4.min_s
        (local.get $vMax)
        (i32x4.max_s
          (local.get $vMin)
          (i32x4.add (local.get $vMid) (i32x4.shr_s (i32x4.sub (local.get $vSC) (local.get $vSN)) (i32.const 1)))
        )
      )
    )
    (i32x4.sub
      (i32x4.shr_u
        (i32x4.mul (local.get $vNbr) (i32x4.shr_u (i32x4.mul (local.get $vMRate) (local.get $vBIn)) (i32.const 18)))
        (i32.const 16)
      )
      (i32x4.shr_u
        (i32x4.mul (local.get $vCur) (i32x4.shr_u (i32x4.mul (local.get $vMRate) (local.get $vBOut)) (i32.const 18)))
        (i32.const 16)
      )
    )
  )

  ;; Evaluates one column (`bandCol` in [0, bCols + 1]) of dynamic suitability into `$dstPtr`.
  ;; Runs 4 species/step (`i32x4` + `i64x2.extmul`), handling unaligned tails via `$storeU16x4`.
  (func $fillColDynSuit
    (param $bandCol i32)
    (param $dstPtr i32)
    (param $rows i32)
    (param $spCount i32)
    (param $suitPtr i32)
    (param $tempPtr i32)
    (param $seasonTempDelta i32)
    (param $wetBlend i32)
    (param $hasTempShift i32)
    (param $hasWetShift i32)

    (local $colOff i32)
    (local $row i32)
    (local $cell i32)
    (local $tC i32)
    (local $srcBase i32)
    (local $dstBase i32)
    (local $sp i32)
    (local $spByte i32)
    (local $wetHalf i32)
    (local $wetWide i32)

    (local $vZero v128)
    (local $v65535 v128)
    (local $v131072 v128)
    (local $v64_131072 v128)
    (local $vLaneIdx v128)
    (local $vSpCount v128)
    (local $vWet v128)
    (local $vTC v128)
    (local $vTNow v128)
    (local $vSuit v128)
    (local $vActive v128)
    (local $vOptT v128)
    (local $vDelta v128)
    (local $vMag v128)
    (local $vTol v128)
    (local $vOv v128)
    (local $vShift v128)

    (local.set $colOff (i32.mul (local.get $bandCol) (local.get $rows)))
    (local.set $wetHalf (i32.shr_u (local.get $wetBlend) (i32.const 1)))
    (local.set $wetWide (i32.gt_s (local.get $wetBlend) (i32.const 65535)))

    (local.set $vZero (i32x4.splat (i32.const 0)))
    (local.set $v65535 (i32x4.splat (i32.const 65535)))
    (local.set $v131072 (i32x4.splat (i32.const 131072)))
    (local.set $v64_131072 (i64x2.splat (i64.const 131072)))
    (local.set $vLaneIdx (v128.const i32x4 0 1 2 3))
    (local.set $vSpCount (i32x4.splat (local.get $spCount)))
    (local.set $vWet
      (i32x4.splat (if (result i32) (local.get $wetWide) (then (local.get $wetHalf)) (else (local.get $wetBlend))))
    )

    (local.set $row (i32.const 0))
    (loop $rowLoop
      (if (i32.lt_s (local.get $row) (local.get $rows))
        (then
          (local.set $cell (i32.add (local.get $colOff) (local.get $row)))
          (if (local.get $hasTempShift)
            (then
              (local.set $tC (i32.load16_s (i32.add (local.get $tempPtr) (i32.shl (local.get $cell) (i32.const 1)))))
              (local.set $vTC (i32x4.splat (local.get $tC)))
              (local.set $vTNow (i32x4.splat (i32.add (local.get $tC) (local.get $seasonTempDelta))))
            )
          )
          (local.set $srcBase (i32.add (local.get $suitPtr) (i32.shl (i32.mul (local.get $cell) (local.get $spCount)) (i32.const 1))))
          (local.set $dstBase (i32.add (local.get $dstPtr) (i32.shl (i32.mul (local.get $row) (local.get $spCount)) (i32.const 1))))

          (local.set $sp (i32.const 0))
          (loop $spVecLoop
            (if (i32.lt_s (local.get $sp) (local.get $spCount))
              (then
                (local.set $spByte (i32.shl (local.get $sp) (i32.const 1)))
                (local.set $vSuit (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $srcBase) (local.get $spByte)))))
                (local.set $vActive
                  (v128.and
                    (i32x4.ne (local.get $vSuit) (local.get $vZero))
                    (i32x4.lt_s (i32x4.add (i32x4.splat (local.get $sp)) (local.get $vLaneIdx)) (local.get $vSpCount))
                  )
                )
                (if (v128.any_true (local.get $vActive))
                  (then
                    (if (local.get $hasTempShift)
                      (then
                        (local.set $vOptT (i32x4.extend_low_i16x8_s (v128.load64_zero (i32.add (i32.const 64) (local.get $spByte)))))
                        (local.set $vDelta
                          (i32x4.sub
                            (i32x4.abs (i32x4.sub (local.get $vTC) (local.get $vOptT)))
                            (i32x4.abs (i32x4.sub (local.get $vTNow) (local.get $vOptT)))
                          )
                        )
                        (local.set $vMag (i32x4.abs (local.get $vDelta)))
                        (local.set $vTol (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (i32.const 128) (local.get $spByte)))))
                        (local.set $vOv
                          (v128.or
                            (i32x4.ge_u (local.get $vMag) (local.get $v131072))
                            (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27
                              (i64x2.ge_s (i64x2.extmul_low_i32x4_u (local.get $vMag) (local.get $vTol)) (local.get $v64_131072))
                              (i64x2.ge_s (i64x2.extmul_high_i32x4_u (local.get $vMag) (local.get $vTol)) (local.get $v64_131072))
                            )
                          )
                        )
                        (local.set $vShift
                          (v128.bitselect
                            (local.get $v65535)
                            (i32x4.shr_u (i32x4.mul (local.get $vMag) (local.get $vTol)) (i32.const 1))
                            (local.get $vOv)
                          )
                        )
                        (local.set $vSuit
                          (i32x4.add
                            (local.get $vSuit)
                            (v128.bitselect
                              (local.get $vShift)
                              (i32x4.neg (local.get $vShift))
                              (i32x4.gt_s (local.get $vDelta) (local.get $vZero))
                            )
                          )
                        )
                      )
                    )
                    (local.set $vSuit
                      (v128.and
                        (local.get $vActive)
                        (i32x4.min_s (local.get $v65535) (i32x4.max_s (local.get $vZero) (local.get $vSuit)))
                      )
                    )
                    (if (local.get $hasWetShift)
                      (then
                        (local.set $vSuit
                          (if (result v128) (local.get $wetWide)
                            (then (i32x4.shr_u (i32x4.mul (local.get $vSuit) (local.get $vWet)) (i32.const 15)))
                            (else (i32x4.shr_u (i32x4.mul (local.get $vSuit) (local.get $vWet)) (i32.const 16)))
                          )
                        )
                        (local.set $vSuit (i32x4.min_s (local.get $v65535) (local.get $vSuit)))
                      )
                    )
                    (call $storeU16x4 (i32.add (local.get $dstBase) (local.get $spByte)) (local.get $sp) (local.get $spCount) (local.get $vSuit))
                  )
                  (else
                    (call $storeU16x4 (i32.add (local.get $dstBase) (local.get $spByte)) (local.get $sp) (local.get $spCount) (local.get $vZero))
                  )
                )
                (local.set $sp (i32.add (local.get $sp) (i32.const 4)))
                (br $spVecLoop)
              )
            )
          )

          (local.set $row (i32.add (local.get $row) (i32.const 1)))
          (br $rowLoop)
        )
      )
    )
  )

  ;; Bitmask `$flags`:
  ;;   bit 0 (1)  : hasTempShift
  ;;   bit 1 (2)  : hasWetShift
  ;;   bit 2 (4)  : runBiology
  ;;   bit 3 (8)  : growthActive (growthScale !== 0)
  ;;   bit 4 (16) : intakeActive (intakeScale !== 0)
  ;;   bit 5 (32) : mortalityActive (mortalityScale !== 0)
  ;;   bit 6 (64) : hasRecyclers
  (func (export "stepEcologyBand")
    (param $bCols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $linkCount i32)
    (param $curPtr i32)
    (param $suitPtr i32)
    (param $tempPtr i32)
    (param $nextPtr i32)
    (param $dmgPtr i32)
    (param $colSuitPtr i32)
    (param $seasonTempDelta i32)
    (param $wetBlend i32)
    (param $damageRecovery i32)
    (param $flags i32)

    (local $hasTempShift i32)
    (local $hasWetShift i32)
    (local $hasDynShift i32)
    (local $runBiology i32)
    (local $growthActive i32)
    (local $intakeActive i32)
    (local $mortalityActive i32)
    (local $hasRecyclers i32)

    (local $spStrideBytes i32)
    (local $colStrideBytes i32)
    (local $maxRow i32)
    (local $pW i32)
    (local $pC i32)
    (local $pE i32)
    (local $prevW i32)

    (local $colIdx i32)
    (local $row i32)
    (local $hasN i32)
    (local $hasS i32)
    (local $rowOff i32)
    (local $rowNOff i32)
    (local $rowSOff i32)
    (local $base i32)
    (local $baseW i32)
    (local $baseE i32)
    (local $baseN i32)
    (local $baseS i32)
    (local $targetCell i32)
    (local $targetBase i32)

    (local $sp i32)
    (local $sp2 i32)
    (local $sp4 i32)
    (local $cur i32)
    (local $l i32)
    (local $cSlot i32)
    (local $rSlot i32)
    (local $cVal i32)
    (local $rVal i32)
    (local $eat i32)
    (local $dmg i32)
    (local $healthQ16 i32)
    (local $mortPool i32)
    (local $role i32)
    (local $cap i32)
    (local $outVal i32)
    (local $clampedPool i32)
    (local $recycle i32)
    (local $heal i32)

    (local $vZero v128)
    (local $v65535 v128)
    (local $v131071 v128)
    (local $v6144 v128)
    (local $v12288 v128)
    (local $v7 v128)
    (local $vLaneIdx v128)
    (local $vSpCount v128)
    (local $vLaneMask v128)
    (local $vGrowthMask v128)
    (local $vHealth v128)
    (local $vCur4 v128)
    (local $vW4 v128)
    (local $vE4 v128)
    (local $vN4 v128)
    (local $vS4 v128)
    (local $vSC4 v128)
    (local $vMRate4 v128)
    (local $vVal4 v128)
    (local $vGain4 v128)
    (local $vLoss4 v128)
    (local $vClampCur4 v128)
    (local $vCap4 v128)
    (local $vDelta4 v128)
    (local $vRole4 v128)
    (local $vIsProd4 v128)
    (local $vNeedHead4 v128)
    (local $vDecay4 v128)
    (local $vMort4 v128)
    (local $vEffMort4 v128)
    (local $vDied4 v128)
    (local $vActive4 v128)
    (local $headMask i32)
    (local $lane i32)
    (local $lane4 i32)
    (local $lCap i32)
    (local $lCur i32)

    (local.set $hasTempShift (i32.ne (i32.and (local.get $flags) (i32.const 1)) (i32.const 0)))
    (local.set $hasWetShift (i32.ne (i32.and (local.get $flags) (i32.const 2)) (i32.const 0)))
    (local.set $hasDynShift (i32.or (local.get $hasTempShift) (local.get $hasWetShift)))
    (local.set $runBiology (i32.ne (i32.and (local.get $flags) (i32.const 4)) (i32.const 0)))
    (local.set $growthActive (i32.ne (i32.and (local.get $flags) (i32.const 8)) (i32.const 0)))
    (local.set $intakeActive (i32.ne (i32.and (local.get $flags) (i32.const 16)) (i32.const 0)))
    (local.set $mortalityActive (i32.ne (i32.and (local.get $flags) (i32.const 32)) (i32.const 0)))
    (local.set $hasRecyclers (i32.ne (i32.and (local.get $flags) (i32.const 64)) (i32.const 0)))

    (local.set $vZero (i32x4.splat (i32.const 0)))
    (local.set $v65535 (i32x4.splat (i32.const 65535)))
    (local.set $v131071 (i32x4.splat (i32.const 131071)))
    (local.set $v6144 (i32x4.splat (i32.const 6144)))
    (local.set $v12288 (i32x4.splat (i32.const 12288)))
    (local.set $v7 (i32x4.splat (i32.const 7)))
    (local.set $vLaneIdx (v128.const i32x4 0 1 2 3))
    (local.set $vSpCount (i32x4.splat (local.get $spCount)))
    (local.set $vGrowthMask
      (i32x4.splat (if (result i32) (local.get $growthActive) (then (i32.const -1)) (else (i32.const 0))))
    )

    (local.set $spStrideBytes (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $colStrideBytes (i32.mul (local.get $rows) (local.get $spStrideBytes)))
    (local.set $maxRow (i32.sub (local.get $rows) (i32.const 1)))

    (if (local.get $hasDynShift)
      (then
        (local.set $pW (local.get $colSuitPtr))
        (local.set $pC (i32.add (local.get $colSuitPtr) (local.get $colStrideBytes)))
        (local.set $pE (i32.add (local.get $pC) (local.get $colStrideBytes)))
        (call $fillColDynSuit (i32.const 0) (local.get $pW) (local.get $rows) (local.get $spCount) (local.get $suitPtr) (local.get $tempPtr) (local.get $seasonTempDelta) (local.get $wetBlend) (local.get $hasTempShift) (local.get $hasWetShift))
        (call $fillColDynSuit (i32.const 1) (local.get $pC) (local.get $rows) (local.get $spCount) (local.get $suitPtr) (local.get $tempPtr) (local.get $seasonTempDelta) (local.get $wetBlend) (local.get $hasTempShift) (local.get $hasWetShift))
        (call $fillColDynSuit (i32.const 2) (local.get $pE) (local.get $rows) (local.get $spCount) (local.get $suitPtr) (local.get $tempPtr) (local.get $seasonTempDelta) (local.get $wetBlend) (local.get $hasTempShift) (local.get $hasWetShift))
      )
      (else
        (local.set $pW (local.get $suitPtr))
        (local.set $pC (i32.add (local.get $suitPtr) (local.get $colStrideBytes)))
        (local.set $pE (i32.add (local.get $pC) (local.get $colStrideBytes)))
      )
    )

    (local.set $colIdx (i32.const 1))
    (loop $colLoop
      (if (i32.le_s (local.get $colIdx) (local.get $bCols))
        (then
          (if (i32.gt_s (local.get $colIdx) (i32.const 1))
            (then
              (if (local.get $hasDynShift)
                (then
                  (local.set $prevW (local.get $pW))
                  (local.set $pW (local.get $pC))
                  (local.set $pC (local.get $pE))
                  (local.set $pE (local.get $prevW))
                  (call $fillColDynSuit (i32.add (local.get $colIdx) (i32.const 1)) (local.get $pE) (local.get $rows) (local.get $spCount) (local.get $suitPtr) (local.get $tempPtr) (local.get $seasonTempDelta) (local.get $wetBlend) (local.get $hasTempShift) (local.get $hasWetShift))
                )
                (else
                  (local.set $pW (local.get $pC))
                  (local.set $pC (local.get $pE))
                  (local.set $pE (i32.add (local.get $pE) (local.get $colStrideBytes)))
                )
              )
            )
          )

          (local.set $targetCell (i32.mul (i32.sub (local.get $colIdx) (i32.const 1)) (local.get $rows)))
          (local.set $targetBase (i32.add (local.get $nextPtr) (i32.mul (i32.sub (local.get $colIdx) (i32.const 1)) (local.get $colStrideBytes))))
          (local.set $base (i32.add (local.get $curPtr) (i32.mul (local.get $colIdx) (local.get $colStrideBytes))))
          (local.set $rowOff (i32.const 0))

          (local.set $row (i32.const 0))
          (loop $cellRowLoop
            (if (i32.lt_s (local.get $row) (local.get $rows))
              (then
                (local.set $hasN (i32.gt_s (local.get $row) (i32.const 0)))
                (local.set $hasS (i32.lt_s (local.get $row) (local.get $maxRow)))
                (local.set $rowNOff (i32.sub (local.get $rowOff) (local.get $spStrideBytes)))
                (local.set $rowSOff (i32.add (local.get $rowOff) (local.get $spStrideBytes)))
                (local.set $baseW (i32.sub (local.get $base) (local.get $colStrideBytes)))
                (local.set $baseE (i32.add (local.get $base) (local.get $colStrideBytes)))
                (local.set $baseN (i32.sub (local.get $base) (local.get $spStrideBytes)))
                (local.set $baseS (i32.add (local.get $base) (local.get $spStrideBytes)))

                ;; 1. Vectorized 4-species v128 migration (valid lane mask handles any tail < 4).
                (local.set $sp (i32.const 0))
                (loop $migVecLoop
                  (if (i32.lt_s (local.get $sp) (local.get $spCount))
                    (then
                      (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                      (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                      (local.set $vLaneMask (i32x4.lt_s (i32x4.add (i32x4.splat (local.get $sp)) (local.get $vLaneIdx)) (local.get $vSpCount)))
                      (local.set $vCur4 (v128.and (local.get $vLaneMask) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $base) (local.get $sp2))))))
                      (local.set $vW4 (v128.and (local.get $vLaneMask) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $baseW) (local.get $sp2))))))
                      (local.set $vE4 (v128.and (local.get $vLaneMask) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $baseE) (local.get $sp2))))))
                      (local.set $vN4
                        (if (result v128) (local.get $hasN)
                          (then (v128.and (local.get $vLaneMask) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $baseN) (local.get $sp2))))))
                          (else (local.get $vZero))
                        )
                      )
                      (local.set $vS4
                        (if (result v128) (local.get $hasS)
                          (then (v128.and (local.get $vLaneMask) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $baseS) (local.get $sp2))))))
                          (else (local.get $vZero))
                        )
                      )

                      (if
                        (v128.any_true
                          (v128.or
                            (v128.or (local.get $vCur4) (local.get $vW4))
                            (v128.or (local.get $vE4) (v128.or (local.get $vN4) (local.get $vS4)))
                          )
                        )
                        (then
                          (local.set $vSC4
                            (i32x4.extend_low_i16x8_u
                              (v128.load64_zero (i32.add (local.get $pC) (i32.add (local.get $rowOff) (local.get $sp2))))
                            )
                          )
                          (v128.store (i32.add (i32.const 576) (local.get $sp4)) (local.get $vSC4))
                          (local.set $vMRate4 (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (i32.const 256) (local.get $sp2)))))
                          (if (v128.any_true (local.get $vMRate4))
                            (then
                              (local.set $vVal4 (local.get $vCur4))
                              (if (v128.any_true (v128.or (local.get $vCur4) (local.get $vW4)))
                                (then
                                  (local.set $vVal4
                                    (i32x4.add
                                      (local.get $vVal4)
                                      (call $migFlowPair4
                                        (local.get $vCur4) (local.get $vW4) (local.get $vSC4)
                                        (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $pW) (i32.add (local.get $rowOff) (local.get $sp2)))))
                                        (local.get $vMRate4)
                                      )
                                    )
                                  )
                                )
                              )
                              (if (v128.any_true (v128.or (local.get $vCur4) (local.get $vE4)))
                                (then
                                  (local.set $vVal4
                                    (i32x4.add
                                      (local.get $vVal4)
                                      (call $migFlowPair4
                                        (local.get $vCur4) (local.get $vE4) (local.get $vSC4)
                                        (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $pE) (i32.add (local.get $rowOff) (local.get $sp2)))))
                                        (local.get $vMRate4)
                                      )
                                    )
                                  )
                                )
                              )
                              (if (i32.and (local.get $hasN) (v128.any_true (v128.or (local.get $vCur4) (local.get $vN4))))
                                (then
                                  (local.set $vVal4
                                    (i32x4.add
                                      (local.get $vVal4)
                                      (call $migFlowPair4
                                        (local.get $vCur4) (local.get $vN4) (local.get $vSC4)
                                        (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $pC) (i32.add (local.get $rowNOff) (local.get $sp2)))))
                                        (local.get $vMRate4)
                                      )
                                    )
                                  )
                                )
                              )
                              (if (i32.and (local.get $hasS) (v128.any_true (v128.or (local.get $vCur4) (local.get $vS4))))
                                (then
                                  (local.set $vVal4
                                    (i32x4.add
                                      (local.get $vVal4)
                                      (call $migFlowPair4
                                        (local.get $vCur4) (local.get $vS4) (local.get $vSC4)
                                        (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (local.get $pC) (i32.add (local.get $rowSOff) (local.get $sp2)))))
                                        (local.get $vMRate4)
                                      )
                                    )
                                  )
                                )
                              )
                              (v128.store (i32.add (i32.const 448) (local.get $sp4)) (v128.and (local.get $vLaneMask) (local.get $vVal4)))
                            )
                            (else
                              (v128.store (i32.add (i32.const 448) (local.get $sp4)) (local.get $vCur4))
                            )
                          )
                        )
                        (else
                          (v128.store (i32.add (i32.const 448) (local.get $sp4)) (local.get $vZero))
                          (v128.store (i32.add (i32.const 576) (local.get $sp4)) (local.get $vZero))
                        )
                      )
                      (local.set $sp (i32.add (local.get $sp) (i32.const 4)))
                      (br $migVecLoop)
                    )
                  )
                )

                ;; 2. Either vectorized !runBiology clamp or full trophic/biology SIMD step.
                (if (i32.eqz (local.get $runBiology))
                  (then
                    (local.set $sp (i32.const 0))
                    (loop $migOnlyVec
                      (if (i32.lt_s (local.get $sp) (local.get $spCount))
                        (then
                          (call $storeU16x4
                            (i32.add (local.get $targetBase) (i32.shl (local.get $sp) (i32.const 1)))
                            (local.get $sp)
                            (local.get $spCount)
                            (i32x4.min_s (local.get $v65535) (i32x4.max_s (local.get $vZero) (v128.load (i32.add (i32.const 448) (i32.shl (local.get $sp) (i32.const 2))))))
                          )
                          (local.set $sp (i32.add (local.get $sp) (i32.const 4)))
                          (br $migOnlyVec)
                        )
                      )
                    )
                  )
                  (else
                    (local.set $dmg (i32.load16_u (i32.add (local.get $dmgPtr) (i32.shl (local.get $targetCell) (i32.const 1)))))
                    (local.set $healthQ16 (i32.sub (i32.const 65535) (local.get $dmg)))
                    (local.set $vHealth (i32x4.splat (local.get $healthQ16)))

                    ;; Fast v128 zeroing of scratchGain[0..spCount) & scratchLoss[0..spCount).
                    (local.set $sp4 (i32.const 0))
                    (local.set $sp2 (i32.shl (local.get $spCount) (i32.const 2)))
                    (loop $zeroGL
                      (if (i32.lt_s (local.get $sp4) (local.get $sp2))
                        (then
                          (v128.store (i32.add (i32.const 704) (local.get $sp4)) (local.get $vZero))
                          (v128.store (i32.add (i32.const 832) (local.get $sp4)) (local.get $vZero))
                          (local.set $sp4 (i32.add (local.get $sp4) (i32.const 16)))
                          (br $zeroGL)
                        )
                      )
                    )

                    (if (i32.and (i32.ne (local.get $intakeActive) (i32.const 0)) (i32.gt_s (local.get $linkCount) (i32.const 0)))
                      (then
                        (local.set $l (i32.const 0))
                        (loop $linkLoop
                          (if (i32.lt_s (local.get $l) (local.get $linkCount))
                            (then
                              (local.set $cSlot (i32.load8_u (i32.add (i32.const 1024) (local.get $l))))
                              (local.set $rSlot (i32.load8_u (i32.add (i32.const 1280) (local.get $l))))
                              (local.set $cVal (i32.load (i32.add (i32.const 448) (i32.shl (local.get $cSlot) (i32.const 2)))))
                              (local.set $rVal (i32.load (i32.add (i32.const 448) (i32.shl (local.get $rSlot) (i32.const 2)))))
                              (if (i32.and (i32.gt_s (local.get $cVal) (i32.const 0)) (i32.gt_s (local.get $rVal) (i32.const 0)))
                                (then
                                  (if (i32.gt_s (local.get $cVal) (i32.const 65535)) (then (local.set $cVal (i32.const 65535))))
                                  (if (i32.gt_s (local.get $rVal) (i32.const 65535)) (then (local.set $rVal (i32.const 65535))))
                                  (local.set $sp2 (i32.shl (local.get $l) (i32.const 1)))
                                  (local.set $eat
                                    (i32.shr_u
                                      (i32.mul
                                        (i32.shr_u (i32.mul (local.get $cVal) (local.get $rVal)) (i32.const 16))
                                        (i32.load16_u (i32.add (i32.const 1536) (local.get $sp2)))
                                      )
                                      (i32.const 16)
                                    )
                                  )
                                  (if (i32.gt_s (local.get $eat) (i32.const 0))
                                    (then
                                      (local.set $sp4 (i32.shl (local.get $rSlot) (i32.const 2)))
                                      (i32.store
                                        (i32.add (i32.const 832) (local.get $sp4))
                                        (i32.add (i32.load (i32.add (i32.const 832) (local.get $sp4))) (local.get $eat))
                                      )
                                      (local.set $sp4 (i32.shl (local.get $cSlot) (i32.const 2)))
                                      (i32.store
                                        (i32.add (i32.const 704) (local.get $sp4))
                                        (i32.add
                                          (i32.load (i32.add (i32.const 704) (local.get $sp4)))
                                          (i32.shr_u (i32.mul (local.get $eat) (i32.load16_u (i32.add (i32.const 2048) (local.get $sp2)))) (i32.const 16))
                                        )
                                      )
                                    )
                                  )
                                )
                              )
                              (local.set $l (i32.add (local.get $l) (i32.const 1)))
                              (br $linkLoop)
                            )
                          )
                        )
                      )
                    )

                    (local.set $mortPool (i32.const 0))
                    (local.set $sp (i32.const 0))
                    ;; 4-wide SIMD biology loop across [0, spCount), tail-safe via lane mask.
                    (loop $bioVecLoop
                      (if (i32.lt_s (local.get $sp) (local.get $spCount))
                        (then
                          (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                          (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                          (local.set $vLaneMask (i32x4.lt_s (i32x4.add (i32x4.splat (local.get $sp)) (local.get $vLaneIdx)) (local.get $vSpCount)))
                          (local.set $vCur4 (v128.and (local.get $vLaneMask) (v128.load (i32.add (i32.const 448) (local.get $sp4)))))
                          (local.set $vGain4 (v128.and (local.get $vLaneMask) (v128.load (i32.add (i32.const 704) (local.get $sp4)))))
                          (local.set $vActive4 (v128.or (i32x4.gt_s (local.get $vCur4) (local.get $vZero)) (i32x4.ne (local.get $vGain4) (local.get $vZero))))
                          (if (v128.any_true (local.get $vActive4))
                            (then
                              (local.set $vClampCur4 (i32x4.min_s (local.get $v65535) (i32x4.max_s (local.get $vZero) (local.get $vCur4))))
                              (local.set $vSC4 (v128.load (i32.add (i32.const 576) (local.get $sp4))))
                              (local.set $vCap4
                                (i32x4.shr_u
                                  (i32x4.mul
                                    (i32x4.shr_u
                                      (i32x4.mul (local.get $vSC4) (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (i32.const 192) (local.get $sp2)))))
                                      (i32.const 16)
                                    )
                                    (local.get $vHealth)
                                  )
                                  (i32.const 16)
                                )
                              )
                              (local.set $vLoss4 (v128.load (i32.add (i32.const 832) (local.get $sp4))))
                              (local.set $vDelta4
                                (i32x4.max_s (i32x4.sub (local.get $vGain4) (local.get $vLoss4)) (i32x4.neg (local.get $vClampCur4)))
                              )
                              (local.set $vRole4 (i32x4.extend_low_i16x8_u (i16x8.extend_low_i8x16_u (v128.load32_zero (local.get $sp)))))
                              (local.set $vIsProd4
                                (v128.and
                                  (local.get $vGrowthMask)
                                  (v128.or (i32x4.eq (local.get $vRole4) (local.get $vZero)) (i32x4.eq (local.get $vRole4) (local.get $v7)))
                                )
                              )
                              (local.set $vNeedHead4
                                (v128.and
                                  (local.get $vIsProd4)
                                  (v128.and (i32x4.lt_s (local.get $vClampCur4) (local.get $vCap4)) (i32x4.gt_s (local.get $vCap4) (local.get $vZero)))
                                )
                              )
                              (if (i32.ne (local.tee $headMask (i32x4.bitmask (local.get $vNeedHead4))) (i32.const 0))
                                (then
                                  (v128.store (i32.const 960) (local.get $vDelta4))
                                  (v128.store (i32.const 976)
                                    (i32x4.shr_u
                                      (i32x4.mul
                                        (local.get $vClampCur4)
                                        (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (i32.const 320) (local.get $sp2))))
                                      )
                                      (i32.const 16)
                                    )
                                  )
                                  (v128.store (i32.const 992) (local.get $vCap4))
                                  (v128.store (i32.const 1008) (local.get $vClampCur4))
                                  (local.set $lane (i32.const 0))
                                  (loop $hLaneLoop
                                    (if (i32.and (local.get $headMask) (i32.shl (i32.const 1) (local.get $lane)))
                                      (then
                                        (local.set $lane4 (i32.shl (local.get $lane) (i32.const 2)))
                                        (local.set $lCur (i32.load (i32.add (i32.const 1008) (local.get $lane4))))
                                        (local.set $lCap (i32.load (i32.add (i32.const 992) (local.get $lane4))))
                                        (i32.store
                                          (i32.add (i32.const 960) (local.get $lane4))
                                          (i32.add
                                            (i32.load (i32.add (i32.const 960) (local.get $lane4)))
                                            (i32.shr_u
                                              (i32.mul
                                                (i32.load (i32.add (i32.const 976) (local.get $lane4)))
                                                (i32.div_u (i32.shl (i32.sub (local.get $lCap) (local.get $lCur)) (i32.const 16)) (local.get $lCap))
                                              )
                                              (i32.const 16)
                                            )
                                          )
                                        )
                                      )
                                    )
                                    (local.set $lane (i32.add (local.get $lane) (i32.const 1)))
                                    (br_if $hLaneLoop (i32.lt_s (local.get $lane) (i32.const 4)))
                                  )
                                  (local.set $vDelta4 (v128.load (i32.const 960)))
                                )
                              )

                              ;; Over-cap decay (non-producer 6144, producer 12288).
                              (local.set $vDecay4
                                (v128.and
                                  (v128.and (i32x4.gt_s (local.get $vClampCur4) (local.get $vCap4)) (local.get $vActive4))
                                  (i32x4.shr_u
                                    (i32x4.mul
                                      (i32x4.sub (local.get $vClampCur4) (local.get $vCap4))
                                      (v128.bitselect (local.get $v12288) (local.get $v6144) (local.get $vIsProd4))
                                    )
                                    (i32.const 16)
                                  )
                                )
                              )
                              (local.set $vDelta4 (i32x4.sub (local.get $vDelta4) (local.get $vDecay4)))
                              (local.set $vMort4 (local.get $vDecay4))

                              (if (local.get $mortalityActive)
                                (then
                                  (local.set $vEffMort4
                                    (i32x4.min_s
                                      (local.get $v65535)
                                      (i32x4.shr_u
                                        (i32x4.mul
                                          (i32x4.extend_low_i16x8_u (v128.load64_zero (i32.add (i32.const 384) (local.get $sp2))))
                                          (i32x4.shr_u (i32x4.sub (local.get $v131071) (local.get $vSC4)) (i32.const 1))
                                        )
                                        (i32.const 15)
                                      )
                                    )
                                  )
                                  (local.set $vDied4
                                    (v128.and
                                      (i32x4.gt_s (local.get $vClampCur4) (local.get $vZero))
                                      (i32x4.shr_u (i32x4.mul (local.get $vClampCur4) (local.get $vEffMort4)) (i32.const 16))
                                    )
                                  )
                                  (local.set $vDelta4 (i32x4.sub (local.get $vDelta4) (local.get $vDied4)))
                                  (local.set $vMort4 (i32x4.add (local.get $vMort4) (local.get $vDied4)))
                                )
                              )

                              (local.set $mortPool
                                (i32.add
                                  (local.get $mortPool)
                                  (i32.add
                                    (i32.add (i32x4.extract_lane 0 (local.get $vMort4)) (i32x4.extract_lane 1 (local.get $vMort4)))
                                    (i32.add (i32x4.extract_lane 2 (local.get $vMort4)) (i32x4.extract_lane 3 (local.get $vMort4)))
                                  )
                                )
                              )
                              (call $storeU16x4
                                (i32.add (local.get $targetBase) (local.get $sp2))
                                (local.get $sp)
                                (local.get $spCount)
                                (v128.and
                                  (local.get $vActive4)
                                  (i32x4.min_s
                                    (local.get $v65535)
                                    (i32x4.max_s (local.get $vZero) (i32x4.add (local.get $vClampCur4) (local.get $vDelta4)))
                                  )
                                )
                              )
                            )
                            (else
                              (call $storeU16x4 (i32.add (local.get $targetBase) (local.get $sp2)) (local.get $sp) (local.get $spCount) (local.get $vZero))
                            )
                          )
                          (local.set $sp (i32.add (local.get $sp) (i32.const 4)))
                          (br $bioVecLoop)
                        )
                      )
                    )

                    (if (i32.and (i32.ne (local.get $hasRecyclers) (i32.const 0)) (i32.and (i32.gt_s (local.get $mortPool) (i32.const 0)) (i32.ne (local.get $intakeActive) (i32.const 0))))
                      (then
                        (local.set $clampedPool (if (result i32) (i32.gt_s (local.get $mortPool) (i32.const 65535)) (then (i32.const 65535)) (else (local.get $mortPool))))
                        (local.set $sp (i32.const 0))
                        (loop $recLoop
                          (if (i32.lt_s (local.get $sp) (local.get $spCount))
                            (then
                              (local.set $role (i32.load8_u (local.get $sp)))
                              (if (i32.or (i32.eq (local.get $role) (i32.const 4)) (i32.eq (local.get $role) (i32.const 6)))
                                (then
                                  (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                                  (local.set $cur (i32.load16_u (i32.add (local.get $targetBase) (local.get $sp2))))
                                  (if (i32.gt_s (local.get $cur) (i32.const 0))
                                    (then
                                      (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                                      (local.set $cap (i32.shr_u (i32.mul (i32.shr_u (i32.mul (i32.load (i32.add (i32.const 576) (local.get $sp4))) (i32.load16_u (i32.add (i32.const 192) (local.get $sp2)))) (i32.const 16)) (local.get $healthQ16)) (i32.const 16)))
                                      (if (i32.lt_s (local.get $cur) (local.get $cap))
                                        (then
                                          (local.set $recycle (i32.shr_u (i32.mul (local.get $clampedPool) (if (result i32) (i32.eq (local.get $role) (i32.const 6)) (then (i32.const 16384)) (else (i32.const 12288)))) (i32.const 16)))
                                          (local.set $outVal (i32.add (local.get $cur) (local.get $recycle)))
                                          (if (i32.gt_s (local.get $outVal) (local.get $cap)) (then (local.set $outVal (local.get $cap))))
                                          (i32.store16 (i32.add (local.get $targetBase) (local.get $sp2)) (local.get $outVal))
                                        )
                                      )
                                    )
                                  )
                                )
                              )
                              (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                              (br $recLoop)
                            )
                          )
                        )
                      )
                    )

                    (if (i32.and (i32.gt_s (local.get $dmg) (i32.const 0)) (i32.gt_s (local.get $damageRecovery) (i32.const 0)))
                      (then
                        (local.set $heal (i32.add (i32.shr_u (i32.mul (local.get $dmg) (local.get $damageRecovery)) (i32.const 16)) (i32.const 1)))
                        (i32.store16
                          (i32.add (local.get $dmgPtr) (i32.shl (local.get $targetCell) (i32.const 1)))
                          (if (result i32) (i32.gt_s (local.get $dmg) (local.get $heal)) (then (i32.sub (local.get $dmg) (local.get $heal))) (else (i32.const 0)))
                        )
                      )
                    )
                  )
                )

                (local.set $row (i32.add (local.get $row) (i32.const 1)))
                (local.set $targetCell (i32.add (local.get $targetCell) (i32.const 1)))
                (local.set $targetBase (i32.add (local.get $targetBase) (local.get $spStrideBytes)))
                (local.set $base (i32.add (local.get $base) (local.get $spStrideBytes)))
                (local.set $rowOff (i32.add (local.get $rowOff) (local.get $spStrideBytes)))
                (br $cellRowLoop)
              )
            )
          )

          (local.set $colIdx (i32.add (local.get $colIdx) (i32.const 1)))
          (br $colLoop)
        )
      )
    )
  )
)
