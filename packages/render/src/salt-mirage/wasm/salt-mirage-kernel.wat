;; Zero-import sunlit salar & desert inferior heat-mirage pool placement, concentric shell scanner,
;; flat-basin slope verifier, O'Neill Option B span exclusion, Cody-Waite trig yaw, and warm-frame
;; instance packer for `render/salt-mirage` (#736, #3111).
;; Static 2x 64 KiB linear memory pages (131,072 bytes; fixed size, no dynamic resizing).
;;
;; Memory layout (byte offsets, maxCells = 1104, maxInstances = 64):
;;   0..63          cfgI32[16]               : [0]=totalCellsS, [1]=centerCellS, [2]=centerCellU,
;;                                             [3]=seedLo, [4]=bandPairs, [5]=gridRadius, [6]=biomeRich
;;   64..191        cfgF64[16]               : [0]=cellSizeM, [1]=circ, [2]=halfWidth, [3]=effectiveSpawn,
;;                                             [4]=maxSlope, [5]=invTwoStep
;;   256..3327      instances[64*12]         (f32, 48 B stride, 3072 B)
;;   3328..7743     candIsWrap[1104]         (i32, 4416 B)
;;   7744..12159    candIU[1104]             (i32, 4416 B)
;;   12160..20991   candAbsS[1104]           (f64, 8832 B)
;;   20992..29823   candAbsU[1104]           (f64, 8832 B)
;;   29824..38655   anchorAbsS[1104]         (f64, 8832 B)
;;   38656..47487   anchorAbsU[1104]         (f64, 8832 B)
;;   47488..82815   anchorStaticF32[1104*8]  (f32, 32 B stride: mirageZ, intensity, halfSpanS, halfSpanU, cosYaw, sinYaw, phase01, pad)
;;   82816..91647   probeH[1104]             (f64, 8832 B)
;;   91648..100479  probeSp[1104]            (f64, 8832 B)
;;   100480..109311 probeSm[1104]            (f64, 8832 B)
;;   109312..118143 probeUp[1104]            (f64, 8832 B)
;;   118144..126975 probeUm[1104]            (f64, 8832 B)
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

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (local $r f64)
    (local $w f64)
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $a)))
        (i32.or (i32.eqz (call $isFinite (local.get $m))) (f64.eq (local.get $m) (f64.const 0.0))))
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
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $margin
      (f64.add (f64.const 0.015) (f64.div (f64.max (f64.const 0.0) (local.get $halfSpanM)) (local.get $circ))))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circ)) (local.get $circ)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
  )

  ;; Cody-Waite PI/2 range reduction + degree-15/14 Taylor polynomial on [-PI/4, +PI/4],
  ;; storing `(cos(theta), sin(theta))` as `f32` at offsets `47488 + sOff + 16` & `+ 20`.
  (func $storeYawCosSin (param $theta f64) (param $sOff i32)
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
        (f32.store offset=47504 (local.get $sOff) (f32.demote_f64 (local.get $c)))
        (f32.store offset=47508 (local.get $sOff) (f32.demote_f64 (local.get $s)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (f32.store offset=47504 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $s))))
        (f32.store offset=47508 (local.get $sOff) (f32.demote_f64 (local.get $c)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (f32.store offset=47504 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $c))))
        (f32.store offset=47508 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $s))))
        (return)
      )
    )
    (f32.store offset=47504 (local.get $sOff) (f32.demote_f64 (local.get $s)))
    (f32.store offset=47508 (local.get $sOff) (f32.demote_f64 (f64.neg (local.get $c))))
  )

  ;; Scans concentric outward shells [0..gridRadius], runs Option B checks, spawn/span hashes,
  ;; jittered bounds, and writes `candCount` candidates into linear memory.
  (func (export "prepSaltMirageCells") (result i32)
    (local $totalCellsS i32)
    (local $centerCellS i32)
    (local $centerCellU i32)
    (local $seedLo i32)
    (local $bandPairs i32)
    (local $gridRadius i32)
    (local $cellSizeM f64)
    (local $circ f64)
    (local $halfWidth f64)
    (local $effectiveSpawn f64)
    (local $candCount i32)
    (local $shell i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $absDu i32)
    (local $absDs i32)
    (local $iu i32)
    (local $isWrap i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $halfSpanS f64)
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
    (local.set $bandPairs (i32.load offset=16 (i32.const 0)))
    (local.set $gridRadius (i32.load offset=20 (i32.const 0)))

    (if
      (i32.or
        (i32.le_s (local.get $totalCellsS) (i32.const 0))
        (i32.or (i32.lt_s (local.get $gridRadius) (i32.const 0)) (i32.gt_s (local.get $gridRadius) (i32.const 16))))
      (then (return (i32.const 0)))
    )

    (local.set $cellSizeM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidth (f64.load offset=80 (i32.const 0)))
    (local.set $effectiveSpawn (f64.load offset=88 (i32.const 0)))

    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $cellSizeM)))
        (i32.or
          (f64.le (local.get $cellSizeM) (f64.const 0.0))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circ)))
            (i32.or
              (f64.le (local.get $circ) (f64.const 0.0))
              (i32.or
                (i32.eqz (call $isFinite (local.get $halfWidth)))
                (i32.or
                  (f64.lt (local.get $halfWidth) (f64.const 0.0))
                  (i32.eqz (call $isFinite (local.get $effectiveSpawn)))))))))
      (then (return (i32.const 0)))
    )

    (local.set $candCount (i32.const 0))
    (local.set $shell (i32.const 0))
    (loop $Lshell
      (if (i32.le_s (local.get $shell) (local.get $gridRadius))
        (then
          (local.set $duCell (i32.sub (i32.const 0) (local.get $shell)))
          (loop $Ldu
            (if (i32.le_s (local.get $duCell) (local.get $shell))
              (then
                (local.set $absDu (select (local.get $duCell) (i32.sub (i32.const 0) (local.get $duCell)) (i32.ge_s (local.get $duCell) (i32.const 0))))
                (local.set $iu (i32.add (local.get $centerCellU) (local.get $duCell)))
                (local.set $cellCenterU (f64.mul (f64.add (f64.convert_i32_s (local.get $iu)) (f64.const 0.5)) (local.get $cellSizeM)))
                (if (f64.le (f64.abs (local.get $cellCenterU)) (local.get $halfWidth))
                  (then
                    (local.set $dsCell (i32.sub (i32.const 0) (local.get $shell)))
                    (loop $Lds
                      (if (i32.le_s (local.get $dsCell) (local.get $shell))
                        (then
                          (block $skipCell
                            (local.set $absDs (select (local.get $dsCell) (i32.sub (i32.const 0) (local.get $dsCell)) (i32.ge_s (local.get $dsCell) (i32.const 0))))
                            (if
                              (i32.and
                                (i32.gt_s (local.get $shell) (i32.const 0))
                                (i32.and
                                  (i32.lt_s (local.get $absDu) (local.get $shell))
                                  (i32.lt_s (local.get $absDs) (local.get $shell))))
                              (then (br $skipCell))
                            )
                            (local.set $isWrap
                              (i32.rem_s (i32.add (local.get $centerCellS) (local.get $dsCell)) (local.get $totalCellsS)))
                            (if (i32.lt_s (local.get $isWrap) (i32.const 0))
                              (then (local.set $isWrap (i32.add (local.get $isWrap) (local.get $totalCellsS))))
                            )
                            (local.set $cellCenterS
                              (f64.mul (f64.add (f64.convert_i32_s (local.get $isWrap)) (f64.const 0.5)) (local.get $cellSizeM)))
                            (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                              (then
                                (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $cellCenterS) (f64.const 0.0))
                                  (then (br $skipCell))
                                )
                              )
                            )
                            (if
                              (f64.gt
                                (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x17b3e921))
                                (local.get $effectiveSpawn))
                              (then (br $skipCell))
                            )
                            (local.set $halfSpanS
                              (f64.add
                                (f64.const 42.0)
                                (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x2c4a8d53)) (f64.const 30.0))))
                            (local.set $jitS
                              (f64.mul
                                (f64.mul
                                  (f64.sub
                                    (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x4a82d165))
                                    (f64.const 0.5))
                                  (local.get $cellSizeM))
                                (f64.const 0.55)))
                            (local.set $jitU
                              (f64.mul
                                (f64.mul
                                  (f64.sub
                                    (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x5d94b387))
                                    (f64.const 0.5))
                                  (local.get $cellSizeM))
                                (f64.const 0.55)))
                            (local.set $absS (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jitS)) (local.get $circ)))
                            (local.set $absU (f64.add (local.get $cellCenterU) (local.get $jitU)))
                            (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth))
                              (then (br $skipCell))
                            )
                            (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                              (then
                                (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $absS) (local.get $halfSpanS))
                                  (then (br $skipCell))
                                )
                              )
                            )
                            (if (i32.ge_s (local.get $candCount) (i32.const 1104))
                              (then (br $skipCell))
                            )
                            (local.set $iOff (i32.mul (local.get $candCount) (i32.const 4)))
                            (local.set $fOff (i32.mul (local.get $candCount) (i32.const 8)))
                            (i32.store offset=3328 (local.get $iOff) (local.get $isWrap))
                            (i32.store offset=7744 (local.get $iOff) (local.get $iu))
                            (f64.store offset=12160 (local.get $fOff) (local.get $absS))
                            (f64.store offset=20992 (local.get $fOff) (local.get $absU))
                            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                          )
                          (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                          (br $Lds)
                        )
                      )
                    )
                  )
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $Ldu)
              )
            )
          )
          (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
          (br $Lshell)
        )
      )
    )
    (local.get $candCount)
  )

  ;; Batch-evaluates flat dry-basin elevation/slope constraints and stores anchors in linear memory.
  (func (export "evalSaltMirageCells") (param $candCount i32) (result i32)
    (local $seedLo i32)
    (local $biomeRich i32)
    (local $maxSlope f64)
    (local $invTwoStep f64)
    (local $slopeFloor f64)
    (local $baseIntensity f64)
    (local $aCount i32)
    (local $c i32)
    (local $iOff i32)
    (local $fOff i32)
    (local $h f64)
    (local $hSp f64)
    (local $hSm f64)
    (local $hUp f64)
    (local $hUm f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $slope f64)
    (local $isWrap i32)
    (local $iu i32)
    (local $flatnessBoost f64)
    (local $yawRad f64)
    (local $aFOff i32)
    (local $sOff i32)

    (if (i32.or (i32.le_s (local.get $candCount) (i32.const 0)) (i32.gt_s (local.get $candCount) (i32.const 1104)))
      (then (return (i32.const 0)))
    )

    (local.set $maxSlope (f64.load offset=96 (i32.const 0)))
    (local.set $invTwoStep (f64.load offset=104 (i32.const 0)))
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $maxSlope)))
        (i32.or
          (f64.le (local.get $maxSlope) (f64.const 0.0))
          (i32.or (i32.eqz (call $isFinite (local.get $invTwoStep))) (f64.le (local.get $invTwoStep) (f64.const 0.0)))))
      (then (return (i32.const 0)))
    )

    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $biomeRich (i32.load offset=24 (i32.const 0)))
    (local.set $slopeFloor (f64.max (f64.const 0.01) (local.get $maxSlope)))
    (local.set $baseIntensity (select (f64.const 0.72) (f64.const 0.54) (i32.eq (local.get $biomeRich) (i32.const 1))))

    (local.set $aCount (i32.const 0))
    (local.set $c (i32.const 0))
    (loop $Lcand
      (if (i32.lt_s (local.get $c) (local.get $candCount))
        (then
          (block $nextCand
            (local.set $fOff (i32.mul (local.get $c) (i32.const 8)))
            (local.set $h (f64.load offset=82816 (local.get $fOff)))
            (if (i32.or (i32.eqz (call $isFinite (local.get $h))) (f64.lt (local.get $h) (f64.const 0.2)))
              (then (br $nextCand))
            )

            (local.set $hSp (f64.load offset=91648 (local.get $fOff)))
            (local.set $hSm (f64.load offset=100480 (local.get $fOff)))
            (local.set $hUp (f64.load offset=109312 (local.get $fOff)))
            (local.set $hUm (f64.load offset=118144 (local.get $fOff)))
            (if
              (i32.or
                (i32.eqz (call $isFinite (local.get $hSp)))
                (i32.or
                  (i32.eqz (call $isFinite (local.get $hSm)))
                  (i32.or (i32.eqz (call $isFinite (local.get $hUp))) (i32.eqz (call $isFinite (local.get $hUm))))))
              (then (br $nextCand))
            )
            (if
              (f64.lt
                (f64.min (f64.min (local.get $hSp) (local.get $hSm)) (f64.min (local.get $hUp) (local.get $hUm)))
                (f64.const 0.1))
              (then (br $nextCand))
            )

            (local.set $gradS (f64.mul (f64.sub (local.get $hSp) (local.get $hSm)) (local.get $invTwoStep)))
            (local.set $gradU (f64.mul (f64.sub (local.get $hUp) (local.get $hUm)) (local.get $invTwoStep)))
            (local.set $slope (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
            (if (f64.gt (local.get $slope) (local.get $maxSlope)) (then (br $nextCand)))

            (local.set $iOff (i32.mul (local.get $c) (i32.const 4)))
            (local.set $isWrap (i32.load offset=3328 (local.get $iOff)))
            (local.set $iu (i32.load offset=7744 (local.get $iOff)))
            (local.set $flatnessBoost (call $clamp (f64.sub (f64.const 1.0) (f64.div (local.get $slope) (local.get $slopeFloor))) (f64.const 0.35) (f64.const 1.0)))

            (local.set $aFOff (i32.mul (local.get $aCount) (i32.const 8)))
            (local.set $sOff (i32.mul (local.get $aCount) (i32.const 32)))
            (f64.store offset=29824 (local.get $aFOff) (f64.load offset=12160 (local.get $fOff)))
            (f64.store offset=38656 (local.get $aFOff) (f64.load offset=20992 (local.get $fOff)))

            (f32.store offset=47488 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.add (local.get $h) (f64.const 0.4)) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x6b1e7f43)) (f64.const 2.1)))))
            (f32.store offset=47492 (local.get $sOff)
              (f32.demote_f64 (f64.add (local.get $baseIntensity) (f64.mul (f64.const 0.28) (local.get $flatnessBoost)))))
            (f32.store offset=47496 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.const 42.0) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x2c4a8d53)) (f64.const 30.0)))))
            (f32.store offset=47500 (local.get $sOff)
              (f32.demote_f64 (f64.add (f64.const 42.0) (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x3e6f1c79)) (f64.const 30.0)))))

            (local.set $yawRad
              (f64.mul
                (f64.mul
                  (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x7c3a9d25))
                  (f64.const 3.141592653589793))
                (f64.const 2.0)))
            (call $storeYawCosSin (local.get $yawRad) (local.get $sOff))

            (f32.store offset=47512 (local.get $sOff)
              (f32.demote_f64 (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x8e5c2b97))))

            (local.set $aCount (i32.add (local.get $aCount) (i32.const 1)))
          )
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br $Lcand)
        )
      )
    )
    (local.get $aCount)
  )

  ;; Tight warm-frame visible-pool selector & 48 B instance packer.
  (func (export "packSaltMirageInstances")
    (param $anchorCount i32) (param $maxInstances i32)
    (param $camS f64) (param $camU f64) (param $circ f64)
    (result i32)
    (local $half f64)
    (local $hasCirc i32)
    (local $visible i32)
    (local $i i32)
    (local $aOff i32)
    (local $sOff i32)
    (local $oOff i32)
    (local $absS f64)
    (local $a f64)
    (local $ds f64)
    (local $du f64)
    (local $d2 f64)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.gt_s (local.get $anchorCount) (i32.const 1104)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.le_s (local.get $maxInstances) (i32.const 0)) (i32.gt_s (local.get $maxInstances) (i32.const 64)))
      (then (return (i32.const 0)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $camS)))
        (i32.or (i32.eqz (call $isFinite (local.get $camU))) (i32.eqz (call $isFinite (local.get $circ)))))
      (then (return (i32.const 0)))
    )

    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $hasCirc (f64.gt (local.get $circ) (f64.const 0.0)))
    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))

    (loop $Lpack
      (if (i32.and (i32.lt_s (local.get $i) (local.get $anchorCount)) (i32.lt_s (local.get $visible) (local.get $maxInstances)))
        (then
          (local.set $aOff (i32.mul (local.get $i) (i32.const 8)))
          (local.set $absS (f64.load offset=29824 (local.get $aOff)))
          (if (local.get $hasCirc)
            (then
              (local.set $a (f64.add (f64.sub (local.get $absS) (local.get $camS)) (local.get $half)))
              (local.set $ds
                (f64.sub
                  (local.get $a)
                  (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $circ))) (local.get $circ))))
              (if (f64.lt (local.get $ds) (f64.const 0.0))
                (then
                  (local.set $ds (f64.add (local.get $ds) (local.get $circ)))
                  (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.const 0.0))))
                )
                (else
                  (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ)))))
                )
              )
              (local.set $ds (f64.sub (local.get $ds) (local.get $half)))
            )
            (else
              (local.set $ds (f64.sub (local.get $absS) (local.get $camS)))
            )
          )
          (local.set $du (f64.sub (f64.load offset=38656 (local.get $aOff)) (local.get $camU)))
          (local.set $d2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))

          (if (i32.and (f64.le (local.get $d2) (f64.const 462400.0)) (f64.ge (local.get $d2) (f64.const 784.0)))
            (then
              (local.set $sOff (i32.mul (local.get $i) (i32.const 32)))
              (local.set $oOff (i32.mul (local.get $visible) (i32.const 48)))

              (f32.store offset=256 (local.get $oOff) (f32.demote_f64 (local.get $ds)))
              (f32.store offset=260 (local.get $oOff) (f32.demote_f64 (local.get $du)))
              (f32.store offset=264 (local.get $oOff) (f32.load offset=47488 (local.get $sOff)))
              (f32.store offset=268 (local.get $oOff) (f32.load offset=47492 (local.get $sOff)))
              (f32.store offset=272 (local.get $oOff) (f32.load offset=47496 (local.get $sOff)))
              (f32.store offset=276 (local.get $oOff) (f32.load offset=47500 (local.get $sOff)))
              (f32.store offset=280 (local.get $oOff) (f32.load offset=47504 (local.get $sOff)))
              (f32.store offset=284 (local.get $oOff) (f32.load offset=47508 (local.get $sOff)))
              (f32.store offset=288 (local.get $oOff) (f32.load offset=47512 (local.get $sOff)))
              (f32.store offset=292 (local.get $oOff) (f32.const 45.0))
              (f32.store offset=296 (local.get $oOff) (f32.const 680.0))
              (f32.store offset=300 (local.get $oOff) (f32.const 0.0))
              (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
            )
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $Lpack)
        )
      )
    )
    (local.get $visible)
  )
)
