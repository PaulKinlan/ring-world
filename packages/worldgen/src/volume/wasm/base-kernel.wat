;; Hand-written WebAssembly Text (WAT) terrain base, foundation, and ray-march kernel
;; for @arcward/worldgen/volume (issue #1513).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs. Imports only
;; `@arcward/detmath`'s deterministic `dsin` / `dcos`.
;;
;; Safe at Great-Ring circumferences (> 2^31 tiles): all coordinate normalisation uses f64
;; (never 32-bit integer shifts/mods on tile indices).
;;
;; Memory layout (2 pages = 128 KiB):
;;   0      ..  4095 : Interleaved GXY[256] (f64 pairs [gx, gy], 16 B aligned)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..  4303 : OCT_H0_FOUND[16] (i32)
;;   4304   ..  4815 : PROV_CDF[64] (f64)
;;   4816   ..  5327 : STYLE_AMP[64] (f64)
;;   5328   ..  5839 : STYLE_RIDGE[64] (f64)
;;   5840   ..  6351 : STYLE_TERRACE[64] (f64)
;;   6352   ..  6475 : Ring context params (MEM_CTX)
;;   6480   ..  6495 : Row-coherent u / dcos(u) cache (prevCosU, prevCosVal)
;;   6656   ..  7023 : Province 9-cell scratch (SX, SY, D2, W f64; ST, SI i32)
;;   7040   .. 11199 : Per-octave 80 B SIMD gradient cache (52 slots)
;;   12288  .. 65535 : OUT_GRID[6656] (f64; holds 16x16=256, 18x18=324, 34x34=1156, etc.)

(module
  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (import "env" "dcos" (func $dcos (param f64) (result f64)))
  (memory (export "mem") 2 2)

  ;; Shared constant globals save 7 B per occurrence vs 9-byte f64.const literals (0 runtime cost).
  (global $z f64 (f64.const 0.0))
  (global $one f64 (f64.const 1.0))
  (global $two f64 (f64.const 2.0))
  (global $half f64 (f64.const 0.5))
  (global $c64 f64 (f64.const 64.0))
  (global $c025 f64 (f64.const 0.25))
  (global $c054 f64 (f64.const 0.54))
  (global $c018 f64 (f64.const 0.18))
  (global $c3 f64 (f64.const 3.0))
  (global $c8 f64 (f64.const 8.0))
  (global $c12 f64 (f64.const 12.0))
  (global $ceps f64 (f64.const 1e-4))
  (global $c0125 f64 (f64.const 0.125))
  (global $inv64 f64 (f64.const 0.015625))
  (global $inv4096 f64 (f64.const 0.000244140625))
  (global $inv2048 f64 (f64.const 0.00048828125))
  (global $twoPi f64 (f64.const 6.283185307179586))
  (global $normTs0 (mut f64) (f64.const 0.0))
  (global $normS (mut f64) (f64.const 0.0))
  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))
  ;; Active ray parameters for compact single-arg $rayClearAt.
  (global $rTs0 (mut f64) (f64.const 0.0))
  (global $rS (mut f64) (f64.const 0.0))
  (global $rU (mut f64) (f64.const 0.0))
  (global $rH (mut f64) (f64.const 0.0))
  (global $rDs (mut f64) (f64.const 0.0))
  (global $rDu (mut f64) (f64.const 0.0))
  (global $rDh (mut f64) (f64.const 0.0))
  (global $rOct (mut i32) (i32.const 12))

  (func (export "resetCaches")
    (local $i i32)
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (i64.store offset=6480 (i32.const 0) (i64.const -1))
    (local.set $i (i32.const 7040))
    (loop $clr
      (i32.store (local.get $i) (i32.const -1))
      (local.set $i (i32.add (local.get $i) (i32.const 80)))
      (br_if $clr (i32.lt_s (local.get $i) (i32.const 11200)))))

  ;; xxHash32 helpers matching @arcward/noise bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  (func $hashY (param $h i32) (param $y i32) (result i32)
    (local.set $h (call $hashLane (local.get $h) (local.get $y)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))

  (func $clampUnit (param $v f64) (result f64)
    (f64.min (global.get $one) (f64.max (f64.neg (global.get $one)) (local.get $v))))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min (global.get $one) (f64.max (global.get $z)
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (global.get $c3) (f64.mul (global.get $two) (local.get $t)))))

  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (global.get $z)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (global.get $z)) (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (global.get $z)))))
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (global.get $z)) (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (global.get $z)))

  ;; Normalise arbitrary (ts0, s) using exact f64 tilesAround0 (Great-Ring safe).
  (func $normaliseSU (param $ts0 f64) (param $s f64)
    (local $carry f64)
    (local $ta f64)
    (if (i32.or (f64.lt (local.get $s) (global.get $z)) (f64.ge (local.get $s) (global.get $c64)))
      (then
        (local.set $carry (f64.floor (f64.mul (local.get $s) (global.get $inv64))))
        (local.set $s (f64.sub (local.get $s) (f64.mul (local.get $carry) (global.get $c64))))
        (if (f64.ge (local.get $s) (global.get $c64))
          (then
            (local.set $s (global.get $z))
            (local.set $carry (f64.add (local.get $carry) (global.get $one))))
          (else
            (if (f64.lt (local.get $s) (global.get $z))
              (then (local.set $s (global.get $z))))))
        (local.set $ts0 (f64.add (local.get $ts0) (local.get $carry)))))
    (local.set $ta (f64.load offset=6352 (i32.const 0)))
    (if (i32.or (f64.lt (local.get $ts0) (global.get $z)) (f64.ge (local.get $ts0) (local.get $ta)))
      (then (local.set $ts0 (call $wrapPos (local.get $ts0) (local.get $ta)))))
    (global.set $normTs0 (local.get $ts0))
    (global.set $normS (local.get $s)))

  ;; Fixed-Width v128 SIMD unified fbm2 / ridged2 across [startOct, endOct) with 80 B per-octave cache.
  (func $evalNoise2
    (param $h0Base i32) (param $x f64) (param $y f64) (param $px f64) (param $gain f64)
    (param $startOct i32) (param $endOct i32) (param $norm f64) (param $isRidged i32)
    (result f64)
    (local $oct i32) (local $slotOff i32) (local $amp f64) (local $sum f64)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64)
    (local $fxI i32) (local $x1I i32) (local $fyI i32) (local $y1I i32)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32)
    (local $v00 v128) (local $v10 v128) (local $v01 v128) (local $v11 v128)
    (local $gx0 v128) (local $gy0 v128) (local $gx1 v128) (local $gy1 v128)
    (local $tysy v128) (local $d0 v128) (local $d1 v128) (local $ab v128)
    (local $n f64) (local $r f64)

    (local.set $x (call $wrapPos (local.get $x) (local.get $px)))
    (local.set $amp (global.get $one))
    (local.set $oct (i32.const 0))
    (local.set $slotOff (i32.sub (i32.mul (local.get $h0Base) (i32.const 20)) (i32.const 74880)))
    (if (i32.gt_s (local.get $startOct) (i32.const 0))
      (then
        (local.set $amp (local.get $gain))
        (local.set $x (f64.mul (local.get $x) (global.get $two)))
        (local.set $y (f64.mul (local.get $y) (global.get $two)))
        (local.set $px (f64.mul (local.get $px) (global.get $two)))
        (local.set $oct (i32.const 1))
        (local.set $slotOff (i32.add (local.get $slotOff) (i32.const 80)))))

    (local.set $sum (global.get $z))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $tx (f64.sub (local.get $x) (local.tee $fx (f64.floor (local.get $x)))))
        (local.set $ty (f64.sub (local.get $y) (local.tee $fy (f64.floor (local.get $y)))))
        (local.set $x1 (f64.add (local.get $fx) (global.get $one)))
        (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (global.get $z))))

        (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
        (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
        (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))

        (if
          (i32.and
            (i32.eq (local.get $fxI) (i32.load (local.get $slotOff)))
            (i32.and
              (i32.eq (local.get $x1I) (i32.load offset=4 (local.get $slotOff)))
              (i32.eq (local.get $fyI) (i32.load offset=8 (local.get $slotOff)))))
          (then
            (local.set $gx0 (v128.load offset=16 (local.get $slotOff)))
            (local.set $gy0 (v128.load offset=32 (local.get $slotOff)))
            (local.set $gx1 (v128.load offset=48 (local.get $slotOff)))
            (local.set $gy1 (v128.load offset=64 (local.get $slotOff))))
          (else
            (i32.store (local.get $slotOff) (local.get $fxI))
            (i32.store offset=4 (local.get $slotOff) (local.get $x1I))
            (i32.store offset=8 (local.get $slotOff) (local.get $fyI))
            (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))
            (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
            (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
            (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
            (local.set $v00 (v128.load (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $fyI)) (i32.const 24)) (i32.const 4))))
            (local.set $v10 (v128.load (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $fyI)) (i32.const 24)) (i32.const 4))))
            (local.set $v01 (v128.load (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $y1I)) (i32.const 24)) (i32.const 4))))
            (local.set $v11 (v128.load (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $y1I)) (i32.const 24)) (i32.const 4))))
            (local.set $gx0 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v00) (local.get $v01)))
            (local.set $gy0 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $v00) (local.get $v01)))
            (local.set $gx1 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v10) (local.get $v11)))
            (local.set $gy1 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $v10) (local.get $v11)))
            (v128.store offset=16 (local.get $slotOff) (local.get $gx0))
            (v128.store offset=32 (local.get $slotOff) (local.get $gy0))
            (v128.store offset=48 (local.get $slotOff) (local.get $gx1))
            (v128.store offset=64 (local.get $slotOff) (local.get $gy1))))

        (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (global.get $one))))
        (local.set $d0 (f64x2.add (f64x2.mul (local.get $gx0) (f64x2.splat (local.get $tx))) (f64x2.mul (local.get $gy0) (local.get $tysy))))
        (local.set $d1 (f64x2.add (f64x2.mul (local.get $gx1) (f64x2.splat (f64.sub (local.get $tx) (global.get $one)))) (f64x2.mul (local.get $gy1) (local.get $tysy))))
        (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (call $fade (local.get $tx))) (f64x2.sub (local.get $d1) (local.get $d0)))))
        (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (call $fade (local.get $ty)) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))

        (if (local.get $isRidged)
          (then
            (local.set $r (f64.sub (global.get $one) (f64.abs (local.get $n))))
            (local.set $n (f64.sub (f64.mul (f64.mul (global.get $two) (local.get $r)) (local.get $r)) (global.get $one)))))

        (local.set $sum (f64.add (local.get $sum) (f64.mul (local.get $amp) (local.get $n))))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (global.get $two)))
        (local.set $y (f64.mul (local.get $y) (global.get $two)))
        (local.set $px (f64.mul (local.get $px) (global.get $two)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (local.set $slotOff (i32.add (local.get $slotOff) (i32.const 80)))
        (br $octLp)))
    (call $clampUnit (f64.div (local.get $sum) (local.get $norm))))

  ;; Shared blended fbm/ridged band contribution over [startOct, endOct).
  (func $evalLocalBand
    (param $xL f64) (param $yL f64) (param $localPer f64) (param $localNorm f64)
    (param $amp f64) (param $ridgeW f64) (param $startOct i32) (param $endOct i32)
    (result f64)
    (local $fbmV f64) (local $ridgedV f64)
    (local.set $fbmV
      (call $evalNoise2 (i32.const 4112) (local.get $xL) (local.get $yL) (local.get $localPer) (global.get $c054)
        (local.get $startOct) (local.get $endOct) (local.get $localNorm) (i32.const 0)))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (global.get $z))
        (then
          (call $evalNoise2 (i32.const 4176) (local.get $xL) (local.get $yL) (local.get $localPer) (global.get $c054)
            (local.get $startOct) (local.get $endOct) (local.get $localNorm) (i32.const 1)))
        (else (global.get $z))))
    (f64.mul (local.get $amp)
      (f64.add
        (f64.mul (f64.sub (global.get $one) (local.get $ridgeW)) (local.get $fbmV))
        (f64.mul (local.get $ridgeW) (local.get $ridgedV)))))

  (func $evalProvinceBlend (param $sNorm f64) (param $uNorm f64)
    (local $periodS i32) (local $periodF f64) (local $xP f64) (local $yP f64)
    (local $ix i32) (local $iy i32) (local $dy i32) (local $dx i32)
    (local $cx i32) (local $cy i32) (local $wx i32) (local $k i32) (local $kOff i32)
    (local $h i32) (local $pSeedH0 i32) (local $styleLim i32)
    (local $d2Min f64) (local $bestK i32) (local $ddx f64) (local $ddy f64) (local $d2 f64)
    (local $dMin f64) (local $d2Max f64) (local $d f64) (local $diff f64)
    (local $t f64) (local $w f64) (local $sumW f64) (local $count i32) (local $i i32)

    (local.set $periodS (i32.load offset=6460 (i32.const 0)))
    (local.set $pSeedH0 (i32.load offset=6464 (i32.const 0)))
    (local.set $styleLim (i32.sub (i32.load offset=6468 (i32.const 0)) (i32.const 1)))
    (local.set $periodF (f64.convert_i32_s (local.get $periodS)))
    (local.set $xP (f64.mul (local.get $sNorm) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF)) (then (local.set $xP (global.get $z))))
    (local.set $yP (f64.mul (local.get $uNorm) (global.get $two)))

    (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))

    (if (i32.or (i32.ne (local.get $ix) (global.get $prevIx)) (i32.ne (local.get $iy) (global.get $prevIy)))
      (then
        (global.set $prevIx (local.get $ix))
        (global.set $prevIy (local.get $iy))
        (local.set $k (i32.const 0))
        (local.set $dy (i32.const -1))
        (block $dyDone
          (loop $dyLp
            (br_if $dyDone (i32.gt_s (local.get $dy) (i32.const 1)))
            (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
            (local.set $dx (i32.const -1))
            (block $dxDone
              (loop $dxLp
                (br_if $dxDone (i32.gt_s (local.get $dx) (i32.const 1)))
                (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
                (local.set $wx (i32.rem_s (i32.add (local.get $cx) (local.get $periodS)) (local.get $periodS)))
                (local.set $h (call $hashY (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy)))
                (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                (f64.store offset=6656 (local.get $kOff)
                  (f64.add (f64.add (f64.convert_i32_s (local.get $cx)) (global.get $c025))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (global.get $inv2048))))
                (f64.store offset=6728 (local.get $kOff)
                  (f64.add (f64.add (f64.convert_i32_s (local.get $cy)) (global.get $c025))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (global.get $inv2048))))
                (local.set $t (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (global.get $inv4096)))
                (local.set $i (i32.const 0))
                (block $pkDone
                  (loop $pkLp
                    (br_if $pkDone (i32.ge_s (local.get $i) (local.get $styleLim)))
                    (br_if $pkDone (f64.lt (local.get $t) (f64.load offset=4304 (i32.shl (local.get $i) (i32.const 3)))))
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $pkLp)))
                (i32.store offset=6944 (i32.shl (local.get $k) (i32.const 2)) (local.get $i))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $d2Min (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=6656 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=6728 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=6800 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $t (f64.add (local.get $dMin) (global.get $c018)))
    (local.set $d2Max (f64.mul (local.get $t) (local.get $t)))
    (local.set $sumW (global.get $z))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=6800 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (global.get $c018))
              (then
                (local.set $t (f64.sub (global.get $one) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (global.get $c3) (f64.mul (global.get $two) (local.get $t)))))
                (f64.store offset=6872 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=6984 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=6944 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (global.get $one) (local.get $sumW))))

  ;; Evaluate uncarved ground elevation at arbitrary (ts0, s, u, octaveEnd) bit-exact to evalBaseHeightNormalised.
  (func $evalBaseAtImpl (export "evalBaseAt")
    (param $ts0 f64) (param $s f64) (param $u f64) (param $octaveEnd i32)
    (result f64)
    (local $tilePosS f64) (local $sNorm f64) (local $uNorm f64) (local $uAbs f64) (local $uEff f64)
    (local $xB f64) (local $yB f64) (local $builderRaw f64) (local $macroH f64) (local $rimT f64)
    (local $xL f64) (local $yL f64) (local $localPer f64) (local $localNorm f64)
    (local $i i32) (local $stOff i32) (local $w f64) (local $amp f64) (local $ridgeW f64)
    (local $hasTerrace i32) (local $baseH f64) (local $terraceDelta f64) (local $step f64)

    (call $normaliseSU (local.get $ts0) (local.get $s))
    (local.set $tilePosS (f64.add (global.get $normTs0) (f64.mul (global.get $normS) (global.get $inv64))))
    (local.set $sNorm (f64.mul (local.get $tilePosS) (f64.load offset=6360 (i32.const 0))))
    (if (f64.ge (local.get $sNorm) (global.get $one)) (then (local.set $sNorm (global.get $z))))
    (local.set $uNorm (f64.mul (local.get $u) (f64.load offset=6368 (i32.const 0))))
    (local.set $uAbs (f64.abs (local.get $uNorm)))

    ;; Layer 1 & 3: Builder + Rim.
    (local.set $xB (f64.mul (local.get $sNorm) (f64.load offset=6376 (i32.const 0))))
    (local.set $uEff (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025))))
    (local.set $yB (f64.mul (f64.add (local.get $uEff) (f64.mul (f64.load offset=6384 (i32.const 0)) (local.get $uNorm))) (global.get $two)))
    (if (f64.ne (local.get $u) (f64.load offset=6480 (i32.const 0)))
      (then
        (f64.store offset=6480 (i32.const 0) (local.get $u))
        (f64.store offset=6488 (i32.const 0)
          (f64.mul
            (call $dcos (f64.add (f64.mul (local.get $uEff) (global.get $twoPi)) (f64.load offset=6392 (i32.const 0))))
            (f64.load offset=6400 (i32.const 0))))))
    (local.set $builderRaw
      (f64.add
        (call $evalNoise2
          (i32.const 4096) (local.get $xB) (local.get $yB)
          (f64.load offset=6376 (i32.const 0)) (global.get $half) (i32.const 0)
          (i32.load offset=6456 (i32.const 0)) (f64.load offset=6416 (i32.const 0)) (i32.const 0))
        (f64.load offset=6488 (i32.const 0))))
    (local.set $macroH (f64.mul (f64.sub (local.get $builderRaw) (f64.load offset=6408 (i32.const 0))) (f64.const 900.0)))
    (if (f64.gt (local.get $uAbs) (f64.const 0.78))
      (then
        (local.set $rimT (call $smoothstep (f64.const 0.78) (global.get $one) (local.get $uAbs)))
        (local.set $macroH
          (f64.add (local.get $macroH)
            (f64.mul (f64.mul (local.get $rimT) (local.get $rimT))
              (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
    (if (i32.le_s (local.get $octaveEnd) (i32.const 0)) (then (return (local.get $macroH))))

    ;; Layer 2: Province blend.
    (call $evalProvinceBlend (local.get $sNorm) (local.get $uNorm))
    (local.set $amp (global.get $z))
    (local.set $ridgeW (global.get $z))
    (local.set $hasTerrace (i32.const 0))
    (local.set $i (i32.const 0))
    (block $pDone
      (loop $pLp
        (br_if $pDone (i32.ge_s (local.get $i) (global.get $pCount)))
        (local.set $w (f64.mul (f64.load offset=6872 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
        (f64.store offset=6872 (i32.shl (local.get $i) (i32.const 3)) (local.get $w))
        (local.set $stOff (i32.shl (i32.load offset=6984 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
        (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4816 (local.get $stOff)))))
        (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5328 (local.get $stOff)))))
        (if (f64.gt (f64.load offset=5840 (local.get $stOff)) (global.get $z)) (then (local.set $hasTerrace (i32.const 1))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pLp)))

    (local.set $localPer (f64.load offset=6424 (i32.const 0)))
    (local.set $localNorm (f64.load offset=6432 (i32.const 0)))
    (local.set $xL (f64.mul (local.get $tilePosS) (global.get $inv64)))
    (if (f64.ge (local.get $xL) (local.get $localPer)) (then (local.set $xL (global.get $z))))
    (local.set $yL (f64.mul (local.get $u) (global.get $inv4096)))

    (if (i32.eqz (local.get $hasTerrace))
      (then
        (return
          (f64.add (local.get $macroH)
            (call $evalLocalBand (local.get $xL) (local.get $yL) (local.get $localPer) (local.get $localNorm)
              (local.get $amp) (local.get $ridgeW) (i32.const 0) (local.get $octaveEnd))))))

    (local.set $baseH
      (f64.add (local.get $macroH)
        (call $evalLocalBand (local.get $xL) (local.get $yL) (local.get $localPer) (local.get $localNorm)
          (local.get $amp) (local.get $ridgeW) (i32.const 0) (i32.const 1))))

    (local.set $terraceDelta (global.get $z))
    (local.set $i (i32.const 0))
    (block $tDone
      (loop $tLp
        (br_if $tDone (i32.ge_s (local.get $i) (global.get $pCount)))
        (local.set $step
          (f64.load offset=5840 (i32.shl (i32.load offset=6984 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3))))
        (if (f64.gt (local.get $step) (global.get $z))
          (then
            (local.set $terraceDelta
              (f64.add (local.get $terraceDelta)
                (f64.mul
                  (f64.load offset=6872 (i32.shl (local.get $i) (i32.const 3)))
                  (f64.mul
                    (f64.mul (f64.const -0.75) (f64.mul (local.get $step) (f64.const 0.15915494309189535)))
                    (call $dsin (f64.div (f64.mul (global.get $twoPi) (local.get $baseH)) (local.get $step)))))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tLp)))
    (if (i32.le_s (local.get $octaveEnd) (i32.const 1))
      (then (return (f64.add (local.get $baseH) (local.get $terraceDelta)))))

    (f64.add
      (f64.add (local.get $baseH) (local.get $terraceDelta))
      (call $evalLocalBand (local.get $xL) (local.get $yL) (local.get $localPer) (local.get $localNorm)
        (local.get $amp) (local.get $ridgeW) (i32.const 1) (local.get $octaveEnd))))

  ;; Fill an ns x nu uncarved elevation grid into memory at 12288 (stride in metres).
  (func (export "fillBaseGridRect")
    (param $ts0 f64) (param $s0 f64) (param $u0 f64) (param $ns i32) (param $nu i32) (param $stride f64)
    (local $lu i32) (local $ls i32) (local $idx i32) (local $u f64)
    (local.set $lu (i32.const 0))
    (local.set $idx (i32.const 0))
    (block $uDone
      (loop $uLp
        (br_if $uDone (i32.ge_s (local.get $lu) (local.get $nu)))
        (local.set $u (f64.add (local.get $u0) (f64.mul (f64.convert_i32_s (local.get $lu)) (local.get $stride))))
        (local.set $ls (i32.const 0))
        (block $sDone
          (loop $sLp
            (br_if $sDone (i32.ge_s (local.get $ls) (local.get $ns)))
            (f64.store offset=12288
              (i32.shl (local.get $idx) (i32.const 3))
              (call $evalBaseAtImpl
                (local.get $ts0)
                (f64.add (local.get $s0) (f64.mul (f64.convert_i32_s (local.get $ls)) (local.get $stride)))
                (local.get $u)
                (i32.const 12)))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $ls (i32.add (local.get $ls) (i32.const 1)))
            (br $sLp)))
        (local.set $lu (i32.add (local.get $lu) (i32.const 1)))
        (br $uLp))))

  ;; Sculpted ring foundation depth (when not returning exposed surface band directly).
  (func (export "evalBaseFoundationAt")
    (param $ts0 f64) (param $s f64) (param $u f64) (param $groundH f64)
    (result f64)
    (local $nTs0 f64) (local $nS f64) (local $mountainT f64) (local $slope f64)
    (local $regH f64) (local $ds f64) (local $du f64) (local $localPer f64) (local $xL f64)
    (local $n f64) (local $seaD f64) (local $plainD f64) (local $seaToPlain f64)
    (local $ridgeThin f64) (local $coverM f64)

    (call $normaliseSU (local.get $ts0) (local.get $s))
    (local.set $nTs0 (global.get $normTs0))
    (local.set $nS (global.get $normS))
    (local.set $mountainT (call $smoothstep (f64.const 350.0) (f64.const 1600.0) (local.get $groundH)))
    (local.set $slope (global.get $z))
    (if (f64.gt (local.get $mountainT) (global.get $z))
      (then
        (local.set $regH (call $evalBaseAtImpl (local.get $nTs0) (local.get $nS) (local.get $u) (i32.const 6)))
        (local.set $ds
          (f64.mul (f64.sub (call $evalBaseAtImpl (local.get $nTs0) (f64.add (local.get $nS) (global.get $c8)) (local.get $u) (i32.const 6)) (local.get $regH))
            (global.get $c0125)))
        (local.set $du
          (f64.mul (f64.sub (call $evalBaseAtImpl (local.get $nTs0) (local.get $nS) (f64.add (local.get $u) (global.get $c8)) (i32.const 6)) (local.get $regH))
            (global.get $c0125)))
        (local.set $slope (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))))

    (local.set $localPer (f64.load offset=6424 (i32.const 0)))
    (local.set $xL (f64.mul (f64.add (local.get $nTs0) (f64.mul (local.get $nS) (global.get $inv64))) (global.get $inv64)))
    (if (f64.ge (local.get $xL) (local.get $localPer)) (then (local.set $xL (call $wrapPos (local.get $xL) (local.get $localPer)))))
    (local.set $n
      (f64.min (global.get $one) (f64.max (global.get $z)
        (f64.add (global.get $half) (f64.mul (global.get $half)
          (call $evalNoise2 (i32.const 4240) (local.get $xL) (f64.mul (local.get $u) (global.get $inv4096))
            (local.get $localPer) (global.get $c054) (i32.const 0) (i32.const 3) (f64.load offset=6432 (i32.const 0)) (i32.const 0)))))))

    (local.set $seaD (f64.add (global.get $c3) (f64.mul (local.get $n) (f64.const 9.0))))
    (local.set $plainD (f64.add (f64.const 50.0) (f64.mul (local.get $n) (f64.const 250.0))))
    (local.set $seaToPlain
      (call $smoothstep (f64.load offset=6440 (i32.const 0)) (f64.add (f64.load offset=6440 (i32.const 0)) (f64.const 25.0)) (local.get $groundH)))
    (local.set $ridgeThin
      (if (result f64) (f64.gt (local.get $mountainT) (global.get $z))
        (then (f64.sub (global.get $one) (f64.mul (f64.const 0.72) (call $smoothstep (f64.const 0.65) (f64.const 1.5) (local.get $slope)))))
        (else (global.get $one))))
    (local.set $coverM
      (f64.add
        (f64.add (local.get $seaD) (f64.mul (f64.sub (local.get $plainD) (local.get $seaD)) (local.get $seaToPlain)))
        (f64.mul (f64.mul (local.get $mountainT) (local.get $ridgeThin)) (f64.sub (f64.const 1800.0) (local.get $plainD)))))
    (f64.min (local.get $groundH) (f64.sub (local.get $groundH) (local.get $coverM))))

  ;; Single-argument clearance probe reading active ray globals for compact binary encoding.
  (func $rayClearAt (param $t f64) (result f64)
    (f64.sub
      (f64.add (global.get $rH) (f64.mul (global.get $rDh) (local.get $t)))
      (call $evalBaseAtImpl
        (global.get $rTs0)
        (f64.add (global.get $rS) (f64.mul (global.get $rDs) (local.get $t)))
        (f64.add (global.get $rU) (f64.mul (global.get $rDu) (local.get $t)))
        (global.get $rOct))))

  ;; In-WASM Lipschitz sphere-trace + 28-step bisection against uncarved base terrain.
  ;; Eliminates ~350 JS->WASM crossings per ray with 0-ULP parity; returns hit distance >= 0 or -1.
  (func (export "raycastBaseGround")
    (param $ts0 f64) (param $s f64) (param $u f64) (param $h f64)
    (param $ds f64) (param $du f64) (param $dh f64)
    (param $maxDistM f64) (param $maxPossibleH f64) (param $oct i32)
    (result f64)
    (local $horiz f64) (local $c0 f64) (local $t f64) (local $tPrev f64)
    (local $cPrev f64) (local $cNext f64) (local $invRate f64) (local $tNext f64)
    (local $lo f64) (local $hi f64) (local $mid f64) (local $iter i32) (local $hit i32)

    (global.set $rTs0 (local.get $ts0)) (global.set $rS (local.get $s))
    (global.set $rU (local.get $u)) (global.set $rH (local.get $h))
    (global.set $rDs (local.get $ds)) (global.set $rDu (local.get $du))
    (global.set $rDh (local.get $dh)) (global.set $rOct (local.get $oct))

    (local.set $horiz (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
    (local.set $c0 (call $rayClearAt (global.get $z)))
    (if (f64.ne (local.get $c0) (local.get $c0)) (then (return (f64.neg (global.get $one)))))
    (if (f64.le (local.get $c0) (global.get $z)) (then (return (global.get $z))))

    (local.set $t (global.get $z))
    (if (f64.gt (local.get $h) (local.get $maxPossibleH))
      (then
        (if (f64.ge (local.get $dh) (global.get $z)) (then (return (f64.neg (global.get $one)))))
        (local.set $t (f64.div (f64.sub (local.get $maxPossibleH) (local.get $h)) (local.get $dh)))
        (if (i32.or (f64.ne (local.get $t) (local.get $t)) (f64.gt (local.get $t) (local.get $maxDistM)))
          (then (return (f64.neg (global.get $one)))))))
    (if (f64.gt (local.get $dh) (f64.mul (global.get $c12) (local.get $horiz)))
      (then (return (f64.neg (global.get $one)))))

    (local.set $invRate (f64.div (global.get $one) (f64.max (global.get $c025) (f64.sub (f64.mul (global.get $c12) (local.get $horiz)) (local.get $dh)))))
    (local.set $tPrev (local.get $t))
    (local.set $cPrev
      (if (result f64) (f64.eq (local.get $t) (global.get $z))
        (then (local.get $c0))
        (else (call $rayClearAt (local.get $t)))))
    (if (f64.ne (local.get $cPrev) (local.get $cPrev)) (then (return (f64.neg (global.get $one)))))
    (if (f64.le (local.get $cPrev) (global.get $z))
      (then
        (local.set $tPrev (global.get $z))
        (local.set $hit (i32.const 1)))
      (else
        (local.set $hit (i32.const 0))
        (local.set $iter (i32.const 0))
        (block $done
          (loop $lp
            (br_if $done (i32.ge_s (local.get $iter) (i32.const 200000)))
            (br_if $done (f64.ge (local.get $t) (local.get $maxDistM)))
            (if (i32.and (f64.gt (local.get $dh) (global.get $z)) (f64.gt (f64.add (local.get $h) (f64.mul (local.get $dh) (local.get $t))) (local.get $maxPossibleH)))
              (then (return (f64.neg (global.get $one)))))
            (local.set $tNext (f64.add (local.get $t) (f64.min (f64.const 500.0) (f64.mul (local.get $cPrev) (local.get $invRate)))))
            (if (f64.le (local.get $tNext) (local.get $t))
              (then
                (if (f64.le (local.get $cPrev) (global.get $ceps)) (then (return (local.get $t))))
                (local.set $tNext (f64.add (local.get $t) (f64.max (f64.mul (local.get $t) (f64.const 1e-12)) (f64.const 1e-9))))
                (br_if $done (f64.le (local.get $tNext) (local.get $t)))))
            (if (f64.gt (local.get $tNext) (local.get $maxDistM)) (then (local.set $tNext (local.get $maxDistM))))
            (local.set $cNext (call $rayClearAt (local.get $tNext)))
            (if (f64.ne (local.get $cNext) (local.get $cNext)) (then (return (f64.neg (global.get $one)))))
            (if (f64.le (local.get $cNext) (global.get $z))
              (then
                (local.set $tPrev (local.get $t))
                (local.set $t (local.get $tNext))
                (local.set $hit (i32.const 1))
                (br $done)))
            (if (i32.and (f64.le (local.get $cNext) (global.get $ceps)) (f64.le (local.get $cNext) (local.get $cPrev)))
              (then (return (local.get $tNext))))
            (local.set $tPrev (local.get $t))
            (local.set $t (local.get $tNext))
            (local.set $cPrev (local.get $cNext))
            (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
            (br $lp)))))
    (if (i32.eqz (local.get $hit)) (then (return (f64.neg (global.get $one)))))
    (local.set $lo (local.get $tPrev))
    (local.set $hi (local.get $t))
    (local.set $iter (i32.const 0))
    (loop $bi
      (local.set $mid (f64.mul (f64.add (local.get $lo) (local.get $hi)) (global.get $half)))
      (if (f64.gt (call $rayClearAt (local.get $mid)) (global.get $z))
        (then (local.set $lo (local.get $mid)))
        (else (local.set $hi (local.get $mid))))
      (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
      (br_if $bi (i32.lt_s (local.get $iter) (i32.const 28))))
    (local.get $hi))
)
