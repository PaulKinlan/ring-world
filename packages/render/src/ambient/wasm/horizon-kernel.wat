;; Hand-written zero-import WebAssembly SIMD kernel for @arcward/render 8-direction terrain
;; horizon occlusion (`bakeHorizonOcclusionCpu`), matching MAP_DERIVE / `horizon.wgsl`.
;; Vectorizes all 8 directions simultaneously across 4 x f64x2 v128 lanes inside the step loop
;; with sequential k=0..7 final reduction to preserve 0-ULP parity with TypeScript.
;; Strictly <= 4,096 bytes for synchronous compilation (`new WebAssembly.Module`).
(module
  ;; 2 initial pages (128 KiB), up to 4096 pages (256 MiB) for large heightfields.
  (memory (export "mem") 2 4096)

  ;; Memory layout supplied via pointers:
  ;;   offsetsPtr       : i32[steps * 16] step-major: per step s, 8 dx_k followed by 8 dy_k (64 B/step)
  ;;   rDistPtr         : f64[steps] holding (2^s) * safeTexelSizeM; [rDistPtr + 512 .. +1536] is row scratch
  ;;   heightsPtr       : f64[srcW * srcH] raw heightfield values (non-finite handled cleanly)
  ;;   outPtr           : f32[outW * outH] if isBytes == 0, else u8[outW * outH]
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
    (local $cyRow i32)
    (local $outIdx i32)
    (local $rawH0 f64)
    (local $h0 f64)
    (local $occ f64)
    (local $ao f64)
    (local $s i32)
    (local $pairPtr i32)
    (local $syRowBase i32)
    (local $syRowPtr i32)
    (local $rPtr i32)

    ;; Constant vectors hoisted outside loops
    (local $zeroI32Vec v128)
    (local $maxXVec v128)
    (local $maxYVec v128)
    (local $srcWVec v128)
    (local $heightsPtrVec v128)
    (local $f64ZeroVec v128)
    (local $oneVec v128)
    (local $threshVec v128)

    ;; Per-row and per-texel SIMD vectors
    (local $cyVec v128)
    (local $cxVec v128)
    (local $h0Vec v128)
    (local $idx03 v128)
    (local $idx47 v128)
    (local $rDistVec v128)
    (local $raw01 v128)
    (local $raw23 v128)
    (local $raw45 v128)
    (local $raw67 v128)
    (local $hs01 v128)
    (local $hs23 v128)
    (local $hs45 v128)
    (local $hs67 v128)
    (local $m01 v128)
    (local $m23 v128)
    (local $m45 v128)
    (local $m67 v128)
    (local $o01 v128)
    (local $o23 v128)
    (local $o45 v128)
    (local $o67 v128)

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
    (local.set $syRowBase (i32.add (local.get $rDistPtr) (i32.const 512)))
    (local.set $outIdx (i32.const 0))

    (local.set $zeroI32Vec (i32x4.splat (i32.const 0)))
    (local.set $maxXVec (i32x4.splat (local.get $maxX)))
    (local.set $maxYVec (i32x4.splat (local.get $maxY)))
    (local.set $srcWVec (i32x4.splat (local.get $srcW)))
    (local.set $heightsPtrVec (i32x4.splat (local.get $heightsPtr)))
    (local.set $f64ZeroVec (f64x2.splat (f64.const 0.0)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))
    (local.set $threshVec (f64x2.splat (f64.const 1e8)))

    (local.set $oy (i32.const 0))
    (loop $yLoop
      (local.set $cy (i32.add (local.get $oy) (local.get $border)))
      (local.set $cy (select (i32.const 0) (local.get $cy) (i32.lt_s (local.get $cy) (i32.const 0))))
      (local.set $cy (select (local.get $maxY) (local.get $cy) (i32.gt_s (local.get $cy) (local.get $maxY))))
      (local.set $cyRow (i32.mul (local.get $cy) (local.get $srcW)))
      (local.set $cyVec (i32x4.splat (local.get $cy)))

      ;; Precompute clamped row byte offsets (heightsPtr + (clamp(cy + dy, 0, maxY) * srcW) * 8) once per row
      (local.set $pairPtr (local.get $offsetsPtr))
      (local.set $syRowPtr (local.get $syRowBase))
      (local.set $s (i32.const 0))
      (loop $syPreLoop
        (v128.store
          (local.get $syRowPtr)
          (i32x4.add
            (local.get $heightsPtrVec)
            (i32x4.shl
              (i32x4.mul
                (i32x4.min_s
                  (local.get $maxYVec)
                  (i32x4.max_s
                    (local.get $zeroI32Vec)
                    (i32x4.add (local.get $cyVec) (v128.load offset=32 (local.get $pairPtr)))))
                (local.get $srcWVec))
              (i32.const 3))))
        (v128.store offset=16
          (local.get $syRowPtr)
          (i32x4.add
            (local.get $heightsPtrVec)
            (i32x4.shl
              (i32x4.mul
                (i32x4.min_s
                  (local.get $maxYVec)
                  (i32x4.max_s
                    (local.get $zeroI32Vec)
                    (i32x4.add (local.get $cyVec) (v128.load offset=48 (local.get $pairPtr)))))
                (local.get $srcWVec))
              (i32.const 3))))
        (local.set $pairPtr (i32.add (local.get $pairPtr) (i32.const 64)))
        (local.set $syRowPtr (i32.add (local.get $syRowPtr) (i32.const 32)))
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br_if $syPreLoop (i32.lt_s (local.get $s) (local.get $steps)))
      )

      (local.set $ox (i32.const 0))
      (loop $xLoop
        (local.set $cx (i32.add (local.get $ox) (local.get $border)))
        (local.set $cx (select (i32.const 0) (local.get $cx) (i32.lt_s (local.get $cx) (i32.const 0))))
        (local.set $cx (select (local.get $maxX) (local.get $cx) (i32.gt_s (local.get $cx) (local.get $maxX))))
        (local.set $cxVec (i32x4.splat (local.get $cx)))

        (local.set $rawH0
          (f64.load
            (i32.add
              (local.get $heightsPtr)
              (i32.shl (i32.add (local.get $cyRow) (local.get $cx)) (i32.const 3)))))
        (local.set $h0
          (select
            (local.get $rawH0)
            (f64.const 0.0)
            (f64.eq (f64.sub (local.get $rawH0) (local.get $rawH0)) (f64.const 0.0))))
        (local.set $h0Vec (f64x2.splat (local.get $h0)))

        (local.set $m01 (local.get $f64ZeroVec))
        (local.set $m23 (local.get $f64ZeroVec))
        (local.set $m45 (local.get $f64ZeroVec))
        (local.set $m67 (local.get $f64ZeroVec))
        (local.set $pairPtr (local.get $offsetsPtr))
        (local.set $syRowPtr (local.get $syRowBase))
        (local.set $rPtr (local.get $rDistPtr))
        (local.set $s (i32.const 0))

        (loop $sLoop
          (local.set $idx03
            (i32x4.add
              (v128.load (local.get $syRowPtr))
              (i32x4.shl
                (i32x4.min_s
                  (local.get $maxXVec)
                  (i32x4.max_s
                    (local.get $zeroI32Vec)
                    (i32x4.add (local.get $cxVec) (v128.load (local.get $pairPtr)))))
                (i32.const 3))))
          (local.set $idx47
            (i32x4.add
              (v128.load offset=16 (local.get $syRowPtr))
              (i32x4.shl
                (i32x4.min_s
                  (local.get $maxXVec)
                  (i32x4.max_s
                    (local.get $zeroI32Vec)
                    (i32x4.add (local.get $cxVec) (v128.load offset=16 (local.get $pairPtr)))))
                (i32.const 3))))

          (local.set $raw01
            (v128.load64_lane 1
              (i32x4.extract_lane 1 (local.get $idx03))
              (v128.load64_zero (i32x4.extract_lane 0 (local.get $idx03)))))
          (local.set $raw23
            (v128.load64_lane 1
              (i32x4.extract_lane 3 (local.get $idx03))
              (v128.load64_zero (i32x4.extract_lane 2 (local.get $idx03)))))
          (local.set $raw45
            (v128.load64_lane 1
              (i32x4.extract_lane 1 (local.get $idx47))
              (v128.load64_zero (i32x4.extract_lane 0 (local.get $idx47)))))
          (local.set $raw67
            (v128.load64_lane 1
              (i32x4.extract_lane 3 (local.get $idx47))
              (v128.load64_zero (i32x4.extract_lane 2 (local.get $idx47)))))

          (local.set $hs01
            (v128.bitselect
              (local.get $raw01)
              (local.get $h0Vec)
              (f64x2.eq (f64x2.sub (local.get $raw01) (local.get $raw01)) (local.get $f64ZeroVec))))
          (local.set $hs23
            (v128.bitselect
              (local.get $raw23)
              (local.get $h0Vec)
              (f64x2.eq (f64x2.sub (local.get $raw23) (local.get $raw23)) (local.get $f64ZeroVec))))
          (local.set $hs45
            (v128.bitselect
              (local.get $raw45)
              (local.get $h0Vec)
              (f64x2.eq (f64x2.sub (local.get $raw45) (local.get $raw45)) (local.get $f64ZeroVec))))
          (local.set $hs67
            (v128.bitselect
              (local.get $raw67)
              (local.get $h0Vec)
              (f64x2.eq (f64x2.sub (local.get $raw67) (local.get $raw67)) (local.get $f64ZeroVec))))

          (local.set $rDistVec (v128.load64_splat (local.get $rPtr)))

          (local.set $m01
            (f64x2.max
              (local.get $m01)
              (f64x2.div (f64x2.sub (local.get $hs01) (local.get $h0Vec)) (local.get $rDistVec))))
          (local.set $m23
            (f64x2.max
              (local.get $m23)
              (f64x2.div (f64x2.sub (local.get $hs23) (local.get $h0Vec)) (local.get $rDistVec))))
          (local.set $m45
            (f64x2.max
              (local.get $m45)
              (f64x2.div (f64x2.sub (local.get $hs45) (local.get $h0Vec)) (local.get $rDistVec))))
          (local.set $m67
            (f64x2.max
              (local.get $m67)
              (f64x2.div (f64x2.sub (local.get $hs67) (local.get $h0Vec)) (local.get $rDistVec))))

          (local.set $pairPtr (i32.add (local.get $pairPtr) (i32.const 64)))
          (local.set $syRowPtr (i32.add (local.get $syRowPtr) (i32.const 32)))
          (local.set $rPtr (i32.add (local.get $rPtr) (i32.const 8)))
          (local.set $s (i32.add (local.get $s) (i32.const 1)))
          (br_if $sLoop (i32.lt_s (local.get $s) (local.get $steps)))
        )

        (local.set $o01
          (v128.bitselect
            (local.get $oneVec)
            (f64x2.div
              (local.get $m01)
              (f64x2.sqrt (f64x2.add (local.get $oneVec) (f64x2.mul (local.get $m01) (local.get $m01)))))
            (f64x2.ge (local.get $m01) (local.get $threshVec))))
        (local.set $o23
          (v128.bitselect
            (local.get $oneVec)
            (f64x2.div
              (local.get $m23)
              (f64x2.sqrt (f64x2.add (local.get $oneVec) (f64x2.mul (local.get $m23) (local.get $m23)))))
            (f64x2.ge (local.get $m23) (local.get $threshVec))))
        (local.set $o45
          (v128.bitselect
            (local.get $oneVec)
            (f64x2.div
              (local.get $m45)
              (f64x2.sqrt (f64x2.add (local.get $oneVec) (f64x2.mul (local.get $m45) (local.get $m45)))))
            (f64x2.ge (local.get $m45) (local.get $threshVec))))
        (local.set $o67
          (v128.bitselect
            (local.get $oneVec)
            (f64x2.div
              (local.get $m67)
              (f64x2.sqrt (f64x2.add (local.get $oneVec) (f64x2.mul (local.get $m67) (local.get $m67)))))
            (f64x2.ge (local.get $m67) (local.get $threshVec))))

        ;; Strictly left-associative k=0..7 summation matching TS loop for 0-ULP parity
        (local.set $occ
          (f64.add
            (f64.add
              (f64.add
                (f64.add
                  (f64.add
                    (f64.add
                      (f64.add
                        (f64x2.extract_lane 0 (local.get $o01))
                        (f64x2.extract_lane 1 (local.get $o01)))
                      (f64x2.extract_lane 0 (local.get $o23)))
                    (f64x2.extract_lane 1 (local.get $o23)))
                  (f64x2.extract_lane 0 (local.get $o45)))
                (f64x2.extract_lane 1 (local.get $o45)))
              (f64x2.extract_lane 0 (local.get $o67)))
            (f64x2.extract_lane 1 (local.get $o67))))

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
