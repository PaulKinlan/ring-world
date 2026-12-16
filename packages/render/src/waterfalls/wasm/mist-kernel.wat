(module
  ;; Zero-import synchronous WASM mist-puff instance packer (#1884).
  ;; Strictly <= 4,096 B; inline hash01, merged sincos, Estrin |x|<0.5 sincSafe.
  ;;
  ;; Memory layout (4 pages = 262,144 bytes):
  ;;   0x00000..0x02FFF : visIn[128] (96 bytes/slot)
  ;;   0x03000..0x0300F : state [outCount: i32, resumeVisIdx: i32, resumePuffIdx: i32]
  ;;   0x04000..0x3FFFF : outBuf (Float32Array; 48 B/billboard up to 4096)
  (memory (export "mem") 4 4)

  ;; sin(r) on |r| <= PI/4 via degree-9 Estrin (< 2e-9 abs error).
  (func $sin_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local $r4 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $r4 (f64.mul (local.get $r2) (local.get $r2)))
    (f64.mul (local.get $r)
      (f64.add
        (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (f64.const -0.16666666666666666)))
        (f64.mul (local.get $r4)
          (f64.add
            (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (f64.const -0.0001984126984126984)))
            (f64.mul (local.get $r4) (f64.const 0.0000027557319223985893))
          )
        )
      )
    )
  )

  ;; cos(r) on |r| <= PI/4 via degree-10 Estrin (< 4e-10 abs error).
  (func $cos_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local $r4 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $r4 (f64.mul (local.get $r2) (local.get $r2)))
    (f64.add
      (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (f64.const -0.5)))
      (f64.mul (local.get $r4)
        (f64.add
          (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (f64.const -0.001388888888888889)))
          (f64.mul (local.get $r4)
            (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $r2) (f64.const -2.7557319223985893e-7)))
          )
        )
      )
    )
  )

  ;; sin(PI * f) for f in [0, 1] with zero range reduction.
  (func $sin_pi_01 (param $f f64) (result f64)
    (local $t f64)
    (local.set $t (f64.sub (f64.const 0.5) (f64.abs (f64.sub (local.get $f) (f64.const 0.5)))))
    (if (result f64) (f64.le (local.get $t) (f64.const 0.25))
      (then (call $sin_poly (f64.mul (f64.const 3.141592653589793) (local.get $t))))
      (else (call $cos_poly (f64.mul (f64.const 3.141592653589793) (f64.sub (f64.const 0.5) (local.get $t)))))
    )
  )

  ;; General Sin (isCos = 0) or Cos (isCos = 1) using 3-term Cody-Waite PI/2 reduction.
  (func $trig (param $x f64) (param $isCos i32) (result f64)
    (local $kf f64)
    (local $r f64)
    (local $adjQ i32)
    (local $val f64)

    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ge (f64.abs (local.get $x)) (f64.const 1e9)))
      (then (return (f64.const 0.0)))
    )

    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.570796012878418)))
          (f64.mul (local.get $kf) (f64.const 3.139164164167596e-7))
        )
        (f64.mul (local.get $kf) (f64.const 6.223372171896613e-14))
      )
    )
    (local.set $adjQ
      (i32.and (i32.add (i32.trunc_f64_s (local.get $kf)) (local.get $isCos)) (i32.const 3))
    )

    (local.set $val
      (if (result f64) (i32.and (local.get $adjQ) (i32.const 1))
        (then (call $cos_poly (local.get $r)))
        (else (call $sin_poly (local.get $r)))
      )
    )

    (if (result f64) (i32.and (local.get $adjQ) (i32.const 2))
      (then (f64.neg (local.get $val)))
      (else (local.get $val))
    )
  )

  ;; Simultaneous [sin(r), cos(r)] on |r| <= PI/4 via Estrin in f64x2.
  (func $sincos_poly2 (param $r f64) (result v128)
    (local $rv v128)
    (local $r2 v128)
    (local $r4 v128)
    (local.set $rv (f64x2.splat (local.get $r)))
    (local.set $r2 (f64x2.mul (local.get $rv) (local.get $rv)))
    (local.set $r4 (f64x2.mul (local.get $r2) (local.get $r2)))
    (f64x2.mul
      (f64x2.replace_lane 1 (local.get $rv) (f64.const 1.0))
      (f64x2.add
        (f64x2.add
          (f64x2.splat (f64.const 1.0))
          (f64x2.mul (local.get $r2) (v128.const f64x2 -0.16666666666666666 -0.5))
        )
        (f64x2.mul (local.get $r4)
          (f64x2.add
            (f64x2.add
              (v128.const f64x2 0.008333333333333333 0.041666666666666664)
              (f64x2.mul (local.get $r2) (v128.const f64x2 -0.0001984126984126984 -0.001388888888888889))
            )
            (f64x2.mul (local.get $r4)
              (f64x2.add
                (v128.const f64x2 0.0000027557319223985893 0.0000248015873015873)
                (f64x2.mul (local.get $r2) (v128.const f64x2 0.0 -2.7557319223985893e-7))
              )
            )
          )
        )
      )
    )
  )

  ;; Fast exact-to-f64 sinc(x): avoids trig & division on |x| < 0.5 (error <= 4e-14).
  (func $sinc_safe (param $x f64) (result f64)
    (local $x2 f64)
    (local $x4 f64)
    (if (result f64) (f64.lt (f64.abs (local.get $x)) (f64.const 0.5))
      (then
        (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
        (local.set $x4 (f64.mul (local.get $x2) (local.get $x2)))
        (f64.add
          (f64.add (f64.const 1.0) (f64.mul (local.get $x2) (f64.const -0.16666666666666666)))
          (f64.mul (local.get $x4)
            (f64.add
              (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $x2) (f64.const -0.0001984126984126984)))
              (f64.mul (local.get $x4)
                (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $x2) (f64.const -2.505210838544172e-8)))
              )
            )
          )
        )
      )
      (else
        (f64.div (call $trig (local.get $x) (i32.const 0)) (local.get $x))
      )
    )
  )

  ;; Simultaneous [sinc(theta), sinc(0.5*theta)] in f64x2 on |theta| < 0.5.
  (func $sinc_pair_fast (param $theta f64) (result v128)
    (local $tv v128)
    (local $x2 v128)
    (local $x4 v128)
    (if (result v128) (f64.lt (f64.abs (local.get $theta)) (f64.const 0.5))
      (then
        (local.set $tv (f64x2.mul (f64x2.splat (local.get $theta)) (v128.const f64x2 1.0 0.5)))
        (local.set $x2 (f64x2.mul (local.get $tv) (local.get $tv)))
        (local.set $x4 (f64x2.mul (local.get $x2) (local.get $x2)))
        (f64x2.add
          (f64x2.add (f64x2.splat (f64.const 1.0)) (f64x2.mul (local.get $x2) (f64x2.splat (f64.const -0.16666666666666666))))
          (f64x2.mul (local.get $x4)
            (f64x2.add
              (f64x2.add (f64x2.splat (f64.const 0.008333333333333333)) (f64x2.mul (local.get $x2) (f64x2.splat (f64.const -0.0001984126984126984))))
              (f64x2.mul (local.get $x4)
                (f64x2.add (f64x2.splat (f64.const 0.0000027557319223985893)) (f64x2.mul (local.get $x2) (f64x2.splat (f64.const -2.505210838544172e-8))))
              )
            )
          )
        )
      )
      (else
        (f64x2.replace_lane 1
          (f64x2.splat (call $sinc_safe (local.get $theta)))
          (call $sinc_safe (f64.mul (local.get $theta) (f64.const 0.5)))
        )
      )
    )
  )

  (func (export "bakeMistBillboards")
    (param $visCount i32) (param $startVis i32) (param $startPuff i32)
    (param $camH f64) (param $radiusM f64) (param $timeS f64)
    (param $windS f64) (param $windU f64) (param $batchCap i32)
    (result i32)
    (local $invCylR f64)
    (local $count i32)
    (local $i i32)
    (local $p i32)
    (local $base i32)
    (local $isRim i32)
    (local $lipSeed i32)
    (local $puffs i32)
    (local $lipMinusCamS f64)
    (local $lipMinusCamU f64)
    (local $lipH f64)
    (local $dropM f64)
    (local $widthM f64)
    (local $chuteRunM f64)
    (local $flowDirS f64)
    (local $flowDirU f64)
    (local $distanceM f64)
    (local $effWeight f64)
    (local $r0 f64)
    (local $r1 f64)
    (local $r2 f64)
    (local $phase f64)
    (local $cycleIdx f64)
    (local $frac f64)
    (local $lifeAlpha f64)
    (local $colT f64)
    (local $driftScale f64)
    (local $localForward f64)
    (local $localAcross f64)
    (local $localH f64)
    (local $puffRadius f64)
    (local $baseOpacity f64)
    (local $angle f64)
    (local $spreadR f64)
    (local $radial f64)
    (local $riseM f64)
    (local $ds f64)
    (local $du f64)
    (local $outPtr i32)
    (local $p3 i32)
    (local $s f64)
    (local $timeOverCycle f64)
    (local $xVec v128)
    (local $r01 v128)
    (local $lipCamVec v128)
    (local $flowFwdVec v128)
    (local $flowCrossVec v128)
    (local $dsduVec v128)
    (local $scVec v128)
    (local $sincVec v128)
    (local $flow32Pair v128)
    (local $isRim32 f32)
    (local $dist32 f32)
    (local $theta f64)
    (local $halfTheta f64)
    (local $s1 f64)
    (local $s2 f64)
    (local $sinHalf f64)
    (local $kf f64)
    (local $angR f64)
    (local $q i32)
    (local $sp f64)
    (local $cp f64)
    (local $cosA f64)
    (local $sinA f64)
    (local $windProjFwd f64)
    (local $windProjAcross f64)
    (local $baseH f64)
    (local $softCap f64)
    (local $width095 f64)
    (local $puffBase f64)

    (local.set $invCylR (f64.div (f64.const 1.0) (f64.max (f64.const 1000.0) (local.get $radiusM))))
    (local.set $count (i32.const 0))
    (local.set $i (local.get $startVis))
    (local.set $p (local.get $startPuff))

    (block $break_outer
      (loop $outer
        (br_if $break_outer (i32.ge_s (local.get $i) (local.get $visCount)))
        (br_if $break_outer (i32.ge_s (local.get $count) (local.get $batchCap)))

        (local.set $base (i32.mul (local.get $i) (i32.const 96)))
        (local.set $lipCamVec (v128.load offset=0 align=8 (local.get $base)))
        (local.set $lipMinusCamS (f64x2.extract_lane 0 (local.get $lipCamVec)))
        (local.set $lipMinusCamU (f64x2.extract_lane 1 (local.get $lipCamVec)))
        (local.set $lipH (f64.load offset=16 (local.get $base)))
        (local.set $dropM (f64.load offset=24 (local.get $base)))
        (local.set $widthM (f64.load offset=32 (local.get $base)))
        (local.set $chuteRunM (f64.load offset=40 (local.get $base)))
        (local.set $flowFwdVec (v128.load offset=48 align=8 (local.get $base)))
        (local.set $flowDirS (f64x2.extract_lane 0 (local.get $flowFwdVec)))
        (local.set $flowDirU (f64x2.extract_lane 1 (local.get $flowFwdVec)))
        (local.set $flowCrossVec (f64x2.replace_lane 0 (local.get $flowFwdVec) (f64.neg (local.get $flowDirU))))
        (local.set $flowCrossVec (f64x2.replace_lane 1 (local.get $flowCrossVec) (local.get $flowDirS)))
        (local.set $flow32Pair (f32x4.demote_f64x2_zero (local.get $flowFwdVec)))
        (local.set $distanceM (f64.load offset=64 (local.get $base)))
        (local.set $dist32 (f32.demote_f64 (local.get $distanceM)))
        (local.set $effWeight (f64.load offset=72 (local.get $base)))
        ;; Precompute (lipHashBase * 73856093) ^ 0x9e3779b9 once per waterfall
        (local.set $lipSeed
          (i32.xor
            (i32.mul (i32.load offset=80 (local.get $base)) (i32.const 73856093))
            (i32.const 0x9e3779b9)
          )
        )
        (local.set $isRim (i32.load offset=84 (local.get $base)))
        (local.set $isRim32 (f32.convert_i32_s (local.get $isRim)))
        (local.set $windProjAcross
          (f64.sub (f64.mul (local.get $windU) (local.get $flowDirS)) (f64.mul (local.get $windS) (local.get $flowDirU)))
        )

        (if (local.get $isRim)
          (then
            (local.set $puffs (i32.const 12))
            (local.set $timeOverCycle (f64.div (local.get $timeS) (f64.const 18.0)))
            (local.set $softCap (f64.const 180.0))
          )
          (else
            (local.set $puffs
              (select (i32.const 9) (i32.const 6) (f64.ge (local.get $dropM) (f64.const 80.0)))
            )
            (local.set $timeOverCycle
              (f64.div (local.get $timeS)
                (f64.max (f64.const 5.5)
                  (f64.min (f64.const 12.0) (f64.add (f64.const 4.5) (f64.mul (local.get $dropM) (f64.const 0.02))))
                )
              )
            )
            (local.set $spreadR
              (f64.max
                (f64.mul (local.get $widthM) (f64.const 0.35))
                (f64.min (f64.const 44.0) (f64.add (f64.mul (local.get $dropM) (f64.const 0.12)) (f64.const 3.0)))
              )
            )
            (local.set $windProjFwd
              (f64.add (f64.mul (local.get $windS) (local.get $flowDirS)) (f64.mul (local.get $windU) (local.get $flowDirU)))
            )
            (local.set $baseH (f64.sub (local.get $lipH) (local.get $dropM)))
            (local.set $width095 (f64.mul (local.get $widthM) (f64.const 0.95)))
            (local.set $puffBase
              (f64.add (f64.mul (local.get $widthM) (f64.const 0.36)) (f64.mul (local.get $dropM) (f64.const 0.07)))
            )
            (local.set $softCap (f64.const 12.0))
          )
        )

        (block $break_inner
          (loop $inner
            (br_if $break_inner (i32.ge_s (local.get $p) (local.get $puffs)))
            (br_if $break_inner (i32.ge_s (local.get $count) (local.get $batchCap)))

            (local.set $p3 (i32.mul (local.get $p) (i32.const 3)))
            ;; Vectorized i32x4 hash01 x3
            (local.set $xVec
              (v128.xor
                (i32x4.splat (local.get $lipSeed))
                (i32x4.mul
                  (i32x4.add (i32x4.splat (local.get $p3)) (v128.const i32x4 1 2 3 0))
                  (i32x4.splat (i32.const 19349663))
                )
              )
            )
            (local.set $xVec (i32x4.mul (v128.xor (local.get $xVec) (i32x4.shr_u (local.get $xVec) (i32.const 16))) (i32x4.splat (i32.const 0x85ebca6b))))
            (local.set $xVec (i32x4.mul (v128.xor (local.get $xVec) (i32x4.shr_u (local.get $xVec) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae35))))
            (local.set $xVec (v128.xor (local.get $xVec) (i32x4.shr_u (local.get $xVec) (i32.const 16))))
            (local.set $r01 (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $xVec)) (f64x2.splat (f64.const 2.3283064365386963e-10))))
            (local.set $r0 (f64x2.extract_lane 0 (local.get $r01)))
            (local.set $r1 (f64x2.extract_lane 1 (local.get $r01)))
            (local.set $r2 (f64.mul (f64.convert_i32_u (i32x4.extract_lane 2 (local.get $xVec))) (f64.const 2.3283064365386963e-10)))

            (local.set $phase (f64.add (local.get $timeOverCycle) (local.get $r0)))
            (local.set $lifeAlpha
              (if (result f64) (f64.ne (f64.sub (local.get $phase) (local.get $phase)) (f64.const 0.0))
                (then (f64.const 0.0))
                (else
                  (local.set $cycleIdx (f64.floor (local.get $phase)))
                  (local.set $frac (f64.sub (local.get $phase) (local.get $cycleIdx)))
                  (local.set $s (call $sin_pi_01 (local.get $frac)))
                  (f64.mul (local.get $s) (local.get $s))
                )
              )
            )

            (if (f64.gt (local.get $lifeAlpha) (f64.const 0.004))
              (then
                (if (local.get $isRim)
                  (then
                    (local.set $colT
                      (f64.mul
                        (f64.add (f64.add (f64.convert_i32_s (local.get $p)) (f64.const 0.35)) (f64.mul (f64.const 0.3) (local.get $r1)))
                        (f64.const 0.08333333333333333)
                      )
                    )
                    (local.set $driftScale (f64.add (f64.const 0.25) (f64.mul (f64.const 0.75) (local.get $colT))))
                    (local.set $localForward
                      (f64.add
                        (f64.add
                          (f64.mul (local.get $chuteRunM) (f64.add (f64.const 0.45) (f64.mul (f64.const 0.5) (local.get $colT))))
                          (f64.mul (f64.sub (local.get $r1) (f64.const 0.5))
                            (f64.mul (local.get $widthM) (f64.add (f64.const 1.8) (f64.mul (local.get $colT) (f64.const 3.5))))
                          )
                        )
                        (f64.mul (f64.mul (local.get $windS) (local.get $flowDirS))
                          (f64.mul (local.get $driftScale) (f64.mul (local.get $frac) (f64.const 6.0)))
                        )
                      )
                    )
                    (local.set $localAcross
                      (f64.add
                        (f64.mul (f64.sub (local.get $r2) (f64.const 0.5))
                          (f64.mul (local.get $widthM) (f64.add (f64.const 1.4) (f64.mul (local.get $colT) (f64.const 4.5))))
                        )
                        (f64.mul (local.get $windProjAcross)
                          (f64.mul (local.get $driftScale) (f64.mul (local.get $frac) (f64.const 6.0)))
                        )
                      )
                    )
                    (local.set $localH
                      (f64.add
                        (f64.sub (local.get $lipH)
                          (f64.mul (local.get $dropM) (f64.add (f64.const 0.14) (f64.mul (f64.const 0.78) (local.get $colT))))
                        )
                        (f64.mul (local.get $frac) (f64.mul (local.get $dropM) (f64.const 0.06)))
                      )
                    )
                    (local.set $puffRadius
                      (f64.max
                        (f64.mul (local.get $widthM) (f64.const 1.8))
                        (f64.mul
                          (f64.mul (local.get $dropM) (f64.add (f64.const 0.14) (f64.mul (f64.const 0.22) (local.get $colT))))
                          (f64.add (f64.const 0.85) (f64.mul (f64.const 0.3) (local.get $frac)))
                        )
                      )
                    )
                    (local.set $baseOpacity
                      (f64.mul (f64.const 0.58)
                        (f64.add (f64.const 0.55)
                          (f64.mul (f64.const 0.45) (call $sin_pi_01 (local.get $colT)))
                        )
                      )
                    )
                  )
                  (else
                    (local.set $angle
                      (f64.mul (f64.sub (f64.mul (local.get $r1) (f64.const 2.0)) (f64.const 1.0)) (f64.const 2.670353755551324))
                    )
                    ;; Merged sincos on |angle| < PI via single range reduction!
                    (local.set $kf (f64.nearest (f64.mul (local.get $angle) (f64.const 0.6366197723675814))))
                    (local.set $angR
                      (f64.sub
                        (f64.sub
                          (f64.sub (local.get $angle) (f64.mul (local.get $kf) (f64.const 1.570796012878418)))
                          (f64.mul (local.get $kf) (f64.const 3.139164164167596e-7))
                        )
                        (f64.mul (local.get $kf) (f64.const 6.223372171896613e-14))
                      )
                    )
                    (local.set $scVec (call $sincos_poly2 (local.get $angR)))
                    (local.set $sp (f64x2.extract_lane 0 (local.get $scVec)))
                    (local.set $cp (f64x2.extract_lane 1 (local.get $scVec)))
                    (local.set $q (i32.and (i32.trunc_f64_s (local.get $kf)) (i32.const 3)))
                    (if (i32.eq (local.get $q) (i32.const 0))
                      (then (local.set $sinA (local.get $sp)) (local.set $cosA (local.get $cp)))
                      (else (if (i32.eq (local.get $q) (i32.const 1))
                        (then (local.set $sinA (local.get $cp)) (local.set $cosA (f64.neg (local.get $sp))))
                        (else (if (i32.eq (local.get $q) (i32.const 2))
                          (then (local.set $sinA (f64.neg (local.get $sp))) (local.set $cosA (f64.neg (local.get $cp))))
                          (else (local.set $sinA (f64.neg (local.get $cp))) (local.set $cosA (local.get $sp)))
                        ))
                      ))
                    )

                    (local.set $radial
                      (f64.mul (local.get $spreadR)
                        (f64.mul
                          (f64.add (f64.const 0.2) (f64.mul (f64.const 0.75) (local.get $frac)))
                          (f64.add (f64.const 0.65) (f64.mul (f64.const 0.55) (local.get $r2)))
                        )
                      )
                    )
                    (local.set $localForward
                      (f64.add
                        (f64.add
                          (f64.mul (local.get $chuteRunM) (f64.add (f64.const 0.88) (f64.mul (f64.const 0.14) (local.get $r1))))
                          (f64.mul (local.get $cosA) (local.get $radial))
                        )
                        (f64.mul (local.get $windProjFwd) (f64.mul (local.get $frac) (f64.const 2.5)))
                      )
                    )
                    (local.set $localAcross
                      (f64.add
                        (f64.add
                          (f64.mul (f64.sub (local.get $r2) (f64.const 0.5)) (local.get $width095))
                          (f64.mul (f64.mul (local.get $sinA) (local.get $radial)) (f64.const 0.75))
                        )
                        (f64.mul (local.get $windProjAcross) (f64.mul (local.get $frac) (f64.const 2.5)))
                      )
                    )
                    (local.set $riseM
                      (f64.min
                        (f64.add (f64.mul (local.get $dropM) (f64.const 0.36)) (f64.const 3.5))
                        (f64.mul (local.get $spreadR) (f64.add (f64.const 0.4) (f64.mul (f64.const 0.8) (local.get $frac))))
                      )
                    )
                    (local.set $localH
                      (f64.add
                        (local.get $baseH)
                        (f64.mul (local.get $riseM) (f64.add (f64.const 0.4) (f64.mul (f64.const 0.6) (local.get $r0))))
                      )
                    )
                    (local.set $puffRadius
                      (f64.max (f64.const 2.6)
                        (f64.min (f64.const 72.0)
                          (f64.mul (local.get $puffBase) (f64.add (f64.const 0.72) (f64.mul (f64.const 0.52) (local.get $frac))))
                        )
                      )
                    )
                    (local.set $baseOpacity (f64.const 0.44))
                  )
                )

                (local.set $dsduVec
                  (f64x2.add
                    (local.get $lipCamVec)
                    (f64x2.add
                      (f64x2.mul (local.get $flowFwdVec) (f64x2.splat (local.get $localForward)))
                      (f64x2.mul (local.get $flowCrossVec) (f64x2.splat (local.get $localAcross)))
                    )
                  )
                )
                (local.set $ds (f64x2.extract_lane 0 (local.get $dsduVec)))
                (local.set $du (f64x2.extract_lane 1 (local.get $dsduVec)))

                (local.set $outPtr (i32.add (i32.const 0x04000) (i32.mul (local.get $count) (i32.const 48))))
                (local.set $theta (f64.mul (local.get $ds) (local.get $invCylR)))
                (local.set $halfTheta (f64.mul (f64.const 0.5) (local.get $theta)))
                (local.set $sincVec (call $sinc_pair_fast (local.get $theta)))
                (local.set $s1 (f64x2.extract_lane 0 (local.get $sincVec)))
                (local.set $s2 (f64x2.extract_lane 1 (local.get $sincVec)))
                (local.set $sinHalf (f64.mul (local.get $halfTheta) (local.get $s2)))

                ;; Pack 48-byte billboard without f64x2 splat/shuffle stalls; v128.store [flowDirS, flowDirU, soft, dist].
                (f32.store offset=0 (local.get $outPtr)
                  (f32.demote_f64
                    (f64.sub
                      (f64.mul (local.get $ds) (local.get $s1))
                      (f64.mul (local.get $localH) (f64.mul (local.get $theta) (local.get $s1)))
                    )
                  )
                )
                (f32.store offset=4 (local.get $outPtr) (f32.demote_f64 (local.get $du)))
                (f32.store offset=8 (local.get $outPtr)
                  (f32.demote_f64
                    (f64.sub
                      (f64.add
                        (f64.sub (local.get $localH) (local.get $camH))
                        (f64.mul (local.get $ds) (f64.mul (local.get $s2) (local.get $sinHalf)))
                      )
                      (f64.mul (f64.const 2.0) (f64.mul (local.get $localH) (f64.mul (local.get $sinHalf) (local.get $sinHalf))))
                    )
                  )
                )
                (f32.store offset=12 (local.get $outPtr) (f32.demote_f64 (local.get $puffRadius)))
                (f32.store offset=16 (local.get $outPtr)
                  (f32.demote_f64 (f64.mul (local.get $baseOpacity) (f64.mul (local.get $lifeAlpha) (local.get $effWeight))))
                )
                (f32.store offset=20 (local.get $outPtr) (local.get $isRim32))
                (f32.store offset=24 (local.get $outPtr) (f32.demote_f64 (local.get $frac)))
                (f32.store offset=28 (local.get $outPtr)
                  (f32.demote_f64
                    (f64.add (f64.mul (local.get $r2) (f64.const 6.2831853)) (f64.mul (local.get $cycleIdx) (f64.const 0.37)))
                  )
                )
                (v128.store offset=32 align=4 (local.get $outPtr)
                  (f32x4.replace_lane 3
                    (f32x4.replace_lane 2 (local.get $flow32Pair)
                      (f32.demote_f64 (f64.min (f64.mul (local.get $puffRadius) (f64.const 0.65)) (local.get $softCap)))
                    )
                    (local.get $dist32)
                  )
                )

                (local.set $count (i32.add (local.get $count) (i32.const 1)))
              )
            )

            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br $inner)
          )
        )

        (br_if $break_outer
          (i32.and
            (i32.ge_s (local.get $count) (local.get $batchCap))
            (i32.lt_s (local.get $p) (local.get $puffs))
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $p (i32.const 0))
        (br $outer)
      )
    )

    (i32.store (i32.const 0x03000) (local.get $count))
    (i32.store (i32.const 0x03004) (local.get $i))
    (i32.store (i32.const 0x03008) (local.get $p))
    (local.get $count)
  )
)
