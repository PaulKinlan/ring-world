;; Hand-written WebAssembly Text (WAT) Sea-Traffic cell scanner, trajectory evaluator, and
;; GPU instance packer for @arcward/render (`sea-traffic`, #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 B, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async APIs.
;;
;; Memory layout (1 static page = 65,536 bytes, MAX_CELLS = 256, MAX_VESSELS = 128):
;;   0     ..   127 : HULL_PALETTES[4][4] (f64: r, g, b, pad)
;;   128   ..   255 : SAIL_PALETTES[4][4] (f64: r, g, b, pad)
;;   256   ..  2303 : CELL_CENTER_S[256] (f64)
;;   2304  ..  4351 : CELL_CENTER_U[256] (f64)
;;   4352  ..  6399 : CELL_CTS0[256] (f64)
;;   6400  ..  8447 : CELL_CS[256] (f64)
;;   8448  .. 10495 : CELL_ROUTE_R[256] (f64)
;;   10496 .. 12543 : CELL_OMEGA[256] (f64)
;;   12544 .. 14591 : CELL_ROUTE_PHASE[256] (f64)
;;   14592 .. 15615 : CELL_CSI[256] (i32)
;;   15616 .. 16639 : CELL_CUI[256] (i32)
;;   16640 .. 16895 : CELL_VESSEL_COUNT[256] (u8)
;;   16896 .. 17151 : CELL_ORBIT_DIR[256] (i8: -1 / +1)
;;   17408 .. 17471 : VESSEL_TMP[8] (f64)
;;   17472 .. 17487 : VESSEL_META[4] (i32)
;;   18432 .. 24575 : OUT_INSTANCES[128 * 12] (f32: 6,144 B)

(module
  (memory (export "mem") 1)

  (func $clamp01 (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (f64.add (local.get $v) (f64.const 0.0)))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $e1) (local.get $e0))
      (then (return (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $e1))))))
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $hashU32 (param $x i32) (result i32)
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))) (i32.const 0x7feb352d)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))) (i32.const -2073254261)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))

  (func $hashCell (param $seedU32 i32) (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor
          (i32.xor
            (local.get $seedU32)
            (i32.mul (local.get $cs) (i32.const -1640531535)))
          (i32.mul (local.get $cu) (i32.const -2048144777)))
        (i32.mul (local.get $salt) (i32.const -1028477379)))))

  (func $toUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.960464477539063e-08)))

  (func $floorModC (param $x f64) (param $C f64) (result f64)
    (local $r f64)
    (local.set $r (local.get $x))
    (block $negDone
      (loop $negLp
        (br_if $negDone (f64.ge (local.get $r) (f64.const 0.0)))
        (local.set $r (f64.add (local.get $r) (local.get $C)))
        (br $negLp)))
    (block $posDone
      (loop $posLp
        (br_if $posDone (f64.lt (local.get $r) (local.get $C)))
        (local.set $r (f64.sub (local.get $r) (local.get $C)))
        (br $posLp)))
    (f64.add (local.get $r) (f64.const 0.0)))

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

  (func $isWindowStrip (param $worldS f64) (param $C f64) (param $pairs i32) (param $dNorm f64) (result i32)
    (local $sNorm f64)
    (local $pairsF f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (local.get $worldS) (local.get $C)))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (if (call $isStripWindow (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.add (local.get $sNorm) (local.get $dNorm)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStripWindow (f64.sub (local.get $sNorm) (local.get $dNorm)) (local.get $pairsF)))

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

  ;; Scans grid cells, applies spawn density, halfSafeW, Option B strip exclusion (120 m),
  ;; range (maxDist + 240)^2, and horizontal frustum cone culling; stores surviving bay cells.
  (func (export "prepareCells")
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camCellSF f64)
    (param $camCellUF f64)
    (param $cellsAroundF f64)
    (param $actualCellS f64)
    (param $radiusS i32)
    (param $radiusU i32)
    (param $C f64)
    (param $halfSafeW f64)
    (param $seedU32 i32)
    (param $pairs i32)
    (param $dNormCenter f64)
    (param $maxCellDistSq f64)
    (param $fwdS f64)
    (param $fwdU f64)
    (param $coneCos f64)
    (result i32)

    (local $camCellS i64)
    (local $camCellU i64)
    (local $cellsAround i64)
    (local $evenSkip i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $cu i64)
    (local $cuI i32)
    (local $cs i64)
    (local $csI i32)
    (local $centerU f64)
    (local $centerS f64)
    (local $cTs0 f64)
    (local $cS f64)
    (local $cDs f64)
    (local $cDu f64)
    (local $cHorizSq f64)
    (local $uBound f64)
    (local $count i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $routeR f64)
    (local $orbitDir i32)
    (local $speedMps f64)
    (local $omega f64)
    (local $routePhase f64)
    (local $vCount i32)

    (local.set $camCellS (i64.trunc_f64_s (local.get $camCellSF)))
    (local.set $camCellU (i64.trunc_f64_s (local.get $camCellUF)))
    (local.set $cellsAround (i64.trunc_f64_s (local.get $cellsAroundF)))
    (local.set $uBound (f64.add (local.get $halfSafeW) (f64.const 384.0)))
    (local.set $evenSkip
      (i32.and
        (i64.le_s (local.get $cellsAround) (i64.mul (i64.extend_i32_s (local.get $radiusS)) (i64.const 2)))
        (i64.eqz (i64.rem_s (local.get $cellsAround) (i64.const 2)))))
    (local.set $count (i32.const 0))

    (local.set $duCell (i32.sub (i32.const 0) (local.get $radiusU)))
    (block $duDone
      (loop $duLp
        (br_if $duDone (i32.or (i32.gt_s (local.get $duCell) (local.get $radiusU)) (i32.ge_s (local.get $count) (i32.const 256))))
        (local.set $cu (i64.add (local.get $camCellU) (i64.extend_i32_s (local.get $duCell))))
        (local.set $cuI (i32.wrap_i64 (local.get $cu)))

        (if
          (f64.le
            (f64.abs (f64.mul (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.5)) (f64.const 768.0)))
            (local.get $uBound))
          (then
            (local.set $dsCell (i32.sub (i32.const 0) (local.get $radiusS)))
            (block $dsDone
              (loop $dsLp
                (br_if $dsDone
                  (i32.or (i32.gt_s (local.get $dsCell) (local.get $radiusS)) (i32.ge_s (local.get $count) (i32.const 256))))

                (block $cont
                  (if (i32.and (local.get $evenSkip) (i32.eq (local.get $dsCell) (local.get $radiusS)))
                    (then (br $cont)))

                  (local.set $cs
                    (i64.rem_s
                      (i64.add
                        (i64.rem_s
                          (i64.add (local.get $camCellS) (i64.extend_i32_s (local.get $dsCell)))
                          (local.get $cellsAround))
                        (local.get $cellsAround))
                      (local.get $cellsAround)))
                  (local.set $csI (i32.wrap_i64 (local.get $cs)))

                  (if (f64.ge (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 19))) (f64.const 0.32))
                    (then (br $cont)))

                  (local.set $centerS
                    (call $floorModC
                      (f64.mul
                        (f64.add
                          (f64.add (f64.convert_i64_s (local.get $cs)) (f64.const 0.16))
                          (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 37))) (f64.const 0.68)))
                        (local.get $actualCellS))
                      (local.get $C)))
                  (local.set $centerU
                    (f64.mul
                      (f64.add
                        (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.16))
                        (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 53))) (f64.const 0.68)))
                      (f64.const 768.0)))

                  (if (f64.gt (f64.abs (local.get $centerU)) (local.get $halfSafeW))
                    (then (br $cont)))
                  (if (call $isWindowStrip (local.get $centerS) (local.get $C) (local.get $pairs) (local.get $dNormCenter))
                    (then (br $cont)))

                  (local.set $cTs0 (f64.floor (f64.div (local.get $centerS) (f64.const 64.0))))
                  (local.set $cS (f64.sub (local.get $centerS) (f64.mul (local.get $cTs0) (f64.const 64.0))))
                  (local.set $cDs (call $deltaAlong (local.get $camTs0) (local.get $camS) (local.get $cTs0) (local.get $cS) (local.get $C)))
                  (local.set $cDu (f64.sub (local.get $centerU) (local.get $camU)))
                  (local.set $cHorizSq (f64.add (f64.mul (local.get $cDs) (local.get $cDs)) (f64.mul (local.get $cDu) (local.get $cDu))))

                  (if (f64.gt (local.get $cHorizSq) (local.get $maxCellDistSq))
                    (then (br $cont)))
                  (if (f64.gt (local.get $cHorizSq) (f64.const 25600.0))
                    (then
                      (if
                        (f64.lt
                          (f64.div
                            (f64.add (f64.mul (local.get $cDs) (local.get $fwdS)) (f64.mul (local.get $cDu) (local.get $fwdU)))
                            (f64.sqrt (local.get $cHorizSq)))
                          (local.get $coneCos))
                        (then (br $cont)))))

                  (local.set $routeR
                    (f64.add (f64.const 45.0) (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 71))) (f64.const 75.0))))
                  (local.set $orbitDir
                    (select (i32.const 1) (i32.const -1)
                      (i32.eqz (i32.and (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 89)) (i32.const 1)))))
                  (local.set $speedMps
                    (f64.add (f64.const 4.8) (f64.mul (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 103))) (f64.const 4.4))))
                  (local.set $omega
                    (f64.mul
                      (f64.div (local.get $speedMps) (f64.max (f64.const 40.0) (local.get $routeR)))
                      (f64.convert_i32_s (local.get $orbitDir))))
                  (local.set $routePhase
                    (f64.mul
                      (f64.mul
                        (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 127)))
                        (f64.const 3.141592653589793))
                      (f64.const 2.0)))
                  (local.set $vCount
                    (i32.add (i32.const 1)
                      (i32.and (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 139)) (i32.const 1))))

                  (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
                  (local.set $off4 (i32.shl (local.get $count) (i32.const 2)))
                  (f64.store offset=256 (local.get $off8) (local.get $centerS))
                  (f64.store offset=2304 (local.get $off8) (local.get $centerU))
                  (f64.store offset=4352 (local.get $off8) (local.get $cTs0))
                  (f64.store offset=6400 (local.get $off8) (local.get $cS))
                  (f64.store offset=8448 (local.get $off8) (local.get $routeR))
                  (f64.store offset=10496 (local.get $off8) (local.get $omega))
                  (f64.store offset=12544 (local.get $off8) (local.get $routePhase))
                  (i32.store offset=14592 (local.get $off4) (local.get $csI))
                  (i32.store offset=15616 (local.get $off4) (local.get $cuI))
                  (i32.store8 offset=16640 (local.get $count) (local.get $vCount))
                  (i32.store8 offset=16896 (local.get $count) (local.get $orbitDir))
                  (local.set $count (i32.add (local.get $count) (i32.const 1))))

                (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                (br $dsLp)))))

        (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
        (br $duLp)))
    (local.get $count))

  ;; Computes exact vessel orbital phase `theta` and radius `r` in VESSEL_TMP[0..1] for `Math.cos`/`sin`
  ;; and caches `u2`, `seedPhase`, `hv`, `speedMps`, `orbitDir`.
  (func (export "beginVessel")
    (param $cellIdx i32)
    (param $vIdx i32)
    (param $seedU32 i32)
    (param $safeTime f64)
    (result f64)

    (local $off8 i32)
    (local $off4 i32)
    (local $hv i32)
    (local $u1 f64)
    (local $theta f64)

    (local.set $off8 (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $off4 (i32.shl (local.get $cellIdx) (i32.const 2)))
    (local.set $hv
      (call $hashCell (local.get $seedU32)
        (i32.load offset=14592 (local.get $off4))
        (i32.load offset=15616 (local.get $off4))
        (i32.add (i32.const 173) (i32.mul (local.get $vIdx) (i32.const 31)))))
    (local.set $u1 (call $toUnit (local.get $hv)))
    (local.set $theta
      (f64.add
        (f64.add (f64.load offset=12544 (local.get $off8)) (f64.mul (f64.convert_i32_s (local.get $vIdx)) (f64.const 3.141592653589793)))
        (f64.mul (local.get $safeTime) (f64.load offset=10496 (local.get $off8)))))

    (f64.store offset=17408 (i32.const 0) (local.get $theta))
    (f64.store offset=17416 (i32.const 0)
      (f64.mul (f64.load offset=8448 (local.get $off8)) (f64.add (f64.const 0.75) (f64.mul (f64.const 0.35) (local.get $u1)))))
    (f64.store offset=17456 (i32.const 0) (call $toUnit (call $hashU32 (i32.xor (local.get $hv) (i32.const -1640531535)))))
    (f64.store offset=17464 (i32.const 0) (call $toUnit (call $hashU32 (i32.xor (local.get $hv) (i32.const -2048144777)))))
    (i32.store offset=17472 (i32.const 0) (local.get $hv))
    (local.get $theta))

  ;; Evaluates vesselS, vesselU, halfSafeW, Option B (24 m), and vTs0 / vS; returns 1 if vessel ground should be sampled.
  (func (export "evalVesselPos")
    (param $cellIdx i32)
    (param $cosT f64)
    (param $sinT f64)
    (param $C f64)
    (param $halfSafeW f64)
    (param $pairs i32)
    (param $dNormVessel f64)
    (result i32)

    (local $off8 i32)
    (local $r f64)
    (local $vesselS f64)
    (local $vesselU f64)
    (local $vTs0 f64)

    (local.set $off8 (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $r (f64.load offset=17416 (i32.const 0)))
    (local.set $vesselS (call $floorModC (f64.add (f64.load offset=256 (local.get $off8)) (f64.mul (local.get $cosT) (local.get $r))) (local.get $C)))
    (local.set $vesselU (f64.add (f64.load offset=2304 (local.get $off8)) (f64.mul (local.get $sinT) (local.get $r))))

    (if (f64.gt (f64.abs (local.get $vesselU)) (local.get $halfSafeW))
      (then (return (i32.const 0))))
    (if (call $isWindowStrip (local.get $vesselS) (local.get $C) (local.get $pairs) (local.get $dNormVessel))
      (then (return (i32.const 0))))

    (local.set $vTs0 (f64.floor (f64.div (local.get $vesselS) (f64.const 64.0))))
    (f64.store offset=17424 (i32.const 0) (local.get $vesselS))
    (f64.store offset=17432 (i32.const 0) (local.get $vesselU))
    (f64.store offset=17440 (i32.const 0) (local.get $vTs0))
    (f64.store offset=17448 (i32.const 0) (f64.sub (local.get $vesselS) (f64.mul (local.get $vTs0) (f64.const 64.0))))
    (i32.const 1))

  ;; Finalizes visibility distance cull, fade, yaw, palettes, and writes 12 floats into OUT_INSTANCES[outIdx].
  ;; Returns 1 if committed, 0 if culled by distance/fade.
  (func (export "packVessel")
    (param $cellIdx i32)
    (param $outIdx i32)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camH f64)
    (param $C f64)
    (param $fadeStart f64)
    (param $maxDist f64)
    (param $maxDistSq f64)
    (param $seedU32 i32)
    (result i32)

    (local $off8 i32)
    (local $off4 i32)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $dist3dSq f64)
    (local $distFade f64)
    (local $orbitDir i32)
    (local $yaw f64)
    (local $hv i32)
    (local $hullBase i32)
    (local $sailIdx i32)
    (local $sailBase i32)
    (local $speedMps f64)
    (local $o i32)

    (local.set $off8 (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $off4 (i32.shl (local.get $cellIdx) (i32.const 2)))
    (local.set $ds
      (call $deltaAlong (local.get $camTs0) (local.get $camS)
        (f64.load offset=17440 (i32.const 0)) (f64.load offset=17448 (i32.const 0)) (local.get $C)))
    (local.set $du (f64.sub (f64.load offset=17432 (i32.const 0)) (local.get $camU)))
    (local.set $dh (f64.neg (local.get $camH)))
    (local.set $dist3dSq
      (f64.add (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (f64.mul (local.get $dh) (local.get $dh))))
    (if (f64.gt (local.get $dist3dSq) (local.get $maxDistSq))
      (then (return (i32.const 0))))

    (local.set $distFade
      (f64.sub (f64.const 1.0)
        (call $smoothstep (local.get $fadeStart) (local.get $maxDist) (f64.sqrt (local.get $dist3dSq)))))
    (if (f64.le (local.get $distFade) (f64.const 0.015))
      (then (return (i32.const 0))))

    (local.set $orbitDir (i32.load8_s offset=16896 (local.get $cellIdx)))
    (local.set $yaw
      (f64.add (f64.load offset=17408 (i32.const 0))
        (select (f64.const 1.5707963267948966) (f64.const -1.5707963267948966) (i32.gt_s (local.get $orbitDir) (i32.const 0)))))

    (local.set $speedMps
      (f64.add (f64.const 4.8)
        (f64.mul
          (call $toUnit
            (call $hashCell (local.get $seedU32) (i32.load offset=14592 (local.get $off4)) (i32.load offset=15616 (local.get $off4)) (i32.const 103)))
          (f64.const 4.4))))

    (local.set $hv (i32.load offset=17472 (i32.const 0)))
    (local.set $hullBase (i32.shl (i32.and (local.get $hv) (i32.const 3)) (i32.const 5)))
    (local.set $sailIdx (i32.and (i32.shr_u (local.get $hv) (i32.const 4)) (i32.const 3)))
    (local.set $sailBase (i32.shl (local.get $sailIdx) (i32.const 5)))

    (local.set $o (i32.mul (local.get $outIdx) (i32.const 48)))
    (f32.store offset=18432 (local.get $o) (f32.demote_f64 (local.get $ds)))
    (f32.store offset=18436 (local.get $o) (f32.demote_f64 (local.get $du)))
    (f32.store offset=18440 (local.get $o) (f32.const 0.0))
    (f32.store offset=18444 (local.get $o)
      (f32.demote_f64 (f64.add (f64.const 0.85) (f64.mul (f64.load offset=17456 (i32.const 0)) (f64.const 0.6)))))

    (f32.store offset=18448 (local.get $o) (f32.demote_f64 (local.get $yaw)))
    (f32.store offset=18452 (local.get $o) (f32.demote_f64 (local.get $distFade)))
    (f32.store offset=18456 (local.get $o) (f32.demote_f64 (f64.min (f64.const 1.0) (f64.div (local.get $speedMps) (f64.const 10.0)))))
    (f32.store offset=18460 (local.get $o) (f32.demote_f64 (f64.load offset=17464 (i32.const 0))))

    (f32.store offset=18464 (local.get $o) (f32.demote_f64 (f64.load offset=0 (local.get $hullBase))))
    (f32.store offset=18468 (local.get $o) (f32.demote_f64 (f64.load offset=8 (local.get $hullBase))))
    (f32.store offset=18472 (local.get $o) (f32.demote_f64 (f64.load offset=16 (local.get $hullBase))))
    (f32.store offset=18476 (local.get $o)
      (f32.demote_f64
        (f64.add
          (f64.add
            (f64.mul (f64.load offset=128 (local.get $sailBase)) (f64.const 0.25))
            (f64.mul (f64.floor (f64.mul (f64.load offset=136 (local.get $sailBase)) (f64.const 100.0))) (f64.const 0.0001)))
          (f64.convert_i32_s (local.get $sailIdx)))))
    (i32.const 1))
)
