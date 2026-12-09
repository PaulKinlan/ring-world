;; Zero-import pelagic dynamic-soaring seabird placement, native 64-bit SplitMix64 hashing,
;; O'Neill Option B window exclusion, partial distance selection sort, and warm-frame packing
;; kernel for `render/ocean-albatross` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63         cfgI32[16]        : [0]=cellsAround, [1]=camCellS, [2]=camCellU, [3]=seedLo,
;;                                     [4]=seedHi, [5]=pairs, [6]=maxPerCell
;;   64..255       cfgF64[24]        : [0]=actualCellS, [1]=cellM, [2]=circM, [3]=uLimit, [4]=spawnThreshold
;;   256..1535     recAbsS[160]      (f64)
;;   1536..2815    recU[160]         (f64)
;;   2816..14335   recProps[160*9]   (f64, 72 B stride: meanAltHM, glideSpanM, diveAmpM, wingspanM, phase, soarSpeed, axisS, axisU, variant)
;;   14336..14975  sortIdx[160]      (i32)
;;   14976..15615  sortDistSq[160]   (f32)
;;   15616..19455  packed[80*12]     (f32, 48 B stride)
;;   19456..21503  candOrbitS[256]   (f64)
;;   21504..23551  candOrbitU[256]   (f64)
;;   23552..25599  candHCell[256]    (i64)
;;   25600..27647  candBaseGlide[256](f64)
;;   27648..29695  candBaseAngle[256](f64)
;;   29696..31743  candBasePhase[256](f64)
;;   31744..32767  candCountIn[256]  (i32)
;;   32768..33791  candBaseDir[256]  (i32)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (f64.const 0.0)))
    )
    (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (local.get $v)))
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $circM f64) (result f64)
    (local $d f64)
    (local.set $d (call $floorMod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $circM)))
    (if (f64.gt (local.get $d) (f64.mul (f64.const 0.5) (local.get $circM)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
    )
    (local.get $d)
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const -7046029254386353131))) ;; 0x9e3779b97f4a7c15
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const -4658895280553007687))) ;; 0xbf58476d1ce4e5b9
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const -7723592293110705685))) ;; 0x94d049bb133111eb
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.mul (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11))) (f64.const 0x1p-53))
  )

  (func $isWindowStrip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairsF)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  ;; Matches `isOceanAlbatrossInOneillWindow(ring, absSM)` (`floorMod(absSM, C) / C`, `margin = 0.015 / pairs`).
  (func $isInWindow (param $circM f64) (param $pairs i32) (param $absSM f64) (result i32)
    (local $pairsF f64)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circM)) (local.get $circM)))
    (local.set $margin (f64.div (f64.const 0.015) (local.get $pairsF)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm))
      (then (return (i32.const 1)))
    )
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
  )

  ;; Scans concentric shells `0..7` (max `225` cells), runs native i64 SplitMix64 cell hashing +
  ;; Option B exclusion + orbit jitter, and writes surviving pre-probe cells to candidate arrays.
  (func (export "prepAlbatrossCells") (result i32)
    (local $cellsAround i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $seed64 i64)
    (local $seedBig i64)
    (local $pairs i32)
    (local $maxPerCell i32)
    (local $actualCellS f64)
    (local $cellM f64)
    (local $circM f64)
    (local $uLimit f64)
    (local $spawnThresh f64)
    (local $cellsAroundF f64)
    (local $ringDist i32)
    (local $dcu i32)
    (local $dcs i32)
    (local $absDcs i32)
    (local $absDcu i32)
    (local $cu i32)
    (local $cs i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $hCell i64)
    (local $jS f64)
    (local $jU f64)
    (local $orbitS f64)
    (local $orbitU f64)
    (local $baseGlide f64)
    (local $cellAngle f64)
    (local $countIn i32)
    (local $basePhase f64)
    (local $baseDir i32)
    (local $candCount i32)
    (local $fOff i32)
    (local $iOff i32)

    (local.set $cellsAround (i32.load offset=0 (i32.const 0)))
    (local.set $camCellS (i32.load offset=4 (i32.const 0)))
    (local.set $camCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seed64
      (i64.or
        (i64.extend_i32_u (i32.load offset=12 (i32.const 0)))
        (i64.shl (i64.extend_i32_u (i32.load offset=16 (i32.const 0))) (i64.const 32))))
    (local.set $pairs (i32.load offset=20 (i32.const 0)))
    (local.set $maxPerCell (i32.load offset=24 (i32.const 0)))

    (local.set $actualCellS (f64.load offset=64 (i32.const 0)))
    (local.set $cellM (f64.load offset=72 (i32.const 0)))
    (local.set $circM (f64.load offset=80 (i32.const 0)))
    (local.set $uLimit (f64.load offset=88 (i32.const 0)))
    (local.set $spawnThresh (f64.load offset=96 (i32.const 0)))

    (if (i32.le_s (local.get $cellsAround) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.le_s (local.get $maxPerCell) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $actualCellS))) (f64.le (local.get $actualCellS) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $cellM))) (f64.le (local.get $cellM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )

    (local.set $seedBig (i64.mul (local.get $seed64) (i64.const -7046029254386353131))) ;; 0x9e3779b97f4a7c15
    (local.set $cellsAroundF (f64.convert_i32_s (local.get $cellsAround)))
    (local.set $candCount (i32.const 0))
    (local.set $ringDist (i32.const 0))

    (loop $ringLoop
      (local.set $dcu (i32.sub (i32.const 0) (local.get $ringDist)))
      (loop $dcuLoop
        (local.set $absDcu (select (i32.sub (i32.const 0) (local.get $dcu)) (local.get $dcu) (i32.lt_s (local.get $dcu) (i32.const 0))))
        (local.set $dcs (i32.sub (i32.const 0) (local.get $ringDist)))
        (loop $dcsLoop
          (block $nextCell
            (local.set $absDcs (select (i32.sub (i32.const 0) (local.get $dcs)) (local.get $dcs) (i32.lt_s (local.get $dcs) (i32.const 0))))
            (if (i32.ne (select (local.get $absDcs) (local.get $absDcu) (i32.ge_s (local.get $absDcs) (local.get $absDcu))) (local.get $ringDist))
              (then (br $nextCell))
            )
            (if (i32.gt_s (i32.add (i32.mul (local.get $dcs) (local.get $dcs)) (i32.mul (local.get $dcu) (local.get $dcu))) (i32.const 56))
              (then (br $nextCell))
            )
            (if (i32.ge_s (local.get $candCount) (i32.const 256))
              (then (br $nextCell))
            )

            (local.set $cu (i32.add (local.get $camCellU) (local.get $dcu)))
            (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.5)) (local.get $cellM)))
            (if (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $uLimit))
              (then (br $nextCell))
            )

            (local.set $cs
              (i32.trunc_f64_s
                (call $floorMod (f64.convert_i32_s (i32.add (local.get $camCellS) (local.get $dcs))) (local.get $cellsAroundF))))
            (local.set $cellCenterS (f64.mul (f64.add (f64.convert_i32_s (local.get $cs)) (f64.const 0.5)) (local.get $actualCellS)))
            (if (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $cellCenterS))
              (then (br $nextCell))
            )

            (local.set $hCell
              (call $mix64
                (i64.xor
                  (i64.xor
                    (local.get $seedBig)
                    (i64.mul (i64.extend_i32_s (local.get $cs)) (i64.const -7046029288634856825))) ;; 0x9e3779b185ebca87
                  (i64.mul (i64.extend_i32_s (i32.add (local.get $cu) (i32.const 0x400000))) (i64.const -4417276706812531889))))) ;; 0xc2b2ae3d27d4eb4f

            (if (f64.gt (call $u01 (local.get $hCell)) (local.get $spawnThresh))
              (then (br $nextCell))
            )

            (local.set $jS
              (f64.mul
                (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x11)))) (f64.const 0.5)) (local.get $actualCellS))
                (f64.const 0.62)))
            (local.set $jU
              (f64.mul
                (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x22)))) (f64.const 0.5)) (local.get $cellM))
                (f64.const 0.62)))

            (local.set $orbitS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jS)) (local.get $circM)))
            (local.set $orbitU (f64.add (local.get $cellCenterU) (local.get $jU)))
            (if (f64.gt (f64.abs (local.get $orbitU)) (local.get $uLimit))
              (then (br $nextCell))
            )
            (if (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $orbitS))
              (then (br $nextCell))
            )

            (local.set $baseGlide
              (f64.add (f64.const 36.0)
                (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x33)))) (f64.const 42.0))))
            (local.set $cellAngle
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x44)))) (f64.const 6.283185307179586)))
            (local.set $countIn
              (i32.add (i32.const 1)
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.mul
                      (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x55))))
                      (f64.convert_i32_s (local.get $maxPerCell)))))))
            (local.set $basePhase (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x66)))))
            (local.set $baseDir
              (select (i32.const 1) (i32.const -1)
                (f64.gt (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x77)))) (f64.const 0.5))))

            (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
            (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
            (f64.store offset=19456 (local.get $fOff) (local.get $orbitS))
            (f64.store offset=21504 (local.get $fOff) (local.get $orbitU))
            (i64.store offset=23552 (local.get $fOff) (local.get $hCell))
            (f64.store offset=25600 (local.get $fOff) (local.get $baseGlide))
            (f64.store offset=27648 (local.get $fOff) (local.get $cellAngle))
            (f64.store offset=29696 (local.get $fOff) (local.get $basePhase))
            (i32.store offset=31744 (local.get $iOff) (local.get $countIn))
            (i32.store offset=32768 (local.get $iOff) (local.get $baseDir))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )
          (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
          (br_if $dcsLoop (i32.le_s (local.get $dcs) (local.get $ringDist)))
        )
        (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
        (br_if $dcuLoop (i32.le_s (local.get $dcu) (local.get $ringDist)))
      )
      (local.set $ringDist (i32.add (local.get $ringDist) (i32.const 1)))
      (br_if $ringLoop (i32.le_s (local.get $ringDist) (i32.const 7)))
    )

    (local.get $candCount)
  )

  ;; Spawns up to `countIn` albatross records for surviving ocean candidate `$candIdx`,
  ;; enforcing `±glideSpanM` Option B window exclusion and returning updated `recordCount`.
  (func (export "evalAlbatrossCell")
    (param $candIdx i32)
    (param $axisS f64)
    (param $axisU f64)
    (param $recordCount i32)
    (result i32)

    (local $pairs i32)
    (local $circM f64)
    (local $uLimit f64)
    (local $fOff i32)
    (local $iOff i32)
    (local $orbitS f64)
    (local $orbitU f64)
    (local $hCell i64)
    (local $baseGlide f64)
    (local $basePhase f64)
    (local $countIn i32)
    (local $baseDirF f64)
    (local $b i32)
    (local $hB i64)
    (local $birdGlide f64)
    (local $birdS f64)
    (local $birdU f64)
    (local $diveAmp f64)
    (local $minMean f64)
    (local $maxMean f64)
    (local $meanAlt f64)
    (local $wingspan f64)
    (local $phase f64)
    (local $soarSpeed f64)
    (local $variant f64)
    (local $rOff i32)
    (local $pOff i32)

    (if (i32.lt_s (local.get $recordCount) (i32.const 0))
      (then (local.set $recordCount (i32.const 0)))
    )
    (if (i32.ge_s (local.get $recordCount) (i32.const 160))
      (then (return (i32.const 160)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 256)))
      (then (return (local.get $recordCount)))
    )

    (local.set $pairs (i32.load offset=20 (i32.const 0)))
    (local.set $circM (f64.load offset=80 (i32.const 0)))
    (local.set $uLimit (f64.load offset=88 (i32.const 0)))
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (local.get $recordCount)))
    )

    (local.set $fOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $iOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $orbitS (f64.load offset=19456 (local.get $fOff)))
    (local.set $orbitU (f64.load offset=21504 (local.get $fOff)))
    (local.set $hCell (i64.load offset=23552 (local.get $fOff)))
    (local.set $baseGlide (f64.load offset=25600 (local.get $fOff)))
    (local.set $basePhase (f64.load offset=29696 (local.get $fOff)))
    (local.set $countIn (i32.load offset=31744 (local.get $iOff)))
    (local.set $baseDirF (f64.convert_i32_s (i32.load offset=32768 (local.get $iOff))))

    (if (i32.le_s (local.get $countIn) (i32.const 0))
      (then (return (local.get $recordCount)))
    )

    (if
      (i32.or
        (call $isInWindow (local.get $circM) (local.get $pairs)
          (call $floorMod (f64.add (local.get $orbitS) (local.get $baseGlide)) (local.get $circM)))
        (call $isInWindow (local.get $circM) (local.get $pairs)
          (call $floorMod (f64.sub (local.get $orbitS) (local.get $baseGlide)) (local.get $circM))))
      (then (return (local.get $recordCount)))
    )

    (local.set $b (i32.const 0))
    (loop $birdLoop
      (block $nextBird
        (local.set $hB
          (call $mix64
            (i64.xor
              (local.get $hCell)
              (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const -7723592293110705685))))) ;; 0x94d049bb133111eb

        (local.set $birdGlide
          (f64.min (f64.const 78.0)
            (f64.max (f64.const 36.0)
              (f64.mul (local.get $baseGlide)
                (f64.add (f64.const 0.88)
                  (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.24)))))))
        (local.set $birdS
          (call $floorMod
            (f64.add (local.get $orbitS)
              (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 28.0)))
            (local.get $circM)))
        (local.set $birdU
          (f64.add (local.get $orbitU)
            (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 0.5)) (f64.const 28.0))))

        (if (f64.gt (f64.abs (local.get $birdU)) (local.get $uLimit))
          (then (br $nextBird))
        )
        (if
          (i32.or
            (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $birdS))
            (i32.or
              (call $isInWindow (local.get $circM) (local.get $pairs)
                (call $floorMod (f64.add (local.get $birdS) (local.get $birdGlide)) (local.get $circM)))
              (call $isInWindow (local.get $circM) (local.get $pairs)
                (call $floorMod (f64.sub (local.get $birdS) (local.get $birdGlide)) (local.get $circM)))))
          (then (br $nextBird))
        )

        (local.set $diveAmp
          (f64.add (f64.const 4.0)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x04)))) (f64.const 6.0))))
        (local.set $minMean (f64.add (f64.const 4.0) (local.get $diveAmp)))
        (local.set $maxMean (f64.sub (f64.const 42.0) (local.get $diveAmp)))
        (local.set $meanAlt
          (f64.add (local.get $minMean)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x05))))
              (f64.sub (local.get $maxMean) (local.get $minMean)))))
        (local.set $wingspan
          (f64.add (f64.const 2.6) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x06))))))
        (local.set $phase
          (call $floorMod
            (f64.add
              (f64.add (local.get $basePhase) (f64.div (f64.convert_i32_s (local.get $b)) (f64.convert_i32_s (local.get $countIn))))
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x07)))) (f64.const 0.14)))
            (f64.const 1.0)))
        (local.set $soarSpeed
          (f64.mul
            (f64.add (f64.const 0.2)
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x08)))) (f64.const 0.14)))
            (local.get $baseDirF)))
        (local.set $variant (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x09)))))

        (local.set $rOff (i32.shl (local.get $recordCount) (i32.const 3)))
        (f64.store offset=256 (local.get $rOff) (local.get $birdS))
        (f64.store offset=1536 (local.get $rOff) (local.get $birdU))

        (local.set $pOff (i32.mul (local.get $recordCount) (i32.const 72)))
        (f64.store offset=2816 (local.get $pOff) (local.get $meanAlt))
        (f64.store offset=2824 (local.get $pOff) (local.get $birdGlide))
        (f64.store offset=2832 (local.get $pOff) (local.get $diveAmp))
        (f64.store offset=2840 (local.get $pOff) (local.get $wingspan))
        (f64.store offset=2848 (local.get $pOff) (local.get $phase))
        (f64.store offset=2856 (local.get $pOff) (local.get $soarSpeed))
        (f64.store offset=2864 (local.get $pOff) (local.get $axisS))
        (f64.store offset=2872 (local.get $pOff) (local.get $axisU))
        (f64.store offset=2880 (local.get $pOff) (local.get $variant))

        (local.set $recordCount (i32.add (local.get $recordCount) (i32.const 1)))
      )
      (local.set $b (i32.add (local.get $b) (i32.const 1)))
      (br_if $birdLoop (i32.and (i32.lt_s (local.get $b) (local.get $countIn)) (i32.lt_s (local.get $recordCount) (i32.const 160))))
    )

    (local.get $recordCount)
  )

  ;; Filters cached seabirds by maxRadius, partial-sorts closest `cap` instances,
  ;; and packs camera-relative `packed[80 * 12]` floats directly into linear memory.
  (func (export "packAlbatrossInstances")
    (param $recordCount i32)
    (param $camAbsS f64)
    (param $camU f64)
    (param $circM f64)
    (param $cap i32)
    (param $maxR f64)
    (result i32)

    (local $maxRSq f64)
    (local $halfC f64)
    (local $candCount i32)
    (local $i i32)
    (local $j i32)
    (local $rOff i32)
    (local $iOff i32)
    (local $jOff i32)
    (local $ds f64)
    (local $du f64)
    (local $dSq f64)
    (local $visibleCount i32)
    (local $best i32)
    (local $bestD f32)
    (local $dF f32)
    (local $ti i32)
    (local $td f32)
    (local $idx i32)
    (local $pOff i32)
    (local $outOff i32)
    (local $dist f64)
    (local $distFade f64)

    (if (i32.le_s (local.get $recordCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $recordCount) (i32.const 160))
      (then (local.set $recordCount (i32.const 160)))
    )
    (if (i32.le_s (local.get $cap) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $cap) (i32.const 80))
      (then (local.set $cap (i32.const 80)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camAbsS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $maxR))) (f64.le (local.get $maxR) (f64.const 0.0)))
      (then (local.set $maxR (f64.const 660.0)))
    )

    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))
    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $circM)))
    (local.set $candCount (i32.const 0))
    (local.set $i (i32.const 0))

    (loop $filterLoop
      (local.set $rOff (i32.shl (local.get $i) (i32.const 3)))
      (local.set $ds (call $floorMod (f64.sub (f64.load offset=256 (local.get $rOff)) (local.get $camAbsS)) (local.get $circM)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
      )
      (local.set $du (f64.sub (f64.load offset=1536 (local.get $rOff)) (local.get $camU)))
      (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
      (if (f64.le (local.get $dSq) (local.get $maxRSq))
        (then
          (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
          (i32.store offset=14336 (local.get $iOff) (local.get $i))
          (f32.store offset=14976 (local.get $iOff) (f32.demote_f64 (local.get $dSq)))
          (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $filterLoop (i32.lt_s (local.get $i) (local.get $recordCount)))
    )

    (if (i32.eqz (local.get $candCount))
      (then (return (i32.const 0)))
    )

    (local.set $visibleCount (select (local.get $candCount) (local.get $cap) (i32.le_s (local.get $candCount) (local.get $cap))))

    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $i (i32.const 0))
        (loop $sortOuter
          (local.set $best (local.get $i))
          (local.set $iOff (i32.shl (local.get $i) (i32.const 2)))
          (local.set $bestD (f32.load offset=14976 (local.get $iOff)))
          (local.set $j (i32.add (local.get $i) (i32.const 1)))
          (if (i32.lt_s (local.get $j) (local.get $candCount))
            (then
              (loop $sortInner
                (local.set $jOff (i32.shl (local.get $j) (i32.const 2)))
                (local.set $dF (f32.load offset=14976 (local.get $jOff)))
                (if (f32.lt (local.get $dF) (local.get $bestD))
                  (then
                    (local.set $bestD (local.get $dF))
                    (local.set $best (local.get $j))
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br_if $sortInner (i32.lt_s (local.get $j) (local.get $candCount)))
              )
            )
          )
          (if (i32.ne (local.get $best) (local.get $i))
            (then
              (local.set $jOff (i32.shl (local.get $best) (i32.const 2)))
              (local.set $ti (i32.load offset=14336 (local.get $iOff)))
              (i32.store offset=14336 (local.get $iOff) (i32.load offset=14336 (local.get $jOff)))
              (i32.store offset=14336 (local.get $jOff) (local.get $ti))
              (local.set $td (f32.load offset=14976 (local.get $iOff)))
              (f32.store offset=14976 (local.get $iOff) (local.get $bestD))
              (f32.store offset=14976 (local.get $jOff) (local.get $td))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br_if $sortOuter (i32.lt_s (local.get $i) (local.get $visibleCount)))
        )
      )
    )

    (local.set $i (i32.const 0))
    (loop $packLoop
      (local.set $iOff (i32.shl (local.get $i) (i32.const 2)))
      (local.set $idx (i32.load offset=14336 (local.get $iOff)))
      (local.set $rOff (i32.shl (local.get $idx) (i32.const 3)))
      (local.set $ds (call $floorMod (f64.sub (f64.load offset=256 (local.get $rOff)) (local.get $camAbsS)) (local.get $circM)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
      )
      (local.set $du (f64.sub (f64.load offset=1536 (local.get $rOff)) (local.get $camU)))
      (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load offset=14976 (local.get $iOff)))))
      (local.set $distFade
        (f64.mul
          (call $smoothstep (f64.const 8.0) (f64.const 22.0) (local.get $dist))
          (f64.sub (f64.const 1.0) (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.68)) (local.get $maxR) (local.get $dist)))))

      (local.set $pOff (i32.mul (local.get $idx) (i32.const 72)))
      (local.set $outOff (i32.mul (local.get $i) (i32.const 48)))
      ;; vec4 posGlide: ds, du, meanAltHM, glideSpanM
      (f32.store offset=15616 (local.get $outOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=15620 (local.get $outOff) (f32.demote_f64 (local.get $du)))
      (f32.store offset=15624 (local.get $outOff) (f32.demote_f64 (f64.load offset=2816 (local.get $pOff))))
      (f32.store offset=15628 (local.get $outOff) (f32.demote_f64 (f64.load offset=2824 (local.get $pOff))))
      ;; vec4 wingSoar: diveAmpM, wingspanM, phase, soarSpeed
      (f32.store offset=15632 (local.get $outOff) (f32.demote_f64 (f64.load offset=2832 (local.get $pOff))))
      (f32.store offset=15636 (local.get $outOff) (f32.demote_f64 (f64.load offset=2840 (local.get $pOff))))
      (f32.store offset=15640 (local.get $outOff) (f32.demote_f64 (f64.load offset=2848 (local.get $pOff))))
      (f32.store offset=15644 (local.get $outOff) (f32.demote_f64 (f64.load offset=2856 (local.get $pOff))))
      ;; vec4 axisStyle: axisS, axisU, variant, distFade
      (f32.store offset=15648 (local.get $outOff) (f32.demote_f64 (f64.load offset=2864 (local.get $pOff))))
      (f32.store offset=15652 (local.get $outOff) (f32.demote_f64 (f64.load offset=2872 (local.get $pOff))))
      (f32.store offset=15656 (local.get $outOff) (f32.demote_f64 (f64.load offset=2880 (local.get $pOff))))
      (f32.store offset=15660 (local.get $outOff) (f32.demote_f64 (local.get $distFade)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $packLoop (i32.lt_s (local.get $i) (local.get $visibleCount)))
    )

    (local.get $visibleCount)
  )
)
