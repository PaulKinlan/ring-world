;; Hand-written, zero-import WebAssembly kernel for @arcward/worldgen outer-hull underside
;; surface evaluation (`packages/worldgen/src/hull/`, Design 60, issue #5291).
;;
;; Strictly <= 4,096 bytes with zero external WASM imports so `new WebAssembly.Module(bytes)`
;; compiles synchronously on browser main threads, Web Workers, and Node.
;; Bit-exact 0-ULP parity with `evalCoreHullSurfaceInto` + `applyHatchCollarOverlay` +
;; finite-difference outward normals in `cells.ts` and `surface.ts`.
;;
;; Linear memory layout (bounded 1..2 pages = 64..128 KiB):
;;   0..159:     Ring + hatch config header (written by runtime.ts)
;;     f64[0]  (0):   tilesAround0
;;     f64[1]  (8):   invTilesAround0
;;     f64[2]  (16):  circumferenceM (C)
;;     f64[3]  (24):  halfWidthM
;;     f64[4]  (32):  datumM
;;     f64[5]  (40):  primaryRibPeriodS
;;     f64[6]  (48):  secondaryRibPeriodS
;;     f64[7]  (56):  platePeriodS
;;     f64[8]  (64):  patchPeriodS
;;     f64[9]  (72):  scarPeriodS
;;     f64[10] (80):  radiatorPeriodS
;;     f64[11] (88):  spillPeriodS
;;     f64[12] (96):  hatchSNorm
;;     f64[13] (104): hatchU
;;     i32[32] (128): optionBPairs (0..12)
;;     i32[33] (132): plateSeed
;;     i32[34] (136): patchSeed       (= 104 + (64 >> 1))
;;     i32[35] (140): scarSeed        (= 104 + (72 >> 1))
;;     i32[36] (144): radiatorSeed    (= 104 + (80 >> 1))
;;     i32[37] (148): spillSeed       (= 104 + (88 >> 1))
;;     i32[38] (152): hasHatch (0 or 1)
;;   160..231:   Scratch output record for finite-difference +stepS / +stepU probes (SCRATCH_OUT = 160)
;;   256..335:   Primary output HullSurfaceSample (OUT_BASE = 256)
;;     +0  (f64): reliefM
;;     +8  (f64): heightM
;;     +16 (f64): normalS
;;     +24 (f64): normalU
;;     +32 (f64): normalH
;;     +40 (f64): roughness
;;     +48 (f64): grip
;;     +56 (f64): emissive
;;     +64 (i32): materialId (0..8)
;;     +68 (i32): featureKindId (-1..6)
;;   384..423:   Spill-pipe sea-cache miss descriptor & $sNormToTS scratch (MISS_BASE = 384)
;;     f64[48] (384): wCx
;;     f64[49] (392): cu
;;     f64[50] (400): ts0
;;     f64[51] (408): s
;;     f64[52] (416): centerU
;;   512..2047:  64-entry direct-mapped spill-pipe sea cache (managed by runtime.ts on miss/reset;
;;               24 bytes/slot: cx f64 @ +0, cu f64 @ +8, state i32 @ +16: 0=empty, 1=dry, 2=sea)

(module
  (memory (export "mem") 1 2)

  ;; Shared immutable constants used >= 3 times (2-byte global.get vs 9-byte f64.const).
  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $C64 f64 (f64.const 64.0))
  (global $INV2_32 f64 (f64.const 2.3283064365386963e-10)) ;; 2^-32 exact
  (global $P002 f64 (f64.const 0.02))
  (global $P018 f64 (f64.const 0.18))
  (global $P028 f64 (f64.const 0.28))
  (global $P035 f64 (f64.const 0.35))
  (global $P042 f64 (f64.const 0.42))
  (global $P044 f64 (f64.const 0.44))
  (global $P055 f64 (f64.const 0.55))
  (global $P08 f64 (f64.const 0.8))
  (global $P032 f64 (f64.const 0.32))
  (global $P048 f64 (f64.const 0.48))
  (global $P086 f64 (f64.const 0.86))
  (global $P145 f64 (f64.const 1.45))

  ;; Scratch globals for current probe & cell gate outputs.
  (global $qSNorm (mut f64) (f64.const 0.0))
  (global $qU (mut f64) (f64.const 0.0))
  (global $qC (mut f64) (f64.const 0.0))
  (global $cSNorm (mut f64) (f64.const 0.0))
  (global $cU (mut f64) (f64.const 0.0))
  (global $cDim (mut i32) (i32.const 0))
  (global $ribA (mut f64) (f64.const 0.0))
  (global $ribB (mut f64) (f64.const 0.0))

  (func $setMat (param $out i32) (param $m i32) (param $r f64) (param $g f64) (param $e f64) (param $f i32)
    (f64.store offset=40 (local.get $out) (local.get $r))
    (f64.store offset=48 (local.get $out) (local.get $g))
    (f64.store offset=56 (local.get $out) (local.get $e))
    (i32.store offset=64 (local.get $out) (local.get $m))
    (i32.store offset=68 (local.get $out) (local.get $f)))

  (func $fmod1 (param $a f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.trunc (local.get $a))))
    (if (f64.eq (local.get $r) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.lt (local.get $r) (global.get $Z))
      (then
        (local.set $r (f64.add (local.get $r) (global.get $ONE)))
        (if (f64.ge (local.get $r) (global.get $ONE)) (then (return (global.get $Z))))))
    (local.get $r))

  (func $fmodPos (param $a f64) (param $n f64) (result f64)
    (if (i32.and (f64.ge (local.get $a) (global.get $Z)) (f64.lt (local.get $a) (local.get $n)))
      (then
        (if (f64.eq (local.get $a) (global.get $Z)) (then (return (global.get $Z))))
        (return (local.get $a))))
    (local.set $a
      (f64.sub (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.eq (local.get $a) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.lt (local.get $a) (global.get $Z))
      (then
        (local.set $a (f64.add (local.get $a) (local.get $n)))
        (if (f64.ge (local.get $a) (local.get $n)) (then (return (global.get $Z))))))
    (local.get $a))

  (func $clamp01 (param $x f64) (result f64)
    (if (f64.lt (local.get $x) (global.get $Z)) (then (return (global.get $Z))))
    (if (f64.gt (local.get $x) (global.get $ONE)) (then (return (global.get $ONE))))
    (local.get $x))

  (func $smooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.convert_i32_s (i32.const 3)) (f64.add (local.get $t) (local.get $t)))))

  (func $invSmooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64.sub (global.get $ONE) (call $smooth (local.get $e0) (local.get $e1) (local.get $x))))

  (func $triDist (param $frac f64) (param $pitch f64) (result f64)
    (f64.mul (f64.min (local.get $frac) (f64.sub (global.get $ONE) (local.get $frac))) (local.get $pitch)))

  ;; Shared orthogonal rib pair evaluator (primary 512 m & secondary 64 m).
  (func $ribPair (param $period f64) (param $spacingU f64) (param $e0 f64) (param $e1 f64) (result f64)
    (local $p f64)
    (local.set $p (f64.mul (global.get $qSNorm) (local.get $period)))
    (global.set $ribA
      (call $invSmooth (local.get $e0) (local.get $e1)
        (call $triDist (f64.sub (local.get $p) (f64.floor (local.get $p))) (f64.div (global.get $qC) (local.get $period)))))
    (global.set $ribB
      (call $invSmooth (local.get $e0) (local.get $e1)
        (call $triDist (call $fmod1 (f64.div (global.get $qU) (local.get $spacingU))) (local.get $spacingU))))
    (f64.max (global.get $ribA) (global.get $ribB)))

  (func $hypot (param $a f64) (param $b f64) (result f64)
    (local $v v128)
    (local.set $v (f64x2.replace_lane 1 (f64x2.splat (local.get $a)) (local.get $b)))
    (local.set $v (f64x2.mul (local.get $v) (local.get $v)))
    (f64.sqrt (f64.add (f64x2.extract_lane 0 (local.get $v)) (f64x2.extract_lane 1 (local.get $v)))))

  (func $u8Lerp (param $h i32) (param $shift i32) (param $base f64) (param $span f64) (result f64)
    (f64.add (local.get $base)
      (f64.mul
        (f64.div (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (local.get $shift)) (i32.const 255)))
          (f64.convert_i32_s (i32.const 255)))
        (local.get $span))))

  (func $u16Frac (param $h i32) (param $shift i32) (result f64)
    (f64.div (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (local.get $shift)) (i32.const 65535)))
      (f64.convert_i32_s (i32.const 65535))))

  (func $hash2 (param $seed i32) (param $ix f64) (param $iu f64) (param $salt i32) (result i32)
    (local $ixHi i32)
    (local $h i32)
    (local.set $ixHi
      (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (f64.mul (local.get $ix) (global.get $INV2_32))))))
    (local.set $h (i32.xor (local.get $seed) (local.get $salt)))
    (if (local.get $ixHi)
      (then (local.set $h (i32.xor (local.get $h) (i32.mul (local.get $ixHi) (i32.const 0x9e3779b1))))))
    (local.set $h
      (i32.xor
        (i32.xor (local.get $h) (i32.mul (i32.wrap_i64 (i64.trunc_f64_s (local.get $ix))) (i32.const 0x85ebca77)))
        (i32.mul (i32.wrap_i64 (i64.trunc_f64_s (local.get $iu))) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $wrappedDelta (param $a f64) (result f64)
    (local $d f64)
    (local.set $d (f64.sub (global.get $qSNorm) (local.get $a)))
    (if (f64.gt (local.get $d) (global.get $HALF))
      (then (local.set $d (f64.sub (local.get $d) (global.get $ONE))))
      (else
        (if (f64.lt (local.get $d) (f64.neg (global.get $HALF)))
          (then (local.set $d (f64.add (local.get $d) (global.get $ONE)))))))
    (f64.mul (local.get $d) (global.get $qC)))

  (func $rectMask (param $ds f64) (param $du f64) (param $halfS f64) (param $halfU f64) (param $feather f64) (result f64)
    (f64.mul
      (call $invSmooth (f64.sub (local.get $halfS) (local.get $feather)) (local.get $halfS) (local.get $ds))
      (call $invSmooth (f64.sub (local.get $halfU) (local.get $feather)) (local.get $halfU) (local.get $du))))

  ;; Writes (ts0, s) into memory[400], memory[408] (MISS_BASE + 16, +24).
  (func $sNormToTS (param $sNorm f64)
    (local $tiles f64)
    (local $tileF f64)
    (local $ts0 f64)
    (local $s f64)
    (local.set $tiles (f64.load (i32.const 0)))
    (local.set $tileF (f64.mul (call $fmod1 (local.get $sNorm)) (local.get $tiles)))
    (local.set $ts0 (f64.floor (local.get $tileF)))
    (local.set $s (f64.mul (f64.sub (local.get $tileF) (local.get $ts0)) (global.get $C64)))
    (if (i32.or (f64.lt (local.get $ts0) (global.get $Z)) (f64.ge (local.get $ts0) (local.get $tiles)))
      (then (local.set $ts0 (call $fmodPos (local.get $ts0) (local.get $tiles)))))
    (if (f64.lt (local.get $s) (global.get $Z)) (then (local.set $s (global.get $Z))))
    (if (f64.ge (local.get $s) (global.get $C64))
      (then
        (local.set $s (global.get $Z))
        (local.set $ts0 (f64.add (local.get $ts0) (global.get $ONE)))
        (if (f64.ge (local.get $ts0) (local.get $tiles)) (then (local.set $ts0 (global.get $Z))))))
    (f64.store (i32.const 400) (local.get $ts0))
    (f64.store (i32.const 408) (local.get $s)))

  (func $checkWinU (param $u f64) (param $pairs f64) (result i32)
    (f64.ge (call $fmod1 (f64.mul (call $fmod1 (local.get $u)) (local.get $pairs))) (global.get $HALF)))

  (func $isOneillWindow (param $ts0 f64) (param $s f64) (param $margin f64) (result i32)
    (local $pairsI i32)
    (local $pairs f64)
    (local $C f64)
    (local $sNorm f64)
    (local $m f64)
    (local.set $pairsI (i32.load (i32.const 128)))
    (if (i32.le_s (local.get $pairsI) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairs (f64.convert_i32_s (local.get $pairsI)))
    (local.set $C (global.get $qC))
    (local.set $sNorm
      (call $fmod1
        (f64.div
          (call $fmodPos (f64.add (f64.mul (local.get $ts0) (global.get $C64)) (local.get $s)) (local.get $C))
          (local.get $C))))
    (if (f64.le (local.get $margin) (global.get $Z))
      (then (return (call $checkWinU (local.get $sNorm) (local.get $pairs)))))
    (local.set $m (f64.min (f64.const 0.2) (local.get $margin)))
    (i32.or
      (call $checkWinU (local.get $sNorm) (local.get $pairs))
      (i32.or
        (call $checkWinU (f64.sub (local.get $sNorm) (local.get $m)) (local.get $pairs))
        (call $checkWinU (f64.add (local.get $sNorm) (local.get $m)) (local.get $pairs)))))

  ;; Shared periodic cell gate for patch / radiator / spill-pipe / scar cells.
  ;; seedOff = 104 + (periodOff >> 1); saltPos = saltProb + 17; saltDim = saltProb + 34.
  ;; Writes (wCx, cu) to memory[384..399] (MISS_BASE) and sets $cSNorm, $cU, $cDim.
  (func $evalCellGate
    (param $periodOff i32) (param $cellM i32)
    (param $maxFrac f64) (param $saltProb i32) (param $prob f64)
    (param $base f64) (param $span f64) (param $margin f64)
    (result i32)
    (local $period f64)
    (local $cellF f64)
    (local $seed i32)
    (local $wCx f64)
    (local $cu f64)
    (local $limitU f64)
    (local $hPos i32)
    (local $cSNorm f64)
    (local $cU f64)
    (local.set $period (f64.load (local.get $periodOff)))
    (local.set $cellF (f64.convert_i32_s (local.get $cellM)))
    (local.set $seed (i32.load offset=104 (i32.shr_u (local.get $periodOff) (i32.const 1))))
    (local.set $wCx (call $fmodPos (f64.floor (f64.mul (global.get $qSNorm) (local.get $period))) (local.get $period)))
    (local.set $cu (f64.floor (f64.div (global.get $qU) (local.get $cellF))))
    (local.set $limitU (f64.mul (f64.load (i32.const 24)) (local.get $maxFrac)))
    (if (f64.gt (f64.abs (f64.mul (f64.add (local.get $cu) (global.get $HALF)) (local.get $cellF))) (local.get $limitU))
      (then (return (i32.const 0))))
    (if (f64.ge (f64.mul (f64.convert_i32_u (call $hash2 (local.get $seed) (local.get $wCx) (local.get $cu) (local.get $saltProb))) (global.get $INV2_32)) (local.get $prob))
      (then (return (i32.const 0))))
    (local.set $hPos (call $hash2 (local.get $seed) (local.get $wCx) (local.get $cu) (i32.add (local.get $saltProb) (i32.const 17))))
    (local.set $cSNorm
      (call $fmod1
        (f64.div
          (f64.add (local.get $wCx) (f64.add (local.get $base) (f64.mul (local.get $span) (call $u16Frac (local.get $hPos) (i32.const 0)))))
          (local.get $period))))
    (local.set $cU
      (f64.mul
        (f64.add (local.get $cu) (f64.add (local.get $base) (f64.mul (local.get $span) (call $u16Frac (local.get $hPos) (i32.const 16)))))
        (local.get $cellF)))
    (if (f64.gt (f64.abs (local.get $cU)) (local.get $limitU)) (then (return (i32.const 0))))
    (if (i32.gt_s (i32.load (i32.const 128)) (i32.const 0))
      (then
        (call $sNormToTS (local.get $cSNorm))
        (if (call $isOneillWindow (f64.load (i32.const 400)) (f64.load (i32.const 408)) (local.get $margin))
          (then (return (i32.const 0))))))
    (f64.store (i32.const 384) (local.get $wCx))
    (f64.store (i32.const 392) (local.get $cu))
    (global.set $cSNorm (local.get $cSNorm))
    (global.set $cU (local.get $cU))
    (global.set $cDim (call $hash2 (local.get $seed) (local.get $wCx) (local.get $cu) (i32.add (local.get $saltProb) (i32.const 34))))
    (i32.const 1))

  ;; Evaluates core hull surface + optional hatch collar overlay at (nTs0, nS, sNorm, u, detail),
  ;; writing output fields to $out (256 for center, 160 for finite-difference probes).
  (func $evalScalar
    (param $nTs0 f64) (param $nS f64) (param $sNorm f64) (param $u f64)
    (param $detail i32) (param $out i32)
    (result i32)

    (local $C f64)
    (local $reliefM f64)
    (local $period f64)
    (local $f0 f64)
    (local $f1 f64)
    (local $f2 f64)
    (local $f3 f64)
    (local $f4 f64)
    (local $f5 f64)
    (local $f6 f64)
    (local $h0 i32)
    (local $ptr i32)
    (local $state i32)
    (local $vf v128)

    (local.set $C (f64.load (i32.const 16)))
    (global.set $qC (local.get $C))
    (global.set $qSNorm (local.get $sNorm))
    (global.set $qU (local.get $u))

    ;; 0. O'Neill Option B glass window strips.
    (if (call $isOneillWindow (local.get $nTs0) (local.get $nS) (global.get $Z))
      (then
        (local.set $period (f64.load (i32.const 48)))
        (local.set $h0
          (i32.or
            (f64.lt (call $triDist (call $fmod1 (f64.mul (local.get $sNorm) (local.get $period))) (f64.div (local.get $C) (local.get $period))) (f64.const 2.4))
            (f64.lt (call $triDist (call $fmod1 (f64.div (local.get $u) (global.get $C64))) (global.get $C64)) (f64.const 2.4))))
        (local.set $reliefM (select (f64.const 0.65) (f64.const -1.8) (local.get $h0)))
        (call $setMat (local.get $out) (i32.const 8)
          (select (global.get $P042) (f64.const 0.14) (local.get $h0))
          (select (f64.const 0.92) (f64.const 0.72) (local.get $h0))
          (global.get $Z) (i32.const -1)))
      (else
        (local.set $reliefM (global.get $Z))
        (call $setMat (local.get $out) (i32.const 0) (f64.const 0.62) (global.get $ONE) (global.get $Z) (i32.const -1))

        ;; 1. Modular 32 m deck plates & panel seams (detail >= 1).
        (if (i32.ge_s (local.get $detail) (i32.const 1))
          (then
            (local.set $period (f64.load (i32.const 56)))
            (local.set $f0 (f64.mul (local.get $sNorm) (local.get $period)))
            (local.set $f1 (f64.floor (local.get $f0)))
            (local.set $f2 (f64.div (local.get $u) (f64.convert_i32_s (i32.const 32))))
            (local.set $f3 (f64.floor (local.get $f2)))
            (local.set $h0
              (call $hash2 (i32.load (i32.const 132)) (call $fmodPos (local.get $f1) (local.get $period)) (local.get $f3) (i32.const 0x05)))
            (local.set $f4
              (f64.min
                (call $triDist (f64.sub (local.get $f0) (local.get $f1)) (f64.div (local.get $C) (local.get $period)))
                (call $triDist (f64.sub (local.get $f2) (local.get $f3)) (f64.convert_i32_s (i32.const 32)))))
            (local.set $reliefM
              (f64.add (local.get $reliefM)
                (f64.sub
                  (f64.mul (f64.sub (f64.mul (f64.convert_i32_u (local.get $h0)) (global.get $INV2_32)) (global.get $HALF)) (global.get $P018))
                  (f64.mul (call $invSmooth (global.get $P018) (f64.promote_f32 (f32.const 0.75)) (local.get $f4)) (f64.const 0.12)))))
            (f64.store offset=40 (local.get $out) (call $u8Lerp (local.get $h0) (i32.const 0) (f64.const 0.56) (f64.const 0.16)))))

        ;; 2. Primary structural girders (512 m orthogonal lattice).
        (local.set $f3
          (call $ribPair (f64.load (i32.const 40)) (f64.convert_i32_s (i32.const 512))
            (f64.promote_f32 (f32.const 4.5)) (f64.promote_f32 (f32.const 11.5))))
        (if (f64.gt (local.get $f3) (f64.const 0.001))
          (then
            (local.set $reliefM
              (f64.add (local.get $reliefM)
                (f64.add (f64.mul (local.get $f3) (f64.const 3.1))
                  (f64.mul (f64.mul (global.get $ribA) (global.get $ribB)) (f64.const 1.1)))))
            (if (f64.gt (local.get $f3) (global.get $P035))
              (then
                (call $setMat (local.get $out) (i32.const 1) (global.get $P044) (global.get $ONE)
                  (f64.load offset=56 (local.get $out))
                  (select (i32.const 6) (i32.load offset=68 (local.get $out))
                    (i64x2.all_true
                      (f64x2.gt
                        (f64x2.replace_lane 1 (f64x2.splat (global.get $ribA)) (global.get $ribB))
                        (f64x2.splat (f64.const 0.7))))))))))

        ;; 3. Secondary cross-ribs (64 m spacing, detail >= 1).
        (if (i32.ge_s (local.get $detail) (i32.const 1))
          (then
            (local.set $f1
              (call $ribPair (f64.load (i32.const 48)) (global.get $C64) (f64.const 1.2) (f64.const 3.2)))
            (if (f64.gt (local.get $f1) (f64.const 0.001))
              (then
                (local.set $reliefM (f64.add (local.get $reliefM) (f64.mul (local.get $f1) (f64.const 0.82))))
                (if (i32.and (f64.gt (local.get $f1) (global.get $P055)) (i32.eqz (i32.load offset=64 (local.get $out))))
                  (then
                    (call $setMat (local.get $out) (i32.const 1) (global.get $P048) (global.get $ONE)
                      (f64.load offset=56 (local.get $out)) (i32.load offset=68 (local.get $out)))))))))

        ;; 4. Bolted repair patch bays (512 m cell, detail >= 1).
        (if (i32.ge_s (local.get $detail) (i32.const 1))
          (then
            (if (call $evalCellGate (i32.const 64) (i32.const 512)
                  (f64.const 0.84) (i32.const 0xa1) (global.get $P032)
                  (global.get $P028) (global.get $P044) (f64.const 0.015))
              (then
                (local.set $h0 (global.get $cDim))
                (local.set $f0
                  (f64.min (f64.mul (f64.div (local.get $C) (f64.load (i32.const 64))) (f64.const 0.2))
                    (call $u8Lerp (local.get $h0) (i32.const 0) (f64.convert_i32_s (i32.const 22)) (f64.convert_i32_s (i32.const 42)))))
                (local.set $f1
                  (f64.min (f64.const 102.4)
                    (call $u8Lerp (local.get $h0) (i32.const 8) (f64.convert_i32_s (i32.const 18)) (f64.convert_i32_s (i32.const 38)))))
                (local.set $f2
                  (call $rectMask
                    (f64.abs (call $wrappedDelta (global.get $cSNorm)))
                    (f64.abs (f64.sub (local.get $u) (global.get $cU)))
                    (local.get $f0) (local.get $f1) (f64.promote_f32 (f32.const 2.5))))
                (if (f64.gt (local.get $f2) (f64.const 0.01))
                  (then
                    (local.set $reliefM
                      (f64.add (local.get $reliefM)
                        (f64.mul (local.get $f2) (call $u8Lerp (local.get $h0) (i32.const 16) (f64.const 0.24) (f64.const 0.36)))))
                    (if (i32.and (f64.gt (local.get $f2) (f64.const 0.4)) (i32.eqz (i32.load offset=64 (local.get $out))))
                      (then
                        (call $setMat (local.get $out) (i32.const 2) (f64.const 0.52) (f64.const 0.95)
                          (f64.load offset=56 (local.get $out)) (i32.const 5))))))))))

        ;; 5. Thermal radiator fields (1,024 m cell).
        (if (call $evalCellGate (i32.const 80) (i32.const 1024)
              (global.get $P08) (i32.const 0x41) (global.get $P028)
              (f64.const 0.3) (f64.const 0.4) (global.get $P002))
          (then
            (local.set $h0 (global.get $cDim))
            (local.set $f0
              (f64.min (f64.min (f64.convert_i32_s (i32.const 130)) (f64.mul (f64.div (local.get $C) (f64.load (i32.const 80))) (f64.const 0.22)))
                (call $u8Lerp (local.get $h0) (i32.const 0) (f64.convert_i32_s (i32.const 38)) (f64.convert_i32_s (i32.const 92)))))
            (local.set $f1
              (f64.min (f64.convert_i32_s (i32.const 96))
                (call $u8Lerp (local.get $h0) (i32.const 8) (f64.convert_i32_s (i32.const 24)) (f64.convert_i32_s (i32.const 68)))))
            (local.set $f2 (call $u8Lerp (local.get $h0) (i32.const 16) (global.get $P042) (global.get $P048)))
            (local.set $f3 (f64.abs (f64.sub (local.get $u) (global.get $cU))))
            (local.set $f4
              (call $rectMask (f64.abs (call $wrappedDelta (global.get $cSNorm))) (local.get $f3)
                (local.get $f0) (local.get $f1) (f64.convert_i32_s (i32.const 4))))
            (if (f64.gt (local.get $f4) (f64.const 0.01))
              (then
                (local.set $f5 (f64.const -0.65))
                (local.set $f6 (f64.mul (local.get $f2) (global.get $P055)))
                (if (i32.ge_s (local.get $detail) (i32.const 2))
                  (then
                    (local.set $f0
                      (call $invSmooth (global.get $P018) (global.get $P042)
                        (f64.abs (f64.sub (call $fmod1 (f64.div (local.get $f3) (f64.convert_i32_s (i32.const 4)))) (global.get $HALF)))))
                    (local.set $f5 (f64.add (local.get $f5) (f64.mul (local.get $f0) (global.get $P145))))
                    (local.set $f6 (f64.mul (local.get $f2) (f64.add (global.get $P035) (f64.mul (f64.const 0.65) (local.get $f0)))))))
                (local.set $reliefM
                  (f64.add
                    (f64.mul (local.get $reliefM) (f64.sub (global.get $ONE) (f64.mul (local.get $f4) (f64.const 0.85))))
                    (f64.mul (local.get $f5) (local.get $f4))))
                (if (f64.gt (local.get $f4) (global.get $P035))
                  (then
                    (call $setMat (local.get $out) (i32.const 4) (f64.const 0.36) (f64.promote_f32 (f32.const 0.75))
                      (call $clamp01 (f64.mul (local.get $f6) (local.get $f4))) (i32.const 2))))))))

        ;; 6. Sea spill-pipe pressure-relief vent manifolds (1,024 m cell, detail >= 1).
        (if (i32.ge_s (local.get $detail) (i32.const 1))
          (then
            (if (call $evalCellGate (i32.const 88) (i32.const 1024)
                  (global.get $P08) (i32.const 0x71) (f64.const 0.45)
                  (f64.const 0.26) (global.get $P048) (global.get $P002))
              (then
                (local.set $f0 (f64.load (i32.const 384))) ;; wCx
                (local.set $f1 (f64.load (i32.const 392))) ;; cu
                (local.set $ptr
                  (i32.add (i32.const 512)
                    (i32.mul
                      (i32.and
                        (i32.xor
                          (i32.mul (i32.wrap_i64 (i64.trunc_f64_s (local.get $f0))) (i32.const 31))
                          (i32.wrap_i64 (i64.trunc_f64_s (local.get $f1))))
                        (i32.const 63))
                      (i32.const 24))))
                (local.set $state (i32.load offset=16 (local.get $ptr)))
                (if (i32.or (i32.eqz (local.get $state))
                      (i32.or (f64.ne (f64.load offset=0 (local.get $ptr)) (local.get $f0))
                              (f64.ne (f64.load offset=8 (local.get $ptr)) (local.get $f1))))
                  (then
                    ;; wCx (384) and cu (392) are already stored; fill ts0 (400), s (408), centerU (416).
                    (call $sNormToTS (global.get $cSNorm))
                    (f64.store (i32.const 416) (global.get $cU))
                    (return (i32.const 1))))
                (if (i32.eq (local.get $state) (i32.const 2))
                  (then
                    (local.set $h0 (global.get $cDim))
                    (local.set $f0 (call $u8Lerp (local.get $h0) (i32.const 0) (f64.convert_i32_s (i32.const 9)) (f64.convert_i32_s (i32.const 9))))
                    (local.set $f1 (call $u8Lerp (local.get $h0) (i32.const 8) (f64.const 1.6) (f64.const 2.2)))
                    (local.set $f4 (call $hypot (call $wrappedDelta (global.get $cSNorm)) (f64.sub (local.get $u) (global.get $cU))))
                    (local.set $f5 (f64.mul (local.get $f0) (f64.const 1.35)))
                    (if (f64.lt (local.get $f4) (local.get $f5))
                      (then
                        (local.set $reliefM
                          (f64.add (local.get $reliefM)
                            (f64.sub
                              (f64.mul (call $invSmooth (f64.mul (local.get $f0) (global.get $P055)) (local.get $f5) (local.get $f4)) (local.get $f1))
                              (f64.mul (call $invSmooth (f64.mul (local.get $f0) (global.get $P032)) (f64.mul (local.get $f0) (f64.const 0.58)) (local.get $f4))
                                (f64.add (local.get $f1) (f64.const 1.4))))))
                        (call $setMat (local.get $out) (i32.const 6) (global.get $P032) (f64.const 0.45) (global.get $Z) (i32.const 4))))))))))

        ;; 7. Meteorite impact scars (2,048 m cell).
        (if (call $evalCellGate (i32.const 72) (i32.const 2048)
              (f64.const 0.82) (i32.const 0x11) (f64.const 0.34)
              (global.get $P028) (global.get $P044) (global.get $P002))
          (then
            (local.set $h0 (global.get $cDim))
            (local.set $f0 (call $u16Frac (local.get $h0) (i32.const 0)))
            (local.set $f1
              (f64.min (f64.convert_i32_s (i32.const 160))
                (f64.mul (f64.min (f64.div (local.get $C) (f64.load (i32.const 72))) (f64.convert_i32_s (i32.const 2048))) (f64.const 0.17))))
            (local.set $f2 (f64.min (f64.convert_i32_s (i32.const 28)) (f64.mul (local.get $f1) (global.get $HALF))))
            (local.set $f1 (f64.add (local.get $f2) (f64.mul (f64.mul (local.get $f0) (local.get $f0)) (f64.sub (local.get $f1) (local.get $f2)))))
            (local.set $f2 (call $wrappedDelta (global.get $cSNorm)))
            (local.set $f3 (f64.sub (local.get $u) (global.get $cU)))
            (local.set $f4 (f64.div (call $hypot (local.get $f2) (local.get $f3)) (local.get $f1)))
            (if (f64.lt (local.get $f4) (global.get $P145))
              (then
                (local.set $f5 (call $invSmooth (f64.const 0.15) (f64.const 0.96) (local.get $f4)))
                (local.set $f6
                  (f64.mul (call $smooth (f64.const 0.74) (global.get $ONE) (local.get $f4))
                    (call $invSmooth (global.get $ONE) (global.get $P145) (local.get $f4))))
                (local.set $f2
                  (if (result f64) (i32.and (i32.ge_s (local.get $detail) (i32.const 2)) (f64.lt (local.get $f4) (f64.const 1.1)))
                    (then
                      (local.set $vf
                        (f64x2.floor
                          (f64x2.mul
                            (f64x2.add
                              (f64x2.replace_lane 1 (f64x2.splat (local.get $f2)) (local.get $f3))
                              (f64x2.splat (f64.add (local.get $f1) (local.get $f1))))
                            (f64x2.splat (f64.promote_f32 (f32.const 0.25))))))
                      (f64.mul
                        (f64.mul
                          (f64.sub
                            (f64.mul
                              (f64.convert_i32_u
                                (call $hash2 (local.get $h0)
                                  (f64x2.extract_lane 0 (local.get $vf))
                                  (f64x2.extract_lane 1 (local.get $vf))
                                  (i32.const 0xd4)))
                              (global.get $INV2_32))
                            (global.get $HALF))
                          (global.get $P055))
                        (f64.sub (global.get $ONE) (f64.mul (local.get $f4) (global.get $P08)))))
                    (else (global.get $Z))))
                (local.set $f1
                  (f64.add
                    (f64.sub
                      (f64.mul (local.get $f6) (f64.add (f64.const 0.9) (f64.mul (local.get $f0) (f64.const 3.1))))
                      (f64.mul (local.get $f5) (f64.add (f64.const 2.2) (f64.mul (local.get $f0) (f64.const 9.8)))))
                    (local.get $f2)))
                (local.set $reliefM
                  (f64.add
                    (f64.mul (local.get $reliefM)
                      (f64.sub (global.get $ONE)
                        (f64.mul (call $clamp01 (f64.add (local.get $f5) (f64.mul (local.get $f6) (f64.const 0.9)))) (global.get $P08))))
                    (local.get $f1)))
                (if (f64.lt (local.get $f4) (f64.const 1.15))
                  (then (call $setMat (local.get $out) (i32.const 3) (global.get $P086) (f64.const 0.6) (global.get $Z) (i32.const 1))))))))

        ;; 8. Rim-wall buttress roots along both outer edges (|u| >= 0.86 * halfWidthM).
        (local.set $f0 (f64.div (f64.abs (local.get $u)) (f64.load (i32.const 24))))
        (if (f64.ge (local.get $f0) (global.get $P086))
          (then
            (local.set $f1 (call $smooth (global.get $P086) (f64.const 0.995) (local.get $f0)))
            (local.set $f2
              (call $invSmooth (f64.const 0.08) (global.get $P028)
                (call $triDist (call $fmod1 (f64.mul (local.get $sNorm) (f64.load (i32.const 40)))) (global.get $ONE))))
            (local.set $reliefM
              (f64.add (local.get $reliefM)
                (f64.mul (local.get $f1)
                  (f64.add (f64.add (f64.promote_f32 (f32.const 4.5)) (f64.mul (local.get $f1) (f64.promote_f32 (f32.const 11.5)))) (f64.mul (local.get $f2) (f64.const 5.2))))))
            (if (f64.gt (local.get $f1) (f64.const 0.15))
              (then (call $setMat (local.get $out) (i32.const 5) (global.get $HALF) (f64.const 0.92) (global.get $Z) (i32.const 3))))))

        ;; 9. Hatch collar overlay (detail >= 2 && hasHatch != 0).
        (if (i32.and (i32.ge_s (local.get $detail) (i32.const 2)) (i32.load (i32.const 152)))
          (then
            (local.set $f2 (call $hypot (call $wrappedDelta (f64.load (i32.const 96))) (f64.sub (local.get $u) (f64.load (i32.const 104)))))
            (if (f64.lt (local.get $f2) (f64.promote_f32 (f32.const 6.125)))
              (then
                (if (f64.le (local.get $f2) (f64.promote_f32 (f32.const 3.5)))
                  (then
                    (local.set $f3 (call $smooth (f64.const 2.52) (f64.const 3.29) (local.get $f2)))
                    (local.set $reliefM (f64.add (local.get $reliefM) (f64.const -0.45)))
                    (call $setMat (local.get $out) (i32.const 7) (f64.const 0.34) (global.get $ONE)
                      (call $clamp01 (f64.add (global.get $P018) (f64.mul (local.get $f3) (global.get $P042)))) (i32.const 0)))
                  (else
                    (local.set $f3 (call $invSmooth (f64.promote_f32 (f32.const 3.5)) (f64.promote_f32 (f32.const 6.125)) (local.get $f2)))
                    (local.set $reliefM (f64.add (local.get $reliefM) (f64.mul (local.get $f3) (global.get $P035))))
                    (if (f64.gt (local.get $f3) (global.get $P035))
                      (then
                        (call $setMat (local.get $out) (i32.const 7) (f64.const 0.38) (global.get $ONE)
                          (call $clamp01 (f64.mul (local.get $f3) (f64.promote_f32 (f32.const 0.25)))) (i32.const 0))))))))))))

    (v128.store offset=0 (local.get $out)
      (f64x2.replace_lane 1 (f64x2.splat (local.get $reliefM)) (f64.sub (f64.load (i32.const 32)) (local.get $reliefM))))
    (i32.const 0))

  ;; Fused 3-probe hull surface + outward normal evaluation (same hatch super-cell across probes).
  (func (export "eval")
    (param $nTs0 f64) (param $nS f64) (param $sNorm f64) (param $safeU f64) (param $detail i32)
    (result i32)

    (local $stepM f64)
    (local $hCenter f64)
    (local $hS f64)
    (local $hU f64)
    (local $tiles f64)
    (local $nTs0S f64)
    (local $nSS f64)
    (local $sNormS f64)
    (local $uProbe f64)
    (local $uSign f64)
    (local $dsu v128)
    (local $sq v128)
    (local $invLen f64)
    (local $out i32)

    (local.set $out (i32.const 256))
    ;; Probe 0: center -> OUT_BASE (256)
    (if (call $evalScalar (local.get $nTs0) (local.get $nS) (local.get $sNorm) (local.get $safeU) (local.get $detail) (local.get $out))
      (then (return (i32.const 1))))
    (local.set $hCenter (f64.load offset=8 (local.get $out)))

    (local.set $stepM
      (select (f64.convert_i32_s (i32.const 4))
        (select (f64.promote_f32 (f32.const 1.5)) (global.get $HALF) (i32.eq (local.get $detail) (i32.const 1)))
        (i32.eqz (local.get $detail))))

    ;; Probe 1: normaliseHullTS for nS in [0, 64), stepM in {0.5, 1.5, 4} -> SCRATCH_OUT (192)
    (local.set $tiles (f64.load (i32.const 0)))
    (local.set $nTs0S (local.get $nTs0))
    (local.set $nSS (f64.add (local.get $nS) (local.get $stepM)))
    (if (f64.ge (local.get $nSS) (global.get $C64))
      (then
        (local.set $nSS (f64.sub (local.get $nSS) (global.get $C64)))
        (local.set $nTs0S (f64.add (local.get $nTs0S) (global.get $ONE)))
        (if (f64.ge (local.get $nTs0S) (local.get $tiles))
          (then (local.set $nTs0S (call $fmodPos (local.get $nTs0S) (local.get $tiles)))))))
    (local.set $sNormS
      (f64.mul (f64.add (local.get $nTs0S) (f64.div (local.get $nSS) (global.get $C64))) (f64.load (i32.const 8))))
    (if (f64.ge (local.get $sNormS) (global.get $ONE))
      (then
        (local.set $sNormS (call $fmod1 (local.get $sNormS)))
        (if (f64.ge (local.get $sNormS) (global.get $ONE)) (then (local.set $sNormS (global.get $Z))))))

    (if (call $evalScalar (local.get $nTs0S) (local.get $nSS) (local.get $sNormS) (local.get $safeU) (local.get $detail) (i32.const 160))
      (then (return (i32.const 1))))
    (local.set $hS (f64.load (i32.const 168)))

    ;; Probe 2: uProbe -> SCRATCH_OUT (160)
    (if (f64.le (f64.add (local.get $safeU) (local.get $stepM)) (f64.load (i32.const 24)))
      (then
        (local.set $uProbe (f64.add (local.get $safeU) (local.get $stepM)))
        (local.set $uSign (global.get $ONE)))
      (else
        (local.set $uProbe (f64.sub (local.get $safeU) (local.get $stepM)))
        (local.set $uSign (select (global.get $ONE) (f64.neg (global.get $ONE)) (f64.ge (local.get $uProbe) (local.get $safeU))))))

    (if (call $evalScalar (local.get $nTs0) (local.get $nS) (local.get $sNorm) (local.get $uProbe) (local.get $detail) (i32.const 160))
      (then (return (i32.const 1))))
    (local.set $hU (f64.load (i32.const 168)))

    ;; Outward normal: normalize((dhds, dhdu, -1))
    (local.set $dsu
      (f64x2.mul
        (f64x2.div
          (f64x2.sub (f64x2.replace_lane 1 (f64x2.splat (local.get $hS)) (local.get $hU)) (f64x2.splat (local.get $hCenter)))
          (f64x2.splat (local.get $stepM)))
        (f64x2.replace_lane 1 (f64x2.splat (global.get $ONE)) (local.get $uSign))))
    (local.set $sq (f64x2.mul (local.get $dsu) (local.get $dsu)))
    (local.set $invLen
      (f64.div (global.get $ONE)
        (f64.sqrt (f64.add (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))) (global.get $ONE)))))
    (v128.store offset=16 (local.get $out) (f64x2.mul (local.get $dsu) (f64x2.splat (local.get $invLen))))
    (f64.store offset=32 (local.get $out) (f64.neg (local.get $invLen)))
    (i32.const 0))
)
