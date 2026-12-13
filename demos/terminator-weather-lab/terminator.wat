(module
  ;; Bounded [2, 1024] pages (128 KiB initial, 64 MiB hard cap matching MAX_WASM_MEMORY_BYTES).
  (memory (export "mem") 2 1024)

  ;; Continuous shadow-square insolation across [0, 1) with penumbra width w:
  ;; dawn centered at 0.5 * (1 - duty), dusk centered at 1 - 0.5 * (1 - duty).
  ;; Uses pure IEEE-754 f64 arithmetic (zero external imports).
  (func $fract (param $x f64) (result f64)
    (f64.sub (local.get $x) (f64.floor (local.get $x)))
  )

  (func $clamp01 (param $x f64) (result f64)
    (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (local.get $x)))
  )

  (func $smooth01 (param $t f64) (result f64)
    (local $c f64)
    (local.set $c (call $clamp01 (local.get $t)))
    ;; c * c * (3 - 2 * c)
    (f64.mul
      (f64.mul (local.get $c) (local.get $c))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $c)))
    )
  )

  ;; Smooth shadow-square illumination at wrapped cycle phase u in [0, 1):
  ;; 0 = midnight (plate overhead), 0.5 = noon.
  (func $evalTempC (param $uRaw f64) (param $duty f64) (param $penumbra f64) (param $inertia f64) (result f64)
    (local $u f64)
    (local $halfUmbra f64)
    (local $dawnStart f64)
    (local $duskCenter f64)
    (local $up f64)
    (local $down f64)
    (local $illum f64)
    (local $swing f64)

    ;; Lag phase slightly downstream by 0.08 * inertia
    (local.set $u (call $fract (f64.sub (local.get $uRaw) (f64.mul (f64.const 0.08) (local.get $inertia)))))
    (local.set $halfUmbra (f64.mul (f64.const 0.5) (local.get $duty)))

    ;; Upward ramp around halfUmbra, downward ramp around (1 - halfUmbra)
    (local.set $dawnStart (f64.sub (local.get $halfUmbra) (local.get $penumbra)))
    (local.set $up
      (call $smooth01
        (f64.div
          (f64.sub (local.get $u) (local.get $dawnStart))
          (f64.mul (f64.const 2.0) (local.get $penumbra))
        )
      )
    )

    (local.set $duskCenter (f64.sub (f64.const 1.0) (local.get $halfUmbra)))
    (local.set $down
      (f64.sub
        (f64.const 1.0)
        (call $smooth01
          (f64.div
            (f64.sub (local.get $u) (f64.sub (local.get $duskCenter) (local.get $penumbra)))
            (f64.mul (f64.const 2.0) (local.get $penumbra))
          )
        )
      )
    )

    (local.set $illum (f64.min (local.get $up) (local.get $down)))
    ;; swing = 28.0 * (1.0 - 0.55 * inertia)
    (local.set $swing
      (f64.mul
        (f64.const 28.0)
        (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.55) (local.get $inertia)))
      )
    )
    ;; tempC = 14.0 + swing * (illum - 0.5)
    (f64.add
      (f64.const 14.0)
      (f64.mul (local.get $swing) (f64.sub (local.get $illum) (f64.const 0.5)))
    )
  )

  ;; Evaluates n longitudinal ring samples, writing f64 temperature (deg C) into tempPtr
  ;; and terminator wind-shear speed (m/s) into shearPtr.
  (func (export "stepTerminatorField")
    (param $n i32)
    (param $dayFrac f64)
    (param $squareCount f64)
    (param $duty f64)
    (param $inertia f64)
    (param $windScaleMps f64)
    (param $tempPtr i32)
    (param $shearPtr i32)
    (local $i i32)
    (local $invN f64)
    (local $penumbra f64)
    (local $eps f64)
    (local $u f64)
    (local $tC f64)
    (local $tPlus f64)
    (local $tMinus f64)
    (local $shear f64)
    (local $off i32)

    (if (i32.le_s (local.get $n) (i32.const 0))
      (then (return))
    )

    (local.set $invN (f64.div (f64.const 1.0) (f64.convert_i32_s (local.get $n))))
    (local.set $penumbra (f64.const 0.045))
    (local.set $eps (f64.const 0.0025))
    (local.set $i (i32.const 0))

    (loop $L
      (local.set $u
        (call $fract
          (f64.add
            (f64.mul (f64.mul (f64.convert_i32_s (local.get $i)) (local.get $invN)) (local.get $squareCount))
            (local.get $dayFrac)
          )
        )
      )

      (local.set $tC (call $evalTempC (local.get $u) (local.get $duty) (local.get $penumbra) (local.get $inertia)))
      (local.set $tPlus
        (call $evalTempC (f64.add (local.get $u) (local.get $eps)) (local.get $duty) (local.get $penumbra) (local.get $inertia))
      )
      (local.set $tMinus
        (call $evalTempC (f64.sub (local.get $u) (local.get $eps)) (local.get $duty) (local.get $penumbra) (local.get $inertia))
      )

      ;; shear = abs((tPlus - tMinus) / (2 * eps * 28.0)) * windScaleMps
      (local.set $shear
        (f64.mul
          (f64.div
            (f64.abs (f64.sub (local.get $tPlus) (local.get $tMinus)))
            (f64.mul (f64.const 2.0) (f64.mul (local.get $eps) (f64.const 28.0)))
          )
          (local.get $windScaleMps)
        )
      )

      (local.set $off (i32.shl (local.get $i) (i32.const 3)))
      (f64.store (i32.add (local.get $tempPtr) (local.get $off)) (local.get $tC))
      (f64.store (i32.add (local.get $shearPtr) (local.get $off)) (local.get $shear))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $n)))
    )
  )
)
