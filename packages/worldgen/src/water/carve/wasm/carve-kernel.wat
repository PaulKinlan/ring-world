;; Hand-written WebAssembly Text (WAT) water-carve topology, segment geometry, CSR bucket,
;; and lake-near kernel for `@arcward/worldgen` (`packages/worldgen/src/water/carve/wasm/carve-kernel.wat`, #1492).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load) with ZERO external
;; imports and bit-exact 0-ULP IEEE-754 parity vs `prepare.ts`.
;;
;; Memory layout (80 pages = 5,242,880 B base, growable; MAX_N = 40960 covers MAX_CELLS_PER_AXIS^2 = 36,864):
;;   0       ..   40959 : NET_DOWN[40960]      (u8)
;;   40960   ..  204799 : NET_DISCHARGE[40960] (f32)
;;   204800  ..  532479 : LEVEL_L[40960]       (f64)
;;   532480  ..  696319 : MAIN_UP[40960]       (i32)
;;   696320  ..  860159 : INDEG[40960]         (i32)  -- reused after prepTopoAndMainUp as:
;;     696320 .. 737279 : NET_FLAGS[40960]     (u8)
;;     737280 .. 778239 : GULLY_DIR[40960]     (u8)
;;     778240 .. 860159 : OUTFLOW_META[20480]  (i32: [0]=count, [1..20479]=outflow cell indices)
;;   860160  .. 1023999 : QUEUE[40960]         (i32)  -- reused after prepTopoAndMainUp as ACTIVE_CELLS[40960] (i32)
;;   1024000 .. 1105919 : LAKE_INDEX[40960]    (u16)
;;   1105920 .. 1146879 : LAKE_NEAR[40960]     (u8)
;;   Segments SoA (MAX_SEGS = 40960):
;;   1146880 .. 1474559 : SEG_AX[40960]        (f64)
;;   1474560 .. 1802239 : SEG_AY[40960]        (f64)
;;   1802240 .. 2129919 : SEG_BX[40960]        (f64)
;;   2129920 .. 2457599 : SEG_BY[40960]        (f64)
;;   2457600 .. 2785279 : SEG_WA[40960]        (f64)
;;   2785280 .. 3112959 : SEG_WB[40960]        (f64)
;;   3112960 .. 3440639 : SEG_HA[40960]        (f64)
;;   3440640 .. 3768319 : SEG_HB[40960]        (f64)
;;   3768320 .. 4095999 : SEG_M1[40960]        (f64)
;;   4096000 .. 4423679 : SEG_M2[40960]        (f64)
;;   4423680 .. 4751359 : SEG_VALLEY[40960]    (f64)
;;   4751360 .. 5079039 : SEG_REACH[40960]     (f64)
;;   5079040 .. 5242879 : SEG_SALT[40960]      (i32)
;;   CSR Buckets (dynamically sized after BUCKET_FILL):
;;   5242880 .. 5406723 : BUCKET_START[40961]  (i32)
;;   5406724 .. 5570567 : BUCKET_FILL[40961]   (i32)
;;   5570568 .. end     : BUCKET_ITEMS[...]    (i32)
(module
  (memory (export "mem") 96 512)

  ;; Exact `@arcward/rng` xxHash32 hash2(seed32, x, y) -> uint32
  (func $lane (param $h i32) (param $v i32) (result i32)
    (local $t i32)
    (local.set $t (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (i32.mul (i32.rotl (local.get $t) (i32.const 17)) (i32.const 0x27d4eb2f))
  )

  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Inline downOffset lookup given code 0..7 and nx
  (func $down_idx (param $c i32) (param $nx i32) (result i32)
    (local $code i32)
    (local $di i32)
    (local $dj i32)
    (local.set $code (i32.load8_u offset=0 (local.get $c)))
    (if (i32.ge_u (local.get $code) (i32.const 8))
      (then (return (i32.const -1)))
    )
    ;; di: 0->1, 1->1, 2->0, 3->-1, 4->-1, 5->-1, 6->0, 7->1
    ;; dj: 0->0, 1->1, 2->1, 3->1, 4->0, 5->-1, 6->-1, 7->-1
    (local.set $di
      (if (result i32) (i32.or (i32.eq (local.get $code) (i32.const 0)) (i32.or (i32.eq (local.get $code) (i32.const 1)) (i32.eq (local.get $code) (i32.const 7))))
        (then (i32.const 1))
        (else
          (if (result i32) (i32.or (i32.eq (local.get $code) (i32.const 3)) (i32.or (i32.eq (local.get $code) (i32.const 4)) (i32.eq (local.get $code) (i32.const 5))))
            (then (i32.const -1))
            (else (i32.const 0))
          )
        )
      )
    )
    (local.set $dj
      (if (result i32) (i32.and (i32.ge_u (local.get $code) (i32.const 1)) (i32.le_u (local.get $code) (i32.const 3)))
        (then (i32.const 1))
        (else
          (if (result i32) (i32.ge_u (local.get $code) (i32.const 5))
            (then (i32.const -1))
            (else (i32.const 0))
          )
        )
      )
    )
    (i32.add
      (i32.add (local.get $c) (local.get $di))
      (i32.mul (local.get $dj) (local.get $nx))
    )
  )

  ;; Builds MAIN_UP[0..n) and clamps LEVEL_L[0..n) monotonically downstream in topological order.
  (func (export "prepTopoAndMainUp") (param $n i32) (param $nx i32)
    (local $c i32)
    (local $d i32)
    (local $m i32)
    (local $qHead i32)
    (local $qTail i32)
    (local $qc f32)
    (local $qm f32)
    (local $off4 i32)
    (local $dOff4 i32)
    (local $cOff8 i32)
    (local $dOff8 i32)
    (local $lc f64)

    ;; Zero INDEG and set MAIN_UP = -1
    (local.set $c (i32.const 0))
    (block $initDone
      (loop $initLoop
        (br_if $initDone (i32.ge_s (local.get $c) (local.get $n)))
        (local.set $off4 (i32.shl (local.get $c) (i32.const 2)))
        (i32.store offset=532480 (local.get $off4) (i32.const -1))
        (i32.store offset=696320 (local.get $off4) (i32.const 0))
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $initLoop)
      )
    )

    ;; Compute MAIN_UP and INDEG
    (local.set $c (i32.const 0))
    (block $upDone
      (loop $upLoop
        (br_if $upDone (i32.ge_s (local.get $c) (local.get $n)))
        (local.set $d (call $down_idx (local.get $c) (local.get $nx)))
        (if (i32.ge_s (local.get $d) (i32.const 0))
          (then
            (local.set $dOff4 (i32.shl (local.get $d) (i32.const 2)))
            (i32.store offset=696320 (local.get $dOff4)
              (i32.add (i32.load offset=696320 (local.get $dOff4)) (i32.const 1))
            )
            (local.set $m (i32.load offset=532480 (local.get $dOff4)))
            (if (i32.lt_s (local.get $m) (i32.const 0))
              (then (i32.store offset=532480 (local.get $dOff4) (local.get $c)))
              (else
                (local.set $qc (f32.load offset=40960 (i32.shl (local.get $c) (i32.const 2))))
                (local.set $qm (f32.load offset=40960 (i32.shl (local.get $m) (i32.const 2))))
                (if
                  (i32.or
                    (f32.gt (local.get $qc) (local.get $qm))
                    (i32.and (f32.eq (local.get $qc) (local.get $qm)) (i32.lt_s (local.get $c) (local.get $m)))
                  )
                  (then (i32.store offset=532480 (local.get $dOff4) (local.get $c)))
                )
              )
            )
          )
        )
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $upLoop)
      )
    )

    ;; Enqueue all cells with indeg == 0
    (local.set $qTail (i32.const 0))
    (local.set $c (i32.const 0))
    (block $seedDone
      (loop $seedLoop
        (br_if $seedDone (i32.ge_s (local.get $c) (local.get $n)))
        (if (i32.eqz (i32.load offset=696320 (i32.shl (local.get $c) (i32.const 2))))
          (then
            (i32.store offset=860160 (i32.shl (local.get $qTail) (i32.const 2)) (local.get $c))
            (local.set $qTail (i32.add (local.get $qTail) (i32.const 1)))
          )
        )
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $seedLoop)
      )
    )

    ;; Drain topological queue clamping LEVEL_L[d] = min(LEVEL_L[d], LEVEL_L[c])
    (local.set $qHead (i32.const 0))
    (block $bfsDone
      (loop $bfsLoop
        (br_if $bfsDone (i32.ge_s (local.get $qHead) (local.get $qTail)))
        (local.set $c (i32.load offset=860160 (i32.shl (local.get $qHead) (i32.const 2))))
        (local.set $qHead (i32.add (local.get $qHead) (i32.const 1)))
        (local.set $d (call $down_idx (local.get $c) (local.get $nx)))
        (if (i32.ge_s (local.get $d) (i32.const 0))
          (then
            (local.set $cOff8 (i32.shl (local.get $c) (i32.const 3)))
            (local.set $dOff8 (i32.shl (local.get $d) (i32.const 3)))
            (local.set $lc (f64.load offset=204800 (local.get $cOff8)))
            (if (f64.lt (local.get $lc) (f64.load offset=204800 (local.get $dOff8)))
              (then (f64.store offset=204800 (local.get $dOff8) (local.get $lc)))
            )
            (local.set $dOff4 (i32.shl (local.get $d) (i32.const 2)))
            (local.set $m (i32.sub (i32.load offset=696320 (local.get $dOff4)) (i32.const 1)))
            (i32.store offset=696320 (local.get $dOff4) (local.get $m))
            (if (i32.eqz (local.get $m))
              (then
                (i32.store offset=860160 (i32.shl (local.get $qTail) (i32.const 2)) (local.get $d))
                (local.set $qTail (i32.add (local.get $qTail) (i32.const 1)))
              )
            )
          )
        )
        (br $bfsLoop)
      )
    )
  )

  ;; Computes HA, HB, M1, M2, VALLEY, REACH for [0..count) matching prepare.ts lines 237-262 bit-for-bit.
  (func (export "finalizeSegmentProps") (param $count i32) (param $seed i32) (param $provinceId i32) (param $cellM f64)
    (local $i i32)
    (local $off8 i32)
    (local $wa f64) (local $wb f64) (local $halfMax f64)
    (local $dx f64) (local $dy f64) (local $amp f64)
    (local $salt i32) (local $h1 i32) (local $h2 i32)
    (local $m1 f64) (local $m2 f64)
    (local $valley f64) (local $plateau f64) (local $levee f64)

    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $wa (f64.load offset=2457600 (local.get $off8)))
        (local.set $wb (f64.load offset=2785280 (local.get $off8)))
        (f64.store offset=3112960 (local.get $off8) (f64.mul (local.get $wa) (f64.const 0.5)))
        (f64.store offset=3440640 (local.get $off8) (f64.mul (local.get $wb) (f64.const 0.5)))
        (local.set $halfMax (f64.mul (f64.max (local.get $wa) (local.get $wb)) (f64.const 0.5)))

        (local.set $dx (f64.sub (f64.load offset=1802240 (local.get $off8)) (f64.load offset=1146880 (local.get $off8))))
        (local.set $dy (f64.sub (f64.load offset=2129920 (local.get $off8)) (f64.load offset=1474560 (local.get $off8))))
        (local.set $amp
          (f64.mul (f64.const 0.12) (f64.sqrt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy)))))
        )
        (local.set $salt (i32.load offset=5079040 (i32.shl (local.get $i) (i32.const 2))))
        (local.set $h1 (call $hash2 (local.get $seed) (local.get $salt) (local.get $provinceId)))
        (local.set $h2 (call $hash2 (i32.xor (local.get $seed) (i32.const 0x9e3779b9)) (local.get $salt) (local.get $provinceId)))

        (local.set $m1
          (f64.mul
            (f64.sub (f64.mul (f64.mul (f64.convert_i32_u (local.get $h1)) (f64.const 2.3283064365386963e-10)) (f64.const 2)) (f64.const 1))
            (local.get $amp)
          )
        )
        (local.set $m2
          (f64.mul
            (f64.sub (f64.mul (f64.mul (f64.convert_i32_u (local.get $h2)) (f64.const 2.3283064365386963e-10)) (f64.const 2)) (f64.const 1))
            (local.get $amp)
          )
        )
        (f64.store offset=3768320 (local.get $off8) (local.get $m1))
        (f64.store offset=4096000 (local.get $off8) (local.get $m2))

        (local.set $valley
          (f64.min
            (f64.add (f64.add (local.get $halfMax) (f64.const 40)) (f64.mul (f64.const 12) (local.get $halfMax)))
            (f64.mul (f64.const 0.45) (local.get $cellM))
          )
        )
        (local.set $plateau (f64.max (f64.mul (local.get $halfMax) (f64.const 0.5)) (f64.const 1)))
        (local.set $levee (f64.add (f64.add (local.get $halfMax) (local.get $plateau)) (f64.const 20)))
        (f64.store offset=4423680 (local.get $off8) (local.get $valley))
        (f64.store offset=4751360 (local.get $off8)
          (f64.add
            (f64.add (f64.max (local.get $valley) (local.get $levee)) (f64.abs (local.get $m1)))
            (f64.abs (local.get $m2))
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
  )

  ;; Pass 1 of CSR bucket grid: counts cells overlapped by [0..count) segments and prefix sums BUCKET_START[0..n+1). Returns totalItems.
  (func (export "buildBucketsPhase1") (param $count i32) (param $nx i32) (param $ny i32) (param $invCellM f64) (result i32)
    (local $n i32)
    (local $i i32) (local $off8 i32)
    (local $r f64) (local $ax f64) (local $bx f64) (local $ay f64) (local $by f64)
    (local $x0 i32) (local $x1 i32) (local $y0 i32) (local $y1 i32)
    (local $j i32) (local $k i32) (local $rowOff i32) (local $off4 i32) (local $sum i32)

    (local.set $n (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $i (i32.const 0))
    (block $clrDone
      (loop $clrLoop
        (br_if $clrDone (i32.gt_s (local.get $i) (local.get $n)))
        (i32.store offset=5242880 (i32.shl (local.get $i) (i32.const 2)) (i32.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $clrLoop)
      )
    )

    (local.set $i (i32.const 0))
    (block $cntDone
      (loop $cntLoop
        (br_if $cntDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $r (f64.load offset=4751360 (local.get $off8)))
        (local.set $ax (f64.load offset=1146880 (local.get $off8)))
        (local.set $ay (f64.load offset=1474560 (local.get $off8)))
        (local.set $bx (f64.load offset=1802240 (local.get $off8)))
        (local.set $by (f64.load offset=2129920 (local.get $off8)))

        (local.set $x0 (i32.trunc_f64_s (f64.max (f64.const 0) (f64.floor (f64.mul (f64.sub (f64.min (local.get $ax) (local.get $bx)) (local.get $r)) (local.get $invCellM))))))
        (local.set $x1 (i32.trunc_f64_s (f64.min (f64.convert_i32_s (i32.sub (local.get $nx) (i32.const 1))) (f64.floor (f64.mul (f64.add (f64.max (local.get $ax) (local.get $bx)) (local.get $r)) (local.get $invCellM))))))
        (local.set $y0 (i32.trunc_f64_s (f64.max (f64.const 0) (f64.floor (f64.mul (f64.sub (f64.min (local.get $ay) (local.get $by)) (local.get $r)) (local.get $invCellM))))))
        (local.set $y1 (i32.trunc_f64_s (f64.min (f64.convert_i32_s (i32.sub (local.get $ny) (i32.const 1))) (f64.floor (f64.mul (f64.add (f64.max (local.get $ay) (local.get $by)) (local.get $r)) (local.get $invCellM))))))

        (local.set $j (local.get $y0))
        (block $yDone
          (loop $yLoop
            (br_if $yDone (i32.gt_s (local.get $j) (local.get $y1)))
            (local.set $rowOff (i32.add (i32.mul (local.get $j) (local.get $nx)) (i32.const 1)))
            (local.set $k (local.get $x0))
            (block $xDone
              (loop $xLoop
                (br_if $xDone (i32.gt_s (local.get $k) (local.get $x1)))
                (local.set $off4 (i32.shl (i32.add (local.get $rowOff) (local.get $k)) (i32.const 2)))
                (i32.store offset=5242880 (local.get $off4)
                  (i32.add (i32.load offset=5242880 (local.get $off4)) (i32.const 1))
                )
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $xLoop)
              )
            )
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $yLoop)
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cntLoop)
      )
    )

    ;; Prefix sum + copy to BUCKET_FILL
    (local.set $sum (i32.const 0))
    (local.set $i (i32.const 0))
    (block $preDone
      (loop $preLoop
        (br_if $preDone (i32.gt_s (local.get $i) (local.get $n)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $sum (i32.add (local.get $sum) (i32.load offset=5242880 (local.get $off4))))
        (i32.store offset=5242880 (local.get $off4) (local.get $sum))
        (i32.store offset=5406724 (local.get $off4) (local.get $sum))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $preLoop)
      )
    )
    (local.get $sum)
  )

  ;; Pass 2 of CSR bucket grid: scatters segment indices into BUCKET_ITEMS.
  (func (export "buildBucketsPhase2") (param $count i32) (param $nx i32) (param $ny i32) (param $invCellM f64)
    (local $i i32) (local $off8 i32)
    (local $r f64) (local $ax f64) (local $bx f64) (local $ay f64) (local $by f64)
    (local $x0 i32) (local $x1 i32) (local $y0 i32) (local $y1 i32)
    (local $j i32) (local $k i32) (local $rowOff i32) (local $cellOff4 i32) (local $dst i32)

    (local.set $i (i32.const 0))
    (block $cntDone
      (loop $cntLoop
        (br_if $cntDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $r (f64.load offset=4751360 (local.get $off8)))
        (local.set $ax (f64.load offset=1146880 (local.get $off8)))
        (local.set $ay (f64.load offset=1474560 (local.get $off8)))
        (local.set $bx (f64.load offset=1802240 (local.get $off8)))
        (local.set $by (f64.load offset=2129920 (local.get $off8)))

        (local.set $x0 (i32.trunc_f64_s (f64.max (f64.const 0) (f64.floor (f64.mul (f64.sub (f64.min (local.get $ax) (local.get $bx)) (local.get $r)) (local.get $invCellM))))))
        (local.set $x1 (i32.trunc_f64_s (f64.min (f64.convert_i32_s (i32.sub (local.get $nx) (i32.const 1))) (f64.floor (f64.mul (f64.add (f64.max (local.get $ax) (local.get $bx)) (local.get $r)) (local.get $invCellM))))))
        (local.set $y0 (i32.trunc_f64_s (f64.max (f64.const 0) (f64.floor (f64.mul (f64.sub (f64.min (local.get $ay) (local.get $by)) (local.get $r)) (local.get $invCellM))))))
        (local.set $y1 (i32.trunc_f64_s (f64.min (f64.convert_i32_s (i32.sub (local.get $ny) (i32.const 1))) (f64.floor (f64.mul (f64.add (f64.max (local.get $ay) (local.get $by)) (local.get $r)) (local.get $invCellM))))))

        (local.set $j (local.get $y0))
        (block $yDone
          (loop $yLoop
            (br_if $yDone (i32.gt_s (local.get $j) (local.get $y1)))
            (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
            (local.set $k (local.get $x0))
            (block $xDone
              (loop $xLoop
                (br_if $xDone (i32.gt_s (local.get $k) (local.get $x1)))
                (local.set $cellOff4 (i32.shl (i32.add (local.get $rowOff) (local.get $k)) (i32.const 2)))
                (local.set $dst (i32.load offset=5406724 (local.get $cellOff4)))
                (i32.store offset=5570568 (i32.shl (local.get $dst) (i32.const 2)) (local.get $i))
                (i32.store offset=5406724 (local.get $cellOff4) (i32.add (local.get $dst) (i32.const 1)))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $xLoop)
              )
            )
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $yLoop)
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cntLoop)
      )
    )
  )

  ;; Builds 2x2 LAKE_NEAR stencil from LAKE_INDEX[0..n)
  (func (export "buildLakeNear") (param $nx i32) (param $ny i32)
    (local $j i32) (local $i i32) (local $c i32) (local $any i32)
    (local.set $j (i32.const 0))
    (block $yDone
      (loop $yLoop
        (br_if $yDone (i32.ge_s (local.get $j) (local.get $ny)))
        (local.set $i (i32.const 0))
        (block $xDone
          (loop $xLoop
            (br_if $xDone (i32.ge_s (local.get $i) (local.get $nx)))
            (local.set $c (i32.add (i32.mul (local.get $j) (local.get $nx)) (local.get $i)))
            (local.set $any (i32.ne (i32.load16_u offset=1024000 (i32.shl (local.get $c) (i32.const 1))) (i32.const 65535)))
            (if (i32.and (i32.eqz (local.get $any)) (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx)))
              (then
                (local.set $any
                  (i32.ne (i32.load16_u offset=1024000 (i32.shl (i32.add (local.get $c) (i32.const 1)) (i32.const 1))) (i32.const 65535))
                )
              )
            )
            (if (i32.and (i32.eqz (local.get $any)) (i32.lt_s (i32.add (local.get $j) (i32.const 1)) (local.get $ny)))
              (then
                (local.set $any
                  (i32.ne (i32.load16_u offset=1024000 (i32.shl (i32.add (local.get $c) (local.get $nx)) (i32.const 1))) (i32.const 65535))
                )
                (if (i32.and (i32.eqz (local.get $any)) (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx)))
                  (then
                    (local.set $any
                      (i32.ne (i32.load16_u offset=1024000 (i32.shl (i32.add (i32.add (local.get $c) (local.get $nx)) (i32.const 1)) (i32.const 1))) (i32.const 65535))
                    )
                  )
                )
              )
            )
            (i32.store8 offset=1105920 (local.get $c) (local.get $any))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $xLoop)
          )
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $yLoop)
      )
    )
  )

  ;; Fused single-pass mask builder called after prepTopoAndMainUp (reuses dead INDEG/QUEUE scratch):
  ;;   1. Masks LAKE_INDEX[c] = 0xffff whenever (NET_FLAGS[c] & CELL_LAKE) == 0.
  ;;   2. Fills GULLY_DIR[c] for land cells (recording rare DOWN_OUTFLOW cells in OUTFLOW_META).
  ;;   3. Compacts active river/stream/lake cells into ACTIVE_CELLS[0..activeCount) and returns activeCount.
  (func (export "prepareCellMasksAndActive") (param $n i32) (result i32)
    (local $c i32)
    (local $f i32)
    (local $code i32)
    (local $active i32)
    (local $outflow i32)

    (if (i32.le_s (local.get $n) (i32.const 0))
      (then
        (i32.store (i32.const 778240) (i32.const 0))
        (return (i32.const 0))
      )
    )
    (if (i32.gt_s (local.get $n) (i32.const 40960))
      (then (local.set $n (i32.const 40960)))
    )

    (local.set $c (i32.const 0))
    (local.set $active (i32.const 0))
    (local.set $outflow (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $c) (local.get $n)))
        (local.set $f (i32.load8_u offset=696320 (local.get $c)))
        (local.set $code (i32.load8_u offset=0 (local.get $c)))

        ;; Lake index mask (CELL_LAKE = 4)
        (if (i32.eqz (i32.and (local.get $f) (i32.const 4)))
          (then
            (i32.store16 offset=1024000 (i32.shl (local.get $c) (i32.const 1)) (i32.const 65535))
          )
        )

        ;; Gully direction (CELL_IN = 1, CELL_SEA | CELL_LAKE = 6, DOWN_OUTFLOW = 8)
        (if
          (i32.or
            (i32.eqz (i32.and (local.get $f) (i32.const 1)))
            (i32.ne (i32.and (local.get $f) (i32.const 6)) (i32.const 0))
          )
          (then
            (i32.store8 offset=737280 (local.get $c) (i32.const 255))
          )
          (else
            (if (i32.lt_u (local.get $code) (i32.const 8))
              (then
                (i32.store8 offset=737280 (local.get $c) (local.get $code))
              )
              (else
                (i32.store8 offset=737280 (local.get $c) (i32.const 255))
                (if (i32.eq (local.get $code) (i32.const 8))
                  (then
                    (if (i32.lt_s (local.get $outflow) (i32.const 20479))
                      (then
                        (i32.store offset=778244 (i32.shl (local.get $outflow) (i32.const 2)) (local.get $c))
                      )
                    )
                    (local.set $outflow (i32.add (local.get $outflow) (i32.const 1)))
                  )
                )
              )
            )
          )
        )

        ;; Compact active segment cells (CELL_IN = 1, CELL_RIVER | CELL_STREAM | CELL_LAKE = 28)
        (if
          (i32.and
            (i32.ne (i32.and (local.get $f) (i32.const 1)) (i32.const 0))
            (i32.ne (i32.and (local.get $f) (i32.const 28)) (i32.const 0))
          )
          (then
            (i32.store offset=860160 (i32.shl (local.get $active) (i32.const 2)) (local.get $c))
            (local.set $active (i32.add (local.get $active) (i32.const 1)))
          )
        )

        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $loop)
      )
    )
    (i32.store (i32.const 778240) (local.get $outflow))
    (local.get $active)
  )
)
