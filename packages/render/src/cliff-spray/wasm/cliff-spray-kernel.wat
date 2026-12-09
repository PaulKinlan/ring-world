;; Zero-import <= 4,096 B WAT/WASM placement kernel for `CliffSprayPass`
;; (`packages/render/src/cliff-spray/placement.ts`, Refs #736, #3111).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..127       f64 cfgF64[16]:
;;                  [0] C, [1] maxU, [2] cylinderScale, [3] windowMargin,
;;                  [4] wrappedCamS, [5] camU, [6] maxR, [7] probeStepM
;;   128..191     i32 cfgI32[16]:
;;                  [0] camCellS, [1] camCellU, [2] totalCellsS, [3] radius,
;;                  [4] seedLo, [5] seedHi, [6] winPairs, [7] cellCount,
;;                  [8] anchorCount, [9] cappedMax
;;   512..4063    f64 cellCenterS[444]
;;   4064..7615   f64 cellCenterU[444]
;;   7616..9391   i32 cellCoordS[444]
;;   9392..11167  i32 cellCoordU[444]
;;   12288..22527 f64 anchors SoA (10 fields x 128 x 8 B = 1,024 B stride):
;;                  +0    absS
;;                  +1024 u
;;                  +2048 baseH
;;                  +3072 heightM
;;                  +4096 widthM
;;                  +5120 upS
;;                  +6144 upU
;;                  +7168 phase
;;                  +8192 strength
;;                  +9216 variant
;;   24576..30719 f32 outPacked[128 * 12]

(module
  (memory (export "mem") 1 1)

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))
      )
    )
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
      )
    )
    (local.get $r)
  )

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $c f64) (result f64)
    (local $d f64)
    (local.set $d (call $floorMod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $c)))
    (if (f64.gt (local.get $d) (f64.mul (f64.const 0.5) (local.get $c)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
    )
    (local.get $d)
  )

  (func $clamp01 (param $v f64) (result f64)
    (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (local.get $v)))
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $hypot (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $hi f64)
    (local $lo f64)
    (local $r f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (local.set $hi (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.eq (local.get $hi) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $lo (f64.min (local.get $ax) (local.get $ay)))
    (local.set $r (f64.div (local.get $lo) (local.get $hi)))
    (f64.mul (local.get $hi) (f64.sqrt (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $r)))))
  )

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.mul (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11))) (f64.const 0x1p-53))
  )

  (func $isWindowStrip (param $sNorm f64) (param $pairs f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairs)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isInWindow (param $absSM f64) (param $c f64) (param $pairsI i32) (param $margin f64) (result i32)
    (local $sNorm f64)
    (local $pairs f64)
    (if (i32.le_s (local.get $pairsI) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairs (f64.convert_i32_s (local.get $pairsI)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $c)) (local.get $c)))
    (if (call $isWindowStrip (local.get $sNorm) (local.get $pairs)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairs))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairs))
  )

  (func (export "prepCliffSprayCells") (result i32)
    (local $c f64)
    (local $maxU f64)
    (local $winMargin f64)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $totalCellsS i32)
    (local $radius i32)
    (local $winPairs i32)
    (local $ringDist i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $absDs i32)
    (local $absDu i32)
    (local $cellS i32)
    (local $cellU i32)
    (local $centerS f64)
    (local $centerU f64)
    (local $count i32)
    (local $fOff i32)
    (local $iOff i32)

    (local.set $c (f64.load (i32.const 0)))
    (local.set $maxU (f64.load (i32.const 8)))
    (local.set $winMargin (f64.load (i32.const 24)))
    (local.set $camCellS (i32.load (i32.const 128)))
    (local.set $camCellU (i32.load (i32.const 132)))
    (local.set $totalCellsS (i32.load (i32.const 136)))
    (if (i32.le_s (local.get $totalCellsS) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $radius (i32.load (i32.const 140)))
    (if (i32.gt_s (local.get $radius) (i32.const 10)) (then (local.set $radius (i32.const 10))))
    (local.set $winPairs (i32.load (i32.const 152)))

    (local.set $count (i32.const 0))
    (local.set $ringDist (i32.const 0))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.gt_s (local.get $ringDist) (local.get $radius)))
        (local.set $duCell (i32.sub (i32.const 0) (local.get $ringDist)))
        (block $duDone
          (loop $duLp
            (br_if $duDone (i32.gt_s (local.get $duCell) (local.get $ringDist)))
            (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringDist)))
            (block $dsDone
              (loop $dsLp
                (br_if $dsDone (i32.gt_s (local.get $dsCell) (local.get $ringDist)))
                (block $cont
                  (br_if $cont (i32.ge_s (local.get $count) (i32.const 441)))
                  (local.set $absDs (if (result i32) (i32.lt_s (local.get $dsCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $dsCell))) (else (local.get $dsCell))))
                  (local.set $absDu (if (result i32) (i32.lt_s (local.get $duCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $duCell))) (else (local.get $duCell))))
                  (br_if $cont (i32.ne (select (local.get $absDs) (local.get $absDu) (i32.gt_s (local.get $absDs) (local.get $absDu))) (local.get $ringDist)))

                  (local.set $cellS (i32.rem_s (i32.add (local.get $camCellS) (local.get $dsCell)) (local.get $totalCellsS)))
                  (if (i32.lt_s (local.get $cellS) (i32.const 0))
                    (then (local.set $cellS (i32.add (local.get $cellS) (local.get $totalCellsS))))
                  )
                  (local.set $cellU (i32.add (local.get $camCellU) (local.get $duCell)))
                  (local.set $centerS (call $floorMod (f64.mul (f64.add (f64.convert_i32_s (local.get $cellS)) (f64.const 0.5)) (f64.const 64.0)) (local.get $c)))
                  (local.set $centerU (f64.mul (f64.add (f64.convert_i32_s (local.get $cellU)) (f64.const 0.5)) (f64.const 64.0)))
                  (br_if $cont (f64.gt (f64.abs (local.get $centerU)) (local.get $maxU)))
                  (br_if $cont (call $isInWindow (local.get $centerS) (local.get $c) (local.get $winPairs) (local.get $winMargin)))

                  (local.set $fOff (i32.shl (local.get $count) (i32.const 3)))
                  (local.set $iOff (i32.shl (local.get $count) (i32.const 2)))
                  (f64.store offset=512 (local.get $fOff) (local.get $centerS))
                  (f64.store offset=4064 (local.get $fOff) (local.get $centerU))
                  (i32.store offset=7616 (local.get $iOff) (local.get $cellS))
                  (i32.store offset=9392 (local.get $iOff) (local.get $cellU))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
                (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                (br $dsLp)
              )
            )
            (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
            (br $duLp)
          )
        )
        (local.set $ringDist (i32.add (local.get $ringDist) (i32.const 1)))
        (br $rLp)
      )
    )
    (i32.store (i32.const 156) (local.get $count))
    (local.get $count)
  )

  (func (export "evalCliffSprayCell")
    (param $cellIdx i32)
    (param $curCount i32)
    (param $maxInstances i32)
    (param $hCenter f64)
    (param $hSp f64)
    (param $hSm f64)
    (param $hUp f64)
    (param $hUm f64)
    (result i32)
    (local $c f64)
    (local $maxU f64)
    (local $cylScale f64)
    (local $winMargin f64)
    (local $twoStep f64)
    (local $winPairs i32)
    (local $fOff i32)
    (local $iOff i32)
    (local $centerS f64)
    (local $centerU f64)
    (local $cellS i32)
    (local $cellU i32)
    (local $gradS f64)
    (local $gradU f64)
    (local $slope f64)
    (local $minH f64)
    (local $upS f64)
    (local $upU f64)
    (local $tangS f64)
    (local $tangU f64)
    (local $seedKey i64)
    (local $baseHash i64)
    (local $slotCount i32)
    (local $slot i32)
    (local $steepBoost f64)
    (local $sh i64)
    (local $sh2 i64)
    (local $sh3 i64)
    (local $alongOff f64)
    (local $acrossOff f64)
    (local $absS f64)
    (local $u f64)
    (local $aOff i32)

    (if (i32.lt_s (local.get $cellIdx) (i32.const 0)) (then (return (local.get $curCount))))
    (if (i32.ge_s (local.get $cellIdx) (i32.const 444)) (then (return (local.get $curCount))))
    (if (i32.gt_s (local.get $maxInstances) (i32.const 128)) (then (local.set $maxInstances (i32.const 128))))
    (if (i32.ge_s (local.get $curCount) (local.get $maxInstances)) (then (return (local.get $curCount))))

    (local.set $twoStep (f64.mul (f64.const 2.0) (f64.load (i32.const 56))))
    (local.set $gradS (f64.div (f64.sub (local.get $hSp) (local.get $hSm)) (local.get $twoStep)))
    (local.set $gradU (f64.div (f64.sub (local.get $hUp) (local.get $hUm)) (local.get $twoStep)))
    (local.set $slope (call $hypot (local.get $gradS) (local.get $gradU)))
    (if (f64.lt (local.get $slope) (f64.const 0.38)) (then (return (local.get $curCount))))

    (local.set $minH
      (f64.min
        (local.get $hCenter)
        (f64.min
          (f64.min (local.get $hSp) (local.get $hSm))
          (f64.min (local.get $hUp) (local.get $hUm))
        )
      )
    )
    (if (f64.gt (local.get $minH) (f64.const 2.0)) (then (return (local.get $curCount))))

    (local.set $c (f64.load (i32.const 0)))
    (local.set $maxU (f64.load (i32.const 8)))
    (local.set $cylScale (f64.load (i32.const 16)))
    (local.set $winMargin (f64.load (i32.const 24)))
    (local.set $winPairs (i32.load (i32.const 152)))

    (local.set $fOff (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $iOff (i32.shl (local.get $cellIdx) (i32.const 2)))
    (local.set $centerS (f64.load offset=512 (local.get $fOff)))
    (local.set $centerU (f64.load offset=4064 (local.get $fOff)))
    (local.set $cellS (i32.load offset=7616 (local.get $iOff)))
    (local.set $cellU (i32.load offset=9392 (local.get $iOff)))

    (local.set $upS (f64.div (local.get $gradS) (local.get $slope)))
    (local.set $upU (f64.div (local.get $gradU) (local.get $slope)))
    (local.set $tangS (f64.neg (local.get $upU)))
    (local.set $tangU (local.get $upS))

    (local.set $seedKey
      (i64.xor
        (i64.or
          (i64.extend_i32_u (i32.load (i32.const 144)))
          (i64.shl (i64.extend_i32_u (i32.load (i32.const 148))) (i64.const 32))
        )
        (i64.const 0xc11f5a7ab4039011)
      )
    )
    (local.set $baseHash
      (call $mix64
        (i64.xor
          (i64.xor
            (local.get $seedKey)
            (i64.mul (i64.extend_i32_s (local.get $cellS)) (i64.const 0x9e3779b185ebca87))
          )
          (i64.mul (i64.extend_i32_s (local.get $cellU)) (i64.const 0xc2b2ae3d27d4eb4f))
        )
      )
    )

    (local.set $slotCount (select (i32.const 2) (i32.const 1) (f64.ge (local.get $slope) (f64.const 0.72))))
    (local.set $steepBoost (call $smoothstep (f64.const 0.38) (f64.const 1.35) (local.get $slope)))

    (local.set $slot (i32.const 0))
    (block $sDone
      (loop $sLp
        (br_if $sDone (i32.ge_s (local.get $slot) (local.get $slotCount)))
        (br_if $sDone (i32.ge_s (local.get $curCount) (local.get $maxInstances)))
        (block $nextSlot
          (local.set $sh
            (call $mix64
              (i64.xor
                (local.get $baseHash)
                (i64.mul (i64.extend_i32_s (i32.add (local.get $slot) (i32.const 1))) (i64.const 0x2545f4914f6cdd1d))
              )
            )
          )
          (local.set $sh2 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x94d049bb133111eb))))
          (local.set $sh3 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0xbf58476d1ce4e5b9))))

          (local.set $alongOff
            (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh)) (f64.const 0.5)) (f64.const 64.0)) (f64.const 0.65))
          )
          (local.set $acrossOff
            (f64.mul (f64.sub (call $u01 (local.get $sh2)) (f64.const 0.5)) (f64.const 10.0))
          )
          (local.set $absS
            (call $floorMod
              (f64.add
                (f64.add (local.get $centerS) (f64.mul (local.get $tangS) (local.get $alongOff)))
                (f64.mul (local.get $upS) (local.get $acrossOff))
              )
              (local.get $c)
            )
          )
          (local.set $u
            (f64.add
              (f64.add (local.get $centerU) (f64.mul (local.get $tangU) (local.get $alongOff)))
              (f64.mul (local.get $upU) (local.get $acrossOff))
            )
          )
          (br_if $nextSlot (f64.gt (f64.abs (local.get $u)) (local.get $maxU)))
          (br_if $nextSlot (call $isInWindow (local.get $absS) (local.get $c) (local.get $winPairs) (local.get $winMargin)))

          (local.set $aOff (i32.shl (local.get $curCount) (i32.const 3)))
          (f64.store offset=12288 (local.get $aOff) (local.get $absS))
          (f64.store offset=13312 (local.get $aOff) (local.get $u))
          (f64.store offset=14336 (local.get $aOff)
            (f64.max (f64.const 0.25) (f64.min (f64.const 4.5) (f64.add (f64.mul (local.get $hCenter) (f64.const 0.35)) (f64.const 0.35))))
          )
          (f64.store offset=15360 (local.get $aOff)
            (f64.mul
              (f64.add
                (f64.const 8.0)
                (f64.mul
                  (f64.add (f64.const 14.0) (f64.mul (local.get $steepBoost) (f64.const 20.0)))
                  (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (call $u01 (local.get $sh3))))
                )
              )
              (local.get $cylScale)
            )
          )
          (f64.store offset=16384 (local.get $aOff)
            (f64.add (f64.const 12.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $sh3) (i64.const 0x4444)))) (f64.const 18.0)))
          )
          (f64.store offset=17408 (local.get $aOff) (local.get $upS))
          (f64.store offset=18432 (local.get $aOff) (local.get $upU))
          (f64.store offset=19456 (local.get $aOff)
            (call $u01 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0x3333))))
          )
          (f64.store offset=20480 (local.get $aOff)
            (call $clamp01
              (f64.add
                (f64.const 0.42)
                (f64.mul
                  (f64.mul (f64.const 0.58) (local.get $steepBoost))
                  (f64.add (f64.const 0.7) (f64.mul (f64.const 0.3) (call $u01 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x9999))))))
                )
              )
            )
          )
          (f64.store offset=21504 (local.get $aOff)
            (call $u01 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x7777))))
          )
          (local.set $curCount (i32.add (local.get $curCount) (i32.const 1)))
        )
        (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
        (br $sLp)
      )
    )
    (local.get $curCount)
  )

  (func (export "packCliffSprayAnchors") (result i32)
    (local $c f64)
    (local $wrappedCamS f64)
    (local $camU f64)
    (local $maxR f64)
    (local $maxR2 f64)
    (local $anchCount i32)
    (local $cappedMax i32)
    (local $visible i32)
    (local $i i32)
    (local $aOff i32)
    (local $pOff i32)
    (local $ds f64)
    (local $du f64)
    (local $d2 f64)
    (local $dist f64)
    (local $distFade f64)

    (local.set $c (f64.load (i32.const 0)))
    (local.set $wrappedCamS (f64.load (i32.const 32)))
    (local.set $camU (f64.load (i32.const 40)))
    (local.set $maxR (f64.load (i32.const 48)))
    (local.set $maxR2 (f64.mul (local.get $maxR) (local.get $maxR)))
    (local.set $anchCount (i32.load (i32.const 160)))
    (if (i32.le_s (local.get $anchCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $anchCount) (i32.const 128)) (then (local.set $anchCount (i32.const 128))))
    (local.set $cappedMax (i32.load (i32.const 164)))
    (if (i32.le_s (local.get $cappedMax) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $cappedMax) (i32.const 128)) (then (local.set $cappedMax (i32.const 128))))

    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $anchCount)))
        (br_if $done (i32.ge_s (local.get $visible) (local.get $cappedMax)))
        (block $next
          (local.set $aOff (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ds (call $wrapDeltaS (local.get $wrappedCamS) (f64.load offset=12288 (local.get $aOff)) (local.get $c)))
          (local.set $du (f64.sub (f64.load offset=13312 (local.get $aOff)) (local.get $camU)))
          (local.set $d2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (br_if $next (f64.gt (local.get $d2) (local.get $maxR2)))

          (local.set $dist (f64.sqrt (local.get $d2)))
          (local.set $distFade
            (f64.mul
              (call $smoothstep (f64.const 3.0) (f64.const 14.0) (local.get $dist))
              (f64.sub (f64.const 1.0) (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.65)) (local.get $maxR) (local.get $dist)))
            )
          )
          (br_if $next (f64.le (local.get $distFade) (f64.const 0.005)))

          (local.set $pOff (i32.mul (local.get $visible) (i32.const 48)))
          (f32.store offset=24576 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=24580 (local.get $pOff) (f32.demote_f64 (local.get $du)))
          (f32.store offset=24584 (local.get $pOff) (f32.demote_f64 (f64.load offset=14336 (local.get $aOff))))
          (f32.store offset=24588 (local.get $pOff) (f32.demote_f64 (f64.load offset=15360 (local.get $aOff))))
          (f32.store offset=24592 (local.get $pOff) (f32.demote_f64 (f64.load offset=17408 (local.get $aOff))))
          (f32.store offset=24596 (local.get $pOff) (f32.demote_f64 (f64.load offset=18432 (local.get $aOff))))
          (f32.store offset=24600 (local.get $pOff) (f32.demote_f64 (f64.load offset=16384 (local.get $aOff))))
          (f32.store offset=24604 (local.get $pOff) (f32.demote_f64 (f64.load offset=19456 (local.get $aOff))))
          (f32.store offset=24608 (local.get $pOff) (f32.demote_f64 (f64.load offset=20480 (local.get $aOff))))
          (f32.store offset=24612 (local.get $pOff) (f32.demote_f64 (f64.load offset=21504 (local.get $aOff))))
          (f32.store offset=24616 (local.get $pOff) (f32.demote_f64 (local.get $distFade)))
          (f32.store offset=24620 (local.get $pOff) (f32.const 0.0))

          (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
    (local.get $visible)
  )
)
