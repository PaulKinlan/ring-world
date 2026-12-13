;; Zero-import Fixed-Width v128 (f32x4) SIMD WebAssembly kernel for packages/sim/src/digging/.
;; Accelerates:
;;   1) rayAabbBatchSimd / rayAabbBatchScalar   -- 4-wide f32x4 ray-vs-AABB slab culling + hit compaction
;;   2) sampleChunkSdfBatchSimd / Scalar        -- 4-wide f32x4 trilinear dequantised SDF evaluation over a 16^3 i8 chunk
;; Strictly <= 4,096 B, 0 imports, static 1-page memory (64 KiB, 0 memory.grow), Fixed-Width v128 only (zero Relaxed SIMD).
;;
;; Memory layout (single static 64 KiB page, ends at 57,344 B = 0xE000):
;;   0x0000 .. 0x0FFF : chunkSdf   i8[4096]   (4096 B) [offset=0,     idx=(lh<<8)|(lu<<4)|ls]
;;   0x1000 .. 0x1FFF : boxMinS    f32[1024]  (4096 B) [offset=4096,  16-B aligned]
;;   0x2000 .. 0x2FFF : boxMaxS    f32[1024]  (4096 B) [offset=8192,  16-B aligned]
;;   0x3000 .. 0x3FFF : boxMinU    f32[1024]  (4096 B) [offset=12288, 16-B aligned]
;;   0x4000 .. 0x4FFF : boxMaxU    f32[1024]  (4096 B) [offset=16384, 16-B aligned]
;;   0x5000 .. 0x5FFF : boxMinH    f32[1024]  (4096 B) [offset=20480, 16-B aligned]
;;   0x6000 .. 0x6FFF : boxMaxH    f32[1024]  (4096 B) [offset=24576, 16-B aligned]
;;   0x7000 .. 0x7FFF : outHitIdx  i32[1024]  (4096 B) [offset=28672]
;;   0x8000 .. 0x8FFF : outTEnter  f32[1024]  (4096 B) [offset=32768]
;;   0x9000 .. 0x9FFF : outTExit   f32[1024]  (4096 B) [offset=36864]
;;   0xA000 .. 0xAFFF : ptsS       f32[1024]  (4096 B) [offset=40960, 16-B aligned]
;;   0xB000 .. 0xBFFF : ptsU       f32[1024]  (4096 B) [offset=45056, 16-B aligned]
;;   0xC000 .. 0xCFFF : ptsH       f32[1024]  (4096 B) [offset=49152, 16-B aligned]
;;   0xD000 .. 0xDFFF : outSdf     f32[1024]  (4096 B) [offset=53248, 16-B aligned]

(module
  (memory (export "mem") 1 1)

  (global $EPS f32 (f32.const 1e-12))
  (global $ONE f32 (f32.const 1.0))
  (global $ZERO f32 (f32.const 0.0))
  (global $MAX15 f32 (f32.const 15.0))
  ;; VOLUME_BAND_M / VOLUME_SDF_MAX = 2 / 127
  (global $DEQUANT f32 (f32.const 0.015748031496062992))

  ;; Helper: clamp single f32 to [0, 15] mapping NaN -> 0 (matches f32x4.pmax/pmin).
  (func $clamp15 (param $x f32) (result f32)
    (local $c f32)
    (local.set $c (select (local.get $x) (global.get $ZERO) (f32.lt (global.get $ZERO) (local.get $x))))
    (select (local.get $c) (global.get $MAX15) (f32.lt (local.get $c) (global.get $MAX15))))

  ;; Helper: clamp i8 sdf value to [-127, 127] and convert to f32.
  (func $load_sdf_f32 (param $addr i32) (result f32)
    (local $q i32)
    (local.set $q (i32.load8_s (local.get $addr)))
    (f32.convert_i32_s (select (local.get $q) (i32.const -127) (i32.gt_s (local.get $q) (i32.const -127)))))

  ;; Helper: scalar single-box slab test + append if hit; returns updated hitCount.
  (func $slab_one
    (param $i i32)
    (param $off i32)
    (param $ox f32)
    (param $oy f32)
    (param $oz f32)
    (param $hasX i32)
    (param $hasY i32)
    (param $hasZ i32)
    (param $invX f32)
    (param $invY f32)
    (param $invZ f32)
    (param $tMin f32)
    (param $tMax f32)
    (param $hits i32)
    (result i32)
    (local $lo f32)
    (local $hi f32)
    (local $b0 f32)
    (local $b1 f32)
    (local $t0 f32)
    (local $t1 f32)
    (local $hOff i32)

    (local.set $lo (local.get $tMin))
    (local.set $hi (local.get $tMax))

    (local.set $b0 (f32.load offset=4096 (local.get $off)))
    (local.set $b1 (f32.load offset=8192 (local.get $off)))
    (if (local.get $hasX)
      (then
        (local.set $t0 (f32.mul (f32.sub (local.get $b0) (local.get $ox)) (local.get $invX)))
        (local.set $t1 (f32.mul (f32.sub (local.get $b1) (local.get $ox)) (local.get $invX)))
        (local.set $lo (f32.max (local.get $lo) (f32.min (local.get $t0) (local.get $t1))))
        (local.set $hi (f32.min (local.get $hi) (f32.max (local.get $t0) (local.get $t1)))))
      (else
        (if (i32.eqz (i32.and (f32.ge (local.get $ox) (local.get $b0)) (f32.le (local.get $ox) (local.get $b1))))
          (then (return (local.get $hits))))))

    (local.set $b0 (f32.load offset=12288 (local.get $off)))
    (local.set $b1 (f32.load offset=16384 (local.get $off)))
    (if (local.get $hasY)
      (then
        (local.set $t0 (f32.mul (f32.sub (local.get $b0) (local.get $oy)) (local.get $invY)))
        (local.set $t1 (f32.mul (f32.sub (local.get $b1) (local.get $oy)) (local.get $invY)))
        (local.set $lo (f32.max (local.get $lo) (f32.min (local.get $t0) (local.get $t1))))
        (local.set $hi (f32.min (local.get $hi) (f32.max (local.get $t0) (local.get $t1)))))
      (else
        (if (i32.eqz (i32.and (f32.ge (local.get $oy) (local.get $b0)) (f32.le (local.get $oy) (local.get $b1))))
          (then (return (local.get $hits))))))

    (local.set $b0 (f32.load offset=20480 (local.get $off)))
    (local.set $b1 (f32.load offset=24576 (local.get $off)))
    (if (local.get $hasZ)
      (then
        (local.set $t0 (f32.mul (f32.sub (local.get $b0) (local.get $oz)) (local.get $invZ)))
        (local.set $t1 (f32.mul (f32.sub (local.get $b1) (local.get $oz)) (local.get $invZ)))
        (local.set $lo (f32.max (local.get $lo) (f32.min (local.get $t0) (local.get $t1))))
        (local.set $hi (f32.min (local.get $hi) (f32.max (local.get $t0) (local.get $t1)))))
      (else
        (if (i32.eqz (i32.and (f32.ge (local.get $oz) (local.get $b0)) (f32.le (local.get $oz) (local.get $b1))))
          (then (return (local.get $hits))))))

    (if (f32.le (local.get $lo) (local.get $hi))
      (then
        (local.set $hOff (i32.shl (local.get $hits) (i32.const 2)))
        (i32.store offset=28672 (local.get $hOff) (local.get $i))
        (f32.store offset=32768 (local.get $hOff) (local.get $lo))
        (f32.store offset=36864 (local.get $hOff) (local.get $hi))
        (return (i32.add (local.get $hits) (i32.const 1)))))
    (local.get $hits))

  ;; Export 1: Fixed-Width v128 f32x4 4-wide ray-AABB slab intersection + hit compaction.
  (func (export "rayAabbBatchSimd")
    (param $count i32)
    (param $ox f32)
    (param $oy f32)
    (param $oz f32)
    (param $dx f32)
    (param $dy f32)
    (param $dz f32)
    (param $tMin f32)
    (param $tMax f32)
    (result i32)
    (local $i i32)
    (local $limit4 i32)
    (local $off i32)
    (local $hits i32)
    (local $hOff i32)
    (local $hasX i32)
    (local $hasY i32)
    (local $hasZ i32)
    (local $invX f32)
    (local $invY f32)
    (local $invZ f32)
    (local $vOx v128)
    (local $vOy v128)
    (local $vOz v128)
    (local $vInvX v128)
    (local $vInvY v128)
    (local $vInvZ v128)
    (local $vTMin v128)
    (local $vTMax v128)
    (local $vAllOnes v128)
    (local $vLo v128)
    (local $vHi v128)
    (local $vValid v128)
    (local $vB0 v128)
    (local $vB1 v128)
    (local $vT0 v128)
    (local $vT1 v128)
    (local $mask i32)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.eqz (f32.le (local.get $tMin) (local.get $tMax))))
      (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 1024))
      (then (local.set $count (i32.const 1024))))

    (local.set $hasX (f32.gt (f32.abs (local.get $dx)) (global.get $EPS)))
    (local.set $hasY (f32.gt (f32.abs (local.get $dy)) (global.get $EPS)))
    (local.set $hasZ (f32.gt (f32.abs (local.get $dz)) (global.get $EPS)))
    (local.set $invX (select (f32.div (global.get $ONE) (local.get $dx)) (global.get $ZERO) (local.get $hasX)))
    (local.set $invY (select (f32.div (global.get $ONE) (local.get $dy)) (global.get $ZERO) (local.get $hasY)))
    (local.set $invZ (select (f32.div (global.get $ONE) (local.get $dz)) (global.get $ZERO) (local.get $hasZ)))

    (local.set $vOx (f32x4.splat (local.get $ox)))
    (local.set $vOy (f32x4.splat (local.get $oy)))
    (local.set $vOz (f32x4.splat (local.get $oz)))
    (local.set $vInvX (f32x4.splat (local.get $invX)))
    (local.set $vInvY (f32x4.splat (local.get $invY)))
    (local.set $vInvZ (f32x4.splat (local.get $invZ)))
    (local.set $vTMin (f32x4.splat (local.get $tMin)))
    (local.set $vTMax (f32x4.splat (local.get $tMax)))
    (local.set $vAllOnes (i32x4.splat (i32.const -1)))

    (local.set $hits (i32.const 0))
    (local.set $i (i32.const 0))
    (local.set $limit4 (i32.and (local.get $count) (i32.const -4)))

    (if (i32.gt_s (local.get $limit4) (i32.const 0))
      (then
        (loop $simd_loop
          (local.set $off (i32.shl (local.get $i) (i32.const 2)))
          (local.set $vLo (local.get $vTMin))
          (local.set $vHi (local.get $vTMax))
          (local.set $vValid (local.get $vAllOnes))

          ;; X (s) slab
          (local.set $vB0 (v128.load offset=4096 align=16 (local.get $off)))
          (local.set $vB1 (v128.load offset=8192 align=16 (local.get $off)))
          (if (local.get $hasX)
            (then
              (local.set $vT0 (f32x4.mul (f32x4.sub (local.get $vB0) (local.get $vOx)) (local.get $vInvX)))
              (local.set $vT1 (f32x4.mul (f32x4.sub (local.get $vB1) (local.get $vOx)) (local.get $vInvX)))
              (local.set $vLo (f32x4.max (local.get $vLo) (f32x4.min (local.get $vT0) (local.get $vT1))))
              (local.set $vHi (f32x4.min (local.get $vHi) (f32x4.max (local.get $vT0) (local.get $vT1)))))
            (else
              (local.set $vValid
                (v128.and (local.get $vValid)
                  (v128.and (f32x4.ge (local.get $vOx) (local.get $vB0)) (f32x4.le (local.get $vOx) (local.get $vB1)))))))

          ;; Y (u) slab
          (local.set $vB0 (v128.load offset=12288 align=16 (local.get $off)))
          (local.set $vB1 (v128.load offset=16384 align=16 (local.get $off)))
          (if (local.get $hasY)
            (then
              (local.set $vT0 (f32x4.mul (f32x4.sub (local.get $vB0) (local.get $vOy)) (local.get $vInvY)))
              (local.set $vT1 (f32x4.mul (f32x4.sub (local.get $vB1) (local.get $vOy)) (local.get $vInvY)))
              (local.set $vLo (f32x4.max (local.get $vLo) (f32x4.min (local.get $vT0) (local.get $vT1))))
              (local.set $vHi (f32x4.min (local.get $vHi) (f32x4.max (local.get $vT0) (local.get $vT1)))))
            (else
              (local.set $vValid
                (v128.and (local.get $vValid)
                  (v128.and (f32x4.ge (local.get $vOy) (local.get $vB0)) (f32x4.le (local.get $vOy) (local.get $vB1)))))))

          ;; Z (h) slab
          (local.set $vB0 (v128.load offset=20480 align=16 (local.get $off)))
          (local.set $vB1 (v128.load offset=24576 align=16 (local.get $off)))
          (if (local.get $hasZ)
            (then
              (local.set $vT0 (f32x4.mul (f32x4.sub (local.get $vB0) (local.get $vOz)) (local.get $vInvZ)))
              (local.set $vT1 (f32x4.mul (f32x4.sub (local.get $vB1) (local.get $vOz)) (local.get $vInvZ)))
              (local.set $vLo (f32x4.max (local.get $vLo) (f32x4.min (local.get $vT0) (local.get $vT1))))
              (local.set $vHi (f32x4.min (local.get $vHi) (f32x4.max (local.get $vT0) (local.get $vT1)))))
            (else
              (local.set $vValid
                (v128.and (local.get $vValid)
                  (v128.and (f32x4.ge (local.get $vOz) (local.get $vB0)) (f32x4.le (local.get $vOz) (local.get $vB1)))))))

          (if (local.tee $mask (i32x4.bitmask (v128.and (local.get $vValid) (f32x4.le (local.get $vLo) (local.get $vHi)))))
            (then
              (if (i32.and (local.get $mask) (i32.const 1))
                (then
                  (local.set $hOff (i32.shl (local.get $hits) (i32.const 2)))
                  (i32.store offset=28672 (local.get $hOff) (local.get $i))
                  (f32.store offset=32768 (local.get $hOff) (f32x4.extract_lane 0 (local.get $vLo)))
                  (f32.store offset=36864 (local.get $hOff) (f32x4.extract_lane 0 (local.get $vHi)))
                  (local.set $hits (i32.add (local.get $hits) (i32.const 1)))))
              (if (i32.and (local.get $mask) (i32.const 2))
                (then
                  (local.set $hOff (i32.shl (local.get $hits) (i32.const 2)))
                  (i32.store offset=28672 (local.get $hOff) (i32.add (local.get $i) (i32.const 1)))
                  (f32.store offset=32768 (local.get $hOff) (f32x4.extract_lane 1 (local.get $vLo)))
                  (f32.store offset=36864 (local.get $hOff) (f32x4.extract_lane 1 (local.get $vHi)))
                  (local.set $hits (i32.add (local.get $hits) (i32.const 1)))))
              (if (i32.and (local.get $mask) (i32.const 4))
                (then
                  (local.set $hOff (i32.shl (local.get $hits) (i32.const 2)))
                  (i32.store offset=28672 (local.get $hOff) (i32.add (local.get $i) (i32.const 2)))
                  (f32.store offset=32768 (local.get $hOff) (f32x4.extract_lane 2 (local.get $vLo)))
                  (f32.store offset=36864 (local.get $hOff) (f32x4.extract_lane 2 (local.get $vHi)))
                  (local.set $hits (i32.add (local.get $hits) (i32.const 1)))))
              (if (i32.and (local.get $mask) (i32.const 8))
                (then
                  (local.set $hOff (i32.shl (local.get $hits) (i32.const 2)))
                  (i32.store offset=28672 (local.get $hOff) (i32.add (local.get $i) (i32.const 3)))
                  (f32.store offset=32768 (local.get $hOff) (f32x4.extract_lane 3 (local.get $vLo)))
                  (f32.store offset=36864 (local.get $hOff) (f32x4.extract_lane 3 (local.get $vHi)))
                  (local.set $hits (i32.add (local.get $hits) (i32.const 1)))))))

          (br_if $simd_loop (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 4))) (local.get $limit4))))))

    (if (i32.lt_s (local.get $i) (local.get $count))
      (then
        (loop $tail_loop
          (local.set $hits
            (call $slab_one (local.get $i) (i32.shl (local.get $i) (i32.const 2))
              (local.get $ox) (local.get $oy) (local.get $oz)
              (local.get $hasX) (local.get $hasY) (local.get $hasZ)
              (local.get $invX) (local.get $invY) (local.get $invZ)
              (local.get $tMin) (local.get $tMax) (local.get $hits)))
          (br_if $tail_loop (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $count))))))

    (local.get $hits))

  ;; Export 2: Scalar WASM ray-AABB slab baseline for apples-to-apples ABBA benchmarking.
  (func (export "rayAabbBatchScalar")
    (param $count i32)
    (param $ox f32)
    (param $oy f32)
    (param $oz f32)
    (param $dx f32)
    (param $dy f32)
    (param $dz f32)
    (param $tMin f32)
    (param $tMax f32)
    (result i32)
    (local $i i32)
    (local $hits i32)
    (local $hasX i32)
    (local $hasY i32)
    (local $hasZ i32)
    (local $invX f32)
    (local $invY f32)
    (local $invZ f32)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.eqz (f32.le (local.get $tMin) (local.get $tMax))))
      (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 1024))
      (then (local.set $count (i32.const 1024))))

    (local.set $hasX (f32.gt (f32.abs (local.get $dx)) (global.get $EPS)))
    (local.set $hasY (f32.gt (f32.abs (local.get $dy)) (global.get $EPS)))
    (local.set $hasZ (f32.gt (f32.abs (local.get $dz)) (global.get $EPS)))
    (local.set $invX (select (f32.div (global.get $ONE) (local.get $dx)) (global.get $ZERO) (local.get $hasX)))
    (local.set $invY (select (f32.div (global.get $ONE) (local.get $dy)) (global.get $ZERO) (local.get $hasY)))
    (local.set $invZ (select (f32.div (global.get $ONE) (local.get $dz)) (global.get $ZERO) (local.get $hasZ)))

    (local.set $hits (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $sc_loop
      (local.set $hits
        (call $slab_one (local.get $i) (i32.shl (local.get $i) (i32.const 2))
          (local.get $ox) (local.get $oy) (local.get $oz)
          (local.get $hasX) (local.get $hasY) (local.get $hasZ)
          (local.get $invX) (local.get $invY) (local.get $invZ)
          (local.get $tMin) (local.get $tMax) (local.get $hits)))
      (br_if $sc_loop (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $count))))
    (local.get $hits))

  ;; Helper: scalar trilinear sample for one point index.
  (func $sample_one (param $off i32)
    (local $cs f32)
    (local $cu f32)
    (local $ch f32)
    (local $ls0 i32)
    (local $lu0 i32)
    (local $lh0 i32)
    (local $fs f32)
    (local $fu f32)
    (local $fh f32)
    (local $b i32)
    (local $d00 f32)
    (local $d10 f32)
    (local $d01 f32)
    (local $d11 f32)
    (local $d0 f32)
    (local $d1 f32)
    (local $c0 f32)

    (local.set $cs (call $clamp15 (f32.load offset=40960 (local.get $off))))
    (local.set $cu (call $clamp15 (f32.load offset=45056 (local.get $off))))
    (local.set $ch (call $clamp15 (f32.load offset=49152 (local.get $off))))
    (local.set $ls0 (i32.trunc_sat_f32_s (f32.floor (local.get $cs))))
    (local.set $lu0 (i32.trunc_sat_f32_s (f32.floor (local.get $cu))))
    (local.set $lh0 (i32.trunc_sat_f32_s (f32.floor (local.get $ch))))
    (if (i32.gt_s (local.get $ls0) (i32.const 14)) (then (local.set $ls0 (i32.const 14))))
    (if (i32.gt_s (local.get $lu0) (i32.const 14)) (then (local.set $lu0 (i32.const 14))))
    (if (i32.gt_s (local.get $lh0) (i32.const 14)) (then (local.set $lh0 (i32.const 14))))
    (local.set $fs (f32.sub (local.get $cs) (f32.convert_i32_s (local.get $ls0))))
    (local.set $fu (f32.sub (local.get $cu) (f32.convert_i32_s (local.get $lu0))))
    (local.set $fh (f32.sub (local.get $ch) (f32.convert_i32_s (local.get $lh0))))
    (local.set $b
      (i32.or
        (i32.or (i32.shl (local.get $lh0) (i32.const 8)) (i32.shl (local.get $lu0) (i32.const 4)))
        (local.get $ls0)))

    (local.set $c0 (call $load_sdf_f32 (local.get $b)))
    (local.set $d00 (f32.add (local.get $c0) (f32.mul (f32.sub (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 1))) (local.get $c0)) (local.get $fs))))
    (local.set $c0 (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 16))))
    (local.set $d10 (f32.add (local.get $c0) (f32.mul (f32.sub (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 17))) (local.get $c0)) (local.get $fs))))
    (local.set $c0 (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 256))))
    (local.set $d01 (f32.add (local.get $c0) (f32.mul (f32.sub (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 257))) (local.get $c0)) (local.get $fs))))
    (local.set $c0 (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 272))))
    (local.set $d11 (f32.add (local.get $c0) (f32.mul (f32.sub (call $load_sdf_f32 (i32.add (local.get $b) (i32.const 273))) (local.get $c0)) (local.get $fs))))

    (local.set $d0 (f32.add (local.get $d00) (f32.mul (f32.sub (local.get $d10) (local.get $d00)) (local.get $fu))))
    (local.set $d1 (f32.add (local.get $d01) (f32.mul (f32.sub (local.get $d11) (local.get $d01)) (local.get $fu))))
    (f32.store offset=53248 (local.get $off)
      (f32.mul (f32.add (local.get $d0) (f32.mul (f32.sub (local.get $d1) (local.get $d0)) (local.get $fh))) (global.get $DEQUANT))))

  ;; Export 3: Fixed-Width v128 f32x4 4-wide trilinear chunk SDF batch evaluation.
  ;; Uses 4x v128.load16_lane + i8x16.shuffle deinterleave + i16x8.extend_low_i8x16_s to load
  ;; and clamp 8 corners across 4 points with half the loads and zero helper calls.
  (func (export "sampleChunkSdfBatchSimd")
    (param $count i32)
    (local $i i32)
    (local $limit4 i32)
    (local $off i32)
    (local $vZero v128)
    (local $vMax15 v128)
    (local $vMax14i v128)
    (local $vMin127i16 v128)
    (local $vScale v128)
    (local $vCs v128)
    (local $vCu v128)
    (local $vCh v128)
    (local $vLs0 v128)
    (local $vLu0 v128)
    (local $vLh0 v128)
    (local $vFs v128)
    (local $vFu v128)
    (local $vFh v128)
    (local $vBase v128)
    (local $b0 i32)
    (local $b1 i32)
    (local $b2 i32)
    (local $b3 i32)
    (local $vPair v128)
    (local $vI16 v128)
    (local $vA v128)
    (local $v00 v128)
    (local $v10 v128)
    (local $v01 v128)
    (local $v11 v128)
    (local $v0 v128)
    (local $v1 v128)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 1024))
      (then (local.set $count (i32.const 1024))))

    (local.set $vZero (f32x4.splat (global.get $ZERO)))
    (local.set $vMax15 (f32x4.splat (global.get $MAX15)))
    (local.set $vMax14i (i32x4.splat (i32.const 14)))
    (local.set $vMin127i16 (i16x8.splat (i32.const -127)))
    (local.set $vScale (f32x4.splat (global.get $DEQUANT)))

    (local.set $i (i32.const 0))
    (local.set $limit4 (i32.and (local.get $count) (i32.const -4)))

    (if (i32.gt_s (local.get $limit4) (i32.const 0))
      (then
        (loop $sdf_simd
          (local.set $off (i32.shl (local.get $i) (i32.const 2)))
          (local.set $vCs (f32x4.pmin (local.get $vMax15) (f32x4.pmax (local.get $vZero) (v128.load offset=40960 align=16 (local.get $off)))))
          (local.set $vCu (f32x4.pmin (local.get $vMax15) (f32x4.pmax (local.get $vZero) (v128.load offset=45056 align=16 (local.get $off)))))
          (local.set $vCh (f32x4.pmin (local.get $vMax15) (f32x4.pmax (local.get $vZero) (v128.load offset=49152 align=16 (local.get $off)))))

          (local.set $vLs0 (i32x4.min_s (i32x4.trunc_sat_f32x4_s (f32x4.floor (local.get $vCs))) (local.get $vMax14i)))
          (local.set $vLu0 (i32x4.min_s (i32x4.trunc_sat_f32x4_s (f32x4.floor (local.get $vCu))) (local.get $vMax14i)))
          (local.set $vLh0 (i32x4.min_s (i32x4.trunc_sat_f32x4_s (f32x4.floor (local.get $vCh))) (local.get $vMax14i)))

          (local.set $vFs (f32x4.sub (local.get $vCs) (f32x4.convert_i32x4_s (local.get $vLs0))))
          (local.set $vFu (f32x4.sub (local.get $vCu) (f32x4.convert_i32x4_s (local.get $vLu0))))
          (local.set $vFh (f32x4.sub (local.get $vCh) (f32x4.convert_i32x4_s (local.get $vLh0))))

          (local.set $vBase
            (v128.or
              (v128.or (i32x4.shl (local.get $vLh0) (i32.const 8)) (i32x4.shl (local.get $vLu0) (i32.const 4)))
              (local.get $vLs0)))
          (local.set $b0 (i32x4.extract_lane 0 (local.get $vBase)))
          (local.set $b1 (i32x4.extract_lane 1 (local.get $vBase)))
          (local.set $b2 (i32x4.extract_lane 2 (local.get $vBase)))
          (local.set $b3 (i32x4.extract_lane 3 (local.get $vBase)))

          ;; Row (lu0, lh0): load [c000, c100] pairs for 4 points via 4x v128.load16_lane.
          (local.set $vPair (v128.load16_lane offset=0 align=1 0 (local.get $b0) (local.get $vZero)))
          (local.set $vPair (v128.load16_lane offset=0 align=1 1 (local.get $b1) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=0 align=1 2 (local.get $b2) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=0 align=1 3 (local.get $b3) (local.get $vPair)))
          (local.set $vI16
            (i16x8.max_s
              (i16x8.extend_low_i8x16_s (i8x16.shuffle 0 2 4 6 1 3 5 7 0 0 0 0 0 0 0 0 (local.get $vPair) (local.get $vPair)))
              (local.get $vMin127i16)))
          (local.set $vA (f32x4.convert_i32x4_s (i32x4.extend_low_i16x8_s (local.get $vI16))))
          (local.set $v00
            (f32x4.add (local.get $vA)
              (f32x4.mul
                (f32x4.sub (f32x4.convert_i32x4_s (i32x4.extend_high_i16x8_s (local.get $vI16))) (local.get $vA))
                (local.get $vFs))))

          ;; Row (lu0+1, lh0): offset=16
          (local.set $vPair (v128.load16_lane offset=16 align=1 0 (local.get $b0) (local.get $vZero)))
          (local.set $vPair (v128.load16_lane offset=16 align=1 1 (local.get $b1) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=16 align=1 2 (local.get $b2) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=16 align=1 3 (local.get $b3) (local.get $vPair)))
          (local.set $vI16
            (i16x8.max_s
              (i16x8.extend_low_i8x16_s (i8x16.shuffle 0 2 4 6 1 3 5 7 0 0 0 0 0 0 0 0 (local.get $vPair) (local.get $vPair)))
              (local.get $vMin127i16)))
          (local.set $vA (f32x4.convert_i32x4_s (i32x4.extend_low_i16x8_s (local.get $vI16))))
          (local.set $v10
            (f32x4.add (local.get $vA)
              (f32x4.mul
                (f32x4.sub (f32x4.convert_i32x4_s (i32x4.extend_high_i16x8_s (local.get $vI16))) (local.get $vA))
                (local.get $vFs))))

          ;; Row (lu0, lh0+1): offset=256
          (local.set $vPair (v128.load16_lane offset=256 align=1 0 (local.get $b0) (local.get $vZero)))
          (local.set $vPair (v128.load16_lane offset=256 align=1 1 (local.get $b1) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=256 align=1 2 (local.get $b2) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=256 align=1 3 (local.get $b3) (local.get $vPair)))
          (local.set $vI16
            (i16x8.max_s
              (i16x8.extend_low_i8x16_s (i8x16.shuffle 0 2 4 6 1 3 5 7 0 0 0 0 0 0 0 0 (local.get $vPair) (local.get $vPair)))
              (local.get $vMin127i16)))
          (local.set $vA (f32x4.convert_i32x4_s (i32x4.extend_low_i16x8_s (local.get $vI16))))
          (local.set $v01
            (f32x4.add (local.get $vA)
              (f32x4.mul
                (f32x4.sub (f32x4.convert_i32x4_s (i32x4.extend_high_i16x8_s (local.get $vI16))) (local.get $vA))
                (local.get $vFs))))

          ;; Row (lu0+1, lh0+1): offset=272
          (local.set $vPair (v128.load16_lane offset=272 align=1 0 (local.get $b0) (local.get $vZero)))
          (local.set $vPair (v128.load16_lane offset=272 align=1 1 (local.get $b1) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=272 align=1 2 (local.get $b2) (local.get $vPair)))
          (local.set $vPair (v128.load16_lane offset=272 align=1 3 (local.get $b3) (local.get $vPair)))
          (local.set $vI16
            (i16x8.max_s
              (i16x8.extend_low_i8x16_s (i8x16.shuffle 0 2 4 6 1 3 5 7 0 0 0 0 0 0 0 0 (local.get $vPair) (local.get $vPair)))
              (local.get $vMin127i16)))
          (local.set $vA (f32x4.convert_i32x4_s (i32x4.extend_low_i16x8_s (local.get $vI16))))
          (local.set $v11
            (f32x4.add (local.get $vA)
              (f32x4.mul
                (f32x4.sub (f32x4.convert_i32x4_s (i32x4.extend_high_i16x8_s (local.get $vI16))) (local.get $vA))
                (local.get $vFs))))

          (local.set $v0 (f32x4.add (local.get $v00) (f32x4.mul (f32x4.sub (local.get $v10) (local.get $v00)) (local.get $vFu))))
          (local.set $v1 (f32x4.add (local.get $v01) (f32x4.mul (f32x4.sub (local.get $v11) (local.get $v01)) (local.get $vFu))))
          (v128.store offset=53248 align=16 (local.get $off)
            (f32x4.mul
              (f32x4.add (local.get $v0) (f32x4.mul (f32x4.sub (local.get $v1) (local.get $v0)) (local.get $vFh)))
              (local.get $vScale)))

          (br_if $sdf_simd (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 4))) (local.get $limit4))))))

    (if (i32.lt_s (local.get $i) (local.get $count))
      (then
        (loop $sdf_tail
          (call $sample_one (i32.shl (local.get $i) (i32.const 2)))
          (br_if $sdf_tail (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $count)))))))

  ;; Export 4: Scalar WASM trilinear chunk SDF baseline for apples-to-apples ABBA benchmarking.
  (func (export "sampleChunkSdfBatchScalar")
    (param $count i32)
    (local $i i32)
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 1024))
      (then (local.set $count (i32.const 1024))))
    (local.set $i (i32.const 0))
    (loop $sc_sdf
      (call $sample_one (i32.shl (local.get $i) (i32.const 2)))
      (br_if $sc_sdf (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $count))))))
