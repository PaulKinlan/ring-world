;; Zero-import fixed-width SIMD WebAssembly kernel for `packages/worldgen/src/ecology/migration.ts`.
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
;;   768..831      u16 forageMask[4 x 8] (0xffff for role 0|7, else 0x0000)
;;   832..863      u8  activeSlots[32] (pre-filtered slot indices for scanCorridors)
;;   864..903      f64 envT[5] (0=C,1=W,2=E,3=S,4=N)
;;   904..943      f64 envW[5]
;;   944..983      f64 envD[5]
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
    (local $x f64) (local $y f64) (local $t f64)
    (local $ex i32) (local $ey i32)
    (local $z f64) (local $c f64) (local $h f64) (local $l f64)
    (local $hx f64) (local $lx f64) (local $hy f64) (local $ly f64)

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

  ;; Builds 64-byte u16[32] forage mask at 768..831 and returns forage species count.
  (func $build_forage_mask (param $spCount i32) (result i32)
    (local $s i32) (local $role i32) (local $cnt i32) (local $m i32)
    (v128.store (i32.const 768) (i32x4.splat (i32.const 0)))
    (v128.store (i32.const 784) (i32x4.splat (i32.const 0)))
    (v128.store (i32.const 800) (i32x4.splat (i32.const 0)))
    (v128.store (i32.const 816) (i32x4.splat (i32.const 0)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $s) (local.get $spCount)))
        (local.set $role (i32.load8_u offset=672 (local.get $s)))
        (local.set $m (i32.or (i32.eq (local.get $role) (i32.const 0)) (i32.eq (local.get $role) (i32.const 7))))
        (if (local.get $m)
          (then
            (i32.store16 offset=768 (i32.shl (local.get $s) (i32.const 1)) (i32.const 0xffff))
            (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))))
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br $loop)))
    (local.get $cnt)
  )

  ;; Vectorized u16[<=32] forage reduction (bit-exact with sequential f64 sum of u16 * 2^-16).
  (func $cellForage (param $curPtr i32) (param $spCount i32) (param $forageCnt i32) (result f64)
    (local $off i32) (local $end i32) (local $acc v128) (local $sum i32)
    (if (i32.le_s (local.get $forageCnt) (i32.const 0))
      (then (return (f64.const 0.0))))
    (local.set $end (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $acc (i32x4.splat (i32.const 0)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $off) (local.get $end)))
        (local.set $acc
          (i32x4.add (local.get $acc)
            (i32x4.extadd_pairwise_i16x8_u
              (v128.and
                (v128.load align=2 (i32.add (local.get $curPtr) (local.get $off)))
                (v128.load offset=768 (local.get $off))))))
        (local.set $off (i32.add (local.get $off) (i32.const 16)))
        (br $loop)))
    (local.set $sum
      (i32.add
        (i32.add (i32x4.extract_lane 0 (local.get $acc)) (i32x4.extract_lane 1 (local.get $acc)))
        (i32.add (i32x4.extract_lane 2 (local.get $acc)) (i32x4.extract_lane 3 (local.get $acc)))))
    (call $clamp
      (f64.div (f64.mul (f64.convert_i32_u (local.get $sum)) (f64.const 0x1p-16)) (f64.convert_i32_s (local.get $forageCnt)))
      (f64.const 0.0) (f64.const 1.0))
  )

  ;; Stores clamped (envT, envW, envD) for slot k in [864..983].
  (func $store_env (param $k i32) (param $tPtr i32) (param $wPtr i32) (param $dPtr i32) (param $tempDeltaC f64) (param $wetScale f64)
    (local $k8 i32)
    (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
    (f64.store offset=864 (local.get $k8) (f64.add (f64.convert_i32_s (i32.load16_s (local.get $tPtr))) (local.get $tempDeltaC)))
    (f64.store offset=904 (local.get $k8)
      (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $wPtr))) (f64.const 0x1p-16)) (local.get $wetScale)))))
    (f64.store offset=944 (local.get $k8)
      (f64.min (f64.const 1.0) (f64.max (f64.const 0.05) (f64.sub (f64.const 1.0) (f64.mul (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $dPtr))) (f64.const 0x1p-16)) (f64.const 0.9))))))
  )

  ;; Evaluates cell flow reading preloaded env[864..983] and activeSlots[832..863].
  (func $evalCellCore
    (param $activeCount i32) (param $row i32) (param $rows i32)
    (param $inGlass i32) (param $westInGlass i32) (param $eastInGlass i32)
    (param $waveS f64) (param $waveU f64)
    (param $forC f64) (param $forW f64) (param $forE f64) (param $forS f64) (param $forN f64)
    (param $curC i32) (param $suitC i32) (param $suitW i32) (param $suitE i32) (param $suitS i32) (param $suitN i32)

    (local $ai i32) (local $slot i32) (local $slot2 i32) (local $slot8 i32) (local $hab i32)
    (local $mob f64) (local $mass f64) (local $sC f64) (local $baseSuit f64) (local $tp f64) (local $wf f64) (local $weight f64) (local $fw f64)
    (local $optT f64) (local $invTol f64) (local $optW f64)
    (local $vOptT v128) (local $vInvTol v128) (local $vOptW v128)
    (local $tWE v128) (local $wWE v128) (local $dWE v128)
    (local $tSN v128) (local $wSN v128) (local $dSN v128)
    (local $bWE v128) (local $bSN v128) (local $vtp v128) (local $vwf v128)
    (local $sWE v128) (local $sSN v128) (local $bW f64) (local $bE f64) (local $bS f64) (local $bN f64)
    (local $forD v128) (local $sDiff v128) (local $grad v128) (local $vec v128)
    (local $gradS f64) (local $gradU f64) (local $flux f64) (local $totW f64)
    (local $bestSlot i32) (local $bestFlux f64) (local $avg v128) (local $mag f64)
    (local $landGlassW i32) (local $landGlassE i32) (local $vecU f64) (local $q16 f64) (local $one f64)
    (local $vZero v128) (local $vOne v128) (local $vq16 v128) (local $v85 v128) (local $v45 v128)
    (local $tC f64) (local $wC f64) (local $dC f64)

    (local.set $q16 (f64.const 0x1p-16))
    (local.set $one (f64.const 1.0))
    (local.set $vZero (f64x2.splat (f64.const 0.0)))
    (local.set $vOne (f64x2.splat (local.get $one)))
    (local.set $vq16 (f64x2.splat (local.get $q16)))
    (local.set $v85 (f64x2.splat (f64.const 0.85)))
    (local.set $v45 (f64x2.splat (f64.const 0.45)))
    (local.set $bestSlot (i32.const -1))
    (local.set $bestFlux (f64.const -1.0))
    (local.set $vec (local.get $vZero))
    (local.set $tC (f64.load offset=864 (i32.const 0)))
    (local.set $wC (f64.load offset=904 (i32.const 0)))
    (local.set $dC (f64.load offset=944 (i32.const 0)))
    (local.set $tWE (v128.load align=8 (i32.const 872)))
    (local.set $wWE (v128.load align=8 (i32.const 912)))
    (local.set $dWE (v128.load align=8 (i32.const 952)))
    (local.set $tSN (v128.load align=8 (i32.const 888)))
    (local.set $wSN (v128.load align=8 (i32.const 928)))
    (local.set $dSN (v128.load align=8 (i32.const 968)))
    (local.set $forD
      (f64x2.replace_lane 1
        (f64x2.splat (f64.sub (local.get $forE) (local.get $forW)))
        (f64.sub (local.get $forN) (local.get $forS))))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $ai) (local.get $activeCount)))
        (local.set $slot (i32.load8_u offset=832 (local.get $ai)))
        (block $cont
          (local.set $hab (i32.load8_u offset=640 (local.get $slot)))
          (br_if $cont (i32.and (local.get $inGlass) (i32.eqz (local.get $hab))))

          (local.set $slot2 (i32.shl (local.get $slot) (i32.const 1)))
          (local.set $slot8 (i32.shl (local.get $slot) (i32.const 3)))
          (local.set $mob (f64.load offset=384 (local.get $slot8)))
          (local.set $optT (f64.convert_i32_s (i32.load16_s offset=0 (local.get $slot2))))
          (local.set $invTol (f64.convert_i32_u (i32.load16_u offset=64 (local.get $slot2))))
          (local.set $optW (f64.load offset=128 (local.get $slot8)))

          (local.set $mass (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $curC) (local.get $slot2)))) (local.get $q16)))
          (local.set $baseSuit (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitC) (local.get $slot2)))) (local.get $q16)))
          (if (f64.le (local.get $baseSuit) (f64.const 0.0))
            (then (local.set $sC (f64.const 0.0)))
            (else
              (local.set $tp
                (f64.min (f64.const 0.85) (f64.max (f64.const 0.0) (f64.mul (f64.mul (f64.abs (f64.sub (local.get $tC) (local.get $optT))) (local.get $invTol)) (local.get $q16)))))
              (local.set $wf (f64.sub (local.get $one) (f64.mul (f64.abs (f64.sub (local.get $wC) (local.get $optW))) (f64.const 0.45))))
              (local.set $sC (f64.min (local.get $one) (f64.max (f64.const 0.0) (f64.mul (f64.mul (f64.mul (local.get $baseSuit) (f64.sub (local.get $one) (local.get $tp))) (local.get $wf)) (local.get $dC)))))))

          (local.set $weight
            (f64.mul
              (f64.mul (local.get $mob) (f64.add (f64.const 0.2) (f64.mul (local.get $mass) (f64.const 1.4))))
              (f64.add (f64.const 0.35) (f64.mul (local.get $sC) (f64.const 0.65)))))
          (br_if $cont (f64.le (local.get $weight) (f64.const 1e-4)))

          (local.set $vOptT (f64x2.splat (local.get $optT)))
          (local.set $vInvTol (f64x2.splat (local.get $invTol)))
          (local.set $vOptW (f64x2.splat (local.get $optW)))
          (local.set $landGlassW (i32.and (i32.eqz (local.get $hab)) (local.get $westInGlass)))
          (local.set $landGlassE (i32.and (i32.eqz (local.get $hab)) (local.get $eastInGlass)))

          (local.set $bW (if (result f64) (local.get $landGlassW) (then (f64.const 0.0))
            (else (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitW) (local.get $slot2)))) (local.get $q16)))))
          (local.set $bE (if (result f64) (local.get $landGlassE) (then (f64.const 0.0))
            (else (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitE) (local.get $slot2)))) (local.get $q16)))))
          (local.set $bWE (f64x2.replace_lane 1 (f64x2.splat (local.get $bW)) (local.get $bE)))
          (if (i32.eqz (v128.any_true (f64x2.gt (local.get $bWE) (local.get $vZero))))
            (then (local.set $sWE (local.get $vZero)))
            (else
              (local.set $vtp
                (f64x2.min (local.get $v85)
                  (f64x2.max (local.get $vZero)
                    (f64x2.mul (f64x2.mul (f64x2.abs (f64x2.sub (local.get $tWE) (local.get $vOptT))) (local.get $vInvTol)) (local.get $vq16)))))
              (local.set $vwf (f64x2.sub (local.get $vOne) (f64x2.mul (f64x2.abs (f64x2.sub (local.get $wWE) (local.get $vOptW))) (local.get $v45))))
              (local.set $sWE
                (f64x2.min (local.get $vOne)
                  (f64x2.max (local.get $vZero)
                    (f64x2.mul (f64x2.mul (f64x2.mul (local.get $bWE) (f64x2.sub (local.get $vOne) (local.get $vtp))) (local.get $vwf)) (local.get $dWE)))))))

          (local.set $bS (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitS) (local.get $slot2)))) (local.get $q16)))
          (local.set $bN (f64.mul (f64.convert_i32_u (i32.load16_u (i32.add (local.get $suitN) (local.get $slot2)))) (local.get $q16)))
          (local.set $bSN (f64x2.replace_lane 1 (f64x2.splat (local.get $bS)) (local.get $bN)))
          (if (i32.eqz (v128.any_true (f64x2.gt (local.get $bSN) (local.get $vZero))))
            (then (local.set $sSN (local.get $vZero)))
            (else
              (local.set $vtp
                (f64x2.min (local.get $v85)
                  (f64x2.max (local.get $vZero)
                    (f64x2.mul (f64x2.mul (f64x2.abs (f64x2.sub (local.get $tSN) (local.get $vOptT))) (local.get $vInvTol)) (local.get $vq16)))))
              (local.set $vwf (f64x2.sub (local.get $vOne) (f64x2.mul (f64x2.abs (f64x2.sub (local.get $wSN) (local.get $vOptW))) (local.get $v45))))
              (local.set $sSN
                (f64x2.min (local.get $vOne)
                  (f64x2.max (local.get $vZero)
                    (f64x2.mul (f64x2.mul (f64x2.mul (local.get $bSN) (f64x2.sub (local.get $vOne) (local.get $vtp))) (local.get $vwf)) (local.get $dSN)))))))

          (local.set $sDiff
            (f64x2.sub
              (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $sWE) (local.get $sSN))
              (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $sWE) (local.get $sSN))))

          (local.set $fw (select (f64.const 0.1) (f64.const 0.45) (i32.eqz (i32.load8_u offset=672 (local.get $slot)))))
          (local.set $grad
            (f64x2.add
              (f64x2.add
                (f64x2.mul (local.get $sDiff) (f64x2.splat (f64.sub (local.get $one) (local.get $fw))))
                (f64x2.mul (local.get $forD) (f64x2.splat (local.get $fw))))
              (f64x2.replace_lane 1
                (f64x2.splat (select (f64.const 0.0) (local.get $waveS) (i32.or (local.get $landGlassW) (local.get $landGlassE))))
                (local.get $waveU))))

          (local.set $gradS (f64x2.extract_lane 0 (local.get $grad)))
          (local.set $gradU (f64x2.extract_lane 1 (local.get $grad)))
          (if (i32.eqz (local.get $row))
            (then (local.set $gradU (f64.max (f64.const 0.0) (local.get $gradU))))
            (else
              (if (i32.eq (local.get $row) (i32.sub (local.get $rows) (i32.const 1)))
                (then (local.set $gradU (f64.min (f64.const 0.0) (local.get $gradU)))))))
          (local.set $grad (f64x2.replace_lane 1 (local.get $grad) (local.get $gradU)))

          (local.set $flux (f64.mul (local.get $weight) (call $dhypot (local.get $gradS) (local.get $gradU))))
          (if (f64.gt (local.get $flux) (local.get $bestFlux))
            (then
              (local.set $bestFlux (local.get $flux))
              (local.set $bestSlot (local.get $slot))))
          (local.set $vec (f64x2.add (local.get $vec) (f64x2.mul (local.get $grad) (f64x2.splat (local.get $weight)))))
          (local.set $totW (f64.add (local.get $totW) (local.get $weight)))
        )
        (local.set $ai (i32.add (local.get $ai) (i32.const 1)))
        (br $loop)))

    (local.set $vecU (f64x2.extract_lane 1 (local.get $vec)))
    (if (i32.and (i32.eqz (local.get $row)) (f64.lt (local.get $vecU) (f64.const 0.0)))
      (then (local.set $vec (f64x2.replace_lane 1 (local.get $vec) (f64.const 0.0)))))
    (if (i32.and (i32.eq (local.get $row) (i32.sub (local.get $rows) (i32.const 1))) (f64.gt (local.get $vecU) (f64.const 0.0)))
      (then (local.set $vec (f64x2.replace_lane 1 (local.get $vec) (f64.const 0.0)))))

    (f64.store offset=728 (i32.const 0) (local.get $forC))
    (if (f64.le (local.get $totW) (f64.const 1e-5))
      (then
        (f64.store offset=704 (i32.const 0) (local.get $one))
        (f64.store offset=712 (i32.const 0) (f64.const 0.0))
        (f64.store offset=720 (i32.const 0) (f64.const 0.0))
        (f64.store offset=736 (i32.const 0) (f64.const -1.0))
        (return)))

    (local.set $avg (f64x2.div (local.get $vec) (f64x2.splat (local.get $totW))))
    (local.set $mag (call $dhypot (f64x2.extract_lane 0 (local.get $avg)) (f64x2.extract_lane 1 (local.get $avg))))
    (if (f64.gt (local.get $mag) (f64.const 1e-6))
      (then (v128.store offset=704 (i32.const 0) (f64x2.div (local.get $avg) (f64x2.splat (local.get $mag)))))
      (else
        (f64.store offset=704 (i32.const 0) (local.get $one))
        (f64.store offset=712 (i32.const 0) (f64.const 0.0))))
    (f64.store offset=720 (i32.const 0) (call $clamp (f64.mul (local.get $mag) (f64.const 2.4)) (f64.const 0.0) (local.get $one)))
    (f64.store offset=736 (i32.const 0) (f64.convert_i32_s (local.get $bestSlot)))
  )

  ;; Builds activeSlots[832..863] once per call, filtering habitatFilterId & mob > 0.001.
  (func $build_active_slots (param $spCount i32) (param $habitatFilterId i32) (result i32)
    (local $s i32) (local $hab i32) (local $n i32)
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $s) (local.get $spCount)))
        (local.set $hab (i32.load8_u offset=640 (local.get $s)))
        (if (i32.and
              (i32.or (i32.lt_s (local.get $habitatFilterId) (i32.const 0)) (i32.eq (local.get $hab) (local.get $habitatFilterId)))
              (f64.gt (f64.load offset=384 (i32.shl (local.get $s) (i32.const 3))) (f64.const 0.001)))
          (then
            (i32.store8 offset=832 (local.get $n) (local.get $s))
            (local.set $n (i32.add (local.get $n) (i32.const 1)))))
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br $loop)))
    (local.get $n)
  )

  (func (export "evalFlowStencil")
    (param $spCount i32) (param $row i32) (param $rows i32) (param $habitatFilterId i32)
    (param $inGlass i32) (param $westInGlass i32) (param $eastInGlass i32)
    (param $tempDeltaC f64) (param $wetScale f64) (param $waveS f64) (param $waveU f64)

    (local $strideBytes i32) (local $forageCnt i32) (local $activeCnt i32) (local $k i32) (local $k2 i32)
    (local.set $strideBytes (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $forageCnt (call $build_forage_mask (local.get $spCount)))
    (local.set $activeCnt (call $build_active_slots (local.get $spCount) (local.get $habitatFilterId)))
    (block $eDone
      (loop $eLoop
        (br_if $eDone (i32.ge_s (local.get $k) (i32.const 5)))
        (local.set $k2 (i32.shl (local.get $k) (i32.const 1)))
        (call $store_env (local.get $k)
          (i32.add (i32.const 1024) (local.get $k2))
          (i32.add (i32.const 1040) (local.get $k2))
          (i32.add (i32.const 1056) (local.get $k2))
          (local.get $tempDeltaC) (local.get $wetScale))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $eLoop)))

    (call $evalCellCore
      (local.get $activeCnt) (local.get $row) (local.get $rows)
      (local.get $inGlass) (local.get $westInGlass) (local.get $eastInGlass)
      (local.get $waveS) (local.get $waveU)
      (call $cellForage (i32.const 1088) (local.get $spCount) (local.get $forageCnt))
      (call $cellForage (i32.add (i32.const 1088) (local.get $strideBytes)) (local.get $spCount) (local.get $forageCnt))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 2))) (local.get $spCount) (local.get $forageCnt))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 3))) (local.get $spCount) (local.get $forageCnt))
      (call $cellForage (i32.add (i32.const 1088) (i32.mul (local.get $strideBytes) (i32.const 4))) (local.get $spCount) (local.get $forageCnt))
      (i32.const 1088)
      (i32.const 1408)
      (i32.add (i32.const 1408) (local.get $strideBytes))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 2)))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 3)))
      (i32.add (i32.const 1408) (i32.mul (local.get $strideBytes) (i32.const 4)))
    )
  )

  (func $store_grid_env (param $k i32) (param $ci i32) (param $tempDeltaC f64) (param $wetScale f64)
    (local $c2 i32)
    (local.set $c2 (i32.shl (local.get $ci) (i32.const 1)))
    (call $store_env (local.get $k)
      (i32.add (i32.const 2048) (local.get $c2))
      (i32.add (i32.const 6144) (local.get $c2))
      (i32.add (i32.const 10240) (local.get $c2))
      (local.get $tempDeltaC) (local.get $wetScale))
  )

  (func (export "scanCorridors")
    (param $cols i32) (param $rows i32) (param $spCount i32) (param $habitatFilterId i32)
    (param $hasRingGlass i32) (param $skipGlassCols i32)
    (param $tempDeltaC f64) (param $wetScale f64) (param $waveS f64) (param $waveUBase f64)
    (result i32)

    (local $totalCells i32) (local $strideBytes i32) (local $forageCnt i32) (local $activeCnt i32)
    (local $idx i32) (local $col i32) (local $colW i32) (local $colE i32)
    (local $row i32) (local $rowS i32) (local $rowN i32)
    (local $cC i32) (local $cW i32) (local $cE i32) (local $cS i32) (local $cN i32)
    (local $inG i32) (local $wG i32) (local $eG i32)
    (local $uNorm f64) (local $rowsMinus1 f64)
    (local $intensity f64) (local $domSlot i32) (local $outCount i32) (local $outPtr i32)

    (local.set $totalCells (i32.mul (local.get $cols) (local.get $rows)))
    (if (i32.or (i32.le_s (local.get $totalCells) (i32.const 0)) (i32.gt_s (local.get $totalCells) (i32.const 2048)))
      (then (return (i32.const 0))))
    (local.set $strideBytes (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $forageCnt (call $build_forage_mask (local.get $spCount)))
    (local.set $activeCnt (call $build_active_slots (local.get $spCount) (local.get $habitatFilterId)))

    (local.set $idx (i32.const 0))
    (block $fDone
      (loop $fLoop
        (br_if $fDone (i32.ge_s (local.get $idx) (local.get $totalCells)))
        (f64.store offset=278528
          (i32.shl (local.get $idx) (i32.const 3))
          (call $cellForage (i32.add (i32.const 16384) (i32.mul (local.get $idx) (local.get $strideBytes))) (local.get $spCount) (local.get $forageCnt)))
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

                (call $store_grid_env (i32.const 0) (local.get $cC) (local.get $tempDeltaC) (local.get $wetScale))
                (call $store_grid_env (i32.const 1) (local.get $cW) (local.get $tempDeltaC) (local.get $wetScale))
                (call $store_grid_env (i32.const 2) (local.get $cE) (local.get $tempDeltaC) (local.get $wetScale))
                (call $store_grid_env (i32.const 3) (local.get $cS) (local.get $tempDeltaC) (local.get $wetScale))
                (call $store_grid_env (i32.const 4) (local.get $cN) (local.get $tempDeltaC) (local.get $wetScale))

                (local.set $uNorm
                  (if (result f64) (i32.gt_s (local.get $rows) (i32.const 1))
                    (then (f64.sub (f64.mul (f64.div (f64.convert_i32_s (local.get $row)) (local.get $rowsMinus1)) (f64.const 2.0)) (f64.const 1.0)))
                    (else (f64.const 0.0))))

                (call $evalCellCore
                  (local.get $activeCnt) (local.get $row) (local.get $rows)
                  (local.get $inG) (local.get $wG) (local.get $eG)
                  (local.get $waveS)
                  (f64.mul (f64.mul (local.get $uNorm) (local.get $waveUBase)) (f64.const 0.12))
                  (f64.load offset=278528 (i32.shl (local.get $cC) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cW) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cE) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cS) (i32.const 3)))
                  (f64.load offset=278528 (i32.shl (local.get $cN) (i32.const 3)))
                  (i32.add (i32.const 16384) (i32.mul (local.get $cC) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cC) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cW) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cE) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cS) (local.get $strideBytes)))
                  (i32.add (i32.const 147456) (i32.mul (local.get $cN) (local.get $strideBytes)))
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
