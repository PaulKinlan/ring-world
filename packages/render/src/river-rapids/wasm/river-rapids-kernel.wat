;; Zero-import sunlit whitewater river-rapids & braided-delta placement, channel/bank verifier,
;; O'Neill Option B strip exclusion, and warm-frame instance packer for `render/river-rapids` (#736, #3111).
;; Static 2x 64 KiB linear memory pages (131,072 bytes; fixed size, no dynamic resizing).
;;
;; Memory layout (byte offsets, maxCells = 1104, maxInstances = 128):
;;   0..63          cfgI32[16]               : [0]=totalCellsS, [1]=centerCellS, [2]=centerCellU,
;;                                             [3]=seedLo, [4]=bandPairs, [5]=gridRadius
;;   64..191        cfgF64[16]               : [0]=cellSizeM, [1]=circ, [2]=halfWidth, [3]=spawnChance
;;   256..6399      instances[128*12]        (f32, 48 B stride, 6144 B)
;;   6400..10815    candIsWrap[1104]         (i32, 4416 B)
;;   10816..15231   candIU[1104]             (i32, 4416 B)
;;   15232..24063   candAbsS[1104]           (f64, 8832 B)
;;   24064..32895   candAbsU[1104]           (f64, 8832 B)
;;   32896..41727   anchorAbsS[1104]         (f64, 8832 B)
;;   41728..50559   anchorAbsU[1104]         (f64, 8832 B)
;;   50560..85887   anchorStaticF32[1104*8]  (f32, 32 B stride: waterZ, intensity, dirS, dirU, lengthM, widthM, speedMps, phase01)
;;   85888..94719   probeH[1104]             (f64, 8832 B)
;;   94720..103551  probeSp[1104]            (f64, 8832 B)
;;   103552..112383 probeSm[1104]            (f64, 8832 B)
;;   112384..121215 probeUp[1104]            (f64, 8832 B)
;;   121216..130047 probeUm[1104]            (f64, 8832 B)
(module
  (memory (export "mem") 2 2)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (if (f64.eq (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.get $v)
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (local $r f64)
    (local $w f64)
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $a)))
        (i32.or (i32.eqz (call $isFinite (local.get $m))) (f64.eq (local.get $m) (f64.const 0.0))))
      (then (return (f64.div (f64.const 0.0) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $m))) (local.get $m))))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $m)))
        (if (f64.ge (local.get $w) (local.get $m))
          (then (return (f64.const 0.0)))
        )
        (return (local.get $w))
      )
    )
    (if (f64.ge (local.get $r) (local.get $m))
      (then (return (f64.sub (local.get $r) (local.get $m))))
    )
    (local.get $r)
  )

  (func $hashCell (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (local.get $salt)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 0x1p-32))
  )

  (func $isWindowStrip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairsF)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isInWindow (param $circ f64) (param $pairs i32) (param $absSM f64) (result i32)
    (local $pairsF f64)
    (local $sNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circ)) (local.get $circ)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.add (local.get $sNorm) (f64.const 0.015)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.sub (local.get $sNorm) (f64.const 0.015)) (f64.const 1.0)))
  )

  ;; Scans grid cells [-gridRadius..gridRadius]^2, filters O'Neill Option B strips, spawn hash,
  ;; jittered halfWidth bounds, and writes `candCount` candidates into linear memory.
  (func (export "prepRiverRapidsCells") (result i32)
    (local $totalCellsS i32)
    (local $centerCellS i32)
    (local $centerCellU i32)
    (local $seedLo i32)
    (local $bandPairs i32)
    (local $gridRadius i32)
    (local $cellSizeM f64)
    (local $circ f64)
    (local $halfWidth f64)
    (local $spawnChance f64)
    (local $candCount i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $iu i32)
    (local $isWrap i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $jitS f64)
    (local $jitU f64)
    (local $absS f64)
    (local $absU f64)
    (local $iOff i32)
    (local $fOff i32)

    (local.set $totalCellsS (i32.load offset=0 (i32.const 0)))
    (local.set $centerCellS (i32.load offset=4 (i32.const 0)))
    (local.set $centerCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $bandPairs (i32.load offset=16 (i32.const 0)))
    (local.set $gridRadius (i32.load offset=20 (i32.const 0)))

    (if
      (i32.or
        (i32.le_s (local.get $totalCellsS) (i32.const 0))
        (i32.or (i32.lt_s (local.get $gridRadius) (i32.const 0)) (i32.gt_s (local.get $gridRadius) (i32.const 16))))
      (then (return (i32.const 0)))
    )

    (local.set $cellSizeM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidth (f64.load offset=80 (i32.const 0)))
    (local.set $spawnChance (f64.load offset=88 (i32.const 0)))

    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $cellSizeM)))
        (i32.or
          (f64.le (local.get $cellSizeM) (f64.const 0.0))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circ)))
            (i32.or
              (f64.le (local.get $circ) (f64.const 0.0))
              (i32.or
                (i32.eqz (call $isFinite (local.get $halfWidth)))
                (i32.or
                  (f64.lt (local.get $halfWidth) (f64.const 0.0))
                  (i32.eqz (call $isFinite (local.get $spawnChance)))))))))
      (then (return (i32.const 0)))
    )

    (local.set $candCount (i32.const 0))
    (local.set $duCell (i32.sub (i32.const 0) (local.get $gridRadius)))
    (loop $Ldu
      (if (i32.le_s (local.get $duCell) (local.get $gridRadius))
        (then
          (local.set $iu (i32.add (local.get $centerCellU) (local.get $duCell)))
          (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $iu)) (f64.const 0.5)) (local.get $cellSizeM)))
          (if (f64.le (f64.abs (local.get $cellCenterU)) (local.get $halfWidth))
            (then
              (local.set $dsCell (i32.sub (i32.const 0) (local.get $gridRadius)))
              (loop $Lds
                (if (i32.le_s (local.get $dsCell) (local.get $gridRadius))
                  (then
                    (block $skipCell
                      (local.set $isWrap
                        (i32.rem_s (i32.add (local.get $centerCellS) (local.get $dsCell)) (local.get $totalCellsS)))
                      (if (i32.lt_s (local.get $isWrap) (i32.const 0))
                        (then (local.set $isWrap (i32.add (local.get $isWrap) (local.get $totalCellsS))))
                      )
                      (local.set $cellCenterS
                        (f64.mul (f64.add (f64.convert_i32_s (local.get $isWrap)) (f64.const 0.5)) (local.get $cellSizeM)))
                      (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                        (then
                          (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $cellCenterS))
                            (then (br $skipCell))
                          )
                        )
                      )
                      (if
                        (f64.gt
                          (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x13579bdf))
                          (local.get $spawnChance))
                        (then (br $skipCell))
                      )
                      (local.set $jitS
                        (f64.mul
                          (f64.mul
                            (f64.sub
                              (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x2468ace0))
                              (f64.const 0.5))
                            (local.get $cellSizeM))
                          (f64.const 0.65)))
                      (local.set $jitU
                        (f64.mul
                          (f64.mul
                            (f64.sub
                              (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x369cf258))
                              (f64.const 0.5))
                            (local.get $cellSizeM))
                          (f64.const 0.65)))
                      (local.set $absS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jitS)) (local.get $circ)))
                      (local.set $absU (f64.add (local.get $cellCenterU) (local.get $jitU)))
                      (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth))
                        (then (br $skipCell))
                      )
                      (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                        (then
                          (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $absS))
                            (then (br $skipCell))
                          )
                        )
                      )
                      (if (i32.ge_s (local.get $candCount) (i32.const 1104))
                        (then (br $skipCell))
                      )
                      (local.set $iOff (i32.mul (local.get $candCount) (i32.const 4)))
                      (local.set $fOff (i32.mul (local.get $candCount) (i32.const 8)))
                      (i32.store offset=6400 (local.get $iOff) (local.get $isWrap))
                      (i32.store offset=10816 (local.get $iOff) (local.get $iu))
                      (f64.store offset=15232 (local.get $fOff) (local.get $absS))
                      (f64.store offset=24064 (local.get $fOff) (local.get $absU))
                      (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                    )
                    (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                    (br $Lds)
                  )
                )
              )
            )
          )
          (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
          (br $Ldu)
        )
      )
    )
    (local.get $candCount)
  )

  ;; Batch-evaluates flanking bank confinement, flow tangent, and anchor attributes across all
  ;; probed candidates, storing compacted anchors cleanly.
  (func (export "evalRiverRapidsCells") (param $candCount i32) (result i32)
    (local $seedLo i32)
    (local $aCount i32)
    (local $c i32)
    (local $iOff i32)
    (local $fOff i32)
    (local $h f64)
    (local $hSp f64)
    (local $hSm f64)
    (local $hUp f64)
    (local $hUm f64)
    (local $maxBankH f64)
    (local $banksS i32)
    (local $banksU i32)
    (local $minNeighborH f64)
    (local $confineU f64)
    (local $confineS f64)
    (local $flowS f64)
    (local $flowU f64)
    (local $fLen f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $isWrap i32)
    (local $iu i32)
    (local $bankContrast f64)
    (local $aFOff i32)
    (local $sOff i32)

    (if (i32.or (i32.le_s (local.get $candCount) (i32.const 0)) (i32.gt_s (local.get $candCount) (i32.const 1104)))
      (then (return (i32.const 0)))
    )

    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $aCount (i32.const 0))
    (local.set $c (i32.const 0))
    (loop $Lcand
      (if (i32.lt_s (local.get $c) (local.get $candCount))
        (then
          (block $nextCand
            (local.set $fOff (i32.mul (local.get $c) (i32.const 8)))
            (local.set $h (f64.load offset=85888 (local.get $fOff)))
            (if
              (i32.or
                (i32.eqz (call $isFinite (local.get $h)))
                (i32.or (f64.lt (local.get $h) (f64.const -4.5)) (f64.gt (local.get $h) (f64.const 1.2))))
              (then (br $nextCand))
            )

            (local.set $hSp (f64.load offset=94720 (local.get $fOff)))
            (local.set $hSm (f64.load offset=103552 (local.get $fOff)))
            (local.set $hUp (f64.load offset=112384 (local.get $fOff)))
            (local.set $hUm (f64.load offset=121216 (local.get $fOff)))
            (if
              (i32.or
                (i32.eqz (call $isFinite (local.get $hSp)))
                (i32.or
                  (i32.eqz (call $isFinite (local.get $hSm)))
                  (i32.or (i32.eqz (call $isFinite (local.get $hUp))) (i32.eqz (call $isFinite (local.get $hUm))))))
              (then (br $nextCand))
            )

            (local.set $maxBankH
              (f64.max
                (f64.max (local.get $hSp) (local.get $hSm))
                (f64.max (local.get $hUp) (local.get $hUm))))
            (if (f64.lt (local.get $maxBankH) (f64.const 1.4)) (then (br $nextCand)))

            (local.set $banksS
              (i32.add
                (f64.ge (local.get $hSp) (f64.const 0.8))
                (f64.ge (local.get $hSm) (f64.const 0.8))))
            (local.set $banksU
              (i32.add
                (f64.ge (local.get $hUp) (f64.const 0.8))
                (f64.ge (local.get $hUm) (f64.const 0.8))))
            (if (i32.lt_s (i32.add (local.get $banksS) (local.get $banksU)) (i32.const 2))
              (then (br $nextCand))
            )

            (local.set $minNeighborH
              (f64.min
                (f64.min (local.get $hSp) (local.get $hSm))
                (f64.min (local.get $hUp) (local.get $hUm))))
            (if (f64.gt (local.get $minNeighborH) (f64.const 2.5)) (then (br $nextCand)))

            (local.set $confineU (f64.sub (f64.add (local.get $hUp) (local.get $hUm)) (f64.mul (f64.const 2.0) (local.get $h))))
            (local.set $confineS (f64.sub (f64.add (local.get $hSp) (local.get $hSm)) (f64.mul (f64.const 2.0) (local.get $h))))
            (if (f64.ge (local.get $confineU) (local.get $confineS))
              (then
                (local.set $flowS (select (f64.const 1.0) (f64.const -1.0) (f64.le (local.get $hSp) (local.get $hSm))))
                (local.set $flowU (call $clamp (f64.mul (f64.sub (local.get $hUm) (local.get $hUp)) (f64.const 0.08)) (f64.const -0.35) (f64.const 0.35)))
              )
              (else
                (local.set $flowS (call $clamp (f64.mul (f64.sub (local.get $hSm) (local.get $hSp)) (f64.const 0.08)) (f64.const -0.35) (f64.const 0.35)))
                (local.set $flowU (select (f64.const 1.0) (f64.const -1.0) (f64.le (local.get $hUp) (local.get $hUm))))
              )
            )
            (local.set $fLen (f64.sqrt (f64.add (f64.mul (local.get $flowS) (local.get $flowS)) (f64.mul (local.get $flowU) (local.get $flowU)))))
            (if (f64.gt (local.get $fLen) (f64.const 1e-4))
              (then
                (local.set $dirS (f64.div (local.get $flowS) (local.get $fLen)))
                (local.set $dirU (f64.div (local.get $flowU) (local.get $fLen)))
              )
              (else
                (local.set $dirS (f64.const 1.0))
                (local.set $dirU (f64.const 0.0))
              )
            )

            (local.set $iOff (i32.mul (local.get $c) (i32.const 4)))
            (local.set $isWrap (i32.load offset=6400 (local.get $iOff)))
            (local.set $iu (i32.load offset=10816 (local.get $iOff)))
            (local.set $bankContrast (call $clamp (f64.div (f64.sub (local.get $maxBankH) (local.get $h)) (f64.const 6.0)) (f64.const 0.35) (f64.const 1.0)))

            (local.set $aFOff (i32.mul (local.get $aCount) (i32.const 8)))
            (local.set $sOff (i32.mul (local.get $aCount) (i32.const 32)))
            (f64.store offset=32896 (local.get $aFOff) (f64.load offset=15232 (local.get $fOff)))
            (f64.store offset=41728 (local.get $aFOff) (f64.load offset=24064 (local.get $fOff)))

            (f32.store offset=50560 (local.get $sOff) (f32.demote_f64 (f64.max (f64.const 0.08) (f64.add (local.get $h) (f64.const 0.14)))))
            (f32.store offset=50564 (local.get $sOff) (f32.demote_f64 (f64.add (f64.const 0.58) (f64.mul (f64.const 0.42) (local.get $bankContrast)))))
            (f32.store offset=50568 (local.get $sOff) (f32.demote_f64 (local.get $dirS)))
            (f32.store offset=50572 (local.get $sOff) (f32.demote_f64 (local.get $dirU)))
            (f32.store offset=50576 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.const 26.0) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x48c1e7a3)) (f64.const 24.0)))))
            (f32.store offset=50580 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.const 9.0) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x5a7e9b2d)) (f64.const 11.0)))))
            (f32.store offset=50584 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.const 2.2) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x6f2d8c41)) (f64.const 2.6)))))
            (f32.store offset=50588 (local.get $sOff)
              (f32.demote_f64 (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x7b3a19e5))))

            (local.set $aCount (i32.add (local.get $aCount) (i32.const 1)))
          )
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br $Lcand)
        )
      )
    )
    (local.get $aCount)
  )

  ;; Tight warm-frame visible-anchor selector & 48 B instance packer.
  (func (export "packRiverRapidsInstances")
    (param $anchorCount i32) (param $maxInstances i32)
    (param $camS f64) (param $camU f64) (param $circ f64) (param $maxDistM f64)
    (result i32)
    (local $maxDistSq f64)
    (local $maxDistMF32 f32)
    (local $half f64)
    (local $hasCirc i32)
    (local $visible i32)
    (local $i i32)
    (local $aOff i32)
    (local $sOff i32)
    (local $oOff i32)
    (local $absS f64)
    (local $ds f64)
    (local $a f64)
    (local $du f64)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.gt_s (local.get $anchorCount) (i32.const 1104)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.le_s (local.get $maxInstances) (i32.const 0)) (i32.gt_s (local.get $maxInstances) (i32.const 128)))
      (then (return (i32.const 0)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $camS)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $camU)))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circ)))
            (i32.or (i32.eqz (call $isFinite (local.get $maxDistM))) (f64.le (local.get $maxDistM) (f64.const 0.0))))))
      (then (return (i32.const 0)))
    )

    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))
    (local.set $maxDistMF32 (f32.demote_f64 (local.get $maxDistM)))
    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $hasCirc (f64.gt (local.get $circ) (f64.const 0.0)))
    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))

    (loop $Lpack
      (if (i32.and (i32.lt_s (local.get $i) (local.get $anchorCount)) (i32.lt_s (local.get $visible) (local.get $maxInstances)))
        (then
          (local.set $aOff (i32.mul (local.get $i) (i32.const 8)))
          (local.set $absS (f64.load offset=32896 (local.get $aOff)))
          (if (local.get $hasCirc)
            (then
              (local.set $a (f64.add (f64.sub (local.get $absS) (local.get $camS)) (local.get $half)))
              (local.set $ds
                (f64.sub
                  (local.get $a)
                  (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $circ))) (local.get $circ))))
              (if (f64.lt (local.get $ds) (f64.const 0.0))
                (then
                  (local.set $ds (f64.add (local.get $ds) (local.get $circ)))
                  (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.const 0.0))))
                )
                (else
                  (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ)))))
                )
              )
              (local.set $ds (f64.sub (local.get $ds) (local.get $half)))
            )
            (else
              (local.set $ds (f64.sub (local.get $absS) (local.get $camS)))
            )
          )
          (local.set $du (f64.sub (f64.load offset=41728 (local.get $aOff)) (local.get $camU)))

          (if (f64.le (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $maxDistSq))
            (then
              (local.set $sOff (i32.mul (local.get $i) (i32.const 32)))
              (local.set $oOff (i32.mul (local.get $visible) (i32.const 48)))

              (f32.store offset=256 (local.get $oOff) (f32.demote_f64 (local.get $ds)))
              (f32.store offset=260 (local.get $oOff) (f32.demote_f64 (local.get $du)))
              (f32.store offset=264 (local.get $oOff) (f32.load offset=50560 (local.get $sOff)))
              (f32.store offset=268 (local.get $oOff) (f32.load offset=50564 (local.get $sOff)))
              (f32.store offset=272 (local.get $oOff) (f32.load offset=50568 (local.get $sOff)))
              (f32.store offset=276 (local.get $oOff) (f32.load offset=50572 (local.get $sOff)))
              (f32.store offset=280 (local.get $oOff) (f32.load offset=50576 (local.get $sOff)))
              (f32.store offset=284 (local.get $oOff) (f32.load offset=50580 (local.get $sOff)))
              (f32.store offset=288 (local.get $oOff) (f32.load offset=50584 (local.get $sOff)))
              (f32.store offset=292 (local.get $oOff) (f32.load offset=50588 (local.get $sOff)))
              (f32.store offset=296 (local.get $oOff) (local.get $maxDistMF32))
              (f32.store offset=300 (local.get $oOff) (f32.const 0.0))
              (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
            )
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $Lpack)
        )
      )
    )
    (local.get $visible)
  )
)
