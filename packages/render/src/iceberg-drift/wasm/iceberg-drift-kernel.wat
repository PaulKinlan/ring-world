;; Zero-import static-memory WebAssembly kernel for IcebergDriftPass (`?flags=iceberg-drift`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x3A17 : CAND_BUF (169 * 88 B = 14,872 B, 11 * f64):
;;                      [worldAbsS, worldU, probeS, probeU, radiusM, freeboardM,
;;                       yawRad, shelfDepthM, phase01, ridgeSeed, isTabular]
;;   0x3C00 .. 0x4147 : ACCEPT_BUF (169 * 8 B = 1,352 B, f64 accept flag 1.0 or 0.0)
;;   0x4200 .. 0x59FF : CACHE_SLOTS_BUF (64 * 72 B = 4,608 B, 9 * f64):
;;                      [worldAbsS, worldU, radiusM, freeboardM, yawRad, shelfDepthM,
;;                       phase01, ridgeSeed, isTabular]
;;   0x6000 .. 0x6BFF : OUT_INST_BUF (64 * 48 B = 3,072 B, 12 * f32)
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

  (func $wrapDeltaS (param $targetS f64) (param $originS f64) (param $C f64) (result f64)
    (local $d f64)
    (local.set $d (call $detFloorMod (f64.sub (local.get $targetS) (local.get $originS)) (local.get $C)))
    (if (f64.gt (local.get $d) (f64.mul (local.get $C) (f64.const 0.5)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
    )
    (local.get $d)
  )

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

  (func $mixHashU32 (param $h i32) (param $salt i32) (result i32)
    (local $x i32)
    (local.set $x (i32.mul (i32.xor (local.get $h) (local.get $salt)) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.9604644775390625e-8))
  )

  (func $isOneillWindow (param $pairs i32) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $detFloorMod (local.get $sNorm) (f64.const 1)))
    (local.set $p (call $detFloorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.const 1)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isIcebergInWindow (param $pairs i32) (param $absS f64) (param $C f64) (param $radiusM f64) (result i32)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (call $detFloorMod (local.get $absS) (local.get $C)) (local.get $C)))
    (local.set $margin
      (f64.add (f64.const 0.015) (f64.div (f64.mul (f64.max (f64.const 0) (local.get $radiusM)) (f64.const 1.4)) (local.get $C))))
    (if (call $isOneillWindow (local.get $pairs) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isOneillWindow (local.get $pairs) (f64.sub (local.get $sNorm) (local.get $margin))) (then (return (i32.const 1))))
    (call $isOneillWindow (local.get $pairs) (f64.add (local.get $sNorm) (local.get $margin)))
  )

  ;; Step 1: Spiral traversal of up to 13x13 cells around camera, hash filters, jitter,
  ;; Option B exclusion, iceberg sizing, and candidate packing into CAND_BUF.
  (func (export "collectIcebergCells")
    (param $circM f64)
    (param $widthM f64)
    (param $camCellS f64)
    (param $camCellU f64)
    (param $seed i32)
    (param $spawnChance f64)
    (param $isCyl i32)
    (param $bandPairs i32)
    (result i32)
    (local $cellsAround f64)
    (local $cellS f64)
    (local $uLimit f64)
    (local $radiusCells i32)
    (local $ringIdx i32)
    (local $dsCell i32)
    (local $duCell i32)
    (local $cSF f64)
    (local $cUF f64)
    (local $cS i32)
    (local $cU i32)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)
    (local $worldAbsS f64)
    (local $worldU f64)
    (local $isTab i32)
    (local $rU f64)
    (local $fU f64)
    (local $radiusM f64)
    (local $shelfU f64)
    (local $count i32)
    (local $base i32)

    (local.set $cellsAround (f64.max (f64.const 8) (call $roundPos (f64.div (local.get $circM) (f64.const 192)))))
    (local.set $cellS (f64.div (local.get $circM) (local.get $cellsAround)))
    (local.set $uLimit
      (f64.mul
        (f64.mul (local.get $widthM) (f64.const 0.5))
        (select (f64.const 0.84) (f64.const 0.94) (local.get $isCyl))))
    (local.set $radiusCells
      (i32.trunc_f64_s
        (f64.min (f64.const 6) (f64.floor (f64.mul (local.get $cellsAround) (f64.const 0.5))))))

    (local.set $ringIdx (i32.const 0))
    (block $doneR
      (loop $loopR
        (br_if $doneR (i32.gt_s (local.get $ringIdx) (local.get $radiusCells)))
        (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringIdx)))
        (block $doneS
          (loop $loopS
            (br_if $doneS (i32.gt_s (local.get $dsCell) (local.get $ringIdx)))
            (local.set $cSF
              (call $detFloorMod
                (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dsCell)))
                (local.get $cellsAround)))
            (local.set $cS (call $toI32 (local.get $cSF)))

            (local.set $duCell (i32.sub (i32.const 0) (local.get $ringIdx)))
            (block $doneU
              (loop $loopU
                (br_if $doneU (i32.gt_s (local.get $duCell) (local.get $ringIdx)))
                (block $contU
                  (if (i32.gt_s (local.get $ringIdx) (i32.const 0))
                    (then
                      (br_if $contU
                        (i32.and
                          (i32.ne
                            (select (local.get $dsCell) (i32.sub (i32.const 0) (local.get $dsCell)) (i32.ge_s (local.get $dsCell) (i32.const 0)))
                            (local.get $ringIdx))
                          (i32.ne
                            (select (local.get $duCell) (i32.sub (i32.const 0) (local.get $duCell)) (i32.ge_s (local.get $duCell) (i32.const 0)))
                            (local.get $ringIdx))))))
                  (local.set $cUF (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $duCell))))
                  (local.set $cU (call $toI32 (local.get $cUF)))

                  (local.set $h0 (call $hashU32 (i32.xor (local.get $seed) (i32.const 0x3c6ef372)) (local.get $cS) (local.get $cU)))
                  (br_if $contU (f64.gt (call $hashUnit (local.get $h0)) (local.get $spawnChance)))

                  (local.set $h1
                    (call $hashU32
                      (i32.xor (local.get $seed) (i32.const 0xa54ff53a))
                      (i32.add (i32.mul (local.get $cS) (i32.const 17)) (i32.const 9))
                      (i32.add (i32.mul (local.get $cU) (i32.const 31)) (i32.const 5))))
                  (local.set $h2
                    (call $hashU32
                      (i32.xor (local.get $seed) (i32.const 0x510e527f))
                      (i32.add (i32.mul (local.get $cS) (i32.const 29)) (i32.const 3))
                      (i32.add (i32.mul (local.get $cU) (i32.const 13)) (i32.const 11))))

                  (local.set $worldAbsS
                    (call $detFloorMod
                      (f64.add
                        (f64.mul (local.get $cSF) (local.get $cellS))
                        (f64.mul
                          (f64.add
                            (f64.const 0.14)
                            (f64.mul (f64.const 0.72) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 101)))))
                          (local.get $cellS)))
                      (local.get $circM)))
                  (local.set $worldU
                    (f64.add
                      (f64.mul (local.get $cUF) (f64.const 192))
                      (f64.mul
                        (f64.add
                          (f64.const 0.14)
                          (f64.mul (f64.const 0.72) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 211)))))
                        (f64.const 192))))
                  (br_if $contU (f64.gt (f64.abs (local.get $worldU)) (local.get $uLimit)))

                  (local.set $isTab (f64.gt (call $hashUnit (local.get $h1)) (f64.const 0.45)))
                  (local.set $rU (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 307))))
                  (local.set $fU (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 409))))
                  (local.set $radiusM
                    (f64.add
                      (select (f64.const 8) (f64.const 4) (local.get $isTab))
                      (f64.mul (local.get $rU) (f64.const 10))))

                  (br_if $contU (call $isIcebergInWindow (local.get $bandPairs) (local.get $worldAbsS) (local.get $circM) (local.get $radiusM)))

                  (local.set $shelfU (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 503))))

                  (local.set $base (i32.mul (local.get $count) (i32.const 88)))
                  (f64.store offset=0 (local.get $base) (local.get $worldAbsS))
                  (f64.store offset=8 (local.get $base) (local.get $worldU))
                  (f64.store offset=16 (local.get $base)
                    (call $detFloorMod (f64.add (local.get $worldAbsS) (f64.mul (local.get $radiusM) (f64.const 1.2))) (local.get $circM)))
                  (f64.store offset=24 (local.get $base)
                    (f64.add (local.get $worldU) (f64.mul (local.get $radiusM) (f64.const 1.2))))
                  (f64.store offset=32 (local.get $base) (local.get $radiusM))
                  (f64.store offset=40 (local.get $base)
                    (select
                      (f64.add (f64.const 4) (f64.mul (local.get $fU) (f64.const 10)))
                      (f64.add (f64.const 2) (f64.mul (local.get $fU) (f64.const 1.8)))
                      (local.get $isTab)))
                  (f64.store offset=48 (local.get $base)
                    (f64.mul (f64.mul (call $hashUnit (local.get $h2)) (f64.const 3.141592653589793)) (f64.const 2)))
                  (f64.store offset=56 (local.get $base)
                    (select
                      (f64.add (f64.const 1.8) (f64.mul (local.get $shelfU) (f64.const 1.2)))
                      (f64.add (f64.const 0.9) (f64.mul (local.get $shelfU) (f64.const 0.7)))
                      (local.get $isTab)))
                  (f64.store offset=64 (local.get $base) (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 607))))
                  (f64.store offset=72 (local.get $base) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 709))))
                  (f64.store offset=80 (local.get $base) (select (f64.const 1) (f64.const 0) (local.get $isTab)))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $loopU)
              )
            )
            (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
            (br $loopS)
          )
        )
        (local.set $ringIdx (i32.add (local.get $ringIdx) (i32.const 1)))
        (br $loopR)
      )
    )
    (local.get $count)
  )

  ;; Step 2: Copy accepted icebergs (ACCEPT_BUF[i] > 0.5) up to maxOut into CACHE_SLOTS_BUF.
  (func (export "buildIcebergCache")
    (param $usedCells i32)
    (param $maxOut i32)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $cBase i32)
    (local $sBase i32)

    (block $done
      (loop $loop
        (br_if $done
          (i32.or
            (i32.ge_u (local.get $i) (local.get $usedCells))
            (i32.ge_u (local.get $count) (local.get $maxOut))))
        (if (f64.gt (f64.load (i32.add (i32.const 0x3C00) (i32.mul (local.get $i) (i32.const 8)))) (f64.const 0.5))
          (then
            (local.set $cBase (i32.mul (local.get $i) (i32.const 88)))
            (local.set $sBase (i32.add (i32.const 0x4200) (i32.mul (local.get $count) (i32.const 72))))
            (f64.store offset=0 (local.get $sBase) (f64.load offset=0 (local.get $cBase)))
            (f64.store offset=8 (local.get $sBase) (f64.load offset=8 (local.get $cBase)))
            (f64.store offset=16 (local.get $sBase) (f64.load offset=32 (local.get $cBase)))
            (f64.store offset=24 (local.get $sBase) (f64.load offset=40 (local.get $cBase)))
            (f64.store offset=32 (local.get $sBase) (f64.load offset=48 (local.get $cBase)))
            (f64.store offset=40 (local.get $sBase) (f64.load offset=56 (local.get $cBase)))
            (f64.store offset=48 (local.get $sBase) (f64.load offset=64 (local.get $cBase)))
            (f64.store offset=56 (local.get $sBase) (f64.load offset=72 (local.get $cBase)))
            (f64.store offset=64 (local.get $sBase) (f64.load offset=80 (local.get $cBase)))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $count)
  )

  ;; Step 3: Pack cached iceberg slots relative to camAbsS/camU into OUT_INST_BUF.
  (func (export "packIcebergFrame")
    (param $slotCount i32)
    (param $circM f64)
    (param $camAbsS f64)
    (param $camU f64)
    (param $maxOut i32)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $sBase i32)
    (local $oBase i32)

    (local.set $count
      (select (local.get $slotCount) (local.get $maxOut) (i32.lt_s (local.get $slotCount) (local.get $maxOut))))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))
        (local.set $sBase (i32.add (i32.const 0x4200) (i32.mul (local.get $i) (i32.const 72))))
        (local.set $oBase (i32.add (i32.const 0x6000) (i32.mul (local.get $i) (i32.const 48))))
        (f32.store offset=0 (local.get $oBase)
          (f32.demote_f64 (call $wrapDeltaS (f64.load offset=0 (local.get $sBase)) (local.get $camAbsS) (local.get $circM))))
        (f32.store offset=4 (local.get $oBase)
          (f32.demote_f64 (f64.sub (f64.load offset=8 (local.get $sBase)) (local.get $camU))))
        (f32.store offset=8 (local.get $oBase) (f32.demote_f64 (f64.load offset=16 (local.get $sBase))))
        (f32.store offset=12 (local.get $oBase) (f32.demote_f64 (f64.load offset=24 (local.get $sBase))))
        (f32.store offset=16 (local.get $oBase) (f32.demote_f64 (f64.load offset=32 (local.get $sBase))))
        (f32.store offset=20 (local.get $oBase) (f32.demote_f64 (f64.load offset=40 (local.get $sBase))))
        (f32.store offset=24 (local.get $oBase) (f32.demote_f64 (f64.load offset=48 (local.get $sBase))))
        (f32.store offset=28 (local.get $oBase) (f32.demote_f64 (f64.load offset=56 (local.get $sBase))))
        (f32.store offset=32 (local.get $oBase) (f32.demote_f64 (f64.load offset=64 (local.get $sBase))))
        (f32.store offset=36 (local.get $oBase) (f32.const 0))
        (f32.store offset=40 (local.get $oBase) (f32.const 0))
        (f32.store offset=44 (local.get $oBase) (f32.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $count)
  )
)
