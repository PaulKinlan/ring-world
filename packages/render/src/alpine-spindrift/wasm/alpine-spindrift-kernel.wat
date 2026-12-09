;; Zero-import static-memory WebAssembly kernel for AlpineSpindriftPass (`?flags=alpine-spindrift`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x752F : CELL_BUF (625 * 48 B = 30,000 B):
;;                      +0 peakS:f64, +8 peakU:f64, +16 dist2:f64, +24 ts0:f64, +32 localS:f64,
;;                      +40 wrappedCs:i32, +44 cu:i32
;;   0x7600 .. 0xD7A7 : HEIGHTS_BUF (625 * 40 B = 25,000 B):
;;                      +0 hC:f64 (NaN = below snowline), +8 hPs:f64, +16 hMs:f64, +24 hPu:f64, +32 hMu:f64
;;   0xD800 .. 0xE9FF : PEAK_CACHE_BUF (48 * 96 B = 4,608 B):
;;                      [worldS, worldU, worldH, windS, windU, lengthM, thicknessM, curlDropM,
;;                       intensity, phaseSeed, prominence01, pad] (12 * f64)
;;   0xEA00 .. 0xEB7F : PEAK_DIST2_BUF (48 * 8 B = 384 B, f64)
;;   0xEC00 .. 0xF4FF : OUT_INST_BUF (48 * 48 B = 2,304 B, 12 * f32)
;;   0xF500 .. 0xF53F : OUT_UNIFORMS_BUF (16 * 4 B = 64 B, 16 * f32)
(module
  (memory (export "mem") 1 1)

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

  (func $hashCell01 (param $seed32 i32) (param $cs i32) (param $cu i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (local.get $seed32)
          (i32.mul (local.get $cs) (i32.const 0x27d4eb2d)))
        (i32.xor
          (i32.mul (local.get $cu) (i32.const 0x165667b1))
          (i32.mul (local.get $salt) (i32.const 0x9e3779b9)))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca6b)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae35)))
    (f64.div
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 4294967296))
  )

  (func $isSpindriftWindow (param $pairs i32) (param $worldS f64) (param $C f64) (result i32)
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

  ;; Step 1: Traverse 25x25 cell grid, filter width/O'Neill window/radius, and emit <= 625 cells to CELL_BUF.
  (func (export "collectSpindriftCells")
    (param $C f64)
    (param $halfWidth f64)
    (param $camS f64)
    (param $camU f64)
    (param $centerCellS f64)
    (param $centerCellU f64)
    (param $seed32 i32)
    (param $bandPairs i32)
    (result i32)
    (local $cellCountS f64)
    (local $cellSizeS f64)
    (local $dcs i32)
    (local $dcu i32)
    (local $wrappedCsF f64)
    (local $wrappedCs i32)
    (local $cuF f64)
    (local $cu i32)
    (local $peakS f64)
    (local $peakU f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $ts0 f64)
    (local $count i32)
    (local $base i32)

    (local.set $cellCountS (f64.max (f64.const 1) (call $roundPos (f64.div (local.get $C) (f64.const 160)))))
    (local.set $cellSizeS (f64.div (local.get $C) (local.get $cellCountS)))

    (local.set $dcs (i32.const -12))
    (block $doneS
      (loop $loopS
        (br_if $doneS (i32.gt_s (local.get $dcs) (i32.const 12)))
        (local.set $wrappedCsF
          (call $detFloorMod
            (f64.add (local.get $centerCellS) (f64.convert_i32_s (local.get $dcs)))
            (local.get $cellCountS)))
        (local.set $wrappedCs (call $toI32 (local.get $wrappedCsF)))

        (local.set $dcu (i32.const -12))
        (block $doneU
          (loop $loopU
            (br_if $doneU (i32.gt_s (local.get $dcu) (i32.const 12)))
            (block $contU
              (local.set $cuF (f64.add (local.get $centerCellU) (f64.convert_i32_s (local.get $dcu))))
              (local.set $cu (call $toI32 (local.get $cuF)))

              (local.set $peakS
                (call $detFloorMod
                  (f64.mul
                    (f64.add
                      (local.get $wrappedCsF)
                      (f64.add
                        (f64.const 0.25)
                        (f64.mul
                          (f64.const 0.5)
                          (call $hashCell01 (local.get $seed32) (local.get $wrappedCs) (local.get $cu) (i32.const 2)))))
                    (local.get $cellSizeS))
                  (local.get $C)))
              (local.set $peakU
                (f64.mul
                  (f64.add
                    (local.get $cuF)
                    (f64.add
                      (f64.const 0.25)
                      (f64.mul
                        (f64.const 0.5)
                        (call $hashCell01 (local.get $seed32) (local.get $wrappedCs) (local.get $cu) (i32.const 3)))))
                  (f64.const 160)))

              (br_if $contU
                (i32.and
                  (f64.gt (local.get $halfWidth) (f64.const 0))
                  (f64.gt (f64.abs (local.get $peakU)) (local.get $halfWidth))))
              (br_if $contU
                (i32.and
                  (i32.gt_s (local.get $bandPairs) (i32.const 0))
                  (call $isSpindriftWindow (local.get $bandPairs) (local.get $peakS) (local.get $C))))

              (local.set $ds (call $wrapDeltaS (local.get $camS) (local.get $peakS) (local.get $C)))
              (local.set $du (f64.sub (local.get $peakU) (local.get $camU)))
              (local.set $dist2
                (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
              (br_if $contU (f64.ne (f64.sub (local.get $dist2) (local.get $dist2)) (f64.const 0)))
              (br_if $contU (f64.gt (local.get $dist2) (f64.const 3686400)))

              (local.set $base (i32.mul (local.get $count) (i32.const 48)))
              (local.set $ts0 (f64.floor (f64.div (local.get $peakS) (f64.const 64))))
              (f64.store offset=0 (local.get $base) (local.get $peakS))
              (f64.store offset=8 (local.get $base) (local.get $peakU))
              (f64.store offset=16 (local.get $base) (local.get $dist2))
              (f64.store offset=24 (local.get $base) (local.get $ts0))
              (f64.store offset=32 (local.get $base)
                (f64.sub (local.get $peakS) (f64.mul (local.get $ts0) (f64.const 64))))
              (i32.store offset=40 (local.get $base) (local.get $wrappedCs))
              (i32.store offset=44 (local.get $base) (local.get $cu))
              (local.set $count (i32.add (local.get $count) (i32.const 1)))
            )
            (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
            (br $loopU)
          )
        )
        (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
        (br $loopS)
      )
    )
    (local.get $count)
  )

  ;; Step 2: Filter sampled peaks by convexity/slope, deflect wind leeward, exclude downwind windows,
  ;; and insertion-sort nearest 48 peaks into PEAK_CACHE_BUF + PEAK_DIST2_BUF.
  (func (export "buildSpindriftPeakCache")
    (param $cellCount i32)
    (param $C f64)
    (param $snowlineM f64)
    (param $seed32 i32)
    (param $bandPairs i32)
    (param $globalWindS f64)
    (param $globalWindU f64)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $cBase i32)
    (local $hBase i32)
    (local $peakS f64)
    (local $peakU f64)
    (local $dist2 f64)
    (local $hC f64)
    (local $hPs f64)
    (local $hMs f64)
    (local $hPu f64)
    (local $hMu f64)
    (local $laplacian f64)
    (local $maxDrop f64)
    (local $prominence01 f64)
    (local $leeS f64)
    (local $leeU f64)
    (local $leeLen f64)
    (local $wS f64)
    (local $wU f64)
    (local $wLen f64)
    (local $lengthM f64)
    (local $insertAt i32)
    (local $srcP i32)
    (local $dstP i32)

    (block $doneCell
      (loop $loopCell
        (br_if $doneCell (i32.ge_u (local.get $i) (local.get $cellCount)))
        (block $contCell
          (local.set $hBase (i32.add (i32.const 0x7600) (i32.mul (local.get $i) (i32.const 40))))
          (local.set $hC (f64.load offset=0 (local.get $hBase)))
          (br_if $contCell (f64.ne (local.get $hC) (local.get $hC)))
          (br_if $contCell (f64.lt (local.get $hC) (local.get $snowlineM)))

          (local.set $hPs (f64.load offset=8 (local.get $hBase)))
          (local.set $hMs (f64.load offset=16 (local.get $hBase)))
          (local.set $hPu (f64.load offset=24 (local.get $hBase)))
          (local.set $hMu (f64.load offset=32 (local.get $hBase)))

          (local.set $laplacian
            (f64.sub
              (local.get $hC)
              (f64.mul
                (f64.const 0.25)
                (f64.add (f64.add (local.get $hPs) (local.get $hMs)) (f64.add (local.get $hPu) (local.get $hMu))))))
          (local.set $maxDrop
            (f64.sub
              (local.get $hC)
              (f64.min (f64.min (local.get $hPs) (local.get $hMs)) (f64.min (local.get $hPu) (local.get $hMu)))))
          (br_if $contCell
            (i32.and (f64.le (local.get $laplacian) (f64.const 1.8)) (f64.le (local.get $maxDrop) (f64.const 14))))

          (local.set $prominence01
            (call $clamp
              (f64.add
                (f64.mul (call $smoothstep (f64.const 0) (f64.const 260) (f64.sub (local.get $hC) (local.get $snowlineM))) (f64.const 0.6))
                (f64.mul (call $smoothstep (f64.const 2) (f64.const 28) (local.get $laplacian)) (f64.const 0.4)))
              (f64.const 0.2)
              (f64.const 1)))

          (local.set $leeS (f64.sub (local.get $hMs) (local.get $hPs)))
          (local.set $leeU (f64.sub (local.get $hMu) (local.get $hPu)))
          (local.set $leeLen (f64.sqrt (f64.add (f64.mul (local.get $leeS) (local.get $leeS)) (f64.mul (local.get $leeU) (local.get $leeU)))))
          (local.set $wS (local.get $globalWindS))
          (local.set $wU (local.get $globalWindU))
          (if (f64.gt (local.get $leeLen) (f64.const 4))
            (then
              (local.set $wS
                (f64.add
                  (f64.mul (local.get $globalWindS) (f64.const 0.72))
                  (f64.mul (f64.div (local.get $leeS) (local.get $leeLen)) (f64.const 0.28))))
              (local.set $wU
                (f64.add
                  (f64.mul (local.get $globalWindU) (f64.const 0.72))
                  (f64.mul (f64.div (local.get $leeU) (local.get $leeLen)) (f64.const 0.28))))
              (local.set $wLen (f64.sqrt (f64.add (f64.mul (local.get $wS) (local.get $wS)) (f64.mul (local.get $wU) (local.get $wU)))))
              (if (f64.gt (local.get $wLen) (f64.const 1e-4))
                (then
                  (local.set $wS (f64.div (local.get $wS) (local.get $wLen)))
                  (local.set $wU (f64.div (local.get $wU) (local.get $wLen)))))))

          (local.set $cBase (i32.mul (local.get $i) (i32.const 48)))
          (local.set $peakS (f64.load offset=0 (local.get $cBase)))
          (local.set $peakU (f64.load offset=8 (local.get $cBase)))
          (local.set $dist2 (f64.load offset=16 (local.get $cBase)))
          (local.set $lengthM (f64.add (f64.const 68) (f64.mul (local.get $prominence01) (f64.const 102))))

          (br_if $contCell
            (i32.and
              (i32.gt_s (local.get $bandPairs) (i32.const 0))
              (call $isSpindriftWindow
                (local.get $bandPairs)
                (f64.add (local.get $peakS) (f64.mul (local.get $wS) (local.get $lengthM)))
                (local.get $C))))

          (local.set $insertAt (local.get $count))
          (if (i32.lt_s (local.get $count) (i32.const 48))
            (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
            (else
              (br_if $contCell (f64.ge (local.get $dist2) (f64.load (i32.add (i32.const 0xEA00) (i32.mul (i32.const 47) (i32.const 8))))))
              (local.set $insertAt (i32.const 47))))

          (block $doneShift
            (loop $loopShift
              (br_if $doneShift (i32.le_s (local.get $insertAt) (i32.const 0)))
              (br_if $doneShift
                (f64.ge (local.get $dist2)
                  (f64.load (i32.add (i32.const 0xEA00) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 8))))))
              (f64.store
                (i32.add (i32.const 0xEA00) (i32.mul (local.get $insertAt) (i32.const 8)))
                (f64.load (i32.add (i32.const 0xEA00) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 8)))))
              (local.set $srcP (i32.add (i32.const 0xD800) (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 96))))
              (local.set $dstP (i32.add (i32.const 0xD800) (i32.mul (local.get $insertAt) (i32.const 96))))
              (f64.store offset=0 (local.get $dstP) (f64.load offset=0 (local.get $srcP)))
              (f64.store offset=8 (local.get $dstP) (f64.load offset=8 (local.get $srcP)))
              (f64.store offset=16 (local.get $dstP) (f64.load offset=16 (local.get $srcP)))
              (f64.store offset=24 (local.get $dstP) (f64.load offset=24 (local.get $srcP)))
              (f64.store offset=32 (local.get $dstP) (f64.load offset=32 (local.get $srcP)))
              (f64.store offset=40 (local.get $dstP) (f64.load offset=40 (local.get $srcP)))
              (f64.store offset=48 (local.get $dstP) (f64.load offset=48 (local.get $srcP)))
              (f64.store offset=56 (local.get $dstP) (f64.load offset=56 (local.get $srcP)))
              (f64.store offset=64 (local.get $dstP) (f64.load offset=64 (local.get $srcP)))
              (f64.store offset=72 (local.get $dstP) (f64.load offset=72 (local.get $srcP)))
              (f64.store offset=80 (local.get $dstP) (f64.load offset=80 (local.get $srcP)))
              (local.set $insertAt (i32.sub (local.get $insertAt) (i32.const 1)))
              (br $loopShift)
            )
          )

          (f64.store (i32.add (i32.const 0xEA00) (i32.mul (local.get $insertAt) (i32.const 8))) (local.get $dist2))
          (local.set $dstP (i32.add (i32.const 0xD800) (i32.mul (local.get $insertAt) (i32.const 96))))
          (f64.store offset=0 (local.get $dstP) (local.get $peakS))
          (f64.store offset=8 (local.get $dstP) (local.get $peakU))
          (f64.store offset=16 (local.get $dstP) (f64.add (local.get $hC) (f64.const 1.5)))
          (f64.store offset=24 (local.get $dstP) (local.get $wS))
          (f64.store offset=32 (local.get $dstP) (local.get $wU))
          (f64.store offset=40 (local.get $dstP) (local.get $lengthM))
          (f64.store offset=48 (local.get $dstP) (f64.add (f64.const 13) (f64.mul (local.get $prominence01) (f64.const 21))))
          (f64.store offset=56 (local.get $dstP) (f64.neg (f64.add (f64.const 8) (f64.mul (local.get $prominence01) (f64.const 18)))))
          (f64.store offset=64 (local.get $dstP) (f64.add (f64.const 0.55) (f64.mul (local.get $prominence01) (f64.const 0.55))))
          (f64.store offset=72 (local.get $dstP)
            (call $hashCell01
              (local.get $seed32)
              (i32.load offset=40 (local.get $cBase))
              (i32.load offset=44 (local.get $cBase))
              (i32.const 4)))
          (f64.store offset=80 (local.get $dstP) (local.get $prominence01))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopCell)
      )
    )
    (local.get $count)
  )

  ;; Step 3: Pack visible cached peaks into OUT_INST_BUF & OUT_UNIFORMS_BUF. Returns bannerCount.
  (func (export "packSpindriftFrame")
    (param $peakCount i32)
    (param $C f64)
    (param $camS f64)
    (param $camU f64)
    (param $safeTime f64)
    (param $reducedMotion i32)
    (param $airDensity f64)
    (param $sx f64)
    (param $syDir f64)
    (param $sz f64)
    (param $sunVis f64)
    (param $sunR f64)
    (param $sunG f64)
    (param $sunB f64)
    (param $skyLight f64)
    (result i32)
    (local $i i32)
    (local $bannerCount i32)
    (local $pBase i32)
    (local $oBase i32)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $distFade f64)

    (block $donePeak
      (loop $loopPeak
        (br_if $donePeak (i32.ge_u (local.get $i) (local.get $peakCount)))
        (block $contPeak
          (local.set $pBase (i32.add (i32.const 0xD800) (i32.mul (local.get $i) (i32.const 96))))
          (local.set $ds (call $wrapDeltaS (local.get $camS) (f64.load offset=0 (local.get $pBase)) (local.get $C)))
          (local.set $du (f64.sub (f64.load offset=8 (local.get $pBase)) (local.get $camU)))
          (local.set $dist (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
          (br_if $contPeak
            (i32.or
              (f64.ne (f64.sub (local.get $dist) (local.get $dist)) (f64.const 0))
              (f64.gt (local.get $dist) (f64.const 1920))))
          (local.set $distFade (f64.sub (f64.const 1) (call $smoothstep (f64.const 1300) (f64.const 1920) (local.get $dist))))
          (br_if $contPeak (f64.le (local.get $distFade) (f64.const 0.01)))

          (local.set $oBase (i32.add (i32.const 0xEC00) (i32.mul (local.get $bannerCount) (i32.const 48))))
          (f32.store offset=0 (local.get $oBase) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $oBase) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $oBase) (f32.demote_f64 (f64.load offset=16 (local.get $pBase))))
          (f32.store offset=12 (local.get $oBase) (f32.demote_f64 (f64.load offset=40 (local.get $pBase))))
          (f32.store offset=16 (local.get $oBase) (f32.demote_f64 (f64.load offset=24 (local.get $pBase))))
          (f32.store offset=20 (local.get $oBase) (f32.demote_f64 (f64.load offset=32 (local.get $pBase))))
          (f32.store offset=24 (local.get $oBase) (f32.demote_f64 (f64.load offset=48 (local.get $pBase))))
          (f32.store offset=28 (local.get $oBase) (f32.demote_f64 (f64.load offset=72 (local.get $pBase))))
          (f32.store offset=32 (local.get $oBase) (f32.demote_f64 (f64.load offset=56 (local.get $pBase))))
          (f32.store offset=36 (local.get $oBase) (f32.demote_f64 (f64.load offset=64 (local.get $pBase))))
          (f32.store offset=40 (local.get $oBase) (f32.demote_f64 (local.get $distFade)))
          (f32.store offset=44 (local.get $oBase) (f32.demote_f64 (f64.load offset=80 (local.get $pBase))))
          (local.set $bannerCount (i32.add (local.get $bannerCount) (i32.const 1)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopPeak)
      )
    )

    (if (i32.le_s (local.get $bannerCount) (i32.const 0))
      (then (return (i32.const 0)))
    )

    ;; OUT_UNIFORMS_BUF at 0xF500 (16 * f32)
    (f32.store (i32.const 0xF500) (f32.convert_i32_s (local.get $bannerCount)))
    (f32.store (i32.const 0xF504)
      (f32.demote_f64
        (select
          (f64.const 0)
          (call $detRem (local.get $safeTime) (f64.const 3600))
          (local.get $reducedMotion))))
    (f32.store (i32.const 0xF508)
      (f32.convert_i32_s (select (i32.const 1) (i32.const 0) (local.get $reducedMotion))))
    (f32.store (i32.const 0xF50C)
      (f32.demote_f64 (call $clamp (local.get $airDensity) (f64.const 0.05) (f64.const 1.5))))
    (f32.store (i32.const 0xF510) (f32.demote_f64 (local.get $sx)))
    (f32.store (i32.const 0xF514) (f32.demote_f64 (local.get $syDir)))
    (f32.store (i32.const 0xF518) (f32.demote_f64 (local.get $sz)))
    (f32.store (i32.const 0xF51C) (f32.demote_f64 (local.get $sunVis)))
    (f32.store (i32.const 0xF520) (f32.demote_f64 (local.get $sunR)))
    (f32.store (i32.const 0xF524) (f32.demote_f64 (local.get $sunG)))
    (f32.store (i32.const 0xF528) (f32.demote_f64 (local.get $sunB)))
    (f32.store (i32.const 0xF52C) (f32.demote_f64 (local.get $skyLight)))
    (f32.store (i32.const 0xF530)
      (f32.demote_f64
        (f64.mul
          (f64.mul
            (f64.sub (f64.const 1) (call $smoothstep (f64.const 0.03) (f64.const 0.34) (local.get $sz)))
            (call $smoothstep (f64.const -0.08) (f64.const 0.04) (local.get $sz)))
          (local.get $sunVis))))
    (f32.store (i32.const 0xF534) (f32.demote_f64 (f64.const 1.15)))
    (f32.store (i32.const 0xF538) (f32.const 0))
    (f32.store (i32.const 0xF53C) (f32.const 0))

    (local.get $bannerCount)
  )
)
