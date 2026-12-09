;; Zero-import placement, 64-bit SplitMix64 cell/butterfly hashing, slope gating, selection sort,
;; and warm-frame packing kernel for `render/meadow-butterflies` (`?flags=meadow-butterflies`, #736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic growth).
;;
;; Memory layout (byte offsets):
;;   0..7         seedBig (i64)
;;   8..15        curHCell (i64)
;;   16..23       spawnThreshold (f64)
;;   24..27       maxPerCell (i32)
;;   32..63       candAbsS[4] (f64)
;;   64..95       candU[4] (f64)
;;   96..223      candProps[4 * 8] (f32: hoverHM, wanderR, wingspanM, phase, flapSpeed, species, headingRad, meanderSpeed)
;;   256..2559    anchorAbsS[288] (f64)
;;   2560..4863   anchorU[288] (f64)
;;   4864..14079  anchorProps[288 * 8] (f32, 32 B stride)
;;   14080..15231 sortIdx[288] (i32)
;;   15232..16383 sortDistSq[288] (f32)
;;   16384..23295 packed[144 * 12] (f32, 48 B stride)
(module
  (memory (export "mem") 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min (f64.const 1.0)
        (f64.max (f64.const 0.0)
          (f64.div
            (f64.sub (local.get $x) (local.get $edge0))
            (f64.sub (local.get $edge1) (local.get $edge0))))))
    (f64.mul (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.mul
      (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11)))
      (f64.const 1.1102230246251565e-16))
  )

  ;; Evaluates 64-bit SplitMix64 cell hash; stores curHCell @ 8 and returns 1 if spawn gate passes.
  (func (export "checkButterflyCell")
    (param $cs f64)
    (param $cu f64)
    (result i32)
    (local $hCell i64)
    (local.set $hCell
      (call $mix64
        (i64.xor
          (i64.xor
            (i64.load offset=0 (i32.const 0))
            (i64.mul (i64.trunc_f64_s (local.get $cs)) (i64.const 0x9e3779b185ebca87)))
          (i64.mul
            (i64.trunc_f64_s (f64.add (local.get $cu) (f64.const 4194304.0)))
            (i64.const 0xc2b2ae3d27d4eb4f)))))
    (if (f64.gt (call $u01 (local.get $hCell)) (f64.load offset=16 (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (i64.store offset=8 (i32.const 0) (local.get $hCell))
    (i32.const 1)
  )

  ;; Validates finite terrain probes & meadow slope <= 0.35, then generates 2..4 candidate butterflies
  ;; into cand* using native i64 hashes. Returns countInCell (0 if rejected, 2..4 if valid).
  (func (export "evalButterflyCell")
    (param $centerS f64)
    (param $centerU f64)
    (param $actualCellS f64)
    (param $circ f64)
    (param $hC f64)
    (param $hSP f64)
    (param $hSM f64)
    (param $hUP f64)
    (param $hUM f64)
    (result i32)
    (local $gradS f64)
    (local $gradU f64)
    (local $ax f64)
    (local $ay f64)
    (local $hi f64)
    (local $slope f64)
    (local $hCell i64)
    (local $cellSpecies i32)
    (local $maxPerCell i32)
    (local $countInCell i32)
    (local $b i32)
    (local $hB i64)
    (local $offS f64)
    (local $offU f64)
    (local $wanderR f64)
    (local $localGround f64)
    (local $lift f64)
    (local $speciesMix f64)
    (local $species i32)
    (local $dir f64)
    (local $fOff i32)
    (local $pOff i32)

    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz
          (i32.and
            (i32.and (call $isFinite (local.get $hSP)) (call $isFinite (local.get $hSM)))
            (i32.and (call $isFinite (local.get $hUP)) (call $isFinite (local.get $hUM)))))
      (then (return (i32.const 0)))
    )

    (local.set $gradS (f64.mul (f64.sub (local.get $hSP) (local.get $hSM)) (f64.const 0.125)))
    (local.set $gradU (f64.mul (f64.sub (local.get $hUP) (local.get $hUM)) (f64.const 0.125)))
    (local.set $ax (f64.abs (local.get $gradS)))
    (local.set $ay (f64.abs (local.get $gradU)))
    (local.set $hi (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.gt (local.get $hi) (f64.const 1e150))
      (then
        (local.set $ax (f64.div (local.get $gradS) (local.get $hi)))
        (local.set $ay (f64.div (local.get $gradU) (local.get $hi)))
        (local.set $slope
          (f64.mul (local.get $hi) (f64.sqrt (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay))))))
      )
      (else
        (local.set $slope
          (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
      )
    )
    (if (f64.gt (local.get $slope) (f64.const 0.35))
      (then (return (i32.const 0)))
    )

    (local.set $hCell (i64.load offset=8 (i32.const 0)))
    (local.set $cellSpecies
      (i32.rem_s
        (i32.trunc_f64_s (f64.floor (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x31)))) (f64.const 3.0))))
        (i32.const 3)))
    (local.set $maxPerCell (i32.load offset=24 (i32.const 0)))
    (local.set $countInCell
      (i32.add (i32.const 2)
        (i32.trunc_f64_s
          (f64.floor
            (f64.mul
              (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x42))))
              (f64.convert_i32_s (i32.sub (local.get $maxPerCell) (i32.const 1))))))))
    (if (i32.gt_s (local.get $countInCell) (i32.const 4))
      (then (local.set $countInCell (i32.const 4)))
    )

    (local.set $b (i32.const 0))
    (loop $bees
      (local.set $hB
        (call $mix64
          (i64.xor
            (local.get $hCell)
            (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const 0x94d049bb133111eb)))))
      (local.set $offS
        (f64.mul
          (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.5)) (local.get $actualCellS))
          (f64.const 0.82)))
      (local.set $offU
        (f64.mul
          (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 14.0))
          (f64.const 0.82)))

      (local.set $fOff (i32.shl (local.get $b) (i32.const 3)))
      (f64.store offset=32 (local.get $fOff) (call $floorMod (f64.add (local.get $centerS) (local.get $offS)) (local.get $circ)))
      (f64.store offset=64 (local.get $fOff) (f64.add (local.get $centerU) (local.get $offU)))

      (local.set $wanderR
        (f64.add (f64.const 1.6)
          (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 2.6))))
      (local.set $localGround
        (f64.add (local.get $hC)
          (f64.add (f64.mul (local.get $gradS) (local.get $offS)) (f64.mul (local.get $gradU) (local.get $offU)))))
      (local.set $lift
        (f64.add (f64.const 1.2)
          (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x04)))) (f64.const 7.4))))

      (local.set $speciesMix (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x08)))))
      (local.set $species
        (if (result i32) (f64.lt (local.get $speciesMix) (f64.const 0.72))
          (then (local.get $cellSpecies))
          (else (i32.rem_s (i32.trunc_f64_s (f64.floor (f64.mul (local.get $speciesMix) (f64.const 9.0)))) (i32.const 3)))))
      (local.set $dir
        (select (f64.const 1.0) (f64.const -1.0)
          (f64.gt (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x0a)))) (f64.const 0.5))))

      (local.set $pOff (i32.shl (local.get $b) (i32.const 5)))
      ;; [0]=hoverHM, [1]=wanderR, [2]=wingspanM, [3]=phase, [4]=flapSpeed, [5]=species, [6]=headingRad, [7]=meanderSpeed
      (f32.store offset=96 (local.get $pOff) (f32.demote_f64 (f64.add (local.get $localGround) (local.get $lift))))
      (f32.store offset=100 (local.get $pOff) (f32.demote_f64 (local.get $wanderR)))
      (f32.store offset=104 (local.get $pOff)
        (f32.demote_f64 (f64.add (f64.const 0.22) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x05)))) (f64.const 0.16)))))
      (f32.store offset=108 (local.get $pOff)
        (f32.demote_f64 (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x06))))))
      (f32.store offset=112 (local.get $pOff)
        (f32.demote_f64 (f64.add (f64.const 5.4) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x07)))) (f64.const 2.8)))))
      (f32.store offset=116 (local.get $pOff) (f32.convert_i32_s (local.get $species)))
      (f32.store offset=120 (local.get $pOff)
        (f32.demote_f64 (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x09)))) (f64.const 6.283185307179586))))
      (f32.store offset=124 (local.get $pOff)
        (f32.demote_f64
          (f64.mul
            (f64.add (f64.const 0.34) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x0b)))) (f64.const 0.28)))
            (local.get $dir))))

      (local.set $b (i32.add (local.get $b) (i32.const 1)))
      (br_if $bees (i32.lt_s (local.get $b) (local.get $countInCell)))
    )

    (local.get $countInCell)
  )

  ;; Culls, selects top `cap` nearest butterflies, and packs packed[144 * 12] (48 B stride).
  ;; Returns visibleCount (0..cap).
  (func (export "packButterflies")
    (param $recordCount i32)
    (param $cap i32)
    (param $camAbsS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)
    (local $i i32)
    (local $j i32)
    (local $best i32)
    (local $candCount i32)
    (local $visCount i32)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $dSq f64)
    (local $bestD f32)
    (local $dF32 f32)
    (local $idx i32)
    (local $ti i32)
    (local $td f32)
    (local $dist f64)
    (local $distFade f64)
    (local $fOff i32)
    (local $aOff i32)
    (local $pOff i32)

    (if (i32.or (i32.le_s (local.get $recordCount) (i32.const 0)) (i32.le_s (local.get $cap) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $recordCount) (i32.const 288))
      (then (local.set $recordCount (i32.const 288)))
    )
    (if (i32.gt_s (local.get $cap) (i32.const 144))
      (then (local.set $cap (i32.const 144)))
    )
    (if (i32.or (i32.eqz (f64.eq (local.get $circ) (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camAbsS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $candCount (i32.const 0))
    (local.set $i (i32.const 0))

    ;; 1. Gather records within 95 m radius
    (loop $gather
      (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
      (local.set $ds
        (call $floorMod (f64.sub (f64.load offset=256 (local.get $fOff)) (local.get $camAbsS)) (local.get $circ)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
      )
      (local.set $du (f64.sub (f64.load offset=2560 (local.get $fOff)) (local.get $camU)))
      (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
      (if (f64.le (local.get $dSq) (f64.const 9025.0))
        (then
          (local.set $aOff (i32.shl (local.get $candCount) (i32.const 2)))
          (i32.store offset=14080 (local.get $aOff) (local.get $i))
          (f32.store offset=15232 (local.get $aOff) (f32.demote_f64 (local.get $dSq)))
          (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $gather (i32.lt_s (local.get $i) (local.get $recordCount)))
    )

    (if (i32.eqz (local.get $candCount))
      (then (return (i32.const 0)))
    )

    (local.set $visCount
      (select (local.get $candCount) (local.get $cap) (i32.lt_s (local.get $candCount) (local.get $cap))))

    ;; 2. Partial selection sort when candidateCount > cap
    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $i (i32.const 0))
        (loop $outer
          (local.set $best (local.get $i))
          (local.set $bestD (f32.load offset=15232 (i32.shl (local.get $i) (i32.const 2))))
          (local.set $j (i32.add (local.get $i) (i32.const 1)))
          (loop $inner
            (local.set $dF32 (f32.load offset=15232 (i32.shl (local.get $j) (i32.const 2))))
            (if (f32.lt (local.get $dF32) (local.get $bestD))
              (then
                (local.set $bestD (local.get $dF32))
                (local.set $best (local.get $j))
              )
            )
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br_if $inner (i32.lt_s (local.get $j) (local.get $candCount)))
          )
          (if (i32.ne (local.get $best) (local.get $i))
            (then
              (local.set $aOff (i32.shl (local.get $i) (i32.const 2)))
              (local.set $pOff (i32.shl (local.get $best) (i32.const 2)))
              (local.set $ti (i32.load offset=14080 (local.get $aOff)))
              (i32.store offset=14080 (local.get $aOff) (i32.load offset=14080 (local.get $pOff)))
              (i32.store offset=14080 (local.get $pOff) (local.get $ti))
              (local.set $td (f32.load offset=15232 (local.get $aOff)))
              (f32.store offset=15232 (local.get $aOff) (local.get $bestD))
              (f32.store offset=15232 (local.get $pOff) (local.get $td))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br_if $outer (i32.lt_s (local.get $i) (local.get $visCount)))
        )
      )
    )

    ;; 3. Pack sorted survivors into packed[144 * 12]
    (local.set $i (i32.const 0))
    (loop $pack
      (local.set $aOff (i32.shl (local.get $i) (i32.const 2)))
      (local.set $idx (i32.load offset=14080 (local.get $aOff)))
      (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load offset=15232 (local.get $aOff)))))

      (local.set $fOff (i32.shl (local.get $idx) (i32.const 3)))
      (local.set $ds
        (call $floorMod (f64.sub (f64.load offset=256 (local.get $fOff)) (local.get $camAbsS)) (local.get $circ)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
      )
      (local.set $du (f64.sub (f64.load offset=2560 (local.get $fOff)) (local.get $camU)))

      (local.set $distFade
        (f64.mul
          (call $smoothstep (f64.const 1.2) (f64.const 4.5) (local.get $dist))
          (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 61.75) (f64.const 95.0) (local.get $dist)))))

      (local.set $aOff (i32.shl (local.get $idx) (i32.const 5)))
      (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))

      ;; vec4 posWander: ds, du, hoverHM, wanderRadiusM
      (f32.store offset=16384 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=16388 (local.get $pOff) (f32.demote_f64 (local.get $du)))
      (f32.store offset=16392 (local.get $pOff) (f32.load offset=4864 (local.get $aOff)))
      (f32.store offset=16396 (local.get $pOff) (f32.load offset=4868 (local.get $aOff)))

      ;; vec4 wingMotion: wingspanM, phase, flapSpeed, meanderSpeed
      (f32.store offset=16400 (local.get $pOff) (f32.load offset=4872 (local.get $aOff)))
      (f32.store offset=16404 (local.get $pOff) (f32.load offset=4876 (local.get $aOff)))
      (f32.store offset=16408 (local.get $pOff) (f32.load offset=4880 (local.get $aOff)))
      (f32.store offset=16412 (local.get $pOff) (f32.load offset=4892 (local.get $aOff)))

      ;; vec4 style: species, headingRad, distFade, 0
      (f32.store offset=16416 (local.get $pOff) (f32.load offset=4884 (local.get $aOff)))
      (f32.store offset=16420 (local.get $pOff) (f32.load offset=4888 (local.get $aOff)))
      (f32.store offset=16424 (local.get $pOff) (f32.demote_f64 (local.get $distFade)))
      (f32.store offset=16428 (local.get $pOff) (f32.const 0.0))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pack (i32.lt_s (local.get $i) (local.get $visCount)))
    )

    (local.get $visCount)
  )
)
