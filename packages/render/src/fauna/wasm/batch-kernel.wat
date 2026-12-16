;; Synchronous zero-import fixed-width SIMD WAT/WASM kernel for per-frame fauna culling,
;; body-plan bucketing (0..4), and 64-byte GPU instance packing (<= 4,096 B, 0 Relaxed SIMD).
(module
  (memory (export "memory") 2 64)

  ;; Deterministic f64 [cos(x), sin(x)] via paired 2-lane f64x2 Horner chain (~1e-10 accuracy).
  (func $det_sincos2 (param $xIn f64) (result v128)
    (local $x f64)
    (local $q f64)
    (local $r f64)
    (local $r2 f64)
    (local $r2v v128)
    (local $cs v128)
    (local $quad i32)
    (local $c f64)
    (local $s f64)

    (local.set $x (local.get $xIn))
    (if (f64.gt (f64.abs (local.get $x)) (f64.const 10000000.0))
      (then
        (local.set $x
          (f64.sub
            (local.get $x)
            (f64.mul
              (f64.trunc (f64.div (local.get $x) (f64.const 6.283185307179586)))
              (f64.const 6.283185307179586)
            )
          )
        )
      )
    )
    (local.set $q (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $q) (f64.const 1.5707963267341256)))
        (f64.mul (local.get $q) (f64.const 6.077100506506192e-11))
      )
    )
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $r2v (f64x2.splat (local.get $r2)))

    ;; Lane 0 = cos(r), Lane 1 = sin(r)/r
    (local.set $cs
      (f64x2.add
        (v128.const f64x2 1.0 1.0)
        (f64x2.mul
          (local.get $r2v)
          (f64x2.add
            (v128.const f64x2 -0.5 -0.16666666666666666)
            (f64x2.mul
              (local.get $r2v)
              (f64x2.add
                (v128.const f64x2 0.041666666666666664 0.008333333333333333)
                (f64x2.mul
                  (local.get $r2v)
                  (f64x2.add
                    (v128.const f64x2 -0.001388888888888889 -0.0001984126984126984)
                    (f64x2.mul
                      (local.get $r2v)
                      (f64x2.add
                        (v128.const f64x2 2.48015873015873e-5 2.7557319223985893e-6)
                        (f64x2.mul (local.get $r2v) (v128.const f64x2 -2.755731922398589e-7 -2.505210838544172e-8))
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
    (local.set $cs (f64x2.mul (local.get $cs) (f64x2.replace_lane 1 (v128.const f64x2 1.0 1.0) (local.get $r))))
    (local.set $c (f64x2.extract_lane 0 (local.get $cs)))
    (local.set $s (f64x2.extract_lane 1 (local.get $cs)))
    (local.set $quad (i32.and (i32.trunc_f64_s (local.get $q)) (i32.const 3)))
    (if (i32.eqz (local.get $quad))
      (then (return (local.get $cs)))
    )
    (if (i32.eq (local.get $quad) (i32.const 1))
      (then (return (f64x2.replace_lane 1 (f64x2.splat (f64.neg (local.get $s))) (local.get $c))))
    )
    (if (i32.eq (local.get $quad) (i32.const 2))
      (then (return (f64x2.neg (local.get $cs))))
    )
    (f64x2.replace_lane 1 (f64x2.splat (local.get $s)) (f64.neg (local.get $c)))
  )

  ;; Paired 2-lane fixed-width f64x2 atan([x0, x1]) for bounded slopes |x| <= 1.0 (~1e-11 err).
  (func $det_atan_unit2 (param $x v128) (result v128)
    (local $ax v128)
    (local $hi v128)
    (local $sqrt3 v128)
    (local $one v128)
    (local $u v128)
    (local $u2 v128)
    (local $base v128)
    (local $res v128)

    (local.set $ax (f64x2.abs (local.get $x)))
    (local.set $hi (f64x2.gt (local.get $ax) (f64x2.splat (f64.const 0.2679491924311227))))
    (local.set $sqrt3 (f64x2.splat (f64.const 1.7320508075688772)))
    (local.set $one (v128.const f64x2 1.0 1.0))
    (local.set $u
      (v128.bitselect
        (f64x2.div (f64x2.sub (f64x2.mul (local.get $ax) (local.get $sqrt3)) (local.get $one)) (f64x2.add (local.get $sqrt3) (local.get $ax)))
        (local.get $ax)
        (local.get $hi)
      )
    )
    (local.set $base (v128.and (f64x2.splat (f64.const 0.5235987755982988)) (local.get $hi)))
    (local.set $u2 (f64x2.mul (local.get $u) (local.get $u)))
    (local.set $res
      (f64x2.add
        (local.get $base)
        (f64x2.mul
          (local.get $u)
          (f64x2.add
            (local.get $one)
            (f64x2.mul
              (local.get $u2)
              (f64x2.add
                (f64x2.splat (f64.const -0.3333333333333333))
                (f64x2.mul
                  (local.get $u2)
                  (f64x2.add
                    (f64x2.splat (f64.const 0.2))
                    (f64x2.mul
                      (local.get $u2)
                      (f64x2.add
                        (f64x2.splat (f64.const -0.14285714285714285))
                        (f64x2.mul
                          (local.get $u2)
                          (f64x2.add
                            (f64x2.splat (f64.const 0.1111111111111111))
                            (f64x2.mul
                              (local.get $u2)
                              (f64x2.add
                                (f64x2.splat (f64.const -0.09090909090909091))
                                (f64x2.mul
                                  (local.get $u2)
                                  (f64x2.add
                                    (f64x2.splat (f64.const 0.07692307692307693))
                                    (f64x2.mul (local.get $u2) (f64x2.splat (f64.const -0.06666666666666667)))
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
            )
          )
        )
      )
    )
    (v128.bitselect (f64x2.neg (local.get $res)) (local.get $res) (f64x2.lt (local.get $x) (v128.const f64x2 0.0 0.0)))
  )

  ;; Executes Pass 1 (2-wide f64x2 SIMD cull + scalar tail -> candPtr + buckets[0..4]),
  ;; prefix sums bucketOffsets[0..4], and Pass 2 (paired trig/atan + 4x v128.store GPU instances).
  (func (export "pack_fauna") (param $cfg i32) (result i32)
    (local $circ f64)
    (local $halfCirc f64)
    (local $negHalfCirc f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $negHalfTiles f64)
    (local $camTs0 f64)
    (local $camS f64)
    (local $camU f64)
    (local $camH f64)
    (local $maxDistSq f64)
    (local $fwdS f64)
    (local $fwdU f64)

    (local $circ2 v128)
    (local $halfCirc2 v128)
    (local $negHalfCirc2 v128)
    (local $tiles2 v128)
    (local $halfTiles2 v128)
    (local $negHalfTiles2 v128)
    (local $camTs0_2 v128)
    (local $camS2 v128)
    (local $camU2 v128)
    (local $camH2 v128)
    (local $maxDistSq2 v128)
    (local $fwdS2 v128)
    (local $fwdU2 v128)
    (local $inf2 v128)
    (local $sixtyFour2 v128)

    (local $limit i32)
    (local $cap i32)
    (local $speciesCount i32)
    (local $ts0Len i32)
    (local $pitchLen i32)
    (local $speedLen i32)
    (local $velLen i32)
    (local $phaseLen i32)

    (local $speciesPtr i32)
    (local $ts0Ptr i32)
    (local $sPtr i32)
    (local $uPtr i32)
    (local $hPtr i32)
    (local $yawPtr i32)
    (local $pitchPtr i32)
    (local $speedPtr i32)
    (local $velSPtr i32)
    (local $velUPtr i32)
    (local $phasePtr i32)
    (local $spIdPtr i32)
    (local $candPtr i32)
    (local $outPtr i32)
    (local $lensPtr i32)
    (local $offsPtr i32)
    (local $cursPtr i32)
    (local $slopeLen i32)
    (local $slopeSPtr i32)
    (local $slopeUPtr i32)

    (local $i i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $accepted i32)
    (local $spIdx i32)
    (local $spBase i32)
    (local $planId i32)
    (local $ts0 f64)
    (local $rawS f64)
    (local $rawU f64)
    (local $rawH32 f32)
    (local $rawH f64)
    (local $dt f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $distSq f64)
    (local $behindPad f64)
    (local $cBase i32)
    (local $addr i32)

    (local $u2 v128)
    (local $du2 v128)
    (local $uOk2 v128)
    (local $ts0_2 v128)
    (local $s2 v128)
    (local $dt2 v128)
    (local $ds2 v128)
    (local $wrapMask2 v128)
    (local $wrapVal2 v128)
    (local $distSq2 v128)
    (local $rawH2 v128)
    (local $dh2 v128)
    (local $behind2 v128)
    (local $ok2 v128)
    (local $laneMask i32)
    (local $lane i32)
    (local $candIdx i32)
    (local $laneDs f64)
    (local $laneDu f64)
    (local $laneDot f64)

    (local $p i32)
    (local $cursor i32)
    (local $bLen i32)

    (local $slot i32)
    (local $oBase i32)
    (local $yaw f32)
    (local $pitch f32)
    (local $roll f32)
    (local $gs32 f32)
    (local $gu32 f32)
    (local $gs f64)
    (local $gu f64)
    (local $magSq f64)
    (local $scale f64)
    (local $csY v128)
    (local $cosY f64)
    (local $sinY f64)
    (local $gAlong f64)
    (local $gCross f64)
    (local $slopes2 v128)
    (local $speed f64)
    (local $vs f64)
    (local $vu f64)
    (local $cruise f64)
    (local $speedNorm f32)
    (local $phase32 f32)
    (local $phaseMod f64)
    (local $candDs f32)
    (local $candDu f32)
    (local $vOut v128)

    ;; Load f64 header params + splat SIMD constants
    (local.set $circ (f64.load offset=0 (local.get $cfg)))
    (local.set $halfCirc (f64.load offset=8 (local.get $cfg)))
    (local.set $negHalfCirc (f64.neg (local.get $halfCirc)))
    (local.set $tiles (f64.load offset=16 (local.get $cfg)))
    (local.set $halfTiles (f64.load offset=24 (local.get $cfg)))
    (local.set $negHalfTiles (f64.neg (local.get $halfTiles)))
    (local.set $camTs0 (f64.load offset=32 (local.get $cfg)))
    (local.set $camS (f64.load offset=40 (local.get $cfg)))
    (local.set $camU (f64.load offset=48 (local.get $cfg)))
    (local.set $camH (f64.load offset=56 (local.get $cfg)))
    (local.set $maxDistSq (f64.load offset=64 (local.get $cfg)))
    (local.set $fwdS (f64.load offset=72 (local.get $cfg)))
    (local.set $fwdU (f64.load offset=80 (local.get $cfg)))

    (local.set $circ2 (f64x2.splat (local.get $circ)))
    (local.set $halfCirc2 (f64x2.splat (local.get $halfCirc)))
    (local.set $negHalfCirc2 (f64x2.splat (local.get $negHalfCirc)))
    (local.set $tiles2 (f64x2.splat (local.get $tiles)))
    (local.set $halfTiles2 (f64x2.splat (local.get $halfTiles)))
    (local.set $negHalfTiles2 (f64x2.splat (local.get $negHalfTiles)))
    (local.set $camTs0_2 (f64x2.splat (local.get $camTs0)))
    (local.set $camS2 (f64x2.splat (local.get $camS)))
    (local.set $camU2 (f64x2.splat (local.get $camU)))
    (local.set $camH2 (f64x2.splat (local.get $camH)))
    (local.set $maxDistSq2 (f64x2.splat (local.get $maxDistSq)))
    (local.set $fwdS2 (f64x2.splat (local.get $fwdS)))
    (local.set $fwdU2 (f64x2.splat (local.get $fwdU)))
    (local.set $inf2 (f64x2.splat (f64.const inf)))
    (local.set $sixtyFour2 (f64x2.splat (f64.const 64.0)))

    ;; Load lengths & pointers
    (local.set $limit (i32.load offset=88 (local.get $cfg)))
    (local.set $cap (i32.load offset=92 (local.get $cfg)))
    (local.set $speciesCount (i32.load offset=96 (local.get $cfg)))
    (local.set $ts0Len (i32.load offset=100 (local.get $cfg)))
    (local.set $pitchLen (i32.load offset=104 (local.get $cfg)))
    (local.set $speedLen (i32.load offset=108 (local.get $cfg)))
    (local.set $velLen (i32.load offset=112 (local.get $cfg)))
    (local.set $phaseLen (i32.load offset=116 (local.get $cfg)))

    (local.set $speciesPtr (i32.load offset=120 (local.get $cfg)))
    (local.set $ts0Ptr (i32.load offset=124 (local.get $cfg)))
    (local.set $sPtr (i32.load offset=128 (local.get $cfg)))
    (local.set $uPtr (i32.load offset=132 (local.get $cfg)))
    (local.set $hPtr (i32.load offset=136 (local.get $cfg)))
    (local.set $yawPtr (i32.load offset=140 (local.get $cfg)))
    (local.set $pitchPtr (i32.load offset=144 (local.get $cfg)))
    (local.set $speedPtr (i32.load offset=148 (local.get $cfg)))
    (local.set $velSPtr (i32.load offset=152 (local.get $cfg)))
    (local.set $velUPtr (i32.load offset=156 (local.get $cfg)))
    (local.set $phasePtr (i32.load offset=160 (local.get $cfg)))
    (local.set $spIdPtr (i32.load offset=164 (local.get $cfg)))
    (local.set $candPtr (i32.load offset=168 (local.get $cfg)))
    (local.set $outPtr (i32.load offset=172 (local.get $cfg)))
    (local.set $lensPtr (i32.load offset=176 (local.get $cfg)))
    (local.set $offsPtr (i32.load offset=180 (local.get $cfg)))
    (local.set $cursPtr (i32.load offset=184 (local.get $cfg)))
    (local.set $slopeLen (i32.load offset=188 (local.get $cfg)))
    (local.set $slopeSPtr (i32.load offset=192 (local.get $cfg)))
    (local.set $slopeUPtr (i32.load offset=196 (local.get $cfg)))

    ;; Zero bucketLens[0..4] and bucketOffsets[0..4] (20 bytes each)
    (memory.fill (local.get $lensPtr) (i32.const 0) (i32.const 20))
    (memory.fill (local.get $offsPtr) (i32.const 0) (i32.const 20))

    ;; Pass 1A: 2-wide fixed-width f64x2 SIMD culling loop
    (local.set $i (i32.const 0))
    (local.set $accepted (i32.const 0))
    (local.set $cBase (local.get $candPtr))
    (block $done_p1_simd
      (loop $loop_p1_simd
        (br_if $done_p1_simd (i32.ge_s (i32.add (local.get $i) (i32.const 1)) (local.get $limit)))
        (br_if $done_p1_simd (i32.ge_s (i32.add (local.get $accepted) (i32.const 1)) (local.get $cap)))

        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $u2 (v128.load (i32.add (local.get $uPtr) (local.get $off8))))
        (local.set $du2 (f64x2.sub (local.get $u2) (local.get $camU2)))
        (local.set $uOk2
          (v128.and
            (f64x2.lt (f64x2.abs (local.get $u2)) (local.get $inf2))
            (f64x2.le (f64x2.mul (local.get $du2) (local.get $du2)) (local.get $maxDistSq2))
          )
        )
        (if (i64x2.bitmask (local.get $uOk2))
          (then
            (if (i32.gt_s (local.get $ts0Len) (i32.const 0))
              (then (local.set $ts0_2 (v128.load (i32.add (local.get $ts0Ptr) (local.get $off8)))))
              (else (local.set $ts0_2 (v128.const f64x2 0.0 0.0)))
            )
            (local.set $s2 (v128.load (i32.add (local.get $sPtr) (local.get $off8))))

            ;; Seam-safe tile wrap across 2 lanes (bitselect isolates wrapped lanes cleanly)
            (local.set $dt2 (f64x2.sub (local.get $ts0_2) (local.get $camTs0_2)))
            (local.set $wrapMask2
              (v128.or
                (f64x2.gt (local.get $dt2) (local.get $halfTiles2))
                (f64x2.lt (local.get $dt2) (local.get $negHalfTiles2))
              )
            )
            (if (i64x2.bitmask (local.get $wrapMask2))
              (then
                (local.set $wrapVal2
                  (f64x2.sub
                    (local.get $dt2)
                    (f64x2.mul (f64x2.trunc (f64x2.div (local.get $dt2) (local.get $tiles2))) (local.get $tiles2))
                  )
                )
                (local.set $wrapVal2 (f64x2.sub (local.get $wrapVal2) (v128.and (local.get $tiles2) (f64x2.gt (local.get $wrapVal2) (local.get $halfTiles2)))))
                (local.set $wrapVal2 (f64x2.add (local.get $wrapVal2) (v128.and (local.get $tiles2) (f64x2.lt (local.get $wrapVal2) (local.get $negHalfTiles2)))))
                (local.set $dt2 (v128.bitselect (local.get $wrapVal2) (local.get $dt2) (local.get $wrapMask2)))
              )
            )

            ;; Seam-safe ring wrap on ds2 = dt2 * 64 + (s2 - camS2)
            (local.set $ds2
              (f64x2.add
                (f64x2.mul (local.get $dt2) (local.get $sixtyFour2))
                (f64x2.sub (local.get $s2) (local.get $camS2))
              )
            )
            (local.set $wrapMask2
              (v128.or
                (f64x2.gt (local.get $ds2) (local.get $halfCirc2))
                (f64x2.le (local.get $ds2) (local.get $negHalfCirc2))
              )
            )
            (if (i64x2.bitmask (local.get $wrapMask2))
              (then
                (local.set $wrapVal2
                  (f64x2.sub
                    (local.get $ds2)
                    (f64x2.mul (f64x2.trunc (f64x2.div (local.get $ds2) (local.get $circ2))) (local.get $circ2))
                  )
                )
                (local.set $wrapVal2 (f64x2.sub (local.get $wrapVal2) (v128.and (local.get $circ2) (f64x2.gt (local.get $wrapVal2) (local.get $halfCirc2)))))
                (local.set $wrapVal2 (f64x2.add (local.get $wrapVal2) (v128.and (local.get $circ2) (f64x2.le (local.get $wrapVal2) (local.get $negHalfCirc2)))))
                (local.set $ds2 (v128.bitselect (local.get $wrapVal2) (local.get $ds2) (local.get $wrapMask2)))
              )
            )

            (local.set $distSq2 (f64x2.add (f64x2.mul (local.get $ds2) (local.get $ds2)) (f64x2.mul (local.get $du2) (local.get $du2))))
            (local.set $rawH2
              (f64x2.promote_low_f32x4
                (v128.load64_zero (i32.add (local.get $hPtr) (i32.shl (local.get $i) (i32.const 2))))
              )
            )
            (local.set $dh2 (f64x2.sub (local.get $rawH2) (local.get $camH2)))
            (local.set $ok2
              (v128.and
                (local.get $uOk2)
                (v128.and
                  (v128.and
                    (f64x2.lt (f64x2.abs (local.get $ts0_2)) (local.get $inf2))
                    (f64x2.lt (f64x2.abs (local.get $s2)) (local.get $inf2))
                  )
                  (v128.and
                    (f64x2.le (local.get $distSq2) (local.get $maxDistSq2))
                    (v128.and
                      (f64x2.lt (f64x2.abs (local.get $rawH2)) (local.get $inf2))
                      (f64x2.le
                        (f64x2.add (local.get $distSq2) (f64x2.mul (local.get $dh2) (local.get $dh2)))
                        (local.get $maxDistSq2)
                      )
                    )
                  )
                )
              )
            )
            (local.set $laneMask (i64x2.bitmask (local.get $ok2)))
            (if (local.get $laneMask)
              (then
                (local.set $behind2
                  (f64x2.add
                    (f64x2.mul (local.get $ds2) (local.get $fwdS2))
                    (f64x2.mul (local.get $du2) (local.get $fwdU2))
                  )
                )
                (local.set $lane (i32.const 0))
                (block $lanesDone
                  (loop $laneLp
                    (br_if $lanesDone (i32.ge_s (local.get $lane) (i32.const 2)))
                    (if (i32.and (local.get $laneMask) (i32.shl (i32.const 1) (local.get $lane)))
                      (then
                        (block $skipLane
                          (local.set $candIdx (i32.add (local.get $i) (local.get $lane)))
                          (local.set $spIdx
                            (i32.load16_u (i32.add (local.get $spIdPtr) (i32.shl (local.get $candIdx) (i32.const 1))))
                          )
                          (br_if $skipLane (i32.ge_u (local.get $spIdx) (local.get $speciesCount)))
                          (local.set $spBase (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48))))
                          (br_if $skipLane (f32.eq (f32.load offset=44 (local.get $spBase)) (f32.const 0.0)))

                          (if (local.get $lane)
                            (then
                              (local.set $laneDs (f64x2.extract_lane 1 (local.get $ds2)))
                              (local.set $laneDu (f64x2.extract_lane 1 (local.get $du2)))
                              (local.set $laneDot (f64x2.extract_lane 1 (local.get $behind2)))
                            )
                            (else
                              (local.set $laneDs (f64x2.extract_lane 0 (local.get $ds2)))
                              (local.set $laneDu (f64x2.extract_lane 0 (local.get $du2)))
                              (local.set $laneDot (f64x2.extract_lane 0 (local.get $behind2)))
                            )
                          )
                          (br_if $skipLane
                            (f64.lt (local.get $laneDot) (f64.neg (f64.promote_f32 (f32.load offset=8 (local.get $spBase)))))
                          )
                          (local.set $planId (i32.trunc_f32_s (f32.load offset=0 (local.get $spBase))))
                          (if (i32.lt_s (local.get $planId) (i32.const 0)) (then (local.set $planId (i32.const 0))))
                          (if (i32.gt_s (local.get $planId) (i32.const 4)) (then (local.set $planId (i32.const 4))))

                          (i32.store offset=0 (local.get $cBase) (local.get $candIdx))
                          (i32.store offset=4 (local.get $cBase) (i32.or (i32.shl (local.get $spIdx) (i32.const 3)) (local.get $planId)))
                          (f32.store offset=8 (local.get $cBase) (f32.demote_f64 (local.get $laneDs)))
                          (f32.store offset=12 (local.get $cBase) (f32.demote_f64 (local.get $laneDu)))
                          (local.set $cBase (i32.add (local.get $cBase) (i32.const 16)))

                          (local.set $addr (i32.add (local.get $lensPtr) (i32.shl (local.get $planId) (i32.const 2))))
                          (i32.store (local.get $addr) (i32.add (i32.load (local.get $addr)) (i32.const 1)))
                          (local.set $accepted (i32.add (local.get $accepted) (i32.const 1)))
                        )
                      )
                    )
                    (local.set $lane (i32.add (local.get $lane) (i32.const 1)))
                    (br $laneLp)
                  )
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $loop_p1_simd)
      )
    )

    ;; Pass 1B: Scalar tail for odd limit or cap-1 boundary
    (block $done_p1
      (loop $loop_p1
        (br_if $done_p1 (i32.ge_s (local.get $i) (local.get $limit)))
        (br_if $done_p1 (i32.ge_s (local.get $accepted) (local.get $cap)))

        (block $skip_p1
          (local.set $spIdx
            (i32.load16_u (i32.add (local.get $spIdPtr) (i32.shl (local.get $i) (i32.const 1))))
          )
          (br_if $skip_p1 (i32.ge_u (local.get $spIdx) (local.get $speciesCount)))
          (local.set $spBase (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48))))
          (br_if $skip_p1 (f32.eq (f32.load offset=44 (local.get $spBase)) (f32.const 0.0)))

          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $rawU (f64.load (i32.add (local.get $uPtr) (local.get $off8))))
          (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $rawU)) (f64.const inf))))
          (local.set $du (f64.sub (local.get $rawU) (local.get $camU)))
          (br_if $skip_p1 (i32.eqz (f64.le (f64.mul (local.get $du) (local.get $du)) (local.get $maxDistSq))))

          (if (i32.lt_s (local.get $i) (local.get $ts0Len))
            (then
              (local.set $ts0 (f64.load (i32.add (local.get $ts0Ptr) (local.get $off8))))
              (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $ts0)) (f64.const inf))))
            )
            (else (local.set $ts0 (f64.const 0.0)))
          )

          (local.set $rawS (f64.load (i32.add (local.get $sPtr) (local.get $off8))))
          (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $rawS)) (f64.const inf))))

          (local.set $dt (f64.sub (local.get $ts0) (local.get $camTs0)))
          (if (i32.or (f64.gt (local.get $dt) (local.get $halfTiles)) (f64.lt (local.get $dt) (local.get $negHalfTiles)))
            (then
              (local.set $dt
                (f64.sub (local.get $dt) (f64.mul (f64.trunc (f64.div (local.get $dt) (local.get $tiles))) (local.get $tiles)))
              )
              (if (f64.gt (local.get $dt) (local.get $halfTiles))
                (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
                (else (if (f64.lt (local.get $dt) (local.get $negHalfTiles)) (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))))
              )
            )
          )

          (local.set $ds (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $rawS) (local.get $camS))))
          (if (i32.or (f64.gt (local.get $ds) (local.get $halfCirc)) (f64.le (local.get $ds) (local.get $negHalfCirc)))
            (then
              (local.set $ds
                (f64.sub (local.get $ds) (f64.mul (f64.trunc (f64.div (local.get $ds) (local.get $circ))) (local.get $circ)))
              )
              (if (f64.gt (local.get $ds) (local.get $halfCirc))
                (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
                (else (if (f64.le (local.get $ds) (local.get $negHalfCirc)) (then (local.set $ds (f64.add (local.get $ds) (local.get $circ))))))
              )
            )
          )

          (local.set $distSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (br_if $skip_p1 (i32.eqz (f64.le (local.get $distSq) (local.get $maxDistSq))))

          (local.set $behindPad (f64.promote_f32 (f32.load offset=8 (local.get $spBase))))
          (br_if $skip_p1
            (f64.lt
              (f64.add (f64.mul (local.get $ds) (local.get $fwdS)) (f64.mul (local.get $du) (local.get $fwdU)))
              (f64.neg (local.get $behindPad))
            )
          )

          (local.set $rawH32 (f32.load (i32.add (local.get $hPtr) (i32.shl (local.get $i) (i32.const 2)))))
          (br_if $skip_p1 (i32.eqz (f32.lt (f32.abs (local.get $rawH32)) (f32.const inf))))
          (local.set $dh (f64.sub (f64.promote_f32 (local.get $rawH32)) (local.get $camH)))
          (br_if $skip_p1 (i32.eqz (f64.le (f64.add (local.get $distSq) (f64.mul (local.get $dh) (local.get $dh))) (local.get $maxDistSq))))

          (local.set $planId (i32.trunc_f32_s (f32.load offset=0 (local.get $spBase))))
          (if (i32.lt_s (local.get $planId) (i32.const 0)) (then (local.set $planId (i32.const 0))))
          (if (i32.gt_s (local.get $planId) (i32.const 4)) (then (local.set $planId (i32.const 4))))

          (i32.store offset=0 (local.get $cBase) (local.get $i))
          (i32.store offset=4 (local.get $cBase) (i32.or (i32.shl (local.get $spIdx) (i32.const 3)) (local.get $planId)))
          (f32.store offset=8 (local.get $cBase) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=12 (local.get $cBase) (f32.demote_f64 (local.get $du)))
          (local.set $cBase (i32.add (local.get $cBase) (i32.const 16)))

          (local.set $addr (i32.add (local.get $lensPtr) (i32.shl (local.get $planId) (i32.const 2))))
          (i32.store (local.get $addr) (i32.add (i32.load (local.get $addr)) (i32.const 1)))
          (local.set $accepted (i32.add (local.get $accepted) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_p1)
      )
    )

    (if (i32.eqz (local.get $accepted)) (then (return (i32.const 0))))

    ;; Prefix sums across planId = 0..4 into bucketOffsets & bucketCursors
    (local.set $p (i32.const 0))
    (local.set $cursor (i32.const 0))
    (block $done_pref
      (loop $loop_pref
        (br_if $done_pref (i32.ge_s (local.get $p) (i32.const 5)))
        (local.set $off4 (i32.shl (local.get $p) (i32.const 2)))
        (i32.store (i32.add (local.get $offsPtr) (local.get $off4)) (local.get $cursor))
        (i32.store (i32.add (local.get $cursPtr) (local.get $off4)) (local.get $cursor))
        (local.set $bLen (i32.load (i32.add (local.get $lensPtr) (local.get $off4))))
        (local.set $cursor (i32.add (local.get $cursor) (local.get $bLen)))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop_pref)
      )
    )

    ;; Pass 2: Stream survivors into bucket-ordered 64-byte GPU instances (4x v128.store).
    (local.set $p (i32.const 0))
    (local.set $cBase (local.get $candPtr))
    (block $done_p2
      (loop $loop_p2
        (br_if $done_p2 (i32.ge_s (local.get $p) (local.get $accepted)))

        (local.set $i (i32.load offset=0 (local.get $cBase)))
        (local.set $spIdx (i32.load offset=4 (local.get $cBase)))
        (local.set $planId (i32.and (local.get $spIdx) (i32.const 7)))
        (local.set $spIdx (i32.shr_u (local.get $spIdx) (i32.const 3)))
        (local.set $candDs (f32.load offset=8 (local.get $cBase)))
        (local.set $candDu (f32.load offset=12 (local.get $cBase)))
        (local.set $cBase (i32.add (local.get $cBase) (i32.const 16)))

        ;; slot = cursors[planId]++
        (local.set $addr (i32.add (local.get $cursPtr) (i32.shl (local.get $planId) (i32.const 2))))
        (local.set $slot (i32.load (local.get $addr)))
        (i32.store (local.get $addr) (i32.add (local.get $slot) (i32.const 1)))
        (local.set $oBase (i32.add (local.get $outPtr) (i32.shl (local.get $slot) (i32.const 6))))

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $spBase (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48))))

        ;; oBase+0: (ds, du, absH, scaleM) via v128.store
        (local.set $vOut
          (f32x4.replace_lane 3
            (f32x4.replace_lane 2
              (f32x4.replace_lane 1 (f32x4.splat (local.get $candDs)) (local.get $candDu))
              (f32.load (i32.add (local.get $hPtr) (local.get $off4)))
            )
            (f32.load offset=4 (local.get $spBase))
          )
        )
        (v128.store offset=0 (local.get $oBase) (local.get $vOut))

        ;; yawRad & pitchRad
        (local.set $yaw (f32.load (i32.add (local.get $yawPtr) (local.get $off4))))
        (if (i32.eqz (f32.lt (f32.abs (local.get $yaw)) (f32.const inf)))
          (then (local.set $yaw (f32.const 0.0)))
        )

        (if (i32.lt_s (local.get $i) (local.get $pitchLen))
          (then
            (local.set $pitch (f32.load (i32.add (local.get $pitchPtr) (local.get $off4))))
            (if (i32.eqz (f32.lt (f32.abs (local.get $pitch)) (f32.const inf)))
              (then (local.set $pitch (f32.const 0.0)))
            )
          )
          (else (local.set $pitch (f32.const 0.0)))
        )

        ;; Bounded ground slope projection using paired $det_sincos2 & $det_atan_unit2
        (local.set $roll (f32.const 0.0))
        (if
          (i32.and
            (i32.lt_s (local.get $i) (local.get $slopeLen))
            (i32.and (i32.ne (local.get $planId) (i32.const 1)) (i32.ne (local.get $planId) (i32.const 2)))
          )
          (then
            (local.set $gs32 (f32.load (i32.add (local.get $slopeSPtr) (local.get $off4))))
            (local.set $gu32 (f32.load (i32.add (local.get $slopeUPtr) (local.get $off4))))
            (if
              (i32.and
                (f32.lt (f32.abs (local.get $gs32)) (f32.const inf))
                (f32.lt (f32.abs (local.get $gu32)) (f32.const inf))
              )
              (then
                (local.set $gs (f64.promote_f32 (local.get $gs32)))
                (local.set $gu (f64.promote_f32 (local.get $gu32)))
                (if
                  (i32.or (f64.ne (local.get $gs) (f64.const 0.0)) (f64.ne (local.get $gu) (f64.const 0.0)))
                  (then
                    (local.set $magSq (f64.add (f64.mul (local.get $gs) (local.get $gs)) (f64.mul (local.get $gu) (local.get $gu))))
                    (if (f64.gt (local.get $magSq) (f64.const 1.0))
                      (then
                        (local.set $scale (f64.div (f64.const 1.0) (f64.sqrt (local.get $magSq))))
                        (local.set $gs (f64.mul (local.get $gs) (local.get $scale)))
                        (local.set $gu (f64.mul (local.get $gu) (local.get $scale)))
                      )
                    )
                    (local.set $csY (call $det_sincos2 (f64.promote_f32 (local.get $yaw))))
                    (local.set $cosY (f64x2.extract_lane 0 (local.get $csY)))
                    (local.set $sinY (f64x2.extract_lane 1 (local.get $csY)))
                    (local.set $gAlong (f64.add (f64.mul (local.get $gs) (local.get $cosY)) (f64.mul (local.get $gu) (local.get $sinY))))
                    (local.set $gCross (f64.add (f64.mul (f64.neg (local.get $gs)) (local.get $sinY)) (f64.mul (local.get $gu) (local.get $cosY))))
                    (local.set $slopes2
                      (call $det_atan_unit2
                        (f64x2.replace_lane 1
                          (f64x2.splat (local.get $gAlong))
                          (f64.div (local.get $gCross) (f64.sqrt (f64.add (f64.const 1.0) (f64.mul (local.get $gAlong) (local.get $gAlong)))))
                        )
                      )
                    )
                    (local.set $pitch
                      (f32.demote_f64 (f64.add (f64.promote_f32 (local.get $pitch)) (f64x2.extract_lane 0 (local.get $slopes2))))
                    )
                    (local.set $roll (f32.demote_f64 (f64x2.extract_lane 1 (local.get $slopes2))))
                  )
                )
              )
            )
          )
        )

        ;; speedMps or hypot(velS, velU)
        (local.set $speed (f64.const 0.0))
        (if (i32.lt_s (local.get $i) (local.get $speedLen))
          (then
            (local.set $rawH32 (f32.load (i32.add (local.get $speedPtr) (local.get $off4))))
            (if (f32.lt (f32.abs (local.get $rawH32)) (f32.const inf))
              (then (local.set $speed (f64.max (f64.const 0.0) (f64.promote_f32 (local.get $rawH32)))))
            )
          )
          (else
            (if (i32.lt_s (local.get $i) (local.get $velLen))
              (then
                (local.set $rawH32 (f32.load (i32.add (local.get $velSPtr) (local.get $off4))))
                (local.set $phase32 (f32.load (i32.add (local.get $velUPtr) (local.get $off4))))
                (if
                  (i32.and
                    (f32.lt (f32.abs (local.get $rawH32)) (f32.const inf))
                    (f32.lt (f32.abs (local.get $phase32)) (f32.const inf))
                  )
                  (then
                    (local.set $vs (f64.promote_f32 (local.get $rawH32)))
                    (local.set $vu (f64.promote_f32 (local.get $phase32)))
                    (local.set $speed (f64.sqrt (f64.add (f64.mul (local.get $vs) (local.get $vs)) (f64.mul (local.get $vu) (local.get $vu)))))
                  )
                )
              )
            )
          )
        )

        (local.set $cruise (f64.promote_f32 (f32.load offset=16 (local.get $spBase))))
        (local.set $speedNorm (f32.demote_f64 (f64.min (f64.const 2.5) (f64.div (local.get $speed) (local.get $cruise)))))

        ;; phaseOffset
        (local.set $phase32 (f32.const 0.0))
        (if (i32.lt_s (local.get $i) (local.get $phaseLen))
          (then
            (local.set $phase32 (f32.load (i32.add (local.get $phasePtr) (local.get $off4))))
            (if (i32.eqz (f32.lt (f32.abs (local.get $phase32)) (f32.const inf)))
              (then
                (local.set $phaseMod (f64.mul (f64.convert_i32_s (local.get $i)) (f64.const 0.73)))
                (local.set $phase32
                  (f32.demote_f64
                    (f64.sub
                      (local.get $phaseMod)
                      (f64.mul (f64.trunc (f64.div (local.get $phaseMod) (f64.const 6.283185307179586))) (f64.const 6.283185307179586))
                    )
                  )
                )
              )
            )
          )
          (else
            (local.set $phaseMod (f64.mul (f64.convert_i32_s (local.get $i)) (f64.const 0.73)))
            (local.set $phase32
              (f32.demote_f64
                (f64.sub
                  (local.get $phaseMod)
                  (f64.mul (f64.trunc (f64.div (local.get $phaseMod) (f64.const 6.283185307179586))) (f64.const 6.283185307179586))
                )
              )
            )
          )
        )

        ;; oBase+16: (yawRad, pitchRad, speedNorm, phaseOffset) via v128.store
        (v128.store offset=16 (local.get $oBase)
          (f32x4.replace_lane 3
            (f32x4.replace_lane 2
              (f32x4.replace_lane 1 (f32x4.splat (local.get $yaw)) (local.get $pitch))
              (local.get $speedNorm)
            )
            (local.get $phase32)
          )
        )

        ;; oBase+32: (baseRgb[0..2], heightRatio) via v128.load + replace_lane + v128.store
        (v128.store offset=32 (local.get $oBase)
          (f32x4.replace_lane 3
            (v128.load offset=20 align=4 (local.get $spBase))
            (f32.load offset=12 (local.get $spBase))
          )
        )

        ;; oBase+48: (accentRgb[0..2], planId + roll * 0.25) via v128.load + replace_lane + v128.store
        (v128.store offset=48 (local.get $oBase)
          (f32x4.replace_lane 3
            (v128.load offset=32 align=8 (local.get $spBase))
            (f32.add (f32.convert_i32_s (local.get $planId)) (f32.mul (local.get $roll) (f32.const 0.25)))
          )
        )

        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop_p2)
      )
    )

    (local.get $accepted)
  )
)
