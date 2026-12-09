;; Zero-import static-memory WebAssembly kernel for WindRibbonsPass (`?flags=wind-ribbons`, #736).
;; Memory layout (2 fixed 64 KiB pages = 131,072 B, zero imports, no memory.grow):
;;   0x00000 .. 0x05FFF : CAND_BUF (384 * 64 B = 24,576 B):
;;                        +0 ds:f64, +8 du:f64, +16 horizDistSq:f64, +24 lengthM:f64,
;;                        +32 dirS:f64, +40 dirU:f64, +48 h0:i32, +52 h1:i32, +56 h2:i32
;;   0x06000 .. 0x0CBFF : SAMPLE_BUF (384 * 72 B = 27,648 B):
;;                        [anchorTs0, anchorS, worldU, backTs0, backS, backU, fwdTs0, fwdS, fwdU] f64
;;   0x0CC00 .. 0x0EFFF : HEIGHTS_BUF (384 * 24 B = 9,216 B):
;;                        [gCenter, gBack, gFwd] f64 (gCenter = NaN skips candidate)
;;   0x0F000 .. 0x14FFF : TMP_INST_BUF (384 * 64 B = 24,576 B, 16 * f32)
;;   0x15000 .. 0x155FF : DIST_SQ_BUF (384 * 4 B = 1,536 B, f32)
;;   0x15600 .. 0x15BFF : ORDER_BUF (384 * 4 B = 1,536 B, i32)
;;   0x15C00 .. 0x18BFF : OUT_INST_BUF (192 * 64 B = 12,288 B, sorted 16 * f32)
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
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $v)))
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

  (func $detDeltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $dt f64)
    (local $d f64)
    (local $halfC f64)
    (local.set $tiles (f64.div (local.get $C) (f64.const 64)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (call $detRem (f64.sub (local.get $bts0) (local.get $ats0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $detRem
        (f64.add (f64.mul (local.get $dt) (f64.const 64)) (f64.sub (local.get $bs) (local.get $as)))
        (local.get $C)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (local.get $d)
  )

  ;; Deterministic hashU32(a, b, c) matching placement.ts
  (func $hashU32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const 0x9e3779b1))
          (i32.mul (local.get $b) (i32.const 0x85ebca77)))
        (i32.mul (local.get $c) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x7feb352d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x846ca68b)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $hashUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.9604644775390625e-8))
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

  ;; Degree-14 / 13 Cody-Waite trig on [-0.12, 0.12] (exact 0-ULP match to JS Horner in placement.ts).
  (func $detCosSmall (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.add
      (f64.const 1)
      (f64.mul
        (local.get $x2)
        (f64.add
          (f64.const -0.5)
          (f64.mul
            (local.get $x2)
            (f64.add
              (f64.const 0.041666666666666664)
              (f64.mul
                (local.get $x2)
                (f64.add
                  (f64.const -0.001388888888888889)
                  (f64.mul
                    (local.get $x2)
                    (f64.add
                      (f64.const 2.48015873015873e-5)
                      (f64.mul
                        (local.get $x2)
                        (f64.const -2.7557319223985894e-7)))))))))))
  )

  (func $detSinSmall (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 2.755731922398589e-6)
                        (f64.mul
                          (local.get $x2)
                          (f64.const -2.505210838544172e-8))))))))))))
  )

  (func $isWindowStrip (param $pairs i32) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $detFloorMod (local.get $sNorm) (f64.const 1)))
    (local.set $p (call $detFloorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.const 1)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isRibbonClearOfWindows (param $pairs i32) (param $C f64) (param $centerS f64) (param $halfSpanS f64) (result i32)
    (local $marginS f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 1)))
    )
    (if
      (call $isWindowStrip
        (local.get $pairs)
        (f64.div (call $detFloorMod (local.get $centerS) (local.get $C)) (local.get $C)))
      (then (return (i32.const 0)))
    )
    (local.set $marginS (f64.add (local.get $halfSpanS) (f64.const 28)))
    (if
      (call $isWindowStrip
        (local.get $pairs)
        (f64.div
          (call $detFloorMod (f64.sub (local.get $centerS) (local.get $marginS)) (local.get $C))
          (local.get $C)))
      (then (return (i32.const 0)))
    )
    (if
      (call $isWindowStrip
        (local.get $pairs)
        (f64.div
          (call $detFloorMod (f64.add (local.get $centerS) (local.get $marginS)) (local.get $C))
          (local.get $C)))
      (then (return (i32.const 0)))
    )
    (i32.const 1)
  )

  ;; Phase 1: Collect grid candidates passing probability, Option B window exclusion, and horizontal range.
  ;; Returns candidate count, or -1 if > candCap.
  (func (export "collectWindCandidates")
    (param $C f64)
    (param $W f64)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camAbsS f64)
    (param $maxDistM f64)
    (param $baseDirS f64)
    (param $baseDirU f64)
    (param $seed32 i32)
    (param $bandPairs i32)
    (param $candCap i32)
    (result i32)
    (local $cellsAround f64)
    (local $actualCellS f64)
    (local $halfW f64)
    (local $marginU f64)
    (local $maxDistSq f64)
    (local $camCellS f64)
    (local $camCellU f64)
    (local $cellRadius i32)
    (local $dcs i32)
    (local $dcu i32)
    (local $csF f64)
    (local $cuF f64)
    (local $csI i32)
    (local $cuI i32)
    (local $cellCenterU f64)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $lengthM f64)
    (local $yawJitter f64)
    (local $cy f64)
    (local $sy f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $anchorTs0 f64)
    (local $anchorS f64)
    (local $ds f64)
    (local $du f64)
    (local $horizDistSq f64)
    (local $backWorldS f64)
    (local $backTs0 f64)
    (local $fwdWorldS f64)
    (local $fwdTs0 f64)
    (local $candCount i32)
    (local $cBase i32)
    (local $sBase i32)

    (local.set $cellsAround
      (f64.max (f64.const 1) (call $roundPos (f64.div (local.get $C) (f64.const 160)))))
    (local.set $actualCellS (f64.div (local.get $C) (local.get $cellsAround)))
    (local.set $halfW (f64.mul (local.get $W) (f64.const 0.5)))
    (local.set $marginU (f64.min (f64.const 80) (f64.mul (local.get $halfW) (f64.const 0.25))))
    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))
    (local.set $camCellS (f64.floor (f64.div (local.get $camAbsS) (local.get $actualCellS))))
    (local.set $camCellU (f64.floor (f64.div (local.get $camU) (f64.const 160))))
    (local.set $cellRadius
      (i32.trunc_f64_s
        (f64.min
          (f64.const 10)
          (f64.add (f64.ceil (f64.div (local.get $maxDistM) (f64.const 160))) (f64.const 1)))))

    (local.set $dcs (i32.sub (i32.const 0) (local.get $cellRadius)))
    (block $doneS
      (loop $loopS
        (br_if $doneS (i32.gt_s (local.get $dcs) (local.get $cellRadius)))
        (local.set $csF
          (call $detFloorMod
            (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dcs)))
            (local.get $cellsAround)))
        (local.set $csI (call $toI32 (local.get $csF)))

        (local.set $dcu (i32.sub (i32.const 0) (local.get $cellRadius)))
        (block $doneU
          (loop $loopU
            (br_if $doneU (i32.gt_s (local.get $dcu) (local.get $cellRadius)))
            (block $contU
              (local.set $cuF (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $dcu))))
              (local.set $cuI (call $toI32 (local.get $cuF)))
              (local.set $cellCenterU
                (f64.mul (f64.add (local.get $cuF) (f64.const 0.5)) (f64.const 160)))
              (br_if $contU
                (i32.or
                  (f64.lt (local.get $cellCenterU) (f64.add (f64.neg (local.get $halfW)) (local.get $marginU)))
                  (f64.gt (local.get $cellCenterU) (f64.sub (local.get $halfW) (local.get $marginU)))))

              (local.set $h0
                (call $hashU32
                  (local.get $csI)
                  (local.get $cuI)
                  (i32.xor (local.get $seed32) (i32.const 0x4b1d9a23))))
              (br_if $contU (f64.gt (call $hashUnit (local.get $h0)) (f64.const 0.42)))

              (local.set $h1
                (call $hashU32
                  (local.get $csI)
                  (local.get $cuI)
                  (i32.xor (local.get $seed32) (i32.const 0x2f6e2b11))))
              (local.set $h2
                (call $hashU32
                  (local.get $csI)
                  (local.get $cuI)
                  (i32.xor (local.get $seed32) (i32.const 0x61c88647))))

              (local.set $worldS
                (call $detFloorMod
                  (f64.add
                    (f64.mul (f64.add (local.get $csF) (f64.const 0.5)) (local.get $actualCellS))
                    (f64.mul
                      (f64.mul (f64.sub (call $hashUnit (local.get $h1)) (f64.const 0.5)) (local.get $actualCellS))
                      (f64.const 0.72)))
                  (local.get $C)))
              (local.set $worldU
                (f64.add
                  (local.get $cellCenterU)
                  (f64.mul
                    (f64.mul
                      (f64.sub (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 8))) (f64.const 0.5))
                      (f64.const 160))
                    (f64.const 0.72))))
              (br_if $contU
                (i32.or
                  (f64.lt (local.get $worldU) (f64.add (f64.neg (local.get $halfW)) (local.get $marginU)))
                  (f64.gt (local.get $worldU) (f64.sub (local.get $halfW) (local.get $marginU)))))

              (local.set $lengthM
                (f64.add (f64.const 64) (f64.mul (call $hashUnit (local.get $h2)) (f64.const 62))))
              (local.set $yawJitter
                (f64.mul
                  (f64.sub (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 8))) (f64.const 0.5))
                  (f64.const 0.24)))
              (local.set $cy (call $detCosSmall (local.get $yawJitter)))
              (local.set $sy (call $detSinSmall (local.get $yawJitter)))
              (local.set $dirS
                (f64.sub
                  (f64.mul (local.get $baseDirS) (local.get $cy))
                  (f64.mul (local.get $baseDirU) (local.get $sy))))
              (local.set $dirU
                (f64.add
                  (f64.mul (local.get $baseDirS) (local.get $sy))
                  (f64.mul (local.get $baseDirU) (local.get $cy))))

              (br_if $contU
                (i32.eqz
                  (call $isRibbonClearOfWindows
                    (local.get $bandPairs)
                    (local.get $C)
                    (local.get $worldS)
                    (f64.mul (f64.mul (f64.abs (local.get $dirS)) (local.get $lengthM)) (f64.const 0.5)))))

              (local.set $anchorTs0 (f64.floor (f64.div (local.get $worldS) (f64.const 64))))
              (local.set $anchorS (f64.sub (local.get $worldS) (f64.mul (local.get $anchorTs0) (f64.const 64))))
              (local.set $ds
                (call $detDeltaAlong
                  (local.get $camTs0) (local.get $camS) (local.get $anchorTs0) (local.get $anchorS) (local.get $C)))
              (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
              (local.set $horizDistSq
                (f64.add
                  (f64.mul (local.get $ds) (local.get $ds))
                  (f64.mul (local.get $du) (local.get $du))))
              (br_if $contU
                (i32.or
                  (f64.gt (local.get $horizDistSq) (local.get $maxDistSq))
                  (f64.lt (local.get $horizDistSq) (f64.const 16))))

              (if (i32.ge_u (local.get $candCount) (local.get $candCap))
                (then (return (i32.const -1)))
              )

              (local.set $cBase (i32.mul (local.get $candCount) (i32.const 64)))
              (f64.store offset=0 (local.get $cBase) (local.get $ds))
              (f64.store offset=8 (local.get $cBase) (local.get $du))
              (f64.store offset=16 (local.get $cBase) (local.get $horizDistSq))
              (f64.store offset=24 (local.get $cBase) (local.get $lengthM))
              (f64.store offset=32 (local.get $cBase) (local.get $dirS))
              (f64.store offset=40 (local.get $cBase) (local.get $dirU))
              (i32.store offset=48 (local.get $cBase) (local.get $h0))
              (i32.store offset=52 (local.get $cBase) (local.get $h1))
              (i32.store offset=56 (local.get $cBase) (local.get $h2))

              (local.set $backWorldS
                (call $detFloorMod
                  (f64.sub (local.get $worldS) (f64.mul (local.get $dirS) (f64.const 42)))
                  (local.get $C)))
              (local.set $backTs0 (f64.floor (f64.div (local.get $backWorldS) (f64.const 64))))
              (local.set $fwdWorldS
                (call $detFloorMod
                  (f64.add (local.get $worldS) (f64.mul (local.get $dirS) (f64.const 42)))
                  (local.get $C)))
              (local.set $fwdTs0 (f64.floor (f64.div (local.get $fwdWorldS) (f64.const 64))))

              (local.set $sBase (i32.add (i32.const 0x06000) (i32.mul (local.get $candCount) (i32.const 72))))
              (f64.store offset=0 (local.get $sBase) (local.get $anchorTs0))
              (f64.store offset=8 (local.get $sBase) (local.get $anchorS))
              (f64.store offset=16 (local.get $sBase) (local.get $worldU))
              (f64.store offset=24 (local.get $sBase) (local.get $backTs0))
              (f64.store offset=32 (local.get $sBase)
                (f64.sub (local.get $backWorldS) (f64.mul (local.get $backTs0) (f64.const 64))))
              (f64.store offset=40 (local.get $sBase)
                (call $clamp
                  (f64.sub (local.get $worldU) (f64.mul (local.get $dirU) (f64.const 42)))
                  (f64.neg (local.get $halfW))
                  (local.get $halfW)))
              (f64.store offset=48 (local.get $sBase) (local.get $fwdTs0))
              (f64.store offset=56 (local.get $sBase)
                (f64.sub (local.get $fwdWorldS) (f64.mul (local.get $fwdTs0) (f64.const 64))))
              (f64.store offset=64 (local.get $sBase)
                (call $clamp
                  (f64.add (local.get $worldU) (f64.mul (local.get $dirU) (f64.const 42)))
                  (f64.neg (local.get $halfW))
                  (local.get $halfW)))

              (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
            )
            (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
            (br $loopU)
          )
        )
        (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
        (br $loopS)
      )
    )
    (local.get $candCount)
  )

  ;; Phase 2: Evaluates ridge lift, altitude band, near/far fades, packs instances, insertion-sorts
  ;; nearest-first by f32 distSq, and copies top maxOut into OUT_INST_BUF.
  (func (export "packWindCandidates")
    (param $candCount i32)
    (param $maxOut i32)
    (param $camH f64)
    (param $maxDistM f64)
    (param $farFadeStartM f64)
    (param $baseSpeed f64)
    (param $cylMaxAltM f64)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $maxDistSq f64)
    (local $cBase i32)
    (local $hBase i32)
    (local $tBase i32)
    (local $gCenter f64)
    (local $gBack f64)
    (local $gFwd f64)
    (local $groundBase f64)
    (local $slopeClimb f64)
    (local $ridgeMix f64)
    (local $curveLiftM f64)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)
    (local $altRand f64)
    (local $camAgl f64)
    (local $aglBand f64)
    (local $baseH f64)
    (local $dh f64)
    (local $dist3dSq f64)
    (local $dist3d f64)
    (local $fadeAlpha f64)
    (local $key i32)
    (local $keyD f32)
    (local $j i32)
    (local $oj i32)
    (local $kept i32)
    (local $srcOff i32)
    (local $dstOff i32)

    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))

    (block $doneCand
      (loop $loopCand
        (br_if $doneCand (i32.ge_u (local.get $i) (local.get $candCount)))
        (block $contCand
          (local.set $hBase (i32.add (i32.const 0x0CC00) (i32.mul (local.get $i) (i32.const 24))))
          (local.set $gCenter (f64.load offset=0 (local.get $hBase)))
          (br_if $contCand (f64.ne (local.get $gCenter) (local.get $gCenter)))

          (local.set $gBack (f64.load offset=8 (local.get $hBase)))
          (if (f64.ne (f64.sub (local.get $gBack) (local.get $gBack)) (f64.const 0))
            (then (local.set $gBack (local.get $gCenter)))
          )
          (local.set $gFwd (f64.load offset=16 (local.get $hBase)))
          (if (f64.ne (f64.sub (local.get $gFwd) (local.get $gFwd)) (f64.const 0))
            (then (local.set $gFwd (local.get $gCenter)))
          )

          (local.set $groundBase
            (f64.max
              (f64.const 0)
              (f64.max
                (local.get $gCenter)
                (f64.add (f64.mul (local.get $gBack) (f64.const 0.5)) (f64.mul (local.get $gFwd) (f64.const 0.5))))))
          (local.set $slopeClimb (f64.sub (local.get $gFwd) (local.get $gBack)))
          (local.set $ridgeMix (call $smoothstep (f64.const 5) (f64.const 26) (local.get $slopeClimb)))
          (local.set $curveLiftM
            (f64.mul
              (local.get $ridgeMix)
              (call $clamp
                (f64.add (f64.const 8) (f64.mul (local.get $slopeClimb) (f64.const 0.85)))
                (f64.const 8)
                (f64.const 48))))

          (local.set $cBase (i32.mul (local.get $i) (i32.const 64)))
          (local.set $h0 (i32.load offset=48 (local.get $cBase)))
          (local.set $h1 (i32.load offset=52 (local.get $cBase)))
          (local.set $h2 (i32.load offset=56 (local.get $cBase)))

          (local.set $altRand (call $hashUnit (i32.shr_u (local.get $h0) (i32.const 8))))
          (local.set $camAgl (f64.max (f64.const 0) (f64.sub (local.get $camH) (local.get $groundBase))))
          (if (f64.gt (local.get $camAgl) (f64.const 90))
            (then
              (local.set $aglBand
                (f64.add
                  (f64.const 18)
                  (f64.mul
                    (local.get $altRand)
                    (f64.min (f64.const 260) (f64.add (f64.mul (local.get $camAgl) (f64.const 0.85)) (f64.const 60)))))))
            (else
              (local.set $aglBand
                (f64.add
                  (f64.const 12)
                  (f64.mul
                    (local.get $altRand)
                    (f64.add (f64.const 58) (f64.mul (local.get $ridgeMix) (f64.const 34)))))))
          )
          (local.set $baseH
            (f64.min
              (f64.add (local.get $groundBase) (local.get $aglBand))
              (f64.sub (f64.sub (local.get $cylMaxAltM) (local.get $curveLiftM)) (f64.const 4))))
          (br_if $contCand (f64.lt (local.get $baseH) (f64.add (local.get $groundBase) (f64.const 4))))

          (local.set $dh (f64.sub (local.get $baseH) (local.get $camH)))
          (local.set $dist3dSq
            (f64.add (f64.load offset=16 (local.get $cBase)) (f64.mul (local.get $dh) (local.get $dh))))
          (br_if $contCand (f64.gt (local.get $dist3dSq) (local.get $maxDistSq)))
          (local.set $dist3d (f64.sqrt (local.get $dist3dSq)))

          (local.set $fadeAlpha
            (f64.mul
              (f64.mul
                (call $smoothstep (f64.const 28) (f64.const 76) (local.get $dist3d))
                (f64.sub (f64.const 1) (call $smoothstep (local.get $farFadeStartM) (local.get $maxDistM) (local.get $dist3d))))
              (f64.add (f64.const 0.58) (f64.mul (f64.const 0.42) (local.get $ridgeMix)))))
          (br_if $contCand (f64.le (local.get $fadeAlpha) (f64.const 0.015)))

          (local.set $tBase (i32.add (i32.const 0x0F000) (i32.mul (local.get $count) (i32.const 64))))
          (f32.store offset=0 (local.get $tBase) (f32.demote_f64 (f64.load offset=0 (local.get $cBase))))
          (f32.store offset=4 (local.get $tBase) (f32.demote_f64 (f64.load offset=8 (local.get $cBase))))
          (f32.store offset=8 (local.get $tBase) (f32.demote_f64 (local.get $baseH)))
          (f32.store offset=12 (local.get $tBase) (f32.demote_f64 (f64.load offset=24 (local.get $cBase))))
          (f32.store offset=16 (local.get $tBase) (f32.demote_f64 (f64.load offset=32 (local.get $cBase))))
          (f32.store offset=20 (local.get $tBase) (f32.demote_f64 (f64.load offset=40 (local.get $cBase))))
          (f32.store offset=24 (local.get $tBase) (f32.demote_f64 (local.get $curveLiftM)))
          (f32.store offset=28 (local.get $tBase)
            (f32.demote_f64
              (f64.mul
                (f64.sub (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 16))) (f64.const 0.5))
                (f64.add (f64.const 10) (f64.mul (f64.const 10) (f64.sub (f64.const 1) (local.get $ridgeMix)))))))
          (f32.store offset=32 (local.get $tBase)
            (f32.demote_f64
              (f64.add
                (f64.add (f64.const 0.85) (f64.mul (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 16))) (f64.const 0.95)))
                (f64.mul (local.get $ridgeMix) (f64.const 0.45)))))
          (f32.store offset=36 (local.get $tBase) (f32.demote_f64 (call $hashUnit (i32.shr_u (local.get $h0) (i32.const 16)))))
          (f32.store offset=40 (local.get $tBase) (f32.demote_f64 (local.get $ridgeMix)))
          (f32.store offset=44 (local.get $tBase) (f32.demote_f64 (local.get $fadeAlpha)))
          (f32.store offset=48 (local.get $tBase)
            (f32.demote_f64
              (f64.mul
                (f64.mul
                  (local.get $baseSpeed)
                  (f64.add (f64.const 0.85) (f64.mul (f64.const 0.35) (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 4))))))
                (f64.add (f64.const 1) (f64.mul (f64.const 0.25) (local.get $ridgeMix))))))
          (f32.store offset=52 (local.get $tBase)
            (f32.demote_f64
              (f64.add
                (f64.const 1)
                (f64.mul
                  (f64.floor (f64.mul (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 4))) (f64.const 2)))
                  (f64.const 0.5)))))
          (f32.store offset=56 (local.get $tBase) (f32.demote_f64 (local.get $dist3d)))
          (f32.store offset=60 (local.get $tBase) (f32.const 0))

          (f32.store (i32.add (i32.const 0x15000) (i32.mul (local.get $count) (i32.const 4)))
            (f32.demote_f64 (local.get $dist3dSq)))
          (i32.store (i32.add (i32.const 0x15600) (i32.mul (local.get $count) (i32.const 4)))
            (local.get $count))
          (local.set $count (i32.add (local.get $count) (i32.const 1)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopCand)
      )
    )

    ;; Insertion sort indices nearest-first using exact f32 distSq
    (local.set $i (i32.const 1))
    (block $doneSort
      (loop $loopSort
        (br_if $doneSort (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $key (i32.load (i32.add (i32.const 0x15600) (i32.mul (local.get $i) (i32.const 4)))))
        (local.set $keyD (f32.load (i32.add (i32.const 0x15000) (i32.mul (local.get $key) (i32.const 4)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $doneInner
          (loop $loopInner
            (br_if $doneInner (i32.lt_s (local.get $j) (i32.const 0)))
            (local.set $oj (i32.load (i32.add (i32.const 0x15600) (i32.mul (local.get $j) (i32.const 4)))))
            (br_if $doneInner
              (f32.le (f32.load (i32.add (i32.const 0x15000) (i32.mul (local.get $oj) (i32.const 4)))) (local.get $keyD)))
            (i32.store
              (i32.add (i32.const 0x15600) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 4)))
              (local.get $oj))
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $loopInner)
          )
        )
        (i32.store
          (i32.add (i32.const 0x15600) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 4)))
          (local.get $key))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopSort)
      )
    )

    ;; Copy top kept = min(count, maxOut) into OUT_INST_BUF
    (local.set $kept (select (local.get $count) (local.get $maxOut) (i32.lt_s (local.get $count) (local.get $maxOut))))
    (local.set $i (i32.const 0))
    (block $doneCopy
      (loop $loopCopy
        (br_if $doneCopy (i32.ge_u (local.get $i) (local.get $kept)))
        (local.set $key (i32.load (i32.add (i32.const 0x15600) (i32.mul (local.get $i) (i32.const 4)))))
        (local.set $srcOff (i32.add (i32.const 0x0F000) (i32.mul (local.get $key) (i32.const 64))))
        (local.set $dstOff (i32.add (i32.const 0x15C00) (i32.mul (local.get $i) (i32.const 64))))
        (i64.store offset=0 (local.get $dstOff) (i64.load offset=0 (local.get $srcOff)))
        (i64.store offset=8 (local.get $dstOff) (i64.load offset=8 (local.get $srcOff)))
        (i64.store offset=16 (local.get $dstOff) (i64.load offset=16 (local.get $srcOff)))
        (i64.store offset=24 (local.get $dstOff) (i64.load offset=24 (local.get $srcOff)))
        (i64.store offset=32 (local.get $dstOff) (i64.load offset=32 (local.get $srcOff)))
        (i64.store offset=40 (local.get $dstOff) (i64.load offset=40 (local.get $srcOff)))
        (i64.store offset=48 (local.get $dstOff) (i64.load offset=48 (local.get $srcOff)))
        (i64.store offset=56 (local.get $dstOff) (i64.load offset=56 (local.get $srcOff)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopCopy)
      )
    )
    (local.get $kept)
  )
)
