;; Bounded zero-import Fixed-Width v128 SIMD WAT kernel for ModelPass per-frame instance
;; frustum culling, LOD bucketing, prefix sums, and staged GPU instance buffer packing (`<= 4,096 B`).
;;
;; Linear memory layout (27 pages = 1,769,472 B = 0x1B0000; all ABI regions 16-byte aligned):
;;   0x0000 .. 0x000F  (16 B)      res[4] i32 (total, maxModel, anyMissing, visibleEntries)
;;   0x0010 .. 0x006F  (96 B)      internal config scalars & 4-lane vMaxMi scratch
;;   0x0100 .. 0x01FF  (256 B)     missingFlags[256] u8
;;   0x0200 .. 0x05FF  (1,024 B)   radii[256] f32 (-1.0 = unknown, 0.0 = unloaded, >0 = radiusM)
;;   0x0600 .. 0x41FF  (15,360 B)  bucketCount[3,840] u32 (256 models * 3 lods * 5 classes)
;;   0x4200 .. 0x7E03  (15,364 B)  bucketStart[3,841] u32
;;   0x7F00 .. 0xBAFF  (15,360 B)  bucketFill[3,840] u32
;;   0xBC00 .. 0x13BFF (32,768 B)  instDomWord[16,384] u16 (flags bits 15..13 + bucket bits 11..0)
;;   0x13C00.. 0x17BFF (16,384 B)  bandQueue[<= 8,064] u16 + scratch
;;   0x17C00.. 0x27BFF (65,536 B)  instWeight[16,384] f32
;;   0x27C00.. 0xA7BFF (524,288 B) instances[16,384 * 8] f32 (stride = 32 B)
;;   0xA7C00.. 0x1A7BFF(1,048,576) staging[32,768 * 8] f32 (stride = 32 B)
;;   0x1A7C00..0x1AFBFF(32,768 B)  instOtherBucket[16,384] u16
(module
  (memory (export "memory") 27 27)

  ;; 4-lane Fixed-Width v128 SIMD log2(v) for positive finite ratios v > 0 (~4.1e-8 error).
  (func $log2_v4 (param $v v128) (result v128)
    (local $e v128) (local $m v128) (local $ge v128) (local $u v128) (local $u2 v128) (local $one v128)
    (local.set $one (f32x4.splat (f32.const 1.0)))
    (local.set $e (i32x4.sub (i32x4.shr_u (local.get $v) (i32.const 23)) (i32x4.splat (i32.const 127))))
    (local.set $m (v128.bitselect (local.get $v) (local.get $one) (i32x4.splat (i32.const 0x007FFFFF))))
    (local.set $ge (f32x4.ge (local.get $m) (f32x4.splat (f32.const 1.41421356))))
    (local.set $m (f32x4.mul (local.get $m) (v128.bitselect (f32x4.splat (f32.const 0.5)) (local.get $one) (local.get $ge))))
    (local.set $e (i32x4.sub (local.get $e) (local.get $ge)))
    (local.set $u (f32x4.div (f32x4.sub (local.get $m) (local.get $one)) (f32x4.add (local.get $m) (local.get $one))))
    (local.set $u2 (f32x4.mul (local.get $u) (local.get $u)))
    (f32x4.add
      (f32x4.convert_i32x4_s (local.get $e))
      (f32x4.mul
        (f32x4.mul (local.get $u)
          (f32x4.add (local.get $one) (f32x4.mul (local.get $u2)
            (f32x4.add (f32x4.splat (f32.const 0.33333334)) (f32x4.mul (local.get $u2)
              (f32x4.add (f32x4.splat (f32.const 0.2)) (f32x4.mul (local.get $u2) (f32x4.splat (f32.const 0.14285715)))))))))
        (f32x4.splat (f32.const 2.8853901))))
  )

  (func $bktInc (param $idx i32)
    (local $a i32)
    (i32.store offset=0x0600 (local.tee $a (i32.shl (local.get $idx) (i32.const 2))) (i32.add (i32.load offset=0x0600 (local.get $a)) (i32.const 1)))
  )

  (func $emitQ (param $idx i32) (param $domW i32) (param $ww f32) (param $othB i32)
    (local $s2 i32)
    (f32.store offset=0x17C00 (i32.shl (local.get $idx) (i32.const 2)) (local.get $ww))
    (i32.store16 offset=0xBC00 (local.tee $s2 (i32.shl (local.get $idx) (i32.const 1))) (local.get $domW))
    (call $bktInc (i32.and (local.get $domW) (i32.const 0x0FFF)))
    (if (i32.and (local.get $domW) (i32.const 0x2000))
      (then
        (call $bktInc (local.get $othB))
        (i32.store16 offset=0x1A7C00 (local.get $s2) (local.get $othB))
      )
    )
  )

  (func $q_dsq (param $o i32) (result f32)
    (local $x f32) (local $y f32) (local $z f32)
    (local.set $x (f32.load offset=0 (local.get $o)))
    (local.set $y (f32.load offset=4 (local.get $o)))
    (local.set $z (f32.load offset=8 (local.get $o)))
    (f32.add (f32.add (f32.mul (local.get $x) (local.get $x)) (f32.mul (local.get $y) (local.get $y))) (f32.mul (local.get $z) (local.get $z)))
  )

  (func $dot3 (param $x f32) (param $y f32) (param $z f32) (param $off i32) (result f32)
    (f32.add
      (f32.add (f32.mul (local.get $x) (f32.load offset=0 (local.get $off))) (f32.mul (local.get $y) (f32.load offset=4 (local.get $off))))
      (f32.mul (local.get $z) (f32.load offset=8 (local.get $off))))
  )

  ;; Exact scalar fallback for non-4-aligned tails, near-boundary LODs, missing models, and edge cases.
  (func $scalar_range (param $start i32) (param $end i32)
    (local $i i32) (local $instOff i32) (local $m f32) (local $fade f32) (local $mi i32) (local $radius f32)
    (local $x f32) (local $y f32) (local $z f32) (local $r f32) (local $sum f32) (local $dist f32)
    (local $d f32) (local $cx f32) (local $cu f32) (local $visible i32)
    (local $projPx f32) (local $lod i32) (local $other i32) (local $otherWeight f32)
    (local $li i32) (local $thresh f32) (local $finer f32) (local $maxL i32) (local $bandOctaves f32) (local $edgeRatio f32)
    (local $base i32) (local $hasO i32) (local $ge i32) (local $z0 f32)

    (local.set $li (i32.sub (i32.load offset=84 (i32.const 0)) (i32.const 1)))
    (local.set $maxL (select (local.get $li) (i32.const 0) (i32.ge_s (local.get $li) (i32.const 0))))
    (local.set $bandOctaves (f32.load offset=68 (i32.const 0)))
    (local.set $edgeRatio (f32.load offset=80 (i32.const 0)))
    (local.set $i (local.get $start))

    (block $done (loop $loop (br_if $done (i32.ge_s (local.get $i) (local.get $end)))
      (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.get $i) (i32.const 5))))
      (i32.store16 offset=0xBC00 (i32.shl (local.get $i) (i32.const 1)) (i32.const 0xFFFF))
      (if (i32.and
            (i32.and
              (f32.ge (local.tee $m (f32.load offset=20 (local.get $instOff))) (local.get $z0))
              (f32.lt (local.get $m) (f32.const 256.0)))
            (f32.gt (local.tee $fade (f32.load offset=28 (local.get $instOff))) (local.get $z0)))
        (then
          (local.set $radius (f32.load offset=0x0200 (i32.shl (local.tee $mi (i32.trunc_sat_f32_s (local.get $m))) (i32.const 2))))
          (if (f32.lt (local.get $radius) (local.get $z0))
            (then (i32.store8 offset=0x0100 (local.get $mi) (i32.const 1)) (i32.store (i32.const 0x0008) (i32.const 1)))
            (else (if (f32.gt (local.get $radius) (local.get $z0)) (then
              (local.set $x (f32.load offset=0 (local.get $instOff)))
              (local.set $y (f32.load offset=4 (local.get $instOff)))
              (local.set $z (f32.load offset=8 (local.get $instOff)))
              (local.set $r (f32.mul (local.get $radius) (f32.max (f32.load offset=16 (local.get $instOff)) (local.get $z0))))
              (local.set $sum (f32.add (f32.add (local.get $x) (local.get $y)) (local.get $z)))
              (if (i32.and (f32.gt (local.get $r) (local.get $z0)) (f32.eq (f32.sub (local.get $sum) (local.get $sum)) (local.get $z0)))
                (then
                  (local.set $dist (f32.sqrt (call $q_dsq (local.get $instOff))))
                  (local.set $d (call $dot3 (local.get $x) (local.get $y) (local.get $z) (i32.const 20)))
                  (local.set $cx (f32.add (f32.mul (local.get $x) (f32.load offset=32 (i32.const 0))) (f32.mul (local.get $y) (f32.load offset=36 (i32.const 0)))))
                  (local.set $cu (call $dot3 (local.get $x) (local.get $y) (local.get $z) (i32.const 40)))
                  (local.set $visible
                    (i32.and (f32.gt (local.get $d) (f32.neg (local.get $r)))
                      (i32.and
                        (f32.lt (f32.mul (f32.sub (f32.abs (local.get $cx)) (f32.mul (f32.load offset=52 (i32.const 0)) (local.get $d))) (f32.load offset=60 (i32.const 0))) (local.get $r))
                        (f32.lt (f32.mul (f32.sub (f32.abs (local.get $cu)) (f32.mul (f32.load offset=56 (i32.const 0)) (local.get $d))) (f32.load offset=64 (i32.const 0))) (local.get $r))
                      )
                    )
                  )
                  (local.set $other (i32.const -1))
                  (local.set $otherWeight (local.get $z0))
                  (if (f32.le (local.get $dist) (local.get $r))
                    (then (local.set $lod (i32.const 0)))
                    (else
                      (local.set $projPx (f32.mul (f32.div (local.get $r) (local.get $dist)) (f32.load offset=16 (i32.const 0))))
                      (local.set $lod (local.get $maxL))
                      (local.set $li (i32.const 0))
                      (block $lp (loop $ll (br_if $lp (i32.ge_s (local.get $li) (local.get $maxL)))
                        (local.set $thresh (select (f32.load offset=72 (i32.const 0)) (f32.load offset=76 (i32.const 0)) (i32.eqz (local.get $li))))
                        (if (f32.ge (local.get $projPx) (f32.mul (local.get $thresh) (local.get $edgeRatio))) (then (local.set $lod (local.get $li)) (br $lp)))
                        (if (i32.and (f32.gt (local.get $projPx) (f32.div (local.get $thresh) (local.get $edgeRatio))) (f32.gt (local.get $bandOctaves) (local.get $z0)))
                          (then
                            (local.set $finer (f32.div (f32.add (f32x4.extract_lane 0 (call $log2_v4 (f32x4.splat (f32.div (local.get $projPx) (local.get $thresh))))) (local.get $bandOctaves)) (f32.add (local.get $bandOctaves) (local.get $bandOctaves))))
                            (local.set $ge (f32.ge (local.get $finer) (f32.const 0.5)))
                            (local.set $lod (i32.add (local.get $li) (i32.eqz (local.get $ge))))
                            (local.set $other (i32.add (local.get $li) (local.get $ge)))
                            (local.set $otherWeight (select (f32.sub (f32.const 1.0) (local.get $finer)) (local.get $finer) (local.get $ge)))
                            (if (f32.le (local.get $otherWeight) (local.get $z0)) (then (local.set $other (i32.const -1))))
                            (br $lp)
                          )
                        )
                        (local.set $li (i32.add (local.get $li) (i32.const 1)))
                        (br $ll)
                      ))
                    )
                  )
                  (local.set $base (i32.mul (local.get $mi) (i32.const 15)))
                  (local.set $hasO (i32.ge_s (local.get $other) (i32.const 0)))
                  (call $emitQ
                    (local.get $i)
                    (i32.or
                      (i32.or
                        (i32.add (local.get $base)
                          (i32.add (i32.mul (local.get $lod) (i32.const 5))
                            (select (i32.mul (local.get $visible) (i32.const 3)) (i32.add (local.get $visible) (i32.const 1))
                              (i32.or (local.get $hasO) (f32.lt (local.get $fade) (f32.const 1.0))))))
                        (i32.shl (local.get $visible) (i32.const 14)))
                      (i32.shl (i32.and (local.get $hasO) (local.get $visible)) (i32.const 13)))
                    (f32.max (local.get $otherWeight) (local.get $z0))
                    (i32.add (local.get $base) (i32.add (i32.mul (local.get $other) (i32.const 5)) (i32.const 4))))
                  (if (i32.gt_s (local.get $mi) (i32.load (i32.const 0x0004))) (then (i32.store (i32.const 0x0004) (local.get $mi))))
                )
              )
            )))
          )
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop)
    ))
  )

  (func $q_scalar_slice (param $p i32) (param $end i32)
    (local $idx i32)
    (block $d (loop $l (br_if $d (i32.ge_u (local.get $p) (local.get $end)))
      (local.set $idx (i32.load16_u (local.get $p)))
      (call $scalar_range (local.get $idx) (i32.add (local.get $idx) (i32.const 1)))
      (local.set $p (i32.add (local.get $p) (i32.const 2)))
      (br $l)
    ))
  )

  (func (export "pass1_cull_count")
    (param $n i32) (param $heightPx f64) (param $focal f64)
    (param $fx f64) (param $fy f64) (param $fz f64) (param $rx f64) (param $ry f64)
    (param $ux f64) (param $uy f64) (param $uz f64)
    (param $tanX f64) (param $tanY f64) (param $invX f64) (param $invY f64)
    (param $bandOctaves f64) (param $levels i32) (param $t0 f64) (param $t1 f64) (param $edgeRatio f64)
    (result i32)

    (local $i i32) (local $limit4 i32) (local $instOff i32)
    (local $maxModel i32) (local $buckets i32) (local $total i32) (local $b i32) (local $cnt i32)
    (local $fh f64) (local $edge2 f32) (local $f0 f32) (local $f1 f32) (local $z0 f32)
    (local $qPtr i32) (local $qEnd i32) (local $bm i32) (local $qk i32) (local $qe i32) (local $idx i32) (local $mi i32)
    (local $m0 i32) (local $m1 i32)
    (local $k0Sq f32) (local $k1Sq f32) (local $k0LoPad f32) (local $k1LoPad f32) (local $inv4Band32 f32)
    (local $tanX32 f32) (local $tanY32 f32) (local $invX32 f32) (local $invY32 f32)
    (local $padHi f32) (local $padLo f32) (local $r f32)

    (local $vFx v128) (local $vFy v128) (local $vFz v128) (local $vRx v128) (local $vRy v128)
    (local $vUx v128) (local $vUy v128) (local $vUz v128)
    (local $vZero v128) (local $vk0HiPad v128) (local $vk1HiPad v128) (local $vMaxMi v128)
    (local $t0v v128) (local $t1v v128) (local $t2v v128) (local $t3v v128)
    (local $vx v128) (local $vy v128) (local $vz v128)
    (local $vsc v128) (local $vmod v128) (local $vfade v128)
    (local $vrSq v128) (local $vdistSq v128) (local $vmi v128)

    (memory.fill (i32.const 0x0100) (i32.const 0) (i32.const 256))
    (memory.fill (i32.const 0x0600) (i32.const 0) (i32.const 15360))
    (i32.store (i32.const 0x0004) (i32.const -1))
    (i32.store (i32.const 0x0008) (i32.const 0))

    (f32.store offset=16 (i32.const 0) (f32.demote_f64 (local.tee $fh (f64.mul (local.get $focal) (local.get $heightPx)))))
    (f32.store offset=20 (i32.const 0) (f32.demote_f64 (local.get $fx)))
    (f32.store offset=24 (i32.const 0) (f32.demote_f64 (local.get $fy)))
    (f32.store offset=28 (i32.const 0) (f32.demote_f64 (local.get $fz)))
    (f32.store offset=32 (i32.const 0) (f32.demote_f64 (local.get $rx)))
    (f32.store offset=36 (i32.const 0) (f32.demote_f64 (local.get $ry)))
    (f32.store offset=40 (i32.const 0) (f32.demote_f64 (local.get $ux)))
    (f32.store offset=44 (i32.const 0) (f32.demote_f64 (local.get $uy)))
    (f32.store offset=48 (i32.const 0) (f32.demote_f64 (local.get $uz)))
    (f32.store offset=52 (i32.const 0) (local.tee $tanX32 (f32.demote_f64 (local.get $tanX))))
    (f32.store offset=56 (i32.const 0) (local.tee $tanY32 (f32.demote_f64 (local.get $tanY))))
    (f32.store offset=60 (i32.const 0) (local.tee $invX32 (f32.demote_f64 (local.get $invX))))
    (f32.store offset=64 (i32.const 0) (local.tee $invY32 (f32.demote_f64 (local.get $invY))))
    (f32.store offset=68 (i32.const 0) (f32.demote_f64 (local.get $bandOctaves)))
    (f32.store offset=72 (i32.const 0) (f32.demote_f64 (local.get $t0)))
    (f32.store offset=76 (i32.const 0) (f32.demote_f64 (local.get $t1)))
    (f32.store offset=80 (i32.const 0) (f32.demote_f64 (local.get $edgeRatio)))
    (i32.store offset=84 (i32.const 0) (local.get $levels))

    (local.set $maxModel (i32.const -1))
    (if
      (i32.or
        (i32.and (i32.ge_s (local.get $levels) (i32.const 3))
          (f32.le (f32.demote_f64 (f64.div (local.get $t0) (local.get $edgeRatio))) (f32.demote_f64 (f64.mul (local.get $t1) (local.get $edgeRatio)))))
        (i32.or (f64.le (local.get $fh) (f64.promote_f32 (local.get $z0))) (i32.le_s (local.get $levels) (i32.const 1)))
      )
      (then
        (call $scalar_range (i32.const 0) (local.get $n))
        (local.set $maxModel (i32.load (i32.const 0x0004)))
      )
      (else
        (local.set $limit4 (i32.and (local.get $n) (i32.const -4)))
        (local.set $qPtr (i32.const 0x13C00))
        (local.set $vMaxMi (i32x4.splat (i32.const -1)))

        (local.set $edge2 (f32.demote_f64 (f64.mul (local.get $edgeRatio) (local.get $edgeRatio))))
        (local.set $padHi (f32.div (f32.const 0.9995) (local.get $edge2)))
        (local.set $padLo (f32.mul (f32.const 1.0005) (local.get $edge2)))
        (local.set $f0 (f32.demote_f64 (f64.div (local.get $fh) (local.get $t0))))
        (local.set $k0Sq (f32.mul (local.get $f0) (local.get $f0)))
        (local.set $k0LoPad (f32.mul (local.get $k0Sq) (local.get $padLo)))
        (local.set $vk0HiPad (f32x4.splat (f32.mul (local.get $k0Sq) (local.get $padHi))))
        (if (i32.ge_s (local.get $levels) (i32.const 3))
          (then
            (local.set $f1 (f32.demote_f64 (f64.div (local.get $fh) (local.get $t1))))
            (local.set $k1Sq (f32.mul (local.get $f1) (local.get $f1)))
            (local.set $vk1HiPad (f32x4.splat (f32.mul (local.get $k1Sq) (local.get $padHi))))
            (local.set $k1LoPad (f32.mul (local.get $k1Sq) (local.get $padLo)))
          )
          (else
            (local.set $vk1HiPad (f32x4.splat (f32.const +inf)))
          )
        )
        (local.set $inv4Band32 (f32.demote_f64 (select (f64.div (f64.const 0.25) (local.get $bandOctaves)) (f64.promote_f32 (local.get $z0)) (f64.gt (local.get $bandOctaves) (f64.promote_f32 (local.get $z0))))))

        (local.set $vFx (f32x4.splat (f32.demote_f64 (local.get $fx))))
        (local.set $vFy (f32x4.splat (f32.demote_f64 (local.get $fy))))
        (local.set $vFz (f32x4.splat (f32.demote_f64 (local.get $fz))))
        (local.set $vRx (f32x4.splat (f32.demote_f64 (local.get $rx))))
        (local.set $vRy (f32x4.splat (f32.demote_f64 (local.get $ry))))
        (local.set $vUx (f32x4.splat (f32.demote_f64 (local.get $ux))))
        (local.set $vUy (f32x4.splat (f32.demote_f64 (local.get $uy))))
        (local.set $vUz (f32x4.splat (f32.demote_f64 (local.get $uz))))
        (local.set $vZero (f32x4.splat (local.get $z0)))

        (block $done_v4 (loop $loop_v4
          (br_if $done_v4 (i32.ge_s (local.get $i) (local.get $limit4)))
          (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.get $i) (i32.const 5))))

          ;; 4x4 transpose x4 vec4 AoS -> SoA (vx, vy, vz, vsc, vmod, vfade)
          (local.set $t0v (v128.load offset=0 (local.get $instOff)))
          (local.set $t1v (v128.load offset=32 (local.get $instOff)))
          (local.set $t2v (v128.load offset=64 (local.get $instOff)))
          (local.set $t3v (v128.load offset=96 (local.get $instOff)))
          (local.set $vx (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t0v) (local.get $t1v)))
          (local.set $vy (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t2v) (local.get $t3v)))
          (local.set $t0v (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t0v) (local.get $t1v)))
          (local.set $t2v (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t2v) (local.get $t3v)))
          (local.set $vz (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $t0v) (local.get $t2v)))
          (local.set $t0v (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $vx) (local.get $vy)))
          (local.set $vy (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $vx) (local.get $vy)))
          (local.set $vx (local.get $t0v))

          (local.set $t0v (v128.load offset=16 (local.get $instOff)))
          (local.set $t1v (v128.load offset=48 (local.get $instOff)))
          (local.set $t2v (v128.load offset=80 (local.get $instOff)))
          (local.set $t3v (v128.load offset=112 (local.get $instOff)))
          (local.set $vsc (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t0v) (local.get $t1v)))
          (local.set $vmod (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t2v) (local.get $t3v)))
          (local.set $t0v (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t0v) (local.get $t1v)))
          (local.set $t2v (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t2v) (local.get $t3v)))
          (local.set $vfade (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $t0v) (local.get $t2v)))
          (local.set $t0v (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $vsc) (local.get $vmod)))
          (local.set $vmod (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $vsc) (local.get $vmod)))
          (local.set $vsc (local.get $t0v))

          (block $slow4
            (local.set $t0v (f32x4.add (f32x4.add (local.get $vx) (local.get $vy)) (local.get $vz)))
            (br_if $slow4
              (i32.eqz
                (i32x4.all_true
                  (v128.and
                    (v128.and
                      (v128.and (f32x4.ge (local.get $vmod) (local.get $vZero)) (f32x4.lt (local.get $vmod) (f32x4.splat (f32.const 256.0))))
                      (v128.and (f32x4.gt (local.get $vfade) (local.get $vZero)) (f32x4.gt (local.get $vsc) (local.get $vZero)))
                    )
                    (f32x4.eq (f32x4.sub (local.get $t0v) (local.get $t0v)) (local.get $vZero))
                  )
                )
              )
            )

            (local.set $vmi (i32x4.trunc_sat_f32x4_s (local.get $vmod)))
            (local.set $t1v (i32x4.shl (local.get $vmi) (i32.const 2)))
            (local.set $t0v
              (f32x4.replace_lane 3
                (f32x4.replace_lane 2
                  (f32x4.replace_lane 1
                    (f32x4.splat (f32.load offset=0x0200 (i32x4.extract_lane 0 (local.get $t1v))))
                    (f32.load offset=0x0200 (i32x4.extract_lane 1 (local.get $t1v))))
                  (f32.load offset=0x0200 (i32x4.extract_lane 2 (local.get $t1v))))
                (f32.load offset=0x0200 (i32x4.extract_lane 3 (local.get $t1v))))
            )
            (br_if $slow4 (i32.eqz (i32x4.all_true (f32x4.gt (local.get $t0v) (local.get $vZero)))))

            (local.set $t0v (f32x4.mul (local.get $t0v) (local.get $vsc)))
            (local.set $vrSq (f32x4.mul (local.get $t0v) (local.get $t0v)))
            (local.set $vdistSq (f32x4.add (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (f32x4.mul (local.get $vy) (local.get $vy))) (f32x4.mul (local.get $vz) (local.get $vz))))
            (br_if $slow4 (v128.any_true (f32x4.le (local.get $vdistSq) (local.get $vrSq))))

            (local.set $t1v (f32x4.add (f32x4.add (f32x4.mul (local.get $vx) (local.get $vFx)) (f32x4.mul (local.get $vy) (local.get $vFy))) (f32x4.mul (local.get $vz) (local.get $vFz))))
            (local.set $t2v (f32x4.add (f32x4.mul (local.get $vx) (local.get $vRx)) (f32x4.mul (local.get $vy) (local.get $vRy))))
            (local.set $t3v (f32x4.add (f32x4.add (f32x4.mul (local.get $vx) (local.get $vUx)) (f32x4.mul (local.get $vy) (local.get $vUy))) (f32x4.mul (local.get $vz) (local.get $vUz))))
            (local.set $t2v (f32x4.sub (local.get $t0v) (f32x4.mul (f32x4.sub (f32x4.abs (local.get $t2v)) (f32x4.mul (f32x4.splat (local.get $tanX32)) (local.get $t1v))) (f32x4.splat (local.get $invX32)))))
            (local.set $t3v (f32x4.sub (local.get $t0v) (f32x4.mul (f32x4.sub (f32x4.abs (local.get $t3v)) (f32x4.mul (f32x4.splat (local.get $tanY32)) (local.get $t1v))) (f32x4.splat (local.get $invY32)))))
            (local.set $t1v (f32x4.add (local.get $t1v) (local.get $t0v)))
            (local.set $vsc (v128.and (f32x4.gt (local.get $t1v) (local.get $vZero)) (v128.and (f32x4.gt (local.get $t2v) (local.get $vZero)) (f32x4.gt (local.get $t3v) (local.get $vZero)))))

            ;; Guard near-plane grazing where f32 frustum dot margin could differ from f64.
            (local.set $t1v (f32x4.min (f32x4.min (f32x4.abs (local.get $t1v)) (f32x4.abs (local.get $t2v))) (f32x4.abs (local.get $t3v))))
            (br_if $slow4 (v128.any_true (f32x4.lt (f32x4.mul (local.get $t1v) (local.get $t1v)) (f32x4.mul (local.get $vdistSq) (f32x4.splat (f32.const 2.5e-9))))))

            ;; Compare squared distance against padded LOD thresholds (k*r)^2 via fast sqr comparisons.
            (local.set $t1v (f32x4.gt (local.get $vdistSq) (f32x4.mul (local.get $vrSq) (local.get $vk0HiPad))))
            (local.set $t3v (f32x4.gt (local.get $vdistSq) (f32x4.mul (local.get $vrSq) (local.get $vk1HiPad))))
            (local.set $vmod (i32x4.neg (i32x4.add (local.get $t1v) (local.get $t3v))))

            (local.set $t2v
              (v128.and
                (local.get $t1v)
                (f32x4.lt (local.get $vdistSq) (f32x4.mul (local.get $vrSq) (v128.bitselect (f32x4.splat (local.get $k1LoPad)) (f32x4.splat (local.get $k0LoPad)) (local.get $t3v))))
              )
            )
            (local.set $bm (i32x4.bitmask (local.get $t2v)))
            (br_if $slow4 (i32.ge_u (local.get $qPtr) (i32.const 0x17B00)))
            (i32.store16 (local.get $qPtr) (local.get $i))
            (local.set $qPtr (i32.add (local.get $qPtr) (i32.shl (i32.and (local.get $bm) (i32.const 1)) (i32.const 1))))
            (i32.store16 (local.get $qPtr) (i32.add (local.get $i) (i32.const 1)))
            (local.set $qPtr (i32.add (local.get $qPtr) (i32.and (local.get $bm) (i32.const 2))))
            (i32.store16 (local.get $qPtr) (i32.add (local.get $i) (i32.const 2)))
            (local.set $qPtr (i32.add (local.get $qPtr) (i32.and (i32.shr_u (local.get $bm) (i32.const 1)) (i32.const 2))))
            (i32.store16 (local.get $qPtr) (i32.add (local.get $i) (i32.const 3)))
            (local.set $qPtr (i32.add (local.get $qPtr) (i32.and (i32.shr_u (local.get $bm) (i32.const 2)) (i32.const 2))))

            (v128.store offset=0x17C00 (i32.shl (local.get $i) (i32.const 2)) (local.get $vZero))

            (local.set $vx (i32x4.shr_u (local.get $vsc) (i32.const 31)))
            (local.set $vy (f32x4.lt (local.get $vfade) (f32x4.splat (f32.const 1.0))))
            (local.set $vz (v128.bitselect (i32x4.mul (local.get $vx) (i32x4.splat (i32.const 3))) (i32x4.add (local.get $vx) (i32x4.splat (i32.const 1))) (local.get $vy)))
            (local.set $vz (i32x4.add (i32x4.mul (local.get $vmi) (i32x4.splat (i32.const 15))) (i32x4.add (i32x4.mul (local.get $vmod) (i32x4.splat (i32.const 5))) (local.get $vz))))
            (local.set $vz (v128.bitselect (v128.const i32x4 3840 3841 3842 3843) (local.get $vz) (local.get $t2v)))

            (i64.store offset=0xBC00 (i32.shl (local.get $i) (i32.const 1))
              (i64x2.extract_lane 0 (i16x8.narrow_i32x4_u (v128.or (local.get $vz) (i32x4.shl (local.get $vx) (i32.const 14))) (local.get $vZero))))

            (call $bktInc (i32x4.extract_lane 0 (local.get $vz)))
            (call $bktInc (i32x4.extract_lane 1 (local.get $vz)))
            (call $bktInc (i32x4.extract_lane 2 (local.get $vz)))
            (call $bktInc (i32x4.extract_lane 3 (local.get $vz)))

            (local.set $vMaxMi (i32x4.max_s (local.get $vMaxMi) (local.get $vmi)))
            (local.set $i (i32.add (local.get $i) (i32.const 4)))
            (br $loop_v4)
          )

          (call $scalar_range (local.get $i) (i32.add (local.get $i) (i32.const 4)))
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (br $loop_v4)
        ))

        (v128.store offset=96 (i32.const 0) (local.get $vMaxMi))
        (local.set $m0 (i32.const 96))
        (local.set $maxModel (i32.load (i32.const 0x0004)))
        (block $dm (loop $lm (br_if $dm (i32.ge_u (local.get $m0) (i32.const 112)))
          (if (i32.gt_s (local.tee $m1 (i32.load (local.get $m0))) (local.get $maxModel))
            (then (local.set $maxModel (local.get $m1)))
          )
          (local.set $m0 (i32.add (local.get $m0) (i32.const 4)))
          (br $lm)
        ))
        (i32.store (i32.const 0x0004) (local.get $maxModel))

        (local.set $qEnd (local.get $qPtr))
        (local.set $qPtr (i32.const 0x13C00))
        (if (f32.gt (local.get $inv4Band32) (local.get $z0))
          (then
            (local.set $vFx (f32x4.splat (local.get $k0Sq)))
            (local.set $vFy (f32x4.splat (local.get $k1Sq)))
            (local.set $vFz (f32x4.splat (local.get $inv4Band32)))
            (local.set $vRx (f32x4.splat (f32.const 0.5)))
            (local.set $vRy (f32x4.splat (f32.const 1.0)))
            (local.set $vUx (f32x4.splat (local.get $k0LoPad)))

            (block $done_q4 (loop $loop_q4
              (br_if $done_q4 (i32.gt_u (local.tee $qe (i32.add (local.get $qPtr) (i32.const 8))) (local.get $qEnd)))

              (local.set $qk (local.get $qPtr))
              (block $dq (loop $lq (br_if $dq (i32.ge_u (local.get $qk) (local.get $qe)))
                (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.tee $idx (i32.load16_u (local.get $qk))) (i32.const 5))))
                (local.set $vdistSq (f32x4.replace_lane 3 (i8x16.shuffle 4 5 6 7 8 9 10 11 12 13 14 15 0 1 2 3 (local.get $vdistSq) (local.get $vdistSq)) (call $q_dsq (local.get $instOff))))
                (local.set $mi (i32.trunc_sat_f32_s (f32.load offset=20 (local.get $instOff))))
                (local.set $vmi (i32x4.replace_lane 3 (i8x16.shuffle 4 5 6 7 8 9 10 11 12 13 14 15 0 1 2 3 (local.get $vmi) (local.get $vmi))
                  (i32.or (local.get $mi) (i32.and (i32.load16_u offset=0xBC00 (i32.shl (local.get $idx) (i32.const 1))) (i32.const 0x4000)))))
                (local.set $r (f32.mul (f32.load offset=0x0200 (i32.shl (local.get $mi) (i32.const 2))) (f32.load offset=16 (local.get $instOff))))
                (local.set $vrSq (f32x4.replace_lane 3 (i8x16.shuffle 4 5 6 7 8 9 10 11 12 13 14 15 0 1 2 3 (local.get $vrSq) (local.get $vrSq)) (f32.mul (local.get $r) (local.get $r))))
                (local.set $vfade (f32x4.replace_lane 3 (i8x16.shuffle 4 5 6 7 8 9 10 11 12 13 14 15 0 1 2 3 (local.get $vfade) (local.get $vfade)) (f32.load offset=28 (local.get $instOff))))
                (local.set $qk (i32.add (local.get $qk) (i32.const 2)))
                (br $lq)
              ))
              (local.set $vy (i32x4.shr_u (local.get $vmi) (i32.const 14)))
              (local.set $vmi (v128.and (local.get $vmi) (i32x4.splat (i32.const 255))))

              (local.set $t1v (f32x4.ge (local.get $vdistSq) (f32x4.mul (local.get $vrSq) (local.get $vUx))))
              (local.set $vmod (i32x4.shr_u (local.get $t1v) (i32.const 31)))
              (local.set $t0v (f32x4.div (f32x4.mul (local.get $vrSq) (v128.bitselect (local.get $vFy) (local.get $vFx) (local.get $t1v))) (local.get $vdistSq)))
              (local.set $t0v (f32x4.add (f32x4.mul (call $log2_v4 (local.get $t0v)) (local.get $vFz)) (local.get $vRx)))

              (block $q4_exact
                (local.set $t1v (f32x4.abs (f32x4.sub (local.get $t0v) (local.get $vRx))))
                (br_if $q4_exact
                  (v128.any_true (f32x4.lt (f32x4.min (local.get $t1v) (f32x4.abs (f32x4.sub (local.get $t1v) (local.get $vRx)))) (f32x4.splat (f32.const 5e-4))))
                )

                (local.set $t1v (v128.and (f32x4.gt (local.get $t0v) (local.get $vZero)) (f32x4.lt (local.get $t0v) (local.get $vRy))))
                (local.set $t2v (f32x4.ge (local.get $t0v) (local.get $vRx)))
                (local.set $t3v (i32x4.add (local.get $vmod) (i32x4.splat (i32.const 1))))
                (local.set $vx (v128.bitselect (local.get $vmod) (local.get $t3v) (local.get $t2v)))
                (local.set $vz (v128.bitselect (local.get $t3v) (local.get $vmod) (local.get $t2v)))
                (local.set $t3v (v128.and (local.get $t1v) (f32x4.min (v128.bitselect (f32x4.sub (local.get $vRy) (local.get $t0v)) (local.get $t0v) (local.get $t2v)) (local.get $vRx))))

                (local.set $t0v (i32x4.mul (local.get $vmi) (i32x4.splat (i32.const 15))))
                (local.set $vsc (v128.and (local.get $t1v) (local.get $vy)))
                (local.set $t2v
                  (v128.or
                    (i32x4.add (local.get $t0v)
                      (i32x4.add (i32x4.mul (local.get $vx) (i32x4.splat (i32.const 5)))
                        (v128.bitselect (i32x4.mul (local.get $vy) (i32x4.splat (i32.const 3))) (i32x4.add (local.get $vy) (i32x4.splat (i32.const 1)))
                          (v128.or (local.get $t1v) (f32x4.lt (local.get $vfade) (local.get $vRy))))
                      )
                    )
                    (v128.or (i32x4.shl (local.get $vy) (i32.const 14)) (i32x4.shl (local.get $vsc) (i32.const 13)))
                  )
                )
                (local.set $vsc (i32x4.add (local.get $t0v) (i32x4.add (i32x4.mul (local.get $vz) (i32x4.splat (i32.const 5))) (i32x4.splat (i32.const 4)))))

                (call $emitQ (i32.load16_u offset=0 (local.get $qPtr)) (i32x4.extract_lane 0 (local.get $t2v)) (f32x4.extract_lane 0 (local.get $t3v)) (i32x4.extract_lane 0 (local.get $vsc)))
                (call $emitQ (i32.load16_u offset=2 (local.get $qPtr)) (i32x4.extract_lane 1 (local.get $t2v)) (f32x4.extract_lane 1 (local.get $t3v)) (i32x4.extract_lane 1 (local.get $vsc)))
                (call $emitQ (i32.load16_u offset=4 (local.get $qPtr)) (i32x4.extract_lane 2 (local.get $t2v)) (f32x4.extract_lane 2 (local.get $t3v)) (i32x4.extract_lane 2 (local.get $vsc)))
                (call $emitQ (i32.load16_u offset=6 (local.get $qPtr)) (i32x4.extract_lane 3 (local.get $t2v)) (f32x4.extract_lane 3 (local.get $t3v)) (i32x4.extract_lane 3 (local.get $vsc)))

                (local.set $qPtr (local.get $qe))
                (br $loop_q4)
              )

              (call $q_scalar_slice (local.get $qPtr) (local.get $qe))
              (local.set $qPtr (local.get $qe))
              (br $loop_q4)
            ))
          )
        )
        (call $q_scalar_slice (local.get $qPtr) (local.get $qEnd))
        (call $scalar_range (local.get $i) (local.get $n))
        (local.set $maxModel (i32.load (i32.const 0x0004)))
      )
    )

    ;; Byte-strided prefix sum into bucketStart (0x4200) and bucketFill (0x7F00).
    (local.set $buckets (select (i32.mul (i32.add (local.get $maxModel) (i32.const 1)) (i32.const 60)) (i32.const 0) (i32.ge_s (local.get $maxModel) (i32.const 0))))
    (block $done_ps (loop $loop_ps (br_if $done_ps (i32.ge_s (local.get $b) (local.get $buckets)))
      (local.set $cnt (i32.load offset=0x0600 (local.get $b)))
      (i32.store offset=0x4200 (local.get $b) (local.get $total))
      (i32.store offset=0x7F00 (local.get $b) (local.get $total))
      (local.set $total (i32.add (local.get $total) (local.get $cnt)))
      (local.set $b (i32.add (local.get $b) (i32.const 4)))
      (br $loop_ps)
    ))
    (i32.store offset=0x4200 (local.get $buckets) (local.get $total))
    (i32.store (i32.const 0x0000) (local.get $total))
    (local.get $total)
  )

  (func (export "pass2_pack") (param $n i32) (result i32)
    (local $i i32) (local $w i32)
    (local $instOff i32) (local $bIdx i32) (local $slot i32) (local $outOff i32)
    (local $v0 v128) (local $v1 v128)
    (local $ww f32) (local $f f32) (local $hi f32) (local $z0 f32)
    (local $visibleEntries i32)

    (block $done_p2 (loop $loop_p2
      (br_if $done_p2 (i32.ge_s (local.get $i) (local.get $n)))
      (if (i32.lt_u (local.tee $w (i32.load16_u offset=0xBC00 (i32.shl (local.get $i) (i32.const 1)))) (i32.const 0x8000))
        (then
          (local.set $visibleEntries (i32.add (local.get $visibleEntries) (i32.and (i32.shr_u (local.get $w) (i32.const 14)) (i32.const 1))))
          (local.set $slot (i32.load offset=0x7F00 (local.tee $bIdx (i32.shl (i32.and (local.get $w) (i32.const 0x0FFF)) (i32.const 2)))))
          (i32.store offset=0x7F00 (local.get $bIdx) (i32.add (local.get $slot) (i32.const 1)))
          (local.set $instOff (i32.add (i32.const 0x27C00) (i32.shl (local.get $i) (i32.const 5))))
          (local.set $outOff (i32.shl (local.get $slot) (i32.const 5)))

          (local.set $v0 (v128.load offset=0 (local.get $instOff)))
          (local.set $v1 (v128.load offset=16 (local.get $instOff)))
          (local.set $f (f32.min (f32.max (f32x4.extract_lane 3 (local.get $v1)) (local.get $z0)) (f32.const 1.0)))
          (local.set $ww (f32.load offset=0x17C00 (i32.shl (local.get $i) (i32.const 2))))
          (local.set $hi (f32.add (local.get $ww) (f32.mul (f32.sub (f32.const 1.0) (local.get $ww)) (local.get $f))))

          (v128.store offset=0xA7C00 (local.get $outOff) (local.get $v0))
          (v128.store offset=0xA7C10 (local.get $outOff) (f32x4.replace_lane 3 (f32x4.replace_lane 1 (local.get $v1) (local.get $ww)) (local.get $hi)))

          (if (i32.and (local.get $w) (i32.const 0x2000))
            (then
              (local.set $slot (i32.load offset=0x7F00 (local.tee $bIdx (i32.shl (i32.load16_u offset=0x1A7C00 (i32.shl (local.get $i) (i32.const 1))) (i32.const 2)))))
              (i32.store offset=0x7F00 (local.get $bIdx) (i32.add (local.get $slot) (i32.const 1)))
              (local.set $outOff (i32.shl (local.get $slot) (i32.const 5)))
              (v128.store offset=0xA7C00 (local.get $outOff) (local.get $v0))
              (v128.store offset=0xA7C10 (local.get $outOff) (f32x4.replace_lane 3 (f32x4.replace_lane 1 (local.get $v1) (local.get $z0)) (f32.mul (local.get $ww) (local.get $f))))
              (local.set $visibleEntries (i32.add (local.get $visibleEntries) (i32.const 1)))
            )
          )
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop_p2)
    ))
    (i32.store (i32.const 0x000C) (local.get $visibleEntries))
    (local.get $visibleEntries)
  )
)
