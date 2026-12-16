;; Deterministic zero-import float64 WebAssembly math kernel for `@arcward/sim/core`
;; (`packages/sim/src/core/{pos.ts,path.ts,look.ts}`, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page linear memory (`65,536 B`, `0` `memory.grow`),
;; zero host imports, non-trapping trunc_sat, and exact NaN / Inf / -0 / extreme-1e308 parity.
;;
;; Linear memory layout (65,536 bytes):
;;   512..4607   : IN0  (`f64[512]`: ts0 / angle / yaw / keyframe atS)
;;   4608..8703  : IN1  (`f64[512]`: s / pitch / keyframe ts0)
;;   8704..12799 : IN2  (`f64[512]`: dxPx / keyframe s)
;;   12800..16895: IN3  (`f64[512]`: dyPx / keyframe u)
;;   16896..20991: IN4  (`f64[512]`: keyframe h)
;;   20992..25087: IN5  (`f64[512]`: keyframe yaw)
;;   25088..29183: IN6  (`f64[512]`: keyframe pitch)
;;   29184..33279: OUT0 (`f64[512]`: ts0 / angle / yaw; index 0 used for scalar)
;;   33280..37375: OUT1 (`f64[512]`: s / pitch; index 0 used for scalar)
;;   37376..41471: OUT2 (`f64[512]`: u; index 0 used for scalar)
;;   41472..45567: OUT3 (`f64[512]`: h; index 0 used for scalar)
;;   45568..49663: OUT4 (`f64[512]`: yaw; index 0 used for scalar)
;;   49664..53759: OUT5 (`f64[512]`: pitch; index 0 used for scalar)

(module
  (memory (export "mem") 1 1)

  (global $g_ts0 (mut f64) (f64.const 0.0))
  (global $g_s (mut f64) (f64.const 0.0))

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  ;; Exact IEEE-754 fmod(x, y) for finite or non-finite inputs, returning NaN on non-finite/y<=0.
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

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local $w f64)
    (local.set $r (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (return (select (f64.const 0.0) (local.get $w) (f64.ge (local.get $w) (local.get $n))))
      )
    )
    (local.get $r)
  )

  ;; Mirrors packages/sim/src/core/pos.ts:wrapPos + packages/core:normalisePos.
  ;; Sets $g_ts0 / $g_s to exact wrapped values (preserving originals on invalid input).
  (func $wrapPos_core (param $ts0 f64) (param $s f64) (param $C f64)
    (local $tiles f64)
    (local $whole f64)
    (local $carry f64)
    (local $ns f64)
    (local $nts0 f64)

    (global.set $g_ts0 (local.get $ts0))
    (global.set $g_s (local.get $s))
    (if (i32.or
          (i32.or (i32.eqz (call $isFinite (local.get $ts0))) (i32.eqz (call $isFinite (local.get $s))))
          (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0.0)))
        )
      (then (return))
    )
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (if (i32.or (i32.eqz (call $isFinite (local.get $tiles))) (f64.le (local.get $tiles) (f64.const 0.0)))
      (then (return))
    )
    (if (i32.and
          (i32.and (f64.ge (local.get $s) (f64.const 0.0)) (f64.lt (local.get $s) (f64.const 64.0)))
          (i32.and
            (f64.eq (local.get $ts0) (f64.trunc (local.get $ts0)))
            (i32.and (f64.ge (local.get $ts0) (f64.const 0.0)) (f64.lt (local.get $ts0) (local.get $tiles)))
          )
        )
      (then (return))
    )
    (if (f64.ne (local.get $ts0) (f64.trunc (local.get $ts0)))
      (then
        (local.set $whole (f64.floor (local.get $ts0)))
        (local.set $s (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $whole)) (f64.const 64.0))))
        (local.set $ts0 (local.get $whole))
      )
    )
    (local.set $ts0 (call $floorMod (local.get $ts0) (local.get $tiles)))
    (if (i32.and (f64.ge (local.get $s) (f64.const 0.0)) (f64.lt (local.get $s) (f64.const 64.0)))
      (then
        (global.set $g_ts0 (local.get $ts0))
        (global.set $g_s (local.get $s))
        (return)
      )
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $s))) (f64.ge (f64.abs (local.get $s)) (local.get $C)))
      (then (local.set $s (call $floorMod (local.get $s) (local.get $C))))
    )
    (if (i32.eqz (call $isFinite (local.get $s))) (then (return)))
    ;; normalisePos({ ts0, s }, C) tail knowing ts0 is integer in [0, tiles).
    (local.set $carry (f64.floor (f64.div (local.get $s) (f64.const 64.0))))
    (local.set $ns (f64.sub (local.get $s) (f64.mul (local.get $carry) (f64.const 64.0))))
    (if (f64.ge (local.get $ns) (f64.const 64.0))
      (then
        (local.set $ns (f64.const 0.0))
        (local.set $carry (f64.add (local.get $carry) (f64.const 1.0)))
      )
      (else
        (if (f64.lt (local.get $ns) (f64.const 0.0))
          (then (local.set $ns (f64.const 0.0)))
        )
      )
    )
    (local.set $nts0 (call $floorMod (f64.add (local.get $ts0) (local.get $carry)) (local.get $tiles)))
    (local.set $ns (select (f64.const 0.0) (local.get $ns) (f64.eq (local.get $ns) (f64.const 0.0))))
    (if (i32.and (call $isFinite (local.get $nts0)) (call $isFinite (local.get $ns)))
      (then
        (global.set $g_ts0 (local.get $nts0))
        (global.set $g_s (local.get $ns))
      )
    )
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

  ;; Wraps angle into (-pi, pi], returning 0 on non-finite.
  (func $wrapAngle_core (param $a f64) (result f64)
    (local $r f64)
    (if (i32.eqz (call $isFinite (local.get $a))) (then (return (f64.const 0.0))))
    (local.set $r
      (call $fmod
        (f64.add (local.get $a) (f64.const 0x1.921fb54442d18p+1))
        (f64.const 0x1.921fb54442d18p+2)
      )
    )
    (if (f64.le (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (f64.const 0x1.921fb54442d18p+2))))
    )
    (f64.sub (local.get $r) (f64.const 0x1.921fb54442d18p+1))
  )

  (func $clampPitch_core (param $p f64) (param $limit f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $p))) (then (return (f64.const 0.0))))
    (f64.min (local.get $limit) (f64.max (f64.neg (local.get $limit)) (local.get $p)))
  )

  (func $lerpAngle_core (param $a f64) (param $b f64) (param $t f64) (result f64)
    (local $wa f64)
    (local $wb f64)
    (local.set $wa (call $wrapAngle_core (local.get $a)))
    (local.set $wb (call $wrapAngle_core (local.get $b)))
    (call $wrapAngle_core
      (f64.add
        (local.get $wa)
        (f64.mul (call $wrapAngle_core (f64.sub (local.get $wb) (local.get $wa))) (local.get $t))
      )
    )
  )

  (func $lerpFinite_core (param $a f64) (param $b f64) (param $f f64) (result f64)
    (local $v f64)
    (local.set $v
      (f64.add
        (f64.mul (local.get $a) (f64.sub (f64.const 1.0) (local.get $f)))
        (f64.mul (local.get $b) (local.get $f))
      )
    )
    (if (call $isFinite (local.get $v)) (then (return (local.get $v))))
    (select (local.get $a) (local.get $b) (f64.lt (local.get $f) (f64.const 0.5)))
  )

  ;; Evaluates interpolated path pose between keyframes a and b at time t, writing OUT0..OUT5[off/8].
  (func $eval_segment_core
    (param $t f64)
    (param $aAtS f64) (param $aTs0 f64) (param $aS f64) (param $aU f64) (param $aH f64) (param $aYaw f64) (param $aPitch f64)
    (param $bAtS f64) (param $bTs0 f64) (param $bS f64) (param $bU f64) (param $bH f64) (param $bYaw f64) (param $bPitch f64)
    (param $C f64) (param $pitchLimit f64) (param $off i32)
    (local $f f64)
    (local $span f64)
    (local $ratio f64)
    (local $ds f64)

    (local.set $f (f64.const 1.0))
    (if (f64.gt (local.get $bAtS) (local.get $aAtS))
      (then
        (local.set $span (f64.sub (local.get $bAtS) (local.get $aAtS)))
        (local.set $ratio
          (if (result f64) (call $isFinite (local.get $span))
            (then (f64.div (f64.sub (local.get $t) (local.get $aAtS)) (local.get $span)))
            (else
              (f64.div
                (f64.sub (f64.mul (local.get $t) (f64.const 0.5)) (f64.mul (local.get $aAtS) (f64.const 0.5)))
                (f64.sub (f64.mul (local.get $bAtS) (f64.const 0.5)) (f64.mul (local.get $aAtS) (f64.const 0.5)))
              )
            )
          )
        )
        (local.set $f
          (if (result f64) (call $isFinite (local.get $ratio))
            (then (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (local.get $ratio))))
            (else (select (f64.const 0.0) (f64.const 1.0) (f64.le (local.get $t) (local.get $aAtS))))
          )
        )
      )
    )
    (call $wrapPos_core (local.get $aTs0) (local.get $aS) (local.get $C))
    (local.set $ds (f64.mul (call $deltaPosS_core (local.get $aTs0) (local.get $aS) (local.get $bTs0) (local.get $bS) (local.get $C)) (local.get $f)))
    (if (i32.eqz (call $isFinite (local.get $ds))) (then (local.set $ds (f64.const 0.0))))
    (call $wrapPos_core (global.get $g_ts0) (f64.add (global.get $g_s) (local.get $ds)) (local.get $C))
    (f64.store offset=29184 (local.get $off) (global.get $g_ts0))
    (f64.store offset=33280 (local.get $off) (global.get $g_s))
    (f64.store offset=37376 (local.get $off) (call $lerpFinite_core (local.get $aU) (local.get $bU) (local.get $f)))
    (f64.store offset=41472 (local.get $off) (call $lerpFinite_core (local.get $aH) (local.get $bH) (local.get $f)))
    (f64.store offset=45568 (local.get $off) (call $lerpAngle_core (local.get $aYaw) (local.get $bYaw) (local.get $f)))
    (f64.store offset=49664 (local.get $off)
      (call $clampPitch_core (call $lerpFinite_core (local.get $aPitch) (local.get $bPitch) (local.get $f)) (local.get $pitchLimit))
    )
  )

  (func $clamp_count (param $count i32) (result i32)
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512)))
  )

  ;; ---- Exported single-query functions ----

  (func (export "wrapPos") (param $ts0 f64) (param $s f64) (param $C f64)
    (call $wrapPos_core (local.get $ts0) (local.get $s) (local.get $C))
    (f64.store offset=29184 (i32.const 0) (global.get $g_ts0))
    (f64.store offset=33280 (i32.const 0) (global.get $g_s))
  )

  (func (export "deltaPosS") (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64) (result f64)
    (call $deltaPosS_core (local.get $aTs0) (local.get $aS) (local.get $bTs0) (local.get $bS) (local.get $C))
  )

  (func (export "wrapAngle") (param $a f64) (result f64)
    (call $wrapAngle_core (local.get $a))
  )

  (func (export "clampPitch") (param $p f64) (param $limit f64) (result f64)
    (call $clampPitch_core (local.get $p) (local.get $limit))
  )

  (func (export "evalPathSegment")
    (param $t f64)
    (param $aAtS f64) (param $aTs0 f64) (param $aS f64) (param $aU f64) (param $aH f64) (param $aYaw f64) (param $aPitch f64)
    (param $bAtS f64) (param $bTs0 f64) (param $bS f64) (param $bU f64) (param $bH f64) (param $bYaw f64) (param $bPitch f64)
    (param $C f64) (param $pitchLimit f64)
    (call $eval_segment_core
      (local.get $t)
      (local.get $aAtS) (local.get $aTs0) (local.get $aS) (local.get $aU) (local.get $aH) (local.get $aYaw) (local.get $aPitch)
      (local.get $bAtS) (local.get $bTs0) (local.get $bS) (local.get $bU) (local.get $bH) (local.get $bYaw) (local.get $bPitch)
      (local.get $C) (local.get $pitchLimit) (i32.const 0)
    )
  )

  ;; ---- Exported batch kernels (<= 512 items) ----

  (func (export "wrapPosBatch") (param $count i32) (param $C f64)
    (local $k i32)
    (local $off i32)
    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (call $wrapPos_core
          (f64.load offset=512 (local.get $off))
          (f64.load offset=4608 (local.get $off))
          (local.get $C)
        )
        (f64.store offset=29184 (local.get $off) (global.get $g_ts0))
        (f64.store offset=33280 (local.get $off) (global.get $g_s))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  (func (export "wrapAngleBatch") (param $count i32)
    (local $k i32)
    (local $off i32)
    (local $va v128)
    (local $vap v128)
    (local $vPi v128)
    (local $vTau v128)
    (local $vZero v128)
    (local $mNorm v128)
    (local $mNeg v128)
    (local $mPos v128)
    (local $res v128)
    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $vPi (f64x2.splat (f64.const 0x1.921fb54442d18p+1)))
    (local.set $vTau (f64x2.splat (f64.const 0x1.921fb54442d18p+2)))
    (local.set $vZero (f64x2.splat (f64.const 0.0)))
    (local.set $k (i32.const 0))

    ;; 2-wide f64x2 bit-exact SIMD path for finite angles yielding ap in (-tau, 0) u (0, tau) u (tau, 2*tau)
    (block $done_simd
      (loop $simd
        (br_if $done_simd (i32.gt_s (i32.add (local.get $k) (i32.const 2)) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (local.set $va (v128.load offset=512 (local.get $off)))
        (local.set $vap (f64x2.add (local.get $va) (local.get $vPi)))
        (local.set $mNorm (v128.and (f64x2.gt (local.get $vap) (local.get $vZero)) (f64x2.lt (local.get $vap) (local.get $vTau))))
        (local.set $mNeg (v128.and (f64x2.gt (local.get $vap) (f64x2.neg (local.get $vTau))) (f64x2.lt (local.get $vap) (local.get $vZero))))
        (local.set $mPos (v128.and (f64x2.gt (local.get $vap) (local.get $vTau)) (f64x2.lt (local.get $vap) (f64x2.add (local.get $vTau) (local.get $vTau)))))
        (if (i64x2.all_true (v128.or (local.get $mNorm) (v128.or (local.get $mNeg) (local.get $mPos))))
          (then
            (local.set $res
              (v128.bitselect
                (local.get $vap)
                (v128.bitselect
                  (f64x2.add (local.get $vap) (local.get $vTau))
                  (f64x2.sub (local.get $vap) (local.get $vTau))
                  (local.get $mNeg))
                (local.get $mNorm)))
            (v128.store offset=29184 (local.get $off) (f64x2.sub (local.get $res) (local.get $vPi))))
          (else
            (f64.store offset=29184 (local.get $off) (call $wrapAngle_core (f64x2.extract_lane 0 (local.get $va))))
            (f64.store offset=29192 (local.get $off) (call $wrapAngle_core (f64x2.extract_lane 1 (local.get $va))))))
        (local.set $k (i32.add (local.get $k) (i32.const 2)))
        (br $simd)
      )
    )

    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (f64.store offset=29184 (local.get $off) (call $wrapAngle_core (f64.load offset=512 (local.get $off))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  ;; Integrates applyLook deltas across `count` (dxPx, dyPx) pairs into (OUT0=yaw, OUT1=pitch) starting from (yaw0, pitch0).
  (func (export "integrateLookBatch") (param $count i32) (param $yaw0 f64) (param $pitch0 f64) (param $radPerPx f64) (param $pitchLimit f64)
    (local $k i32)
    (local $off i32)
    (local $dx f64)
    (local $dy f64)
    (local $y f64)
    (local $p f64)

    (local.set $count (call $clamp_count (local.get $count)))
    (local.set $y (local.get $yaw0))
    (local.set $p (local.get $pitch0))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $count)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (local.set $dx (f64.load offset=8704 (local.get $off)))
        (local.set $dy (f64.load offset=12800 (local.get $off)))
        (if (call $isFinite (local.get $dx))
          (then
            (local.set $y
              (call $wrapAngle_core
                (f64.add
                  (select (local.get $y) (f64.const 0.0) (call $isFinite (local.get $y)))
                  (f64.mul (local.get $dx) (local.get $radPerPx))
                )
              )
            )
          )
        )
        (if (call $isFinite (local.get $dy))
          (then
            (local.set $p
              (call $clampPitch_core
                (f64.sub
                  (select (local.get $p) (f64.const 0.0) (call $isFinite (local.get $p)))
                  (f64.mul (local.get $dy) (local.get $radPerPx))
                )
                (local.get $pitchLimit)
              )
            )
          )
        )
        (f64.store offset=29184 (local.get $off) (local.get $y))
        (f64.store offset=33280 (local.get $off) (local.get $p))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  ;; Evaluates `stepCount` trajectory ticks starting at `tStart` with step `dtS` against `kfCount` sorted keyframes loaded in IN0..IN6.
  (func (export "evalPathTrajectoryBatch")
    (param $kfCount i32) (param $tStart f64) (param $dtS f64) (param $stepCount i32) (param $C f64) (param $pitchLimit f64)
    (local $k i32)
    (local $i i32)
    (local $j i32)
    (local $aOff i32)
    (local $bOff i32)
    (local $outOff i32)
    (local $t f64)

    (local.set $kfCount (call $clamp_count (local.get $kfCount)))
    (local.set $stepCount (call $clamp_count (local.get $stepCount)))
    (if (i32.or (i32.le_s (local.get $kfCount) (i32.const 0)) (i32.le_s (local.get $stepCount) (i32.const 0)))
      (then (return))
    )
    (local.set $i (i32.const 0))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $stepCount)))
        (local.set $t (f64.add (local.get $tStart) (f64.mul (f64.convert_i32_s (local.get $k)) (local.get $dtS))))
        (block $seekDone
          (loop $seek
            (br_if $seekDone (i32.ge_s (local.get $i) (i32.sub (local.get $kfCount) (i32.const 1))))
            (local.set $bOff (i32.shl (i32.add (local.get $i) (i32.const 1)) (i32.const 3)))
            (br_if $seekDone (f64.gt (f64.load offset=512 (local.get $bOff)) (local.get $t)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $seek)
          )
        )
        (local.set $j (i32.add (local.get $i) (i32.const 1)))
        (if (i32.ge_s (local.get $j) (local.get $kfCount))
          (then (local.set $j (i32.sub (local.get $kfCount) (i32.const 1))))
        )
        (local.set $aOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $bOff (i32.shl (local.get $j) (i32.const 3)))
        (local.set $outOff (i32.shl (local.get $k) (i32.const 3)))
        (call $eval_segment_core
          (local.get $t)
          (f64.load offset=512 (local.get $aOff))
          (f64.load offset=4608 (local.get $aOff))
          (f64.load offset=8704 (local.get $aOff))
          (f64.load offset=12800 (local.get $aOff))
          (f64.load offset=16896 (local.get $aOff))
          (f64.load offset=20992 (local.get $aOff))
          (f64.load offset=25088 (local.get $aOff))
          (f64.load offset=512 (local.get $bOff))
          (f64.load offset=4608 (local.get $bOff))
          (f64.load offset=8704 (local.get $bOff))
          (f64.load offset=12800 (local.get $bOff))
          (f64.load offset=16896 (local.get $bOff))
          (f64.load offset=20992 (local.get $bOff))
          (f64.load offset=25088 (local.get $bOff))
          (local.get $C)
          (local.get $pitchLimit)
          (local.get $outOff)
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )
)
