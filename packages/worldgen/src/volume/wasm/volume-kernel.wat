;; Hand-written WebAssembly Text (WAT) Fixed-Width v128 SIMD zero-import sparse volume kernel
;; for @arcward/worldgen/volume (issue #1513, Refs #5376, Design 64 / 70):
;;   - Strictly <= 4,096 bytes compiled, 0 imports, 0 Relaxed SIMD, bounded (memory 8 8).
;;
;; Memory layout (8 pages = 512 KiB):
;;   0      ..  4095 : SCAN_Q[1024 * 4] (i8; -128 = unedited corner)
;;   4096   .. 20479 : COL_GROUND[2048] (f64)
;;   20480  .. 36863 : COL_FOUND[2048] (f64)
;;   36864  .. 38911 : COL_SURF_MAT[2048] (u8)
;;   38912  .. 39167 : LS_TO_SRUN[64], LU_TO_URUN[64], LOCAL_S[64], LOCAL_U[64] (u8)
;;   39168  .. 39679 : SLAB_SDF_SLOT[128] (i32; -1 = unedited chunk)
;;   39680  .. 40191 : SLAB_MAT_SLOT[128] (i32; -1 = no material overrides)
;;   40960  .. 90111 : OUT_SDF[49152] (i8)
;;   90112  ..139263 : OUT_MAT[49152] (u8)
;;   139264 ..303103 : SLAB_SDF[40 * 4096] (i8)
;;   303104 ..466943 : SLAB_MAT[40 * 4096] (u8)

(module
  (memory (export "mem") 8 8)

  (global $v2 v128 (v128.const f64x2 2.0 2.0))
  (global $vn2 v128 (v128.const f64x2 -2.0 -2.0))
  (global $vhalf v128 (v128.const f64x2 0.5 0.5))
  (global $v127 v128 (v128.const f64x2 127.0 127.0))
  (global $v1 v128 (v128.const f64x2 1.0 1.0))
  (global $vinvQ v128 (v128.const f64x2 0.015748031496062992 0.015748031496062992))
  (global $vnInf v128 (v128.const f64x2 -inf -inf))

  (func $quantiseSdf (export "quantiseSdf") (param $d f64) (result i32)
    (local $v f64)
    (local $fl f64)
    (if (f64.ne (local.get $d) (local.get $d)) (then (return (i32.const 0))))
    (if (f64.ge (local.get $d) (f64.const 2.0)) (then (return (i32.const 127))))
    (if (f64.le (local.get $d) (f64.const -2.0)) (then (return (i32.const -127))))
    (local.set $v (f64.mul (f64.mul (local.get $d) (f64.const 0.5)) (f64.const 127.0)))
    (local.set $fl (f64.floor (local.get $v)))
    (if (f64.ge (f64.sub (local.get $v) (local.get $fl)) (f64.const 0.5))
      (then (local.set $fl (f64.add (local.get $fl) (f64.const 1.0)))))
    (i32.trunc_f64_s (local.get $fl)))

  (func $quantiseSdf2 (param $d v128) (result v128)
    (local $v v128) (local $fl v128)
    (local.set $d (f64x2.min (global.get $v2) (f64x2.max (global.get $vn2) (local.get $d))))
    (local.set $v (f64x2.mul (f64x2.mul (local.get $d) (global.get $vhalf)) (global.get $v127)))
    (local.set $fl (f64x2.floor (local.get $v)))
    (i32x4.trunc_sat_f64x2_s_zero
      (f64x2.add (local.get $fl)
        (v128.and (f64x2.ge (f64x2.sub (local.get $v) (local.get $fl)) (global.get $vhalf)) (global.get $v1)))))

  (func $colDensityAtH
    (param $h f64)
    (param $baseH f64)
    (param $foundH f64)
    (param $g01 v128)
    (param $g23 v128)
    (param $fsV v128)
    (param $fuV v128)
    (param $fs f64)
    (param $fu f64)
    (param $minVh i32)
    (param $lenH i32)
    (result f64)

    (local $vh0 f64) (local $fh f64) (local $vh0I i32)
    (local $ih0 i32) (local $ih1 i32) (local $baseD f64)
    (local $vh0V v128) (local $vh1V v128)
    (local $bBot v128) (local $bTop v128)
    (local $qBot v128) (local $qTop v128)
    (local $neBot v128) (local $neTop v128)
    (local $mU0 v128) (local $mU1 v128) (local $mD v128) (local $w f64)
    (local $dU0 v128) (local $dU1 v128) (local $dH v128) (local $dTrilin f64)
    (local $blended f64) (local $clampD f64)
    (local $c127 v128) (local $cn127 v128)

    (local.set $baseD (f64.sub (local.get $baseH) (local.get $h)))
    (local.set $vh0 (f64.floor (local.get $h)))
    (local.set $fh (f64.sub (local.get $h) (local.get $vh0)))
    (local.set $vh0I (i32.trunc_f64_s (local.get $vh0)))
    (local.set $ih0 (i32.sub (local.get $vh0I) (local.get $minVh)))
    (local.set $ih1 (i32.add (local.get $ih0) (i32.const 1)))

    (local.set $vh0V (f64x2.splat (local.get $vh0)))
    (local.set $vh1V (f64x2.add (local.get $vh0V) (global.get $v1)))
    (local.set $bBot
      (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23
        (call $quantiseSdf2 (f64x2.sub (local.get $g01) (local.get $vh0V)))
        (call $quantiseSdf2 (f64x2.sub (local.get $g23) (local.get $vh0V)))))
    (local.set $bTop
      (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23
        (call $quantiseSdf2 (f64x2.sub (local.get $g01) (local.get $vh1V)))
        (call $quantiseSdf2 (f64x2.sub (local.get $g23) (local.get $vh1V)))))

    (local.set $qBot (local.get $bBot))
    (if (i32.and (i32.ge_s (local.get $ih0) (i32.const 0)) (i32.lt_s (local.get $ih0) (local.get $lenH)))
      (then
        (local.set $qBot
          (i32x4.extend_low_i16x8_s (i16x8.extend_low_i8x16_s (v128.load32_zero (i32.shl (local.get $ih0) (i32.const 2))))))
        (local.set $qBot (v128.bitselect (local.get $bBot) (local.get $qBot) (i32x4.eq (local.get $qBot) (i32x4.splat (i32.const -128)))))))

    (local.set $qTop (local.get $bTop))
    (if (i32.and (i32.ge_s (local.get $ih1) (i32.const 0)) (i32.lt_s (local.get $ih1) (local.get $lenH)))
      (then
        (local.set $qTop
          (i32x4.extend_low_i16x8_s (i16x8.extend_low_i8x16_s (v128.load32_zero (i32.shl (local.get $ih1) (i32.const 2))))))
        (local.set $qTop (v128.bitselect (local.get $bTop) (local.get $qTop) (i32x4.eq (local.get $qTop) (i32x4.splat (i32.const -128)))))))

    (local.set $neBot (i32x4.ne (local.get $qBot) (local.get $bBot)))
    (local.set $neTop (i32x4.ne (local.get $qTop) (local.get $bTop)))
    (if (i32.eqz (v128.any_true (v128.or (local.get $neBot) (local.get $neTop))))
      (then (return (local.get $baseD))))

    (local.set $mU0
      (f64x2.add
        (v128.and (i8x16.shuffle 0 1 2 3 0 1 2 3 16 17 18 19 16 17 18 19 (local.get $neBot) (local.get $neTop)) (global.get $v1))
        (f64x2.mul
          (f64x2.sub
            (v128.and (i8x16.shuffle 4 5 6 7 4 5 6 7 20 21 22 23 20 21 22 23 (local.get $neBot) (local.get $neTop)) (global.get $v1))
            (v128.and (i8x16.shuffle 0 1 2 3 0 1 2 3 16 17 18 19 16 17 18 19 (local.get $neBot) (local.get $neTop)) (global.get $v1)))
          (local.get $fsV))))
    (local.set $mU1
      (f64x2.add
        (v128.and (i8x16.shuffle 8 9 10 11 8 9 10 11 24 25 26 27 24 25 26 27 (local.get $neBot) (local.get $neTop)) (global.get $v1))
        (f64x2.mul
          (f64x2.sub
            (v128.and (i8x16.shuffle 12 13 14 15 12 13 14 15 28 29 30 31 28 29 30 31 (local.get $neBot) (local.get $neTop)) (global.get $v1))
            (v128.and (i8x16.shuffle 8 9 10 11 8 9 10 11 24 25 26 27 24 25 26 27 (local.get $neBot) (local.get $neTop)) (global.get $v1)))
          (local.get $fsV))))
    (local.set $mD (f64x2.add (local.get $mU0) (f64x2.mul (f64x2.sub (local.get $mU1) (local.get $mU0)) (local.get $fuV))))
    (local.set $w (f64.add (f64x2.extract_lane 0 (local.get $mD)) (f64.mul (f64.sub (f64x2.extract_lane 1 (local.get $mD)) (f64x2.extract_lane 0 (local.get $mD))) (local.get $fh))))

    (if (f64.eq (local.get $w) (f64.const 0.0)) (then (return (local.get $baseD))))

    (local.set $c127 (i32x4.splat (i32.const 127)))
    (local.set $cn127 (i32x4.splat (i32.const -127)))
    (local.set $qBot (i32x4.max_s (local.get $cn127) (i32x4.min_s (local.get $c127) (local.get $qBot))))
    (local.set $qTop (i32x4.max_s (local.get $cn127) (i32x4.min_s (local.get $c127) (local.get $qTop))))

    ;; dU0 = [d00, d01] where d00 = lerp(d000, d100, fs), d01 = lerp(d001, d101, fs)
    (local.set $dU0
      (f64x2.add
        (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 0 1 2 3 16 17 18 19 0 1 2 3 16 17 18 19 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ))
        (f64x2.mul
          (f64x2.sub
            (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 4 5 6 7 20 21 22 23 4 5 6 7 20 21 22 23 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ))
            (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 0 1 2 3 16 17 18 19 0 1 2 3 16 17 18 19 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ)))
          (local.get $fsV))))
    ;; dU1 = [d10, d11] where d10 = lerp(d010, d110, fs), d11 = lerp(d011, d111, fs)
    (local.set $dU1
      (f64x2.add
        (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 8 9 10 11 24 25 26 27 8 9 10 11 24 25 26 27 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ))
        (f64x2.mul
          (f64x2.sub
            (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 12 13 14 15 28 29 30 31 12 13 14 15 28 29 30 31 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ))
            (f64x2.mul (f64x2.convert_low_i32x4_s (i8x16.shuffle 8 9 10 11 24 25 26 27 8 9 10 11 24 25 26 27 (local.get $qBot) (local.get $qTop))) (global.get $vinvQ)))
          (local.get $fsV))))
    (local.set $dH (f64x2.add (local.get $dU0) (f64x2.mul (f64x2.sub (local.get $dU1) (local.get $dU0)) (local.get $fuV))))
    (local.set $dTrilin (f64.add (f64x2.extract_lane 0 (local.get $dH)) (f64.mul (f64.sub (f64x2.extract_lane 1 (local.get $dH)) (f64x2.extract_lane 0 (local.get $dH))) (local.get $fh))))

    (local.set $blended
      (if (result f64) (f64.eq (local.get $w) (f64.const 1.0))
        (then (local.get $dTrilin))
        (else (f64.add (local.get $baseD) (f64.mul (local.get $w) (f64.sub (local.get $dTrilin) (local.get $baseD)))))))
    (if (i32.or (f64.ge (local.get $blended) (f64.const 2.0)) (f64.ge (local.get $blended) (local.get $baseD)))
      (then (return (local.get $blended))))
    (local.set $clampD (f64.sub (local.get $foundH) (local.get $h)))
    (if (f64.gt (local.get $blended) (local.get $clampD)) (then (return (local.get $blended))))
    (local.get $clampD))

  ;; Run groundWithVolume.heightAt topH -> botH scan (0.5 m steps) + 16-iter bisectSurface in WASM.
  (func (export "scanColumnSurface")
    (param $baseH f64)
    (param $foundH f64)
    (param $topH f64)
    (param $botH f64)
    (param $g00 f64)
    (param $g10 f64)
    (param $g01 f64)
    (param $g11 f64)
    (param $fs f64)
    (param $fu f64)
    (param $minVh i32)
    (param $lenH i32)
    (result f64)

    (local $prevH f64) (local $prevD f64) (local $h f64) (local $d f64)
    (local $lo f64) (local $hi f64) (local $mid f64) (local $iter i32)
    (local $g01V v128) (local $g23V v128) (local $fsV v128) (local $fuV v128)

    (local.set $g01V (f64x2.replace_lane 1 (f64x2.splat (local.get $g00)) (local.get $g10)))
    (local.set $g23V (f64x2.replace_lane 1 (f64x2.splat (local.get $g01)) (local.get $g11)))
    (local.set $fsV (f64x2.splat (local.get $fs)))
    (local.set $fuV (f64x2.splat (local.get $fu)))

    (local.set $prevH (local.get $topH))
    (local.set $prevD
      (call $colDensityAtH (local.get $topH) (local.get $baseH) (local.get $foundH)
        (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH)))
    (if (f64.ge (local.get $prevD) (f64.const 0.0)) (then (return (local.get $topH))))

    (local.set $h (f64.sub (local.get $topH) (f64.const 0.5)))
    (block $scanDone
      (loop $scanLp
        (br_if $scanDone (f64.lt (local.get $h) (local.get $botH)))
        (local.set $d
          (call $colDensityAtH (local.get $h) (local.get $baseH) (local.get $foundH)
            (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
            (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH)))
        (if (f64.ge (local.get $d) (f64.const 0.0))
          (then
            (local.set $hi (local.get $prevH))
            (local.set $lo (local.get $h))
            (local.set $iter (i32.const 0))
            (block $bDone
              (loop $bLp
                (br_if $bDone (i32.ge_s (local.get $iter) (i32.const 16)))
                (local.set $mid (f64.mul (f64.add (local.get $lo) (local.get $hi)) (f64.const 0.5)))
                (if (f64.ge
                      (call $colDensityAtH (local.get $mid) (local.get $baseH) (local.get $foundH)
                        (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
                        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH))
                      (f64.const 0.0))
                  (then (local.set $lo (local.get $mid)))
                  (else (local.set $hi (local.get $mid))))
                (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
                (br $bLp)))
            (return (local.get $lo))))
        (local.set $prevH (local.get $h))
        (local.set $prevD (local.get $d))
        (local.set $h (f64.sub (local.get $h) (f64.const 0.5)))
        (br $scanLp)))

    (if (i32.and (f64.gt (local.get $prevH) (local.get $botH)) (f64.lt (local.get $prevD) (f64.const 0.0)))
      (then
        (if (f64.ge
              (call $colDensityAtH (local.get $botH) (local.get $baseH) (local.get $foundH)
                (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
                (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH))
              (f64.const 0.0))
          (then
            (local.set $hi (local.get $prevH))
            (local.set $lo (local.get $botH))
            (local.set $iter (i32.const 0))
            (block $b2Done
              (loop $b2Lp
                (br_if $b2Done (i32.ge_s (local.get $iter) (i32.const 16)))
                (local.set $mid (f64.mul (f64.add (local.get $lo) (local.get $hi)) (f64.const 0.5)))
                (if (f64.ge
                      (call $colDensityAtH (local.get $mid) (local.get $baseH) (local.get $foundH)
                        (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
                        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH))
                      (f64.const 0.0))
                  (then (local.set $lo (local.get $mid)))
                  (else (local.set $hi (local.get $mid))))
                (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
                (br $b2Lp)))
            (return (local.get $lo))))
        (local.set $prevD
          (call $colDensityAtH (local.get $botH) (local.get $baseH) (local.get $foundH)
            (local.get $g01V) (local.get $g23V) (local.get $fsV) (local.get $fuV)
            (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH)))))

    (if (i32.and (f64.lt (local.get $prevD) (f64.const 0.0))
          (i32.and (f64.gt (local.get $botH) (local.get $foundH)) (f64.lt (local.get $baseH) (local.get $botH))))
      (then (return (local.get $baseH))))
    (local.get $foundH))

  ;; Dense 3D padded SDF + stratification fill into OUT_SDF (40960) and OUT_MAT (90112).
  (func (export "fillPaddedVoxels")
    (param $size i32)
    (param $originVh i32)
    (param $stride i32)
    (param $sRunCount i32)
    (param $uRunCount i32)
    (param $chBase i32)
    (param $storeHasEdits i32)
    (param $hasFoundBand i32)
    (param $foundationId i32)
    (param $rockId i32)
    (result i32)

    (local $lh i32) (local $lu i32) (local $ls i32)
    (local $vh i32) (local $vhF f64) (local $vhV v128)
    (local $ch i32) (local $localH i32)
    (local $chSlabOff i32) (local $uSlabOff i32) (local $slabFlat i32)
    (local $sdfSlot i32) (local $matSlot i32)
    (local $localU i32) (local $localS i32)
    (local $ci i32) (local $ciOff i32) (local $outIdx i32)
    (local $g f64) (local $f f64) (local $d f64)
    (local $vIdx i32) (local $ov i32)
    (local $hasEdits i32) (local $wroteMat i32) (local $rowHasEdits i32)
    (local $hasFoundV v128) (local $foundPair i32) (local $rockPair i32)
    (local $gV v128) (local $gMinus2 v128) (local $fV v128) (local $dV v128) (local $flV v128)
    (local $q32 v128) (local $fMask i32) (local $sMask i32)
    (local $m0 i32) (local $m1 i32) (local $endPair i32) (local $sRunOff i32)

    (local.set $hasEdits (i32.const 0))
    (local.set $outIdx (i32.const 0))
    (local.set $hasFoundV (i64x2.splat (select (i64.const -1) (i64.const 0) (local.get $hasFoundBand))))
    (local.set $foundPair (i32.or (local.get $foundationId) (i32.shl (local.get $foundationId) (i32.const 8))))
    (local.set $rockPair (i32.or (local.get $rockId) (i32.shl (local.get $rockId) (i32.const 8))))
    (local.set $endPair (i32.sub (local.get $size) (i32.const 1)))

    (local.set $lh (i32.const 0))
    (block $hDone
      (loop $hLp
        (br_if $hDone (i32.ge_s (local.get $lh) (local.get $size)))
        (local.set $vh (i32.add (local.get $originVh) (i32.mul (local.get $lh) (local.get $stride))))
        (local.set $vhF (f64.convert_i32_s (local.get $vh)))
        (local.set $vhV (f64x2.splat (local.get $vhF)))
        (local.set $ch (i32.shr_s (local.get $vh) (i32.const 4)))
        (local.set $localH (i32.sub (local.get $vh) (i32.shl (local.get $ch) (i32.const 4))))
        (local.set $chSlabOff (i32.mul (i32.mul (i32.sub (local.get $ch) (local.get $chBase)) (local.get $uRunCount)) (local.get $sRunCount)))

        (local.set $lu (i32.const 0))
        (block $uDone
          (loop $uLp
            (br_if $uDone (i32.ge_s (local.get $lu) (local.get $size)))
            (local.set $localU (i32.load8_u offset=39040 (local.get $lu)))
            (local.set $uSlabOff (i32.add (local.get $chSlabOff) (i32.mul (i32.load8_u offset=38976 (local.get $lu)) (local.get $sRunCount))))
            (local.set $ci (i32.mul (local.get $lu) (local.get $size)))

            (local.set $rowHasEdits (i32.const 0))
            (if (local.get $storeHasEdits)
              (then
                (local.set $ls (i32.const 0))
                (block $chkDone
                  (loop $chkLp
                    (br_if $chkDone (i32.ge_s (local.get $ls) (local.get $sRunCount)))
                    (if (i32.ge_s (i32.load offset=39168 (i32.shl (i32.add (local.get $uSlabOff) (local.get $ls)) (i32.const 2))) (i32.const 0))
                      (then
                        (local.set $rowHasEdits (i32.const 1))
                        (br $chkDone)))
                    (local.set $ls (i32.add (local.get $ls) (i32.const 1)))
                    (br $chkLp)))))

            (local.set $ls (i32.const 0))
            (if (i32.eqz (local.get $rowHasEdits))
              (then
                ;; Fast Fixed-Width v128 SIMD unedited-row path (2 voxels per step, 0-ULP exact, inlined quantiseSdf2).
                (block $simdDone
                  (loop $simdLp
                    (br_if $simdDone (i32.ge_s (local.get $ls) (local.get $endPair)))
                    (local.set $ciOff (i32.shl (local.get $ci) (i32.const 3)))
                    (local.set $gV (v128.load offset=4096 (local.get $ciOff)))
                    (local.set $dV (f64x2.min (global.get $v2) (f64x2.max (global.get $vn2) (f64x2.sub (local.get $gV) (local.get $vhV)))))
                    (local.set $dV (f64x2.mul (f64x2.mul (local.get $dV) (global.get $vhalf)) (global.get $v127)))
                    (local.set $flV (f64x2.floor (local.get $dV)))
                    (local.set $q32
                      (i32x4.trunc_sat_f64x2_s_zero
                        (f64x2.add (local.get $flV)
                          (v128.and (f64x2.ge (f64x2.sub (local.get $dV) (local.get $flV)) (global.get $vhalf)) (global.get $v1)))))
                    (i32.store16 offset=40960 (local.get $outIdx)
                      (i32.or
                        (i32.and (i32x4.extract_lane 0 (local.get $q32)) (i32.const 255))
                        (i32.shl (i32x4.extract_lane 1 (local.get $q32)) (i32.const 8))))
                    (local.set $gMinus2 (f64x2.sub (local.get $gV) (global.get $v2)))
                    (local.set $fV
                      (v128.bitselect
                        (v128.load offset=20480 (local.get $ciOff))
                        (global.get $vnInf)
                        (v128.or (local.get $hasFoundV) (f64x2.le (local.get $vhV) (local.get $gMinus2)))))
                    (local.set $fMask (i64x2.bitmask (f64x2.le (local.get $vhV) (f64x2.add (local.get $fV) (global.get $vhalf)))))
                    (local.set $sMask (i64x2.bitmask (f64x2.ge (local.get $vhV) (local.get $gMinus2))))
                    (if (i32.eq (local.get $fMask) (i32.const 3))
                      (then (i32.store16 offset=90112 (local.get $outIdx) (local.get $foundPair)))
                      (else
                        (if (i32.eqz (local.get $fMask))
                          (then
                            (if (i32.eqz (local.get $sMask))
                              (then (i32.store16 offset=90112 (local.get $outIdx) (local.get $rockPair)))
                              (else
                                (if (i32.eq (local.get $sMask) (i32.const 3))
                                  (then (i32.store16 offset=90112 (local.get $outIdx) (i32.load16_u offset=36864 (local.get $ci))))
                                  (else
                                    (local.set $m0 (select (i32.load8_u offset=36864 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 1))))
                                    (local.set $m1 (select (i32.load8_u offset=36865 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 2))))
                                    (i32.store16 offset=90112 (local.get $outIdx) (i32.or (local.get $m0) (i32.shl (local.get $m1) (i32.const 8)))))))))
                          (else
                            (local.set $m0
                              (if (result i32) (i32.and (local.get $fMask) (i32.const 1))
                                (then (local.get $foundationId))
                                (else (select (i32.load8_u offset=36864 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 1))))))
                            (local.set $m1
                              (if (result i32) (i32.and (local.get $fMask) (i32.const 2))
                                (then (local.get $foundationId))
                                (else (select (i32.load8_u offset=36865 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 2))))))
                            (i32.store16 offset=90112 (local.get $outIdx) (i32.or (local.get $m0) (i32.shl (local.get $m1) (i32.const 8))))))))
                    (local.set $ci (i32.add (local.get $ci) (i32.const 2)))
                    (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 2)))
                    (local.set $ls (i32.add (local.get $ls) (i32.const 2)))
                    (br $simdLp)))))

            (local.set $sRunOff (i32.add (i32.const 39168) (i32.shl (local.get $uSlabOff) (i32.const 2))))
            (block $sDone
              (loop $sLp
                (br_if $sDone (i32.ge_s (local.get $ls) (local.get $size)))
                (if
                  (i32.and
                    (i32.lt_s (local.get $ls) (local.get $endPair))
                    (i32.and
                      (i32.lt_s (i32.load (i32.add (local.get $sRunOff) (i32.shl (i32.load8_u offset=38912 (local.get $ls)) (i32.const 2)))) (i32.const 0))
                      (i32.lt_s (i32.load (i32.add (local.get $sRunOff) (i32.shl (i32.load8_u offset=38913 (local.get $ls)) (i32.const 2)))) (i32.const 0))))
                  (then
                    (local.set $ciOff (i32.shl (local.get $ci) (i32.const 3)))
                    (local.set $gV (v128.load offset=4096 (local.get $ciOff)))
                    (local.set $dV (f64x2.min (global.get $v2) (f64x2.max (global.get $vn2) (f64x2.sub (local.get $gV) (local.get $vhV)))))
                    (local.set $dV (f64x2.mul (f64x2.mul (local.get $dV) (global.get $vhalf)) (global.get $v127)))
                    (local.set $flV (f64x2.floor (local.get $dV)))
                    (local.set $q32
                      (i32x4.trunc_sat_f64x2_s_zero
                        (f64x2.add (local.get $flV)
                          (v128.and (f64x2.ge (f64x2.sub (local.get $dV) (local.get $flV)) (global.get $vhalf)) (global.get $v1)))))
                    (i32.store16 offset=40960 (local.get $outIdx)
                      (i32.or
                        (i32.and (i32x4.extract_lane 0 (local.get $q32)) (i32.const 255))
                        (i32.shl (i32x4.extract_lane 1 (local.get $q32)) (i32.const 8))))
                    (local.set $gMinus2 (f64x2.sub (local.get $gV) (global.get $v2)))
                    (local.set $fV
                      (v128.bitselect
                        (v128.load offset=20480 (local.get $ciOff))
                        (global.get $vnInf)
                        (v128.or (local.get $hasFoundV) (f64x2.le (local.get $vhV) (local.get $gMinus2)))))
                    (local.set $fMask (i64x2.bitmask (f64x2.le (local.get $vhV) (f64x2.add (local.get $fV) (global.get $vhalf)))))
                    (local.set $sMask (i64x2.bitmask (f64x2.ge (local.get $vhV) (local.get $gMinus2))))
                    (if (i32.eq (local.get $fMask) (i32.const 3))
                      (then (i32.store16 offset=90112 (local.get $outIdx) (local.get $foundPair)))
                      (else
                        (if (i32.eqz (local.get $fMask))
                          (then
                            (if (i32.eqz (local.get $sMask))
                              (then (i32.store16 offset=90112 (local.get $outIdx) (local.get $rockPair)))
                              (else
                                (if (i32.eq (local.get $sMask) (i32.const 3))
                                  (then (i32.store16 offset=90112 (local.get $outIdx) (i32.load16_u offset=36864 (local.get $ci))))
                                  (else
                                    (local.set $m0 (select (i32.load8_u offset=36864 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 1))))
                                    (local.set $m1 (select (i32.load8_u offset=36865 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 2))))
                                    (i32.store16 offset=90112 (local.get $outIdx) (i32.or (local.get $m0) (i32.shl (local.get $m1) (i32.const 8)))))))))
                          (else
                            (local.set $m0
                              (if (result i32) (i32.and (local.get $fMask) (i32.const 1))
                                (then (local.get $foundationId))
                                (else (select (i32.load8_u offset=36864 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 1))))))
                            (local.set $m1
                              (if (result i32) (i32.and (local.get $fMask) (i32.const 2))
                                (then (local.get $foundationId))
                                (else (select (i32.load8_u offset=36865 (local.get $ci)) (local.get $rockId) (i32.and (local.get $sMask) (i32.const 2))))))
                            (i32.store16 offset=90112 (local.get $outIdx) (i32.or (local.get $m0) (i32.shl (local.get $m1) (i32.const 8))))))))
                    (local.set $ci (i32.add (local.get $ci) (i32.const 2)))
                    (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 2)))
                    (local.set $ls (i32.add (local.get $ls) (i32.const 2)))
                    (br $sLp)))
                (local.set $g (f64.load offset=4096 (i32.shl (local.get $ci) (i32.const 3))))
                (local.set $f (f64.const -inf))
                (if (i32.or (local.get $hasFoundBand) (f64.le (local.get $vhF) (f64.sub (local.get $g) (f64.const 2.0))))
                  (then (local.set $f (f64.load offset=20480 (i32.shl (local.get $ci) (i32.const 3))))))

                (local.set $wroteMat (i32.const 0))
                (local.set $sdfSlot (i32.const -1))
                (if (local.get $rowHasEdits)
                  (then
                    (local.set $slabFlat (i32.shl (i32.add (local.get $uSlabOff) (i32.load8_u offset=38912 (local.get $ls))) (i32.const 2)))
                    (local.set $sdfSlot (i32.load offset=39168 (local.get $slabFlat)))))

                (if (i32.ge_s (local.get $sdfSlot) (i32.const 0))
                  (then
                    (local.set $hasEdits (i32.const 1))
                    (local.set $localS (i32.load8_u offset=39104 (local.get $ls)))
                    (local.set $vIdx
                      (i32.add (i32.shl (i32.add (i32.shl (local.get $localH) (i32.const 4)) (local.get $localU)) (i32.const 4)) (local.get $localS)))
                    (i32.store8 offset=40960 (local.get $outIdx)
                      (i32.load8_s (i32.add (i32.const 139264) (i32.add (i32.shl (local.get $sdfSlot) (i32.const 12)) (local.get $vIdx)))))
                    (if (f64.le (local.get $vhF) (f64.add (local.get $f) (f64.const 0.5)))
                      (then
                        (i32.store8 offset=90112 (local.get $outIdx) (local.get $foundationId))
                        (local.set $wroteMat (i32.const 1)))
                      (else
                        (local.set $matSlot (i32.load offset=39680 (local.get $slabFlat)))
                        (if (i32.ge_s (local.get $matSlot) (i32.const 0))
                          (then
                            (local.set $ov (i32.load8_u (i32.add (i32.const 303104) (i32.add (i32.shl (local.get $matSlot) (i32.const 12)) (local.get $vIdx)))))
                            (if (i32.and (i32.ne (local.get $ov) (i32.const 255)) (i32.ne (local.get $ov) (local.get $foundationId)))
                              (then
                                (i32.store8 offset=90112 (local.get $outIdx) (local.get $ov))
                                (local.set $wroteMat (i32.const 1)))))))))
                  (else
                    (local.set $d (f64.sub (local.get $g) (local.get $vhF)))
                    (i32.store8 offset=40960 (local.get $outIdx) (call $quantiseSdf (local.get $d)))
                    (if (f64.le (local.get $vhF) (f64.add (local.get $f) (f64.const 0.5)))
                      (then
                        (i32.store8 offset=90112 (local.get $outIdx) (local.get $foundationId))
                        (local.set $wroteMat (i32.const 1))))))

                (if (i32.eqz (local.get $wroteMat))
                  (then
                    (i32.store8 offset=90112 (local.get $outIdx)
                      (if (result i32) (f64.ge (local.get $vhF) (f64.sub (local.get $g) (f64.const 2.0)))
                        (then (i32.load8_u offset=36864 (local.get $ci)))
                        (else (local.get $rockId))))))

                (local.set $ci (i32.add (local.get $ci) (i32.const 1)))
                (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
                (local.set $ls (i32.add (local.get $ls) (i32.const 1)))
                (br $sLp)))
            (local.set $lu (i32.add (local.get $lu) (i32.const 1)))
            (br $uLp)))
        (local.set $lh (i32.add (local.get $lh) (i32.const 1)))
        (br $hLp)))
    (local.get $hasEdits))
)
