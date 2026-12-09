;; Zero-import static-memory WebAssembly kernel for CoastalSurfPass (`?flags=coastal-surf`, #736).
;; Memory layout (2 fixed 64 KiB pages = 131,072 B, zero imports, no memory.grow):
;;   0x00000 .. 0x09627 : CELL_BUF (961 * 40 B = 38,440 B):
;;                        +0 cellCenterS:f64, +8 cellCenterU:f64, +16 ts0:f64, +24 localS:f64,
;;                        +32 wrappedCs:i32, +36 cu:i32
;;   0x09800 .. 0x12E27 : HEIGHTS_BUF (961 * 40 B = 38,440 B):
;;                        +0 hC:f64 (NaN = skipped), +8 hPs:f64, +16 hMs:f64, +24 hPu:f64, +32 hMu:f64
;;   0x13000 .. 0x15FFF : ANCHOR_CACHE_BUF (96 * 80 B = 7,680 B):
;;                        [worldS, worldU, shoreDirS, shoreDirU, halfLenM, waveWidthM,
;;                         sprayHeightM, slopeIntensity, phaseSeed, pad] (10 * f64)
;;   0x16000 .. 0x162FF : ANCHOR_DIST2_BUF (96 * 8 B = 768 B, f64)
;;   0x16300 .. 0x186FF : OUT_INST_BUF (192 * 48 B = 9,216 B, 12 * f32)
;;   0x18700 .. 0x1872F : OUT_UNIFORMS_BUF (12 * 4 B = 48 B, 12 * f32)
(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (local $t f64)
    (local $r f64)
    (local.set $t (f64.trunc (local.get $x)))
    (if (i32.and (f64.ge (local.get $t) (f64.const -2147483648))
                 (f64.le (local.get $t) (f64.const 2147483647)))
      (then (return (i32.trunc_f64_s (local.get $t))))
    )
    (local.set $r
      (f64.sub
        (local.get $t)
        (f64.mul
          (f64.floor (f64.div (local.get $t) (f64.const 4294967296)))
          (f64.const 4294967296))))
    (if (f64.ge (local.get $r) (f64.const 2147483648))
      (then (local.set $r (f64.sub (local.get $r) (f64.const 4294967296))))
    )
    (i32.trunc_f64_s (local.get $r))
  )

  (func $roundPos (param $x f64) (result f64)
    (local $f f64)
    (local.set $f (f64.floor (local.get $x)))
    (if (result f64) (f64.ge (f64.sub (local.get $x) (local.get $f)) (f64.const 0.5))
      (then (f64.add (local.get $f) (f64.const 1)))
      (else (local.get $f))
    )
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (f64.sub (local.get $v) (local.get $v)) (f64.const 0))
      (then (return (local.get $lo)))
    )
    (if (f64.le (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.ge (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (if (f64.eq (local.get $v) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (local.get $v)
  )

  (func $detRem (param $a f64) (param $n f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n)))
  )

  (func $detFloorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $a) (f64.const 0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (local.get $a)))
    )
    (local.set $r (call $detRem (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $r))
      )
    )
    (if (f64.ge (local.get $r) (local.get $n))
      (then (return (f64.const 0)))
    )
    (local.get $r)
  )

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $C f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $toS) (local.get $fromS)))
    (local.set $half (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.lt (local.get $d) (f64.neg (local.get $half)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (if (f64.eq (local.get $d) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (local.get $d)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $edge1) (local.get $edge0))
      (then
        (return
          (select (f64.const 1) (f64.const 0) (f64.ge (local.get $x) (local.get $edge1)))))
    )
    (local.set $t
      (call $clamp
        (f64.div
          (f64.sub (local.get $x) (local.get $edge0))
          (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0)
        (f64.const 1)))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  (func $hashCell01 (param $seed32 i32) (param $cs i32) (param $cu i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (local.get $seed32)
        (i32.xor
          (i32.mul (local.get $cs) (i32.const 0x27d4eb2d))
          (i32.mul (local.get $cu) (i32.const 0x165667b1)))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca6b)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae35)))
    (f64.div
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 4294967296))
  )

  (func $isOneillWindowExcl (param $pairs i32) (param $worldS f64) (param $C f64) (result i32)
    (local $sNorm f64)
    (local $f f64)
    (local $p f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (f64.le (local.get $C) (f64.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (f64.div (call $detFloorMod (local.get $worldS) (local.get $C)) (local.get $C)))
    (local.set $f (call $detFloorMod (local.get $sNorm) (f64.const 1)))
    (local.set $p (call $detFloorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.const 1)))
    (if (f64.ge (local.get $p) (f64.const 0.5))
      (then (return (i32.const 1)))
    )
    (i32.or
      (f64.ge (local.get $p) (f64.const 0.485))
      (f64.le (local.get $p) (f64.const 0.015)))
  )

  ;; Step 1: Enumerate 31x31 shoreline grid, exclude O'Neill window strips & width margins & far cells.
  (func (export "collectCoastalCells")
    (param $C f64)
    (param $halfWidth f64)
    (param $camS f64)
    (param $camU f64)
    (param $centerCellS f64)
    (param $centerCellU f64)
    (param $bandPairs i32)
    (result i32)
    (local $cellCountS f64)
    (local $cellSizeS f64)
    (local $dcs i32)
    (local $dcu i32)
    (local $wrappedCsF f64)
    (local $wrappedCs i32)
    (local $cellCenterS f64)
    (local $coarseDs f64)
    (local $coarseDu f64)
    (local $cuF f64)
    (local $cu i32)
    (local $cellCenterU f64)
    (local $ts0 f64)
    (local $count i32)
    (local $base i32)

    (local.set $cellCountS (f64.max (f64.const 1) (call $roundPos (f64.div (local.get $C) (f64.const 48)))))
    (local.set $cellSizeS (f64.div (local.get $C) (local.get $cellCountS)))

    (local.set $dcs (i32.const -15))
    (block $doneS
      (loop $loopS
        (br_if $doneS (i32.gt_s (local.get $dcs) (i32.const 15)))
        (block $contS
          (local.set $wrappedCsF
            (call $detFloorMod
              (f64.add (local.get $centerCellS) (f64.convert_i32_s (local.get $dcs)))
              (local.get $cellCountS)))
          (local.set $wrappedCs (call $toI32 (local.get $wrappedCsF)))
          (local.set $cellCenterS
            (call $detFloorMod
              (f64.mul (f64.add (local.get $wrappedCsF) (f64.const 0.5)) (local.get $cellSizeS))
              (local.get $C)))
          (br_if $contS
            (i32.and
              (i32.gt_s (local.get $bandPairs) (i32.const 0))
              (call $isOneillWindowExcl (local.get $bandPairs) (local.get $cellCenterS) (local.get $C))))
          (local.set $coarseDs (call $wrapDeltaS (local.get $camS) (local.get $cellCenterS) (local.get $C)))
          (local.set $ts0 (f64.floor (f64.div (local.get $cellCenterS) (f64.const 64))))

          (local.set $dcu (i32.const -15))
          (block $doneU
            (loop $loopU
              (br_if $doneU (i32.gt_s (local.get $dcu) (i32.const 15)))
              (block $contU
                (local.set $cuF (f64.add (local.get $centerCellU) (f64.convert_i32_s (local.get $dcu))))
                (local.set $cu (call $toI32 (local.get $cuF)))
                (local.set $cellCenterU
                  (f64.mul (f64.add (local.get $cuF) (f64.const 0.5)) (f64.const 48)))
                (br_if $contU
                  (i32.and
                    (f64.gt (local.get $halfWidth) (f64.const 0))
                    (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $halfWidth))))
                (local.set $coarseDu (f64.sub (local.get $cellCenterU) (local.get $camU)))
                (br_if $contU
                  (f64.gt
                    (f64.add
                      (f64.mul (local.get $coarseDs) (local.get $coarseDs))
                      (f64.mul (local.get $coarseDu) (local.get $coarseDu)))
                    (f64.const 518400)))

                (local.set $base (i32.mul (local.get $count) (i32.const 40)))
                (f64.store offset=0 (local.get $base) (local.get $cellCenterS))
                (f64.store offset=8 (local.get $base) (local.get $cellCenterU))
                (f64.store offset=16 (local.get $base) (local.get $ts0))
                (f64.store offset=24 (local.get $base)
                  (f64.sub (local.get $cellCenterS) (f64.mul (local.get $ts0) (f64.const 64))))
                (i32.store offset=32 (local.get $base) (local.get $wrappedCs))
                (i32.store offset=36 (local.get $base) (local.get $cu))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))
              )
              (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
              (br $loopU)
            )
          )
        )
        (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
        (br $loopS)
      )
    )
    (local.get $count)
  )

  ;; Step 2: 5-point shoreline crossing detection, gradient Newton projection to h=0 waterline,
  ;; Option B exclusion, and nearest-96 insertion sort into ANCHOR_CACHE_BUF.
  (func (export "buildCoastalAnchorCache")
    (param $cellCount i32)
    (param $C f64)
    (param $camS f64)
    (param $camU f64)
    (param $halfStepS f64)
    (param $halfStepU f64)
    (param $seed32 i32)
    (param $bandPairs i32)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $cBase i32)
    (local $hBase i32)
    (local $hC f64)
    (local $hPs f64)
    (local $hMs f64)
    (local $hPu f64)
    (local $hMu f64)
    (local $minH f64)
    (local $maxH f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $gradLen f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $shiftM f64)
    (local $anchorS f64)
    (local $anchorU f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $insertAt i32)
    (local $srcA i32)
    (local $dstA i32)
    (local $phaseSeed f64)
    (local $steepness f64)

    (block $doneCell
      (loop $loopCell
        (br_if $doneCell (i32.ge_u (local.get $i) (local.get $cellCount)))
        (block $contCell
          (local.set $hBase (i32.add (i32.const 0x09800) (i32.mul (local.get $i) (i32.const 40))))
          (local.set $hC (f64.load offset=0 (local.get $hBase)))
          (br_if $contCell (f64.ne (f64.sub (local.get $hC) (local.get $hC)) (f64.const 0)))
          (br_if $contCell (i32.or (f64.lt (local.get $hC) (f64.const -28)) (f64.gt (local.get $hC) (f64.const 36))))

          (local.set $hPs (f64.load offset=8 (local.get $hBase)))
          (local.set $hMs (f64.load offset=16 (local.get $hBase)))
          (local.set $hPu (f64.load offset=24 (local.get $hBase)))
          (local.set $hMu (f64.load offset=32 (local.get $hBase)))
          (br_if $contCell
            (i32.or
              (i32.or
                (f64.ne (f64.sub (local.get $hPs) (local.get $hPs)) (f64.const 0))
                (f64.ne (f64.sub (local.get $hMs) (local.get $hMs)) (f64.const 0)))
              (i32.or
                (f64.ne (f64.sub (local.get $hPu) (local.get $hPu)) (f64.const 0))
                (f64.ne (f64.sub (local.get $hMu) (local.get $hMu)) (f64.const 0)))))

          (local.set $minH
            (f64.min (local.get $hC) (f64.min (f64.min (local.get $hPs) (local.get $hMs)) (f64.min (local.get $hPu) (local.get $hMu)))))
          (local.set $maxH
            (f64.max (local.get $hC) (f64.max (f64.max (local.get $hPs) (local.get $hMs)) (f64.max (local.get $hPu) (local.get $hMu)))))
          (br_if $contCell (i32.or (f64.ge (local.get $minH) (f64.const -0.05)) (f64.le (local.get $maxH) (f64.const 0.05))))

          (local.set $gradS (f64.div (f64.sub (local.get $hPs) (local.get $hMs)) (f64.mul (f64.const 2) (local.get $halfStepS))))
          (local.set $gradU (f64.div (f64.sub (local.get $hPu) (local.get $hMu)) (f64.mul (f64.const 2) (local.get $halfStepU))))
          (local.set $gradLen (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
          (br_if $contCell
            (i32.or
              (f64.ne (f64.sub (local.get $gradLen) (local.get $gradLen)) (f64.const 0))
              (f64.le (local.get $gradLen) (f64.const 1e-4))))

          (local.set $dirS (f64.div (local.get $gradS) (local.get $gradLen)))
          (local.set $dirU (f64.div (local.get $gradU) (local.get $gradLen)))
          (local.set $shiftM
            (call $clamp
              (f64.div (f64.neg (local.get $hC)) (local.get $gradLen))
              (f64.mul (f64.neg (local.get $halfStepS)) (f64.const 0.9))
              (f64.mul (local.get $halfStepS) (f64.const 0.9))))

          (local.set $cBase (i32.mul (local.get $i) (i32.const 40)))
          (local.set $anchorS
            (call $detFloorMod
              (f64.add (f64.load offset=0 (local.get $cBase)) (f64.mul (local.get $dirS) (local.get $shiftM)))
              (local.get $C)))
          (local.set $anchorU
            (f64.add (f64.load offset=8 (local.get $cBase)) (f64.mul (local.get $dirU) (local.get $shiftM))))
          (br_if $contCell
            (i32.and
              (i32.gt_s (local.get $bandPairs) (i32.const 0))
              (call $isOneillWindowExcl (local.get $bandPairs) (local.get $anchorS) (local.get $C))))

          (local.set $ds (call $wrapDeltaS (local.get $camS) (local.get $anchorS) (local.get $C)))
          (local.set $du (f64.sub (local.get $anchorU) (local.get $camU)))
          (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (br_if $contCell
            (i32.or
              (f64.ne (f64.sub (local.get $dist2) (local.get $dist2)) (f64.const 0))
              (f64.gt (local.get $dist2) (f64.const 518400))))

          (local.set $insertAt (local.get $count))
          (if (i32.lt_s (local.get $count) (i32.const 96))
            (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
            (else
              (br_if $contCell (f64.ge (local.get $dist2) (f64.load (i32.add (i32.const 0x16000) (i32.mul (i32.const 95) (i32.const 8))))))
              (local.set $insertAt (i32.const 95))))

          (block $doneShift
            (loop $loopShift
              (br_if $doneShift (i32.le_s (local.get $insertAt) (i32.const 0)))
              (br_if $doneShift
                (f64.ge (local.get $dist2)
                  (f64.load (i32.add (i32.const 0x16000) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 8))))))
              (f64.store
                (i32.add (i32.const 0x16000) (i32.mul (local.get $insertAt) (i32.const 8)))
                (f64.load (i32.add (i32.const 0x16000) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 8)))))
              (local.set $srcA (i32.add (i32.const 0x13000) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 80))))
              (local.set $dstA (i32.add (i32.const 0x13000) (i32.mul (local.get $insertAt) (i32.const 80))))
              (f64.store offset=0 (local.get $dstA) (f64.load offset=0 (local.get $srcA)))
              (f64.store offset=8 (local.get $dstA) (f64.load offset=8 (local.get $srcA)))
              (f64.store offset=16 (local.get $dstA) (f64.load offset=16 (local.get $srcA)))
              (f64.store offset=24 (local.get $dstA) (f64.load offset=24 (local.get $srcA)))
              (f64.store offset=32 (local.get $dstA) (f64.load offset=32 (local.get $srcA)))
              (f64.store offset=40 (local.get $dstA) (f64.load offset=40 (local.get $srcA)))
              (f64.store offset=48 (local.get $dstA) (f64.load offset=48 (local.get $srcA)))
              (f64.store offset=56 (local.get $dstA) (f64.load offset=56 (local.get $srcA)))
              (f64.store offset=64 (local.get $dstA) (f64.load offset=64 (local.get $srcA)))
              (local.set $insertAt (i32.sub (local.get $insertAt) (i32.const 1)))
              (br $loopShift)
            )
          )

          (local.set $phaseSeed
            (call $hashCell01
              (local.get $seed32)
              (i32.load offset=32 (local.get $cBase))
              (i32.load offset=36 (local.get $cBase))))
          (local.set $steepness
            (call $smoothstep (f64.const 0.06) (f64.const 0.35) (call $clamp (local.get $gradLen) (f64.const 0.02) (f64.const 0.9))))

          (f64.store (i32.add (i32.const 0x16000) (i32.mul (local.get $insertAt) (i32.const 8))) (local.get $dist2))
          (local.set $dstA (i32.add (i32.const 0x13000) (i32.mul (local.get $insertAt) (i32.const 80))))
          (f64.store offset=0 (local.get $dstA) (local.get $anchorS))
          (f64.store offset=8 (local.get $dstA) (local.get $anchorU))
          (f64.store offset=16 (local.get $dstA) (local.get $dirS))
          (f64.store offset=24 (local.get $dstA) (local.get $dirU))
          (f64.store offset=32 (local.get $dstA) (f64.add (f64.const 30) (f64.mul (local.get $phaseSeed) (f64.const 10))))
          (f64.store offset=40 (local.get $dstA) (f64.sub (f64.const 25) (f64.mul (local.get $steepness) (f64.const 11))))
          (f64.store offset=48 (local.get $dstA) (f64.add (f64.const 4.2) (f64.mul (local.get $steepness) (f64.const 6.5))))
          (f64.store offset=56 (local.get $dstA) (f64.add (f64.const 0.65) (f64.mul (local.get $steepness) (f64.const 0.55))))
          (f64.store offset=64 (local.get $dstA) (local.get $phaseSeed))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopCell)
      )
    )
    (local.get $count)
  )

  ;; Step 3: Pack surf ribbon (kind=0) & sea-spray plume (kind=1) per anchor into OUT_INST_BUF & OUT_UNIFORMS_BUF.
  (func (export "packCoastalSurfFrame")
    (param $anchorCount i32)
    (param $C f64)
    (param $camS f64)
    (param $camU f64)
    (param $camH f64)
    (param $safeTime f64)
    (param $reducedMotion i32)
    (param $airDensity f64)
    (param $sunVis f64)
    (param $skyLight f64)
    (param $sunDirZ f64)
    (param $sunR f64)
    (param $sunG f64)
    (param $sunB f64)
    (result i32)
    (local $i i32)
    (local $instCount i32)
    (local $aBase i32)
    (local $o0 i32)
    (local $o1 i32)
    (local $altFade f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $dist f64)
    (local $distFade f64)
    (local $halfLen f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $waveW f64)
    (local $sprayH f64)
    (local $slopeI f64)
    (local $phaseSeed f64)

    (local.set $altFade
      (f64.sub
        (f64.const 1)
        (call $smoothstep (f64.const 550) (f64.const 950) (f64.max (f64.const 0) (local.get $camH)))))
    (local.set $dh (f64.neg (local.get $camH)))

    (block $doneA
      (loop $loopA
        (br_if $doneA (i32.ge_u (local.get $i) (local.get $anchorCount)))
        (block $contA
          (local.set $aBase (i32.add (i32.const 0x13000) (i32.mul (local.get $i) (i32.const 80))))
          (local.set $ds (call $wrapDeltaS (local.get $camS) (f64.load offset=0 (local.get $aBase)) (local.get $C)))
          (local.set $du (f64.sub (f64.load offset=8 (local.get $aBase)) (local.get $camU)))
          (local.set $dist (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
          (br_if $contA
            (i32.or
              (f64.ne (f64.sub (local.get $dist) (local.get $dist)) (f64.const 0))
              (f64.gt (local.get $dist) (f64.const 720))))
          (local.set $distFade
            (f64.mul
              (f64.sub (f64.const 1) (call $smoothstep (f64.const 480) (f64.const 720) (local.get $dist)))
              (local.get $altFade)))
          (br_if $contA (f64.le (local.get $distFade) (f64.const 0.01)))

          (local.set $dirS (f64.load offset=16 (local.get $aBase)))
          (local.set $dirU (f64.load offset=24 (local.get $aBase)))
          (local.set $halfLen (f64.load offset=32 (local.get $aBase)))
          (local.set $waveW (f64.load offset=40 (local.get $aBase)))
          (local.set $sprayH (f64.load offset=48 (local.get $aBase)))
          (local.set $slopeI (f64.load offset=56 (local.get $aBase)))
          (local.set $phaseSeed (f64.load offset=64 (local.get $aBase)))

          (local.set $o0 (i32.add (i32.const 0x16300) (i32.mul (local.get $instCount) (i32.const 48))))
          (f32.store offset=0 (local.get $o0) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $o0) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $o0) (f32.demote_f64 (f64.add (local.get $dh) (f64.const 0.14))))
          (f32.store offset=12 (local.get $o0) (f32.demote_f64 (local.get $halfLen)))
          (f32.store offset=16 (local.get $o0) (f32.demote_f64 (local.get $dirS)))
          (f32.store offset=20 (local.get $o0) (f32.demote_f64 (local.get $dirU)))
          (f32.store offset=24 (local.get $o0) (f32.demote_f64 (local.get $waveW)))
          (f32.store offset=28 (local.get $o0) (f32.demote_f64 (local.get $phaseSeed)))
          (f32.store offset=32 (local.get $o0) (f32.demote_f64 (local.get $sprayH)))
          (f32.store offset=36 (local.get $o0) (f32.demote_f64 (local.get $slopeI)))
          (f32.store offset=40 (local.get $o0) (f32.const 0))
          (f32.store offset=44 (local.get $o0) (f32.demote_f64 (local.get $distFade)))

          (local.set $o1 (i32.add (local.get $o0) (i32.const 48)))
          (f32.store offset=0 (local.get $o1) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $o1) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $o1) (f32.demote_f64 (f64.add (local.get $dh) (f64.const 0.05))))
          (f32.store offset=12 (local.get $o1) (f32.demote_f64 (f64.mul (local.get $halfLen) (f64.const 0.92))))
          (f32.store offset=16 (local.get $o1) (f32.demote_f64 (local.get $dirS)))
          (f32.store offset=20 (local.get $o1) (f32.demote_f64 (local.get $dirU)))
          (f32.store offset=24 (local.get $o1) (f32.demote_f64 (f64.mul (local.get $waveW) (f64.const 0.7))))
          (f32.store offset=28 (local.get $o1) (f32.demote_f64 (local.get $phaseSeed)))
          (f32.store offset=32 (local.get $o1) (f32.demote_f64 (local.get $sprayH)))
          (f32.store offset=36 (local.get $o1) (f32.demote_f64 (local.get $slopeI)))
          (f32.store offset=40 (local.get $o1) (f32.const 1))
          (f32.store offset=44 (local.get $o1) (f32.demote_f64 (local.get $distFade)))

          (local.set $instCount (i32.add (local.get $instCount) (i32.const 2)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopA)
      )
    )

    (if (i32.le_s (local.get $instCount) (i32.const 0))
      (then (return (i32.const 0)))
    )

    ;; OUT_UNIFORMS_BUF at 0x18700 (12 * f32)
    (f32.store (i32.const 0x18700) (f32.convert_i32_s (local.get $instCount)))
    (f32.store (i32.const 0x18704)
      (f32.demote_f64
        (select
          (f64.const 0)
          (call $detFloorMod (local.get $safeTime) (f64.const 3600))
          (local.get $reducedMotion))))
    (f32.store (i32.const 0x18708)
      (f32.convert_i32_s (select (i32.const 1) (i32.const 0) (local.get $reducedMotion))))
    (f32.store (i32.const 0x1870C)
      (f32.demote_f64 (call $clamp (local.get $airDensity) (f64.const 0.05) (f64.const 1.5))))
    (f32.store (i32.const 0x18710) (f32.demote_f64 (local.get $sunVis)))
    (f32.store (i32.const 0x18714) (f32.demote_f64 (local.get $skyLight)))
    (f32.store (i32.const 0x18718)
      (f32.demote_f64 (call $clamp (local.get $sunDirZ) (f64.const -1) (f64.const 1))))
    (f32.store (i32.const 0x1871C) (f32.demote_f64 (local.get $altFade)))
    (f32.store (i32.const 0x18720) (f32.demote_f64 (local.get $sunR)))
    (f32.store (i32.const 0x18724) (f32.demote_f64 (local.get $sunG)))
    (f32.store (i32.const 0x18728) (f32.demote_f64 (local.get $sunB)))
    (f32.store (i32.const 0x1872C) (f32.demote_f64 (f64.const 0.95)))

    (local.get $instCount)
  )
)
