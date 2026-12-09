;; Zero-import static-memory WebAssembly kernel for OceanSpoutsPass (`?flags=ocean-spouts`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x34EF : CAND_BUF (121 * 112 B = 13,552 B, 14 * f64):
;;                      [cellCenterS, cellCenterU, validFlag, anchorS, anchorU,
;;                       spoutHeightM, ringRadiusM, cycleLenS, activeFrac, phaseOffsetS,
;;                       headingRad, hueSeed, windLean, flukeScale]
;;   0x3600 .. 0x39C7 : ACCEPT_BUF (121 * 8 B = 968 B, f64 accept flag 1.0 or 0.0)
;;   0x3A00 .. 0x3FFF : CACHE_SLOTS_BUF (32 * 48 B = 1,536 B):
;;                      [podAbsS: f64 (+0), podU..podFlukeScale: 10 * f32 (+8..+44)]
;;   0x4000 .. 0x4BFF : OUT_INST_BUF (64 * 48 B = 3,072 B, 12 * f32)
(module
  (memory (export "mem") 1 1)

  (func $toI64 (param $x f64) (result i64)
    (i64.trunc_f64_s (f64.trunc (local.get $x)))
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
    (local.set $d (call $detFloorMod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $C)))
    (if (f64.gt (local.get $d) (f64.mul (f64.const 0.5) (local.get $C)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
    )
    (local.get $d)
  )

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.div
      (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11)))
      (f64.const 9007199254740992))
  )

  (func $isOneillWindow (param $pairs i32) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0))
                (f64.ne (f64.sub (local.get $sNorm) (local.get $sNorm)) (f64.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $f (call $detFloorMod (local.get $sNorm) (f64.const 1)))
    (local.set $p (call $detFloorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.const 1)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isSpoutInWindow (param $pairs i32) (param $C f64) (param $absS f64) (result i32)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (f64.le (local.get $C) (f64.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (f64.div (call $detFloorMod (local.get $absS) (local.get $C)) (local.get $C)))
    (local.set $margin (f64.div (f64.const 0.015) (f64.convert_i32_s (local.get $pairs))))
    (if (call $isOneillWindow (local.get $pairs) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isOneillWindow (local.get $pairs) (call $detFloorMod (f64.sub (local.get $sNorm) (local.get $margin)) (f64.const 1)))
      (then (return (i32.const 1)))
    )
    (call $isOneillWindow (local.get $pairs) (call $detFloorMod (f64.add (local.get $sNorm) (local.get $margin)) (f64.const 1)))
  )

  (func $evaluateCyclePhase (param $simTimeS f64) (param $cycleLenS f64) (param $activeFrac f64) (param $phaseOffsetS f64) (result f64)
    (local $len f64)
    (local $local f64)
    (local.set $len (f64.max (f64.const 4) (local.get $cycleLenS)))
    (local.set $local
      (f64.div (call $detFloorMod (f64.add (local.get $simTimeS) (local.get $phaseOffsetS)) (local.get $len)) (local.get $len)))
    (if (f64.ge (local.get $local) (local.get $activeFrac))
      (then (return (f64.const -1)))
    )
    (f64.div (local.get $local) (f64.max (f64.const 0.05) (local.get $activeFrac)))
  )

  ;; Step 1: Traverse disc ds^2 + du^2 <= 27 around (centerCellS, centerCellU), pre-filter
  ;; width & cell-center O'Neill windows, compute native i64 SplitMix64 pod properties,
  ;; and store candidates into CAND_BUF (<= 121 candidates).
  (func (export "collectSpoutCandidates")
    (param $C f64)
    (param $halfW f64)
    (param $totalCellsS f64)
    (param $cellStepS f64)
    (param $centerCellS f64)
    (param $centerCellU f64)
    (param $seedLo i32)
    (param $seedHi i32)
    (param $bandPairs i32)
    (result i32)
    (local $seed i64)
    (local $du i32)
    (local $ds i32)
    (local $cuF f64)
    (local $cellCenterU f64)
    (local $uLimit f64)
    (local $csF f64)
    (local $cellCenterS f64)
    (local $cellKey i64)
    (local $hCell i64)
    (local $h1 i64)
    (local $h2 i64)
    (local $h3 i64)
    (local $anchorS f64)
    (local $cycleLenS f64)
    (local $valid f64)
    (local $count i32)
    (local $base i32)

    (local.set $seed
      (i64.or
        (i64.extend_i32_u (local.get $seedLo))
        (i64.shl (i64.extend_i32_u (local.get $seedHi)) (i64.const 32))))
    (local.set $uLimit (f64.sub (local.get $halfW) (f64.const 384)))

    (local.set $du (i32.const -5))
    (block $doneU
      (loop $loopU
        (br_if $doneU (i32.gt_s (local.get $du) (i32.const 5)))
        (block $contU
          (local.set $cuF (f64.add (local.get $centerCellU) (f64.convert_i32_s (local.get $du))))
          (local.set $cellCenterU (f64.mul (f64.add (local.get $cuF) (f64.const 0.5)) (f64.const 384)))
          (br_if $contU
            (i32.and
              (f64.gt (local.get $halfW) (f64.const 0))
              (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $uLimit))))

          (local.set $ds (i32.const -5))
          (block $doneS
            (loop $loopS
              (br_if $doneS
                (i32.or
                  (i32.gt_s (local.get $ds) (i32.const 5))
                  (i32.ge_u (local.get $count) (i32.const 121))))
              (block $contS
                (br_if $contS
                  (i32.gt_s
                    (i32.add
                      (i32.mul (local.get $ds) (local.get $ds))
                      (i32.mul (local.get $du) (local.get $du)))
                    (i32.const 27)))
                (local.set $csF
                  (call $detFloorMod
                    (f64.add (local.get $centerCellS) (f64.convert_i32_s (local.get $ds)))
                    (local.get $totalCellsS)))
                (local.set $cellCenterS
                  (f64.mul (f64.add (local.get $csF) (f64.const 0.5)) (local.get $cellStepS)))
                (br_if $contS (call $isSpoutInWindow (local.get $bandPairs) (local.get $C) (local.get $cellCenterS)))

                (local.set $cellKey
                  (i64.xor
                    (i64.xor
                      (local.get $seed)
                      (i64.mul (call $toI64 (local.get $csF)) (i64.const 0x517cc1b727220a95)))
                    (i64.mul
                      (call $toI64 (f64.add (local.get $cuF) (f64.const 1073741824)))
                      (i64.const 0x2545f4914f6cdd1d))))
                (local.set $hCell (call $mix64 (local.get $cellKey)))

                (local.set $base (i32.mul (local.get $count) (i32.const 112)))
                (f64.store offset=0 (local.get $base) (local.get $cellCenterS))
                (f64.store offset=8 (local.get $base) (local.get $cellCenterU))

                (local.set $valid (f64.const 0))
                (if (f64.le (call $u01 (local.get $hCell)) (f64.const 0.55))
                  (then
                    (local.set $h1 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x94d049bb133111eb))))
                    (local.set $h2 (call $mix64 (i64.xor (local.get $h1) (i64.const 0xbf58476d1ce4e5b9))))
                    (local.set $anchorS
                      (call $detFloorMod
                        (f64.add
                          (local.get $cellCenterS)
                          (f64.mul
                            (f64.mul (f64.sub (call $u01 (local.get $h1)) (f64.const 0.5)) (local.get $cellStepS))
                            (f64.const 0.72)))
                        (local.get $C)))
                    (if (i32.eqz (call $isSpoutInWindow (local.get $bandPairs) (local.get $C) (local.get $anchorS)))
                      (then
                        (local.set $valid (f64.const 1))
                        (local.set $h3 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x9e3779b97f4a7c15))))
                        (local.set $cycleLenS
                          (f64.add (f64.const 12) (f64.mul (call $u01 (local.get $h3)) (f64.const 10))))
                        (f64.store offset=24 (local.get $base) (local.get $anchorS))
                        (f64.store offset=32 (local.get $base)
                          (f64.add
                            (local.get $cellCenterU)
                            (f64.mul
                              (f64.mul (f64.sub (call $u01 (local.get $h2)) (f64.const 0.5)) (f64.const 384))
                              (f64.const 0.72))))
                        (f64.store offset=40 (local.get $base)
                          (f64.add
                            (f64.const 8)
                            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x33)))) (f64.const 10))))
                        (f64.store offset=48 (local.get $base)
                          (f64.add
                            (f64.const 12)
                            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h1) (i64.const 0x44)))) (f64.const 12))))
                        (f64.store offset=56 (local.get $base) (local.get $cycleLenS))
                        (f64.store offset=64 (local.get $base)
                          (f64.add
                            (f64.const 0.42)
                            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h1) (i64.const 0x11)))) (f64.const 0.14))))
                        (f64.store offset=72 (local.get $base)
                          (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x22)))) (local.get $cycleLenS)))
                        (f64.store offset=80 (local.get $base)
                          (f64.mul
                            (f64.mul
                              (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x55))))
                              (f64.const 3.141592653589793))
                            (f64.const 2)))
                        (f64.store offset=88 (local.get $base)
                          (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x66)))))
                        (f64.store offset=96 (local.get $base)
                          (f64.add
                            (f64.const 0.12)
                            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h1) (i64.const 0x77)))) (f64.const 0.18))))
                        (f64.store offset=104 (local.get $base)
                          (f64.add
                            (f64.const 0.85)
                            (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x88)))) (f64.const 0.35))))))))
                (f64.store offset=16 (local.get $base) (local.get $valid))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))
              )
              (local.set $ds (i32.add (local.get $ds) (i32.const 1)))
              (br $loopS)
            )
          )
        )
        (local.set $du (i32.add (local.get $du) (i32.const 1)))
        (br $loopU)
      )
    )
    (local.get $count)
  )

  ;; Step 2: Pack accepted pods (ACCEPT_BUF[i] > 0.5) up to maxPods into CACHE_SLOTS_BUF
  ;; (podAbsS as f64, remaining 10 pod fields f32-quantized to match Float32Array fields 0-ULP).
  (func (export "buildSpoutCache")
    (param $usedCands i32)
    (param $maxPods i32)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $cBase i32)
    (local $sBase i32)

    (block $done
      (loop $loop
        (br_if $done
          (i32.or
            (i32.ge_u (local.get $i) (local.get $usedCands))
            (i32.ge_u (local.get $count) (local.get $maxPods))))
        (if (f64.gt (f64.load (i32.add (i32.const 0x3600) (i32.mul (local.get $i) (i32.const 8)))) (f64.const 0.5))
          (then
            (local.set $cBase (i32.mul (local.get $i) (i32.const 112)))
            (local.set $sBase (i32.add (i32.const 0x3A00) (i32.mul (local.get $count) (i32.const 48))))
            (f64.store offset=0 (local.get $sBase) (f64.load offset=24 (local.get $cBase)))
            (f32.store offset=8 (local.get $sBase) (f32.demote_f64 (f64.load offset=32 (local.get $cBase))))
            (f32.store offset=12 (local.get $sBase) (f32.demote_f64 (f64.load offset=40 (local.get $cBase))))
            (f32.store offset=16 (local.get $sBase) (f32.demote_f64 (f64.load offset=48 (local.get $cBase))))
            (f32.store offset=20 (local.get $sBase) (f32.demote_f64 (f64.load offset=56 (local.get $cBase))))
            (f32.store offset=24 (local.get $sBase) (f32.demote_f64 (f64.load offset=64 (local.get $cBase))))
            (f32.store offset=28 (local.get $sBase) (f32.demote_f64 (f64.load offset=72 (local.get $cBase))))
            (f32.store offset=32 (local.get $sBase) (f32.demote_f64 (f64.load offset=80 (local.get $cBase))))
            (f32.store offset=36 (local.get $sBase) (f32.demote_f64 (f64.load offset=88 (local.get $cBase))))
            (f32.store offset=40 (local.get $sBase) (f32.demote_f64 (f64.load offset=96 (local.get $cBase))))
            (f32.store offset=44 (local.get $sBase) (f32.demote_f64 (f64.load offset=104 (local.get $cBase))))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $count)
  )

  ;; Step 3: Warm frame pack from CACHE_SLOTS_BUF into OUT_INST_BUF (2 instances per active pod).
  (func (export "packSpoutFrame")
    (param $podCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $simTimeS f64)
    (param $C f64)
    (param $cap i32)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $podLimit i32)
    (local $instLimit i32)
    (local $sBase i32)
    (local $o0 i32)
    (local $o1 i32)
    (local $cycleLenS f64)
    (local $phaseOffS f64)
    (local $lifeU f64)
    (local $relS f64)
    (local $relU f64)
    (local $relSF32 f32)
    (local $relUF32 f32)
    (local $lifeUF32 f32)
    (local $spoutH f32)
    (local $ringR f32)
    (local $heading f32)
    (local $phaseF32 f32)
    (local $cycleF32 f32)
    (local $hueSeed f32)
    (local $windLean f32)
    (local $flukeScale f32)

    (local.set $podLimit
      (select (local.get $podCount) (i32.const 32) (i32.lt_u (local.get $podCount) (i32.const 32))))
    (local.set $instLimit
      (select (local.get $cap) (i32.const 64) (i32.lt_u (local.get $cap) (i32.const 64))))

    (block $done
      (loop $loop
        (br_if $done
          (i32.or
            (i32.ge_u (local.get $i) (local.get $podLimit))
            (i32.gt_u (i32.add (local.get $visible) (i32.const 2)) (local.get $instLimit))))
        (block $cont
          (local.set $sBase (i32.add (i32.const 0x3A00) (i32.mul (local.get $i) (i32.const 48))))
          (local.set $cycleF32 (f32.load offset=20 (local.get $sBase)))
          (local.set $phaseF32 (f32.load offset=28 (local.get $sBase)))
          (local.set $cycleLenS (f64.promote_f32 (local.get $cycleF32)))
          (local.set $phaseOffS (f64.promote_f32 (local.get $phaseF32)))
          (local.set $lifeU
            (call $evaluateCyclePhase
              (local.get $simTimeS)
              (local.get $cycleLenS)
              (f64.promote_f32 (f32.load offset=24 (local.get $sBase)))
              (local.get $phaseOffS)))
          (br_if $cont (f64.lt (local.get $lifeU) (f64.const 0)))

          (local.set $relS (call $wrapDeltaS (local.get $wrappedCamS) (f64.load offset=0 (local.get $sBase)) (local.get $C)))
          (local.set $relU (f64.sub (f64.promote_f32 (f32.load offset=8 (local.get $sBase))) (local.get $camU)))
          (br_if $cont
            (f64.gt
              (f64.add (f64.mul (local.get $relS) (local.get $relS)) (f64.mul (local.get $relU) (local.get $relU)))
              (f64.const 3686400)))

          (local.set $relSF32 (f32.demote_f64 (local.get $relS)))
          (local.set $relUF32 (f32.demote_f64 (local.get $relU)))
          (local.set $lifeUF32 (f32.demote_f64 (local.get $lifeU)))
          (local.set $spoutH (f32.load offset=12 (local.get $sBase)))
          (local.set $ringR (f32.load offset=16 (local.get $sBase)))
          (local.set $heading (f32.load offset=32 (local.get $sBase)))
          (local.set $hueSeed (f32.load offset=36 (local.get $sBase)))
          (local.set $windLean (f32.load offset=40 (local.get $sBase)))
          (local.set $flukeScale (f32.load offset=44 (local.get $sBase)))

          (local.set $o0 (i32.add (i32.const 0x4000) (i32.mul (local.get $visible) (i32.const 48))))
          (local.set $o1 (i32.add (local.get $o0) (i32.const 48)))

          ;; Instance 0: splash ring (kind = 1)
          (f32.store offset=0 (local.get $o0) (local.get $relSF32))
          (f32.store offset=4 (local.get $o0) (local.get $relUF32))
          (f32.store offset=8 (local.get $o0) (local.get $spoutH))
          (f32.store offset=12 (local.get $o0) (local.get $ringR))
          (f32.store offset=16 (local.get $o0) (local.get $lifeUF32))
          (f32.store offset=20 (local.get $o0) (local.get $heading))
          (f32.store offset=24 (local.get $o0) (local.get $phaseF32))
          (f32.store offset=28 (local.get $o0) (local.get $cycleF32))
          (f32.store offset=32 (local.get $o0) (f32.const 1))
          (f32.store offset=36 (local.get $o0) (local.get $hueSeed))
          (f32.store offset=40 (local.get $o0) (local.get $windLean))
          (f32.store offset=44 (local.get $o0) (local.get $flukeScale))

          ;; Instance 1: upright blow spout + arching fluke (kind = 0)
          (f32.store offset=0 (local.get $o1) (local.get $relSF32))
          (f32.store offset=4 (local.get $o1) (local.get $relUF32))
          (f32.store offset=8 (local.get $o1) (local.get $spoutH))
          (f32.store offset=12 (local.get $o1) (local.get $ringR))
          (f32.store offset=16 (local.get $o1) (local.get $lifeUF32))
          (f32.store offset=20 (local.get $o1) (local.get $heading))
          (f32.store offset=24 (local.get $o1) (local.get $phaseF32))
          (f32.store offset=28 (local.get $o1) (local.get $cycleF32))
          (f32.store offset=32 (local.get $o1) (f32.const 0))
          (f32.store offset=36 (local.get $o1) (local.get $hueSeed))
          (f32.store offset=40 (local.get $o1) (local.get $windLean))
          (f32.store offset=44 (local.get $o1) (local.get $flukeScale))

          (local.set $visible (i32.add (local.get $visible) (i32.const 2)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $visible)
  )
)
