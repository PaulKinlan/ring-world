;; Hand-written WebAssembly Text (WAT) banded masked lattice ground-height kernel
;; for @arcward/worldgen (issue #1236; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Evaluates bit-exact uncarved ground (`evalBaseHeightNormalised`) across an arbitrary
;; rectangular (nx x ny_band) grid (nx <= 256, nx * ny_band <= 4,096) respecting `BUF_MASK[idx]`
;; so water drainage trees (`water/network/tree.ts`) and fine sub-lattices (`water/fine/sublattice.ts`)
;; skip out-of-province cells while hoisting column/row lattice work and caching Voronoi sites.
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;;
;; Memory layout (1 page = 64 KiB):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..  4223 : OCT_H0_RIDGED[12] (i32)
;;   4224   ..  4231 : WARP_H0[2] (i32)
;;   4240   ..  4751 : PROV_CDF[64] (f64)
;;   4752   ..  5263 : STYLE_AMP[64] (f64)
;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..  8447 : COL_SNORM[256] (f64)
;;   8448   .. 10495 : COL_XB[256] (f64)
;;   10496  .. 12543 : COL_XL[256] (f64)
;;   12544  .. 14591 : ROW_UNORM[256] (f64)
;;   14592  .. 16639 : ROW_YB[256] (f64)
;;   16640  .. 18687 : ROW_BANDS[256] (f64)
;;   18688  .. 20735 : ROW_RIM_SCALE[256] (f64)
;;   20736  .. 22783 : ROW_YL[256] (f64)
;;   22784  .. 26879 : BUF_MASK[4096] (u8)
;;   26880  .. 29599 : 34 gradient cache slots (80 B per seed: fx, fy, four f64x2 vectors)
;;   31000  .. 31071 : PROV_SX[9] (f64)
;;   31072  .. 31143 : PROV_SY[9] (f64)
;;   31144  .. 31215 : PROV_D2[9] (f64)
;;   31216  .. 31251 : PROV_ST[9] (i32)
;;   31256  .. 31327 : PROV_W[9] (f64)
;;   31328  .. 31363 : PROV_SI[9] (i32)
;;   32768  .. 65535 : OUT_BASE_H[4096] (f64)

(module
  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (memory (export "mem") 1 1)

  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))

  ;; xxHash32 lane update matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashY (param $h i32) (param $y i32) (result i32)
    (local.set $h (call $hashLane (local.get $h) (local.get $y)))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15)))
        (i32.const -2048144777)))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul
          (local.get $t)
          (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [-1, 1] matching packages/noise/src/lattice.ts clampUnit.
  (func $clampUnit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

  ;; Exact periodic wrap into [0, period) when period > 0 (fast-path when already in range).
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (f64.const 0.0))
      (then (return (local.get $x))))
    (if (i32.and
          (f64.ge (local.get $x) (f64.const 0.0))
          (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period))
      (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  ;; Pick province style index from PROV_CDF[0..styleCount-1] for u in [0, 1).
  (func $pickStyle (param $styleCount i32) (param $u f64) (result i32)
    (local $i i32)
    (local $lim i32)
    (local.set $lim (i32.sub (local.get $styleCount) (i32.const 1)))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $lim)))
        (if (f64.lt (local.get $u) (f64.load offset=4240 (i32.shl (local.get $i) (i32.const 3))))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $lim))

  ;; Evaluates the 9-cell jittered-grid province blend at (col, yP), caching site coords
  ;; whenever (floor(xP), floor(yP)) matches ($prevIx, $prevIy).
  (func $evalProvinceBlend
    (param $col i32)
    (param $yP f64)
    (param $provincePeriodS i32)
    (param $pSeedH0 i32)
    (param $styleCount i32)

    (local $xP f64)
    (local $periodF f64)
    (local $ix i32)
    (local $iy i32)
    (local $dy i32)
    (local $dx i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $k i32)
    (local $kOff i32)
    (local $h i32)
    (local $d2Min f64)
    (local $bestK i32)
    (local $ddx f64)
    (local $ddy f64)
    (local $d2 f64)
    (local $dMin f64)
    (local $dMax f64)
    (local $d2Max f64)
    (local $d f64)
    (local $diff f64)
    (local $t f64)
    (local $w f64)
    (local $sumW f64)
    (local $count i32)
    (local $i i32)

    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (f64.load offset=6400 (i32.shl (local.get $col) (i32.const 3))) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF))
      (then (local.set $xP (f64.const 0.0))))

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
                (local.set $wx (local.get $cx))
                (if (i32.lt_s (local.get $wx) (i32.const 0))
                  (then (local.set $wx (i32.add (local.get $wx) (local.get $provincePeriodS))))
                  (else
                    (if (i32.ge_s (local.get $wx) (local.get $provincePeriodS))
                      (then (local.set $wx (i32.sub (local.get $wx) (local.get $provincePeriodS)))))))
                (local.set $h (call $hashY (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy)))
                (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                (f64.store offset=31000 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=31072 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=31216 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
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
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=31000 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=31072 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=31144 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
    (local.set $sumW (f64.const 0.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=31144 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=31256 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=31328 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=31216 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (f64.const 1.0) (local.get $sumW))))

  ;; Cache the four corner gradients per seed slot. Unlike v1's separable grid,
  ;; warped x and y both depend on the cell. Use full f64 lattice keys: large
  ;; rings can cross the 32-bit hash wrap within an octave.
  (func $corners (param $dst i32) (param $hx i32) (param $iy i32)
    (local $lo i32) (local $hi i32)
    (local.set $lo (i32.shl (i32.shr_u (call $hashY (local.get $hx) (local.get $iy)) (i32.const 24)) (i32.const 3)))
    (local.set $hi (i32.shl (i32.shr_u (call $hashY (local.get $hx) (i32.add (local.get $iy) (i32.const 1))) (i32.const 24)) (i32.const 3)))
    (v128.store (local.get $dst)
      (v128.load64_lane 1 (local.get $hi) (v128.load64_zero (local.get $lo))))
    (v128.store offset=16 (local.get $dst)
      (v128.load64_lane offset=2048 1 (local.get $hi) (v128.load64_zero offset=2048 (local.get $lo)))))

  (func $grad (param $slot i32) (param $x f64) (param $y f64) (param $period f64) (result f64)
    (local $ptr i32) (local $h i32) (local $iy i32)
    (local $fx f64) (local $fy f64) (local $x1 f64) (local $a f64)
    (local $ty v128) (local $left v128) (local $right v128) (local $ab v128)
    (local.set $fx (f64.floor (local.get $x)))
    (local.set $fy (f64.floor (local.get $y)))
    ;; slot is the seed's byte address, starting at 4096 (4 bytes per seed).
    (local.set $ptr (i32.add (i32.const 26880)
      (i32.mul (i32.sub (local.get $slot) (i32.const 4096)) (i32.const 20))))
    (if (i32.or (f64.ne (local.get $fx) (f64.load (local.get $ptr)))
                (f64.ne (local.get $fy) (f64.load offset=8 (local.get $ptr))))
      (then
        (f64.store (local.get $ptr) (local.get $fx))
        (f64.store offset=8 (local.get $ptr) (local.get $fy))
        (local.set $h (i32.load (local.get $slot)))
        (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1)))
        (if (f64.eq (local.get $x1) (local.get $period)) (then (local.set $x1 (f64.const 0))))
        (call $corners (i32.add (local.get $ptr) (i32.const 16))
          (call $hashLane (local.get $h) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))) (local.get $iy))
        (call $corners (i32.add (local.get $ptr) (i32.const 48))
          (call $hashLane (local.get $h) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))) (local.get $iy))))
    (local.set $x (f64.sub (local.get $x) (local.get $fx)))
    (local.set $y (f64.sub (local.get $y) (local.get $fy)))
    (local.set $ty (f64x2.replace_lane 1 (f64x2.splat (local.get $y)) (f64.sub (local.get $y) (f64.const 1))))
    (local.set $left (f64x2.add
      (f64x2.mul (v128.load offset=16 (local.get $ptr)) (f64x2.splat (local.get $x)))
      (f64x2.mul (v128.load offset=32 (local.get $ptr)) (local.get $ty))))
    (local.set $right (f64x2.add
      (f64x2.mul (v128.load offset=48 (local.get $ptr)) (f64x2.splat (f64.sub (local.get $x) (f64.const 1))))
      (f64x2.mul (v128.load offset=64 (local.get $ptr)) (local.get $ty))))
    (local.set $ab (f64x2.add (local.get $left)
      (f64x2.mul (f64x2.splat (call $fade (local.get $x))) (f64x2.sub (local.get $right) (local.get $left)))))
    (local.set $a (f64x2.extract_lane 0 (local.get $ab)))
    (f64.add (local.get $a) (f64.mul (call $fade (local.get $y))
      (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (local.get $a)))))

  (func $mix (param $w f64) (param $f f64) (param $r f64) (result f64)
    (f64.add (f64.mul (f64.sub (f64.const 1) (local.get $w)) (local.get $f))
             (f64.mul (local.get $w) (local.get $r))))

  (func $style (param $i i32) (result i32)
    (i32.shl (i32.load offset=31328 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
  (func $weight (param $i i32) (result f64)
    (f64.mul (f64.load offset=31256 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))

  ;; v1 sums deltas from the original height; v2 feeds each step into the next.
  (func $terrace (param $h f64) (param $v2 i32) (result f64)
    (local $i i32) (local $step f64) (local $delta f64) (local $sum f64)
    (loop $next
      (local.set $step (f64.load offset=5776 (call $style (local.get $i))))
      (if (f64.gt (local.get $step) (f64.const 0))
        (then
          (local.set $delta (f64.mul (call $weight (local.get $i))
            (f64.mul (f64.mul (f64.const -0.75) (f64.mul (local.get $step) (f64.const 0.15915494309189535)))
              (call $dsin (f64.div (f64.mul (f64.const 6.283185307179586) (local.get $h)) (local.get $step))))))
          (if (local.get $v2)
            (then (local.set $h (f64.add (local.get $h) (local.get $delta))))
            (else (local.set $sum (f64.add (local.get $sum) (local.get $delta)))))))
      (br_if $next (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (global.get $pCount))))
    (select (local.get $h) (f64.add (local.get $h) (local.get $sum)) (local.get $v2)))

  (func $envelope (param $mix f64) (result f64)
    (local $t f64)
    (local.set $t (f64.min (f64.const 1) (f64.max (f64.const 0)
      (f64.mul (f64.add (local.get $mix) (f64.const 0.35)) (f64.const 1.1111111111111112)))))
    (f64.add (f64.const 0.25)
      (f64.mul (f64.mul (f64.mul (f64.const 0.9) (local.get $t)) (local.get $t))
        (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))))

  (func $localHeight (param $h f64) (param $x f64) (param $y f64) (param $period f64)
    (param $end i32) (param $norm f64) (param $v2 i32) (result f64)
    (local $i i32) (local $style i32) (local $weight f64) (local $terraced i32)
    (local $amp f64) (local $ridge f64) (local $gain f64) (local $offset i32)
    (local $sx f64) (local $sy f64)
    (local $f f64) (local $r f64) (local $mix f64) (local $sumF f64) (local $sumR f64)
    (loop $styles
      (local.set $style (call $style (local.get $i)))
      (local.set $weight (call $weight (local.get $i)))
      (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $weight) (f64.load offset=4752 (local.get $style)))))
      (local.set $ridge (f64.add (local.get $ridge) (f64.mul (local.get $weight) (f64.load offset=5264 (local.get $style)))))
      (if (f64.gt (f64.load offset=5776 (local.get $style)) (f64.const 0)) (then (local.set $terraced (i32.const 1))))
      (br_if $styles (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (global.get $pCount))))

    ;; v2 only warps octaves 0 and 1. Keep the unwarped coordinates for the tail.
    (local.set $sx (local.get $x))
    (local.set $sy (local.get $y))
    (if (local.get $v2)
      (then
        (local.set $sx (call $wrapPos (f64.add (local.get $x) (f64.mul (f64.const 0.24)
          (call $grad (i32.const 4224) (local.get $x) (local.get $y) (local.get $period)))) (local.get $period)))
        (local.set $sy (f64.add (local.get $y) (f64.mul (f64.const 0.24)
          (call $grad (i32.const 4228) (local.get $x) (local.get $y) (local.get $period)))))))
    (local.set $gain (f64.const 1))
    (local.set $i (i32.const 0))
    (loop $octave
      (local.set $offset (i32.shl (local.get $i) (i32.const 2)))
      (if (i32.and (local.get $v2) (i32.eq (local.get $i) (i32.const 2)))
        (then
          (local.set $sx (f64.mul (local.get $x) (f64.const 4)))
          (local.set $sy (f64.mul (local.get $y) (f64.const 4)))))
      (local.set $f (call $grad (i32.add (i32.const 4112) (local.get $offset))
        (local.get $sx) (local.get $sy) (local.get $period)))
      (if (f64.gt (local.get $ridge) (f64.const 0))
        (then
          (local.set $r (call $grad (i32.add (i32.const 4176) (local.get $offset))
            (local.get $sx) (local.get $sy) (local.get $period)))
          (local.set $r (f64.sub (f64.const 1)
            (if (result f64) (local.get $v2)
              (then (f64.sub (f64.sqrt (f64.add (f64.mul (local.get $r) (local.get $r))
                (f64.mul (f64.const 0.14) (f64.const 0.14)))) (f64.const 0.14)))
              (else (f64.abs (local.get $r))))))
          (local.set $r (f64.sub (f64.mul (f64.mul (f64.const 2) (local.get $r)) (local.get $r)) (f64.const 1)))))
      (if (i32.and (local.get $v2) (i32.lt_u (local.get $i) (i32.const 2)))
        (then
          ;; Mix before normalisation only on the two warped octaves.
          (local.set $mix (call $mix (local.get $ridge) (local.get $f) (local.get $r)))
          (local.set $h (f64.add (local.get $h) (f64.mul (local.get $amp)
            (f64.div (f64.mul (local.get $gain) (local.get $mix)) (local.get $norm)))))
          (if (i32.eqz (local.get $i))
            (then
              (if (local.get $terraced) (then (local.set $h (call $terrace (local.get $h) (local.get $v2)))))
              (local.set $amp (f64.mul (local.get $amp) (call $envelope (local.get $mix))))))
          (if (i32.eq (i32.add (local.get $i) (i32.const 1)) (local.get $end)) (then (return (local.get $h)))))
        (else
          (local.set $sumF (f64.add (local.get $sumF) (f64.mul (local.get $gain) (local.get $f))))
          (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $gain) (local.get $r))))
          (if (i32.and (local.get $terraced) (i32.eqz (local.get $i)))
            (then
              (local.set $h (call $terrace (f64.add (local.get $h) (f64.mul (local.get $amp)
                (call $mix (local.get $ridge) (call $clampUnit (f64.div (local.get $sumF) (local.get $norm)))
                  (call $clampUnit (f64.div (local.get $sumR) (local.get $norm)))))) (local.get $v2)))
              (if (i32.eq (local.get $end) (i32.const 1)) (then (return (local.get $h))))
              (local.set $sumF (f64.const 0)) (local.set $sumR (f64.const 0))))))
      (local.set $gain (f64.mul (local.get $gain) (f64.const 0.54)))
      (local.set $period (f64.mul (local.get $period) (f64.const 2)))
      (local.set $sx (f64.mul (local.get $sx) (f64.const 2)))
      (local.set $sy (f64.mul (local.get $sy) (f64.const 2)))
      (br_if $octave (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $end))))
    (f64.add (local.get $h) (f64.mul (local.get $amp)
      (call $mix (local.get $ridge) (call $clampUnit (f64.div (local.get $sumF) (local.get $norm)))
        (call $clampUnit (f64.div (local.get $sumR) (local.get $norm)))))))

  ;; The builder is the same three octaves for either version (gain 0.5).
  (func $builder (param $x f64) (param $y f64) (param $p f64) (result f64)
    (local $n f64)
    (local.set $x (call $wrapPos (local.get $x) (local.get $p)))
    (local.set $n (call $grad (i32.const 4096) (local.get $x) (local.get $y) (local.get $p)))
    (local.set $n (f64.add (local.get $n) (f64.mul (f64.const 0.5)
      (call $grad (i32.const 4100) (f64.mul (local.get $x) (f64.const 2))
        (f64.mul (local.get $y) (f64.const 2)) (f64.mul (local.get $p) (f64.const 2))))))
    (local.set $n (f64.add (local.get $n) (f64.mul (f64.const 0.25)
      (call $grad (i32.const 4104) (f64.mul (local.get $x) (f64.const 4))
        (f64.mul (local.get $y) (f64.const 4)) (f64.mul (local.get $p) (f64.const 4))))))
    (call $clampUnit (f64.div (local.get $n) (f64.const 1.75))))

  (func (export "fillWaterBaseGridBand")
    (param $nx i32) (param $ny i32) (param $builderPeriodS f64) (param $builderSeaOffset f64)
    (param $provincePeriodS i32) (param $provinceSeed i32) (param $styleCount i32)
    (param $localPeriodS f64) (param $octaveEnd i32) (param $localNorm f64) (param $v2 i32)
    (local $row i32) (local $col i32) (local $idx i32) (local $row8 i32) (local $col8 i32)
    (local $bands f64) (local $rimScale f64) (local $raw f64) (local $h f64)
    ;; Invalidate cached keys with NaNs; the current ring may have different seeds.
    (memory.fill (i32.const 26880) (i32.const 255) (i32.const 2720))
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (loop $rows
      (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
      (local.set $bands (f64.load offset=16640 (local.get $row8)))
      (local.set $rimScale (f64.load offset=18688 (local.get $row8)))
      (local.set $col (i32.const 0))
      (loop $cols
        (if (i32.load8_u offset=22784 (local.get $idx))
          (then
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $raw (f64.add (call $builder (f64.load offset=8448 (local.get $col8))
              (f64.load offset=14592 (local.get $row8)) (local.get $builderPeriodS)) (local.get $bands)))
            (local.set $h (f64.mul (f64.sub (local.get $raw) (local.get $builderSeaOffset)) (f64.const 900)))
            (if (f64.ne (local.get $rimScale) (f64.const 0))
              (then (local.set $h (f64.add (local.get $h) (f64.mul (local.get $rimScale)
                (f64.add (f64.const 2600) (f64.mul (f64.const 600) (call $clampUnit (local.get $raw)))))))))
            (if (local.get $octaveEnd)
              (then
                (call $evalProvinceBlend (local.get $col)
                  (f64.mul (f64.load offset=12544 (local.get $row8)) (f64.const 2))
                  (local.get $provincePeriodS) (i32.add (local.get $provinceSeed) (i32.const 374761401)) (local.get $styleCount))
                (local.set $h (call $localHeight (local.get $h) (f64.load offset=10496 (local.get $col8))
                  (f64.load offset=20736 (local.get $row8)) (local.get $localPeriodS)
                  (local.get $octaveEnd) (local.get $localNorm) (local.get $v2)))))
            (f64.store offset=32768 (i32.shl (local.get $idx) (i32.const 3)) (local.get $h))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br_if $cols (i32.lt_u (local.tee $col (i32.add (local.get $col) (i32.const 1))) (local.get $nx))))
      (br_if $rows (i32.lt_u (local.tee $row (i32.add (local.get $row) (i32.const 1))) (local.get $ny)))))
)
