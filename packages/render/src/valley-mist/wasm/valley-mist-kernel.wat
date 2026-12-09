;; Zero-import static-memory WebAssembly kernel for ValleyMistPass (`?flags=valley-mist`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x005F : OUT_UNIF_BUF (6 * vec4<f32> = 24 * f32 = 96 B)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $v f64) (result i32)
    (f64.eq (f64.sub (local.get $v) (local.get $v)) (f64.const 0))
  )

  (func $finiteOr (param $v f64) (param $fallback f64) (result f64)
    (select (local.get $v) (local.get $fallback) (call $isFinite (local.get $v)))
  )

  (func $clamp01 (param $v f64) (result f64)
    (if (f64.le (local.get $v) (f64.const 0)) (then (return (f64.const 0))))
    (if (f64.ge (local.get $v) (f64.const 1)) (then (return (f64.const 1))))
    (if (f64.ne (local.get $v) (local.get $v)) (then (return (f64.const 0))))
    (local.get $v)
  )

  (func $max0 (param $v f64) (result f64)
    (if (f64.le (local.get $v) (f64.const 0)) (then (return (f64.const 0))))
    (if (f64.ne (local.get $v) (local.get $v)) (then (return (f64.const 0))))
    (local.get $v)
  )

  (func $smoothstepVM (param $lo f64) (param $hi f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.eq (local.get $lo) (local.get $hi))
      (then (return (select (f64.const 1) (f64.const 0) (f64.ge (local.get $x) (local.get $hi))))))
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $lo)) (f64.sub (local.get $hi) (local.get $lo)))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  (func $detRem (param $a f64) (param $n f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n)))
  )

  (func $detFloorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $a) (f64.const 0)) (f64.lt (local.get $a) (local.get $n)))
      (then
        (if (f64.eq (local.get $a) (f64.const 0)) (then (return (f64.const 0))))
        (return (local.get $a))))
    (local.set $r (call $detRem (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $r))
      )
    )
    (if (f64.ge (local.get $r) (local.get $n))
      (then (return (f64.const 0)))
    )
    (local.get $r)
  )

  ;; Overflow-safe 3D hypot matching detHypot3 bit-for-bit.
  (func $detHypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $az f64)
    (local $m f64)
    (local $nx f64)
    (local $ny f64)
    (local $nz f64)
    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $az (f64.abs (local.get $z)))
    (local.set $m (f64.max (local.get $ax) (f64.max (local.get $ay) (local.get $az))))
    (if (f64.le (local.get $m) (f64.const 0)) (then (return (f64.const 0))))
    (local.set $nx (f64.div (local.get $ax) (local.get $m)))
    (local.set $ny (f64.div (local.get $ay) (local.get $m)))
    (local.set $nz (f64.div (local.get $az) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.add (f64.mul (local.get $nx) (local.get $nx)) (f64.mul (local.get $ny) (local.get $ny)))
          (f64.mul (local.get $nz) (local.get $nz)))))
  )

  (func (export "computeValleyMistStrength")
    (param $sunDirZ f64)
    (param $sunVis f64)
    (param $skyLight f64)
    (param $atmosDensity f64)
    (param $minAir f64)
    (param $maxSunZ f64)
    (result f64)
    (local $airScale f64)
    (local $noonBurnOff f64)
    (local $twilightPeak f64)
    (local $eclipseLift f64)

    (if (i32.or
          (i32.or
            (i32.eqz (call $isFinite (local.get $sunDirZ)))
            (i32.eqz (call $isFinite (local.get $atmosDensity))))
          (i32.or
            (f64.le (local.get $atmosDensity) (local.get $minAir))
            (f64.gt (local.get $sunDirZ) (local.get $maxSunZ))))
      (then (return (f64.const 0)))
    )
    (local.set $airScale
      (call $clamp01 (f64.div (f64.sub (local.get $atmosDensity) (local.get $minAir)) (f64.const 0.48))))
    (local.set $noonBurnOff
      (f64.sub (f64.const 1) (call $smoothstepVM (f64.const 0.24) (local.get $maxSunZ) (local.get $sunDirZ))))
    (local.set $twilightPeak
      (f64.add
        (f64.const 0.42)
        (f64.mul (f64.const 0.58) (call $smoothstepVM (f64.const -0.35) (f64.const 0.04) (local.get $sunDirZ)))))
    (local.set $eclipseLift
      (f64.mul
        (f64.sub (f64.const 1) (call $clamp01 (call $finiteOr (local.get $sunVis) (f64.const 0))))
        (f64.add
          (f64.const 0.22)
          (f64.mul (f64.const 0.25) (call $clamp01 (call $finiteOr (local.get $skyLight) (f64.const 0)))))))
    (call $clamp01
      (f64.mul
        (f64.mul (local.get $airScale) (local.get $noonBurnOff))
        (f64.max (local.get $twilightPeak) (local.get $eclipseLift))))
  )

  ;; Pack 6 x vec4<f32> = 96 B into OUT_UNIF_BUF at byte offset 0x0000 with full sanitization.
  (func (export "packValleyMistUniforms")
    (param $camAbsS f64)
    (param $camU f64)
    (param $camH f64)
    (param $animTimeS f64)
    (param $mistStrength f64)
    (param $rawSx f64)
    (param $rawSy f64)
    (param $rawSz f64)
    (param $sunVis f64)
    (param $sr f64)
    (param $sg f64)
    (param $sb f64)
    (param $warmth f64)
    (param $tr f64)
    (param $tg f64)
    (param $tb f64)
    (param $skyLight f64)
    (param $windS f64)
    (param $windU f64)
    (param $radiusM f64)
    (param $ceilingM f64)
    (param $scaleHM f64)
    (param $maxAlpha f64)
    (param $reducedMotion i32)
    (result i32)
    (local $sx f64)
    (local $sy f64)
    (local $sz f64)
    (local $sLen f64)
    (local $invSLen f64)

    (local.set $sx (call $finiteOr (local.get $rawSx) (f64.const 0)))
    (local.set $sy (call $finiteOr (local.get $rawSy) (f64.const 0)))
    (local.set $sz (call $finiteOr (local.get $rawSz) (f64.const 1)))
    (local.set $sLen (call $detHypot3 (local.get $sx) (local.get $sy) (local.get $sz)))
    (local.set $invSLen
      (select (f64.div (f64.const 1) (local.get $sLen)) (f64.const 0) (f64.gt (local.get $sLen) (f64.const 1e-5))))

    ;; cam0: wrappedS, wrappedU, camH, wrappedAnimTimeS
    (f32.store offset=0 (i32.const 0)
      (f32.demote_f64
        (if (result f64) (call $isFinite (local.get $camAbsS))
          (then (call $detFloorMod (local.get $camAbsS) (f64.const 4096)))
          (else (f64.const 0)))))
    (f32.store offset=4 (i32.const 0)
      (f32.demote_f64
        (if (result f64) (call $isFinite (local.get $camU))
          (then (call $detFloorMod (local.get $camU) (f64.const 4096)))
          (else (f64.const 0)))))
    (f32.store offset=8 (i32.const 0) (f32.demote_f64 (call $finiteOr (local.get $camH) (f64.const 0))))
    (f32.store offset=12 (i32.const 0)
      (f32.demote_f64
        (if (result f64) (local.get $reducedMotion)
          (then (f64.const 0))
          (else
            (if (result f64) (call $isFinite (local.get $animTimeS))
              (then (call $detFloorMod (local.get $animTimeS) (f64.const 3600)))
              (else (f64.const 0)))))))

    ;; mist0: mistStrength, ceilingM, invScaleHM, maxAlpha
    (f32.store offset=16 (i32.const 0)
      (f32.demote_f64 (call $clamp01 (call $finiteOr (local.get $mistStrength) (f64.const 0)))))
    (f32.store offset=20 (i32.const 0) (f32.demote_f64 (local.get $ceilingM)))
    (f32.store offset=24 (i32.const 0) (f32.demote_f64 (f64.div (f64.const 1) (local.get $scaleHM))))
    (f32.store offset=28 (i32.const 0) (f32.demote_f64 (local.get $maxAlpha)))

    ;; sun0: unit sunDir xyz, sunVis
    (f32.store offset=32 (i32.const 0)
      (f32.demote_f64
        (select (f64.mul (local.get $sx) (local.get $invSLen)) (f64.const 0) (f64.gt (local.get $invSLen) (f64.const 0)))))
    (f32.store offset=36 (i32.const 0)
      (f32.demote_f64
        (select (f64.mul (local.get $sy) (local.get $invSLen)) (f64.const 0) (f64.gt (local.get $invSLen) (f64.const 0)))))
    (f32.store offset=40 (i32.const 0)
      (f32.demote_f64
        (select (f64.mul (local.get $sz) (local.get $invSLen)) (f64.const 1) (f64.gt (local.get $invSLen) (f64.const 0)))))
    (f32.store offset=44 (i32.const 0)
      (f32.demote_f64 (call $clamp01 (call $finiteOr (local.get $sunVis) (f64.const 0)))))

    ;; star0: starRGB, warmth
    (f32.store offset=48 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $sr) (f64.const 1)))))
    (f32.store offset=52 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $sg) (f64.const 0.96)))))
    (f32.store offset=56 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $sb) (f64.const 0.9)))))
    (f32.store offset=60 (i32.const 0) (f32.demote_f64 (call $clamp01 (call $finiteOr (local.get $warmth) (f64.const 0)))))

    ;; atmos0: tintRGB, skyLight
    (f32.store offset=64 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $tr) (f64.const 0.45)))))
    (f32.store offset=68 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $tg) (f64.const 0.65)))))
    (f32.store offset=72 (i32.const 0) (f32.demote_f64 (call $max0 (call $finiteOr (local.get $tb) (f64.const 0.95)))))
    (f32.store offset=76 (i32.const 0) (f32.demote_f64 (call $clamp01 (call $finiteOr (local.get $skyLight) (f64.const 0)))))

    ;; env0: windS, windU, radiusM, reducedMotion
    (f32.store offset=80 (i32.const 0) (f32.demote_f64 (call $finiteOr (local.get $windS) (f64.const 2.2))))
    (f32.store offset=84 (i32.const 0) (f32.demote_f64 (call $finiteOr (local.get $windU) (f64.const 0.6))))
    (f32.store offset=88 (i32.const 0)
      (f32.demote_f64 (f64.max (f64.const 1000) (call $finiteOr (local.get $radiusM) (f64.const 100000)))))
    (f32.store offset=92 (i32.const 0) (select (f32.const 1) (f32.const 0) (local.get $reducedMotion)))
    (i32.const 24)
  )
)
