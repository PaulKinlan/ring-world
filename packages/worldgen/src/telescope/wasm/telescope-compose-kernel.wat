;; Hand-written WebAssembly Text (WAT) strip pixel composer kernel for `@arcward/worldgen`
;; `telescopeView` and `telescopePatch` (issue #5268; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled, ZERO WASM imports (`new WebAssembly.Instance(mod, {})`),
;; static 2-page (128 KiB) L1/L2-resident linear memory (zero `memory.grow`).
;;
;; Evaluates one 16-row strip (`NODE_STEP = 16` rows × `N <= 256` cols = up to 4,096 pixels)
;; in a single linear pass with strict 0-ULP IEEE-754 parity vs pure TypeScript:
;;   - `composeStrip`: slope finite-difference + `classifyMaterialAtSnowLine` (or `IN_RAW_MAT` when
;;     `useRawMat != 0`), water kind cleanup (`groundwater -> none`, `none && mat==water -> sea`),
;;     bilinear node wetness -> `cover` (`dryland` / `grass` / `woodland`), 3-channel bilinear
;;     province RGB offset blend + `MAT_BASE_RGB` + `$packChannel` -> RGBA8 `albedo`, bilinear
;;     node cloud + `$packChannel` -> `cloud`, `f32` heights, and running `OUT_MINMAX[0..1]`.
;;   - `fillCloudStrip`: fast cloud-only update for `telescopePatch` static cache hits.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..    383 : MAT_BASE_RGB[16 * 3 = 48] (f64)
;;   384    ..    511 : ROW_SNOWLINE[16] (f64)
;;   512    ..    527 : ROW_ON_RING[16] (u8)
;;   528    ..    543 : OUT_MINMAX[2] (f64, [minH, maxH])
;;   544    ..    815 : NODE_WET[34] (f64)   (2 rows × up to 17 nodes/row)
;;   816    ..   1087 : NODE_CLOUD[34] (f64)
;;   1088   ..  14143 : NODE_OFFSETS[34 * 48] (f64, max materialCount = 16 -> stride = 48)
;;   16384  ..  53535 : IN_BORDER_H[18 * 258 = 4,644] (f64)
;;   53760  ..  57855 : IN_WATER[4,096] (u8)
;;   57856  ..  61951 : IN_RAW_MAT[4,096] (u8)
;;   65536  ..  81919 : OUT_HEIGHTS[4,096] (f32)
;;   81920  ..  98303 : OUT_ALBEDO[4,096 * 4] (u8)
;;   98304  .. 102399 : OUT_COVER[4,096] (u8)
;;   102400 .. 106495 : OUT_WATER[4,096] (u8)
;;   106496 .. 110591 : OUT_CLOUD[4,096] (u8)

(module
  (memory (export "mem") 2 2)

  ;; Exact JS `Math.round(clamp(v, 0, 1) * 255)` for `v` (NaN maps to 0).
  (func $packChannel (param $v f64) (result i32)
    (local $scaled f64)
    (local $f f64)
    (if (i32.eqz (f64.gt (local.get $v) (f64.const 0.0)))
      (then (return (i32.const 0))))
    (if (f64.ge (local.get $v) (f64.const 1.0))
      (then (return (i32.const 255))))
    (local.set $scaled (f64.mul (local.get $v) (f64.const 255.0)))
    (local.set $f (f64.floor (local.get $scaled)))
    (i32.trunc_f64_u
      (select
        (f64.add (local.get $f) (f64.const 1.0))
        (local.get $f)
        (f64.ge (f64.sub (local.get $scaled) (local.get $f)) (f64.const 0.5)))))

  ;; Exact `classifyMaterialAtSnowLine` matching terrain/layers.ts bit-for-bit.
  (func $classifyMat
    (param $h f64)
    (param $slope f64)
    (param $snowLine f64)
    (param $waterLevelM f64)
    (param $foundationBandM f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)
    (result i32)

    ;; !Number.isFinite(h) => |h| == inf or NaN => !(abs(h) <= inf is false? no: !(h - h == 0))
    (if (f64.ne (f64.sub (local.get $h) (local.get $h)) (f64.const 0.0))
      (then (return (local.get $idWater))))
    (if (f64.le (local.get $h) (local.get $waterLevelM))
      (then (return (local.get $idWater))))
    ;; !Number.isFinite(slope)
    (if (f64.ne (f64.sub (local.get $slope) (local.get $slope)) (f64.const 0.0))
      (then (return (local.get $idRock))))
    (if (i32.and
          (i32.and (f64.gt (local.get $foundationBandM) (f64.const 0.0)) (f64.le (local.get $h) (local.get $foundationBandM)))
          (i32.or (f64.lt (local.get $slope) (f64.const 0.05)) (f64.gt (local.get $slope) (f64.const 1.4))))
      (then (return (local.get $idFoundation))))
    (if (i32.and (f64.ge (local.get $h) (local.get $snowLine)) (f64.lt (local.get $slope) (f64.const 1.15)))
      (then (return (local.get $idSnow))))
    (if (i32.or (f64.ge (local.get $slope) (f64.const 0.55)) (f64.ge (local.get $h) (f64.const 700.0)))
      (then (return (local.get $idRock))))
    (if (i32.and (f64.le (local.get $h) (f64.const 18.0)) (f64.lt (local.get $slope) (f64.const 0.35)))
      (then (return (local.get $idSand))))
    (local.get $idGrass))

  ;; Composes up to `rows` (<= 16) rows × `N` cols into OUT_HEIGHTS, OUT_ALBEDO, OUT_COVER,
  ;; OUT_WATER, OUT_CLOUD and updates OUT_MINMAX[0..1].
  ;; Note: caller sets OUT_MINMAX to [+inf, -inf] before first strip.
  (func (export "composeStrip")
    (param $N i32)
    (param $rows i32)
    (param $nodes i32)
    (param $materialCount i32)
    (param $stride i32)
    (param $invTwoStep f64)
    (param $waterLevelM f64)
    (param $foundationBandM f64)
    (param $useRawMat i32)
    (param $useInWater i32)
    (param $useF32MinMax i32)
    (param $cloudTopBot i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $W i32)
    (local $W8 i32)
    (local $j i32)
    (local $i i32)
    (local $k i32)
    (local $hAddr i32)
    (local $snowLine f64)
    (local $fy f64)
    (local $fx f64)
    (local $oneMinusFy f64)
    (local $oneMinusFx f64)
    (local $w00 f64)
    (local $w10 f64)
    (local $w01 f64)
    (local $w11 f64)
    (local $n00 i32)
    (local $n10 i32)
    (local $n01 i32)
    (local $n11 i32)
    (local $h f64)
    (local $hComp f64)
    (local $minH f64)
    (local $maxH f64)
    (local $dS f64)
    (local $dU f64)
    (local $mat i32)
    (local $kind i32)
    (local $cov i32)
    (local $wetV f64)
    (local $isWet i32)
    (local $cMat i32)
    (local $m3 i32)
    (local $o00 i32)
    (local $o10 i32)
    (local $o01 i32)
    (local $o11 i32)
    (local $ch i32)
    (local $cVal f64)
    (local $rgba i32)
    (local $cl f64)
    (local $top f64)
    (local $bot f64)

    (local.set $W (i32.add (local.get $N) (i32.const 2)))
    (local.set $W8 (i32.shl (local.get $W) (i32.const 3)))
    (local.set $minH (f64.load offset=528 (i32.const 0)))
    (local.set $maxH (f64.load offset=528 (i32.const 8)))

    (local.set $j (i32.const 0))
    (local.set $k (i32.const 0))
    (block $jDone
      (loop $jLp
        (br_if $jDone (i32.ge_s (local.get $j) (local.get $rows)))
        (if (i32.eqz (i32.load8_u offset=512 (local.get $j)))
          (then
            ;; Off-ring row: zero heights/water/cloud/albedo and set cover = offRing (0).
            (memory.fill (i32.add (i32.const 65536) (i32.shl (local.get $k) (i32.const 2))) (i32.const 0) (i32.shl (local.get $N) (i32.const 2)))
            (memory.fill (i32.add (i32.const 81920) (i32.shl (local.get $k) (i32.const 2))) (i32.const 0) (i32.shl (local.get $N) (i32.const 2)))
            (memory.fill (i32.add (i32.const 98304) (local.get $k)) (i32.const 0) (local.get $N))
            (memory.fill (i32.add (i32.const 102400) (local.get $k)) (i32.const 0) (local.get $N))
            (memory.fill (i32.add (i32.const 106496) (local.get $k)) (i32.const 0) (local.get $N))
            (local.set $k (i32.add (local.get $k) (local.get $N))))
          (else
            (local.set $snowLine (f64.load offset=384 (i32.shl (local.get $j) (i32.const 3))))
            (local.set $fy (f64.mul (f64.convert_i32_s (local.get $j)) (f64.const 0.0625)))
            (local.set $oneMinusFy (f64.sub (f64.const 1.0) (local.get $fy)))
            ;; hAddr points to IN_BORDER_H[(j + 1) * W + 1]
            (local.set $hAddr
              (i32.add
                (i32.mul (i32.add (local.get $j) (i32.const 1)) (local.get $W8))
                (i32.const 8)))

            (local.set $i (i32.const 0))
            (block $iDone
              (loop $iLp
                (br_if $iDone (i32.ge_s (local.get $i) (local.get $N)))

                (local.set $h (f64.load offset=16384 (local.get $hAddr)))
                (local.set $hComp
                  (if (result f64) (local.get $useF32MinMax)
                    (then (f64.promote_f32 (f32.demote_f64 (local.get $h))))
                    (else (local.get $h))))
                (f32.store offset=65536 (i32.shl (local.get $k) (i32.const 2)) (f32.demote_f64 (local.get $h)))
                (if (f64.lt (local.get $hComp) (local.get $minH))
                  (then (local.set $minH (local.get $hComp))))
                (if (f64.gt (local.get $hComp) (local.get $maxH))
                  (then (local.set $maxH (local.get $hComp))))

                ;; Material ID
                (if (local.get $useRawMat)
                  (then (local.set $mat (i32.load8_u offset=57856 (local.get $k))))
                  (else
                    (local.set $dS
                      (f64.mul
                        (f64.sub
                          (f64.load offset=16392 (local.get $hAddr))
                          (f64.load offset=16376 (local.get $hAddr)))
                        (local.get $invTwoStep)))
                    (local.set $dU
                      (f64.mul
                        (f64.sub
                          (f64.load (i32.add (i32.const 16384) (i32.add (local.get $hAddr) (local.get $W8))))
                          (f64.load (i32.add (i32.const 16384) (i32.sub (local.get $hAddr) (local.get $W8)))))
                        (local.get $invTwoStep)))
                    (local.set $mat
                      (call $classifyMat
                        (local.get $h)
                        (f64.sqrt (f64.add (f64.mul (local.get $dS) (local.get $dS)) (f64.mul (local.get $dU) (local.get $dU))))
                        (local.get $snowLine)
                        (local.get $waterLevelM)
                        (local.get $foundationBandM)
                        (local.get $idWater)
                        (local.get $idSand)
                        (local.get $idGrass)
                        (local.get $idRock)
                        (local.get $idSnow)
                        (local.get $idFoundation)))))

                ;; Water kind: 0=none, 1=sea, 2=lake, 3=river, 4=stream, 5=groundwater
                (local.set $kind
                  (if (result i32) (local.get $useInWater)
                    (then (i32.load8_u offset=53760 (local.get $k)))
                    (else (i32.const 0))))
                (if (i32.eq (local.get $kind) (i32.const 5))
                  (then (local.set $kind (i32.const 0))))
                (if (i32.and (i32.eqz (local.get $kind)) (i32.eq (local.get $mat) (local.get $idWater)))
                  (then (local.set $kind (i32.const 1))))
                (i32.store8 offset=102400 (local.get $k) (local.get $kind))

                ;; Bilinear node indices & weights
                (local.set $fx (f64.mul (f64.convert_i32_s (i32.and (local.get $i) (i32.const 15))) (f64.const 0.0625)))
                (local.set $oneMinusFx (f64.sub (f64.const 1.0) (local.get $fx)))
                (local.set $w00 (f64.mul (local.get $oneMinusFx) (local.get $oneMinusFy)))
                (local.set $w10 (f64.mul (local.get $fx) (local.get $oneMinusFy)))
                (local.set $w01 (f64.mul (local.get $oneMinusFx) (local.get $fy)))
                (local.set $w11 (f64.mul (local.get $fx) (local.get $fy)))
                (local.set $n00 (i32.shr_u (local.get $i) (i32.const 4)))
                (local.set $n10 (i32.add (local.get $n00) (i32.const 1)))
                (local.set $n01 (i32.add (local.get $n00) (local.get $nodes)))
                (local.set $n11 (i32.add (local.get $n01) (i32.const 1)))

                ;; Cover classification (exact TELESCOPE_COVER IDs 0..11)
                (if (i32.eq (local.get $kind) (i32.const 1))
                  (then (local.set $cov (i32.const 1)))
                  (else
                    (if (i32.eq (local.get $kind) (i32.const 2))
                      (then (local.set $cov (i32.const 2)))
                      (else
                        (if (local.get $kind)
                          (then (local.set $cov (i32.const 3)))
                          (else
                            (if (i32.eq (local.get $mat) (local.get $idSand))
                              (then (local.set $cov (i32.const 4)))
                              (else
                                (if (i32.eq (local.get $mat) (local.get $idGrass))
                                  (then
                                    (local.set $wetV
                                      (f64.add
                                        (f64.add
                                          (f64.add
                                            (f64.mul (f64.load offset=544 (i32.shl (local.get $n00) (i32.const 3))) (local.get $w00))
                                            (f64.mul (f64.load offset=544 (i32.shl (local.get $n10) (i32.const 3))) (local.get $w10)))
                                          (f64.mul (f64.load offset=544 (i32.shl (local.get $n01) (i32.const 3))) (local.get $w01)))
                                        (f64.mul (f64.load offset=544 (i32.shl (local.get $n11) (i32.const 3))) (local.get $w11))))
                                    (local.set $cov
                                      (if (result i32) (f64.lt (local.get $wetV) (f64.const 0.2))
                                        (then (i32.const 5))
                                        (else
                                          (if (result i32) (f64.gt (local.get $wetV) (f64.const 0.6))
                                            (then (i32.const 7))
                                            (else (i32.const 6)))))))
                                  (else
                                    (if (i32.eq (local.get $mat) (local.get $idRock))
                                      (then (local.set $cov (i32.const 8)))
                                      (else
                                        (if (i32.eq (local.get $mat) (local.get $idSnow))
                                          (then (local.set $cov (i32.const 9)))
                                          (else
                                            (if (i32.eq (local.get $mat) (local.get $idFoundation))
                                              (then (local.set $cov (i32.const 10)))
                                              (else (local.set $cov (i32.const 11))))))))))))))))))
                (i32.store8 offset=98304 (local.get $k) (local.get $cov))

                ;; Albedo RGBA8 (little-endian u32 store)
                (local.set $isWet (i32.ne (local.get $kind) (i32.const 0)))
                (local.set $cMat (select (local.get $idWater) (local.get $mat) (local.get $isWet)))
                (local.set $m3
                  (if (result i32) (i32.and (i32.ge_s (local.get $cMat) (i32.const 0)) (i32.lt_s (local.get $cMat) (local.get $materialCount)))
                    (then (i32.mul (local.get $cMat) (i32.const 3)))
                    (else (i32.const -1))))
                (local.set $rgba (select (i32.const 0xff000000) (i32.const 0) (local.get $isWet)))
                (if (i32.ge_s (local.get $m3) (i32.const 0))
                  (then
                    (local.set $o00 (i32.add (i32.mul (local.get $n00) (local.get $stride)) (local.get $m3)))
                    (local.set $o10 (i32.add (i32.mul (local.get $n10) (local.get $stride)) (local.get $m3)))
                    (local.set $o01 (i32.add (i32.mul (local.get $n01) (local.get $stride)) (local.get $m3)))
                    (local.set $o11 (i32.add (i32.mul (local.get $n11) (local.get $stride)) (local.get $m3)))))

                (local.set $ch (i32.const 0))
                (block $chDone
                  (loop $chLp
                    (br_if $chDone (i32.ge_s (local.get $ch) (i32.const 3)))
                    (if (i32.ge_s (local.get $m3) (i32.const 0))
                      (then
                        (local.set $cVal
                          (f64.add
                            (f64.load (i32.shl (i32.add (local.get $m3) (local.get $ch)) (i32.const 3)))
                            (f64.add
                              (f64.add
                                (f64.add
                                  (f64.mul (f64.load offset=1088 (i32.shl (i32.add (local.get $o00) (local.get $ch)) (i32.const 3))) (local.get $w00))
                                  (f64.mul (f64.load offset=1088 (i32.shl (i32.add (local.get $o10) (local.get $ch)) (i32.const 3))) (local.get $w10)))
                                (f64.mul (f64.load offset=1088 (i32.shl (i32.add (local.get $o01) (local.get $ch)) (i32.const 3))) (local.get $w01)))
                              (f64.mul (f64.load offset=1088 (i32.shl (i32.add (local.get $o11) (local.get $ch)) (i32.const 3))) (local.get $w11))))))
                      (else (local.set $cVal (f64.const 0.5))))
                    (local.set $rgba
                      (i32.or
                        (local.get $rgba)
                        (i32.shl (call $packChannel (local.get $cVal)) (i32.shl (local.get $ch) (i32.const 3)))))
                    (local.set $ch (i32.add (local.get $ch) (i32.const 1)))
                    (br $chLp)))
                (i32.store offset=81920 (i32.shl (local.get $k) (i32.const 2)) (local.get $rgba))

                ;; Cloud bilinear blend
                (if (local.get $cloudTopBot)
                  (then
                    (local.set $top
                      (f64.add
                        (f64.mul (f64.load offset=816 (i32.shl (local.get $n00) (i32.const 3))) (local.get $oneMinusFx))
                        (f64.mul (f64.load offset=816 (i32.shl (local.get $n10) (i32.const 3))) (local.get $fx))))
                    (local.set $bot
                      (f64.add
                        (f64.mul (f64.load offset=816 (i32.shl (local.get $n01) (i32.const 3))) (local.get $oneMinusFx))
                        (f64.mul (f64.load offset=816 (i32.shl (local.get $n11) (i32.const 3))) (local.get $fx))))
                    (local.set $cl
                      (f64.add (f64.mul (local.get $top) (local.get $oneMinusFy)) (f64.mul (local.get $bot) (local.get $fy)))))
                  (else
                    (local.set $cl
                      (f64.add
                        (f64.add
                          (f64.add
                            (f64.mul (f64.load offset=816 (i32.shl (local.get $n00) (i32.const 3))) (local.get $w00))
                            (f64.mul (f64.load offset=816 (i32.shl (local.get $n10) (i32.const 3))) (local.get $w10)))
                          (f64.mul (f64.load offset=816 (i32.shl (local.get $n01) (i32.const 3))) (local.get $w01)))
                        (f64.mul (f64.load offset=816 (i32.shl (local.get $n11) (i32.const 3))) (local.get $w11))))))
                (i32.store8 offset=106496 (local.get $k) (call $packChannel (local.get $cl)))

                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $hAddr (i32.add (local.get $hAddr) (i32.const 8)))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $iLp)))))

        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $jLp)))

    (f64.store offset=528 (i32.const 0) (local.get $minH))
    (f64.store offset=528 (i32.const 8) (local.get $maxH)))

  ;; Cloud-only strip update for cached `telescopePatch` (`patch.ts` `fillCloud` parity).
  (func (export "fillCloudStrip")
    (param $N i32)
    (param $rows i32)
    (param $nodes i32)

    (local $j i32)
    (local $i i32)
    (local $k i32)
    (local $fy f64)
    (local $oneMinusFy f64)
    (local $fx f64)
    (local $n00 i32)
    (local $n01 i32)
    (local $top f64)
    (local $bot f64)

    (local.set $j (i32.const 0))
    (local.set $k (i32.const 0))
    (block $jDone
      (loop $jLp
        (br_if $jDone (i32.ge_s (local.get $j) (local.get $rows)))
        (if (i32.eqz (i32.load8_u offset=512 (local.get $j)))
          (then
            (memory.fill (i32.add (i32.const 106496) (local.get $k)) (i32.const 0) (local.get $N))
            (local.set $k (i32.add (local.get $k) (local.get $N))))
          (else
            (local.set $fy (f64.mul (f64.convert_i32_s (local.get $j)) (f64.const 0.0625)))
            (local.set $oneMinusFy (f64.sub (f64.const 1.0) (local.get $fy)))
            (local.set $i (i32.const 0))
            (block $iDone
              (loop $iLp
                (br_if $iDone (i32.ge_s (local.get $i) (local.get $N)))
                (local.set $fx (f64.mul (f64.convert_i32_s (i32.and (local.get $i) (i32.const 15))) (f64.const 0.0625)))
                (local.set $n00 (i32.shr_u (local.get $i) (i32.const 4)))
                (local.set $n01 (i32.add (local.get $n00) (local.get $nodes)))
                (local.set $top
                  (f64.add
                    (f64.mul (f64.load offset=816 (i32.shl (local.get $n00) (i32.const 3))) (f64.sub (f64.const 1.0) (local.get $fx)))
                    (f64.mul (f64.load offset=816 (i32.shl (i32.add (local.get $n00) (i32.const 1)) (i32.const 3))) (local.get $fx))))
                (local.set $bot
                  (f64.add
                    (f64.mul (f64.load offset=816 (i32.shl (local.get $n01) (i32.const 3))) (f64.sub (f64.const 1.0) (local.get $fx)))
                    (f64.mul (f64.load offset=816 (i32.shl (i32.add (local.get $n01) (i32.const 1)) (i32.const 3))) (local.get $fx))))
                (i32.store8 offset=106496 (local.get $k)
                  (call $packChannel (f64.add (f64.mul (local.get $top) (local.get $oneMinusFy)) (f64.mul (local.get $bot) (local.get $fy)))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $iLp)))))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $jLp))))
)
