;; Hand-written WebAssembly Text (WAT) deterministic thermal column & rim-cascade kernel
;; for @arcward/sim (`packages/sim/src/thermals/wasm/thermals-kernel.wat`, #1475).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load on
;; main thread, Web Workers, and Node) with ZERO external imports and bit-exact IEEE-754 f64/i32 parity.
;;
;; Memory layout (2 pages = 128 KiB, statically bounds up to MAX_COLS = 512 columns & cascades):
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

  ;; Clamp helper: min(max(v, 0), 1)
  (func $clamp01 (param $x f64) (result f64)
    (if (result f64) (f64.ne (local.get $x) (local.get $x))
      (then (f64.const 0))
      (else
        (f64.min (f64.const 1) (f64.max (f64.const 0) (local.get $x)))
      )
    )
  )

  ;; Exact JS-matching smoothstep(e0, e1, x)
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (i32.or
          (i32.eqz (f64.gt (local.get $e1) (local.get $e0)))
          (f64.ne (local.get $x) (local.get $x)))
      (then (return (f64.const 0)))
    )
    (local.set $t
      (call $clamp01
        (f64.div
          (f64.sub (local.get $x) (local.get $e0))
          (f64.sub (local.get $e1) (local.get $e0))
        )
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))
    )
  )

  ;; Exact fmod(x, m): x - trunc(x / m) * m (matching JS `%` operator)
  (func $fmod (param $x f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $x)
      (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))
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

  ;; Exact `@arcward/core` deltaPosS(colTs0, colS, posTs0, posS, C)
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

  ;; Exact FNV-1a 32-bit over 4 bytes of $val
  (func $fnv1a32 (param $seed i32) (param $val i32) (result i32)
    (local $h i32)
    (local.set $h (i32.mul (i32.xor (local.get $seed) (i32.and (local.get $val) (i32.const 255))) (i32.const 0x01000193)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 8)) (i32.const 255))) (i32.const 0x01000193)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 16)) (i32.const 255))) (i32.const 0x01000193)))
    (i32.mul (i32.xor (local.get $h) (i32.and (i32.shr_u (local.get $val) (i32.const 24)) (i32.const 255))) (i32.const 0x01000193))
  )

  (func $splitmix32_unit (param $state i32) (result f64)
    (local $z i32)
    (local.set $z (i32.mul (i32.xor (local.get $state) (i32.shr_u (local.get $state) (i32.const 16))) (i32.const 0x85ebca6b)))
    (local.set $z (i32.mul (i32.xor (local.get $z) (i32.shr_u (local.get $z) (i32.const 13))) (i32.const 0xc2b2ae35)))
    (local.set $z (i32.xor (local.get $z) (i32.shr_u (local.get $z) (i32.const 16))))
    (f64.div (f64.convert_i32_u (local.get $z)) (f64.const 4294967296))
  )

  ;; Evaluates active columns [0..$count) matching field.ts lines 485-526 bit-for-bit.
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
    (local $colRadius f64)
    (local $colHeight f64)
    (local $colLift f64)
    (local $colCond f64)
    (local $zAbove f64)
    (local $ds f64)
    (local $du f64)
    (local $distSq f64)
    (local $maxR2 f64)
    (local $uR f64)
    (local $radial f64)
    (local $vert f64)
    (local $densityScale f64)
    (local $contrib f64)
    (local $kind i32)

    (local.set $spireLift (f64.const 0))
    (local.set $cascadeLift (f64.const 0))
    (local.set $waterfallLift (f64.const 0))
    (local.set $i (i32.const 0))

    (block $break
      (loop $loop
        (br_if $break (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (local.set $colRadius (f64.load offset=16384 (local.get $off)))
        (local.set $colHeight (f64.load offset=20480 (local.get $off)))
        (local.set $colLift (f64.load offset=24576 (local.get $off)))
        (local.set $colCond (f64.load offset=28672 (local.get $off)))

        (if
          (i32.and
            (i32.and
              (f64.gt (local.get $colRadius) (f64.const 0))
              (f64.gt (local.get $colHeight) (f64.const 0))
            )
            (i32.and
              (f64.gt (local.get $colLift) (f64.const 0))
              (f64.gt (local.get $colCond) (f64.const 0))
            )
          )
          (then
            (local.set $zAbove
              (f64.sub (local.get $posH) (f64.load offset=12288 (local.get $off)))
            )
            (if
              (i32.and
                (f64.ge (local.get $zAbove) (f64.const -40))
                (f64.lt (local.get $zAbove) (local.get $colHeight))
              )
              (then
                (local.set $ds
                  (call $delta_pos_s
                    (f64.load offset=0 (local.get $off))
                    (f64.load offset=4096 (local.get $off))
                    (local.get $posTs0)
                    (local.get $posS)
                    (local.get $c)
                  )
                )
                (local.set $du
                  (f64.sub (local.get $posU) (f64.load offset=8192 (local.get $off)))
                )
                (local.set $distSq
                  (f64.add
                    (f64.mul (local.get $ds) (local.get $ds))
                    (f64.mul (local.get $du) (local.get $du))
                  )
                )
                (local.set $maxR2
                  (f64.mul (f64.const 4) (f64.mul (local.get $colRadius) (local.get $colRadius)))
                )
                (if (f64.lt (local.get $distSq) (local.get $maxR2))
                  (then
                    (local.set $uR
                      (f64.sub (f64.const 1) (f64.div (local.get $distSq) (local.get $maxR2)))
                    )
                    (local.set $radial
                      (f64.mul (f64.mul (local.get $uR) (local.get $uR)) (local.get $uR))
                    )
                    (local.set $vert
                      (f64.mul
                        (call $smoothstep (f64.const -40) (f64.const 20) (local.get $zAbove))
                        (f64.sub
                          (f64.const 1)
                          (call $smoothstep
                            (f64.mul (local.get $colHeight) (f64.const 0.75))
                            (local.get $colHeight)
                            (local.get $zAbove)
                          )
                        )
                      )
                    )
                    (if (f64.gt (local.get $vert) (f64.const 0))
                      (then
                        (local.set $kind
                          (i32.load8_u offset=32768 (local.get $i))
                        )
                        (local.set $densityScale
                          (if (result f64) (i32.eqz (local.get $kind))
                            (then
                              (f64.max
                                (f64.mul (local.get $spireEmAssistFloor) (local.get $colCond))
                                (local.get $rhoFactor)
                              )
                            )
                            (else (local.get $rhoFactor))
                          )
                        )
                        (local.set $contrib
                          (f64.mul
                            (f64.mul
                              (f64.mul (local.get $colLift) (local.get $colCond))
                              (f64.mul (local.get $radial) (local.get $vert))
                            )
                            (local.get $densityScale)
                          )
                        )
                        (if (i32.eqz (local.get $kind))
                          (then
                            (local.set $spireLift (f64.add (local.get $spireLift) (local.get $contrib)))
                          )
                          (else
                            (if (i32.eq (local.get $kind) (i32.const 1))
                              (then
                                (local.set $cascadeLift (f64.add (local.get $cascadeLift) (local.get $contrib)))
                              )
                              (else
                                (local.set $waterfallLift (f64.add (local.get $waterfallLift) (local.get $contrib)))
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
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (f64.store offset=33280 (i32.const 0) (local.get $spireLift))
    (f64.store offset=33288 (i32.const 0) (local.get $cascadeLift))
    (f64.store offset=33296 (i32.const 0) (local.get $waterfallLift))
  )

  ;; Scans deterministic rim-cascade cells for one rim side (+1 or -1), deduplicates modulo $cellCount,
  ;; and writes surviving columns into CASC_* arrays (appending from $outStart up to max 512). Returns new count.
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
    (local $rng i32)
    (local $r0 f64) (local $r1 f64) (local $r2 f64) (local $r3 f64)
    (local $sAbs f64)
    (local $ts0 f64)
    (local $s f64)
    (local $inset f64)
    (local $u f64)
    (local $rad f64)
    (local $ds f64)
    (local $du f64)
    (local $lim f64)
    (local $rawH f64)
    (local $outIdx i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $k i32)
    (local $dup i32)

    (local.set $outIdx (local.get $outStart))
    (local.set $sideTag
      (if (result i32) (i32.gt_s (local.get $side) (i32.const 0))
        (then (i32.const 0x504c5553))
        (else (i32.const 0x4d494e53))
      )
    )
    (local.set $seedSide (call $fnv1a32 (local.get $baseSeed) (local.get $sideTag)))
    (local.set $dc (i32.sub (i32.const 0) (local.get $spanCells)))

    (block $break
      (loop $loop
        (br_if $break (i32.gt_s (local.get $dc) (local.get $spanCells)))
        (br_if $break (i32.ge_s (local.get $outIdx) (i32.const 512)))

        ;; Positive modulo for (centerCell + dc) % cellCount
        (local.set $cellIdx
          (i32.rem_s (i32.add (local.get $centerCell) (local.get $dc)) (local.get $cellCount))
        )
        (if (i32.lt_s (local.get $cellIdx) (i32.const 0))
          (then (local.set $cellIdx (i32.add (local.get $cellIdx) (local.get $cellCount))))
        )

        ;; Dedup against entries emitted on this side [outStart .. outIdx)
        (local.set $dup (i32.const 0))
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

        (if (i32.eqz (local.get $dup))
          (then
            (local.set $rng (call $fnv1a32 (local.get $seedSide) (local.get $cellIdx)))
            (local.set $rng (i32.add (local.get $rng) (i32.const 0x9e3779b9)))
            (local.set $r0 (call $splitmix32_unit (local.get $rng)))
            (local.set $rng (i32.add (local.get $rng) (i32.const 0x9e3779b9)))
            (local.set $r1 (call $splitmix32_unit (local.get $rng)))
            (local.set $rng (i32.add (local.get $rng) (i32.const 0x9e3779b9)))
            (local.set $r2 (call $splitmix32_unit (local.get $rng)))
            (local.set $rng (i32.add (local.get $rng) (i32.const 0x9e3779b9)))
            (local.set $r3 (call $splitmix32_unit (local.get $rng)))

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
