;; Zero-import waterfall candidate filter kernel for @arcward/worldgen features/probe.
;; Compiled to probe-waterfall-kernel.wasm (<= 4,096 B) for synchronous startup.
;; Fixed static 2-page linear memory (131,072 bytes):
;;   [0..4095]     flags: u8[4096]
;;   [4096..36863] sa: f64[4096]
;;   [36864..69631] sb: f64[4096]
;;   [69632..86015] outIdx: i32[4096]
(module
  (memory (export "mem") 2 2)

  (func (export "filterWaterfallCandidates")
    (param $n i32)
    (param $dryMask i32)
    (param $minDrop f64)
    (result i32)
    (local $i i32)
    (local $pSa i32)
    (local $pSb i32)
    (local $pOut i32)
    (local $d f64)

    (if (i32.le_s (local.get $n) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $n) (i32.const 4096))
      (then (local.set $n (i32.const 4096)))
    )

    (local.set $i (i32.const 0))
    (local.set $pSa (i32.const 4096))
    (local.set $pSb (i32.const 36864))
    (local.set $pOut (i32.const 69632))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (if (i32.eqz (i32.and (i32.load8_u (local.get $i)) (local.get $dryMask)))
          (then
            (local.set $d
              (f64.sub
                (f64.load (local.get $pSa))
                (f64.load (local.get $pSb))
              )
            )
            (if
              (i32.and
                (f64.ge (local.get $d) (local.get $minDrop))
                (f64.lt (f64.abs (local.get $d)) (f64.const inf))
              )
              (then
                (i32.store (local.get $pOut) (local.get $i))
                (local.set $pOut (i32.add (local.get $pOut) (i32.const 4)))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $pSa (i32.add (local.get $pSa) (i32.const 8)))
        (local.set $pSb (i32.add (local.get $pSb) (i32.const 8)))
        (br $loop)
      )
    )

    (i32.shr_u
      (i32.sub (local.get $pOut) (i32.const 69632))
      (i32.const 2)
    )
  )
)
