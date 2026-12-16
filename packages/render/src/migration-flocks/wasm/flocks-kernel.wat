;; Zero-import WebAssembly 60 Hz placement kernel for packages/render/src/migration-flocks.
;; Static 1-page memory (65,536 B, zero memory.grow, zero imports, <= 4,096 B compiled binary).
;;
;; Static layout:
;;   0..31      i32[8] counters: [visibleCount, skeinCount, thermalCount, frustumCulled, excludedOptionB]
;;   64..15423  f32[320*12] outInstances

(module
  (memory (export "memory") 1 1)

  (func $pack4_f64 (param $a f64) (param $b f64) (param $c f64) (param $d f64) (result v128)
    (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $a)) (local.get $b)))
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $c)) (local.get $d)))
    )
  )

  (func $to_i32 (param $x f64) (result i32)
    (local $t f64) (local $m f64)
    (local.set $t (f64.trunc (local.get $x)))
    (if (i32.and (f64.ge (local.get $t) (f64.const -2147483648.0)) (f64.le (local.get $t) (f64.const 2147483647.0)))
      (then (return (i32.trunc_f64_s (local.get $t))))
    )
    (local.set $m (f64.sub (local.get $t) (f64.mul (f64.floor (f64.div (local.get $t) (f64.const 4294967296.0))) (f64.const 4294967296.0))))
    (i32.wrap_i64 (i64.trunc_f64_u (local.get $m)))
  )

  ;; Exact match to migration-flocks hash01(seedLo, ix, iy, salt)
  (func $hash01 (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263))
        )
        (local.get $salt)
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.div (f64.convert_i32_u (local.get $h)) (f64.const 4294967296.0))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $v)))
  )

  ;; Exact IEEE-754 x % y for finite y > 0 using Veltkamp 27-bit split
  (func $fmod_pos (param $x f64) (param $y f64) (result f64)
    (local $ax f64) (local $r f64) (local $q f64) (local $t f64)
    (local $qh f64) (local $ql f64) (local $yh f64) (local $yl f64)
    (local $phi f64) (local $plo f64) (local $iter i32)

    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const nan)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.lt (local.get $ax) (f64.add (local.get $y) (local.get $y)))
      (then
        (if (result f64) (f64.ge (local.get $x) (f64.const 0.0))
          (then (f64.sub (local.get $x) (local.get $y)))
          (else (f64.add (local.get $x) (local.get $y)))
        )
        (return)
      )
    )

    (local.set $r (local.get $x))
    (local.set $t (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $yh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $y))))
    (local.set $yl (f64.sub (local.get $y) (local.get $yh)))

    (block $done
      (loop $reduce
        (br_if $done (f64.lt (f64.abs (local.get $r)) (local.get $y)))
        (br_if $done (i32.ge_u (local.get $iter) (i32.const 8)))
        (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
        (local.set $q (f64.trunc (f64.div (local.get $r) (local.get $y))))
        (br_if $done (f64.eq (local.get $q) (f64.const 0.0)))
        (local.set $t (f64.mul (local.get $q) (f64.const 134217729.0)))
        (local.set $qh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $q))))
        (local.set $ql (f64.sub (local.get $q) (local.get $qh)))
        (local.set $phi (f64.mul (local.get $q) (local.get $y)))
        (local.set $plo
          (f64.add
            (f64.add
              (f64.add (f64.sub (f64.mul (local.get $qh) (local.get $yh)) (local.get $phi)) (f64.mul (local.get $qh) (local.get $yl)))
              (f64.mul (local.get $ql) (local.get $yh))
            )
            (f64.mul (local.get $ql) (local.get $yl))
          )
        )
        (local.set $r (f64.sub (f64.sub (local.get $r) (local.get $phi)) (local.get $plo)))
        (br $reduce)
      )
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $y))))))
      (else (if (f64.gt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.sub (local.get $r) (local.get $y))))))
    )
    (local.get $r)
  )

  (func $floor_mod_1 (param $x f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (f64.sub (local.get $x) (f64.trunc (local.get $x))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.ge (local.get $w) (f64.const 1.0)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  ;; Bit-exact isMigrationFlockInOneillWindow(ring, wrappedAbsS, 85)
  (func $is_strip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_1 (local.get $sNorm)))
    (local.set $p (call $floor_mod_1 (f64.mul (local.get $f) (local.get $pairsF))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $is_thermal_in_window (param $pairs i32) (param $C f64) (param $absS f64) (result i32)
    (local $pairsF f64) (local $sNorm f64) (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (if (f64.le (local.get $C) (f64.const 0.0)) (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (call $floor_mod_1 (f64.div (call $fmod_pos (local.get $absS) (local.get $C)) (local.get $C))))
    ;; normalize negative fmod_pos before division
    (if (f64.lt (local.get $sNorm) (f64.const 0.0)) (then (local.set $sNorm (f64.add (local.get $sNorm) (f64.const 1.0)))))
    (if (call $is_strip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (local.set $margin (f64.add (f64.const 0.015) (f64.min (f64.const 0.06) (f64.div (f64.const 85.0) (local.get $C)))))
    (if (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.sub (local.get $sNorm) (local.get $margin))))
      (then (return (i32.const 1)))
    )
    (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.add (local.get $sNorm) (local.get $margin))))
  )

  ;; Degree-13/14 quadrant-reduced sin & cos for arbitrary f64 angle
  (func $sin_reduced (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 0.0000027557319223985893)
                        (f64.mul (local.get $x2) (f64.const -0.00000002505210838544172))
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  (func $cos_reduced (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.add
      (f64.const 1.0)
      (f64.mul
        (local.get $x2)
        (f64.add
          (f64.const -0.5)
          (f64.mul
            (local.get $x2)
            (f64.add
              (f64.const 0.041666666666666664)
              (f64.mul
                (local.get $x2)
                (f64.add
                  (f64.const -0.001388888888888889)
                  (f64.mul
                    (local.get $x2)
                    (f64.add
                      (f64.const 0.0000248015873015873)
                      (f64.mul (local.get $x2) (f64.const -0.00000027557319223985893))
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  (func $sincos (param $angle f64) (result f64 f64)
    (local $a f64) (local $q i32) (local $xr f64) (local $s f64) (local $c f64)
    (local.set $a (call $fmod_pos (local.get $angle) (f64.const 6.283185307179586)))
    (local.set $q (i32.trunc_f64_s (f64.floor (f64.add (f64.mul (local.get $a) (f64.const 0.6366197723675814)) (f64.const 0.5)))))
    (local.set $xr (f64.sub (local.get $a) (f64.mul (f64.convert_i32_s (local.get $q)) (f64.const 1.5707963267948966))))
    (local.set $s (call $sin_reduced (local.get $xr)))
    (local.set $c (call $cos_reduced (local.get $xr)))
    (local.set $q (i32.and (local.get $q) (i32.const 3)))
    (if (i32.eq (local.get $q) (i32.const 0)) (then (return (local.get $s) (local.get $c))))
    (if (i32.eq (local.get $q) (i32.const 1)) (then (return (local.get $c) (f64.neg (local.get $s)))))
    (if (i32.eq (local.get $q) (i32.const 2)) (then (return (f64.neg (local.get $s)) (f64.neg (local.get $c)))))
    (return (f64.neg (local.get $c)) (local.get $s))
  )

  ;; Full 5x5 migration sector scan + frustum culling + 320-bird instance packer.
  ;; Writes counters to i32[0..4] and outInstances to offset 64.
  (func (export "pack_flocks")
    (param $camS f64) (param $camU f64) (param $camH f64)
    (param $fx f64) (param $fy f64) (param $fz f64)
    (param $rx f64) (param $ry f64) (param $rz f64)
    (param $ux f64) (param $uy f64) (param $uz f64)
    (param $tanHalfX f64) (param $tanHalfY f64)
    (param $safeTime f64) (param $seedLo i32) (param $circM f64) (param $hasCirc i32)
    (param $halfWidth f64) (param $windowPairs i32)
    (param $intensity f64) (param $seasonNorm f64) (param $corridorHeading f64)
    (param $maxInstances i32) (param $maxDistM f64) (param $altCeil f64)
    (result i32)
    (local $driftS f64) (local $driftU f64) (local $sinH f64) (local $cosH f64) (local $vDrift v128)
    (local $baseCellS f64) (local $baseCellU f64) (local $bandCenterH f64)
    (local $spawnThresh f64) (local $maxDistSq f64) (local $densityScale f64)
    (local $dsCell i32) (local $duCell i32) (local $cx f64) (local $cy f64) (local $cxi i32) (local $cyi i32)
    (local $clusterAbsS f64) (local $clusterAbsU f64) (local $deltaS f64) (local $deltaU f64) (local $horizSq f64)
    (local $isThermal i32) (local $clusterH f64) (local $relZ f64)
    (local $fwd f64) (local $depthPos f64) (local $side f64) (local $vert f64)
    (local $dist f64) (local $nearFade f64) (local $farFade f64) (local $distFade f64)
    (local $rawCount i32) (local $birdCount i32) (local $b i32) (local $written i32) (local $base i32)
    (local $skeinCount i32) (local $thermalCount i32) (local $frustumCulled i32) (local $excludedOptB i32)
    ;; Thermal & skein bird temps
    (local $orbitDir f64) (local $baseOrbitR f64) (local $angVel f64) (local $bSeed f64)
    (local $radius f64) (local $theta f64) (local $sTh f64) (local $cTh f64) (local $s2Th f64) (local $c2Th f64)
    (local $bS f64) (local $bU f64) (local $bH f64)
    (local $skeinHeading f64) (local $hCos f64) (local $hSin f64) (local $pCos f64) (local $pSin f64) (local $spacingM f64)
    (local $rank f64) (local $armSign f64) (local $along f64) (local $across f64)

    (call $sincos (local.get $corridorHeading))
    (local.set $cosH)
    (local.set $sinH)
    (local.set $vDrift
      (f64x2.mul
        (f64x2.replace_lane 1 (f64x2.splat (local.get $cosH)) (local.get $sinH))
        (f64x2.splat (f64.mul (f64.const 22.0) (local.get $safeTime)))))
    (local.set $driftS (f64x2.extract_lane 0 (local.get $vDrift)))
    (local.set $driftU (f64x2.extract_lane 1 (local.get $vDrift)))
    (local.set $baseCellS (f64.floor (f64.div (f64.sub (local.get $camS) (local.get $driftS)) (f64.const 360.0))))
    (local.set $baseCellU (f64.floor (f64.div (f64.sub (local.get $camU) (local.get $driftU)) (f64.const 360.0))))
    (local.set $bandCenterH
      (call $clamp (f64.max (f64.add (local.get $camH) (f64.const 95.0)) (f64.const 160.0)) (f64.const 120.0) (f64.sub (local.get $altCeil) (f64.const 40.0)))
    )
    (local.set $spawnThresh (f64.add (f64.const 0.42) (f64.mul (f64.const 0.48) (local.get $intensity))))
    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))
    (local.set $densityScale (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $intensity))))

    (local.set $dsCell (i32.const -2))
    (loop $s_loop
      (if (i32.and (i32.le_s (local.get $dsCell) (i32.const 2)) (i32.lt_s (local.get $written) (local.get $maxInstances)))
        (then
          (local.set $duCell (i32.const -2))
          (loop $u_loop
            (if (i32.and (i32.le_s (local.get $duCell) (i32.const 2)) (i32.lt_s (local.get $written) (local.get $maxInstances)))
              (then
                (block $next_cell
                  (local.set $cx (f64.add (local.get $baseCellS) (f64.convert_i32_s (local.get $dsCell))))
                  (local.set $cy (f64.add (local.get $baseCellU) (f64.convert_i32_s (local.get $duCell))))
                  (local.set $cxi (call $to_i32 (local.get $cx)))
                  (local.set $cyi (call $to_i32 (local.get $cy)))

                  (br_if $next_cell (f64.gt (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x1a2b)) (local.get $spawnThresh)))

                  (local.set $clusterAbsS
                    (f64.add
                      (f64.add (f64.mul (f64.add (local.get $cx) (f64.const 0.5)) (f64.const 360.0)) (f64.mul (f64.sub (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x2c3d)) (f64.const 0.5)) (f64.const 259.2)))
                      (local.get $driftS)
                    )
                  )
                  (local.set $clusterAbsU
                    (f64.add
                      (f64.add (f64.mul (f64.add (local.get $cy) (f64.const 0.5)) (f64.const 360.0)) (f64.mul (f64.sub (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x3e4f)) (f64.const 0.5)) (f64.const 259.2)))
                      (local.get $driftU)
                    )
                  )
                  (br_if $next_cell (f64.gt (f64.abs (local.get $clusterAbsU)) (local.get $halfWidth)))

                  (local.set $deltaS (f64.sub (local.get $clusterAbsS) (local.get $camS)))
                  (local.set $deltaU (f64.sub (local.get $clusterAbsU) (local.get $camU)))
                  (local.set $horizSq (f64.add (f64.mul (local.get $deltaS) (local.get $deltaS)) (f64.mul (local.get $deltaU) (local.get $deltaU))))
                  (if (f64.gt (local.get $horizSq) (local.get $maxDistSq))
                    (then (local.set $frustumCulled (i32.add (local.get $frustumCulled) (i32.const 1))) (br $next_cell))
                  )

                  (local.set $isThermal (f64.gt (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x4f5a)) (f64.const 0.65)))
                  (if (local.get $isThermal)
                    (then
                      (if (i32.and (local.get $hasCirc) (call $is_thermal_in_window (local.get $windowPairs) (local.get $circM) (local.get $clusterAbsS)))
                        (then (local.set $excludedOptB (i32.add (local.get $excludedOptB) (i32.const 1))) (br $next_cell))
                      )
                    )
                  )

                  (local.set $clusterH
                    (call $clamp
                      (f64.add (local.get $bandCenterH) (f64.mul (f64.sub (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x5b6c)) (f64.const 0.5)) (f64.const 180.0)))
                      (f64.const 80.0)
                      (local.get $altCeil)
                    )
                  )
                  (local.set $relZ (f64.sub (local.get $clusterH) (local.get $camH)))
                  (local.set $fwd (f64.add (f64.add (f64.mul (local.get $deltaS) (local.get $fx)) (f64.mul (local.get $deltaU) (local.get $fy))) (f64.mul (local.get $relZ) (local.get $fz))))
                  (if (f64.lt (local.get $fwd) (f64.const -115.0))
                    (then (local.set $frustumCulled (i32.add (local.get $frustumCulled) (i32.const 1))) (br $next_cell))
                  )
                  (local.set $depthPos (f64.max (f64.const 0.1) (local.get $fwd)))
                  (if
                    (v128.any_true
                      (f64x2.gt
                        (f64x2.abs
                          (f64x2.add
                            (f64x2.add
                              (f64x2.mul (f64x2.splat (local.get $deltaS)) (f64x2.replace_lane 1 (f64x2.splat (local.get $rx)) (local.get $ux)))
                              (f64x2.mul (f64x2.splat (local.get $deltaU)) (f64x2.replace_lane 1 (f64x2.splat (local.get $ry)) (local.get $uy))))
                            (f64x2.mul (f64x2.splat (local.get $relZ)) (f64x2.replace_lane 1 (f64x2.splat (local.get $rz)) (local.get $uz)))))
                        (f64x2.add
                          (f64x2.mul (f64x2.splat (local.get $depthPos)) (f64x2.replace_lane 1 (f64x2.splat (local.get $tanHalfX)) (local.get $tanHalfY)))
                          (f64x2.splat (f64.const 115.0)))))
                    (then (local.set $frustumCulled (i32.add (local.get $frustumCulled) (i32.const 1))) (br $next_cell))
                  )

                  (local.set $dist (f64.sqrt (local.get $horizSq)))
                  (local.set $nearFade (call $clamp (f64.div (f64.sub (local.get $dist) (f64.const 16.0)) (f64.const 36.0)) (f64.const 0.0) (f64.const 1.0)))
                  (local.set $farFade (f64.sub (f64.const 1.0) (call $clamp (f64.div (f64.sub (local.get $dist) (f64.mul (local.get $maxDistM) (f64.const 0.68))) (f64.mul (local.get $maxDistM) (f64.const 0.32))) (f64.const 0.0) (f64.const 1.0))))
                  (local.set $distFade (f64.mul (local.get $nearFade) (local.get $farFade)))
                  (br_if $next_cell (f64.le (local.get $distFade) (f64.const 0.01)))

                  (local.set $rawCount
                    (i32.trunc_f64_s
                      (f64.floor
                        (f64.add
                          (f64.mul (select (f64.const 11.0) (f64.const 13.0) (local.get $isThermal)) (local.get $densityScale))
                          (f64.const 0.5)
                        )
                      )
                    )
                  )
                  (if (i32.lt_s (local.get $rawCount) (i32.const 7)) (then (local.set $rawCount (i32.const 7))))
                  (local.set $birdCount (i32.sub (local.get $maxInstances) (local.get $written)))
                  (if (i32.lt_s (local.get $rawCount) (local.get $birdCount)) (then (local.set $birdCount (local.get $rawCount))))

                  (if (local.get $isThermal)
                    (then
                      (local.set $thermalCount (i32.add (local.get $thermalCount) (i32.const 1)))
                      (local.set $orbitDir (if (result f64) (f64.gt (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x6d7e)) (f64.const 0.5)) (then (f64.const 1.0)) (else (f64.const -1.0))))
                      (local.set $baseOrbitR (f64.add (f64.const 32.0) (f64.mul (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x7e8f)) (f64.const 44.0))))
                      (local.set $angVel (f64.mul (local.get $orbitDir) (f64.add (f64.const 0.24) (f64.mul (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0x8f90)) (f64.const 0.14)))))

                      (local.set $b (i32.const 0))
                      (loop $th_loop
                        (if (i32.lt_s (local.get $b) (local.get $birdCount))
                          (then
                            (local.set $bSeed
                              (call $hash01
                                (local.get $seedLo)
                                (call $to_i32 (f64.add (f64.mul (local.get $cx) (f64.const 31.0)) (f64.convert_i32_s (local.get $b))))
                                (call $to_i32 (f64.add (f64.mul (local.get $cy) (f64.const 17.0)) (f64.convert_i32_s (local.get $b))))
                                (i32.const 0x91a2)
                              )
                            )
                            (local.set $radius (f64.mul (local.get $baseOrbitR) (f64.add (f64.const 0.58) (f64.mul (f64.const 0.52) (local.get $bSeed)))))
                            (local.set $theta
                              (f64.add
                                (f64.add (f64.mul (f64.div (f64.convert_i32_s (local.get $b)) (f64.convert_i32_s (local.get $birdCount))) (f64.const 6.283185307179586)) (f64.mul (local.get $bSeed) (f64.const 0.8)))
                                (f64.mul (local.get $safeTime) (local.get $angVel))
                              )
                            )
                            (call $sincos (local.get $theta))
                            (local.set $cTh)
                            (local.set $sTh)
                            (call $sincos (f64.mul (local.get $theta) (f64.const 2.0)))
                            (local.set $c2Th)
                            (local.set $s2Th)

                            (local.set $bS (f64.add (local.get $deltaS) (f64.mul (local.get $cTh) (local.get $radius))))
                            (local.set $bU (f64.add (local.get $deltaU) (f64.mul (local.get $sTh) (local.get $radius))))
                            (local.set $bH
                              (call $clamp
                                (f64.add
                                  (f64.add (local.get $clusterH) (f64.mul (f64.sub (f64.convert_i32_s (local.get $b)) (f64.mul (f64.convert_i32_s (local.get $birdCount)) (f64.const 0.5))) (f64.const 4.5)))
                                  (f64.mul (local.get $s2Th) (f64.const 3.5))
                                )
                                (f64.const 80.0)
                                (local.get $altCeil)
                              )
                            )

                            (local.set $base (i32.mul (local.get $written) (i32.const 48)))
                            (v128.store offset=64 (local.get $base)
                              (call $pack4_f64
                                (local.get $bS)
                                (local.get $bU)
                                (local.get $bH)
                                (f64.add (f64.const 3.2) (f64.mul (f64.const 1.6) (local.get $bSeed)))))
                            (v128.store offset=80 (local.get $base)
                              (call $pack4_f64
                                (f64.add (local.get $theta) (f64.mul (local.get $orbitDir) (f64.const 1.5707963267948966)))
                                (f64.mul (local.get $orbitDir) (f64.add (f64.const 0.3) (f64.mul (f64.const 0.14) (local.get $bSeed))))
                                (f64.add (f64.const 0.55) (f64.mul (f64.const 0.4) (local.get $bSeed)))
                                (local.get $bSeed)))
                            (v128.store offset=96 (local.get $base)
                              (call $pack4_f64
                                (f64.const 1.0)
                                (local.get $seasonNorm)
                                (local.get $bSeed)
                                (local.get $distFade)))

                            (local.set $written (i32.add (local.get $written) (i32.const 1)))
                            (local.set $b (i32.add (local.get $b) (i32.const 1)))
                            (br $th_loop)
                          )
                        )
                      )
                    )
                    (else
                      (local.set $skeinCount (i32.add (local.get $skeinCount) (i32.const 1)))
                      (local.set $skeinHeading (f64.add (local.get $corridorHeading) (f64.mul (f64.sub (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0xa1b2)) (f64.const 0.5)) (f64.const 0.18))))
                      (call $sincos (local.get $skeinHeading))
                      (local.set $hCos)
                      (local.set $hSin)
                      (local.set $pCos (f64.neg (local.get $hSin)))
                      (local.set $pSin (local.get $hCos))
                      (local.set $spacingM (f64.add (f64.const 11.5) (f64.mul (call $hash01 (local.get $seedLo) (local.get $cxi) (local.get $cyi) (i32.const 0xb2c3)) (f64.const 5.0))))

                      (local.set $b (i32.const 0))
                      (loop $sk_loop
                        (if (i32.lt_s (local.get $b) (local.get $birdCount))
                          (then
                            (local.set $bSeed
                              (call $hash01
                                (local.get $seedLo)
                                (call $to_i32 (f64.add (f64.mul (local.get $cx) (f64.const 29.0)) (f64.convert_i32_s (local.get $b))))
                                (call $to_i32 (f64.add (f64.mul (local.get $cy) (f64.const 19.0)) (f64.convert_i32_s (local.get $b))))
                                (i32.const 0xc3d4)
                              )
                            )
                            (if (i32.eq (local.get $b) (i32.const 0))
                              (then (local.set $rank (f64.const 0.0)) (local.set $armSign (f64.const 0.0)))
                              (else
                                (local.set $rank (f64.ceil (f64.mul (f64.convert_i32_s (local.get $b)) (f64.const 0.5))))
                                (local.set $armSign (select (f64.const -1.0) (f64.const 1.0) (i32.eq (i32.and (local.get $b) (i32.const 1)) (i32.const 1))))
                              )
                            )
                            (local.set $along (f64.add (f64.mul (f64.mul (f64.neg (local.get $rank)) (local.get $spacingM)) (f64.const 0.92)) (f64.mul (f64.sub (local.get $bSeed) (f64.const 0.5)) (f64.const 2.4))))
                            (local.set $across (f64.add (f64.mul (f64.mul (f64.mul (local.get $armSign) (local.get $rank)) (local.get $spacingM)) (f64.const 0.78)) (f64.mul (f64.sub (local.get $bSeed) (f64.const 0.5)) (f64.const 2.0))))
                            (local.set $bS (f64.add (f64.add (local.get $deltaS) (f64.mul (local.get $hCos) (local.get $along))) (f64.mul (local.get $pCos) (local.get $across))))
                            (local.set $bU (f64.add (f64.add (local.get $deltaU) (f64.mul (local.get $hSin) (local.get $along))) (f64.mul (local.get $pSin) (local.get $across))))
                            (local.set $bH
                              (call $clamp
                                (f64.add (f64.add (local.get $clusterH) (f64.mul (local.get $rank) (f64.const 0.9))) (f64.mul (f64.sub (local.get $bSeed) (f64.const 0.5)) (f64.const 2.5)))
                                (f64.const 80.0)
                                (local.get $altCeil)
                              )
                            )

                            (local.set $base (i32.mul (local.get $written) (i32.const 48)))
                            (v128.store offset=64 (local.get $base)
                              (call $pack4_f64
                                (local.get $bS)
                                (local.get $bU)
                                (local.get $bH)
                                (f64.add (f64.const 3.0) (f64.mul (f64.const 1.4) (local.get $bSeed)))))
                            (v128.store offset=80 (local.get $base)
                              (call $pack4_f64
                                (local.get $skeinHeading)
                                (f64.mul (local.get $armSign) (f64.const 0.06))
                                (f64.add (f64.const 1.65) (f64.mul (f64.const 0.55) (local.get $bSeed)))
                                (call $floor_mod_1 (f64.add (local.get $bSeed) (f64.mul (local.get $rank) (f64.const 0.11))))))
                            (v128.store offset=96 (local.get $base)
                              (call $pack4_f64
                                (f64.const 0.0)
                                (local.get $seasonNorm)
                                (local.get $bSeed)
                                (local.get $distFade)))

                            (local.set $written (i32.add (local.get $written) (i32.const 1)))
                            (local.set $b (i32.add (local.get $b) (i32.const 1)))
                            (br $sk_loop)
                          )
                        )
                      )
                    )
                  )
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $u_loop)
              )
            )
          )
          (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
          (br $s_loop)
        )
      )
    )

    (i32.store offset=0 (i32.const 0) (local.get $written))
    (i32.store offset=4 (i32.const 0) (local.get $skeinCount))
    (i32.store offset=8 (i32.const 0) (local.get $thermalCount))
    (i32.store offset=12 (i32.const 0) (local.get $frustumCulled))
    (i32.store offset=16 (i32.const 0) (local.get $excludedOptB))
    (local.get $written)
  )
)
