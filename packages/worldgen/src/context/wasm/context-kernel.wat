(module
  ;; Synchronous <= 4,096 B zero-import kernel for @arcward/worldgen RingContext
  ;; (calibrateSeaOffset + builder eval + sampleProvinceInto/Batch).
  ;;
  ;; Memory layout (1 page = 65,536 bytes):
  ;;   0 ..  4095  GXY[256]         interleaved (GX[i], GY[i]) f64 pairs (16 B stride)
  ;; 4096 .. 4107  octH0[3]         i32 (octave start hash states for builderSeed)
  ;; 4112 ..12815  samples[1088]    f64 (64 * 17 sea calibration grid)
  ;;12816 ..13327  provCdf[64]      f64
  ;;13328 ..13839  styleAmp[64]     f64
  ;;13840 ..14351  styleRidge[64]   f64
  ;;14352 ..14423  cellDistSq[9]    f64
  ;;14424 ..14459  cellHash[9]      i32
  ;;14460 ..14495  cellWrapS[9]     i32
  ;;14496 ..14531  cellIdxU[9]      i32
  ;;14536 ..14607  outWeights[9]    f64
  ;;14608 ..14615  outAmp           f64
  ;;14616 ..14623  outRidge         f64
  ;;14624 ..14659  outStyleIdx[9]   i32
  ;;14660 ..14663  outDominant      i32
  ;;14664 ..14667  outCellS         i32
  ;;14668 ..14671  outCellU         i32
  ;;14672 ..14675  outCount         i32
  ;; Batch buffers (BATCH_MAX = 1024):
  ;;16384 ..24575  inSNorm[1024]    f64
  ;;24576 ..32767  inUNorm[1024]    f64
  ;;32768 ..36863  outDom[1024]     i32
  ;;36864 ..40959  outCS[1024]      i32
  ;;40960 ..45055  outCU[1024]      i32
  ;;45056 ..53247  outAmpArr[1024]  f64
  ;;53248 ..61439  outRidgeArr[1024]f64
  (memory (export "mem") 1 1)

  (global $rem0 (mut f64) (f64.const 0))
  (global $rem1 (mut f64) (f64.const 0))

  ;; ---- xxHash32 helpers matching @arcward/rng & @arcward/noise bit-for-bit ----

  (func $hash_seed (param $s i32) (result i32)
    (i32.add (i32.add (local.get $s) (i32.const 374761393)) (i32.const 8))
  )

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
    (local $n i32)
    (local.set $n (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))))
    (i32.mul (i32.rotl (local.get $n) (i32.const 17)) (i32.const 668265263))
  )

  (func $hash_y (param $h i32) (param $y i32) (result i32)
    (local $a i32)
    (local.set $a (call $hash_lane (local.get $h) (local.get $y)))
    (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 15))))
    (local.set $a (i32.mul (local.get $a) (i32.const -2048144777)))
    (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 13))))
    (local.set $a (i32.mul (local.get $a) (i32.const -1028477379)))
    (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 16)))
  )

  ;; ---- Deterministic fdlibm sin/cos kernels + medium Cody-Waite reduction ----

  (func $kernel_sin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $v f64)
    (local $r f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0.00833333333332249)
          (f64.mul (local.get $z)
            (f64.add
              (f64.const -0.0001984126982985795)
              (f64.mul (local.get $z) (f64.const 0.0000027557313707070068)))))
        (f64.mul (f64.mul (local.get $z) (local.get $w))
          (f64.add
            (f64.const -2.5050760253406863e-8)
            (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))))))
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z)
            (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y))
        (f64.mul (local.get $v) (f64.const -0.16666666666666632))))
  )

  (func $kernel_cos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul (local.get $z)
          (f64.add (f64.const 0.0416666666666666)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.001388888888887411)
                (f64.mul (local.get $z) (f64.const 0.00002480158728947673))))))
        (f64.mul (f64.mul (local.get $w) (local.get $w))
          (f64.add (f64.const -2.7557314351390663e-7)
            (f64.mul (local.get $z)
              (f64.add (f64.const 2.087572321298175e-9)
                (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))))))))
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))))
  )

  (func $hi_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  ;; Cody-Waite 3-round reduction for finite |x| < 2^21 * pi, matching detmath rempio2.ts medium().
  (func $rempio2_medium (param $x f64) (param $ix i32) (result i32)
    (local $prod f64)
    (local $fl f64)
    (local $fn f64)
    (local $r f64)
    (local $w f64)
    (local $y0 f64)
    (local $t f64)
    (local $j i32)
    (local $i i32)
    (local.set $prod (f64.mul (local.get $x) (f64.const 0.6366197723675814)))
    (local.set $fl (f64.floor (local.get $prod)))
    (local.set $fn
      (select (f64.add (local.get $fl) (f64.const 1)) (local.get $fl)
        (f64.ge (f64.sub (local.get $prod) (local.get $fl)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $fn) (f64.const 1.5707963267341256))))
    (local.set $w (f64.mul (local.get $fn) (f64.const 6.077100506506192e-11)))
    (local.set $j (i32.shr_s (local.get $ix) (i32.const 20)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (local.set $i
      (i32.sub (local.get $j)
        (i32.and (i32.shr_s (call $hi_word (local.get $y0)) (i32.const 20)) (i32.const 2047))))
    (if (i32.gt_s (local.get $i) (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $fn) (f64.const 6.07710050359346e-11)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w
          (f64.sub
            (f64.mul (local.get $fn) (f64.const 2.912732056093356e-20))
            (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i
          (i32.sub (local.get $j)
            (i32.and (i32.shr_s (call $hi_word (local.get $y0)) (i32.const 20)) (i32.const 2047))))
        (if (i32.gt_s (local.get $i) (i32.const 46))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $fn) (f64.const 2.9127320548227e-20)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w
              (f64.sub
                (f64.mul (local.get $fn) (f64.const 1.2706558760139879e-29))
                (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
          )
        )
      )
    )
    (global.set $rem0 (local.get $y0))
    (global.set $rem1 (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
    (i32.trunc_sat_f64_s (local.get $fn))
  )

  ;; Bit-identical dcos(x) for finite |x| < 2^21 * pi.
  (func $dcos_medium (param $xIn f64) (result f64)
    (local $x f64)
    (local $ix i32)
    (local $n i32)
    (local $z f64)
    (local $y0 f64)
    (local $y1 f64)
    (local $k f64)
    (local.set $x (f64.abs (local.get $xIn)))
    (local.set $ix (i32.and (call $hi_word (local.get $x)) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e46a09e))
          (then (return (f64.const 1)))
        )
        (return (call $kernel_cos (local.get $x) (f64.const 0)))
      )
    )
    ;; Set $n to 1..4 for fast single-piece reduction, or 0 to invoke medium reduction.
    (local.set $n (i32.const 0))
    (if (i32.le_s (local.get $ix) (i32.const 0x400f6a7a))
      (then
        (if (i32.ne (i32.and (local.get $ix) (i32.const 0xfffff)) (i32.const 0x921fb))
          (then
            (local.set $n (select (i32.const 1) (i32.const 2) (i32.le_s (local.get $ix) (i32.const 0x4002d97c))))
          )
        )
      )
      (else
        (if (i32.le_s (local.get $ix) (i32.const 0x401c463b))
          (then
            (if (i32.le_s (local.get $ix) (i32.const 0x4015fdbc))
              (then
                (if (i32.ne (local.get $ix) (i32.const 0x4012d97c))
                  (then (local.set $n (i32.const 3)))
                )
              )
              (else
                (if (i32.ne (local.get $ix) (i32.const 0x401921fb))
                  (then (local.set $n (i32.const 4)))
                )
              )
            )
          )
        )
      )
    )
    (if (local.get $n)
      (then
        (local.set $k (f64.convert_i32_s (local.get $n)))
        (local.set $z (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963267341256))))
        (local.set $k (f64.mul (local.get $k) (f64.const 6.077100506506192e-11)))
        (local.set $y0 (f64.sub (local.get $z) (local.get $k)))
        (local.set $y1 (f64.sub (f64.sub (local.get $z) (local.get $y0)) (local.get $k)))
      )
      (else
        (local.set $n (call $rempio2_medium (local.get $x) (local.get $ix)))
        (local.set $y0 (global.get $rem0))
        (local.set $y1 (global.get $rem1))
      )
    )
    (local.set $n (i32.and (local.get $n) (i32.const 3)))
    (if (i32.eq (local.get $n) (i32.const 0))
      (then (return (call $kernel_cos (local.get $y0) (local.get $y1))))
    )
    (if (i32.eq (local.get $n) (i32.const 1))
      (then (return (f64.neg (call $kernel_sin (local.get $y0) (local.get $y1)))))
    )
    (if (i32.eq (local.get $n) (i32.const 2))
      (then (return (f64.neg (call $kernel_cos (local.get $y0) (local.get $y1)))))
    )
    (call $kernel_sin (local.get $y0) (local.get $y1))
  )

  ;; ---- Builder fbm2 (3 octaves, gain = 0.5, periodY = 0) + evalBuilderRaw ----

  (func $wrap_period (param $x f64) (param $px i32) (result f64)
    (local $pf f64)
    (local $r f64)
    (local.set $pf (f64.convert_i32_s (local.get $px)))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0)) (f64.lt (local.get $x) (local.get $pf)))
      (then (return (f64.add (local.get $x) (f64.const 0))))
    )
    (local.set $r
      (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $pf))) (local.get $pf))))
    (if (f64.lt (local.get $r) (f64.const 0))
      (then (local.set $r (f64.add (local.get $r) (local.get $pf))))
    )
    (if (f64.ge (local.get $r) (local.get $pf))
      (then (local.set $r (f64.sub (local.get $r) (local.get $pf))))
    )
    (f64.add (local.get $r) (f64.const 0))
  )

  (func $fade_x2 (param $t v128) (result v128)
    (f64x2.mul (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add (f64x2.mul (local.get $t) (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6))) (f64x2.splat (f64.const 15)))) (f64x2.splat (f64.const 10))))
  )

  (func $grad_dot (param $hx i32) (param $iy i32) (param $dxy v128) (result f64)
    (local $p v128)
    (local.set $p
      (f64x2.mul
        (v128.load offset=0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $iy)) (i32.const 24)) (i32.const 4)))
        (local.get $dxy)))
    (f64.add (f64x2.extract_lane 0 (local.get $p)) (f64x2.extract_lane 1 (local.get $p)))
  )

  (func $eval_builder_raw_core
    (param $periodS i32) (param $skew f64) (param $bandPhase f64) (param $bandAmp f64)
    (param $sNorm f64) (param $uNorm f64) (result f64)
    (local $uAbs f64)
    (local $x f64)
    (local $y f64)
    (local $px i32)
    (local $oct i32)
    (local $amp f64)
    (local $sum f64)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $ix0 i32)
    (local $iy0 i32)
    (local $ix1 i32)
    (local $iy1 i32)
    (local $h0 i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $sx f64)
    (local $sy f64)
    (local $d0 v128)
    (local $d1 v128)
    (local $dtxy v128)
    (local $dsxy v128)
    (local $dtxsy v128)
    (local $dsxsy v128)
    (local $vuv v128)
    (local $vab v128)
    (local $a f64)
    (local $b f64)
    (local $fbm f64)

    (local.set $px (local.get $periodS))
    (local.set $x (call $wrap_period (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $px))) (local.get $px)))
    (local.set $uAbs (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025))))
    (local.set $y (f64.mul (f64.add (local.get $uAbs) (f64.mul (local.get $skew) (local.get $uNorm))) (f64.const 2)))

    (local.set $amp (f64.const 1))
    (local.set $sum (f64.const 0))
    (local.set $oct (i32.const 0))
    (loop $oct_loop
      (local.set $fx (f64.floor (local.get $x)))
      (local.set $fy (f64.floor (local.get $y)))
      (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
      (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
      (local.set $ix0 (i32.trunc_sat_f64_s (local.get $fx)))
      (local.set $iy0 (i32.trunc_sat_f64_s (local.get $fy)))
      (local.set $ix1 (i32.add (local.get $ix0) (i32.const 1)))
      (if (i32.eq (local.get $ix1) (local.get $px))
        (then (local.set $ix1 (i32.const 0)))
      )
      (local.set $iy1 (i32.add (local.get $iy0) (i32.const 1)))
      (local.set $h0 (i32.load offset=4096 (i32.shl (local.get $oct) (i32.const 2))))
      (local.set $hx0 (call $hash_lane (local.get $h0) (local.get $ix0)))
      (local.set $hx1 (call $hash_lane (local.get $h0) (local.get $ix1)))
      (local.set $sx (f64.sub (local.get $tx) (f64.const 1)))
      (local.set $sy (f64.sub (local.get $ty) (f64.const 1)))
      (local.set $vuv (call $fade_x2 (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $ty))))
      (local.set $dtxy (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $ty)))
      (local.set $dsxy (f64x2.replace_lane 1 (f64x2.splat (local.get $sx)) (local.get $ty)))
      (local.set $dtxsy (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $sy)))
      (local.set $dsxsy (f64x2.replace_lane 1 (f64x2.splat (local.get $sx)) (local.get $sy)))
      (local.set $d0
        (f64x2.replace_lane 1
          (f64x2.splat (call $grad_dot (local.get $hx0) (local.get $iy0) (local.get $dtxy)))
          (call $grad_dot (local.get $hx0) (local.get $iy1) (local.get $dtxsy))))
      (local.set $d1
        (f64x2.replace_lane 1
          (f64x2.splat (call $grad_dot (local.get $hx1) (local.get $iy0) (local.get $dsxy)))
          (call $grad_dot (local.get $hx1) (local.get $iy1) (local.get $dsxsy))))
      (local.set $vab
        (f64x2.add (local.get $d0)
          (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $vuv))) (f64x2.sub (local.get $d1) (local.get $d0)))))
      (local.set $a (f64x2.extract_lane 0 (local.get $vab)))
      (local.set $b (f64x2.extract_lane 1 (local.get $vab)))
      (local.set $sum
        (f64.add (local.get $sum)
          (f64.mul (local.get $amp)
            (f64.add (local.get $a) (f64.mul (f64x2.extract_lane 1 (local.get $vuv)) (f64.sub (local.get $b) (local.get $a)))))))
      (local.set $amp (f64.mul (local.get $amp) (f64.const 0.5)))
      (local.set $x (f64.mul (local.get $x) (f64.const 2)))
      (local.set $y (f64.mul (local.get $y) (f64.const 2)))
      (local.set $px (i32.shl (local.get $px) (i32.const 1)))
      (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
      (br_if $oct_loop (i32.lt_s (local.get $oct) (i32.const 3)))
    )

    ;; norm = 1 + 0.5 + 0.25 = 1.75; clampUnit
    (local.set $fbm (f64.max (f64.const -1) (f64.min (f64.const 1) (f64.div (local.get $sum) (f64.const 1.75)))))
    (f64.add (local.get $fbm)
      (f64.mul
        (call $dcos_medium
          (f64.add (f64.mul (local.get $uAbs) (f64.const 6.283185307179586)) (local.get $bandPhase)))
        (local.get $bandAmp)))
  )

  ;; ---- Quicksort over samples[lo..hi] (finite f64s, addr = 4112 + idx*8) ----

  (func $qsort_samples (param $loIn i32) (param $hiIn i32)
    (local $lo i32)
    (local $hi i32)
    (local $i i32)
    (local $j i32)
    (local $pivot f64)
    (local $tmp f64)
    (local $ai i32)
    (local $aj i32)
    (local.set $lo (local.get $loIn))
    (local.set $hi (local.get $hiIn))
    (loop $tail
      (if (i32.ge_s (local.get $lo) (local.get $hi))
        (then (return))
      )
      (local.set $pivot
        (f64.load offset=4112 (i32.shl (i32.shr_s (i32.add (local.get $lo) (local.get $hi)) (i32.const 1)) (i32.const 3))))
      (local.set $i (local.get $lo))
      (local.set $j (local.get $hi))
      (block $part_done
        (loop $part_loop
          (loop $scan_i
            (if (f64.lt (f64.load offset=4112 (i32.shl (local.get $i) (i32.const 3))) (local.get $pivot))
              (then
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $scan_i)
              )
            )
          )
          (loop $scan_j
            (if (f64.gt (f64.load offset=4112 (i32.shl (local.get $j) (i32.const 3))) (local.get $pivot))
              (then
                (local.set $j (i32.sub (local.get $j) (i32.const 1)))
                (br $scan_j)
              )
            )
          )
          (br_if $part_done (i32.gt_s (local.get $i) (local.get $j)))
          (local.set $ai (i32.shl (local.get $i) (i32.const 3)))
          (local.set $aj (i32.shl (local.get $j) (i32.const 3)))
          (local.set $tmp (f64.load offset=4112 (local.get $ai)))
          (f64.store offset=4112 (local.get $ai) (f64.load offset=4112 (local.get $aj)))
          (f64.store offset=4112 (local.get $aj) (local.get $tmp))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (local.set $j (i32.sub (local.get $j) (i32.const 1)))
          (br_if $part_loop (i32.le_s (local.get $i) (local.get $j)))
        )
      )
      (if (i32.lt_s (i32.sub (local.get $j) (local.get $lo)) (i32.sub (local.get $hi) (local.get $i)))
        (then
          (if (i32.lt_s (local.get $lo) (local.get $j))
            (then (call $qsort_samples (local.get $lo) (local.get $j)))
          )
          (if (i32.lt_s (local.get $i) (local.get $hi))
            (then
              (local.set $lo (local.get $i))
              (br $tail)
            )
          )
        )
        (else
          (if (i32.lt_s (local.get $i) (local.get $hi))
            (then (call $qsort_samples (local.get $i) (local.get $hi)))
          )
          (if (i32.lt_s (local.get $lo) (local.get $j))
            (then
              (local.set $hi (local.get $j))
              (br $tail)
            )
          )
        )
      )
    )
  )

  (func (export "calibrate_sea_offset")
    (param $oceanFraction f64) (param $calSeed i32) (param $periodS i32)
    (param $skew f64) (param $bandPhase f64) (param $bandAmp f64)
    (result f64)
    (local $hCal i32)
    (local $j i32)
    (local $i i32)
    (local $k i32)
    (local $h i32)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $pos f64)
    (local $lo i32)
    (local $hi i32)
    (local $frac f64)
    (local $sLo f64)
    (local $sHi f64)

    (local.set $hCal (call $hash_seed (local.get $calSeed)))
    (local.set $k (i32.const 0))
    (local.set $j (i32.const 0))
    (loop $loop_j
      (local.set $i (i32.const 0))
      (loop $loop_i
        (local.set $h (call $hash_y (call $hash_lane (local.get $hCal) (local.get $i)) (local.get $j)))
        (local.set $sNorm
          (f64.div
            (f64.add (f64.convert_i32_s (local.get $i))
              (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0xffff))) (f64.const 0.0000152587890625)))
            (f64.const 64)))
        (local.set $uNorm
          (f64.add (f64.const -0.8)
            (f64.div
              (f64.mul
                (f64.add (f64.convert_i32_s (local.get $j))
                  (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 16))) (f64.const 0.0000152587890625)))
                (f64.const 1.6))
              (f64.const 17))))
        (f64.store offset=4112 (i32.shl (local.get $k) (i32.const 3))
          (call $eval_builder_raw_core
            (local.get $periodS) (local.get $skew) (local.get $bandPhase) (local.get $bandAmp)
            (local.get $sNorm) (local.get $uNorm)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $loop_i (i32.lt_s (local.get $i) (i32.const 64)))
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $loop_j (i32.lt_s (local.get $j) (i32.const 17)))
    )

    (call $qsort_samples (i32.const 0) (i32.const 1087))

    (if (f64.le (local.get $oceanFraction) (f64.const 0))
      (then (return (f64.sub (f64.load offset=4112 (i32.const 0)) (f64.const 0.6))))
    )
    (if (f64.ge (local.get $oceanFraction) (f64.const 1))
      (then (return (f64.add (f64.load offset=4112 (i32.const 8696)) (f64.const 0.6))))
    )
    (local.set $pos (f64.mul (local.get $oceanFraction) (f64.const 1087)))
    (local.set $lo (i32.trunc_sat_f64_s (f64.floor (local.get $pos))))
    (local.set $hi (i32.add (local.get $lo) (i32.const 1)))
    (if (i32.gt_s (local.get $hi) (i32.const 1087))
      (then (local.set $hi (i32.const 1087)))
    )
    (local.set $frac (f64.sub (local.get $pos) (f64.convert_i32_s (local.get $lo))))
    (local.set $sLo (f64.load offset=4112 (i32.shl (local.get $lo) (i32.const 3))))
    (local.set $sHi (f64.load offset=4112 (i32.shl (local.get $hi) (i32.const 3))))
    (f64.add
      (f64.mul (local.get $sLo) (f64.sub (f64.const 1) (local.get $frac)))
      (f64.mul (local.get $sHi) (local.get $frac)))
  )

  ;; ---- sampleProvinceInto / sampleProvinceBatch ----

  (func $is_finite_f64 (param $x f64) (result i32)
    (i64.lt_u
      (i64.and (i64.reinterpret_f64 (local.get $x)) (i64.const 0x7ff0000000000000))
      (i64.const 0x7ff0000000000000))
  )

  (func $floor_mod_1 (param $a f64) (result f64)
    (local $r f64)
    (local $w f64)
    (local.set $r (f64.sub (local.get $a) (f64.trunc (local.get $a))))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $w (f64.add (local.get $r) (f64.const 1)))
        (return (select (f64.const 0) (local.get $w) (f64.ge (local.get $w) (f64.const 1))))
      )
    )
    (local.get $r)
  )

  (func $pick_style_idx (param $cdfLen i32) (param $u f64) (result i32)
    (local $n1 i32)
    (local $i i32)
    (local.set $n1 (i32.sub (local.get $cdfLen) (i32.const 1)))
    (local.set $i (i32.const 0))
    (block $found
      (loop $scan
        (br_if $found (i32.ge_s (local.get $i) (local.get $n1)))
        (if (f64.lt (local.get $u) (f64.load offset=12816 (i32.shl (local.get $i) (i32.const 3))))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $scan)
      )
    )
    (local.get $n1)
  )

  (func $sample_province_core
    (param $hSeed i32) (param $periodS i32) (param $cdfLen i32) (param $maxStyleIdx i32)
    (param $sNorm f64) (param $uNorm f64)
    (local $safeS f64)
    (local $safeU f64)
    (local $sWrap f64)
    (local $xP f64)
    (local $rawYP f64)
    (local $yP f64)
    (local $ix i32)
    (local $iy i32)
    (local $dy i32)
    (local $dx i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $h i32)
    (local $pxy v128)
    (local $cxy v128)
    (local $hxy v128)
    (local $sxy v128)
    (local $ddxy v128)
    (local $sq v128)
    (local $d2 f64)
    (local $d2Min f64)
    (local $bestK i32)
    (local $k i32)
    (local $k4 i32)
    (local $dMin f64)
    (local $d2Max f64)
    (local $sumW f64)
    (local $count i32)
    (local $domIdx i32)
    (local $i i32)
    (local $diff f64)
    (local $t f64)
    (local $w f64)
    (local $stIdx i32)
    (local $invSumW f64)
    (local $nw f64)
    (local $var v128)

    (local.set $safeS (select (local.get $sNorm) (f64.const 0) (call $is_finite_f64 (local.get $sNorm))))
    (local.set $safeU (select (local.get $uNorm) (f64.const 0) (call $is_finite_f64 (local.get $uNorm))))
    (if (i32.and (f64.ge (local.get $safeS) (f64.const 0)) (f64.lt (local.get $safeS) (f64.const 1)))
      (then (local.set $sWrap (local.get $safeS)))
      (else (local.set $sWrap (call $floor_mod_1 (local.get $safeS))))
    )
    (local.set $xP (f64.mul (local.get $sWrap) (f64.convert_i32_s (local.get $periodS))))
    (if (i32.eqz (i32.and (f64.ge (local.get $xP) (f64.const 0)) (f64.lt (local.get $xP) (f64.convert_i32_s (local.get $periodS)))))
      (then (local.set $xP (f64.const 0)))
    )
    (local.set $rawYP (f64.mul (local.get $safeU) (f64.const 2)))
    (local.set $yP
      (select
        (f64.max (f64.const -1e9) (f64.min (f64.const 1e9) (local.get $rawYP)))
        (f64.const 0)
        (f64.eq (local.get $rawYP) (local.get $rawYP))))
    (local.set $ix (i32.trunc_sat_f64_s (f64.floor (local.get $xP))))
    (local.set $iy (i32.trunc_sat_f64_s (f64.floor (local.get $yP))))

    (local.set $pxy (f64x2.replace_lane 1 (f64x2.splat (local.get $xP)) (local.get $yP)))
    (local.set $d2Min (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (local.set $dy (i32.const -1))
    (loop $loop_dy
      (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
      (local.set $dx (i32.const -1))
      (loop $loop_dx
        (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
        (local.set $wx (local.get $cx))
        (if (i32.lt_s (local.get $wx) (i32.const 0))
          (then (local.set $wx (i32.add (local.get $wx) (local.get $periodS))))
          (else
            (if (i32.ge_s (local.get $wx) (local.get $periodS))
              (then (local.set $wx (i32.sub (local.get $wx) (local.get $periodS))))
            )
          )
        )
        (local.set $h (call $hash_y (call $hash_lane (local.get $hSeed) (local.get $wx)) (local.get $cy)))
        (local.set $cxy
          (f64x2.convert_low_i32x4_s
            (i32x4.replace_lane 1 (i32x4.splat (local.get $cx)) (local.get $cy))))
        (local.set $hxy
          (f64x2.convert_low_i32x4_u
            (i32x4.replace_lane 1
              (i32x4.splat (i32.and (local.get $h) (i32.const 0x3ff)))
              (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 0x3ff)))))
        (local.set $sxy
          (f64x2.add (f64x2.add (local.get $cxy) (f64x2.splat (f64.const 0.25)))
            (f64x2.mul (local.get $hxy) (f64x2.splat (f64.const 0.00048828125)))))
        (local.set $ddxy (f64x2.sub (local.get $pxy) (local.get $sxy)))
        (local.set $sq (f64x2.mul (local.get $ddxy) (local.get $ddxy)))
        (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))))

        (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
        (f64.store offset=14352 (i32.shl (local.get $k) (i32.const 3)) (local.get $d2))
        (i32.store offset=14424 (local.get $k4) (local.get $h))
        (i32.store offset=14460 (local.get $k4) (local.get $wx))
        (i32.store offset=14496 (local.get $k4) (local.get $cy))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k))
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
        (br_if $loop_dx (i32.le_s (local.get $dx) (i32.const 1)))
      )
      (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
      (br_if $loop_dy (i32.le_s (local.get $dy) (i32.const 1)))
    )

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $d2Max (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $d2Max) (local.get $d2Max)))
    (local.set $sumW (f64.const 0))
    (local.set $count (i32.const 0))
    (local.set $domIdx (i32.const 0))

    (local.set $i (i32.const 0))
    (loop $blend_loop
      (local.set $d2 (f64.load offset=14352 (i32.shl (local.get $i) (i32.const 3))))
      (if (f64.lt (local.get $d2) (local.get $d2Max))
        (then
          (local.set $diff
            (f64.sub
              (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK)))
              (local.get $dMin)))
          (if (f64.lt (local.get $diff) (f64.const 0.18))
            (then
              (local.set $t (f64.sub (f64.const 1) (f64.mul (local.get $diff) (f64.div (f64.const 1) (f64.const 0.18)))))
              (local.set $w
                (f64.mul (f64.mul (local.get $t) (local.get $t))
                  (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))))
              (local.set $h (i32.load offset=14424 (i32.shl (local.get $i) (i32.const 2))))
              (local.set $stIdx
                (call $pick_style_idx (local.get $cdfLen)
                  (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
              (if (i32.gt_s (local.get $stIdx) (local.get $maxStyleIdx))
                (then (local.set $stIdx (local.get $maxStyleIdx)))
              )
              (if (i32.eq (local.get $i) (local.get $bestK))
                (then (local.set $domIdx (local.get $stIdx)))
              )
              (f64.store offset=14536 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
              (i32.store offset=14624 (i32.shl (local.get $count) (i32.const 2)) (local.get $stIdx))
              (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
              (local.set $count (i32.add (local.get $count) (i32.const 1)))
            )
          )
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $blend_loop (i32.lt_s (local.get $i) (i32.const 9)))
    )

    (if (i32.or (i32.eqz (i32.and (f64.gt (local.get $sumW) (f64.const 0)) (call $is_finite_f64 (local.get $sumW)))) (i32.eqz (local.get $count)))
      (then
        (i32.store offset=14660 (i32.const 0) (i32.const 0))
        (i32.store offset=14664 (i32.const 0) (i32.const 0))
        (i32.store offset=14668 (i32.const 0) (i32.const 0))
        (f64.store offset=14608 (i32.const 0) (f64.const 0))
        (f64.store offset=14616 (i32.const 0) (f64.const 0))
        (i32.store offset=14672 (i32.const 0) (i32.const 0))
        (return)
      )
    )

    (local.set $invSumW (f64.div (f64.const 1) (local.get $sumW)))
    (local.set $var (f64x2.splat (f64.const 0)))
    (local.set $i (i32.const 0))
    (loop $norm_loop
      (local.set $nw
        (f64.mul (f64.load offset=14536 (i32.shl (local.get $i) (i32.const 3))) (local.get $invSumW)))
      (f64.store offset=14536 (i32.shl (local.get $i) (i32.const 3)) (local.get $nw))
      (local.set $stIdx (i32.shl (i32.load offset=14624 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
      (local.set $var
        (f64x2.add (local.get $var)
          (f64x2.mul (f64x2.splat (local.get $nw))
            (f64x2.replace_lane 1
              (f64x2.splat (f64.load offset=13328 (local.get $stIdx)))
              (f64.load offset=13840 (local.get $stIdx))))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $norm_loop (i32.lt_s (local.get $i) (local.get $count)))
    )

    (i32.store offset=14660 (i32.const 0) (local.get $domIdx))
    (i32.store offset=14664 (i32.const 0) (i32.load offset=14460 (i32.shl (local.get $bestK) (i32.const 2))))
    (i32.store offset=14668 (i32.const 0) (i32.load offset=14496 (i32.shl (local.get $bestK) (i32.const 2))))
    (v128.store offset=14608 (i32.const 0) (local.get $var))
    (i32.store offset=14672 (i32.const 0) (local.get $count))
  )

  (func (export "sample_province_scalar")
    (param $pSeed i32) (param $periodS i32) (param $cdfLen i32) (param $maxStyleIdx i32)
    (param $sNorm f64) (param $uNorm f64) (result i32)
    (call $sample_province_core
      (call $hash_seed (local.get $pSeed))
      (local.get $periodS) (local.get $cdfLen) (local.get $maxStyleIdx)
      (local.get $sNorm) (local.get $uNorm))
    (i32.load offset=14672 (i32.const 0))
  )

  (func (export "sample_province_batch")
    (param $pSeed i32) (param $periodS i32) (param $cdfLen i32) (param $maxStyleIdx i32)
    (param $count i32)
    (local $hSeed i32)
    (local $k i32)
    (local $k4 i32)
    (local $k8 i32)
    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return))
    )
    (local.set $hSeed (call $hash_seed (local.get $pSeed)))
    (local.set $k (i32.const 0))
    (loop $batch_loop
      (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
      (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
      (call $sample_province_core
        (local.get $hSeed)
        (local.get $periodS) (local.get $cdfLen) (local.get $maxStyleIdx)
        (f64.load offset=16384 (local.get $k8))
        (f64.load offset=24576 (local.get $k8)))
      (i32.store offset=32768 (local.get $k4) (i32.load offset=14660 (i32.const 0)))
      (i32.store offset=36864 (local.get $k4) (i32.load offset=14664 (i32.const 0)))
      (i32.store offset=40960 (local.get $k4) (i32.load offset=14668 (i32.const 0)))
      (f64.store offset=45056 (local.get $k8) (f64.load offset=14608 (i32.const 0)))
      (f64.store offset=53248 (local.get $k8) (f64.load offset=14616 (i32.const 0)))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $batch_loop (i32.lt_s (local.get $k) (local.get $count)))
    )
  )
)
