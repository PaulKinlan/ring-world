;; Hand-written zero-import WebAssembly kernel for @arcward/render craft-slipstream packing
;; (`packages/render/src/craft-slipstream/slipstream.ts`, ?flags=craft-slipstream, Refs #736).
;;
;; Strictly <= 4,096 bytes for synchronous compilation (`new WebAssembly.Module`)
;; across browser main threads, Web Workers, and Node, with fixed 1-page (64 KiB)
;; static linear memory (zero `memory.grow`, zero external imports).
;;
;; Static linear memory map (65,536 bytes total):
;;   0     .. 63     (64 B)     OUT_UNIFORMS_PTR : 12 x f32 (48 B; +44 = firstRollRad)
;;   64    .. 575    (512 B)    OUT_STORAGE_PTR  : up to 16 x 8 x f32 (512 B)
;;   1024  .. 1535   (512 B)    IN_VALID_PTR     : up to 512 x u8 (1=valid, 0=skip)
;;   2048  .. 51199  (49,152 B) IN_NODES_PTR     : up to 512 x 12 x f64 (96 B/node)
;;
;; Per-node input layout (12 x f64 = 96 bytes):
;;   +0: ts0, +8: s, +16: u, +24: h,
;;   +32: velS, +40: velU, +48: velH,
;;   +56: rollRad, +64: widthM, +72: lengthM, +80: intensity, +88: boostFactor
;;
;; Per-node output storage layout (8 x f32 = 32 bytes):
;;   +0: ds, +4: du, +8: h, +12: widthM,
;;   +16: dirS*lengthM, +20: dirU*lengthM, +24: dirH*lengthM, +28: intensityBoosted
(module
  ;; Fixed single 64 KiB static page — never grows.
  (memory (export "mem") 1 1)

  ;; cleanFinite(v, fb): non-finite -> fb; else normalize -0.0 -> +0.0.
  (func $cleanFinite (param $v f64) (param $fb f64) (result f64)
    (if (i32.eqz (f64.lt (f64.abs (local.get $v)) (f64.const inf)))
      (then (return (local.get $fb)))
    )
    (select (f64.const 0.0) (local.get $v) (f64.eq (local.get $v) (f64.const 0.0)))
  )

  ;; clamp(v, lo, hi): non-finite -> lo; else clamp to [lo, hi] and normalize -0.0 -> +0.0.
  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (local $c f64)
    (if (i32.eqz (f64.lt (f64.abs (local.get $v)) (f64.const inf)))
      (then (return (local.get $lo)))
    )
    (local.set $c
      (select (local.get $lo) (local.get $v) (f64.lt (local.get $v) (local.get $lo))))
    (local.set $c
      (select (local.get $hi) (local.get $c) (f64.gt (local.get $c) (local.get $hi))))
    (select (f64.const 0.0) (local.get $c) (f64.eq (local.get $c) (f64.const 0.0)))
  )

  ;; Overflow/underflow-safe 3-arg hypot(x, y, z) matching ECMAScript Math.hypot(x, y, z).
  (func $hypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $az f64)
    (local $m f64)
    (local $rx f64)
    (local $ry f64)
    (local $rz f64)

    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $az (f64.abs (local.get $z)))

    ;; ECMAScript Math.hypot: any +-Infinity -> +Infinity (even if another arg is NaN).
    (if (i32.or
          (f64.eq (local.get $ax) (f64.const inf))
          (i32.or
            (f64.eq (local.get $ay) (f64.const inf))
            (f64.eq (local.get $az) (f64.const inf))))
      (then (return (f64.const inf)))
    )

    ;; Propagate NaN cleanly.
    (local.set $m (f64.max (f64.max (local.get $ax) (local.get $ay)) (local.get $az)))
    (if (i32.eqz (f64.lt (local.get $m) (f64.const inf)))
      (then (return (f64.const nan)))
    )
    (if (f64.eq (local.get $m) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )

    ;; Fast division-free path for normal magnitudes (no overflow/underflow possible in [1e-100, 1e100])
    (if (i32.and
          (f64.ge (local.get $m) (f64.const 1e-100))
          (f64.le (local.get $m) (f64.const 1e100)))
      (then
        (return
          (f64.sqrt
            (f64.add
              (f64.add
                (f64.mul (local.get $ax) (local.get $ax))
                (f64.mul (local.get $ay) (local.get $ay)))
              (f64.mul (local.get $az) (local.get $az)))))
      )
    )

    (local.set $rx (f64.div (local.get $ax) (local.get $m)))
    (local.set $ry (f64.div (local.get $ay) (local.get $m)))
    (local.set $rz (f64.div (local.get $az) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.add
            (f64.mul (local.get $rx) (local.get $rx))
            (f64.mul (local.get $ry) (local.get $ry)))
          (f64.mul (local.get $rz) (local.get $rz)))))
  )

  ;; Bit-exact IEEE-754 fmod(a, b) matching JavaScript `a % b` for finite positive b.
  (func $fmod (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $diff f64)
    (local $ix i64)
    (local $iy i64)
    (local $hx i64)
    (local $hy i64)
    (local $ex i32)
    (local $ey i32)
    (local $lz i32)
    (local $n i32)
    (local $shift i32)
    (local $bits i64)

    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))

    (if (i32.eqz
          (i32.and
            (f64.lt (local.get $ax) (f64.const inf))
            (i32.and
              (f64.lt (local.get $ay) (f64.const inf))
              (f64.gt (local.get $ay) (f64.const 0.0)))))
      (then (return (f64.const nan)))
    )

    (if (f64.lt (local.get $ax) (local.get $ay))
      (then (return (local.get $a)))
    )
    (if (f64.eq (local.get $ax) (local.get $ay))
      (then (return (f64.copysign (f64.const 0.0) (local.get $a))))
    )
    (local.set $diff (f64.sub (local.get $ax) (local.get $ay)))
    (if (f64.lt (local.get $diff) (local.get $ay))
      (then (return (f64.copysign (local.get $diff) (local.get $a))))
    )

    (local.set $ix (i64.reinterpret_f64 (local.get $ax)))
    (local.set $iy (i64.reinterpret_f64 (local.get $ay)))

    (if (i64.ge_u (local.get $ix) (i64.const 0x0010000000000000))
      (then
        (local.set $ex
          (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $ix) (i64.const 52))) (i32.const 1023)))
        (local.set $hx
          (i64.or
            (i64.and (local.get $ix) (i64.const 0x000fffffffffffff))
            (i64.const 0x0010000000000000)))
      )
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $ix))) (i32.const 11)))
        (local.set $hx (i64.shl (local.get $ix) (i64.extend_i32_u (local.get $lz))))
        (local.set $ex (i32.sub (i32.const -1022) (local.get $lz)))
      )
    )

    (if (i64.ge_u (local.get $iy) (i64.const 0x0010000000000000))
      (then
        (local.set $ey
          (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $iy) (i64.const 52))) (i32.const 1023)))
        (local.set $hy
          (i64.or
            (i64.and (local.get $iy) (i64.const 0x000fffffffffffff))
            (i64.const 0x0010000000000000)))
      )
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $iy))) (i32.const 11)))
        (local.set $hy (i64.shl (local.get $iy) (i64.extend_i32_u (local.get $lz))))
        (local.set $ey (i32.sub (i32.const -1022) (local.get $lz)))
      )
    )

    (local.set $n (i32.sub (local.get $ex) (local.get $ey)))
    (loop $divLoop
      (if (i64.ge_u (local.get $hx) (local.get $hy))
        (then
          (local.set $hx (i64.sub (local.get $hx) (local.get $hy)))
          (if (i64.eqz (local.get $hx))
            (then (return (f64.copysign (f64.const 0.0) (local.get $a))))
          )
        )
      )
      (if (i32.gt_s (local.get $n) (i32.const 0))
        (then
          (local.set $hx (i64.shl (local.get $hx) (i64.const 1)))
          (local.set $n (i32.sub (local.get $n) (i32.const 1)))
          (br $divLoop)
        )
      )
    )

    (local.set $shift (i32.sub (i32.wrap_i64 (i64.clz (local.get $hx))) (i32.const 11)))
    (local.set $hx (i64.shl (local.get $hx) (i64.extend_i32_u (local.get $shift))))
    (local.set $ey (i32.sub (local.get $ey) (local.get $shift)))

    (if (i32.ge_s (local.get $ey) (i32.const -1022))
      (then
        (local.set $bits
          (i64.or
            (i64.shl
              (i64.extend_i32_u (i32.add (local.get $ey) (i32.const 1023)))
              (i64.const 52))
            (i64.and (local.get $hx) (i64.const 0x000fffffffffffff))))
      )
      (else
        (local.set $bits
          (i64.shr_u
            (local.get $hx)
            (i64.extend_i32_u (i32.sub (i32.const -1022) (local.get $ey)))))
      )
    )

    (f64.copysign (f64.reinterpret_i64 (local.get $bits)) (local.get $a))
  )

  ;; fdlibm __kernel_sin(x, y) for |x| <= pi/4 (<= 1 ULP).
  (func $ksin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $v f64)
    (local $r f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (local.set $r
      (f64.add (f64.const 8.33333333332248946124e-03)
        (f64.mul (local.get $z)
          (f64.add (f64.const -1.98412698298579493134e-04)
            (f64.mul (local.get $z)
              (f64.add (f64.const 2.75573137070700676789e-06)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -2.50507602534068634195e-08)
                    (f64.mul (local.get $z) (f64.const 1.58969099521155010221e-10))))))))))
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z)
            (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y))
        (f64.mul (local.get $v) (f64.const -1.66666666666666324348e-01))))
  )

  ;; fdlibm __kernel_cos(x, y) for |x| <= pi/4 (<= 1 ULP).
  (func $kcos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $r f64)
    (local $hz f64)
    (local $w f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $r
      (f64.mul (local.get $z)
        (f64.add (f64.const 4.16666666666666019037e-02)
          (f64.mul (local.get $z)
            (f64.add (f64.const -1.38888888888741095749e-03)
              (f64.mul (local.get $z)
                (f64.add (f64.const 2.48015872894767294178e-05)
                  (f64.mul (local.get $z)
                    (f64.add (f64.const -2.75573143513906633035e-07)
                      (f64.mul (local.get $z)
                        (f64.add (f64.const 2.08757232129817482790e-09)
                          (f64.mul (local.get $z) (f64.const -1.13596475577881948265e-11)))))))))))))
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))))
  )

  ;; Pure-WAT sin(x) with 2-word Cody-Waite PIO2 range reduction (<= 1 ULP up to |x| <= 2^31).
  (func $sin (param $xIn f64) (result f64)
    (local $x f64)
    (local $nf f64)
    (local $n i32)
    (local $q i32)
    (local $nHi f64)
    (local $nLo f64)
    (local $t0 f64)
    (local $t1 f64)
    (local $t2 f64)
    (local $wHi f64)
    (local $wLo f64)
    (local $r1 f64)
    (local $y1 f64)
    (local $r2 f64)
    (local $y2 f64)

    (local.set $x (local.get $xIn))
    (if (i32.eqz (f64.lt (f64.abs (local.get $x)) (f64.const inf)))
      (then (return (f64.const nan)))
    )
    ;; Guard astronomical angles so nf fits safely inside signed i32.
    (if (f64.gt (f64.abs (local.get $x)) (f64.const 2147483648.0))
      (then (local.set $x (call $fmod (local.get $x) (f64.const 6.283185307179586))))
    )

    (local.set $nf
      (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.63661977236758134308)) (f64.const 0.5))))
    (local.set $n (i32.trunc_f64_s (local.get $nf)))

    (if (f64.le (f64.abs (local.get $nf)) (f64.const 1048576.0))
      (then
        ;; Fast exact 2-word Cody-Waite for |nf| <= 2^20 (20 + 33 = 53 bits)
        (local.set $t1
          (f64.sub (local.get $x) (f64.mul (local.get $nf) (f64.const 1.57079632673412561417e+00))))
        (local.set $wLo (f64.mul (local.get $nf) (f64.const 6.07710050630396597660e-11)))
        (local.set $r1 (f64.sub (local.get $t1) (local.get $wLo)))
        (local.set $y1
          (f64.sub
            (f64.sub (f64.sub (local.get $t1) (local.get $r1)) (local.get $wLo))
            (f64.mul (local.get $nf) (f64.const 2.02226624879595063154e-21))))
      )
      (else
        ;; Split nf into 16-bit nHi + 16-bit nLo so nHi*PIO2_1 and nLo*PIO2_1 stay exact up to 2^31
        (local.set $nHi
          (f64.mul (f64.trunc (f64.div (local.get $nf) (f64.const 65536.0))) (f64.const 65536.0)))
        (local.set $nLo (f64.sub (local.get $nf) (local.get $nHi)))
        (local.set $t0
          (f64.sub (local.get $x) (f64.mul (local.get $nHi) (f64.const 1.57079632673412561417e+00))))
        (local.set $t1
          (f64.sub (local.get $t0) (f64.mul (local.get $nLo) (f64.const 1.57079632673412561417e+00))))
        (local.set $wHi (f64.mul (local.get $nHi) (f64.const 6.07710050630396597660e-11)))
        (local.set $t2 (f64.sub (local.get $t1) (local.get $wHi)))
        (local.set $wLo (f64.mul (local.get $nLo) (f64.const 6.07710050630396597660e-11)))
        (local.set $r1 (f64.sub (local.get $t2) (local.get $wLo)))
        (local.set $y1
          (f64.sub
            (f64.add
              (f64.sub (f64.sub (local.get $t1) (local.get $t2)) (local.get $wHi))
              (f64.sub (f64.sub (local.get $t2) (local.get $r1)) (local.get $wLo)))
            (f64.mul (local.get $nf) (f64.const 2.02226624879595063154e-21))))
      )
    )
    (local.set $r2 (f64.add (local.get $r1) (local.get $y1)))
    (local.set $y2 (f64.add (f64.sub (local.get $r1) (local.get $r2)) (local.get $y1)))

    (local.set $q (i32.and (local.get $n) (i32.const 3)))
    (if (i32.eqz (local.get $q))
      (then (return (call $ksin (local.get $r2) (local.get $y2))))
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then (return (call $kcos (local.get $r2) (local.get $y2))))
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then (return (f64.neg (call $ksin (local.get $r2) (local.get $y2)))))
    )
    (f64.neg (call $kcos (local.get $r2) (local.get $y2)))
  )

  ;; Exact mirror of packages/render/src/wgsl/cylinder.ts `sincSafe(x)`.
  (func $sincSafe (param $x f64) (result f64)
    (local $x2 f64)
    (if (f64.lt (f64.abs (local.get $x)) (f64.const 1e-2))
      (then
        (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
        (return
          (f64.sub
            (f64.const 1.0)
            (f64.mul
              (local.get $x2)
              (f64.sub
                (f64.div (f64.const 1.0) (f64.const 6.0))
                (f64.div (local.get $x2) (f64.const 120.0))))))
      )
    )
    (f64.div (call $sin (local.get $x)) (local.get $x))
  )

  ;; Exact mirror of Math.hypot(...cylinderCamRelPos(ds, du, h, camH, radiusM)).
  (func $cylinderCamRelDistImpl
    (param $ds f64)
    (param $du f64)
    (param $h f64)
    (param $camH f64)
    (param $radiusM f64)
    (result f64)

    (local $R f64)
    (local $theta f64)
    (local $halfTheta f64)
    (local $s1 f64)
    (local $s2 f64)
    (local $sinTheta f64)
    (local $sinHalf f64)
    (local $rx f64)
    (local $rz f64)

    (local.set $R
      (select (f64.const 1000.0) (local.get $radiusM) (f64.lt (local.get $radiusM) (f64.const 1000.0))))
    (local.set $theta (f64.div (local.get $ds) (local.get $R)))
    (local.set $halfTheta (f64.mul (f64.const 0.5) (local.get $theta)))
    (local.set $s1 (call $sincSafe (local.get $theta)))
    (local.set $s2 (call $sincSafe (local.get $halfTheta)))
    (local.set $sinTheta (f64.mul (local.get $theta) (local.get $s1)))
    (local.set $sinHalf (f64.mul (local.get $halfTheta) (local.get $s2)))

    (local.set $rx
      (f64.sub (f64.mul (local.get $ds) (local.get $s1)) (f64.mul (local.get $h) (local.get $sinTheta))))
    (local.set $rz
      (f64.sub
        (f64.add
          (f64.sub (local.get $h) (local.get $camH))
          (f64.mul (local.get $ds) (f64.mul (local.get $s2) (local.get $sinHalf))))
        (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (f64.mul (local.get $sinHalf) (local.get $sinHalf)))))

    (call $hypot3 (local.get $rx) (local.get $du) (local.get $rz))
  )

  ;; Exported scalar helper for differential parity tests against cylinderCamRelPos + Math.hypot.
  (func (export "cylinderCamRelDist")
    (param $ds f64)
    (param $du f64)
    (param $h f64)
    (param $camH f64)
    (param $radiusM f64)
    (result f64)
    (call $cylinderCamRelDistImpl
      (local.get $ds)
      (local.get $du)
      (local.get $h)
      (local.get $camH)
      (local.get $radiusM))
  )

  ;; Shortest signed ring-seam deltaS from a to b using precomputed tile/circumference halves.
  (func $deltaPosSPrecomp
    (param $aTs0 f64)
    (param $aS f64)
    (param $bTs0 f64)
    (param $bS f64)
    (param $circM f64)
    (param $halfCirc f64)
    (param $negHalfCirc f64)
    (param $tiles f64)
    (param $halfTiles f64)
    (param $negHalfTiles f64)
    (result f64)

    (local $dt f64)
    (local $d f64)

    (local.set $dt (f64.sub (local.get $bTs0) (local.get $aTs0)))
    (if (i32.eqz (f64.lt (f64.abs (local.get $dt)) (local.get $tiles)))
      (then (local.set $dt (call $fmod (local.get $dt) (local.get $tiles))))
    )
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (local.get $negHalfTiles))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )

    (local.set $d
      (f64.add
        (f64.mul (local.get $dt) (f64.const 64.0))
        (f64.sub (local.get $bS) (local.get $aS))))
    (if (i32.eqz (f64.lt (f64.abs (local.get $d)) (local.get $circM)))
      (then (local.set $d (call $fmod (local.get $d) (local.get $circM))))
    )
    (if (f64.gt (local.get $d) (local.get $halfCirc))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
      (else
        (if (f64.le (local.get $d) (local.get $negHalfCirc))
          (then (local.set $d (f64.add (local.get $d) (local.get $circM))))
        )
      )
    )

    (select (f64.const 0.0) (local.get $d) (f64.eq (local.get $d) (f64.const 0.0)))
  )

  ;; Exported scalar deltaPosS for differential parity tests against `@arcward/core`.
  (func (export "deltaPosS")
    (param $aTs0 f64)
    (param $aS f64)
    (param $bTs0 f64)
    (param $bS f64)
    (param $circM f64)
    (result f64)

    (local $tiles f64)
    (local $halfTiles f64)
    (local $halfCirc f64)

    (if (i32.or
          (i32.eqz (f64.lt (f64.abs (local.get $circM)) (f64.const inf)))
          (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (f64.const nan)))
    )
    (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
    (local.set $halfTiles (f64.div (local.get $tiles) (f64.const 2.0)))
    (local.set $halfCirc (f64.div (local.get $circM) (f64.const 2.0)))
    (call $deltaPosSPrecomp
      (local.get $aTs0)
      (local.get $aS)
      (local.get $bTs0)
      (local.get $bS)
      (local.get $circM)
      (local.get $halfCirc)
      (f64.neg (local.get $halfCirc))
      (local.get $tiles)
      (local.get $halfTiles)
      (f64.neg (local.get $halfTiles)))
  )

  ;; Validates, ring-seam wraps, cylinder-culls (4,500 m), normalizes velocity, and packs
  ;; craft slipstream nodes into 32-byte GPU storage slots. Writes first accepted node's
  ;; rollRad into outUniformsPtr + 44 (`uniformOut[11]`). Returns updated packed node count.
  (func (export "packSlipstreamChunk")
    (param $inCount i32)
    (param $outCount i32)
    (param $maxOut i32)
    (param $circM f64)
    (param $radiusM f64)
    (param $viewTs0 f64)
    (param $viewS f64)
    (param $viewU f64)
    (param $camH f64)
    (param $inNodesPtr i32)
    (param $inValidPtr i32)
    (param $outStoragePtr i32)
    (param $outUniformsPtr i32)
    (result i32)

    (local $tiles f64)
    (local $halfTiles f64)
    (local $negHalfTiles f64)
    (local $halfCirc f64)
    (local $negHalfCirc f64)

    (local $i i32)
    (local $count i32)
    (local $nPtr i32)
    (local $oPtr i32)

    (local $ts0 f64)
    (local $s f64)
    (local $u f64)
    (local $rawH f64)
    (local $h f64)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $vx f64)
    (local $vy f64)
    (local $vz f64)
    (local $vLen f64)
    (local $invV f64)
    (local $widthM f64)
    (local $lengthM f64)
    (local $intensity f64)
    (local $boostFactor f64)
    (local $boostMult f64)
    (local $rollRad f64)

    (local.set $count
      (select (i32.const 0) (local.get $outCount) (i32.lt_s (local.get $outCount) (i32.const 0))))

    (if (i32.or
          (i32.le_s (local.get $inCount) (i32.const 0))
          (i32.or
            (i32.le_s (local.get $maxOut) (i32.const 0))
            (i32.ge_s (local.get $count) (local.get $maxOut))))
      (then (return (local.get $count)))
    )
    (if (i32.or
          (i32.eqz (f64.lt (f64.abs (local.get $circM)) (f64.const inf)))
          (f64.le (local.get $circM) (f64.const 0.0)))
      (then (return (local.get $count)))
    )

    (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
    (local.set $halfTiles (f64.div (local.get $tiles) (f64.const 2.0)))
    (local.set $negHalfTiles (f64.neg (local.get $halfTiles)))
    (local.set $halfCirc (f64.div (local.get $circM) (f64.const 2.0)))
    (local.set $negHalfCirc (f64.neg (local.get $halfCirc)))

    (local.set $i (i32.const 0))
    (local.set $nPtr (local.get $inNodesPtr))
    (local.set $oPtr
      (i32.add (local.get $outStoragePtr) (i32.mul (local.get $count) (i32.const 32))))

    (block $done
      (loop $nodeLoop
        (block $next
          ;; Skip null/missing-pos sentinels
          (br_if $next
            (i32.eqz (i32.load8_u (i32.add (local.get $inValidPtr) (local.get $i)))))

          ;; Early exact cross-ring cull: rel[1] === du, so |du| > 4500 (or NaN) guarantees dist > 4500.
          (local.set $u (f64.load offset=16 (local.get $nPtr)))
          (local.set $du (f64.sub (local.get $u) (local.get $viewU)))
          (br_if $next (i32.eqz (f64.le (f64.abs (local.get $du)) (f64.const 4500.0))))

          ;; Early exact intensity threshold cull (> 0.02)
          (local.set $intensity
            (call $clamp (f64.load offset=80 (local.get $nPtr)) (f64.const 0.0) (f64.const 1.5)))
          (br_if $next (f64.le (local.get $intensity) (f64.const 0.02)))

          ;; Validate all 4 RingPos coordinates finite in one branchless max tree
          (local.set $ts0 (f64.load offset=0 (local.get $nPtr)))
          (local.set $s (f64.load offset=8 (local.get $nPtr)))
          (local.set $rawH (f64.load offset=24 (local.get $nPtr)))
          (br_if $next
            (i32.eqz
              (f64.lt
                (f64.max
                  (f64.max (f64.abs (local.get $ts0)) (f64.abs (local.get $s)))
                  (f64.max (f64.abs (local.get $u)) (f64.abs (local.get $rawH))))
                (f64.const inf))))

          ;; Ring-seam wrapped ds
          (local.set $ds
            (call $deltaPosSPrecomp
              (local.get $viewTs0)
              (local.get $viewS)
              (local.get $ts0)
              (local.get $s)
              (local.get $circM)
              (local.get $halfCirc)
              (local.get $negHalfCirc)
              (local.get $tiles)
              (local.get $halfTiles)
              (local.get $negHalfTiles)))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $ds)) (f64.const inf))))

          ;; Cancellation-free cylinderCamRelPos + 3D distance cull (<= 4500 m)
          (local.set $h
            (select (f64.const 0.0) (local.get $rawH) (f64.eq (local.get $rawH) (f64.const 0.0))))
          (local.set $dist
            (call $cylinderCamRelDistImpl
              (local.get $ds)
              (local.get $du)
              (local.get $h)
              (local.get $camH)
              (local.get $radiusM)))
          (br_if $next (i32.eqz (f64.le (local.get $dist) (f64.const 4500.0))))

          ;; Velocity normalization (vLen finite && vLen > 0.1)
          (local.set $vx (call $cleanFinite (f64.load offset=32 (local.get $nPtr)) (f64.const 1.0)))
          (local.set $vy (call $cleanFinite (f64.load offset=40 (local.get $nPtr)) (f64.const 0.0)))
          (local.set $vz (call $cleanFinite (f64.load offset=48 (local.get $nPtr)) (f64.const 0.0)))
          (local.set $vLen (call $hypot3 (local.get $vx) (local.get $vy) (local.get $vz)))
          (br_if $next
            (i32.or
              (i32.eqz (f64.lt (f64.abs (local.get $vLen)) (f64.const inf)))
              (f64.le (local.get $vLen) (f64.const 0.1))))

          (local.set $invV (f64.div (f64.const 1.0) (local.get $vLen)))
          (local.set $widthM
            (call $clamp (f64.load offset=64 (local.get $nPtr)) (f64.const 0.5) (f64.const 48.0)))
          (local.set $lengthM
            (call $clamp (f64.load offset=72 (local.get $nPtr)) (f64.const 4.0) (f64.const 400.0)))
          (local.set $boostFactor
            (call $clamp (f64.load offset=88 (local.get $nPtr)) (f64.const 0.0) (f64.const 1.5)))
          (local.set $boostMult
            (select
              (f64.add (f64.const 1.0) (f64.mul (local.get $boostFactor) (f64.const 0.4)))
              (f64.const 1.0)
              (f64.gt (local.get $boostFactor) (f64.const 0.25))))

          ;; Pack storage vec4[0]: (cleanFinite(ds, 0), cleanFinite(du, 0), h, widthM)
          (f32.store offset=0 (local.get $oPtr)
            (f32.demote_f64 (call $cleanFinite (local.get $ds) (f64.const 0.0))))
          (f32.store offset=4 (local.get $oPtr)
            (f32.demote_f64 (call $cleanFinite (local.get $du) (f64.const 0.0))))
          (f32.store offset=8 (local.get $oPtr) (f32.demote_f64 (local.get $h)))
          (f32.store offset=12 (local.get $oPtr) (f32.demote_f64 (local.get $widthM)))

          ;; Pack storage vec4[1]: (dirS*lengthM, dirU*lengthM, dirH*lengthM, intensityBoosted)
          (f32.store offset=16 (local.get $oPtr)
            (f32.demote_f64
              (call $cleanFinite
                (f64.mul (f64.mul (local.get $vx) (local.get $invV)) (local.get $lengthM))
                (local.get $lengthM))))
          (f32.store offset=20 (local.get $oPtr)
            (f32.demote_f64
              (call $cleanFinite
                (f64.mul (f64.mul (local.get $vy) (local.get $invV)) (local.get $lengthM))
                (f64.const 0.0))))
          (f32.store offset=24 (local.get $oPtr)
            (f32.demote_f64
              (call $cleanFinite
                (f64.mul (f64.mul (local.get $vz) (local.get $invV)) (local.get $lengthM))
                (f64.const 0.0))))
          (f32.store offset=28 (local.get $oPtr)
            (f32.demote_f64
              (call $cleanFinite
                (f64.mul (local.get $intensity) (local.get $boostMult))
                (local.get $intensity))))

          (local.set $count (i32.add (local.get $count) (i32.const 1)))
          (if (i32.eq (local.get $count) (i32.const 1))
            (then
              (local.set $rollRad
                (call $clamp
                  (f64.load offset=56 (local.get $nPtr))
                  (f64.const -1.4)
                  (f64.const 1.4)))
              (f32.store offset=44 (local.get $outUniformsPtr) (f32.demote_f64 (local.get $rollRad)))
            )
          )

          (local.set $oPtr (i32.add (local.get $oPtr) (i32.const 32)))
          (br_if $done (i32.ge_s (local.get $count) (local.get $maxOut)))
        )

        (local.set $nPtr (i32.add (local.get $nPtr) (i32.const 96)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $nodeLoop (i32.lt_s (local.get $i) (local.get $inCount)))
      )
    )

    (local.get $count)
  )

  ;; Packs uniforms[0..10] when count > 0 (preserving uniforms[11] = firstRollRad written by chunk).
  (func (export "packSlipstreamUniforms")
    (param $count i32)
    (param $timeS f64)
    (param $reducedMotion i32)
    (param $tierId f64)
    (param $speedMps f64)
    (param $boostActive i32)
    (param $starR f64)
    (param $starG f64)
    (param $starB f64)
    (param $outUniformsPtr i32)

    (local $p i32)
    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return))
    )

    (local.set $p (local.get $outUniformsPtr))

    ;; vec4[0]: info (count, safeTime, reducedMotion, shimmerHz <= 0.30 Hz)
    (f32.store offset=0 (local.get $p) (f32.convert_i32_s (local.get $count)))
    (f32.store offset=4 (local.get $p)
      (f32.demote_f64 (call $cleanFinite (local.get $timeS) (f64.const 0.0))))
    (f32.store offset=8 (local.get $p)
      (select (f32.const 1.0) (f32.const 0.0) (local.get $reducedMotion)))
    (f32.store offset=12 (local.get $p)
      (select (f32.const 0.0) (f32.const 0.3) (local.get $reducedMotion)))

    ;; vec4[1]: craftMeta (tierId, speedMps, boostActive, elementsPerNode=3)
    (f32.store offset=16 (local.get $p) (f32.demote_f64 (local.get $tierId)))
    (f32.store offset=20 (local.get $p) (f32.demote_f64 (local.get $speedMps)))
    (f32.store offset=24 (local.get $p)
      (select (f32.const 1.0) (f32.const 0.0) (local.get $boostActive)))
    (f32.store offset=28 (local.get $p) (f32.const 3.0))

    ;; vec4[2]: tint (starR, starG, starB, [11]=rollRad already written)
    (f32.store offset=32 (local.get $p)
      (f32.demote_f64
        (select
          (call $clamp (local.get $starR) (f64.const 0.2) (f64.const 2.0))
          (f64.const 1.0)
          (f64.lt (f64.abs (local.get $starR)) (f64.const inf)))))
    (f32.store offset=36 (local.get $p)
      (f32.demote_f64
        (select
          (call $clamp (local.get $starG) (f64.const 0.2) (f64.const 2.0))
          (f64.const 1.0)
          (f64.lt (f64.abs (local.get $starG)) (f64.const inf)))))
    (f32.store offset=40 (local.get $p)
      (f32.demote_f64
        (select
          (call $clamp (local.get $starB) (f64.const 0.2) (f64.const 2.0))
          (f64.const 1.0)
          (f64.lt (f64.abs (local.get $starB)) (f64.const inf)))))
  )
)
