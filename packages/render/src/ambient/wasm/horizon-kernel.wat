;; Hand-written zero-import WebAssembly kernel for @arcward/render 8-direction terrain
;; horizon occlusion (`bakeHorizonOcclusionCpu`), matching MAP_DERIVE / `horizon.wgsl`.
;; Strictly <= 4,096 bytes for synchronous compilation (`new WebAssembly.Module`).
(module
  ;; 2 initial pages (128 KiB), up to 4096 pages (256 MiB) for large heightfields.
  (memory (export "mem") 2 4096)

  ;; Memory layout Constants supplied via pointers:
  ;;   offsetsPtr : i32[8 * steps * 2] packed (dx, dy) pairs per (k, s)
  ;;   rDistPtr   : f64[steps] holding (2^s) * safeTexelSizeM
  ;;   heightsPtr : f64[srcW * srcH] raw heightfield values (non-finite handled cleanly)
  ;;   outPtr     : f32[outW * outH] if isBytes == 0, else u8[outW * outH]
  (func (export "bakeHorizon")
    (param $srcW i32)
    (param $srcH i32)
    (param $steps i32)
    (param $border i32)
    (param $outW i32)
    (param $outH i32)
    (param $gain f64)
    (param $isBytes i32)
    (param $offsetsPtr i32)
    (param $rDistPtr i32)
    (param $heightsPtr i32)
    (param $outPtr i32)

    (local $maxX i32)
    (local $maxY i32)
    (local $oy i32)
    (local $ox i32)
    (local $cy i32)
    (local $cx i32)
    (local $outIdx i32)
    (local $rawH0 f64)
    (local $h0 f64)
    (local $occ f64)
    (local $k i32)
    (local $s i32)
    (local $pairPtr i32)
    (local $sx i32)
    (local $sy i32)
    (local $rawH f64)
    (local $hs f64)
    (local $maxSlope f64)
    (local $ao f64)

    (if (i32.or
          (i32.le_s (local.get $outW) (i32.const 0))
          (i32.le_s (local.get $outH) (i32.const 0)))
      (then (return))
    )
    (if (i32.or
          (i32.le_s (local.get $srcW) (i32.const 0))
          (i32.le_s (local.get $srcH) (i32.const 0)))
      (then (return))
    )
    (if (i32.le_s (local.get $steps) (i32.const 0))
      (then (return))
    )

    (local.set $maxX (i32.sub (local.get $srcW) (i32.const 1)))
    (local.set $maxY (i32.sub (local.get $srcH) (i32.const 1)))
    (local.set $outIdx (i32.const 0))

    (local.set $oy (i32.const 0))
    (loop $yLoop
      (local.set $cy (i32.add (local.get $oy) (local.get $border)))
      (local.set $cy (select (i32.const 0) (local.get $cy) (i32.lt_s (local.get $cy) (i32.const 0))))
      (local.set $cy (select (local.get $maxY) (local.get $cy) (i32.gt_s (local.get $cy) (local.get $maxY))))

      (local.set $ox (i32.const 0))
      (loop $xLoop
        (local.set $cx (i32.add (local.get $ox) (local.get $border)))
        (local.set $cx (select (i32.const 0) (local.get $cx) (i32.lt_s (local.get $cx) (i32.const 0))))
        (local.set $cx (select (local.get $maxX) (local.get $cx) (i32.gt_s (local.get $cx) (local.get $maxX))))

        (local.set $rawH0
          (f64.load
            (i32.add
              (local.get $heightsPtr)
              (i32.shl (i32.add (i32.mul (local.get $cy) (local.get $srcW)) (local.get $cx)) (i32.const 3)))))
        (local.set $h0
          (select
            (local.get $rawH0)
            (f64.const 0.0)
            (f64.eq (f64.sub (local.get $rawH0) (local.get $rawH0)) (f64.const 0.0))))

        (local.set $occ (f64.const 0.0))
        (local.set $pairPtr (local.get $offsetsPtr))
        (local.set $k (i32.const 0))
        (loop $kLoop
          (local.set $maxSlope (f64.const 0.0))
          (local.set $s (i32.const 0))
          (loop $sLoop
            (local.set $sx (i32.add (local.get $cx) (i32.load (local.get $pairPtr))))
            (local.set $sx (select (i32.const 0) (local.get $sx) (i32.lt_s (local.get $sx) (i32.const 0))))
            (local.set $sx (select (local.get $maxX) (local.get $sx) (i32.gt_s (local.get $sx) (local.get $maxX))))

            (local.set $sy (i32.add (local.get $cy) (i32.load (i32.add (local.get $pairPtr) (i32.const 4)))))
            (local.set $sy (select (i32.const 0) (local.get $sy) (i32.lt_s (local.get $sy) (i32.const 0))))
            (local.set $sy (select (local.get $maxY) (local.get $sy) (i32.gt_s (local.get $sy) (local.get $maxY))))

            (local.set $rawH
              (f64.load
                (i32.add
                  (local.get $heightsPtr)
                  (i32.shl (i32.add (i32.mul (local.get $sy) (local.get $srcW)) (local.get $sx)) (i32.const 3)))))
            (local.set $hs
              (select
                (local.get $rawH)
                (local.get $h0)
                (f64.eq (f64.sub (local.get $rawH) (local.get $rawH)) (f64.const 0.0))))

            (if (f64.gt (local.get $hs) (local.get $h0))
              (then
                (local.set $maxSlope
                  (f64.max
                    (local.get $maxSlope)
                    (f64.div
                      (f64.sub (local.get $hs) (local.get $h0))
                      (f64.load (i32.add (local.get $rDistPtr) (i32.shl (local.get $s) (i32.const 3))))))))
            )

            (local.set $pairPtr (i32.add (local.get $pairPtr) (i32.const 8)))
            (local.set $s (i32.add (local.get $s) (i32.const 1)))
            (br_if $sLoop (i32.lt_s (local.get $s) (local.get $steps)))
          )

          (if (f64.ge (local.get $maxSlope) (f64.const 1e8))
            (then (local.set $occ (f64.add (local.get $occ) (f64.const 1.0))))
            (else
              (local.set $occ
                (f64.add
                  (local.get $occ)
                  (f64.div
                    (local.get $maxSlope)
                    (f64.sqrt (f64.add (f64.const 1.0) (f64.mul (local.get $maxSlope) (local.get $maxSlope))))))))
          )

          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br_if $kLoop (i32.lt_s (local.get $k) (i32.const 8)))
        )

        (local.set $ao
          (f64.max
            (f64.const 0.0)
            (f64.min
              (f64.const 1.0)
              (f64.sub
                (f64.const 1.0)
                (f64.mul (f64.div (local.get $occ) (f64.const 8.0)) (local.get $gain))))))

        (if (local.get $isBytes)
          (then
            (i32.store8
              (i32.add (local.get $outPtr) (local.get $outIdx))
              (i32.trunc_sat_f64_s
                (f64.floor
                  (f64.add (f64.mul (local.get $ao) (f64.const 255.0)) (f64.const 0.5))))))
          (else
            (f32.store
              (i32.add (local.get $outPtr) (i32.shl (local.get $outIdx) (i32.const 2)))
              (f32.demote_f64 (local.get $ao))))
        )

        (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
        (local.set $ox (i32.add (local.get $ox) (i32.const 1)))
        (br_if $xLoop (i32.lt_s (local.get $ox) (local.get $outW)))
      )

      (local.set $oy (i32.add (local.get $oy) (i32.const 1)))
      (br_if $yLoop (i32.lt_s (local.get $oy) (local.get $outH)))
    )
  )
)
