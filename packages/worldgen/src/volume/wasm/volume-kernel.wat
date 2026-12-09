;; Hand-written WebAssembly Text (WAT) zero-import sparse volume kernel
;; for @arcward/worldgen/volume (issue #1513):
;;   - `scanColumnSurface` (vertical 0.5m scan + 16-step surface bisection in `ground.ts`)
;;   - `fillPaddedVoxels` (dense 3D SDF + foundation/skin/mantle stratification in `field.ts`)
;;   - `evalEditedSampleAt` (single-point trilinear SDF evaluation when slab corners cached)
;;
;; Strictly <= 4,096 bytes compiled with ZERO external imports so `new WebAssembly.Module`
;; compiles synchronously anywhere WebAssembly is enabled.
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
  (memory (export "mem") 8)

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

  (func $dequantiseSdf (param $q i32) (result f64)
    (if (i32.lt_s (local.get $q) (i32.const -127)) (then (local.set $q (i32.const -127))))
    (if (i32.gt_s (local.get $q) (i32.const 127)) (then (local.set $q (i32.const 127))))
    (f64.mul (f64.convert_i32_s (local.get $q)) (f64.const 0.015748031496062992)))

  (func $colDensityAtH
    (param $h f64)
    (param $baseH f64)
    (param $foundH f64)
    (param $g00 f64)
    (param $g10 f64)
    (param $g01 f64)
    (param $g11 f64)
    (param $fs f64)
    (param $fu f64)
    (param $minVh i32)
    (param $lenH i32)
    (result f64)

    (local $vh0 f64)
    (local $fh f64)
    (local $vh0I i32)
    (local $ih0 i32)
    (local $ih1 i32)
    (local $off0 i32)
    (local $off1 i32)
    (local $vh1 f64)
    (local $baseD f64)
    (local $b000 i32) (local $b100 i32) (local $b010 i32) (local $b110 i32)
    (local $b001 i32) (local $b101 i32) (local $b011 i32) (local $b111 i32)
    (local $q000 i32) (local $q100 i32) (local $q010 i32) (local $q110 i32)
    (local $q001 i32) (local $q101 i32) (local $q011 i32) (local $q111 i32)
    (local $m00 f64) (local $m10 f64) (local $m01 f64) (local $m11 f64)
    (local $w f64)
    (local $d000 f64) (local $d100 f64) (local $d010 f64) (local $d110 f64)
    (local $d001 f64) (local $d101 f64) (local $d011 f64) (local $d111 f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $dTrilin f64)
    (local $blended f64)
    (local $clampD f64)

    (local.set $baseD (f64.sub (local.get $baseH) (local.get $h)))
    (local.set $vh0 (f64.floor (local.get $h)))
    (local.set $fh (f64.sub (local.get $h) (local.get $vh0)))
    (local.set $vh0I (i32.trunc_f64_s (local.get $vh0)))
    (local.set $vh1 (f64.add (local.get $vh0) (f64.const 1.0)))
    (local.set $ih0 (i32.sub (local.get $vh0I) (local.get $minVh)))
    (local.set $ih1 (i32.add (local.get $ih0) (i32.const 1)))

    (local.set $b000 (call $quantiseSdf (f64.sub (local.get $g00) (local.get $vh0))))
    (local.set $b100 (call $quantiseSdf (f64.sub (local.get $g10) (local.get $vh0))))
    (local.set $b010 (call $quantiseSdf (f64.sub (local.get $g01) (local.get $vh0))))
    (local.set $b110 (call $quantiseSdf (f64.sub (local.get $g11) (local.get $vh0))))
    (local.set $b001 (call $quantiseSdf (f64.sub (local.get $g00) (local.get $vh1))))
    (local.set $b101 (call $quantiseSdf (f64.sub (local.get $g10) (local.get $vh1))))
    (local.set $b011 (call $quantiseSdf (f64.sub (local.get $g01) (local.get $vh1))))
    (local.set $b111 (call $quantiseSdf (f64.sub (local.get $g11) (local.get $vh1))))

    (local.set $q000 (local.get $b000))
    (local.set $q100 (local.get $b100))
    (local.set $q010 (local.get $b010))
    (local.set $q110 (local.get $b110))
    (if (i32.and (i32.ge_s (local.get $ih0) (i32.const 0)) (i32.lt_s (local.get $ih0) (local.get $lenH)))
      (then
        (local.set $off0 (i32.shl (local.get $ih0) (i32.const 2)))
        (local.set $q000 (i32.load8_s (local.get $off0)))
        (if (i32.eq (local.get $q000) (i32.const -128)) (then (local.set $q000 (local.get $b000))))
        (local.set $q100 (i32.load8_s offset=1 (local.get $off0)))
        (if (i32.eq (local.get $q100) (i32.const -128)) (then (local.set $q100 (local.get $b100))))
        (local.set $q010 (i32.load8_s offset=2 (local.get $off0)))
        (if (i32.eq (local.get $q010) (i32.const -128)) (then (local.set $q010 (local.get $b010))))
        (local.set $q110 (i32.load8_s offset=3 (local.get $off0)))
        (if (i32.eq (local.get $q110) (i32.const -128)) (then (local.set $q110 (local.get $b110))))))

    (local.set $q001 (local.get $b001))
    (local.set $q101 (local.get $b101))
    (local.set $q011 (local.get $b011))
    (local.set $q111 (local.get $b111))
    (if (i32.and (i32.ge_s (local.get $ih1) (i32.const 0)) (i32.lt_s (local.get $ih1) (local.get $lenH)))
      (then
        (local.set $off1 (i32.shl (local.get $ih1) (i32.const 2)))
        (local.set $q001 (i32.load8_s (local.get $off1)))
        (if (i32.eq (local.get $q001) (i32.const -128)) (then (local.set $q001 (local.get $b001))))
        (local.set $q101 (i32.load8_s offset=1 (local.get $off1)))
        (if (i32.eq (local.get $q101) (i32.const -128)) (then (local.set $q101 (local.get $b101))))
        (local.set $q011 (i32.load8_s offset=2 (local.get $off1)))
        (if (i32.eq (local.get $q011) (i32.const -128)) (then (local.set $q011 (local.get $b011))))
        (local.set $q111 (i32.load8_s offset=3 (local.get $off1)))
        (if (i32.eq (local.get $q111) (i32.const -128)) (then (local.set $q111 (local.get $b111))))))

    (local.set $m00
      (f64.add (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q000) (local.get $b000)))
        (f64.mul (f64.sub (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q100) (local.get $b100)))
          (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q000) (local.get $b000)))) (local.get $fs))))
    (local.set $m10
      (f64.add (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q010) (local.get $b010)))
        (f64.mul (f64.sub (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q110) (local.get $b110)))
          (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q010) (local.get $b010)))) (local.get $fs))))
    (local.set $m01
      (f64.add (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q001) (local.get $b001)))
        (f64.mul (f64.sub (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q101) (local.get $b101)))
          (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q001) (local.get $b001)))) (local.get $fs))))
    (local.set $m11
      (f64.add (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q011) (local.get $b011)))
        (f64.mul (f64.sub (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q111) (local.get $b111)))
          (select (f64.const 1.0) (f64.const 0.0) (i32.ne (local.get $q011) (local.get $b011)))) (local.get $fs))))
    (local.set $d00 (f64.add (local.get $m00) (f64.mul (f64.sub (local.get $m10) (local.get $m00)) (local.get $fu))))
    (local.set $d10 (f64.add (local.get $m01) (f64.mul (f64.sub (local.get $m11) (local.get $m01)) (local.get $fu))))
    (local.set $w (f64.add (local.get $d00) (f64.mul (f64.sub (local.get $d10) (local.get $d00)) (local.get $fh))))

    (if (f64.eq (local.get $w) (f64.const 0.0)) (then (return (local.get $baseD))))

    (local.set $d000 (call $dequantiseSdf (local.get $q000)))
    (local.set $d100 (call $dequantiseSdf (local.get $q100)))
    (local.set $d010 (call $dequantiseSdf (local.get $q010)))
    (local.set $d110 (call $dequantiseSdf (local.get $q110)))
    (local.set $d001 (call $dequantiseSdf (local.get $q001)))
    (local.set $d101 (call $dequantiseSdf (local.get $q101)))
    (local.set $d011 (call $dequantiseSdf (local.get $q011)))
    (local.set $d111 (call $dequantiseSdf (local.get $q111)))
    (local.set $d00 (f64.add (local.get $d000) (f64.mul (f64.sub (local.get $d100) (local.get $d000)) (local.get $fs))))
    (local.set $d10 (f64.add (local.get $d010) (f64.mul (f64.sub (local.get $d110) (local.get $d010)) (local.get $fs))))
    (local.set $d01 (f64.add (local.get $d001) (f64.mul (f64.sub (local.get $d101) (local.get $d001)) (local.get $fs))))
    (local.set $d11 (f64.add (local.get $d011) (f64.mul (f64.sub (local.get $d111) (local.get $d011)) (local.get $fs))))
    (local.set $dTrilin
      (f64.add
        (f64.add (local.get $d00) (f64.mul (f64.sub (local.get $d10) (local.get $d00)) (local.get $fu)))
        (f64.mul
          (f64.sub
            (f64.add (local.get $d01) (f64.mul (f64.sub (local.get $d11) (local.get $d01)) (local.get $fu)))
            (f64.add (local.get $d00) (f64.mul (f64.sub (local.get $d10) (local.get $d00)) (local.get $fu))))
          (local.get $fh))))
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

    (local $prevH f64)
    (local $prevD f64)
    (local $h f64)
    (local $d f64)
    (local $lo f64)
    (local $hi f64)
    (local $mid f64)
    (local $iter i32)

    (local.set $prevH (local.get $topH))
    (local.set $prevD
      (call $colDensityAtH (local.get $topH) (local.get $baseH) (local.get $foundH)
        (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH)))
    (if (f64.ge (local.get $prevD) (f64.const 0.0)) (then (return (local.get $topH))))

    (local.set $h (f64.sub (local.get $topH) (f64.const 0.5)))
    (block $scanDone
      (loop $scanLp
        (br_if $scanDone (f64.lt (local.get $h) (local.get $botH)))
        (local.set $d
          (call $colDensityAtH (local.get $h) (local.get $baseH) (local.get $foundH)
            (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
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
                        (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
                        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH))
                      (f64.const 0.0))
                  (then (local.set $lo (local.get $mid)))
                  (else (local.set $hi (local.get $mid))))
                (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
                (br $bLp)))
            (return (f64.mul (f64.add (local.get $lo) (local.get $hi)) (f64.const 0.5)))))
        (local.set $prevH (local.get $h))
        (local.set $prevD (local.get $d))
        (local.set $h (f64.sub (local.get $h) (f64.const 0.5)))
        (br $scanLp)))

    (if (i32.and (f64.gt (local.get $prevH) (local.get $botH)) (f64.lt (local.get $prevD) (f64.const 0.0)))
      (then
        (if (f64.ge
              (call $colDensityAtH (local.get $botH) (local.get $baseH) (local.get $foundH)
                (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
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
                        (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
                        (local.get $fs) (local.get $fu) (local.get $minVh) (local.get $lenH))
                      (f64.const 0.0))
                  (then (local.set $lo (local.get $mid)))
                  (else (local.set $hi (local.get $mid))))
                (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
                (br $b2Lp)))
            (return (f64.mul (f64.add (local.get $lo) (local.get $hi)) (f64.const 0.5)))))
        (local.set $prevD
          (call $colDensityAtH (local.get $botH) (local.get $baseH) (local.get $foundH)
            (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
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
    (local $vh i32) (local $vhF f64)
    (local $ch i32) (local $localH i32)
    (local $chSlabOff i32) (local $uSlabOff i32) (local $slabFlat i32)
    (local $sdfSlot i32) (local $matSlot i32)
    (local $localU i32) (local $localS i32)
    (local $ci i32) (local $outIdx i32)
    (local $g f64) (local $f f64) (local $d f64)
    (local $vIdx i32) (local $ov i32)
    (local $hasEdits i32) (local $wroteMat i32)

    (local.set $hasEdits (i32.const 0))
    (local.set $outIdx (i32.const 0))
    (local.set $lh (i32.const 0))
    (block $hDone
      (loop $hLp
        (br_if $hDone (i32.ge_s (local.get $lh) (local.get $size)))
        (local.set $vh (i32.add (local.get $originVh) (i32.mul (local.get $lh) (local.get $stride))))
        (local.set $vhF (f64.convert_i32_s (local.get $vh)))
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

            (local.set $ls (i32.const 0))
            (block $sDone
              (loop $sLp
                (br_if $sDone (i32.ge_s (local.get $ls) (local.get $size)))
                (local.set $g (f64.load offset=4096 (i32.shl (local.get $ci) (i32.const 3))))
                (local.set $f (f64.const -inf))
                (if (i32.or (local.get $hasFoundBand) (f64.le (local.get $vhF) (f64.sub (local.get $g) (f64.const 2.0))))
                  (then (local.set $f (f64.load offset=20480 (i32.shl (local.get $ci) (i32.const 3))))))

                (local.set $wroteMat (i32.const 0))
                (local.set $sdfSlot (i32.const -1))
                (if (local.get $storeHasEdits)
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
