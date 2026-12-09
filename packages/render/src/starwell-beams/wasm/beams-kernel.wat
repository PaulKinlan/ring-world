;; Hand-written WAT kernel for @arcward/render Starwell optical beam coordinate packing
;; (`?flags=starwell-beams`, Refs #736).
;;
;; Strictly <= 4,096 bytes, zero external imports, fixed 1-page (65,536 B) static linear
;; memory (0 memory.grow) so `new WebAssembly.Module` compiles synchronously everywhere.
;;
;; Static Memory Layout (65,536 bytes):
;;   0..111      : frameIn (14 x f64):
;;                   0:viewTs0, 8:viewS, 16:viewU, 24:circM, 32:timeS, 40:reducedMotion,
;;                   48:camRightX, 56:camRightY, 64:camRightZ,
;;                   72:camUpX, 80:camUpY, 88:camUpZ, 96:skyLight, 104:airDensity
;;   128..175    : uniformOut (12 x f32 = 48 B)
;;   256..41215  : beamsIn  (1..512 items x 10 f64 = 80 B/item):
;;                   0:ts0, 8:s, 16:u, 24:h, 32:radiusM, 40:heightM, 48:intensity,
;;                   56:kindId, 64:phaseOffset, 72:flags (bit0=validPos, bit1=hasPhase)
;;   41216..57599: storageOut (1..512 items x 8 f32 = 32 B/item)
(module
  (memory (export "mem") 1 1)

  (func $fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  ;; Matches `cleanFinite(value, fallback)` in beams.ts (normalizes -0 to +0).
  (func $cleanFinite (param $v f64) (param $fb f64) (result f64)
    (if (i32.eqz (call $fin (local.get $v))) (then (return (local.get $fb))))
    (select (f64.const 0) (local.get $v) (f64.eq (local.get $v) (f64.const 0)))
  )

  ;; Matches `clamp(value, lo, hi)` in beams.ts (non-finite -> lo; normalizes -0 to +0).
  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (local $c f64)
    (if (i32.eqz (call $fin (local.get $v))) (then (return (local.get $lo))))
    (local.set $c (f64.min (f64.max (local.get $v) (local.get $lo)) (local.get $hi)))
    (select (f64.const 0) (local.get $c) (f64.eq (local.get $c) (f64.const 0)))
  )

  ;; Bit-exact IEEE-754 fmod(x, y) (JavaScript `x % y`), handling subnormals, -0, NaN, and Infinity.
  (func $frem (param $x f64) (param $y f64) (result f64)
    (local $ux i64) (local $uy i64) (local $sx i64)
    (local $ex i64) (local $ey i64) (local $mx i64) (local $my i64)
    (local $sh i64) (local $n i64)
    (if (i32.or (i32.eqz (call $fin (local.get $x))) (i32.or (i32.eqz (call $fin (local.get $y))) (f64.eq (local.get $y) (f64.const 0))))
      (then (return (f64.const nan)))
    )
    (local.set $ux (i64.reinterpret_f64 (local.get $x)))
    (local.set $sx (i64.and (local.get $ux) (i64.const 0x8000000000000000)))
    (local.set $ux (i64.and (local.get $ux) (i64.const 0x7fffffffffffffff)))
    (local.set $uy (i64.and (i64.reinterpret_f64 (local.get $y)) (i64.const 0x7fffffffffffffff)))
    (if (i32.or (i64.eqz (local.get $ux)) (i64.eq (local.get $ux) (local.get $uy)))
      (then (return (f64.reinterpret_i64 (local.get $sx))))
    )
    (if (i64.lt_u (local.get $ux) (local.get $uy))
      (then (return (local.get $x)))
    )
    ;; Extract normalized (ex, mx) with bit 52 set.
    (local.set $ex (i64.shr_u (local.get $ux) (i64.const 52)))
    (if (i64.eqz (local.get $ex))
      (then
        (local.set $sh (i64.sub (i64.clz (local.get $ux)) (i64.const 11)))
        (local.set $mx (i64.shl (local.get $ux) (local.get $sh)))
        (local.set $ex (i64.sub (i64.const 1) (local.get $sh)))
      )
      (else
        (local.set $mx (i64.or (i64.and (local.get $ux) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
      )
    )
    ;; Extract normalized (ey, my) with bit 52 set.
    (local.set $ey (i64.shr_u (local.get $uy) (i64.const 52)))
    (if (i64.eqz (local.get $ey))
      (then
        (local.set $sh (i64.sub (i64.clz (local.get $uy)) (i64.const 11)))
        (local.set $my (i64.shl (local.get $uy) (local.get $sh)))
        (local.set $ey (i64.sub (i64.const 1) (local.get $sh)))
      )
      (else
        (local.set $my (i64.or (i64.and (local.get $uy) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
      )
    )
    ;; Restoring binary long division: invariant 0 <= mx < 2 * my.
    (local.set $n (i64.sub (local.get $ex) (local.get $ey)))
    (loop $div
      (if (i64.gt_s (local.get $n) (i64.const 0))
        (then
          (if (i64.ge_u (local.get $mx) (local.get $my))
            (then (local.set $mx (i64.sub (local.get $mx) (local.get $my))))
          )
          (local.set $mx (i64.shl (local.get $mx) (i64.const 1)))
          (local.set $n (i64.sub (local.get $n) (i64.const 1)))
          (br $div)
        )
      )
    )
    (if (i64.ge_u (local.get $mx) (local.get $my))
      (then (local.set $mx (i64.sub (local.get $mx) (local.get $my))))
    )
    (if (i64.eqz (local.get $mx))
      (then (return (f64.reinterpret_i64 (local.get $sx))))
    )
    ;; Renormalize remainder into normal or subnormal f64.
    (local.set $sh (i64.sub (i64.clz (local.get $mx)) (i64.const 11)))
    (local.set $mx (i64.shl (local.get $mx) (local.get $sh)))
    (local.set $ey (i64.sub (local.get $ey) (local.get $sh)))
    (if (i64.gt_s (local.get $ey) (i64.const 0))
      (then
        (return
          (f64.reinterpret_i64
            (i64.or (local.get $sx)
              (i64.or (i64.shl (local.get $ey) (i64.const 52))
                (i64.and (local.get $mx) (i64.const 0x000fffffffffffff))))
          )
        )
      )
    )
    (f64.reinterpret_i64 (i64.or (local.get $sx) (i64.shr_u (local.get $mx) (i64.sub (i64.const 1) (local.get $ey)))))
  )

  ;; Bit-exact mirror of `@arcward/core`'s `deltaPosS(a, b, circumferenceM)` for positive finite circM.
  (func $deltaPosS (export "deltaPosS")
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $circ f64) (result f64)
    (local $tiles f64) (local $halfT f64) (local $dt f64) (local $halfC f64) (local $d f64)
    (if (i32.or (i32.eqz (call $fin (local.get $circ))) (f64.le (local.get $circ) (f64.const 0)))
      (then (return (f64.const nan)))
    )
    (local.set $tiles (f64.div (local.get $circ) (f64.const 64)))
    (local.set $halfT (f64.div (local.get $tiles) (f64.const 2)))
    (local.set $dt (call $frem (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $halfC (f64.div (local.get $circ) (f64.const 2)))
    (local.set $d (call $frem (f64.add (f64.mul (local.get $dt) (f64.const 64)) (f64.sub (local.get $bS) (local.get $aS))) (local.get $circ)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circ))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $circ))))
        )
      )
    )
    (select (f64.const 0) (local.get $d) (f64.eq (local.get $d) (f64.const 0)))
  )

  ;; Matches `writeNormalizedVec` in beams.ts (exact len2 = x*x+y*y+z*z > 1e-8 guard & cleanFinite).
  (func $writeNormVec
    (param $x f64) (param $y f64) (param $z f64)
    (param $fx f64) (param $fy f64) (param $fz f64)
    (param $wVal f64) (param $outPtr i32)
    (local $len2 f64) (local $inv f64)
    (local.set $len2 (f64.add (f64.add (f64.mul (local.get $x) (local.get $x)) (f64.mul (local.get $y) (local.get $y))) (f64.mul (local.get $z) (local.get $z))))
    (if (i32.and (call $fin (local.get $len2)) (f64.gt (local.get $len2) (f64.const 1e-8)))
      (then
        (local.set $inv (f64.div (f64.const 1) (f64.sqrt (local.get $len2))))
        (f32.store (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (f64.mul (local.get $x) (local.get $inv)) (local.get $fx))))
        (f32.store offset=4 (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (f64.mul (local.get $y) (local.get $inv)) (local.get $fy))))
        (f32.store offset=8 (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (f64.mul (local.get $z) (local.get $inv)) (local.get $fz))))
      )
      (else
        (f32.store (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (local.get $fx) (local.get $fx))))
        (f32.store offset=4 (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (local.get $fy) (local.get $fy))))
        (f32.store offset=8 (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (local.get $fz) (local.get $fz))))
      )
    )
    (f32.store offset=12 (local.get $outPtr) (f32.demote_f64 (call $cleanFinite (local.get $wVal) (f64.const 0))))
  )

  ;; Packs up to `maxOut` (<= 512) beams from `beamsIn[0..inputCount-1]` into `storageOut`
  ;; and optionally writes `uniformOut[0..11]` when `writeUniforms != 0`.
  ;; Returns packed count (>= 0), or -1 on vacuum / invalid circumference / empty input early-exit.
  (func (export "packBeams")
    (param $inputCount i32) (param $maxOut i32) (param $indexOffset i32) (param $writeUniforms i32) (result i32)
    (local $viewTs0 f64) (local $viewS f64) (local $safeViewU f64) (local $circM f64)
    (local $safeAir f64) (local $safeTime f64) (local $safeSky f64) (local $rm i32) (local $pulseHz f64)
    (local $i i32) (local $count i32) (local $ip i32) (local $op i32)
    (local $rawFlags f64) (local $flags i32)
    (local $ds f64) (local $intensity f64) (local $rawPhase f64)

    (local.set $circM (f64.load (i32.const 24)))
    (local.set $safeAir (call $clamp (f64.load (i32.const 104)) (f64.const 0) (f64.const 2)))
    (if
      (i32.or
        (i32.or (i32.le_s (local.get $inputCount) (i32.const 0)) (i32.le_s (local.get $maxOut) (i32.const 0)))
        (i32.or
          (i32.or (i32.eqz (call $fin (local.get $circM))) (f64.le (local.get $circM) (f64.const 0)))
          (f64.le (local.get $safeAir) (f64.const 0.005))
        )
      )
      (then
        (if (local.get $writeUniforms) (then (f32.store (i32.const 128) (f32.const 0))))
        (return (i32.const -1))
      )
    )

    (if (i32.gt_s (local.get $inputCount) (i32.const 512)) (then (local.set $inputCount (i32.const 512))))
    (if (i32.gt_s (local.get $maxOut) (i32.const 512)) (then (local.set $maxOut (i32.const 512))))

    (local.set $viewTs0 (f64.load (i32.const 0)))
    (local.set $viewS (f64.load (i32.const 8)))
    (local.set $safeViewU (call $cleanFinite (f64.load (i32.const 16)) (f64.const 0)))

    (loop $lp
      (if (i32.and (i32.lt_s (local.get $i) (local.get $inputCount)) (i32.lt_s (local.get $count) (local.get $maxOut)))
        (then
          (local.set $ip (i32.add (i32.const 256) (i32.mul (local.get $i) (i32.const 80))))
          (local.set $rawFlags (f64.load offset=72 (local.get $ip)))
          (if (i32.and (call $fin (local.get $rawFlags)) (i32.and (f64.ge (local.get $rawFlags) (f64.const 0)) (f64.le (local.get $rawFlags) (f64.const 3))))
            (then (local.set $flags (i32.trunc_f64_s (local.get $rawFlags))))
            (else (local.set $flags (i32.const 0)))
          )
          (if (i32.and (local.get $flags) (i32.const 1))
            (then
              (local.set $ds
                (call $deltaPosS
                  (local.get $viewTs0) (local.get $viewS)
                  (f64.load (local.get $ip)) (f64.load offset=8 (local.get $ip))
                  (local.get $circM)
                )
              )
              (local.set $intensity (call $clamp (call $cleanFinite (f64.load offset=48 (local.get $ip)) (f64.const 0.8)) (f64.const 0) (f64.const 1.5)))
              (if (i32.and (call $fin (local.get $ds)) (f64.gt (local.get $intensity) (f64.const 0.02)))
                (then
                  (local.set $op (i32.add (i32.const 41216) (i32.shl (local.get $count) (i32.const 5))))
                  (f32.store (local.get $op) (f32.demote_f64 (call $cleanFinite (local.get $ds) (f64.const 0))))
                  (f32.store offset=4 (local.get $op) (f32.demote_f64 (call $cleanFinite (f64.sub (f64.load offset=16 (local.get $ip)) (local.get $safeViewU)) (f64.const 0))))
                  (f32.store offset=8 (local.get $op) (f32.demote_f64 (call $clamp (call $cleanFinite (f64.load offset=24 (local.get $ip)) (f64.const 0)) (f64.const -5000) (f64.const 12000))))
                  (f32.store offset=12 (local.get $op) (f32.demote_f64 (call $clamp (call $cleanFinite (f64.load offset=32 (local.get $ip)) (f64.const 18)) (f64.const 4) (f64.const 240))))
                  (f32.store offset=16 (local.get $op) (f32.demote_f64 (call $clamp (call $cleanFinite (f64.load offset=40 (local.get $ip)) (f64.const 420)) (f64.const 20) (f64.const 4500))))
                  (f32.store offset=20 (local.get $op) (f32.demote_f64 (local.get $intensity)))
                  (f32.store offset=24 (local.get $op) (f32.demote_f64 (call $cleanFinite (f64.load offset=56 (local.get $ip)) (f64.const 0))))
                  (local.set $rawPhase
                    (select
                      (f64.load offset=64 (local.get $ip))
                      (f64.mul (f64.convert_i32_s (i32.add (local.get $indexOffset) (local.get $i))) (f64.const 0.17))
                      (i32.and (local.get $flags) (i32.const 2))
                    )
                  )
                  (f32.store offset=28 (local.get $op) (f32.demote_f64 (call $clamp (call $cleanFinite (local.get $rawPhase) (f64.const 0)) (f64.const 0) (f64.const 1))))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )

    (if (local.get $writeUniforms)
      (then
        (local.set $safeTime (call $cleanFinite (f64.load (i32.const 32)) (f64.const 0)))
        (local.set $safeSky (call $clamp (f64.load (i32.const 96)) (f64.const 0) (f64.const 1.5)))
        (local.set $rm (f64.ne (f64.load (i32.const 40)) (f64.const 0)))
        (local.set $pulseHz (select (f64.const 0) (f64.const 0.22) (local.get $rm)))
        (f32.store (i32.const 128) (f32.convert_i32_s (local.get $count)))
        (f32.store (i32.const 132) (f32.demote_f64 (local.get $safeTime)))
        (f32.store (i32.const 136) (select (f32.const 1) (f32.const 0) (local.get $rm)))
        (f32.store (i32.const 140) (f32.demote_f64 (local.get $pulseHz)))
        (call $writeNormVec
          (f64.load (i32.const 48)) (f64.load (i32.const 56)) (f64.load (i32.const 64))
          (f64.const 1) (f64.const 0) (f64.const 0)
          (local.get $safeSky) (i32.const 144)
        )
        (call $writeNormVec
          (f64.load (i32.const 72)) (f64.load (i32.const 80)) (f64.load (i32.const 88))
          (f64.const 0) (f64.const 0) (f64.const 1)
          (local.get $safeAir) (i32.const 160)
        )
      )
    )
    (local.get $count)
  )
)
