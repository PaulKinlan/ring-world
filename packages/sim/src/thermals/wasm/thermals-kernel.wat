;; Hand-written WebAssembly Text (WAT) Fixed-Width v128 SIMD thermal column & rim-cascade kernel
;; for @arcward/sim (`packages/sim/src/thermals/wasm/thermals-kernel.wat`, #1475, #6151).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load on
;; main thread, Web Workers, and Node) with ZERO external imports, ZERO Relaxed SIMD,
;; and bit-exact IEEE-754 f64/i32 parity.
;;
;; Memory layout (2 pages = 128 KiB, statically bounds up to MAX_COLS = 512 columns & cascades,
;; every 512-slot f64 array is 4,096 B = 16-byte aligned for 2-wide f64x2 v128.load/store):
;;   0      ..  4095 : COL_TS0[512]       (f64)
;;   4096   ..  8191 : COL_S[512]         (f64)
;;   8192   .. 12287 : COL_U[512]         (f64)
;;   12288  .. 16383 : COL_H[512]         (f64)
;;   16384  .. 20479 : COL_RADIUS[512]    (f64)
;;   20480  .. 24575 : COL_HEIGHT[512]    (f64)
;;   24576  .. 28671 : COL_PEAK_LIFT[512] (f64)
;;   28672  .. 32767 : COL_COND_SCALE[512](f64)
;;   32768  .. 33279 : COL_KIND[512]      (u8: 0=spire, 1=cascade, 2=waterfall)
;;   33280  .. 33311 : OUT_LIFTS[4]       (f64: [0]=spire, [1]=cascadeOnly, [2]=waterfall)
;;   36864  .. 40959 : CASC_TS0[512]      (f64)
;;   40960  .. 45055 : CASC_S[512]        (f64)
;;   45056  .. 49151 : CASC_U[512]        (f64)
;;   49152  .. 53247 : CASC_RADIUS[512]   (f64)
;;   53248  .. 57343 : CASC_HEIGHT[512]   (f64)
;;   57344  .. 59391 : CASC_CELL[512]     (i32)
;;   59392  .. 61439 : CASC_SIDE[512]     (i32: 1=pos, -1=neg)
(module
  (memory (export "mem") 2 16)

  ;; Clamp helper: min(max(v, 0), 1) in 2-wide f64x2 (NaN -> +0.0)
  (func $clamp01_x2 (param $x v128) (result v128)
    (local $clamped v128)
    (local.set $clamped
      (f64x2.min
        (v128.const f64x2 1.0 1.0)
        (f64x2.max (v128.const f64x2 0.0 0.0) (local.get $x))
      )
    )
    (v128.and (local.get $clamped) (f64x2.eq (local.get $x) (local.get $x)))
  )

  ;; Exact JS-matching smoothstep(e0, e1, x) in 2-wide f64x2
  (func $smoothstep_x2 (param $e0 v128) (param $e1 v128) (param $x v128) (result v128)
    (local $valid v128)
    (local $t v128)
    (local $t2 v128)
    (local.set $valid
      (v128.and
        (f64x2.gt (local.get $e1) (local.get $e0))
        (f64x2.eq (local.get $x) (local.get $x))
      )
    )
    (if (i32.eqz (v128.any_true (local.get $valid)))
      (then (return (v128.const f64x2 0.0 0.0)))
    )
    (local.set $t
      (call $clamp01_x2
        (f64x2.div
          (f64x2.sub (local.get $x) (local.get $e0))
          (f64x2.sub (local.get $e1) (local.get $e0))
        )
      )
    )
    (local.set $t2 (f64x2.mul (local.get $t) (local.get $t)))
    (v128.and
      (f64x2.mul
        (local.get $t2)
        (f64x2.sub (v128.const f64x2 3.0 3.0) (f64x2.mul (v128.const f64x2 2.0 2.0) (local.get $t)))
      )
      (local.get $valid)
    )
  )

  ;; Exact fmod(x, m): x - trunc(x / m) * m (matching JS `%` operator)
  (func $fmod (param $x f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $x)
      (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))
    )
  )

  ;; Exact 2-wide fmod(x, m) in f64x2
  (func $fmod_x2 (param $x v128) (param $m v128) (result v128)
    (f64x2.sub
      (local.get $x)
      (f64x2.mul (f64x2.trunc (f64x2.div (local.get $x) (local.get $m))) (local.get $m))
    )
  )

  ;; Positive modulo matching `@arcward/core` floorMod(x, m) for m > 0
  (func $floor_mod_f64 (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r (call $fmod (local.get $x) (local.get $m)))
    (if (f64.lt (local.get $r) (f64.const 0))
      (then (local.set $r (f64.add (local.get $r) (local.get $m))))
    )
    (if (f64.ge (local.get $r) (local.get $m))
      (then (local.set $r (f64.const 0)))
    )
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (local.get $r)
  )

  ;; Exact `@arcward/core` deltaPosS(colTs0, colS, posTs0, posS, C) in scalar
  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64)
    (param $bTs0 f64) (param $bS f64)
    (param $c f64)
    (result f64)
    (local $tiles f64)
    (local $dt f64)
    (local $halfTiles f64)
    (local $raw f64)
    (local $d f64)
    (local $halfC f64)
    (local.set $tiles (f64.div (local.get $c) (f64.const 64)))
    (local.set $dt
      (call $fmod (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles))
    )
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $raw
      (f64.add
        (f64.mul (local.get $dt) (f64.const 64))
        (f64.sub (local.get $bS) (local.get $aS))
      )
    )
    (local.set $d (call $fmod (local.get $raw) (local.get $c)))
    (local.set $halfC (f64.mul (local.get $c) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $c))))
        )
      )
    )
    (if (f64.eq (local.get $d) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (local.get $d)
  )

  ;; Exact 2-wide `@arcward/core` deltaPosS in f64x2
  (func $delta_pos_s_x2
    (param $aTs0 v128) (param $aS v128)
    (param $bTs0 v128) (param $bS v128)
    (param $tiles v128) (param $halfTiles v128)
    (param $c v128) (param $halfC v128)
    (result v128)
    (local $dt v128)
    (local $raw v128)
    (local $d v128)
    (local.set $dt
      (call $fmod_x2 (f64x2.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles))
    )
    (local.set $dt
      (v128.bitselect
        (f64x2.sub (local.get $dt) (local.get $tiles))
        (local.get $dt)
        (f64x2.gt (local.get $dt) (local.get $halfTiles))
      )
    )
    (local.set $dt
      (v128.bitselect
        (f64x2.add (local.get $dt) (local.get $tiles))
        (local.get $dt)
        (f64x2.lt (local.get $dt) (f64x2.neg (local.get $halfTiles)))
      )
    )
    (local.set $raw
      (f64x2.add
        (f64x2.mul (local.get $dt) (v128.const f64x2 64.0 64.0))
        (f64x2.sub (local.get $bS) (local.get $aS))
      )
    )
    (local.set $d (call $fmod_x2 (local.get $raw) (local.get $c)))
    (local.set $d
      (v128.bitselect
        (f64x2.sub (local.get $d) (local.get $c))
        (local.get $d)
        (f64x2.gt (local.get $d) (local.get $halfC))
      )
    )
    (v128.bitselect
      (f64x2.add (local.get $d) (local.get $c))
      (local.get $d)
      (f64x2.le (local.get $d) (f64x2.neg (local.get $halfC)))
    )
  )

  ;; Exact FNV-1a 32-bit over 4 bytes of $val
  (func $fnv1a32 (param $seed i32) (param $val i32) (result i32)
    (local $h i32)
    (local.set $h (i32.mul (i32.xor (local.get $seed) (i32.and (local.get $val) (i32.const 255))) (i32.const 0x01000193)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 8)) (i32.const 255))) (i32.const 0x01000193)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 16)) (i32.const 255))) (i32.const 0x01000193)))
    (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 24)) (i32.const 255))) (i32.const 0x01000193))
  )

  ;; Evaluates active columns [0..$count) in 2-wide Fixed-Width f64x2 SIMD matching field.ts bit-for-bit.
  ;; Caller ensures slot $count (if odd and < 512) has COL_RADIUS[$count] = 0.
  ;; Writes totals into OUT_LIFTS (byte offset 33280: [0]=spire, [1]=cascade, [2]=waterfall).
  (func (export "evalThermalColumnsBatch")
    (param $count i32)
    (param $posTs0 f64) (param $posS f64) (param $posU f64) (param $posH f64)
    (param $c f64) (param $rhoFactor f64) (param $spireEmAssistFloor f64)
    (local $i i32)
    (local $off i32)
    (local $spireLift f64)
    (local $cascadeLift f64)
    (local $waterfallLift f64)
    (local $posTs0_2 v128) (local $posS_2 v128) (local $posU_2 v128) (local $posH_2 v128)
    (local $c2 v128) (local $halfC2 v128) (local $tiles2 v128) (local $halfTiles2 v128)
    (local $rho2 v128) (local $assist2 v128)
    (local $colRadius2 v128) (local $colHeight2 v128) (local $colLift2 v128) (local $colCond2 v128)
    (local $zAbove2 v128) (local $mask v128)
    (local $ds2 v128) (local $du2 v128) (local $distSq2 v128) (local $maxR2 v128)
    (local $uR2 v128) (local $radial2 v128) (local $vert2 v128)
    (local $kindPair i32) (local $k0 i32) (local $k1 i32)
    (local $spireMask v128) (local $densityScale2 v128) (local $contrib2 v128)
    (local $c0 f64) (local $c1 f64)

    (local.set $spireLift (f64.const 0))
    (local.set $cascadeLift (f64.const 0))
    (local.set $waterfallLift (f64.const 0))

    (local.set $posTs0_2 (f64x2.splat (local.get $posTs0)))
    (local.set $posS_2 (f64x2.splat (local.get $posS)))
    (local.set $posU_2 (f64x2.splat (local.get $posU)))
    (local.set $posH_2 (f64x2.splat (local.get $posH)))
    (local.set $c2 (f64x2.splat (local.get $c)))
    (local.set $halfC2 (f64x2.mul (local.get $c2) (v128.const f64x2 0.5 0.5)))
    (local.set $tiles2 (f64x2.div (local.get $c2) (v128.const f64x2 64.0 64.0)))
    (local.set $halfTiles2 (f64x2.mul (local.get $tiles2) (v128.const f64x2 0.5 0.5)))
    (local.set $rho2 (f64x2.splat (local.get $rhoFactor)))
    (local.set $assist2 (f64x2.splat (local.get $spireEmAssistFloor)))
    (local.set $i (i32.const 0))

    (block $break
      (loop $loop
        (br_if $break (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (local.set $colRadius2 (v128.load offset=16384 (local.get $off)))
        (local.set $colHeight2 (v128.load offset=20480 (local.get $off)))
        (local.set $colLift2 (v128.load offset=24576 (local.get $off)))
        (local.set $colCond2 (v128.load offset=28672 (local.get $off)))

        (local.set $mask
          (v128.and
            (v128.and
              (f64x2.gt (local.get $colRadius2) (v128.const f64x2 0.0 0.0))
              (f64x2.gt (local.get $colHeight2) (v128.const f64x2 0.0 0.0))
            )
            (v128.and
              (f64x2.gt (local.get $colLift2) (v128.const f64x2 0.0 0.0))
              (f64x2.gt (local.get $colCond2) (v128.const f64x2 0.0 0.0))
            )
          )
        )
        (if (v128.any_true (local.get $mask))
          (then
            (local.set $zAbove2
              (f64x2.sub (local.get $posH_2) (v128.load offset=12288 (local.get $off)))
            )
            (local.set $mask
              (v128.and
                (local.get $mask)
                (v128.and
                  (f64x2.ge (local.get $zAbove2) (v128.const f64x2 -40.0 -40.0))
                  (f64x2.lt (local.get $zAbove2) (local.get $colHeight2))
                )
              )
            )
            (if (v128.any_true (local.get $mask))
              (then
                (local.set $ds2
                  (call $delta_pos_s_x2
                    (v128.load offset=0 (local.get $off))
                    (v128.load offset=4096 (local.get $off))
                    (local.get $posTs0_2)
                    (local.get $posS_2)
                    (local.get $tiles2)
                    (local.get $halfTiles2)
                    (local.get $c2)
                    (local.get $halfC2)
                  )
                )
                (local.set $du2
                  (f64x2.sub (local.get $posU_2) (v128.load offset=8192 (local.get $off)))
                )
                (local.set $distSq2
                  (f64x2.add
                    (f64x2.mul (local.get $ds2) (local.get $ds2))
                    (f64x2.mul (local.get $du2) (local.get $du2))
                  )
                )
                (local.set $maxR2
                  (f64x2.mul
                    (v128.const f64x2 4.0 4.0)
                    (f64x2.mul (local.get $colRadius2) (local.get $colRadius2))
                  )
                )
                (local.set $mask
                  (v128.and (local.get $mask) (f64x2.lt (local.get $distSq2) (local.get $maxR2)))
                )
                (if (v128.any_true (local.get $mask))
                  (then
                    (local.set $uR2
                      (f64x2.sub
                        (v128.const f64x2 1.0 1.0)
                        (f64x2.div (local.get $distSq2) (local.get $maxR2))
                      )
                    )
                    (local.set $radial2
                      (f64x2.mul (f64x2.mul (local.get $uR2) (local.get $uR2)) (local.get $uR2))
                    )
                    (local.set $vert2
                      (f64x2.mul
                        (call $smoothstep_x2
                          (v128.const f64x2 -40.0 -40.0)
                          (v128.const f64x2 20.0 20.0)
                          (local.get $zAbove2)
                        )
                        (f64x2.sub
                          (v128.const f64x2 1.0 1.0)
                          (call $smoothstep_x2
                            (f64x2.mul (local.get $colHeight2) (v128.const f64x2 0.75 0.75))
                            (local.get $colHeight2)
                            (local.get $zAbove2)
                          )
                        )
                      )
                    )
                    (local.set $mask
                      (v128.and (local.get $mask) (f64x2.gt (local.get $vert2) (v128.const f64x2 0.0 0.0)))
                    )
                    (if (v128.any_true (local.get $mask))
                      (then
                        (local.set $kindPair (i32.load16_u offset=32768 (local.get $i)))
                        (local.set $k0 (i32.and (local.get $kindPair) (i32.const 255)))
                        (local.set $k1 (i32.shr_u (local.get $kindPair) (i32.const 8)))
                        (local.set $spireMask
                          (i64x2.eq
                            (i64x2.replace_lane 1
                              (i64x2.replace_lane 0 (v128.const i64x2 0 0) (i64.extend_i32_u (local.get $k0)))
                              (i64.extend_i32_u (local.get $k1))
                            )
                            (v128.const i64x2 0 0)
                          )
                        )
                        (local.set $densityScale2
                          (v128.bitselect
                            (f64x2.max
                              (f64x2.mul (local.get $assist2) (local.get $colCond2))
                              (local.get $rho2)
                            )
                            (local.get $rho2)
                            (local.get $spireMask)
                          )
                        )
                        (local.set $contrib2
                          (v128.and
                            (f64x2.mul
                              (f64x2.mul
                                (f64x2.mul (local.get $colLift2) (local.get $colCond2))
                                (f64x2.mul (local.get $radial2) (local.get $vert2))
                              )
                              (local.get $densityScale2)
                            )
                            (local.get $mask)
                          )
                        )
                        (if (i32.ne (i32.wrap_i64 (i64x2.extract_lane 0 (local.get $mask))) (i32.const 0))
                          (then
                            (local.set $c0 (f64x2.extract_lane 0 (local.get $contrib2)))
                            (if (i32.eqz (local.get $k0))
                              (then (local.set $spireLift (f64.add (local.get $spireLift) (local.get $c0))))
                              (else
                                (if (i32.eq (local.get $k0) (i32.const 1))
                                  (then (local.set $cascadeLift (f64.add (local.get $cascadeLift) (local.get $c0))))
                                  (else (local.set $waterfallLift (f64.add (local.get $waterfallLift) (local.get $c0))))
                                )
                              )
                            )
                          )
                        )
                        (if (i32.ne (i32.wrap_i64 (i64x2.extract_lane 1 (local.get $mask))) (i32.const 0))
                          (then
                            (local.set $c1 (f64x2.extract_lane 1 (local.get $contrib2)))
                            (if (i32.eqz (local.get $k1))
                              (then (local.set $spireLift (f64.add (local.get $spireLift) (local.get $c1))))
                              (else
                                (if (i32.eq (local.get $k1) (i32.const 1))
                                  (then (local.set $cascadeLift (f64.add (local.get $cascadeLift) (local.get $c1))))
                                  (else (local.set $waterfallLift (f64.add (local.get $waterfallLift) (local.get $c1))))
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $loop)
      )
    )

    (f64.store offset=33280 (i32.const 0) (local.get $spireLift))
    (f64.store offset=33288 (i32.const 0) (local.get $cascadeLift))
    (f64.store offset=33296 (i32.const 0) (local.get $waterfallLift))
  )

  ;; Scans deterministic rim-cascade cells for one rim side (+1 or -1), deduplicates modulo $cellCount,
  ;; vectorizes 4x splitmix32 RNG + f64x2 unit/radius/height math, and writes surviving columns into CASC_*.
  (func (export "scanRimCascadeSide")
    (param $outStart i32)
    (param $side i32)
    (param $baseSeed i32)
    (param $centerCell i32)
    (param $spanCells i32)
    (param $cellCount i32)
    (param $cellM f64)
    (param $c f64)
    (param $halfW f64)
    (param $rimBandM f64)
    (param $posTs0 f64) (param $posS f64) (param $posU f64)
    (param $queryRadiusM f64)
    (param $cascadeRadiusM f64)
    (param $cascadeMaxHeightM f64)
    (param $topM f64)
    (result i32)
    (local $dc i32)
    (local $cellIdx i32)
    (local $sideTag i32)
    (local $seedSide i32)
    (local $needDedup i32)
    (local $rng i32)
    (local $z4 v128) (local $r01 v128) (local $r23 v128)
    (local $r0 f64) (local $r1 f64) (local $r2 f64) (local $r3 f64)
    (local $sAbs f64) (local $ts0 f64) (local $s f64)
    (local $inset f64) (local $u f64) (local $rad f64)
    (local $ds f64) (local $du f64) (local $lim f64) (local $rawH f64)
    (local $outIdx i32) (local $off8 i32) (local $off4 i32)
    (local $k i32) (local $dup i32)

    (local.set $outIdx (local.get $outStart))
    (local.set $sideTag
      (if (result i32) (i32.gt_s (local.get $side) (i32.const 0))
        (then (i32.const 0x504c5553))
        (else (i32.const 0x4d494e53))
      )
    )
    (local.set $seedSide (call $fnv1a32 (local.get $baseSeed) (local.get $sideTag)))
    (local.set $needDedup
      (i32.gt_s
        (i32.add (i32.shl (local.get $spanCells) (i32.const 1)) (i32.const 1))
        (local.get $cellCount)
      )
    )
    (local.set $dc (i32.sub (i32.const 0) (local.get $spanCells)))

    (block $break
      (loop $loop
        (br_if $break (i32.gt_s (local.get $dc) (local.get $spanCells)))
        (br_if $break (i32.ge_s (local.get $outIdx) (i32.const 512)))

        (local.set $cellIdx
          (i32.rem_s (i32.add (local.get $centerCell) (local.get $dc)) (local.get $cellCount))
        )
        (if (i32.lt_s (local.get $cellIdx) (i32.const 0))
          (then (local.set $cellIdx (i32.add (local.get $cellIdx) (local.get $cellCount))))
        )

        (local.set $dup (i32.const 0))
        (if (local.get $needDedup)
          (then
            (local.set $k (local.get $outStart))
            (block $dedupDone
              (loop $dedupLoop
                (br_if $dedupDone (i32.ge_s (local.get $k) (local.get $outIdx)))
                (if (i32.eq (i32.load offset=57344 (i32.shl (local.get $k) (i32.const 2))) (local.get $cellIdx))
                  (then
                    (local.set $dup (i32.const 1))
                    (br $dedupDone)
                  )
                )
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $dedupLoop)
              )
            )
          )
        )

        (if (i32.eqz (local.get $dup))
          (then
            (local.set $rng (call $fnv1a32 (local.get $seedSide) (local.get $cellIdx)))
            ;; 4x SplitMix32 in one i32x4 SIMD pass: [rng+K, rng+2K, rng+3K, rng+4K]
            (local.set $z4
              (i32x4.add
                (i32x4.splat (local.get $rng))
                (v128.const i32x4 0x9e3779b9 0x3c6ef372 0xdaa66d2b 0x78dde6e4)
              )
            )
            (local.set $z4
              (i32x4.mul
                (v128.xor (local.get $z4) (i32x4.shr_u (local.get $z4) (i32.const 16)))
                (i32x4.splat (i32.const 0x85ebca6b))
              )
            )
            (local.set $z4
              (i32x4.mul
                (v128.xor (local.get $z4) (i32x4.shr_u (local.get $z4) (i32.const 13)))
                (i32x4.splat (i32.const 0xc2b2ae35))
              )
            )
            (local.set $z4 (v128.xor (local.get $z4) (i32x4.shr_u (local.get $z4) (i32.const 16))))

            (local.set $r01
              (f64x2.div
                (f64x2.convert_low_i32x4_u (local.get $z4))
                (v128.const f64x2 4294967296.0 4294967296.0)
              )
            )
            (local.set $r23
              (f64x2.div
                (f64x2.convert_low_i32x4_u (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $z4) (local.get $z4)))
                (v128.const f64x2 4294967296.0 4294967296.0)
              )
            )
            (local.set $r0 (f64x2.extract_lane 0 (local.get $r01)))
            (local.set $r1 (f64x2.extract_lane 1 (local.get $r01)))
            (local.set $r2 (f64x2.extract_lane 0 (local.get $r23)))
            (local.set $r3 (f64x2.extract_lane 1 (local.get $r23)))

            (local.set $sAbs
              (call $floor_mod_f64
                (f64.mul
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cellIdx)) (f64.const 0.15))
                    (f64.mul (f64.const 0.7) (local.get $r0))
                  )
                  (local.get $cellM)
                )
                (local.get $c)
              )
            )
            (local.set $ts0 (f64.floor (f64.div (local.get $sAbs) (f64.const 64))))
            (local.set $s (f64.sub (local.get $sAbs) (f64.mul (local.get $ts0) (f64.const 64))))
            (local.set $inset
              (f64.min
                (f64.mul (local.get $halfW) (f64.const 0.9))
                (f64.mul
                  (f64.add (f64.const 0.2) (f64.mul (f64.const 0.55) (local.get $r1)))
                  (local.get $rimBandM)
                )
              )
            )
            (local.set $u
              (f64.mul
                (f64.convert_i32_s (local.get $side))
                (f64.sub (local.get $halfW) (local.get $inset))
              )
            )
            (local.set $rad
              (f64.mul
                (local.get $cascadeRadiusM)
                (f64.add (f64.const 0.8) (f64.mul (f64.const 0.4) (local.get $r2)))
              )
            )
            (local.set $ds
              (call $delta_pos_s
                (local.get $posTs0) (local.get $posS)
                (local.get $ts0) (local.get $s)
                (local.get $c)
              )
            )
            (local.set $du (f64.sub (local.get $u) (local.get $posU)))
            (local.set $lim
              (f64.add (local.get $queryRadiusM) (f64.mul (local.get $rad) (f64.const 2)))
            )
            (if
              (f64.le
                (f64.add
                  (f64.mul (local.get $ds) (local.get $ds))
                  (f64.mul (local.get $du) (local.get $du))
                )
                (f64.mul (local.get $lim) (local.get $lim))
              )
              (then
                (local.set $rawH
                  (f64.mul
                    (local.get $cascadeMaxHeightM)
                    (f64.add (f64.const 0.7) (f64.mul (f64.const 0.3) (local.get $r3)))
                  )
                )
                (local.set $off8 (i32.shl (local.get $outIdx) (i32.const 3)))
                (local.set $off4 (i32.shl (local.get $outIdx) (i32.const 2)))
                (f64.store offset=36864 (local.get $off8) (local.get $ts0))
                (f64.store offset=40960 (local.get $off8) (local.get $s))
                (f64.store offset=45056 (local.get $off8) (local.get $u))
                (f64.store offset=49152 (local.get $off8) (local.get $rad))
                (f64.store offset=53248 (local.get $off8)
                  (if (result f64) (f64.gt (local.get $topM) (f64.const 0))
                    (then (f64.min (local.get $topM) (local.get $rawH)))
                    (else (local.get $rawH))
                  )
                )
                (i32.store offset=57344 (local.get $off4) (local.get $cellIdx))
                (i32.store offset=59392 (local.get $off4) (local.get $side))
                (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
              )
            )
          )
        )
        (local.set $dc (i32.add (local.get $dc) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $outIdx)
  )
)
