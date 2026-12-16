;; Zero-import synchronous WebAssembly kernel for `packRimWallPlumesInto`
;; (`packages/render/src/rim-wall-plumes/model.ts`).
;; Strictly <= 4,096 B, 1 static 64 KiB page (`0 memory.grow`).
;;
;; Linear memory layout (initial=1, max=1):
;;   0..31     outMeta: i32[0]=written, i32[1]=excludedOptionB, i32[2]=frustumCulled,
;;                      i32[3]=totalCandidates, f64[16]=maxPlumeTopM
;;   64..4671  outInstances: f32[96 * 12] (12 floats = 48 B per curtain instance)

(module
  (memory (export "mem") 1 1)

  (func $pack4_f64 (param $a f64) (param $b f64) (param $c f64) (param $d f64) (result v128)
    (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $a)) (local.get $b)))
      (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $c)) (local.get $d)))
    )
  )

  ;; 3-salt SIMD murmur hash for plume alpha, driftPhase, curlSeed (lanes 0, 1, 2)
  (func $hash3_sim (param $seedLo i32) (param $ix i32) (param $iy i32) (result f64 f64 f64)
    (local $h v128)
    (local.set $h
      (v128.xor
        (i32x4.splat
          (i32.xor
            (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
            (i32.mul (local.get $iy) (i32.const 668265263))))
        (v128.const i32x4 0x66fa 0x770b 0x881c 0)))
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13)))
        (i32x4.splat (i32.const 1274126177))))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))))
    (return
      (f64.mul (f64.convert_i32_u (i32x4.extract_lane 0 (local.get $h))) (f64.const 0x1p-32))
      (f64.mul (f64.convert_i32_u (i32x4.extract_lane 1 (local.get $h))) (f64.const 0x1p-32))
      (f64.mul (f64.convert_i32_u (i32x4.extract_lane 2 (local.get $h))) (f64.const 0x1p-32)))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $v)))
  )

  ;; Bit-exact @arcward/core floorMod(a, n) for finite a and n > 0
  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local $w f64)
    (local.set $r (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n))
          (then (return (f64.const 0.0))))
        (return (local.get $w))))
    (local.get $r)
  )

  ;; Bit-exact hash01(seedLo, ix, iy, salt)
  (func $hash01 (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (local.get $salt)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.mul
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 0x1p-32))
  )

  (func $isStrip (param $sNorm f64) (param $pairsF f64) (result i32)
    (f64.ge
      (call $floorMod (f64.mul (call $floorMod (local.get $sNorm) (f64.const 1.0)) (local.get $pairsF)) (f64.const 1.0))
      (f64.const 0.5))
  )

  (func $isInOneillWindow (param $absS f64) (param $halfSpanM f64) (param $circ f64) (param $pairs i32) (result i32)
    (local $pairsF f64)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (call $floorMod (f64.div (local.get $absS) (local.get $circ)) (f64.const 1.0)))
    (if (call $isStrip (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1))))
    (local.set $margin
      (f64.add
        (f64.const 0.015)
        (f64.min (f64.const 0.06) (f64.div (f64.max (f64.const 0.0) (local.get $halfSpanM)) (local.get $circ)))))
    (if (call $isStrip (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStrip (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)) (local.get $pairsF))
  )

  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $r f64)
    (local.set $x (f64.abs (local.get $a)))
    (local.set $y (f64.abs (local.get $b)))
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $r (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $r))))
    (if (f64.eq (local.get $x) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $r (f64.div (local.get $y) (local.get $x)))
    (f64.mul (local.get $x) (f64.sqrt (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $r)))))
  )

  (func (export "pack_plumes")
    (param $seedLo i32)
    (param $maxInstances i32)
    (param $isEndCap i32)
    (param $pairs i32)
    (param $baseCellS f64)
    (param $camS f64)
    (param $camU f64)
    (param $camH f64)
    (param $halfWidthM f64)
    (param $circM f64)
    (param $maxWallDistM f64)
    (param $cellSpanS f64)
    (param $maxAlongDistM f64)
    (param $heightCeilingM f64)
    (param $tanHalfX f64)
    (param $tanHalfY f64)
    (param $fx f64)
    (param $fy f64)
    (param $fz f64)
    (param $rx f64)
    (param $ry f64)
    (param $rz f64)
    (param $ux f64)
    (param $uy f64)
    (param $uz f64)
    (result i32)

    (local $written i32)
    (local $excluded i32)
    (local $culled i32)
    (local $candidates i32)
    (local $maxTop f64)
    (local $sideIdx i32)
    (local $hA f64)
    (local $hD f64)
    (local $hC f64)
    (local $wallSign f64)
    (local $wallU f64)
    (local $crossDist f64)
    (local $wallFade f64)
    (local $insetM f64)
    (local $plumeU f64)
    (local $ds i32)
    (local $cellF f64)
    (local $cellIdx i32)
    (local $absS f64)
    (local $halfSpanSM f64)
    (local $deltaS f64)
    (local $deltaU f64)
    (local $alongDist f64)
    (local $h33 f64)
    (local $h44 f64)
    (local $baseH f64)
    (local $rawHeightM f64)
    (local $heightM f64)
    (local $topH f64)
    (local $midZ f64)
    (local $boundR f64)
    (local $fwd f64)
    (local $depthPos f64)
    (local $sideProj f64)
    (local $vertProj f64)
    (local $alongFade f64)
    (local $distFade f64)
    (local $h55 f64)
    (local $rollDepthM f64)
    (local $safeDeltaS f64)
    (local $basePtr i32)

    (if (i32.gt_s (local.get $maxInstances) (i32.const 96))
      (then (local.set $maxInstances (i32.const 96))))
    (if (i32.lt_s (local.get $maxInstances) (i32.const 0))
      (then (local.set $maxInstances (i32.const 0))))

    (local.set $insetM (select (f64.const 90.0) (f64.const 220.0) (local.get $isEndCap)))
    (local.set $maxTop (f64.const 0.0))

    (local.set $sideIdx (i32.const 0))
    (block $sideDone
      (loop $sideLoop
        (br_if $sideDone (i32.or (i32.ge_s (local.get $sideIdx) (i32.const 2)) (i32.ge_s (local.get $written) (local.get $maxInstances))))
        (local.set $wallSign (select (f64.const -1.0) (f64.const 1.0) (i32.eqz (local.get $sideIdx))))
        (local.set $wallU (f64.mul (local.get $wallSign) (local.get $halfWidthM)))
        (local.set $crossDist (f64.abs (f64.sub (local.get $camU) (local.get $wallU))))
        (if (f64.le (local.get $crossDist) (local.get $maxWallDistM))
          (then
            (local.set $wallFade
              (f64.sub
                (f64.const 1.0)
                (call $clamp
                  (f64.div
                    (f64.sub (local.get $crossDist) (f64.mul (local.get $maxWallDistM) (f64.const 0.68)))
                    (f64.mul (local.get $maxWallDistM) (f64.const 0.32)))
                  (f64.const 0.0)
                  (f64.const 1.0))))
            (local.set $plumeU (f64.sub (local.get $wallU) (f64.mul (local.get $wallSign) (local.get $insetM))))

            (local.set $ds (i32.const -12))
            (block $dsDone
              (loop $dsLoop
                (br_if $dsDone (i32.or (i32.gt_s (local.get $ds) (i32.const 12)) (i32.ge_s (local.get $written) (local.get $maxInstances))))
                (block $cont
                  (local.set $cellF (f64.add (local.get $baseCellS) (f64.convert_i32_s (local.get $ds))))
                  (local.set $cellIdx (i32.trunc_sat_f64_s (local.get $cellF)))
                  (local.set $absS
                    (f64.add
                      (f64.mul (f64.add (local.get $cellF) (f64.const 0.5)) (local.get $cellSpanS))
                      (f64.mul
                        (f64.sub (call $hash01 (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx) (i32.const 0x11a5)) (f64.const 0.5))
                        (f64.mul (local.get $cellSpanS) (f64.const 0.42)))))
                  (local.set $halfSpanSM
                    (f64.mul
                      (local.get $cellSpanS)
                      (f64.add
                        (f64.const 0.62)
                        (f64.mul (f64.const 0.36) (call $hash01 (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx) (i32.const 0x22b6))))))
                  (local.set $candidates (i32.add (local.get $candidates) (i32.const 1)))

                  (if (i32.gt_s (local.get $pairs) (i32.const 0))
                    (then
                      (if (call $isInOneillWindow (local.get $absS) (f64.mul (local.get $halfSpanSM) (f64.const 0.5)) (local.get $circM) (local.get $pairs))
                        (then
                          (local.set $excluded (i32.add (local.get $excluded) (i32.const 1)))
                          (br $cont)))))

                  (local.set $deltaS (f64.sub (local.get $absS) (local.get $camS)))
                  (local.set $deltaU (f64.sub (local.get $plumeU) (local.get $camU)))
                  (local.set $alongDist (f64.abs (local.get $deltaS)))
                  (br_if $cont (f64.gt (local.get $alongDist) (local.get $maxAlongDistM)))

                  (local.set $h33 (call $hash01 (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx) (i32.const 0x33c7)))
                  (local.set $h44 (call $hash01 (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx) (i32.const 0x44d8)))
                  (if (local.get $isEndCap)
                    (then
                      (local.set $baseH (f64.add (f64.const 40.0) (f64.mul (local.get $h33) (f64.min (f64.const 240.0) (f64.mul (local.get $heightCeilingM) (f64.const 0.16))))))
                      (local.set $rawHeightM (f64.mul (local.get $heightCeilingM) (f64.add (f64.const 0.36) (f64.mul (f64.const 0.42) (local.get $h44))))))
                    (else
                      (local.set $baseH (f64.add (f64.const 140.0) (f64.mul (local.get $h33) (f64.const 520.0))))
                      (local.set $rawHeightM (f64.add (f64.const 1600.0) (f64.mul (local.get $h44) (f64.const 2600.0))))))
                  (local.set $heightM (f64.max (f64.const 120.0) (f64.min (local.get $rawHeightM) (f64.sub (local.get $heightCeilingM) (local.get $baseH)))))
                  (local.set $topH (f64.add (local.get $baseH) (local.get $heightM)))

                  (local.set $midZ (f64.sub (f64.add (local.get $baseH) (f64.mul (local.get $heightM) (f64.const 0.5))) (local.get $camH)))
                  (local.set $boundR (f64.add (call $hypot2 (local.get $halfSpanSM) (f64.mul (local.get $heightM) (f64.const 0.55))) (f64.const 180.0)))
                  (local.set $fwd
                    (f64.add
                      (f64.add (f64.mul (local.get $deltaS) (local.get $fx)) (f64.mul (local.get $deltaU) (local.get $fy)))
                      (f64.mul (local.get $midZ) (local.get $fz))))
                  (if (f64.lt (local.get $fwd) (f64.neg (local.get $boundR)))
                    (then
                      (local.set $culled (i32.add (local.get $culled) (i32.const 1)))
                      (br $cont)))
                  (local.set $depthPos (f64.max (f64.const 0.1) (local.get $fwd)))
                  (if
                    (v128.any_true
                      (f64x2.gt
                        (f64x2.abs
                          (f64x2.add
                            (f64x2.add
                              (f64x2.mul (f64x2.splat (local.get $deltaS)) (f64x2.replace_lane 1 (f64x2.splat (local.get $rx)) (local.get $ux)))
                              (f64x2.mul (f64x2.splat (local.get $deltaU)) (f64x2.replace_lane 1 (f64x2.splat (local.get $ry)) (local.get $uy))))
                            (f64x2.mul (f64x2.splat (local.get $midZ)) (f64x2.replace_lane 1 (f64x2.splat (local.get $rz)) (local.get $uz)))))
                        (f64x2.add
                          (f64x2.mul (f64x2.splat (local.get $depthPos)) (f64x2.replace_lane 1 (f64x2.splat (local.get $tanHalfX)) (local.get $tanHalfY)))
                          (f64x2.splat (local.get $boundR)))))
                    (then
                      (local.set $culled (i32.add (local.get $culled) (i32.const 1)))
                      (br $cont)))

                  (local.set $alongFade
                    (f64.sub
                      (f64.const 1.0)
                      (call $clamp
                        (f64.div
                          (f64.sub (local.get $alongDist) (f64.mul (local.get $maxAlongDistM) (f64.const 0.65)))
                          (f64.mul (local.get $maxAlongDistM) (f64.const 0.35)))
                        (f64.const 0.0)
                        (f64.const 1.0))))
                  (local.set $distFade (f64.mul (local.get $wallFade) (local.get $alongFade)))
                  (br_if $cont (f64.le (local.get $distFade) (f64.const 0.01)))

                  (local.set $h55 (call $hash01 (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx) (i32.const 0x55e9)))
                  (if (local.get $isEndCap)
                    (then (local.set $rollDepthM (f64.add (f64.const 110.0) (f64.mul (local.get $h55) (f64.const 180.0)))))
                    (else (local.set $rollDepthM (f64.add (f64.const 280.0) (f64.mul (local.get $h55) (f64.const 520.0))))))

                  (if (i32.and (f64.gt (local.get $circM) (f64.const 0.0)) (f64.gt (f64.abs (local.get $deltaS)) (f64.mul (local.get $circM) (f64.const 0.5))))
                    (then
                      (local.set $safeDeltaS
                        (f64.sub
                          (call $floorMod (f64.add (local.get $deltaS) (f64.mul (local.get $circM) (f64.const 0.5))) (local.get $circM))
                          (f64.mul (local.get $circM) (f64.const 0.5)))))
                    (else (local.set $safeDeltaS (local.get $deltaS))))

                  (call $hash3_sim (local.get $seedLo) (local.get $cellIdx) (local.get $sideIdx))
                  (local.set $hC)
                  (local.set $hD)
                  (local.set $hA)

                  (local.set $basePtr (i32.add (i32.const 64) (i32.mul (local.get $written) (i32.const 48))))
                  (v128.store offset=0 (local.get $basePtr)
                    (call $pack4_f64 (local.get $safeDeltaS) (local.get $deltaU) (local.get $baseH) (local.get $halfSpanSM)))
                  (v128.store offset=16 (local.get $basePtr)
                    (call $pack4_f64
                      (local.get $heightM)
                      (local.get $rollDepthM)
                      (local.get $wallSign)
                      (f64.add (f64.const 0.52) (f64.mul (f64.const 0.32) (local.get $hA)))))
                  (v128.store offset=32 (local.get $basePtr)
                    (call $pack4_f64
                      (local.get $hD)
                      (select (f64.const 1.0) (f64.const 0.0) (local.get $isEndCap))
                      (local.get $hC)
                      (local.get $distFade)))

                  (if (f64.gt (local.get $topH) (local.get $maxTop))
                    (then (local.set $maxTop (local.get $topH))))
                  (local.set $written (i32.add (local.get $written) (i32.const 1)))
                )
                (local.set $ds (i32.add (local.get $ds) (i32.const 1)))
                (br $dsLoop)))))
        (local.set $sideIdx (i32.add (local.get $sideIdx) (i32.const 1)))
        (br $sideLoop)))

    (i32.store offset=0 (i32.const 0) (local.get $written))
    (i32.store offset=4 (i32.const 0) (local.get $excluded))
    (i32.store offset=8 (i32.const 0) (local.get $culled))
    (i32.store offset=12 (i32.const 0) (local.get $candidates))
    (f64.store offset=16 (i32.const 0) (local.get $maxTop))
    (local.get $written)
  )
)
