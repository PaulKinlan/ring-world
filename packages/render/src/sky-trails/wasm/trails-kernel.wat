;; Hand-written zero-import WebAssembly kernel for @arcward/render sky-trails packing
;; (`packages/render/src/sky-trails/trails.ts`, ?flags=sky-trails, Refs #736).
;;
;; Strictly <= 4,096 bytes for synchronous compilation (`new WebAssembly.Module`)
;; across browser main threads, Web Workers, and Node, with fixed 1-page (64 KiB)
;; static linear memory (zero `memory.grow`, zero external imports).
;;
;; Static linear memory map (65,536 bytes total):
;;   0     .. 63     (64 B)     OUT_UNIFORMS_PTR : 12 x f32 (48 B)
;;   64    .. 1087   (1,024 B)  OUT_STORAGE_PTR  : up to 16 x 12 x f32 (768 B)
;;   1088  .. 1599   (512 B)    IN_KINDS_PTR     : up to 512 x u8 (0=cargo, 1=glider, >=2=skip)
;;   2048  .. 51199  (49,152 B) IN_NODES_PTR     : up to 512 x 12 x f64 (96 B/node)
;;
;; Per-node input layout (12 x f64 = 96 bytes):
;;   +0: ts0, +8: s, +16: u, +24: h,
;;   +32: tanS, +40: tanU, +48: tanH,
;;   +56: lengthM, +64: widthM, +72: curveU, +80: intensity, +88: phaseSeed
;;
;; Per-node output storage layout (12 x f32 = 48 bytes):
;;   +0: ds, +4: du, +8: h, +12: widthM,
;;   +16: dirS*lengthM, +20: dirU*lengthM, +24: dirH*lengthM, +28: intensity,
;;   +32: kindId, +36: curveU, +40: phaseSeed, +44: 1.0 (fadeScale)
(module
  ;; Fixed single 64 KiB static page — never grows.
  (memory (export "mem") 1 1)

  ;; Exact JS parity for clampFinite(value, lo, hi, fallback):
  ;; non-finite -> fallback; else clamp to [lo, hi] and normalise -0.0 -> +0.0.
  (func $clampFinite (param $v f64) (param $lo f64) (param $hi f64) (param $fb f64) (result f64)
    (local $c f64)
    (if (i32.eqz (f64.lt (f64.abs (local.get $v)) (f64.const inf)))
      (then (return (local.get $fb)))
    )
    (local.set $c
      (select (local.get $lo) (local.get $v) (f64.lt (local.get $v) (local.get $lo))))
    (local.set $c
      (select (local.get $hi) (local.get $c) (f64.gt (local.get $c) (local.get $hi))))
    (select (f64.const 0.0) (local.get $c) (f64.eq (local.get $c) (f64.const 0.0)))
  )

  ;; Bit-exact IEEE-754 fmod(a, b) matching JavaScript `a % b` for all finite positive b
  ;; (including subnormals, non-power-of-2 circumferences, large wraps, -0, NaN, +-Inf).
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

    ;; Non-finite a, non-finite b, or b == 0 -> NaN
    (if (i32.eqz
          (i32.and
            (f64.lt (local.get $ax) (f64.const inf))
            (i32.and
              (f64.lt (local.get $ay) (f64.const inf))
              (f64.gt (local.get $ay) (f64.const 0.0)))))
      (then (return (f64.const nan)))
    )

    ;; Fast path 1: |a| < |b| -> a
    (if (f64.lt (local.get $ax) (local.get $ay))
      (then (return (local.get $a)))
    )
    ;; Fast path 2: |a| == |b| -> copysign(0, a)
    (if (f64.eq (local.get $ax) (local.get $ay))
      (then (return (f64.copysign (f64.const 0.0) (local.get $a))))
    )
    ;; Fast path 3: |b| < |a| < 2*|b| -> Sterbenz-exact (|a| - |b|) with sign of a
    (local.set $diff (f64.sub (local.get $ax) (local.get $ay)))
    (if (f64.lt (local.get $diff) (local.get $ay))
      (then (return (f64.copysign (local.get $diff) (local.get $a))))
    )

    ;; General exact binary long-division on 53-bit significands (|a| >= 2*|b| > 0)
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

  ;; Shortest signed ring-seam deltaS from a to b using precomputed tile/circumference halves.
  ;; Matches `@arcward/core` `deltaPosS(a, b, circumferenceM)` bit-for-bit.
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

  ;; Direct scalar export for differential parity testing against `@arcward/core` `deltaPosS`.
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

  ;; Validates, ring-seam wraps, range-culls, normalizes, and packs a chunk of sky-trail nodes
  ;; into preallocated 48-byte f32 GPU storage slots. Supports incremental chunking across
  ;; arbitrary node counts using fixed static memory. Returns updated packed trail count.
  (func (export "packTrailChunk")
    (param $inCount i32)
    (param $outCount i32)
    (param $maxOut i32)
    (param $circM f64)
    (param $viewTs0 f64)
    (param $viewS f64)
    (param $viewU f64)
    (param $inNodesPtr i32)
    (param $inKindsPtr i32)
    (param $outStoragePtr i32)
    (result i32)

    (local $tiles f64)
    (local $halfTiles f64)
    (local $negHalfTiles f64)
    (local $halfCirc f64)
    (local $negHalfCirc f64)
    (local $maxRangeSq f64)

    (local $i i32)
    (local $count i32)
    (local $kind i32)
    (local $nPtr i32)
    (local $oPtr i32)

    (local $ts0 f64)
    (local $s f64)
    (local $u f64)
    (local $h f64)
    (local $rawTanS f64)
    (local $rawTanU f64)
    (local $rawTanH f64)
    (local $tanS f64)
    (local $tanU f64)
    (local $tanH f64)
    (local $len2 f64)
    (local $invLen f64)
    (local $lengthM f64)
    (local $widthM f64)
    (local $curveU f64)
    (local $intensity f64)
    (local $phaseSeed f64)
    (local $ds f64)
    (local $du f64)
    (local $duSq f64)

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
    ;; SKY_TRAIL_MAX_RANGE_M^2 = 220_000^2 = 48_400_000_000
    (local.set $maxRangeSq (f64.const 48400000000.0))

    (local.set $i (i32.const 0))
    (local.set $nPtr (local.get $inNodesPtr))
    (local.set $oPtr
      (i32.add (local.get $outStoragePtr) (i32.mul (local.get $count) (i32.const 48))))

    (block $done
      (loop $nodeLoop
        (block $next
          ;; Kind byte: 0 = cargo, 1 = glider, >= 2 = null/invalid node sentinel
          (local.set $kind
            (i32.load8_u (i32.add (local.get $inKindsPtr) (local.get $i))))
          (br_if $next (i32.gt_u (local.get $kind) (i32.const 1)))

          ;; Early cross-ring range cull (exact: if du is non-finite or du^2 > maxRangeSq,
          ;; ds^2 + du^2 > maxRangeSq is guaranteed regardless of ds or other attributes).
          (local.set $u (f64.load offset=16 (local.get $nPtr)))
          (local.set $du (f64.sub (local.get $u) (local.get $viewU)))
          (local.set $duSq (f64.mul (local.get $du) (local.get $du)))
          (br_if $next (i32.eqz (f64.le (local.get $duSq) (local.get $maxRangeSq))))

          ;; Validate all four RingPos coordinates are finite in a single branchless max tree
          (local.set $ts0 (f64.load offset=0 (local.get $nPtr)))
          (local.set $s (f64.load offset=8 (local.get $nPtr)))
          (local.set $h (f64.load offset=24 (local.get $nPtr)))
          (br_if $next
            (i32.eqz
              (f64.lt
                (f64.max
                  (f64.max (f64.abs (local.get $ts0)) (f64.abs (local.get $s)))
                  (f64.max (f64.abs (local.get $u)) (f64.abs (local.get $h))))
                (f64.const inf))))

          ;; Ring-seam wrapped ds + full 220 km 2D range cull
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
          (br_if $next
            (i32.eqz
              (f64.le
                (f64.add (f64.mul (local.get $ds) (local.get $ds)) (local.get $duSq))
                (local.get $maxRangeSq))))

          ;; Clamp & threshold intensity > 0.02
          (local.set $intensity
            (call $clampFinite
              (f64.load offset=80 (local.get $nPtr))
              (f64.const 0.0)
              (f64.const 2.0)
              (f64.const 0.0)))
          (br_if $next (f64.le (local.get $intensity) (f64.const 0.02)))

          ;; Clamp & threshold lengthM > 1
          (local.set $lengthM
            (call $clampFinite
              (f64.load offset=56 (local.get $nPtr))
              (f64.const 0.0)
              (f64.const 60000.0)
              (f64.const 0.0)))
          (br_if $next (f64.le (local.get $lengthM) (f64.const 1.0)))

          ;; Tangent vector validation (len2 finite && len2 > 1e-8)
          (local.set $rawTanS (f64.load offset=32 (local.get $nPtr)))
          (local.set $rawTanU (f64.load offset=40 (local.get $nPtr)))
          (local.set $rawTanH (f64.load offset=48 (local.get $nPtr)))
          (local.set $tanS
            (select
              (local.get $rawTanS)
              (f64.const 0.0)
              (f64.lt (f64.abs (local.get $rawTanS)) (f64.const inf))))
          (local.set $tanU
            (select
              (local.get $rawTanU)
              (f64.const 0.0)
              (f64.lt (f64.abs (local.get $rawTanU)) (f64.const inf))))
          (local.set $tanH
            (select
              (local.get $rawTanH)
              (f64.const 0.0)
              (f64.lt (f64.abs (local.get $rawTanH)) (f64.const inf))))
          (local.set $len2
            (f64.add
              (f64.add
                (f64.mul (local.get $tanS) (local.get $tanS))
                (f64.mul (local.get $tanU) (local.get $tanU)))
              (f64.mul (local.get $tanH) (local.get $tanH))))
          (br_if $next
            (i32.or
              (i32.eqz (f64.lt (f64.abs (local.get $len2)) (f64.const inf)))
              (f64.le (local.get $len2) (f64.const 1e-8))))

          ;; Normalize heading & clamp ribbon geometry/fade attributes
          (local.set $invLen (f64.div (f64.const 1.0) (f64.sqrt (local.get $len2))))
          (local.set $widthM
            (call $clampFinite
              (f64.load offset=64 (local.get $nPtr))
              (f64.const 1.5)
              (f64.const 180.0)
              (f64.const 24.0)))
          (local.set $curveU
            (call $clampFinite
              (f64.load offset=72 (local.get $nPtr))
              (f64.const -4000.0)
              (f64.const 4000.0)
              (f64.const 0.0)))
          (local.set $phaseSeed
            (call $clampFinite
              (f64.load offset=88 (local.get $nPtr))
              (f64.const -100.0)
              (f64.const 100.0)
              (f64.const 0.0)))

          ;; Pack base vec4: (ds, du, h, widthM)
          (f32.store offset=0 (local.get $oPtr) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $oPtr) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $oPtr) (f32.demote_f64 (local.get $h)))
          (f32.store offset=12 (local.get $oPtr) (f32.demote_f64 (local.get $widthM)))

          ;; Pack trail vec4: (dirS * lengthM, dirU * lengthM, dirH * lengthM, intensity)
          (f32.store offset=16 (local.get $oPtr)
            (f32.demote_f64
              (f64.mul (f64.mul (local.get $tanS) (local.get $invLen)) (local.get $lengthM))))
          (f32.store offset=20 (local.get $oPtr)
            (f32.demote_f64
              (f64.mul (f64.mul (local.get $tanU) (local.get $invLen)) (local.get $lengthM))))
          (f32.store offset=24 (local.get $oPtr)
            (f32.demote_f64
              (f64.mul (f64.mul (local.get $tanH) (local.get $invLen)) (local.get $lengthM))))
          (f32.store offset=28 (local.get $oPtr) (f32.demote_f64 (local.get $intensity)))

          ;; Pack attrs vec4: (kindId, curveU, phaseSeed, fadeScale=1.0)
          (f32.store offset=32 (local.get $oPtr) (f32.convert_i32_s (local.get $kind)))
          (f32.store offset=36 (local.get $oPtr) (f32.demote_f64 (local.get $curveU)))
          (f32.store offset=40 (local.get $oPtr) (f32.demote_f64 (local.get $phaseSeed)))
          (f32.store offset=44 (local.get $oPtr) (f32.const 1.0))

          (local.set $count (i32.add (local.get $count) (i32.const 1)))
          (local.set $oPtr (i32.add (local.get $oPtr) (i32.const 48)))
          (br_if $done (i32.ge_s (local.get $count) (local.get $maxOut)))
        )

        (local.set $nPtr (i32.add (local.get $nPtr) (i32.const 96)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $nodeLoop (i32.lt_s (local.get $i) (local.get $inCount)))
      )
    )

    (local.get $count)
  )

  ;; Packs the 12-float (48-byte) sky-trails uniform block (or zeros it when count <= 0).
  (func (export "packTrailUniforms")
    (param $count i32)
    (param $timeS f64)
    (param $reducedMotion i32)
    (param $outUniformsPtr i32)

    (local $safeTime f64)
    (local $p i32)
    (local.set $p (local.get $outUniformsPtr))

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then
        (i64.store offset=0 (local.get $p) (i64.const 0))
        (i64.store offset=8 (local.get $p) (i64.const 0))
        (i64.store offset=16 (local.get $p) (i64.const 0))
        (i64.store offset=24 (local.get $p) (i64.const 0))
        (i64.store offset=32 (local.get $p) (i64.const 0))
        (i64.store offset=40 (local.get $p) (i64.const 0))
        (return)
      )
    )

    (local.set $safeTime
      (select
        (local.get $timeS)
        (f64.const 0.0)
        (f64.lt (f64.abs (local.get $timeS)) (f64.const inf))))

    ;; info: (count, safeTime, reduced, shimmerHz)
    (f32.store offset=0 (local.get $p) (f32.convert_i32_s (local.get $count)))
    (f32.store offset=4 (local.get $p) (f32.demote_f64 (local.get $safeTime)))
    (f32.store offset=8 (local.get $p)
      (select (f32.const 1.0) (f32.const 0.0) (local.get $reducedMotion)))
    (f32.store offset=12 (local.get $p)
      (select (f32.const 0.0) (f32.const 0.22) (local.get $reducedMotion)))

    ;; tint: (1.0, 0.98, 0.95, SKY_TRAIL_SEGMENTS=8)
    (f32.store offset=16 (local.get $p) (f32.const 1.0))
    (f32.store offset=20 (local.get $p) (f32.const 0.98))
    (f32.store offset=24 (local.get $p) (f32.const 0.95))
    (f32.store offset=28 (local.get $p) (f32.const 8.0))

    ;; motion: (reducedMotion ? 0 : safeTime * 0.04, arcScale=1.0, 0, 0)
    (f32.store offset=32 (local.get $p)
      (select
        (f32.const 0.0)
        (f32.demote_f64 (f64.mul (local.get $safeTime) (f64.const 0.04)))
        (local.get $reducedMotion)))
    (f32.store offset=36 (local.get $p) (f32.const 1.0))
    (f32.store offset=40 (local.get $p) (f32.const 0.0))
    (f32.store offset=44 (local.get $p) (f32.const 0.0))
  )
)
