;; Deterministic zero-import float64 WebAssembly projection & ray-snap kernel for `@arcward/sim/atlas`
;; (`packages/sim/src/atlas/{atlas.ts,snap.ts}`, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page linear memory (`65,536 B`, `0` `memory.grow`),
;; zero host imports, non-trapping conversions, and explicit finiteness / NaN / overflow guards.
;;
;; Linear memory layout (65,536 bytes):
;;   512..4607   : IN0 (`f64[512]`: ts0 / hitDistM)
;;   4608..8703  : IN1 (`f64[512]`: s / featH)
;;   8704..12799 : IN2 (`f64[512]`: u / sizeM_arrival)
;;   12800..16895: IN3 (`f64[512]`: h)
;;   16896..20991: IN4 (`f64[512]`: score)
;;   20992..25087: IN5 (`f64[512]`: sizeM)
;;   25088..29183: IN6 (`f64[512]`: id)
;;   29184..33279: OUT0 (`f64[512]`: ds / queryRadiusM)
;;   33280..37375: OUT1 (`f64[512]`: du)
;;   37376..41471: OUT2 (`f64[512]`: dh)
;;   41472..45567: OUT3 (`f64[512]`: dist3D)
;;   45568..49663: OUT4 (`f64[512]`: cosAngle)
;;   49664..50175: OUT_MASK (`u8[512]`: 1 = accepted / arrived, 0 = rejected)

(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  ;; Exact IEEE-754 fmod(x, y) for finite/non-finite inputs, returning NaN on non-finite or y <= 0.
  (func $fmod (param $x f64) (param $y f64) (result f64)
    (local $sx i32)
    (local $ax f64)
    (local $hx i64)
    (local $hy i64)
    (local $ix i32)
    (local $iy i32)
    (local $mx i64)
    (local $my i64)
    (local $lz i32)
    (local $n i32)
    (local $hz i64)
    (local $mask i64)
    (local $imp i64)

    (if (i32.or
          (i32.eqz (call $isFinite (local.get $x)))
          (i32.or (i32.eqz (call $isFinite (local.get $y))) (f64.le (local.get $y) (f64.const 0.0)))
        )
      (then (return (f64.const nan)))
    )
    (local.set $sx (i64.lt_s (i64.reinterpret_f64 (local.get $x)) (i64.const 0)))
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.eq (local.get $ax) (local.get $y))
      (then (return (select (f64.const -0.0) (f64.const 0.0) (local.get $sx))))
    )
    (local.set $hx (i64.reinterpret_f64 (local.get $ax)))
    (local.set $hy (i64.reinterpret_f64 (local.get $y)))
    (local.set $ix (i32.wrap_i64 (i64.shr_u (local.get $hx) (i64.const 52))))
    (local.set $iy (i32.wrap_i64 (i64.shr_u (local.get $hy) (i64.const 52))))
    (local.set $mask (i64.const 0x000fffffffffffff))
    (local.set $imp (i64.const 0x0010000000000000))
    (if (i32.gt_s (local.get $ix) (i32.const 0))
      (then (local.set $mx (i64.or (i64.and (local.get $hx) (local.get $mask)) (local.get $imp))))
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $hx))) (i32.const 11)))
        (local.set $ix (i32.sub (i32.const 1) (local.get $lz)))
        (local.set $mx (i64.shl (local.get $hx) (i64.extend_i32_u (local.get $lz))))
      )
    )
    (if (i32.gt_s (local.get $iy) (i32.const 0))
      (then (local.set $my (i64.or (i64.and (local.get $hy) (local.get $mask)) (local.get $imp))))
      (else
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $hy))) (i32.const 11)))
        (local.set $iy (i32.sub (i32.const 1) (local.get $lz)))
        (local.set $my (i64.shl (local.get $hy) (i64.extend_i32_u (local.get $lz))))
      )
    )
    (local.set $n (i32.sub (local.get $ix) (local.get $iy)))

    (block $done
      (loop $lp
        (br_if $done (i32.lt_s (local.get $n) (i32.const 0)))
        (local.set $hz (i64.sub (local.get $mx) (local.get $my)))
        (if (i64.ge_s (local.get $hz) (i64.const 0))
          (then
            (if (i64.eqz (local.get $hz))
              (then (return (select (f64.const -0.0) (f64.const 0.0) (local.get $sx))))
            )
            (local.set $mx (local.get $hz))
          )
        )
        (if (i32.gt_s (local.get $n) (i32.const 0))
          (then (local.set $mx (i64.shl (local.get $mx) (i64.const 1))))
        )
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $lp)
      )
    )
    (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $mx))) (i32.const 11)))
    (local.set $mx (i64.shl (local.get $mx) (i64.extend_i32_u (local.get $lz))))
    (local.set $iy (i32.sub (local.get $iy) (local.get $lz)))
    (if (i32.ge_s (local.get $iy) (i32.const 1))
      (then
        (local.set $mx
          (i64.or
            (i64.shl (i64.extend_i32_u (local.get $iy)) (i64.const 52))
            (i64.and (local.get $mx) (local.get $mask))
          )
        )
      )
      (else
        (local.set $n (i32.sub (i32.const 1) (local.get $iy)))
        (local.set $mx
          (if (result i64) (i32.lt_u (local.get $n) (i32.const 53))
            (then (i64.shr_u (local.get $mx) (i64.extend_i32_u (local.get $n))))
            (else (i64.const 0))
          )
        )
      )
    )
    (if (local.get $sx) (then (local.set $mx (i64.or (local.get $mx) (i64.const 0x8000000000000000)))))
    (f64.reinterpret_i64 (local.get $mx))
  )

  ;; Exact deltaPosS(a, b, C) in (-C/2, C/2].
  (func $deltaPosS_core (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $dt f64)
    (local $half f64)
    (local $d f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $dt (call $fmod (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $half (f64.mul (local.get $tiles) (f64.const 0.5)))
    (if (f64.gt (local.get $dt) (local.get $half))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $half)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $fmod
        (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS)))
        (local.get $C)
      )
    )
    (local.set $half (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $half)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (select (f64.const 0.0) (local.get $d) (f64.eq (local.get $d) (f64.const 0.0)))
  )

  ;; Overflow/underflow-safe 3D Euclidean norm.
  (func $hypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $m f64)
    (local $s f64)
    (local $a f64)
    (local $b f64)
    (local $c f64)

    (if (i32.or
          (i32.eqz (call $isFinite (local.get $x)))
          (i32.or (i32.eqz (call $isFinite (local.get $y))) (i32.eqz (call $isFinite (local.get $z))))
        )
      (then (return (f64.const nan)))
    )
    (local.set $m (f64.max (f64.abs (local.get $x)) (f64.max (f64.abs (local.get $y)) (f64.abs (local.get $z)))))
    (if (f64.eq (local.get $m) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $s
      (select (local.get $m) (f64.const 1.0)
        (i32.or (f64.lt (local.get $m) (f64.const 0x1.0p-300)) (f64.gt (local.get $m) (f64.const 0x1.0p+300)))
      )
    )
    (local.set $a (f64.div (local.get $x) (local.get $s)))
    (local.set $b (f64.div (local.get $y) (local.get $s)))
    (local.set $c (f64.div (local.get $z) (local.get $s)))
    (f64.mul
      (local.get $s)
      (f64.sqrt (f64.add (f64.add (f64.mul (local.get $a) (local.get $a)) (f64.mul (local.get $b) (local.get $b))) (f64.mul (local.get $c) (local.get $c))))
    )
  )

  ;; fdlibm kernel_sin / kernel_cos for accurate cos(min(pi, snapRad)) on [0, pi].
  (func $kernel_sin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0x1.111111110f8a6p-7)
          (f64.mul (local.get $z) (f64.add (f64.const -0x1.a01a019c161d5p-13) (f64.mul (local.get $z) (f64.const 0x1.71de357b1fe7dp-19))))
        )
        (f64.mul (f64.mul (local.get $z) (local.get $w)) (f64.add (f64.const -0x1.ae5e68a2b9cebp-26) (f64.mul (local.get $z) (f64.const 0x1.5d93a5acfd57cp-33))))
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.sub (local.get $x) (f64.sub (f64.sub (f64.mul (local.get $z) (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r)))) (local.get $y)) (f64.mul (local.get $v) (f64.const -0x1.5555555555549p-3))))
  )

  (func $kernel_cos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul (local.get $z) (f64.add (f64.const 0x1.555555555554cp-5) (f64.mul (local.get $z) (f64.add (f64.const -0x1.6c16c16c15177p-10) (f64.mul (local.get $z) (f64.const 0x1.a01a019cb1590p-16))))))
        (f64.mul (f64.mul (local.get $w) (local.get $w)) (f64.add (f64.const -0x1.27e4f809c52adp-22) (f64.mul (local.get $z) (f64.add (f64.const 0x1.1ee9ebdb4b1c4p-29) (f64.mul (local.get $z) (f64.const -0x1.8fae9be8838d4p-37))))))
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add (local.get $w) (f64.add (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz)) (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))))
  )

  ;; Exact <= 1-ULP cos(x) for x in [0, pi].
  (func $cos_0_pi (param $x f64) (result f64)
    (local $y0 f64)
    (local $y1 f64)
    (if (f64.le (local.get $x) (f64.const 0x1.921fb54442d18p-1))
      (then (return (call $kernel_cos (local.get $x) (f64.const 0.0))))
    )
    (if (f64.le (local.get $x) (f64.const 0x1.2d97c7f3321d2p+1)) ;; 3*pi/4
      (then
        (local.set $y0 (f64.sub (local.get $x) (f64.const 0x1.921fb54442d18p+0)))
        (local.set $y1 (f64.const -0x1.1a62633145c07p-54))
        (return (f64.neg (call $kernel_sin (local.get $y0) (local.get $y1))))
      )
    )
    (local.set $y0 (f64.sub (local.get $x) (f64.const 0x1.921fb54442d18p+1)))
    (local.set $y1 (f64.const -0x1.1a62633145c07p-53))
    (f64.neg (call $kernel_cos (local.get $y0) (local.get $y1)))
  )

  (func $clamp_count (param $count i32) (result i32)
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512)))
  )

  ;; ---- Exported single-query functions ----

  (func $query_rad_core (param $hitDistM f64) (result f64)
    (local $safe f64)
    (local.set $safe
      (f64.max (f64.const 0.0) (select (local.get $hitDistM) (f64.const 0.0) (call $isFinite (local.get $hitDistM))))
    )
    ;; TAN_SURVEY_SNAP = tan(2 deg) = 0.03492076949174773
    (f64.max (f64.const 250.0) (f64.min (f64.const 2500.0) (f64.add (f64.mul (f64.mul (local.get $safe) (f64.const 0.03492076949174773)) (f64.const 1.5)) (f64.const 140.0))))
  )

  (func (export "surveySnapQueryRadiusM") (param $hitDistM f64) (result f64)
    (call $query_rad_core (local.get $hitDistM))
  )

  (func $within_height_core (param $footH f64) (param $featH f64) (param $sizeM f64) (result i32)
    (local $safeSize f64)
    (local $maxVert f64)
    (if (i32.or (i32.eqz (call $isFinite (local.get $footH))) (i32.eqz (call $isFinite (local.get $featH))))
      (then (return (i32.const 0)))
    )
    (local.set $safeSize
      (select (local.get $sizeM) (f64.const 0.0) (i32.and (call $isFinite (local.get $sizeM)) (f64.gt (local.get $sizeM) (f64.const 0.0))))
    )
    (local.set $maxVert (f64.min (f64.const 25.0) (f64.max (f64.const 8.0) (local.get $safeSize))))
    (f64.le (f64.abs (f64.sub (local.get $footH) (local.get $featH))) (local.get $maxVert))
  )

  (func (export "withinArrivalHeight") (param $footH f64) (param $featH f64) (param $sizeM f64) (result i32)
    (call $within_height_core (local.get $footH) (local.get $featH) (local.get $sizeM))
  )

  ;; ---- Exported batch kernels (<= 512 items) ----

  (func (export "surveySnapQueryRadiusBatch") (param $count i32)
    (local $k i32)
    (local $off i32)
    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (f64.store offset=29184 (local.get $off) (call $query_rad_core (f64.load offset=512 (local.get $off))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  (func (export "withinArrivalHeightBatch") (param $count i32) (param $footH f64) (result i32)
    (local $k i32)
    (local $off i32)
    (local $hits i32)
    (local $ok i32)
    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $k (i32.const 0))
    (local.set $hits (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ok
          (call $within_height_core
            (local.get $footH)
            (f64.load offset=4608 (local.get $off))
            (f64.load offset=8704 (local.get $off))
          )
        )
        (i32.store8 offset=49664 (local.get $k) (local.get $ok))
        (local.set $hits (i32.add (local.get $hits) (local.get $ok)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
    (local.get $hits)
  )

  ;; Projects candidate coordinates into local (ds, du, dh, dist3D) around origin.
  (func (export "projectFeaturesBatch")
    (param $count i32) (param $oTs0 f64) (param $oS f64) (param $oU f64) (param $oH f64) (param $C f64)
    (local $k i32)
    (local $off i32)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)

    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ds
          (call $deltaPosS_core
            (local.get $oTs0) (local.get $oS)
            (f64.load offset=512 (local.get $off)) (f64.load offset=4608 (local.get $off))
            (local.get $C)
          )
        )
        (local.set $du (f64.sub (f64.load offset=8704 (local.get $off)) (local.get $oU)))
        (local.set $dh (f64.sub (f64.load offset=12800 (local.get $off)) (local.get $oH)))
        (f64.store offset=29184 (local.get $off) (local.get $ds))
        (f64.store offset=33280 (local.get $off) (local.get $du))
        (f64.store offset=37376 (local.get $off) (local.get $dh))
        (f64.store offset=41472 (local.get $off) (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  ;; Projects candidates into local ray cone and returns winning candidate index (or -1).
  ;; Also writes ds(OUT0), du(OUT1), dh(OUT2), dist(OUT3), cosAngle(OUT4), and acceptMask(OUT_MASK).
  (func (export "snapFeatureBatch")
    (param $count i32)
    (param $oTs0 f64) (param $oS f64) (param $oU f64) (param $oH f64)
    (param $dir0 f64) (param $dir1 f64) (param $dir2 f64)
    (param $C f64) (param $hasHitLimit i32) (param $hitDistM f64) (param $snapRad f64)
    (result i32)
    (local $dirLen f64)
    (local $dx f64)
    (local $dy f64)
    (local $dz f64)
    (local $cosLimit f64)
    (local $bestIdx i32)
    (local $bestScore f64)
    (local $bestCos f64)
    (local $bestDist f64)
    (local $bestId f64)
    (local $k i32)
    (local $off i32)
    (local $ts0 f64)
    (local $s f64)
    (local $u f64)
    (local $h f64)
    (local $score f64)
    (local $sizeM f64)
    (local $id f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $dist f64)
    (local $cosA f64)
    (local $safeSize f64)
    (local $better i32)

    (local.set $count (call $clamp_count (local.get $count)))
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const -1))))
    (local.set $dirLen (call $hypot3 (local.get $dir0) (local.get $dir1) (local.get $dir2)))
    (if (i32.or
          (i32.or (i32.eqz (call $isFinite (local.get $dirLen))) (f64.le (local.get $dirLen) (f64.const 0.0)))
          (i32.or
            (i32.or (i32.eqz (call $isFinite (local.get $snapRad))) (f64.lt (local.get $snapRad) (f64.const 0.0)))
            (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0.0)))
          )
        )
      (then (return (i32.const -1)))
    )
    (if (i32.or
          (i32.or (i32.eqz (call $isFinite (local.get $oTs0))) (i32.eqz (call $isFinite (local.get $oS))))
          (i32.or (i32.eqz (call $isFinite (local.get $oU))) (i32.eqz (call $isFinite (local.get $oH))))
        )
      (then (return (i32.const -1)))
    )
    (local.set $dx (f64.div (local.get $dir0) (local.get $dirLen)))
    (local.set $dy (f64.div (local.get $dir1) (local.get $dirLen)))
    (local.set $dz (f64.div (local.get $dir2) (local.get $dirLen)))
    (local.set $cosLimit (call $cos_0_pi (f64.min (f64.const 0x1.921fb54442d18p+1) (local.get $snapRad))))

    (local.set $bestIdx (i32.const -1))
    (local.set $bestScore (f64.const -inf))
    (local.set $bestCos (f64.const -inf))
    (local.set $bestDist (f64.const inf))
    (local.set $bestId (f64.const inf))

    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (i32.store8 offset=49664 (local.get $k) (i32.const 0))
        (local.set $ts0 (f64.load offset=512 (local.get $off)))
        (local.set $s (f64.load offset=4608 (local.get $off)))
        (local.set $u (f64.load offset=8704 (local.get $off)))
        (local.set $h (f64.load offset=12800 (local.get $off)))
        (local.set $score (f64.load offset=16896 (local.get $off)))
        (if (i32.and
              (call $isFinite (local.get $score))
              (i32.and
                (i32.and (call $isFinite (local.get $ts0)) (call $isFinite (local.get $s)))
                (i32.and (call $isFinite (local.get $u)) (call $isFinite (local.get $h)))
              )
            )
          (then
            (local.set $ds (call $deltaPosS_core (local.get $oTs0) (local.get $oS) (local.get $ts0) (local.get $s) (local.get $C)))
            (local.set $du (f64.sub (local.get $u) (local.get $oU)))
            (local.set $dh (f64.sub (local.get $h) (local.get $oH)))
            (local.set $dist (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (f64.store offset=29184 (local.get $off) (local.get $ds))
            (f64.store offset=33280 (local.get $off) (local.get $du))
            (f64.store offset=37376 (local.get $off) (local.get $dh))
            (f64.store offset=41472 (local.get $off) (local.get $dist))
            (if (i32.and (call $isFinite (local.get $dist)) (f64.gt (local.get $dist) (f64.const 1.0e-3)))
              (then
                (local.set $sizeM (f64.load offset=20992 (local.get $off)))
                (local.set $safeSize
                  (select (local.get $sizeM) (f64.const 0.0) (i32.and (call $isFinite (local.get $sizeM)) (f64.gt (local.get $sizeM) (f64.const 0.0))))
                )
                (if (i32.or
                      (i32.eqz (local.get $hasHitLimit))
                      (f64.le (local.get $dist) (f64.add (local.get $hitDistM) (f64.max (local.get $safeSize) (f64.const 25.0))))
                    )
                  (then
                    (local.set $cosA
                      (f64.add
                        (f64.add
                          (f64.mul (f64.div (local.get $ds) (local.get $dist)) (local.get $dx))
                          (f64.mul (f64.div (local.get $du) (local.get $dist)) (local.get $dy))
                        )
                        (f64.mul (f64.div (local.get $dh) (local.get $dist)) (local.get $dz))
                      )
                    )
                    (f64.store offset=45568 (local.get $off) (local.get $cosA))
                    (if (f64.ge (local.get $cosA) (local.get $cosLimit))
                      (then
                        (i32.store8 offset=49664 (local.get $k) (i32.const 1))
                        (local.set $id (f64.load offset=25088 (local.get $off)))
                        (local.set $better
                          (i32.or
                            (i32.lt_s (local.get $bestIdx) (i32.const 0))
                            (i32.or
                              (f64.gt (local.get $score) (local.get $bestScore))
                              (i32.and
                                (f64.eq (local.get $score) (local.get $bestScore))
                                (i32.or
                                  (f64.gt (local.get $cosA) (local.get $bestCos))
                                  (i32.and
                                    (f64.eq (local.get $cosA) (local.get $bestCos))
                                    (i32.or
                                      (f64.lt (local.get $dist) (local.get $bestDist))
                                      (i32.and (f64.eq (local.get $dist) (local.get $bestDist)) (f64.lt (local.get $id) (local.get $bestId)))
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                        (if (local.get $better)
                          (then
                            (local.set $bestIdx (local.get $k))
                            (local.set $bestScore (local.get $score))
                            (local.set $bestCos (local.get $cosA))
                            (local.set $bestDist (local.get $dist))
                            (local.set $bestId (local.get $id))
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
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
    (local.get $bestIdx)
  )
)
