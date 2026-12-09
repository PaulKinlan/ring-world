;; Hand-written WAT kernel for @arcward/sim digging raycast preparation, band clipping,
;; ring-wrap position normalisation, and dig/place anchor projection (issue #736).
;;
;; Strictly <= 4,096 bytes, zero external imports, fixed 1-page (65,536 B) static memory (0 memory.grow)
;; so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})` run synchronously.
;;
;; Static Linear Memory Layout (65,536 bytes):
;;   0..23     : outDir        (3 x f64: dx, dy, dz)
;;   24..39    : outSpan       (2 x f64: tStart, tEnd)
;;   40..71    : outStartPos   (4 x f64: ts0, s, u, h)
;;   72..103   : outHitPos     (4 x f64: ts0, s, u, h)
;;   104..135  : outDigAnchor  (4 x f64: ts0, s, u, h)
;;   136..167  : outPlaceAnchor(4 x f64: ts0, s, u, h)
;;   168..199  : outMissPos    (4 x f64: ts0, s, u, h)
;;   200..215  : outReachM (200), outSegLen (208)
;;   1024..25599  : batchIn     (512 x 6 f64: ts0, s, u, h, yaw, pitch = 24,576 B)
;;   25600..62463 : batchOut    (512 x 9 f64: dx, dy, dz, tStart, segLen, ts0, s, u, h = 36,864 B)
;;   62464..64511 : batchStatus (512 x i32: 0=invalid, 1=bandMiss, 2=validSpan, -1=largeAngle = 2,048 B)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $x)))
  )

  ;; Exact IEEE-754 float64 remainder in [0, n) matching @arcward/core floorMod(a, n)
  ;; via power-of-2 scaling so large/small rings never suffer quotient rounding drift.
  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $x f64)
    (local $p f64)
    (local $halfX f64)
    (local $w f64)
    (local.set $x (f64.abs (local.get $a)))
    (if (f64.ge (local.get $x) (local.get $n))
      (then
        (local.set $p (local.get $n))
        (local.set $halfX (f64.mul (local.get $x) (f64.const 0.5)))
        (block $doneUp
          (loop $up
            (br_if $doneUp (f64.gt (local.get $p) (local.get $halfX)))
            (local.set $p (f64.mul (local.get $p) (f64.const 2)))
            (br $up)
          )
        )
        (block $doneDown
          (loop $down
            (if (f64.ge (local.get $x) (local.get $p))
              (then (local.set $x (f64.sub (local.get $x) (local.get $p))))
            )
            (br_if $doneDown (f64.lt (local.get $x) (local.get $n)))
            (local.set $p (f64.mul (local.get $p) (f64.const 0.5)))
            (br_if $doneDown (f64.lt (local.get $p) (local.get $n)))
            (br $down)
          )
        )
      )
    )
    (if (f64.eq (local.get $x) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $a) (f64.const 0))
      (then
        (local.set $w (f64.sub (local.get $n) (local.get $x)))
        (if (f64.ge (local.get $w) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $w))
      )
    )
    (local.get $x)
  )

  ;; fdlibm kernel_sin / kernel_cos with 4-chunk exact 21-bit Cody-Waite pi/2 reduction
  ;; for |x| < 1e9 (<= 1 ULP vs V8 Math.sin/Math.cos). Returns (sin, cos).
  (func $sinCos (param $x f64) (result f64 f64)
    (local $fn f64)
    (local $q i32)
    (local $t f64)
    (local $p f64)
    (local $w1 f64)
    (local $r1 f64)
    (local $w2 f64)
    (local $r2 f64)
    (local $y f64)
    (local $r f64)
    (local $z f64)
    (local $v f64)
    (local $sinK f64)
    (local $cosK f64)
    (local $hz f64)
    (local $cw f64)
    (local $quad i32)

    ;; Preserve sin(-0) = -0 and cos(-0) = 1.
    (if (f64.eq (local.get $x) (f64.const 0))
      (then (return (local.get $x) (f64.const 1)))
    )

    ;; fn = nearest(x * (2 / pi))
    (local.set $fn (f64.nearest (f64.mul (local.get $x) (f64.const 0.636619772367581382433))))
    (local.set $q (i32.and (i32.wrap_i64 (i64.trunc_f64_s (local.get $fn))) (i32.const 3)))

    ;; 4-term exact 21-bit Cody-Waite reduction with compensated residuals.
    (local.set $t (f64.sub (local.get $x) (f64.mul (local.get $fn) (f64.const 1.570796012878418))))
    (local.set $p (f64.mul (local.get $fn) (f64.const 3.139164164167596e-7)))
    (local.set $w1 (f64.sub (local.get $t) (local.get $p)))
    (local.set $r1 (f64.sub (f64.sub (local.get $t) (local.get $w1)) (local.get $p)))

    (local.set $p (f64.mul (local.get $fn) (f64.const 6.22337468017542e-14)))
    (local.set $w2 (f64.sub (local.get $w1) (local.get $p)))
    (local.set $r2 (f64.sub (f64.sub (local.get $w1) (local.get $w2)) (local.get $p)))

    (local.set $p (f64.mul (local.get $fn) (f64.const -2.5082791584901525e-20)))
    (local.set $y (f64.sub (local.get $w2) (local.get $p)))
    (local.set $r
      (f64.add
        (f64.add (local.get $r1) (local.get $r2))
        (f64.sub (f64.sub (local.get $w2) (local.get $y)) (local.get $p))
      )
    )

    ;; Fold residual into reduced y so kernel polynomials see well-centered (y, r).
    (local.set $t (f64.add (local.get $y) (local.get $r)))
    (local.set $r (f64.sub (local.get $r) (f64.sub (local.get $t) (local.get $y))))
    (local.set $y (local.get $t))

    (local.set $z (f64.mul (local.get $y) (local.get $y)))
    (local.set $v (f64.mul (local.get $z) (local.get $y)))

    ;; kernel_sin(y, r)
    (local.set $t
      (f64.add
        (f64.const 8.33333333332248946124e-3)
        (f64.mul
          (local.get $z)
          (f64.add
            (f64.const -1.98412698298579493134e-4)
            (f64.mul
              (local.get $z)
              (f64.add
                (f64.const 2.75573137070700676789e-6)
                (f64.mul
                  (local.get $z)
                  (f64.add
                    (f64.const -2.50507602534068634195e-8)
                    (f64.mul (local.get $z) (f64.const 1.58969099521155010221e-10))
                  )
                )
              )
            )
          )
        )
      )
    )
    (local.set $sinK
      (f64.sub
        (local.get $y)
        (f64.sub
          (f64.sub
            (f64.mul
              (local.get $z)
              (f64.sub (f64.mul (f64.const 0.5) (local.get $r)) (f64.mul (local.get $v) (local.get $t)))
            )
            (local.get $r)
          )
          (f64.mul (local.get $v) (f64.const -1.66666666666666324348e-1))
        )
      )
    )

    ;; kernel_cos(y, r)
    (local.set $t
      (f64.mul
        (local.get $z)
        (f64.add
          (f64.const 4.16666666666666019037e-2)
          (f64.mul
            (local.get $z)
            (f64.add
              (f64.const -1.38888888888741095749e-3)
              (f64.mul
                (local.get $z)
                (f64.add
                  (f64.const 2.48015872894767294178e-5)
                  (f64.mul
                    (local.get $z)
                    (f64.add
                      (f64.const -2.75573143513906633035e-7)
                      (f64.mul
                        (local.get $z)
                        (f64.add
                          (f64.const 2.08757232129817482790e-9)
                          (f64.mul (local.get $z) (f64.const -1.13596475577881948265e-11))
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
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $cw (f64.sub (f64.const 1) (local.get $hz)))
    (local.set $cosK
      (f64.add
        (local.get $cw)
        (f64.add
          (f64.sub (f64.sub (f64.const 1) (local.get $cw)) (local.get $hz))
          (f64.sub (f64.mul (local.get $z) (local.get $t)) (f64.mul (local.get $y) (local.get $r)))
        )
      )
    )

    (local.set $quad (local.get $q))
    (if (i32.eq (local.get $quad) (i32.const 0))
      (then (return (local.get $sinK) (local.get $cosK)))
    )
    (if (i32.eq (local.get $quad) (i32.const 1))
      (then (return (local.get $cosK) (f64.neg (local.get $sinK))))
    )
    (if (i32.eq (local.get $quad) (i32.const 2))
      (then (return (f64.neg (local.get $sinK)) (f64.neg (local.get $cosK))))
    )
    (return (f64.neg (local.get $cosK)) (local.get $sinK))
  )

  ;; Matches @arcward/sim viewDirection(yaw, pitch): writes (dx, dy, dz) to outPtr.
  ;; Returns 1 on success, 0 if non-finite or |angle| >= 1e9 (caller falls back to JS Math).
  (func $viewDirInternal (param $yaw f64) (param $pitch f64) (param $outPtr i32) (result i32)
    (local $sy f64)
    (local $cy f64)
    (local $sp f64)
    (local $cp f64)
    (if (i32.eqz (i32.and (call $isFinite (local.get $yaw)) (call $isFinite (local.get $pitch))))
      (then
        (f64.store (local.get $outPtr) (f64.const 1))
        (f64.store offset=8 (local.get $outPtr) (f64.const 0))
        (f64.store offset=16 (local.get $outPtr) (f64.const 0))
        (return (i32.const 0))
      )
    )
    (if (i32.or (f64.ge (f64.abs (local.get $yaw)) (f64.const 1e9)) (f64.ge (f64.abs (local.get $pitch)) (f64.const 1e9)))
      (then (return (i32.const 0)))
    )
    (call $sinCos (local.get $pitch))
    (local.set $cp)
    (local.set $sp)
    (call $sinCos (local.get $yaw))
    (local.set $cy)
    (local.set $sy)
    (f64.store (local.get $outPtr) (f64.mul (local.get $cp) (local.get $cy)))
    (f64.store offset=8 (local.get $outPtr) (f64.mul (local.get $cp) (local.get $sy)))
    (f64.store offset=16 (local.get $outPtr) (local.get $sp))
    (i32.const 1)
  )

  ;; Exact match to packages/core/src/coords.ts normalisePos(pos, C).
  (func $normalisePosInternal
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $h f64)
    (param $C f64)
    (param $outPtr i32)
    (local $tiles f64)
    (local $ts0Floor f64)
    (local $sTotal f64)
    (local $carry f64)
    (local $sOut f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64)))
    (if
      (i32.and
        (i32.and (f64.ge (local.get $s) (f64.const 0)) (f64.lt (local.get $s) (f64.const 64)))
        (i32.and
          (f64.eq (f64.trunc (local.get $ts0)) (local.get $ts0))
          (i32.and (f64.ge (local.get $ts0) (f64.const 0)) (f64.lt (local.get $ts0) (local.get $tiles)))
        )
      )
      (then
        (f64.store (local.get $outPtr) (local.get $ts0))
        (f64.store offset=8 (local.get $outPtr) (local.get $s))
        (f64.store offset=16 (local.get $outPtr) (local.get $u))
        (f64.store offset=24 (local.get $outPtr) (local.get $h))
        (return)
      )
    )

    (local.set $ts0Floor (f64.floor (local.get $ts0)))
    (local.set $sTotal (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $ts0Floor)) (f64.const 64))))
    (local.set $carry (f64.floor (f64.div (local.get $sTotal) (f64.const 64))))
    (local.set $sOut (f64.sub (local.get $sTotal) (f64.mul (local.get $carry) (f64.const 64))))
    (if (f64.ge (local.get $sOut) (f64.const 64))
      (then
        (local.set $sOut (f64.const 0))
        (local.set $carry (f64.add (local.get $carry) (f64.const 1)))
      )
      (else
        (if (f64.lt (local.get $sOut) (f64.const 0))
          (then (local.set $sOut (f64.const 0)))
        )
      )
    )
    (f64.store (local.get $outPtr) (call $floorMod (f64.add (local.get $ts0Floor) (local.get $carry)) (local.get $tiles)))
    (f64.store offset=8 (local.get $outPtr) (select (f64.const 0) (local.get $sOut) (f64.eq (local.get $sOut) (f64.const 0))))
    (f64.store offset=16 (local.get $outPtr) (local.get $u))
    (f64.store offset=24 (local.get $outPtr) (local.get $h))
  )

  (func $pointAlongRayInternal
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $h f64)
    (param $dx f64)
    (param $dy f64)
    (param $dz f64)
    (param $t f64)
    (param $C f64)
    (param $halfW f64)
    (param $outPtr i32)
    (call $normalisePosInternal
      (local.get $ts0)
      (f64.add (local.get $s) (f64.mul (local.get $dx) (local.get $t)))
      (call $clamp (f64.add (local.get $u) (f64.mul (local.get $dy) (local.get $t))) (f64.neg (local.get $halfW)) (local.get $halfW))
      (f64.add (local.get $h) (f64.mul (local.get $dz) (local.get $t)))
      (local.get $C)
      (local.get $outPtr)
    )
  )

  ;; Exact match to raycast.ts bandRaySpan(u0, du, halfW, maxDistM).
  (func $bandRaySpanInternal
    (param $u0 f64)
    (param $du f64)
    (param $halfW f64)
    (param $maxDistM f64)
    (param $outPtr i32)
    (result i32)
    (local $tLo f64)
    (local $tHi f64)
    (local $tStart f64)
    (local $tEnd f64)

    (if (f64.le (f64.abs (local.get $du)) (f64.const 1e-12))
      (then
        (if (f64.le (f64.abs (local.get $u0)) (local.get $halfW))
          (then
            (f64.store (local.get $outPtr) (f64.const 0))
            (f64.store offset=8 (local.get $outPtr) (local.get $maxDistM))
            (return (i32.const 1))
          )
        )
        (return (i32.const 0))
      )
    )
    (local.set $tLo (f64.div (f64.sub (f64.neg (local.get $halfW)) (local.get $u0)) (local.get $du)))
    (local.set $tHi (f64.div (f64.sub (local.get $halfW) (local.get $u0)) (local.get $du)))
    (local.set $tStart (f64.max (f64.const 0) (f64.min (local.get $tLo) (local.get $tHi))))
    (local.set $tEnd (f64.min (local.get $maxDistM) (f64.max (local.get $tLo) (local.get $tHi))))
    (if (f64.gt (local.get $tEnd) (local.get $tStart))
      (then
        (f64.store (local.get $outPtr) (local.get $tStart))
        (f64.store offset=8 (local.get $outPtr) (local.get $tEnd))
        (return (i32.const 1))
      )
    )
    (i32.const 0)
  )

  ;; Public scalar exports
  (func (export "viewDirection") (param $yaw f64) (param $pitch f64) (result i32)
    (call $viewDirInternal (local.get $yaw) (local.get $pitch) (i32.const 0))
  )

  (func (export "bandRaySpan") (param $u0 f64) (param $du f64) (param $halfW f64) (param $maxDistM f64) (result i32)
    (call $bandRaySpanInternal (local.get $u0) (local.get $du) (local.get $halfW) (local.get $maxDistM) (i32.const 24))
  )

  (func (export "normalisePos") (param $ts0 f64) (param $s f64) (param $u f64) (param $h f64) (param $C f64)
    (call $normalisePosInternal (local.get $ts0) (local.get $s) (local.get $u) (local.get $h) (local.get $C) (i32.const 40))
  )

  ;; Single-call ray preparation matching digRaycastView pre-pass.
  ;; Returns: -1 = |angle|>=1e9 TS fallback, 0 = invalid input (safePos at 168),
  ;;          1 = band miss (missPos at 168, reachM at 200), 2 = valid span (dir 0, span 24, startPos 40, segLen 208).
  (func (export "prepareDigRay")
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $h f64)
    (param $yaw f64)
    (param $pitch f64)
    (param $maxReachM f64)
    (param $C f64)
    (param $halfW f64)
    (result i32)
    (local $validRing i32)
    (local $validPos i32)
    (local $reachM f64)
    (local $dx f64)
    (local $dy f64)
    (local $dz f64)
    (local $tStart f64)
    (local $tEnd f64)

    (local.set $validRing
      (i32.and
        (i32.and (call $isFinite (local.get $C)) (f64.gt (local.get $C) (f64.const 0)))
        (i32.and (call $isFinite (local.get $halfW)) (f64.gt (local.get $halfW) (f64.const 0)))
      )
    )
    (local.set $validPos
      (i32.and
        (i32.and (call $isFinite (local.get $ts0)) (call $isFinite (local.get $s)))
        (i32.and (call $isFinite (local.get $u)) (call $isFinite (local.get $h)))
      )
    )
    (if
      (i32.or
        (i32.eqz (i32.and (local.get $validRing) (local.get $validPos)))
        (i32.or
          (i32.or (i32.eqz (call $isFinite (local.get $maxReachM))) (f64.le (local.get $maxReachM) (f64.const 0)))
          (i32.eqz (i32.and (call $isFinite (local.get $yaw)) (call $isFinite (local.get $pitch))))
        )
      )
      (then
        (if (i32.and (local.get $validRing) (local.get $validPos))
          (then
            (call $normalisePosInternal
              (local.get $ts0)
              (local.get $s)
              (call $clamp (local.get $u) (f64.neg (local.get $halfW)) (local.get $halfW))
              (local.get $h)
              (local.get $C)
              (i32.const 168)
            )
          )
          (else
            (f64.store (i32.const 168) (f64.const 0))
            (f64.store (i32.const 176) (f64.const 0))
            (f64.store (i32.const 184) (f64.const 0))
            (f64.store (i32.const 192) (f64.const 0))
          )
        )
        (return (i32.const 0))
      )
    )

    (if (i32.eqz (call $viewDirInternal (local.get $yaw) (local.get $pitch) (i32.const 0)))
      (then (return (i32.const -1)))
    )
    (local.set $dx (f64.load (i32.const 0)))
    (local.set $dy (f64.load (i32.const 8)))
    (local.set $dz (f64.load (i32.const 16)))

    (local.set $reachM (f64.min (local.get $maxReachM) (f64.const 16)))
    (f64.store (i32.const 200) (local.get $reachM))

    (if (i32.eqz (call $bandRaySpanInternal (local.get $u) (local.get $dy) (local.get $halfW) (local.get $reachM) (i32.const 24)))
      (then
        (call $pointAlongRayInternal
          (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
          (local.get $dx) (local.get $dy) (local.get $dz) (local.get $reachM)
          (local.get $C) (local.get $halfW) (i32.const 168)
        )
        (return (i32.const 1))
      )
    )

    (local.set $tStart (f64.load (i32.const 24)))
    (local.set $tEnd (f64.load (i32.const 32)))
    (f64.store (i32.const 208) (f64.sub (local.get $tEnd) (local.get $tStart)))
    (if (f64.gt (local.get $tStart) (f64.const 0))
      (then
        (call $pointAlongRayInternal
          (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
          (local.get $dx) (local.get $dy) (local.get $dz) (local.get $tStart)
          (local.get $C) (local.get $halfW) (i32.const 40)
        )
      )
      (else
        (f64.store (i32.const 40) (local.get $ts0))
        (f64.store (i32.const 48) (local.get $s))
        (f64.store (i32.const 56) (local.get $u))
        (f64.store (i32.const 64) (local.get $h))
      )
    )
    (i32.const 2)
  )

  ;; Single-call anchor resolution: computes hitPos (72), digAnchor (104), and placeAnchor (136).
  (func (export "resolveDigAnchors")
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $h f64)
    (param $dx f64)
    (param $dy f64)
    (param $dz f64)
    (param $totalDistM f64)
    (param $rawTs0 f64)
    (param $rawS f64)
    (param $rawU f64)
    (param $rawH f64)
    (param $C f64)
    (param $halfW f64)
    (param $anchorOffsetM f64)
    (call $normalisePosInternal
      (local.get $rawTs0) (local.get $rawS) (local.get $rawU) (local.get $rawH)
      (local.get $C) (i32.const 72)
    )
    (call $pointAlongRayInternal
      (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
      (local.get $dx) (local.get $dy) (local.get $dz)
      (f64.add (local.get $totalDistM) (local.get $anchorOffsetM))
      (local.get $C) (local.get $halfW) (i32.const 104)
    )
    (call $pointAlongRayInternal
      (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
      (local.get $dx) (local.get $dy) (local.get $dz)
      (f64.max (f64.const 0) (f64.sub (local.get $totalDistM) (local.get $anchorOffsetM)))
      (local.get $C) (local.get $halfW) (i32.const 136)
    )
  )

  ;; Single-call miss endpoint projection into mem[168..199].
  (func (export "resolveDigMiss")
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $h f64)
    (param $dx f64)
    (param $dy f64)
    (param $dz f64)
    (param $distM f64)
    (param $C f64)
    (param $halfW f64)
    (call $pointAlongRayInternal
      (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
      (local.get $dx) (local.get $dy) (local.get $dz) (local.get $distM)
      (local.get $C) (local.get $halfW) (i32.const 168)
    )
  )

  ;; Batch ray preparation (max 512 rays in static 1-page arena).
  ;; In: 1024 + i*48 -> (ts0, s, u, h, yaw, pitch)
  ;; Out: 25600 + i*72 -> (dx, dy, dz, tStart, segLen, startTs0, startS, startU, startH)
  ;; Status: 62464 + i*4 -> i32 status (-1, 0, 1, 2)
  (func (export "prepareDigRayBatch") (param $count i32) (param $maxReachM f64) (param $C f64) (param $halfW f64)
    (local $i i32)
    (local $inPtr i32)
    (local $outPtr i32)
    (local $st i32)
    (local $ts0 f64)
    (local $s f64)
    (local $u f64)
    (local $h f64)
    (local $yaw f64)
    (local $pitch f64)
    (local $reachM f64)
    (local $dx f64)
    (local $dy f64)
    (local $dz f64)
    (local $tStart f64)
    (local $tEnd f64)

    (if (i32.gt_s (local.get $count) (i32.const 512))
      (then (local.set $count (i32.const 512)))
    )
    (local.set $i (i32.const 0))
    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $inPtr (i32.add (i32.const 1024) (i32.mul (local.get $i) (i32.const 48))))
          (local.set $outPtr (i32.add (i32.const 25600) (i32.mul (local.get $i) (i32.const 72))))
          (local.set $ts0 (f64.load (local.get $inPtr)))
          (local.set $s (f64.load offset=8 (local.get $inPtr)))
          (local.set $u (f64.load offset=16 (local.get $inPtr)))
          (local.set $h (f64.load offset=24 (local.get $inPtr)))
          (local.set $yaw (f64.load offset=32 (local.get $inPtr)))
          (local.set $pitch (f64.load offset=40 (local.get $inPtr)))

          (if
            (i32.or
              (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0)))
              (i32.or
                (i32.or (i32.eqz (call $isFinite (local.get $halfW))) (f64.le (local.get $halfW) (f64.const 0)))
                (i32.or
                  (i32.or (i32.eqz (call $isFinite (local.get $maxReachM))) (f64.le (local.get $maxReachM) (f64.const 0)))
                  (i32.or
                    (i32.eqz
                      (i32.and
                        (i32.and (call $isFinite (local.get $ts0)) (call $isFinite (local.get $s)))
                        (i32.and (call $isFinite (local.get $u)) (call $isFinite (local.get $h)))
                      )
                    )
                    (i32.eqz (i32.and (call $isFinite (local.get $yaw)) (call $isFinite (local.get $pitch))))
                  )
                )
              )
            )
            (then
              (i32.store (i32.add (i32.const 62464) (i32.shl (local.get $i) (i32.const 2))) (i32.const 0))
            )
            (else
              (local.set $st
                (call $viewDirInternal (local.get $yaw) (local.get $pitch) (local.get $outPtr))
              )
              (if (i32.eqz (local.get $st))
                (then
                  (i32.store (i32.add (i32.const 62464) (i32.shl (local.get $i) (i32.const 2))) (i32.const -1))
                )
                (else
                  (local.set $dx (f64.load (local.get $outPtr)))
                  (local.set $dy (f64.load offset=8 (local.get $outPtr)))
                  (local.set $dz (f64.load offset=16 (local.get $outPtr)))
                  (local.set $reachM (f64.min (local.get $maxReachM) (f64.const 16)))
                  (if (call $bandRaySpanInternal (local.get $u) (local.get $dy) (local.get $halfW) (local.get $reachM) (i32.add (local.get $outPtr) (i32.const 24)))
                    (then
                      (local.set $tStart (f64.load offset=24 (local.get $outPtr)))
                      (local.set $tEnd (f64.load offset=32 (local.get $outPtr)))
                      (f64.store offset=32 (local.get $outPtr) (f64.sub (local.get $tEnd) (local.get $tStart)))
                      (if (f64.gt (local.get $tStart) (f64.const 0))
                        (then
                          (call $pointAlongRayInternal
                            (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
                            (local.get $dx) (local.get $dy) (local.get $dz) (local.get $tStart)
                            (local.get $C) (local.get $halfW) (i32.add (local.get $outPtr) (i32.const 40))
                          )
                        )
                        (else
                          (f64.store offset=40 (local.get $outPtr) (local.get $ts0))
                          (f64.store offset=48 (local.get $outPtr) (local.get $s))
                          (f64.store offset=56 (local.get $outPtr) (local.get $u))
                          (f64.store offset=64 (local.get $outPtr) (local.get $h))
                        )
                      )
                      (i32.store (i32.add (i32.const 62464) (i32.shl (local.get $i) (i32.const 2))) (i32.const 2))
                    )
                    (else
                      (f64.store offset=24 (local.get $outPtr) (f64.const 0))
                      (f64.store offset=32 (local.get $outPtr) (local.get $reachM))
                      (call $pointAlongRayInternal
                        (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
                        (local.get $dx) (local.get $dy) (local.get $dz) (local.get $reachM)
                        (local.get $C) (local.get $halfW) (i32.add (local.get $outPtr) (i32.const 40))
                      )
                      (i32.store (i32.add (i32.const 62464) (i32.shl (local.get $i) (i32.const 2))) (i32.const 1))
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
    )
  )

  ;; Batch normalisePos (max 512 positions in static arena: in 1024 + i*32, out 25600 + i*32).
  (func (export "normalisePosBatch") (param $count i32) (param $C f64)
    (local $i i32)
    (local $inPtr i32)
    (if (i32.gt_s (local.get $count) (i32.const 512))
      (then (local.set $count (i32.const 512)))
    )
    (local.set $i (i32.const 0))
    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $inPtr (i32.add (i32.const 1024) (i32.mul (local.get $i) (i32.const 32))))
          (call $normalisePosInternal
            (f64.load (local.get $inPtr))
            (f64.load offset=8 (local.get $inPtr))
            (f64.load offset=16 (local.get $inPtr))
            (f64.load offset=24 (local.get $inPtr))
            (local.get $C)
            (i32.add (i32.const 25600) (i32.mul (local.get $i) (i32.const 32)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
  )
)
