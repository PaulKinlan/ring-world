;; Zero-import <= 4,096 B WAT/WASM placement kernel for @arcward/render `cloud-virga`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, static memory only, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..95     paramsF64[12] : [camAbsS, camU, circM, radiusM, uLimit, cellS, cellU,
;;                              minDistSq, maxDistSq, baseSpawnChance, airDensity, 0]
;;   96..127   paramsI32[8]  : [seedLow, cellsAround, camCellS, camCellU,
;;                              radiusCellsS, radiusCellsU, optBPairs, capped]
;;   256..1407 outF32[24 * 12] (1,152 B packed AoS virga shafts, 48 B/instance)

(module
  (memory (export "mem") 1 1)

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $n))))
    )
    (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $floor_mod_unit (param $a f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.floor (local.get $a))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (f64.const 1.0))))
    )
    (if (f64.ge (local.get $r) (f64.const 1.0)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $i32_floor_mod (param $a i32) (param $n i32) (result i32)
    (local $r i32)
    (local.set $r (i32.rem_s (local.get $a) (local.get $n)))
    (if (i32.lt_s (local.get $r) (i32.const 0))
      (then (local.set $r (i32.add (local.get $r) (local.get $n))))
    )
    (local.get $r)
  )

  (func $i32_abs (param $x i32) (result i32)
    (select (i32.sub (i32.const 0) (local.get $x)) (local.get $x) (i32.lt_s (local.get $x) (i32.const 0)))
  )

  (func $hash_u32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const 0x9e3779b1))
          (i32.mul (local.get $b) (i32.const 0x85ebca77)))
        (i32.mul (local.get $c) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x7feb352d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x846ca68b)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $hash_unit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.960464477539063e-8))
  )

  (func $hash_unit16 (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0xffff)))
      (f64.const 1.52587890625e-5))
  )

  (func $is_strip_phase (param $sNorm f64) (param $pairs f64) (result i32)
    (local $f f64)
    (local.set $f (call $floor_mod_unit (local.get $sNorm)))
    (f64.ge (call $floor_mod_unit (f64.mul (local.get $f) (local.get $pairs))) (f64.const 0.5))
  )

  (func $is_oneill_win (param $absS f64) (param $circ f64) (param $pairs i32) (result i32)
    (local $sNorm f64)
    (local $pf f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pf (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absS) (local.get $circ)) (local.get $circ)))
    (if (call $is_strip_phase (local.get $sNorm) (local.get $pf)) (then (return (i32.const 1))))
    (if (call $is_strip_phase (f64.sub (local.get $sNorm) (f64.const 0.015)) (local.get $pf))
      (then (return (i32.const 1))))
    (if (call $is_strip_phase (f64.add (local.get $sNorm) (f64.const 0.015)) (local.get $pf))
      (then (return (i32.const 1))))
    (i32.const 0)
  )

  (func $pack4_f64 (param $a f64) (param $b f64) (param $c f64) (param $d f64) (result v128)
    (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $a)) (local.get $b)))
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $c)) (local.get $d)))
    )
  )

  (func (export "packCloudVirga") (param $maxOut i32) (result i32)
    (local $camAbsS f64) (local $camU f64) (local $circM f64) (local $radiusM f64)
    (local $uLimit f64) (local $cellS f64) (local $cellU f64)
    (local $minDistSq f64) (local $maxDistSq f64) (local $baseSpawnChance f64) (local $airDensity f64)
    (local $seed i32) (local $cellsAround i32) (local $camCellS i32) (local $camCellU i32)
    (local $radiusCellsS i32) (local $radiusCellsU i32) (local $optBPairs i32) (local $capped i32)
    (local $maxRing i32) (local $ringIdx i32) (local $dsCell i32) (local $duCell i32)
    (local $absDs i32) (local $absDu i32)
    (local $cS i32) (local $cU i32)
    (local $h0 i32) (local $h1 i32) (local $h2 i32) (local $h3 i32) (local $h4 i32)
    (local $jitterS f64) (local $jitterU f64) (local $worldAbsS f64) (local $worldU f64)
    (local $ds f64) (local $du f64) (local $distSq f64)
    (local $slantS f64) (local $slantU f64)
    (local $topAltM f64) (local $dropHeightM f64) (local $halfWidthM f64)
    (local $density f64) (local $phase01 f64) (local $streakFreq f64) (local $rainIntensity f64)
    (local $count i32) (local $outOff i32) (local $halfCirc f64)
    (local $vh v128)

    (if (i32.le_s (local.get $maxOut) (i32.const 0)) (then (return (i32.const 0))))

    (local.set $camAbsS (f64.load (i32.const 0)))
    (local.set $camU (f64.load (i32.const 8)))
    (local.set $circM (f64.load (i32.const 16)))
    (local.set $radiusM (f64.load (i32.const 24)))
    (local.set $uLimit (f64.load (i32.const 32)))
    (local.set $cellS (f64.load (i32.const 40)))
    (local.set $cellU (f64.load (i32.const 48)))
    (local.set $minDistSq (f64.load (i32.const 56)))
    (local.set $maxDistSq (f64.load (i32.const 64)))
    (local.set $baseSpawnChance (f64.load (i32.const 72)))
    (local.set $airDensity (f64.load (i32.const 80)))

    (local.set $seed (i32.load (i32.const 96)))
    (local.set $cellsAround (i32.load (i32.const 100)))
    (local.set $camCellS (i32.load (i32.const 104)))
    (local.set $camCellU (i32.load (i32.const 108)))
    (local.set $radiusCellsS (i32.load (i32.const 112)))
    (local.set $radiusCellsU (i32.load (i32.const 116)))
    (local.set $optBPairs (i32.load (i32.const 120)))
    (local.set $capped (i32.load (i32.const 124)))

    (local.set $halfCirc (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $maxRing
      (select (local.get $radiusCellsS) (local.get $radiusCellsU)
        (i32.ge_s (local.get $radiusCellsS) (local.get $radiusCellsU))))
    (local.set $count (i32.const 0))
    (local.set $ringIdx (i32.const 0))

    (block $done
      (loop $ringLoop
        (br_if $done (i32.gt_s (local.get $ringIdx) (local.get $maxRing)))
        (br_if $done (i32.ge_s (local.get $count) (local.get $maxOut)))

        (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringIdx)))
        (block $dsDone
          (loop $dsLoop
            (br_if $dsDone (i32.gt_s (local.get $dsCell) (local.get $ringIdx)))
            (br_if $dsDone (i32.ge_s (local.get $count) (local.get $maxOut)))

            (local.set $absDs (call $i32_abs (local.get $dsCell)))
            (if (i32.le_s (local.get $absDs) (local.get $radiusCellsS))
              (then
                (local.set $duCell (i32.sub (i32.const 0) (local.get $ringIdx)))
                (block $duDone
                  (loop $duLoop
                    (br_if $duDone (i32.gt_s (local.get $duCell) (local.get $ringIdx)))
                    (br_if $duDone (i32.ge_s (local.get $count) (local.get $maxOut)))

                    (block $contDu
                      (local.set $absDu (call $i32_abs (local.get $duCell)))
                      (br_if $contDu (i32.gt_s (local.get $absDu) (local.get $radiusCellsU)))
                      (if (i32.gt_s (local.get $ringIdx) (i32.const 0))
                        (then
                          (if (i32.and
                                (i32.ne (local.get $absDs) (local.get $ringIdx))
                                (i32.ne (local.get $absDu) (local.get $ringIdx)))
                            (then (br $contDu)))))

                      (local.set $cS
                        (call $i32_floor_mod
                          (i32.add (local.get $camCellS) (local.get $dsCell))
                          (local.get $cellsAround)))
                      (local.set $cU (i32.add (local.get $camCellU) (local.get $duCell)))

                      (local.set $h0
                        (call $hash_u32
                          (i32.xor (local.get $seed) (i32.const 0x2c1b3c6d))
                          (local.get $cS)
                          (local.get $cU)))
                      (br_if $contDu
                        (f64.gt (call $hash_unit (local.get $h0)) (local.get $baseSpawnChance)))

                      ;; Fixed-width i32x4 4-lane hash for h1..h4 in parallel.
                      (local.set $vh
                        (v128.xor
                          (v128.xor
                            (i32x4.mul
                              (v128.xor (i32x4.splat (local.get $seed)) (v128.const i32x4 0x6f4a8e91 0x9b71c2f5 0x3a6e5b1d 0x51a7c3d9))
                              (i32x4.splat (i32.const 0x9e3779b1)))
                            (i32x4.mul
                              (i32x4.add
                                (i32x4.mul (i32x4.splat (local.get $cS)) (v128.const i32x4 17 29 37 43))
                                (v128.const i32x4 3 11 13 5))
                              (i32x4.splat (i32.const 0x85ebca77))))
                          (i32x4.mul
                            (i32x4.add
                              (i32x4.mul (i32x4.splat (local.get $cU)) (v128.const i32x4 31 13 41 53))
                              (v128.const i32x4 7 19 23 29))
                            (i32x4.splat (i32.const 0xc2b2ae3d)))))
                      (local.set $vh (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 16))))
                      (local.set $vh (i32x4.mul (local.get $vh) (i32x4.splat (i32.const 0x7feb352d))))
                      (local.set $vh (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 15))))
                      (local.set $vh (i32x4.mul (local.get $vh) (i32x4.splat (i32.const 0x846ca68b))))
                      (local.set $vh (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 16))))
                      (local.set $h1 (i32x4.extract_lane 0 (local.get $vh)))
                      (local.set $h2 (i32x4.extract_lane 1 (local.get $vh)))
                      (local.set $h3 (i32x4.extract_lane 2 (local.get $vh)))
                      (local.set $h4 (i32x4.extract_lane 3 (local.get $vh)))

                      (local.set $jitterS
                        (f64.mul
                          (f64.add (f64.const 0.15) (f64.mul (f64.const 0.7) (call $hash_unit16 (local.get $h1))))
                          (local.get $cellS)))
                      (local.set $jitterU
                        (f64.mul
                          (f64.add (f64.const 0.15) (f64.mul (f64.const 0.7) (call $hash_unit16 (i32.shr_u (local.get $h1) (i32.const 16)))))
                          (local.get $cellU)))
                      (local.set $worldAbsS
                        (call $floor_mod
                          (f64.add (f64.mul (f64.convert_i32_s (local.get $cS)) (local.get $cellS)) (local.get $jitterS))
                          (local.get $circM)))
                      (local.set $worldU
                        (f64.add (f64.mul (f64.convert_i32_s (local.get $cU)) (local.get $cellU)) (local.get $jitterU)))

                      (br_if $contDu (f64.gt (f64.abs (local.get $worldU)) (local.get $uLimit)))

                      (local.set $ds
                        (call $floor_mod (f64.sub (local.get $worldAbsS) (local.get $camAbsS)) (local.get $circM)))
                      (if (f64.gt (local.get $ds) (local.get $halfCirc))
                        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM)))))
                      (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
                      (local.set $distSq
                        (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
                      (br_if $contDu (f64.lt (local.get $distSq) (local.get $minDistSq)))
                      (br_if $contDu (f64.gt (local.get $distSq) (local.get $maxDistSq)))

                      (local.set $slantS
                        (f64.mul
                          (select (f64.const 140.0) (f64.const 420.0) (local.get $capped))
                          (f64.add (f64.const 0.55) (f64.mul (f64.const 0.9) (call $hash_unit16 (local.get $h2))))))
                      (local.set $slantU
                        (f64.mul
                          (f64.mul
                            (select (f64.const 60.0) (f64.const 180.0) (local.get $capped))
                            (f64.sub (call $hash_unit16 (i32.shr_u (local.get $h2) (i32.const 16))) (f64.const 0.5)))
                          (f64.const 2.0)))

                      (if (i32.gt_s (local.get $optBPairs) (i32.const 0))
                        (then
                          (br_if $contDu (call $is_oneill_win (local.get $worldAbsS) (local.get $circM) (local.get $optBPairs)))
                          (br_if $contDu (call $is_oneill_win (f64.add (local.get $worldAbsS) (local.get $slantS)) (local.get $circM) (local.get $optBPairs)))))

                      (if (local.get $capped)
                        (then
                          (local.set $topAltM
                            (f64.mul (local.get $radiusM)
                              (f64.add (f64.const 0.24) (f64.mul (f64.const 0.16) (call $hash_unit16 (local.get $h3))))))
                          (local.set $dropHeightM
                            (f64.mul (local.get $radiusM)
                              (f64.add (f64.const 0.14) (f64.mul (f64.const 0.12) (call $hash_unit16 (i32.shr_u (local.get $h3) (i32.const 16)))))))
                          (local.set $halfWidthM
                            (f64.add (f64.const 200.0) (f64.mul (call $hash_unit16 (local.get $h4)) (f64.const 260.0)))))
                        (else
                          (local.set $topAltM
                            (f64.add (f64.const 1950.0) (f64.mul (call $hash_unit16 (local.get $h3)) (f64.const 1200.0))))
                          (local.set $dropHeightM
                            (f64.add (f64.const 1250.0) (f64.mul (call $hash_unit16 (i32.shr_u (local.get $h3) (i32.const 16))) (f64.const 1000.0))))
                          (local.set $halfWidthM
                            (f64.add (f64.const 380.0) (f64.mul (call $hash_unit16 (local.get $h4)) (f64.const 520.0))))))

                      (local.set $density
                        (f64.mul
                          (f64.add (f64.const 0.48) (f64.mul (f64.const 0.52) (call $hash_unit16 (i32.shr_u (local.get $h4) (i32.const 16)))))
                          (f64.min (f64.const 1.15) (f64.add (f64.const 0.55) (f64.mul (local.get $airDensity) (f64.const 0.5))))))
                      (local.set $phase01 (call $hash_unit (i32.xor (local.get $h1) (local.get $h4))))
                      (local.set $streakFreq
                        (f64.add (f64.const 10.0) (f64.mul (call $hash_unit (i32.xor (local.get $h2) (local.get $h3))) (f64.const 12.0))))
                      (local.set $rainIntensity
                        (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (call $hash_unit (i32.xor (local.get $h3) (local.get $h4))))))

                      (local.set $outOff (i32.add (i32.const 256) (i32.mul (local.get $count) (i32.const 48))))
                      (v128.store offset=0 (local.get $outOff)
                        (call $pack4_f64 (local.get $ds) (local.get $du) (local.get $topAltM) (local.get $dropHeightM)))
                      (v128.store offset=16 (local.get $outOff)
                        (call $pack4_f64 (local.get $halfWidthM) (local.get $slantS) (local.get $slantU) (local.get $density)))
                      (v128.store offset=32 (local.get $outOff)
                        (call $pack4_f64 (local.get $phase01) (local.get $streakFreq) (local.get $rainIntensity) (f64.const 0.0)))

                      (local.set $count (i32.add (local.get $count) (i32.const 1)))
                    )
                    (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                    (br $duLoop)
                  )
                )
              )
            )
            (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
            (br $dsLoop)
          )
        )
        (local.set $ringIdx (i32.add (local.get $ringIdx) (i32.const 1)))
        (br $ringLoop)
      )
    )
    (local.get $count)
  )
)
