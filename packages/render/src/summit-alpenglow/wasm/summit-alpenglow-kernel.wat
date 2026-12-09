;; Zero-import high-summit placement, Option B window exclusion, 32-bit coordinate hashing,
;; 5-point crest prominence evaluation, closest-summit eviction, and warm-frame packing kernel
;; for `render/summit-alpenglow` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63         cfgI32[16]      : [0]=cellsAround, [1]=camCellS, [2]=camCellU, [3]=seedLo,
;;                                   [4]=maxSummits, [5]=pairs
;;   64..255       cfgF64[24]      : [0]=cellM, [1]=circM, [2]=halfWidthLimit, [3]=camS, [4]=camU,
;;                                   [5]=minRange2, [6]=maxRange2, [7]=snapStep, [8]=minElevM
;;   256..639      sumWorldS[48]   (f64)
;;   640..1023     sumWorldU[48]   (f64)
;;   1024..1407    sumDist2[48]    (f64)
;;   1408..3711    sumProps[48*6]  (f64, 48 B stride: summitH, halfHeightM, halfWidthM, prominence01, phase01, crimsonBias)
;;   3712..3775    uniforms[16]    (f32)
;;   3776..6079    instances[48*12](f32, 48 B stride)
;;   6144..11263   candBaseS[640]  (f64)
;;   11264..16383  candBaseU[640]  (f64)
;;   16384..21503  candHalfW[640]  (f64)
;;   21504..24063  candH0[640]     (i32 / u32)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (f64.const 0.0)))
    )
    (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (local.get $v)))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $lo)))
    )
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (f64.min (local.get $v) (local.get $hi))
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $wrapDeltaS (param $targetS f64) (param $originS f64) (param $circM f64) (result f64)
    (local $d f64)
    (local.set $d (call $floorMod (f64.sub (local.get $targetS) (local.get $originS)) (local.get $circM)))
    (if (f64.gt (local.get $d) (f64.mul (local.get $circM) (f64.const 0.5)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
    )
    (local.get $d)
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $span f64)
    (local $t f64)
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $e0)))
        (i32.or (i32.eqz (call $isFinite (local.get $e1))) (i32.eqz (call $isFinite (local.get $x)))))
      (then (return (f64.const 0.0)))
    )
    (local.set $span (f64.sub (local.get $e1) (local.get $e0)))
    (if (i32.eqz (f64.gt (local.get $span) (f64.const 0.0)))
      (then
        (return
          (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $e1))))
      )
    )
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (local.get $span))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $hashU32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const -1640531535))
          (i32.mul (local.get $b) (i32.const -2048144777)))
        (i32.mul (local.get $c) (i32.const -1028477379))))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x7feb352d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const -2073254261)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $mixHashU32 (param $h i32) (param $salt i32) (result i32)
    (local $x i32)
    (local.set $x
      (i32.xor (local.get $h) (i32.mul (local.get $salt) (i32.const -1640531535))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const -2073254261)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 0x1p-24))
  )

  (func $isWindowStrip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairsF)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isInWindow (param $circM f64) (param $pairs i32) (param $worldS f64) (param $halfW f64) (result i32)
    (local $pairsF f64)
    (local $sNorm f64)
    (local $marginNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (call $floorMod (f64.div (local.get $worldS) (local.get $circM)) (f64.const 1.0)))
    (local.set $marginNorm
      (f64.add
        (f64.div (f64.max (f64.const 0.0) (local.get $halfW)) (local.get $circM))
        (f64.div (f64.const 0.015) (f64.mul (f64.const 2.0) (local.get $pairsF)))))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm))
      (then (return (i32.const 1)))
    )
    (if (call $isWindowStrip (local.get $pairsF) (f64.sub (local.get $sNorm) (local.get $marginNorm)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (f64.add (local.get $sNorm) (local.get $marginNorm)))
  )

  ;; Scans concentric shells `1..12` (`max 624` candidate cells) and stores surviving pre-probe candidates
  ;; into candBaseS/candBaseU/candHalfW/candH0. Returns candidate count `[0, 640]`.
  (func (export "prepSummitCells") (result i32)
    (local $cellsAround i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $seedLo i32)
    (local $pairs i32)
    (local $cellM f64)
    (local $circM f64)
    (local $cellsAroundF f64)
    (local $halfWidthLimit f64)
    (local $camS f64)
    (local $camU f64)
    (local $minRange2 f64)
    (local $maxRange2 f64)
    (local $shell i32)
    (local $duIdx i32)
    (local $dsIdx i32)
    (local $absDs i32)
    (local $absDu i32)
    (local $gS i32)
    (local $gU i32)
    (local $h0 i32)
    (local $jitterS f64)
    (local $jitterU f64)
    (local $baseS f64)
    (local $baseU f64)
    (local $ds0 f64)
    (local $du0 f64)
    (local $d20 f64)
    (local $haloHalfW f64)
    (local $candCount i32)
    (local $fOff i32)
    (local $iOff i32)

    (local.set $cellsAround (i32.load offset=0 (i32.const 0)))
    (local.set $camCellS (i32.load offset=4 (i32.const 0)))
    (local.set $camCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $pairs (i32.load offset=20 (i32.const 0)))

    (local.set $cellM (f64.load offset=64 (i32.const 0)))
    (local.set $circM (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidthLimit (f64.load offset=80 (i32.const 0)))
    (local.set $camS (f64.load offset=88 (i32.const 0)))
    (local.set $camU (f64.load offset=96 (i32.const 0)))
    (local.set $minRange2 (f64.load offset=104 (i32.const 0)))
    (local.set $maxRange2 (f64.load offset=112 (i32.const 0)))

    (if (i32.le_s (local.get $cellsAround) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $cellM))) (f64.le (local.get $cellM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )

    (local.set $cellsAroundF (f64.convert_i32_s (local.get $cellsAround)))
    (local.set $candCount (i32.const 0))
    (local.set $shell (i32.const 1))

    (loop $shellLoop
      (local.set $duIdx (i32.sub (i32.const 0) (local.get $shell)))
      (loop $duLoop
        (local.set $absDu (select (i32.sub (i32.const 0) (local.get $duIdx)) (local.get $duIdx) (i32.lt_s (local.get $duIdx) (i32.const 0))))
        (local.set $dsIdx (i32.sub (i32.const 0) (local.get $shell)))
        (loop $dsLoop
          (block $nextCell
            (local.set $absDs (select (i32.sub (i32.const 0) (local.get $dsIdx)) (local.get $dsIdx) (i32.lt_s (local.get $dsIdx) (i32.const 0))))
            (if (i32.and (i32.ne (local.get $absDs) (local.get $shell)) (i32.ne (local.get $absDu) (local.get $shell)))
              (then (br $nextCell))
            )
            (if (i32.ge_s (local.get $candCount) (i32.const 640))
              (then (br $nextCell))
            )

            (local.set $gS
              (i32.trunc_f64_s
                (call $floorMod (f64.convert_i32_s (i32.add (local.get $camCellS) (local.get $dsIdx))) (local.get $cellsAroundF))))
            (local.set $gU (i32.add (local.get $camCellU) (local.get $duIdx)))

            (local.set $h0
              (call $hashU32
                (local.get $gS)
                (local.get $gU)
                (i32.xor (local.get $seedLo) (i32.const 0x414c5045))))
            (local.set $jitterS
              (f64.mul
                (f64.mul (f64.sub (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 17))) (f64.const 0.5)) (f64.const 0.4))
                (local.get $cellM)))
            (local.set $jitterU
              (f64.mul
                (f64.mul (f64.sub (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 31))) (f64.const 0.5)) (f64.const 0.4))
                (local.get $cellM)))

            (local.set $baseS
              (call $floorMod
                (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gS)) (f64.const 0.5)) (local.get $cellM)) (local.get $jitterS))
                (local.get $circM)))
            (local.set $baseU
              (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (local.get $cellM)) (local.get $jitterU)))

            (if (f64.gt (f64.abs (local.get $baseU)) (local.get $halfWidthLimit))
              (then (br $nextCell))
            )

            (local.set $ds0 (call $wrapDeltaS (local.get $baseS) (local.get $camS) (local.get $circM)))
            (local.set $du0 (f64.sub (local.get $baseU) (local.get $camU)))
            (local.set $d20 (f64.add (f64.mul (local.get $ds0) (local.get $ds0)) (f64.mul (local.get $du0) (local.get $du0))))
            (if (i32.or (f64.lt (local.get $d20) (local.get $minRange2)) (f64.gt (local.get $d20) (local.get $maxRange2)))
              (then (br $nextCell))
            )

            (local.set $haloHalfW
              (f64.add (f64.const 105.0)
                (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 53))) (f64.const 115.0))))

            (if (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $baseS) (local.get $haloHalfW))
              (then (br $nextCell))
            )

            (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
            (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
            (f64.store offset=6144 (local.get $fOff) (local.get $baseS))
            (f64.store offset=11264 (local.get $fOff) (local.get $baseU))
            (f64.store offset=16384 (local.get $fOff) (local.get $haloHalfW))
            (i32.store offset=21504 (local.get $iOff) (local.get $h0))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )
          (local.set $dsIdx (i32.add (local.get $dsIdx) (i32.const 1)))
          (br_if $dsLoop (i32.le_s (local.get $dsIdx) (local.get $shell)))
        )
        (local.set $duIdx (i32.add (local.get $duIdx) (i32.const 1)))
        (br_if $duLoop (i32.le_s (local.get $duIdx) (local.get $shell)))
      )
      (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
      (br_if $shellLoop (i32.le_s (local.get $shell) (i32.const 12)))
    )

    (local.get $candCount)
  )

  ;; Evaluates a 5-point crest cross check for candidate `$candIdx`, enforces Option B exclusion +
  ;; range + closest-summit eviction up to `maxSummits`, and returns updated summit count.
  (func (export "evalSummitCell")
    (param $candIdx i32)
    (param $hC f64)
    (param $hSp f64)
    (param $hSm f64)
    (param $hUp f64)
    (param $hUm f64)
    (param $count i32)
    (result i32)

    (local $maxSummits i32)
    (local $pairs i32)
    (local $circM f64)
    (local $camS f64)
    (local $camU f64)
    (local $minRange2 f64)
    (local $maxRange2 f64)
    (local $snapStep f64)
    (local $minElevM f64)
    (local $fOff i32)
    (local $iOff i32)
    (local $baseS f64)
    (local $baseU f64)
    (local $haloHalfW f64)
    (local $h0 i32)
    (local $bestH f64)
    (local $bestS f64)
    (local $bestU f64)
    (local $minN f64)
    (local $prominence f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $prominence01 f64)
    (local $halfHeightM f64)
    (local $phase01 f64)
    (local $crimsonBias f64)
    (local $slot i32)
    (local $worstIdx i32)
    (local $worstD2 f64)
    (local $i i32)
    (local $d2i f64)
    (local $pOff i32)

    (local.set $maxSummits (i32.load offset=16 (i32.const 0)))
    (if (i32.le_s (local.get $maxSummits) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $maxSummits) (i32.const 48))
      (then (local.set $maxSummits (i32.const 48)))
    )
    (if (i32.lt_s (local.get $count) (i32.const 0))
      (then (local.set $count (i32.const 0)))
    )
    (if (i32.gt_s (local.get $count) (local.get $maxSummits))
      (then (local.set $count (local.get $maxSummits)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 640)))
      (then (return (local.get $count)))
    )

    (local.set $pairs (i32.load offset=20 (i32.const 0)))
    (local.set $circM (f64.load offset=72 (i32.const 0)))
    (local.set $camS (f64.load offset=88 (i32.const 0)))
    (local.set $camU (f64.load offset=96 (i32.const 0)))
    (local.set $minRange2 (f64.load offset=104 (i32.const 0)))
    (local.set $maxRange2 (f64.load offset=112 (i32.const 0)))
    (local.set $snapStep (f64.load offset=120 (i32.const 0)))
    (local.set $minElevM (f64.load offset=128 (i32.const 0)))

    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (local.get $count)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (local.get $count)))
    )

    (if (i32.eqz (call $isFinite (local.get $hC))) (then (local.set $hC (f64.const 0.0))))
    (if (i32.eqz (call $isFinite (local.get $hSp))) (then (local.set $hSp (f64.const 0.0))))
    (if (i32.eqz (call $isFinite (local.get $hSm))) (then (local.set $hSm (f64.const 0.0))))
    (if (i32.eqz (call $isFinite (local.get $hUp))) (then (local.set $hUp (f64.const 0.0))))
    (if (i32.eqz (call $isFinite (local.get $hUm))) (then (local.set $hUm (f64.const 0.0))))

    (local.set $fOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $iOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $baseS (f64.load offset=6144 (local.get $fOff)))
    (local.set $baseU (f64.load offset=11264 (local.get $fOff)))
    (local.set $haloHalfW (f64.load offset=16384 (local.get $fOff)))
    (local.set $h0 (i32.load offset=21504 (local.get $iOff)))

    (local.set $bestH (local.get $hC))
    (local.set $bestS (local.get $baseS))
    (local.set $bestU (local.get $baseU))

    (if (f64.gt (local.get $hSp) (local.get $bestH))
      (then
        (local.set $bestH (local.get $hSp))
        (local.set $bestS (call $floorMod (f64.add (local.get $baseS) (local.get $snapStep)) (local.get $circM)))
        (local.set $bestU (local.get $baseU))
      )
    )
    (if (f64.gt (local.get $hSm) (local.get $bestH))
      (then
        (local.set $bestH (local.get $hSm))
        (local.set $bestS (call $floorMod (f64.sub (local.get $baseS) (local.get $snapStep)) (local.get $circM)))
        (local.set $bestU (local.get $baseU))
      )
    )
    (if (f64.gt (local.get $hUp) (local.get $bestH))
      (then
        (local.set $bestH (local.get $hUp))
        (local.set $bestS (local.get $baseS))
        (local.set $bestU (f64.add (local.get $baseU) (local.get $snapStep)))
      )
    )
    (if (f64.gt (local.get $hUm) (local.get $bestH))
      (then
        (local.set $bestH (local.get $hUm))
        (local.set $bestS (local.get $baseS))
        (local.set $bestU (f64.sub (local.get $baseU) (local.get $snapStep)))
      )
    )

    (if (f64.lt (local.get $bestH) (local.get $minElevM))
      (then (return (local.get $count)))
    )

    (local.set $minN
      (f64.min (local.get $hC)
        (f64.min (local.get $hSp)
          (f64.min (local.get $hSm) (f64.min (local.get $hUp) (local.get $hUm))))))
    (local.set $prominence (f64.sub (local.get $bestH) (local.get $minN)))
    (if (f64.lt (local.get $prominence) (f64.const 10.0))
      (then (return (local.get $count)))
    )

    (if (call $isInWindow (local.get $circM) (local.get $pairs) (local.get $bestS) (local.get $haloHalfW))
      (then (return (local.get $count)))
    )

    (local.set $ds (call $wrapDeltaS (local.get $bestS) (local.get $camS) (local.get $circM)))
    (local.set $du (f64.sub (local.get $bestU) (local.get $camU)))
    (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
    (if (i32.or (f64.lt (local.get $dist2) (local.get $minRange2)) (f64.gt (local.get $dist2) (local.get $maxRange2)))
      (then (return (local.get $count)))
    )

    (local.set $prominence01
      (call $clamp01
        (f64.add
          (f64.div (f64.sub (local.get $prominence) (f64.const 10.0)) (f64.const 140.0))
          (f64.div (f64.sub (local.get $bestH) (f64.const 340.0)) (f64.const 900.0)))))
    (local.set $halfHeightM
      (call $clamp
        (f64.add
          (f64.add (f64.const 65.0) (f64.mul (local.get $prominence) (f64.const 0.45)))
          (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 79))) (f64.const 55.0)))
        (f64.const 65.0)
        (f64.const 195.0)))
    (local.set $phase01 (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 107))))
    (local.set $crimsonBias
      (call $clamp01
        (f64.add (f64.const 0.25)
          (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 139))) (f64.const 0.65)))))

    (local.set $slot (local.get $count))
    (if (i32.lt_s (local.get $count) (local.get $maxSummits))
      (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
      (else
        (local.set $worstIdx (i32.const -1))
        (local.set $worstD2 (local.get $dist2))
        (local.set $i (i32.const 0))
        (loop $evict
          (local.set $d2i (f64.load offset=1024 (i32.shl (local.get $i) (i32.const 3))))
          (if (f64.gt (local.get $d2i) (local.get $worstD2))
            (then
              (local.set $worstD2 (local.get $d2i))
              (local.set $worstIdx (local.get $i))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br_if $evict (i32.lt_s (local.get $i) (local.get $maxSummits)))
        )
        (if (i32.lt_s (local.get $worstIdx) (i32.const 0))
          (then (return (local.get $count)))
        )
        (local.set $slot (local.get $worstIdx))
      )
    )

    (local.set $fOff (i32.shl (local.get $slot) (i32.const 3)))
    (f64.store offset=256 (local.get $fOff) (local.get $bestS))
    (f64.store offset=640 (local.get $fOff) (local.get $bestU))
    (f64.store offset=1024 (local.get $fOff) (local.get $dist2))

    (local.set $pOff (i32.mul (local.get $slot) (i32.const 48)))
    (f64.store offset=1408 (local.get $pOff) (local.get $bestH))
    (f64.store offset=1416 (local.get $pOff) (local.get $halfHeightM))
    (f64.store offset=1424 (local.get $pOff) (local.get $haloHalfW))
    (f64.store offset=1432 (local.get $pOff) (local.get $prominence01))
    (f64.store offset=1440 (local.get $pOff) (local.get $phase01))
    (f64.store offset=1448 (local.get $pOff) (local.get $crimsonBias))

    (local.get $count)
  )

  ;; Packs all cached summits relative to the live camera into the storage `instances` array (48 B stride).
  (func (export "packSummitHalos")
    (param $summitCount i32)
    (param $camS f64)
    (param $camU f64)
    (param $circM f64)
    (param $maxRangeM f64)
    (result i32)

    (local $i i32)
    (local $fOff i32)
    (local $pOff i32)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $ax f64)
    (local $ay f64)
    (local $hi f64)
    (local $distM f64)
    (local $nearFade f64)
    (local $farFade f64)
    (local $distFade f64)

    (if (i32.le_s (local.get $summitCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $summitCount) (i32.const 48))
      (then (local.set $summitCount (i32.const 48)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $maxRangeM))) (f64.le (local.get $maxRangeM) (f64.const 0.0)))
      (then (local.set $maxRangeM (f64.const 1440.0)))
    )

    (local.set $halfC (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $i (i32.const 0))

    (loop $pack
      (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
      (local.set $ds (call $floorMod (f64.sub (f64.load offset=256 (local.get $fOff)) (local.get $camS)) (local.get $circM)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
      )
      (local.set $du (f64.sub (f64.load offset=640 (local.get $fOff)) (local.get $camU)))

      (local.set $ax (f64.abs (local.get $ds)))
      (local.set $ay (f64.abs (local.get $du)))
      (local.set $hi (f64.max (local.get $ax) (local.get $ay)))
      (if (f64.gt (local.get $hi) (f64.const 1e150))
        (then
          (local.set $ax (f64.div (local.get $ds) (local.get $hi)))
          (local.set $ay (f64.div (local.get $du) (local.get $hi)))
          (local.set $distM
            (f64.mul (local.get $hi) (f64.sqrt (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay))))))
        )
        (else
          (local.set $distM
            (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
        )
      )

      (local.set $nearFade (call $smoothstep (f64.const 80.0) (f64.const 210.0) (local.get $distM)))
      (local.set $farFade
        (f64.sub (f64.const 1.0)
          (call $smoothstep (f64.mul (local.get $maxRangeM) (f64.const 0.72)) (local.get $maxRangeM) (local.get $distM))))
      (local.set $distFade (call $clamp01 (f64.mul (local.get $nearFade) (f64.max (local.get $farFade) (f64.const 0.14)))))

      (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))
      ;; anchorAndElev: (ds, du, summitH, halfHeightM)
      (f32.store offset=3776 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=3780 (local.get $pOff) (f32.demote_f64 (local.get $du)))
      (f32.store offset=3784 (local.get $pOff) (f32.demote_f64 (f64.load offset=1408 (local.get $pOff))))
      (f32.store offset=3788 (local.get $pOff) (f32.demote_f64 (f64.load offset=1416 (local.get $pOff))))
      ;; shapeAndGlow: (halfWidthM, prominence01, phase01, distFade)
      (f32.store offset=3792 (local.get $pOff) (f32.demote_f64 (f64.load offset=1424 (local.get $pOff))))
      (f32.store offset=3796 (local.get $pOff) (f32.demote_f64 (f64.load offset=1432 (local.get $pOff))))
      (f32.store offset=3800 (local.get $pOff) (f32.demote_f64 (f64.load offset=1440 (local.get $pOff))))
      (f32.store offset=3804 (local.get $pOff) (f32.demote_f64 (local.get $distFade)))
      ;; metaColor: (crimsonBias, 0, 0, 0)
      (f32.store offset=3808 (local.get $pOff) (f32.demote_f64 (f64.load offset=1448 (local.get $pOff))))
      (f32.store offset=3812 (local.get $pOff) (f32.const 0.0))
      (f32.store offset=3816 (local.get $pOff) (f32.const 0.0))
      (f32.store offset=3820 (local.get $pOff) (f32.const 0.0))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pack (i32.lt_s (local.get $i) (local.get $summitCount)))
    )

    (local.get $summitCount)
  )
)
