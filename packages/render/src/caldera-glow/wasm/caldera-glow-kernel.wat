;; Zero-import volcanic caldera vent & fissure placement, concentric grid scanning,
;; 32-bit coordinate hashing, O'Neill Option B window exclusion, relief/concavity checks,
;; and warm-frame packing kernel for `render/caldera-glow` (#736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic resizing).
;;
;; Memory layout (byte offsets):
;;   0..63         cfgI32[16]        : [0]=totalCellsS, [1]=cellS, [2]=cellU, [3]=seedLow,
;;                                     [4]=bands, [5]=cap, [6]=offsetCount
;;   64..255       cfgF64[24]        : [0]=cellM, [1]=circ, [2]=halfW, [3]=selectChance, [4]=minRelief
;;   256..767      ventWorldS[64]    (f64)
;;   768..1279     ventWorldU[64]    (f64)
;;   1280..4351    ventProps[64*6]   (f64, 48 B stride: baseH, halfWidthM, heightM, heatCore, phase, pulseHz)
;;   4352..4415    uniforms[16]      (f32)
;;   4416..6463    instances[64*8]   (f32, 32 B stride)
;;   6528..7551    offDs[256]        (i32)
;;   7552..8575    offDu[256]        (i32)
;;   8576..10623   candWorldS[256]   (f64)
;;   10624..12671  candWorldU[256]   (f64)
;;   12672..14719  candHalfW[256]    (f64)
;;   14720..16767  candSizeHash[256] (f64)
;;   16768..17791  candGS[256]       (i32)
;;   17792..18815  candGU[256]       (i32)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $lo)))
    )
    (if (f64.le (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.ge (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (local.get $v)
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $hash2u (param $ix i32) (param $iy i32) (param $seedLow i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (i32.mul (local.get $seedLow) (i32.const 1274126177))))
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

  (func $isInWindow (param $circ f64) (param $pairs i32) (param $worldSM f64) (param $halfW f64) (result i32)
    (local $pairsF f64)
    (local $marginM f64)
    (local $padM f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $marginM (f64.mul (f64.div (f64.const 0.015) (local.get $pairsF)) (local.get $circ)))
    (local.set $padM (f64.add (f64.max (f64.const 0.0) (local.get $halfW)) (local.get $marginM)))
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.div (local.get $worldSM) (local.get $circ)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (if (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.div (f64.sub (local.get $worldSM) (local.get $padM)) (local.get $circ)) (f64.const 1.0)))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (local.get $pairsF) (call $floorMod (f64.div (f64.add (local.get $worldSM) (local.get $padM)) (local.get $circ)) (f64.const 1.0)))
  )

  ;; Scans concentric offsets `0..offsetCount-1`, filters bounds + selection hash + Option B window
  ;; exclusion, and emits candidate cells cleanly into cand* arrays.
  (func (export "prepCalderaCells") (result i32)
    (local $totalCellsS i32)
    (local $cellS i32)
    (local $cellU i32)
    (local $seedLow i32)
    (local $bands i32)
    (local $offsetCount i32)
    (local $cellM f64)
    (local $circ f64)
    (local $halfW f64)
    (local $selectChance f64)
    (local $totalCellsSF f64)
    (local $i i32)
    (local $candCount i32)
    (local $offByte i32)
    (local $ds i32)
    (local $du i32)
    (local $gS i32)
    (local $gU i32)
    (local $uCenter f64)
    (local $jS f64)
    (local $jU f64)
    (local $worldS f64)
    (local $worldU f64)
    (local $sizeHash f64)
    (local $halfWidthM f64)
    (local $fOff i32)
    (local $iOff i32)

    (local.set $totalCellsS (i32.load offset=0 (i32.const 0)))
    (local.set $cellS (i32.load offset=4 (i32.const 0)))
    (local.set $cellU (i32.load offset=8 (i32.const 0)))
    (local.set $seedLow (i32.load offset=12 (i32.const 0)))
    (local.set $bands (i32.load offset=16 (i32.const 0)))
    (local.set $offsetCount (i32.load offset=24 (i32.const 0)))

    (local.set $cellM (f64.load offset=64 (i32.const 0)))
    (local.set $circ (f64.load offset=72 (i32.const 0)))
    (local.set $halfW (f64.load offset=80 (i32.const 0)))
    (local.set $selectChance (f64.load offset=88 (i32.const 0)))

    (if (i32.le_s (local.get $totalCellsS) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.le_s (local.get $offsetCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $offsetCount) (i32.const 256))
      (then (local.set $offsetCount (i32.const 256)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $cellM))) (f64.le (local.get $cellM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (call $isFinite (local.get $halfW)))
      (then (return (i32.const 0)))
    )

    (local.set $totalCellsSF (f64.convert_i32_s (local.get $totalCellsS)))
    (local.set $i (i32.const 0))
    (local.set $candCount (i32.const 0))

    (loop $scanLoop
      (block $nextCell
        (if (i32.ge_s (local.get $candCount) (i32.const 256))
          (then (br $nextCell))
        )
        (local.set $offByte (i32.shl (local.get $i) (i32.const 2)))
        (local.set $ds (i32.load offset=6528 (local.get $offByte)))
        (local.set $du (i32.load offset=7552 (local.get $offByte)))

        (local.set $gS
          (i32.trunc_f64_s
            (call $floorMod (f64.convert_i32_s (i32.add (local.get $cellS) (local.get $ds))) (local.get $totalCellsSF))))
        (local.set $gU (i32.add (local.get $cellU) (local.get $du)))
        (local.set $uCenter (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (local.get $cellM)))
        (if (f64.gt (f64.abs (local.get $uCenter)) (local.get $halfW))
          (then (br $nextCell))
        )

        (if (f64.gt (call $hash2u (local.get $gS) (local.get $gU) (local.get $seedLow)) (local.get $selectChance))
          (then (br $nextCell))
        )

        (local.set $jS
          (f64.mul
            (f64.sub
              (call $hash2u (i32.add (local.get $gS) (i32.const 17)) (i32.sub (local.get $gU) (i32.const 31)) (i32.xor (local.get $seedLow) (i32.const -1640531527))) ;; 0x9e3779b9
              (f64.const 0.5))
            (f64.const 0.72)))
        (local.set $jU
          (f64.mul
            (f64.sub
              (call $hash2u (i32.sub (local.get $gS) (i32.const 43)) (i32.add (local.get $gU) (i32.const 29)) (i32.xor (local.get $seedLow) (i32.const 2135587861))) ;; 0x7f4a7c15
              (f64.const 0.5))
            (f64.const 0.72)))

        (local.set $worldS
          (call $floorMod
            (f64.mul (f64.add (f64.add (f64.convert_i32_s (local.get $gS)) (f64.const 0.5)) (local.get $jS)) (local.get $cellM))
            (local.get $circ)))
        (local.set $worldU
          (call $clamp
            (f64.add (local.get $uCenter) (f64.mul (local.get $jU) (local.get $cellM)))
            (f64.neg (local.get $halfW))
            (local.get $halfW)))

        (local.set $sizeHash
          (call $hash2u (i32.add (local.get $gS) (i32.const 73)) (i32.add (local.get $gU) (i32.const 19)) (i32.xor (local.get $seedLow) (i32.const 608135816)))) ;; 0x243f6a88
        (local.set $halfWidthM (f64.add (f64.const 9.0) (f64.mul (local.get $sizeHash) (f64.const 15.0))))

        (if (i32.gt_s (local.get $bands) (i32.const 0))
          (then
            (if (call $isInWindow (local.get $circ) (local.get $bands) (local.get $worldS) (local.get $halfWidthM))
              (then (br $nextCell))
            )
          )
        )

        (local.set $fOff (i32.shl (local.get $candCount) (i32.const 3)))
        (local.set $iOff (i32.shl (local.get $candCount) (i32.const 2)))
        (f64.store offset=8576 (local.get $fOff) (local.get $worldS))
        (f64.store offset=10624 (local.get $fOff) (local.get $worldU))
        (f64.store offset=12672 (local.get $fOff) (local.get $halfWidthM))
        (f64.store offset=14720 (local.get $fOff) (local.get $sizeHash))
        (i32.store offset=16768 (local.get $iOff) (local.get $gS))
        (i32.store offset=17792 (local.get $iOff) (local.get $gU))
        (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $scanLoop (i32.lt_s (local.get $i) (local.get $offsetCount)))
    )

    (local.get $candCount)
  )

  ;; Evaluates 4-point relief & crater concavity on candidate `$candIdx`, checks threshold/cap,
  ;; and stores accepted volcanic vent record into linear memory.
  (func (export "evalCalderaCell")
    (param $candIdx i32)
    (param $hC f64)
    (param $hP f64)
    (param $hM f64)
    (param $hU1 f64)
    (param $hU2 f64)
    (param $count i32)
    (result i32)

    (local $seedLow i32)
    (local $cap i32)
    (local $minRelief f64)
    (local $maxNeighbor f64)
    (local $minNeighbor f64)
    (local $relief f64)
    (local $concavity f64)
    (local $fOff i32)
    (local $iOff i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $halfWidthM f64)
    (local $sizeHash f64)
    (local $gS i32)
    (local $gU i32)
    (local $hPhase f64)
    (local $hHeat f64)
    (local $vOff i32)
    (local $pOff i32)

    (local.set $cap (i32.load offset=20 (i32.const 0)))
    (if (i32.le_s (local.get $cap) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $cap) (i32.const 64))
      (then (local.set $cap (i32.const 64)))
    )
    (if (i32.lt_s (local.get $count) (i32.const 0))
      (then (local.set $count (i32.const 0)))
    )
    (if (i32.ge_s (local.get $count) (local.get $cap))
      (then (return (local.get $cap)))
    )
    (if (i32.or (i32.lt_s (local.get $candIdx) (i32.const 0)) (i32.ge_s (local.get $candIdx) (i32.const 256)))
      (then (return (local.get $count)))
    )

    (if (i32.eqz (call $isFinite (local.get $hC))) (then (return (local.get $count))))
    (if
      (i32.or
        (i32.eqz (call $isFinite (local.get $hP)))
        (i32.or
          (i32.eqz (call $isFinite (local.get $hM)))
          (i32.or (i32.eqz (call $isFinite (local.get $hU1))) (i32.eqz (call $isFinite (local.get $hU2))))))
      (then (return (local.get $count)))
    )

    (local.set $seedLow (i32.load offset=12 (i32.const 0)))
    (local.set $minRelief (f64.load offset=96 (i32.const 0)))

    (local.set $maxNeighbor
      (f64.max (local.get $hP) (f64.max (local.get $hM) (f64.max (local.get $hU1) (local.get $hU2)))))
    (local.set $minNeighbor
      (f64.min (local.get $hP) (f64.min (local.get $hM) (f64.min (local.get $hU1) (local.get $hU2)))))
    (local.set $relief (f64.sub (local.get $maxNeighbor) (local.get $minNeighbor)))
    (local.set $concavity
      (f64.sub
        (f64.mul (f64.const 0.25) (f64.add (f64.add (f64.add (local.get $hP) (local.get $hM)) (local.get $hU1)) (local.get $hU2)))
        (local.get $hC)))
    (if (i32.and (f64.lt (local.get $relief) (local.get $minRelief)) (f64.lt (local.get $concavity) (f64.const 0.75)))
      (then (return (local.get $count)))
    )

    (local.set $fOff (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $iOff (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $worldS (f64.load offset=8576 (local.get $fOff)))
    (local.set $worldU (f64.load offset=10624 (local.get $fOff)))
    (local.set $halfWidthM (f64.load offset=12672 (local.get $fOff)))
    (local.set $sizeHash (f64.load offset=14720 (local.get $fOff)))
    (local.set $gS (i32.load offset=16768 (local.get $iOff)))
    (local.set $gU (i32.load offset=17792 (local.get $iOff)))

    (local.set $hPhase
      (call $hash2u (i32.sub (local.get $gS) (i32.const 11)) (i32.add (local.get $gU) (i32.const 67)) (i32.xor (local.get $seedLow) (i32.const -2048144789)))) ;; 0x85ebca6b
    (local.set $hHeat
      (call $hash2u (i32.add (local.get $gS) (i32.const 97)) (i32.sub (local.get $gU) (i32.const 53)) (i32.xor (local.get $seedLow) (i32.const -1028477387)))) ;; 0xc2b2ae35

    (local.set $vOff (i32.shl (local.get $count) (i32.const 3)))
    (f64.store offset=256 (local.get $vOff) (local.get $worldS))
    (f64.store offset=768 (local.get $vOff) (local.get $worldU))

    (local.set $pOff (i32.mul (local.get $count) (i32.const 48)))
    (f64.store offset=1280 (local.get $pOff)
      (f64.add (f64.add (local.get $hC) (f64.const 1.4)) (f64.mul (local.get $hHeat) (f64.const 1.8))))
    (f64.store offset=1288 (local.get $pOff) (local.get $halfWidthM))
    (f64.store offset=1296 (local.get $pOff) (f64.add (f64.const 11.0) (f64.mul (local.get $sizeHash) (f64.const 15.0))))
    (f64.store offset=1304 (local.get $pOff)
      (call $clamp
        (f64.add (f64.add (f64.const 0.62) (f64.mul (local.get $hHeat) (f64.const 0.38)))
          (f64.mul (f64.max (f64.const 0.0) (local.get $concavity)) (f64.const 0.02)))
        (f64.const 0.55)
        (f64.const 1.0)))
    (f64.store offset=1312 (local.get $pOff) (f64.mul (local.get $hPhase) (f64.const 6.283185307179586)))
    (f64.store offset=1320 (local.get $pOff) (f64.add (f64.const 0.12) (f64.mul (local.get $hHeat) (f64.const 0.16))))

    (i32.add (local.get $count) (i32.const 1))
  )

  ;; Packs cached caldera vents relative to live camera position (32 B instance stride).
  (func (export "packCalderaVents")
    (param $ventCount i32)
    (param $camS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)

    (local $i i32)
    (local $vOff i32)
    (local $pOff i32)
    (local $outOff i32)
    (local $halfC f64)
    (local $ds f64)

    (if (i32.le_s (local.get $ventCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $ventCount) (i32.const 64))
      (then (local.set $ventCount (i32.const 64)))
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $i (i32.const 0))

    (loop $packLoop
      (local.set $vOff (i32.shl (local.get $i) (i32.const 3)))
      (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))
      (local.set $outOff (i32.shl (local.get $i) (i32.const 5)))

      (local.set $ds
        (f64.sub
          (call $floorMod
            (f64.add (f64.sub (f64.load offset=256 (local.get $vOff)) (local.get $camS)) (local.get $halfC))
            (local.get $circ))
          (local.get $halfC)))

      (f32.store offset=4416 (local.get $outOff) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=4420 (local.get $outOff) (f32.demote_f64 (f64.sub (f64.load offset=768 (local.get $vOff)) (local.get $camU))))
      (f32.store offset=4424 (local.get $outOff) (f32.demote_f64 (f64.load offset=1280 (local.get $pOff))))
      (f32.store offset=4428 (local.get $outOff) (f32.demote_f64 (f64.load offset=1288 (local.get $pOff))))
      (f32.store offset=4432 (local.get $outOff) (f32.demote_f64 (f64.load offset=1296 (local.get $pOff))))
      (f32.store offset=4436 (local.get $outOff) (f32.demote_f64 (f64.load offset=1304 (local.get $pOff))))
      (f32.store offset=4440 (local.get $outOff) (f32.demote_f64 (f64.load offset=1312 (local.get $pOff))))
      (f32.store offset=4444 (local.get $outOff) (f32.demote_f64 (f64.load offset=1320 (local.get $pOff))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $packLoop (i32.lt_s (local.get $i) (local.get $ventCount)))
    )

    (local.get $ventCount)
  )
)
