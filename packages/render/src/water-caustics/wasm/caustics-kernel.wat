;; Hand-written WebAssembly Text (WAT) Water Caustics shallow-lagoon cell scan, insertion-sort
;; cache builder, and GPU instance packing kernel for @arcward/render (`water-caustics`, #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 B, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async APIs.
;;
;; Memory layout (1 static page = 65,536 bytes):
;;   0     ..  2559 : CELL_S[320] (f64)
;;   2560  ..  5119 : CELL_U[320] (f64)
;;   5120  ..  7679 : CELL_H[320] (f64)
;;   8192  ..  9215 : PATCH_DIST2[128] (f64)
;;   9216  .. 10239 : PATCH_WORLD_S[128] (f64)
;;   10240 .. 11263 : PATCH_WORLD_U[128] (f64)
;;   11264 .. 12287 : PATCH_BED_H[128] (f64)
;;   12288 .. 13311 : PATCH_H[128] (f64)
;;   13312 .. 14335 : PATCH_RADIUS[128] (f64)
;;   14336 .. 15359 : PATCH_PHASE_S[128] (f64)
;;   15360 .. 16383 : PATCH_PHASE_U[128] (f64)
;;   16384 .. 17407 : PATCH_CLARITY[128] (f64)
;;   18432 .. 22527 : OUT_INSTANCES[1024] (f32: 128 patches * 8 floats)

(module
  (memory (export "mem") 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.le (local.get $v) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.ge (local.get $v) (local.get $hi))
      (then (return (local.get $hi))))
    (f64.add (local.get $v) (f64.const 0.0)))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
        (f64.const 0.0)
        (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact 32-bit cell hash matching placement.ts `cellHash` bit-for-bit.
  (func $cellHash (param $ix i32) (param $iz i32) (param $seedLo i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.add
        (i32.add
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iz) (i32.const 668265263)))
        (i32.mul (local.get $seedLo) (i32.const -2048144777))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.div
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 4294967296.0)))

  ;; Exact Option B strip test for sNorm in (-1, 2).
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

  (func $isInOneillWindow (param $worldS f64) (param $circ f64) (param $pairs i32) (param $marginNorm f64) (result i32)
    (local $sNorm f64)
    (local $pairsF f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (local.get $worldS) (local.get $circ)))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (if (call $isStripWindow (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.sub (local.get $sNorm) (local.get $marginNorm)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStripWindow (f64.add (local.get $sNorm) (local.get $marginNorm)) (local.get $pairsF)))

  ;; Exact wrapDeltaS matching placement.ts `floorMod((toS - fromS) + circ * 0.5, circ) - circ * 0.5`
  ;; for toS, fromS in [0, circ).
  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $circ f64) (param $halfC f64) (result f64)
    (local $x f64)
    (local.set $x (f64.add (f64.sub (local.get $toS) (local.get $fromS)) (local.get $halfC)))
    (if (f64.lt (local.get $x) (f64.const 0.0))
      (then
        (local.set $x (f64.add (local.get $x) (local.get $circ)))
        (if (f64.eq (local.get $x) (local.get $circ))
          (then (local.set $x (f64.const 0.0)))))
      (else
        (if (f64.ge (local.get $x) (local.get $circ))
          (then (local.set $x (f64.sub (local.get $x) (local.get $circ)))))))
    (f64.sub (local.get $x) (local.get $halfC)))

  ;; Exact mod-256 wrap (power of 2 -> zero rounding error for all finite f64).
  (func $mod256 (param $x f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (f64.const 256.0))) (f64.const 256.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (f64.const 256.0)))
        (if (f64.eq (local.get $r) (f64.const 256.0))
          (then (local.set $r (f64.const 0.0))))))
    (if (f64.ge (local.get $r) (f64.const 256.0))
      (then (local.set $r (f64.sub (local.get $r) (f64.const 256.0)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  ;; Scaled hypot(a, b) matching IEEE-754 / V8 Math.hypot for moderate finite coordinates.
  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $ratio f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (if (f64.lt (local.get $ax) (local.get $ay))
      (then
        (local.set $ratio (local.get $ax))
        (local.set $ax (local.get $ay))
        (local.set $ay (local.get $ratio))))
    (if (f64.eq (local.get $ax) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $ratio (f64.div (local.get $ay) (local.get $ax)))
    (f64.mul (local.get $ax) (f64.sqrt (f64.add (f64.const 1.0) (f64.mul (local.get $ratio) (local.get $ratio))))))

  ;; Scans 17x17 cells (`du = -8..8, ds = -8..8`), computes deterministic jittered coordinates
  ;; (exact i64 Great-Ringworld wrap -> i32 hash parity), filters O'Neill Option B windows,
  ;; and writes candidate coordinates into CELL_S / CELL_U.
  (func (export "prepareCells")
    (param $cellSF f64)
    (param $cellUF f64)
    (param $totalCellsSF f64)
    (param $circ f64)
    (param $maxU f64)
    (param $seedLo i32)
    (param $pairs i32)
    (param $marginNorm f64)
    (result i32)

    (local $cellS i64)
    (local $cellU i64)
    (local $totalCellsS i64)
    (local $du i32)
    (local $ds i32)
    (local $cu i64)
    (local $cuI i32)
    (local $cs i64)
    (local $csI i32)
    (local $baseU f64)
    (local $jS f64)
    (local $jU f64)
    (local $worldS f64)
    (local $worldU f64)
    (local $count i32)
    (local $off8 i32)

    (local.set $cellS (i64.trunc_f64_s (local.get $cellSF)))
    (local.set $cellU (i64.trunc_f64_s (local.get $cellUF)))
    (local.set $totalCellsS (i64.trunc_f64_s (local.get $totalCellsSF)))
    (local.set $count (i32.const 0))

    (local.set $du (i32.const -8))
    (block $duDone
      (loop $duLp
        (br_if $duDone (i32.gt_s (local.get $du) (i32.const 8)))
        (local.set $cu (i64.add (local.get $cellU) (i64.extend_i32_s (local.get $du))))
        (local.set $cuI (i32.wrap_i64 (local.get $cu)))
        (local.set $baseU
          (f64.mul (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.5)) (f64.const 24.0)))
        (if (f64.le (f64.abs (local.get $baseU)) (local.get $maxU))
          (then
            (local.set $ds (i32.const -8))
            (block $dsDone
              (loop $dsLp
                (br_if $dsDone (i32.gt_s (local.get $ds) (i32.const 8)))
                (local.set $cs
                  (i64.rem_s
                    (i64.add
                      (i64.rem_s
                        (i64.add (local.get $cellS) (i64.extend_i32_s (local.get $ds)))
                        (local.get $totalCellsS))
                      (local.get $totalCellsS))
                    (local.get $totalCellsS)))
                (local.set $csI (i32.wrap_i64 (local.get $cs)))

                (local.set $jS
                  (f64.mul
                    (f64.sub
                      (call $cellHash (local.get $csI) (local.get $cuI) (i32.xor (local.get $seedLo) (i32.const 324508639)))
                      (f64.const 0.5))
                    (f64.mul (f64.const 24.0) (f64.const 0.4))))
                (local.set $jU
                  (f64.mul
                    (f64.sub
                      (call $cellHash (local.get $csI) (local.get $cuI) (i32.xor (local.get $seedLo) (i32.const 610839776)))
                      (f64.const 0.5))
                    (f64.mul (f64.const 24.0) (f64.const 0.4))))

                (local.set $worldS
                  (f64.add
                    (f64.mul (f64.add (f64.convert_i64_s (local.get $cs)) (f64.const 0.5)) (f64.const 24.0))
                    (local.get $jS)))
                (if (f64.lt (local.get $worldS) (f64.const 0.0))
                  (then
                    (local.set $worldS (f64.add (local.get $worldS) (local.get $circ)))
                    (if (f64.eq (local.get $worldS) (local.get $circ))
                      (then (local.set $worldS (f64.const 0.0)))))
                  (else
                    (if (f64.ge (local.get $worldS) (local.get $circ))
                      (then (local.set $worldS (f64.sub (local.get $worldS) (local.get $circ)))))))

                (local.set $worldU
                  (call $clamp (f64.add (local.get $baseU) (local.get $jU)) (f64.neg (local.get $maxU)) (local.get $maxU)))

                (if (i32.eqz (call $isInOneillWindow (local.get $worldS) (local.get $circ) (local.get $pairs) (local.get $marginNorm)))
                  (then
                    (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
                    (f64.store offset=0 (local.get $off8) (local.get $worldS))
                    (f64.store offset=2560 (local.get $off8) (local.get $worldU))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))))

                (local.set $ds (i32.add (local.get $ds) (i32.const 1)))
                (br $dsLp)))))
        (local.set $du (i32.add (local.get $du) (i32.const 1)))
        (br $duLp)))
    (local.get $count))

  ;; Filters probed cells to shallow seabed [-10, -0.3] m within 192 m and maintains the
  ;; nearest 128 patches via insertion sort into PATCH_*. Returns patchCount.
  (func (export "buildPatches")
    (param $candCount i32)
    (param $camS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)

    (local $i i32)
    (local $count i32)
    (local $insertIdx i32)
    (local $dst8 i32)
    (local $src8 i32)
    (local $off8 i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $bedH f64)
    (local $halfC f64)
    (local $relS f64)
    (local $relU f64)
    (local $d2 f64)
    (local $maxD2 f64)
    (local $depthM f64)
    (local $clarity f64)

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $maxD2 (f64.const 36864.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))

    (block $cellDone
      (loop $cellLp
        (br_if $cellDone (i32.ge_s (local.get $i) (local.get $candCount)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $bedH (f64.load offset=5120 (local.get $off8)))

        (if (i32.and (f64.le (local.get $bedH) (f64.const -0.3)) (f64.ge (local.get $bedH) (f64.const -10.0)))
          (then
            (local.set $worldS (f64.load offset=0 (local.get $off8)))
            (local.set $worldU (f64.load offset=2560 (local.get $off8)))
            (local.set $relS (call $wrapDeltaS (local.get $camS) (local.get $worldS) (local.get $circ) (local.get $halfC)))
            (local.set $relU (f64.sub (local.get $worldU) (local.get $camU)))
            (local.set $d2
              (f64.add (f64.mul (local.get $relS) (local.get $relS)) (f64.mul (local.get $relU) (local.get $relU))))
            (if (f64.le (local.get $d2) (local.get $maxD2))
              (then
                (local.set $insertIdx (local.get $count))
                (if (i32.ge_s (local.get $count) (i32.const 128))
                  (then
                    (if (f64.ge (local.get $d2) (f64.load offset=8192 (i32.const 1016)))
                      (then (local.set $insertIdx (i32.const -1)))
                      (else (local.set $insertIdx (i32.const 127)))))
                  (else
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))))

                (if (i32.ge_s (local.get $insertIdx) (i32.const 0))
                  (then
                    (block $shiftDone
                      (loop $shiftLp
                        (br_if $shiftDone (i32.le_s (local.get $insertIdx) (i32.const 0)))
                        (local.set $src8 (i32.shl (i32.sub (local.get $insertIdx) (i32.const 1)) (i32.const 3)))
                        (br_if $shiftDone (f64.ge (local.get $d2) (f64.load offset=8192 (local.get $src8))))
                        (local.set $dst8 (i32.shl (local.get $insertIdx) (i32.const 3)))
                        (f64.store offset=8192 (local.get $dst8) (f64.load offset=8192 (local.get $src8)))
                        (f64.store offset=9216 (local.get $dst8) (f64.load offset=9216 (local.get $src8)))
                        (f64.store offset=10240 (local.get $dst8) (f64.load offset=10240 (local.get $src8)))
                        (f64.store offset=11264 (local.get $dst8) (f64.load offset=11264 (local.get $src8)))
                        (f64.store offset=12288 (local.get $dst8) (f64.load offset=12288 (local.get $src8)))
                        (f64.store offset=13312 (local.get $dst8) (f64.load offset=13312 (local.get $src8)))
                        (f64.store offset=14336 (local.get $dst8) (f64.load offset=14336 (local.get $src8)))
                        (f64.store offset=15360 (local.get $dst8) (f64.load offset=15360 (local.get $src8)))
                        (f64.store offset=16384 (local.get $dst8) (f64.load offset=16384 (local.get $src8)))
                        (local.set $insertIdx (i32.sub (local.get $insertIdx) (i32.const 1)))
                        (br $shiftLp)))

                    (local.set $dst8 (i32.shl (local.get $insertIdx) (i32.const 3)))
                    (local.set $depthM (f64.neg (local.get $bedH)))
                    (local.set $clarity
                      (f64.mul
                        (call $smoothstep (f64.const 0.25) (f64.const 1.05) (local.get $depthM))
                        (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 5.5) (f64.const 10.1) (local.get $depthM)))))
                    (f64.store offset=8192 (local.get $dst8) (local.get $d2))
                    (f64.store offset=9216 (local.get $dst8) (local.get $worldS))
                    (f64.store offset=10240 (local.get $dst8) (local.get $worldU))
                    (f64.store offset=11264 (local.get $dst8) (local.get $bedH))
                    (f64.store offset=12288 (local.get $dst8) (f64.min (f64.const -0.05) (f64.add (local.get $bedH) (f64.const 0.08))))
                    (f64.store offset=13312 (local.get $dst8) (f64.const 16.5))
                    (f64.store offset=14336 (local.get $dst8) (call $mod256 (local.get $worldS)))
                    (f64.store offset=15360 (local.get $dst8) (call $mod256 (local.get $worldU)))
                    (f64.store offset=16384 (local.get $dst8) (local.get $clarity))))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cellLp)))
    (local.get $count))

  ;; Packs visible shallow-lagoon patches (8 f32 floats each) directly into OUT_INSTANCES.
  (func (export "packInstances")
    (param $patchCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)

    (local $i i32)
    (local $visible i32)
    (local $off8 i32)
    (local $outBase i32)
    (local $halfC f64)
    (local $clarity f64)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $distFade f64)
    (local $bedH f64)

    (local.set $halfC (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))

    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $patchCount)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $clarity (f64.load offset=16384 (local.get $off8)))
        (if (f64.gt (local.get $clarity) (f64.const 0.01))
          (then
            (local.set $ds
              (call $wrapDeltaS (local.get $wrappedCamS) (f64.load offset=9216 (local.get $off8)) (local.get $circ) (local.get $halfC)))
            (local.set $du (f64.sub (f64.load offset=10240 (local.get $off8)) (local.get $camU)))
            (local.set $dist (call $hypot2 (local.get $ds) (local.get $du)))
            (local.set $distFade
              (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 130.56) (f64.const 192.0) (local.get $dist))))
            (if (f64.gt (local.get $distFade) (f64.const 0.01))
              (then
                (local.set $outBase (i32.shl (local.get $visible) (i32.const 5)))
                (local.set $bedH (f64.load offset=11264 (local.get $off8)))
                (f32.store offset=18432 (local.get $outBase) (f32.demote_f64 (local.get $ds)))
                (f32.store offset=18436 (local.get $outBase) (f32.demote_f64 (local.get $du)))
                (f32.store offset=18440 (local.get $outBase) (f32.demote_f64 (f64.load offset=12288 (local.get $off8))))
                (f32.store offset=18444 (local.get $outBase) (f32.demote_f64 (f64.load offset=13312 (local.get $off8))))
                (f32.store offset=18448 (local.get $outBase) (f32.demote_f64 (f64.load offset=14336 (local.get $off8))))
                (f32.store offset=18452 (local.get $outBase) (f32.demote_f64 (f64.load offset=15360 (local.get $off8))))
                (f32.store offset=18456 (local.get $outBase) (f32.demote_f64 (f64.max (f64.const 0.3) (f64.neg (local.get $bedH)))))
                (f32.store offset=18460 (local.get $outBase) (f32.demote_f64 (f64.mul (local.get $clarity) (local.get $distFade))))
                (local.set $visible (i32.add (local.get $visible) (i32.const 1)))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $visible))
)
