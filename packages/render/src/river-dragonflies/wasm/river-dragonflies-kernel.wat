;; Zero-import wetland & riverbank dragonfly placement, native 64-bit SplitMix64 hashing,
;; O'Neill Option B window exclusion, shoreline gradient tangent, partial distance sort, and
;; warm-frame packing kernel for `render/river-dragonflies` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63         cfgI32[16]        : [0]=cellsAround, [1]=camCellS, [2]=camCellU, [3]=seedLo,
;;                                     [4]=seedHi, [5]=pairs, [6]=maxPerCell
;;   64..255       cfgF64[24]        : [0]=actualCellS, [1]=cellM, [2]=circM, [3]=uLimit,
;;                                     [4]=spawnThreshold, [5]=invTwoStep
;;   256..2559     recAbsS[288]      (f64)
;;   2560..4863    recU[288]         (f64)
;;   4864..23295   recProps[288*8]   (f64, 64 B stride: hoverHM, dartSpanM, dartDirS, dartDirU, wingspanM, phase, dartFreqHz, paletteMix)
;;   23296..24447  sortIdx[288]      (i32)
;;   24448..25599  sortDistSq[288]   (f32)
;;   25600..32511  packed[144*12]    (f32, 48 B stride)
;;   32512..34559  candCellS[256]    (f64)
;;   34560..36607  candCellU[256]    (f64)
;;   36608..38655  candHCell[256]    (i64)
;;   38656..39679  candCountIn[256]  (i32)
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

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Horner degree-10 cosine on |x| <= 0.45 (< 1.5e-13 max error).
  (func $cosSmall (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.add (f64.const 1.0)
      (f64.mul (local.get $x2)
        (f64.add (f64.const -0.5)
          (f64.mul (local.get $x2)
            (f64.add (f64.const 0.041666666666666664)
              (f64.mul (local.get $x2)
                (f64.add (f64.const -0.001388888888888889)
                  (f64.mul (local.get $x2)
                    (f64.add (f64.const 0.0000248015873015873)
                      (f64.mul (local.get $x2) (f64.const -2.755731922398589e-7)))))))))))
  )

  ;; Horner degree-11 sine on |x| <= 0.45 (< 5e-15 max error).
  (func $sinSmall (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul (local.get $x)
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $x2)
          (f64.add (f64.const -0.16666666666666666)
            (f64.mul (local.get $x2)
              (f64.add (f64.const 0.008333333333333333)
                (f64.mul (local.get $x2)
                  (f64.add (f64.const -0.0001984126984126984)
                    (f64.mul (local.get $x2)
                      (f64.add (f64.const 0.0000027557319223985893)
                        (f64.mul (local.get $x2) (f64.const -2.505210838544172e-8))))))))))))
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
  ;; Option B window exclusion, and emits surviving pre-probe cells into candidate arrays.
  (func (export "prepDragonflyCells") (result i32)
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
    (local $countIn i32)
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
    (if (i32.lt_s (local.get $maxPerCell) (i32.const 2))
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

    (local.set $seedBig (i64.mul (local.get $seed64) (i64.const 6364136223846793005))) ;; 0x5851f42d4c957f2d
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

            (local.set $countIn
              (i32.add (i32.const 2)
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.mul
                      (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x41))))
                      (f64.convert_i32_s (i32.sub (local.get $maxPerCell) (i32.const 1))))))))

            (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
            (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
            (f64.store offset=32512 (local.get $fOff) (local.get $cellCenterS))
            (f64.store offset=34560 (local.get $fOff) (local.get $cellCenterU))
            (i64.store offset=36608 (local.get $fOff) (local.get $hCell))
            (i32.store offset=38656 (local.get $iOff) (local.get $countIn))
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

  ;; Evaluates shoreline margin + gradient tangent and spawns dragonfly records with native i64
  ;; SplitMix64 + Option B window exclusion.
  (func (export "evalDragonflyCell")
    (param $candIdx i32)
    (param $hC f64)
    (param $hSP f64)
    (param $hSM f64)
    (param $hUP f64)
    (param $hUM f64)
    (param $recordCount i32)
    (result i32)

    (local $pairs i32)
    (local $actualCellS f64)
    (local $cellM f64)
    (local $circM f64)
    (local $uLimit f64)
    (local $invTwoStep f64)
    (local $fOff i32)
    (local $iOff i32)
    (local $cellCenterS f64)
    (local $cellCenterU f64)
    (local $hCell i64)
    (local $countIn i32)
    (local $minH f64)
    (local $maxH f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $ax f64)
    (local $ay f64)
    (local $hi f64)
    (local $gradLen f64)
    (local $baseTanS f64)
    (local $baseTanU f64)
    (local $surfaceBase f64)
    (local $b i32)
    (local $hB i64)
    (local $offS f64)
    (local $offU f64)
    (local $bugS f64)
    (local $bugU f64)
    (local $dartSpan f64)
    (local $jitterAng f64)
    (local $ca f64)
    (local $sa f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $liftM f64)
    (local $rOff i32)
    (local $pOff i32)

    (if (i32.lt_s (local.get $recordCount) (i32.const 0))
      (then (local.set $recordCount (i32.const 0)))
    )
    (if (i32.ge_s (local.get $recordCount) (i32.const 288))
      (then (return (i32.const 288)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 256)))
      (then (return (local.get $recordCount)))
    )

    (if (i32.eqz (call $isFinite (local.get $hC))) (then (return (local.get $recordCount))))
    (if (i32.or (f64.lt (local.get $hC) (f64.const -2.5)) (f64.gt (local.get $hC) (f64.const 3.5)))
      (then (return (local.get $recordCount)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $hSP)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $hSM)))
          (i32.or (i32.eqz (call $isFinite (local.get $hUP))) (i32.eqz (call $isFinite (local.get $hUM))))))
      (then (return (local.get $recordCount)))
    )

    (local.set $minH
      (f64.min (local.get $hC)
        (f64.min (local.get $hSP)
          (f64.min (local.get $hSM) (f64.min (local.get $hUP) (local.get $hUM))))))
    (local.set $maxH
      (f64.max (local.get $hC)
        (f64.max (local.get $hSP)
          (f64.max (local.get $hSM) (f64.max (local.get $hUP) (local.get $hUM))))))
    (if (i32.or (f64.gt (local.get $minH) (f64.const 0.35)) (f64.lt (local.get $maxH) (f64.const 0.0)))
      (then (return (local.get $recordCount)))
    )

    (local.set $pairs (i32.load offset=20 (i32.const 0)))
    (local.set $actualCellS (f64.load offset=64 (i32.const 0)))
    (local.set $cellM (f64.load offset=72 (i32.const 0)))
    (local.set $circM (f64.load offset=80 (i32.const 0)))
    (local.set $uLimit (f64.load offset=88 (i32.const 0)))
    (local.set $invTwoStep (f64.load offset=104 (i32.const 0)))

    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (local.get $recordCount)))
    )

    (local.set $fOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $iOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $cellCenterS (f64.load offset=32512 (local.get $fOff)))
    (local.set $cellCenterU (f64.load offset=34560 (local.get $fOff)))
    (local.set $hCell (i64.load offset=36608 (local.get $fOff)))
    (local.set $countIn (i32.load offset=38656 (local.get $iOff)))
    (if (i32.le_s (local.get $countIn) (i32.const 0))
      (then (return (local.get $recordCount)))
    )

    (local.set $gradS (f64.mul (f64.sub (local.get $hSP) (local.get $hSM)) (local.get $invTwoStep)))
    (local.set $gradU (f64.mul (f64.sub (local.get $hUP) (local.get $hUM)) (local.get $invTwoStep)))
    (local.set $ax (f64.abs (local.get $gradS)))
    (local.set $ay (f64.abs (local.get $gradU)))
    (local.set $hi (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.gt (local.get $hi) (f64.const 1e150))
      (then
        (local.set $ax (f64.div (local.get $gradS) (local.get $hi)))
        (local.set $ay (f64.div (local.get $gradU) (local.get $hi)))
        (local.set $gradLen
          (f64.mul (local.get $hi) (f64.sqrt (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay))))))
      )
      (else
        (local.set $gradLen
          (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
      )
    )

    (if (f64.gt (local.get $gradLen) (f64.const 1e-4))
      (then
        (local.set $baseTanS (f64.div (f64.neg (local.get $gradU)) (local.get $gradLen)))
        (local.set $baseTanU (f64.div (local.get $gradS) (local.get $gradLen)))
      )
      (else
        (local.set $baseTanS (f64.const 1.0))
        (local.set $baseTanU (f64.const 0.0))
      )
    )
    (local.set $surfaceBase (f64.max (f64.const 0.0) (local.get $hC)))

    (local.set $b (i32.const 0))
    (loop $birdLoop
      (block $nextBird
        (local.set $hB
          (call $mix64
            (i64.xor
              (local.get $hCell)
              (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const -7723592293110705685))))) ;; 0x94d049bb133111eb

        (local.set $offS
          (f64.mul
            (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.5)) (local.get $actualCellS))
            (f64.const 0.78)))
        (local.set $offU
          (f64.mul
            (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (local.get $cellM))
            (f64.const 0.78)))
        (local.set $bugS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $offS)) (local.get $circM)))
        (local.set $bugU (f64.add (local.get $cellCenterU) (local.get $offU)))
        (if (f64.gt (f64.abs (local.get $bugU)) (local.get $uLimit))
          (then (br $nextBird))
        )

        (local.set $dartSpan
          (f64.add (f64.const 2.0)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 3.2))))
        (if
          (i32.or
            (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $bugS))
            (i32.or
              (call $isInWindow (local.get $circM) (local.get $pairs)
                (call $floorMod (f64.add (local.get $bugS) (local.get $dartSpan)) (local.get $circM)))
              (call $isInWindow (local.get $circM) (local.get $pairs)
                (call $floorMod (f64.sub (local.get $bugS) (local.get $dartSpan)) (local.get $circM)))))
          (then (br $nextBird))
        )

        (local.set $jitterAng
          (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x04)))) (f64.const 0.5)) (f64.const 0.9)))
        (local.set $ca (call $cosSmall (local.get $jitterAng)))
        (local.set $sa (call $sinSmall (local.get $jitterAng)))
        (local.set $dirS (f64.sub (f64.mul (local.get $baseTanS) (local.get $ca)) (f64.mul (local.get $baseTanU) (local.get $sa))))
        (local.set $dirU (f64.add (f64.mul (local.get $baseTanS) (local.get $sa)) (f64.mul (local.get $baseTanU) (local.get $ca))))
        (local.set $liftM
          (f64.add (f64.const 0.45)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x05)))) (f64.const 3.75))))

        (local.set $rOff (i32.shl (local.get $recordCount) (i32.const 3)))
        (f64.store offset=256 (local.get $rOff) (local.get $bugS))
        (f64.store offset=2560 (local.get $rOff) (local.get $bugU))

        (local.set $pOff (i32.shl (local.get $recordCount) (i32.const 6)))
        (f64.store offset=4864 (local.get $pOff) (f64.add (local.get $surfaceBase) (local.get $liftM)))
        (f64.store offset=4872 (local.get $pOff) (local.get $dartSpan))
        (f64.store offset=4880 (local.get $pOff) (local.get $dirS))
        (f64.store offset=4888 (local.get $pOff) (local.get $dirU))
        (f64.store offset=4896 (local.get $pOff)
          (f64.add (f64.const 0.24)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x06)))) (f64.const 0.14))))
        (f64.store offset=4904 (local.get $pOff) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x07)))))
        (f64.store offset=4912 (local.get $pOff)
          (f64.add (f64.const 0.26)
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x08)))) (f64.const 0.16))))
        (f64.store offset=4920 (local.get $pOff) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x09)))))

        (local.set $recordCount (i32.add (local.get $recordCount) (i32.const 1)))
      )
      (local.set $b (i32.add (local.get $b) (i32.const 1)))
      (br_if $birdLoop (i32.and (i32.lt_s (local.get $b) (local.get $countIn)) (i32.lt_s (local.get $recordCount) (i32.const 288))))
    )

    (local.get $recordCount)
  )

  ;; Filters cached dragonflies by maxRadius, partial-sorts closest `cap` instances,
  ;; and packs camera-relative `packed[144 * 12]` floats directly into linear memory.
  (func (export "packDragonflyInstances")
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
    (if (i32.gt_s (local.get $recordCount) (i32.const 288))
      (then (local.set $recordCount (i32.const 288)))
    )
    (if (i32.le_s (local.get $cap) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $cap) (i32.const 144))
      (then (local.set $cap (i32.const 144)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camAbsS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $maxR))) (f64.le (local.get $maxR) (f64.const 0.0)))
      (then (local.set $maxR (f64.const 105.0)))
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
      (local.set $du (f64.sub (f64.load offset=2560 (local.get $rOff)) (local.get $camU)))
      (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
      (if (f64.le (local.get $dSq) (local.get $maxRSq))
        (then
          (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
          (i32.store offset=23296 (local.get $iOff) (local.get $i))
          (f32.store offset=24448 (local.get $iOff) (f32.demote_f64 (local.get $dSq)))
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
          (local.set $bestD (f32.load offset=24448 (local.get $iOff)))
          (local.set $j (i32.add (local.get $i) (i32.const 1)))
          (if (i32.lt_s (local.get $j) (local.get $candCount))
            (then
              (loop $sortInner
                (local.set $jOff (i32.shl (local.get $j) (i32.const 2)))
                (local.set $dF (f32.load offset=24448 (local.get $jOff)))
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
              (local.set $ti (i32.load offset=23296 (local.get $iOff)))
              (i32.store offset=23296 (local.get $iOff) (i32.load offset=23296 (local.get $jOff)))
              (i32.store offset=23296 (local.get $jOff) (local.get $ti))
              (local.set $td (f32.load offset=24448 (local.get $iOff)))
              (f32.store offset=24448 (local.get $iOff) (local.get $bestD))
              (f32.store offset=24448 (local.get $jOff) (local.get $td))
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
      (local.set $idx (i32.load offset=23296 (local.get $iOff)))
      (local.set $rOff (i32.shl (local.get $idx) (i32.const 3)))
      (local.set $ds (call $floorMod (f64.sub (f64.load offset=256 (local.get $rOff)) (local.get $camAbsS)) (local.get $circM)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
      )
      (local.set $du (f64.sub (f64.load offset=2560 (local.get $rOff)) (local.get $camU)))
      (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load offset=24448 (local.get $iOff)))))
      (local.set $distFade
        (f64.mul
          (call $smoothstep (f64.const 1.0) (f64.const 4.0) (local.get $dist))
          (f64.sub (f64.const 1.0) (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.65)) (local.get $maxR) (local.get $dist)))))

      (local.set $pOff (i32.shl (local.get $idx) (i32.const 6)))
      (local.set $outOff (i32.mul (local.get $i) (i32.const 48)))
      ;; vec4 posSpan: ds, du, hoverHM, dartSpanM
      (f32.store offset=25600 (local.get $outOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=25604 (local.get $outOff) (f32.demote_f64 (local.get $du)))
      (f32.store offset=25608 (local.get $outOff) (f32.demote_f64 (f64.load offset=4864 (local.get $pOff))))
      (f32.store offset=25612 (local.get $outOff) (f32.demote_f64 (f64.load offset=4872 (local.get $pOff))))
      ;; vec4 dirWing: dartDirS, dartDirU, wingspanM, phase
      (f32.store offset=25616 (local.get $outOff) (f32.demote_f64 (f64.load offset=4880 (local.get $pOff))))
      (f32.store offset=25620 (local.get $outOff) (f32.demote_f64 (f64.load offset=4888 (local.get $pOff))))
      (f32.store offset=25624 (local.get $outOff) (f32.demote_f64 (f64.load offset=4896 (local.get $pOff))))
      (f32.store offset=25628 (local.get $outOff) (f32.demote_f64 (f64.load offset=4904 (local.get $pOff))))
      ;; vec4 style: dartFreqHz, paletteMix, distFade, unused
      (f32.store offset=25632 (local.get $outOff) (f32.demote_f64 (f64.load offset=4912 (local.get $pOff))))
      (f32.store offset=25636 (local.get $outOff) (f32.demote_f64 (f64.load offset=4920 (local.get $pOff))))
      (f32.store offset=25640 (local.get $outOff) (f32.demote_f64 (local.get $distFade)))
      (f32.store offset=25644 (local.get $outOff) (f32.const 0.0))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $packLoop (i32.lt_s (local.get $i) (local.get $visibleCount)))
    )

    (local.get $visibleCount)
  )
)
