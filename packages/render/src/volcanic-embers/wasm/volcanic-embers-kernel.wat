;; Static 1-page zero-import WAT/WASM kernel for warm-frame `packVolcanicEmbersInto`
;; distance culling and 32-byte GPU instance packing (`#736`, strictly <= 4,096 B).
;; Linear memory layout (64 KiB fixed):
;;   0x0000: header (`f64 camS`, `f64 camU`, `f64 circ`, `f64 maxRange`, `i32 emberCount`)
;;   0x0100: worldS       (`f64[224]`)
;;   0x0800: worldU       (`f64[224]`)
;;   0x0F00: sizeM        (`f64[224]`)
;;   0x1600: ventH        (`f32[224]`)
;;   0x1980: riseHeightM  (`f32[224]`)
;;   0x1D00: phase        (`f32[224]`)
;;   0x2080: riseRate     (`f32[224]`)
;;   0x2400: flickerHz    (`f32[224]`)
;;   0x2800: outInstances (`f32[224 * 8]`)
(module
  (memory (export "mem") 1)

  ;; Floor modulo matching `@arcward/core` `floorMod(a, n)` (`n > 0`).
  (func $floor_mod_f64 (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local $w f64)
    (if (f64.eq (local.get $a) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.gt (local.get $a) (f64.const 0.0))
      (then
        (if (f64.lt (local.get $a) (local.get $n))
          (then (return (local.get $a)))
        )
        (local.set $r (f64.sub (local.get $a) (local.get $n)))
        (if (f64.lt (local.get $r) (local.get $n))
          (then
            (return (select (f64.const 0.0) (local.get $r) (f64.eq (local.get $r) (f64.const 0.0))))
          )
        )
      )
      (else
        (if (f64.ge (local.get $a) (f64.neg (local.get $n)))
          (then
            (local.set $w (f64.add (local.get $a) (local.get $n)))
            (if (f64.ge (local.get $w) (local.get $n))
              (then (return (f64.const 0.0)))
            )
            (return (local.get $w))
          )
        )
      )
    )
    (local.set $r
      (f64.sub
        (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))
      )
    )
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n))
          (then (return (f64.const 0.0)))
        )
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  ;; Ascending smoothstep matching `placement.ts` (`edge0 < edge1`, finite `x`).
  (func $smoothstep_asc (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div
        (f64.sub (local.get $x) (local.get $edge0))
        (f64.sub (local.get $edge1) (local.get $edge0))
      )
    )
    (if (f64.le (local.get $t) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.ge (local.get $t) (f64.const 1.0))
      (then (return (f64.const 1.0)))
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  (func (export "packEmbers") (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $circ f64)
    (local $maxRange f64)
    (local $count i32)
    (local $hasCirc i32)
    (local $halfCirc f64)
    (local $fadeStart f64)

    (local $i i32)
    (local $visible i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $outBase i32)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $s0 f64)
    (local $s1 f64)
    (local $distFade f64)
    (local $sizeW f64)

    (local.set $camS (f64.load offset=0 (i32.const 0)))
    (local.set $camU (f64.load offset=8 (i32.const 0)))
    (local.set $circ (f64.load offset=16 (i32.const 0)))
    (local.set $maxRange (f64.load offset=24 (i32.const 0)))
    (local.set $count (i32.load offset=32 (i32.const 0)))
    (if (i32.lt_s (local.get $count) (i32.const 0))
      (then (local.set $count (i32.const 0)))
    )
    (if (i32.gt_s (local.get $count) (i32.const 224))
      (then (local.set $count (i32.const 224)))
    )

    (local.set $hasCirc (f64.gt (local.get $circ) (f64.const 0.0)))
    (local.set $halfCirc (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $fadeStart (f64.mul (local.get $maxRange) (f64.const 0.68)))

    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))

    (block $done
      (loop $next
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))

        (block $skip
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))

          (local.set $ds
            (f64.sub
              (f64.load offset=0x0100 (local.get $off8))
              (local.get $camS)
            )
          )
          (if (local.get $hasCirc)
            (then
              (local.set $ds
                (f64.sub
                  (call $floor_mod_f64
                    (f64.add (local.get $ds) (local.get $halfCirc))
                    (local.get $circ)
                  )
                  (local.get $halfCirc)
                )
              )
            )
          )
          (br_if $skip
            (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $maxRange)))
          )

          (local.set $du
            (f64.sub
              (f64.load offset=0x0800 (local.get $off8))
              (local.get $camU)
            )
          )
          (br_if $skip
            (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $maxRange)))
          )

          (local.set $dist
            (f64.sqrt
              (f64.add
                (f64.mul (local.get $ds) (local.get $ds))
                (f64.mul (local.get $du) (local.get $du))
              )
            )
          )
          (br_if $skip
            (i32.eqz (f64.le (local.get $dist) (local.get $maxRange)))
          )

          (local.set $s0 (call $smoothstep_asc (f64.const 2.0) (f64.const 10.0) (local.get $dist)))
          (local.set $s1
            (call $smoothstep_asc (local.get $fadeStart) (local.get $maxRange) (local.get $dist))
          )
          (local.set $distFade (f64.mul (local.get $s0) (f64.sub (f64.const 1.0) (local.get $s1))))
          (br_if $skip
            (i32.eqz (f64.gt (local.get $distFade) (f64.const 0.01)))
          )

          (local.set $outBase (i32.add (i32.const 0x2800) (i32.shl (local.get $visible) (i32.const 5))))
          (f32.store offset=0 (local.get $outBase) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $outBase) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $outBase) (f32.load offset=0x1600 (local.get $off4)))
          (f32.store offset=12 (local.get $outBase) (f32.load offset=0x1980 (local.get $off4)))
          (f32.store offset=16 (local.get $outBase) (f32.load offset=0x1D00 (local.get $off4)))
          (f32.store offset=20 (local.get $outBase) (f32.load offset=0x2080 (local.get $off4)))
          (f32.store offset=24 (local.get $outBase) (f32.load offset=0x2400 (local.get $off4)))

          (local.set $sizeW
            (f64.mul
              (f64.load offset=0x0F00 (local.get $off8))
              (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $distFade)))
            )
          )
          (f32.store offset=28 (local.get $outBase) (f32.demote_f64 (local.get $sizeW)))

          (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next)
      )
    )

    (local.get $visible)
  )
)
