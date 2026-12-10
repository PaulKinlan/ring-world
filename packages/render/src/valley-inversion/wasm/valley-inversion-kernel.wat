;; Zero-import dawn & dusk mountain-valley radiation fog sea placement,
;; enclosed inland basin screening, O'Neill Option B window exclusion, and warm-frame packing
;; for `render/valley-inversion` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63          cfgI32[16]            : [0]=totalCellsS, [1]=centerCellS, [2]=centerCellU,
;;                                          [3]=seedLo, [4]=bands, [5]=gridRadius,
;;                                          [6]=maxInstances, [7]=anchorCount
;;   64..191        cfgF64[16]            : [0]=cellSizeM, [1]=circ, [2]=halfWidth,
;;                                          [3]=probeStepM, [4]=spawnChance
;;   256..6399      instances[128*12]     (f32, 48 B stride)
;;   6400..8959     candIsWrap[640]       (i32)
;;   8960..11519    candIu[640]           (i32)
;;   11520..16639   anchorAbsS[640]       (f64, also candAbsS pre-eval compaction)
;;   16640..21759   anchorAbsU[640]       (f64, also candAbsU)
;;   21760..26879   anchorHalfSpanS[640]  (f64, also candHalfSpanS)
;;   26880..31999   anchorHalfSpanU[640]  (f64, also candHalfSpanU)
;;   32000..37119   anchorCosYaw[640]     (f64, holds candSPlus during prep -> overwritten at aIdx <= c)
;;   37120..42239   anchorSinYaw[640]     (f64, holds candSMinus during prep -> overwritten at aIdx <= c)
;;   42240..47359   anchorFogZ[640]       (f64)
;;   47360..52479   anchorIntensity[640]  (f64)
;;   52480..57599   anchorPhase01[640]    (f64)
;;   57600..62719   anchorYawRad[640]     (f64)
(module
  (memory (export "mem") 1 1)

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
  ;; returning (sin, cos) with error < 1.2e-15 over [0, 2*PI].
  (func $storeSinCosYaw (param $theta f64) (param $aFOff i32)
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
        (f64.store offset=32000 (local.get $aFOff) (local.get $c))
        (f64.store offset=37120 (local.get $aFOff) (local.get $s))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (f64.store offset=32000 (local.get $aFOff) (f64.neg (local.get $s)))
        (f64.store offset=37120 (local.get $aFOff) (local.get $c))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (f64.store offset=32000 (local.get $aFOff) (f64.neg (local.get $c)))
        (f64.store offset=37120 (local.get $aFOff) (f64.neg (local.get $s)))
        (return)
      )
    )
    (f64.store offset=32000 (local.get $aFOff) (local.get $s))
    (f64.store offset=37120 (local.get $aFOff) (f64.neg (local.get $c)))
  )

  ;; Scans [-gridRadius..gridRadius]^2 cells, filtering ring width, Option B window centers & spans,
  ;; and deterministic cell hashes, precomputing (sPlus, sMinus) neighbor probe longitudes.
  (func (export "prepBasinCells") (result i32)
    (local $totalCellsS i32)
    (local $centerCellS i32)
    (local $centerCellU i32)
    (local $seedLo i32)
    (local $bands i32)
    (local $gridRadius i32)
    (local $cellSizeM f64)
    (local $circ f64)
    (local $halfWidth f64)
    (local $probeStepM f64)
    (local $spawnChance f64)
    (local $totalCellsSF f64)
    (local $candCount i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $iu i32)
    (local $isWrap i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $rSpanS f64)
    (local $rSpanU f64)
    (local $halfSpanS f64)
    (local $halfSpanU f64)
    (local $jitS f64)
    (local $jitU f64)
    (local $absS f64)
    (local $absU f64)
    (local $iOff i32)
    (local $fOff i32)

    (local.set $totalCellsS (i32.load offset=0 (i32.const 0)))
    (local.set $centerCellS (i32.load offset=4 (i32.const 0)))
    (local.set $centerCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $bands (i32.load offset=16 (i32.const 0)))
    (local.set $gridRadius (i32.load offset=20 (i32.const 0)))

    (local.set $cellSizeM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidth (f64.load offset=80 (i32.const 0)))
    (local.set $probeStepM (f64.load offset=88 (i32.const 0)))
    (local.set $spawnChance (f64.load offset=96 (i32.const 0)))

    (if (i32.le_s (local.get $totalCellsS) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.lt_s (local.get $gridRadius) (i32.const 0)) (i32.gt_s (local.get $gridRadius) (i32.const 12)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $cellSizeM))) (f64.le (local.get $cellSizeM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $halfWidth))) (i32.eqz (call $isFinite (local.get $probeStepM))))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (call $isFinite (local.get $spawnChance)))
      (then (return (i32.const 0)))
    )

    (local.set $totalCellsSF (f64.convert_i32_s (local.get $totalCellsS)))
    (local.set $candCount (i32.const 0))
    (local.set $duCell (i32.sub (i32.const 0) (local.get $gridRadius)))

    (loop $uLoop
      (block $nextU
        (local.set $iu (i32.add (local.get $centerCellU) (local.get $duCell)))
        (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $iu)) (f64.const 0.5)) (local.get $cellSizeM)))
        (if (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $halfWidth))
          (then (br $nextU))
        )

        (local.set $dsCell (i32.sub (i32.const 0) (local.get $gridRadius)))
        (loop $sLoop
          (block $nextS
            (if (i32.ge_s (local.get $candCount) (i32.const 640))
              (then (br $nextS))
            )
            (local.set $isWrap
              (i32.trunc_f64_s
                (call $floorMod (f64.convert_i32_s (i32.add (local.get $centerCellS) (local.get $dsCell))) (local.get $totalCellsSF))))
            (local.set $cellCenterS (f64.mul (f64.add (f64.convert_i32_s (local.get $isWrap)) (f64.const 0.5)) (local.get $cellSizeM)))

            (if (i32.gt_s (local.get $bands) (i32.const 0))
              (then
                (if (call $isInWindow (local.get $circ) (local.get $bands) (local.get $cellCenterS) (f64.const 0.0))
                  (then (br $nextS))
                )
              )
            )

            (if (f64.gt (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x1e4a9b23)) (local.get $spawnChance))
              (then (br $nextS))
            )

            (local.set $rSpanS (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x2c6d1f87)))
            (local.set $rSpanU (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x3b8e4a19)))
            (local.set $halfSpanS (f64.add (f64.const 72.0) (f64.mul (local.get $rSpanS) (f64.const 34.0))))
            (local.set $halfSpanU (f64.add (f64.const 72.0) (f64.mul (local.get $rSpanU) (f64.const 34.0))))

            (local.set $jitS
              (f64.mul
                (f64.mul
                  (f64.sub (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x4d92b731)) (f64.const 0.5))
                  (local.get $cellSizeM))
                (f64.const 0.55)))
            (local.set $jitU
              (f64.mul
                (f64.mul
                  (f64.sub (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x5f18c645)) (f64.const 0.5))
                  (local.get $cellSizeM))
                (f64.const 0.55)))

            (local.set $absS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jitS)) (local.get $circ)))
            (local.set $absU (f64.add (local.get $cellCenterU) (local.get $jitU)))
            (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth))
              (then (br $nextS))
            )

            (if (i32.gt_s (local.get $bands) (i32.const 0))
              (then
                (if (call $isInWindow (local.get $circ) (local.get $bands) (local.get $absS) (local.get $halfSpanS))
                  (then (br $nextS))
                )
              )
            )

            (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
            (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
            (i32.store offset=6400 (local.get $iOff) (local.get $isWrap))
            (i32.store offset=8960 (local.get $iOff) (local.get $iu))
            (f64.store offset=11520 (local.get $fOff) (local.get $absS))
            (f64.store offset=16640 (local.get $fOff) (local.get $absU))
            (f64.store offset=21760 (local.get $fOff) (local.get $halfSpanS))
            (f64.store offset=26880 (local.get $fOff) (local.get $halfSpanU))
            (f64.store offset=32000 (local.get $fOff) (call $floorMod (f64.add (local.get $absS) (local.get $probeStepM)) (local.get $circ)))
            (f64.store offset=37120 (local.get $fOff) (call $floorMod (f64.sub (local.get $absS) (local.get $probeStepM)) (local.get $circ)))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )
          (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
          (br_if $sLoop (i32.le_s (local.get $dsCell) (local.get $gridRadius)))
        )
      )
      (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
      (br_if $uLoop (i32.le_s (local.get $duCell) (local.get $gridRadius)))
    )

    (local.get $candCount)
  )

  ;; Evaluates center + 4 neighbor elevation probes for enclosed valley relief (>= 40 m, >= 2 walls)
  ;; and stores accepted basin record compacted at `anchorCount <= candIdx`.
  (func (export "evalBasinCell")
    (param $candIdx i32)
    (param $h f64)
    (param $hSp f64)
    (param $hSm f64)
    (param $hUp f64)
    (param $hUm f64)
    (param $anchorCount i32)
    (result i32)

    (local $seedLo i32)
    (local $cIOff i32)
    (local $cFOff i32)
    (local $aFOff i32)
    (local $isWrap i32)
    (local $iu i32)
    (local $absS f64)
    (local $absU f64)
    (local $halfSpanS f64)
    (local $halfSpanU f64)
    (local $maxNeighborH f64)
    (local $relief f64)
    (local $raised i32)
    (local $wallH f64)
    (local $yawRad f64)
    (local $phase01 f64)
    (local $reliefGain f64)

    (if (i32.lt_s (local.get $anchorCount) (i32.const 0))
      (then (local.set $anchorCount (i32.const 0)))
    )
    (if (i32.ge_s (local.get $anchorCount) (i32.const 640))
      (then (return (i32.const 640)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 640)))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.gt_s (local.get $anchorCount) (local.get $candIdx))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.eqz (call $isFinite (local.get $h)))
      (then (return (local.get $anchorCount)))
    )
    (if (i32.or (f64.lt (local.get $h) (f64.const 18.0)) (f64.gt (local.get $h) (f64.const 220.0)))
      (then (return (local.get $anchorCount)))
    )
    (if
      (i32.or
        (i32.or (i32.eqz (call $isFinite (local.get $hSp))) (i32.eqz (call $isFinite (local.get $hSm))))
        (i32.or (i32.eqz (call $isFinite (local.get $hUp))) (i32.eqz (call $isFinite (local.get $hUm)))))
      (then (return (local.get $anchorCount)))
    )

    (local.set $maxNeighborH
      (f64.max
        (f64.max (local.get $hSp) (local.get $hSm))
        (f64.max (local.get $hUp) (local.get $hUm))))
    (local.set $relief (f64.sub (local.get $maxNeighborH) (local.get $h)))
    (if (f64.lt (local.get $relief) (f64.const 40.0))
      (then (return (local.get $anchorCount)))
    )

    (local.set $wallH (f64.const 18.0))
    (local.set $raised
      (i32.add
        (i32.add
          (f64.ge (f64.sub (local.get $hSp) (local.get $h)) (local.get $wallH))
          (f64.ge (f64.sub (local.get $hSm) (local.get $h)) (local.get $wallH)))
        (i32.add
          (f64.ge (f64.sub (local.get $hUp) (local.get $h)) (local.get $wallH))
          (f64.ge (f64.sub (local.get $hUm) (local.get $h)) (local.get $wallH)))))
    (if (i32.lt_s (local.get $raised) (i32.const 2))
      (then (return (local.get $anchorCount)))
    )

    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $cIOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $cFOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $isWrap (i32.load offset=6400 (local.get $cIOff)))
    (local.set $iu (i32.load offset=8960 (local.get $cIOff)))
    (local.set $absS (f64.load offset=11520 (local.get $cFOff)))
    (local.set $absU (f64.load offset=16640 (local.get $cFOff)))
    (local.set $halfSpanS (f64.load offset=21760 (local.get $cFOff)))
    (local.set $halfSpanU (f64.load offset=26880 (local.get $cFOff)))

    (local.set $yawRad
      (f64.mul
        (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x6a3c8e51)) (f64.const 3.141592653589793))
        (f64.const 2.0)))
    (local.set $phase01 (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x7c5e2d93)))
    (local.set $reliefGain
      (call $clamp
        (f64.div (f64.sub (local.get $relief) (f64.const 40.0)) (f64.const 90.0))
        (f64.const 0.35)
        (f64.const 1.0)))

    (local.set $aFOff (i32.shl (local.get $anchorCount) (i32.const 3)))
    (f64.store offset=11520 (local.get $aFOff) (local.get $absS))
    (f64.store offset=16640 (local.get $aFOff) (local.get $absU))
    (f64.store offset=21760 (local.get $aFOff) (local.get $halfSpanS))
    (f64.store offset=26880 (local.get $aFOff) (local.get $halfSpanU))
    (call $storeSinCosYaw (local.get $yawRad) (local.get $aFOff))
    (f64.store offset=42240 (local.get $aFOff)
      (f64.add (local.get $h) (call $clamp (f64.mul (local.get $relief) (f64.const 0.38)) (f64.const 14.0) (f64.const 56.0))))
    (f64.store offset=47360 (local.get $aFOff)
      (f64.add (f64.const 0.58) (f64.mul (f64.const 0.42) (local.get $reliefGain))))
    (f64.store offset=52480 (local.get $aFOff) (local.get $phase01))
    (f64.store offset=57600 (local.get $aFOff) (local.get $yawRad))

    (i32.add (local.get $anchorCount) (i32.const 1))
  )

  ;; Warm-frame basin culling and 48 B GPU instance packing with precomputed sin/cos yaw.
  (func (export "packBasinInstances")
    (param $anchorCount i32)
    (param $maxInstances i32)
    (param $camS f64)
    (param $camU f64)
    (param $circ f64)
    (param $maxDistSq f64)
    (param $maxDistM f64)
    (param $twilightStrength f64)
    (result i32)

    (local $i i32)
    (local $visible i32)
    (local $fOff i32)
    (local $outOff i32)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $maxDistF f32)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.le_s (local.get $maxInstances) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $anchorCount) (i32.const 640))
      (then (local.set $anchorCount (i32.const 640)))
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
    (if (i32.eqz (i32.and (call $isFinite (local.get $maxDistSq)) (call $isFinite (local.get $maxDistM))))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (call $isFinite (local.get $twilightStrength)))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $maxDistF (f32.demote_f64 (local.get $maxDistM)))
    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))

    (loop $packLoop
      (block $nextAnchor
        (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds
          (f64.sub
            (call $floorMod
              (f64.add (f64.sub (f64.load offset=11520 (local.get $fOff)) (local.get $camS)) (local.get $halfC))
              (local.get $circ))
            (local.get $halfC)))
        (local.set $du (f64.sub (f64.load offset=16640 (local.get $fOff)) (local.get $camU)))
        (if (f64.gt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $maxDistSq))
          (then (br $nextAnchor))
        )

        (local.set $outOff (i32.mul (local.get $visible) (i32.const 48)))

        (f32.store offset=256 (local.get $outOff) (f32.demote_f64 (local.get $ds)))
        (f32.store offset=260 (local.get $outOff) (f32.demote_f64 (local.get $du)))
        (f32.store offset=264 (local.get $outOff) (f32.demote_f64 (f64.load offset=42240 (local.get $fOff))))
        (f32.store offset=268 (local.get $outOff)
          (f32.demote_f64 (f64.mul (f64.load offset=47360 (local.get $fOff)) (local.get $twilightStrength))))

        (f32.store offset=272 (local.get $outOff) (f32.demote_f64 (f64.load offset=21760 (local.get $fOff))))
        (f32.store offset=276 (local.get $outOff) (f32.demote_f64 (f64.load offset=26880 (local.get $fOff))))
        (f32.store offset=280 (local.get $outOff) (f32.demote_f64 (f64.load offset=32000 (local.get $fOff))))
        (f32.store offset=284 (local.get $outOff) (f32.demote_f64 (f64.load offset=37120 (local.get $fOff))))

        (f32.store offset=288 (local.get $outOff) (f32.demote_f64 (f64.load offset=52480 (local.get $fOff))))
        (f32.store offset=292 (local.get $outOff) (local.get $maxDistF))
        (f32.store offset=296 (local.get $outOff) (f32.const 0.0))
        (f32.store offset=300 (local.get $outOff) (f32.const 0.0))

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
