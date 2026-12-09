;; Hand-written WebAssembly Text (WAT) zero-import sparse volume kernel
;; for @arcward/worldgen/volume (issue #1513, Refs #736):
;;   - `evalEditedCornerDensity` (shared 8-corner quantised mask/trilinear blend for `field.ts`)
;;   - `filterAndMergeRaySlabs` (zero-alloc AABB ray-slab clip, sort & merge for `raycast.ts`)
;;   - `scanColumnSurface` (vertical 0.5m scan + 16-step surface bisection in `ground.ts`)
;;   - `fillPaddedVoxels` (dense 3D SDF + foundation/skin/mantle stratification in `field.ts`)
;;
;; Strictly <= 4,096 bytes compiled with ZERO external imports and fixed 8-page static memory
;; (`0` `memory.grow`) so `new WebAssembly.Module` compiles synchronously everywhere.
;;
;; Memory layout (8 pages = 512 KiB static):
;;   0      ..  4095 : SCAN_Q[1024 * 4] (i8; -128 = unedited corner; [4095] = evalCorner status byte)
;;   4096   .. 20479 : COL_GROUND[2048] (f64) / raycast IV_START[512] @4096 + IV_END[512] @8192
;;   20480  .. 36863 : COL_FOUND[2048] (f64)
;;   36864  .. 38911 : COL_SURF_MAT[2048] (u8)
;;   38912  .. 39167 : LS_TO_SRUN[64], LU_TO_URUN[64], LOCAL_S[64], LOCAL_U[64] (u8)
;;   39168  .. 39679 : SLAB_SDF_SLOT[128] (i32; -1 = unedited chunk)
;;   39680  .. 40191 : SLAB_MAT_SLOT[128] (i32; -1 = no material overrides)
;;   40960  .. 90111 : OUT_SDF[49152] (i8) / raycast IN_CS[512] @40960, IN_CU[512] @43008, IN_CH[512] @45056
;;   90112  ..139263 : OUT_MAT[49152] (u8)
;;   139264 ..303103 : SLAB_SDF[40 * 4096] (i8)
;;   303104 ..466943 : SLAB_MAT[40 * 4096] (u8)

(module
  (memory (export "mem") 8 8)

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

  ;; Shared 8-corner quantised mask/trilinear blend reading q0..q3 at ptr0 (or -1) and q4..q7 at ptr1 (or -1).
  ;; Writes status to mem[4095]: 0 = untouched (w==0), 1 = blended >= min(2, baseD), 2 = needs foundation clamp.
  (func $evalTrilinCorners
    (param $baseD f64)
    (param $g00 f64) (param $g10 f64) (param $g01 f64) (param $g11 f64)
    (param $vh0 f64) (param $vh1 f64)
    (param $fs f64) (param $fu f64) (param $fh f64)
    (param $ptr0 i32) (param $ptr1 i32)
    (result f64)

    (local $b000 i32) (local $b100 i32) (local $b010 i32) (local $b110 i32)
    (local $b001 i32) (local $b101 i32) (local $b011 i32) (local $b111 i32)
    (local $q000 i32) (local $q100 i32) (local $q010 i32) (local $q110 i32)
    (local $q001 i32) (local $q101 i32) (local $q011 i32) (local $q111 i32)
    (local $m00 f64) (local $m10 f64) (local $m01 f64) (local $m11 f64)
    (local $w f64)
    (local $d000 f64) (local $d100 f64) (local $d010 f64) (local $d110 f64)
    (local $d001 f64) (local $d101 f64) (local $d011 f64) (local $d111 f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $dTrilin f64) (local $blended f64)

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
    (if (i32.ge_s (local.get $ptr0) (i32.const 0))
      (then
        (local.set $q000 (i32.load8_s (local.get $ptr0)))
        (if (i32.eq (local.get $q000) (i32.const -128)) (then (local.set $q000 (local.get $b000))))
        (local.set $q100 (i32.load8_s offset=1 (local.get $ptr0)))
        (if (i32.eq (local.get $q100) (i32.const -128)) (then (local.set $q100 (local.get $b100))))
        (local.set $q010 (i32.load8_s offset=2 (local.get $ptr0)))
        (if (i32.eq (local.get $q010) (i32.const -128)) (then (local.set $q010 (local.get $b010))))
        (local.set $q110 (i32.load8_s offset=3 (local.get $ptr0)))
        (if (i32.eq (local.get $q110) (i32.const -128)) (then (local.set $q110 (local.get $b110))))))

    (local.set $q001 (local.get $b001))
    (local.set $q101 (local.get $b101))
    (local.set $q011 (local.get $b011))
    (local.set $q111 (local.get $b111))
    (if (i32.ge_s (local.get $ptr1) (i32.const 0))
      (then
        (local.set $q001 (i32.load8_s (local.get $ptr1)))
        (if (i32.eq (local.get $q001) (i32.const -128)) (then (local.set $q001 (local.get $b001))))
        (local.set $q101 (i32.load8_s offset=1 (local.get $ptr1)))
        (if (i32.eq (local.get $q101) (i32.const -128)) (then (local.set $q101 (local.get $b101))))
        (local.set $q011 (i32.load8_s offset=2 (local.get $ptr1)))
        (if (i32.eq (local.get $q011) (i32.const -128)) (then (local.set $q011 (local.get $b011))))
        (local.set $q111 (i32.load8_s offset=3 (local.get $ptr1)))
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

    (if (f64.eq (local.get $w) (f64.const 0.0))
      (then
        (i32.store8 offset=4095 (i32.const 0) (i32.const 0))
        (return (local.get $baseD))))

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
      (then
        (i32.store8 offset=4095 (i32.const 0) (i32.const 1))
        (return (local.get $blended))))
    (i32.store8 offset=4095 (i32.const 0) (i32.const 2))
    (local.get $blended))

  ;; Direct single-point edited corner trilinear blend for `sampleDensityAt` / `sampleVolumeInto` (`field.ts`).
  (func (export "evalEditedCornerDensity")
    (param $baseD f64)
    (param $g00 f64) (param $g10 f64) (param $g01 f64) (param $g11 f64)
    (param $vh0 f64) (param $fs f64) (param $fu f64) (param $fh f64)
    (param $qLo i32) (param $qHi i32)
    (result f64)
    (i32.store (i32.const 0) (local.get $qLo))
    (i32.store offset=4 (i32.const 0) (local.get $qHi))
    (call $evalTrilinCorners
      (local.get $baseD) (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
      (local.get $vh0) (f64.add (local.get $vh0) (f64.const 1.0))
      (local.get $fs) (local.get $fu) (local.get $fh)
      (i32.const 0) (i32.const 4)))

  (func $colDensityAtH
    (param $h f64) (param $baseH f64) (param $foundH f64)
    (param $g00 f64) (param $g10 f64) (param $g01 f64) (param $g11 f64)
    (param $fs f64) (param $fu f64) (param $minVh i32) (param $lenH i32)
    (result f64)
    (local $vh0 f64) (local $vh0I i32) (local $ih0 i32) (local $ih1 i32)
    (local $ptr0 i32) (local $ptr1 i32) (local $blended f64) (local $clampD f64)
    (local.set $vh0 (f64.floor (local.get $h)))
    (local.set $vh0I (i32.trunc_f64_s (local.get $vh0)))
    (local.set $ih0 (i32.sub (local.get $vh0I) (local.get $minVh)))
    (local.set $ih1 (i32.add (local.get $ih0) (i32.const 1)))
    (local.set $ptr0
      (if (result i32) (i32.and (i32.ge_s (local.get $ih0) (i32.const 0)) (i32.lt_s (local.get $ih0) (local.get $lenH)))
        (then (i32.shl (local.get $ih0) (i32.const 2)))
        (else (i32.const -1))))
    (local.set $ptr1
      (if (result i32) (i32.and (i32.ge_s (local.get $ih1) (i32.const 0)) (i32.lt_s (local.get $ih1) (local.get $lenH)))
        (then (i32.shl (local.get $ih1) (i32.const 2)))
        (else (i32.const -1))))
    (local.set $blended
      (call $evalTrilinCorners
        (f64.sub (local.get $baseH) (local.get $h))
        (local.get $g00) (local.get $g10) (local.get $g01) (local.get $g11)
        (local.get $vh0) (f64.add (local.get $vh0) (f64.const 1.0))
        (local.get $fs) (local.get $fu) (f64.sub (local.get $h) (local.get $vh0))
        (local.get $ptr0) (local.get $ptr1)))
    (if (i32.ne (i32.load8_u offset=4095 (i32.const 0)) (i32.const 2))
      (then (return (local.get $blended))))
    (local.set $clampD (f64.sub (local.get $foundH) (local.get $h)))
    (if (f64.gt (local.get $blended) (local.get $clampD)) (then (return (local.get $blended))))
    (local.get $clampD))

  ;; Run groundWithVolume.heightAt topH -> botH scan (0.5 m steps) + 16-iter bisectSurface in WASM.
  (func (export "scanColumnSurface")
    (param $baseH f64) (param $foundH f64) (param $topH f64) (param $botH f64)
    (param $g00 f64) (param $g10 f64) (param $g01 f64) (param $g11 f64)
    (param $fs f64) (param $fu f64) (param $minVh i32) (param $lenH i32)
    (result f64)

    (local $prevH f64) (local $prevD f64) (local $h f64) (local $d f64)
    (local $lo f64) (local $hi f64) (local $mid f64) (local $iter i32)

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
            (return (local.get $lo))))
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
            (return (local.get $lo))))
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
    (param $size i32) (param $originVh i32) (param $stride i32)
    (param $sRunCount i32) (param $uRunCount i32) (param $chBase i32)
    (param $storeHasEdits i32) (param $hasFoundBand i32) (param $foundationId i32) (param $rockId i32)
    (result i32)

    (local $lh i32) (local $lu i32) (local $ls i32)
    (local $vh i32) (local $vhF f64) (local $ch i32) (local $localH i32)
    (local $chSlabOff i32) (local $uSlabOff i32) (local $slabFlat i32)
    (local $sdfSlot i32) (local $matSlot i32) (local $localU i32) (local $localS i32)
    (local $ci i32) (local $outIdx i32) (local $g f64) (local $f f64) (local $d f64)
    (local $vIdx i32) (local $ov i32) (local $hasEdits i32) (local $wroteMat i32)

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

  ;; Exact `@arcward/core` deltaPosS for ray-slab interval filtering.
  (func $trunc_rem (param $x f64) (param $m f64) (result f64)
    (f64.sub (local.get $x) (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))))

  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $c f64)
    (result f64)
    (local $tiles f64) (local $dt f64) (local $halfT f64) (local $d f64) (local $halfC f64)
    (local.set $tiles (f64.div (local.get $c) (f64.const 64.0)))
    (local.set $dt (call $trunc_rem (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $halfT (f64.mul (local.get $tiles) (f64.const 0.5)))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))
    (local.set $d
      (call $trunc_rem (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS))) (local.get $c)))
    (local.set $halfC (f64.mul (local.get $c) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $c)))))))
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0)) (then (f64.const 0.0)) (else (local.get $d))))

  ;; Batch AABB slab clip + insertion sort + interval merge for raycastVolume (<= 512 chunks).
  ;; Reads IN_CS@40960, IN_CU@43008, IN_CH@45056; writes merged IV_START@4096, IV_END@8192.
  (func (export "filterAndMergeRaySlabs")
    (param $count i32)
    (param $startTs0 f64) (param $startS f64) (param $startU f64) (param $startH f64)
    (param $ds f64) (param $du f64) (param $dh f64)
    (param $maxDistM f64) (param $halfPad f64) (param $circ f64)
    (result i32)

    (local $i i32) (local $ioff i32) (local $cs i32) (local $ts0 f64) (local $s f64)
    (local $relS f64) (local $refU f64) (local $refH f64)
    (local $lo f64) (local $hi f64) (local $inv f64) (local $t0 f64) (local $t1 f64) (local $tmp f64)
    (local $hits i32) (local $j i32) (local $offJ i32) (local $keyS f64) (local $keyE f64)
    (local $merged i32) (local $prevE f64) (local $curS f64) (local $curE f64)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $hits (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $clipLp
      (local.set $ioff (i32.shl (local.get $i) (i32.const 2)))
      (local.set $cs (i32.load offset=40960 (local.get $ioff)))
      (local.set $ts0 (f64.floor (f64.mul (f64.convert_i32_s (local.get $cs)) (f64.const 0.25))))
      (local.set $s (f64.add (f64.mul (f64.sub (f64.convert_i32_s (local.get $cs)) (f64.mul (local.get $ts0) (f64.const 4.0))) (f64.const 16.0)) (f64.const 8.0)))
      (local.set $relS (call $delta_pos_s (local.get $startTs0) (local.get $startS) (local.get $ts0) (local.get $s) (local.get $circ)))
      (local.set $refU (f64.mul (f64.add (f64.convert_i32_s (i32.load offset=43008 (local.get $ioff))) (f64.const 0.5)) (f64.const 16.0)))
      (local.set $refH (f64.mul (f64.add (f64.convert_i32_s (i32.load offset=45056 (local.get $ioff))) (f64.const 0.5)) (f64.const 16.0)))

      (local.set $lo (f64.const 0.0))
      (local.set $hi (local.get $maxDistM))
      (block $skip
        ;; X (ds) slab
        (if (f64.le (f64.abs (local.get $ds)) (f64.const 1e-12))
          (then
            (br_if $skip (i32.or (f64.lt (f64.const 0.0) (f64.sub (local.get $relS) (local.get $halfPad)))
                                 (f64.gt (f64.const 0.0) (f64.add (local.get $relS) (local.get $halfPad))))))
          (else
            (local.set $inv (f64.div (f64.const 1.0) (local.get $ds)))
            (local.set $t0 (f64.mul (f64.sub (f64.sub (local.get $relS) (local.get $halfPad)) (f64.const 0.0)) (local.get $inv)))
            (local.set $t1 (f64.mul (f64.sub (f64.add (local.get $relS) (local.get $halfPad)) (f64.const 0.0)) (local.get $inv)))
            (br_if $skip (i32.or (f64.ne (local.get $t0) (local.get $t0)) (f64.ge (f64.abs (local.get $t0)) (f64.const inf))))
            (br_if $skip (i32.or (f64.ne (local.get $t1) (local.get $t1)) (f64.ge (f64.abs (local.get $t1)) (f64.const inf))))
            (if (f64.gt (local.get $t0) (local.get $t1))
              (then (local.set $tmp (local.get $t0)) (local.set $t0 (local.get $t1)) (local.set $t1 (local.get $tmp))))
            (local.set $lo (f64.max (local.get $lo) (local.get $t0)))
            (local.set $hi (f64.min (local.get $hi) (local.get $t1)))
            (br_if $skip (f64.gt (local.get $lo) (local.get $hi)))))

        ;; Y (du) slab
        (if (f64.le (f64.abs (local.get $du)) (f64.const 1e-12))
          (then
            (br_if $skip (i32.or (f64.lt (local.get $startU) (f64.sub (local.get $refU) (local.get $halfPad)))
                                 (f64.gt (local.get $startU) (f64.add (local.get $refU) (local.get $halfPad))))))
          (else
            (local.set $inv (f64.div (f64.const 1.0) (local.get $du)))
            (local.set $t0 (f64.mul (f64.sub (f64.sub (local.get $refU) (local.get $halfPad)) (local.get $startU)) (local.get $inv)))
            (local.set $t1 (f64.mul (f64.sub (f64.add (local.get $refU) (local.get $halfPad)) (local.get $startU)) (local.get $inv)))
            (br_if $skip (i32.or (f64.ne (local.get $t0) (local.get $t0)) (f64.ge (f64.abs (local.get $t0)) (f64.const inf))))
            (br_if $skip (i32.or (f64.ne (local.get $t1) (local.get $t1)) (f64.ge (f64.abs (local.get $t1)) (f64.const inf))))
            (if (f64.gt (local.get $t0) (local.get $t1))
              (then (local.set $tmp (local.get $t0)) (local.set $t0 (local.get $t1)) (local.set $t1 (local.get $tmp))))
            (local.set $lo (f64.max (local.get $lo) (local.get $t0)))
            (local.set $hi (f64.min (local.get $hi) (local.get $t1)))
            (br_if $skip (f64.gt (local.get $lo) (local.get $hi)))))

        ;; Z (dh) slab
        (if (f64.le (f64.abs (local.get $dh)) (f64.const 1e-12))
          (then
            (br_if $skip (i32.or (f64.lt (local.get $startH) (f64.sub (local.get $refH) (local.get $halfPad)))
                                 (f64.gt (local.get $startH) (f64.add (local.get $refH) (local.get $halfPad))))))
          (else
            (local.set $inv (f64.div (f64.const 1.0) (local.get $dh)))
            (local.set $t0 (f64.mul (f64.sub (f64.sub (local.get $refH) (local.get $halfPad)) (local.get $startH)) (local.get $inv)))
            (local.set $t1 (f64.mul (f64.sub (f64.add (local.get $refH) (local.get $halfPad)) (local.get $startH)) (local.get $inv)))
            (br_if $skip (i32.or (f64.ne (local.get $t0) (local.get $t0)) (f64.ge (f64.abs (local.get $t0)) (f64.const inf))))
            (br_if $skip (i32.or (f64.ne (local.get $t1) (local.get $t1)) (f64.ge (f64.abs (local.get $t1)) (f64.const inf))))
            (if (f64.gt (local.get $t0) (local.get $t1))
              (then (local.set $tmp (local.get $t0)) (local.set $t0 (local.get $t1)) (local.set $t1 (local.get $tmp))))
            (local.set $lo (f64.max (local.get $lo) (local.get $t0)))
            (local.set $hi (f64.min (local.get $hi) (local.get $t1)))
            (br_if $skip (f64.gt (local.get $lo) (local.get $hi)))))

        (f64.store offset=4096 (i32.shl (local.get $hits) (i32.const 3)) (local.get $lo))
        (f64.store offset=8192 (i32.shl (local.get $hits) (i32.const 3)) (local.get $hi))
        (local.set $hits (i32.add (local.get $hits) (i32.const 1))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $clipLp (i32.lt_s (local.get $i) (local.get $count))))

    (if (i32.le_s (local.get $hits) (i32.const 1)) (then (return (local.get $hits))))

    ;; Insertion sort by IV_START ascending.
    (local.set $i (i32.const 1))
    (loop $sortLp
      (local.set $keyS (f64.load offset=4096 (i32.shl (local.get $i) (i32.const 3))))
      (local.set $keyE (f64.load offset=8192 (i32.shl (local.get $i) (i32.const 3))))
      (local.set $j (i32.sub (local.get $i) (i32.const 1)))
      (block $insDone
        (loop $insLp
          (br_if $insDone (i32.lt_s (local.get $j) (i32.const 0)))
          (local.set $offJ (i32.shl (local.get $j) (i32.const 3)))
          (local.set $tmp (f64.load offset=4096 (local.get $offJ)))
          (br_if $insDone (f64.le (local.get $tmp) (local.get $keyS)))
          (f64.store offset=4104 (local.get $offJ) (local.get $tmp))
          (f64.store offset=8200 (local.get $offJ) (f64.load offset=8192 (local.get $offJ)))
          (local.set $j (i32.sub (local.get $j) (i32.const 1)))
          (br $insLp)))
      (local.set $offJ (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 3)))
      (f64.store offset=4096 (local.get $offJ) (local.get $keyS))
      (f64.store offset=8192 (local.get $offJ) (local.get $keyE))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sortLp (i32.lt_s (local.get $i) (local.get $hits))))

    ;; In-place merge of sorted overlapping intervals.
    (local.set $merged (i32.const 1))
    (local.set $i (i32.const 1))
    (loop $mergeLp
      (local.set $curS (f64.load offset=4096 (i32.shl (local.get $i) (i32.const 3))))
      (local.set $curE (f64.load offset=8192 (i32.shl (local.get $i) (i32.const 3))))
      (local.set $offJ (i32.shl (i32.sub (local.get $merged) (i32.const 1)) (i32.const 3)))
      (local.set $prevE (f64.load offset=8192 (local.get $offJ)))
      (if (f64.le (local.get $curS) (local.get $prevE))
        (then
          (if (f64.gt (local.get $curE) (local.get $prevE))
            (then (f64.store offset=8192 (local.get $offJ) (local.get $curE)))))
        (else
          (f64.store offset=4096 (i32.shl (local.get $merged) (i32.const 3)) (local.get $curS))
          (f64.store offset=8192 (i32.shl (local.get $merged) (i32.const 3)) (local.get $curE))
          (local.set $merged (i32.add (local.get $merged) (i32.const 1)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $mergeLp (i32.lt_s (local.get $i) (local.get $hits))))
    (local.get $merged))
)
