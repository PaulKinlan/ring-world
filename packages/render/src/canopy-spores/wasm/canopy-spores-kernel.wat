;; Zero-import <= 4,096 B WAT/WASM placement kernel for @arcward/render `canopy-spores`.
;; Fixed 2-page static linear memory (131,072 B), 0 imports, synchronous compilation.
;;
;; Memory map (131,072 B):
;;   0..2047       offsets[256]    (i32 ds, i32 du pairs, 8 B each)
;;   2048..4095    candGSf[256]    (f64)
;;   4096..6143    candU[256]      (f64)
;;   6144..8191    candTs0[256]    (f64)
;;   8192..10239   candSOff[256]   (f64)
;;   10240..12287  candH[256]      (f64; JS sampler writes terrain height here)
;;   12288..13311  candGS[256]     (i32)
;;   13312..14335  candGU[256]     (i32)
;;   14336..15359  candMotes[256]  (i32)
;;   24576..40959  sporesF64[256 * 8 f64] (AoS 64 B/spore)
;;   40960..49151  outF32[256 * 8 f32]    (AoS 32 B GPU instance stride)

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

  (func $is_in_oneill_window (param $worldSM f64) (param $circ f64) (param $driftMarginM f64) (param $pairs i32) (result i32)
    (local $pf f64) (local $padM f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pf (f64.convert_i32_s (local.get $pairs)))
    (local.set $padM
      (f64.add (local.get $driftMarginM)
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

  ;; Vectorized 4-lane Murmur hash in i32x4 returning raw u32x4 hash bits.
  (func $hash2u_4 (param $ix v128) (param $iy v128) (param $seed v128) (result v128)
    (local $h v128)
    (local.set $h
      (v128.xor
        (v128.xor (i32x4.mul (local.get $ix) (i32x4.splat (i32.const 374761393)))
                  (i32x4.mul (local.get $iy) (i32x4.splat (i32.const 668265263))))
        (i32x4.mul (local.get $seed) (i32x4.splat (i32.const 1274126177)))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 1274126177))))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Export 1: Traverses concentric offsets[0..offsetCount-1], filters biome/O'Neill windows, counts valid motes,
  ;; computes wrapped tile coordinates (ts0, sOffsetM) for height probing, returns candCount (<= 256).
  (func (export "prepCanopyCells")
    (param $offsetCount i32) (param $cellS f64) (param $cellU i32) (param $totalCellsS f64)
    (param $halfW f64) (param $circ f64) (param $seedLow i32) (param $selectChance f64)
    (param $perCellMax i32) (param $bands i32) (param $tileBaseM f64)
    (result i32)
    (local $i i32) (local $off8 i32) (local $ds i32) (local $du i32)
    (local $gSf f64) (local $gS i32) (local $gU i32) (local $uCenter f64) (local $cellWorldS f64)
    (local $wrappedS f64) (local $ts0 f64)
    (local $nMotes i32) (local $m i32) (local $validMotes i32)
    (local $jS f64) (local $mWorldS f64) (local $candCount i32) (local $dst8 i32) (local $dst4 i32)

    (local.set $candCount (i32.const 0))
    (local.set $i (i32.const 0))
    (block $done
      (loop $L
        (br_if $done (i32.or (i32.ge_s (local.get $i) (local.get $offsetCount)) (i32.ge_s (local.get $candCount) (i32.const 256))))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds (i32.load offset=0 (local.get $off8)))
        (local.set $du (i32.load offset=4 (local.get $off8)))
        (local.set $gSf (call $floor_mod (f64.add (local.get $cellS) (f64.convert_i32_s (local.get $ds))) (local.get $totalCellsS)))
        (local.set $gS (i32.wrap_i64 (i64.trunc_f64_s (local.get $gSf))))
        (local.set $gU (i32.add (local.get $cellU) (local.get $du)))
        (local.set $uCenter (f64.mul (f64.add (f64.convert_i32_s (local.get $gU)) (f64.const 0.5)) (f64.const 48.0)))

        (if (i32.and
              (f64.le (f64.abs (local.get $uCenter)) (local.get $halfW))
              (f64.le (call $hash2u (local.get $gS) (local.get $gU) (local.get $seedLow)) (local.get $selectChance)))
          (then
            (local.set $cellWorldS (call $floor_mod (f64.mul (f64.add (local.get $gSf) (f64.const 0.5)) (f64.const 48.0)) (local.get $circ)))
            (if (i32.eqz (call $is_in_oneill_window (local.get $cellWorldS) (local.get $circ) (f64.const 20.0) (local.get $bands)))
              (then
                (local.set $wrappedS (call $floor_mod (local.get $cellWorldS) (local.get $circ)))
                (local.set $ts0 (f64.floor (f64.div (local.get $wrappedS) (local.get $tileBaseM))))

                (local.set $nMotes
                  (i32.add (i32.const 1)
                    (i32.trunc_f64_s
                      (f64.mul
                        (call $hash2u (i32.add (local.get $gS) (i32.const 13)) (i32.sub (local.get $gU) (i32.const 27)) (i32.xor (local.get $seedLow) (i32.const 0x9e3779b9)))
                        (f64.convert_i32_s (local.get $perCellMax))))))

                (if (i32.gt_s (local.get $bands) (i32.const 0))
                  (then
                    (local.set $validMotes (i32.const 0))
                    (local.set $m (i32.const 0))
                    (block $done_m
                      (loop $Lm
                        (br_if $done_m (i32.ge_s (local.get $m) (local.get $nMotes)))
                        (local.set $jS
                          (f64.mul
                            (f64.sub
                              (call $hash2u
                                (i32.add (i32.add (local.get $gS) (i32.mul (local.get $m) (i32.const 31))) (i32.const 7))
                                (i32.add (i32.sub (local.get $gU) (i32.mul (local.get $m) (i32.const 17))) (i32.const 3))
                                (i32.xor (local.get $seedLow) (i32.const 0x7f4a7c15)))
                              (f64.const 0.5))
                            (f64.const 0.84)))
                        (local.set $mWorldS (call $floor_mod (f64.mul (f64.add (f64.add (local.get $gSf) (f64.const 0.5)) (local.get $jS)) (f64.const 48.0)) (local.get $circ)))
                        (if (i32.eqz (call $is_in_oneill_window (local.get $mWorldS) (local.get $circ) (f64.const 4.0) (local.get $bands)))
                          (then (local.set $validMotes (i32.add (local.get $validMotes) (i32.const 1)))))
                        (local.set $m (i32.add (local.get $m) (i32.const 1)))
                        (br $Lm)
                      )
                    ))
                  (else
                    (local.set $validMotes (local.get $nMotes))))

                (local.set $dst8 (i32.shl (local.get $candCount) (i32.const 3)))
                (local.set $dst4 (i32.shl (local.get $candCount) (i32.const 2)))
                (f64.store offset=2048  (local.get $dst8) (local.get $gSf))
                (f64.store offset=4096  (local.get $dst8) (local.get $uCenter))
                (f64.store offset=6144  (local.get $dst8) (local.get $ts0))
                (f64.store offset=8192  (local.get $dst8) (f64.sub (local.get $wrappedS) (f64.mul (local.get $ts0) (local.get $tileBaseM))))
                (i32.store offset=12288 (local.get $dst4) (local.get $gS))
                (i32.store offset=13312 (local.get $dst4) (local.get $gU))
                (i32.store offset=14336 (local.get $dst4) (local.get $validMotes))
                (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )
    (local.get $candCount)
  )

  ;; Export 2: Filters probed heights candH[0..probedCount-1] and expands up to `cap` cached spores into sporesF64 (24576).
  (func (export "evalCanopySpores")
    (param $probedCount i32) (param $cap i32) (param $seedLow i32) (param $perCellMax i32)
    (param $halfW f64) (param $circ f64) (param $bands i32)
    (result i32)
    (local $idx i32) (local $count i32) (local $off8 i32) (local $off4 i32) (local $dst i32)
    (local $hC f64) (local $gSf f64) (local $gS i32) (local $gU i32) (local $uCenter f64) (local $nMotes i32) (local $m i32)
    (local $jS f64) (local $jU f64) (local $worldS f64) (local $worldU f64)
    (local $hLift f64) (local $hSize f64)
    (local $inv2_32 v128) (local $mVec v128) (local $jBits v128) (local $jVec v128)
    (local $hBits v128) (local $h01 v128) (local $hRot f64)

    (local.set $inv2_32 (f64x2.splat (f64.const 4294967296.0)))

    (local.set $count (i32.const 0))
    (local.set $dst (i32.const 24576))
    (local.set $idx (i32.const 0))

    (block $done
      (loop $L
        (br_if $done (i32.or (i32.ge_s (local.get $idx) (local.get $probedCount)) (i32.ge_s (local.get $count) (local.get $cap))))
        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $hC (f64.load offset=10240 (local.get $off8)))
        (if (i32.and
              (i32.and (f64.eq (local.get $hC) (local.get $hC)) (f64.ne (f64.abs (local.get $hC)) (f64.const inf)))
              (i32.and (f64.ge (local.get $hC) (f64.const 5.0)) (f64.le (local.get $hC) (f64.const 360.0))))
          (then
            (local.set $off4 (i32.shl (local.get $idx) (i32.const 2)))
            (local.set $gSf (f64.load offset=2048 (local.get $off8)))
            (local.set $gS (i32.load offset=12288 (local.get $off4)))
            (local.set $gU (i32.load offset=13312 (local.get $off4)))
            (local.set $uCenter (f64.load offset=4096 (local.get $off8)))
            (local.set $nMotes
              (i32.add (i32.const 1)
                (i32.trunc_f64_s
                  (f64.mul
                    (call $hash2u (i32.add (local.get $gS) (i32.const 13)) (i32.sub (local.get $gU) (i32.const 27)) (i32.xor (local.get $seedLow) (i32.const 0x9e3779b9)))
                    (f64.convert_i32_s (local.get $perCellMax))))))

            (local.set $m (i32.const 0))
            (block $done_m
              (loop $Lm
                (br_if $done_m (i32.or (i32.ge_s (local.get $m) (local.get $nMotes)) (i32.ge_s (local.get $count) (local.get $cap))))
                (local.set $mVec (i32x4.splat (local.get $m)))
                (local.set $jBits
                  (call $hash2u_4
                    (i32x4.add (i32x4.splat (local.get $gS))
                      (i32x4.add (i32x4.mul (local.get $mVec) (v128.const i32x4 31 -19 0 0)) (v128.const i32x4 7 11 0 0)))
                    (i32x4.add (i32x4.splat (local.get $gU))
                      (i32x4.add (i32x4.mul (local.get $mVec) (v128.const i32x4 -17 29 0 0)) (v128.const i32x4 3 5 0 0)))
                    (v128.xor (i32x4.splat (local.get $seedLow)) (v128.const i32x4 0x7f4a7c15 0x243f6a88 0 0))))
                (local.set $jVec
                  (f64x2.mul
                    (f64x2.sub (f64x2.div (f64x2.convert_low_i32x4_u (local.get $jBits)) (local.get $inv2_32)) (f64x2.splat (f64.const 0.5)))
                    (f64x2.splat (f64.const 0.84))))
                (local.set $jS (f64x2.extract_lane 0 (local.get $jVec)))
                (local.set $jU (f64x2.extract_lane 1 (local.get $jVec)))
                (local.set $worldS (call $floor_mod (f64.mul (f64.add (f64.add (local.get $gSf) (f64.const 0.5)) (local.get $jS)) (f64.const 48.0)) (local.get $circ)))
                (local.set $worldU (call $clamp (f64.add (local.get $uCenter) (f64.mul (local.get $jU) (f64.const 48.0))) (f64.neg (local.get $halfW)) (local.get $halfW)))

                (if (i32.eqz (call $is_in_oneill_window (local.get $worldS) (local.get $circ) (f64.const 4.0) (local.get $bands)))
                  (then
                    (local.set $hBits
                      (call $hash2u_4
                        (i32x4.add (i32x4.splat (local.get $gS)) (i32x4.mul (local.get $mVec) (v128.const i32x4 43 -53 79 0)))
                        (i32x4.add (i32x4.splat (local.get $gU)) (i32x4.mul (local.get $mVec) (v128.const i32x4 61 -37 -83 0)))
                        (v128.xor (i32x4.splat (local.get $seedLow)) (v128.const i32x4 0x85ebca6b 0xc2b2ae35 0x517cc1b7 0))))
                    (local.set $h01 (f64x2.div (f64x2.convert_low_i32x4_u (local.get $hBits)) (local.get $inv2_32)))
                    (local.set $hLift (f64x2.extract_lane 0 (local.get $h01)))
                    (local.set $hSize (f64x2.extract_lane 1 (local.get $h01)))
                    (local.set $hRot (f64.div (f64.convert_i32_u (i32x4.extract_lane 2 (local.get $hBits))) (f64.const 4294967296.0)))

                    (v128.store offset=0 align=8 (local.get $dst)
                      (f64x2.replace_lane 1 (f64x2.splat (local.get $worldS)) (local.get $worldU)))
                    (v128.store offset=16 align=8 (local.get $dst)
                      (f64x2.replace_lane 1
                        (f64x2.splat (f64.add (f64.add (local.get $hC) (f64.const 0.8)) (f64.mul (local.get $hLift) (f64.const 23.2))))
                        (f64.add (f64.const 0.28) (f64.mul (local.get $hSize) (f64.const 0.42)))))
                    (v128.store offset=32 align=8 (local.get $dst)
                      (f64x2.replace_lane 1
                        (f64x2.splat (f64.add (f64.const 1.2) (f64.mul (local.get $hSize) (f64.const 2.4))))
                        (f64.mul (f64.mul (local.get $hRot) (f64.const 3.141592653589793)) (f64.const 2.0))))
                    (v128.store offset=48 align=8 (local.get $dst)
                      (f64x2.replace_lane 1
                        (f64x2.splat (f64.add (f64.const 0.08) (f64.mul (local.get $hLift) (f64.const 0.14))))
                        (local.get $hSize)))

                    (local.set $dst (i32.add (local.get $dst) (i32.const 64)))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                  )
                )
                (local.set $m (i32.add (local.get $m) (i32.const 1)))
                (br $Lm)
              )
            )
          )
        )
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $L)
      )
    )
    (local.get $count)
  )

  ;; Export 3: Packs `count` cached spores 2-at-a-time into GPU Float32 storage buffer at 40960 (camS in [0, circ)).
  (func (export "packCanopySpores")
    (param $count i32) (param $camS f64) (param $camU f64) (param $circ f64)
    (local $i i32) (local $src i32) (local $dst i32)
    (local $half f64) (local $d f64) (local $x f64)
    (local $camS2 v128) (local $camU2 v128) (local $circ2 v128) (local $half2 v128)
    (local $su0 v128) (local $su1 v128) (local $sPair v128) (local $xVec v128) (local $dVec v128)
    (local $dsPair v128) (local $uPair v128) (local $dsdu0 v128) (local $dsdu1 v128)
    (local $v2_0 v128) (local $v4_0 v128) (local $v6_0 v128) (local $v2_1 v128) (local $v4_1 v128) (local $v6_1 v128)

    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $camS2 (f64x2.splat (local.get $camS)))
    (local.set $camU2 (f64x2.splat (local.get $camU)))
    (local.set $circ2 (f64x2.splat (local.get $circ)))
    (local.set $half2 (f64x2.splat (local.get $half)))
    (local.set $src (i32.const 24576))
    (local.set $dst (i32.const 40960))
    (local.set $i (i32.const 0))

    (block $done2
      (loop $L2
        (br_if $done2 (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $count)))
        (local.set $su0 (v128.load offset=0 align=8 (local.get $src)))
        (local.set $su1 (v128.load offset=64 align=8 (local.get $src)))
        (local.set $sPair (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $su0) (local.get $su1)))
        (local.set $uPair (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $su0) (local.get $su1)))
        (local.set $xVec (f64x2.add (f64x2.sub (local.get $sPair) (local.get $camS2)) (local.get $half2)))
        (local.set $dVec
          (f64x2.sub
            (f64x2.add (local.get $xVec) (v128.and (f64x2.lt (local.get $xVec) (f64x2.splat (f64.const 0.0))) (local.get $circ2)))
            (v128.and (f64x2.ge (local.get $xVec) (local.get $circ2)) (local.get $circ2))))
        (local.set $dVec (v128.andnot (local.get $dVec) (f64x2.ge (local.get $dVec) (local.get $circ2))))
        (local.set $dsPair (f64x2.sub (f64x2.add (local.get $dVec) (f64x2.splat (f64.const 0.0))) (local.get $half2)))
        (local.set $uPair (f64x2.sub (local.get $uPair) (local.get $camU2)))

        (local.set $dsdu0 (f32x4.demote_f64x2_zero (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $dsPair) (local.get $uPair))))
        (local.set $v2_0  (f32x4.demote_f64x2_zero (v128.load offset=16 align=8 (local.get $src))))
        (local.set $v4_0  (f32x4.demote_f64x2_zero (v128.load offset=32 align=8 (local.get $src))))
        (local.set $v6_0  (f32x4.demote_f64x2_zero (v128.load offset=48 align=8 (local.get $src))))
        (v128.store offset=0 align=4 (local.get $dst)
          (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $dsdu0) (local.get $v2_0)))
        (v128.store offset=16 align=4 (local.get $dst)
          (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v4_0) (local.get $v6_0)))

        (local.set $dsdu1 (f32x4.demote_f64x2_zero (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $dsPair) (local.get $uPair))))
        (local.set $v2_1  (f32x4.demote_f64x2_zero (v128.load offset=80 align=8 (local.get $src))))
        (local.set $v4_1  (f32x4.demote_f64x2_zero (v128.load offset=96 align=8 (local.get $src))))
        (local.set $v6_1  (f32x4.demote_f64x2_zero (v128.load offset=112 align=8 (local.get $src))))
        (v128.store offset=32 align=4 (local.get $dst)
          (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $dsdu1) (local.get $v2_1)))
        (v128.store offset=48 align=4 (local.get $dst)
          (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v4_1) (local.get $v6_1)))

        (local.set $src (i32.add (local.get $src) (i32.const 128)))
        (local.set $dst (i32.add (local.get $dst) (i32.const 64)))
        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $L2)
      )
    )

    (if (i32.lt_s (local.get $i) (local.get $count))
      (then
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
      )
    )
  )
)
