;; Zero-import <= 4,096 B WAT/WASM placement kernel for @arcward/render `canyon-shimmer`.
;; Fixed 2-page static linear memory (131,072 B), 0 imports, synchronous compilation.
;;
;; Memory map (131,072 B):
;;   0..2047       offsets[256]      (i32 ds, i32 du pairs, 8 B each)
;;   2048..4095    candWorldS[256]   (f64)
;;   4096..6143    candWorldU[256]   (f64)
;;   6144..8191    candTs0[256]      (f64)
;;   8192..10239   candSOff[256]     (f64)
;;   10240..12287  candHalfW[256]    (f64)
;;   12288..14335  candSizeHash[256] (f64)
;;   14336..16383  candH[256]        (f64; JS sampler writes terrain height here)
;;   16384..17407  candGS[256]       (i32)
;;   17408..18431  candGU[256]       (i32)
;;   18432..18435  nextOffset[1]     (i32 cursor for staged prepCanyonCells batches)
;;   24576..40959  veilsF64[256 * 8 f64] (AoS 64 B/veil)
;;   40960..49151  outF32[256 * 8 f32]   (AoS 32 B GPU instance stride)

(module
  (memory (export "mem") 2 2)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (local.get $v) (local.get $v)) (then (return (local.get $lo))))
    (if (f64.eq (f64.abs (local.get $v)) (f64.const inf)) (then (return (local.get $lo))))
    (if (f64.le (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.ge (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (if (f64.eq (local.get $v) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $v)
  )

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64) (local $k f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (i32.and (f64.gt (local.get $a) (f64.const 0.0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (local.get $a))))
    (if (i32.and (f64.gt (local.get $a) (f64.neg (local.get $n))) (f64.lt (local.get $a) (f64.const 0.0)))
      (then
        (local.set $w (f64.add (local.get $a) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $w))))
    (if (i32.and (f64.ge (local.get $a) (local.get $n)) (f64.lt (local.get $a) (f64.mul (local.get $n) (f64.const 2.0))))
      (then
        (local.set $r (f64.sub (local.get $a) (local.get $n)))
        (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
        (return (local.get $r))))
    (local.set $k (f64.floor (f64.div (local.get $a) (local.get $n))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (local.get $k) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $r))))
    (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $floor_mod_unit (param $a f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.floor (local.get $a))))
    (if (f64.ge (local.get $r) (f64.const 1.0)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $is_oneill_strip (param $sNorm f64) (param $pairs f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_unit (local.get $sNorm)))
    (local.set $p (call $floor_mod_unit (f64.mul (local.get $f) (local.get $pairs))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $is_in_oneill_window (param $worldSM f64) (param $circ f64) (param $halfWidthM f64) (param $pairs i32) (result i32)
    (local $pf f64) (local $padM f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pf (f64.convert_i32_s (local.get $pairs)))
    (local.set $padM
      (f64.add (local.get $halfWidthM)
        (f64.mul (f64.div (f64.const 0.015) (local.get $pf)) (local.get $circ))))
    (if (call $is_oneill_strip (call $floor_mod_unit (f64.div (local.get $worldSM) (local.get $circ))) (local.get $pf))
      (then (return (i32.const 1))))
    (if (call $is_oneill_strip (call $floor_mod_unit (f64.div (f64.sub (local.get $worldSM) (local.get $padM)) (local.get $circ))) (local.get $pf))
      (then (return (i32.const 1))))
    (if (call $is_oneill_strip (call $floor_mod_unit (f64.div (f64.add (local.get $worldSM) (local.get $padM)) (local.get $circ))) (local.get $pf))
      (then (return (i32.const 1))))
    (i32.const 0)
  )

  (func $hash2u (param $ix i32) (param $iy i32) (param $seedLow i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor (i32.mul (local.get $ix) (i32.const 374761393)) (i32.mul (local.get $iy) (i32.const 668265263)))
        (i32.mul (local.get $seedLow) (i32.const 1274126177))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.div
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 4294967296.0))
  )

  ;; Export 1: Traverses concentric offsets[startOff..offsetCount-1], filters arid probability & O'Neill windows,
  ;; computes wrapped probe (ts0, sOffsetM, worldU) at candBase + [0..batchCount-1], writes nextOff at 18432,
  ;; and returns batchCount (<= maxBatch, candBase + batchCount <= 256).
  (func (export "prepCanyonCells")
    (param $startOff i32) (param $offsetCount i32) (param $candBase i32) (param $maxBatch i32)
    (param $cellS f64) (param $cellU i32) (param $totalCellsS f64)
    (param $halfW f64) (param $circ f64) (param $seedLow i32) (param $selectChance f64)
    (param $bands i32) (param $tileBaseM f64)
    (result i32)
    (local $i i32) (local $off8 i32) (local $ds i32) (local $du i32)
    (local $gSf f64) (local $gS i32) (local $gU i32) (local $uCenter f64)
    (local $jS f64) (local $jU f64) (local $worldS f64) (local $worldU f64)
    (local $sizeHash f64) (local $halfWidthM f64) (local $wrappedS f64) (local $ts0 f64)
    (local $batchCount i32) (local $slot i32) (local $dst8 i32) (local $dst4 i32)

    (local.set $batchCount (i32.const 0))
    (local.set $i (local.get $startOff))
    (block $done
      (loop $L
        (br_if $done (i32.ge_s (local.get $batchCount) (local.get $maxBatch)))
        (br_if $done (i32.ge_s (local.get $i) (local.get $offsetCount)))
        (local.set $slot (i32.add (local.get $candBase) (local.get $batchCount)))
        (br_if $done (i32.ge_s (local.get $slot) (i32.const 256)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds (i32.load offset=0 (local.get $off8)))
        (local.set $du (i32.load offset=4 (local.get $off8)))
        (local.set $gSf (call $floor_mod (f64.add (local.get $cellS) (f64.convert_i32_s (local.get $ds))) (local.get $totalCellsS)))
        (local.set $gS (i32.wrap_i64 (i64.trunc_f64_s (local.get $gSf))))
        (local.set $gU (i32.add (local.get $cellU) (local.get $du)))
        (local.set $uCenter (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (f64.const 72.0)))

        (if (i32.and
              (f64.le (f64.abs (local.get $uCenter)) (local.get $halfW))
              (f64.le (call $hash2u (local.get $gS) (local.get $gU) (local.get $seedLow)) (local.get $selectChance)))
          (then
            (local.set $jS
              (f64.mul
                (f64.sub
                  (call $hash2u (i32.add (local.get $gS) (i32.const 19)) (i32.sub (local.get $gU) (i32.const 37)) (i32.xor (local.get $seedLow) (i32.const 0x9e3779b9)))
                  (f64.const 0.5))
                (f64.const 0.74)))
            (local.set $jU
              (f64.mul
                (f64.sub
                  (call $hash2u (i32.sub (local.get $gS) (i32.const 41)) (i32.add (local.get $gU) (i32.const 23)) (i32.xor (local.get $seedLow) (i32.const 0x7f4a7c15)))
                  (f64.const 0.5))
                (f64.const 0.74)))
            (local.set $worldS (call $floor_mod (f64.mul (f64.add (f64.add (local.get $gSf) (f64.const 0.5)) (local.get $jS)) (f64.const 72.0)) (local.get $circ)))
            (local.set $worldU (call $clamp (f64.add (local.get $uCenter) (f64.mul (local.get $jU) (f64.const 72.0))) (f64.neg (local.get $halfW)) (local.get $halfW)))
            (local.set $sizeHash (call $hash2u (i32.add (local.get $gS) (i32.const 67)) (i32.add (local.get $gU) (i32.const 29)) (i32.xor (local.get $seedLow) (i32.const 0x243f6a88))))
            (local.set $halfWidthM (f64.add (f64.const 12.0) (f64.mul (local.get $sizeHash) (f64.const 16.0))))

            (if (i32.eqz (call $is_in_oneill_window (local.get $worldS) (local.get $circ) (local.get $halfWidthM) (local.get $bands)))
              (then
                (local.set $wrappedS (call $floor_mod (local.get $worldS) (local.get $circ)))
                (local.set $ts0 (f64.floor (f64.div (local.get $wrappedS) (local.get $tileBaseM))))
                (local.set $dst8 (i32.shl (local.get $slot) (i32.const 3)))
                (local.set $dst4 (i32.shl (local.get $slot) (i32.const 2)))
                (f64.store offset=2048  (local.get $dst8) (local.get $worldS))
                (f64.store offset=4096  (local.get $dst8) (local.get $worldU))
                (f64.store offset=6144  (local.get $dst8) (local.get $ts0))
                (f64.store offset=8192  (local.get $dst8) (f64.sub (local.get $wrappedS) (f64.mul (local.get $ts0) (local.get $tileBaseM))))
                (f64.store offset=10240 (local.get $dst8) (local.get $halfWidthM))
                (f64.store offset=12288 (local.get $dst8) (local.get $sizeHash))
                (i32.store offset=16384 (local.get $dst4) (local.get $gS))
                (i32.store offset=17408 (local.get $dst4) (local.get $gU))
                (local.set $batchCount (i32.add (local.get $batchCount) (i32.const 1)))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )
    (i32.store offset=18432 (i32.const 0) (local.get $i))
    (local.get $batchCount)
  )

  ;; Export 2: Filters probed heights candH[0..probedCount-1] into veilsF64 (24576); returns veilCount.
  (func (export "evalCanyonVeils")
    (param $probedCount i32) (param $cap i32) (param $seedLow i32)
    (result i32)
    (local $idx i32) (local $count i32) (local $off8 i32) (local $off4 i32) (local $dst i32)
    (local $hC f64) (local $gS i32) (local $gU i32)
    (local $hPhase f64) (local $hWarm f64) (local $sizeHash f64)

    (local.set $count (i32.const 0))
    (local.set $dst (i32.const 24576))
    (local.set $idx (i32.const 0))

    (block $done
      (loop $L
        (br_if $done (i32.or (i32.ge_s (local.get $idx) (local.get $probedCount)) (i32.ge_s (local.get $count) (local.get $cap))))
        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $hC (f64.load offset=14336 (local.get $off8)))
        (if (i32.and
              (i32.and (f64.eq (local.get $hC) (local.get $hC)) (f64.ne (f64.abs (local.get $hC)) (f64.const inf)))
              (f64.ge (local.get $hC) (f64.const 2.0)))
          (then
            (local.set $off4 (i32.shl (local.get $idx) (i32.const 2)))
            (local.set $gS (i32.load offset=16384 (local.get $off4)))
            (local.set $gU (i32.load offset=17408 (local.get $off4)))
            (local.set $sizeHash (f64.load offset=12288 (local.get $off8)))
            (local.set $hPhase (call $hash2u (i32.sub (local.get $gS) (i32.const 13)) (i32.add (local.get $gU) (i32.const 53)) (i32.xor (local.get $seedLow) (i32.const 0x85ebca6b))))
            (local.set $hWarm  (call $hash2u (i32.add (local.get $gS) (i32.const 83)) (i32.sub (local.get $gU) (i32.const 47)) (i32.xor (local.get $seedLow) (i32.const 0xc2b2ae35))))

            (f64.store offset=0  (local.get $dst) (f64.load offset=2048  (local.get $off8)))
            (f64.store offset=8  (local.get $dst) (f64.load offset=4096  (local.get $off8)))
            (f64.store offset=16 (local.get $dst) (f64.add (local.get $hC) (f64.const 0.4)))
            (f64.store offset=24 (local.get $dst) (f64.load offset=10240 (local.get $off8)))
            (f64.store offset=32 (local.get $dst) (f64.add (f64.const 10.0) (f64.mul (local.get $sizeHash) (f64.const 14.0))))
            (f64.store offset=40 (local.get $dst) (local.get $hWarm))
            (f64.store offset=48 (local.get $dst) (f64.mul (f64.mul (local.get $hPhase) (f64.const 3.141592653589793)) (f64.const 2.0)))
            (f64.store offset=56 (local.get $dst) (f64.add (f64.const 0.18) (f64.mul (local.get $hWarm) (f64.const 0.16))))

            (local.set $dst (i32.add (local.get $dst) (i32.const 64)))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))
          )
        )
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $L)
      )
    )
    (local.get $count)
  )

  ;; Export 3: Packs `count` cached veils into GPU Float32 storage buffer at 40960 (camS in [0, circ)).
  (func (export "packCanyonVeils")
    (param $count i32) (param $camS f64) (param $camU f64) (param $circ f64)
    (local $i i32) (local $src i32) (local $dst i32)
    (local $half f64) (local $d f64) (local $x f64)

    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $src (i32.const 24576))
    (local.set $dst (i32.const 40960))
    (local.set $i (i32.const 0))

    (block $done
      (loop $L
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $x (f64.add (f64.sub (f64.load offset=0 (local.get $src)) (local.get $camS)) (local.get $half)))
        (if (f64.lt (local.get $x) (f64.const 0.0))
          (then
            (local.set $d (f64.add (local.get $x) (local.get $circ)))
            (if (f64.ge (local.get $d) (local.get $circ)) (then (local.set $d (f64.const 0.0)))))
          (else
            (if (f64.ge (local.get $x) (local.get $circ))
              (then
                (local.set $d (f64.sub (local.get $x) (local.get $circ)))
                (if (f64.eq (local.get $d) (f64.const 0.0)) (then (local.set $d (f64.const 0.0)))))
              (else
                (local.set $d (if (result f64) (f64.eq (local.get $x) (f64.const 0.0)) (then (f64.const 0.0)) (else (local.get $x))))))))

        (f32.store offset=0  (local.get $dst) (f32.demote_f64 (f64.sub (local.get $d) (local.get $half))))
        (f32.store offset=4  (local.get $dst) (f32.demote_f64 (f64.sub (f64.load offset=8  (local.get $src)) (local.get $camU))))
        (f32.store offset=8  (local.get $dst) (f32.demote_f64 (f64.load offset=16 (local.get $src))))
        (f32.store offset=12 (local.get $dst) (f32.demote_f64 (f64.load offset=24 (local.get $src))))
        (f32.store offset=16 (local.get $dst) (f32.demote_f64 (f64.load offset=32 (local.get $src))))
        (f32.store offset=20 (local.get $dst) (f32.demote_f64 (f64.load offset=40 (local.get $src))))
        (f32.store offset=24 (local.get $dst) (f32.demote_f64 (f64.load offset=48 (local.get $src))))
        (f32.store offset=28 (local.get $dst) (f32.demote_f64 (f64.load offset=56 (local.get $src))))

        (local.set $src (i32.add (local.get $src) (i32.const 64)))
        (local.set $dst (i32.add (local.get $dst) (i32.const 32)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )
  )
)
