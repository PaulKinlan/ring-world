;; Zero-import <= 4,096 B WAT/WASM placement kernel for `CanyonSwiftsPass`
;; (`packages/render/src/canyon-swifts/placement.ts`, Refs #3111).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..127        f64 cfgF64[16]:
;;                   [0] circumferenceM, [1] actualCellS, [2] uLimit, [3] spawnThreshold,
;;                   [4] camAbsS, [5] camU, [6] maxR, [7] probeStep, [8] invTwoStep,
;;                   [9] windowMargin
;;   128..191      i32 cfgI32[16]:
;;                   [0] camCellS, [1] camCellU, [2] cellsAround, [3] cellRadius,
;;                   [4] maxFlockSize, [5] seedLo, [6] seedHi, [7] windowPairs,
;;                   [8] probeCount, [9] recordCount, [10] cap, [11] visibleCount
;;   512..2847     f64 probeCliffS[292]
;;   2848..5183    f64 probeCliffU[292]
;;   5184..7519    i64 probeHCell[292]
;;   7520..9855    f64 probeHC[292]
;;   9856..12191   f64 probeHSP[292]
;;   12192..14527  f64 probeHSM[292]
;;   14528..16863  f64 probeHUP[292]
;;   16864..19199  f64 probeHUM[292]
;;   19200..19491  u8  probeValid[292]
;;   20480..45823  f64 records SoA (11 fields x 288 x 8 B = 2,304 B stride):
;;                   +0     absS
;;                   +2304  u
;;                   +4608  altHM
;;                   +6912  orbitRadiusM
;;                   +9216  wallTanS
;;                   +11520 wallTanU
;;                   +13824 wingspanM
;;                   +16128 phase
;;                   +18432 circuitMode
;;                   +20736 speedDir
;;                   +23040 variant
;;   46080..47231  i32 sortIdx[288]
;;   47232..48383  f32 sortDistSq[288]
;;   49152..56063  f32 outPacked[144 * 12]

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

  (func $isInWindow (param $absSM f64) (param $circ f64) (param $pairsI i32) (param $margin f64) (result i32)
    (local $sNorm f64)
    (local $pairs f64)
    (if (i32.le_s (local.get $pairsI) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairs (f64.convert_i32_s (local.get $pairsI)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circ)) (local.get $circ)))
    (if (call $isWindowStrip (local.get $sNorm) (local.get $pairs)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairs))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairs))
  )

  (func (export "prepCliffProbes") (result i32)
    (local $circ f64)
    (local $actualCellS f64)
    (local $uLimit f64)
    (local $spawnThresh f64)
    (local $windowMargin f64)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $cellsAround i32)
    (local $r i32)
    (local $rLim i32)
    (local $winPairs i32)
    (local $seedBig i64)
    (local $dcu i32)
    (local $dcs i32)
    (local $cu i32)
    (local $cs i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $hCell i64)
    (local $cliffS f64)
    (local $cliffU f64)
    (local $count i32)
    (local $off i32)

    (local.set $circ (f64.load (i32.const 0)))
    (local.set $actualCellS (f64.load (i32.const 8)))
    (local.set $uLimit (f64.load (i32.const 16)))
    (local.set $spawnThresh (f64.load (i32.const 24)))
    (local.set $windowMargin (f64.load (i32.const 72)))

    (local.set $camCellS (i32.load (i32.const 128)))
    (local.set $camCellU (i32.load (i32.const 132)))
    (local.set $cellsAround (i32.load (i32.const 136)))
    (if (i32.le_s (local.get $cellsAround) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $r (i32.load (i32.const 140)))
    (local.set $winPairs (i32.load (i32.const 156)))

    (local.set $seedBig
      (i64.mul
        (i64.or
          (i64.extend_i32_u (i32.load (i32.const 148)))
          (i64.shl (i64.extend_i32_u (i32.load (i32.const 152))) (i64.const 32))
        )
        (i64.const 0x517cc1b727220a95)
      )
    )
    (local.set $rLim (i32.mul (i32.add (local.get $r) (i32.const 1)) (i32.add (local.get $r) (i32.const 1))))
    (local.set $count (i32.const 0))

    (local.set $dcu (i32.sub (i32.const 0) (local.get $r)))
    (block $uDone
      (loop $uLp
        (br_if $uDone (i32.gt_s (local.get $dcu) (local.get $r)))
        (local.set $cu (i32.add (local.get $camCellU) (local.get $dcu)))
        (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.5)) (f64.const 48.0)))
        (if (f64.le (f64.abs (local.get $cellCenterU)) (local.get $uLimit))
          (then
            (local.set $dcs (i32.sub (i32.const 0) (local.get $r)))
            (block $sDone
              (loop $sLp
                (br_if $sDone (i32.gt_s (local.get $dcs) (local.get $r)))
                (block $cont
                  (br_if $cont (i32.ge_s (local.get $count) (i32.const 289)))
                  (br_if $cont
                    (i32.gt_s
                      (i32.add
                        (i32.mul (local.get $dcs) (local.get $dcs))
                        (i32.mul (local.get $dcu) (local.get $dcu))
                      )
                      (local.get $rLim)
                    )
                  )
                  (local.set $cs (i32.rem_s (i32.add (local.get $camCellS) (local.get $dcs)) (local.get $cellsAround)))
                  (if (i32.lt_s (local.get $cs) (i32.const 0))
                    (then (local.set $cs (i32.add (local.get $cs) (local.get $cellsAround))))
                  )
                  (local.set $cellCenterS (f64.mul (f64.add (f64.convert_i32_s (local.get $cs)) (f64.const 0.5)) (local.get $actualCellS)))
                  (br_if $cont (call $isInWindow (local.get $cellCenterS) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))

                  (local.set $hCell
                    (call $mix64
                      (i64.xor
                        (i64.xor
                          (local.get $seedBig)
                          (i64.mul (i64.extend_i32_s (local.get $cs)) (i64.const 0x9e3779b185ebca87))
                        )
                        (i64.mul (i64.extend_i32_s (i32.add (local.get $cu) (i32.const 0x400000))) (i64.const 0xc2b2ae3d27d4eb4f))
                      )
                    )
                  )
                  (br_if $cont (f64.gt (call $u01 (local.get $hCell)) (local.get $spawnThresh)))

                  (local.set $cliffS
                    (call $floorMod
                      (f64.add
                        (local.get $cellCenterS)
                        (f64.mul
                          (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x11)))) (f64.const 0.5)) (local.get $actualCellS))
                          (f64.const 0.65)
                        )
                      )
                      (local.get $circ)
                    )
                  )
                  (local.set $cliffU
                    (f64.add
                      (local.get $cellCenterU)
                      (f64.mul
                        (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x22)))) (f64.const 0.5)) (f64.const 48.0))
                        (f64.const 0.65)
                      )
                    )
                  )
                  (br_if $cont (f64.gt (f64.abs (local.get $cliffU)) (local.get $uLimit)))
                  (br_if $cont (call $isInWindow (local.get $cliffS) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))

                  (local.set $off (i32.shl (local.get $count) (i32.const 3)))
                  (f64.store offset=512 (local.get $off) (local.get $cliffS))
                  (f64.store offset=2848 (local.get $off) (local.get $cliffU))
                  (i64.store offset=5184 (local.get $off) (local.get $hCell))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
                (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
                (br $sLp)
              )
            )
          )
        )
        (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
        (br $uLp)
      )
    )
    (i32.store (i32.const 160) (local.get $count))
    (local.get $count)
  )

  (func (export "buildSwiftRecords") (result i32)
    (local $circ f64)
    (local $uLimit f64)
    (local $invTwoStep f64)
    (local $windowMargin f64)
    (local $probeCount i32)
    (local $maxFlockSize i32)
    (local $winPairs i32)
    (local $p i32)
    (local $pOff i32)
    (local $cliffS f64)
    (local $cliffU f64)
    (local $hCell i64)
    (local $hC f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $slope f64)
    (local $outS f64)
    (local $outU f64)
    (local $wallTanS f64)
    (local $wallTanU f64)
    (local $baseOutDist f64)
    (local $baseLiftM f64)
    (local $flockOrbitR f64)
    (local $flockCircuitMode f64)
    (local $flockSpeed f64)
    (local $flockCount i32)
    (local $anchorS f64)
    (local $anchorU f64)
    (local $basePhase f64)
    (local $b i32)
    (local $hBird i64)
    (local $spreadOut f64)
    (local $spreadTan f64)
    (local $spreadAlt f64)
    (local $birdS f64)
    (local $birdU f64)
    (local $recCount i32)
    (local $rOff i32)

    (local.set $circ (f64.load (i32.const 0)))
    (local.set $uLimit (f64.load (i32.const 16)))
    (local.set $invTwoStep (f64.load (i32.const 64)))
    (local.set $windowMargin (f64.load (i32.const 72)))
    (local.set $probeCount (i32.load (i32.const 160)))
    (if (i32.gt_s (local.get $probeCount) (i32.const 289))
      (then (local.set $probeCount (i32.const 289)))
    )
    (local.set $maxFlockSize (i32.load (i32.const 144)))
    (local.set $winPairs (i32.load (i32.const 156)))

    (local.set $recCount (i32.const 0))
    (local.set $p (i32.const 0))
    (block $pDone
      (loop $pLp
        (br_if $pDone (i32.ge_s (local.get $p) (local.get $probeCount)))
        (br_if $pDone (i32.ge_s (local.get $recCount) (i32.const 288)))
        (block $nextP
          (br_if $nextP (i32.eqz (i32.load8_u offset=19200 (local.get $p))))
          (local.set $pOff (i32.shl (local.get $p) (i32.const 3)))
          (local.set $hC (f64.load offset=7520 (local.get $pOff)))
          (local.set $gradS (f64.mul (f64.sub (f64.load offset=9856 (local.get $pOff)) (f64.load offset=12192 (local.get $pOff))) (local.get $invTwoStep)))
          (local.set $gradU (f64.mul (f64.sub (f64.load offset=14528 (local.get $pOff)) (f64.load offset=16864 (local.get $pOff))) (local.get $invTwoStep)))
          (local.set $slope (call $hypot (local.get $gradS) (local.get $gradU)))
          (br_if $nextP (f64.lt (local.get $slope) (f64.const 0.42)))

          (local.set $cliffS (f64.load offset=512 (local.get $pOff)))
          (local.set $cliffU (f64.load offset=2848 (local.get $pOff)))
          (local.set $hCell (i64.load offset=5184 (local.get $pOff)))

          (local.set $outS (f64.div (f64.neg (local.get $gradS)) (local.get $slope)))
          (local.set $outU (f64.div (f64.neg (local.get $gradU)) (local.get $slope)))
          (local.set $wallTanS (f64.neg (local.get $outU)))
          (local.set $wallTanU (local.get $outS))

          (local.set $baseOutDist (f64.add (f64.const 12.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x33)))) (f64.const 22.0))))
          (local.set $baseLiftM (f64.add (f64.const 8.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x44)))) (f64.const 26.0))))
          (local.set $flockOrbitR (f64.add (f64.const 14.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x55)))) (f64.const 18.0))))
          (local.set $flockCircuitMode
            (select (f64.const 1.0) (f64.const 0.0) (f64.gt (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x66)))) (f64.const 0.45)))
          )
          (local.set $flockSpeed
            (f64.mul
              (f64.add (f64.const 0.42) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x88)))) (f64.const 0.24)))
              (select (f64.const 1.0) (f64.const -1.0) (f64.gt (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x77)))) (f64.const 0.5)))
            )
          )
          (local.set $flockCount
            (i32.add
              (i32.const 3)
              (i32.trunc_f64_s
                (f64.floor
                  (f64.mul
                    (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x99))))
                    (f64.convert_i32_s (i32.sub (local.get $maxFlockSize) (i32.const 2)))
                  )
                )
              )
            )
          )

          (local.set $anchorS (call $floorMod (f64.add (local.get $cliffS) (f64.mul (local.get $outS) (local.get $baseOutDist))) (local.get $circ)))
          (local.set $anchorU (f64.add (local.get $cliffU) (f64.mul (local.get $outU) (local.get $baseOutDist))))
          (br_if $nextP (f64.gt (f64.abs (local.get $anchorU)) (local.get $uLimit)))
          (br_if $nextP (call $isInWindow (local.get $anchorS) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))
          (br_if $nextP (call $isInWindow (call $floorMod (f64.add (local.get $anchorS) (local.get $flockOrbitR)) (local.get $circ)) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))
          (br_if $nextP (call $isInWindow (call $floorMod (f64.sub (local.get $anchorS) (local.get $flockOrbitR)) (local.get $circ)) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))

          (local.set $basePhase (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0xaa)))))
          (local.set $b (i32.const 0))
          (block $bDone
            (loop $bLp
              (br_if $bDone (i32.ge_s (local.get $b) (local.get $flockCount)))
              (br_if $bDone (i32.ge_s (local.get $recCount) (i32.const 288)))
              (block $nextB
                (local.set $hBird
                  (call $mix64
                    (i64.xor
                      (local.get $hCell)
                      (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const 0x94d049bb133111eb))
                    )
                  )
                )
                (local.set $spreadOut (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x01)))) (f64.const 0.5)) (f64.const 10.0)))
                (local.set $spreadTan (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 14.0)))
                (local.set $spreadAlt (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x03)))) (f64.const 0.5)) (f64.const 12.0)))

                (local.set $birdS
                  (call $floorMod
                    (f64.add
                      (f64.add (local.get $anchorS) (f64.mul (local.get $outS) (local.get $spreadOut)))
                      (f64.mul (local.get $wallTanS) (local.get $spreadTan))
                    )
                    (local.get $circ)
                  )
                )
                (local.set $birdU
                  (f64.add
                    (f64.add (local.get $anchorU) (f64.mul (local.get $outU) (local.get $spreadOut)))
                    (f64.mul (local.get $wallTanU) (local.get $spreadTan))
                  )
                )
                (br_if $nextB (f64.gt (f64.abs (local.get $birdU)) (local.get $uLimit)))
                (br_if $nextB (call $isInWindow (local.get $birdS) (local.get $circ) (local.get $winPairs) (local.get $windowMargin)))

                (local.set $rOff (i32.shl (local.get $recCount) (i32.const 3)))
                (f64.store offset=20480 (local.get $rOff) (local.get $birdS))
                (f64.store offset=22784 (local.get $rOff) (local.get $birdU))
                (f64.store offset=25088 (local.get $rOff)
                  (f64.add (local.get $hC) (f64.min (f64.const 55.0) (f64.max (f64.const 6.0) (f64.add (local.get $baseLiftM) (local.get $spreadAlt)))))
                )
                (f64.store offset=27392 (local.get $rOff)
                  (f64.mul (local.get $flockOrbitR) (f64.add (f64.const 0.86) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x04)))) (f64.const 0.28))))
                )
                (f64.store offset=29696 (local.get $rOff) (local.get $wallTanS))
                (f64.store offset=32000 (local.get $rOff) (local.get $wallTanU))
                (f64.store offset=34304 (local.get $rOff)
                  (f64.add (f64.const 1.65) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x05)))) (f64.const 0.85)))
                )
                (f64.store offset=36608 (local.get $rOff)
                  (call $floorMod
                    (f64.add
                      (f64.add (local.get $basePhase) (f64.div (f64.convert_i32_s (local.get $b)) (f64.convert_i32_s (local.get $flockCount))))
                      (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x06)))) (f64.const 0.08))
                    )
                    (f64.const 1.0)
                  )
                )
                (f64.store offset=38912 (local.get $rOff)
                  (call $clamp01
                    (f64.add
                      (f64.mul (local.get $flockCircuitMode) (f64.add (f64.const 0.75) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x07)))) (f64.const 0.25))))
                      (f64.mul (f64.mul (f64.sub (f64.const 1.0) (local.get $flockCircuitMode)) (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x08))))) (f64.const 0.22))
                    )
                  )
                )
                (f64.store offset=41216 (local.get $rOff)
                  (f64.mul (local.get $flockSpeed) (f64.add (f64.const 0.92) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x09)))) (f64.const 0.16))))
                )
                (f64.store offset=43520 (local.get $rOff)
                  (call $u01 (call $mix64 (i64.xor (local.get $hBird) (i64.const 0x0a))))
                )
                (local.set $recCount (i32.add (local.get $recCount) (i32.const 1)))
              )
              (local.set $b (i32.add (local.get $b) (i32.const 1)))
              (br $bLp)
            )
          )
        )
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $pLp)
      )
    )
    (i32.store (i32.const 164) (local.get $recCount))
    (local.get $recCount)
  )

  (func (export "packVisibleSwifts") (result i32)
    (local $circ f64)
    (local $camAbsS f64)
    (local $camU f64)
    (local $maxR f64)
    (local $maxRSq f64)
    (local $recCount i32)
    (local $cap i32)
    (local $candCount i32)
    (local $visCount i32)
    (local $i i32)
    (local $j i32)
    (local $best i32)
    (local $bestD f32)
    (local $curD f32)
    (local $rOff i32)
    (local $pOff i32)
    (local $ds f64)
    (local $du f64)
    (local $dSq f64)
    (local $dist f64)
    (local $fade f64)
    (local $idx i32)
    (local $ti i32)

    (local.set $circ (f64.load (i32.const 0)))
    (local.set $camAbsS (f64.load (i32.const 32)))
    (local.set $camU (f64.load (i32.const 40)))
    (local.set $maxR (f64.load (i32.const 48)))
    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))
    (local.set $recCount (i32.load (i32.const 164)))
    (if (i32.gt_s (local.get $recCount) (i32.const 288))
      (then (local.set $recCount (i32.const 288)))
    )
    (local.set $cap (i32.load (i32.const 168)))
    (if (i32.gt_s (local.get $cap) (i32.const 144)) (then (local.set $cap (i32.const 144))))
    (if (i32.le_s (local.get $cap) (i32.const 0))
      (then
        (i32.store (i32.const 172) (i32.const 0))
        (return (i32.const 0))
      )
    )

    (local.set $candCount (i32.const 0))
    (local.set $i (i32.const 0))
    (block $cDone
      (loop $cLp
        (br_if $cDone (i32.ge_s (local.get $i) (local.get $recCount)))
        (local.set $rOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds (call $wrapDeltaS (local.get $camAbsS) (f64.load offset=20480 (local.get $rOff)) (local.get $circ)))
        (local.set $du (f64.sub (f64.load offset=22784 (local.get $rOff)) (local.get $camU)))
        (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
        (if (f64.le (local.get $dSq) (local.get $maxRSq))
          (then
            (local.set $pOff (i32.shl (local.get $candCount) (i32.const 2)))
            (i32.store offset=46080 (local.get $pOff) (local.get $i))
            (f32.store offset=47232 (local.get $pOff) (f32.demote_f64 (local.get $dSq)))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cLp)
      )
    )

    (if (i32.eqz (local.get $candCount))
      (then
        (i32.store (i32.const 172) (i32.const 0))
        (return (i32.const 0))
      )
    )

    (local.set $visCount (select (local.get $cap) (local.get $candCount) (i32.lt_s (local.get $cap) (local.get $candCount))))
    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $i (i32.const 0))
        (block $sOuterDone
          (loop $sOuter
            (br_if $sOuterDone (i32.ge_s (local.get $i) (local.get $visCount)))
            (local.set $best (local.get $i))
            (local.set $bestD (f32.load offset=47232 (i32.shl (local.get $i) (i32.const 2))))
            (local.set $j (i32.add (local.get $i) (i32.const 1)))
            (block $sInnerDone
              (loop $sInner
                (br_if $sInnerDone (i32.ge_s (local.get $j) (local.get $candCount)))
                (local.set $curD (f32.load offset=47232 (i32.shl (local.get $j) (i32.const 2))))
                (if (f32.lt (local.get $curD) (local.get $bestD))
                  (then
                    (local.set $bestD (local.get $curD))
                    (local.set $best (local.get $j))
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $sInner)
              )
            )
            (if (i32.ne (local.get $best) (local.get $i))
              (then
                (local.set $pOff (i32.shl (local.get $i) (i32.const 2)))
                (local.set $rOff (i32.shl (local.get $best) (i32.const 2)))
                (local.set $ti (i32.load offset=46080 (local.get $pOff)))
                (i32.store offset=46080 (local.get $pOff) (i32.load offset=46080 (local.get $rOff)))
                (i32.store offset=46080 (local.get $rOff) (local.get $ti))
                (f32.store offset=47232 (local.get $rOff) (f32.load offset=47232 (local.get $pOff)))
                (f32.store offset=47232 (local.get $pOff) (local.get $bestD))
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $sOuter)
          )
        )
      )
    )

    (local.set $i (i32.const 0))
    (block $pkDone
      (loop $pkLp
        (br_if $pkDone (i32.ge_s (local.get $i) (local.get $visCount)))
        (local.set $idx (i32.load offset=46080 (i32.shl (local.get $i) (i32.const 2))))
        (local.set $rOff (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $ds (call $wrapDeltaS (local.get $camAbsS) (f64.load offset=20480 (local.get $rOff)) (local.get $circ)))
        (local.set $du (f64.sub (f64.load offset=22784 (local.get $rOff)) (local.get $camU)))
        (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load offset=47232 (i32.shl (local.get $i) (i32.const 2))))))
        (local.set $fade
          (f64.mul
            (call $smoothstep (f64.const 5.0) (f64.const 18.0) (local.get $dist))
            (f64.sub (f64.const 1.0) (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.68)) (local.get $maxR) (local.get $dist)))
          )
        )
        (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))
        (f32.store offset=49152 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
        (f32.store offset=49156 (local.get $pOff) (f32.demote_f64 (local.get $du)))
        (f32.store offset=49160 (local.get $pOff) (f32.demote_f64 (f64.load offset=25088 (local.get $rOff))))
        (f32.store offset=49164 (local.get $pOff) (f32.demote_f64 (f64.load offset=27392 (local.get $rOff))))
        (f32.store offset=49168 (local.get $pOff) (f32.demote_f64 (f64.load offset=29696 (local.get $rOff))))
        (f32.store offset=49172 (local.get $pOff) (f32.demote_f64 (f64.load offset=32000 (local.get $rOff))))
        (f32.store offset=49176 (local.get $pOff) (f32.demote_f64 (f64.load offset=34304 (local.get $rOff))))
        (f32.store offset=49180 (local.get $pOff) (f32.demote_f64 (f64.load offset=36608 (local.get $rOff))))
        (f32.store offset=49184 (local.get $pOff) (f32.demote_f64 (f64.load offset=38912 (local.get $rOff))))
        (f32.store offset=49188 (local.get $pOff) (f32.demote_f64 (f64.load offset=41216 (local.get $rOff))))
        (f32.store offset=49192 (local.get $pOff) (f32.demote_f64 (local.get $fade)))
        (f32.store offset=49196 (local.get $pOff) (f32.demote_f64 (f64.load offset=43520 (local.get $rOff))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pkLp)
      )
    )

    (i32.store (i32.const 172) (local.get $visCount))
    (local.get $visCount)
  )
)
