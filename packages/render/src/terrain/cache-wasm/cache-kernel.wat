;; Hand-written WebAssembly Text (WAT) zero-import terrain tile layer baker
;; for @arcward/render/terrain/cache (`bakeTerrainLayer`), issue #1910.
;; Strictly <= 4,096 B compiled, ZERO external imports, synchronous instantiation,
;; 5 static 64 KiB pages (327,680 B) with zero dynamic memory growth.
;;
;; Memory layout (all offsets 8-byte aligned):
;;   0      ..  17955 : IN_HEIGHTS    (f32[4489], 67x67)
;;   17960  ..  22184 : IN_MAT        (u8[4225], 65x65)
;;   22192  ..  26287 : IN_LIN_PAL    (f32[256*4])
;;   26288  ..  27311 : IN_PAL_U32    (u32[256])
;;   27312  ..  35504 : SRGB_LUT      (u8[8193])
;;   35512  ..  53467 : OUT_HEIGHTS   (f32[4489], 67x67)
;;   53472  ..  70371 : OUT_SLOPES    (u16[8450], rg16float 65x65)
;;   70376  ..  87275 : OUT_MAT       (u32[4225], rgba8unorm-srgb 65x65)
;;   87280  .. 154879 : WORK          (f32[4225*4] AoS r,g,b,a)
;;   154880 .. 222479 : DRY           (f32[4225*4] AoS r,g,b,a)
;;   222480 .. 226704 : FILLED        (u8[4225])
;;   226712 .. 235161 : FRONTIER_A    (u16[4225])
;;   235168 .. 243617 : FRONTIER_B    (u16[4225])
;;   243624 .. 252073 : NEWLY_FILLED  (u16[4225])
;;   252080 .. 268979 : QUEUED_STAMP  (u32[4225])

(module
  (memory (export "mem") 5 5)

  (global $dilationStamp (mut i32) (i32.const 0))

  (func $max0 (param $v i32) (result i32)
    (select (i32.const 0) (local.get $v) (i32.le_s (local.get $v) (i32.const 0))))

  (func $min64 (param $v i32) (result i32)
    (select (i32.const 64) (local.get $v) (i32.ge_s (local.get $v) (i32.const 64))))

  (func $markFilled (param $n i32)
    (local $k i32)
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $k (i32.const 0))
    (loop $mk
      (i32.store8 offset=222480
        (i32.load16_u offset=243624 (i32.shl (local.get $k) (i32.const 1)))
        (i32.const 1))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $mk (i32.lt_s (local.get $k) (local.get $n)))))

  (func $wAddr (param $idx i32) (result i32)
    (i32.add (i32.const 87280) (i32.shl (local.get $idx) (i32.const 4))))

  (func $subHalf (param $x i32) (result i32)
    (local $sign i32) (local $exp i32) (local $mant i32)
    (local.set $sign (i32.and (i32.shr_u (local.get $x) (i32.const 16)) (i32.const 0x8000)))
    (local.set $exp (i32.sub (i32.shr_u (i32.and (local.get $x) (i32.const 0x7fffffff)) (i32.const 23)) (i32.const 112)))
    (if (i32.lt_s (local.get $exp) (i32.const -10))
      (then (return (local.get $sign))))
    (local.set $mant
      (i32.shr_u
        (i32.or (i32.and (local.get $x) (i32.const 0x007fffff)) (i32.const 0x00800000))
        (i32.sub (i32.const 1) (local.get $exp))))
    (i32.or (local.get $sign) (i32.shr_u (i32.add (local.get $mant) (i32.const 0x1000)) (i32.const 13))))

  (func $f32x4ToF16 (param $v v128) (result v128)
    (local $c v128) (local $absX v128) (local $sign v128)
    (local $mant i32) (local $norm v128) (local $res v128)
    (local $k i32) (local $xk i32) (local $ax i32)
    (local.set $c
      (f32x4.max (f32x4.splat (f32.const -65504.0))
        (f32x4.min (f32x4.splat (f32.const 65504.0))
          (v128.and (local.get $v) (f32x4.eq (local.get $v) (local.get $v))))))
    (local.set $absX (v128.and (local.get $c) (i32x4.splat (i32.const 0x7fffffff))))
    (local.set $sign (v128.and (i32x4.shr_u (local.get $c) (i32.const 16)) (i32x4.splat (i32.const 0x8000))))
    (local.set $norm
      (v128.or
        (local.get $sign)
        (i32x4.shr_u
          (i32x4.add
            (i32x4.add
              (i32x4.sub (local.get $absX) (i32x4.splat (i32.const 0x38000000)))
              (i32x4.splat (i32.const 0x0fff)))
            (v128.and (i32x4.shr_u (local.get $absX) (i32.const 13)) (i32x4.splat (i32.const 1))))
          (i32.const 13))))
    (local.set $res (v128.bitselect (local.get $sign) (local.get $norm) (i32x4.eq (local.get $absX) (i32x4.splat (i32.const 0)))))
    (if (v128.any_true
          (i32x4.lt_u
            (i32x4.sub (local.get $absX) (i32x4.splat (i32.const 1)))
            (i32x4.splat (i32.const 0x387fffff))))
      (then
        (v128.store (i32.const 268992) (local.get $c))
        (v128.store (i32.const 269008) (local.get $res))
        (local.set $k (i32.const 0))
        (loop $sub
          (local.set $xk (i32.load offset=268992 (local.get $k)))
          (local.set $ax (i32.and (local.get $xk) (i32.const 0x7fffffff)))
          (if (i32.lt_u (i32.sub (local.get $ax) (i32.const 1)) (i32.const 0x387fffff))
            (then (i32.store offset=269008 (local.get $k) (call $subHalf (local.get $xk)))))
          (local.set $k (i32.add (local.get $k) (i32.const 4)))
          (br_if $sub (i32.lt_u (local.get $k) (i32.const 16))))
        (return (v128.load (i32.const 269008)))))
    (local.get $res))

  (func $blendAxis
    (param $srcBase i32) (param $dstBase i32)
    (param $y0 i32) (param $y1 i32)
    (param $x0 i32) (param $x1 i32)
    (param $matStep i32) (param $ptrStep i32)
    (param $waterId i32) (param $hasWater i32)
    (local $iy i32) (local $ix i32) (local $row i32) (local $idx i32)
    (local $bOff i32) (local $sPtr i32) (local $dPtr i32) (local $pL i32) (local $pR i32)
    (local $v025 v128) (local $v050 v128) (local $vL v128) (local $vC v128) (local $vR v128)
    (if (i32.gt_s (local.get $x0) (local.get $x1)) (then (return)))
    (local.set $v025 (f32x4.splat (f32.const 0.25)))
    (local.set $v050 (f32x4.splat (f32.const 0.5)))
    (local.set $iy (local.get $y0))
    (loop $yl
      (local.set $row (i32.mul (local.get $iy) (i32.const 65)))
      (local.set $bOff (i32.shl (i32.add (local.get $row) (local.get $x0)) (i32.const 4)))
      (local.set $sPtr (i32.add (local.get $srcBase) (local.get $bOff)))
      (local.set $dPtr (i32.add (local.get $dstBase) (local.get $bOff)))
      (local.set $ix (local.get $x0))
      (if (i32.and (i32.eqz (local.get $hasWater)) (i32.eq (local.get $ptrStep) (i32.const 16)))
        (then
          (local.set $vL (v128.load (i32.sub (local.get $sPtr) (i32.const 16))))
          (local.set $vC (v128.load (local.get $sPtr)))
          (loop $xlh
            (local.set $vR (v128.load offset=16 (local.get $sPtr)))
            (v128.store (local.get $dPtr)
              (f32x4.add
                (f32x4.mul (f32x4.add (local.get $vL) (local.get $vR)) (local.get $v025))
                (f32x4.mul (local.get $vC) (local.get $v050))))
            (local.set $vL (local.get $vC))
            (local.set $vC (local.get $vR))
            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 16)))
            (local.set $dPtr (i32.add (local.get $dPtr) (i32.const 16)))
            (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
            (br_if $xlh (i32.le_s (local.get $ix) (local.get $x1)))))
        (else
          (loop $xl
            (block $skip
              (if (local.get $hasWater)
                (then
                  (local.set $idx (i32.add (local.get $row) (local.get $ix)))
                  (br_if $skip (i32.eq (i32.load8_u offset=17960 (local.get $idx)) (local.get $waterId)))
                  (local.set $pL
                    (select
                      (i32.sub (local.get $sPtr) (local.get $ptrStep))
                      (local.get $sPtr)
                      (i32.ne (i32.load8_u offset=17960 (i32.sub (local.get $idx) (local.get $matStep))) (local.get $waterId))))
                  (local.set $pR
                    (select
                      (i32.add (local.get $sPtr) (local.get $ptrStep))
                      (local.get $sPtr)
                      (i32.ne (i32.load8_u offset=17960 (i32.add (local.get $idx) (local.get $matStep))) (local.get $waterId)))))
                (else
                  (local.set $pL (i32.sub (local.get $sPtr) (local.get $ptrStep)))
                  (local.set $pR (i32.add (local.get $sPtr) (local.get $ptrStep)))))
              (v128.store (local.get $dPtr)
                (f32x4.add
                  (f32x4.mul
                    (f32x4.add (v128.load (local.get $pL)) (v128.load (local.get $pR)))
                    (local.get $v025))
                  (f32x4.mul (v128.load (local.get $sPtr)) (local.get $v050)))))
            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 16)))
            (local.set $dPtr (i32.add (local.get $dPtr) (i32.const 16)))
            (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
            (br_if $xl (i32.le_s (local.get $ix) (local.get $x1))))))
      (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
      (br_if $yl (i32.le_s (local.get $iy) (local.get $y1)))))

  (func $blendMixedDry (param $waterId i32) (param $hasWater i32)
    (local $minX i32) (local $maxX i32) (local $minY i32) (local $maxY i32)
    (local $iy i32) (local $ix i32) (local $idx i32) (local $id i32)
    (local $nid i32) (local $differs i32)
    (local $y0 i32) (local $y1 i32) (local $x0 i32) (local $x1 i32)
    (local $hx0 i32) (local $hx1 i32) (local $vy0 i32) (local $vy1 i32)
    (local $hy0 i32) (local $hy1 i32) (local $pass i32) (local $row i32)
    (local $wPtr i32) (local $topOff i32) (local $botOff i32)
    (local.set $minX (i32.const 65))
    (local.set $maxX (i32.const -1))
    (local.set $minY (i32.const 65))
    (local.set $maxY (i32.const -1))
    (local.set $iy (i32.const 0))
    (loop $sy
      (local.set $ix (i32.const 0))
      (local.set $row (i32.mul (local.get $iy) (i32.const 65)))
      (loop $sx
        (local.set $idx (i32.add (local.get $row) (local.get $ix)))
        (local.set $id (i32.load8_u offset=17960 (local.get $idx)))
        (if (i32.or (i32.eqz (local.get $hasWater)) (i32.ne (local.get $id) (local.get $waterId)))
          (then
            (local.set $differs (i32.const 0))
            (if (i32.lt_s (local.get $ix) (i32.const 64))
              (then
                (local.set $nid (i32.load8_u offset=17961 (local.get $idx)))
                (if (i32.and
                      (i32.ne (local.get $nid) (local.get $id))
                      (i32.or (i32.eqz (local.get $hasWater)) (i32.ne (local.get $nid) (local.get $waterId))))
                  (then
                    (local.set $differs (i32.const 1))
                    (if (i32.gt_s (i32.add (local.get $ix) (i32.const 1)) (local.get $maxX))
                      (then (local.set $maxX (i32.add (local.get $ix) (i32.const 1)))))))))
            (if (i32.lt_s (local.get $iy) (i32.const 64))
              (then
                (local.set $nid (i32.load8_u offset=18025 (local.get $idx)))
                (if (i32.and
                      (i32.ne (local.get $nid) (local.get $id))
                      (i32.or (i32.eqz (local.get $hasWater)) (i32.ne (local.get $nid) (local.get $waterId))))
                  (then
                    (local.set $differs (i32.const 1))
                    (if (i32.gt_s (i32.add (local.get $iy) (i32.const 1)) (local.get $maxY))
                      (then (local.set $maxY (i32.add (local.get $iy) (i32.const 1)))))))))
            (if (local.get $differs)
              (then
                (if (i32.lt_s (local.get $ix) (local.get $minX)) (then (local.set $minX (local.get $ix))))
                (if (i32.gt_s (local.get $ix) (local.get $maxX)) (then (local.set $maxX (local.get $ix))))
                (if (i32.lt_s (local.get $iy) (local.get $minY)) (then (local.set $minY (local.get $iy))))
                (if (i32.gt_s (local.get $iy) (local.get $maxY)) (then (local.set $maxY (local.get $iy))))))))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $sx (i32.lt_s (local.get $ix) (i32.const 65))))
      (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
      (br_if $sy (i32.lt_s (local.get $iy) (i32.const 65))))

    (if (i32.lt_s (local.get $maxX) (local.get $minX)) (then (return)))

    (local.set $y0 (call $max0 (i32.sub (local.get $minY) (i32.const 4))))
    (local.set $y1 (call $min64 (i32.add (local.get $maxY) (i32.const 4))))
    (local.set $x0 (call $max0 (i32.sub (local.get $minX) (i32.const 4))))
    (local.set $x1 (call $min64 (i32.add (local.get $maxX) (i32.const 4))))
    (local.set $hx0 (select (i32.const 1) (local.get $x0) (i32.le_s (local.get $x0) (i32.const 1))))
    (local.set $hx1 (select (i32.const 63) (local.get $x1) (i32.ge_s (local.get $x1) (i32.const 63))))
    (local.set $vy0 (select (i32.const 1) (local.get $y0) (i32.le_s (local.get $y0) (i32.const 1))))
    (local.set $vy1 (select (i32.const 63) (local.get $y1) (i32.ge_s (local.get $y1) (i32.const 63))))
    (local.set $hy0 (i32.sub (local.get $vy0) (i32.const 1)))
    (local.set $hy1 (i32.add (local.get $vy1) (i32.const 1)))

    (local.set $pass (i32.const 0))
    (loop $passes
      (local.set $iy (local.get $hy0))
      (loop $hy
        (local.set $row (i32.mul (local.get $iy) (i32.const 65)))
        (local.set $wPtr (i32.shl (i32.add (local.get $row) (i32.sub (local.get $hx0) (i32.const 1))) (i32.const 4)))
        (v128.store offset=154880 (local.get $wPtr) (v128.load offset=87280 (local.get $wPtr)))
        (local.set $wPtr (i32.shl (i32.add (local.get $row) (i32.add (local.get $hx1) (i32.const 1))) (i32.const 4)))
        (v128.store offset=154880 (local.get $wPtr) (v128.load offset=87280 (local.get $wPtr)))
        (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
        (br_if $hy (i32.le_s (local.get $iy) (local.get $hy1))))
      (call $blendAxis
        (i32.const 87280) (i32.const 154880)
        (local.get $hy0) (local.get $hy1) (local.get $hx0) (local.get $hx1)
        (i32.const 1) (i32.const 16) (local.get $waterId) (local.get $hasWater))

      (local.set $topOff (i32.shl (i32.mul (i32.sub (local.get $vy0) (i32.const 1)) (i32.const 65)) (i32.const 4)))
      (local.set $botOff (i32.shl (i32.mul (i32.add (local.get $vy1) (i32.const 1)) (i32.const 65)) (i32.const 4)))
      (local.set $ix (local.get $x0))
      (loop $vedge
        (local.set $nid (i32.shl (local.get $ix) (i32.const 4)))
        (v128.store offset=87280
          (i32.add (local.get $topOff) (local.get $nid))
          (v128.load offset=154880 (i32.add (local.get $topOff) (local.get $nid))))
        (v128.store offset=87280
          (i32.add (local.get $botOff) (local.get $nid))
          (v128.load offset=154880 (i32.add (local.get $botOff) (local.get $nid))))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $vedge (i32.le_s (local.get $ix) (local.get $x1))))
      (call $blendAxis
        (i32.const 154880) (i32.const 87280)
        (local.get $vy0) (local.get $vy1) (local.get $x0) (local.get $x1)
        (i32.const 65) (i32.const 1040) (local.get $waterId) (local.get $hasWater))

      (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
      (br_if $passes (i32.lt_s (local.get $pass) (i32.const 4)))))

  (func $accPair (param $acc v128) (param $cnt i32) (param $mIdx i32) (param $step i32) (result v128 i32)
    (local $nIdx i32)
    (local.set $nIdx (i32.sub (local.get $mIdx) (local.get $step)))
    (if (i32.load8_u offset=222480 (local.get $nIdx))
      (then
        (local.set $acc (f32x4.add (local.get $acc) (v128.load (call $wAddr (local.get $nIdx)))))
        (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))))
    (local.set $nIdx (i32.add (local.get $mIdx) (local.get $step)))
    (if (i32.load8_u offset=222480 (local.get $nIdx))
      (then
        (local.set $acc (f32x4.add (local.get $acc) (v128.load (call $wAddr (local.get $nIdx)))))
        (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))))
    (local.get $acc)
    (local.get $cnt))

  (func $tryFillCoastalTexel (param $mIdx i32) (param $ix i32) (param $iy i32) (result i32)
    (local $isX i32) (local $isY i32) (local $cnt i32) (local $acc v128)
    (local.set $isX (i32.or (i32.eqz (local.get $ix)) (i32.eq (local.get $ix) (i32.const 64))))
    (local.set $isY (i32.or (i32.eqz (local.get $iy)) (i32.eq (local.get $iy) (i32.const 64))))
    (if (i32.and (local.get $isX) (local.get $isY)) (then (return (i32.const 0))))
    (local.set $acc (i32x4.splat (i32.const 0)))
    (local.set $cnt (i32.const 0))
    (if (local.get $isX)
      (then
        (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 65))
        (local.set $cnt) (local.set $acc))
      (else
        (if (local.get $isY)
          (then
            (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 1))
            (local.set $cnt) (local.set $acc))
          (else
            (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 1))
            (local.set $cnt) (local.set $acc)
            (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 65))
            (local.set $cnt) (local.set $acc)
            (if (i32.eqz (local.get $cnt))
              (then
                (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 64))
                (local.set $cnt) (local.set $acc)
                (call $accPair (local.get $acc) (local.get $cnt) (local.get $mIdx) (i32.const 66))
                (local.set $cnt) (local.set $acc)))))))
    (if (i32.eqz (local.get $cnt)) (then (return (i32.const 0))))
    (v128.store
      (call $wAddr (local.get $mIdx))
      (f32x4.mul (local.get $acc) (f32x4.splat (f32.div (f32.const 1.0) (f32.convert_i32_s (local.get $cnt))))))
    (i32.const 1))

  (func $collectNextFrontier (param $newCount i32) (param $outPtr i32) (result i32)
    (local $stamp i32) (local $fLen i32) (local $k i32) (local $idx i32)
    (local $iy i32) (local $ix i32) (local $y0 i32) (local $y1 i32)
    (local $x0 i32) (local $x1 i32) (local $ny i32) (local $nx i32)
    (local $nRow i32) (local $nIdx i32)
    (if (i32.le_s (local.get $newCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $stamp (i32.add (global.get $dilationStamp) (i32.const 1)))
    (if (i32.eqz (local.get $stamp))
      (then
        (memory.fill (i32.const 252080) (i32.const 0) (i32.const 16900))
        (local.set $stamp (i32.const 1))))
    (global.set $dilationStamp (local.get $stamp))
    (local.set $fLen (i32.const 0))
    (local.set $k (i32.const 0))
    (loop $kl
      (local.set $idx (i32.load16_u offset=243624 (i32.shl (local.get $k) (i32.const 1))))
      (local.set $iy (i32.div_s (local.get $idx) (i32.const 65)))
      (local.set $ix (i32.sub (local.get $idx) (i32.mul (local.get $iy) (i32.const 65))))
      (local.set $y0 (call $max0 (i32.sub (local.get $iy) (i32.const 1))))
      (local.set $y1 (call $min64 (i32.add (local.get $iy) (i32.const 1))))
      (local.set $x0 (call $max0 (i32.sub (local.get $ix) (i32.const 1))))
      (local.set $x1 (call $min64 (i32.add (local.get $ix) (i32.const 1))))
      (local.set $ny (local.get $y0))
      (loop $nyl
        (local.set $nRow (i32.mul (local.get $ny) (i32.const 65)))
        (local.set $nx (local.get $x0))
        (loop $nxl
          (local.set $nIdx (i32.add (local.get $nRow) (local.get $nx)))
          (if (i32.eqz (i32.load8_u offset=222480 (local.get $nIdx)))
            (then
              (if (i32.ne (i32.load offset=252080 (i32.shl (local.get $nIdx) (i32.const 2))) (local.get $stamp))
                (then
                  (i32.store offset=252080 (i32.shl (local.get $nIdx) (i32.const 2)) (local.get $stamp))
                  (i32.store16 (i32.add (local.get $outPtr) (i32.shl (local.get $fLen) (i32.const 1))) (local.get $nIdx))
                  (local.set $fLen (i32.add (local.get $fLen) (i32.const 1)))))))
          (local.set $nx (i32.add (local.get $nx) (i32.const 1)))
          (br_if $nxl (i32.le_s (local.get $nx) (local.get $x1))))
        (local.set $ny (i32.add (local.get $ny) (i32.const 1)))
        (br_if $nyl (i32.le_s (local.get $ny) (local.get $y1))))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $kl (i32.lt_s (local.get $k) (local.get $newCount))))
    (local.get $fLen))

  (func $fillCorner (param $ix i32) (param $iy i32) (param $dx i32) (param $dy i32) (param $fbPtr i32)
    (local $mIdx i32)
    (local.set $mIdx (i32.add (i32.mul (local.get $iy) (i32.const 65)) (local.get $ix)))
    (if (i32.load8_u offset=222480 (local.get $mIdx)) (then (return)))
    (if (i32.or
          (i32.load8_u offset=222480 (i32.add (i32.mul (local.get $iy) (i32.const 65)) (i32.add (local.get $ix) (local.get $dx))))
          (i32.or
            (i32.load8_u offset=222480 (i32.add (i32.mul (i32.add (local.get $iy) (local.get $dy)) (i32.const 65)) (local.get $ix)))
            (i32.load8_u offset=222480 (i32.add (i32.mul (i32.add (local.get $iy) (local.get $dy)) (i32.const 65)) (i32.add (local.get $ix) (local.get $dx))))))
      (then
        (v128.store (call $wAddr (local.get $mIdx)) (v128.load (local.get $fbPtr)))
        (i32.store8 offset=222480 (local.get $mIdx) (i32.const 1)))))

  (func $fillEdge (param $ix i32) (param $iy i32) (param $waterId i32)
    (local $mIdx i32) (local $y0 i32) (local $y1 i32) (local $x0 i32) (local $x1 i32)
    (local $ny i32) (local $nx i32) (local $row i32) (local $nId i32) (local $cnt i32) (local $acc v128)
    (local.set $mIdx (i32.add (i32.mul (local.get $iy) (i32.const 65)) (local.get $ix)))
    (if (i32.load8_u offset=222480 (local.get $mIdx)) (then (return)))
    (local.set $y0 (call $max0 (i32.sub (local.get $iy) (i32.const 4))))
    (local.set $y1 (call $min64 (i32.add (local.get $iy) (i32.const 4))))
    (local.set $x0 (call $max0 (i32.sub (local.get $ix) (i32.const 4))))
    (local.set $x1 (call $min64 (i32.add (local.get $ix) (i32.const 4))))
    (local.set $acc (i32x4.splat (i32.const 0)))
    (local.set $cnt (i32.const 0))
    (local.set $ny (local.get $y0))
    (loop $nyf
      (local.set $row (i32.mul (local.get $ny) (i32.const 65)))
      (local.set $nx (local.get $x0))
      (loop $nxf
        (local.set $nId (i32.load8_u offset=17960 (i32.add (local.get $row) (local.get $nx))))
        (if (i32.ne (local.get $nId) (local.get $waterId))
          (then
            (local.set $acc (f32x4.add (local.get $acc) (v128.load offset=22192 (i32.shl (local.get $nId) (i32.const 4)))))
            (local.set $cnt (i32.add (local.get $cnt) (i32.const 1)))))
        (local.set $nx (i32.add (local.get $nx) (i32.const 1)))
        (br_if $nxf (i32.le_s (local.get $nx) (local.get $x1))))
      (local.set $ny (i32.add (local.get $ny) (i32.const 1)))
      (br_if $nyf (i32.le_s (local.get $ny) (local.get $y1))))
    (if (local.get $cnt)
      (then
        (v128.store
          (call $wAddr (local.get $mIdx))
          (f32x4.mul (local.get $acc) (f32x4.splat (f32.div (f32.const 1.0) (f32.convert_i32_s (local.get $cnt))))))
        (i32.store8 offset=222480 (local.get $mIdx) (i32.const 1)))))

  ;; Returns bitmask:
  ;;   bit 0 (1): upload data.heights unchanged
  ;;   bit 1 (2): pure-ocean tile (TS fills heightScratch=sentinelM, slopeScratch=0, materialScratchU32=waterU32)
  ;;   bit 2 (4): uniform material (TS fills materialScratchU32=paletteU32[(flags >>> 8) & 0xff])
  (func (export "bakeTerrainLayer")
    (param $waterId i32)
    (param $invTwoStep f64)
    (param $waterLevelM f64)
    (param $sentinelM f64)
    (param $coastalFallbackId i32)
    (param $minH f64)
    (param $preserveSeabed i32)
    (result i32)

    (local $hasWater i32) (local $hasLand i32) (local $firstDryId i32) (local $hasMixedDry i32)
    (local $useOrigH i32) (local $i i32) (local $id i32)
    (local $iy i32) (local $ix i32) (local $hBase i32) (local $hPtr i32)
    (local $hSrc i32) (local $mRow i32) (local $mIdx i32) (local $outOff i32)
    (local $rawH f64) (local $sentinelF32 f32)
    (local $uId i32) (local $fillVal i32)
    (local $newCount i32) (local $frontierPtr i32) (local $nextPtr i32) (local $tmp i32)
    (local $frontierLen i32) (local $pass i32) (local $k i32) (local $fbPtr i32)
    (local $wPtr i32) (local $matOut i32)
    (local $wBits i32) (local $dryBits i32) (local $mPtr i32) (local $m4 i32)
    (local $waterPack32 i32) (local $skipWaterSlopes i32)
    (local $wVec v128) (local $dryVec v128) (local $chunk v128)
    (local $wlVec v128) (local $invVec v128) (local $zeroVec v128) (local $waterMask32 v128)
    (local $s4 v128) (local $u4 v128) (local $packed4 v128) (local $keepMask v128)
    (local $oneVec v128) (local $alphaMask v128) (local $scaleVec v128) (local $halfVec v128)
    (local $rgba v128) (local $clamped v128) (local $idxVec v128)

    (local.set $hasWater (i32.const 0))
    (local.set $hasLand (i32.const 0))
    (local.set $firstDryId (i32.const -1))
    (local.set $hasMixedDry (i32.const 0))
    (local.set $wVec (i8x16.splat (local.get $waterId)))
    (local.set $i (i32.const 17960))
    (loop $scan
      (local.set $chunk (v128.load align=1 (local.get $i)))
      (local.set $wBits (i8x16.bitmask (i8x16.eq (local.get $chunk) (local.get $wVec))))
      (if (local.get $wBits)
        (then (local.set $hasWater (i32.const 1))))
      (local.set $dryBits (i32.xor (local.get $wBits) (i32.const 0xffff)))
      (if (local.get $dryBits)
        (then
          (local.set $hasLand (i32.const 1))
          (if (i32.lt_s (local.get $firstDryId) (i32.const 0))
            (then
              (local.set $firstDryId (i32.load8_u (i32.add (local.get $i) (i32.ctz (local.get $dryBits)))))
              (local.set $dryVec (i8x16.splat (local.get $firstDryId)))))
          (if (i32.and (i8x16.bitmask (i8x16.ne (local.get $chunk) (local.get $dryVec))) (local.get $dryBits))
            (then (local.set $hasMixedDry (i32.const 1))))))
      (local.set $i (select (i32.const 22169) (i32.add (local.get $i) (i32.const 16)) (i32.eq (local.get $i) (i32.const 22168))))
      (br_if $scan (i32.lt_u (local.get $i) (i32.const 22185))))

    (if (i32.and (i32.eqz (local.get $preserveSeabed)) (i32.and (local.get $hasWater) (i32.eqz (local.get $hasLand))))
      (then (return (i32.const 2))))

    (local.set $useOrigH (i32.const 0))
    (local.set $sentinelF32 (f32.demote_f64 (local.get $sentinelM)))

    (if (i32.and (i32.eqz (local.get $hasWater)) (f64.ge (local.get $minH) (local.get $waterLevelM)))
      (then
        (local.set $hSrc (i32.const 0))
        (local.set $useOrigH (i32.const 1)))
      (else
        (if (local.get $preserveSeabed)
          (then
            (memory.copy (i32.const 35512) (i32.const 0) (i32.const 17956))
            (local.set $hSrc (i32.const 0)))
          (else
            (local.set $wlVec (f32x4.splat (f32.demote_f64 (local.get $waterLevelM))))
            (local.set $i (i32.const 0))
            (loop $ch
              (v128.store offset=35512 align=4
                (local.get $i)
                (f32x4.max (v128.load (local.get $i)) (local.get $wlVec)))
              (local.set $i (select (i32.const 17940) (i32.add (local.get $i) (i32.const 16)) (i32.eq (local.get $i) (i32.const 17936))))
              (br_if $ch (i32.lt_u (local.get $i) (i32.const 17952))))
            (local.set $hSrc (i32.const 35512))))))

    (local.set $invVec (f32x4.splat (f32.demote_f64 (local.get $invTwoStep))))
    (local.set $zeroVec (i32x4.splat (i32.const 0)))
    (local.set $waterMask32 (i32x4.splat (local.get $waterId)))
    (local.set $waterPack32 (i32.mul (i32.and (local.get $waterId) (i32.const 255)) (i32.const 0x01010101)))
    (local.set $skipWaterSlopes (i32.and (local.get $hasWater) (i32.eqz (local.get $preserveSeabed))))
    (local.set $iy (i32.const 0))
    (loop $msy
      (local.set $hBase (i32.add (local.get $hSrc) (i32.add (i32.shl (i32.mul (i32.add (local.get $iy) (i32.const 1)) (i32.const 67)) (i32.const 2)) (i32.const 4))))
      (local.set $mRow (i32.mul (local.get $iy) (i32.const 65)))
      (local.set $mPtr (i32.add (i32.const 17960) (local.get $mRow)))
      (local.set $outOff (i32.add (i32.const 53472) (i32.shl (local.get $mRow) (i32.const 2))))
      (local.set $ix (i32.const 0))
      (loop $msx
        (if (i32.and
              (local.get $skipWaterSlopes)
              (i32.eq (local.tee $m4 (i32.load align=1 (local.get $mPtr))) (local.get $waterPack32)))
          (then (v128.store align=4 (local.get $outOff) (local.get $zeroVec)))
          (else
            (local.set $s4
              (call $f32x4ToF16
                (f32x4.mul
                  (f32x4.sub
                    (v128.load offset=4 align=4 (local.get $hBase))
                    (v128.load align=4 (i32.sub (local.get $hBase) (i32.const 4))))
                  (local.get $invVec))))
            (local.set $u4
              (call $f32x4ToF16
                (f32x4.mul
                  (f32x4.sub
                    (v128.load offset=268 align=4 (local.get $hBase))
                    (v128.load align=4 (i32.sub (local.get $hBase) (i32.const 268))))
                  (local.get $invVec))))
            (local.set $packed4 (v128.or (local.get $s4) (i32x4.shl (local.get $u4) (i32.const 16))))
            (if (local.get $skipWaterSlopes)
              (then
                (local.set $packed4
                  (v128.and
                    (local.get $packed4)
                    (i32x4.ne
                      (i32x4.extend_low_i16x8_u (i16x8.extend_low_i8x16_u (i32x4.splat (local.get $m4))))
                      (local.get $waterMask32))))))
            (v128.store align=4 (local.get $outOff) (local.get $packed4))))
        (local.set $id (select (i32.const 1) (i32.const 4) (i32.eq (local.get $ix) (i32.const 60))))
        (local.set $hBase (i32.add (local.get $hBase) (i32.shl (local.get $id) (i32.const 2))))
        (local.set $mPtr (i32.add (local.get $mPtr) (local.get $id)))
        (local.set $outOff (i32.add (local.get $outOff) (i32.shl (local.get $id) (i32.const 2))))
        (local.set $ix (i32.add (local.get $ix) (local.get $id)))
        (br_if $msx (i32.lt_s (local.get $ix) (i32.const 64))))
      (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
      (br_if $msy (i32.lt_s (local.get $iy) (i32.const 65))))

    (if (local.get $hasWater)
      (then
        (local.set $iy (i32.const 0))
        (loop $mhy
          (local.set $hBase (i32.mul (i32.add (local.get $iy) (i32.const 1)) (i32.const 67)))
          (local.set $mRow (i32.mul (local.get $iy) (i32.const 65)))
          (local.set $ix (i32.const 0))
          (loop $mhx
            (if (i32.eq (i32.load8_u offset=17960 (i32.add (local.get $mRow) (local.get $ix))) (local.get $waterId))
              (then
                (local.set $hPtr (i32.shl (i32.add (i32.add (local.get $hBase) (local.get $ix)) (i32.const 1)) (i32.const 2)))
                (local.set $rawH (f64.promote_f32 (f32.load (local.get $hPtr))))
                (if (local.get $preserveSeabed)
                  (then
                    (if (i32.and (f64.le (local.get $rawH) (local.get $waterLevelM)) (f64.gt (local.get $rawH) (local.get $sentinelM)))
                      (then (f32.store offset=35512 (local.get $hPtr) (local.get $sentinelF32)))))
                  (else
                    (f32.store offset=35512 (local.get $hPtr)
                      (f32.demote_f64
                        (select
                          (f64.min (local.get $rawH) (local.get $sentinelM))
                          (local.get $sentinelM)
                          (f64.le (local.get $rawH) (local.get $waterLevelM)))))))))
            (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
            (br_if $mhx (i32.lt_s (local.get $ix) (i32.const 65))))
          (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
          (br_if $mhy (i32.lt_s (local.get $iy) (i32.const 65))))))

    (if (i32.and
          (i32.or (i32.eqz (local.get $hasWater)) (i32.eqz (local.get $hasLand)))
          (i32.eqz (local.get $hasMixedDry)))
      (then
        (local.set $uId
          (select
            (local.get $waterId)
            (select (i32.const 0) (local.get $firstDryId) (i32.lt_s (local.get $firstDryId) (i32.const 0)))
            (local.get $hasWater)))
        (return
          (i32.or
            (local.get $useOrigH)
            (i32.or
              (i32.const 4)
              (i32.shl (i32.and (local.get $uId) (i32.const 255)) (i32.const 8)))))))

    (local.set $i (i32.const 0))
    (loop $seed
      (local.set $id (i32.load8_u offset=17960 (local.get $i)))
      (if (i32.ne (local.get $id) (local.get $waterId))
        (then
          (v128.store (call $wAddr (local.get $i)) (v128.load offset=22192 (i32.shl (local.get $id) (i32.const 4))))
          (i32.store8 offset=222480 (local.get $i) (i32.const 1)))
        (else
          (i32.store8 offset=222480 (local.get $i) (i32.const 0))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $seed (i32.lt_s (local.get $i) (i32.const 4225))))

    (if (local.get $hasMixedDry)
      (then (call $blendMixedDry (local.get $waterId) (local.get $hasWater))))

    (if (local.get $hasWater)
      (then
        (local.set $newCount (i32.const 0))
        (local.set $iy (i32.const 0))
        (loop $c0y
          (local.set $mRow (i32.mul (local.get $iy) (i32.const 65)))
          (local.set $ix (i32.const 0))
          (loop $c0x
            (local.set $mIdx (i32.add (local.get $mRow) (local.get $ix)))
            (if (i32.eqz (i32.load8_u offset=222480 (local.get $mIdx)))
              (then
                (if (call $tryFillCoastalTexel (local.get $mIdx) (local.get $ix) (local.get $iy))
                  (then
                    (i32.store16 offset=243624 (i32.shl (local.get $newCount) (i32.const 1)) (local.get $mIdx))
                    (local.set $newCount (i32.add (local.get $newCount) (i32.const 1)))))))
            (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
            (br_if $c0x (i32.lt_s (local.get $ix) (i32.const 65))))
          (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
          (br_if $c0y (i32.lt_s (local.get $iy) (i32.const 65))))
        (call $markFilled (local.get $newCount))

        (local.set $frontierPtr (i32.const 226712))
        (local.set $nextPtr (i32.const 235168))
        (local.set $frontierLen
          (if (result i32) (i32.gt_s (local.get $newCount) (i32.const 0))
            (then (call $collectNextFrontier (local.get $newCount) (local.get $frontierPtr)))
            (else (i32.const 0))))
        (local.set $pass (i32.const 1))
        (block $doneBfs
          (loop $bfs
            (br_if $doneBfs (i32.or (i32.ge_s (local.get $pass) (i32.const 5)) (i32.le_s (local.get $frontierLen) (i32.const 0))))
            (local.set $newCount (i32.const 0))
            (local.set $k (i32.const 0))
            (loop $fl
              (local.set $mIdx (i32.load16_u (i32.add (local.get $frontierPtr) (i32.shl (local.get $k) (i32.const 1)))))
              (if (i32.eqz (i32.load8_u offset=222480 (local.get $mIdx)))
                (then
                  (local.set $iy (i32.div_s (local.get $mIdx) (i32.const 65)))
                  (local.set $ix (i32.sub (local.get $mIdx) (i32.mul (local.get $iy) (i32.const 65))))
                  (if (call $tryFillCoastalTexel (local.get $mIdx) (local.get $ix) (local.get $iy))
                    (then
                      (i32.store16 offset=243624 (i32.shl (local.get $newCount) (i32.const 1)) (local.get $mIdx))
                      (local.set $newCount (i32.add (local.get $newCount) (i32.const 1)))))))
              (local.set $k (i32.add (local.get $k) (i32.const 1)))
              (br_if $fl (i32.lt_s (local.get $k) (local.get $frontierLen))))
            (br_if $doneBfs (i32.eqz (local.get $newCount)))
            (call $markFilled (local.get $newCount))
            (if (i32.lt_s (i32.add (local.get $pass) (i32.const 1)) (i32.const 5))
              (then
                (local.set $frontierLen (call $collectNextFrontier (local.get $newCount) (local.get $nextPtr)))
                (local.set $tmp (local.get $frontierPtr))
                (local.set $frontierPtr (local.get $nextPtr))
                (local.set $nextPtr (local.get $tmp))))
            (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
            (br $bfs)))

        (if (i32.eqz (local.get $preserveSeabed))
          (then
            (local.set $fbPtr (i32.add (i32.const 22192) (i32.shl (i32.and (local.get $coastalFallbackId) (i32.const 255)) (i32.const 4))))
            (call $fillCorner (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 1) (local.get $fbPtr))
            (call $fillCorner (i32.const 64) (i32.const 0) (i32.const -1) (i32.const 1) (local.get $fbPtr))
            (call $fillCorner (i32.const 0) (i32.const 64) (i32.const 1) (i32.const -1) (local.get $fbPtr))
            (call $fillCorner (i32.const 64) (i32.const 64) (i32.const -1) (i32.const -1) (local.get $fbPtr))
            (local.set $ix (i32.const 1))
            (loop $eh
              (call $fillEdge (local.get $ix) (i32.const 0) (local.get $waterId))
              (call $fillEdge (local.get $ix) (i32.const 64) (local.get $waterId))
              (call $fillEdge (i32.const 0) (local.get $ix) (local.get $waterId))
              (call $fillEdge (i32.const 64) (local.get $ix) (local.get $waterId))
              (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
              (br_if $eh (i32.lt_s (local.get $ix) (i32.const 64))))))))

    (local.set $fillVal (i32.load offset=26288 (i32.shl (i32.and (local.get $waterId) (i32.const 255)) (i32.const 2))))
    (local.set $oneVec (f32x4.splat (f32.const 1.0)))
    (local.set $alphaMask (i32x4.replace_lane 3 (local.get $zeroVec) (i32.const -1)))
    (local.set $scaleVec (f32x4.splat (f32.const 8192.0)))
    (local.set $halfVec (f32x4.splat (f32.const 0.5)))
    (local.set $i (i32.const 0))
    (local.set $wPtr (i32.const 87280))
    (local.set $matOut (i32.const 70376))
    (loop $pack
      (if (i32.or (i32.eqz (local.get $hasWater)) (i32.load8_u offset=222480 (local.get $i)))
        (then
          (local.set $rgba (v128.load (local.get $wPtr)))
          (local.set $clamped
            (f32x4.min (local.get $oneVec)
              (v128.and (local.get $rgba)
                (v128.and
                  (v128.and (f32x4.eq (local.get $rgba) (local.get $rgba)) (f32x4.gt (local.get $rgba) (local.get $zeroVec)))
                  (v128.or (local.get $alphaMask) (f32x4.eq (f32x4.sub (local.get $rgba) (local.get $rgba)) (local.get $zeroVec)))))))
          (local.set $idxVec
            (i32x4.trunc_sat_f32x4_s
              (f32x4.add
                (f32x4.mul (f32x4.sqrt (local.get $clamped)) (local.get $scaleVec))
                (local.get $halfVec))))
          (i32.store (local.get $matOut)
            (i32.or
              (i32.load8_u offset=27312 (i32x4.extract_lane 0 (local.get $idxVec)))
              (i32.or
                (i32.shl (i32.load8_u offset=27312 (i32x4.extract_lane 1 (local.get $idxVec))) (i32.const 8))
                (i32.or
                  (i32.shl (i32.load8_u offset=27312 (i32x4.extract_lane 2 (local.get $idxVec))) (i32.const 16))
                  (i32.shl
                    (i32.trunc_f64_s
                      (f64.add
                        (f64.mul (f64.promote_f32 (f32x4.extract_lane 3 (local.get $clamped))) (f64.const 255.0))
                        (f64.const 0.5)))
                    (i32.const 24)))))))
        (else
          (i32.store (local.get $matOut) (local.get $fillVal))))
      (local.set $wPtr (i32.add (local.get $wPtr) (i32.const 16)))
      (local.set $matOut (i32.add (local.get $matOut) (i32.const 4)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pack (i32.lt_s (local.get $i) (i32.const 4225))))

    (local.get $useOrigH))
)
