;; Hand-written WebAssembly Text (WAT) Starship Docks candidate-grid, Option B exclusion,
;; terrain relief/slope filter, and GPU instance packing kernel for @arcward/render (#736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 B, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async APIs.
;;
;; Memory layout (1 static page = 65,536 bytes):
;;   0     ..  2559 : CAND_CENTER_S[320] (f64)
;;   2560  ..  5119 : CAND_CENTER_U[320] (f64)
;;   5120  ..  7679 : CAND_RADIUS[320] (f64)
;;   7680  .. 10239 : CAND_DS[320] (f64)
;;   10240 .. 12799 : CAND_DU[320] (f64)
;;   12800 .. 15359 : CAND_HORIZ_SQ[320] (f64)
;;   15360 .. 16639 : CAND_CS[320] (i32)
;;   16640 .. 17919 : CAND_CU[320] (i32)
;;   18432 .. 18687 : DOCK_THEMES[4][8] (f64: hull[3], holo[3], beaconSlot, pad)
;;   18688 .. 18691 : OUT_APPROACHING (i32)
;;   20480 .. 36863 : OUT_INSTANCES[256 * 16] (f32)

(module
  (memory (export "mem") 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi))))
    (local.get $v))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
        (f64.const 0.0)
        (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact placement.ts `hashDockU32` bit-for-bit.
  (func $hashU32 (param $x i32) (result i32)
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))) (i32.const 0x7feb352d)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))) (i32.const -2073254261)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))

  ;; Exact placement.ts `hashDockCell` bit-for-bit.
  (func $hashCell (param $seedU32 i32) (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor
          (i32.xor
            (local.get $seedU32)
            (i32.mul (local.get $cs) (i32.const -1640531535)))
          (i32.mul (local.get $cu) (i32.const -2048144777)))
        (i32.mul (local.get $salt) (i32.const -1028477379)))))

  ;; Exact placement.ts `hashDockToUnit` bit-for-bit.
  (func $toUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.960464477539063e-08)))

  ;; Exact O'Neill Option B strip test for sNorm in (-1, 2).
  (func $isStripWindow (param $sNorm f64) (param $pairsF f64) (result i32)
    (local $f f64)
    (local $x f64)
    (local $p f64)
    (local.set $f (local.get $sNorm))
    (if (f64.lt (local.get $f) (f64.const 0.0))
      (then
        (local.set $f (f64.add (local.get $f) (f64.const 1.0)))
        (if (f64.eq (local.get $f) (f64.const 1.0))
          (then (local.set $f (f64.const 0.0))))))
    (if (f64.ge (local.get $f) (f64.const 1.0))
      (then (local.set $f (f64.sub (local.get $f) (f64.const 1.0)))))
    (local.set $x (f64.mul (local.get $f) (local.get $pairsF)))
    (local.set $p (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (f64.ge (local.get $p) (f64.const 0.5)))

  (func $floorModC (param $x f64) (param $C f64) (result f64)
    (local $r f64)
    (local.set $r (local.get $x))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $C)))
        (if (f64.eq (local.get $r) (local.get $C))
          (then (local.set $r (f64.const 0.0))))))
    (if (f64.ge (local.get $r) (local.get $C))
      (then (local.set $r (f64.sub (local.get $r) (local.get $C)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $isInOneillWindow (param $centerS f64) (param $winMarginM f64) (param $C f64) (param $pairs i32) (result i32)
    (local $pairsF f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (if (call $isStripWindow (f64.div (local.get $centerS) (local.get $C)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow
          (f64.div (call $floorModC (f64.sub (local.get $centerS) (local.get $winMarginM)) (local.get $C)) (local.get $C))
          (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStripWindow
      (f64.div (call $floorModC (f64.add (local.get $centerS) (local.get $winMarginM)) (local.get $C)) (local.get $C))
      (local.get $pairsF)))

  ;; Exact frame/view.ts `deltaAlong` for integer `tiles = C / 64`.
  (func $deltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $rawDt f64)
    (local $dt f64)
    (local $halfC f64)
    (local $d f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $rawDt (f64.sub (local.get $bts0) (local.get $ats0)))
    (local.set $dt
      (f64.sub
        (local.get $rawDt)
        (f64.mul (f64.trunc (f64.div (local.get $rawDt) (local.get $tiles))) (local.get $tiles))))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))

    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $d (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (local.get $as))))
    (local.set $d
      (f64.sub (local.get $d) (f64.mul (f64.trunc (f64.div (local.get $d) (local.get $C))) (local.get $C))))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C)))))))
    (f64.add (local.get $d) (f64.const 0.0)))

  ;; Scans 760 m cell grid in exact duCell/dsCell order, filters PRNG spawn probability (< 0.48),
  ;; rim safety, O'Neill Option B windows, horizontal range & FOV cone cull, and stores candidates.
  (func (export "prepareCandidates")
    (param $camCellSF f64)
    (param $camCellUF f64)
    (param $cellsAroundF f64)
    (param $radiusS i32)
    (param $radiusU i32)
    (param $actualCellS f64)
    (param $C f64)
    (param $halfSafeW f64)
    (param $seedU32 i32)
    (param $pairs i32)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $maxDistSq f64)
    (param $fwdS f64)
    (param $fwdU f64)
    (param $coneCos f64)
    (result i32)

    (local $camCellS i64)
    (local $camCellU i64)
    (local $cellsAround i64)
    (local $duCell i32)
    (local $dsCell i32)
    (local $cu i64)
    (local $cs i64)
    (local $cuI i32)
    (local $csI i32)
    (local $cellCenterU f64)
    (local $uLimit f64)
    (local $centerS f64)
    (local $centerU f64)
    (local $radiusM f64)
    (local $cTs0 f64)
    (local $cS f64)
    (local $ds f64)
    (local $du f64)
    (local $horizSq f64)
    (local $skipEven i32)
    (local $count i32)
    (local $off8 i32)
    (local $off4 i32)

    (local.set $camCellS (i64.trunc_f64_s (local.get $camCellSF)))
    (local.set $camCellU (i64.trunc_f64_s (local.get $camCellUF)))
    (local.set $cellsAround (i64.trunc_f64_s (local.get $cellsAroundF)))
    (local.set $uLimit (f64.add (local.get $halfSafeW) (f64.const 380.0)))
    (local.set $skipEven
      (i32.and
        (i64.le_s (local.get $cellsAround) (i64.extend_i32_s (i32.shl (local.get $radiusS) (i32.const 1))))
        (i64.eqz (i64.rem_s (local.get $cellsAround) (i64.const 2)))))
    (local.set $count (i32.const 0))
    (i32.store offset=18688 (i32.const 0) (i32.const 0))

    (local.set $duCell (i32.sub (i32.const 0) (local.get $radiusU)))
    (block $duDone
      (loop $duLp
        (br_if $duDone (i32.gt_s (local.get $duCell) (local.get $radiusU)))
        (local.set $cu (i64.add (local.get $camCellU) (i64.extend_i32_s (local.get $duCell))))
        (local.set $cuI (i32.wrap_i64 (local.get $cu)))
        (local.set $cellCenterU
          (f64.mul (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.5)) (f64.const 760.0)))
        (if (f64.le (f64.abs (local.get $cellCenterU)) (local.get $uLimit))
          (then
            (local.set $dsCell (i32.sub (i32.const 0) (local.get $radiusS)))
            (block $dsDone
              (loop $dsLp
                (br_if $dsDone (i32.gt_s (local.get $dsCell) (local.get $radiusS)))
                (if (i32.eqz (i32.and (local.get $skipEven) (i32.eq (local.get $dsCell) (local.get $radiusS))))
                  (then
                    (local.set $cs
                      (i64.rem_s
                        (i64.add
                          (i64.rem_s
                            (i64.add (local.get $camCellS) (i64.extend_i32_s (local.get $dsCell)))
                            (local.get $cellsAround))
                          (local.get $cellsAround))
                        (local.get $cellsAround)))
                    (local.set $csI (i32.wrap_i64 (local.get $cs)))
                    (if (f64.lt (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 23))) (f64.const 0.48))
                      (then
                        (local.set $centerS
                          (call $floorModC
                            (f64.mul
                              (f64.add
                                (f64.add (f64.convert_i64_s (local.get $cs)) (f64.const 0.15))
                                (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 41))) (f64.const 0.7)))
                              (local.get $actualCellS))
                            (local.get $C)))
                        (local.set $centerU
                          (f64.mul
                            (f64.add
                              (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.15))
                              (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 59))) (f64.const 0.7)))
                            (f64.const 760.0)))
                        (if (f64.le (f64.abs (local.get $centerU)) (local.get $halfSafeW))
                          (then
                            (local.set $radiusM
                              (f64.add
                                (f64.const 14.0)
                                (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 79))) (f64.const 4.5))))
                            (if (i32.eqz
                                  (call $isInOneillWindow
                                    (local.get $centerS)
                                    (f64.add (local.get $radiusM) (f64.const 14.0))
                                    (local.get $C)
                                    (local.get $pairs)))
                              (then
                                (local.set $cTs0 (f64.floor (f64.div (local.get $centerS) (f64.const 64.0))))
                                (local.set $cS (f64.sub (local.get $centerS) (f64.mul (local.get $cTs0) (f64.const 64.0))))
                                (local.set $ds (call $deltaAlong (local.get $camTs0) (local.get $camS) (local.get $cTs0) (local.get $cS) (local.get $C)))
                                (local.set $du (f64.sub (local.get $centerU) (local.get $camU)))
                                (local.set $horizSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
                                (if (f64.le (local.get $horizSq) (local.get $maxDistSq))
                                  (then
                                    (if (i32.or
                                          (f64.le (local.get $horizSq) (f64.const 25600.0))
                                          (f64.ge
                                            (f64.div
                                              (f64.add (f64.mul (local.get $ds) (local.get $fwdS)) (f64.mul (local.get $du) (local.get $fwdU)))
                                              (f64.sqrt (local.get $horizSq)))
                                            (local.get $coneCos)))
                                      (then
                                        (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
                                        (local.set $off4 (i32.shl (local.get $count) (i32.const 2)))
                                        (f64.store offset=0 (local.get $off8) (local.get $centerS))
                                        (f64.store offset=2560 (local.get $off8) (local.get $centerU))
                                        (f64.store offset=5120 (local.get $off8) (local.get $radiusM))
                                        (f64.store offset=7680 (local.get $off8) (local.get $ds))
                                        (f64.store offset=10240 (local.get $off8) (local.get $du))
                                        (f64.store offset=12800 (local.get $off8) (local.get $horizSq))
                                        (i32.store offset=15360 (local.get $off4) (local.get $csI))
                                        (i32.store offset=16640 (local.get $off4) (local.get $cuI))
                                        (local.set $count (i32.add (local.get $count) (i32.const 1)))))))))))))))
                (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                (br $dsLp)))))
        (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
        (br $duLp)))
    (local.get $count))

  ;; Validates 4-cardinal slope/relief, seats dock height, computes distance fade & approachFactor,
  ;; and packs 16 f32 floats into OUT_INSTANCES. Returns updated count.
  (func (export "tryPackDock")
    (param $candIdx i32)
    (param $count i32)
    (param $hC f64)
    (param $hE f64)
    (param $hW f64)
    (param $hN f64)
    (param $hS f64)
    (param $camH f64)
    (param $fadeStart f64)
    (param $maxDist f64)
    (param $maxDistSq f64)
    (param $seedU32 i32)
    (param $isCylinder i32)
    (param $ringRadiusM f64)
    (result i32)

    (local $off8 i32)
    (local $off4 i32)
    (local $radiusM f64)
    (local $horizSq f64)
    (local $minCorner f64)
    (local $maxCorner f64)
    (local $deckGroundH f64)
    (local $dh f64)
    (local $distSq f64)
    (local $dist f64)
    (local $distFade f64)
    (local $approachFactor f64)
    (local $cs i32)
    (local $cu i32)
    (local $yawRad f64)
    (local $padPhase f64)
    (local $hullVar f64)
    (local $themeBase i32)
    (local $funnelScale f64)
    (local $o i32)

    ;; Reject non-finite or < -0.5 perimeter corners in exact IEEE-754 parity.
    (if (i32.eqz
          (i32.and
            (i32.and (f64.ge (local.get $hE) (f64.const -0.5)) (f64.ge (local.get $hW) (f64.const -0.5)))
            (i32.and (f64.ge (local.get $hN) (f64.const -0.5)) (f64.ge (local.get $hS) (f64.const -0.5)))))
      (then (return (local.get $count))))
    ;; Also reject +inf / -inf in hE..hS (since +inf >= -0.5).
    (if (i32.eqz
          (i32.and
            (i32.and (f64.lt (local.get $hE) (f64.const inf)) (f64.lt (local.get $hW) (f64.const inf)))
            (i32.and (f64.lt (local.get $hN) (f64.const inf)) (f64.lt (local.get $hS) (f64.const inf)))))
      (then (return (local.get $count))))

    (local.set $off8 (i32.shl (local.get $candIdx) (i32.const 3)))
    (local.set $radiusM (f64.load offset=5120 (local.get $off8)))
    (local.set $minCorner
      (f64.min (local.get $hC) (f64.min (f64.min (local.get $hE) (local.get $hW)) (f64.min (local.get $hN) (local.get $hS)))))
    (local.set $maxCorner
      (f64.max (local.get $hC) (f64.max (f64.max (local.get $hE) (local.get $hW)) (f64.max (local.get $hN) (local.get $hS)))))
    (if (f64.gt (f64.sub (local.get $maxCorner) (local.get $minCorner)) (f64.mul (local.get $radiusM) (f64.const 0.55)))
      (then (return (local.get $count))))

    (local.set $deckGroundH
      (f64.add (f64.add (local.get $minCorner) (f64.mul (f64.const 0.55) (f64.sub (local.get $hC) (local.get $minCorner)))) (f64.const 0.25)))
    (local.set $dh (f64.sub (local.get $deckGroundH) (local.get $camH)))
    (local.set $horizSq (f64.load offset=12800 (local.get $off8)))
    (local.set $distSq (f64.add (local.get $horizSq) (f64.mul (local.get $dh) (local.get $dh))))
    (if (f64.gt (local.get $distSq) (local.get $maxDistSq))
      (then (return (local.get $count))))

    (local.set $dist (f64.sqrt (local.get $distSq)))
    (local.set $distFade (f64.sub (f64.const 1.0) (call $smoothstep (local.get $fadeStart) (local.get $maxDist) (local.get $dist))))
    (if (f64.le (local.get $distFade) (f64.const 0.015))
      (then (return (local.get $count))))

    (local.set $approachFactor (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 45.0) (f64.const 320.0) (local.get $dist))))
    (if (f64.gt (local.get $approachFactor) (f64.const 0.05))
      (then (i32.store offset=18688 (i32.const 0) (i32.add (i32.load offset=18688 (i32.const 0)) (i32.const 1)))))

    (local.set $off4 (i32.shl (local.get $candIdx) (i32.const 2)))
    (local.set $cs (i32.load offset=15360 (local.get $off4)))
    (local.set $cu (i32.load offset=16640 (local.get $off4)))
    (local.set $yawRad
      (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 97))) (f64.const 6.283185307179586)))
    (local.set $padPhase (call $toUnit (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 113))))
    (local.set $themeBase
      (i32.shl
        (i32.and (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 137)) (i32.const 3))
        (i32.const 6)))
    (local.set $funnelScale
      (if (result f64) (local.get $isCylinder)
        (then
          (call $clamp
            (f64.div
              (f64.sub (f64.mul (local.get $ringRadiusM) (f64.const 0.36)) (local.get $deckGroundH))
              (f64.mul (local.get $radiusM) (f64.const 2.7)))
            (f64.const 0.35)
            (f64.const 1.0)))
        (else (f64.const 1.0))))
    (local.set $hullVar (f64.add (f64.const 0.92) (f64.mul (f64.const 0.16) (local.get $padPhase))))

    (local.set $o (i32.shl (local.get $count) (i32.const 6)))
    (f32.store offset=20480 (local.get $o) (f32.demote_f64 (f64.load offset=7680 (local.get $off8))))
    (f32.store offset=20484 (local.get $o) (f32.demote_f64 (f64.load offset=10240 (local.get $off8))))
    (f32.store offset=20488 (local.get $o) (f32.demote_f64 (local.get $deckGroundH)))
    (f32.store offset=20492 (local.get $o) (f32.demote_f64 (local.get $radiusM)))
    (f32.store offset=20496 (local.get $o) (f32.demote_f64 (local.get $yawRad)))
    (f32.store offset=20500 (local.get $o) (f32.demote_f64 (local.get $approachFactor)))
    (f32.store offset=20504 (local.get $o) (f32.demote_f64 (local.get $distFade)))
    (f32.store offset=20508 (local.get $o) (f32.demote_f64 (local.get $padPhase)))

    (f32.store offset=20512 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=18432 (local.get $themeBase)) (local.get $hullVar))))
    (f32.store offset=20516 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=18440 (local.get $themeBase)) (local.get $hullVar))))
    (f32.store offset=20520 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=18448 (local.get $themeBase)) (local.get $hullVar))))
    (f32.store offset=20524 (local.get $o) (f32.demote_f64 (local.get $funnelScale)))

    (f32.store offset=20528 (local.get $o) (f32.demote_f64 (f64.load offset=18456 (local.get $themeBase))))
    (f32.store offset=20532 (local.get $o) (f32.demote_f64 (f64.load offset=18464 (local.get $themeBase))))
    (f32.store offset=20536 (local.get $o) (f32.demote_f64 (f64.load offset=18472 (local.get $themeBase))))
    (f32.store offset=20540 (local.get $o) (f32.demote_f64 (f64.load offset=18480 (local.get $themeBase))))

    (i32.add (local.get $count) (i32.const 1)))
)
