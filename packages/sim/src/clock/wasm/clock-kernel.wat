;; Hand-written WebAssembly kernel for @arcward/sim clock:
;;   - clamp_time_scale (finite clamp to [0, maxScale], non-finite -> 1)
;;   - select_time (updates timeS only when finite)
;;   - advance_clock_once (exact IEEE-754 float64 guarded step)
;;   - advance_clock_steps (exact bit-for-bit N-step fixed-dt accumulation)
;;   - advance_clock_dts (exact variable-dt trajectory accumulation + per-tick output)
;;   - advance_clock_batch & clamp_time_scale_batch (2,048-clock chunked batch ops)
;;
;; Zero WASM imports. Fixed static 1-page linear memory (65,536 bytes, zero memory.grow).
;;
;; Memory map (1 * 65,536 = 65,536 bytes):
;;   0..16383      Batch clock timeS array (<= 2,048 f64)
;;   16384..32767  Batch clock scale array (<= 2,048 f64)
;;   32768..49151  Variable-dt sequence input (<= 2,048 f64)
;;   49152..65535  Variable-dt trajectory output (<= 2,048 f64)
(module
  (memory (export "mem") 1 1)

  (func $is_finite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  (func $clamp_count (param $n i32) (param $max i32) (result i32)
    (if (i32.le_s (local.get $n) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $n) (local.get $max))
      (then (return (local.get $max)))
    )
    (local.get $n)
  )

  (func $clamp_scale (param $x f64) (param $maxScale f64) (result f64)
    (if (i32.eqz (call $is_finite (local.get $x)))
      (then (return (f64.const 1)))
    )
    (f64.min (local.get $maxScale) (f64.max (f64.const 0) (local.get $x)))
  )

  (func $advance_one (param $timeS f64) (param $scale f64) (param $dtS f64) (result f64)
    (local $delta f64)
    (local $base f64)
    (local $next f64)
    (if (i32.or (i32.eqz (call $is_finite (local.get $dtS))) (f64.le (local.get $dtS) (f64.const 0)))
      (then (return (local.get $timeS)))
    )
    (if (i32.or (i32.eqz (call $is_finite (local.get $scale))) (f64.le (local.get $scale) (f64.const 0)))
      (then (return (local.get $timeS)))
    )
    (local.set $delta (f64.mul (local.get $dtS) (local.get $scale)))
    (if (i32.eqz (call $is_finite (local.get $delta)))
      (then (return (local.get $timeS)))
    )
    (local.set $base (select (local.get $timeS) (f64.const 0) (call $is_finite (local.get $timeS))))
    (local.set $next (f64.add (local.get $base) (local.get $delta)))
    (if (i32.eqz (call $is_finite (local.get $next)))
      (then (return (local.get $timeS)))
    )
    (local.get $next)
  )

  ;; -------- Scalar exports --------

  (func (export "clamp_time_scale") (param $x f64) (param $maxScale f64) (result f64)
    (call $clamp_scale (local.get $x) (local.get $maxScale))
  )

  (func (export "select_time") (param $currentTimeS f64) (param $nextTimeS f64) (result f64)
    (select (local.get $nextTimeS) (local.get $currentTimeS) (call $is_finite (local.get $nextTimeS)))
  )

  (func (export "advance_clock_once") (param $timeS f64) (param $scale f64) (param $dtS f64) (result f64)
    (call $advance_one (local.get $timeS) (local.get $scale) (local.get $dtS))
  )

  ;; -------- Tight loop & batch exports --------

  (func (export "advance_clock_steps") (param $timeS f64) (param $scale f64) (param $dtS f64) (param $steps i32) (result f64)
    (local $delta f64)
    (local $t f64)
    (local $next f64)
    (local $i i32)
    (if (i32.le_s (local.get $steps) (i32.const 0))
      (then (return (local.get $timeS)))
    )
    (if (i32.or (i32.eqz (call $is_finite (local.get $dtS))) (f64.le (local.get $dtS) (f64.const 0)))
      (then (return (local.get $timeS)))
    )
    (if (i32.or (i32.eqz (call $is_finite (local.get $scale))) (f64.le (local.get $scale) (f64.const 0)))
      (then (return (local.get $timeS)))
    )
    (local.set $delta (f64.mul (local.get $dtS) (local.get $scale)))
    (if (i32.eqz (call $is_finite (local.get $delta)))
      (then (return (local.get $timeS)))
    )
    (local.set $t (local.get $timeS))
    (if (i32.eqz (call $is_finite (local.get $t)))
      (then
        ;; First tick coerces non-finite base to 0.
        (local.set $next (f64.add (f64.const 0) (local.get $delta)))
        (if (i32.eqz (call $is_finite (local.get $next)))
          (then (return (local.get $t)))
        )
        (local.set $t (local.get $next))
        (local.set $i (i32.const 1))
      )
    )
    (block $done
      (loop $step
        (br_if $done (i32.ge_s (local.get $i) (local.get $steps)))
        (local.set $next (f64.add (local.get $t) (local.get $delta)))
        (br_if $done (i32.eqz (call $is_finite (local.get $next))))
        (local.set $t (local.get $next))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $step)
      )
    )
    (local.get $t)
  )

  ;; Advances one clock across count (<= 2,048) dtS values at byte 32768, storing per-tick timeS at byte 49152.
  (func (export "advance_clock_dts") (param $timeS f64) (param $scale f64) (param $count i32) (result f64)
    (local $n i32)
    (local $i i32)
    (local $off i32)
    (local $t f64)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 2048)))
    (local.set $t (local.get $timeS))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (local.set $t
          (call $advance_one
            (local.get $t)
            (local.get $scale)
            (f64.load (i32.add (i32.const 32768) (local.get $off)))
          )
        )
        (f64.store (i32.add (i32.const 49152) (local.get $off)) (local.get $t))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
    (local.get $t)
  )

  ;; Advances count (<= 2,048) independent clocks in-place (timeS at byte 0, scale at byte 16384) by dtS.
  (func (export "advance_clock_batch") (param $count i32) (param $dtS f64)
    (local $n i32)
    (local $i i32)
    (local $off i32)
    (if (i32.or (i32.eqz (call $is_finite (local.get $dtS))) (f64.le (local.get $dtS) (f64.const 0)))
      (then (return))
    )
    (local.set $n (call $clamp_count (local.get $count) (i32.const 2048)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (f64.store
          (local.get $off)
          (call $advance_one
            (f64.load (local.get $off))
            (f64.load (i32.add (i32.const 16384) (local.get $off)))
            (local.get $dtS)
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )

  ;; Clamps count (<= 2,048) scales in-place at byte 16384 to [0, maxScale] (non-finite -> 1).
  (func (export "clamp_time_scale_batch") (param $count i32) (param $maxScale f64)
    (local $n i32)
    (local $i i32)
    (local $addr i32)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 2048)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $addr (i32.add (i32.const 16384) (i32.shl (local.get $i) (i32.const 3))))
        (f64.store (local.get $addr) (call $clamp_scale (f64.load (local.get $addr)) (local.get $maxScale)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )
)
