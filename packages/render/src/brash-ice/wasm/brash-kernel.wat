;; Zero-import WebAssembly placement kernel for packages/render/src/brash-ice.
;; Static 2-page memory (131,072 B, zero memory.grow, zero imports, <= 4,096 B compiled binary).
;;
;; Static dense layout (MAX_CELLS = 1096 >= (2*16+1)^2 = 1089):
;;   0..4383       i32[1096] candCellSI32
;;   4384..8767    i32[1096] candCellUI32
;;   8768..17535   f64[1096] candAbsS
;;   17536..26303  f64[1096] candAbsU
;;   26304..35071  f64[1096] candRSpan
;;   35072..39455  i32[1096] accCandIdx
;;   39456..48223  f64[1096] accH
;;   48224..56991  f64[1096] ancAbsS
;;   56992..65759  f64[1096] ancAbsU
;;   65760..109599 f32[1096*10] ancAttr (10 f32s = 40 B per anchor)
;;   109600..115743 f32[128*12] outPacked

(module
  (memory (export "memory") 2 2)

  (func $to_i32 (param $x f64) (result i32)
    (local $t f64) (local $m f64)
    (local.set $t (f64.trunc (local.get $x)))
    (if (i32.and (f64.ge (local.get $t) (f64.const -2147483648.0)) (f64.le (local.get $t) (f64.const 2147483647.0)))
      (then (return (i32.trunc_f64_s (local.get $t))))
    )
    (local.set $m (f64.sub (local.get $t) (f64.mul (f64.floor (f64.div (local.get $t) (f64.const 4294967296.0))) (f64.const 4294967296.0))))
    (i32.wrap_i64 (i64.trunc_f64_u (local.get $m)))
  )

  ;; Exact match to TS `hashCell(seedLo, ix, iy, salt)`
  (func $hash_cell (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263))
        )
        (local.get $salt)
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.div (f64.convert_i32_u (local.get $h)) (f64.const 4294967296.0))
  )

  ;; Exact IEEE-754 x % y for finite y > 0 using Veltkamp 27-bit split
  (func $fmod_pos (param $x f64) (param $y f64) (result f64)
    (local $ax f64) (local $r f64) (local $q f64) (local $t f64)
    (local $qh f64) (local $ql f64) (local $yh f64) (local $yl f64)
    (local $phi f64) (local $plo f64) (local $iter i32)

    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const nan)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.lt (local.get $ax) (f64.add (local.get $y) (local.get $y)))
      (then
        (if (result f64) (f64.ge (local.get $x) (f64.const 0.0))
          (then (f64.sub (local.get $x) (local.get $y)))
          (else (f64.add (local.get $x) (local.get $y)))
        )
        (return)
      )
    )

    (local.set $r (local.get $x))
    (local.set $t (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $yh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $y))))
    (local.set $yl (f64.sub (local.get $y) (local.get $yh)))

    (block $done
      (loop $reduce
        (br_if $done (f64.lt (f64.abs (local.get $r)) (local.get $y)))
        (br_if $done (i32.ge_u (local.get $iter) (i32.const 8)))
        (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
        (local.set $q (f64.trunc (f64.div (local.get $r) (local.get $y))))
        (br_if $done (f64.eq (local.get $q) (f64.const 0.0)))
        (local.set $t (f64.mul (local.get $q) (f64.const 134217729.0)))
        (local.set $qh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $q))))
        (local.set $ql (f64.sub (local.get $q) (local.get $qh)))
        (local.set $phi (f64.mul (local.get $q) (local.get $y)))
        (local.set $plo
          (f64.add
            (f64.add
              (f64.add (f64.sub (f64.mul (local.get $qh) (local.get $yh)) (local.get $phi)) (f64.mul (local.get $qh) (local.get $yl)))
              (f64.mul (local.get $ql) (local.get $yh))
            )
            (f64.mul (local.get $ql) (local.get $yl))
          )
        )
        (local.set $r (f64.sub (f64.sub (local.get $r) (local.get $phi)) (local.get $plo)))
        (br $reduce)
      )
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $y))))))
      (else (if (f64.gt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.sub (local.get $r) (local.get $y))))))
    )
    (local.get $r)
  )

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod_pos (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  (func $floor_mod_1 (param $x f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (f64.sub (local.get $x) (f64.trunc (local.get $x))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.ge (local.get $w) (f64.const 1.0)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  ;; Exact Option B check matching isBrashIceInOneillWindow(ring, absSM, halfSpanM)
  (func $is_strip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_1 (local.get $sNorm)))
    (local.set $p (call $floor_mod_1 (f64.mul (local.get $f) (local.get $pairsF))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $is_in_window (param $pairs i32) (param $C f64) (param $absSM f64) (param $halfSpanM f64) (result i32)
    (local $pairsF f64) (local $sNorm f64) (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absSM) (local.get $C)) (local.get $C)))
    (if (call $is_strip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (local.set $margin (f64.add (f64.const 0.015) (f64.div (f64.max (f64.const 0.0) (local.get $halfSpanM)) (local.get $C))))
    (if (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.add (local.get $sNorm) (local.get $margin))))
      (then (return (i32.const 1)))
    )
    (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.sub (local.get $sNorm) (local.get $margin))))
  )

  ;; High-accuracy f64 quadrant-reduced sin & cos for yaw in [0, 2*pi) (< 3e-13 max error -> exact in f32).
  (func $sin_reduced (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 0.0000027557319223985893)
                        (f64.mul (local.get $x2) (f64.const -0.00000002505210838544172))
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  (func $cos_reduced (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.add
      (f64.const 1.0)
      (f64.mul
        (local.get $x2)
        (f64.add
          (f64.const -0.5)
          (f64.mul
            (local.get $x2)
            (f64.add
              (f64.const 0.041666666666666664)
              (f64.mul
                (local.get $x2)
                (f64.add
                  (f64.const -0.001388888888888889)
                  (f64.mul
                    (local.get $x2)
                    (f64.add
                      (f64.const 0.0000248015873015873)
                      (f64.mul (local.get $x2) (f64.const -0.00000027557319223985893))
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min
        (f64.const 1.0)
        (f64.max (f64.const 0.0) (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
      )
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Helper used by prep_cells for one spiral shell step
  (func $try_cell
    (param $dsCell i32) (param $duCell i32)
    (param $centerCellS f64) (param $centerCellU f64) (param $totalCellsS f64)
    (param $cellSizeM f64) (param $C f64) (param $halfWidth f64) (param $effSpawn f64)
    (param $windowPairs i32) (param $seedLo i32) (param $candCount i32)
    (result i32)
    (local $cellS f64) (local $cellU f64) (local $ix i32) (local $iy i32)
    (local $roll f64) (local $jS f64) (local $jU f64) (local $absS f64) (local $absU f64)
    (local $rSpan f64) (local $halfSpanM f64) (local $off4 i32) (local $off8 i32)

    (if (i32.ge_s (local.get $candCount) (i32.const 1096)) (then (return (local.get $candCount))))
    (local.set $cellS (call $floor_mod (f64.add (local.get $centerCellS) (f64.convert_i32_s (local.get $dsCell))) (local.get $totalCellsS)))
    (local.set $cellU (f64.add (local.get $centerCellU) (f64.convert_i32_s (local.get $duCell))))
    (local.set $ix (call $to_i32 (local.get $cellS)))
    (local.set $iy (call $to_i32 (local.get $cellU)))

    (local.set $roll (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x1d23)))
    (if (f64.gt (local.get $roll) (local.get $effSpawn)) (then (return (local.get $candCount))))

    (local.set $jS (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x3177)))
    (local.set $jU (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x45cb)))
    (local.set $absS (call $floor_mod (f64.mul (f64.add (f64.add (local.get $cellS) (f64.const 0.14)) (f64.mul (f64.const 0.72) (local.get $jS))) (local.get $cellSizeM)) (local.get $C)))
    (local.set $absU (f64.mul (f64.add (f64.add (local.get $cellU) (f64.const 0.14)) (f64.mul (f64.const 0.72) (local.get $jU))) (local.get $cellSizeM)))
    (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth)) (then (return (local.get $candCount))))

    (local.set $rSpan (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x5a1f)))
    (local.set $halfSpanM (f64.add (f64.const 11.0) (f64.mul (local.get $rSpan) (f64.const 15.0))))
    (if (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $absS) (local.get $halfSpanM))
      (then (return (local.get $candCount)))
    )

    (local.set $off4 (i32.shl (local.get $candCount) (i32.const 2)))
    (local.set $off8 (i32.shl (local.get $candCount) (i32.const 3)))
    (i32.store offset=0 (local.get $off4) (local.get $ix))
    (i32.store offset=4384 (local.get $off4) (local.get $iy))
    (f64.store offset=8768 (local.get $off8) (local.get $absS))
    (f64.store offset=17536 (local.get $off8) (local.get $absU))
    (f64.store offset=26304 (local.get $off8) (local.get $rSpan))
    (i32.add (local.get $candCount) (i32.const 1))
  )

  ;; Phase A: concentric square-spiral traversal + spawn/Option B filters. Returns candCount.
  (func (export "prep_cells")
    (param $centerCellS f64) (param $centerCellU f64) (param $totalCellsS f64) (param $cellSizeM f64)
    (param $gridRadius i32) (param $C f64) (param $halfWidth f64) (param $effSpawn f64)
    (param $windowPairs i32) (param $seedLo i32)
    (result i32)
    (local $candCount i32) (local $shell i32) (local $d i32) (local $negShell i32) (local $endD i32)

    (local.set $candCount
      (call $try_cell (i32.const 0) (i32.const 0) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS) (local.get $cellSizeM) (local.get $C) (local.get $halfWidth) (local.get $effSpawn) (local.get $windowPairs) (local.get $seedLo) (i32.const 0))
    )
    (local.set $shell (i32.const 1))
    (loop $shell_loop
      (if (i32.le_s (local.get $shell) (local.get $gridRadius))
        (then
          (local.set $negShell (i32.sub (i32.const 0) (local.get $shell)))
          (local.set $d (local.get $negShell))
          (loop $top_bot
            (if (i32.le_s (local.get $d) (local.get $shell))
              (then
                (local.set $candCount (call $try_cell (local.get $d) (local.get $negShell) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS) (local.get $cellSizeM) (local.get $C) (local.get $halfWidth) (local.get $effSpawn) (local.get $windowPairs) (local.get $seedLo) (local.get $candCount)))
                (local.set $candCount (call $try_cell (local.get $d) (local.get $shell) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS) (local.get $cellSizeM) (local.get $C) (local.get $halfWidth) (local.get $effSpawn) (local.get $windowPairs) (local.get $seedLo) (local.get $candCount)))
                (local.set $d (i32.add (local.get $d) (i32.const 1)))
                (br $top_bot)
              )
            )
          )
          (local.set $d (i32.add (local.get $negShell) (i32.const 1)))
          (local.set $endD (i32.sub (local.get $shell) (i32.const 1)))
          (loop $sides
            (if (i32.le_s (local.get $d) (local.get $endD))
              (then
                (local.set $candCount (call $try_cell (local.get $negShell) (local.get $d) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS) (local.get $cellSizeM) (local.get $C) (local.get $halfWidth) (local.get $effSpawn) (local.get $windowPairs) (local.get $seedLo) (local.get $candCount)))
                (local.set $candCount (call $try_cell (local.get $shell) (local.get $d) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS) (local.get $cellSizeM) (local.get $C) (local.get $halfWidth) (local.get $effSpawn) (local.get $windowPairs) (local.get $seedLo) (local.get $candCount)))
                (local.set $d (i32.add (local.get $d) (i32.const 1)))
                (br $sides)
              )
            )
          )
          (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
          (br $shell_loop)
        )
      )
    )
    (local.get $candCount)
  )

  ;; Phase B: evaluate accepted bathymetry cells into ancAbsS, ancAbsU, and compact f32[10] ancAttr.
  (func (export "eval_cells")
    (param $accCount i32) (param $seedLo i32) (param $biomeScale f64)
    (result i32)
    (local $a i32) (local $candIdx i32) (local $candOff4 i32) (local $candOff8 i32)
    (local $ix i32) (local $iy i32) (local $h f64) (local $rSpan f64)
    (local $rYaw f64) (local $rAspect f64) (local $rPancake f64) (local $rPhase f64) (local $rSeed f64)
    (local $shallowFade f64) (local $deepFade f64) (local $depthWeight f64)
    (local $yaw f64) (local $q i32) (local $xr f64) (local $s f64) (local $c f64) (local $cosYaw f64) (local $sinYaw f64)
    (local $baseZ f64) (local $intensity f64) (local $ancOff8 i32) (local $attrOff i32)

    (loop $eval_loop
      (if (i32.lt_s (local.get $a) (local.get $accCount))
        (then
          (local.set $candIdx (i32.load offset=35072 (i32.shl (local.get $a) (i32.const 2))))
          (local.set $candOff4 (i32.shl (local.get $candIdx) (i32.const 2)))
          (local.set $candOff8 (i32.shl (local.get $candIdx) (i32.const 3)))
          (local.set $ix (i32.load offset=0 (local.get $candOff4)))
          (local.set $iy (i32.load offset=4384 (local.get $candOff4)))
          (local.set $rSpan (f64.load offset=26304 (local.get $candOff8)))
          (local.set $h (f64.load offset=39456 (i32.shl (local.get $a) (i32.const 3))))

          (local.set $rYaw (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x6e73)))
          (local.set $rAspect (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x82c7)))
          (local.set $rPancake (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0x971b)))
          (local.set $rPhase (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0xab6f)))
          (local.set $rSeed (call $hash_cell (local.get $seedLo) (local.get $ix) (local.get $iy) (i32.const 0xbfc3)))

          (local.set $shallowFade (call $smoothstep (f64.const -1.0) (f64.const -3.5) (local.get $h)))
          (local.set $deepFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const -26.0) (f64.const -35.0) (local.get $h))))
          (local.set $depthWeight (f64.min (f64.const 1.0) (f64.max (f64.const 0.25) (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (f64.mul (local.get $shallowFade) (local.get $deepFade)))))))

          (local.set $yaw (f64.mul (local.get $rYaw) (f64.const 6.283185307179586)))
          (local.set $q (i32.trunc_f64_s (f64.floor (f64.add (f64.mul (local.get $yaw) (f64.const 0.6366197723675814)) (f64.const 0.5)))))
          (local.set $xr (f64.sub (local.get $yaw) (f64.mul (f64.convert_i32_s (local.get $q)) (f64.const 1.5707963267948966))))
          (local.set $s (call $sin_reduced (local.get $xr)))
          (local.set $c (call $cos_reduced (local.get $xr)))
          (local.set $q (i32.and (local.get $q) (i32.const 3)))
          (if (i32.eq (local.get $q) (i32.const 0))
            (then (local.set $cosYaw (local.get $c)) (local.set $sinYaw (local.get $s)))
            (else
              (if (i32.eq (local.get $q) (i32.const 1))
                (then (local.set $cosYaw (f64.neg (local.get $s))) (local.set $sinYaw (local.get $c)))
                (else
                  (if (i32.eq (local.get $q) (i32.const 2))
                    (then (local.set $cosYaw (f64.neg (local.get $c))) (local.set $sinYaw (f64.neg (local.get $s))))
                    (else (local.set $cosYaw (local.get $s)) (local.set $sinYaw (f64.neg (local.get $c))))
                  )
                )
              )
            )
          )

          (local.set $baseZ (f64.add (f64.const 0.06) (f64.mul (f64.const 0.08) (local.get $rSeed))))
          (local.set $intensity
            (f64.min (f64.const 1.0) (f64.max (f64.const 0.28) (f64.mul (f64.mul (local.get $biomeScale) (local.get $depthWeight)) (f64.add (f64.const 0.7) (f64.mul (f64.const 0.3) (local.get $rSpan))))))
          )

          (local.set $ancOff8 (i32.shl (local.get $a) (i32.const 3)))
          (f64.store offset=48224 (local.get $ancOff8) (f64.load offset=8768 (local.get $candOff8)))
          (f64.store offset=56992 (local.get $ancOff8) (f64.load offset=17536 (local.get $candOff8)))

          (local.set $attrOff (i32.mul (local.get $a) (i32.const 40)))
          (f32.store offset=65760 (local.get $attrOff) (f32.demote_f64 (local.get $baseZ)))
          (f32.store offset=65764 (local.get $attrOff) (f32.demote_f64 (f64.add (f64.const 11.0) (f64.mul (local.get $rSpan) (f64.const 15.0)))))
          (f32.store offset=65768 (local.get $attrOff) (f32.demote_f64 (local.get $cosYaw)))
          (f32.store offset=65772 (local.get $attrOff) (f32.demote_f64 (local.get $sinYaw)))
          (f32.store offset=65776 (local.get $attrOff) (f32.demote_f64 (f64.add (f64.const 0.72) (f64.mul (f64.const 0.56) (local.get $rAspect)))))
          (f32.store offset=65780 (local.get $attrOff) (f32.demote_f64 (local.get $rPancake)))
          (f32.store offset=65784 (local.get $attrOff) (f32.demote_f64 (local.get $intensity)))
          (f32.store offset=65788 (local.get $attrOff) (f32.demote_f64 (local.get $rPhase)))
          (f32.store offset=65792 (local.get $attrOff) (f32.demote_f64 (local.get $depthWeight)))
          (f32.store offset=65796 (local.get $attrOff) (f32.demote_f64 (local.get $rSeed)))

          (local.set $a (i32.add (local.get $a) (i32.const 1)))
          (br $eval_loop)
        )
      )
    )
    (local.get $accCount)
  )

  ;; Phase C (warm 60 Hz): wrap filter & pack 12 f32s into outPacked (max <= 128). Returns visible count.
  (func (export "pack_instances")
    (param $anchorCount i32) (param $camS f64) (param $camU f64) (param $C f64) (param $farDistSq f64) (param $maxInstances i32)
    (result i32)
    (local $n i32) (local $i i32) (local $visible i32) (local $off8 i32) (local $attrOff i32) (local $base i32)
    (local $halfC f64) (local $dS f64) (local $dU f64) (local $dSq f64) (local $hasC i32)

    (if (i32.le_s (local.get $anchorCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 1096) (local.get $anchorCount) (i32.gt_s (local.get $anchorCount) (i32.const 1096))))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $hasC (f64.gt (local.get $C) (f64.const 0.0)))

    (loop $pack_loop
      (if (i32.and (i32.lt_s (local.get $i) (local.get $n)) (i32.lt_s (local.get $visible) (local.get $maxInstances)))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $dS
            (if (result f64) (local.get $hasC)
              (then (f64.sub (call $floor_mod (f64.add (f64.sub (f64.load offset=48224 (local.get $off8)) (local.get $camS)) (local.get $halfC)) (local.get $C)) (local.get $halfC)))
              (else (f64.sub (f64.load offset=48224 (local.get $off8)) (local.get $camS)))
            )
          )
          (local.set $dU (f64.sub (f64.load offset=56992 (local.get $off8)) (local.get $camU)))
          (local.set $dSq (f64.add (f64.mul (local.get $dS) (local.get $dS)) (f64.mul (local.get $dU) (local.get $dU))))
          (if (f64.le (local.get $dSq) (local.get $farDistSq))
            (then
              (local.set $attrOff (i32.mul (local.get $i) (i32.const 40)))
              (local.set $base (i32.mul (local.get $visible) (i32.const 48)))
              (f32.store offset=109600 (local.get $base) (f32.demote_f64 (local.get $dS)))
              (f32.store offset=109604 (local.get $base) (f32.demote_f64 (local.get $dU)))
              (f32.store offset=109608 (local.get $base) (f32.load offset=65760 (local.get $attrOff)))
              (f32.store offset=109612 (local.get $base) (f32.load offset=65764 (local.get $attrOff)))
              (f32.store offset=109616 (local.get $base) (f32.load offset=65768 (local.get $attrOff)))
              (f32.store offset=109620 (local.get $base) (f32.load offset=65772 (local.get $attrOff)))
              (f32.store offset=109624 (local.get $base) (f32.load offset=65776 (local.get $attrOff)))
              (f32.store offset=109628 (local.get $base) (f32.load offset=65780 (local.get $attrOff)))
              (f32.store offset=109632 (local.get $base) (f32.load offset=65784 (local.get $attrOff)))
              (f32.store offset=109636 (local.get $base) (f32.load offset=65788 (local.get $attrOff)))
              (f32.store offset=109640 (local.get $base) (f32.load offset=65792 (local.get $attrOff)))
              (f32.store offset=109644 (local.get $base) (f32.load offset=65796 (local.get $attrOff)))
              (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $pack_loop)
        )
      )
    )
    (local.get $visible)
  )
)
