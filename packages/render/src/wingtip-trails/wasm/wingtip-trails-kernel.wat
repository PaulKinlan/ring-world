;; Synchronous zero-import static-memory WAT/WASM placement kernel for WingtipTrailsPass (#736, #2794).
;; Single static 64 KiB page (0 memory.grow). Layout:
;;   0..127     : paramsF64[16] (circM, uLimit, camAbsS, camU, safeTime, cellS, cellU, cellsAround,
;;                              minDistSq, maxDistSq, baseSpawnChance, radiusM, densScale, camCellS, camCellU)
;;   128..191   : paramsI32[16] (seed, capped, isBandedOneill, pairs, radiusCellsS, radiusCellsU, maxRing, maxOut)
;;   256..33023 : outInstances f32[512 * 16]
(module
  (memory (export "mem") 1)

  ;; Murmur-style 32-bit cell hash matching `hashU32`.
  (func $hashU32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const 0x9e3779b1))
          (i32.mul (local.get $b) (i32.const 0x85ebca77))
        )
        (i32.mul (local.get $c) (i32.const 0xc2b2ae3d))
      )
    )
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x7feb352d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x846ca68b)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Mixes existing 32-bit hash with integer salt, matching `mixHashU32`.
  (func $mixHashU32 (param $h i32) (param $salt i32) (result i32)
    (local $x i32)
    (local.set $x (i32.xor (local.get $h) (i32.mul (local.get $salt) (i32.const 0x9e3779b1))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  ;; 24-bit uniform [0, 1) matching `(h & 0x00ffffff) * (1 / 16_777_216)`.
  (func $hashUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 0x1p-24)
    )
  )

  ;; Exact IEEE-754 floorMod matching JS `detFloorMod` (a - trunc(a / n) * n wrapped to [0, n)).
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $m f64)
    (local $w f64)
    (local.set $m
      (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n)))
    )
    (if (f64.eq (local.get $m) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $m) (f64.const 0))
      (then
        (local.set $w (f64.add (local.get $m) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $w))
      )
    )
    (local.get $m)
  )

  ;; Cody-Waite octant-reduced trig matching TS `detTrig` bit-for-bit (|x| <= 2*pi, error < 1e-14).
  (func $trig (param $x f64) (param $needCos i32) (result f64)
    (local $qf f64)
    (local $r f64)
    (local $r2 f64)
    (local $idx i32)
    (local $sign f64)
    (local $poly f64)
    (local.set $qf (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $qf) (f64.const 1.5707963267341256))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 6.077100506301006e-11))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 2.0222662487959506e-21))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $idx
      (i32.and
        (i32.add (i32.wrap_i64 (i64.trunc_f64_s (local.get $qf))) (local.get $needCos))
        (i32.const 3)
      )
    )
    (local.set $sign (select (f64.const -1.0) (f64.const 1.0) (i32.ge_s (local.get $idx) (i32.const 2))))

    (if (result f64) (i32.and (local.get $idx) (i32.const 1))
      (then
        (local.set $poly (f64.const 2.08767569878681e-9))
        (local.set $poly (f64.add (f64.const -2.755731922398589e-7) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.5) (f64.mul (local.get $r2) (local.get $poly))))
        (f64.mul (local.get $sign) (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $poly))))
      )
      (else
        (local.set $poly (f64.const 1.6059043836821613e-10))
        (local.set $poly (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -1.984126984126984e-4) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $poly))))
        (f64.mul (local.get $sign) (f64.add (local.get $r) (f64.mul (local.get $r) (f64.mul (local.get $r2) (local.get $poly)))))
      )
    )
  )

  ;; Checks O'Neill Option B strip phase: floor_mod(floor_mod(sNorm, 1) * pairs, 1) >= 0.5
  (func $is_strip_win (param $sNorm f64) (param $pairsF f64) (result i32)
    (f64.ge
      (call $floor_mod
        (f64.mul (call $floor_mod (local.get $sNorm) (f64.const 1)) (local.get $pairsF))
        (f64.const 1)
      )
      (f64.const 0.5)
    )
  )

  ;; Exact match for `isContrailInOneillWindow` (0.015 angular margin on Option B cylinders).
  (func $is_contrail_win (param $absSM f64) (param $circM f64) (param $pairsF f64) (result i32)
    (local $sNorm f64)
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absSM) (local.get $circM)) (local.get $circM)))
    (if (call $is_strip_win (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.sub (local.get $sNorm) (f64.const 0.015)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.add (local.get $sNorm) (f64.const 0.015)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (i32.const 0)
  )

  ;; Spiral-ring deterministic contrail search and 64-byte GPU instance packing.
  (func (export "packWingtipTrails") (result i32)
    (local $circM f64)
    (local $uLimit f64)
    (local $camAbsS f64)
    (local $camU f64)
    (local $safeTime f64)
    (local $cellS f64)
    (local $cellU f64)
    (local $cellsAround f64)
    (local $minDistSq f64)
    (local $maxDistSq f64)
    (local $baseSpawnChance f64)
    (local $radiusM f64)
    (local $densScale f64)
    (local $camCellS f64)
    (local $camCellU f64)
    (local $halfCircM f64)

    (local $seed i32)
    (local $capped i32)
    (local $isBandedOneill i32)
    (local $pairs i32)
    (local $pairsF f64)
    (local $radiusCellsS i32)
    (local $radiusCellsU i32)
    (local $maxRing i32)
    (local $maxOut i32)

    (local $ringIdx i32)
    (local $dsCell i32)
    (local $duCell i32)
    (local $absDs i32)
    (local $absDu i32)
    (local $count i32)

    (local $cS f64)
    (local $cU f64)
    (local $cS32 i32)
    (local $cU32 i32)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)

    (local $heading f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $speedMps f64)
    (local $travelPhase f64)
    (local $jitterS f64)
    (local $jitterU f64)
    (local $noseAbsS f64)
    (local $noseU f64)
    (local $ds f64)
    (local $du f64)
    (local $distSq f64)
    (local $trailLenM f64)
    (local $altM f64)
    (local $wingHalfSpanM f64)
    (local $baseRibbonW f64)
    (local $curveAmpM f64)
    (local $curlFreq f64)
    (local $phase01 f64)
    (local $density f64)
    (local $climbDropM f64)
    (local $outBase i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $uLimit (f64.load (i32.const 8)))
    (local.set $camAbsS (f64.load (i32.const 16)))
    (local.set $camU (f64.load (i32.const 24)))
    (local.set $safeTime (f64.load (i32.const 32)))
    (local.set $cellS (f64.load (i32.const 40)))
    (local.set $cellU (f64.load (i32.const 48)))
    (local.set $cellsAround (f64.load (i32.const 56)))
    (local.set $minDistSq (f64.load (i32.const 64)))
    (local.set $maxDistSq (f64.load (i32.const 72)))
    (local.set $baseSpawnChance (f64.load (i32.const 80)))
    (local.set $radiusM (f64.load (i32.const 88)))
    (local.set $densScale (f64.load (i32.const 96)))
    (local.set $camCellS (f64.load (i32.const 104)))
    (local.set $camCellU (f64.load (i32.const 112)))
    (local.set $halfCircM (f64.mul (local.get $circM) (f64.const 0.5)))

    (local.set $seed (i32.load (i32.const 128)))
    (local.set $capped (i32.load (i32.const 132)))
    (local.set $isBandedOneill (i32.load (i32.const 136)))
    (local.set $pairs (i32.load (i32.const 140)))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $radiusCellsS (i32.load (i32.const 144)))
    (local.set $radiusCellsU (i32.load (i32.const 148)))
    (local.set $maxRing (i32.load (i32.const 152)))
    (local.set $maxOut (i32.load (i32.const 156)))

    (local.set $count (i32.const 0))
    (local.set $ringIdx (i32.const 0))

    (block $done_rings
      (loop $loop_rings
        (br_if $done_rings (i32.gt_s (local.get $ringIdx) (local.get $maxRing)))
        (br_if $done_rings (i32.ge_s (local.get $count) (local.get $maxOut)))

        (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringIdx)))
        (block $done_ds
          (loop $loop_ds
            (br_if $done_ds (i32.gt_s (local.get $dsCell) (local.get $ringIdx)))
            (br_if $done_ds (i32.ge_s (local.get $count) (local.get $maxOut)))

            (local.set $absDs (select (i32.sub (i32.const 0) (local.get $dsCell)) (local.get $dsCell) (i32.lt_s (local.get $dsCell) (i32.const 0))))
            (if (i32.le_s (local.get $absDs) (local.get $radiusCellsS))
              (then
                (local.set $duCell (i32.sub (i32.const 0) (local.get $ringIdx)))
                (block $done_du
                  (loop $loop_du
                    (br_if $done_du (i32.gt_s (local.get $duCell) (local.get $ringIdx)))
                    (br_if $done_du (i32.ge_s (local.get $count) (local.get $maxOut)))

                    (local.set $absDu (select (i32.sub (i32.const 0) (local.get $duCell)) (local.get $duCell) (i32.lt_s (local.get $duCell) (i32.const 0))))
                    (block $next_du
                      (br_if $next_du (i32.gt_s (local.get $absDu) (local.get $radiusCellsU)))
                      (if (i32.gt_s (local.get $ringIdx) (i32.const 0))
                        (then
                          (if (i32.and (i32.ne (local.get $absDs) (local.get $ringIdx)) (i32.ne (local.get $absDu) (local.get $ringIdx)))
                            (then (br $next_du))
                          )
                        )
                      )

                      (local.set $cS
                        (call $floor_mod
                          (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dsCell)))
                          (local.get $cellsAround)
                        )
                      )
                      (local.set $cU (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $duCell))))
                      (local.set $cS32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $cS))))
                      (local.set $cU32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $cU))))

                      (local.set $h0
                        (call $hashU32 (i32.xor (local.get $seed) (i32.const 0x4a39b70d)) (local.get $cS32) (local.get $cU32))
                      )
                      (br_if $next_du (f64.gt (call $hashUnit (local.get $h0)) (local.get $baseSpawnChance)))

                      (local.set $h1
                        (call $hashU32
                          (i32.xor (local.get $seed) (i32.const 0x12fad5c9))
                          (i32.wrap_i64 (i64.trunc_f64_s (f64.add (f64.mul (local.get $cS) (f64.const 19)) (f64.const 5))))
                          (i32.wrap_i64 (i64.trunc_f64_s (f64.add (f64.mul (local.get $cU) (f64.const 37)) (f64.const 13))))
                        )
                      )
                      (local.set $h2
                        (call $hashU32
                          (i32.xor (local.get $seed) (i32.const 0x8e51d3a1))
                          (i32.wrap_i64 (i64.trunc_f64_s (f64.add (f64.mul (local.get $cS) (f64.const 23)) (f64.const 7))))
                          (i32.wrap_i64 (i64.trunc_f64_s (f64.add (f64.mul (local.get $cU) (f64.const 41)) (f64.const 17))))
                        )
                      )

                      (if (i32.ne (local.get $isBandedOneill) (i32.const 0))
                        (then
                          (local.set $heading
                            (f64.add
                              (select
                                (f64.mul (f64.const 3.141592653589793) (f64.const 0.5))
                                (f64.mul (f64.const -3.141592653589793) (f64.const 0.5))
                                (f64.gt (call $hashUnit (local.get $h1)) (f64.const 0.5))
                              )
                              (f64.mul
                                (f64.sub (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 101))) (f64.const 0.5))
                                (f64.const 0.24)
                              )
                            )
                          )
                        )
                        (else
                          (local.set $heading
                            (f64.mul (f64.mul (call $hashUnit (local.get $h1)) (f64.const 3.141592653589793)) (f64.const 2))
                          )
                        )
                      )

                      (local.set $dirS (call $trig (local.get $heading) (i32.const 1)))
                      (local.set $dirU (call $trig (local.get $heading) (i32.const 0)))

                      (local.set $speedMps
                        (f64.add
                          (f64.const 34)
                          (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 211))) (f64.const 44))
                        )
                      )
                      (local.set $travelPhase
                        (f64.sub
                          (call $floor_mod (f64.mul (local.get $safeTime) (local.get $speedMps)) (local.get $cellS))
                          (f64.mul (local.get $cellS) (f64.const 0.5))
                        )
                      )
                      (local.set $jitterS
                        (f64.mul
                          (f64.add (f64.const 0.15) (f64.mul (f64.const 0.7) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 307)))))
                          (local.get $cellS)
                        )
                      )
                      (local.set $jitterU
                        (f64.mul
                          (f64.add (f64.const 0.15) (f64.mul (f64.const 0.7) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 409)))))
                          (local.get $cellU)
                        )
                      )
                      (local.set $noseAbsS
                        (call $floor_mod
                          (f64.add
                            (f64.add (f64.mul (local.get $cS) (local.get $cellS)) (local.get $jitterS))
                            (f64.mul (local.get $dirS) (local.get $travelPhase))
                          )
                          (local.get $circM)
                        )
                      )
                      (local.set $noseU
                        (f64.add
                          (f64.add (f64.mul (local.get $cU) (local.get $cellU)) (local.get $jitterU))
                          (f64.mul (local.get $dirU) (local.get $travelPhase))
                        )
                      )

                      (br_if $next_du (f64.gt (f64.abs (local.get $noseU)) (local.get $uLimit)))

                      (local.set $ds (call $floor_mod (f64.sub (local.get $noseAbsS) (local.get $camAbsS)) (local.get $circM)))
                      (if (f64.gt (local.get $ds) (local.get $halfCircM))
                        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
                      )
                      (local.set $du (f64.sub (local.get $noseU) (local.get $camU)))
                      (local.set $distSq
                        (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))
                      )
                      (br_if $next_du (f64.lt (local.get $distSq) (local.get $minDistSq)))
                      (br_if $next_du (f64.gt (local.get $distSq) (local.get $maxDistSq)))

                      (if (result f64) (i32.ne (local.get $capped) (i32.const 0))
                        (then (f64.add (f64.const 360) (f64.mul (call $hashUnit (local.get $h2)) (f64.const 520))))
                        (else (f64.add (f64.const 950) (f64.mul (call $hashUnit (local.get $h2)) (f64.const 1450))))
                      )
                      (local.set $trailLenM)

                      (if (i32.gt_s (local.get $pairs) (i32.const 0))
                        (then
                          (br_if $next_du (call $is_contrail_win (local.get $noseAbsS) (local.get $circM) (local.get $pairsF)))
                          (br_if $next_du
                            (call $is_contrail_win
                              (f64.sub (local.get $noseAbsS) (f64.mul (f64.mul (local.get $dirS) (local.get $trailLenM)) (f64.const 0.5)))
                              (local.get $circM)
                              (local.get $pairsF)
                            )
                          )
                          (br_if $next_du
                            (call $is_contrail_win
                              (f64.sub (local.get $noseAbsS) (f64.mul (local.get $dirS) (local.get $trailLenM)))
                              (local.get $circM)
                              (local.get $pairsF)
                            )
                          )
                        )
                      )

                      (if (result f64) (i32.ne (local.get $capped) (i32.const 0))
                        (then
                          (f64.mul
                            (local.get $radiusM)
                            (f64.add
                              (f64.const 0.15)
                              (f64.mul
                                (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 503)))
                                (f64.sub (f64.const 0.45) (f64.const 0.15))
                              )
                            )
                          )
                        )
                        (else
                          (f64.add
                            (f64.const 600)
                            (f64.mul
                              (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 503)))
                              (f64.sub (f64.const 4200) (f64.const 600))
                            )
                          )
                        )
                      )
                      (local.set $altM)

                      (if (result f64) (i32.ne (local.get $capped) (i32.const 0))
                        (then (f64.add (f64.const 10) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 607))) (f64.const 14))))
                        (else (f64.add (f64.const 18) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 607))) (f64.const 26))))
                      )
                      (local.set $wingHalfSpanM)

                      (if (result f64) (i32.ne (local.get $capped) (i32.const 0))
                        (then (f64.add (f64.const 4.5) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 709))) (f64.const 4.5))))
                        (else (f64.add (f64.const 8.5) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 709))) (f64.const 9.0))))
                      )
                      (local.set $baseRibbonW)

                      (local.set $curveAmpM
                        (f64.mul
                          (f64.mul
                            (select (f64.const 35) (f64.const 110) (i32.ne (local.get $capped) (i32.const 0)))
                            (f64.sub (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 809))) (f64.const 0.5))
                          )
                          (f64.const 2)
                        )
                      )
                      (local.set $curlFreq
                        (f64.add (f64.const 2.6) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 907))) (f64.const 3.2)))
                      )
                      (local.set $phase01 (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 1009))))
                      (local.set $density
                        (f64.mul
                          (f64.add (f64.const 0.58) (f64.mul (f64.const 0.42) (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 1103)))))
                          (local.get $densScale)
                        )
                      )
                      (local.set $climbDropM
                        (f64.mul
                          (f64.sub (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 1201))) (f64.const 0.5))
                          (select (f64.const 40) (f64.const 120) (i32.ne (local.get $capped) (i32.const 0)))
                        )
                      )

                      (local.set $outBase (i32.add (i32.const 256) (i32.shl (local.get $count) (i32.const 6))))
                      (f32.store (local.get $outBase) (f32.demote_f64 (local.get $ds)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 4)) (f32.demote_f64 (local.get $du)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 8)) (f32.demote_f64 (local.get $altM)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 12)) (f32.demote_f64 (local.get $trailLenM)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 16)) (f32.demote_f64 (local.get $dirS)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 20)) (f32.demote_f64 (local.get $dirU)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 24)) (f32.demote_f64 (local.get $wingHalfSpanM)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 28)) (f32.demote_f64 (local.get $baseRibbonW)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 32)) (f32.demote_f64 (local.get $curveAmpM)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 36)) (f32.demote_f64 (local.get $curlFreq)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 40)) (f32.demote_f64 (local.get $phase01)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 44)) (f32.demote_f64 (local.get $density)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 48)) (f32.demote_f64 (local.get $climbDropM)))
                      (f32.store (i32.add (local.get $outBase) (i32.const 52)) (f32.const 0))
                      (f32.store (i32.add (local.get $outBase) (i32.const 56)) (f32.const 0))
                      (f32.store (i32.add (local.get $outBase) (i32.const 60)) (f32.const 0))
                      (local.set $count (i32.add (local.get $count) (i32.const 1)))
                    )

                    (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                    (br $loop_du)
                  )
                )
              )
            )

            (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
            (br $loop_ds)
          )
        )

        (local.set $ringIdx (i32.add (local.get $ringIdx) (i32.const 1)))
        (br $loop_rings)
      )
    )

    (local.get $count)
  )
)
