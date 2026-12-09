;; Zero-import static-memory WebAssembly kernel for CloudVirgaPass (`?flags=cloud-virga`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x047F : OUT_INST_BUF (24 * 48 B = 1,152 B, 12 * f32)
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

  (func $absI32 (param $x i32) (result i32)
    (select (local.get $x) (i32.sub (i32.const 0) (local.get $x)) (i32.ge_s (local.get $x) (i32.const 0)))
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

  (func $isVirgaInWindow (param $pairs i32) (param $C f64) (param $absS f64) (result i32)
    (local $sNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (call $detFloorMod (local.get $absS) (local.get $C)) (local.get $C)))
    (if (call $isOneillWindow (local.get $pairs) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isOneillWindow (local.get $pairs) (f64.sub (local.get $sNorm) (f64.const 0.015))) (then (return (i32.const 1))))
    (call $isOneillWindow (local.get $pairs) (f64.add (local.get $sNorm) (f64.const 0.015)))
  )

  ;; Traverse concentric square rings around camera and pack up to 24 virga curtain instances into OUT_INST_BUF.
  (func (export "packCloudVirga")
    (param $circM f64)
    (param $widthM f64)
    (param $radiusM f64)
    (param $camAbsS f64)
    (param $camU f64)
    (param $minDistM f64)
    (param $maxDistM f64)
    (param $spawnChance f64)
    (param $airDensity f64)
    (param $seed i32)
    (param $capped i32)
    (param $bandPairs i32)
    (param $maxOut i32)
    (result i32)
    (local $uLimit f64)
    (local $nominalCell f64)
    (local $cellsAround f64)
    (local $cellS f64)
    (local $cellU f64)
    (local $minDistSq f64)
    (local $maxDistSq f64)
    (local $densScale f64)
    (local $camCellSF f64)
    (local $camCellUF f64)
    (local $radiusCellsS i32)
    (local $radiusCellsU i32)
    (local $maxRing i32)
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
    (local $ds f64)
    (local $du f64)
    (local $distSq f64)
    (local $slantS f64)
    (local $slantU f64)
    (local $count i32)
    (local $oBase i32)

    (local.set $uLimit
      (f64.mul
        (f64.mul (local.get $widthM) (f64.const 0.5))
        (select (f64.const 0.84) (f64.const 0.94) (local.get $capped))))
    (local.set $nominalCell
      (if (result f64) (local.get $capped)
        (then (f64.min (f64.const 2560) (f64.max (f64.const 960) (f64.mul (local.get $radiusM) (f64.const 0.42)))))
        (else (f64.const 2560))))
    (local.set $cellsAround
      (f64.max (f64.const 4) (call $roundPos (f64.div (local.get $circM) (local.get $nominalCell)))))
    (local.set $cellS (f64.div (local.get $circM) (local.get $cellsAround)))
    (local.set $cellU (local.get $nominalCell))
    (local.set $minDistSq (f64.mul (local.get $minDistM) (local.get $minDistM)))
    (local.set $maxDistSq (f64.mul (local.get $maxDistM) (local.get $maxDistM)))
    (local.set $densScale
      (f64.min (f64.const 1.15) (f64.add (f64.const 0.55) (f64.mul (local.get $airDensity) (f64.const 0.5)))))
    (local.set $camCellSF (f64.floor (f64.div (local.get $camAbsS) (local.get $cellS))))
    (local.set $camCellUF (f64.floor (f64.div (local.get $camU) (local.get $cellU))))
    (local.set $radiusCellsS
      (i32.trunc_f64_s
        (f64.min
          (f64.floor (f64.mul (local.get $cellsAround) (f64.const 0.5)))
          (f64.add (f64.ceil (f64.div (local.get $maxDistM) (local.get $cellS))) (f64.const 1)))))
    (local.set $radiusCellsU
      (i32.trunc_f64_s
        (f64.add (f64.ceil (f64.div (local.get $maxDistM) (local.get $cellU))) (f64.const 1))))
    (local.set $maxRing
      (select
        (local.get $radiusCellsS)
        (local.get $radiusCellsU)
        (i32.gt_s (local.get $radiusCellsS) (local.get $radiusCellsU))))

    (block $doneR
      (loop $loopR
        (br_if $doneR
          (i32.or
            (i32.gt_s (local.get $ringIdx) (local.get $maxRing))
            (i32.ge_s (local.get $count) (local.get $maxOut))))
        (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringIdx)))
        (block $doneS
          (loop $loopS
            (br_if $doneS
              (i32.or
                (i32.gt_s (local.get $dsCell) (local.get $ringIdx))
                (i32.ge_s (local.get $count) (local.get $maxOut))))
            (block $contS
              (br_if $contS (i32.gt_s (call $absI32 (local.get $dsCell)) (local.get $radiusCellsS)))
              (local.set $cSF
                (call $detFloorMod
                  (f64.add (local.get $camCellSF) (f64.convert_i32_s (local.get $dsCell)))
                  (local.get $cellsAround)))
              (local.set $cS (call $toI32 (local.get $cSF)))

              (local.set $duCell (i32.sub (i32.const 0) (local.get $ringIdx)))
              (block $doneU
                (loop $loopU
                  (br_if $doneU
                    (i32.or
                      (i32.gt_s (local.get $duCell) (local.get $ringIdx))
                      (i32.ge_s (local.get $count) (local.get $maxOut))))
                  (block $contU
                    (br_if $contU (i32.gt_s (call $absI32 (local.get $duCell)) (local.get $radiusCellsU)))
                    (if (i32.gt_s (local.get $ringIdx) (i32.const 0))
                      (then
                        (br_if $contU
                          (i32.and
                            (i32.ne (call $absI32 (local.get $dsCell)) (local.get $ringIdx))
                            (i32.ne (call $absI32 (local.get $duCell)) (local.get $ringIdx))))))

                    (local.set $cUF (f64.add (local.get $camCellUF) (f64.convert_i32_s (local.get $duCell))))
                    (local.set $cU (call $toI32 (local.get $cUF)))
                    (local.set $h0
                      (call $hashU32 (i32.xor (local.get $seed) (i32.const 0x2c1b3c6d)) (local.get $cS) (local.get $cU)))
                    (br_if $contU (f64.gt (call $hashUnit (local.get $h0)) (local.get $spawnChance)))

                    (local.set $h1
                      (call $hashU32
                        (i32.xor (local.get $seed) (i32.const 0x6f4a8e91))
                        (i32.add (i32.mul (local.get $cS) (i32.const 17)) (i32.const 3))
                        (i32.add (i32.mul (local.get $cU) (i32.const 31)) (i32.const 7))))
                    (local.set $h2
                      (call $hashU32
                        (i32.xor (local.get $seed) (i32.const 0x9b71c2f5))
                        (i32.add (i32.mul (local.get $cS) (i32.const 29)) (i32.const 11))
                        (i32.add (i32.mul (local.get $cU) (i32.const 13)) (i32.const 19))))

                    (local.set $worldAbsS
                      (call $detFloorMod
                        (f64.add
                          (f64.mul (local.get $cSF) (local.get $cellS))
                          (f64.mul
                            (f64.add
                              (f64.const 0.15)
                              (f64.mul (f64.const 0.7) (call $hashUnit (i32.shr_u (local.get $h0) (i32.const 8)))))
                            (local.get $cellS)))
                        (local.get $circM)))
                    (local.set $worldU
                      (f64.add
                        (f64.mul (local.get $cUF) (local.get $cellU))
                        (f64.mul
                          (f64.add
                            (f64.const 0.15)
                            (f64.mul (f64.const 0.7) (call $hashUnit (i32.shr_u (local.get $h0) (i32.const 16)))))
                          (local.get $cellU))))
                    (br_if $contU (f64.gt (f64.abs (local.get $worldU)) (local.get $uLimit)))

                    (local.set $ds (call $wrapDeltaS (local.get $worldAbsS) (local.get $camAbsS) (local.get $circM)))
                    (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
                    (local.set $distSq
                      (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
                    (br_if $contU
                      (i32.or
                        (f64.lt (local.get $distSq) (local.get $minDistSq))
                        (f64.gt (local.get $distSq) (local.get $maxDistSq))))

                    (local.set $slantS
                      (f64.mul
                        (select (f64.const 140) (f64.const 420) (local.get $capped))
                        (f64.add
                          (f64.const 0.55)
                          (f64.mul (f64.const 0.9) (call $hashUnit (local.get $h1))))))
                    (local.set $slantU
                      (f64.mul
                        (f64.mul
                          (select (f64.const 60) (f64.const 180) (local.get $capped))
                          (f64.sub (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 8))) (f64.const 0.5)))
                        (f64.const 2)))

                    (br_if $contU (call $isVirgaInWindow (local.get $bandPairs) (local.get $circM) (local.get $worldAbsS)))
                    (br_if $contU
                      (call $isVirgaInWindow
                        (local.get $bandPairs)
                        (local.get $circM)
                        (f64.add (local.get $worldAbsS) (local.get $slantS))))

                    (local.set $oBase (i32.mul (local.get $count) (i32.const 48)))
                    (f32.store offset=0 (local.get $oBase) (f32.demote_f64 (local.get $ds)))
                    (f32.store offset=4 (local.get $oBase) (f32.demote_f64 (local.get $du)))
                    (f32.store offset=8 (local.get $oBase)
                      (f32.demote_f64
                        (if (result f64) (local.get $capped)
                          (then
                            (f64.mul
                              (local.get $radiusM)
                              (f64.add
                                (f64.const 0.24)
                                (f64.mul (f64.const 0.16) (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 16)))))))
                          (else
                            (f64.add
                              (f64.const 1950)
                              (f64.mul (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 16))) (f64.const 1200)))))))
                    (f32.store offset=12 (local.get $oBase)
                      (f32.demote_f64
                        (if (result f64) (local.get $capped)
                          (then
                            (f64.mul
                              (local.get $radiusM)
                              (f64.add
                                (f64.const 0.14)
                                (f64.mul (f64.const 0.12) (call $hashUnit (local.get $h2))))))
                          (else
                            (f64.add
                              (f64.const 1250)
                              (f64.mul (call $hashUnit (local.get $h2)) (f64.const 1000)))))))
                    (f32.store offset=16 (local.get $oBase)
                      (f32.demote_f64
                        (if (result f64) (local.get $capped)
                          (then
                            (f64.add
                              (f64.const 200)
                              (f64.mul (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 8))) (f64.const 260))))
                          (else
                            (f64.add
                              (f64.const 380)
                              (f64.mul (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 8))) (f64.const 520)))))))
                    (f32.store offset=20 (local.get $oBase) (f32.demote_f64 (local.get $slantS)))
                    (f32.store offset=24 (local.get $oBase) (f32.demote_f64 (local.get $slantU)))
                    (f32.store offset=28 (local.get $oBase)
                      (f32.demote_f64
                        (f64.mul
                          (f64.add
                            (f64.const 0.48)
                            (f64.mul (f64.const 0.52) (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 16)))))
                          (local.get $densScale))))
                    (f32.store offset=32 (local.get $oBase)
                      (f32.demote_f64 (call $hashUnit (i32.shr_u (local.get $h0) (i32.const 4)))))
                    (f32.store offset=36 (local.get $oBase)
                      (f32.demote_f64
                        (f64.add
                          (f64.const 10)
                          (f64.mul (call $hashUnit (i32.shr_u (local.get $h1) (i32.const 4))) (f64.const 12)))))
                    (f32.store offset=40 (local.get $oBase)
                      (f32.demote_f64
                        (f64.add
                          (f64.const 0.35)
                          (f64.mul (f64.const 0.65) (call $hashUnit (i32.shr_u (local.get $h2) (i32.const 4)))))))
                    (f32.store offset=44 (local.get $oBase) (f32.const 0))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                  )
                  (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                  (br $loopU)
                )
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
)
