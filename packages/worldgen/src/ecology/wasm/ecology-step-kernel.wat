;; Hand-written WAT kernel for synchronous ecology grid column stepping
;; (issue #1339). Strictly <= 4,096 bytes with zero external imports so
;; `new WebAssembly.Module` compiles synchronously on browser main threads,
;; Web Workers, and Node.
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
;;     1024..1279 : linkCons          (u8[256])
;;     1280..1535 : linkRes           (u8[256])
;;     1536..2047 : linkIntakeEff     (u16[256])
;;     2048..2559 : linkEff           (u16[256])
;;   4096+      : Dynamic band buffers passed by byte offset to `stepEcologyBand`:
;;     curPtr   : (bCols + 2) * rows * spCount * 2 bytes (u16, [westHalo, band, eastHalo])
;;     suitPtr  : (bCols + 2) * rows * spCount * 2 bytes (u16, [westHalo, band, eastHalo])
;;     tempPtr  : (bCols + 2) * rows * 2 bytes           (i16, [westHalo, band, eastHalo])
;;     nextPtr  : bCols * rows * spCount * 2 bytes       (u16)
;;     dmgPtr   : bCols * rows * 2 bytes                 (u16)
;;     colSuitPtr : 3 * rows * spCount * 2 bytes         (u16 sliding 3-col dynSuit cache)
(module
  (memory (export "mem") 8 512)

  ;; Exact migration flow from a cell with abundance `$mass` and suitability `$sFrom`
  ;; to an orthogonal neighbour with suitability `$sTo`.
  (func $migFlow (param $mass i32) (param $sFrom i32) (param $sTo i32) (param $mRate i32) (result i32)
    (local $b i32)
    (local.set $b
      (i32.add
        (i32.const 32768)
        (i32.shr_s (i32.sub (local.get $sTo) (local.get $sFrom)) (i32.const 1))
      )
    )
    (if (i32.lt_s (local.get $b) (i32.const 8192))
      (then (local.set $b (i32.const 8192)))
      (else
        (if (i32.gt_s (local.get $b) (i32.const 57344))
          (then (local.set $b (i32.const 57344)))
        )
      )
    )
    (i32.shr_u
      (i32.mul
        (local.get $mass)
        (i32.shr_u (i32.mul (local.get $mRate) (local.get $b)) (i32.const 18))
      )
      (i32.const 16)
    )
  )

  ;; Evaluates one column (`bandCol` in [0, bCols + 1]) of dynamic suitability into `$dstPtr`.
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
    (local $suit i32)
    (local $optT i32)
    (local $dBase i32)
    (local $dNow i32)
    (local $delta i32)
    (local $mag i32)
    (local $tol i32)
    (local $shift i32)
    (local $wetHalf i32)
    (local $wetWide i32)

    (local.set $colOff (i32.mul (local.get $bandCol) (local.get $rows)))
    (local.set $wetHalf (i32.shr_u (local.get $wetBlend) (i32.const 1)))
    (local.set $wetWide (i32.gt_s (local.get $wetBlend) (i32.const 65535)))

    (local.set $row (i32.const 0))
    (loop $rowLoop
      (if (i32.lt_s (local.get $row) (local.get $rows))
        (then
          (local.set $cell (i32.add (local.get $colOff) (local.get $row)))
          (if (local.get $hasTempShift)
            (then
              (local.set $tC
                (i32.load16_s (i32.add (local.get $tempPtr) (i32.shl (local.get $cell) (i32.const 1))))
              )
            )
          )
          (local.set $srcBase
            (i32.add
              (local.get $suitPtr)
              (i32.shl (i32.mul (local.get $cell) (local.get $spCount)) (i32.const 1))
            )
          )
          (local.set $dstBase
            (i32.add
              (local.get $dstPtr)
              (i32.shl (i32.mul (local.get $row) (local.get $spCount)) (i32.const 1))
            )
          )

          (local.set $sp (i32.const 0))
          (loop $spLoop
            (if (i32.lt_s (local.get $sp) (local.get $spCount))
              (then
                (local.set $spByte (i32.shl (local.get $sp) (i32.const 1)))
                (local.set $suit (i32.load16_u (i32.add (local.get $srcBase) (local.get $spByte))))
                (block $nextSp
                  (block $isZero
                    (br_if $isZero (i32.eqz (local.get $suit)))
                    (if (local.get $hasTempShift)
                      (then
                        (local.set $optT (i32.load16_s (i32.add (i32.const 64) (local.get $spByte))))
                        (local.set $dBase (i32.sub (local.get $tC) (local.get $optT)))
                        (if (i32.lt_s (local.get $dBase) (i32.const 0))
                          (then (local.set $dBase (i32.sub (i32.const 0) (local.get $dBase))))
                        )
                        (local.set $dNow
                          (i32.sub
                            (i32.add (local.get $tC) (local.get $seasonTempDelta))
                            (local.get $optT)
                          )
                        )
                        (if (i32.lt_s (local.get $dNow) (i32.const 0))
                          (then (local.set $dNow (i32.sub (i32.const 0) (local.get $dNow))))
                        )
                        (local.set $delta (i32.sub (local.get $dBase) (local.get $dNow)))
                        (if (local.get $delta)
                          (then
                            (local.set $mag (local.get $delta))
                            (if (i32.lt_s (local.get $mag) (i32.const 0))
                              (then (local.set $mag (i32.sub (i32.const 0) (local.get $mag))))
                            )
                            (local.set $tol (i32.load16_u (i32.add (i32.const 128) (local.get $spByte))))
                            (if
                              (i32.or
                                (i32.ge_u (local.get $mag) (i32.const 131072))
                                (i64.ge_u
                                  (i64.mul
                                    (i64.extend_i32_u (local.get $mag))
                                    (i64.extend_i32_u (local.get $tol))
                                  )
                                  (i64.const 131072)
                                )
                              )
                              (then (local.set $shift (i32.const 65535)))
                              (else
                                (local.set $shift
                                  (i32.shr_u (i32.mul (local.get $mag) (local.get $tol)) (i32.const 1))
                                )
                              )
                            )
                            (if (i32.gt_s (local.get $delta) (i32.const 0))
                              (then (local.set $suit (i32.add (local.get $suit) (local.get $shift))))
                              (else (local.set $suit (i32.sub (local.get $suit) (local.get $shift))))
                            )
                          )
                        )
                      )
                    )
                    (br_if $isZero (i32.le_s (local.get $suit) (i32.const 0)))
                    (if (i32.gt_s (local.get $suit) (i32.const 65535))
                      (then (local.set $suit (i32.const 65535)))
                    )
                    (if (local.get $hasWetShift)
                      (then
                        (if (local.get $wetWide)
                          (then
                            (local.set $suit
                              (i32.shr_u
                                (i32.mul (local.get $suit) (local.get $wetHalf))
                                (i32.const 15)
                              )
                            )
                          )
                          (else
                            (local.set $suit
                              (i32.shr_u
                                (i32.mul (local.get $suit) (local.get $wetBlend))
                                (i32.const 16)
                              )
                            )
                          )
                        )
                        (if (i32.gt_s (local.get $suit) (i32.const 65535))
                          (then (local.set $suit (i32.const 65535)))
                        )
                      )
                    )
                    (i32.store16 (i32.add (local.get $dstBase) (local.get $spByte)) (local.get $suit))
                    (br $nextSp)
                  )
                  (i32.store16 (i32.add (local.get $dstBase) (local.get $spByte)) (i32.const 0))
                )
                (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                (br $spLoop)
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
    (local $vW i32)
    (local $vE i32)
    (local $vN i32)
    (local $vS i32)
    (local $sC i32)
    (local $mRate i32)
    (local $val i32)

    (local $l i32)
    (local $cSlot i32)
    (local $rSlot i32)
    (local $cVal i32)
    (local $rVal i32)
    (local $eat i32)
    (local $dmg i32)
    (local $healthQ16 i32)
    (local $mortPool i32)
    (local $gainSp i32)
    (local $clampedCur i32)
    (local $role i32)
    (local $cap i32)
    (local $delta i32)
    (local $headroom i32)
    (local $decay i32)
    (local $stressQ16 i32)
    (local $effMort i32)
    (local $died i32)
    (local $outVal i32)
    (local $clampedPool i32)
    (local $recycle i32)
    (local $heal i32)

    (local.set $hasTempShift (i32.ne (i32.and (local.get $flags) (i32.const 1)) (i32.const 0)))
    (local.set $hasWetShift (i32.ne (i32.and (local.get $flags) (i32.const 2)) (i32.const 0)))
    (local.set $hasDynShift (i32.or (local.get $hasTempShift) (local.get $hasWetShift)))
    (local.set $runBiology (i32.ne (i32.and (local.get $flags) (i32.const 4)) (i32.const 0)))
    (local.set $growthActive (i32.ne (i32.and (local.get $flags) (i32.const 8)) (i32.const 0)))
    (local.set $intakeActive (i32.ne (i32.and (local.get $flags) (i32.const 16)) (i32.const 0)))
    (local.set $mortalityActive (i32.ne (i32.and (local.get $flags) (i32.const 32)) (i32.const 0)))
    (local.set $hasRecyclers (i32.ne (i32.and (local.get $flags) (i32.const 64)) (i32.const 0)))

    (local.set $spStrideBytes (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $colStrideBytes (i32.mul (local.get $rows) (local.get $spStrideBytes)))
    (local.set $maxRow (i32.sub (local.get $rows) (i32.const 1)))

    (if (local.get $hasDynShift)
      (then
        (local.set $pW (local.get $colSuitPtr))
        (local.set $pC (i32.add (local.get $colSuitPtr) (local.get $colStrideBytes)))
        (local.set $pE (i32.add (local.get $pC) (local.get $colStrideBytes)))
        (call $fillColDynSuit
          (i32.const 0) (local.get $pW) (local.get $rows) (local.get $spCount)
          (local.get $suitPtr) (local.get $tempPtr)
          (local.get $seasonTempDelta) (local.get $wetBlend)
          (local.get $hasTempShift) (local.get $hasWetShift)
        )
        (call $fillColDynSuit
          (i32.const 1) (local.get $pC) (local.get $rows) (local.get $spCount)
          (local.get $suitPtr) (local.get $tempPtr)
          (local.get $seasonTempDelta) (local.get $wetBlend)
          (local.get $hasTempShift) (local.get $hasWetShift)
        )
        (call $fillColDynSuit
          (i32.const 2) (local.get $pE) (local.get $rows) (local.get $spCount)
          (local.get $suitPtr) (local.get $tempPtr)
          (local.get $seasonTempDelta) (local.get $wetBlend)
          (local.get $hasTempShift) (local.get $hasWetShift)
        )
      )
      (else
        (local.set $pW (local.get $suitPtr))
        (local.set $pC (i32.add (local.get $suitPtr) (local.get $colStrideBytes)))
        (local.set $pE (i32.add (local.get $pC) (local.get $colStrideBytes)))
      )
    )

    ;; Target columns inside halo band are indices 1 .. bCols (0 is West halo, bCols+1 is East halo).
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
                  (call $fillColDynSuit
                    (i32.add (local.get $colIdx) (i32.const 1))
                    (local.get $pE) (local.get $rows) (local.get $spCount)
                    (local.get $suitPtr) (local.get $tempPtr)
                    (local.get $seasonTempDelta) (local.get $wetBlend)
                    (local.get $hasTempShift) (local.get $hasWetShift)
                  )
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
          (local.set $targetBase
            (i32.add
              (local.get $nextPtr)
              (i32.mul (i32.sub (local.get $colIdx) (i32.const 1)) (local.get $colStrideBytes))
            )
          )
          (local.set $base
            (i32.add
              (local.get $curPtr)
              (i32.mul (local.get $colIdx) (local.get $colStrideBytes))
            )
          )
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

                ;; 1. Migration across 4 orthogonal neighbours.
                (local.set $sp (i32.const 0))
                (loop $migLoop
                  (if (i32.lt_s (local.get $sp) (local.get $spCount))
                    (then
                      (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                      (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                      (local.set $cur (i32.load16_u (i32.add (local.get $base) (local.get $sp2))))
                      (local.set $vW (i32.load16_u (i32.add (local.get $baseW) (local.get $sp2))))
                      (local.set $vE (i32.load16_u (i32.add (local.get $baseE) (local.get $sp2))))
                      (local.set $vN
                        (if (result i32) (local.get $hasN)
                          (then (i32.load16_u (i32.add (local.get $baseN) (local.get $sp2))))
                          (else (i32.const 0))
                        )
                      )
                      (local.set $vS
                        (if (result i32) (local.get $hasS)
                          (then (i32.load16_u (i32.add (local.get $baseS) (local.get $sp2))))
                          (else (i32.const 0))
                        )
                      )

                      (block $migDone
                        (if
                          (i32.eqz
                            (i32.or
                              (i32.or (local.get $cur) (local.get $vW))
                              (i32.or (local.get $vE) (i32.or (local.get $vN) (local.get $vS)))
                            )
                          )
                          (then
                            (i32.store (i32.add (i32.const 448) (local.get $sp4)) (i32.const 0))
                            (i32.store (i32.add (i32.const 576) (local.get $sp4)) (i32.const 0))
                            (br $migDone)
                          )
                        )
                        (local.set $sC (i32.load16_u (i32.add (local.get $pC) (i32.add (local.get $rowOff) (local.get $sp2)))))
                        (i32.store (i32.add (i32.const 576) (local.get $sp4)) (local.get $sC))
                        (local.set $mRate (i32.load16_u (i32.add (i32.const 256) (local.get $sp2))))
                        (if (i32.eqz (local.get $mRate))
                          (then
                            (i32.store (i32.add (i32.const 448) (local.get $sp4)) (local.get $cur))
                            (br $migDone)
                          )
                        )
                        (local.set $val (local.get $cur))

                        (if (i32.or (local.get $cur) (local.get $vW))
                          (then
                            (local.set $cSlot (i32.load16_u (i32.add (local.get $pW) (i32.add (local.get $rowOff) (local.get $sp2)))))
                            (if (local.get $cur)
                              (then
                                (local.set $val
                                  (i32.sub (local.get $val)
                                    (call $migFlow (local.get $cur) (local.get $sC) (local.get $cSlot) (local.get $mRate))
                                  )
                                )
                              )
                            )
                            (if (local.get $vW)
                              (then
                                (local.set $val
                                  (i32.add (local.get $val)
                                    (call $migFlow (local.get $vW) (local.get $cSlot) (local.get $sC) (local.get $mRate))
                                  )
                                )
                              )
                            )
                          )
                        )

                        (if (i32.or (local.get $cur) (local.get $vE))
                          (then
                            (local.set $cSlot (i32.load16_u (i32.add (local.get $pE) (i32.add (local.get $rowOff) (local.get $sp2)))))
                            (if (local.get $cur)
                              (then
                                (local.set $val
                                  (i32.sub (local.get $val)
                                    (call $migFlow (local.get $cur) (local.get $sC) (local.get $cSlot) (local.get $mRate))
                                  )
                                )
                              )
                            )
                            (if (local.get $vE)
                              (then
                                (local.set $val
                                  (i32.add (local.get $val)
                                    (call $migFlow (local.get $vE) (local.get $cSlot) (local.get $sC) (local.get $mRate))
                                  )
                                )
                              )
                            )
                          )
                        )

                        (if (i32.and (local.get $hasN) (i32.ne (i32.or (local.get $cur) (local.get $vN)) (i32.const 0)))
                          (then
                            (local.set $cSlot (i32.load16_u (i32.add (local.get $pC) (i32.add (local.get $rowNOff) (local.get $sp2)))))
                            (if (local.get $cur)
                              (then
                                (local.set $val
                                  (i32.sub (local.get $val)
                                    (call $migFlow (local.get $cur) (local.get $sC) (local.get $cSlot) (local.get $mRate))
                                  )
                                )
                              )
                            )
                            (if (local.get $vN)
                              (then
                                (local.set $val
                                  (i32.add (local.get $val)
                                    (call $migFlow (local.get $vN) (local.get $cSlot) (local.get $sC) (local.get $mRate))
                                  )
                                )
                              )
                            )
                          )
                        )

                        (if (i32.and (local.get $hasS) (i32.ne (i32.or (local.get $cur) (local.get $vS)) (i32.const 0)))
                          (then
                            (local.set $cSlot (i32.load16_u (i32.add (local.get $pC) (i32.add (local.get $rowSOff) (local.get $sp2)))))
                            (if (local.get $cur)
                              (then
                                (local.set $val
                                  (i32.sub (local.get $val)
                                    (call $migFlow (local.get $cur) (local.get $sC) (local.get $cSlot) (local.get $mRate))
                                  )
                                )
                              )
                            )
                            (if (local.get $vS)
                              (then
                                (local.set $val
                                  (i32.add (local.get $val)
                                    (call $migFlow (local.get $vS) (local.get $cSlot) (local.get $sC) (local.get $mRate))
                                  )
                                )
                              )
                            )
                          )
                        )

                        (i32.store (i32.add (i32.const 448) (local.get $sp4)) (local.get $val))
                      )

                      (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                      (br $migLoop)
                    )
                  )
                )

                ;; 2. Either fast clamp (!runBiology) or full trophic/growth/mortality/recycler/damage step.
                (if (i32.eqz (local.get $runBiology))
                  (then
                    (local.set $sp (i32.const 0))
                    (loop $migOnlyLoop
                      (if (i32.lt_s (local.get $sp) (local.get $spCount))
                        (then
                          (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                          (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                          (local.set $val (i32.load (i32.add (i32.const 448) (local.get $sp4))))
                          (if (i32.le_s (local.get $val) (i32.const 0))
                            (then (local.set $val (i32.const 0)))
                            (else
                              (if (i32.gt_s (local.get $val) (i32.const 65535))
                                (then (local.set $val (i32.const 65535)))
                              )
                            )
                          )
                          (i32.store16 (i32.add (local.get $targetBase) (local.get $sp2)) (local.get $val))
                          (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                          (br $migOnlyLoop)
                        )
                      )
                    )
                  )
                  (else
                    (local.set $dmg
                      (i32.load16_u (i32.add (local.get $dmgPtr) (i32.shl (local.get $targetCell) (i32.const 1))))
                    )
                    (local.set $healthQ16 (i32.sub (i32.const 65535) (local.get $dmg)))

                    (local.set $sp (i32.const 0))
                    (loop $zeroGL
                      (if (i32.lt_s (local.get $sp) (local.get $spCount))
                        (then
                          (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                          (i32.store (i32.add (i32.const 704) (local.get $sp4)) (i32.const 0))
                          (i32.store (i32.add (i32.const 832) (local.get $sp4)) (i32.const 0))
                          (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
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
                                  (if (i32.gt_s (local.get $cVal) (i32.const 65535))
                                    (then (local.set $cVal (i32.const 65535)))
                                  )
                                  (if (i32.gt_s (local.get $rVal) (i32.const 65535))
                                    (then (local.set $rVal (i32.const 65535)))
                                  )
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
                                          (i32.shr_u
                                            (i32.mul (local.get $eat) (i32.load16_u (i32.add (i32.const 2048) (local.get $sp2))))
                                            (i32.const 16)
                                          )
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
                    (loop $bioLoop
                      (if (i32.lt_s (local.get $sp) (local.get $spCount))
                        (then
                          (local.set $sp2 (i32.shl (local.get $sp) (i32.const 1)))
                          (local.set $sp4 (i32.shl (local.get $sp) (i32.const 2)))
                          (local.set $cur (i32.load (i32.add (i32.const 448) (local.get $sp4))))
                          (local.set $gainSp (i32.load (i32.add (i32.const 704) (local.get $sp4))))
                          (if (i32.and (i32.le_s (local.get $cur) (i32.const 0)) (i32.eqz (local.get $gainSp)))
                            (then
                              (i32.store16 (i32.add (local.get $targetBase) (local.get $sp2)) (i32.const 0))
                            )
                            (else
                              (local.set $clampedCur
                                (if (result i32) (i32.gt_s (local.get $cur) (i32.const 65535))
                                  (then (i32.const 65535))
                                  (else
                                    (if (result i32) (i32.lt_s (local.get $cur) (i32.const 0))
                                      (then (i32.const 0))
                                      (else (local.get $cur))
                                    )
                                  )
                                )
                              )
                              (local.set $sC (i32.load (i32.add (i32.const 576) (local.get $sp4))))
                              (local.set $role (i32.load8_u (local.get $sp)))
                              (local.set $cap
                                (i32.shr_u
                                  (i32.mul
                                    (i32.shr_u
                                      (i32.mul (local.get $sC) (i32.load16_u (i32.add (i32.const 192) (local.get $sp2))))
                                      (i32.const 16)
                                    )
                                    (local.get $healthQ16)
                                  )
                                  (i32.const 16)
                                )
                              )
                              (local.set $delta
                                (i32.sub (local.get $gainSp) (i32.load (i32.add (i32.const 832) (local.get $sp4))))
                              )
                              (if (i32.lt_s (local.get $delta) (i32.sub (i32.const 0) (local.get $clampedCur)))
                                (then (local.set $delta (i32.sub (i32.const 0) (local.get $clampedCur))))
                              )

                              (if
                                (i32.and
                                  (i32.or (i32.eq (local.get $role) (i32.const 0)) (i32.eq (local.get $role) (i32.const 7)))
                                  (i32.ne (local.get $growthActive) (i32.const 0))
                                )
                                (then
                                  (if (i32.and (i32.lt_s (local.get $clampedCur) (local.get $cap)) (i32.gt_s (local.get $cap) (i32.const 0)))
                                    (then
                                      (local.set $headroom
                                        (i32.div_u
                                          (i32.shl (i32.sub (local.get $cap) (local.get $clampedCur)) (i32.const 16))
                                          (local.get $cap)
                                        )
                                      )
                                      (local.set $delta
                                        (i32.add
                                          (local.get $delta)
                                          (i32.shr_u
                                            (i32.mul
                                              (i32.shr_u
                                                (i32.mul (local.get $clampedCur) (i32.load16_u (i32.add (i32.const 320) (local.get $sp2))))
                                                (i32.const 16)
                                              )
                                              (local.get $headroom)
                                            )
                                            (i32.const 16)
                                          )
                                        )
                                      )
                                    )
                                    (else
                                      (if (i32.gt_s (local.get $clampedCur) (local.get $cap))
                                        (then
                                          (local.set $decay
                                            (i32.shr_u
                                              (i32.mul (i32.sub (local.get $clampedCur) (local.get $cap)) (i32.const 12288))
                                              (i32.const 16)
                                            )
                                          )
                                          (local.set $delta (i32.sub (local.get $delta) (local.get $decay)))
                                          (local.set $mortPool (i32.add (local.get $mortPool) (local.get $decay)))
                                        )
                                      )
                                    )
                                  )
                                )
                                (else
                                  (if (i32.gt_s (local.get $clampedCur) (local.get $cap))
                                    (then
                                      (local.set $decay
                                        (i32.shr_u
                                          (i32.mul (i32.sub (local.get $clampedCur) (local.get $cap)) (i32.const 6144))
                                          (i32.const 16)
                                        )
                                      )
                                      (local.set $delta (i32.sub (local.get $delta) (local.get $decay)))
                                      (local.set $mortPool (i32.add (local.get $mortPool) (local.get $decay)))
                                    )
                                  )
                                )
                              )

                              (if (i32.and (i32.ne (local.get $mortalityActive) (i32.const 0)) (i32.gt_s (local.get $clampedCur) (i32.const 0)))
                                (then
                                  ;; stressQ16 = 65536 + (65535 - suit) in [65536, 131071], always > 65535.
                                  (local.set $stressQ16
                                    (i32.add (i32.const 65536) (i32.sub (i32.const 65535) (local.get $sC)))
                                  )
                                  (local.set $effMort
                                    (i32.shr_u
                                      (i32.mul
                                        (i32.load16_u (i32.add (i32.const 384) (local.get $sp2)))
                                        (i32.shr_u (local.get $stressQ16) (i32.const 1))
                                      )
                                      (i32.const 15)
                                    )
                                  )
                                  (if (i32.gt_s (local.get $effMort) (i32.const 65535))
                                    (then (local.set $effMort (i32.const 65535)))
                                  )
                                  (local.set $died
                                    (i32.shr_u (i32.mul (local.get $clampedCur) (local.get $effMort)) (i32.const 16))
                                  )
                                  (local.set $delta (i32.sub (local.get $delta) (local.get $died)))
                                  (local.set $mortPool (i32.add (local.get $mortPool) (local.get $died)))
                                )
                              )

                              (local.set $outVal (i32.add (local.get $clampedCur) (local.get $delta)))
                              (if (i32.le_s (local.get $outVal) (i32.const 0))
                                (then (local.set $outVal (i32.const 0)))
                                (else
                                  (if (i32.gt_s (local.get $outVal) (i32.const 65535))
                                    (then (local.set $outVal (i32.const 65535)))
                                  )
                                )
                              )
                              (i32.store16 (i32.add (local.get $targetBase) (local.get $sp2)) (local.get $outVal))
                            )
                          )

                          (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                          (br $bioLoop)
                        )
                      )
                    )

                    (if
                      (i32.and
                        (i32.ne (local.get $hasRecyclers) (i32.const 0))
                        (i32.and (i32.gt_s (local.get $mortPool) (i32.const 0)) (i32.ne (local.get $intakeActive) (i32.const 0)))
                      )
                      (then
                        (local.set $clampedPool
                          (if (result i32) (i32.gt_s (local.get $mortPool) (i32.const 65535))
                            (then (i32.const 65535))
                            (else (local.get $mortPool))
                          )
                        )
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
                                      (local.set $cap
                                        (i32.shr_u
                                          (i32.mul
                                            (i32.shr_u
                                              (i32.mul
                                                (i32.load (i32.add (i32.const 576) (local.get $sp4)))
                                                (i32.load16_u (i32.add (i32.const 192) (local.get $sp2)))
                                              )
                                              (i32.const 16)
                                            )
                                            (local.get $healthQ16)
                                          )
                                          (i32.const 16)
                                        )
                                      )
                                      (if (i32.lt_s (local.get $cur) (local.get $cap))
                                        (then
                                          (local.set $recycle
                                            (i32.shr_u
                                              (i32.mul
                                                (local.get $clampedPool)
                                                (if (result i32) (i32.eq (local.get $role) (i32.const 6))
                                                  (then (i32.const 16384))
                                                  (else (i32.const 12288))
                                                )
                                              )
                                              (i32.const 16)
                                            )
                                          )
                                          (local.set $outVal (i32.add (local.get $cur) (local.get $recycle)))
                                          (if (i32.gt_s (local.get $outVal) (local.get $cap))
                                            (then (local.set $outVal (local.get $cap)))
                                          )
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
                        (local.set $heal
                          (i32.add
                            (i32.shr_u (i32.mul (local.get $dmg) (local.get $damageRecovery)) (i32.const 16))
                            (i32.const 1)
                          )
                        )
                        (i32.store16
                          (i32.add (local.get $dmgPtr) (i32.shl (local.get $targetCell) (i32.const 1)))
                          (if (result i32) (i32.gt_s (local.get $dmg) (local.get $heal))
                            (then (i32.sub (local.get $dmg) (local.get $heal)))
                            (else (i32.const 0))
                          )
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
