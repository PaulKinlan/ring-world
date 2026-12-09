;; Zero-import placement, 32-bit cell hashing, cliff normal/slope evaluation, and warm-frame packing
;; kernel for `render/glacier-calving` (`?flags=glacier-calving`, #736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic growth).
;;
;; Memory layout (byte offsets):
;;   0..7         candAbsS (f64)
;;   8..15        candAbsU (f64)
;;   64..8255     anchorAbsS[1024] (f64)
;;   8256..16447  anchorAbsU[1024] (f64)
;;   16448..49215 anchorProps[1024 * 8] (f32, 32 B stride: baseZ, intensity, seaDirS, seaDirU, heightM, widthM, surgeRateHz, phase01)
;;   49216..53823 out[96 * 12] (f32, 48 B stride)
(module
  (memory (export "mem") 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $hashCell (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (local.get $salt)))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const 1274126177)))
    (f64.mul
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 2.3283064365386963e-10))
  )

  ;; Checks spawn probability for cell `(isWrap, iu)` and computes jittered `(candAbsS, candAbsU)`.
  ;; Returns 1 if spawn gate passes, 0 otherwise.
  (func (export "evalGlacierSpawn")
    (param $seedLo i32)
    (param $isWrap i32)
    (param $iu i32)
    (param $cellCenterS f64)
    (param $cellCenterU f64)
    (param $cellSizeM f64)
    (param $circ f64)
    (param $effectiveSpawn f64)
    (result i32)
    (local $jitS f64)
    (local $jitU f64)
    (if (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (if (f64.gt
          (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x19a35c7b))
          (local.get $effectiveSpawn))
      (then (return (i32.const 0)))
    )
    (local.set $jitS
      (f64.mul
        (f64.mul
          (f64.sub
            (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x2b4e8d13))
            (f64.const 0.5))
          (local.get $cellSizeM))
        (f64.const 0.65)))
    (local.set $jitU
      (f64.mul
        (f64.mul
          (f64.sub
            (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x3d7f2a61))
            (f64.const 0.5))
          (local.get $cellSizeM))
        (f64.const 0.65)))
    (f64.store offset=0 (i32.const 0)
      (call $floorMod (f64.add (local.get $cellCenterS) (local.get $jitS)) (local.get $circ)))
    (f64.store offset=8 (i32.const 0)
      (f64.add (local.get $cellCenterU) (local.get $jitU)))
    (i32.const 1)
  )

  ;; Validates neighbor fjord contact + slope, computes cliff properties & deterministic jitter,
  ;; writes anchor slot `anchorIdx` (< 1024), and returns 1 if accepted else 0.
  (func (export "commitGlacierCliff")
    (param $anchorIdx i32)
    (param $seedLo i32)
    (param $isWrap i32)
    (param $iu i32)
    (param $absS f64)
    (param $absU f64)
    (param $h f64)
    (param $hSp f64)
    (param $hSm f64)
    (param $hUp f64)
    (param $hUm f64)
    (param $invTwoStep f64)
    (param $minSlope f64)
    (param $baseIntensity f64)
    (result i32)
    (local $minN f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $ax f64)
    (local $ay f64)
    (local $hi f64)
    (local $slope f64)
    (local $slopeBoost f64)
    (local $fOff i32)
    (local $pOff i32)

    (if (i32.or (i32.lt_s (local.get $anchorIdx) (i32.const 0)) (i32.ge_s (local.get $anchorIdx) (i32.const 1024)))
      (then (return (i32.const 0)))
    )
    (if (i32.eqz
          (i32.and
            (i32.and (call $isFinite (local.get $hSp)) (call $isFinite (local.get $hSm)))
            (i32.and (call $isFinite (local.get $hUp)) (call $isFinite (local.get $hUm)))))
      (then (return (i32.const 0)))
    )

    (local.set $minN
      (f64.min
        (f64.min (local.get $hSp) (local.get $hSm))
        (f64.min (local.get $hUp) (local.get $hUm))))
    (if (f64.gt (local.get $minN) (f64.const 1.5))
      (then (return (i32.const 0)))
    )

    (local.set $gradS (f64.mul (f64.sub (local.get $hSp) (local.get $hSm)) (local.get $invTwoStep)))
    (local.set $gradU (f64.mul (f64.sub (local.get $hUp) (local.get $hUm)) (local.get $invTwoStep)))
    (local.set $ax (f64.abs (local.get $gradS)))
    (local.set $ay (f64.abs (local.get $gradU)))
    (local.set $hi (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.gt (local.get $hi) (f64.const 1e150))
      (then
        (local.set $ax (f64.div (local.get $gradS) (local.get $hi)))
        (local.set $ay (f64.div (local.get $gradU) (local.get $hi)))
        (local.set $slope
          (f64.mul (local.get $hi) (f64.sqrt (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay))))))
      )
      (else
        (local.set $slope
          (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
      )
    )
    (if (i32.or (f64.lt (local.get $slope) (local.get $minSlope)) (f64.le (local.get $slope) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )

    (local.set $slopeBoost
      (f64.min (f64.const 1.0)
        (f64.max (f64.const 0.25)
          (f64.div (f64.sub (local.get $slope) (local.get $minSlope)) (f64.const 0.65)))))

    (local.set $fOff (i32.shl (local.get $anchorIdx) (i32.const 3)))
    (local.set $pOff (i32.shl (local.get $anchorIdx) (i32.const 5)))
    (f64.store offset=64 (local.get $fOff) (local.get $absS))
    (f64.store offset=8256 (local.get $fOff) (local.get $absU))

    ;; [0]=baseZ, [1]=intensity, [2]=seaDirS, [3]=seaDirU, [4]=heightM, [5]=widthM, [6]=surgeRateHz, [7]=phase01
    (f32.store offset=16448 (local.get $pOff)
      (f32.demote_f64 (f64.max (f64.const 0.15) (f64.mul (local.get $h) (f64.const 0.35)))))
    (f32.store offset=16452 (local.get $pOff)
      (f32.demote_f64 (f64.add (local.get $baseIntensity) (f64.mul (f64.const 0.28) (local.get $slopeBoost)))))
    (f32.store offset=16456 (local.get $pOff)
      (f32.demote_f64 (f64.div (f64.neg (local.get $gradS)) (local.get $slope))))
    (f32.store offset=16460 (local.get $pOff)
      (f32.demote_f64 (f64.div (f64.neg (local.get $gradU)) (local.get $slope))))
    (f32.store offset=16464 (local.get $pOff)
      (f32.demote_f64
        (f64.add (f64.const 12.0)
          (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x4f91e2c7)) (f64.const 26.0)))))
    (f32.store offset=16468 (local.get $pOff)
      (f32.demote_f64
        (f64.add (f64.const 16.0)
          (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x5c23b84d)) (f64.const 24.0)))))
    (f32.store offset=16472 (local.get $pOff)
      (f32.demote_f64
        (f64.add (f64.const 0.06)
          (f64.mul (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x6a7d41e9)) (f64.const 0.05)))))
    (f32.store offset=16476 (local.get $pOff)
      (f32.demote_f64
        (call $hashCell (local.get $seedLo) (local.get $isWrap) (local.get $iu) (i32.const 0x7e15c93b))))

    (i32.const 1)
  )

  ;; Packs visible cached tidewater cliff anchors into out[96 * 12] (stride 48 B).
  ;; Returns visibleCount (<= maxInstances).
  (func (export "packGlacierAnchors")
    (param $anchorCount i32)
    (param $maxInstances i32)
    (param $camS f64)
    (param $camU f64)
    (param $circ f64)
    (param $maxDistM f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $halfC f64)
    (local $hasCirc i32)
    (local $maxDistSq f64)
    (local $maxDistF32 f32)
    (local $ds f64)
    (local $du f64)
    (local $fOff i32)
    (local $aOff i32)
    (local $pOff i32)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.le_s (local.get $maxInstances) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $anchorCount) (i32.const 1024))
      (then (local.set $anchorCount (i32.const 1024)))
    )
    (if (i32.gt_s (local.get $maxInstances) (i32.const 96))
      (then (local.set $maxInstances (i32.const 96)))
    )
    (if (i32.or
          (i32.eqz (i32.and (call $isFinite (local.get $camS)) (call $isFinite (local.get $camU))))
          (i32.or (i32.eqz (call $isFinite (local.get $maxDistM))) (f64.lt (local.get $maxDistM) (f64.const 0.0))))
      (then (return (i32.const 0)))
    )

    (local.set $hasCirc (f64.gt (local.get $circ) (f64.const 0.0)))
    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))
    (local.set $maxDistF32 (f32.demote_f64 (local.get $maxDistM)))
    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $visible) (local.get $maxInstances)))

        (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds (f64.sub (f64.load offset=64 (local.get $fOff)) (local.get $camS)))
        (if (local.get $hasCirc)
          (then
            (local.set $ds
              (f64.sub
                (call $floorMod (f64.add (local.get $ds) (local.get $halfC)) (local.get $circ))
                (local.get $halfC)))
          )
        )
        (local.set $du (f64.sub (f64.load offset=8256 (local.get $fOff)) (local.get $camU)))

        (if (f64.le (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $maxDistSq))
          (then
            (local.set $aOff (i32.shl (local.get $i) (i32.const 5)))
            (local.set $pOff (i32.mul (local.get $visible) (i32.const 48)))

            ;; vec4[0]: ds, du, baseZ, intensity
            (f32.store offset=49216 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
            (f32.store offset=49220 (local.get $pOff) (f32.demote_f64 (local.get $du)))
            (f32.store offset=49224 (local.get $pOff) (f32.load offset=16448 (local.get $aOff)))
            (f32.store offset=49228 (local.get $pOff) (f32.load offset=16452 (local.get $aOff)))

            ;; vec4[1]: seaDirS, seaDirU, heightM, widthM
            (f32.store offset=49232 (local.get $pOff) (f32.load offset=16456 (local.get $aOff)))
            (f32.store offset=49236 (local.get $pOff) (f32.load offset=16460 (local.get $aOff)))
            (f32.store offset=49240 (local.get $pOff) (f32.load offset=16464 (local.get $aOff)))
            (f32.store offset=49244 (local.get $pOff) (f32.load offset=16468 (local.get $aOff)))

            ;; vec4[2]: surgeRateHz, phase01, maxDistM, 0
            (f32.store offset=49248 (local.get $pOff) (f32.load offset=16472 (local.get $aOff)))
            (f32.store offset=49252 (local.get $pOff) (f32.load offset=16476 (local.get $aOff)))
            (f32.store offset=49256 (local.get $pOff) (local.get $maxDistF32))
            (f32.store offset=49260 (local.get $pOff) (f32.const 0.0))

            (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $loop (i32.lt_s (local.get $i) (local.get $anchorCount)))
      )
    )

    (local.get $visible)
  )
)
