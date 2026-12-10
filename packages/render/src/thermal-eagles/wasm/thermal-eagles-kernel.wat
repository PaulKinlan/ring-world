;; Zero-import <= 4,096 B WAT/WASM placement & packing kernel for `ThermalEaglesPass`
;; (`packages/render/src/thermal-eagles/placement.ts`, Refs #736, #3111).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..127       f64 cfgF64[16]:
;;                  [0] circumferenceM, [1] actualCellS, [2] uLimit,
;;                  [3] spawnThreshold, [4] cylCeilingM, [5] camAbsS, [6] camU,
;;                  [7] maxR (760.0)
;;   256..319     i32 cfgI32[16]:
;;                  [0] pairs, [1] camCellS, [2] camCellU, [3] cellsAround,
;;                  [4] maxKettleSize, [5] seedLo, [6] seedHi,
;;                  [7] probeCount, [8] recordCount, [9] cap
;;   512..2559    f64 candOrbitS[256]
;;   2560..4607   f64 candOrbitU[256]
;;   4608..6655   i64 candHCell[256]
;;   6656..8703   f64 candHC[256] (populated by JS heightSampler; < 18.0 skipped)
;;   8704..10239  f64 recAbsS[192]
;;   10240..11775 f64 recU[192]
;;   11776..13311 f64 recBaseAltH[192]
;;   13312..14847 f64 recOrbitR[192]
;;   14848..16383 f64 recClimbSpan[192]
;;   16384..17919 f64 recWingspan[192]
;;   17920..19455 f64 recPhase[192]
;;   19456..20991 f64 recAngSpeed[192]
;;   20992..22527 f64 recVariant[192]
;;   22528..23295 i32 sortIdx[192]
;;   23296..24063 f32 sortDistSq[192]
;;   24064..28671 f32 outPacked[1152] (96 * 12 floats)
;;   28672..30207 f64 tmpDS[192] (cached wrapped ds by rec idx during packThermalInstances)
;;   30208..31743 f64 tmpDU[192] (cached du by rec idx during packThermalInstances)

(module
  (memory (export "mem") 1 1)

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.div (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11))) (f64.const 0x1p53))
  )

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

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $circM f64) (result f64)
    (local $d f64)
    (local.set $d (call $floorMod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $circM)))
    (if (f64.gt (local.get $d) (f64.mul (f64.const 0.5) (local.get $circM)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
    )
    (local.get $d)
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (f64.min (local.get $v) (f64.const 1.0))
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $isStrip (param $sNorm f64) (param $pairsF f64) (result i32)
    (f64.ge (call $floorMod1 (f64.mul (call $floorMod1 (local.get $sNorm)) (local.get $pairsF))) (f64.const 0.5))
  )

  (func $isInWindow (param $absSM f64) (param $circM f64) (param $pairs i32) (result i32)
    (local $pairsF f64)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circM)) (local.get $circM)))
    (if (call $isStrip (local.get $sNorm) (local.get $pairsF)) (then (return (i32.const 1))))
    (local.set $margin (f64.div (f64.const 0.015) (local.get $pairsF)))
    (if (call $isStrip (call $floorMod1 (f64.sub (local.get $sNorm) (local.get $margin))) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (call $isStrip (call $floorMod1 (f64.add (local.get $sNorm) (local.get $margin))) (local.get $pairsF))
  )

  ;; Generates candidate ridge probe cells in exact concentric shell order (0..7).
  ;; Returns candidate count (<= 225) stored in cfgI32[7].
  (func (export "prepareThermalProbes") (result i32)
    (local $circM f64)
    (local $actualCellS f64)
    (local $uLimit f64)
    (local $spawnThresh f64)
    (local $pairs i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $cellsAround i32)
    (local $seedBig i64)
    (local $ringDist i32)
    (local $dcu i32)
    (local $dcs i32)
    (local $cu i32)
    (local $cs i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $hCell i64)
    (local $jS f64)
    (local $jU f64)
    (local $orbitS f64)
    (local $orbitU f64)
    (local $count i32)
    (local $k8 i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $actualCellS (f64.load (i32.const 8)))
    (local.set $uLimit (f64.load (i32.const 16)))
    (local.set $spawnThresh (f64.load (i32.const 24)))

    (local.set $pairs (i32.load (i32.const 256)))
    (local.set $camCellS (i32.load (i32.const 260)))
    (local.set $camCellU (i32.load (i32.const 264)))
    (local.set $cellsAround (i32.load (i32.const 268)))
    (local.set $seedBig (i64.mul (i64.load (i32.const 276)) (i64.const 0x7f4a7c15f39cc061)))

    (local.set $count (i32.const 0))
    (local.set $ringDist (i32.const 0))
    (block $rdDone
      (loop $rdLp
        (br_if $rdDone (i32.gt_s (local.get $ringDist) (i32.const 7)))
        (local.set $dcu (i32.sub (i32.const 0) (local.get $ringDist)))
        (block $dcuDone
          (loop $dcuLp
            (br_if $dcuDone (i32.gt_s (local.get $dcu) (local.get $ringDist)))
            (local.set $dcs (i32.sub (i32.const 0) (local.get $ringDist)))
            (block $dcsDone
              (loop $dcsLp
                (br_if $dcsDone (i32.gt_s (local.get $dcs) (local.get $ringDist)))
                (block $contCell
                  ;; Only ring boundary matching max(|dcs|, |dcu|) === ringDist and dcs^2+dcu^2 <= 56.25
                  (if
                    (i32.ne
                      (select (local.get $dcs) (i32.sub (i32.const 0) (local.get $dcs)) (i32.ge_s (local.get $dcs) (i32.const 0)))
                      (local.get $ringDist)
                    )
                    (then
                      (br_if $contCell
                        (i32.ne
                          (select (local.get $dcu) (i32.sub (i32.const 0) (local.get $dcu)) (i32.ge_s (local.get $dcu) (i32.const 0)))
                          (local.get $ringDist)
                        )
                      )
                    )
                  )
                  (br_if $contCell
                    (i32.gt_s
                      (i32.add (i32.mul (local.get $dcs) (local.get $dcs)) (i32.mul (local.get $dcu) (local.get $dcu)))
                      (i32.const 56)
                    )
                  )

                  (local.set $cu (i32.add (local.get $camCellU) (local.get $dcu)))
                  (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.5)) (f64.const 110.0)))
                  (br_if $contCell (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $uLimit)))

                  (local.set $cs (i32.rem_s (i32.add (local.get $camCellS) (local.get $dcs)) (local.get $cellsAround)))
                  (if (i32.lt_s (local.get $cs) (i32.const 0))
                    (then (local.set $cs (i32.add (local.get $cs) (local.get $cellsAround))))
                  )
                  (local.set $cellCenterS (f64.mul (f64.add (f64.convert_i32_s (local.get $cs)) (f64.const 0.5)) (local.get $actualCellS)))
                  (br_if $contCell (call $isInWindow (local.get $cellCenterS) (local.get $circM) (local.get $pairs)))

                  (local.set $hCell
                    (call $mix64
                      (i64.xor
                        (local.get $seedBig)
                        (i64.xor
                          (i64.mul (i64.extend_i32_s (local.get $cs)) (i64.const 0x9e3779b185ebca87))
                          (i64.mul (i64.extend_i32_s (i32.add (local.get $cu) (i32.const 0x400000))) (i64.const 0xc2b2ae3d27d4eb4f))
                        )
                      )
                    )
                  )
                  (br_if $contCell (f64.gt (call $u01 (local.get $hCell)) (local.get $spawnThresh)))

                  (local.set $jS
                    (f64.mul
                      (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x11)))) (f64.const 0.5))
                      (f64.mul (local.get $actualCellS) (f64.const 0.6))
                    )
                  )
                  (local.set $jU
                    (f64.mul
                      (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x22)))) (f64.const 0.5))
                      (f64.const 66.0)
                    )
                  )
                  (local.set $orbitS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jS)) (local.get $circM)))
                  (local.set $orbitU (f64.add (local.get $cellCenterU) (local.get $jU)))
                  (br_if $contCell (f64.gt (f64.abs (local.get $orbitU)) (local.get $uLimit)))

                  (local.set $k8 (i32.shl (local.get $count) (i32.const 3)))
                  (f64.store (i32.add (i32.const 512) (local.get $k8)) (local.get $orbitS))
                  (f64.store (i32.add (i32.const 2560) (local.get $k8)) (local.get $orbitU))
                  (i64.store (i32.add (i32.const 4608) (local.get $k8)) (local.get $hCell))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
                (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
                (br $dcsLp)
              )
            )
            (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
            (br $dcuLp)
          )
        )
        (local.set $ringDist (i32.add (local.get $ringDist) (i32.const 1)))
        (br $rdLp)
      )
    )
    (i32.store (i32.const 284) (local.get $count))
    (local.get $count)
  )

  ;; Expands valid ridge probes (candHC[i] >= 18.0) into up to 192 cached ThermalEagleRecords.
  ;; Returns recordCount stored in cfgI32[8].
  (func (export "buildThermalRecords") (param $probeCount i32) (result i32)
    (local $circM f64)
    (local $cylCeil f64)
    (local $pairs i32)
    (local $maxKettle i32)
    (local $recCount i32)
    (local $i i32)
    (local $k8 i32)
    (local $hC f64)
    (local $orbitS f64)
    (local $orbitU f64)
    (local $hCell i64)
    (local $kettleOrbitR f64)
    (local $kettleSpeed f64)
    (local $kettleCount i32)
    (local $basePhase f64)
    (local $kettleBaseLift f64)
    (local $b i32)
    (local $hB i64)
    (local $birdOrbitR f64)
    (local $tierLift f64)
    (local $climbSpan f64)
    (local $rawAltH f64)
    (local $r8 i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $cylCeil (f64.load (i32.const 32)))
    (local.set $pairs (i32.load (i32.const 256)))
    (local.set $maxKettle (i32.load (i32.const 272)))
    (local.set $recCount (i32.const 0))

    (local.set $i (i32.const 0))
    (block $probesDone
      (loop $probesLp
        (br_if $probesDone (i32.ge_s (local.get $i) (local.get $probeCount)))
        (br_if $probesDone (i32.ge_s (local.get $recCount) (i32.const 192)))
        (block $contProbe
          (local.set $k8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $hC (f64.load (i32.add (i32.const 6656) (local.get $k8))))
          (br_if $contProbe (f64.lt (local.get $hC) (f64.const 18.0)))

          (local.set $orbitS (f64.load (i32.add (i32.const 512) (local.get $k8))))
          (local.set $orbitU (f64.load (i32.add (i32.const 2560) (local.get $k8))))
          (local.set $hCell (i64.load (i32.add (i32.const 4608) (local.get $k8))))

          (local.set $kettleOrbitR
            (f64.add (f64.const 35.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x33)))) (f64.const 60.0)))
          )
          (br_if $contProbe (call $isInWindow (local.get $orbitS) (local.get $circM) (local.get $pairs)))
          (br_if $contProbe (call $isInWindow (call $floorMod (f64.add (local.get $orbitS) (local.get $kettleOrbitR)) (local.get $circM)) (local.get $circM) (local.get $pairs)))
          (br_if $contProbe (call $isInWindow (call $floorMod (f64.sub (local.get $orbitS) (local.get $kettleOrbitR)) (local.get $circM)) (local.get $circM) (local.get $pairs)))

          (local.set $kettleSpeed
            (f64.mul
              (f64.add (f64.const 0.14) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x55)))) (f64.const 0.12)))
              (select (f64.const 1.0) (f64.const -1.0) (f64.gt (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x44)))) (f64.const 0.5)))
            )
          )
          (local.set $kettleCount
            (i32.add
              (i32.const 1)
              (i32.trunc_f64_s (f64.floor (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x66)))) (f64.convert_i32_s (local.get $maxKettle)))))
            )
          )
          (local.set $basePhase (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x77)))))
          (local.set $kettleBaseLift
            (f64.add (f64.const 42.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x88)))) (f64.const 120.0)))
          )

          (local.set $b (i32.const 0))
          (block $birdsDone
            (loop $birdsLp
              (br_if $birdsDone (i32.ge_s (local.get $b) (local.get $kettleCount)))
              (br_if $birdsDone (i32.ge_s (local.get $recCount) (i32.const 192)))
              (block $contBird
                (local.set $hB
                  (call $mix64 (i64.xor (local.get $hCell) (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const 0x94d049bb133111eb))))
                )
                (local.set $birdOrbitR
                  (f64.min
                    (f64.const 95.0)
                    (f64.max
                      (f64.const 35.0)
                      (f64.mul (local.get $kettleOrbitR) (f64.add (f64.const 0.88) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.24))))
                    )
                  )
                )
                (br_if $contBird (call $isInWindow (call $floorMod (f64.add (local.get $orbitS) (local.get $birdOrbitR)) (local.get $circM)) (local.get $circM) (local.get $pairs)))
                (br_if $contBird (call $isInWindow (call $floorMod (f64.sub (local.get $orbitS) (local.get $birdOrbitR)) (local.get $circM)) (local.get $circM) (local.get $pairs)))

                (local.set $tierLift
                  (f64.add
                    (f64.add (local.get $kettleBaseLift) (f64.mul (f64.convert_i32_s (local.get $b)) (f64.const 24.0)))
                    (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 18.0))
                  )
                )
                (local.set $climbSpan
                  (f64.add (f64.const 24.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 36.0)))
                )
                (local.set $rawAltH
                  (f64.add
                    (local.get $hC)
                    (f64.min (f64.sub (f64.const 280.0) (local.get $climbSpan)) (f64.max (f64.const 40.0) (local.get $tierLift)))
                  )
                )
                (br_if $contBird (f64.gt (f64.add (local.get $rawAltH) (local.get $climbSpan)) (local.get $cylCeil)))

                (local.set $r8 (i32.shl (local.get $recCount) (i32.const 3)))
                (f64.store (i32.add (i32.const 8704) (local.get $r8)) (local.get $orbitS))
                (f64.store (i32.add (i32.const 10240) (local.get $r8)) (local.get $orbitU))
                (f64.store (i32.add (i32.const 11776) (local.get $r8)) (local.get $rawAltH))
                (f64.store (i32.add (i32.const 13312) (local.get $r8)) (local.get $birdOrbitR))
                (f64.store (i32.add (i32.const 14848) (local.get $r8)) (local.get $climbSpan))
                (f64.store (i32.add (i32.const 16384) (local.get $r8))
                  (f64.add (f64.const 2.4) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x04)))) (f64.const 1.4)))
                )
                (f64.store (i32.add (i32.const 17920) (local.get $r8))
                  (call $floorMod1
                    (f64.add
                      (f64.add (local.get $basePhase) (f64.div (f64.convert_i32_s (local.get $b)) (f64.convert_i32_s (local.get $kettleCount))))
                      (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x05)))) (f64.const 0.12))
                    )
                  )
                )
                (f64.store (i32.add (i32.const 19456) (local.get $r8))
                  (f64.mul (local.get $kettleSpeed) (f64.add (f64.const 0.94) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x06)))) (f64.const 0.12))))
                )
                (f64.store (i32.add (i32.const 20992) (local.get $r8)) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x07)))))
                (local.set $recCount (i32.add (local.get $recCount) (i32.const 1)))
              )
              (local.set $b (i32.add (local.get $b) (i32.const 1)))
              (br $birdsLp)
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $probesLp)
      )
    )
    (i32.store (i32.const 288) (local.get $recCount))
    (local.get $recCount)
  )

  ;; Warm-frame 0-alloc radial cull, selection sort (when cand > cap), and 12-float instance pack.
  ;; Returns visibleCount (0..cap).
  (func (export "packThermalInstances") (result i32)
    (local $circM f64)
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
    (local $d f32)
    (local $camInRange i32)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $dSq f64)
    (local $dist f64)
    (local $distFade f64)
    (local $outAddr i32)
    (local $ti i32)
    (local $td f32)
    (local $idx i32)
    (local $r8 i32)
    (local $jPtr i32)
    (local $endPtr i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $camAbsS (f64.load (i32.const 40)))
    (local.set $camU (f64.load (i32.const 48)))
    (local.set $maxR (f64.load (i32.const 56)))
    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))
    (local.set $recCount (i32.load (i32.const 288)))
    (local.set $cap (i32.load (i32.const 292)))
    (if (i32.le_s (local.get $recCount) (i32.const 0)) (then (return (i32.const 0))))

    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $circM)))
    (local.set $camInRange (i32.and (f64.ge (local.get $camAbsS) (f64.const 0.0)) (f64.lt (local.get $camAbsS) (local.get $circM))))

    (local.set $candCount (i32.const 0))
    (local.set $i (i32.const 0))
    (block $filterDone
      (loop $filterLp
        (br_if $filterDone (i32.ge_s (local.get $i) (local.get $recCount)))
        (local.set $r8 (i32.shl (local.get $i) (i32.const 3)))
        (if (local.get $camInRange)
          (then
            (local.set $ds (f64.sub (f64.load (i32.add (i32.const 8704) (local.get $r8))) (local.get $camAbsS)))
            (if (f64.lt (local.get $ds) (f64.const 0.0)) (then (local.set $ds (f64.add (local.get $ds) (local.get $circM)))))
            (if (f64.ge (local.get $ds) (local.get $circM)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM)))))
            (if (f64.gt (local.get $ds) (local.get $halfC)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM)))))
            (local.set $ds (f64.add (local.get $ds) (f64.const 0.0)))
          )
          (else
            (local.set $ds (call $wrapDeltaS (local.get $camAbsS) (f64.load (i32.add (i32.const 8704) (local.get $r8))) (local.get $circM)))
          )
        )
        (local.set $du (f64.sub (f64.load (i32.add (i32.const 10240) (local.get $r8))) (local.get $camU)))
        (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
        (if (f64.le (local.get $dSq) (local.get $maxRSq))
          (then
            (f64.store (i32.add (i32.const 28672) (local.get $r8)) (local.get $ds))
            (f64.store (i32.add (i32.const 30208) (local.get $r8)) (local.get $du))
            (i32.store (i32.add (i32.const 22528) (i32.shl (local.get $candCount) (i32.const 2))) (local.get $i))
            (f32.store (i32.add (i32.const 23296) (i32.shl (local.get $candCount) (i32.const 2))) (f32.demote_f64 (local.get $dSq)))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $filterLp)
      )
    )

    (if (i32.eqz (local.get $candCount)) (then (return (i32.const 0))))
    (local.set $visCount (select (local.get $candCount) (local.get $cap) (i32.le_s (local.get $candCount) (local.get $cap))))

    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $endPtr (i32.add (i32.const 23296) (i32.shl (local.get $candCount) (i32.const 2))))
        (local.set $i (i32.const 0))
        (block $sortDone
          (loop $sortLp
            (br_if $sortDone (i32.ge_s (local.get $i) (local.get $visCount)))
            (local.set $best (local.get $i))
            (local.set $bestD (f32.load (i32.add (i32.const 23296) (i32.shl (local.get $i) (i32.const 2)))))
            (local.set $j (i32.add (local.get $i) (i32.const 1)))
            (local.set $jPtr (i32.add (i32.const 23296) (i32.shl (local.get $j) (i32.const 2))))
            (block $innerDone
              (loop $innerLp
                (br_if $innerDone (i32.ge_s (local.get $jPtr) (local.get $endPtr)))
                (local.set $d (f32.load (local.get $jPtr)))
                (if (f32.lt (local.get $d) (local.get $bestD))
                  (then
                    (local.set $bestD (local.get $d))
                    (local.set $best (local.get $j))
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (local.set $jPtr (i32.add (local.get $jPtr) (i32.const 4)))
                (br $innerLp)
              )
            )
            (if (i32.ne (local.get $best) (local.get $i))
              (then
                (local.set $ti (i32.load (i32.add (i32.const 22528) (i32.shl (local.get $i) (i32.const 2)))))
                (i32.store (i32.add (i32.const 22528) (i32.shl (local.get $i) (i32.const 2))) (i32.load (i32.add (i32.const 22528) (i32.shl (local.get $best) (i32.const 2)))))
                (i32.store (i32.add (i32.const 22528) (i32.shl (local.get $best) (i32.const 2))) (local.get $ti))
                (local.set $td (f32.load (i32.add (i32.const 23296) (i32.shl (local.get $i) (i32.const 2)))))
                (f32.store (i32.add (i32.const 23296) (i32.shl (local.get $i) (i32.const 2))) (local.get $bestD))
                (f32.store (i32.add (i32.const 23296) (i32.shl (local.get $best) (i32.const 2))) (local.get $td))
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $sortLp)
          )
        )
      )
    )

    (local.set $i (i32.const 0))
    (block $packDone
      (loop $packLp
        (br_if $packDone (i32.ge_s (local.get $i) (local.get $visCount)))
        (local.set $idx (i32.load (i32.add (i32.const 22528) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $r8 (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $ds (f64.load (i32.add (i32.const 28672) (local.get $r8))))
        (local.set $du (f64.load (i32.add (i32.const 30208) (local.get $r8))))
        (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load (i32.add (i32.const 23296) (i32.shl (local.get $i) (i32.const 2)))))))
        (local.set $distFade
          (f64.mul
            (call $smoothstep (f64.const 8.0) (f64.const 24.0) (local.get $dist))
            (f64.sub (f64.const 1.0) (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.68)) (local.get $maxR) (local.get $dist)))
          )
        )
        (local.set $outAddr (i32.add (i32.const 24064) (i32.mul (local.get $i) (i32.const 48))))
        (f32.store offset=0 (local.get $outAddr) (f32.demote_f64 (local.get $ds)))
        (f32.store offset=4 (local.get $outAddr) (f32.demote_f64 (local.get $du)))
        (f32.store offset=8 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 11776) (local.get $r8)))))
        (f32.store offset=12 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 13312) (local.get $r8)))))
        (f32.store offset=16 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 14848) (local.get $r8)))))
        (f32.store offset=20 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 16384) (local.get $r8)))))
        (f32.store offset=24 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 17920) (local.get $r8)))))
        (f32.store offset=28 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 19456) (local.get $r8)))))
        (f32.store offset=32 (local.get $outAddr) (f32.demote_f64 (f64.load (i32.add (i32.const 20992) (local.get $r8)))))
        (f32.store offset=36 (local.get $outAddr) (f32.demote_f64 (local.get $distFade)))
        (f32.store offset=40 (local.get $outAddr) (f32.const 0.0))
        (f32.store offset=44 (local.get $outAddr) (f32.const 0.0))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $packLp)
      )
    )
    (local.get $visCount)
  )
)
