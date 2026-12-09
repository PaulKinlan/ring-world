;; Static 1-page zero-import WAT/WASM kernel for warm-frame `packSandDevilsInto`
;; wrap-safe radial culling and 48-byte GPU instance packing (`#736`, strictly <= 4,096 B).
;; Linear memory layout (64 KiB fixed, max 256 anchors):
;;   0x0000: header (`f64 wrappedCamS`, `f64 camU`, `f64 circ`, `f64 maxR2`, `i32 anchorCount`)
;;   0x0100: anchorAbsS       (`f64[256]`)
;;   0x0900: anchorU          (`f32[256]`)
;;   0x0D00: anchorGroundH    (`f32[256]`) -> inst + 2
;;   0x1100: anchorHeightM    (`f32[256]`) -> inst + 3
;;   0x1500: anchorBaseWidthM (`f32[256]`) -> inst + 4
;;   0x1900: anchorTopWidthM  (`f32[256]`) -> inst + 5
;;   0x1D00: anchorDriftSpeed (`f32[256]`) -> inst + 6
;;   0x2100: anchorPhaseRad   (`f32[256]`) -> inst + 7
;;   0x2500: anchorHueSeed    (`f32[256]`) -> inst + 9
;;   0x2900: anchorSpinSign   (`f32[256]`) -> inst + 10
;;   0x2D00: anchorTiltFrac   (`f32[256]`) -> inst + 11
;;   0x3100: anchorKind       (`u8[256]`)  -> inst + 8
;;   0x3200: outInstances     (`f32[256 * 12]`)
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

  (func (export "packSandDevils") (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $circ f64)
    (local $halfCirc f64)
    (local $maxR2 f64)
    (local $count i32)

    (local $i i32)
    (local $visible i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $outBase i32)
    (local $relS f64)
    (local $relU f64)
    (local $d2 f64)

    (local.set $camS (f64.load offset=0 (i32.const 0)))
    (local.set $camU (f64.load offset=8 (i32.const 0)))
    (local.set $circ (f64.load offset=16 (i32.const 0)))
    (local.set $maxR2 (f64.load offset=24 (i32.const 0)))
    (local.set $count (i32.load offset=32 (i32.const 0)))
    (if (i32.lt_s (local.get $count) (i32.const 0))
      (then (local.set $count (i32.const 0)))
    )
    (if (i32.gt_s (local.get $count) (i32.const 256))
      (then (local.set $count (i32.const 256)))
    )
    (local.set $halfCirc (f64.mul (local.get $circ) (f64.const 0.5)))

    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))
    (local.set $outBase (i32.const 0x3200))

    (block $done
      (loop $next
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))

        (block $skip
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))

          (local.set $relS
            (call $floor_mod_f64
              (f64.sub (f64.load offset=0x0100 (local.get $off8)) (local.get $camS))
              (local.get $circ)
            )
          )
          (if (f64.gt (local.get $relS) (local.get $halfCirc))
            (then (local.set $relS (f64.sub (local.get $relS) (local.get $circ))))
          )

          (local.set $relU
            (f64.sub
              (f64.promote_f32 (f32.load offset=0x0900 (local.get $off4)))
              (local.get $camU)
            )
          )

          (local.set $d2
            (f64.add
              (f64.mul (local.get $relS) (local.get $relS))
              (f64.mul (local.get $relU) (local.get $relU))
            )
          )
          (br_if $skip (i32.eqz (f64.le (local.get $d2) (local.get $maxR2))))

          (f32.store offset=0 (local.get $outBase) (f32.demote_f64 (local.get $relS)))
          (f32.store offset=4 (local.get $outBase) (f32.demote_f64 (local.get $relU)))
          (i32.store offset=8 (local.get $outBase) (i32.load offset=0x0D00 (local.get $off4)))
          (i32.store offset=12 (local.get $outBase) (i32.load offset=0x1100 (local.get $off4)))
          (i32.store offset=16 (local.get $outBase) (i32.load offset=0x1500 (local.get $off4)))
          (i32.store offset=20 (local.get $outBase) (i32.load offset=0x1900 (local.get $off4)))
          (i32.store offset=24 (local.get $outBase) (i32.load offset=0x1D00 (local.get $off4)))
          (i32.store offset=28 (local.get $outBase) (i32.load offset=0x2100 (local.get $off4)))
          (f32.store
            offset=32
            (local.get $outBase)
            (f32.convert_i32_u (i32.load8_u offset=0x3100 (local.get $i)))
          )
          (i32.store offset=36 (local.get $outBase) (i32.load offset=0x2500 (local.get $off4)))
          (i32.store offset=40 (local.get $outBase) (i32.load offset=0x2900 (local.get $off4)))
          (i32.store offset=44 (local.get $outBase) (i32.load offset=0x2D00 (local.get $off4)))

          (local.set $outBase (i32.add (local.get $outBase) (i32.const 48)))
          (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next)
      )
    )

    (local.get $visible)
  )
)
