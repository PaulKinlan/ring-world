;; Zero-import synchronous WebAssembly kernel for `packages/worldgen/src/ecology/migration.ts`.
;; Strictly <= 4,096 B, 0 imports, static 6-page linear memory (`393,216 B`, `0 memory.grow`).
;; Implements exact IEEE-754 parity with `detmath.dhypot`, `evalDynamicCellSuitability`,
;; `cellForageIndex`, `sampleMigrationFlowInto`, and `listActiveMigrationCorridors`.
;;
;; Memory map (6 pages = 393,216 B, maxCells <= 2,048, maxSpecies <= 32):
;;   0..63         i16 optTempTenths[32]
;;   64..127       u16 invTempTolQ16[32]
;;   128..383      f64 optWet[32]
;;   384..639      f64 migRate[32]
;;   640..671      u8  habIds[32]
;;   672..703      u8  roleIds[32]
;;   704..767      f64 outCell[8] ([0]=dirS, [1]=dirU, [2]=intensity, [3]=forageIndex, [4]=domSlot)
;;   1024..1039    i16 stBaseTempC[5] (0=C,1=W,2=E,3=S,4=N)
;;   1040..1055    u16 stBaseWetQ16[5]
;;   1056..1071    u16 stDamageQ16[5]
;;   1088..1407    u16 stCurrent[5 * 32]
;;   1408..1727    u16 stSuitQ16[5 * 32]
;;   2048..6143    i16 gridBaseTempC[2048]
;;   6144..10239   u16 gridBaseWetQ16[2048]
;;   10240..14335  u16 gridDamageQ16[2048]
;;   14336..16383  u8  colInGlass[2048]
;;   16384..147455 u16 gridCurrent[2048 * 32]
;;   147456..278527 u16 gridSuitQ16[2048 * 32]
;;   278528..294911 f64 forageCache[2048]
;;   294912..393215 outCorridors[2048] x 48 B:
;;                   +0:i32 col, +4:i32 row, +8:i32 domSlot,
;;                   +16:f64 dirS, +24:f64 dirU, +32:f64 intensity, +40:f64 forageIndex

(module
  (memory (export "mem") 6 6)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (local.get $v) (local.get $v))
      (then (return (local.get $v))))
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $v)))
  )

  ;; Exact detmath dhypot(xIn, yIn) (< 1 ulp deterministic Veltkamp splitting + sqrt)
  (func $dhypot (param $xIn f64) (param $yIn f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $t f64)
    (local $ex i32)
    (local $ey i32)
    (local $z f64)
    (local $c f64)
    (local $h f64)
    (local $l f64)
    (local $hx f64)
    (local $lx f64)
    (local $hy f64)
    (local $ly f64)

    (local.set $x (f64.abs (local.get $xIn)))
    (local.set $y (f64.abs (local.get $yIn)))
    (if (i32.or (f64.eq (local.get $x) (f64.const inf)) (f64.eq (local.get $y) (f64.const inf)))
      (then (return (f64.const inf))))
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ne (local.get $y) (local.get $y)))
      (then (return (f64.const nan))))
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $t (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $t))))
    (if (f64.eq (local.get $y) (f64.const 0.0))
      (then (return (local.get $x))))
    (local.set $ex (i32.shr_s (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32))) (i32.const 20)))
    (local.set $ey (i32.shr_s (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y)) (i64.const 32))) (i32.const 20)))
    (if (i32.gt_s (i32.sub (local.get $ex) (local.get $ey)) (i32.const 64))
      (then (return (f64.add (local.get $x) (local.get $y)))))
    (local.set $z (f64.const 1.0))
    (if (i32.gt_s (local.get $ex) (i32.const 1533))
      (then
        (local.set $z (f64.const 5.260135901548374e210))
        (local.set $x (f64.mul (local.get $x) (f64.const 1.90109156629516e-211)))
        (local.set $y (f64.mul (local.get $y) (f64.const 1.90109156629516e-211))))
      (else
        (if (i32.lt_s (local.get $ey) (i32.const 573))
          (then
            (local.set $z (f64.const 1.90109156629516e-211))
            (local.set $x (f64.mul (local.get $x) (f64.const 5.260135901548374e210)))
            (local.set $y (f64.mul (local.get $y) (f64.const 5.260135901548374e210)))))))
    (local.set $c (f64.mul (local.get $x) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $x) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $x) (local.get $h)))
    (local.set $hx (f64.mul (local.get $x) (local.get $x)))
    (local.set $lx (f64.add (f64.add (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hx)) (f64.mul (f64.const 2.0) (f64.mul (local.get $h) (local.get $l)))) (f64.mul (local.get $l) (local.get $l))))
    (local.set $c (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $y) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $y) (local.get $h)))
    (local.set $hy (f64.mul (local.get $y) (local.get $y)))
    (local.set $ly (f64.add (f64.add (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hy)) (f64.mul (f64.const 2.0) (f64.mul (local.get $h) (local.get $l)))) (f64.mul (local.get $l) (local.get $l))))
    (f64.mul (local.get $z) (f64.sqrt (f64.add (f64.add (f64.add (local.get $ly) (local.get $lx)) (local.get $hy)) (local.get $hx))))
  )

  (func $cellForage (param $curPtr i32) (param $spCount i32) (result f64)
    (local $s i32)
    (local $role i32)
    (local $sum f64)
    (local $cnt i32)
    (local.set $s (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $s) (local.get $spCount)))
        (local.set $role (i32.load8_u offset=672 (local.get $s)))
        (if (i32.or (i32.eq (local.get $role) (i32.const 0)) (i32.eq (local.get $role) (i32.const 7)))
          (then
            (local.set $sum
              (f64.add
                (local.get $sum)
                (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $curPtr) (i32.shl (local.get $s) (i32.const 1))))) (f64.const 0x1p-16))))
            (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))))
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br $loop)))
    (if (i32.le_s (local.get $cnt) (i32.const 0))
      (then (return (f64.const 0.0))))
    (call $clamp (f64.div (local.get $sum) (f64.convert_i32_s (local.get $cnt))) (f64.const 0.0) (f64.const 1.0))
  )

  (func $suitCellSlot (param $suitPtr i32) (param $slot i32) (param $cellTemp f64) (param $cellWet f64) (param $dmgFactor f64) (result f64)
    (local $baseSuit f64)
    (local $slot2 i32)
    (local $optTemp f64)
    (local $invTol f64)
    (local $thermalFactor f64)
    (local $wetFactor f64)
    (local.set $slot2 (i32.shl (local.get $slot) (i32.const 1)))
    (local.set $baseSuit (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitPtr) (local.get $slot2)))) (f64.const 0x1p-16)))
    (if (f64.le (local.get $baseSuit) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $optTemp (f64.convert_i32_s (i32.load16_s offset=0 (local.get $slot2))))
    (local.set $invTol (f64.convert_i32_u (i32.load16_u offset=64 (local.get $slot2))))
    (local.set $thermalFactor
      (f64.sub
        (f64.const 1.0)
        (call $clamp
          (f64.mul (f64.mul (f64.abs (f64.sub (local.get $cellTemp) (local.get $optTemp))) (local.get $invTol)) (f64.const 0x1p-16))
          (f64.const 0.0)
          (f64.const 0.85))))
    (local.set $wetFactor
      (f64.sub
        (f64.const 1.0)
        (f64.mul
          (f64.abs (f64.sub (local.get $cellWet) (f64.load offset=128 (i32.shl (local.get $slot) (i32.const 3)))))
          (f64.const 0.45))))
    (call $clamp
      (f64.mul (f64.mul (f64.mul (local.get $baseSuit) (local.get $thermalFactor)) (local.get $wetFactor)) (local.get $dmgFactor))
      (f64.const 0.0)
      (f64.const 1.0))
  )

  (func $evalCellCore
    (param $spCount i32)
    (param $row i32)
    (param $rows i32)
    (param $habitatFilterId i32)
    (param $inGlass i32)
    (param $westInGlass i32)
    (param $eastInGlass i32)
    (param $tempDeltaC f64)
    (param $wetScale f64)
    (param $waveS f64)
    (param $waveU f64)
    (param $forC f64)
    (param $forW f64)
    (param $forE f64)
    (param $forS f64)
    (param $forN f64)
    (param $curC i32)
    (param $suitC i32) (param $tC f64) (param $wC f64) (param $dC f64)
    (param $suitW i32) (param $tW f64) (param $wW f64) (param $dW f64)
    (param $suitE i32) (param $tE f64) (param $wE f64) (param $dE f64)
    (param $suitS i32) (param $tS f64) (param $wS f64) (param $dS f64)
    (param $suitN i32) (param $tN f64) (param $wN f64) (param $dN f64)

    (local $slot i32)
    (local $hab i32)
    (local $mob f64)
    (local $mass f64)
    (local $sC f64)
    (local $sW f64)
    (local $sE f64)
    (local $sS f64)
    (local $sN f64)
    (local $weight f64)
    (local $fw f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $flux f64)
    (local $vecS f64)
    (local $vecU f64)
    (local $totW f64)
    (local $bestSlot i32)
    (local $bestFlux f64)
    (local $avgS f64)
    (local $avgU f64)
    (local $mag f64)
    (local $landGlassW i32)
    (local $landGlassE i32)

    (local.set $bestSlot (i32.const -1))
    (local.set $bestFlux (f64.const -1.0))

    (local.set $slot (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $slot) (local.get $spCount)))
        (block $cont
          (local.set $hab (i32.load8_u offset=640 (local.get $slot)))
          (br_if $cont (i32.and (i32.ge_s (local.get $habitatFilterId) (i32.const 0)) (i32.ne (local.get $hab) (local.get $habitatFilterId))))
          (br_if $cont (i32.and (local.get $inGlass) (i32.eqz (local.get $hab))))

          (local.set $mob (f64.load offset=384 (i32.shl (local.get $slot) (i32.const 3))))
          (br_if $cont (f64.le (local.get $mob) (f64.const 0.001)))

          (local.set $mass (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $curC) (i32.shl (local.get $slot) (i32.const 1))))) (f64.const 0x1p-16)))
          (local.set $sC (call $suitCellSlot (local.get $suitC) (local.get $slot) (local.get $tC) (local.get $wC) (local.get $dC)))
          (local.set $weight
            (f64.mul
              (f64.mul (local.get $mob) (f64.add (f64.const 0.2) (f64.mul (local.get $mass) (f64.const 1.4))))
              (f64.add (f64.const 0.35) (f64.mul (local.get $sC) (f64.const 0.65)))))
          (br_if $cont (f64.le (local.get $weight) (f64.const 1e-4)))

          (local.set $landGlassW (i32.and (i32.eqz (local.get $hab)) (local.get $westInGlass)))
          (local.set $landGlassE (i32.and (i32.eqz (local.get $hab)) (local.get $eastInGlass)))
          (if (local.get $landGlassW)
            (then (local.set $sW (f64.const 0.0)))
            (else (local.set $sW (call $suitCellSlot (local.get $suitW) (local.get $slot) (local.get $tW) (local.get $wW) (local.get $dW)))))
          (if (local.get $landGlassE)
            (then (local.set $sE (f64.const 0.0)))
            (else (local.set $sE (call $suitCellSlot (local.get $suitE) (local.get $slot) (local.get $tE) (local.get $wE) (local.get $dE)))))
          (local.set $sS (call $suitCellSlot (local.get $suitS) (local.get $slot) (local.get $tS) (local.get $wS) (local.get $dS)))
          (local.set $sN (call $suitCellSlot (local.get $suitN) (local.get $slot) (local.get $tN) (local.get $wN) (local.get $dN)))

          (local.set $fw (select (f64.const 0.1) (f64.const 0.45) (i32.eqz (i32.load8_u offset=672 (local.get $slot)))))
          (local.set $gradS
            (f64.add
              (f64.add
                (f64.mul (f64.sub (local.get $sE) (local.get $sW)) (f64.sub (f64.const 1.0) (local.get $fw)))
                (f64.mul (f64.sub (local.get $forE) (local.get $forW)) (local.get $fw)))
              (select (f64.const 0.0) (local.get $waveS) (i32.or (local.get $landGlassW) (local.get $landGlassE)))))

          (if (i32.eqz (local.get $row))
            (then
              (local.set $gradU
                (f64.max (f64.const 0.0)
                  (f64.add
                    (f64.add
                      (f64.mul (f64.sub (local.get $sN) (local.get $sC)) (f64.sub (f64.const 1.0) (local.get $fw)))
                      (f64.mul (f64.sub (local.get $forN) (local.get $forC)) (local.get $fw)))
                    (local.get $waveU)))))
            (else
              (if (i32.eq (local.get $row) (i32.sub (local.get $rows) (i32.const 1)))
                (then
                  (local.set $gradU
                    (f64.min (f64.const 0.0)
                      (f64.add
                        (f64.add
                          (f64.mul (f64.sub (local.get $sC) (local.get $sS)) (f64.sub (f64.const 1.0) (local.get $fw)))
                          (f64.mul (f64.sub (local.get $forC) (local.get $forS)) (local.get $fw)))
                        (local.get $waveU)))))
                (else
                  (local.set $gradU
                    (f64.add
                      (f64.add
                        (f64.mul (f64.sub (local.get $sN) (local.get $sS)) (f64.sub (f64.const 1.0) (local.get $fw)))
                        (f64.mul (f64.sub (local.get $forN) (local.get $forS)) (local.get $fw)))
                      (local.get $waveU)))))))

          (local.set $flux (f64.mul (local.get $weight) (call $dhypot (local.get $gradS) (local.get $gradU))))
          (if (f64.gt (local.get $flux) (local.get $bestFlux))
            (then
              (local.set $bestFlux (local.get $flux))
              (local.set $bestSlot (local.get $slot))))
          (local.set $vecS (f64.add (local.get $vecS) (f64.mul (local.get $gradS) (local.get $weight))))
          (local.set $vecU (f64.add (local.get $vecU) (f64.mul (local.get $gradU) (local.get $weight))))
          (local.set $totW (f64.add (local.get $totW) (local.get $weight)))
        )
        (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
        (br $loop)))

    (if (i32.and (i32.eqz (local.get $row)) (f64.lt (local.get $vecU) (f64.const 0.0)))
      (then (local.set $vecU (f64.const 0.0))))
    (if (i32.and (i32.eq (local.get $row) (i32.sub (local.get $rows) (i32.const 1))) (f64.gt (local.get $vecU) (f64.const 0.0)))
      (then (local.set $vecU (f64.const 0.0))))

    (f64.store offset=728 (i32.const 0) (local.get $forC))
    (if (f64.le (local.get $totW) (f64.const 1e-5))
      (then
        (f64.store offset=704 (i32.const 0) (f64.const 1.0))
        (f64.store offset=712 (i32.const 0) (f64.const 0.0))
        (f64.store offset=720 (i32.const 0) (f64.const 0.0))
        (f64.store offset=736 (i32.const 0) (f64.const -1.0))
        (return)))

    (local.set $avgS (f64.div (local.get $vecS) (local.get $totW)))
    (local.set $avgU (f64.div (local.get $vecU) (local.get $totW)))
    (local.set $mag (call $dhypot (local.get $avgS) (local.get $avgU)))
    (if (f64.gt (local.get $mag) (f64.const 1e-6))
      (then
        (f64.store offset=704 (i32.const 0) (f64.div (local.get $avgS) (local.get $mag)))
        (f64.store offset=712 (i32.const 0) (f64.div (local.get $avgU) (local.get $mag))))
      (else
        (f64.store offset=704 (i32.const 0) (f64.const 1.0))
        (f64.store offset=712 (i32.const 0) (f64.const 0.0))))
    (f64.store offset=720 (i32.const 0) (call $clamp (f64.mul (local.get $mag) (f64.const 2.4)) (f64.const 0.0) (f64.const 1.0)))
    (f64.store offset=736 (i32.const 0) (f64.convert_i32_s (local.get $bestSlot)))
  )

  (func (export "evalFlowStencil")
    (param $spCount i32)
    (param $row i32)
    (param $rows i32)
    (param $habitatFilterId i32)
    (param $inGlass i32)
    (param $westInGlass i32)
    (param $eastInGlass i32)
    (param $tempDeltaC f64)
    (param $wetScale f64)
    (param $waveS f64)
    (param $waveU f64)

    (local $strideBytes i32)
    (local.set $strideBytes (i32.shl (local.get $spCount) (i32.const 1)))

    (call $evalCellCore
      (local.get $spCount) (local.get $row) (local.get $rows) (local.get $habitatFilterId)
      (local.get $inGlass) (local.get $westInGlass) (local.get $eastInGlass)
      (local.get $tempDeltaC) (local.get $wetScale) (local.get $waveS) (local.get $waveU)
      (call $cellForage (i32.const 1088) (local.get $spCount))
      (call $cellForage (i32.add (i32.const 1088) (local.get $strideBytes)) (local.get $spCount))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 2))) (local.get $spCount))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 3))) (local.get $spCount))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 4))) (local.get $spCount))
      (i32.const 1088)
      (i32.const 1408)
      (f64.add (f64.convert_i32_s (i32.load16_s offset=1024 (i32.const 0))) (local.get $tempDeltaC))
      (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1040 (i32.const 0))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
      (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1056 (i32.const 0))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
      (i32.add (i32.const 1408) (local.get $strideBytes))
      (f64.add (f64.convert_i32_s (i32.load16_s offset=1026 (i32.const 0))) (local.get $tempDeltaC))
      (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1042 (i32.const 0))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
      (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1058 (i32.const 0))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 2)))
      (f64.add (f64.convert_i32_s (i32.load16_s offset=1028 (i32.const 0))) (local.get $tempDeltaC))
      (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1044 (i32.const 0))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
      (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1060 (i32.const 0))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 3)))
      (f64.add (f64.convert_i32_s (i32.load16_s offset=1030 (i32.const 0))) (local.get $tempDeltaC))
      (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1046 (i32.const 0))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
      (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1062 (i32.const 0))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 4)))
      (f64.add (f64.convert_i32_s (i32.load16_s offset=1032 (i32.const 0))) (local.get $tempDeltaC))
      (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1048 (i32.const 0))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
      (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=1064 (i32.const 0))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
    )
  )

  (func (export "scanCorridors")
    (param $cols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $habitatFilterId i32)
    (param $hasRingGlass i32)
    (param $skipGlassCols i32)
    (param $tempDeltaC f64)
    (param $wetScale f64)
    (param $waveS f64)
    (param $waveUBase f64)
    (result i32)

    (local $totalCells i32)
    (local $strideBytes i32)
    (local $idx i32)
    (local $col i32)
    (local $colW i32)
    (local $colE i32)
    (local $row i32)
    (local $rowS i32)
    (local $rowN i32)
    (local $cC i32)
    (local $cW i32)
    (local $cE i32)
    (local $cS i32)
    (local $cN i32)
    (local $inG i32)
    (local $wG i32)
    (local $eG i32)
    (local $uNorm f64)
    (local $rowsMinus1 f64)
    (local $intensity f64)
    (local $domSlot i32)
    (local $outCount i32)
    (local $outPtr i32)

    (local.set $totalCells (i32.mul (local.get $cols) (local.get $rows)))
    (if (i32.or (i32.le_s (local.get $totalCells) (i32.const 0)) (i32.gt_s (local.get $totalCells) (i32.const 2048)))
      (then (return (i32.const 0))))
    (local.set $strideBytes (i32.shl (local.get $spCount) (i32.const 1)))

    ;; Precompute cell forage once across all cells (avoids 5x recomputation)
    (local.set $idx (i32.const 0))
    (block $fDone
      (loop $fLoop
        (br_if $fDone (i32.ge_s (local.get $idx) (local.get $totalCells)))
        (f64.store offset=278528
          (i32.shl (local.get $idx) (i32.const 3))
          (call $cellForage (i32.add (i32.const 16384) (i32.mul (local.get $idx) (local.get $strideBytes))) (local.get $spCount)))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $fLoop)))

    (local.set $rowsMinus1 (f64.convert_i32_s (i32.sub (local.get $rows) (i32.const 1))))
    (local.set $col (i32.const 0))
    (block $cDone
      (loop $cLoop
        (br_if $cDone (i32.ge_s (local.get $col) (local.get $cols)))
        (local.set $inG (if (result i32) (local.get $hasRingGlass) (then (i32.load8_u offset=14336 (local.get $col))) (else (i32.const 0))))
        (if (i32.eqz (i32.and (local.get $skipGlassCols) (local.get $inG)))
          (then
            (local.set $colW (if (result i32) (i32.gt_s (local.get $col) (i32.const 0)) (then (i32.sub (local.get $col) (i32.const 1))) (else (i32.sub (local.get $cols) (i32.const 1)))))
            (local.set $colE (if (result i32) (i32.lt_s (i32.add (local.get $col) (i32.const 1)) (local.get $cols)) (then (i32.add (local.get $col) (i32.const 1))) (else (i32.const 0))))
            (local.set $wG (if (result i32) (local.get $hasRingGlass) (then (i32.load8_u offset=14336 (local.get $colW))) (else (i32.const 0))))
            (local.set $eG (if (result i32) (local.get $hasRingGlass) (then (i32.load8_u offset=14336 (local.get $colE))) (else (i32.const 0))))

            (local.set $row (i32.const 0))
            (block $rDone
              (loop $rLoop
                (br_if $rDone (i32.ge_s (local.get $row) (local.get $rows)))
                (local.set $rowS (if (result i32) (i32.gt_s (local.get $row) (i32.const 0)) (then (i32.sub (local.get $row) (i32.const 1))) (else (local.get $row))))
                (local.set $rowN (if (result i32) (i32.lt_s (i32.add (local.get $row) (i32.const 1)) (local.get $rows)) (then (i32.add (local.get $row) (i32.const 1))) (else (local.get $row))))

                (local.set $cC (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $row)))
                (local.set $cW (i32.add (i32.mul (local.get $colW) (local.get $rows)) (local.get $row)))
                (local.set $cE (i32.add (i32.mul (local.get $colE) (local.get $rows)) (local.get $row)))
                (local.set $cS (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $rowS)))
                (local.set $cN (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $rowN)))

                (local.set $uNorm
                  (if (result f64) (i32.gt_s (local.get $rows) (i32.const 1))
                    (then (f64.sub (f64.mul (f64.div (f64.convert_i32_s (local.get $row)) (local.get $rowsMinus1)) (f64.const 2.0)) (f64.const 1.0)))
                    (else (f64.const 0.0))))

                (call $evalCellCore
                  (local.get $spCount) (local.get $row) (local.get $rows) (local.get $habitatFilterId)
                  (local.get $inG) (local.get $wG) (local.get $eG)
                  (local.get $tempDeltaC) (local.get $wetScale) (local.get $waveS)
                  (f64.mul (f64.mul (local.get $uNorm) (local.get $waveUBase)) (f64.const 0.12))
                  (f64.load offset=278528 (i32.shl (local.get $cC) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cW) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cE) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cS) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cN) (i32.const 3)))
                  (i32.add (i32.const 16384) (i32.mul (local.get $cC) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cC) (local.get $strideBytes)))
                  (f64.add (f64.convert_i32_s (i32.load16_s offset=2048 (i32.shl (local.get $cC) (i32.const 1)))) (local.get $tempDeltaC))
                  (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=6144 (i32.shl (local.get $cC) (i32.const 1)))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
                  (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=10240 (i32.shl (local.get $cC) (i32.const 1)))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cW) (local.get $strideBytes)))
                  (f64.add (f64.convert_i32_s (i32.load16_s offset=2048 (i32.shl (local.get $cW) (i32.const 1)))) (local.get $tempDeltaC))
                  (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=6144 (i32.shl (local.get $cW) (i32.const 1)))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
                  (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=10240 (i32.shl (local.get $cW) (i32.const 1)))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cE) (local.get $strideBytes)))
                  (f64.add (f64.convert_i32_s (i32.load16_s offset=2048 (i32.shl (local.get $cE) (i32.const 1)))) (local.get $tempDeltaC))
                  (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=6144 (i32.shl (local.get $cE) (i32.const 1)))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
                  (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=10240 (i32.shl (local.get $cE) (i32.const 1)))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cS) (local.get $strideBytes)))
                  (f64.add (f64.convert_i32_s (i32.load16_s offset=2048 (i32.shl (local.get $cS) (i32.const 1)))) (local.get $tempDeltaC))
                  (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=6144 (i32.shl (local.get $cS) (i32.const 1)))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
                  (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=10240 (i32.shl (local.get $cS) (i32.const 1)))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cN) (local.get $strideBytes)))
                  (f64.add (f64.convert_i32_s (i32.load16_s offset=2048 (i32.shl (local.get $cN) (i32.const 1)))) (local.get $tempDeltaC))
                  (call $clamp (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=6144 (i32.shl (local.get $cN) (i32.const 1)))) (f64.const 0x1p-16)) (local.get $wetScale)) (f64.const 0.0) (f64.const 1.0))
                  (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u offset=10240 (i32.shl (local.get $cN) (i32.const 1)))) (f64.const 0x1p-16)) (f64.const 0.9))) (f64.const 0.05) (f64.const 1.0))
                )

                (local.set $intensity (f64.load offset=720 (i32.const 0)))
                (local.set $domSlot (i32.trunc_sat_f64_s (f64.load offset=736 (i32.const 0))))
                (if (i32.and (f64.gt (local.get $intensity) (f64.const 0.01)) (i32.ge_s (local.get $domSlot) (i32.const 0)))
                  (then
                    (local.set $outPtr (i32.add (i32.const 294912) (i32.mul (local.get $outCount) (i32.const 48))))
                    (i32.store offset=0 (local.get $outPtr) (local.get $col))
                    (i32.store offset=4 (local.get $outPtr) (local.get $row))
                    (i32.store offset=8 (local.get $outPtr) (local.get $domSlot))
                    (f64.store offset=16 (local.get $outPtr) (f64.load offset=704 (i32.const 0)))
                    (f64.store offset=24 (local.get $outPtr) (f64.load offset=712 (i32.const 0)))
                    (f64.store offset=32 (local.get $outPtr) (local.get $intensity))
                    (f64.store offset=40 (local.get $outPtr) (f64.load offset=728 (i32.const 0)))
                    (local.set $outCount (i32.add (local.get $outCount) (i32.const 1)))))

                (local.set $row (i32.add (local.get $row) (i32.const 1)))
                (br $rLoop)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $cLoop)))

    (local.get $outCount)
  )
)
