;; Synchronous zero-import WAT/WASM kernel for per-frame fauna culling,
;; body-plan bucketing (0..4), and 64-byte GPU instance packing (<= 4,096 B).
(module
  (memory (export "memory") 4 512)

  ;; Deterministic f64 sin (isCos=0) / cos (isCos=1) matching Math.sin/cos to ~1e-10 (0-1 ULP in f32).
  (func $det_trig (param $xIn f64) (param $isCos i32) (result f64)
    (local $x f64)
    (local $q f64)
    (local $r f64)
    (local $r2 f64)
    (local $quad i32)
    (local $v f64)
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
    (local.set $quad (i32.and (i32.add (i32.trunc_f64_s (local.get $q)) (local.get $isCos)) (i32.const 3)))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (if (i32.eqz (i32.and (local.get $quad) (i32.const 1)))
      (then
        (local.set $v
          (f64.mul
            (local.get $r)
            (f64.add
              (f64.const 1.0)
              (f64.mul
                (local.get $r2)
                (f64.add
                  (f64.const -0.16666666666666666)
                  (f64.mul
                    (local.get $r2)
                    (f64.add
                      (f64.const 0.008333333333333333)
                      (f64.mul
                        (local.get $r2)
                        (f64.add
                          (f64.const -0.0001984126984126984)
                          (f64.mul
                            (local.get $r2)
                            (f64.add
                              (f64.const 2.7557319223985893e-6)
                              (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))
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
      (else
        (local.set $v
          (f64.add
            (f64.const 1.0)
            (f64.mul
              (local.get $r2)
              (f64.add
                (f64.const -0.5)
                (f64.mul
                  (local.get $r2)
                  (f64.add
                    (f64.const 0.041666666666666664)
                    (f64.mul
                      (local.get $r2)
                      (f64.add
                        (f64.const -0.001388888888888889)
                        (f64.mul
                          (local.get $r2)
                          (f64.add
                            (f64.const 2.48015873015873e-5)
                            (f64.mul (local.get $r2) (f64.const -2.755731922398589e-7))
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
    (select (f64.neg (local.get $v)) (local.get $v) (i32.and (local.get $quad) (i32.const 2)))
  )

  ;; Deterministic f64 atan(x) for bounded slopes |x| <= 1.0 (2-region pi/6 split, max error ~1e-11).
  (func $det_atan_unit (param $x f64) (result f64)
    (local $ax f64)
    (local $u f64)
    (local $u2 f64)
    (local $base f64)
    (local $res f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.gt (local.get $ax) (f64.const 0.2679491924311227))
      (then
        (local.set $u
          (f64.div
            (f64.sub (f64.mul (local.get $ax) (f64.const 1.7320508075688772)) (f64.const 1.0))
            (f64.add (f64.const 1.7320508075688772) (local.get $ax))
          )
        )
        (local.set $base (f64.const 0.5235987755982988))
      )
      (else
        (local.set $u (local.get $ax))
        (local.set $base (f64.const 0.0))
      )
    )
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $res
      (f64.add
        (local.get $base)
        (f64.mul
          (local.get $u)
          (f64.add
            (f64.const 1.0)
            (f64.mul
              (local.get $u2)
              (f64.add
                (f64.const -0.3333333333333333)
                (f64.mul
                  (local.get $u2)
                  (f64.add
                    (f64.const 0.2)
                    (f64.mul
                      (local.get $u2)
                      (f64.add
                        (f64.const -0.14285714285714285)
                        (f64.mul
                          (local.get $u2)
                          (f64.add
                            (f64.const 0.1111111111111111)
                            (f64.mul
                              (local.get $u2)
                              (f64.add
                                (f64.const -0.09090909090909091)
                                (f64.mul
                                  (local.get $u2)
                                  (f64.add
                                    (f64.const 0.07692307692307693)
                                    (f64.mul (local.get $u2) (f64.const -0.06666666666666667))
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
    (select (f64.neg (local.get $res)) (local.get $res) (f64.lt (local.get $x) (f64.const 0.0)))
  )

  ;; Executes Pass 1 (cull + record survivors into candPtr + count buckets[0..4]),
  ;; prefix sums bucketOffsets[0..4], and Pass 2 (scatter 64-byte GPU instances).
  ;; Returns total packed visible fauna count (`<= cap`).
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
    (local $cosY f64)
    (local $sinY f64)
    (local $gAlong f64)
    (local $gCross f64)
    (local $speed f64)
    (local $vs f64)
    (local $vu f64)
    (local $cruise f64)
    (local $speedNorm f32)
    (local $phase32 f32)
    (local $phaseMod f64)
    (local $candDs f32)
    (local $candDu f32)

    ;; Load f64 header params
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

    ;; Pass 1: Cull creatures around camera, wrap seam, count per bodyPlan.
    (local.set $i (i32.const 0))
    (local.set $accepted (i32.const 0))
    (local.set $cBase (local.get $candPtr))
    (block $done_p1
      (loop $loop_p1
        (br_if $done_p1 (i32.ge_s (local.get $i) (local.get $limit)))
        (br_if $done_p1 (i32.ge_s (local.get $accepted) (local.get $cap)))

        (block $skip_p1
          ;; Species lookup & validity
          (local.set $spIdx
            (i32.load16_u
              (i32.add (local.get $spIdPtr) (i32.shl (local.get $i) (i32.const 1)))
            )
          )
          (br_if $skip_p1 (i32.ge_u (local.get $spIdx) (local.get $speciesCount)))
          (local.set $spBase
            (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48)))
          )
          (br_if $skip_p1 (f32.eq (f32.load offset=44 (local.get $spBase)) (f32.const 0.0)))

          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))

          ;; Early reject on cross-ring u (catches NaN, +-Inf, and |du|^2 > maxDistSq before ts0/s/h loads or seam wrap)
          (local.set $rawU (f64.load (i32.add (local.get $uPtr) (local.get $off8))))
          (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $rawU)) (f64.const inf))))
          (local.set $du (f64.sub (local.get $rawU) (local.get $camU)))
          (br_if $skip_p1 (i32.eqz (f64.le (f64.mul (local.get $du) (local.get $du)) (local.get $maxDistSq))))

          ;; Load ts0 (or 0.0) & rawS with finite guards
          (if (i32.lt_s (local.get $i) (local.get $ts0Len))
            (then
              (local.set $ts0 (f64.load (i32.add (local.get $ts0Ptr) (local.get $off8))))
              (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $ts0)) (f64.const inf))))
            )
            (else
              (local.set $ts0 (f64.const 0.0))
            )
          )

          (local.set $rawS (f64.load (i32.add (local.get $sPtr) (local.get $off8))))
          (br_if $skip_p1 (i32.eqz (f64.lt (f64.abs (local.get $rawS)) (f64.const inf))))

          ;; Seam-safe tile wrap
          (local.set $dt (f64.sub (local.get $ts0) (local.get $camTs0)))
          (if
            (i32.or
              (f64.gt (local.get $dt) (local.get $halfTiles))
              (f64.lt (local.get $dt) (local.get $negHalfTiles))
            )
            (then
              (local.set $dt
                (f64.sub
                  (local.get $dt)
                  (f64.mul (f64.trunc (f64.div (local.get $dt) (local.get $tiles))) (local.get $tiles))
                )
              )
              (if (f64.gt (local.get $dt) (local.get $halfTiles))
                (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
                (else
                  (if (f64.lt (local.get $dt) (local.get $negHalfTiles))
                    (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
                  )
                )
              )
            )
          )

          ;; ds = dt * 64.0 + (rawS - camS)
          (local.set $ds
            (f64.add
              (f64.mul (local.get $dt) (f64.const 64.0))
              (f64.sub (local.get $rawS) (local.get $camS))
            )
          )
          (if
            (i32.or
              (f64.gt (local.get $ds) (local.get $halfCirc))
              (f64.le (local.get $ds) (local.get $negHalfCirc))
            )
            (then
              (local.set $ds
                (f64.sub
                  (local.get $ds)
                  (f64.mul (f64.trunc (f64.div (local.get $ds) (local.get $circ))) (local.get $circ))
                )
              )
              (if (f64.gt (local.get $ds) (local.get $halfCirc))
                (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
                (else
                  (if (f64.le (local.get $ds) (local.get $negHalfCirc))
                    (then (local.set $ds (f64.add (local.get $ds) (local.get $circ))))
                  )
                )
              )
            )
          )

          ;; Reject behind-camera and out-of-2D-radius before loading hPtr[i]
          (local.set $distSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (br_if $skip_p1 (i32.eqz (f64.le (local.get $distSq) (local.get $maxDistSq))))

          (local.set $behindPad (f64.promote_f32 (f32.load offset=8 (local.get $spBase))))
          (br_if $skip_p1
            (f64.lt
              (f64.add
                (f64.mul (local.get $ds) (local.get $fwdS))
                (f64.mul (local.get $du) (local.get $fwdU))
              )
              (f64.neg (local.get $behindPad))
            )
          )

          (local.set $rawH32 (f32.load (i32.add (local.get $hPtr) (i32.shl (local.get $i) (i32.const 2)))))
          (br_if $skip_p1 (i32.eqz (f32.lt (f32.abs (local.get $rawH32)) (f32.const inf))))
          (local.set $dh (f64.sub (f64.promote_f32 (local.get $rawH32)) (local.get $camH)))
          (br_if $skip_p1
            (i32.eqz
              (f64.le
                (f64.add (local.get $distSq) (f64.mul (local.get $dh) (local.get $dh)))
                (local.get $maxDistSq)
              )
            )
          )

          (local.set $planId (i32.trunc_f32_s (f32.load offset=0 (local.get $spBase))))
          (if (i32.lt_s (local.get $planId) (i32.const 0))
            (then (local.set $planId (i32.const 0)))
          )
          (if (i32.gt_s (local.get $planId) (i32.const 4))
            (then (local.set $planId (i32.const 4)))
          )

          ;; Record candidate `{ i, planId, ds32, du32 }` (16 B)
          (i32.store offset=0 (local.get $cBase) (local.get $i))
          (i32.store offset=4 (local.get $cBase) (i32.or (i32.shl (local.get $spIdx) (i32.const 3)) (local.get $planId)))
          (f32.store offset=8 (local.get $cBase) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=12 (local.get $cBase) (f32.demote_f64 (local.get $du)))
          (local.set $cBase (i32.add (local.get $cBase) (i32.const 16)))

          ;; lens[planId]++
          (local.set $addr (i32.add (local.get $lensPtr) (i32.shl (local.get $planId) (i32.const 2))))
          (i32.store (local.get $addr) (i32.add (i32.load (local.get $addr)) (i32.const 1)))
          (local.set $accepted (i32.add (local.get $accepted) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_p1)
      )
    )

    (if (i32.eqz (local.get $accepted))
      (then (return (i32.const 0)))
    )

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

    ;; Pass 2: Stream survivors into bucket-ordered 64-byte GPU instances.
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

        ;; Species record base (spIdx unpacked from cand)
        (local.set $spBase
          (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48)))
        )

        ;; posScale: (ds, du, absH, scaleM)
        (f32.store offset=0 (local.get $oBase) (local.get $candDs))
        (f32.store offset=4 (local.get $oBase) (local.get $candDu))
        (f32.store offset=8 (local.get $oBase) (f32.load (i32.add (local.get $hPtr) (local.get $off4))))
        (f32.store offset=12 (local.get $oBase) (f32.load offset=4 (local.get $spBase)))

        ;; yawRad
        (local.set $yaw (f32.load (i32.add (local.get $yawPtr) (local.get $off4))))
        (if (i32.eqz (f32.lt (f32.abs (local.get $yaw)) (f32.const inf)))
          (then (local.set $yaw (f32.const 0.0)))
        )

        ;; pitchRad
        (if (i32.lt_s (local.get $i) (local.get $pitchLen))
          (then
            (local.set $pitch (f32.load (i32.add (local.get $pitchPtr) (local.get $off4))))
            (if (i32.eqz (f32.lt (f32.abs (local.get $pitch)) (f32.const inf)))
              (then (local.set $pitch (f32.const 0.0)))
            )
          )
          (else
            (local.set $pitch (f32.const 0.0))
          )
        )

        ;; Optional bounded terrestrial local ground slope projection onto heading (pitch) and cross-slope (roll).
        (local.set $roll (f32.const 0.0))
        (if
          (i32.and
            (i32.lt_s (local.get $i) (local.get $slopeLen))
            (i32.and
              (i32.ne (local.get $planId) (i32.const 1))
              (i32.ne (local.get $planId) (i32.const 2))
            )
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
                  (i32.or
                    (f64.ne (local.get $gs) (f64.const 0.0))
                    (f64.ne (local.get $gu) (f64.const 0.0))
                  )
                  (then
                    (local.set $magSq
                      (f64.add
                        (f64.mul (local.get $gs) (local.get $gs))
                        (f64.mul (local.get $gu) (local.get $gu))
                      )
                    )
                    (if (f64.gt (local.get $magSq) (f64.const 1.0))
                      (then
                        (local.set $scale (f64.div (f64.const 1.0) (f64.sqrt (local.get $magSq))))
                        (local.set $gs (f64.mul (local.get $gs) (local.get $scale)))
                        (local.set $gu (f64.mul (local.get $gu) (local.get $scale)))
                      )
                    )
                    (local.set $cosY (call $det_trig (f64.promote_f32 (local.get $yaw)) (i32.const 1)))
                    (local.set $sinY (call $det_trig (f64.promote_f32 (local.get $yaw)) (i32.const 0)))
                    (local.set $gAlong
                      (f64.add
                        (f64.mul (local.get $gs) (local.get $cosY))
                        (f64.mul (local.get $gu) (local.get $sinY))
                      )
                    )
                    (local.set $gCross
                      (f64.add
                        (f64.mul (f64.neg (local.get $gs)) (local.get $sinY))
                        (f64.mul (local.get $gu) (local.get $cosY))
                      )
                    )
                    (local.set $pitch
                      (f32.demote_f64
                        (f64.add
                          (f64.promote_f32 (local.get $pitch))
                          (call $det_atan_unit (local.get $gAlong))
                        )
                      )
                    )
                    (local.set $roll
                      (f32.demote_f64
                        (call $det_atan_unit
                          (f64.div
                            (local.get $gCross)
                            (f64.sqrt
                              (f64.add (f64.const 1.0) (f64.mul (local.get $gAlong) (local.get $gAlong)))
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

        ;; speedMps or hypot(velS, velU)
        (local.set $speed (f64.const 0.0))
        (if (i32.lt_s (local.get $i) (local.get $speedLen))
          (then
            (local.set $rawH32 (f32.load (i32.add (local.get $speedPtr) (local.get $off4))))
            (if (f32.lt (f32.abs (local.get $rawH32)) (f32.const inf))
              (then
                (local.set $speed (f64.max (f64.const 0.0) (f64.promote_f32 (local.get $rawH32))))
              )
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
                    (local.set $speed
                      (f64.sqrt
                        (f64.add
                          (f64.mul (local.get $vs) (local.get $vs))
                          (f64.mul (local.get $vu) (local.get $vu))
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )

        (local.set $cruise (f64.promote_f32 (f32.load offset=16 (local.get $spBase))))
        (local.set $speedNorm
          (f32.demote_f64 (f64.min (f64.const 2.5) (f64.div (local.get $speed) (local.get $cruise))))
        )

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
                      (f64.mul
                        (f64.trunc (f64.div (local.get $phaseMod) (f64.const 6.283185307179586)))
                        (f64.const 6.283185307179586)
                      )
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
                  (f64.mul
                    (f64.trunc (f64.div (local.get $phaseMod) (f64.const 6.283185307179586)))
                    (f64.const 6.283185307179586)
                  )
                )
              )
            )
          )
        )

        ;; orientMotion: (yawRad, pitchRad, speedNorm, phaseOffset)
        (f32.store offset=16 (local.get $oBase) (local.get $yaw))
        (f32.store offset=20 (local.get $oBase) (local.get $pitch))
        (f32.store offset=24 (local.get $oBase) (local.get $speedNorm))
        (f32.store offset=28 (local.get $oBase) (local.get $phase32))

        ;; baseAlbedoRough + accentPlan (64-bit loads)
        (i64.store offset=32 (local.get $oBase) (i64.load offset=20 align=4 (local.get $spBase)))
        (f32.store offset=40 (local.get $oBase) (f32.load offset=28 (local.get $spBase)))
        (f32.store offset=44 (local.get $oBase) (f32.load offset=12 (local.get $spBase)))
        (i64.store offset=48 (local.get $oBase) (i64.load offset=32 align=8 (local.get $spBase)))
        (f32.store offset=56 (local.get $oBase) (f32.load offset=40 (local.get $spBase)))
        (f32.store offset=60 (local.get $oBase)
          (f32.add
            (f32.convert_i32_s (local.get $planId))
            (f32.mul (local.get $roll) (f32.const 0.25))
          )
        )

        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop_p2)
      )
    )

    (local.get $accepted)
  )
)
