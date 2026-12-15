;; Hand-written WebAssembly Text (WAT) organic smooth terrain v2 kernel
;; for @arcward/worldgen (Wave 45-A #5876; Fixed-Width v128 SIMD hill-climb #6678).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously.
;; Bounded linear memory (4 pages = 262,144 B, maxPages = 4 bounded, zero memory.grow, 0 imports).
;; Fixed-Width v128 SIMD only (0xfd 0x00..0xff; zero Relaxed SIMD; 0-ULP bit-exact with TS).
;;
;; Memory layout (4 pages = 262,144 B, all v128 regions 16B aligned):
;;   0      ..   4095 : GXY[256] interleaved (gx, gy) (f64x2)
;;   4096   ..   4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..   4175 : OCT_H0_FBM[16] (i32; [14]=warpHx, [15]=warpHy)
;;   4176   ..   4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..   4815 : COL_XB[72] (f64, [71]=[70])
;;   4816   ..   5391 : COL_XL[72] (f64, [71]=[70])
;;   5392   ..   5967 : ROW_YB[72] (f64)
;;   5968   ..   6543 : ROW_BANDS[72] (f64)
;;   6544   ..   7119 : ROW_RIM_SCALE[72] (f64)
;;   7120   ..   7695 : ROW_YL[72] (f64)
;;   7696   ..   8271 : SCR_X_CUR[72] (f64)
;;   8272   ..   8847 : SCR_TX[72] (f64)
;;   8848   ..   9423 : SCR_SX[72] (f64; tx - 1)
;;   9424   ..   9999 : SCR_U[72] (f64; fade(tx))
;;   10000  ..  10287 : SCR_FXI[72] (i32)
;;   10288  ..  10575 : SCR_X1I[72] (i32)
;;   10576  ..  10831 : WARP_CELL (0..127 fbm 8*v128, 128..255 ridged 8*v128)
;;   10832  ..  10863 : SCALAR_PARAMS[4] (f64: uniformAmp, uniformRidgeW, localNorm, spare)
;;   10880  ..  13183 : LINE_A[36] (36 col-pairs x 64B: p0V, gy0V, p1V, gy1V)
;;   13184  ..  15487 : LINE_B[36] (36 col-pairs x 64B: p0V, gy0V, p1V, gy1V)
;;   16384  ..  57279 : OUT_BASE_H[71 x 72] (40896B f64, 576B/row; packed 67x67 at 16384..52295)
;;   57280  ..  98175 : BUF_FBM[71 x 72] (40896B f64: wX -> wx -> oct1Delta if terraced -> fine fbm)
;;   98176  .. 139071 : BUF_RIDGED[71 x 72] (40896B f64: wY -> wy -> fine smoothRidged)
;;   139072 .. 179967 : BUF_AMP_ENV[71 x 72] (40896B f64: blend amp -> amp * env)
;;   179968 .. 220863 : BUF_RIDGE_W[71 x 72] (40896B f64: blend ridgeW)
;;   220864 .. 241027 : TALUS_A[5041] (20164B f32; during Steps 1-4 holds ROW_TY@220864, ROW_V@221440,
;;                      ROW_FYI@222016, SCR_HX0@222304, SCR_HX1@222592)
;;   241040 .. 261203 : TALUS_B[5041] (20164B f32, stride 71 = 284B/row)

(module
  (memory (export "mem") 4 4)

  (global $gOneV v128 (v128.const f64x2 1.0 1.0))
  (global $gUniform (mut i32) (i32.const 0))
  (global $gAnyRidge (mut i32) (i32.const 0))
  (global $gHasTerr (mut i32) (i32.const 0))
  (global $gH0F (mut i32) (i32.const 0))
  (global $gH0R (mut i32) (i32.const 0))

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))) (i32.const 17))
      (i32.const 668265263)))

  ;; Single-corner xxHash32 Y-mix + avalanche -> GXY byte offset (0..4080, step 16).
  (func $hashY (param $hx i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (call $hashLane (local.get $hx) (local.get $y)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
    (i32.shl (i32.shr_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))) (i32.const 24)) (i32.const 4)))

  ;; Fixed-Width f64x2 quintic fade 6t^5 - 15t^4 + 10t^3.
  (func $fade2 (param $t v128) (result v128)
    (f64x2.mul (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add (f64x2.mul (local.get $t) (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.convert_i32_s (i32.const 6)))) (f64x2.splat (f64.convert_i32_s (i32.const 15)))))
                 (f64x2.splat (f64.convert_i32_s (i32.const 10))))))

  (func $clamp2 (param $v v128) (result v128)
    (f64x2.min (global.get $gOneV) (f64x2.max (f64x2.neg (global.get $gOneV)) (local.get $v))))

  (func $smoothRidge2 (param $n v128) (result v128)
    (local $r v128)
    (local.set $r (f64x2.sub (global.get $gOneV)
      (f64x2.sub (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $n) (local.get $n)) (f64x2.splat (f64.const 0.0196))))
                 (f64x2.splat (f64.const 0.14)))))
    (f64x2.sub (f64x2.mul (f64x2.add (local.get $r) (local.get $r)) (local.get $r)) (global.get $gOneV)))

  (func $mixRidge2 (param $nFV v128) (param $nRV v128) (param $off i32) (result v128)
    (local $rWV v128)
    (local.set $rWV (select (v128.load64_splat offset=10840 (i32.const 0)) (v128.load offset=179968 (local.get $off)) (global.get $gUniform)))
    (v128.bitselect (local.get $nFV)
      (f64x2.add (f64x2.mul (f64x2.sub (global.get $gOneV) (local.get $rWV)) (local.get $nFV))
                 (f64x2.mul (local.get $rWV) (local.get $nRV)))
      (f64x2.eq (local.get $rWV) (i32x4.splat (i32.const 0)))))

  ;; Load 4 corners of cell (fx, fy) into WARP_CELL (fbm @ 10576, and ridged @ 10704 if gAnyRidge).
  ;; laneOff < 0 splats both lanes; laneOff = 0 or 8 writes that single f64 lane.
  (func $loadWarpPair (param $laneOff i32) (param $fx f64) (param $fy f64)
    (local $x1 f64) (local $fxI i32) (local $x1I i32) (local $fyI i32)
    (local $pass i32) (local $h0 i32) (local $dst i32) (local $hx0 i32) (local $hx1 i32)
    (local $i i32) (local $k i32) (local $p i32)
    (local.set $x1 (f64.add (local.get $fx) (f64.convert_i32_s (i32.const 1))))
    (if (f64.eq (local.get $x1) (f64.load offset=10856 (i32.const 0))) (then (local.set $x1 (f64.convert_i32_s (i32.const 0)))))
    (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
    (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
    (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
    (block $pDone
      (loop $pLp
        (local.set $h0 (select (global.get $gH0R) (global.get $gH0F) (local.get $pass)))
        (local.set $dst (select (i32.const 10704) (i32.const 10576) (local.get $pass)))
        (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
        (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
        (local.set $i (i32.const 0))
        (block $d
          (loop $lp
            (br_if $d (i32.ge_u (local.get $i) (i32.const 4)))
            (local.set $k (call $hashY (select (local.get $hx1) (local.get $hx0) (i32.and (local.get $i) (i32.const 1)))
                                       (i32.add (local.get $fyI) (i32.shr_u (local.get $i) (i32.const 1)))))
            (local.set $p (i32.add (local.get $dst) (i32.shl (local.get $i) (i32.const 5))))
            (if (i32.lt_s (local.get $laneOff) (i32.const 0))
              (then
                (v128.store offset=0  (local.get $p) (v128.load64_splat offset=0 (local.get $k)))
                (v128.store offset=16 (local.get $p) (v128.load64_splat offset=8 (local.get $k))))
              (else
                (local.set $p (i32.add (local.get $p) (local.get $laneOff)))
                (f64.store offset=0  (local.get $p) (f64.load offset=0 (local.get $k)))
                (f64.store offset=16 (local.get $p) (f64.load offset=8 (local.get $k)))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $lp)))
        (br_if $pDone (i32.or (local.get $pass) (i32.eqz (global.get $gAnyRidge))))
        (local.set $pass (i32.const 1))
        (br $pLp))))

  ;; Unified cell-pair-fast 2-wide f64x2 SIMD warped octave (oct 0 + envelope, or oct 1).
  (func $evalWarpedOctave (param $octIdx i32) (param $localPeriodS f64)
    (local $off i32) (local $wF i32) (local $wR i32)
    (local $scale f64) (local $period f64) (local $fx0 f64) (local $fy0 f64) (local $fx1 f64) (local $fy1 f64)
    (local $oneV v128) (local $zeroV v128) (local $scaleV v128) (local $periodV v128)
    (local $cFxV v128) (local $cFyV v128) (local $nanV v128)
    (local $normV v128)
    (local $wxV v128) (local $wyV v128) (local $fxV v128) (local $fyV v128)
    (local $txV v128) (local $tyV v128) (local $sxV v128) (local $syV v128) (local $uV v128) (local $vV v128)
    (local $aV v128) (local $bV v128) (local $nFV v128) (local $nRV v128)
    (local $mixV v128) (local $ampV v128) (local $tEnvV v128) (local $envV v128) (local $deltaV v128)

    (local.set $wF (i32.const 10576))
    (local.set $wR (i32.const 10704))
    (local.set $oneV (global.get $gOneV))
    (local.set $zeroV (i32x4.splat (i32.const 0)))
    (local.set $nanV (f64x2.div (local.get $zeroV) (local.get $zeroV)))
    (local.set $cFxV (local.get $nanV))
    (local.set $cFyV (local.get $nanV))
    (local.set $normV (v128.load64_splat offset=10848 (i32.const 0)))

    (global.set $gH0F (i32.load offset=4112 (i32.shl (local.get $octIdx) (i32.const 2))))
    (global.set $gH0R (i32.load offset=4176 (i32.shl (local.get $octIdx) (i32.const 2))))
    (local.set $scale (f64.convert_i32_s (i32.add (local.get $octIdx) (i32.const 1))))
    (local.set $period (f64.mul (local.get $localPeriodS) (local.get $scale)))
    (f64.store offset=10856 (i32.const 0) (local.get $period))
    (local.set $scaleV (f64x2.splat (local.get $scale)))
    (local.set $periodV (f64x2.splat (local.get $period)))

    (local.set $off (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_u (local.get $off) (i32.const 40896)))
        (local.set $wxV (f64x2.mul (v128.load offset=57280 (local.get $off)) (local.get $scaleV)))
        (local.set $wxV (v128.andnot (local.get $wxV) (f64x2.ge (local.get $wxV) (local.get $periodV))))
        (local.set $wyV (f64x2.mul (v128.load offset=98176 (local.get $off)) (local.get $scaleV)))
        (local.set $fxV (f64x2.floor (local.get $wxV)))
        (local.set $fyV (f64x2.floor (local.get $wyV)))
        (local.set $txV (f64x2.sub (local.get $wxV) (local.get $fxV)))
        (local.set $tyV (f64x2.sub (local.get $wyV) (local.get $fyV)))
        (local.set $sxV (f64x2.sub (local.get $txV) (local.get $oneV)))
        (local.set $syV (f64x2.sub (local.get $tyV) (local.get $oneV)))
        (local.set $uV (call $fade2 (local.get $txV)))
        (local.set $vV (call $fade2 (local.get $tyV)))

        (if (i32.eqz (i64x2.all_true (v128.and (f64x2.eq (local.get $fxV) (local.get $cFxV))
                                               (f64x2.eq (local.get $fyV) (local.get $cFyV)))))
          (then
            (local.set $fx0 (f64x2.extract_lane 0 (local.get $fxV)))
            (local.set $fy0 (f64x2.extract_lane 0 (local.get $fyV)))
            (local.set $fx1 (f64x2.extract_lane 1 (local.get $fxV)))
            (local.set $fy1 (f64x2.extract_lane 1 (local.get $fyV)))
            (if (i32.and (f64.eq (local.get $fx0) (local.get $fx1)) (f64.eq (local.get $fy0) (local.get $fy1)))
              (then
                (call $loadWarpPair (i32.const -1) (local.get $fx0) (local.get $fy0))
                (local.set $cFxV (local.get $fxV))
                (local.set $cFyV (local.get $fyV)))
              (else
                (call $loadWarpPair (i32.const 0) (local.get $fx0) (local.get $fy0))
                (call $loadWarpPair (i32.const 8) (local.get $fx1) (local.get $fy1))
                (local.set $cFxV (local.get $nanV))))))

        ;; Inlined L1-hot f64x2 bilerp (WARP_CELL @ $wF / $wR, zero call overhead).
        (local.set $aV (f64x2.add (f64x2.mul (v128.load offset=0 (local.get $wF)) (local.get $txV)) (f64x2.mul (v128.load offset=16 (local.get $wF)) (local.get $tyV))))
        (local.set $aV (f64x2.add (local.get $aV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (f64x2.mul (v128.load offset=32 (local.get $wF)) (local.get $sxV)) (f64x2.mul (v128.load offset=48 (local.get $wF)) (local.get $tyV))) (local.get $aV)))))
        (local.set $bV (f64x2.add (f64x2.mul (v128.load offset=64 (local.get $wF)) (local.get $txV)) (f64x2.mul (v128.load offset=80 (local.get $wF)) (local.get $syV))))
        (local.set $bV (f64x2.add (local.get $bV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (f64x2.mul (v128.load offset=96 (local.get $wF)) (local.get $sxV)) (f64x2.mul (v128.load offset=112 (local.get $wF)) (local.get $syV))) (local.get $bV)))))
        (local.set $nFV (f64x2.add (local.get $aV) (f64x2.mul (local.get $vV) (f64x2.sub (local.get $bV) (local.get $aV)))))

        (local.set $mixV
          (if (result v128) (global.get $gAnyRidge)
            (then
              (local.set $aV (f64x2.add (f64x2.mul (v128.load offset=0 (local.get $wR)) (local.get $txV)) (f64x2.mul (v128.load offset=16 (local.get $wR)) (local.get $tyV))))
              (local.set $aV (f64x2.add (local.get $aV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (f64x2.mul (v128.load offset=32 (local.get $wR)) (local.get $sxV)) (f64x2.mul (v128.load offset=48 (local.get $wR)) (local.get $tyV))) (local.get $aV)))))
              (local.set $bV (f64x2.add (f64x2.mul (v128.load offset=64 (local.get $wR)) (local.get $txV)) (f64x2.mul (v128.load offset=80 (local.get $wR)) (local.get $syV))))
              (local.set $bV (f64x2.add (local.get $bV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (f64x2.mul (v128.load offset=96 (local.get $wR)) (local.get $sxV)) (f64x2.mul (v128.load offset=112 (local.get $wR)) (local.get $syV))) (local.get $bV)))))
              (local.set $nRV (f64x2.add (local.get $aV) (f64x2.mul (local.get $vV) (f64x2.sub (local.get $bV) (local.get $aV)))))
              (call $mixRidge2 (local.get $nFV) (call $smoothRidge2 (local.get $nRV)) (local.get $off)))
            (else (local.get $nFV))))

        (if (i32.eqz (local.get $octIdx))
          (then
            (local.set $ampV (select (v128.load64_splat offset=10832 (i32.const 0)) (v128.load offset=139072 (local.get $off)) (global.get $gUniform)))
            (local.set $tEnvV (f64x2.min (local.get $oneV) (f64x2.max (local.get $zeroV) (f64x2.mul (f64x2.add (local.get $mixV) (f64x2.splat (f64.const 0.35))) (f64x2.splat (f64.const 1.1111111111111112))))))
            (local.set $envV (f64x2.add (f64x2.splat (f64.const 0.25)) (f64x2.mul (f64x2.splat (f64.const 0.9)) (f64x2.mul (f64x2.mul (local.get $tEnvV) (local.get $tEnvV)) (f64x2.sub (f64x2.splat (f64.convert_i32_s (i32.const 3))) (f64x2.mul (f64x2.add (local.get $oneV) (local.get $oneV)) (local.get $tEnvV)))))))
            (v128.store offset=139072 (local.get $off) (f64x2.mul (local.get $ampV) (local.get $envV)))
            (v128.store offset=16384 (local.get $off) (f64x2.add (v128.load offset=16384 (local.get $off)) (f64x2.mul (local.get $ampV) (f64x2.div (local.get $mixV) (local.get $normV))))))
          (else
            (local.set $deltaV (f64x2.mul (v128.load offset=139072 (local.get $off)) (f64x2.div (f64x2.mul (f64x2.splat (f64.const 0.54)) (local.get $mixV)) (local.get $normV))))
            (if (global.get $gHasTerr)
              (then (v128.store offset=57280 (local.get $off) (local.get $deltaV)))
              (else (v128.store offset=16384 (local.get $off) (f64x2.add (v128.load offset=16384 (local.get $off)) (local.get $deltaV)))))))
        (local.set $off (i32.add (local.get $off) (i32.const 16)))
        (br $wLp))))

  ;; Fills one horizontal gradient line (36 pairs x 64B: p0V, gy0V, p1V, gy1V) at $dst for integer row $yI.
  ;; Reuses gx1/gy1 -> gx0/gy0 whenever hx0 == prevHx1 so each unique grid vertex is hashed once.
  (func $fillGradLine (param $dst i32) (param $yI i32)
    (local $col i32) (local $col4 i32) (local $addr i32) (local $gOff i32)
    (local $hx0 i32) (local $hx1 i32) (local $prevHx0 i32) (local $prevHx1 i32) (local $hasCol i32)
    (local $k0 i32) (local $k1 i32) (local $gx0 f64) (local $gy0 f64) (local $gx1 f64) (local $gy1 f64) (local $tx f64)
    (local.set $gOff (local.get $dst))
    (block $d
      (loop $lp
        (br_if $d (i32.ge_u (local.get $col) (i32.const 72)))
        (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
        (local.set $hx0 (i32.load offset=8848 (local.get $col4)))
        (local.set $hx1 (i32.load offset=9136 (local.get $col4)))
        (if (i32.eqz (i32.and (local.get $hasCol) (i32.and (i32.eq (local.get $hx0) (local.get $prevHx0)) (i32.eq (local.get $hx1) (local.get $prevHx1)))))
          (then
            (if (i32.and (local.get $hasCol) (i32.eq (local.get $hx0) (local.get $prevHx1)))
              (then
                (local.set $gx0 (local.get $gx1))
                (local.set $gy0 (local.get $gy1)))
              (else
                (local.set $k0 (call $hashY (local.get $hx0) (local.get $yI)))
                (local.set $gx0 (f64.load offset=0 (local.get $k0)))
                (local.set $gy0 (f64.load offset=8 (local.get $k0)))))
            (local.set $k1 (call $hashY (local.get $hx1) (local.get $yI)))
            (local.set $gx1 (f64.load offset=0 (local.get $k1)))
            (local.set $gy1 (f64.load offset=8 (local.get $k1)))
            (local.set $prevHx0 (local.get $hx0))
            (local.set $prevHx1 (local.get $hx1))
            (local.set $hasCol (i32.const 1))))
        (local.set $tx (f64.load offset=8272 (local.get $addr)))
        (f64.store offset=0  (local.get $gOff) (f64.mul (local.get $gx0) (local.get $tx)))
        (f64.store offset=16 (local.get $gOff) (local.get $gy0))
        (f64.store offset=32 (local.get $gOff) (f64.mul (local.get $gx1) (f64.sub (local.get $tx) (f64.convert_i32_s (i32.const 1)))))
        (f64.store offset=48 (local.get $gOff) (local.get $gy1))
        (local.set $gOff (i32.add (local.get $gOff) (select (i32.const 56) (i32.const 8) (i32.and (local.get $col) (i32.const 1)))))
        (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $lp))))

  ;; Runs one 71x72 octave accumulation pass reusing precomputed TX/SX/U, FXI/X1I, ROW_TY/ROW_V/ROW_FYI,
  ;; with double-buffered LINE_A <-> LINE_B pointer swap (0 memory copies on fyI == prevY1I).
  (func $accumPass (param $accBase i32) (param $h0 i32) (param $amp f64) (param $isSmoothRidged i32)
    (local $col4 i32) (local $row i32) (local $row4 i32) (local $addr i32)
    (local $fyI i32) (local $y1I i32) (local $prevFyI i32) (local $prevY1I i32)
    (local $topLine i32) (local $botLine i32) (local $tmp i32)
    (local $tptr i32) (local $bptr i32) (local $optr i32)
    (local $oneV v128) (local $ampV v128)
    (local $tyV v128) (local $syV v128) (local $vV v128) (local $uV v128)
    (local $aV v128) (local $bV v128) (local $nV v128)

    (local.set $oneV (global.get $gOneV))
    (local.set $ampV (f64x2.splat (local.get $amp)))

    ;; Hash column X coordinates once for this seed $h0.
    (block $hDone
      (loop $hLp
        (br_if $hDone (i32.ge_u (local.get $col4) (i32.const 288)))
        (i32.store offset=8848 (local.get $col4) (call $hashLane (local.get $h0) (i32.load offset=10000 (local.get $col4))))
        (i32.store offset=9136 (local.get $col4) (call $hashLane (local.get $h0) (i32.load offset=10288 (local.get $col4))))
        (local.set $col4 (i32.add (local.get $col4) (i32.const 4)))
        (br $hLp)))

    (local.set $topLine (i32.const 10880))
    (local.set $botLine (i32.const 13184))
    (local.set $prevFyI (i32.const -2147483648))
    (local.set $prevY1I (i32.const -2147483648))
    (local.set $optr (local.get $accBase))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.ge_u (local.get $row) (i32.const 568)))
        (local.set $fyI (i32.load offset=15488 (local.get $row4)))
        (if (i32.ne (local.get $fyI) (local.get $prevFyI))
          (then
            (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
            (if (i32.eq (local.get $fyI) (local.get $prevY1I))
              (then
                (local.set $tmp (local.get $topLine))
                (local.set $topLine (local.get $botLine))
                (local.set $botLine (local.get $tmp)))
              (else
                (call $fillGradLine (local.get $topLine) (local.get $fyI))))
            (call $fillGradLine (local.get $botLine) (local.get $y1I))
            (local.set $prevFyI (local.get $fyI))
            (local.set $prevY1I (local.get $y1I))))

        (local.set $tyV (v128.load64_splat offset=15776 (local.get $row)))
        (local.set $syV (f64x2.sub (local.get $tyV) (local.get $oneV)))
        (local.set $vV  (v128.load64_splat offset=220864 (local.get $row)))
        (local.set $tptr (local.get $topLine))
        (local.set $bptr (local.get $botLine))
        (local.set $addr (i32.const 0))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.ge_u (local.get $addr) (i32.const 576)))
            (local.set $uV (v128.load offset=9424 (local.get $addr)))
            (local.set $aV (f64x2.add (v128.load offset=0 (local.get $tptr)) (f64x2.mul (v128.load offset=16 (local.get $tptr)) (local.get $tyV))))
            (local.set $aV (f64x2.add (local.get $aV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (v128.load offset=32 (local.get $tptr)) (f64x2.mul (v128.load offset=48 (local.get $tptr)) (local.get $tyV))) (local.get $aV)))))
            (local.set $bV (f64x2.add (v128.load offset=0 (local.get $bptr)) (f64x2.mul (v128.load offset=16 (local.get $bptr)) (local.get $syV))))
            (local.set $bV (f64x2.add (local.get $bV) (f64x2.mul (local.get $uV) (f64x2.sub (f64x2.add (v128.load offset=32 (local.get $bptr)) (f64x2.mul (v128.load offset=48 (local.get $bptr)) (local.get $syV))) (local.get $bV)))))
            (local.set $nV (f64x2.add (local.get $aV) (f64x2.mul (local.get $vV) (f64x2.sub (local.get $bV) (local.get $aV)))))
            (if (local.get $isSmoothRidged)
              (then (local.set $nV (call $smoothRidge2 (local.get $nV)))))
            (v128.store (local.get $optr) (f64x2.add (v128.load (local.get $optr)) (f64x2.mul (local.get $ampV) (local.get $nV))))
            (local.set $tptr (i32.add (local.get $tptr) (i32.const 64)))
            (local.set $bptr (i32.add (local.get $bptr) (i32.const 64)))
            (local.set $optr (i32.add (local.get $optr) (i32.const 16)))
            (local.set $addr (i32.add (local.get $addr) (i32.const 16)))
            (br $cLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 8)))
        (local.set $row4 (i32.add (local.get $row4) (i32.const 4)))
        (br $rLp))))

  ;; Shared-geometry single or dual-field 71x72 periodic octave accumulator (builder, warp wX+wY, fine fbm+ridged).
  (func $accumOctaves72
    (param $isBuilder i32) (param $accA i32) (param $accB i32)
    (param $h0BaseA i32) (param $h0BaseB i32) (param $firstPeriodX f64)
    (param $startOct i32) (param $endOct i32) (param $srB i32)
    (local $colXBase i32) (local $rowYBase i32) (local $gain f64)
    (local $oct i32) (local $oct4 i32) (local $addr i32) (local $col4 i32)
    (local $amp f64) (local $px f64) (local $scalePow f64)
    (local $x f64) (local $y f64) (local $fx f64) (local $fy f64) (local $tx f64) (local $x1 f64)
    (local $fOne f64) (local $fTwo f64) (local $fZero f64)

    (local.set $colXBase (select (i32.const 4240) (i32.const 4816) (local.get $isBuilder)))
    (local.set $rowYBase (select (i32.const 5392) (i32.const 7120) (local.get $isBuilder)))
    (local.set $gain (select (f64.const 0.5) (f64.const 0.54) (local.get $isBuilder)))

    (local.set $fOne (f64.convert_i32_s (i32.const 1)))
    (local.set $fTwo (f64.convert_i32_s (i32.const 2)))
    (local.set $fZero (f64.convert_i32_s (i32.const 0)))
    (memory.fill (local.get $accA) (i32.const 0) (i32.const 40896))
    (if (local.get $accB) (then (memory.fill (local.get $accB) (i32.const 0) (i32.const 40896))))
    (if (i32.ge_s (local.get $startOct) (local.get $endOct)) (then (return)))

    (local.set $amp (local.get $fOne))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $fOne))
    (if (local.get $startOct)
      (then
        (local.set $amp (f64.mul (local.get $gain) (local.get $gain)))
        (local.set $scalePow (f64.convert_i32_s (i32.const 4)))
        (local.set $px (f64.mul (local.get $px) (local.get $scalePow)))))

    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_u (local.get $addr) (i32.const 576)))
        (local.set $x (f64.load (i32.add (local.get $colXBase) (local.get $addr))))
        (if (f64.ge (local.get $x) (local.get $firstPeriodX)) (then (local.set $x (local.get $fZero))))
        (f64.store offset=7696 (local.get $addr) (f64.mul (local.get $x) (local.get $scalePow)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
        (br $seedLp)))

    (local.set $oct (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))

        ;; Shared column prep (TX, SX, FXI, X1I, U) once per octave.
        (local.set $addr (i32.const 0))
        (local.set $col4 (i32.const 0))
        (block $cpDone
          (loop $cpLp
            (br_if $cpDone (i32.ge_u (local.get $addr) (i32.const 576)))
            (local.set $x (f64.load offset=7696 (local.get $addr)))
            (f64.store offset=7696 (local.get $addr) (f64.mul (local.get $x) (local.get $fTwo)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $fOne)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (local.get $fZero))))
            (f64.store offset=8272 (local.get $addr) (local.get $tx))
            (i32.store offset=10000 (local.get $col4) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (i32.store offset=10288 (local.get $col4) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
            (local.set $col4 (i32.add (local.get $col4) (i32.const 4)))
            (br $cpLp)))

        ;; Shared row prep (ROW_TY @ 15776, ROW_FYI @ 15488) once per octave.
        (local.set $addr (i32.const 0))
        (local.set $col4 (i32.const 0))
        (block $rpDone
          (loop $rpLp
            (br_if $rpDone (i32.ge_u (local.get $addr) (i32.const 568)))
            (local.set $y (f64.mul (f64.load (i32.add (local.get $rowYBase) (local.get $addr))) (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (f64.store offset=15776 (local.get $addr) (f64.sub (local.get $y) (local.get $fy)))
            (i32.store offset=15488 (local.get $col4) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
            (local.set $col4 (i32.add (local.get $col4) (i32.const 4)))
            (br $rpLp)))

        ;; Shared 2-wide fade(tx) -> SCR_U and fade(ty) -> ROW_V (@ 220864).
        (local.set $addr (i32.const 0))
        (block $fdDone
          (loop $fdLp
            (br_if $fdDone (i32.ge_u (local.get $addr) (i32.const 576)))
            (v128.store offset=9424   (local.get $addr) (call $fade2 (v128.load offset=8272  (local.get $addr))))
            (v128.store offset=220864 (local.get $addr) (call $fade2 (v128.load offset=15776 (local.get $addr))))
            (local.set $addr (i32.add (local.get $addr) (i32.const 16)))
            (br $fdLp)))

        (local.set $oct4 (i32.shl (local.get $oct) (i32.const 2)))
        (call $accumPass (local.get $accA) (i32.load (i32.add (local.get $h0BaseA) (local.get $oct4))) (local.get $amp) (i32.const 0))
        (if (local.get $accB)
          (then (call $accumPass (local.get $accB) (i32.load (i32.add (local.get $h0BaseB) (local.get $oct4))) (local.get $amp) (local.get $srB))))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $fTwo)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $fTwo)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  (func $flux4 (param $vc v128) (param $vn v128) (param $thresh4 v128) (result v128)
    (local $d v128)
    (local.set $d (f32x4.sub (local.get $vc) (local.get $vn)))
    (v128.or (f32x4.max (f32x4.sub (f32x4.abs (local.get $d)) (local.get $thresh4)) (i32x4.splat (i32.const 0)))
             (v128.and (local.get $d) (i32x4.splat (i32.const -2147483648)))))

  ;; v128 f32x4 SIMD thermal talus + convex crest-rounding pass over stride-71 f32 grid (284 B/row).
  (func $talusPass (param $src i32) (param $dst i32) (param $rStart i32) (param $thresh f32)
    (local $r i32) (local $c i32) (local $cc i32) (local $rEnd i32) (local $cLast i32) (local $rBase i32)
    (local $bOff i32) (local $delta i32)
    (local $thresh4 v128) (local $q4 v128) (local $rate4 v128) (local $crest4 v128)
    (local $vc v128) (local $vn v128) (local $vs v128) (local $vw v128) (local $ve v128)
    (local $fluxSum v128) (local $avg4 v128) (local $crest v128)

    (local.set $rEnd (i32.sub (i32.const 70) (local.get $rStart)))
    (local.set $cLast (i32.sub (i32.const 67) (local.get $rStart)))
    (local.set $delta (i32.add (i32.sub (local.get $dst) (local.get $src)) (i32.const 284)))
    (local.set $thresh4 (f32x4.splat (local.get $thresh)))
    (local.set $q4 (f32x4.splat (f32.const 0.25)))
    (local.set $rate4 (f32x4.splat (f32.const 0.16)))
    (local.set $crest4 (f32x4.splat (f32.const 0.12)))

    (local.set $rBase (i32.add (local.get $src) (i32.mul (i32.sub (local.get $rStart) (i32.const 1)) (i32.const 284))))
    (local.set $r (local.get $rStart))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.gt_s (local.get $r) (local.get $rEnd)))
        (local.set $c (local.get $rStart))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.gt_s (local.get $c) (local.get $rEnd)))
            (local.set $cc (select (local.get $cLast) (local.get $c) (i32.gt_s (local.get $c) (local.get $cLast))))
            (local.set $bOff (i32.add (local.get $rBase) (i32.shl (local.get $cc) (i32.const 2))))

            (local.set $vn (v128.load offset=0 (local.get $bOff)))
            (local.set $vw (v128.load offset=280 (local.get $bOff)))
            (local.set $vc (v128.load offset=284 (local.get $bOff)))
            (local.set $ve (v128.load offset=288 (local.get $bOff)))
            (local.set $vs (v128.load offset=568 (local.get $bOff)))

            (local.set $fluxSum
              (f32x4.add
                (f32x4.add (call $flux4 (local.get $vc) (local.get $vn) (local.get $thresh4))
                           (call $flux4 (local.get $vc) (local.get $vs) (local.get $thresh4)))
                (f32x4.add (call $flux4 (local.get $vc) (local.get $vw) (local.get $thresh4))
                           (call $flux4 (local.get $vc) (local.get $ve) (local.get $thresh4)))))
            (local.set $avg4 (f32x4.mul (local.get $q4) (f32x4.add (f32x4.add (local.get $vn) (local.get $vs)) (f32x4.add (local.get $vw) (local.get $ve)))))
            (local.set $crest (f32x4.max (f32x4.sub (local.get $vc) (local.get $avg4)) (i32x4.splat (i32.const 0))))
            (v128.store (i32.add (local.get $bOff) (local.get $delta))
              (f32x4.sub (f32x4.sub (local.get $vc) (f32x4.mul (local.get $rate4) (local.get $fluxSum)))
                         (f32x4.mul (local.get $crest4) (local.get $crest))))

            (local.set $c (i32.add (local.get $c) (i32.const 4)))
            (br $cLp)))
        (local.set $rBase (i32.add (local.get $rBase) (i32.const 284)))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rLp))))

  ;; Main exported entrypoint: fills packed 67x67 OUT_BASE_H[0..4488] at offset 16384.
  (func (export "fillTileBaseHeightsV2")
    (param $builderPeriodS f64) (param $builderSeaOffset f64)
    (param $localPeriodS f64) (param $octaveEnd i32) (param $localNorm f64) (param $thresh f32)
    (param $uniformFlag i32) (param $uniformAmp f64) (param $uniformRidgeW f64)
    (param $anyRidge i32) (param $hasTerrace i32) (param $phase i32) (result i32)

    (local $row i32) (local $col i32) (local $idx i32) (local $addr i32) (local $end i32)
    (local $normV v128) (local $mixV v128) (local $zeroV v128)
    (local $bandsV v128) (local $rimV v128) (local $bRawV v128) (local $seaV v128)
    (local $warpV v128) (local $perV v128) (local $yLV v128) (local $wxV v128)

    (global.set $gUniform (local.get $uniformFlag))
    (global.set $gAnyRidge (local.get $anyRidge))
    (global.set $gHasTerr (local.get $hasTerrace))
    (f64.store offset=10832 (i32.const 0) (local.get $uniformAmp))
    (f64.store offset=10840 (i32.const 0) (local.get $uniformRidgeW))
    (f64.store offset=10848 (i32.const 0) (local.get $localNorm))
    (local.set $zeroV (i32x4.splat (i32.const 0)))

    (if (i32.eqz (local.get $phase))
      (then
        ;; 1. Builder macro + rim across 71x72 stencil (2-wide f64x2 SIMD).
        (call $accumOctaves72
          (i32.const 1) (i32.const 16384) (i32.const 0)
          (i32.const 4096) (i32.const 0) (local.get $builderPeriodS)
          (i32.const 0) (i32.const 3) (i32.const 0))

        (local.set $seaV (f64x2.splat (local.get $builderSeaOffset)))
        (local.set $idx (i32.const 0))
        (local.set $row (i32.const 0))
        (block $bRowDone
          (loop $bRowLp
            (br_if $bRowDone (i32.ge_u (local.get $row) (i32.const 568)))
            (local.set $bandsV (v128.load64_splat offset=5968 (local.get $row)))
            (local.set $rimV (v128.load64_splat offset=6544 (local.get $row)))
            (local.set $end (i32.add (local.get $idx) (i32.const 576)))
            (block $bColDone
              (loop $bColLp
                (br_if $bColDone (i32.ge_u (local.get $idx) (local.get $end)))
                (local.set $bRawV (f64x2.add (call $clamp2 (f64x2.div (v128.load offset=16384 (local.get $idx)) (f64x2.splat (f64.const 1.75)))) (local.get $bandsV)))
                (v128.store offset=16384 (local.get $idx)
                  (f64x2.add
                    (f64x2.mul (f64x2.sub (local.get $bRawV) (local.get $seaV)) (f64x2.splat (f64.convert_i32_s (i32.const 900))))
                    (f64x2.mul (local.get $rimV) (f64x2.add (f64x2.splat (f64.convert_i32_s (i32.const 2600))) (f64x2.mul (f64x2.splat (f64.convert_i32_s (i32.const 600))) (call $clamp2 (local.get $bRawV)))))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 16)))
                (br $bColLp)))
            (local.set $row (i32.add (local.get $row) (i32.const 8)))
            (br $bRowLp)))

        (if (i32.gt_s (local.get $octaveEnd) (i32.const 0))
          (then
            ;; 2. Dual domain warp fields (wX -> BUF_FBM, wY -> BUF_RIDGED) in one shared-geometry pass, then f64x2 warp.
            (call $accumOctaves72
              (i32.const 0) (i32.const 57280) (i32.const 98176)
              (i32.const 4168) (i32.const 4172) (local.get $localPeriodS)
              (i32.const 0) (i32.const 1) (i32.const 0))

            (local.set $warpV (f64x2.splat (f64.const 0.24)))
            (local.set $perV (f64x2.splat (local.get $localPeriodS)))
            (local.set $idx (i32.const 0))
            (local.set $row (i32.const 0))
            (block $wRowDone
              (loop $wRowLp
                (br_if $wRowDone (i32.ge_u (local.get $row) (i32.const 568)))
                (local.set $yLV (v128.load64_splat offset=7120 (local.get $row)))
                (local.set $col (i32.const 0))
                (block $wColDone
                  (loop $wColLp
                    (br_if $wColDone (i32.ge_u (local.get $col) (i32.const 576)))
                    (local.set $wxV (f64x2.add (v128.load offset=4816 (local.get $col)) (f64x2.mul (local.get $warpV) (v128.load offset=57280 (local.get $idx)))))
                    (local.set $wxV (v128.bitselect (f64x2.add (local.get $wxV) (local.get $perV)) (local.get $wxV) (f64x2.lt (local.get $wxV) (local.get $zeroV))))
                    (local.set $wxV (v128.bitselect (f64x2.sub (local.get $wxV) (local.get $perV)) (local.get $wxV) (f64x2.ge (local.get $wxV) (local.get $perV))))
                    (v128.store offset=57280 (local.get $idx) (local.get $wxV))
                    (v128.store offset=98176 (local.get $idx) (f64x2.add (local.get $yLV) (f64x2.mul (local.get $warpV) (v128.load offset=98176 (local.get $idx)))))
                    (local.set $idx (i32.add (local.get $idx) (i32.const 16)))
                    (local.set $col (i32.add (local.get $col) (i32.const 16)))
                    (br $wColLp)))
                (local.set $row (i32.add (local.get $row) (i32.const 8)))
                (br $wRowLp)))

            ;; 3. Warped octave 0 (+ envelope) and warped octave 1.
            (call $evalWarpedOctave (i32.const 0) (local.get $localPeriodS))
            (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
              (then (call $evalWarpedOctave (i32.const 1) (local.get $localPeriodS))))
            (if (local.get $hasTerrace) (then (return (i32.const 1))))))))

    ;; 4. Fine octaves [2, octaveEnd) weighted by amp * env (shared-geometry fbm + smoothRidged).
    (if (i32.gt_s (local.get $octaveEnd) (i32.const 2))
      (then
        (call $accumOctaves72
          (i32.const 0) (i32.const 57280) (select (i32.const 98176) (i32.const 0) (local.get $anyRidge))
          (i32.const 4112) (i32.const 4176) (local.get $localPeriodS)
          (i32.const 2) (local.get $octaveEnd) (i32.const 1))
        (local.set $normV (f64x2.splat (local.get $localNorm)))
        (local.set $addr (i32.const 0))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.ge_u (local.get $addr) (i32.const 40896)))
            (local.set $mixV (call $clamp2 (f64x2.div (v128.load offset=57280 (local.get $addr)) (local.get $normV))))
            (if (local.get $anyRidge)
              (then
                (local.set $mixV
                  (call $mixRidge2 (local.get $mixV)
                    (call $clamp2 (f64x2.div (v128.load offset=98176 (local.get $addr)) (local.get $normV)))
                    (local.get $addr)))))
            (v128.store offset=16384 (local.get $addr)
              (f64x2.add (v128.load offset=16384 (local.get $addr))
                (f64x2.mul (v128.load offset=139072 (local.get $addr)) (local.get $mixV))))
            (local.set $addr (i32.add (local.get $addr) (i32.const 16)))
            (br $cLp)))))

    ;; 5. Copy 71x71 OUT_BASE_H (stride 72) -> TALUS_A (stride 71, 20164 B) & run 2 SIMD talus passes.
    (local.set $idx (i32.const 16384))
    (local.set $addr (i32.const 220864))
    (local.set $col (i32.const 0))
    (block $cpDone
      (loop $cpLp
        (br_if $cpDone (i32.ge_u (local.get $addr) (i32.const 241028)))
        (f32.store (local.get $addr) (f32.demote_f64 (f64.load (local.get $idx))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 4)))
        (if (i32.eq (local.tee $col (i32.add (local.get $col) (i32.const 1))) (i32.const 71))
          (then
            (local.set $col (i32.const 0))
            (local.set $idx (i32.add (local.get $idx) (i32.const 8)))))
        (br $cpLp)))

    (call $talusPass (i32.const 220864) (i32.const 241040) (i32.const 1) (local.get $thresh))
    (call $talusPass (i32.const 241040) (i32.const 220864) (i32.const 2) (local.get $thresh))

    ;; 6. Pack inner 67x67 TALUS_A[2..68][2..68] -> contiguous OUT_BASE_H[0..4488] (16384..52295).
    (local.set $idx (i32.const 16384))
    (local.set $addr (i32.const 221440))
    (local.set $col (i32.const 0))
    (block $outDone
      (loop $outLp
        (br_if $outDone (i32.ge_u (local.get $idx) (i32.const 52296)))
        (f64.store (local.get $idx) (f64.promote_f32 (f32.load (local.get $addr))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 4)))
        (if (i32.eq (local.tee $col (i32.add (local.get $col) (i32.const 1))) (i32.const 67))
          (then
            (local.set $col (i32.const 0))
            (local.set $addr (i32.add (local.get $addr) (i32.const 16)))))
        (br $outLp)))
    (i32.const 0))
)
