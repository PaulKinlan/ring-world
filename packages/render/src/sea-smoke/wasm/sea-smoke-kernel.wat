;; Zero-import Arctic fjord evaporation sea-smoke placement, concentric outward shell scanner,
;; cool-water depth band evaluator, O'Neill Option B exclusion, and warm-frame instance packer
;; for `render/sea-smoke` (#736, #3111).
;; Static 2x 64 KiB linear memory pages (131,072 bytes; fixed size, no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63          cfgI32[16]               : [0]=totalCellsS, [1]=centerCellS, [2]=centerCellU,
;;                                             [3]=seedLo, [4]=bands, [5]=gridRadius,
;;                                             [6]=maxInstances, [7]=anchorCount
;;   64..191        cfgF64[16]               : [0]=cellSizeM, [1]=circ, [2]=halfWidth,
;;                                             [3]=effectiveSpawn, [4]=biomeScale
;;   256..6399      instances[128*12]        (f32, 48 B stride)
;;   6400..10815    candCellS[1104]          (i32)
;;   10816..15231   candCellU[1104]          (i32)
;;   15232..24063   anchorAbsS[1104]         (f64, compacted in-place aIdx <= candIdx)
;;   24064..32895   anchorAbsU[1104]         (f64)
;;   32896..41727   anchorHalfWidthM[1104]   (f64)
;;   41728..81471   anchorStaticF32[1104*9]  (f32, 36 B stride: baseZ, heightM, driftDirS, driftDirU, curlFreq, intensity, phase01, depthWeight, seed01)
(module
  (memory (export "mem") 2 2)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (if (f64.eq (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.get $v)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0.0)
        (f64.const 1.0)))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (local $r f64)
    (local $w f64)
    (if (i32.or (i32.eqz (call $isFinite (local.get $a))) (i32.or (i32.eqz (call $isFinite (local.get $m))) (f64.eq (local.get $m) (f64.const 0.0))))
      (then (return (f64.div (f64.const 0.0) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $m))) (local.get $m))))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $m)))
        (if (f64.ge (local.get $w) (local.get $m))
          (then (return (f64.const 0.0)))
        )
        (return (local.get $w))
      )
    )
    (if (f64.ge (local.get $r) (local.get $m))
      (then (return (f64.sub (local.get $r) (local.get $m))))
    )
    (local.get $r)
  )

  (func $hashCell (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (local.get $salt)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 0x1p-32))
  )

  (func $isWindowStrip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairsF)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isInWindow (param $circ f64) (param $pairs i32) (param $absSM f64) (param $halfSpanM f64) (result i32)
    (local $pairsF f64)
    (local $margin f64)
    (local $sNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $margin
      (f64.add (f64.const 0.015) (f64.div (f64.max (f64.const 0.0) (local.get $halfSpanM)) (local.get $circ))))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circ)) (local.get $circ)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm))
      (then (return (i32.const 1)))
    )
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
  )

  ;; Cody-Waite PI/2 range reduction + degree-15/14 Taylor polynomial on [-PI/4, +PI/4]
  ;; storing `(cos(theta), sin(theta))` as `f32` at offsets `sOff + 8` and `sOff + 12`.
  (func $storeDriftDir (param $theta f64) (param $sOff i32)
    (local $kf f64)
    (local $q i32)
    (local $r f64)
    (local $r2 f64)
    (local $s f64)
    (local $c f64)

    (local.set $kf (f64.floor (f64.add (f64.mul (local.get $theta) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $q (i32.and (i32.trunc_f64_s (local.get $kf)) (i32.const 3)))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $theta) (f64.mul (local.get $kf) (f64.const 1.5707963267341256)))
          (f64.mul (local.get $kf) (f64.const 6.077100506303966e-11)))
        (f64.mul (local.get $kf) (f64.const 2.0222662487959506e-21))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))

    (local.set $s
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
                          (f64.const 0.0000027557319223985893)
                          (f64.mul
                            (local.get $r2)
                            (f64.add
                              (f64.const -2.505210838544172e-8)
                              (f64.mul
                                (local.get $r2)
                                (f64.add
                                  (f64.const 1.6059043836821613e-10)
                                  (f64.mul (local.get $r2) (f64.const -7.647163731819816e-13)))))))))))))))))

    (local.set $c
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
                        (f64.const 0.0000248015873015873)
                        (f64.mul
                          (local.get $r2)
                          (f64.add
                            (f64.const -2.755731922398589e-7)
                            (f64.mul
                              (local.get $r2)
                              (f64.add
                                (f64.const 2.08767569878681e-9)
                                (f64.mul (local.get $r2) (f64.const -1.1470745597729725e-11))))))))))))))))

    (if (i32.eq (local.get $q) (i32.const 0))
      (then
        (f32.store offset=41736 (local.get $sOff) (f32.demote_f64 (local.get $c)))
        (f32.store offset=41740 (local.get $sOff) (f32.demote_f64 (local.get $s)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (f32.store offset=41736 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $s))))
        (f32.store offset=41740 (local.get $sOff) (f32.demote_f64 (local.get $c)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (f32.store offset=41736 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $c))))
        (f32.store offset=41740 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $s))))
        (return)
      )
    )
    (f32.store offset=41736 (local.get $sOff) (f32.demote_f64 (local.get $s)))
    (f32.store offset=41740 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $c))))
  )

  (func $tryCell
    (param $dsCell i32)
    (param $duCell i32)
    (param $candCount i32)
    (param $totalCellsSF f64)
    (param $centerCellS i32)
    (param $centerCellU i32)
    (param $seedLo i32)
    (param $bands i32)
    (param $cellSizeM f64)
    (param $circ f64)
    (param $halfWidth f64)
    (param $effectiveSpawn f64)
    (result i32)

    (local $cellS i32)
    (local $cellU i32)
    (local $jS f64)
    (local $jU f64)
    (local $absS f64)
    (local $absU f64)
    (local $rSpan f64)
    (local $halfWidthM f64)
    (local $iOff i32)
    (local $fOff i32)

    (if (i32.ge_s (local.get $candCount) (i32.const 1104))
      (then (return (local.get $candCount)))
    )

    (local.set $cellS
      (i32.trunc_f64_s
        (call $floorMod (f64.convert_i32_s (i32.add (local.get $centerCellS) (local.get $dsCell))) (local.get $totalCellsSF))))
    (local.set $cellU (i32.add (local.get $centerCellU) (local.get $duCell)))

    (if (f64.gt (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x13a7)) (local.get $effectiveSpawn))
      (then (return (local.get $candCount)))
    )

    (local.set $jS (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x29c1)))
    (local.set $jU (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x4b1d)))

    (local.set $absS
      (call $floorMod
        (f64.mul
          (f64.add (f64.add (f64.convert_i32_s (local.get $cellS)) (f64.const 0.16)) (f64.mul (f64.const 0.68) (local.get $jS)))
          (local.get $cellSizeM))
        (local.get $circ)))
    (local.set $absU
      (f64.mul
        (f64.add (f64.add (f64.convert_i32_s (local.get $cellU)) (f64.const 0.16)) (f64.mul (f64.const 0.68) (local.get $jU)))
        (local.get $cellSizeM)))
    (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth))
      (then (return (local.get $candCount)))
    )

    (local.set $rSpan (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x62f3)))
    (local.set $halfWidthM (f64.add (f64.const 12.0) (f64.mul (local.get $rSpan) (f64.const 16.0))))

    (if (i32.gt_s (local.get $bands) (i32.const 0))
      (then
        (if (call $isInWindow (local.get $circ) (local.get $bands) (local.get $absS) (local.get $halfWidthM))
          (then (return (local.get $candCount)))
        )
      )
    )

    (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
    (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
    (i32.store offset=6400 (local.get $iOff) (local.get $cellS))
    (i32.store offset=10816 (local.get $iOff) (local.get $cellU))
    (f64.store offset=15232 (local.get $fOff) (local.get $absS))
    (f64.store offset=24064 (local.get $fOff) (local.get $absU))
    (f64.store offset=32896 (local.get $fOff) (local.get $halfWidthM))
    (i32.add (local.get $candCount) (i32.const 1))
  )

  ;; Scans concentric square shells `0..gridRadius`, filtering spawn, band width, and Option B strips.
  (func (export "prepSeaSmokeCells") (result i32)
    (local $totalCellsS i32)
    (local $centerCellS i32)
    (local $centerCellU i32)
    (local $seedLo i32)
    (local $bands i32)
    (local $gridRadius i32)
    (local $cellSizeM f64)
    (local $circ f64)
    (local $halfWidth f64)
    (local $effectiveSpawn f64)
    (local $totalCellsSF f64)
    (local $candCount i32)
    (local $shell i32)
    (local $d i32)

    (local.set $totalCellsS (i32.load offset=0 (i32.const 0)))
    (local.set $centerCellS (i32.load offset=4 (i32.const 0)))
    (local.set $centerCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $bands (i32.load offset=16 (i32.const 0)))
    (local.set $gridRadius (i32.load offset=20 (i32.const 0)))

    (local.set $cellSizeM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidth (f64.load offset=80 (i32.const 0)))
    (local.set $effectiveSpawn (f64.load offset=88 (i32.const 0)))

    (if (i32.le_s (local.get $totalCellsS) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.le_s (local.get $gridRadius) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $gridRadius) (i32.const 16))
      (then (local.set $gridRadius (i32.const 16)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $cellSizeM))) (f64.le (local.get $cellSizeM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $halfWidth))) (i32.eqz (call $isFinite (local.get $effectiveSpawn))))
      (then (return (i32.const 0)))
    )

    (local.set $totalCellsSF (f64.convert_i32_s (local.get $totalCellsS)))
    (local.set $candCount
      (call $tryCell
        (i32.const 0) (i32.const 0) (i32.const 0)
        (local.get $totalCellsSF) (local.get $centerCellS) (local.get $centerCellU) (local.get $seedLo) (local.get $bands)
        (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn)))

    (local.set $shell (i32.const 1))
    (loop $shellLoop
      (local.set $d (i32.sub (i32.const 0) (local.get $shell)))
      (loop $rowLoop
        (local.set $candCount
          (call $tryCell
            (local.get $d) (i32.sub (i32.const 0) (local.get $shell)) (local.get $candCount)
            (local.get $totalCellsSF) (local.get $centerCellS) (local.get $centerCellU) (local.get $seedLo) (local.get $bands)
            (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn)))
        (local.set $candCount
          (call $tryCell
            (local.get $d) (local.get $shell) (local.get $candCount)
            (local.get $totalCellsSF) (local.get $centerCellS) (local.get $centerCellU) (local.get $seedLo) (local.get $bands)
            (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn)))
        (local.set $d (i32.add (local.get $d) (i32.const 1)))
        (br_if $rowLoop (i32.le_s (local.get $d) (local.get $shell)))
      )

      (local.set $d (i32.add (i32.sub (i32.const 0) (local.get $shell)) (i32.const 1)))
      (loop $colLoop
        (local.set $candCount
          (call $tryCell
            (i32.sub (i32.const 0) (local.get $shell)) (local.get $d) (local.get $candCount)
            (local.get $totalCellsSF) (local.get $centerCellS) (local.get $centerCellU) (local.get $seedLo) (local.get $bands)
            (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn)))
        (local.set $candCount
          (call $tryCell
            (local.get $shell) (local.get $d) (local.get $candCount)
            (local.get $totalCellsSF) (local.get $centerCellS) (local.get $centerCellU) (local.get $seedLo) (local.get $bands)
            (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn)))
        (local.set $d (i32.add (local.get $d) (i32.const 1)))
        (br_if $colLoop (i32.lt_s (local.get $d) (local.get $shell)))
      )

      (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
      (br_if $shellLoop (i32.le_s (local.get $shell) (local.get $gridRadius)))
    )

    (local.get $candCount)
  )

  ;; Evaluates frigid fjord water depth (`-60 <= h <= -1.5`), depth weight, and anchor properties.
  (func (export "evalSeaSmokeCell")
    (param $candIdx i32)
    (param $h f64)
    (param $anchorCount i32)
    (result i32)

    (local $seedLo i32)
    (local $biomeScale f64)
    (local $cIOff i32)
    (local $cFOff i32)
    (local $aFOff i32)
    (local $sOff i32)
    (local $cellS i32)
    (local $cellU i32)
    (local $absS f64)
    (local $absU f64)
    (local $halfWidthM f64)
    (local $rHeight f64)
    (local $rDrift f64)
    (local $rCurl f64)
    (local $rPhase f64)
    (local $rSeed f64)
    (local $shallowFade f64)
    (local $deepFade f64)
    (local $depthWeight f64)

    (if (i32.lt_s (local.get $anchorCount) (i32.const 0))
      (then (local.set $anchorCount (i32.const 0)))
    )
    (if (i32.ge_s (local.get $anchorCount) (i32.const 1104))
      (then (return (i32.const 1104)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 1104)))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.gt_s (local.get $anchorCount) (local.get $candIdx))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.eqz (call $isFinite (local.get $h)))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.or (f64.lt (local.get $h) (f64.const -60.0)) (f64.gt (local.get $h) (f64.const -1.5)))
      (then (return (local.get $anchorCount)))
    )

    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $biomeScale (f64.load offset=96 (i32.const 0)))
    (local.set $cIOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $cFOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $cellS (i32.load offset=6400 (local.get $cIOff)))
    (local.set $cellU (i32.load offset=10816 (local.get $cIOff)))
    (local.set $absS (f64.load offset=15232 (local.get $cFOff)))
    (local.set $absU (f64.load offset=24064 (local.get $cFOff)))
    (local.set $halfWidthM (f64.load offset=32896 (local.get $cFOff)))

    (local.set $rHeight (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x7e41)))
    (local.set $rDrift (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x91b9)))
    (local.set $rCurl (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0xa52d)))
    (local.set $rPhase (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0xb873)))
    (local.set $rSeed (call $hashCell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0xcd91)))

    (local.set $shallowFade (call $smoothstep (f64.const -1.5) (f64.const -6.5) (local.get $h)))
    (local.set $deepFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const -48.0) (f64.const -60.0) (local.get $h))))
    (local.set $depthWeight
      (call $clamp
        (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (f64.mul (local.get $shallowFade) (local.get $deepFade))))
        (f64.const 0.2)
        (f64.const 1.0)))

    (local.set $aFOff (i32.shl (local.get $anchorCount) (i32.const 3)))
    (local.set $sOff (i32.mul (local.get $anchorCount) (i32.const 36)))

    (f64.store offset=15232 (local.get $aFOff) (local.get $absS))
    (f64.store offset=24064 (local.get $aFOff) (local.get $absU))
    (f64.store offset=32896 (local.get $aFOff) (local.get $halfWidthM))

    (f32.store offset=41728 (local.get $sOff) (f32.demote_f64 (f64.add (f64.const 0.18) (f64.mul (f64.const 0.22) (local.get $rSeed)))))
    (f32.store offset=41732 (local.get $sOff)
      (f32.demote_f64
        (f64.add (f64.const 2.0) (f64.mul (f64.const 16.0) (f64.add (f64.const 0.28) (f64.mul (f64.const 0.72) (local.get $rHeight)))))))
    (call $storeDriftDir (f64.add (f64.mul (f64.sub (local.get $rDrift) (f64.const 0.5)) (f64.const 1.15)) (f64.const 0.35)) (local.get $sOff))
    (f32.store offset=41744 (local.get $sOff) (f32.demote_f64 (f64.add (f64.const 0.85) (f64.mul (f64.const 0.55) (local.get $rCurl)))))
    (f32.store offset=41748 (local.get $sOff)
      (f32.demote_f64
        (call $clamp
          (f64.mul (f64.mul (local.get $biomeScale) (local.get $depthWeight)) (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (local.get $rHeight))))
          (f64.const 0.25)
          (f64.const 1.0))))
    (f32.store offset=41752 (local.get $sOff) (f32.demote_f64 (local.get $rPhase)))
    (f32.store offset=41756 (local.get $sOff) (f32.demote_f64 (local.get $depthWeight)))
    (f32.store offset=41760 (local.get $sOff) (f32.demote_f64 (local.get $rSeed)))

    (i32.add (local.get $anchorCount) (i32.const 1))
  )

  ;; Warm-frame sea-smoke culling and 48 B GPU instance packing into `instances`.
  (func (export "packSeaSmokeInstances")
    (param $anchorCount i32)
    (param $maxInstances i32)
    (param $camS f64)
    (param $camU f64)
    (param $circ f64)
    (param $farDistSq f64)
    (result i32)

    (local $i i32)
    (local $visible i32)
    (local $fOff i32)
    (local $sOff i32)
    (local $outOff i32)
    (local $halfC f64)
    (local $dS f64)
    (local $dU f64)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.le_s (local.get $maxInstances) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $anchorCount) (i32.const 1104))
      (then (local.set $anchorCount (i32.const 1104)))
    )
    (if (i32.gt_s (local.get $maxInstances) (i32.const 128))
      (then (local.set $maxInstances (i32.const 128)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (call $isFinite (local.get $farDistSq)))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))

    (loop $packLoop
      (block $nextAnchor
        (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $dS
          (f64.sub
            (call $floorMod
              (f64.add (f64.sub (f64.load offset=15232 (local.get $fOff)) (local.get $camS)) (local.get $halfC))
              (local.get $circ))
            (local.get $halfC)))
        (local.set $dU (f64.sub (f64.load offset=24064 (local.get $fOff)) (local.get $camU)))
        (if (f64.gt (f64.add (f64.mul (local.get $dS) (local.get $dS)) (f64.mul (local.get $dU) (local.get $dU))) (local.get $farDistSq))
          (then (br $nextAnchor))
        )

        (local.set $sOff (i32.mul (local.get $i) (i32.const 36)))
        (local.set $outOff (i32.mul (local.get $visible) (i32.const 48)))

        (f32.store offset=256 (local.get $outOff) (f32.demote_f64 (local.get $dS)))
        (f32.store offset=260 (local.get $outOff) (f32.demote_f64 (local.get $dU)))
        (f32.store offset=264 (local.get $outOff) (f32.load offset=41728 (local.get $sOff)))
        (f32.store offset=268 (local.get $outOff) (f32.demote_f64 (f64.load offset=32896 (local.get $fOff))))

        (f32.store offset=272 (local.get $outOff) (f32.load offset=41732 (local.get $sOff)))
        (f32.store offset=276 (local.get $outOff) (f32.load offset=41736 (local.get $sOff)))
        (f32.store offset=280 (local.get $outOff) (f32.load offset=41740 (local.get $sOff)))
        (f32.store offset=284 (local.get $outOff) (f32.load offset=41744 (local.get $sOff)))

        (f32.store offset=288 (local.get $outOff) (f32.load offset=41748 (local.get $sOff)))
        (f32.store offset=292 (local.get $outOff) (f32.load offset=41752 (local.get $sOff)))
        (f32.store offset=296 (local.get $outOff) (f32.load offset=41756 (local.get $sOff)))
        (f32.store offset=300 (local.get $outOff) (f32.load offset=41760 (local.get $sOff)))

        (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (if (i32.and (i32.lt_s (local.get $i) (local.get $anchorCount)) (i32.lt_s (local.get $visible) (local.get $maxInstances)))
        (then (br $packLoop))
      )
    )

    (local.get $visible)
  )
)
