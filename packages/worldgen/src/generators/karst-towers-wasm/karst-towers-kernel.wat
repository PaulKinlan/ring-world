;; Zero-import deterministic worldgen terrain kernel for `karst-towers-v1` (Refs #736).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macro builder field)
;;   4160..4223     H0_LOCAL[16] (i32 octave start hashes for local detail field)
;;   4224..4287     H0_CLUSTER[16] (i32 octave start hash for ridged cluster field)
;;   4288..4303     OUT_MINMAX[2] (f64 minH, maxH)
;;   4352..4887     COL_MACRO_X[67] (f64)
;;   4896..5431     COL_LX[67] (f64)
;;   5440..5975     COL_KX[67] (f64)
;;   5984..6519     COL_SNORM[67] (f64)
;;   6528..7063     COL_MEANDER[67] (f64)
;;   7072..7607     ROW_MACROY[67] (f64)
;;   7616..8151     ROW_LY[67] (f64)
;;   8160..8695     ROW_KY[67] (f64)
;;   8704..9239     ROW_TRIBWARP[67] (f64)
;;   9248..9783     WORK_X[67] (f64 wrapped column coords per octave)
;;   9792..10327    WORK_Y[67] (f64 scaled row coords per octave)
;;   10336..12287   COL_PREP[67] (note: 67*32=2144 -> place COL_PREP at 10336..12479 -> shift BUF_A!)
;;   -> Wait: exact aligned offsets: put WORK_X at 9248..9783, WORK_Y at 9792..10327,
;;      COL_PREP at 10336..12479 -> BUF_A at 12544..48455, BUF_B at 48512..84423,
;;      BUF_C at 84480..120391, OUT_HEIGHTS aliases BUF_A (12544..30499), OUT_MAT at 120448..124672 (< 131072!).

(module
  (memory (export "mem") 2 2)

  (global $rem0 (mut f64) (f64.const 0.0))
  (global $rem1 (mut f64) (f64.const 0.0))

  (func $highWord (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (local $t i32)
    (local.set $t (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (i32.mul (i32.rotl (local.get $t) (i32.const 17)) (i32.const 0x27d4eb2f))
  )

  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (local.get $hx) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.mul (i32.rotl (local.get $h) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (i32.shl (i32.shr_u (local.get $h) (i32.const 24)) (i32.const 3))
  )

  (func $fade (param $t f64) (result f64)
    (local $t2 f64)
    (local.set $t2 (f64.mul (local.get $t) (local.get $t)))
    (f64.mul
      (f64.mul (local.get $t2) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0)
      )
    )
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  (func $floorMod1 (param $x f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $x) (f64.trunc (local.get $x))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.eq (local.get $r) (f64.const 1.0)) (then (local.set $r (f64.const 0.0))))
      )
    )
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $wrapPeriod (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $kernelSin (param $x f64) (param $y f64) (param $iy i32) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0x1.111111110f8a6p-7)
          (f64.mul (local.get $z) (f64.add (f64.const -0x1.a01a019c161d5p-13) (f64.mul (local.get $z) (f64.const 0x1.71de357b1fe7dp-19))))
        )
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -0x1.ae5e68a2b9cebp-26) (f64.mul (local.get $z) (f64.const 0x1.5d93a5acfd57cp-33)))
        )
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (if (i32.eqz (local.get $iy))
      (then
        (return
          (f64.add
            (local.get $x)
            (f64.mul (local.get $v) (f64.add (f64.const -0x1.5555555555549p-3) (f64.mul (local.get $z) (local.get $r))))
          )
        )
      )
    )
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z) (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y)
        )
        (f64.mul (local.get $v) (f64.const -0x1.5555555555549p-3))
      )
    )
  )

  (func $kernelCos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul
          (local.get $z)
          (f64.add (f64.const 0x1.555555555554cp-5)
            (f64.mul (local.get $z) (f64.add (f64.const -0x1.6c16c16c15177p-10) (f64.mul (local.get $z) (f64.const 0x1.a01a019cb1590p-16))))
          )
        )
        (f64.mul
          (f64.mul (local.get $w) (local.get $w))
          (f64.add (f64.const -0x1.27e4f809c52adp-22)
            (f64.mul (local.get $z) (f64.add (f64.const 0x1.1ee9ebdb4b1c4p-29) (f64.mul (local.get $z) (f64.const -0x1.8fae9be8838d4p-37))))
          )
        )
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))
      )
    )
  )

  (func $mediumRem (param $x f64) (param $ix i32) (result i32)
    (local $n f64)
    (local $r f64)
    (local $w f64)
    (local $j i32)
    (local $y0 f64)
    (local $i i32)
    (local $t f64)
    (local.set $n (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0x1.45f306dc9c883p-1)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 0x1.921fb54400000p+0))))
    (local.set $w (f64.mul (local.get $n) (f64.const 0x1.0b4611a626331p-34)))
    (local.set $j (i32.shr_s (local.get $ix) (i32.const 20)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $highWord (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
    (if (i32.gt_s (local.get $i) (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $n) (f64.const 0x1.0b4611a400000p-34)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w (f64.sub (f64.mul (local.get $n) (f64.const 0x1.13198a2e03707p-65)) (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $highWord (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
        (if (i32.gt_s (local.get $i) (i32.const 46))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $n) (f64.const 0x1.13198a2c00000p-65)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w (f64.sub (f64.mul (local.get $n) (f64.const 0x1.01b839a25204ap-96)) (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
          )
        )
      )
    )
    (global.set $rem0 (local.get $y0))
    (global.set $rem1 (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
    (i32.trunc_f64_s (local.get $n))
  )

  (func $remSmall (param $x f64) (param $k f64) (result i32)
    (local $z f64)
    (local $r0 f64)
    (local $t f64)
    (local.set $z (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 0x1.921fb54400000p+0))))
    (local.set $t (f64.mul (local.get $k) (f64.const 0x1.0b4611a626331p-34)))
    (local.set $r0 (f64.sub (local.get $z) (local.get $t)))
    (global.set $rem0 (local.get $r0))
    (global.set $rem1 (f64.sub (f64.sub (local.get $z) (local.get $r0)) (local.get $t)))
    (i32.trunc_f64_s (local.get $k))
  )

  (func $rempio2Med (param $x f64) (param $hx i32) (param $ix i32) (result i32)
    (local $pos i32)
    (local.set $pos (i32.gt_s (local.get $hx) (i32.const 0)))
    (if (i32.le_s (local.get $ix) (i32.const 0x400f6a7a))
      (then
        (if (i32.eq (i32.and (local.get $ix) (i32.const 0xfffff)) (i32.const 0x921fb))
          (then (return (call $mediumRem (local.get $x) (local.get $ix))))
        )
        (if (i32.le_s (local.get $ix) (i32.const 0x4002d97c))
          (then (return (call $remSmall (local.get $x) (select (f64.const 1.0) (f64.const -1.0) (local.get $pos)))))
        )
        (return (call $remSmall (local.get $x) (select (f64.const 2.0) (f64.const -2.0) (local.get $pos))))
      )
    )
    (if (i32.le_s (local.get $ix) (i32.const 0x401c463b))
      (then
        (if (i32.le_s (local.get $ix) (i32.const 0x4015fdbc))
          (then
            (if (i32.eq (local.get $ix) (i32.const 0x4012d97c))
              (then (return (call $mediumRem (local.get $x) (local.get $ix))))
            )
            (return (call $remSmall (local.get $x) (select (f64.const 3.0) (f64.const -3.0) (local.get $pos))))
          )
        )
        (if (i32.eq (local.get $ix) (i32.const 0x401921fb))
          (then (return (call $mediumRem (local.get $x) (local.get $ix))))
        )
        (return (call $remSmall (local.get $x) (select (f64.const 4.0) (f64.const -4.0) (local.get $pos))))
      )
    )
    (call $mediumRem (local.get $x) (local.get $ix))
  )

  (func $dcos (param $x f64) (result f64)
    (local $hx i32)
    (local $ix i32)
    (local $n i32)
    (local $y0 f64)
    (local $y1 f64)
    (local.set $hx (call $highWord (local.get $x)))
    (local.set $ix (i32.and (local.get $hx) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e46a09e)) (then (return (f64.const 1.0))))
        (return (call $kernelCos (local.get $x) (f64.const 0.0)))
      )
    )
    (local.set $n (i32.and (call $rempio2Med (local.get $x) (local.get $hx) (local.get $ix)) (i32.const 3)))
    (local.set $y0 (global.get $rem0))
    (local.set $y1 (global.get $rem1))
    (if (i32.eqz (local.get $n)) (then (return (call $kernelCos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $n) (i32.const 1)) (then (return (f64.neg (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1))))))
    (if (i32.eq (local.get $n) (i32.const 2)) (then (return (f64.neg (call $kernelCos (local.get $y0) (local.get $y1))))))
    (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1))
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator (firstPeriodY = 0) matching @arcward/noise bit-for-bit.
  (func $accumField
    (param $h0Base i32)
    (param $colXPtr i32)
    (param $rowYPtr i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $isRidged i32)

    (local $norm f64)
    (local $amp f64)
    (local $px f64)
    (local $o i32)
    (local $col i32)
    (local $row i32)
    (local $h0 i32)
    (local $pOff i32)
    (local $x f64)
    (local $fx f64)
    (local $x1 f64)
    (local $tx f64)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $rowOff i32)
    (local $outAddr i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $sx f64)
    (local $u f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $term f64)

    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (f64.store
          (i32.add (i32.const 9248) (i32.shl (local.get $col) (i32.const 3)))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $col) (i32.const 3)))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 9792) (i32.shl (local.get $col) (i32.const 3)))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (i32.shl (local.get $col) (i32.const 3)))) (f64.const 0.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $norm (f64.const 0.0))
    (local.set $amp (f64.const 1.0))
    (local.set $o (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $o) (local.get $octCount)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $o) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $x (f64.load (i32.add (i32.const 9248) (i32.shl (local.get $col) (i32.const 3)))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $pOff (i32.add (i32.const 10336) (i32.shl (local.get $col) (i32.const 5))))
            (i32.store offset=0 (local.get $pOff) (call $toI32 (local.get $fx)))
            (i32.store offset=4 (local.get $pOff) (call $toI32 (local.get $x1)))
            (f64.store offset=8 (local.get $pOff) (local.get $tx))
            (f64.store offset=16 (local.get $pOff) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=24 (local.get $pOff) (call $fade (local.get $tx)))
            (f64.store
              (i32.add (i32.const 9248) (i32.shl (local.get $col) (i32.const 3)))
              (f64.mul (local.get $x) (f64.const 2.0))
            )
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 9792) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store
              (i32.add (i32.const 9792) (i32.shl (local.get $row) (i32.const 3)))
              (f64.mul (local.get $y) (f64.const 2.0))
            )
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $pOff (i32.add (i32.const 10336) (i32.shl (local.get $col) (i32.const 5))))
                (local.set $hx0 (call $hashLane (local.get $h0) (i32.load offset=0 (local.get $pOff))))
                (local.set $hx1 (call $hashLane (local.get $h0) (i32.load offset=4 (local.get $pOff))))
                (local.set $i00 (call $gIdx (local.get $hx0) (local.get $fyI)))
                (local.set $i10 (call $gIdx (local.get $hx1) (local.get $fyI)))
                (local.set $i01 (call $gIdx (local.get $hx0) (local.get $y1I)))
                (local.set $i11 (call $gIdx (local.get $hx1) (local.get $y1I)))
                (local.set $tx (f64.load offset=8 (local.get $pOff)))
                (local.set $sx (f64.load offset=16 (local.get $pOff)))
                (local.set $u (f64.load offset=24 (local.get $pOff)))

                (local.set $d00
                  (f64.add
                    (f64.mul (f64.load (local.get $i00)) (local.get $tx))
                    (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i00))) (local.get $ty))
                  )
                )
                (local.set $d10
                  (f64.add
                    (f64.mul (f64.load (local.get $i10)) (local.get $sx))
                    (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i10))) (local.get $ty))
                  )
                )
                (local.set $d01
                  (f64.add
                    (f64.mul (f64.load (local.get $i01)) (local.get $tx))
                    (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i01))) (local.get $sy))
                  )
                )
                (local.set $d11
                  (f64.add
                    (f64.mul (f64.load (local.get $i11)) (local.get $sx))
                    (f64.mul (f64.load (i32.add (i32.const 2048) (local.get $i11))) (local.get $sy))
                  )
                )

                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
                (if (local.get $isRidged)
                  (then
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
                  )
                )
                (local.set $term (f64.mul (local.get $amp) (local.get $n)))
                (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if (i32.eqz (local.get $o))
                  (then (f64.store (local.get $outAddr) (f64.add (f64.const 0.0) (local.get $term))))
                  (else (f64.store (local.get $outAddr) (f64.add (f64.load (local.get $outAddr)) (local.get $term))))
                )
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)
              )
            )
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)
          )
        )

        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $o (i32.add (local.get $o) (i32.const 1)))
        (br $octLp)
      )
    )

    (local.set $col (i32.const 0))
    (block $normDone
      (loop $normLp
        (br_if $normDone (i32.ge_s (local.get $col) (i32.const 4489)))
        (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
        (f64.store (local.get $outAddr) (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $normLp)
      )
    )
  )

  (func $prepFields (export "evalKarstFields")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $clusterScaleU f64)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $clusterPeriod f64)

    (local $row i32)
    (local $row8 i32)
    (local $uM f64)
    (local $uNorm f64)

    (local.set $row (i32.const 0))
    (block $prepYDone
      (loop $prepYLp
        (br_if $prepYDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (f64.store (i32.add (i32.const 7072) (local.get $row8)) (f64.mul (local.get $uNorm) (f64.const 2.2)))
        (f64.store (i32.add (i32.const 7616) (local.get $row8)) (f64.mul (local.get $uM) (f64.const 0x1p-12)))
        (f64.store (i32.add (i32.const 8160) (local.get $row8)) (f64.mul (local.get $uM) (local.get $clusterScaleU)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $prepYLp)
      )
    )

    ;; BUF_A@12544: macroFbm, BUF_B@48512: localDetail, BUF_C@84480: cluster ridged2
    (call $accumField (i32.const 4096) (i32.const 4352) (i32.const 7072) (i32.const 12544)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 4896) (i32.const 7616) (i32.const 48512)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4224) (i32.const 5440) (i32.const 8160) (i32.const 84480)
          (local.get $clusterPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
      )
    )
  )

  ;; Evaluates a complete 67x67 karst-towers-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalKarstTowersTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $clusterPeriod f64)
    (param $clusterScaleU f64)
    (param $riverCount f64)
    (param $sinkholeFloorH f64)
    (param $riverBedBase f64)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $col8 i32)
    (local $idx8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mRowOff i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $ky f64)
    (local $kyTwoPi f64)
    (local $rowTribWarp f64)
    (local $rowEdgeFade f64)
    (local $rowRimLift f64)
    (local $sNorm f64)
    (local $macroFbm f64)
    (local $mainMeander f64)
    (local $distMainRiver f64)
    (local $mainRiverMask f64)
    (local $tribPhase f64)
    (local $tribDist f64)
    (local $tribMask f64)
    (local $riverMask f64)
    (local $detailH f64)
    (local $towerField f64)
    (local $kx f64)
    (local $domeCell f64)
    (local $sinkholeMask f64)
    (local $clusterEnvelope f64)
    (local $rawTower f64)
    (local $towerMask f64)
    (local $valleyFloorH f64)
    (local $riverBedH f64)
    (local $landH f64)
    (local $withSinkhole f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

    (call $prepFields
      (local.get $step) (local.get $baseUM) (local.get $invHalfWidthM) (local.get $clusterScaleU)
      (local.get $builderPeriodS) (local.get $builderOct) (local.get $builderGain)
      (local.get $localPeriodS) (local.get $localOct) (local.get $localGain) (local.get $clusterPeriod))

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowsDone
      (loop $rowsLp
        (br_if $rowsDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $ky (f64.mul (local.get $uM) (local.get $clusterScaleU)))
        (local.set $kyTwoPi (f64.mul (local.get $ky) (f64.const 6.283185307179586)))
        (local.set $rowTribWarp (f64.load (i32.add (i32.const 8704) (i32.shl (local.get $row) (i32.const 3)))))
        (local.set $rowEdgeFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.74) (f64.const 0.94) (local.get $absU))))
        (local.set $rowRimLift (f64.mul (f64.const 0.06) (call $smoothstep (f64.const 0.75) (f64.const 0.98) (local.get $absU))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mRowOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colsDone
          (loop $colsLp
            (br_if $colsDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $sNorm (f64.load (i32.add (i32.const 5984) (local.get $col8))))
            (local.set $macroFbm (f64.load (i32.add (i32.const 12544) (local.get $idx8))))

            (local.set $mainMeander (f64.add (f64.load (i32.add (i32.const 6528) (local.get $col8))) (f64.mul (local.get $macroFbm) (f64.const 0.22))))
            (local.set $distMainRiver (f64.abs (f64.sub (local.get $uNorm) (local.get $mainMeander))))
            (local.set $mainRiverMask (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.035) (f64.const 0.115) (local.get $distMainRiver))))

            (local.set $tribPhase
              (call $floorMod1
                (f64.add
                  (f64.add (f64.mul (local.get $sNorm) (local.get $riverCount)) (local.get $rowTribWarp))
                  (f64.mul (local.get $macroFbm) (f64.const 0.16))
                )
              )
            )
            (local.set $tribDist (f64.mul (f64.abs (f64.sub (local.get $tribPhase) (f64.const 0.5))) (f64.const 2.0)))
            (local.set $tribMask
              (f64.mul
                (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.04) (f64.const 0.15) (local.get $tribDist)))
                (call $smoothstep (f64.const 0.08) (f64.const 0.45) (local.get $distMainRiver))
              )
            )
            (local.set $riverMask (f64.max (local.get $mainRiverMask) (f64.mul (local.get $tribMask) (f64.const 0.85))))

            (local.set $detailH (f64.const 0.0))
            (local.set $towerField (f64.const 0.45))
            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $detailH
                  (f64.mul
                    (f64.mul (f64.load (i32.add (i32.const 48512) (local.get $idx8))) (local.get $amp))
                    (f64.const 0.045)
                  )
                )
                (local.set $kx (f64.load (i32.add (i32.const 5440) (local.get $col8))))
                (local.set $domeCell
                  (f64.add
                    (f64.add
                      (f64.const 0.5)
                      (f64.mul (f64.const 0.25) (call $dcos (f64.add (f64.mul (local.get $kx) (f64.const 6.283185307179586)) (f64.mul (local.get $macroFbm) (f64.const 2.1)))))
                    )
                    (f64.mul (f64.const 0.25) (call $dcos (f64.sub (local.get $kyTwoPi) (f64.mul (local.get $macroFbm) (f64.const 1.9)))))
                  )
                )
                (local.set $towerField
                  (f64.add
                    (f64.mul (f64.load (i32.add (i32.const 84480) (local.get $idx8))) (f64.const 0.58))
                    (f64.mul (local.get $domeCell) (f64.const 0.42))
                  )
                )
              )
            )

            (local.set $sinkholeMask
              (f64.mul
                (f64.mul
                  (f64.mul
                    (call $smoothstep (f64.const 0.32) (f64.const 0.14) (local.get $towerField))
                    (call $smoothstep (f64.const 0.1) (f64.const -0.35) (local.get $macroFbm))
                  )
                  (local.get $rowEdgeFade)
                )
                (f64.sub (f64.const 1.0) (local.get $riverMask))
              )
            )
            (local.set $clusterEnvelope
              (f64.mul
                (call $smoothstep (f64.const -0.32) (f64.const 0.38) (local.get $macroFbm))
                (f64.sub (f64.const 1.0) (f64.mul (local.get $riverMask) (f64.const 0.94)))
              )
            )
            (local.set $rawTower
              (f64.mul
                (call $smoothstep (f64.const 0.42) (f64.const 0.88) (local.get $towerField))
                (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $clusterEnvelope)))
              )
            )
            (local.set $towerMask
              (f64.mul
                (local.get $rawTower)
                (f64.sub (f64.const 1.28) (f64.mul (f64.const 0.28) (local.get $rawTower)))
              )
            )
            (local.set $valleyFloorH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.045) (f64.mul (f64.const 0.04) (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5))))
                    (local.get $rowRimLift)
                  )
                  (local.get $amp)
                )
                (local.get $detailH)
              )
            )
            (local.set $riverBedH (f64.add (local.get $riverBedBase) (f64.mul (local.get $detailH) (f64.const 0.15))))
            (local.set $landH
              (f64.add
                (local.get $valleyFloorH)
                (f64.mul (f64.mul (local.get $towerMask) (local.get $amp)) (f64.const 0.62))
              )
            )
            (local.set $withSinkhole
              (f64.add
                (f64.mul (local.get $landH) (f64.sub (f64.const 1.0) (local.get $sinkholeMask)))
                (f64.mul (local.get $sinkholeFloorH) (local.get $sinkholeMask))
              )
            )
            (local.set $h
              (f64.add
                (f64.mul (local.get $withSinkhole) (f64.sub (f64.const 1.0) (local.get $riverMask)))
                (f64.mul (local.get $riverBedH) (local.get $riverMask))
              )
            )

            ;; Safe in-place overwrite: 12544 + 4*idx <= 12544 + 8*idx (macroFbm already read).
            (f32.store (i32.add (i32.const 12544) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if
              (i32.and
                (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65)))
              )
              (then
                (local.set $mat (local.get $idGrass))
                (if (f64.le (local.get $h) (f64.const 0.0))
                  (then (local.set $mat (local.get $idWater)))
                  (else
                    (if (i32.and (f64.gt (local.get $riverMask) (f64.const 0.22)) (f64.lt (local.get $h) (f64.const 2.6)))
                      (then (local.set $mat (local.get $idSand)))
                      (else
                        (if (i32.and (f64.gt (local.get $towerMask) (f64.const 0.18)) (f64.lt (local.get $towerMask) (f64.const 0.78)))
                          (then (local.set $mat (local.get $idRock)))
                        )
                      )
                    )
                  )
                )
                (i32.store8 (i32.add (i32.const 120448) (i32.add (local.get $mRowOff) (local.get $mCol))) (local.get $mat))
              )
            )

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colsLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowsLp)
      )
    )

    (f64.store (i32.const 4288) (local.get $minH))
    (f64.store (i32.const 4296) (local.get $maxH))
  )
)
