;; Zero-import <= 4,096 B WAT/WASM kernel for @arcward/render `valley-mist`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, static memory only, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..191    paramsF64[24] : [camAbsS, camU, camH, animTimeS, mistStrength, sx, sy, sz,
;;                              sunVis, starR, starG, starB, warmth, tintR, tintG, tintB,
;;                              skyLight, windS, windU, radiusM, ceilingM, invScaleH, maxAlpha, reducedMotion]
;;   256..351  outF32[24]    : 6 x vec4<f32> (96 B packed GPU uniform block)

(module
  (memory (export "mem") 1 1)

  (func $is_finite (param $v f64) (result i32)
    (i32.and
      (f64.eq (local.get $v) (local.get $v))
      (f64.ne (f64.abs (local.get $v)) (f64.const inf)))
  )

  (func $finite_or (param $v f64) (param $fallback f64) (result f64)
    (select (local.get $v) (local.get $fallback) (call $is_finite (local.get $v)))
  )

  (func $zero_norm (param $v f64) (result f64)
    (select (f64.const 0.0) (local.get $v) (f64.eq (local.get $v) (f64.const 0.0)))
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (i32.eqz (call $is_finite (local.get $v))) (then (return (f64.const 0.0))))
    (if (f64.le (local.get $v) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.ge (local.get $v) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (local.get $v)
  )

  (func $clamp_range (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.le (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.ge (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $v)
  )

  (func $smoothstep (param $lo f64) (param $hi f64) (param $x f64) (result f64)
    (local $t f64)
    (if (i32.or
          (i32.eqz (call $is_finite (local.get $lo)))
          (i32.or
            (i32.eqz (call $is_finite (local.get $hi)))
            (i32.eqz (call $is_finite (local.get $x)))))
      (then (return (f64.const 0.0)))
    )
    (if (i32.eqz (f64.gt (local.get $hi) (local.get $lo)))
      (then (return (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $hi)))))
    )
    (local.set $t (call $clamp01 (f64.div (f64.sub (local.get $x) (local.get $lo)) (f64.sub (local.get $hi) (local.get $lo)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Exact IEEE-754 f64 floorMod(a, n) matching JS (a % n) to 0 ULP even at a = 1e305.
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $absA f64) (local $bitsA i64) (local $bitsN i64)
    (local $expA i32) (local $expN i32) (local $manA i64) (local $manN i64)
    (local $diff i32) (local $lz i32) (local $shift i32) (local $expOut i32) (local $r f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $absA (f64.abs (local.get $a)))
    (if (f64.lt (local.get $absA) (local.get $n))
      (then
        (if (f64.gt (local.get $a) (f64.const 0.0)) (then (return (local.get $absA))))
        (local.set $r (f64.sub (local.get $n) (local.get $absA)))
        (return (select (f64.const 0.0) (local.get $r) (f64.ge (local.get $r) (local.get $n))))
      )
    )
    (local.set $bitsA (i64.reinterpret_f64 (local.get $absA)))
    (local.set $bitsN (i64.reinterpret_f64 (local.get $n)))
    (local.set $expA (i32.wrap_i64 (i64.shr_u (local.get $bitsA) (i64.const 52))))
    (local.set $expN (i32.wrap_i64 (i64.shr_u (local.get $bitsN) (i64.const 52))))
    (if (i32.le_s (local.get $expN) (i32.const 0))
      (then
        (local.set $r (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n))))
        (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $n)))))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
        (return (call $zero_norm (local.get $r)))
      )
    )
    (local.set $manA (i64.or (i64.and (local.get $bitsA) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
    (local.set $manN (i64.or (i64.and (local.get $bitsN) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
    (local.set $diff (i32.sub (local.get $expA) (local.get $expN)))
    (block $modDone
      (loop $modLoop
        (if (i64.ge_u (local.get $manA) (local.get $manN))
          (then (local.set $manA (i64.sub (local.get $manA) (local.get $manN))))
        )
        (br_if $modDone (i32.le_s (local.get $diff) (i32.const 0)))
        (local.set $manA (i64.shl (local.get $manA) (i64.const 1)))
        (local.set $diff (i32.sub (local.get $diff) (i32.const 1)))
        (br $modLoop)
      )
    )
    (if (i64.eqz (local.get $manA)) (then (return (f64.const 0.0))))
    (local.set $lz (i32.wrap_i64 (i64.clz (local.get $manA))))
    (local.set $shift (i32.sub (local.get $lz) (i32.const 11)))
    (local.set $expOut (i32.sub (local.get $expN) (local.get $shift)))
    (if (i32.gt_s (local.get $expOut) (i32.const 0))
      (then
        (local.set $manA (i64.shl (local.get $manA) (i64.extend_i32_s (local.get $shift))))
        (local.set $r
          (f64.reinterpret_i64
            (i64.or
              (i64.shl (i64.extend_i32_u (local.get $expOut)) (i64.const 52))
              (i64.and (local.get $manA) (i64.const 0x000fffffffffffff)))))
      )
      (else
        ;; Subnormal remainder: shift manA right by (1 - expN) -> IEEE subnormal (exp=0).
        (local.set $shift (i32.sub (i32.const 1) (local.get $expN)))
        (local.set $r
          (select
            (f64.const 0.0)
            (f64.reinterpret_i64 (i64.shr_u (local.get $manA) (i64.extend_i32_u (local.get $shift))))
            (i32.ge_s (local.get $shift) (i32.const 53))))
      )
    )
    (if (f64.lt (local.get $a) (f64.const 0.0))
      (then
        (local.set $r (f64.sub (local.get $n) (local.get $r)))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
      )
    )
    (local.get $r)
  )

  (func (export "wrapMistAbsS") (param $ts0 f64) (param $s f64) (param $circ f64) (param $tileBaseM f64) (result f64)
    (local $tileRem f64) (local $ts0Mod f64) (local $prod f64)
    (local $baseS f64) (local $acc f64) (local $a f64) (local $b f64)
    (local $wrapped f64)
    (if (i32.eqz (call $is_finite (local.get $circ))) (then (return (f64.const 0.0))))
    (if (f64.le (local.get $circ) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (i32.eqz (call $is_finite (local.get $ts0))) (then (return (f64.const 0.0))))
    (if (i32.eqz (call $is_finite (local.get $s))) (then (return (f64.const 0.0))))

    (local.set $tileRem (call $floor_mod (local.get $tileBaseM) (local.get $circ)))
    (local.set $ts0Mod (call $floor_mod (local.get $ts0) (local.get $circ)))
    (local.set $prod (f64.mul (local.get $ts0Mod) (local.get $tileRem)))
    (if (call $is_finite (local.get $prod))
      (then
        (local.set $baseS (call $floor_mod (local.get $prod) (local.get $circ)))
      )
      (else
        (local.set $acc (f64.const 0.0))
        (local.set $a (local.get $ts0Mod))
        (local.set $b (local.get $tileBaseM))
        (block $mulDone
          (loop $mulLoop
            (br_if $mulDone (f64.lt (local.get $b) (f64.const 1.0)))
            (if (f64.ge (f64.sub (local.get $b) (f64.mul (f64.floor (f64.mul (local.get $b) (f64.const 0.5))) (f64.const 2.0))) (f64.const 1.0))
              (then
                (local.set $acc (call $floor_mod (f64.add (local.get $acc) (local.get $a)) (local.get $circ)))
              )
            )
            (local.set $a (call $floor_mod (f64.add (local.get $a) (local.get $a)) (local.get $circ)))
            (local.set $b (f64.floor (f64.mul (local.get $b) (f64.const 0.5))))
            (br $mulLoop)
          )
        )
        (local.set $baseS (local.get $acc))
      )
    )
    (local.set $wrapped (call $floor_mod (f64.add (local.get $baseS) (call $floor_mod (local.get $s) (local.get $circ))) (local.get $circ)))
    (select (call $zero_norm (local.get $wrapped)) (f64.const 0.0) (call $is_finite (local.get $wrapped)))
  )

  (func (export "computeMistStrength")
    (param $sunDirZ f64) (param $sunVis f64) (param $skyLight f64) (param $atmosDensity f64)
    (param $minAirDensity f64) (param $maxSunZ f64) (result f64)
    (local $airScale f64) (local $noonBurnOff f64) (local $twilightPeak f64) (local $eclipseLift f64)
    (if (i32.eqz (call $is_finite (local.get $sunDirZ))) (then (return (f64.const 0.0))))
    (if (i32.eqz (call $is_finite (local.get $atmosDensity))) (then (return (f64.const 0.0))))
    (if (f64.le (local.get $atmosDensity) (local.get $minAirDensity)) (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $sunDirZ) (local.get $maxSunZ)) (then (return (f64.const 0.0))))

    (local.set $airScale (call $clamp01 (f64.div (f64.sub (local.get $atmosDensity) (local.get $minAirDensity)) (f64.const 0.48))))
    (local.set $noonBurnOff (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.24) (local.get $maxSunZ) (local.get $sunDirZ))))
    (local.set $twilightPeak (f64.add (f64.const 0.42) (f64.mul (f64.const 0.58) (call $smoothstep (f64.const -0.35) (f64.const 0.04) (local.get $sunDirZ)))))
    (local.set $eclipseLift
      (f64.mul
        (f64.sub (f64.const 1.0) (call $clamp01 (call $finite_or (local.get $sunVis) (f64.const 0.0))))
        (f64.add (f64.const 0.22) (f64.mul (f64.const 0.25) (call $clamp01 (call $finite_or (local.get $skyLight) (f64.const 0.0)))))))
    (call $clamp01
      (f64.mul
        (f64.mul (local.get $airScale) (local.get $noonBurnOff))
        (f64.max (local.get $twilightPeak) (local.get $eclipseLift))))
  )

  (func (export "packMistUniforms")
    (local $camAbsS f64) (local $camU f64) (local $camH f64) (local $animTimeS f64)
    (local $wrappedS f64) (local $wrappedU f64) (local $wrappedTime f64)
    (local $sx f64) (local $sy f64) (local $sz f64) (local $sLen f64) (local $invSLen f64)
    (local $reducedMotion f64)

    (local.set $camAbsS (f64.load (i32.const 0)))
    (local.set $camU (f64.load (i32.const 8)))
    (local.set $camH (call $zero_norm (call $finite_or (f64.load (i32.const 16)) (f64.const 0.0))))
    (local.set $animTimeS (f64.load (i32.const 24)))
    (local.set $reducedMotion (f64.load (i32.const 184)))

    (local.set $wrappedS
      (select
        (call $zero_norm (call $floor_mod (local.get $camAbsS) (f64.const 4096.0)))
        (f64.const 0.0)
        (call $is_finite (local.get $camAbsS))))
    (local.set $wrappedU
      (select
        (call $zero_norm (call $floor_mod (local.get $camU) (f64.const 4096.0)))
        (f64.const 0.0)
        (call $is_finite (local.get $camU))))
    (local.set $wrappedTime
      (if (result f64) (f64.ne (local.get $reducedMotion) (f64.const 0.0))
        (then (f64.const 0.0))
        (else
          (select
            (call $zero_norm (call $floor_mod (local.get $animTimeS) (f64.const 3600.0)))
            (f64.const 0.0)
            (call $is_finite (local.get $animTimeS))))))

    (local.set $sx (call $finite_or (f64.load (i32.const 40)) (f64.const 0.0)))
    (local.set $sy (call $finite_or (f64.load (i32.const 48)) (f64.const 0.0)))
    (local.set $sz (call $finite_or (f64.load (i32.const 56)) (f64.const 1.0)))
    (local.set $sLen
      (f64.sqrt
        (f64.add
          (f64.add (f64.mul (local.get $sx) (local.get $sx)) (f64.mul (local.get $sy) (local.get $sy)))
          (f64.mul (local.get $sz) (local.get $sz)))))
    (local.set $invSLen
      (select
        (f64.div (f64.const 1.0) (local.get $sLen))
        (f64.const 0.0)
        (i32.and (call $is_finite (local.get $sLen)) (f64.gt (local.get $sLen) (f64.const 1e-5)))))

    ;; cam0
    (f32.store (i32.const 256) (f32.demote_f64 (local.get $wrappedS)))
    (f32.store (i32.const 260) (f32.demote_f64 (local.get $wrappedU)))
    (f32.store (i32.const 264) (f32.demote_f64 (local.get $camH)))
    (f32.store (i32.const 268) (f32.demote_f64 (local.get $wrappedTime)))
    ;; mist0
    (f32.store (i32.const 272) (f32.demote_f64 (call $zero_norm (call $clamp01 (call $finite_or (f64.load (i32.const 32)) (f64.const 0.0))))))
    (f32.store (i32.const 276) (f32.demote_f64 (f64.load (i32.const 160))))
    (f32.store (i32.const 280) (f32.demote_f64 (f64.load (i32.const 168))))
    (f32.store (i32.const 284) (f32.demote_f64 (f64.load (i32.const 176))))
    ;; sun0
    (f32.store (i32.const 288)
      (f32.demote_f64 (select (call $zero_norm (f64.mul (local.get $sx) (local.get $invSLen))) (f64.const 0.0) (f64.gt (local.get $invSLen) (f64.const 0.0)))))
    (f32.store (i32.const 292)
      (f32.demote_f64 (select (call $zero_norm (f64.mul (local.get $sy) (local.get $invSLen))) (f64.const 0.0) (f64.gt (local.get $invSLen) (f64.const 0.0)))))
    (f32.store (i32.const 296)
      (f32.demote_f64 (select (call $zero_norm (f64.mul (local.get $sz) (local.get $invSLen))) (f64.const 1.0) (f64.gt (local.get $invSLen) (f64.const 0.0)))))
    (f32.store (i32.const 300) (f32.demote_f64 (call $zero_norm (call $clamp01 (call $finite_or (f64.load (i32.const 64)) (f64.const 0.0))))))
    ;; star0
    (f32.store (i32.const 304) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 72)) (f64.const 1.0)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 308) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 80)) (f64.const 0.96)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 312) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 88)) (f64.const 0.9)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 316) (f32.demote_f64 (call $zero_norm (call $clamp01 (call $finite_or (f64.load (i32.const 96)) (f64.const 0.0))))))
    ;; atmos0
    (f32.store (i32.const 320) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 104)) (f64.const 0.45)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 324) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 112)) (f64.const 0.65)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 328) (f32.demote_f64 (call $clamp_range (call $finite_or (f64.load (i32.const 120)) (f64.const 0.95)) (f64.const 0.0) (f64.const 4.0))))
    (f32.store (i32.const 332) (f32.demote_f64 (call $zero_norm (call $clamp01 (call $finite_or (f64.load (i32.const 128)) (f64.const 0.0))))))
    ;; env0
    (f32.store (i32.const 336) (f32.demote_f64 (call $zero_norm (call $finite_or (f64.load (i32.const 136)) (f64.const 2.2)))))
    (f32.store (i32.const 340) (f32.demote_f64 (call $zero_norm (call $finite_or (f64.load (i32.const 144)) (f64.const 0.6)))))
    (f32.store (i32.const 344) (f32.demote_f64 (f64.max (f64.const 1000.0) (call $finite_or (f64.load (i32.const 152)) (f64.const 100000.0)))))
    (f32.store (i32.const 348) (f32.demote_f64 (select (f64.const 1.0) (f64.const 0.0) (f64.ne (local.get $reducedMotion) (f64.const 0.0)))))
  )
)
