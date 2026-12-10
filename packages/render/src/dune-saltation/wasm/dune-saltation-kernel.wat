;; Zero-import golden desert dune-crest saltation placement, concentric outward shell scanner,
;; Coriolis wind + O'Neill Option B strip exclusion, crest/slope batch evaluator, and warm-frame
;; instance packer for `render/dune-saltation` (#736, #3111).
;; Static 1x 64 KiB linear memory page (65,536 bytes; fixed size, no dynamic resizing).
;;
;; Memory layout (byte offsets, maxStreamers <= 96, maxCands <= 320):
;;   0..63          cfgI32[16]           : [0]=camCellS, [1]=camCellU, [2]=seedLo,
;;                                         [3]=cellsAround, [4]=bandPairs, [5]=gridRadius,
;;                                         [6]=maxStreamers, [7]=genMode (0=non,1=rich,2=sel)
;;   64..255        cfgF64[24]           : [0]=camS, [1]=camU, [2]=circM, [3]=widthM,
;;                                         [4]=halfWidthLimit, [5]=cellSizeM, [6]=maxRange2
;;   256..319       uniforms[16]         (f32, 64 B: 4 x vec4<f32>)
;;   320..4927      instances[96*12]     (f32, 48 B stride, 4608 B)
;;   4928..5695     dist2[96]            (f64, 768 B)
;;   5696..6463     stWorldS[96]         (f64, 768 B)
;;   6464..7231     stWorldU[96]         (f64, 768 B)
;;   7232..7999     stBaseH[96]          (f64, 768 B)
;;   8000..8767     stWindS[96]          (f64, 768 B)
;;   8768..9535     stWindU[96]          (f64, 768 B)
;;   9536..10303    stLenM[96]           (f64, 768 B)
;;   10304..11071   stHeightM[96]        (f64, 768 B)
;;   11072..11839   stDensity[96]        (f64, 768 B)
;;   11840..12607   stPhase01[96]        (f64, 768 B)
;;   12608..13375   stSpeedScale[96]     (f64, 768 B)
;;   13376..14143   stWarmth[96]         (f64, 768 B)
;;   14144..15423   candGS[320]          (i32, 1280 B)
;;   15424..16703   candGU[320]          (i32, 1280 B)
;;   16704..19263   candWorldS[320]      (f64, 2560 B)
;;   19264..21823   candWorldU[320]      (f64, 2560 B)
;;   21824..24383   candWindS[320]       (f64, 2560 B)
;;   24384..26943   candWindU[320]       (f64, 2560 B)
;;   26944..29503   candLenM[320]        (f64, 2560 B)
;;   29504..32063   candDist2[320]       (f64, 2560 B)
;;   32064..34623   candCenterH[320]     (f64, 2560 B)
;;   34624..37183   candHDown[320]       (f64, 2560 B)
;;   37184..39743   candHUp[320]         (f64, 2560 B)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $lo)))
    )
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

  ;; Matches `q = Math.trunc(a / m); r = a - q * m` bit-for-bit across all platforms.
  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (local $r f64)
    (local $w f64)
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $a)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $m)))
          (f64.eq (local.get $m) (f64.const 0.0))))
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

  (func $hashUnitSalt (param $a i32) (param $b i32) (param $c i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor
            (i32.mul (local.get $a) (i32.const 0x9e3779b1))
            (i32.mul (local.get $b) (i32.const 0x85ebca77)))
          (i32.mul (local.get $c) (i32.const 0xc2b2ae3d)))
        (i32.mul (local.get $salt) (i32.const 0x27d4eb2f))))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x7feb352d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x846ca68b)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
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

  (func $isInOneillWindow (param $circM f64) (param $pairs i32) (param $worldS f64) (param $tipWorldS f64) (result i32)
    (local $pairsF f64)
    (local $marginNorm f64)
    (local $sCenterNorm f64)
    (local $sTipNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $marginNorm (f64.div (f64.const 0.015) (f64.mul (f64.const 2.0) (local.get $pairsF))))
    (local.set $sCenterNorm (call $floorMod (f64.div (local.get $worldS) (local.get $circM)) (f64.const 1.0)))
    (local.set $sTipNorm (call $floorMod (f64.div (local.get $tipWorldS) (local.get $circM)) (f64.const 1.0)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sCenterNorm)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (f64.sub (local.get $sCenterNorm) (local.get $marginNorm))) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (f64.add (local.get $sCenterNorm) (local.get $marginNorm))) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sTipNorm)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (f64.sub (local.get $sTipNorm) (local.get $marginNorm))) (then (return (i32.const 1))))
    (call $isWindowStrip (local.get $pairsF) (f64.add (local.get $sTipNorm) (local.get $marginNorm)))
  )

  ;; Cody-Waite PI/2 range reduction + degree-15/14 Taylor polynomial on [-PI/4, +PI/4],
  ;; normalizing unit `(windS, windU)` directly into `candWindS[candIdx]` and `candWindU[candIdx]`.
  (func $storeWindDir (param $theta f64) (param $f64Off i32)
    (local $kf f64)
    (local $q i32)
    (local $r f64)
    (local $r2 f64)
    (local $s f64)
    (local $c f64)
    (local $ws f64)
    (local $wu f64)
    (local $len f64)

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
        (local.set $ws (local.get $c))
        (local.set $wu (local.get $s))
      )
      (else
        (if (i32.eq (local.get $q) (i32.const 1))
          (then
            (local.set $ws (f64.neg (local.get $s)))
            (local.set $wu (local.get $c))
          )
          (else
            (if (i32.eq (local.get $q) (i32.const 2))
              (then
                (local.set $ws (f64.neg (local.get $c)))
                (local.set $wu (f64.neg (local.get $s)))
              )
              (else
                (local.set $ws (local.get $s))
                (local.set $wu (f64.neg (local.get $c)))
              )
            )
          )
        )
      )
    )

    (local.set $len (f64.sqrt (f64.add (f64.mul (local.get $ws) (local.get $ws)) (f64.mul (local.get $wu) (local.get $wu)))))
    (if (f64.eq (local.get $len) (f64.const 0.0))
      (then (local.set $len (f64.const 1.0)))
    )
    (f64.store offset=21824 (local.get $f64Off) (f64.div (local.get $ws) (local.get $len)))
    (f64.store offset=24384 (local.get $f64Off) (f64.div (local.get $wu) (local.get $len)))
  )

  ;; Scans concentric outward shells [0..gridRadius], runs hash/jitter/range/wind/Option-B
  ;; window checks, and emits `candCount` surviving cells into linear-memory candidate arrays.
  (func (export "prepDuneCells") (result i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $seedLo i32)
    (local $cellsAround i32)
    (local $bandPairs i32)
    (local $gridRadius i32)
    (local $genMode i32)
    (local $camS f64)
    (local $camU f64)
    (local $circM f64)
    (local $widthM f64)
    (local $halfWidthLimit f64)
    (local $cellSizeM f64)
    (local $maxRange2 f64)
    (local $halfCirc f64)
    (local $spawnProb f64)
    (local $halfW f64)
    (local $seedAngle f64)
    (local $candCount i32)
    (local $shell i32)
    (local $duIdx i32)
    (local $dsIdx i32)
    (local $absDu i32)
    (local $absDs i32)
    (local $gS i32)
    (local $gU i32)
    (local $jitterS f64)
    (local $jitterU f64)
    (local $worldS f64)
    (local $worldU f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $latFrac f64)
    (local $coriolisAngle f64)
    (local $lengthM f64)
    (local $tipWorldS f64)
    (local $iOff i32)
    (local $fOff i32)
    (local $windS f64)

    (local.set $camCellS (i32.load offset=0 (i32.const 0)))
    (local.set $camCellU (i32.load offset=4 (i32.const 0)))
    (local.set $seedLo (i32.load offset=8 (i32.const 0)))
    (local.set $cellsAround (i32.load offset=12 (i32.const 0)))
    (local.set $bandPairs (i32.load offset=16 (i32.const 0)))
    (local.set $gridRadius (i32.load offset=20 (i32.const 0)))
    (local.set $genMode (i32.load offset=28 (i32.const 0)))

    (if (i32.and (i32.ne (local.get $genMode) (i32.const 1)) (i32.ne (local.get $genMode) (i32.const 2)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.le_s (local.get $cellsAround) (i32.const 0)) (i32.or (i32.lt_s (local.get $gridRadius) (i32.const 0)) (i32.gt_s (local.get $gridRadius) (i32.const 8))))
      (then (return (i32.const 0)))
    )

    (local.set $camS (f64.load offset=64 (i32.const 0)))
    (local.set $camU (f64.load offset=72 (i32.const 0)))
    (local.set $circM (f64.load offset=80 (i32.const 0)))
    (local.set $widthM (f64.load offset=88 (i32.const 0)))
    (local.set $halfWidthLimit (f64.load offset=96 (i32.const 0)))
    (local.set $cellSizeM (f64.load offset=104 (i32.const 0)))
    (local.set $maxRange2 (f64.load offset=112 (i32.const 0)))

    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $camS)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $camU)))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circM)))
            (i32.or
              (f64.le (local.get $circM) (f64.const 0.0))
              (i32.or
                (i32.eqz (call $isFinite (local.get $cellSizeM)))
                (i32.or
                  (f64.le (local.get $cellSizeM) (f64.const 0.0))
                  (i32.or
                    (i32.eqz (call $isFinite (local.get $halfWidthLimit)))
                    (i32.or
                      (f64.le (local.get $halfWidthLimit) (f64.const 0.0))
                      (i32.or
                        (i32.eqz (call $isFinite (local.get $maxRange2)))
                        (f64.le (local.get $maxRange2) (f64.const 0.0)))))))))))
      (then (return (i32.const 0)))
    )

    (local.set $halfCirc (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $spawnProb (select (f64.const 0.24) (f64.const 0.48) (i32.eq (local.get $genMode) (i32.const 1))))
    (if (i32.eqz (call $isFinite (local.get $widthM)))
      (then (local.set $widthM (f64.const 100000.0)))
    )
    (local.set $halfW (f64.max (f64.const 1000.0) (f64.mul (local.get $widthM) (f64.const 0.5))))
    (local.set $seedAngle
      (f64.mul
        (f64.sub
          (f64.mul
            (f64.convert_i32_u (i32.and (i32.xor (local.get $seedLo) (i32.const 0x57494e44)) (i32.const 0x00ffffff)))
            (f64.const 0x1p-24))
          (f64.const 0.5))
        (f64.const 0.55)))

    (local.set $candCount (i32.const 0))
    (local.set $shell (i32.const 0))
    (loop $Lshell
      (if (i32.le_s (local.get $shell) (local.get $gridRadius))
        (then
          (local.set $duIdx (i32.sub (i32.const 0) (local.get $shell)))
          (loop $Ldu
            (if (i32.le_s (local.get $duIdx) (local.get $shell))
              (then
                (local.set $absDu (select (local.get $duIdx) (i32.sub (i32.const 0) (local.get $duIdx)) (i32.ge_s (local.get $duIdx) (i32.const 0))))
                (local.set $dsIdx (i32.sub (i32.const 0) (local.get $shell)))
                (loop $Lds
                  (if (i32.le_s (local.get $dsIdx) (local.get $shell))
                    (then
                      (block $skipCell
                        (local.set $absDs (select (local.get $dsIdx) (i32.sub (i32.const 0) (local.get $dsIdx)) (i32.ge_s (local.get $dsIdx) (i32.const 0))))
                        (if
                          (i32.and
                            (i32.gt_s (local.get $shell) (i32.const 0))
                            (i32.and
                              (i32.ne (local.get $absDs) (local.get $shell))
                              (i32.ne (local.get $absDu) (local.get $shell))))
                          (then (br $skipCell))
                        )
                        (local.set $gS
                          (i32.rem_s
                            (i32.add (local.get $camCellS) (local.get $dsIdx))
                            (local.get $cellsAround)))
                        (if (i32.lt_s (local.get $gS) (i32.const 0))
                          (then (local.set $gS (i32.add (local.get $gS) (local.get $cellsAround))))
                        )
                        (local.set $gU (i32.add (local.get $camCellU) (local.get $duIdx)))

                        (if
                          (f64.lt
                            (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x44554e45))
                            (local.get $spawnProb))
                          (then (br $skipCell))
                        )

                        (local.set $jitterS
                          (f64.mul
                            (f64.mul
                              (f64.sub
                                (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x297a2d39))
                                (f64.const 0.5))
                              (f64.const 0.68))
                            (local.get $cellSizeM)))
                        (local.set $jitterU
                          (f64.mul
                            (f64.mul
                              (f64.sub
                                (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x517cc1b7))
                                (f64.const 0.5))
                              (f64.const 0.68))
                            (local.get $cellSizeM)))

                        (local.set $worldS
                          (call $floorMod
                            (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gS)) (f64.const 0.5)) (local.get $cellSizeM)) (local.get $jitterS))
                            (local.get $circM)))
                        (local.set $worldU
                          (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (local.get $cellSizeM)) (local.get $jitterU)))

                        (if (f64.gt (f64.abs (local.get $worldU)) (local.get $halfWidthLimit))
                          (then (br $skipCell))
                        )

                        (local.set $ds (call $floorMod (f64.sub (local.get $worldS) (local.get $camS)) (local.get $circM)))
                        (if (f64.gt (local.get $ds) (local.get $halfCirc))
                          (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
                        )
                        (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
                        (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
                        (if
                          (i32.or
                            (i32.eqz (call $isFinite (local.get $dist2)))
                            (i32.or
                              (f64.gt (local.get $dist2) (local.get $maxRange2))
                              (f64.lt (local.get $dist2) (f64.const 25.0))))
                          (then (br $skipCell))
                        )

                        (if (i32.ge_s (local.get $candCount) (i32.const 320))
                          (then (br $skipCell))
                        )
                        (local.set $iOff (i32.mul (local.get $candCount) (i32.const 4)))
                        (local.set $fOff (i32.mul (local.get $candCount) (i32.const 8)))

                        (local.set $latFrac (call $clamp (f64.div (local.get $worldU) (local.get $halfW)) (f64.const -1.0) (f64.const 1.0)))
                        (local.set $coriolisAngle (f64.add (local.get $seedAngle) (f64.mul (local.get $latFrac) (f64.const 0.62))))
                        (call $storeWindDir (local.get $coriolisAngle) (local.get $fOff))
                        (local.set $windS (f64.load offset=21824 (local.get $fOff)))

                        (local.set $lengthM
                          (f64.add
                            (f64.const 18.0)
                            (f64.mul
                              (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x6b2f1d93))
                              (f64.const 38.0))))
                        (local.set $tipWorldS
                          (call $floorMod
                            (f64.add (local.get $worldS) (f64.mul (local.get $windS) (local.get $lengthM)))
                            (local.get $circM)))

                        (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                          (then
                            (if (call $isInOneillWindow (local.get $circM) (local.get $bandPairs) (local.get $worldS) (local.get $tipWorldS))
                              (then (br $skipCell))
                            )
                          )
                        )

                        (i32.store offset=14144 (local.get $iOff) (local.get $gS))
                        (i32.store offset=15424 (local.get $iOff) (local.get $gU))
                        (f64.store offset=16704 (local.get $fOff) (local.get $worldS))
                        (f64.store offset=19264 (local.get $fOff) (local.get $worldU))
                        (f64.store offset=26944 (local.get $fOff) (local.get $lengthM))
                        (f64.store offset=29504 (local.get $fOff) (local.get $dist2))
                        (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                      )
                      (local.set $dsIdx (i32.add (local.get $dsIdx) (i32.const 1)))
                      (br $Lds)
                    )
                  )
                )
                (local.set $duIdx (i32.add (local.get $duIdx) (i32.const 1)))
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

  ;; Evaluates all `candCount` probed cells in one batch against `candCenterH/HDown/HUp`,
  ;; emitting/evicting up to `maxStreamers` into compact linear-memory arrays.
  (func (export "evalDuneCells")
    (param $candCount i32) (param $maxStreamers i32)
    (result i32)
    (local $genMode i32)
    (local $minCrestH f64)
    (local $minProminence f64)
    (local $seedLo i32)
    (local $count i32)
    (local $c i32)
    (local $iOff i32)
    (local $fOff i32)
    (local $centerH f64)
    (local $hDown f64)
    (local $hUp f64)
    (local $slope f64)
    (local $avgNeighbor f64)
    (local $crestDrop f64)
    (local $gS i32)
    (local $gU i32)
    (local $liftM f64)
    (local $heightM f64)
    (local $crestStrength f64)
    (local $density f64)
    (local $dist2 f64)
    (local $slot i32)
    (local $worstIdx i32)
    (local $worstD2 f64)
    (local $i i32)
    (local $d2i f64)
    (local $sOff i32)

    (if (i32.or (i32.le_s (local.get $candCount) (i32.const 0)) (i32.gt_s (local.get $candCount) (i32.const 320)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.le_s (local.get $maxStreamers) (i32.const 0)) (i32.gt_s (local.get $maxStreamers) (i32.const 96)))
      (then (return (i32.const 0)))
    )
    (local.set $genMode (i32.load offset=28 (i32.const 0)))
    (if (i32.and (i32.ne (local.get $genMode) (i32.const 1)) (i32.ne (local.get $genMode) (i32.const 2)))
      (then (return (i32.const 0)))
    )

    (local.set $minCrestH (select (f64.const 1.5) (f64.const 8.0) (i32.eq (local.get $genMode) (i32.const 1))))
    (local.set $minProminence (select (f64.const 0.15) (f64.const 0.85) (i32.eq (local.get $genMode) (i32.const 1))))
    (local.set $seedLo (i32.load offset=8 (i32.const 0)))
    (local.set $count (i32.const 0))
    (local.set $c (i32.const 0))

    (loop $Lcand
      (if (i32.lt_s (local.get $c) (local.get $candCount))
        (then
          (block $nextCand
            (local.set $fOff (i32.mul (local.get $c) (i32.const 8)))
            (local.set $centerH (f64.load offset=32064 (local.get $fOff)))
            (if (i32.eqz (call $isFinite (local.get $centerH))) (then (br $nextCand)))
            (if (f64.lt (local.get $centerH) (local.get $minCrestH)) (then (br $nextCand)))

            (local.set $hDown (f64.load offset=34624 (local.get $fOff)))
            (local.set $hUp (f64.load offset=37184 (local.get $fOff)))
            (if
              (i32.or
                (i32.eqz (call $isFinite (local.get $hDown)))
                (i32.or
                  (i32.eqz (call $isFinite (local.get $hUp)))
                  (i32.or (f64.lt (local.get $hDown) (f64.const 0.0)) (f64.lt (local.get $hUp) (f64.const 0.0)))))
              (then (br $nextCand))
            )

            (local.set $slope (f64.div (f64.abs (f64.sub (local.get $hDown) (local.get $hUp))) (f64.const 28.0)))
            (if (f64.gt (local.get $slope) (f64.const 1.35)) (then (br $nextCand)))

            (local.set $avgNeighbor (f64.mul (f64.const 0.5) (f64.add (local.get $hDown) (local.get $hUp))))
            (local.set $crestDrop (f64.sub (local.get $centerH) (f64.min (local.get $hDown) (local.get $avgNeighbor))))
            (if (i32.and (f64.lt (local.get $crestDrop) (local.get $minProminence)) (f64.lt (local.get $slope) (f64.const 0.06)))
              (then (br $nextCand))
            )

            (local.set $dist2 (f64.load offset=29504 (local.get $fOff)))
            (if (i32.lt_s (local.get $count) (local.get $maxStreamers))
              (then
                (local.set $slot (local.get $count))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))
              )
              (else
                (local.set $worstIdx (i32.const -1))
                (local.set $worstD2 (local.get $dist2))
                (local.set $i (i32.const 0))
                (loop $Lscan
                  (if (i32.lt_s (local.get $i) (local.get $maxStreamers))
                    (then
                      (local.set $d2i (f64.load offset=4928 (i32.mul (local.get $i) (i32.const 8))))
                      (if (f64.gt (local.get $d2i) (local.get $worstD2))
                        (then
                          (local.set $worstD2 (local.get $d2i))
                          (local.set $worstIdx (local.get $i))
                        )
                      )
                      (local.set $i (i32.add (local.get $i) (i32.const 1)))
                      (br $Lscan)
                    )
                  )
                )
                (if (i32.lt_s (local.get $worstIdx) (i32.const 0)) (then (br $nextCand)))
                (local.set $slot (local.get $worstIdx))
              )
            )

            (local.set $iOff (i32.mul (local.get $c) (i32.const 4)))
            (local.set $gS (i32.load offset=14144 (local.get $iOff)))
            (local.set $gU (i32.load offset=15424 (local.get $iOff)))

            (local.set $liftM
              (f64.add
                (f64.const 0.5)
                (f64.mul
                  (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x7c3e9a15))
                  (f64.const 1.5))))
            (local.set $heightM
              (call $clamp
                (f64.add
                  (f64.const 2.8)
                  (f64.mul
                    (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0x8f41c2b7))
                    (f64.const 8.2)))
                (f64.const 2.5)
                (f64.sub (f64.const 14.0) (local.get $liftM))))
            (local.set $crestStrength
              (call $clamp
                (f64.add
                  (f64.add (f64.const 0.45) (f64.mul (local.get $crestDrop) (f64.const 0.22)))
                  (f64.mul (local.get $slope) (f64.const 0.35)))
                (f64.const 0.0)
                (f64.const 1.0)))
            (local.set $density
              (call $clamp
                (f64.add
                  (select (f64.const 0.65) (f64.const 0.48) (i32.eq (local.get $genMode) (i32.const 1)))
                  (f64.mul (f64.const 0.35) (local.get $crestStrength)))
                (f64.const 0.0)
                (f64.const 1.0)))

            (local.set $sOff (i32.mul (local.get $slot) (i32.const 8)))
            (f64.store offset=4928 (local.get $sOff) (local.get $dist2))
            (f64.store offset=5696 (local.get $sOff) (f64.load offset=16704 (local.get $fOff)))
            (f64.store offset=6464 (local.get $sOff) (f64.load offset=19264 (local.get $fOff)))
            (f64.store offset=7232 (local.get $sOff) (f64.add (local.get $centerH) (local.get $liftM)))
            (f64.store offset=8000 (local.get $sOff) (f64.load offset=21824 (local.get $fOff)))
            (f64.store offset=8768 (local.get $sOff) (f64.load offset=24384 (local.get $fOff)))
            (f64.store offset=9536 (local.get $sOff) (f64.load offset=26944 (local.get $fOff)))
            (f64.store offset=10304 (local.get $sOff) (local.get $heightM))
            (f64.store offset=11072 (local.get $sOff) (local.get $density))
            (f64.store offset=11840 (local.get $sOff)
              (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0xa153d4e9)))
            (f64.store offset=12608 (local.get $sOff)
              (f64.add
                (f64.const 0.8)
                (f64.mul
                  (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0xb265e71b))
                  (f64.const 0.65))))
            (f64.store offset=13376 (local.get $sOff)
              (call $clamp
                (f64.add
                  (f64.const 0.35)
                  (f64.mul
                    (call $hashUnitSalt (local.get $gS) (local.get $gU) (local.get $seedLo) (i32.const 0xc377f94d))
                    (f64.const 0.65)))
                (f64.const 0.0)
                (f64.const 1.0)))
          )
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br $Lcand)
        )
      )
    )
    (local.get $count)
  )

  ;; Tight inline warm-frame streamer instance packer taking only 4 register arguments.
  (func (export "packDuneSaltationInstances")
    (param $streamerCount i32) (param $camS f64) (param $camU f64) (param $circM f64)
    (result i32)
    (local $halfCirc f64)
    (local $farStart f64)
    (local $farSpan f64)
    (local $i i32)
    (local $sOff i32)
    (local $iOff i32)
    (local $diff f64)
    (local $ds f64)
    (local $du f64)
    (local $distM f64)
    (local $tN f64)
    (local $nearFade f64)
    (local $tF f64)
    (local $farFade f64)
    (local $distFade f64)

    (if (i32.or (i32.le_s (local.get $streamerCount) (i32.const 0)) (i32.gt_s (local.get $streamerCount) (i32.const 96)))
      (then (return (i32.const 0)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $camS)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $camU)))
          (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))))
      (then (return (i32.const 0)))
    )

    (local.set $halfCirc (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $farStart (f64.mul (f64.const 384.0) (f64.const 0.68)))
    (local.set $farSpan (f64.sub (f64.const 384.0) (local.get $farStart)))

    (local.set $i (i32.const 0))
    (loop $Linst
      (if (i32.lt_s (local.get $i) (local.get $streamerCount))
        (then
          (local.set $sOff (i32.mul (local.get $i) (i32.const 8)))
          (local.set $iOff (i32.mul (local.get $i) (i32.const 48)))

          (local.set $diff (f64.sub (f64.load offset=5696 (local.get $sOff)) (local.get $camS)))
          (local.set $ds
            (f64.sub
              (local.get $diff)
              (f64.mul (f64.trunc (f64.div (local.get $diff) (local.get $circM))) (local.get $circM))))
          (if (f64.lt (local.get $ds) (f64.const 0.0))
            (then
              (local.set $ds (f64.add (local.get $ds) (local.get $circM)))
              (if (f64.ge (local.get $ds) (local.get $circM)) (then (local.set $ds (f64.const 0.0))))
            )
            (else
              (if (f64.ge (local.get $ds) (local.get $circM)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM)))))
            )
          )
          (if (f64.gt (local.get $ds) (local.get $halfCirc))
            (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
          )
          (local.set $ds (select (f64.const 0.0) (local.get $ds) (f64.eq (local.get $ds) (f64.const 0.0))))

          (local.set $du (f64.sub (f64.load offset=6464 (local.get $sOff)) (local.get $camU)))
          (local.set $distM (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))

          (local.set $tN
            (f64.min
              (f64.max (f64.div (f64.sub (local.get $distM) (f64.const 4.0)) (f64.const 12.0)) (f64.const 0.0))
              (f64.const 1.0)))
          (local.set $nearFade (f64.mul (f64.mul (local.get $tN) (local.get $tN)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tN)))))

          (local.set $tF
            (f64.min
              (f64.max (f64.div (f64.sub (local.get $distM) (local.get $farStart)) (local.get $farSpan)) (f64.const 0.0))
              (f64.const 1.0)))
          (local.set $farFade (f64.sub (f64.const 1.0) (f64.mul (f64.mul (local.get $tF) (local.get $tF)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tF))))))

          (local.set $distFade
            (f64.min
              (f64.max (f64.mul (local.get $nearFade) (f64.max (local.get $farFade) (f64.const 0.08))) (f64.const 0.0))
              (f64.const 1.0)))
          (local.set $distFade (select (f64.const 0.0) (local.get $distFade) (f64.eq (local.get $distFade) (f64.const 0.0))))

          (f32.store offset=320 (local.get $iOff) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=324 (local.get $iOff) (f32.demote_f64 (local.get $du)))
          (f32.store offset=328 (local.get $iOff) (f32.demote_f64 (f64.load offset=7232 (local.get $sOff))))
          (f32.store offset=332 (local.get $iOff) (f32.demote_f64 (f64.load offset=9536 (local.get $sOff))))
          (f32.store offset=336 (local.get $iOff) (f32.demote_f64 (f64.load offset=8000 (local.get $sOff))))
          (f32.store offset=340 (local.get $iOff) (f32.demote_f64 (f64.load offset=8768 (local.get $sOff))))
          (f32.store offset=344 (local.get $iOff) (f32.demote_f64 (f64.load offset=10304 (local.get $sOff))))
          (f32.store offset=348 (local.get $iOff) (f32.demote_f64 (f64.mul (f64.load offset=11072 (local.get $sOff)) (local.get $distFade))))
          (f32.store offset=352 (local.get $iOff) (f32.demote_f64 (f64.load offset=11840 (local.get $sOff))))
          (f32.store offset=356 (local.get $iOff) (f32.demote_f64 (f64.load offset=12608 (local.get $sOff))))
          (f32.store offset=360 (local.get $iOff) (f32.demote_f64 (f64.load offset=13376 (local.get $sOff))))
          (f32.store offset=364 (local.get $iOff) (f32.demote_f64 (local.get $distFade)))

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $Linst)
        )
      )
    )
    (local.get $streamerCount)
  )
)
