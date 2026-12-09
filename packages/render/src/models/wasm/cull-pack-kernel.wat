;; Zero-import synchronous WAT kernel for ModelPass per-frame instance frustum culling,
;; LOD bucketing, prefix sums, and staged GPU instance buffer packing (`<= 4,096 B` compiled).
;;
;; Linear memory layout (27 pages = 1,769,472 B; all regions 16-byte aligned):
;;   0x0000 .. 0x000F  (16 B)      res[4] i32 (total, maxModel, anyMissing, visibleEntries)
;;   0x0100 .. 0x01FF  (256 B)     missingFlags[256] u8
;;   0x0200 .. 0x05FF  (1,024 B)   radii[256] f32 (-1.0 = unknown, 0.0 = unloaded, >0 = radiusM)
;;   0x0600 .. 0x41FF  (15,360 B)  bucketCount[3,840] u32 (256 models * 3 lods * 5 classes)
;;   0x4200 .. 0x7E03  (15,364 B)  bucketStart[3,841] u32
;;   0x7F00 .. 0xBAFF  (15,360 B)  bucketFill[3,840] u32
;;   0xBC00 .. 0xFBFF  (16,384 B)  instLod[16,384] i8
;;   0xFC00 .. 0x13BFF (16,384 B)  instOther[16,384] i8
;;   0x13C00.. 0x17BFF (16,384 B)  instVisible[16,384] u8
;;   0x17C00.. 0x27BFF (65,536 B)  instWeight[16,384] f32
;;   0x27C00.. 0xA7BFF (524,288 B) instances[16,384 * 8] f32 (stride = 32 B)
;;   0xA7C00.. 0x1A7BFF(1,048,576) staging[32,768 * 8] f32 (stride = 32 B)
(module
  (memory (export "memory") 27 27)

  ;; Fast high-accuracy f64 log2(x) for positive finite x via IEEE-754 bit split +
  ;; range reduction onto [sqrt(0.5), sqrt(2)) and 6-term atanh series (error < 1e-11).
  (func $log2 (param $x f64) (result f64)
    (local $bits i64)
    (local $exp i64)
    (local $m f64)
    (local $u f64)
    (local $u2 f64)
    (local $poly f64)

    (local.set $bits (i64.reinterpret_f64 (local.get $x)))
    ;; Handle subnormals by scaling up 2^54 if biased exponent == 0.
    (if (i64.eqz (i64.and (local.get $bits) (i64.const 0x7FF0000000000000)))
      (then
        (local.set $bits (i64.reinterpret_f64 (f64.mul (local.get $x) (f64.const 18014398509481984.0))))
        (local.set $exp (i64.sub (i64.shr_u (local.get $bits) (i64.const 52)) (i64.const 1077)))
      )
      (else
        (local.set $exp (i64.sub (i64.shr_u (local.get $bits) (i64.const 52)) (i64.const 1023)))
      )
    )

    ;; Mantissa in [1.0, 2.0)
    (local.set $m
      (f64.reinterpret_i64
        (i64.or
          (i64.and (local.get $bits) (i64.const 0x000FFFFFFFFFFFFF))
          (i64.const 0x3FF0000000000000)
        )
      )
    )
    (if (f64.ge (local.get $m) (f64.const 1.4142135623730951))
      (then
        (local.set $m (f64.mul (local.get $m) (f64.const 0.5)))
        (local.set $exp (i64.add (local.get $exp) (i64.const 1)))
      )
    )

    ;; u = (m - 1) / (m + 1), ln(m) = 2 * u * (1 + u^2/3 + u^4/5 + u^6/7 + u^8/9 + u^10/11)
    (local.set $u (f64.div (f64.sub (local.get $m) (f64.const 1.0)) (f64.add (local.get $m) (f64.const 1.0))))
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $poly (f64.const 0.09090909090909091)) ;; 1/11
    (local.set $poly (f64.add (f64.const 0.1111111111111111) (f64.mul (local.get $u2) (local.get $poly))))
    (local.set $poly (f64.add (f64.const 0.14285714285714285) (f64.mul (local.get $u2) (local.get $poly))))
    (local.set $poly (f64.add (f64.const 0.2) (f64.mul (local.get $u2) (local.get $poly))))
    (local.set $poly (f64.add (f64.const 0.3333333333333333) (f64.mul (local.get $u2) (local.get $poly))))
    (local.set $poly (f64.add (f64.const 1.0) (f64.mul (local.get $u2) (local.get $poly))))

    (f64.add
      (f64.convert_i64_s (local.get $exp))
      (f64.mul
        (f64.mul (f64.const 2.0) (f64.mul (local.get $u) (local.get $poly)))
        (f64.const 1.4426950408889634) ;; log2(e)
      )
    )
  )

  ;; Pass 1 + Prefix Sum:
  ;; Computes LOD + cross-fade weights, camera frustum cull, per-(model, lod, class) counts,
  ;; bucketStart[] and bucketFill[] prefix sums. Returns total entries (writes res[0..2]).
  (func (export "pass1_cull_count")
    (param $n i32)
    (param $heightPx f64)
    (param $focal f64)
    (param $fx f64)
    (param $fy f64)
    (param $fz f64)
    (param $rx f64)
    (param $ry f64)
    (param $ux f64)
    (param $uy f64)
    (param $uz f64)
    (param $tanX f64)
    (param $tanY f64)
    (param $invX f64)
    (param $invY f64)
    (param $bandOctaves f64)
    (param $levels i32)
    (param $t0 f64)
    (param $t1 f64)
    (param $edgeRatio f64)
    (result i32)

    (local $i i32)
    (local $instOff i32)
    (local $m f64)
    (local $fade f64)
    (local $mi i32)
    (local $radius f64)
    (local $x f64)
    (local $y f64)
    (local $z f64)
    (local $scale f64)
    (local $r f64)
    (local $sum f64)
    (local $dist f64)
    (local $projPx f64)
    (local $lod i32)
    (local $other i32)
    (local $otherWeight f64)
    (local $li i32)
    (local $thresh f64)
    (local $dLog f64)
    (local $finer f64)
    (local $d f64)
    (local $cx f64)
    (local $cu f64)
    (local $visible i32)
    (local $fading i32)
    (local $domClass i32)
    (local $base i32)
    (local $bucketAddr i32)
    (local $maxModel i32)
    (local $anyMissing i32)
    (local $buckets i32)
    (local $total i32)
    (local $b i32)
    (local $cnt i32)

    ;; Zero missingFlags[256] and bucketCount[3840].
    (memory.fill (i32.const 0x0100) (i32.const 0) (i32.const 256))
    (memory.fill (i32.const 0x0600) (i32.const 0) (i32.const 15360))

    (local.set $maxModel (i32.const -1))
    (local.set $anyMissing (i32.const 0))
    (local.set $i (i32.const 0))

    (block $done_p1
      (loop $loop_p1
        (br_if $done_p1 (i32.ge_s (local.get $i) (local.get $n)))

        (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.get $i) (i32.const 5))))
        ;; Default instLod[i] = -1
        (i32.store8 (i32.add (i32.const 0xBC00) (local.get $i)) (i32.const -1))

        (local.set $m (f64.promote_f32 (f32.load offset=20 (local.get $instOff))))
        (local.set $fade (f64.promote_f32 (f32.load offset=28 (local.get $instOff))))

        (if
          (i32.and
            (i32.and (f64.ge (local.get $m) (f64.const 0.0)) (f64.lt (local.get $m) (f64.const 256.0)))
            (f64.gt (local.get $fade) (f64.const 0.0))
          )
          (then
            (local.set $mi (i32.trunc_sat_f64_s (local.get $m)))
            (local.set $radius
              (f64.promote_f32 (f32.load (i32.add (i32.const 0x0200) (i32.shl (local.get $mi) (i32.const 2)))))
            )
            (if (f64.lt (local.get $radius) (f64.const 0.0))
              (then
                (i32.store8 (i32.add (i32.const 0x0100) (local.get $mi)) (i32.const 1))
                (local.set $anyMissing (i32.const 1))
              )
              (else
                (if (f64.gt (local.get $radius) (f64.const 0.0))
                  (then
                    (local.set $x (f64.promote_f32 (f32.load offset=0 (local.get $instOff))))
                    (local.set $y (f64.promote_f32 (f32.load offset=4 (local.get $instOff))))
                    (local.set $z (f64.promote_f32 (f32.load offset=8 (local.get $instOff))))
                    (local.set $scale (f64.promote_f32 (f32.load offset=16 (local.get $instOff))))
                    (local.set $r (f64.mul (local.get $radius) (f64.max (local.get $scale) (f64.const 0.0))))
                    (local.set $sum (f64.add (f64.add (local.get $x) (local.get $y)) (local.get $z)))

                    (if
                      (i32.and
                        (f64.gt (local.get $r) (f64.const 0.0))
                        (f64.eq (f64.sub (local.get $sum) (local.get $sum)) (f64.const 0.0))
                      )
                      (then
                        (local.set $dist
                          (f64.sqrt
                            (f64.add
                              (f64.add
                                (f64.mul (local.get $x) (local.get $x))
                                (f64.mul (local.get $y) (local.get $y))
                              )
                              (f64.mul (local.get $z) (local.get $z))
                            )
                          )
                        )

                        ;; pickLod(projectedSizePx(r, dist, fov, heightPx))
                        (local.set $other (i32.const -1))
                        (local.set $otherWeight (f64.const 0.0))
                        (if (i32.eqz (f64.gt (local.get $dist) (local.get $r)))
                          (then
                            (local.set $lod (i32.const 0))
                          )
                          (else
                            (local.set $projPx
                              (f64.mul
                                (f64.mul (f64.div (local.get $r) (local.get $dist)) (local.get $focal))
                                (local.get $heightPx)
                              )
                            )
                            (local.set $lod (i32.sub (local.get $levels) (i32.const 1)))
                            (local.set $li (i32.const 0))
                            (block $lod_picked
                              (loop $lod_loop
                                (br_if $lod_picked (i32.ge_s (local.get $li) (i32.sub (local.get $levels) (i32.const 1))))
                                (local.set $thresh
                                  (select (local.get $t0) (local.get $t1) (i32.eqz (local.get $li)))
                                )
                                (if (f64.ge (local.get $projPx) (f64.mul (local.get $thresh) (local.get $edgeRatio)))
                                  (then
                                    (local.set $lod (local.get $li))
                                    (br $lod_picked)
                                  )
                                )
                                (if
                                  (i32.and
                                    (f64.gt (local.get $projPx) (f64.div (local.get $thresh) (local.get $edgeRatio)))
                                    (f64.gt (local.get $bandOctaves) (f64.const 0.0))
                                  )
                                  (then
                                    (local.set $dLog (call $log2 (f64.div (local.get $projPx) (local.get $thresh))))
                                    (local.set $finer
                                      (f64.div
                                        (f64.add (local.get $dLog) (local.get $bandOctaves))
                                        (f64.mul (f64.const 2.0) (local.get $bandOctaves))
                                      )
                                    )
                                    (if (f64.ge (local.get $finer) (f64.const 0.5))
                                      (then
                                        (local.set $lod (local.get $li))
                                        (local.set $other (i32.add (local.get $li) (i32.const 1)))
                                        (local.set $otherWeight (f64.sub (f64.const 1.0) (local.get $finer)))
                                      )
                                      (else
                                        (local.set $lod (i32.add (local.get $li) (i32.const 1)))
                                        (local.set $other (local.get $li))
                                        (local.set $otherWeight (local.get $finer))
                                      )
                                    )
                                    (if (f64.le (local.get $otherWeight) (f64.const 0.0))
                                      (then (local.set $other (i32.const -1)))
                                    )
                                    (br $lod_picked)
                                  )
                                )
                                (local.set $li (i32.add (local.get $li) (i32.const 1)))
                                (br $lod_loop)
                              )
                            )
                          )
                        )

                        ;; Camera frustum sphere test: near + 4 side planes.
                        (local.set $d
                          (f64.add
                            (f64.add
                              (f64.mul (local.get $x) (local.get $fx))
                              (f64.mul (local.get $y) (local.get $fy))
                            )
                            (f64.mul (local.get $z) (local.get $fz))
                          )
                        )
                        (local.set $cx
                          (f64.add
                            (f64.mul (local.get $x) (local.get $rx))
                            (f64.mul (local.get $y) (local.get $ry))
                          )
                        )
                        (local.set $cu
                          (f64.add
                            (f64.add
                              (f64.mul (local.get $x) (local.get $ux))
                              (f64.mul (local.get $y) (local.get $uy))
                            )
                            (f64.mul (local.get $z) (local.get $uz))
                          )
                        )
                        (local.set $visible
                          (i32.and
                            (f64.gt (local.get $d) (f64.neg (local.get $r)))
                            (i32.and
                              (f64.lt
                                (f64.mul
                                  (f64.sub (f64.abs (local.get $cx)) (f64.mul (local.get $tanX) (local.get $d)))
                                  (local.get $invX)
                                )
                                (local.get $r)
                              )
                              (f64.lt
                                (f64.mul
                                  (f64.sub (f64.abs (local.get $cu)) (f64.mul (local.get $tanY) (local.get $d)))
                                  (local.get $invY)
                                )
                                (local.get $r)
                              )
                            )
                          )
                        )

                        ;; Store per-instance pass1 results.
                        (i32.store8 (i32.add (i32.const 0xBC00) (local.get $i)) (local.get $lod))
                        (i32.store8 (i32.add (i32.const 0xFC00) (local.get $i)) (local.get $other))
                        (f32.store (i32.add (i32.const 0x17C00) (i32.shl (local.get $i) (i32.const 2))) (f32.demote_f64 (local.get $otherWeight)))
                        (i32.store8 (i32.add (i32.const 0x13C00) (local.get $i)) (local.get $visible))

                        ;; Bucket counts.
                        (local.set $fading
                          (i32.or (i32.ge_s (local.get $other) (i32.const 0)) (f64.lt (local.get $fade) (f64.const 1.0)))
                        )
                        (if (local.get $fading)
                          (then (local.set $domClass (select (i32.const 3) (i32.const 0) (local.get $visible))))
                          (else (local.set $domClass (select (i32.const 2) (i32.const 1) (local.get $visible))))
                        )
                        (local.set $base (i32.mul (local.get $mi) (i32.const 15)))
                        (local.set $bucketAddr
                          (i32.add
                            (i32.const 0x0600)
                            (i32.shl
                              (i32.add (local.get $base) (i32.add (i32.mul (local.get $lod) (i32.const 5)) (local.get $domClass)))
                              (i32.const 2)
                            )
                          )
                        )
                        (i32.store (local.get $bucketAddr) (i32.add (i32.load (local.get $bucketAddr)) (i32.const 1)))

                        (if (i32.and (i32.ge_s (local.get $other) (i32.const 0)) (local.get $visible))
                          (then
                            (local.set $bucketAddr
                              (i32.add
                                (i32.const 0x0600)
                                (i32.shl
                                  (i32.add (local.get $base) (i32.add (i32.mul (local.get $other) (i32.const 5)) (i32.const 4)))
                                  (i32.const 2)
                                )
                              )
                            )
                            (i32.store (local.get $bucketAddr) (i32.add (i32.load (local.get $bucketAddr)) (i32.const 1)))
                          )
                        )

                        (if (i32.gt_s (local.get $mi) (local.get $maxModel))
                          (then (local.set $maxModel (local.get $mi)))
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_p1)
      )
    )

    ;; Prefix sums over 0..buckets-1 when maxModel >= 0.
    (local.set $total (i32.const 0))
    (local.set $buckets (i32.mul (i32.add (local.get $maxModel) (i32.const 1)) (i32.const 15)))
    (local.set $b (i32.const 0))
    (block $done_ps
      (loop $loop_ps
        (br_if $done_ps (i32.ge_s (local.get $b) (local.get $buckets)))
        (local.set $cnt (i32.shl (local.get $b) (i32.const 2)))
        (i32.store (i32.add (i32.const 0x4200) (local.get $cnt)) (local.get $total))
        (i32.store (i32.add (i32.const 0x7F00) (local.get $cnt)) (local.get $total))
        (local.set $total (i32.add (local.get $total) (i32.load (i32.add (i32.const 0x0600) (local.get $cnt)))))
        (local.set $b (i32.add (local.get $b) (i32.const 1)))
        (br $loop_ps)
      )
    )
    (i32.store (i32.add (i32.const 0x4200) (i32.shl (local.get $buckets) (i32.const 2))) (local.get $total))

    (i32.store (i32.const 0x0000) (local.get $total))
    (i32.store (i32.const 0x0004) (local.get $maxModel))
    (i32.store (i32.const 0x0008) (local.get $anyMissing))
    (local.get $total)
  )

  ;; Pass 2: scatter active instances into staged bucket ranges with dither keep ranges [lo, hi).
  ;; Returns visibleEntries count (also written to res[3]).
  (func (export "pass2_pack")
    (param $n i32)
    (result i32)

    (local $i i32)
    (local $lod i32)
    (local $instOff i32)
    (local $mi i32)
    (local $fade f64)
    (local $other i32)
    (local $w f64)
    (local $visible i32)
    (local $fading i32)
    (local $domClass i32)
    (local $base i32)
    (local $f f64)
    (local $ww f64)
    (local $fillAddr i32)
    (local $slot i32)
    (local $outOff i32)
    (local $visibleEntries i32)

    (local.set $visibleEntries (i32.const 0))
    (local.set $i (i32.const 0))

    (block $done_p2
      (loop $loop_p2
        (br_if $done_p2 (i32.ge_s (local.get $i) (local.get $n)))

        (local.set $lod (i32.load8_s (i32.add (i32.const 0xBC00) (local.get $i))))
        (if (i32.ge_s (local.get $lod) (i32.const 0))
          (then
            (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.get $i) (i32.const 5))))
            (local.set $mi (i32.trunc_sat_f64_s (f64.promote_f32 (f32.load offset=20 (local.get $instOff)))))
            (local.set $fade (f64.promote_f32 (f32.load offset=28 (local.get $instOff))))
            (local.set $other (i32.load8_s (i32.add (i32.const 0xFC00) (local.get $i))))
            (local.set $w (f64.promote_f32 (f32.load (i32.add (i32.const 0x17C00) (i32.shl (local.get $i) (i32.const 2))))))
            (local.set $visible (i32.load8_u (i32.add (i32.const 0x13C00) (local.get $i))))

            (local.set $fading
              (i32.or (i32.ge_s (local.get $other) (i32.const 0)) (f64.lt (local.get $fade) (f64.const 1.0)))
            )
            (if (local.get $fading)
              (then (local.set $domClass (select (i32.const 3) (i32.const 0) (local.get $visible))))
              (else (local.set $domClass (select (i32.const 2) (i32.const 1) (local.get $visible))))
            )

            (local.set $f (select (f64.min (local.get $fade) (f64.const 1.0)) (f64.const 0.0) (f64.gt (local.get $fade) (f64.const 0.0))))
            (local.set $ww (select (f64.min (local.get $w) (f64.const 0.5)) (f64.const 0.0) (f64.gt (local.get $w) (f64.const 0.0))))

            (local.set $base (i32.mul (local.get $mi) (i32.const 15)))
            ;; Dominant bucket emit
            (local.set $fillAddr
              (i32.add
                (i32.const 0x7F00)
                (i32.shl
                  (i32.add (local.get $base) (i32.add (i32.mul (local.get $lod) (i32.const 5)) (local.get $domClass)))
                  (i32.const 2)
                )
              )
            )
            (local.set $slot (i32.load (local.get $fillAddr)))
            (i32.store (local.get $fillAddr) (i32.add (local.get $slot) (i32.const 1)))
            (local.set $outOff (i32.add (i32.const 0xA7C00) (i32.shl (local.get $slot) (i32.const 5))))

            ;; Copy x,y,z,yaw,scale (20 B) + tintSeed (4 B) verbatim, plus dither [lo, hi].
            (memory.copy (local.get $outOff) (local.get $instOff) (i32.const 20))
            (f32.store offset=20 (local.get $outOff) (f32.demote_f64 (local.get $ww)))
            (i32.store offset=24 (local.get $outOff) (i32.load offset=24 (local.get $instOff)))
            (f32.store offset=28
              (local.get $outOff)
              (f32.demote_f64 (f64.add (local.get $ww) (f64.mul (f64.sub (f64.const 1.0) (local.get $ww)) (local.get $f))))
            )

            (if (local.get $visible)
              (then
                (local.set $visibleEntries (i32.add (local.get $visibleEntries) (i32.const 1)))
                (if (i32.ge_s (local.get $other) (i32.const 0))
                  (then
                    ;; Other visible copy emit: [0, ww * f)
                    (local.set $fillAddr
                      (i32.add
                        (i32.const 0x7F00)
                        (i32.shl
                          (i32.add (local.get $base) (i32.add (i32.mul (local.get $other) (i32.const 5)) (i32.const 4)))
                          (i32.const 2)
                        )
                      )
                    )
                    (local.set $slot (i32.load (local.get $fillAddr)))
                    (i32.store (local.get $fillAddr) (i32.add (local.get $slot) (i32.const 1)))
                    (local.set $outOff (i32.add (i32.const 0xA7C00) (i32.shl (local.get $slot) (i32.const 5))))

                    (memory.copy (local.get $outOff) (local.get $instOff) (i32.const 20))
                    (f32.store offset=20 (local.get $outOff) (f32.const 0.0))
                    (i32.store offset=24 (local.get $outOff) (i32.load offset=24 (local.get $instOff)))
                    (f32.store offset=28 (local.get $outOff) (f32.demote_f64 (f64.mul (local.get $ww) (local.get $f))))
                    (local.set $visibleEntries (i32.add (local.get $visibleEntries) (i32.const 1)))
                  )
                )
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_p2)
      )
    )

    (i32.store (i32.const 0x000C) (local.get $visibleEntries))
    (local.get $visibleEntries)
  )
)
