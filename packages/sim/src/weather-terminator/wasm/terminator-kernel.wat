;; Deterministic Float64 Ringworld Terminator Microclimate WASM kernel
;; for packages/sim/src/weather-terminator/ (issue #736).
;;
;; Zero external imports, strictly <= 4,096 bytes for synchronous WebAssembly.Module compilation.
;; Linear memory layout (2 x 64 KiB pages = 131,072 bytes):
;;   [0..248)     : spec & tuning header (31 x f64)
;;   [256..336)   : scalar outputs [airDensity, penumbra, mistDensity, mistHeightM, dewGlint,
;;                  gustMps, gustS, gustU, moisture, audioGustLevel] (10 x f64)
;;   [512..528)   : private rempio2 scratch [rem0, rem1] (2 x f64)
;;   [1024.. )    : batch SoA buffers (MAX_BATCH = 512, stride 4096 B per f64 array):
;;                  +0..+5*4096   : inputs  [absS, u, heightM, aglM, wetness, tempC]
;;                  +6..+15*4096  : outputs [airDensity..audioGustLevel]
;;                  [66560..67072): outPhase[512] (u8: 0=none, 1=dawn, 2=dusk)

(module
  (memory (export "mem") 2 2)

  (global $ZERO f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $TWO f64 (f64.const 2.0))
  (global $HALF f64 (f64.const 0.5))
  (global $PIO2 f64 (f64.const 1.5707963267948966))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))

  (global $g_kind (mut i32) (i32.const 0))
  (global $g_tW (mut f64) (f64.const 0.0))
  (global $g_dtP (mut f64) (f64.const 5.0))
  (global $g_dusk (mut f64) (f64.const 100.0))
  (global $g_cosT (mut f64) (f64.const 0.0))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $ZERO)))

  (func $is_fin2 (param $x v128) (result v128)
    (f64x2.eq (f64x2.sub (local.get $x) (local.get $x)) (f64x2.splat (global.get $ZERO))))

  (func $clamp01_2 (param $v v128) (result v128)
    (f64x2.min (f64x2.splat (global.get $ONE))
      (f64x2.max (f64x2.splat (global.get $ZERO)) (v128.and (local.get $v) (call $is_fin2 (local.get $v))))))

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $is_fin (local.get $v))) (then (return (local.get $lo))))
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $v))))

  (func $clamp01 (param $v f64) (result f64)
    (call $clamp (local.get $v) (global.get $ZERO) (global.get $ONE)))

  (func $hermite2 (param $t v128) (result v128)
    (f64x2.mul (f64x2.mul (local.get $t) (local.get $t))
      (f64x2.sub (f64x2.splat (f64.add (global.get $ONE) (global.get $TWO))) (f64x2.mul (f64x2.splat (global.get $TWO)) (local.get $t)))))

  (func $smoothstep2 (param $e0 v128) (param $e1 v128) (param $x v128) (result v128)
    (local $valid v128)
    (local $den v128)
    (local.set $valid (v128.and (f64x2.gt (local.get $e1) (local.get $e0)) (call $is_fin2 (local.get $x))))
    (local.set $den (v128.bitselect (f64x2.sub (local.get $e1) (local.get $e0)) (f64x2.splat (global.get $ONE)) (local.get $valid)))
    (v128.and
      (call $hermite2 (call $clamp01_2 (f64x2.div (f64x2.sub (local.get $x) (local.get $e0)) (local.get $den))))
      (local.get $valid)))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64x2.extract_lane 0 (call $smoothstep2 (f64x2.splat (local.get $e0)) (f64x2.splat (local.get $e1)) (f64x2.splat (local.get $x)))))

  (func $floor_mod2 (param $x v128) (param $m v128) (result v128)
    (local $r v128)
    (local.set $r (f64x2.sub (local.get $x) (f64x2.mul (f64x2.floor (f64x2.div (local.get $x) (local.get $m))) (local.get $m))))
    (f64x2.add
      (v128.andnot (local.get $r) (v128.or (f64x2.lt (local.get $r) (f64x2.splat (global.get $ZERO))) (f64x2.ge (local.get $r) (local.get $m))))
      (f64x2.splat (global.get $ZERO))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (f64x2.extract_lane 0 (call $floor_mod2 (f64x2.splat (local.get $x)) (f64x2.splat (local.get $m)))))

  (func $safe_fract (param $x f64) (result f64)
    (local $r f64)
    (if (i32.eqz (call $is_fin (local.get $x))) (then (return (global.get $ZERO))))
    (local.set $r (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (if (f64.eq (local.get $r) (global.get $ONE)) (then (return (f64.const 0.9999999999999999))))
    (local.get $r))

  (func $smooth_wave2 (param $cycles v128) (result v128)
    (local $p v128)
    (local $t v128)
    (local $vOne v128)
    (local $vTwo v128)
    (local.set $vOne (f64x2.splat (global.get $ONE)))
    (local.set $vTwo (f64x2.splat (global.get $TWO)))
    (local.set $p (call $floor_mod2 (local.get $cycles) (local.get $vOne)))
    (local.set $t
      (v128.bitselect
        (f64x2.mul (local.get $vTwo) (local.get $p))
        (f64x2.mul (local.get $vTwo) (f64x2.sub (local.get $vOne) (local.get $p)))
        (f64x2.lt (local.get $p) (f64x2.splat (global.get $HALF)))))
    (v128.and
      (f64x2.sub (f64x2.mul (local.get $vTwo) (call $hermite2 (local.get $t))) (local.get $vOne))
      (call $is_fin2 (local.get $cycles))))

  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $aa f64)
    (local $ab f64)
    (local $mx f64)
    (local $mn f64)
    (local $r f64)
    (local.set $aa (f64.abs (local.get $a)))
    (local.set $ab (f64.abs (local.get $b)))
    (local.set $mx (f64.max (local.get $aa) (local.get $ab)))
    (local.set $mn (f64.min (local.get $aa) (local.get $ab)))
    (if (f64.eq (local.get $mx) (global.get $ZERO)) (then (return (global.get $ZERO))))
    (local.set $r (f64.div (local.get $mn) (local.get $mx)))
    (f64.mul (local.get $mx) (f64.sqrt (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $r))))))

  (func $exp (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $p f64)
    (if (i32.eqz (call $is_fin (local.get $x)))
      (then (return (select (global.get $ZERO) (local.get $x) (f64.lt (local.get $x) (global.get $ZERO))))))
    (if (f64.le (local.get $x) (f64.const -708.0)) (then (return (global.get $ZERO))))
    (if (f64.ge (local.get $x) (f64.const 709.0)) (then (return (f64.const inf))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082146973659064e-10))))
    (local.set $p (f64.const 2.08767569878681e-9))
    (local.set $p (f64.add (f64.const 2.505210838544172e-8) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.755731922398589e-7) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $HALF) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (global.get $ONE) (f64.mul (local.get $r) (local.get $p))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1023))) (i64.const 52)))))

  (func $k_sin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0.00833333333332249)
          (f64.mul (local.get $z) (f64.add (f64.const -0.0001984126982985795) (f64.mul (local.get $z) (f64.const 0.0000027557313707070068)))))
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -2.5050760253406863e-8) (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))))))
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z) (f64.sub (f64.mul (global.get $HALF) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y))
        (f64.mul (local.get $v) (f64.const -0.16666666666666632)))))

  (func $k_cos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul (local.get $z) (f64.add (f64.const 0.0416666666666666) (f64.mul (local.get $z) (f64.add (f64.const -0.001388888888887411) (f64.mul (local.get $z) (f64.const 0.00002480158728947673))))))
        (f64.mul (f64.mul (local.get $w) (local.get $w)) (f64.add (f64.const -2.7557314351390663e-7) (f64.mul (local.get $z) (f64.add (f64.const 2.087572321298175e-9) (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))))))))
    (local.set $hz (f64.mul (global.get $HALF) (local.get $z)))
    (local.set $w (f64.sub (global.get $ONE) (local.get $hz)))
    (f64.add (local.get $w) (f64.add (f64.sub (f64.sub (global.get $ONE) (local.get $w)) (local.get $hz)) (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y))))))

  ;; Exact 2-stage Cody-Waite rempio2 for |x| < 1e4 -> rem0 @ 512, rem1 @ 520, returns n
  (func $rempio2 (param $x f64) (result i32)
    (local $n f64)
    (local $t f64)
    (local $w f64)
    (local $r f64)
    (local $y0 f64)
    (local.set $n (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $t (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963267341256))))
    (local.set $w (f64.mul (local.get $n) (f64.const 6.07710050359346e-11)))
    (local.set $r (f64.sub (local.get $t) (local.get $w)))
    (local.set $w
      (f64.sub
        (f64.mul (local.get $n) (f64.const 2.912732056093356e-20))
        (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (f64.store (i32.const 512) (local.get $y0))
    (f64.store (i32.const 520) (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
    (i32.trunc_f64_s (local.get $n)))

  (func $trig (param $x f64) (param $isCos i32) (result f64)
    (local $ax f64)
    (local $n i32)
    (local $y0 f64)
    (local $y1 f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.7853981633974483))
      (then
        (if (local.get $isCos)
          (then
            (if (f64.lt (local.get $ax) (f64.const 1e-8)) (then (return (global.get $ONE))))
            (return (call $k_cos (local.get $x) (global.get $ZERO))))
          (else
            (if (f64.lt (local.get $ax) (f64.const 1e-8)) (then (return (local.get $x))))
            (return (call $k_sin (local.get $x) (global.get $ZERO)))))))
    (local.set $n (i32.and (i32.add (call $rempio2 (local.get $x)) (local.get $isCos)) (i32.const 3)))
    (local.set $y0 (f64.load (i32.const 512)))
    (local.set $y1 (f64.load (i32.const 520)))
    (if (i32.eqz (local.get $n)) (then (return (call $k_sin (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $n) (i32.const 1)) (then (return (call $k_cos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $n) (i32.const 2)) (then (return (f64.neg (call $k_sin (local.get $y0) (local.get $y1))))))
    (f64.neg (call $k_cos (local.get $y0) (local.get $y1))))

  ;; Accurate atan(x) via x>1 inversion + pi/6 shift -> |u| <= tan(pi/12) ~ 0.268,
  ;; degree-17 odd Taylor series (< 7.3e-13 accuracy everywhere).
  (func $datan (param $xIn f64) (result f64)
    (local $ax f64)
    (local $recip i32)
    (local $shift i32)
    (local $z f64)
    (local $p f64)
    (local $res f64)
    (local.set $ax (f64.abs (local.get $xIn)))
    (if (f64.gt (local.get $ax) (global.get $ONE))
      (then
        (local.set $recip (i32.const 1))
        (local.set $ax (f64.div (global.get $ONE) (local.get $ax)))))
    (if (f64.gt (local.get $ax) (f64.const 0.2679491924311227))
      (then
        (local.set $shift (i32.const 1))
        (local.set $ax
          (f64.div
            (f64.sub (f64.mul (local.get $ax) (f64.const 1.7320508075688772)) (global.get $ONE))
            (f64.add (f64.const 1.7320508075688772) (local.get $ax))))))
    (local.set $z (f64.mul (local.get $ax) (local.get $ax)))
    (local.set $p (f64.const -0.058823529411764705))
    (local.set $p (f64.add (f64.const 0.06666666666666667) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.07692307692307693) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.09090909090909091) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.1111111111111111) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.14285714285714285) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.2) (f64.mul (local.get $z) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.3333333333333333) (f64.mul (local.get $z) (local.get $p))))
    (local.set $res (f64.sub (local.get $ax) (f64.mul (f64.mul (local.get $ax) (local.get $z)) (local.get $p))))
    (if (local.get $shift)
      (then (local.set $res (f64.add (local.get $res) (f64.const 0.5235987755982989)))))
    (if (local.get $recip)
      (then (local.set $res (f64.sub (global.get $PIO2) (local.get $res)))))
    (select (f64.neg (local.get $res)) (local.get $res) (f64.lt (local.get $xIn) (global.get $ZERO))))

  (func $datan2_finite (param $y f64) (param $x f64) (result f64)
    ;; Callers guarantee x >= 0 and finite inputs.
    (if (f64.eq (local.get $y) (global.get $ZERO)) (then (return (local.get $y))))
    (if (f64.eq (local.get $x) (global.get $ZERO))
      (then (return (select (f64.neg (global.get $PIO2)) (global.get $PIO2) (f64.lt (local.get $y) (global.get $ZERO))))))
    (call $datan (f64.div (local.get $y) (local.get $x))))

  (func $plate_edge (param $phi f64) (param $r f64) (result f64)
    (local $c f64)
    (if (f64.ge (local.get $phi) (global.get $PIO2)) (then (return (global.get $PIO2))))
    (if (f64.le (local.get $phi) (f64.neg (global.get $PIO2))) (then (return (f64.neg (global.get $PIO2)))))
    (local.set $c (call $trig (local.get $phi) (i32.const 1)))
    (if (f64.le (local.get $c) (local.get $r))
      (then (return (if (result f64) (f64.ge (local.get $phi) (global.get $ZERO)) (then (global.get $PIO2)) (else (f64.neg (global.get $PIO2)))))))
    (call $datan2_finite
      (f64.mul (local.get $r) (call $trig (local.get $phi) (i32.const 0)))
      (f64.sub (global.get $ONE) (f64.mul (local.get $r) (local.get $c)))))

  (func $squares_sun (param $sNorm f64) (param $tS f64) (result f64)
    (local $alpha f64)
    (local $count f64)
    (local $pOverR f64)
    (local $halfLen f64)
    (local $phase f64)
    (local $dayS f64)
    (local $f f64)
    (local $delta f64)
    (local $bm f64)
    (local $bp f64)
    (local $bmp v128)
    (local.set $alpha (f64.load (i32.const 72)))
    (local.set $count (f64.load (i32.const 88)))
    (local.set $pOverR (f64.load (i32.const 96)))
    (local.set $halfLen (f64.load (i32.const 104)))
    (local.set $phase (f64.load (i32.const 112)))
    (local.set $dayS (f64.load (i32.const 120)))
    (if (f64.le (local.get $dayS) (global.get $ZERO))
      (then (local.set $f (call $safe_fract (f64.div (local.get $phase) (global.get $TWO_PI)))))
      (else
        (local.set $f
          (call $safe_fract
            (f64.sub
              (call $safe_fract
                (f64.add
                  (f64.div (f64.mul (local.get $count) (local.get $phase)) (global.get $TWO_PI))
                  (f64.div (local.get $tS) (local.get $dayS))))
              (f64.mul (local.get $count) (local.get $sNorm)))))))
    (local.set $delta
      (f64.mul
        (if (result f64) (f64.ge (local.get $f) (global.get $HALF)) (then (f64.sub (local.get $f) (global.get $ONE))) (else (local.get $f)))
        (f64.div (global.get $TWO_PI) (local.get $count))))
    (local.set $bm (call $plate_edge (f64.sub (local.get $delta) (local.get $halfLen)) (local.get $pOverR)))
    (local.set $bp (call $plate_edge (f64.add (local.get $delta) (local.get $halfLen)) (local.get $pOverR)))
    (local.set $bmp
      (call $smoothstep2
        (f64x2.splat (f64.neg (local.get $alpha)))
        (f64x2.splat (local.get $alpha))
        (f64x2.replace_lane 1 (f64x2.splat (local.get $bp)) (local.get $bm))))
    (call $clamp01
      (f64.sub
        (global.get $ONE)
        (f64.sub (f64x2.extract_lane 0 (local.get $bmp)) (f64x2.extract_lane 1 (local.get $bmp))))))

  (func $orbital_sun (param $sNorm f64) (param $tS f64) (result f64)
    (local $alpha f64)
    (local $dayS f64)
    (local $phase f64)
    (local $spinFrac f64)
    (local $psi f64)
    (local $bmp v128)
    (local.set $alpha (f64.load (i32.const 72)))
    (local.set $dayS (f64.load (i32.const 80)))
    (local.set $phase (f64.load (i32.const 96)))
    (if (f64.gt (local.get $dayS) (global.get $ZERO))
      (then
        (local.set $spinFrac
          (call $safe_fract
            (f64.add (f64.div (local.get $tS) (local.get $dayS)) (f64.div (local.get $phase) (global.get $TWO_PI))))))
      (else
        (local.set $spinFrac (call $safe_fract (f64.div (local.get $phase) (global.get $TWO_PI))))))
    (local.set $psi (f64.add (f64.mul (global.get $TWO_PI) (local.get $sNorm)) (f64.mul (local.get $spinFrac) (global.get $TWO_PI))))
    (call $smoothstep (f64.neg (local.get $alpha)) (local.get $alpha) (f64.mul (global.get $g_cosT) (call $trig (local.get $psi) (i32.const 1)))))

  (func $asin_q (param $q f64) (result f64)
    (call $datan2_finite (local.get $q) (f64.sqrt (f64.max (global.get $ZERO) (f64.sub (global.get $ONE) (f64.mul (local.get $q) (local.get $q)))))))

  (func $compute_dusk_s (result f64)
    (local $alpha f64)
    (local $p0 f64)
    (local $pOverR f64)
    (local $ratio f64)
    (local $phiEdge f64)
    (local $omegaP f64)
    (local $res f64)
    (local $bmp v128)
    (local.set $alpha (f64.load (i32.const 72)))
    (local.set $p0 (f64.load (i32.const 80)))
    (if (f64.le (local.get $p0) (global.get $ZERO)) (then (return (global.get $ZERO))))
    (if (i32.eqz (global.get $g_kind))
      (then
        (local.set $pOverR (f64.load (i32.const 96)))
        (local.set $ratio
          (if (result f64) (f64.gt (local.get $pOverR) (global.get $ZERO))
            (then (f64.div (call $trig (local.get $alpha) (i32.const 0)) (local.get $pOverR)))
            (else (f64.const inf))))
        (local.set $phiEdge
          (if (result f64) (f64.lt (local.get $ratio) (global.get $ONE))
            (then (f64.max (global.get $ZERO) (f64.sub (call $asin_q (local.get $ratio)) (local.get $alpha))))
            (else (f64.max (global.get $ZERO) (f64.sub (global.get $PIO2) (local.get $alpha))))))
        (local.set $omegaP (f64.div (global.get $TWO_PI) (local.get $p0)))
        (if (f64.le (local.get $omegaP) (global.get $ZERO)) (then (return (global.get $ZERO))))
        (local.set $res (f64.div (f64.mul (global.get $TWO) (local.get $phiEdge)) (local.get $omegaP)))
        (return (select (local.get $res) (global.get $ZERO) (call $is_fin (local.get $res))))))
    ;; orbital
    (if (f64.le (global.get $g_cosT) (local.get $alpha)) (then (return (f64.mul (global.get $HALF) (local.get $p0)))))
    (local.set $ratio (f64.min (global.get $ONE) (f64.div (local.get $alpha) (global.get $g_cosT))))
    (f64.mul (f64.div (call $asin_q (local.get $ratio)) (global.get $PI)) (local.get $p0)))

  (func $air_density (param $h f64) (result f64)
    (local $d0 f64)
    (local $topM f64)
    (local $scaleH f64)
    (local $fadeStart f64)
    (local $base f64)
    (local.set $d0 (f64.load (i32.const 24)))
    (local.set $topM (f64.load (i32.const 40)))
    (if (i32.or
          (i32.or (f64.le (local.get $d0) (global.get $ZERO)) (f64.le (local.get $topM) (global.get $ZERO)))
          (f64.ge (local.get $h) (local.get $topM)))
      (then (return (global.get $ZERO))))
    (local.set $scaleH (f64.load (i32.const 32)))
    (local.set $fadeStart (f64.load (i32.const 48)))
    (local.set $base
      (f64.mul (local.get $d0) (call $exp (f64.div (f64.neg (f64.max (global.get $ZERO) (local.get $h))) (local.get $scaleH)))))
    (if (f64.le (local.get $h) (local.get $fadeStart)) (then (return (local.get $base))))
    (local.set $fadeStart (f64.div (f64.sub (local.get $h) (local.get $fadeStart)) (f64.sub (local.get $topM) (local.get $fadeStart))))
    (f64.mul
      (local.get $base)
      (f64.sub (global.get $ONE)
        (f64.mul (f64.mul (local.get $fadeStart) (local.get $fadeStart))
          (f64.sub (f64.add (global.get $ONE) (global.get $TWO)) (f64.mul (global.get $TWO) (local.get $fadeStart)))))))

  (func $sun_at (param $sNorm f64) (param $tS f64) (result f64)
    (if (result f64) (i32.eqz (global.get $g_kind))
      (then (call $squares_sun (local.get $sNorm) (local.get $tS)))
      (else (call $orbital_sun (local.get $sNorm) (local.get $tS)))))

  (func $eval_one
    (param $absS f64) (param $u f64) (param $heightM f64) (param $aglM f64)
    (param $wetness f64) (param $tempC f64)
    (result i32)
    (local $tWrapped f64)
    (local $dtProbe f64)
    (local $safeDuskS f64)
    (local $rho f64)
    (local $C f64)
    (local $wrappedAbsS f64)
    (local $sNorm f64)
    (local $sunNow f64)
    (local $sunPrev f64)
    (local $sunNext f64)
    (local $penumbra f64)
    (local $rate f64)
    (local $ceilingM f64)
    (local $topTaper f64)
    (local $rawWet f64)
    (local $rawTemp f64)
    (local $moisture f64)
    (local $baseStrength f64)
    (local $isDawn i32)
    (local $safeAgl f64)
    (local $mistHeightM f64)
    (local $dewMaxAglM f64)
    (local $mistAlt f64)
    (local $dewAlt f64)
    (local $seedPhase f64)
    (local $gustPulse f64)
    (local $alongMag f64)
    (local $gustS f64)
    (local $uNorm f64)
    (local $rimW f64)
    (local $rimMag f64)
    (local $gustU f64)
    (local $gustMps f64)
    (local $b i32) (local $vA v128) (local $vC v128)

    (local.set $tWrapped (global.get $g_tW))
    (local.set $dtProbe (global.get $g_dtP))
    (local.set $safeDuskS (global.get $g_dusk))
    (local.set $b (i32.const 256))

    (memory.fill (local.get $b) (i32.const 0) (i32.const 80))

    (if (f64.ne
          (f64.add
            (f64.add (f64.sub (local.get $absS) (local.get $absS)) (f64.sub (local.get $u) (local.get $u)))
            (f64.add (f64.sub (local.get $heightM) (local.get $heightM)) (f64.sub (local.get $tWrapped) (local.get $tWrapped))))
          (global.get $ZERO))
      (then (return (i32.const 0))))

    (local.set $rho (call $air_density (local.get $heightM)))
    (if (i32.or (i32.eqz (call $is_fin (local.get $rho))) (f64.le (local.get $rho) (global.get $ZERO)))
      (then (return (i32.const 0))))
    (f64.store offset=0 (local.get $b) (local.get $rho))

    (local.set $C (f64.load (i32.const 0)))
    (local.set $wrappedAbsS (call $floor_mod (local.get $absS) (local.get $C)))
    (local.set $sNorm (f64.div (local.get $wrappedAbsS) (local.get $C)))

    (local.set $sunNow (call $sun_at (local.get $sNorm) (local.get $tWrapped)))
    (local.set $sunPrev (call $sun_at (local.get $sNorm) (f64.sub (local.get $tWrapped) (local.get $dtProbe))))
    (local.set $sunNext (call $sun_at (local.get $sNorm) (f64.add (local.get $tWrapped) (local.get $dtProbe))))

    (local.set $penumbra (f64.mul (f64.mul (f64.const 4.0) (local.get $sunNow)) (f64.sub (global.get $ONE) (local.get $sunNow))))
    (local.set $rate
      (f64.mul
        (f64.div (f64.sub (local.get $sunNext) (local.get $sunPrev)) (f64.mul (global.get $TWO) (local.get $dtProbe)))
        (local.get $safeDuskS)))

    (if (i32.or (f64.le (local.get $penumbra) (f64.const 1e-4)) (f64.le (f64.abs (local.get $rate)) (f64.const 1e-4)))
      (then (return (i32.const 0))))

    (local.set $ceilingM
      (f64.min
        (f64.load (i32.const 40))
        (call $clamp (f64.mul (f64.load (i32.const 32)) (f64.load (i32.const 144))) (f64.load (i32.const 128)) (f64.load (i32.const 136)))))
    (if (i32.or (f64.le (local.get $ceilingM) (global.get $ZERO)) (f64.ge (local.get $heightM) (local.get $ceilingM)))
      (then (return (i32.const 0))))

    (local.set $topTaper
      (f64.sub (global.get $ONE)
        (call $smoothstep (f64.mul (local.get $ceilingM) (f64.const 0.7)) (local.get $ceilingM) (local.get $heightM))))
    (if (f64.le (local.get $topTaper) (global.get $ZERO)) (then (return (i32.const 0))))

    (local.set $rawWet
      (if (result f64) (call $is_fin (local.get $wetness))
        (then (call $clamp01 (local.get $wetness)))
        (else (f64.const 0.45))))
    (local.set $rawTemp
      (if (result f64) (call $is_fin (local.get $tempC))
        (then (local.get $tempC))
        (else (f64.const 14.0))))
    (local.set $moisture
      (call $clamp01
        (f64.mul
          (local.get $rawWet)
          (f64.mul
            (f64.add (f64.const 0.25) (f64.mul (f64.const 0.75) (call $smoothstep (f64.const -8.0) (f64.const 4.0) (local.get $rawTemp))))
            (f64.sub (global.get $ONE) (f64.mul (f64.const 0.55) (call $smoothstep (f64.const 22.0) (f64.const 42.0) (local.get $rawTemp))))))))

    (local.set $baseStrength (f64.mul (f64.mul (local.get $penumbra) (f64.min (f64.const 1.5) (local.get $rho))) (local.get $topTaper)))
    (if (f64.le (local.get $baseStrength) (global.get $ZERO)) (then (return (i32.const 0))))

    (local.set $isDawn (f64.gt (local.get $rate) (global.get $ZERO)))
    (local.set $safeAgl
      (if (result f64) (call $is_fin (local.get $aglM))
        (then (f64.max (global.get $ZERO) (local.get $aglM)))
        (else (global.get $ZERO))))

    (local.set $mistHeightM
      (f64.mul
        (f64.add (f64.load (i32.const 168)) (f64.mul (f64.load (i32.const 176)) (local.get $moisture)))
        (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (local.get $penumbra)))))
    (if (i32.or (i32.eqz (call $is_fin (local.get $mistHeightM))) (f64.lt (local.get $mistHeightM) (global.get $ZERO)))
      (then (local.set $mistHeightM (global.get $ZERO))))

    (local.set $dewMaxAglM (f64.load (i32.const 184)))
    (local.set $mistAlt
      (if (result f64) (f64.gt (local.get $mistHeightM) (global.get $ZERO))
        (then (f64.sub (global.get $ONE) (call $smoothstep (f64.mul (local.get $mistHeightM) (global.get $HALF)) (f64.mul (local.get $mistHeightM) (f64.const 1.8)) (local.get $safeAgl))))
        (else (global.get $ZERO))))
    (local.set $dewAlt
      (if (result f64) (f64.gt (local.get $dewMaxAglM) (global.get $ZERO))
        (then (f64.sub (global.get $ONE) (call $smoothstep (f64.mul (local.get $dewMaxAglM) (f64.const 0.2)) (local.get $dewMaxAglM) (local.get $safeAgl))))
        (else (global.get $ZERO))))

    (local.set $seedPhase (f64.load (i32.const 56)))
    (local.set $vA
      (f64x2.mul
        (call $smooth_wave2
          (f64x2.replace_lane 1
            (f64x2.splat
              (f64.add (local.get $seedPhase)
                (f64.add (f64.div (local.get $wrappedAbsS) (f64.const 900.0)) (f64.div (local.get $tWrapped) (f64.const 47.0)))))
            (f64.sub
              (f64.add (f64.mul (local.get $seedPhase) (f64.const 1.61803398875)) (f64.div (local.get $u) (f64.const 1400.0)))
              (f64.div (local.get $tWrapped) (f64.const 29.0)))))
        (v128.const f64x2 0.1 0.05)))
    (local.set $gustPulse
      (f64.add (global.get $ONE) (f64.add (f64x2.extract_lane 0 (local.get $vA)) (f64x2.extract_lane 1 (local.get $vA)))))

    (local.set $alongMag
      (f64.mul
        (f64.mul (select (f64.load (i32.const 208)) (f64.load (i32.const 216)) (local.get $isDawn)) (local.get $baseStrength))
        (local.get $gustPulse)))
    (if (i32.or (i32.eqz (call $is_fin (local.get $alongMag))) (f64.lt (local.get $alongMag) (global.get $ZERO)))
      (then (local.set $alongMag (global.get $ZERO))))
    (local.set $gustS (select (local.get $alongMag) (f64.neg (local.get $alongMag)) (local.get $isDawn)))

    (local.set $uNorm (call $clamp (f64.div (local.get $u) (f64.mul (f64.load (i32.const 8)) (global.get $HALF))) (f64.const -1.0) (global.get $ONE)))
    (local.set $rimW (call $smoothstep (f64.load (i32.const 224)) (global.get $ONE) (f64.abs (local.get $uNorm))))
    (local.set $rimMag
      (f64.mul
        (f64.mul (f64.mul (f64.load (i32.const 232)) (local.get $rimW)) (local.get $baseStrength))
        (f64.mul (select (f64.const 0.45) (global.get $ONE) (local.get $isDawn)) (local.get $gustPulse))))
    (if (i32.or (i32.eqz (call $is_fin (local.get $rimMag))) (f64.lt (local.get $rimMag) (global.get $ZERO)))
      (then (local.set $rimMag (global.get $ZERO))))
    (local.set $gustU
      (if (result f64) (f64.gt (local.get $u) (global.get $ZERO))
        (then (f64.neg (local.get $rimMag)))
        (else (select (local.get $rimMag) (global.get $ZERO) (f64.lt (local.get $u) (global.get $ZERO))))))

    (local.set $gustMps (call $hypot2 (local.get $gustS) (local.get $gustU)))
    (if (i32.eqz (call $is_fin (local.get $gustMps))) (then (local.set $gustMps (global.get $ZERO))))

    (local.set $vC
      (call $clamp01_2
        (f64x2.mul
          (f64x2.mul
            (v128.load (i32.const 192))
            (if (result v128) (local.get $isDawn)
              (then (f64x2.splat (global.get $ONE)))
              (else (v128.load (i32.const 152)))))
          (f64x2.mul
            (f64x2.splat (f64.mul (local.get $baseStrength) (local.get $moisture)))
            (f64x2.replace_lane 1 (f64x2.splat (local.get $mistAlt)) (local.get $dewAlt))))))
    (f64.store offset=8 (local.get $b) (local.get $penumbra))
    (f64.store offset=16 (local.get $b) (f64x2.extract_lane 0 (local.get $vC)))
    (f64.store offset=24 (local.get $b) (local.get $mistHeightM))
    (f64.store offset=32 (local.get $b) (f64x2.extract_lane 1 (local.get $vC)))
    (f64.store offset=40 (local.get $b) (local.get $gustMps))
    (f64.store offset=48 (local.get $b) (local.get $gustS))
    (f64.store offset=56 (local.get $b) (local.get $gustU))
    (f64.store offset=64 (local.get $b) (local.get $moisture))
    (f64.store offset=72 (local.get $b) (call $clamp01 (f64.div (local.get $gustMps) (f64.max (f64.const 1e-3) (f64.load (i32.const 240))))))

    (select (i32.const 1) (i32.const 2) (local.get $isDawn)))

  (func $prep_time (param $tWrapped f64)
    (local $kind i32)
    (local $duskS f64)
    (local $validDusk i32)
    (local.set $kind (i32.trunc_f64_s (f64.load (i32.const 64))))
    (global.set $g_kind (local.get $kind))
    (global.set $g_tW (local.get $tWrapped))
    (global.set $g_cosT
      (if (result f64) (i32.eq (local.get $kind) (i32.const 1))
        (then (call $trig (f64.load (i32.const 88)) (i32.const 1)))
        (else (global.get $ZERO))))
    (local.set $duskS (call $compute_dusk_s))
    (local.set $validDusk (i32.and (call $is_fin (local.get $duskS)) (f64.gt (local.get $duskS) (global.get $ZERO))))
    (global.set $g_dtP
      (if (result f64) (local.get $validDusk)
        (then (call $clamp (f64.mul (local.get $duskS) (f64.const 0.05)) (global.get $ONE) (f64.const 60.0)))
        (else (f64.const 5.0))))
    (global.set $g_dusk (select (local.get $duskS) (f64.const 100.0) (local.get $validDusk))))

  (func (export "evalSample")
    (param $absS f64) (param $u f64) (param $heightM f64) (param $aglM f64)
    (param $timeS f64) (param $wetness f64) (param $tempC f64)
    (result i32)
    (call $prep_time (local.get $timeS))
    (call $eval_one
      (local.get $absS) (local.get $u) (local.get $heightM) (local.get $aglM)
      (local.get $wetness) (local.get $tempC)))

  (func (export "evalBatch") (param $n i32) (param $timeS f64)
    (local $i i32)
    (local $off i32)
    (local $phase i32)
    (local $b i32)
    (local.set $b (i32.const 256))
    (if (i32.gt_s (local.get $n) (i32.const 512)) (then (local.set $n (i32.const 512))))
    (call $prep_time (local.get $timeS))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3))))
          (local.set $phase
            (call $eval_one
              (f64.load (local.get $off))
              (f64.load offset=4096 (local.get $off))
              (f64.load offset=8192 (local.get $off))
              (f64.load offset=12288 (local.get $off))
              (f64.load offset=16384 (local.get $off))
              (f64.load offset=20480 (local.get $off))))
          (f64.store offset=24576 (local.get $off) (f64.load offset=0 (local.get $b)))
          (f64.store offset=28672 (local.get $off) (f64.load offset=8 (local.get $b)))
          (f64.store offset=32768 (local.get $off) (f64.load offset=16 (local.get $b)))
          (f64.store offset=36864 (local.get $off) (f64.load offset=24 (local.get $b)))
          (f64.store offset=40960 (local.get $off) (f64.load offset=32 (local.get $b)))
          (f64.store offset=45056 (local.get $off) (f64.load offset=40 (local.get $b)))
          (f64.store offset=49152 (local.get $off) (f64.load offset=48 (local.get $b)))
          (f64.store offset=53248 (local.get $off) (f64.load offset=56 (local.get $b)))
          (f64.store offset=57344 (local.get $off) (f64.load offset=64 (local.get $b)))
          (f64.store offset=61440 (local.get $off) (f64.load offset=72 (local.get $b)))
          (i32.store8 offset=66560 (local.get $i) (local.get $phase))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)))))
)
