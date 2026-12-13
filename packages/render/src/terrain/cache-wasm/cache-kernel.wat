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
  (global $accR (mut f64) (f64.const 0))
  (global $accG (mut f64) (f64.const 0))
  (global $accB (mut f64) (f64.const 0))
  (global $accA (mut f64) (f64.const 0))
  (global $accCnt (mut i32) (i32.const 0))

  (func $max0 (param $v i32) (result i32)
    (select (i32.const 0) (local.get $v) (i32.le_s (local.get $v) (i32.const 0))))

  (func $min64 (param $v i32) (result i32)
    (select (i32.const 64) (local.get $v) (i32.ge_s (local.get $v) (i32.const 64))))

  (func $markFilled (param $n i32)
    (local $k i32)
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $k (i32.const 0))
    (loop $mk
      (i32.store8
        (i32.add (i32.const 222480) (i32.load16_u (i32.add (i32.const 243624) (i32.shl (local.get $k) (i32.const 1)))))
        (i32.const 1))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $mk (i32.lt_s (local.get $k) (local.get $n)))))

  (func $wAddr (param $idx i32) (result i32)
    (i32.add (i32.const 87280) (i32.shl (local.get $idx) (i32.const 4))))

  (func $clampAndHalf (param $v f64) (result i32)
    (local $x i32)
    (local $sign i32)
    (local $mant i32)
    (local $exp i32)
    (local $rounded i32)
    (if (f64.ne (local.get $v) (local.get $v))
      (then (return (i32.const 0))))
    (local.set $v
      (f64.max (f64.const -65504.0) (f64.min (f64.const 65504.0) (local.get $v))))
    (local.set $x (i32.reinterpret_f32 (f32.demote_f64 (local.get $v))))
    (local.set $sign (i32.and (i32.shr_u (local.get $x) (i32.const 16)) (i32.const 0x8000)))
    (local.set $mant (i32.and (local.get $x) (i32.const 0x007fffff)))
    (local.set $exp (i32.sub (i32.and (i32.shr_u (local.get $x) (i32.const 23)) (i32.const 0xff)) (i32.const 112)))
    (if (i32.le_s (local.get $exp) (i32.const 0))
      (then
        (if (i32.lt_s (local.get $exp) (i32.const -10))
          (then (return (local.get $sign))))
        (local.set $mant
          (i32.shr_u
            (i32.or (local.get $mant) (i32.const 0x00800000))
            (i32.sub (i32.const 1) (local.get $exp))))
        (return (i32.or (local.get $sign) (i32.shr_u (i32.add (local.get $mant) (i32.const 0x1000)) (i32.const 13))))))
    (if (i32.ge_s (local.get $exp) (i32.const 31))
      (then (return (i32.or (local.get $sign) (i32.const 0x7bff)))))
    (local.set $rounded
      (i32.add
        (i32.add (local.get $mant) (i32.const 0x0fff))
        (i32.and (i32.shr_u (local.get $mant) (i32.const 13)) (i32.const 1))))
    (if (i32.ge_s (local.get $rounded) (i32.const 0x00800000))
      (then
        (local.set $exp (i32.add (local.get $exp) (i32.const 1)))
        (if (i32.ge_s (local.get $exp) (i32.const 31))
          (then (return (i32.or (local.get $sign) (i32.const 0x7bff)))))
        (return (i32.or (local.get $sign) (i32.shl (local.get $exp) (i32.const 10))))))
    (i32.or
      (i32.or (local.get $sign) (i32.shl (local.get $exp) (i32.const 10)))
      (i32.shr_u (local.get $rounded) (i32.const 13))))

  (func $writeSlope (param $outPtr i32) (param $hPtr i32) (param $invTwoStep f64)
    (i32.store
      (local.get $outPtr)
      (i32.or
        (call $clampAndHalf
          (f64.mul
            (f64.sub
              (f64.promote_f32 (f32.load offset=4 (local.get $hPtr)))
              (f64.promote_f32 (f32.load (i32.sub (local.get $hPtr) (i32.const 4)))))
            (local.get $invTwoStep)))
        (i32.shl
          (call $clampAndHalf
            (f64.mul
              (f64.sub
                (f64.promote_f32 (f32.load offset=268 (local.get $hPtr)))
                (f64.promote_f32 (f32.load (i32.sub (local.get $hPtr) (i32.const 268)))))
              (local.get $invTwoStep)))
          (i32.const 16)))))

  (func $copyRgba (param $dst i32) (param $src i32)
    (i64.store (local.get $dst) (i64.load (local.get $src)))
    (i64.store offset=8 (local.get $dst) (i64.load offset=8 (local.get $src))))

  (func $blend121 (param $dst i32) (param $pL i32) (param $pC i32) (param $pR i32)
    (f32.store (local.get $dst)
      (f32.demote_f64
        (f64.add
          (f64.add
            (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load (local.get $pL))))
            (f64.mul (f64.const 0.5) (f64.promote_f32 (f32.load (local.get $pC)))))
          (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load (local.get $pR)))))))
    (f32.store offset=4 (local.get $dst)
      (f32.demote_f64
        (f64.add
          (f64.add
            (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=4 (local.get $pL))))
            (f64.mul (f64.const 0.5) (f64.promote_f32 (f32.load offset=4 (local.get $pC)))))
          (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=4 (local.get $pR)))))))
    (f32.store offset=8 (local.get $dst)
      (f32.demote_f64
        (f64.add
          (f64.add
            (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=8 (local.get $pL))))
            (f64.mul (f64.const 0.5) (f64.promote_f32 (f32.load offset=8 (local.get $pC)))))
          (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=8 (local.get $pR)))))))
    (f32.store offset=12 (local.get $dst)
      (f32.demote_f64
        (f64.add
          (f64.add
            (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=12 (local.get $pL))))
            (f64.mul (f64.const 0.5) (f64.promote_f32 (f32.load offset=12 (local.get $pC)))))
          (f64.mul (f64.const 0.25) (f64.promote_f32 (f32.load offset=12 (local.get $pR))))))))

  (func $blendAxis
    (param $srcBase i32) (param $dstBase i32)
    (param $y0 i32) (param $y1 i32)
    (param $x0 i32) (param $x1 i32)
    (param $matStep i32) (param $ptrStep i32)
    (param $waterId i32) (param $hasWater i32)
    (local $iy i32) (local $ix i32) (local $row i32) (local $idx i32)
    (local $bOff i32) (local $sPtr i32) (local $dPtr i32) (local $pL i32) (local $pR i32)
    (if (i32.gt_s (local.get $x0) (local.get $x1)) (then (return)))
    (local.set $iy (local.get $y0))
    (loop $yl
      (local.set $row (i32.mul (local.get $iy) (i32.const 65)))
      (local.set $ix (local.get $x0))
      (loop $xl
        (local.set $idx (i32.add (local.get $row) (local.get $ix)))
        (local.set $bOff (i32.shl (local.get $idx) (i32.const 4)))
        (local.set $sPtr (i32.add (local.get $srcBase) (local.get $bOff)))
        (local.set $dPtr (i32.add (local.get $dstBase) (local.get $bOff)))
        (if (i32.eqz (local.get $hasWater))
          (then
            (call $blend121
              (local.get $dPtr)
              (i32.sub (local.get $sPtr) (local.get $ptrStep))
              (local.get $sPtr)
              (i32.add (local.get $sPtr) (local.get $ptrStep))))
          (else
            (if (i32.ne (i32.load8_u (i32.add (i32.const 17960) (local.get $idx))) (local.get $waterId))
              (then
                (local.set $pL
                  (select
                    (i32.sub (local.get $sPtr) (local.get $ptrStep))
                    (local.get $sPtr)
                    (i32.ne (i32.load8_u (i32.add (i32.const 17960) (i32.sub (local.get $idx) (local.get $matStep)))) (local.get $waterId))))
                (local.set $pR
                  (select
                    (i32.add (local.get $sPtr) (local.get $ptrStep))
                    (local.get $sPtr)
                    (i32.ne (i32.load8_u (i32.add (i32.const 17960) (i32.add (local.get $idx) (local.get $matStep)))) (local.get $waterId))))
                (call $blend121 (local.get $dPtr) (local.get $pL) (local.get $sPtr) (local.get $pR))))))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $xl (i32.le_s (local.get $ix) (local.get $x1))))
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
        (local.set $id (i32.load8_u (i32.add (i32.const 17960) (local.get $idx))))
        (if (i32.or (i32.eqz (local.get $hasWater)) (i32.ne (local.get $id) (local.get $waterId)))
          (then
            (local.set $differs (i32.const 0))
            (if (i32.lt_s (local.get $ix) (i32.const 64))
              (then
                (local.set $nid (i32.load8_u (i32.add (i32.const 17961) (local.get $idx))))
                (if (i32.and
                      (i32.ne (local.get $nid) (local.get $id))
                      (i32.or (i32.eqz (local.get $hasWater)) (i32.ne (local.get $nid) (local.get $waterId))))
                  (then
                    (local.set $differs (i32.const 1))
                    (if (i32.gt_s (i32.add (local.get $ix) (i32.const 1)) (local.get $maxX))
                      (then (local.set $maxX (i32.add (local.get $ix) (i32.const 1)))))))))
            (if (i32.lt_s (local.get $iy) (i32.const 64))
              (then
                (local.set $nid (i32.load8_u (i32.add (i32.const 18025) (local.get $idx))))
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
        (call $copyRgba (i32.add (i32.const 154880) (local.get $wPtr)) (i32.add (i32.const 87280) (local.get $wPtr)))
        (local.set $wPtr (i32.shl (i32.add (local.get $row) (i32.add (local.get $hx1) (i32.const 1))) (i32.const 4)))
        (call $copyRgba (i32.add (i32.const 154880) (local.get $wPtr)) (i32.add (i32.const 87280) (local.get $wPtr)))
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
        (call $copyRgba
          (i32.add (i32.const 87280) (i32.add (local.get $topOff) (local.get $nid)))
          (i32.add (i32.const 154880) (i32.add (local.get $topOff) (local.get $nid))))
        (call $copyRgba
          (i32.add (i32.const 87280) (i32.add (local.get $botOff) (local.get $nid)))
          (i32.add (i32.const 154880) (i32.add (local.get $botOff) (local.get $nid))))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $vedge (i32.le_s (local.get $ix) (local.get $x1))))
      (call $blendAxis
        (i32.const 154880) (i32.const 87280)
        (local.get $vy0) (local.get $vy1) (local.get $x0) (local.get $x1)
        (i32.const 65) (i32.const 1040) (local.get $waterId) (local.get $hasWater))

      (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
      (br_if $passes (i32.lt_s (local.get $pass) (i32.const 4)))))

  (func $accReset
    (global.set $accR (f64.const 0))
    (global.set $accG (f64.const 0))
    (global.set $accB (f64.const 0))
    (global.set $accA (f64.const 0))
    (global.set $accCnt (i32.const 0)))

  (func $accFromPtr (param $p i32)
    (global.set $accR (f64.add (global.get $accR) (f64.promote_f32 (f32.load (local.get $p)))))
    (global.set $accG (f64.add (global.get $accG) (f64.promote_f32 (f32.load offset=4 (local.get $p)))))
    (global.set $accB (f64.add (global.get $accB) (f64.promote_f32 (f32.load offset=8 (local.get $p)))))
    (global.set $accA (f64.add (global.get $accA) (f64.promote_f32 (f32.load offset=12 (local.get $p)))))
    (global.set $accCnt (i32.add (global.get $accCnt) (i32.const 1))))

  (func $accIfFilled (param $nIdx i32)
    (if (i32.load8_u (i32.add (i32.const 222480) (local.get $nIdx)))
      (then (call $accFromPtr (call $wAddr (local.get $nIdx))))))

  (func $accStoreAvgWork (param $mIdx i32) (result i32)
    (local $cnt i32)
    (local $inv f64)
    (local $wPtr i32)
    (local.set $cnt (global.get $accCnt))
    (if (i32.eqz (local.get $cnt)) (then (return (i32.const 0))))
    (local.set $inv (f64.div (f64.const 1.0) (f64.convert_i32_s (local.get $cnt))))
    (local.set $wPtr (call $wAddr (local.get $mIdx)))
    (f32.store (local.get $wPtr) (f32.demote_f64 (f64.mul (global.get $accR) (local.get $inv))))
    (f32.store offset=4 (local.get $wPtr) (f32.demote_f64 (f64.mul (global.get $accG) (local.get $inv))))
    (f32.store offset=8 (local.get $wPtr) (f32.demote_f64 (f64.mul (global.get $accB) (local.get $inv))))
    (f32.store offset=12 (local.get $wPtr) (f32.demote_f64 (f64.mul (global.get $accA) (local.get $inv))))
    (i32.const 1))

  (func $tryFillCoastalTexel (param $mIdx i32) (param $ix i32) (param $iy i32) (result i32)
    (local $isX i32) (local $isY i32)
    (local.set $isX (i32.or (i32.eqz (local.get $ix)) (i32.eq (local.get $ix) (i32.const 64))))
    (local.set $isY (i32.or (i32.eqz (local.get $iy)) (i32.eq (local.get $iy) (i32.const 64))))
    (if (i32.and (local.get $isX) (local.get $isY)) (then (return (i32.const 0))))
    (call $accReset)
    (if (local.get $isX)
      (then
        (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 65)))
        (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 65))))
      (else
        (if (local.get $isY)
          (then
            (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 1)))
            (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 1))))
          (else
            (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 1)))
            (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 1)))
            (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 65)))
            (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 65)))
            (if (i32.eqz (global.get $accCnt))
              (then
                (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 66)))
                (call $accIfFilled (i32.sub (local.get $mIdx) (i32.const 64)))
                (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 64)))
                (call $accIfFilled (i32.add (local.get $mIdx) (i32.const 66)))))))))
    (call $accStoreAvgWork (local.get $mIdx)))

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
      (local.set $idx (i32.load16_u (i32.add (i32.const 243624) (i32.shl (local.get $k) (i32.const 1)))))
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
          (if (i32.eqz (i32.load8_u (i32.add (i32.const 222480) (local.get $nIdx))))
            (then
              (if (i32.ne (i32.load (i32.add (i32.const 252080) (i32.shl (local.get $nIdx) (i32.const 2)))) (local.get $stamp))
                (then
                  (i32.store (i32.add (i32.const 252080) (i32.shl (local.get $nIdx) (i32.const 2))) (local.get $stamp))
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
    (if (i32.load8_u (i32.add (i32.const 222480) (local.get $mIdx))) (then (return)))
    (if (i32.or
          (i32.load8_u (i32.add (i32.const 222480) (i32.add (i32.mul (local.get $iy) (i32.const 65)) (i32.add (local.get $ix) (local.get $dx)))))
          (i32.or
            (i32.load8_u (i32.add (i32.const 222480) (i32.add (i32.mul (i32.add (local.get $iy) (local.get $dy)) (i32.const 65)) (local.get $ix))))
            (i32.load8_u (i32.add (i32.const 222480) (i32.add (i32.mul (i32.add (local.get $iy) (local.get $dy)) (i32.const 65)) (i32.add (local.get $ix) (local.get $dx)))))))
      (then
        (call $copyRgba (call $wAddr (local.get $mIdx)) (local.get $fbPtr))
        (i32.store8 (i32.add (i32.const 222480) (local.get $mIdx)) (i32.const 1)))))

  (func $fillEdge (param $ix i32) (param $iy i32) (param $waterId i32)
    (local $mIdx i32) (local $y0 i32) (local $y1 i32) (local $x0 i32) (local $x1 i32)
    (local $ny i32) (local $nx i32) (local $row i32) (local $nId i32)
    (local.set $mIdx (i32.add (i32.mul (local.get $iy) (i32.const 65)) (local.get $ix)))
    (if (i32.load8_u (i32.add (i32.const 222480) (local.get $mIdx))) (then (return)))
    (local.set $y0 (call $max0 (i32.sub (local.get $iy) (i32.const 4))))
    (local.set $y1 (call $min64 (i32.add (local.get $iy) (i32.const 4))))
    (local.set $x0 (call $max0 (i32.sub (local.get $ix) (i32.const 4))))
    (local.set $x1 (call $min64 (i32.add (local.get $ix) (i32.const 4))))
    (call $accReset)
    (local.set $ny (local.get $y0))
    (loop $nyf
      (local.set $row (i32.mul (local.get $ny) (i32.const 65)))
      (local.set $nx (local.get $x0))
      (loop $nxf
        (local.set $nId (i32.load8_u (i32.add (i32.const 17960) (i32.add (local.get $row) (local.get $nx)))))
        (if (i32.ne (local.get $nId) (local.get $waterId))
          (then (call $accFromPtr (i32.add (i32.const 22192) (i32.shl (local.get $nId) (i32.const 4))))))
        (local.set $nx (i32.add (local.get $nx) (i32.const 1)))
        (br_if $nxf (i32.le_s (local.get $nx) (local.get $x1))))
      (local.set $ny (i32.add (local.get $ny) (i32.const 1)))
      (br_if $nyf (i32.le_s (local.get $ny) (local.get $y1))))
    (if (call $accStoreAvgWork (local.get $mIdx))
      (then (i32.store8 (i32.add (i32.const 222480) (local.get $mIdx)) (i32.const 1)))))

  (func $fastSrgb (param $lin f64) (result i32)
    (if (i32.or
          (f64.ne (f64.sub (local.get $lin) (local.get $lin)) (f64.const 0.0))
          (f64.le (local.get $lin) (f64.const 0.0)))
      (then (return (i32.const 0))))
    (if (f64.ge (local.get $lin) (f64.const 1.0))
      (then (return (i32.const 255))))
    (i32.load8_u
      (i32.add
        (i32.const 27312)
        (i32.trunc_f64_s (f64.add (f64.mul (f64.sqrt (local.get $lin)) (f64.const 8192.0)) (f64.const 0.5))))))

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
    (local $h f64) (local $rawH f64) (local $sentinelF32 f32)
    (local $uId i32) (local $fillVal i32)
    (local $newCount i32) (local $frontierPtr i32) (local $nextPtr i32) (local $tmp i32)
    (local $frontierLen i32) (local $pass i32) (local $k i32) (local $fbPtr i32)
    (local $wPtr i32) (local $aVal f64) (local $aByte i32) (local $matOut i32)

    (local.set $hasWater (i32.const 0))
    (local.set $hasLand (i32.const 0))
    (local.set $firstDryId (i32.const -1))
    (local.set $hasMixedDry (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $scan
      (local.set $id (i32.load8_u (i32.add (i32.const 17960) (local.get $i))))
      (if (i32.eq (local.get $id) (local.get $waterId))
        (then (local.set $hasWater (i32.const 1)))
        (else
          (local.set $hasLand (i32.const 1))
          (if (i32.lt_s (local.get $firstDryId) (i32.const 0))
            (then (local.set $firstDryId (local.get $id)))
            (else
              (if (i32.ne (local.get $id) (local.get $firstDryId))
                (then (local.set $hasMixedDry (i32.const 1))))))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $scan (i32.lt_s (local.get $i) (i32.const 4225))))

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
            (local.set $i (i32.const 0))
            (loop $ch
              (local.set $h (f64.promote_f32 (f32.load (i32.shl (local.get $i) (i32.const 2)))))
              (f32.store
                (i32.add (i32.const 35512) (i32.shl (local.get $i) (i32.const 2)))
                (f32.demote_f64 (f64.max (local.get $h) (local.get $waterLevelM))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br_if $ch (i32.lt_s (local.get $i) (i32.const 4489))))
            (local.set $hSrc (i32.const 35512))))))

    (local.set $iy (i32.const 0))
    (loop $msy
      (local.set $hBase (i32.add (local.get $hSrc) (i32.add (i32.shl (i32.mul (i32.add (local.get $iy) (i32.const 1)) (i32.const 67)) (i32.const 2)) (i32.const 4))))
      (local.set $mRow (i32.mul (local.get $iy) (i32.const 65)))
      (local.set $outOff (i32.add (i32.const 53472) (i32.shl (local.get $mRow) (i32.const 2))))
      (local.set $ix (i32.const 0))
      (loop $msx
        (if (i32.and
              (i32.and (local.get $hasWater) (i32.eqz (local.get $preserveSeabed)))
              (i32.eq (i32.load8_u (i32.add (i32.const 17960) (i32.add (local.get $mRow) (local.get $ix)))) (local.get $waterId)))
          (then (i32.store (local.get $outOff) (i32.const 0)))
          (else (call $writeSlope (local.get $outOff) (local.get $hBase) (local.get $invTwoStep))))
        (local.set $hBase (i32.add (local.get $hBase) (i32.const 4)))
        (local.set $outOff (i32.add (local.get $outOff) (i32.const 4)))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $msx (i32.lt_s (local.get $ix) (i32.const 65))))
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
            (if (i32.eq (i32.load8_u (i32.add (i32.const 17960) (i32.add (local.get $mRow) (local.get $ix)))) (local.get $waterId))
              (then
                (local.set $hPtr (i32.shl (i32.add (i32.add (local.get $hBase) (local.get $ix)) (i32.const 1)) (i32.const 2)))
                (local.set $rawH (f64.promote_f32 (f32.load (local.get $hPtr))))
                (if (local.get $preserveSeabed)
                  (then
                    (if (i32.and (f64.le (local.get $rawH) (local.get $waterLevelM)) (f64.gt (local.get $rawH) (local.get $sentinelM)))
                      (then (f32.store (i32.add (i32.const 35512) (local.get $hPtr)) (local.get $sentinelF32)))))
                  (else
                    (f32.store
                      (i32.add (i32.const 35512) (local.get $hPtr))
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
      (local.set $id (i32.load8_u (i32.add (i32.const 17960) (local.get $i))))
      (if (i32.ne (local.get $id) (local.get $waterId))
        (then
          (call $copyRgba
            (call $wAddr (local.get $i))
            (i32.add (i32.const 22192) (i32.shl (local.get $id) (i32.const 4))))
          (i32.store8 (i32.add (i32.const 222480) (local.get $i)) (i32.const 1)))
        (else
          (i32.store8 (i32.add (i32.const 222480) (local.get $i)) (i32.const 0))))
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
            (if (i32.eqz (i32.load8_u (i32.add (i32.const 222480) (local.get $mIdx))))
              (then
                (if (call $tryFillCoastalTexel (local.get $mIdx) (local.get $ix) (local.get $iy))
                  (then
                    (i32.store16 (i32.add (i32.const 243624) (i32.shl (local.get $newCount) (i32.const 1))) (local.get $mIdx))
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
              (if (i32.eqz (i32.load8_u (i32.add (i32.const 222480) (local.get $mIdx))))
                (then
                  (local.set $iy (i32.div_s (local.get $mIdx) (i32.const 65)))
                  (local.set $ix (i32.sub (local.get $mIdx) (i32.mul (local.get $iy) (i32.const 65))))
                  (if (call $tryFillCoastalTexel (local.get $mIdx) (local.get $ix) (local.get $iy))
                    (then
                      (i32.store16 (i32.add (i32.const 243624) (i32.shl (local.get $newCount) (i32.const 1))) (local.get $mIdx))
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

    (local.set $fillVal (i32.load (i32.add (i32.const 26288) (i32.shl (i32.and (local.get $waterId) (i32.const 255)) (i32.const 2)))))
    (local.set $i (i32.const 0))
    (loop $pack
      (local.set $matOut (i32.add (i32.const 70376) (i32.shl (local.get $i) (i32.const 2))))
      (if (i32.load8_u (i32.add (i32.const 222480) (local.get $i)))
        (then
          (local.set $wPtr (call $wAddr (local.get $i)))
          (local.set $aVal (f64.promote_f32 (f32.load offset=12 (local.get $wPtr))))
          (local.set $aByte
            (if (result i32)
              (i32.or
                (f64.ne (local.get $aVal) (local.get $aVal))
                (f64.le (local.get $aVal) (f64.const 0.0)))
              (then (i32.const 0))
              (else
                (if (result i32) (f64.ge (local.get $aVal) (f64.const 1.0))
                  (then (i32.const 255))
                  (else (i32.trunc_f64_s (f64.add (f64.mul (local.get $aVal) (f64.const 255.0)) (f64.const 0.5))))))))
          (i32.store (local.get $matOut)
            (i32.or
              (call $fastSrgb (f64.promote_f32 (f32.load (local.get $wPtr))))
              (i32.or
                (i32.shl (call $fastSrgb (f64.promote_f32 (f32.load offset=4 (local.get $wPtr)))) (i32.const 8))
                (i32.or
                  (i32.shl (call $fastSrgb (f64.promote_f32 (f32.load offset=8 (local.get $wPtr)))) (i32.const 16))
                  (i32.shl (local.get $aByte) (i32.const 24)))))))
        (else
          (i32.store (local.get $matOut) (local.get $fillVal))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pack (i32.lt_s (local.get $i) (i32.const 4225))))

    (local.get $useOrigH))
)
