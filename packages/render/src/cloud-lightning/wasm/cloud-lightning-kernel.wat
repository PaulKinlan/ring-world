;; Zero-import mesoscale thunderhead cell placement, Option B window exclusion, 32-bit hashing,
;; closest-cell cap culling, and warm-frame packing kernel for `render/cloud-lightning` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic growth).
;;
;; Memory layout (byte offsets):
;;   0..63       cfgI32[16]  : [0]=cellsAround, [1]=camCellS, [2]=camCellU, [3]=seedLo,
;;                             [4]=maxCells, [5]=capped, [6]=pairs, [7]=cellsScanned(out)
;;   64..255     cfgF64[24]  : [0]=cellM, [1]=circM, [2]=halfWidthLimit, [3]=spawnThreshold,
;;                             [4]=camS, [5]=camU, [6]=minDist2, [7]=maxDist2, [8]=radiusM, [9]=ceilingAltM
;;   256..511    cellWorldS[32] (f64)
;;   512..767    cellWorldU[32] (f64)
;;   768..1023   cellDist2[32]  (f64)
;;   1024..2559  cellProps[32 * 12] (f32, 48 B stride: centerAltM, halfHeightM, halfWidthM, warmMix, freqHz, phaseRad, intensity, anvilBias, lobeSkew)
;;   2560..2623  uniforms[16]  (f32)
;;   2624..4159  instances[32 * 12] (f32, 48 B stride)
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

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $span f64)
    (local $t f64)
    (local.set $span (f64.sub (local.get $e1) (local.get $e0)))
    (if (i32.eqz (f64.gt (local.get $span) (f64.const 0.0)))
      (then (return (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $e1)))))
    )
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (local.get $span))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $isWindowStrip (param $pairs i32) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (f64.sub (local.get $sNorm) (f64.floor (local.get $sNorm))))
    (local.set $p (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))))
    (f64.ge (f64.sub (local.get $p) (f64.floor (local.get $p))) (f64.const 0.5))
  )

  (func $isInOneillWindow (param $pairs i32) (param $worldS f64) (param $circM f64) (param $halfW f64) (result i32)
    (local $sNorm f64)
    (local $marginNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (call $floorMod (f64.div (local.get $worldS) (local.get $circM)) (f64.const 1.0)))
    (local.set $marginNorm
      (f64.add
        (f64.div (f64.max (f64.const 0.0) (local.get $halfW)) (local.get $circM))
        (f64.div (f64.const 0.015) (f64.mul (f64.const 2.0) (f64.convert_i32_s (local.get $pairs))))))
    (if (call $isWindowStrip (local.get $pairs) (local.get $sNorm))
      (then (return (i32.const 1)))
    )
    (if (call $isWindowStrip (local.get $pairs) (f64.sub (local.get $sNorm) (local.get $marginNorm)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairs) (f64.add (local.get $sNorm) (local.get $marginNorm)))
  )

  (func $hashU32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const 0x9e3779b1))
          (i32.mul (local.get $b) (i32.const 0x85ebca77)))
        (i32.mul (local.get $c) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))) (i32.const 0x7feb352d)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x846ca68b)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $mixHash (param $h i32) (param $salt i32) (result i32)
    (local $x i32)
    (local.set $x (i32.mul (i32.xor (local.get $h) (local.get $salt)) (i32.const 0x7feb352d)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashUnit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 16777215))) (f64.const 5.960464477539063e-8))
  )

  ;; Rebuilds the concentric shell=1..5 mesoscale storm cell cache. Returns cellCount (0..maxCells).
  (func (export "rebuildStormGrid") (result i32)
    (local $cellsAround i32)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $seedLo i32)
    (local $maxCells i32)
    (local $capped i32)
    (local $pairs i32)
    (local $cellsScanned i32)
    (local $count i32)

    (local $cellM f64)
    (local $circM f64)
    (local $halfWidthLimit f64)
    (local $spawnThreshold f64)
    (local $camS f64)
    (local $camU f64)
    (local $minDist2 f64)
    (local $maxDist2 f64)
    (local $radiusM f64)
    (local $ceilingAltM f64)

    (local $shell i32)
    (local $duIdx i32)
    (local $dsIdx i32)
    (local $gS i32)
    (local $gU i32)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)
    (local $jitS f64)
    (local $jitU f64)
    (local $worldS f64)
    (local $worldU f64)
    (local $ds f64)
    (local $du f64)
    (local $halfC f64)
    (local $dist2 f64)
    (local $widthScale f64)
    (local $halfWidthM f64)
    (local $topAlt f64)
    (local $baseAlt f64)
    (local $halfHeightM f64)
    (local $centerAltM f64)
    (local $freqHz f64)
    (local $slot i32)
    (local $i i32)
    (local $worstIdx i32)
    (local $worstD2 f64)
    (local $d2i f64)
    (local $fOff i32)
    (local $pOff i32)

    (local.set $cellsAround (i32.load offset=0 (i32.const 0)))
    (local.set $camCellS (i32.load offset=4 (i32.const 0)))
    (local.set $camCellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLo (i32.load offset=12 (i32.const 0)))
    (local.set $maxCells (i32.load offset=16 (i32.const 0)))
    (local.set $capped (i32.load offset=20 (i32.const 0)))
    (local.set $pairs (i32.load offset=24 (i32.const 0)))

    (local.set $cellM (f64.load offset=64 (i32.const 0)))
    (local.set $circM (f64.load offset=72 (i32.const 0)))
    (local.set $halfWidthLimit (f64.load offset=80 (i32.const 0)))
    (local.set $spawnThreshold (f64.load offset=88 (i32.const 0)))
    (local.set $camS (f64.load offset=96 (i32.const 0)))
    (local.set $camU (f64.load offset=104 (i32.const 0)))
    (local.set $minDist2 (f64.load offset=112 (i32.const 0)))
    (local.set $maxDist2 (f64.load offset=120 (i32.const 0)))
    (local.set $radiusM (f64.load offset=128 (i32.const 0)))
    (local.set $ceilingAltM (f64.load offset=136 (i32.const 0)))

    (if (i32.le_s (local.get $maxCells) (i32.const 0))
      (then
        (i32.store offset=28 (i32.const 0) (i32.const 0))
        (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $maxCells) (i32.const 32))
      (then (local.set $maxCells (i32.const 32)))
    )
    (if (i32.le_s (local.get $cellsAround) (i32.const 0))
      (then (local.set $cellsAround (i32.const 1)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then
        (i32.store offset=28 (i32.const 0) (i32.const 0))
        (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $cellsScanned (i32.const 0))
    (local.set $count (i32.const 0))
    (local.set $shell (i32.const 1))

    (loop $shells
      (local.set $duIdx (i32.sub (i32.const 0) (local.get $shell)))
      (loop $dus
        (local.set $dsIdx (i32.sub (i32.const 0) (local.get $shell)))
        (loop $dss
          (block $nextCell
            (br_if $nextCell
              (i32.and
                (i32.ne (i32.trunc_f64_s (f64.abs (f64.convert_i32_s (local.get $dsIdx)))) (local.get $shell))
                (i32.ne (i32.trunc_f64_s (f64.abs (f64.convert_i32_s (local.get $duIdx)))) (local.get $shell))))
            (local.set $cellsScanned (i32.add (local.get $cellsScanned) (i32.const 1)))

            ;; floorMod(camCellS + dsIdx, cellsAround)
            (local.set $gS
              (i32.rem_s (i32.add (local.get $camCellS) (local.get $dsIdx)) (local.get $cellsAround)))
            (if (i32.lt_s (local.get $gS) (i32.const 0))
              (then (local.set $gS (i32.add (local.get $gS) (local.get $cellsAround))))
            )
            (local.set $gU (i32.add (local.get $camCellU) (local.get $duIdx)))

            (local.set $h0 (call $hashU32 (local.get $gS) (local.get $gU) (i32.xor (local.get $seedLo) (i32.const 0x4c494748))))
            (br_if $nextCell (f64.lt (call $hashUnit (local.get $h0)) (local.get $spawnThreshold)))

            (local.set $h1 (call $hashU32 (i32.xor (local.get $gS) (i32.const 0x13579bdf)) (i32.add (local.get $gU) (i32.const 17)) (i32.xor (local.get $seedLo) (i32.const 0x2468ace0))))
            (local.set $h2 (call $hashU32 (i32.add (local.get $gS) (i32.const 31)) (i32.xor (local.get $gU) (i32.const 0x55aa55aa)) (i32.xor (local.get $seedLo) (i32.const 0x9e3779b1))))

            (local.set $jitS (f64.mul (f64.mul (f64.sub (call $hashUnit (call $mixHash (local.get $h1) (i32.const 101))) (f64.const 0.5)) (f64.const 0.72)) (local.get $cellM)))
            (local.set $jitU (f64.mul (f64.mul (f64.sub (call $hashUnit (call $mixHash (local.get $h1) (i32.const 211))) (f64.const 0.5)) (f64.const 0.72)) (local.get $cellM)))

            (local.set $worldS
              (call $floorMod
                (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gS)) (f64.const 0.5)) (local.get $cellM)) (local.get $jitS))
                (local.get $circM)))
            (local.set $worldU
              (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (local.get $cellM)) (local.get $jitU)))

            (br_if $nextCell (f64.gt (f64.abs (local.get $worldU)) (local.get $halfWidthLimit)))

            (local.set $ds (call $floorMod (f64.sub (local.get $worldS) (local.get $camS)) (local.get $circM)))
            (if (f64.gt (local.get $ds) (local.get $halfC))
              (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
            )
            (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
            (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
            (br_if $nextCell (i32.or (f64.lt (local.get $dist2) (local.get $minDist2)) (f64.gt (local.get $dist2) (local.get $maxDist2))))

            (local.set $widthScale
              (f64.add (f64.const 0.75) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 307))) (f64.const 0.65))))
            (local.set $halfWidthM
              (if (result f64) (local.get $capped)
                (then (call $clamp (f64.mul (f64.mul (local.get $cellM) (f64.const 0.42)) (local.get $widthScale)) (f64.const 280.0) (f64.mul (local.get $radiusM) (f64.const 0.34))))
                (else (call $clamp (f64.mul (f64.const 1350.0) (local.get $widthScale)) (f64.const 950.0) (f64.const 2350.0)))))

            (br_if $nextCell (call $isInOneillWindow (local.get $pairs) (local.get $worldS) (local.get $circM) (local.get $halfWidthM)))

            (if (local.get $capped)
              (then
                (local.set $topAlt
                  (f64.min (local.get $ceilingAltM)
                    (f64.mul (local.get $radiusM)
                      (f64.add (f64.const 0.42) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 409))) (f64.const 0.11))))))
                (local.set $baseAlt
                  (f64.max (f64.const 320.0)
                    (f64.mul (local.get $topAlt)
                      (f64.add (f64.const 0.46) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 503))) (f64.const 0.14))))))
                (local.set $halfHeightM (f64.max (f64.const 140.0) (f64.mul (f64.sub (local.get $topAlt) (local.get $baseAlt)) (f64.const 0.5))))
                (local.set $centerAltM (f64.min (f64.sub (local.get $ceilingAltM) (local.get $halfHeightM)) (f64.add (local.get $baseAlt) (local.get $halfHeightM))))
              )
              (else
                (local.set $baseAlt (f64.add (f64.const 1550.0) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 607))) (f64.const 620.0))))
                (local.set $topAlt (f64.add (f64.const 1250.0) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 709))) (f64.const 780.0))))
                (local.set $halfHeightM (f64.mul (local.get $topAlt) (f64.const 0.5)))
                (local.set $centerAltM (f64.min (f64.sub (local.get $ceilingAltM) (local.get $halfHeightM)) (f64.add (local.get $baseAlt) (local.get $halfHeightM))))
              )
            )

            (if (i32.lt_s (local.get $count) (local.get $maxCells))
              (then
                (local.set $slot (local.get $count))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))
              )
              (else
                (local.set $worstIdx (i32.const -1))
                (local.set $worstD2 (local.get $dist2))
                (local.set $i (i32.const 0))
                (loop $findWorst
                  (local.set $d2i (f64.load offset=768 (i32.shl (local.get $i) (i32.const 3))))
                  (if (f64.gt (local.get $d2i) (local.get $worstD2))
                    (then
                      (local.set $worstD2 (local.get $d2i))
                      (local.set $worstIdx (local.get $i))
                    )
                  )
                  (local.set $i (i32.add (local.get $i) (i32.const 1)))
                  (br_if $findWorst (i32.lt_s (local.get $i) (local.get $maxCells)))
                )
                (br_if $nextCell (i32.lt_s (local.get $worstIdx) (i32.const 0)))
                (local.set $slot (local.get $worstIdx))
              )
            )

            (local.set $fOff (i32.shl (local.get $slot) (i32.const 3)))
            (local.set $pOff (i32.mul (local.get $slot) (i32.const 48)))

            (f64.store offset=256 (local.get $fOff) (local.get $worldS))
            (f64.store offset=512 (local.get $fOff) (local.get $worldU))
            (f64.store offset=768 (local.get $fOff) (local.get $dist2))

            (local.set $freqHz
              (f64.add (f64.const 0.1) (f64.mul (call $hashUnit (call $mixHash (local.get $h0) (i32.const 809))) (f64.const 0.18))))
            ;; [0]=centerAltM, [1]=halfHeightM, [2]=halfWidthM, [3]=warmMix, [4]=freqHz, [5]=phaseRad, [6]=intensity, [7]=anvilBias, [8]=lobeSkew
            (f32.store offset=1024 (local.get $pOff) (f32.demote_f64 (local.get $centerAltM)))
            (f32.store offset=1028 (local.get $pOff) (f32.demote_f64 (local.get $halfHeightM)))
            (f32.store offset=1032 (local.get $pOff) (f32.demote_f64 (local.get $halfWidthM)))
            (f32.store offset=1036 (local.get $pOff)
              (f32.demote_f64 (call $clamp01 (f64.add (f64.const 0.18) (f64.mul (call $hashUnit (call $mixHash (local.get $h1) (i32.const 1009))) (f64.const 0.68))))))
            (f32.store offset=1040 (local.get $pOff) (f32.demote_f64 (f64.min (local.get $freqHz) (f64.const 0.35))))
            (f32.store offset=1044 (local.get $pOff)
              (f32.demote_f64 (f64.mul (call $hashUnit (call $mixHash (local.get $h0) (i32.const 907))) (f64.const 6.283185307179586))))
            (f32.store offset=1048 (local.get $pOff)
              (f32.demote_f64 (f64.add (f64.const 0.55) (f64.mul (call $hashUnit (call $mixHash (local.get $h2) (i32.const 1103))) (f64.const 0.45)))))
            (f32.store offset=1052 (local.get $pOff)
              (f32.demote_f64 (f64.add (f64.const 0.35) (f64.mul (call $hashUnit (call $mixHash (local.get $h1) (i32.const 1201))) (f64.const 0.55)))))
            (f32.store offset=1056 (local.get $pOff)
              (f32.demote_f64 (f64.mul (f64.sub (call $hashUnit (call $mixHash (local.get $h0) (i32.const 1307))) (f64.const 0.5)) (f64.const 2.0))))
          )
          (local.set $dsIdx (i32.add (local.get $dsIdx) (i32.const 1)))
          (br_if $dss (i32.le_s (local.get $dsIdx) (local.get $shell)))
        )
        (local.set $duIdx (i32.add (local.get $duIdx) (i32.const 1)))
        (br_if $dus (i32.le_s (local.get $duIdx) (local.get $shell)))
      )
      (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
      (br_if $shells (i32.le_s (local.get $shell) (i32.const 5)))
    )

    (i32.store offset=28 (i32.const 0) (local.get $cellsScanned))
    (local.get $count)
  )

  ;; Packs cached storm cells into instances[32 * 12] (stride 48 B). Returns cellCount.
  (func (export "packCloudCells")
    (param $cellCount i32)
    (param $camS f64)
    (param $camU f64)
    (param $circM f64)
    (param $minDistM f64)
    (param $maxDistM f64)
    (result i32)
    (local $i i32)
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
    (local $fOff i32)
    (local $pOff i32)

    (if (i32.le_s (local.get $cellCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $cellCount) (i32.const 32))
      (then (local.set $cellCount (i32.const 32)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circM))) (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $i (i32.const 0))

    (loop $pack
      (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
      (local.set $ds (call $floorMod (f64.sub (f64.load offset=256 (local.get $fOff)) (local.get $camS)) (local.get $circM)))
      (if (f64.gt (local.get $ds) (local.get $halfC))
        (then (local.set $ds (f64.sub (local.get $ds) (local.get $circM))))
      )
      (local.set $du (f64.sub (f64.load offset=512 (local.get $fOff)) (local.get $camU)))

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

      (local.set $nearFade
        (call $smoothstep (f64.mul (local.get $minDistM) (f64.const 0.72)) (f64.mul (local.get $minDistM) (f64.const 1.45)) (local.get $distM)))
      (local.set $farFade
        (f64.sub (f64.const 1.0)
          (call $smoothstep (f64.mul (local.get $maxDistM) (f64.const 0.72)) (f64.mul (local.get $maxDistM) (f64.const 1.02)) (local.get $distM))))
      (local.set $distFade (call $clamp01 (f64.mul (local.get $nearFade) (f64.max (local.get $farFade) (f64.const 0.14)))))

      (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))
      ;; anchorAndAlt: (ds, du, centerAltM, halfHeightM)
      (f32.store offset=2624 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=2628 (local.get $pOff) (f32.demote_f64 (local.get $du)))
      (f32.store offset=2632 (local.get $pOff) (f32.load offset=1024 (local.get $pOff)))
      (f32.store offset=2636 (local.get $pOff) (f32.load offset=1028 (local.get $pOff)))
      ;; shapeAndColor: (halfWidthM, warmMix, freqHz, phaseRad)
      (f32.store offset=2640 (local.get $pOff) (f32.load offset=1032 (local.get $pOff)))
      (f32.store offset=2644 (local.get $pOff) (f32.load offset=1036 (local.get $pOff)))
      (f32.store offset=2648 (local.get $pOff) (f32.load offset=1040 (local.get $pOff)))
      (f32.store offset=2652 (local.get $pOff) (f32.load offset=1044 (local.get $pOff)))
      ;; bloomAndMeta: (intensity, anvilBias, lobeSkew, distFade)
      (f32.store offset=2656 (local.get $pOff) (f32.load offset=1048 (local.get $pOff)))
      (f32.store offset=2660 (local.get $pOff) (f32.load offset=1052 (local.get $pOff)))
      (f32.store offset=2664 (local.get $pOff) (f32.load offset=1056 (local.get $pOff)))
      (f32.store offset=2668 (local.get $pOff) (f32.demote_f64 (local.get $distFade)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pack (i32.lt_s (local.get $i) (local.get $cellCount)))
    )

    (local.get $cellCount)
  )
)
