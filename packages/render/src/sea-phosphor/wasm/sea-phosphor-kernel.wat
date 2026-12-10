;; Zero-import nocturnal bioluminescent shoreline & shallow-reef phosphorescence placement,
;; native i64 SplitMix64 hashing, O'Neill Option B window exclusion, bathymetric gradient
;; evaluator, and warm-frame instance packer for `render/sea-phosphor` (#736, #3111).
;; Static 1x 64 KiB linear memory page (65,536 bytes; fixed size, no dynamic resizing).
;;
;; Memory layout (byte offsets, maxCells = 448, maxInstances = 160):
;;   0..63          cfgI32[16]               : [0]=camCellS, [1]=camCellU, [2]=totalCellsS,
;;                                             [3]=bandPairs, [4]=cellRadius, [5]=maxInstances
;;   64..127        cfgF64[8]                : [0]=cellSizeM, [1]=circ, [2]=halfWidthM,
;;                                             [3]=maxU, [4]=probeStepM, [6]=cellTangS, [7]=cellTangU
;;   128..143       cfgU64[2]                : [0]=seedKey
;;   256..7935      packed[160*12]           (f32, 48 B stride, 7680 B)
;;   7936..9215     anchorAbsS[160]          (f64, 1280 B)
;;   9216..10495    anchorU[160]             (f64, 1280 B)
;;   10496..16895   anchorStaticF32[160*10]  (f32, 40 B stride: h, lengthM, tangS, tangU, widthM, phase, kind, hueTint, shelfWeight, pad)
;;   16896..20479   candBaseHash[448]        (i64, 3584 B)
;;   20480..24063   candCenterS[448]         (f64, 3584 B)
;;   24064..27647   candCenterU[448]         (f64, 3584 B)
;;   27648..31231   candS0AbsS[448]          (f64, 3584 B)
;;   31232..34815   candS0U[448]             (f64, 3584 B)
;;   34816..38399   candS1AbsS[448]          (f64, 3584 B)
;;   38400..41983   candS1U[448]             (f64, 3584 B)
;;   41984..43775   candS0Valid[448]         (i32, 1792 B)
;;   43776..45567   candS1Valid[448]         (i32, 1792 B)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0)))
    )
    (if (f64.eq (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.get $v)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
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

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.mul (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11))) (f64.const 0x1p-53))
  )

  (func $isWindowStrip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairsF)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isInWindow (param $circ f64) (param $pairs i32) (param $absSM f64) (result i32)
    (local $pairsF f64)
    (local $margin f64)
    (local $sNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $margin (f64.div (f64.const 0.015) (local.get $pairsF)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absSM) (local.get $circ)) (local.get $circ)))
    (if (call $isWindowStrip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1.0)))
  )

  ;; Cody-Waite PI/2 range reduction + degree-15/14 Taylor polynomial storing `(cos(theta), sin(theta))`
  ;; directly into `cfgF64[6..7]` (`cellTangS`, `cellTangU`).
  (func $storeFallbackTang (param $theta f64)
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
        (f64.store offset=112 (i32.const 0) (local.get $c))
        (f64.store offset=120 (i32.const 0) (local.get $s))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (f64.store offset=112 (i32.const 0) (f64.neg (local.get $s)))
        (f64.store offset=120 (i32.const 0) (local.get $c))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (f64.store offset=112 (i32.const 0) (f64.neg (local.get $c)))
        (f64.store offset=120 (i32.const 0) (f64.neg (local.get $s)))
        (return)
      )
    )
    (f64.store offset=112 (i32.const 0) (local.get $s))
    (f64.store offset=120 (i32.const 0) (f64.neg (local.get $c)))
  )

  ;; Scans concentric Manhattan rings [0..cellRadius], filters halfWidth/O'Neill strips,
  ;; computes native i64 SplitMix64 hashes + slot 0/1 jittered coordinates, emitting candidates.
  (func (export "prepSeaPhosphorCells") (result i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $totalCellsS i32)
    (local $bandPairs i32)
    (local $cellRadius i32)
    (local $cellSizeM f64)
    (local $circ f64)
    (local $maxU f64)
    (local $seedKey i64)
    (local $candCount i32)
    (local $ringDist i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $absDu i32)
    (local $absDs i32)
    (local $cellS i32)
    (local $cellU i32)
    (local $centerS f64)
    (local $centerU f64)
    (local $baseHash i64)
    (local $sh0 i64)
    (local $sh0_2 i64)
    (local $sh1 i64)
    (local $sh1_2 i64)
    (local $absS0 f64)
    (local $u0 f64)
    (local $s0Valid i32)
    (local $absS1 f64)
    (local $u1 f64)
    (local $s1Valid i32)
    (local $iOff i32)
    (local $fOff i32)

    (local.set $camCellS (i32.load offset=0 (i32.const 0)))
    (local.set $camCellU (i32.load offset=4 (i32.const 0)))
    (local.set $totalCellsS (i32.load offset=8 (i32.const 0)))
    (local.set $bandPairs (i32.load offset=12 (i32.const 0)))
    (local.set $cellRadius (i32.load offset=16 (i32.const 0)))
    (if
      (i32.or
        (i32.le_s (local.get $totalCellsS) (i32.const 0))
        (i32.or (i32.lt_s (local.get $cellRadius) (i32.const 0)) (i32.gt_s (local.get $cellRadius) (i32.const 10))))
      (then (return (i32.const 0)))
    )

    (local.set $cellSizeM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $maxU (f64.load offset=88 (i32.const 0)))
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $cellSizeM)))
        (i32.or
          (f64.le (local.get $cellSizeM) (f64.const 0.0))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circ)))
            (i32.or
              (f64.le (local.get $circ) (f64.const 0.0))
              (i32.or (i32.eqz (call $isFinite (local.get $maxU))) (f64.lt (local.get $maxU) (f64.const 0.0)))))))
      (then (return (i32.const 0)))
    )

    (local.set $seedKey (i64.load offset=128 (i32.const 0)))
    (local.set $candCount (i32.const 0))
    (local.set $ringDist (i32.const 0))

    (loop $Lring
      (if (i32.le_s (local.get $ringDist) (local.get $cellRadius))
        (then
          (local.set $duCell (i32.sub (i32.const 0) (local.get $ringDist)))
          (loop $Ldu
            (if (i32.le_s (local.get $duCell) (local.get $ringDist))
              (then
                (local.set $absDu (select (local.get $duCell) (i32.sub (i32.const 0) (local.get $duCell)) (i32.ge_s (local.get $duCell) (i32.const 0))))
                (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringDist)))
                (loop $Lds
                  (if (i32.le_s (local.get $dsCell) (local.get $ringDist))
                    (then
                      (block $skipCell
                        (local.set $absDs (select (local.get $dsCell) (i32.sub (i32.const 0) (local.get $dsCell)) (i32.ge_s (local.get $dsCell) (i32.const 0))))
                        (if (i32.ne (select (local.get $absDs) (local.get $absDu) (i32.ge_s (local.get $absDs) (local.get $absDu))) (local.get $ringDist))
                          (then (br $skipCell))
                        )
                        (local.set $cellS (i32.rem_s (i32.add (local.get $camCellS) (local.get $dsCell)) (local.get $totalCellsS)))
                        (if (i32.lt_s (local.get $cellS) (i32.const 0))
                          (then (local.set $cellS (i32.add (local.get $cellS) (local.get $totalCellsS))))
                        )
                        (local.set $cellU (i32.add (local.get $camCellU) (local.get $duCell)))
                        (local.set $centerU (f64.mul (f64.add (f64.convert_i32_s (local.get $cellU)) (f64.const 0.5)) (local.get $cellSizeM)))
                        (if (f64.gt (f64.abs (local.get $centerU)) (local.get $maxU))
                          (then (br $skipCell))
                        )
                        (local.set $centerS
                          (call $floorMod
                            (f64.mul (f64.add (f64.convert_i32_s (local.get $cellS)) (f64.const 0.5)) (local.get $cellSizeM))
                            (local.get $circ)))
                        (if (i32.gt_s (local.get $bandPairs) (i32.const 0))
                          (then
                            (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $centerS))
                              (then (br $skipCell))
                            )
                          )
                        )
                        (if (i32.ge_s (local.get $candCount) (i32.const 448))
                          (then (br $skipCell))
                        )

                        (local.set $baseHash
                          (call $mix64
                            (i64.xor
                              (i64.xor
                                (local.get $seedKey)
                                (i64.mul (i64.extend_i32_s (local.get $cellS)) (i64.const 0x9e3779b185ebca87)))
                              (i64.mul (i64.extend_i32_s (local.get $cellU)) (i64.const 0xc2b2ae3d27d4eb4f)))))

                        ;; Precompute slot 0 validity & jittered coords
                        (local.set $sh0 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x2545f4914f6cdd1d))))
                        (local.set $sh0_2 (call $mix64 (i64.xor (local.get $sh0) (i64.const 0x94d049bb133111eb))))
                        (local.set $absS0
                          (call $floorMod
                            (f64.add
                              (local.get $centerS)
                              (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh0)) (f64.const 0.5)) (local.get $cellSizeM)) (f64.const 0.72)))
                            (local.get $circ)))
                        (local.set $u0
                          (f64.add
                            (local.get $centerU)
                            (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh0_2)) (f64.const 0.5)) (local.get $cellSizeM)) (f64.const 0.72))))
                        (local.set $s0Valid (f64.le (f64.abs (local.get $u0)) (local.get $maxU)))
                        (if (i32.and (local.get $s0Valid) (i32.gt_s (local.get $bandPairs) (i32.const 0)))
                          (then
                            (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $absS0))
                              (then (local.set $s0Valid (i32.const 0)))
                            )
                          )
                        )

                        ;; Precompute slot 1 validity & jittered coords (0.62 sparsity gate)
                        (local.set $sh1 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x4a8be9229ed9ba3a))))
                        (local.set $s1Valid (f64.le (call $u01 (local.get $sh1)) (f64.const 0.62)))
                        (if (local.get $s1Valid)
                          (then
                            (local.set $sh1_2 (call $mix64 (i64.xor (local.get $sh1) (i64.const 0x94d049bb133111eb))))
                            (local.set $absS1
                              (call $floorMod
                                (f64.add
                                  (local.get $centerS)
                                  (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh1)) (f64.const 0.5)) (local.get $cellSizeM)) (f64.const 0.72)))
                                (local.get $circ)))
                            (local.set $u1
                              (f64.add
                                (local.get $centerU)
                                (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh1_2)) (f64.const 0.5)) (local.get $cellSizeM)) (f64.const 0.72))))
                            (local.set $s1Valid (f64.le (f64.abs (local.get $u1)) (local.get $maxU)))
                            (if (i32.and (local.get $s1Valid) (i32.gt_s (local.get $bandPairs) (i32.const 0)))
                              (then
                                (if (call $isInWindow (local.get $circ) (local.get $bandPairs) (local.get $absS1))
                                  (then (local.set $s1Valid (i32.const 0)))
                                )
                              )
                            )
                          )
                        )

                        (local.set $iOff (i32.mul (local.get $candCount) (i32.const 4)))
                        (local.set $fOff (i32.mul (local.get $candCount) (i32.const 8)))
                        (i64.store offset=16896 (local.get $fOff) (local.get $baseHash))
                        (f64.store offset=20480 (local.get $fOff) (local.get $centerS))
                        (f64.store offset=24064 (local.get $fOff) (local.get $centerU))
                        (f64.store offset=27648 (local.get $fOff) (local.get $absS0))
                        (f64.store offset=31232 (local.get $fOff) (local.get $u0))
                        (f64.store offset=34816 (local.get $fOff) (local.get $absS1))
                        (f64.store offset=38400 (local.get $fOff) (local.get $u1))
                        (i32.store offset=41984 (local.get $iOff) (local.get $s0Valid))
                        (i32.store offset=43776 (local.get $iOff) (local.get $s1Valid))
                        (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                      )
                      (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                      (br $Lds)
                    )
                  )
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $Ldu)
              )
            )
          )
          (local.set $ringDist (i32.add (local.get $ringDist) (i32.const 1)))
          (br $Lring)
        )
      )
    )
    (local.get $candCount)
  )

  ;; Emits anchor at `count` given slot hash pair (`sh`, `sh2`), `absS`, `u`, `hPatch`, `tangS`, `tangU`.
  (func $emitAnchor
    (param $count i32) (param $sh i64) (param $sh2 i64)
    (param $absS f64) (param $u f64) (param $hPatch f64) (param $tangS f64) (param $tangU f64)
    (local $sh3 i64)
    (local $kind i32)
    (local $shallowPeak f64)
    (local $deepFade f64)
    (local $shoreFade f64)
    (local $shelfWeight f64)
    (local $rLen f64)
    (local $rWid f64)
    (local $aOff i32)
    (local $sOff i32)

    (local.set $sh3 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0xbf58476d1ce4e5b9))))
    (local.set $kind (select (i32.const 0) (i32.const 1) (f64.ge (local.get $hPatch) (f64.const -3.8))))
    (local.set $shallowPeak (f64.sub (f64.const 1.0) (f64.mul (call $smoothstep (f64.const 0.5) (f64.const 2.5) (local.get $hPatch)) (f64.const 0.45))))
    (local.set $deepFade (call $smoothstep (f64.const -14.0) (f64.const -4.0) (local.get $hPatch)))
    (local.set $shoreFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.8) (f64.const 2.5) (local.get $hPatch))))
    (local.set $shelfWeight
      (call $clamp01
        (f64.max
          (f64.const 0.28)
          (f64.mul (f64.mul (local.get $shallowPeak) (local.get $deepFade)) (local.get $shoreFade)))))

    (local.set $rLen (call $u01 (local.get $sh3)))
    (local.set $rWid (call $u01 (call $mix64 (i64.xor (local.get $sh3) (i64.const 0x7777)))))

    (local.set $aOff (i32.mul (local.get $count) (i32.const 8)))
    (local.set $sOff (i32.mul (local.get $count) (i32.const 40)))
    (f64.store offset=7936 (local.get $aOff) (local.get $absS))
    (f64.store offset=9216 (local.get $aOff) (local.get $u))
    (f32.store offset=10496 (local.get $sOff) (f32.demote_f64 (f64.max (f64.const 0.12) (f64.add (local.get $hPatch) (f64.const 0.14)))))
    (f32.store offset=10500 (local.get $sOff)
      (f32.demote_f64
        (select
          (f64.add (f64.const 22.0) (f64.mul (local.get $rLen) (f64.const 24.0)))
          (f64.add (f64.const 20.0) (f64.mul (local.get $rLen) (f64.const 18.0)))
          (i32.eq (local.get $kind) (i32.const 0)))))
    (f32.store offset=10504 (local.get $sOff) (f32.demote_f64 (local.get $tangS)))
    (f32.store offset=10508 (local.get $sOff) (f32.demote_f64 (local.get $tangU)))
    (f32.store offset=10512 (local.get $sOff)
      (f32.demote_f64
        (select
          (f64.add (f64.const 7.5) (f64.mul (local.get $rWid) (f64.const 6.5)))
          (f64.add (f64.const 14.0) (f64.mul (local.get $rWid) (f64.const 12.0)))
          (i32.eq (local.get $kind) (i32.const 0)))))
    (f32.store offset=10516 (local.get $sOff) (f32.demote_f64 (call $u01 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0x3333))))))
    (f32.store offset=10520 (local.get $sOff) (f32.convert_i32_s (local.get $kind)))
    (f32.store offset=10524 (local.get $sOff) (f32.demote_f64 (call $u01 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x5555))))))
    (f32.store offset=10528 (local.get $sOff) (f32.demote_f64 (local.get $shelfWeight)))
  )

  ;; Evaluates local bathymetric gradient & slope filter, stores tangent into cfgF64[6..7],
  ;; and emits slot 0 anchor if valid. Returns `-1` when cell fails slope/finite gate.
  (func (export "evalSeaPhosphorCell0")
    (param $candIdx i32) (param $hCenter f64) (param $hSp f64) (param $hSm f64) (param $hUp f64) (param $hUm f64) (param $count i32)
    (result i32)
    (local $maxInstances i32)
    (local $probeStepM f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $slope f64)
    (local $tangS f64)
    (local $tangU f64)
    (local $fOff i32)
    (local $baseHash i64)
    (local $sh0 i64)
    (local $sh0_2 i64)

    (local.set $maxInstances (i32.load offset=20 (i32.const 0)))
    (if
      (i32.or
        (i32.lt_s (local.get $candIdx) (i32.const 0))
        (i32.or
          (i32.ge_s (local.get $candIdx) (i32.const 448))
          (i32.or (i32.lt_s (local.get $count) (i32.const 0)) (i32.ge_s (local.get $count) (local.get $maxInstances)))))
      (then (return (i32.const -1)))
    )
    (if (i32.or (i32.le_s (local.get $maxInstances) (i32.const 0)) (i32.gt_s (local.get $maxInstances) (i32.const 160)))
      (then (return (i32.const -1)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $hCenter)))
        (i32.or
          (f64.lt (local.get $hCenter) (f64.const -14.0))
          (i32.or
            (f64.gt (local.get $hCenter) (f64.const 2.5))
            (i32.or
              (i32.eqz (call $isFinite (local.get $hSp)))
              (i32.or
                (i32.eqz (call $isFinite (local.get $hSm)))
                (i32.or (i32.eqz (call $isFinite (local.get $hUp))) (i32.eqz (call $isFinite (local.get $hUm)))))))))
      (then (return (i32.const -1)))
    )

    (local.set $probeStepM (f64.load offset=96 (i32.const 0)))
    (if (i32.or (i32.eqz (call $isFinite (local.get $probeStepM))) (f64.le (local.get $probeStepM) (f64.const 0.0)))
      (then (return (i32.const -1)))
    )

    (local.set $gradS (f64.div (f64.sub (local.get $hSp) (local.get $hSm)) (f64.mul (f64.const 2.0) (local.get $probeStepM))))
    (local.set $gradU (f64.div (f64.sub (local.get $hUp) (local.get $hUm)) (f64.mul (f64.const 2.0) (local.get $probeStepM))))
    (local.set $slope (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
    (if (f64.gt (local.get $slope) (f64.const 0.65))
      (then (return (i32.const -1)))
    )

    (local.set $fOff (i32.mul (local.get $candIdx) (i32.const 8)))
    (local.set $baseHash (i64.load offset=16896 (local.get $fOff)))
    (if (f64.gt (local.get $slope) (f64.const 0.012))
      (then
        (local.set $tangS (f64.div (f64.neg (local.get $gradU)) (local.get $slope)))
        (local.set $tangU (f64.div (local.get $gradS) (local.get $slope)))
        (f64.store offset=112 (i32.const 0) (local.get $tangS))
        (f64.store offset=120 (i32.const 0) (local.get $tangU))
      )
      (else
        (call $storeFallbackTang
          (f64.mul
            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x1111)))) (f64.const 3.141592653589793))
            (f64.const 2.0)))
        (local.set $tangS (f64.load offset=112 (i32.const 0)))
        (local.set $tangU (f64.load offset=120 (i32.const 0)))
      )
    )

    (if (i32.eqz (i32.load offset=41984 (i32.mul (local.get $candIdx) (i32.const 4))))
      (then (return (local.get $count)))
    )

    (local.set $sh0 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x2545f4914f6cdd1d))))
    (local.set $sh0_2 (call $mix64 (i64.xor (local.get $sh0) (i64.const 0x94d049bb133111eb))))
    (call $emitAnchor
      (local.get $count)
      (local.get $sh0)
      (local.get $sh0_2)
      (f64.load offset=27648 (local.get $fOff))
      (f64.load offset=31232 (local.get $fOff))
      (local.get $hCenter)
      (local.get $tangS)
      (local.get $tangU))
    (i32.add (local.get $count) (i32.const 1))
  )

  ;; Emits slot 1 anchor if `hPatch1` is within shelf bounds using stored `cfgF64[6..7]` tangent.
  (func (export "evalSeaPhosphorCell1")
    (param $candIdx i32) (param $hPatch1 f64) (param $count i32)
    (result i32)
    (local $maxInstances i32)
    (local $fOff i32)
    (local $baseHash i64)
    (local $sh1 i64)
    (local $sh1_2 i64)

    (local.set $maxInstances (i32.load offset=20 (i32.const 0)))
    (if
      (i32.or
        (i32.lt_s (local.get $candIdx) (i32.const 0))
        (i32.or
          (i32.ge_s (local.get $candIdx) (i32.const 448))
          (i32.or
            (i32.le_s (local.get $maxInstances) (i32.const 0))
            (i32.or
              (i32.gt_s (local.get $maxInstances) (i32.const 160))
              (i32.or (i32.lt_s (local.get $count) (i32.const 0)) (i32.ge_s (local.get $count) (local.get $maxInstances)))))))
      (then (return (local.get $count)))
    )
    (if (i32.eqz (i32.load offset=43776 (i32.mul (local.get $candIdx) (i32.const 4))))
      (then (return (local.get $count)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $hPatch1))) (i32.or (f64.lt (local.get $hPatch1) (f64.const -14.0)) (f64.gt (local.get $hPatch1) (f64.const 2.5))))
      (then (return (local.get $count)))
    )

    (local.set $fOff (i32.mul (local.get $candIdx) (i32.const 8)))
    (local.set $baseHash (i64.load offset=16896 (local.get $fOff)))
    (local.set $sh1 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x4a8be9229ed9ba3a))))
    (local.set $sh1_2 (call $mix64 (i64.xor (local.get $sh1) (i64.const 0x94d049bb133111eb))))
    (call $emitAnchor
      (local.get $count)
      (local.get $sh1)
      (local.get $sh1_2)
      (f64.load offset=34816 (local.get $fOff))
      (f64.load offset=38400 (local.get $fOff))
      (local.get $hPatch1)
      (f64.load offset=112 (i32.const 0))
      (f64.load offset=120 (i32.const 0)))
    (i32.add (local.get $count) (i32.const 1))
  )

  ;; Tight warm-frame visible-anchor selector & direct 48 B instance packer into `scratch.packed`.
  (func (export "packSeaPhosphorInstances")
    (param $anchorCount i32) (param $cappedMax i32)
    (param $wrappedCamS f64) (param $camU f64) (param $circ f64) (param $altLift f64)
    (result i32)
    (local $halfC f64)
    (local $fadeStart f64)
    (local $fadeSpan f64)
    (local $visible i32)
    (local $i i32)
    (local $aOff i32)
    (local $sOff i32)
    (local $oOff i32)
    (local $diff f64)
    (local $ds f64)
    (local $du f64)
    (local $d2 f64)
    (local $t f64)
    (local $distFade f64)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.gt_s (local.get $anchorCount) (i32.const 160)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.le_s (local.get $cappedMax) (i32.const 0)) (i32.gt_s (local.get $cappedMax) (i32.const 160)))
      (then (return (i32.const 0)))
    )
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $wrappedCamS)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $camU)))
          (i32.or
            (i32.eqz (call $isFinite (local.get $circ)))
            (i32.or (f64.le (local.get $circ) (f64.const 0.0)) (i32.eqz (call $isFinite (local.get $altLift)))))))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $circ)))
    (local.set $fadeStart (f64.mul (f64.const 480.0) (f64.const 0.62)))
    (local.set $fadeSpan (f64.sub (f64.const 480.0) (local.get $fadeStart)))
    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))

    (loop $Lpack
      (if (i32.and (i32.lt_s (local.get $i) (local.get $anchorCount)) (i32.lt_s (local.get $visible) (local.get $cappedMax)))
        (then
          (block $nextAnchor
            (local.set $aOff (i32.mul (local.get $i) (i32.const 8)))
            (local.set $diff (f64.sub (f64.load offset=7936 (local.get $aOff)) (local.get $wrappedCamS)))
            (local.set $ds
              (f64.sub
                (local.get $diff)
                (f64.mul (f64.trunc (f64.div (local.get $diff) (local.get $circ))) (local.get $circ))))
            (if (f64.lt (local.get $ds) (f64.const 0.0))
              (then
                (local.set $ds (f64.add (local.get $ds) (local.get $circ)))
                (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.const 0.0))))
              )
              (else
                (if (f64.ge (local.get $ds) (local.get $circ)) (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ)))))
              )
            )
            (if (f64.gt (local.get $ds) (local.get $halfC))
              (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
            )
            (local.set $ds (select (f64.const 0.0) (local.get $ds) (f64.eq (local.get $ds) (f64.const 0.0))))

            (local.set $du (f64.sub (f64.load offset=9216 (local.get $aOff)) (local.get $camU)))
            (local.set $d2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
            (if (f64.gt (local.get $d2) (f64.const 230400.0))
              (then (br $nextAnchor))
            )

            (local.set $t
              (f64.min
                (f64.max (f64.div (f64.sub (f64.sqrt (local.get $d2)) (local.get $fadeStart)) (local.get $fadeSpan)) (f64.const 0.0))
                (f64.const 1.0)))
            (local.set $distFade (f64.sub (f64.const 1.0) (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))))
            (if (f64.le (local.get $distFade) (f64.const 0.005))
              (then (br $nextAnchor))
            )

            (local.set $sOff (i32.mul (local.get $i) (i32.const 40)))
            (local.set $oOff (i32.mul (local.get $visible) (i32.const 48)))

            (f32.store offset=256 (local.get $oOff) (f32.demote_f64 (local.get $ds)))
            (f32.store offset=260 (local.get $oOff) (f32.demote_f64 (local.get $du)))
            (f32.store offset=264 (local.get $oOff) (f32.demote_f64 (f64.add (f64.promote_f32 (f32.load offset=10496 (local.get $sOff))) (local.get $altLift))))
            (f32.store offset=268 (local.get $oOff) (f32.load offset=10500 (local.get $sOff)))
            (f32.store offset=272 (local.get $oOff) (f32.load offset=10504 (local.get $sOff)))
            (f32.store offset=276 (local.get $oOff) (f32.load offset=10508 (local.get $sOff)))
            (f32.store offset=280 (local.get $oOff) (f32.load offset=10512 (local.get $sOff)))
            (f32.store offset=284 (local.get $oOff) (f32.load offset=10516 (local.get $sOff)))
            (f32.store offset=288 (local.get $oOff) (f32.load offset=10520 (local.get $sOff)))
            (f32.store offset=292 (local.get $oOff) (f32.load offset=10524 (local.get $sOff)))
            (f32.store offset=296 (local.get $oOff) (f32.load offset=10528 (local.get $sOff)))
            (f32.store offset=300 (local.get $oOff) (f32.demote_f64 (local.get $distFade)))

            (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $Lpack)
        )
      )
    )
    (local.get $visible)
  )
)
