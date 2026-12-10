;; Zero-import <= 4,096 B WAT/WASM summit cell cache, window-exclusion & instance packing kernel
;; for `BannerCloudsPass` (`packages/render/src/banner-clouds/placement.ts`, Refs #736, #2219, #3111).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..255        f64 cfgF64[32]:
;;                   [0] circM, [1] halfW, [2] cellSize, [3] invC, [4] winEps, [5] pairsF,
;;                   [6] camAbsS, [7] camU, [8] maxDistM, [9] maxDistSq,
;;                   [10] windDirS, [11] windDirU, [12] windSpeedMps, [13] windScaleFactor,
;;                   [14] airFactor, [15] strength, [16] probeStep, [17] minSummitM,
;;                   [18] minProminenceM, [26] uBound, [27] uClampLo, [28] uClampHi
;;   256..319      i32 cfgI32[16]:
;;                   [0] pairCount, [1] maxInstances, [2] camCellI, [3] camCellJ,
;;                   [4] circCells, [5] seedLo, [6] pairs, [7] scanIdx,
;;                   [8] visibleCount, [9] allHits, [10] entryCount, [11] recCount,
;;                   [12] missCount, [13] canBatch (>1 when ring non-self-wrapping & room in cache)
;;   320..4415     i16 offsets[2048] (up to 1024 (di, dj) pairs)
;;   4416..12607   i16 bucketHead[4096] (-1 empty, 0..2047 entry idx)
;;   12608..20799  i32 entryI[2048]
;;   20800..28991  i32 entryJ[2048]
;;   28992..33087  i16 entryVal[2048] (-1 empty cell, 0..367 summit rec idx)
;;   33088..36031  f64 recSPeak[368]
;;   36032..38975  f64 recUPeak[368]
;;   38976..41919  f64 recHPeak[368]
;;   41920..44863  f64 recLength[368]
;;   44864..47807  f64 recHeight[368]
;;   47808..50751  f64 recOpacity[368]
;;   50752..53695  f64 recPhase[368]
;;   53696..56639  f64 recCurl[368]
;;   56640..61247  f32 outPacked[1152] (96 * 12 floats)
;;   61248..61439  i32 missI[48]
;;   61440..61631  i32 missJ[48]
;;   61632..61823  i32 missMode[48] (0=h0 rejected, 1=cross probed)
;;   61824..62207  f64 missS0[48]
;;   62208..62591  f64 missU0[48]
;;   62592..62975  f64 missH0[48]
;;   62976..63359  f64 missHPosS[48]
;;   63360..63743  f64 missHNegS[48]
;;   63744..64127  f64 missHPosU[48]
;;   64128..64511  f64 missHNegU[48]

(module
  (memory (export "mem") 1 1)

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $n)))))
    (if (f64.ge (local.get $r) (local.get $n)) (then (local.set $r (f64.sub (local.get $r) (local.get $n)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $floorMod1 (param $a f64) (result f64)
    (call $floorMod (local.get $a) (f64.const 1.0))
  )

  (func $shortestDeltaS (param $targetS f64) (param $camS f64) (param $circM f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $targetS) (local.get $camS)))
    (local.set $half (f64.mul (local.get $circM) (f64.const 0.5)))
    (f64.sub (call $floorMod (f64.add (local.get $d) (local.get $half)) (local.get $circM)) (local.get $half))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.max (local.get $lo) (f64.min (local.get $hi) (local.get $v)))
  )

  (func $hashCell01 (param $seedLo i32) (param $ci i32) (param $cj i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ci) (i32.const 374761393)))
          (i32.mul (local.get $cj) (i32.const 668265263))
        )
        (local.get $salt)
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 0x1p-32))
  )

  (func $isStrip (param $sNorm f64) (param $pairsF f64) (result i32)
    (if (f64.lt (local.get $pairsF) (f64.const 1.0)) (then (return (i32.const 0))))
    (if (f64.ne (f64.sub (local.get $sNorm) (local.get $sNorm)) (f64.const 0.0)) (then (return (i32.const 0))))
    (f64.ge (call $floorMod1 (f64.mul (call $floorMod1 (local.get $sNorm)) (local.get $pairsF))) (f64.const 0.5))
  )

  (func $isBannerInWindow (param $sPeakM f64) (param $sTipM f64) (result i32)
    (local $pairsF f64)
    (local $invC f64)
    (local $eps f64)
    (local $s1 f64)
    (local $s2 f64)
    (local $sMid f64)
    (local.set $pairsF (f64.load offset=40 (i32.const 0)))
    (if (f64.lt (local.get $pairsF) (f64.const 1.0)) (then (return (i32.const 0))))
    (local.set $invC (f64.load offset=24 (i32.const 0)))
    (local.set $eps (f64.load offset=32 (i32.const 0)))
    (local.set $s1 (call $floorMod1 (f64.mul (local.get $sPeakM) (local.get $invC))))
    (local.set $s2 (call $floorMod1 (f64.mul (local.get $sTipM) (local.get $invC))))
    (local.set $sMid (call $floorMod1 (f64.mul (f64.mul (f64.add (local.get $sPeakM) (local.get $sTipM)) (f64.const 0.5)) (local.get $invC))))
    (if (call $isStrip (local.get $s1) (local.get $pairsF)) (then (return (i32.const 1))))
    (if (call $isStrip (f64.sub (local.get $s1) (local.get $eps)) (local.get $pairsF)) (then (return (i32.const 1))))
    (if (call $isStrip (f64.add (local.get $s1) (local.get $eps)) (local.get $pairsF)) (then (return (i32.const 1))))
    (if (call $isStrip (local.get $sMid) (local.get $pairsF)) (then (return (i32.const 1))))
    (if (call $isStrip (local.get $s2) (local.get $pairsF)) (then (return (i32.const 1))))
    (if (call $isStrip (f64.sub (local.get $s2) (local.get $eps)) (local.get $pairsF)) (then (return (i32.const 1))))
    (call $isStrip (f64.add (local.get $s2) (local.get $eps)) (local.get $pairsF))
  )

  (func $clearCache (export "clearCache")
    (local $p i32)
    (i32.store offset=296 (i32.const 0) (i32.const 0)) ;; entryCount = 0
    (i32.store offset=300 (i32.const 0) (i32.const 0)) ;; recCount = 0
    (local.set $p (i32.const 4416))
    (loop $clr
      (i64.store (local.get $p) (i64.const -1))
      (local.set $p (i32.add (local.get $p) (i32.const 8)))
      (if (i32.lt_u (local.get $p) (i32.const 12608)) (then (br $clr)))
    )
  )

  (func $hashSlot (param $ci i32) (param $cj i32) (result i32)
    (local $h i32)
    (local.set $h (i32.xor (i32.mul (local.get $ci) (i32.const 0x9e3779b1)) (i32.mul (local.get $cj) (i32.const 0x85ebca6b))))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (i32.and (local.get $h) (i32.const 4095))
  )

  (func $lookupEntry (param $ci i32) (param $cj i32) (result i32)
    (local $b i32)
    (local $slot i32)
    (local.set $b (call $hashSlot (local.get $ci) (local.get $cj)))
    (loop $probe
      (local.set $slot (i32.load16_s (i32.add (i32.const 4416) (i32.shl (local.get $b) (i32.const 1)))))
      (if (i32.lt_s (local.get $slot) (i32.const 0)) (then (return (i32.const -1))))
      (if
        (i32.and
          (i32.eq (i32.load (i32.add (i32.const 12608) (i32.shl (local.get $slot) (i32.const 2)))) (local.get $ci))
          (i32.eq (i32.load (i32.add (i32.const 20800) (i32.shl (local.get $slot) (i32.const 2)))) (local.get $cj))
        )
        (then (return (local.get $slot)))
      )
      (local.set $b (i32.and (i32.add (local.get $b) (i32.const 1)) (i32.const 4095)))
      (br $probe)
    )
    (i32.const -1)
  )

  (func $insertEntry (param $ci i32) (param $cj i32) (param $val i32)
    (local $ec i32)
    (local $b i32)
    (local $slot i32)
    (local.set $ec (i32.load offset=296 (i32.const 0)))
    (if (i32.ge_s (local.get $ec) (i32.const 2048))
      (then
        (call $clearCache)
        (local.set $ec (i32.const 0))
      )
    )
    (local.set $b (call $hashSlot (local.get $ci) (local.get $cj)))
    (loop $ins
      (local.set $slot (i32.load16_s (i32.add (i32.const 4416) (i32.shl (local.get $b) (i32.const 1)))))
      (if (i32.lt_s (local.get $slot) (i32.const 0))
        (then
          (i32.store16 (i32.add (i32.const 4416) (i32.shl (local.get $b) (i32.const 1))) (local.get $ec))
          (i32.store (i32.add (i32.const 12608) (i32.shl (local.get $ec) (i32.const 2))) (local.get $ci))
          (i32.store (i32.add (i32.const 20800) (i32.shl (local.get $ec) (i32.const 2))) (local.get $cj))
          (i32.store16 (i32.add (i32.const 28992) (i32.shl (local.get $ec) (i32.const 1))) (local.get $val))
          (i32.store offset=296 (i32.const 0) (i32.add (local.get $ec) (i32.const 1)))
          (return)
        )
      )
      (if
        (i32.and
          (i32.eq (i32.load (i32.add (i32.const 12608) (i32.shl (local.get $slot) (i32.const 2)))) (local.get $ci))
          (i32.eq (i32.load (i32.add (i32.const 20800) (i32.shl (local.get $slot) (i32.const 2)))) (local.get $cj))
        )
        (then
          (i32.store16 (i32.add (i32.const 28992) (i32.shl (local.get $slot) (i32.const 1))) (local.get $val))
          (return)
        )
      )
      (local.set $b (i32.and (i32.add (local.get $b) (i32.const 1)) (i32.const 4095)))
      (br $ins)
    )
  )

  (func $tryPackRecord (param $recIdx i32)
    (local $ds f64)
    (local $du f64)
    (local $vc i32)
    (local $off i32)
    (local $recOff i32)
    (local $scaledLen f64)
    (local $finalOpacity f64)
    (local.set $vc (i32.load offset=288 (i32.const 0)))
    (if (i32.ge_s (local.get $vc) (i32.load offset=260 (i32.const 0))) (then (return)))
    (local.set $recOff (i32.shl (local.get $recIdx) (i32.const 3)))
    (local.set $ds
      (call $shortestDeltaS
        (f64.load offset=33088 (local.get $recOff))
        (f64.load offset=48 (i32.const 0))
        (f64.load offset=0 (i32.const 0))
      )
    )
    (local.set $du (f64.sub (f64.load offset=36032 (local.get $recOff)) (f64.load offset=56 (i32.const 0))))
    (if
      (f64.gt
        (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))
        (f64.load offset=72 (i32.const 0))
      )
      (then (return))
    )
    (local.set $off (i32.add (i32.const 56640) (i32.mul (local.get $vc) (i32.const 48))))
    (local.set $scaledLen (f64.mul (f64.load offset=41920 (local.get $recOff)) (f64.load offset=104 (i32.const 0))))
    (local.set $finalOpacity
      (call $clamp
        (f64.mul
          (f64.mul (f64.load offset=47808 (local.get $recOff)) (f64.load offset=112 (i32.const 0)))
          (f64.load offset=120 (i32.const 0))
        )
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f32.store offset=0 (local.get $off) (f32.demote_f64 (local.get $ds)))
    (f32.store offset=4 (local.get $off) (f32.demote_f64 (local.get $du)))
    (f32.store offset=8 (local.get $off) (f32.demote_f64 (f64.sub (f64.load offset=38976 (local.get $recOff)) (f64.const 5.0))))
    (f32.store offset=12 (local.get $off) (f32.demote_f64 (local.get $finalOpacity)))
    (f32.store offset=16 (local.get $off) (f32.demote_f64 (f64.load offset=80 (i32.const 0))))
    (f32.store offset=20 (local.get $off) (f32.demote_f64 (f64.load offset=88 (i32.const 0))))
    (f32.store offset=24 (local.get $off) (f32.demote_f64 (local.get $scaledLen)))
    (f32.store offset=28 (local.get $off) (f32.demote_f64 (f64.load offset=44864 (local.get $recOff))))
    (f32.store offset=32 (local.get $off) (f32.demote_f64 (f64.load offset=96 (i32.const 0))))
    (f32.store offset=36 (local.get $off) (f32.demote_f64 (f64.load offset=50752 (local.get $recOff))))
    (f32.store offset=40 (local.get $off) (f32.demote_f64 (f64.load offset=64 (i32.const 0))))
    (f32.store offset=44 (local.get $off) (f32.demote_f64 (f64.load offset=53696 (local.get $recOff))))
    (i32.store offset=288 (i32.const 0) (i32.add (local.get $vc) (i32.const 1)))
  )

  ;; Scans forward from cfgI32[7] (`scanIdx`), handling warm hits inline while no misses are queued,
  ;; and queueing up to `batchCap` (`<= maxInstances - visibleCount`, max 48) non-window misses.
  (func $scanBatch (result i32)
    (local $idx i32)
    (local $pairCount i32)
    (local $maxInst i32)
    (local $batchCap i32)
    (local $missCount i32)
    (local $di i32)
    (local $dj i32)
    (local $circCells i32)
    (local $wrappedI i32)
    (local $cj i32)
    (local $cellSize f64)
    (local $circM f64)
    (local $cellCenterU f64)
    (local $slot i32)
    (local $val i32)
    (local $s0 f64)
    (local $u0 f64)
    (local $seedLo i32)
    (local $mOff4 i32)
    (local $mOff8 i32)

    (local.set $idx (i32.load offset=284 (i32.const 0)))
    (local.set $pairCount (i32.load offset=256 (i32.const 0)))
    (local.set $maxInst (i32.load offset=260 (i32.const 0)))
    (local.set $batchCap (i32.sub (local.get $maxInst) (i32.load offset=288 (i32.const 0))))
    (if (i32.le_s (local.get $batchCap) (i32.const 0)) (then (return (i32.const 0))))
    (if
      (i32.or
        (i32.eqz (i32.load offset=308 (i32.const 0))) ;; !canBatch
        (i32.or
          (i32.ge_s (i32.load offset=296 (i32.const 0)) (i32.const 1990)) ;; entryCount near cap
          (i32.ge_s (i32.load offset=300 (i32.const 0)) (i32.const 318))  ;; recCount near cap
        )
      )
      (then (local.set $batchCap (i32.const 1)))
      (else
        (if (i32.gt_s (local.get $batchCap) (i32.const 48))
          (then (local.set $batchCap (i32.const 48)))
        )
      )
    )

    (local.set $missCount (i32.const 0))
    (local.set $circCells (i32.load offset=272 (i32.const 0)))
    (local.set $cellSize (f64.load offset=16 (i32.const 0)))
    (local.set $circM (f64.load offset=0 (i32.const 0)))
    (local.set $seedLo (i32.load offset=276 (i32.const 0)))

    (block $done
      (loop $step
        (br_if $done (i32.ge_s (local.get $idx) (local.get $pairCount)))
        (br_if $done (i32.ge_s (i32.load offset=288 (i32.const 0)) (local.get $maxInst)))

        (local.set $di (i32.load16_s (i32.add (i32.const 320) (i32.shl (local.get $idx) (i32.const 2)))))
        (local.set $dj (i32.load16_s (i32.add (i32.const 322) (i32.shl (local.get $idx) (i32.const 2)))))

        (local.set $wrappedI (i32.rem_s (i32.add (i32.load offset=264 (i32.const 0)) (local.get $di)) (local.get $circCells)))
        (if (i32.lt_s (local.get $wrappedI) (i32.const 0))
          (then (local.set $wrappedI (i32.add (local.get $wrappedI) (local.get $circCells))))
        )
        (local.set $cj (i32.add (i32.load offset=268 (i32.const 0)) (local.get $dj)))
        (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $cj)) (f64.const 0.5)) (local.get $cellSize)))

        (if (f64.le (f64.abs (local.get $cellCenterU)) (f64.load offset=208 (i32.const 0)))
          (then
            (local.set $slot (call $lookupEntry (local.get $wrappedI) (local.get $cj)))
            (if (i32.ge_s (local.get $slot) (i32.const 0))
              (then
                ;; Preserve concentric instance order: yield queued misses before processing subsequent hits.
                (br_if $done (i32.gt_s (local.get $missCount) (i32.const 0)))
                (local.set $val (i32.load16_s (i32.add (i32.const 28992) (i32.shl (local.get $slot) (i32.const 1)))))
                (if (i32.ge_s (local.get $val) (i32.const 0))
                  (then (call $tryPackRecord (local.get $val)))
                )
              )
              (else
                (i32.store offset=292 (i32.const 0) (i32.const 0)) ;; allHits = 0
                (local.set $s0
                  (call $floorMod
                    (f64.add
                      (f64.mul (f64.add (f64.convert_i32_s (local.get $wrappedI)) (f64.const 0.5)) (local.get $cellSize))
                      (f64.mul
                        (f64.mul
                          (f64.sub (call $hashCell01 (local.get $seedLo) (local.get $wrappedI) (local.get $cj) (i32.const 17)) (f64.const 0.5))
                          (local.get $cellSize)
                        )
                        (f64.const 0.45)
                      )
                    )
                    (local.get $circM)
                  )
                )
                (local.set $u0
                  (call $clamp
                    (f64.add
                      (local.get $cellCenterU)
                      (f64.mul
                        (f64.mul
                          (f64.sub (call $hashCell01 (local.get $seedLo) (local.get $wrappedI) (local.get $cj) (i32.const 53)) (f64.const 0.5))
                          (local.get $cellSize)
                        )
                        (f64.const 0.45)
                      )
                    )
                    (f64.load offset=216 (i32.const 0))
                    (f64.load offset=224 (i32.const 0))
                  )
                )
                (if
                  (call $isBannerInWindow
                    (local.get $s0)
                    (f64.add (local.get $s0) (f64.mul (f64.load offset=80 (i32.const 0)) (f64.const 240.0)))
                  )
                  (then
                    (call $insertEntry (local.get $wrappedI) (local.get $cj) (i32.const -1))
                  )
                  (else
                    (if (i32.eqz (local.get $missCount))
                      (then
                        (local.set $val (i32.sub (local.get $maxInst) (i32.load offset=288 (i32.const 0))))
                        (if (i32.lt_s (local.get $val) (local.get $batchCap))
                          (then (local.set $batchCap (local.get $val)))
                        )
                      )
                    )
                    (local.set $mOff4 (i32.shl (local.get $missCount) (i32.const 2)))
                    (local.set $mOff8 (i32.shl (local.get $missCount) (i32.const 3)))
                    (i32.store offset=61248 (local.get $mOff4) (local.get $wrappedI))
                    (i32.store offset=61440 (local.get $mOff4) (local.get $cj))
                    (f64.store offset=61824 (local.get $mOff8) (local.get $s0))
                    (f64.store offset=62208 (local.get $mOff8) (local.get $u0))
                    (local.set $missCount (i32.add (local.get $missCount) (i32.const 1)))
                    (if (i32.ge_s (local.get $missCount) (local.get $batchCap))
                      (then
                        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                        (br $done)
                      )
                    )
                  )
                )
              )
            )
          )
        )
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $step)
      )
    )
    (i32.store offset=284 (i32.const 0) (local.get $idx))
    (i32.store offset=304 (i32.const 0) (local.get $missCount))
    (local.get $missCount)
  )

  (func (export "beginScan") (result i32)
    (i32.store offset=284 (i32.const 0) (i32.const 0)) ;; scanIdx = 0
    (i32.store offset=288 (i32.const 0) (i32.const 0)) ;; visibleCount = 0
    (i32.store offset=292 (i32.const 0) (i32.const 1)) ;; allHits = 1
    (i32.store offset=304 (i32.const 0) (i32.const 0)) ;; missCount = 0
    (call $scanBatch)
  )

  (func $evalSingleMiss (param $k i32)
    (local $mOff4 i32)
    (local $mOff8 i32)
    (local $wrappedI i32)
    (local $cj i32)
    (local $s0 f64)
    (local $u0 f64)
    (local $h0 f64)
    (local $hPosS f64)
    (local $hNegS f64)
    (local $hPosU f64)
    (local $hNegU f64)
    (local $sPeak f64)
    (local $uPeak f64)
    (local $hPeak f64)
    (local $circM f64)
    (local $probeStep f64)
    (local $avgNeighbor f64)
    (local $prominence f64)
    (local $seedLo i32)
    (local $randLen f64)
    (local $lengthM f64)
    (local $heightM f64)
    (local $recIdx i32)
    (local $recOff i32)

    (local.set $mOff4 (i32.shl (local.get $k) (i32.const 2)))
    (local.set $mOff8 (i32.shl (local.get $k) (i32.const 3)))
    (local.set $wrappedI (i32.load offset=61248 (local.get $mOff4)))
    (local.set $cj (i32.load offset=61440 (local.get $mOff4)))

    (if (i32.eqz (i32.load offset=61632 (local.get $mOff4)))
      (then
        (call $insertEntry (local.get $wrappedI) (local.get $cj) (i32.const -1))
        (return)
      )
    )

    (local.set $s0 (f64.load offset=61824 (local.get $mOff8)))
    (local.set $u0 (f64.load offset=62208 (local.get $mOff8)))
    (local.set $h0 (f64.load offset=62592 (local.get $mOff8)))
    (local.set $hPosS (f64.load offset=62976 (local.get $mOff8)))
    (local.set $hNegS (f64.load offset=63360 (local.get $mOff8)))
    (local.set $hPosU (f64.load offset=63744 (local.get $mOff8)))
    (local.set $hNegU (f64.load offset=64128 (local.get $mOff8)))
    (local.set $circM (f64.load offset=0 (i32.const 0)))
    (local.set $probeStep (f64.load offset=128 (i32.const 0)))

    (local.set $sPeak (local.get $s0))
    (local.set $uPeak (local.get $u0))
    (local.set $hPeak (local.get $h0))

    (if (f64.gt (local.get $hPosS) (local.get $hPeak))
      (then
        (local.set $hPeak (local.get $hPosS))
        (local.set $sPeak (call $floorMod (f64.add (local.get $s0) (local.get $probeStep)) (local.get $circM)))
        (local.set $uPeak (local.get $u0))
      )
    )
    (if (f64.gt (local.get $hNegS) (local.get $hPeak))
      (then
        (local.set $hPeak (local.get $hNegS))
        (local.set $sPeak (call $floorMod (f64.sub (local.get $s0) (local.get $probeStep)) (local.get $circM)))
        (local.set $uPeak (local.get $u0))
      )
    )
    (if (f64.gt (local.get $hPosU) (local.get $hPeak))
      (then
        (local.set $hPeak (local.get $hPosU))
        (local.set $sPeak (local.get $s0))
        (local.set $uPeak
          (call $clamp
            (f64.add (local.get $u0) (local.get $probeStep))
            (f64.load offset=216 (i32.const 0))
            (f64.load offset=224 (i32.const 0))
          )
        )
      )
    )
    (if (f64.gt (local.get $hNegU) (local.get $hPeak))
      (then
        (local.set $hPeak (local.get $hNegU))
        (local.set $sPeak (local.get $s0))
        (local.set $uPeak
          (call $clamp
            (f64.sub (local.get $u0) (local.get $probeStep))
            (f64.load offset=216 (i32.const 0))
            (f64.load offset=224 (i32.const 0))
          )
        )
      )
    )

    (local.set $avgNeighbor
      (f64.mul
        (f64.add
          (f64.add (f64.add (local.get $hPosS) (local.get $hNegS)) (local.get $hPosU))
          (local.get $hNegU)
        )
        (f64.const 0.25)
      )
    )
    (local.set $prominence (f64.sub (local.get $hPeak) (local.get $avgNeighbor)))

    (if
      (i32.or
        (f64.lt (local.get $hPeak) (f64.load offset=136 (i32.const 0)))
        (f64.lt (local.get $prominence) (f64.load offset=144 (i32.const 0)))
      )
      (then
        (call $insertEntry (local.get $wrappedI) (local.get $cj) (i32.const -1))
        (return)
      )
    )

    (local.set $seedLo (i32.load offset=276 (i32.const 0)))
    (local.set $randLen (call $hashCell01 (local.get $seedLo) (local.get $wrappedI) (local.get $cj) (i32.const 97)))
    (local.set $lengthM
      (f64.mul
        (f64.add (f64.const 190.0) (f64.mul (local.get $randLen) (f64.const 190.0)))
        (call $clamp
          (f64.add (f64.const 0.75) (f64.mul (local.get $prominence) (f64.const 0.008)))
          (f64.const 0.75)
          (f64.const 1.35)
        )
      )
    )
    (local.set $heightM
      (f64.mul
        (f64.add (f64.const 38.0) (f64.mul (local.get $randLen) (f64.const 38.0)))
        (call $clamp
          (f64.add (f64.const 0.8) (f64.mul (local.get $prominence) (f64.const 0.004)))
          (f64.const 0.8)
          (f64.const 1.3)
        )
      )
    )

    (if
      (call $isBannerInWindow
        (local.get $sPeak)
        (f64.add (local.get $sPeak) (f64.mul (f64.load offset=80 (i32.const 0)) (local.get $lengthM)))
      )
      (then
        (call $insertEntry (local.get $wrappedI) (local.get $cj) (i32.const -1))
        (return)
      )
    )

    (local.set $recIdx (i32.load offset=300 (i32.const 0)))
    (if (i32.ge_s (local.get $recIdx) (i32.const 368))
      (then
        (call $clearCache)
        (local.set $recIdx (i32.const 0))
      )
    )
    (local.set $recOff (i32.shl (local.get $recIdx) (i32.const 3)))
    (f64.store offset=33088 (local.get $recOff) (local.get $sPeak))
    (f64.store offset=36032 (local.get $recOff) (local.get $uPeak))
    (f64.store offset=38976 (local.get $recOff) (local.get $hPeak))
    (f64.store offset=41920 (local.get $recOff) (local.get $lengthM))
    (f64.store offset=44864 (local.get $recOff) (local.get $heightM))
    (f64.store offset=47808 (local.get $recOff)
      (call $clamp
        (f64.add (f64.const 0.45) (f64.mul (local.get $prominence) (f64.const 0.009)))
        (f64.const 0.45)
        (f64.const 0.92)
      )
    )
    (f64.store offset=50752 (local.get $recOff)
      (call $hashCell01 (local.get $seedLo) (local.get $wrappedI) (local.get $cj) (i32.const 149))
    )
    (f64.store offset=53696 (local.get $recOff)
      (f64.add
        (f64.const 0.7)
        (f64.mul
          (call $hashCell01 (local.get $seedLo) (local.get $wrappedI) (local.get $cj) (i32.const 211))
          (f64.const 0.6)
        )
      )
    )
    (i32.store offset=300 (i32.const 0) (i32.add (local.get $recIdx) (i32.const 1)))
    (call $insertEntry (local.get $wrappedI) (local.get $cj) (local.get $recIdx))
    (call $tryPackRecord (local.get $recIdx))
  )

  (func (export "commitBatch") (param $count i32) (result i32)
    (local $k i32)
    (local.set $k (i32.const 0))
    (loop $each
      (if (i32.lt_s (local.get $k) (local.get $count))
        (then
          (call $evalSingleMiss (local.get $k))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $each)
        )
      )
    )
    (call $scanBatch)
  )
)
