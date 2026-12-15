;; Hand-written WebAssembly Text (WAT) tile gully, lake-stencil, and simple-finalize kernel
;; for `@arcward/worldgen` (`packages/worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wat`).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load), ZERO external
;; imports, static 4-page (256 KiB) linear memory (zero memory.grow), and 0-ULP IEEE-754 bit-exact
;; parity vs `gullyDepth` (`streams.ts`) + `lakeAt`/fine-lakes (`valley.ts`).
;;
;; Memory layout (4 static pages = 262,144 B):
;;        0 ..  35911 : BASE_H[4489]          (f64)  input base height (mutated in-place by gullies)
;;    35920 ..  36455 : COL_RS[67]            (f64)  block relS (gully/coarse lake) or sw (fine lake)
;;    36464 ..  36999 : ROW_RU[67]            (f64)  block ru (gully/coarse lake) or u (fine lake)
;;    37008 ..  41503 : GULLY_DONE[4496]      (u8)   per-sample flag for multi-province coarse gullies
;;    41504 ..  59459 : OUT_HEIGHTS[4489]     (f32)  finalizeSimple output heights
;;    59464 ..  76363 : OUT_WATER_SURF[4225]  (f32)  finalizeSimple output waterSurface
;;    76368 ..  84817 : OUT_WATER_FLOW[8450]  (i8)   finalizeSimple output waterFlow
;;    84824 ..  89048 : OUT_WATER_KIND[4225]  (u8)   finalizeSimple output waterKind
;;    89056 ..  89087 : SUMMARY_F64[4]        (f64)  [0]=minH, [1]=maxH
;;    89088 .. 121855 : LAKE_BUF[256 * 128 B]        batched lake stencil rects (32,768 B)
;;   121856 .. 258175 : LAKE_HITS[3408 * 40 B]       emitted lake hit records (136,320 B)
;;     Each 40-byte hit record at base `hb`:
;;       hb +  0 : idx      (i32)
;;       hb +  4 : hasWet   (i32: 1 if interior && x < 0 && dry == 0)
;;       hb +  8 : cut      (f64)
;;       hb + 16 : raise    (f64)
;;       hb + 24 : damp     (f64)
;;       hb + 32 : lakeWet  (f64)
(module
  (memory (export "mem") 4 4)

  ;; 1-cell 2D value-noise hash cache across lake samples
  (global $vnSeed (mut i32) (i32.const 0))
  (global $vnPer (mut f64) (f64.const -1))
  (global $vnX0 (mut f64) (f64.const 1e300))
  (global $vnY0 (mut f64) (f64.const 1e300))
  (global $vnA (mut f64) (f64.const 0))
  (global $vnB (mut f64) (f64.const 0))
  (global $vnC (mut f64) (f64.const 0))
  (global $vnD (mut f64) (f64.const 0))

  ;; Hit counter for evalLakes (reset per evalLakes call; capped at 3,400 per call)
  (global $hitCount (mut i32) (i32.const 0))

  ;; Exact `@arcward/rng` xxHash32 hash2(seed32, x, y) -> uint32
  (func $lane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17))
      (i32.const 0x27d4eb2f)))

  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $toUnit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 2.3283064365386963e-10)))

  (func $hermite (param $t f64) (result f64)
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.le (local.get $t) (f64.const 0)) (then (return (f64.const 0))))
    (if (f64.ge (local.get $t) (f64.const 1)) (then (return (f64.const 1))))
    (call $hermite (local.get $t)))

  (func $f64ToI32 (param $v f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $v))))

  (func $valueNoise2 (param $seed i32) (param $x f64) (param $y f64) (param $periodS f64) (result f64)
    (local $x0 f64) (local $y0 f64) (local $fx f64) (local $fy f64)
    (local $sx f64) (local $sy f64) (local $wx0 f64) (local $wx1 f64)
    (local $ix0 i32) (local $ix1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $top f64) (local $bot f64)
    (local.set $x0 (f64.floor (local.get $x)))
    (local.set $y0 (f64.floor (local.get $y)))
    (if (i32.or
          (i32.or (i32.ne (local.get $seed) (global.get $vnSeed)) (f64.ne (local.get $periodS) (global.get $vnPer)))
          (i32.or (f64.ne (local.get $x0) (global.get $vnX0)) (f64.ne (local.get $y0) (global.get $vnY0))))
      (then
        (global.set $vnSeed (local.get $seed))
        (global.set $vnPer (local.get $periodS))
        (global.set $vnX0 (local.get $x0))
        (global.set $vnY0 (local.get $y0))
        (if (f64.gt (local.get $periodS) (f64.const 0))
          (then
            (local.set $wx0 (f64.sub (local.get $x0) (f64.mul (f64.floor (f64.div (local.get $x0) (local.get $periodS))) (local.get $periodS))))
            (if (f64.lt (local.get $wx0) (f64.const 0)) (then (local.set $wx0 (f64.add (local.get $wx0) (local.get $periodS)))))
            (if (f64.ge (local.get $wx0) (local.get $periodS)) (then (local.set $wx0 (f64.sub (local.get $wx0) (local.get $periodS)))))
            (local.set $wx1 (f64.add (local.get $wx0) (f64.const 1)))
            (if (f64.eq (local.get $wx1) (local.get $periodS)) (then (local.set $wx1 (f64.const 0))))
            (local.set $ix0 (call $f64ToI32 (local.get $wx0)))
            (local.set $ix1 (call $f64ToI32 (local.get $wx1))))
          (else
            (local.set $ix0 (call $f64ToI32 (local.get $x0)))
            (local.set $ix1 (i32.add (local.get $ix0) (i32.const 1)))))
        (local.set $iy0 (call $f64ToI32 (local.get $y0)))
        (local.set $iy1 (i32.add (local.get $iy0) (i32.const 1)))
        (global.set $vnA (call $toUnit (call $hash2 (local.get $seed) (local.get $ix0) (local.get $iy0))))
        (global.set $vnB (call $toUnit (call $hash2 (local.get $seed) (local.get $ix1) (local.get $iy0))))
        (global.set $vnC (call $toUnit (call $hash2 (local.get $seed) (local.get $ix0) (local.get $iy1))))
        (global.set $vnD (call $toUnit (call $hash2 (local.get $seed) (local.get $ix1) (local.get $iy1))))))
    (local.set $fx (f64.sub (local.get $x) (local.get $x0)))
    (local.set $fy (f64.sub (local.get $y) (local.get $y0)))
    (local.set $sx (call $hermite (local.get $fx)))
    (local.set $sy (call $hermite (local.get $fy)))
    (local.set $top (f64.add (global.get $vnA) (f64.mul (f64.sub (global.get $vnB) (global.get $vnA)) (local.get $sx))))
    (local.set $bot (f64.add (global.get $vnC) (f64.mul (f64.sub (global.get $vnD) (global.get $vnC)) (local.get $sx))))
    (f64.add (local.get $top) (f64.mul (f64.sub (local.get $bot) (local.get $top)) (local.get $sy))))

  ;; Emit one 40-byte lake hit record into LAKE_HITS
  (func $emitLakeHit
    (param $idx i32) (param $b f64) (param $level f64) (param $dmax f64) (param $dry i32)
    (param $L f64) (param $n f64) (param $noiseScale f64) (param $cellM f64) (param $hold f64) (param $interior i32)
    (local $fadeEdge f64) (local $x f64)
    (local $up f64) (local $lo f64) (local $dd f64) (local $clamped f64)
    (local $wBlend f64) (local $h f64) (local $cut f64) (local $raise f64) (local $damp f64)
    (local $hb i32) (local $cnt i32)
    (local.set $fadeEdge (if (result f64) (f64.lt (local.get $L) (f64.const 0.2)) (then (f64.div (local.get $L) (f64.const 0.2))) (else (f64.const 1))))
    (local.set $x (f64.add (f64.mul (f64.sub (f64.const 0.5) (local.get $L)) (local.get $cellM)) (f64.mul (f64.mul (local.get $n) (local.get $fadeEdge)) (local.get $noiseScale))))
    (if (f64.ge (local.get $x) (f64.const 0))
      (then
        (local.set $up (f64.add (local.get $level) (f64.mul (f64.const 0.3) (local.get $x))))
        (local.set $lo (f64.add (local.get $level) (f64.min (f64.mul (f64.const 0.3) (local.get $x)) (f64.const 0.3)))))
      (else
        (local.set $dd (f64.mul (f64.const 0.15) (f64.neg (local.get $x))))
        (local.set $up (f64.sub (local.get $level) (f64.min (local.get $dd) (local.get $dmax))))
        (local.set $lo (f64.sub (local.get $level) (local.get $dd)))))
    (local.set $clamped
      (if (result f64) (f64.lt (local.get $b) (local.get $lo))
        (then (local.get $lo))
        (else (f64.min (local.get $b) (local.get $up)))))
    (local.set $wBlend
      (if (result f64) (f64.le (local.get $x) (local.get $hold))
        (then (f64.const 0))
        (else (call $smoothstep (local.get $hold) (f64.mul (f64.const 0.5) (local.get $cellM)) (local.get $x)))))
    (local.set $h
      (if (result f64) (f64.ge (local.get $wBlend) (f64.const 1))
        (then (local.get $b))
        (else (f64.add (local.get $clamped) (f64.mul (f64.sub (local.get $b) (local.get $clamped)) (local.get $wBlend))))))
    (local.set $cut (if (result f64) (f64.lt (local.get $h) (local.get $b)) (then (f64.sub (local.get $b) (local.get $h))) (else (f64.const 0))))
    (local.set $raise (if (result f64) (f64.gt (local.get $h) (local.get $b)) (then (f64.sub (local.get $h) (local.get $b))) (else (f64.const 0))))
    (local.set $damp
      (if (result f64) (f64.le (local.get $x) (f64.const 0))
        (then (f64.const 1))
        (else (f64.sub (f64.const 1) (call $smoothstep (f64.const 0) (f64.const 2) (local.get $x))))))
    (local.set $cnt (global.get $hitCount))
    (local.set $hb (i32.add (i32.const 121856) (i32.mul (local.get $cnt) (i32.const 40))))
    (i32.store offset=0 (local.get $hb) (local.get $idx))
    (i32.store offset=4 (local.get $hb) (i32.and (local.get $interior) (i32.and (f64.lt (local.get $x) (f64.const 0)) (i32.eqz (local.get $dry)))))
    (f64.store offset=8 (local.get $hb) (local.get $cut))
    (f64.store offset=16 (local.get $hb) (local.get $raise))
    (f64.store offset=24 (local.get $hb) (local.get $damp))
    (f64.store offset=32 (local.get $hb) (local.get $level))
    (global.set $hitCount (i32.add (local.get $cnt) (i32.const 1))))

  ;; Zero GULLY_DONE[0..4495] in 16-byte v128 stores
  (func (export "clearGullyDone")
    (local $off i32) (local $z v128)
    (local.set $off (i32.const 0))
    (local.set $z (v128.const i64x2 0 0))
    (loop $lp
      (v128.store offset=37008 (local.get $off) (local.get $z))
      (local.set $off (i32.add (local.get $off) (i32.const 16)))
      (br_if $lp (i32.lt_u (local.get $off) (i32.const 4496)))))

  ;; Apply gullies over tile rectangle [c0..c1] x [r0..r1] for one lattice cell.
  (func (export "applyGullyRect")
    (param $c0 i32) (param $c1 i32) (param $r0 i32) (param $r1 i32)
    (param $dir i32) (param $seed i32) (param $cellX f64) (param $cellY f64)
    (param $cM f64) (param $checkDone i32)
    (local $ex f64) (local $ey f64) (local $negEy f64) (local $band f64)
    (local $r i32) (local $c i32) (local $rowBase i32) (local $idx i32) (local $off8 i32)
    (local $ly f64) (local $lyEy f64) (local $lyEx f64) (local $edgeY f64)
    (local $lx f64) (local $a f64) (local $cc f64) (local $lineF f64) (local $line i32)
    (local $cInLine f64) (local $safe i32)
    (local $mJValid i32) (local $mJLine i32) (local $mJVal f64)
    (local $mMValid i32) (local $mMLine i32) (local $mMX0 i32) (local $mMA f64) (local $mMB f64)
    (local $roughOff f64) (local $edge f64) (local $e f64)
    (local $mx f64) (local $mx0F f64) (local $mx0 i32) (local $mf f64) (local $ms f64)
    (local $mean f64) (local $d f64)
    (local $rx f64) (local $rx0F f64) (local $rx0 i32) (local $rf f64) (local $rs f64)
    (local $ra f64) (local $rb f64) (local $run f64) (local $rr f64) (local $prof f64)
    (local $mSeed i32) (local $rSeed i32)

    (local.set $ex
      (f64.convert_i32_s
        (i32.sub
          (i32.and (i32.shr_u (i32.const 131) (local.get $dir)) (i32.const 1))
          (i32.and (i32.shr_u (i32.const 56) (local.get $dir)) (i32.const 1)))))
    (local.set $ey
      (f64.convert_i32_s
        (i32.sub
          (i32.and (i32.shr_u (i32.const 14) (local.get $dir)) (i32.const 1))
          (i32.and (i32.shr_u (i32.const 224) (local.get $dir)) (i32.const 1)))))
    (if (i32.and (local.get $dir) (i32.const 1))
      (then
        (local.set $ex (f64.mul (local.get $ex) (f64.const 0.7071067811865476)))
        (local.set $ey (f64.mul (local.get $ey) (f64.const 0.7071067811865476)))))
    (local.set $negEy (f64.neg (local.get $ey)))
    (local.set $band (f64.min (f64.const 120) (f64.mul (f64.const 0.15) (local.get $cM))))
    (if (i32.and (i32.eqz (local.get $checkDone)) (f64.le (local.get $band) (f64.const 0)))
      (then (return)))
    (local.set $mSeed (i32.xor (local.get $seed) (i32.const 0x51ed)))
    (local.set $rSeed (i32.xor (local.get $seed) (i32.const 0x2b7e)))
    (local.set $mJValid (i32.const 0))
    (local.set $mMValid (i32.const 0))

    (local.set $r (local.get $r0))
    (block $rDone
      (loop $rLoop
        (br_if $rDone (i32.gt_s (local.get $r) (local.get $r1)))
        (local.set $ly (f64.sub (f64.load offset=36464 (i32.shl (local.get $r) (i32.const 3))) (local.get $cellY)))
        (local.set $lyEy (f64.mul (local.get $ly) (local.get $ey)))
        (local.set $lyEx (f64.mul (local.get $ly) (local.get $ex)))
        (local.set $edgeY (f64.min (local.get $ly) (f64.sub (local.get $cM) (local.get $ly))))
        (block $nextRow
          (br_if $nextRow (i32.and (i32.eqz (local.get $checkDone)) (f64.le (local.get $edgeY) (f64.const 0))))
          (local.set $rowBase (i32.mul (local.get $r) (i32.const 67)))

          (local.set $c (local.get $c0))
          (block $cDone
            (loop $cLoop
              (br_if $cDone (i32.gt_s (local.get $c) (local.get $c1)))
              (local.set $idx (i32.add (local.get $rowBase) (local.get $c)))
              (block $nextCol
              (if (local.get $checkDone)
                (then
                  (br_if $nextCol (i32.load8_u offset=37008 (local.get $idx)))
                  (i32.store8 offset=37008 (local.get $idx) (i32.const 1))))
              (br_if $nextCol (f64.le (local.get $edgeY) (f64.const 0)))
              (local.set $lx (f64.sub (f64.load offset=35920 (i32.shl (local.get $c) (i32.const 3))) (local.get $cellX)))
              (local.set $cc (f64.add (f64.mul (local.get $lx) (local.get $negEy)) (local.get $lyEx)))
              (local.set $lineF (f64.floor (f64.div (local.get $cc) (f64.const 160))))
              (local.set $safe (i32.and (f64.gt (local.get $cc) (f64.const -1e9)) (f64.lt (local.get $cc) (f64.const 1e9))))
              (if (local.get $safe)
                (then
                  (local.set $cInLine (f64.sub (local.get $cc) (f64.mul (local.get $lineF) (f64.const 160))))
                  (br_if $nextCol (i32.or (f64.le (local.get $cInLine) (f64.const 16.699))
                                          (f64.ge (local.get $cInLine) (f64.const 143.301))))))
              (local.set $line (call $f64ToI32 (local.get $lineF)))
              (if (i32.or (i32.eqz (local.get $mJValid)) (i32.ne (local.get $line) (local.get $mJLine)))
                (then
                  (local.set $mJVal (f64.mul (f64.sub (call $toUnit (call $hash2 (local.get $seed) (local.get $line) (i32.const 7))) (f64.const 0.5)) (f64.const 0.4)))
                  (local.set $mJLine (local.get $line))
                  (local.set $mJValid (i32.const 1))))
              (if (local.get $safe)
                (then
                  (local.set $roughOff (f64.sub (local.get $cc) (f64.mul (f64.add (f64.add (local.get $lineF) (f64.const 0.5)) (local.get $mJVal)) (f64.const 160))))
                  (br_if $nextCol (i32.or (f64.ge (local.get $roughOff) (f64.const 31.301))
                                          (f64.le (local.get $roughOff) (f64.const -31.301))))))
              (local.set $edge (f64.min (f64.min (local.get $lx) (f64.sub (local.get $cM) (local.get $lx))) (local.get $edgeY)))
              (br_if $nextCol (i32.or (f64.le (local.get $edge) (f64.const 0)) (f64.le (local.get $band) (f64.const 0))))
              (local.set $e (call $smoothstep (f64.const 0) (local.get $band) (local.get $edge)))
              (br_if $nextCol (f64.le (local.get $e) (f64.const 0)))
              (local.set $a (f64.add (f64.mul (local.get $lx) (local.get $ex)) (local.get $lyEy)))
              (local.set $mx (f64.div (local.get $a) (f64.const 90)))
              (local.set $mx0F (f64.floor (local.get $mx)))
              (local.set $mx0 (call $f64ToI32 (local.get $mx0F)))
              (if (i32.or (i32.eqz (local.get $mMValid))
                          (i32.or (i32.ne (local.get $line) (local.get $mMLine))
                                  (i32.ne (local.get $mx0) (local.get $mMX0))))
                (then
                  (local.set $mMA (call $toUnit (call $hash2 (local.get $mSeed) (local.get $line) (local.get $mx0))))
                  (local.set $mMB (call $toUnit (call $hash2 (local.get $mSeed) (local.get $line) (i32.add (local.get $mx0) (i32.const 1)))))
                  (local.set $mMLine (local.get $line))
                  (local.set $mMX0 (local.get $mx0))
                  (local.set $mMValid (i32.const 1))))
              (local.set $ms (call $hermite (f64.sub (local.get $mx) (local.get $mx0F))))
              (local.set $mean
                (f64.mul
                  (f64.mul
                    (f64.sub (f64.add (local.get $mMA) (f64.mul (f64.sub (local.get $mMB) (local.get $mMA)) (local.get $ms))) (f64.const 0.5))
                    (f64.const 2))
                  (f64.const 0.18)))
              (local.set $d
                (f64.abs
                  (f64.sub
                    (local.get $cc)
                    (f64.mul
                      (f64.add (f64.add (f64.add (local.get $lineF) (f64.const 0.5)) (local.get $mJVal)) (local.get $mean))
                      (f64.const 160)))))
              (br_if $nextCol (f64.ge (local.get $d) (f64.const 2.5)))
              (local.set $rx (f64.div (local.get $a) (f64.const 320)))
              (local.set $rx0F (f64.floor (local.get $rx)))
              (local.set $rx0 (call $f64ToI32 (local.get $rx0F)))
              (local.set $rs (call $hermite (f64.sub (local.get $rx) (local.get $rx0F))))
              (local.set $ra (call $toUnit (call $hash2 (local.get $rSeed) (local.get $line) (local.get $rx0))))
              (local.set $rb (call $toUnit (call $hash2 (local.get $rSeed) (local.get $line) (i32.add (local.get $rx0) (i32.const 1)))))
              (local.set $run
                (call $smoothstep (f64.const 0.4) (f64.const 0.65)
                  (f64.add (local.get $ra) (f64.mul (f64.sub (local.get $rb) (local.get $ra)) (local.get $rs)))))
              (br_if $nextCol (f64.le (local.get $run) (f64.const 0)))
              (local.set $rr (f64.div (local.get $d) (f64.const 2.5)))
              (local.set $prof (f64.sub (f64.const 1) (f64.mul (local.get $rr) (local.get $rr))))
              (local.set $prof (f64.mul (local.get $prof) (local.get $prof)))
              (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
              (f64.store offset=0 (local.get $off8)
                (f64.sub
                  (f64.load offset=0 (local.get $off8))
                  (f64.mul (f64.mul (f64.mul (f64.const 0.8) (local.get $e)) (local.get $run)) (local.get $prof)))))
            (local.set $c (i32.add (local.get $c) (i32.const 1)))
            (br $cLoop))))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rLoop))))

  ;; Unified coarse (isFine == 0) & fine cross-block (isFine == 1) lake stencil evaluator.
  ;; Reads LAKE_BUF[0..count) (128 B each), COL_RS (rs or sw), ROW_RU (ru or u).
  ;; Emits 40-byte hit records to LAKE_HITS[0..hitCount) and returns hitCount.
  ;; Caller bounds total potential hits per call <= 3400 (e.g. max 800 sample-slots for fine, 3400 for coarse).
  (func (export "evalLakes")
    (param $count i32) (param $seed i32) (param $cellM f64) (param $wave f64) (param $waveS f64) (param $periodS f64) (param $isFine i32)
    (result i32)
    (local $li i32) (local $lb i32)
    (local $c0 i32) (local $c1 i32) (local $r0 i32) (local $r1 i32)
    (local $i0 f64) (local $j0 f64) (local $dryMask i32) (local $hasMask i32)
    (local $hold f64) (local $noiseScale f64)
    (local $r i32) (local $c i32) (local $rowBase i32) (local $idx i32) (local $interior i32)
    (local $ru f64) (local $rs f64) (local $ty f64) (local $tx f64)
    (local $omty2 v128) (local $ty2 v128) (local $txOmtx2 v128)
    (local $bestW f64) (local $lake i32) (local $winC i32) (local $L f64) (local $dw f64) (local $wd f64)
    (local $id0 i32) (local $id1 i32) (local $id2 i32) (local $id3 i32) (local $k i32)
    (local $n f64) (local $b f64)
    (local $doneMask i32) (local $ci i32) (local $di i32) (local $bitC i32) (local $bitD i32)
    (local $lvl f64) (local $dry i32)

    (global.set $hitCount (i32.const 0))
    (local.set $hold (f64.mul (f64.const 0.15) (local.get $cellM)))
    (local.set $noiseScale (f64.mul (f64.mul (f64.const 0.35) (local.get $wave)) (f64.const 2)))
    (local.set $li (i32.const 0))
    (block $lDone
      (loop $lLoop
        (br_if $lDone (i32.ge_s (local.get $li) (local.get $count)))
        (local.set $lb (i32.add (i32.const 89088) (i32.mul (local.get $li) (i32.const 128))))
        (local.set $i0 (f64.load offset=64 (local.get $lb)))
        (local.set $j0 (f64.load offset=72 (local.get $lb)))
        (local.set $c0 (i32.load offset=80 (local.get $lb)))
        (local.set $c1 (i32.load offset=84 (local.get $lb)))
        (local.set $r0 (i32.load offset=88 (local.get $lb)))
        (local.set $r1 (i32.load offset=92 (local.get $lb)))
        (local.set $id0 (i32.load offset=96 (local.get $lb)))
        (local.set $id1 (i32.load offset=100 (local.get $lb)))
        (local.set $id2 (i32.load offset=104 (local.get $lb)))
        (local.set $id3 (i32.load offset=108 (local.get $lb)))
        (local.set $hasMask (local.get $id0))
        (local.set $dryMask (i32.load offset=112 (local.get $lb)))

        (local.set $r (local.get $r0))
        (block $rDone
          (loop $rLoop
            (br_if $rDone (i32.gt_s (local.get $r) (local.get $r1)))
            (local.set $ru (f64.load offset=36464 (i32.shl (local.get $r) (i32.const 3))))
            (local.set $ty (f64.sub (f64.sub (f64.div (local.get $ru) (local.get $cellM)) (f64.const 0.5)) (local.get $j0)))
            (local.set $omty2 (f64x2.splat (f64.sub (f64.const 1) (local.get $ty))))
            (local.set $ty2 (f64x2.splat (local.get $ty)))
            (local.set $rowBase (i32.mul (local.get $r) (i32.const 67)))

            (local.set $c (local.get $c0))
            (block $cDone
              (loop $cLoop
                (br_if $cDone (i32.gt_s (local.get $c) (local.get $c1)))
                (block $nextCol
                  (local.set $rs (f64.load offset=35920 (i32.shl (local.get $c) (i32.const 3))))
                  (local.set $tx (f64.sub (f64.sub (f64.div (local.get $rs) (local.get $cellM)) (f64.const 0.5)) (local.get $i0)))
                  (local.set $txOmtx2 (f64x2.replace_lane 0 (f64x2.splat (local.get $tx)) (f64.sub (f64.const 1) (local.get $tx))))
                  (v128.store offset=258176 (i32.const 0) (f64x2.mul (local.get $txOmtx2) (local.get $omty2)))
                  (v128.store offset=258192 (i32.const 0) (f64x2.mul (local.get $txOmtx2) (local.get $ty2)))
                  (local.set $idx (i32.add (local.get $rowBase) (local.get $c)))
                  (local.set $b (f64.load offset=0 (i32.shl (local.get $idx) (i32.const 3))))
                  (local.set $interior
                    (i32.and
                      (i32.and (i32.ge_s (local.get $r) (i32.const 1)) (i32.le_s (local.get $r) (i32.const 65)))
                      (i32.and (i32.ge_s (local.get $c) (i32.const 1)) (i32.le_s (local.get $c) (i32.const 65)))))

                  (if (i32.eqz (local.get $isFine))
                    (then
                      ;; Coarse province lakeAt
                      (local.set $bestW (f64.const -1))
                      (local.set $lake (i32.const -1))
                      (local.set $winC (i32.const 0))
                      (if (i32.ne (local.get $id0) (i32.const 0xffff))
                        (then
                          (local.set $wd (f64.load offset=258176 (i32.const 0)))
                          (if (i32.or (f64.gt (local.get $wd) (local.get $bestW)) (i32.and (f64.eq (local.get $wd) (local.get $bestW)) (i32.lt_s (local.get $id0) (local.get $lake))))
                            (then (local.set $bestW (local.get $wd)) (local.set $lake (local.get $id0)) (local.set $winC (i32.const 0))))))
                      (if (i32.ne (local.get $id1) (i32.const 0xffff))
                        (then
                          (local.set $wd (f64.load offset=258184 (i32.const 0)))
                          (if (i32.or (f64.gt (local.get $wd) (local.get $bestW)) (i32.and (f64.eq (local.get $wd) (local.get $bestW)) (i32.lt_s (local.get $id1) (local.get $lake))))
                            (then (local.set $bestW (local.get $wd)) (local.set $lake (local.get $id1)) (local.set $winC (i32.const 1))))))
                      (if (i32.ne (local.get $id2) (i32.const 0xffff))
                        (then
                          (local.set $wd (f64.load offset=258192 (i32.const 0)))
                          (if (i32.or (f64.gt (local.get $wd) (local.get $bestW)) (i32.and (f64.eq (local.get $wd) (local.get $bestW)) (i32.lt_s (local.get $id2) (local.get $lake))))
                            (then (local.set $bestW (local.get $wd)) (local.set $lake (local.get $id2)) (local.set $winC (i32.const 2))))))
                      (if (i32.ne (local.get $id3) (i32.const 0xffff))
                        (then
                          (local.set $wd (f64.load offset=258200 (i32.const 0)))
                          (if (i32.or (f64.gt (local.get $wd) (local.get $bestW)) (i32.and (f64.eq (local.get $wd) (local.get $bestW)) (i32.lt_s (local.get $id3) (local.get $lake))))
                            (then (local.set $bestW (local.get $wd)) (local.set $lake (local.get $id3)) (local.set $winC (i32.const 3))))))
                      (br_if $nextCol (i32.lt_s (local.get $lake) (i32.const 0)))
                      (local.set $L (f64.const 0))
                      (if (i32.eq (local.get $id0) (local.get $lake)) (then (local.set $L (f64.add (local.get $L) (f64.load offset=258176 (i32.const 0))))))
                      (if (i32.eq (local.get $id1) (local.get $lake)) (then (local.set $L (f64.add (local.get $L) (f64.load offset=258184 (i32.const 0))))))
                      (if (i32.eq (local.get $id2) (local.get $lake)) (then (local.set $L (f64.add (local.get $L) (f64.load offset=258192 (i32.const 0))))))
                      (if (i32.eq (local.get $id3) (local.get $lake)) (then (local.set $L (f64.add (local.get $L) (f64.load offset=258200 (i32.const 0))))))
                      (br_if $nextCol (f64.le (local.get $L) (f64.const 0)))
                      (local.set $n (f64.sub (f64.mul (call $valueNoise2 (local.get $seed) (f64.div (local.get $rs) (local.get $wave)) (f64.div (local.get $ru) (local.get $wave)) (f64.const 0)) (f64.const 2)) (f64.const 1)))
                      (local.set $k (i32.add (local.get $lb) (i32.shl (local.get $winC) (i32.const 3))))
                      (call $emitLakeHit
                        (local.get $idx) (local.get $b)
                        (f64.load offset=0 (local.get $k))
                        (f64.load offset=32 (local.get $k))
                        (i32.and (i32.shr_u (local.get $dryMask) (local.get $winC)) (i32.const 1))
                        (local.get $L) (local.get $n) (local.get $noiseScale) (local.get $cellM) (local.get $hold) (local.get $interior)))
                    (else
                      ;; Fine cross-block 2x2 lake stencil
                      (local.set $n (f64.sub (f64.mul (call $valueNoise2 (local.get $seed) (f64.div (local.get $rs) (local.get $waveS)) (f64.div (local.get $ru) (local.get $wave)) (local.get $periodS)) (f64.const 2)) (f64.const 1)))
                      (local.set $doneMask (i32.const 0))
                      (local.set $ci (i32.const 0))
                      (loop $gLoop
                        (local.set $bitC (i32.shl (i32.const 1) (local.get $ci)))
                        (if (i32.and (i32.xor (local.get $hasMask) (local.get $doneMask)) (local.get $bitC))
                          (then
                            (local.set $lvl (f64.load offset=0 (i32.add (local.get $lb) (i32.shl (local.get $ci) (i32.const 3)))))
                            (local.set $dry (i32.and (i32.shr_u (local.get $dryMask) (local.get $ci)) (i32.const 1)))
                            (local.set $L (f64.const 0))
                            (local.set $dw (f64.const 0))
                            (local.set $di (local.get $ci))
                            (loop $dLoop
                              (local.set $bitD (i32.shl (i32.const 1) (local.get $di)))
                              (local.set $k (i32.add (local.get $lb) (i32.shl (local.get $di) (i32.const 3))))
                              (if (i32.and
                                    (i32.ne (i32.and (i32.xor (local.get $hasMask) (local.get $doneMask)) (local.get $bitD)) (i32.const 0))
                                    (i32.and (f64.eq (f64.load offset=0 (local.get $k)) (local.get $lvl))
                                             (i32.eq (i32.and (i32.shr_u (local.get $dryMask) (local.get $di)) (i32.const 1)) (local.get $dry))))
                                (then
                                  (local.set $doneMask (i32.or (local.get $doneMask) (local.get $bitD)))
                                  (local.set $wd (f64.load offset=258176 (i32.shl (local.get $di) (i32.const 3))))
                                  (local.set $L (f64.add (local.get $L) (local.get $wd)))
                                  (local.set $dw (f64.add (local.get $dw) (f64.mul (local.get $wd) (f64.load offset=32 (local.get $k)))))))
                              (local.set $di (i32.add (local.get $di) (i32.const 1)))
                              (br_if $dLoop (i32.lt_s (local.get $di) (i32.const 4))))
                            (if (f64.gt (local.get $L) (f64.const 0))
                              (then
                                (call $emitLakeHit
                                  (local.get $idx) (local.get $b) (local.get $lvl)
                                  (f64.div (local.get $dw) (local.get $L)) (local.get $dry)
                                  (local.get $L) (local.get $n) (local.get $noiseScale) (local.get $cellM) (local.get $hold) (local.get $interior))))))
                        (local.set $ci (i32.add (local.get $ci) (i32.const 1)))
                        (br_if $gLoop (i32.lt_s (local.get $ci) (i32.const 4)))))))
                (local.set $c (i32.add (local.get $c) (i32.const 1)))
                (br $cLoop)))
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $rLoop)))
        (local.set $li (i32.add (local.get $li) (i32.const 1)))
        (br $lLoop)))
    (global.get $hitCount))

  ;; SIMD-accelerated finalize when ZERO segments and ZERO lakes touched the tile (80-95% of L0..L7 tiles).
  (func (export "finalizeSimple") (param $waterLevelM f64) (result i32)
    (local $idx i32) (local $off8 i32)
    (local $hf f32) (local $h64 f64) (local $minH f64) (local $maxH f64)
    (local $hf4 v128) (local $min4 v128) (local $max4 v128)
    (local $anyWater i32) (local $r i32) (local $c i32) (local $m i32)
    (local $out f64) (local $wl32 f32) (local $nan32 f32)
    (local $wl2 v128) (local $bm i32) (local $mOff i32)

    (local.set $min4 (f32x4.splat (f32.const inf)))
    (local.set $max4 (f32x4.splat (f32.const -inf)))
    (local.set $idx (i32.const 0))
    (loop $hLoop
      (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
      (local.set $hf4
        (f32x4.demote_f64x2_zero (v128.load offset=0 (local.get $off8))))
      (i64.store offset=41504 (i32.shl (local.get $idx) (i32.const 2)) (i64x2.extract_lane 0 (local.get $hf4)))
      (local.set $min4 (f32x4.min (local.get $min4) (local.get $hf4)))
      (local.set $max4 (f32x4.max (local.get $max4) (local.get $hf4)))
      (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
      (br_if $hLoop (i32.lt_u (local.get $idx) (i32.const 4488))))

    (local.set $minH
      (f64.promote_f32
        (f32.min (f32x4.extract_lane 0 (local.get $min4)) (f32x4.extract_lane 1 (local.get $min4)))))
    (local.set $maxH
      (f64.promote_f32
        (f32.max (f32x4.extract_lane 0 (local.get $max4)) (f32x4.extract_lane 1 (local.get $max4)))))

    ;; Tail idx = 4488
    (local.set $hf (f32.demote_f64 (f64.load offset=35904 (i32.const 0))))
    (f32.store offset=59456 (i32.const 0) (local.get $hf))
    (local.set $h64 (f64.promote_f32 (local.get $hf)))
    (if (f64.lt (local.get $h64) (local.get $minH)) (then (local.set $minH (local.get $h64))))
    (if (f64.gt (local.get $h64) (local.get $maxH)) (then (local.set $maxH (local.get $h64))))

    (f64.store offset=89056 (i32.const 0) (local.get $minH))
    (f64.store offset=89064 (i32.const 0) (local.get $maxH))
    (if (f64.gt (local.get $minH) (f64.add (local.get $waterLevelM) (f64.const 1)))
      (then (return (i32.const 0))))

    (local.set $anyWater (i32.const 0))
    (local.set $wl32 (f32.demote_f64 (local.get $waterLevelM)))
    (local.set $nan32 (f32.const nan))
    (local.set $wl2 (f64x2.splat (local.get $waterLevelM)))
    (local.set $m (i32.const 0))
    (local.set $r (i32.const 1))
    (block $rDone
      (loop $rLoop
        (br_if $rDone (i32.gt_u (local.get $r) (i32.const 65)))
        (local.set $idx (i32.add (i32.mul (local.get $r) (i32.const 67)) (i32.const 1)))
        (local.set $c (i32.const 1))
        (block $cDone
          (loop $cLoop
            (br_if $cDone (i32.gt_u (local.get $c) (i32.const 64)))
            (local.set $bm
              (i64x2.bitmask
                (f64x2.lt (v128.load offset=0 align=8 (i32.shl (local.get $idx) (i32.const 3))) (local.get $wl2))))
            (local.set $mOff (i32.shl (local.get $m) (i32.const 2)))
            (i32.store offset=76368 align=2 (i32.shl (local.get $m) (i32.const 1)) (i32.const 0))
            (i32.store16 offset=84824 align=1 (local.get $m)
              (i32.or (i32.and (local.get $bm) (i32.const 1)) (i32.shl (i32.and (local.get $bm) (i32.const 2)) (i32.const 7))))
            (if (local.get $bm) (then (local.set $anyWater (i32.const 1))))
            (f32.store offset=59464 (local.get $mOff)
              (select (local.get $wl32) (local.get $nan32) (i32.and (local.get $bm) (i32.const 1))))
            (f32.store offset=59468 (local.get $mOff)
              (select (local.get $wl32) (local.get $nan32) (i32.and (local.get $bm) (i32.const 2))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 2)))
            (local.set $m (i32.add (local.get $m) (i32.const 2)))
            (local.set $c (i32.add (local.get $c) (i32.const 2)))
            (br $cLoop)))
        ;; Tail c = 65
        (local.set $out (f64.load offset=0 (i32.shl (local.get $idx) (i32.const 3))))
        (i32.store16 offset=76368 (i32.shl (local.get $m) (i32.const 1)) (i32.const 0))
        (if (f64.lt (local.get $out) (local.get $waterLevelM))
          (then
            (i32.store8 offset=84824 (local.get $m) (i32.const 1))
            (f32.store offset=59464 (i32.shl (local.get $m) (i32.const 2)) (local.get $wl32))
            (local.set $anyWater (i32.const 1)))
          (else
            (i32.store8 offset=84824 (local.get $m) (i32.const 0))
            (f32.store offset=59464 (i32.shl (local.get $m) (i32.const 2)) (local.get $nan32))))
        (local.set $m (i32.add (local.get $m) (i32.const 1)))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rLoop)))
    (local.get $anyWater))
)
