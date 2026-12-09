;; Hand-written zero-import WebAssembly Text (WAT) transit anchor & seam-safe cylindrical
;; A* kernel for @arcward/worldgen/transit (issue #1590).
;;
;; Strictly <= 4,096 bytes compiled with zero external host imports so `new WebAssembly.Module`
;; compiles synchronously anywhere WebAssembly is enabled.
;;
;; Memory layout (16 pages = 1 MiB; supports up to 8,192 nodes & 32,768 min-heap entries):
;;   0      ..    63 : Config block:
;;     0 f64 circ | 8 f64 halfW | 16 f64 cellSpanS | 24 f64 brokenRate | 32 f64 degradedRate
;;     40 i32 seed | 44 i32 edgeSeed | 48 i32 cols | 52 i32 rows | 56 i32 crossStride | 60 i32 crossBase
;;   64     ..    95 : CELL_U[5] (i32)
;;   96     ..   135 : ROW_BASE_U[5] (f64)
;;   136    ..   175 : ROW_JITTER_U[5] (f64)
;;   176    ..   195 : IS_RIM_ROW[5] (i32)
;;   196    ..   215 : ROW_LINE_ID[5] (i32)
;;   1024   .. 66559 : ANCHOR_S[8192] (f64)
;;   66560  ..132095 : ANCHOR_U[8192] (f64)
;;   132096 ..164863 : SEEN_STAMP[8192] (i32)
;;   164864 ..197631 : CLOSED_STAMP[8192] (i32)
;;   197632 ..263167 : G_SCORE[8192] (f64)
;;   263168 ..295935 : PARENT_NODE[8192] (i32)
;;   295936 ..328703 : PARENT_LINE[8192] (i32)
;;   328704 ..459775 : HEAP_NODE[32768] (i32)
;;   459776 ..721919 : HEAP_F[32768] (f64)
;;   721920 ..754687 : OUT_NODES[8192] (i32)
;;   754688 ..787455 : OUT_LINES[8192] (i32)
;;   787456 ..795647 : OUT_STATES[8192] (u8)

(module
  (memory (export "mem") 16)

  (global $stamp (mut i32) (i32.const 0))
  (global $heapSize (mut i32) (i32.const 0))

  ;; xxHash32 matching @arcward/rng `hash2` bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  (func $hash2 (param $seed32 i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (local.get $seed32) (i32.const 374761401)))
    (local.set $h (call $hashLane (local.get $h) (local.get $x)))
    (local.set $h (call $hashLane (local.get $h) (local.get $y)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $toUnit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 2.3283064365386963e-10)))

  (func $wrapCirc (param $x f64) (param $circ f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $circ)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $circ))) (local.get $circ))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $circ)))))
    (if (f64.ge (local.get $r) (local.get $circ)) (then (local.set $r (f64.sub (local.get $r) (local.get $circ)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $clampF64 (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $v))

  ;; Generate all cols * rows anchor coords matching stationAnchorSU bit-for-bit.
  (func (export "buildAnchors")
    (local $circ f64)
    (local $halfW f64)
    (local $cellSpanS f64)
    (local $seed i32)
    (local $cols i32)
    (local $rows i32)
    (local $c i32)
    (local $r i32)
    (local $idx i32)
    (local $r4 i32)
    (local $r8 i32)
    (local $rowCode i32)
    (local $hS i32)
    (local $hU i32)
    (local $jS f64)
    (local $absS f64)
    (local $uLim f64)
    (local $rawU f64)
    (local $u f64)

    (local.set $circ (f64.load (i32.const 0)))
    (local.set $halfW (f64.load (i32.const 8)))
    (local.set $cellSpanS (f64.load (i32.const 16)))
    (local.set $seed (i32.load (i32.const 40)))
    (local.set $cols (i32.load (i32.const 48)))
    (local.set $rows (i32.load (i32.const 52)))

    (local.set $idx (i32.const 0))
    (local.set $c (i32.const 0))
    (block $cDone
      (loop $cLp
        (br_if $cDone (i32.ge_s (local.get $c) (local.get $cols)))
        (local.set $r (i32.const 0))
        (block $rDone
          (loop $rLp
            (br_if $rDone (i32.ge_s (local.get $r) (local.get $rows)))
            (local.set $r4 (i32.shl (local.get $r) (i32.const 2)))
            (local.set $r8 (i32.shl (local.get $r) (i32.const 3)))
            (local.set $rowCode (i32.add (i32.load offset=64 (local.get $r4)) (i32.const 16)))
            (local.set $hS (call $hash2 (local.get $seed) (local.get $c) (i32.add (i32.mul (local.get $rowCode) (i32.const 31)) (i32.const 1))))
            (local.set $hU (call $hash2 (local.get $seed) (local.get $c) (i32.add (i32.mul (local.get $rowCode) (i32.const 31)) (i32.const 2))))

            (local.set $jS
              (f64.mul
                (f64.mul (f64.sub (call $toUnit (local.get $hS)) (f64.const 0.5)) (f64.const 0.28))
                (local.get $cellSpanS)))
            (local.set $absS
              (call $wrapCirc
                (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $c)) (f64.const 0.5)) (local.get $cellSpanS)) (local.get $jS))
                (local.get $circ)))

            (local.set $rawU
              (f64.add
                (f64.load offset=96 (local.get $r8))
                (f64.mul
                  (f64.mul (f64.sub (call $toUnit (local.get $hU)) (f64.const 0.5)) (f64.const 2.0))
                  (f64.load offset=136 (local.get $r8)))))
            (local.set $uLim
              (if (result f64) (i32.load offset=176 (local.get $r4))
                (then (local.get $halfW))
                (else (f64.mul (local.get $halfW) (f64.const 0.85)))))
            (local.set $u (call $clampF64 (local.get $rawU) (f64.neg (local.get $uLim)) (local.get $uLim)))

            (f64.store offset=1024 (i32.shl (local.get $idx) (i32.const 3)) (local.get $absS))
            (f64.store offset=66560 (i32.shl (local.get $idx) (i32.const 3)) (local.get $u))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $rLp)))
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $cLp))))

  ;; Segment state (0=intact, 1=degraded, 2=broken) matching transitSegmentState bit-for-bit.
  (func $segmentState (export "segmentState")
    (param $colA i32) (param $rowA i32) (param $colB i32) (param $rowB i32) (result i32)
    (local $brokenRate f64)
    (local $degradedRate f64)
    (local $c0 i32) (local $r0 i32) (local $c1 i32) (local $r1 i32)
    (local $keyA i32) (local $keyB i32)
    (local $roll f64)

    (local.set $brokenRate (f64.load (i32.const 24)))
    (local.set $degradedRate (f64.load (i32.const 32)))
    (if (i32.and (f64.le (local.get $brokenRate) (f64.const 0.0)) (f64.le (local.get $degradedRate) (f64.const 0.0)))
      (then (return (i32.const 0))))

    (if (i32.or (i32.lt_s (local.get $colB) (local.get $colA))
          (i32.and (i32.eq (local.get $colB) (local.get $colA)) (i32.lt_s (local.get $rowB) (local.get $rowA))))
      (then
        (local.set $c0 (local.get $colB))
        (local.set $r0 (local.get $rowB))
        (local.set $c1 (local.get $colA))
        (local.set $r1 (local.get $rowA)))
      (else
        (local.set $c0 (local.get $colA))
        (local.set $r0 (local.get $rowA))
        (local.set $c1 (local.get $colB))
        (local.set $r1 (local.get $rowB))))

    (local.set $keyA (i32.or (i32.shl (i32.and (local.get $c0) (i32.const 65535)) (i32.const 4)) (i32.and (local.get $r0) (i32.const 15))))
    (local.set $keyB (i32.or (i32.shl (i32.and (local.get $c1) (i32.const 65535)) (i32.const 4)) (i32.and (local.get $r1) (i32.const 15))))
    (local.set $roll (call $toUnit (call $hash2 (i32.load (i32.const 44)) (local.get $keyA) (local.get $keyB))))
    (if (f64.lt (local.get $roll) (local.get $brokenRate)) (then (return (i32.const 2))))
    (if (f64.lt (local.get $roll) (f64.add (local.get $brokenRate) (local.get $degradedRate))) (then (return (i32.const 1))))
    (i32.const 0))

  (func $shortestDeltaS (param $aS f64) (param $bS f64) (param $circ f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $bS) (local.get $aS)))
    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circ))))
      (else
        (if (f64.lt (local.get $d) (f64.neg (local.get $half)))
          (then (local.set $d (f64.add (local.get $d) (local.get $circ)))))))
    (local.get $d))

  ;; Returns 1 on push, 0 if heap exceeds 32768 cap (triggers TS fallback).
  (func $heapPush (param $node i32) (param $f f64) (result i32)
    (local $idx i32)
    (local $parent i32)
    (local $pf f64)
    (local.set $idx (global.get $heapSize))
    (if (i32.ge_s (local.get $idx) (i32.const 32768)) (then (return (i32.const 0))))
    (global.set $heapSize (i32.add (local.get $idx) (i32.const 1)))
    (block $done
      (loop $lp
        (br_if $done (i32.le_s (local.get $idx) (i32.const 0)))
        (local.set $parent (i32.shr_s (i32.sub (local.get $idx) (i32.const 1)) (i32.const 1)))
        (local.set $pf (f64.load offset=459776 (i32.shl (local.get $parent) (i32.const 3))))
        (br_if $done (f64.ge (local.get $f) (local.get $pf)))
        (i32.store offset=328704 (i32.shl (local.get $idx) (i32.const 2))
          (i32.load offset=328704 (i32.shl (local.get $parent) (i32.const 2))))
        (f64.store offset=459776 (i32.shl (local.get $idx) (i32.const 3)) (local.get $pf))
        (local.set $idx (local.get $parent))
        (br $lp)))
    (i32.store offset=328704 (i32.shl (local.get $idx) (i32.const 2)) (local.get $node))
    (f64.store offset=459776 (i32.shl (local.get $idx) (i32.const 3)) (local.get $f))
    (i32.const 1))

  (func $heapPop (result i32)
    (local $top i32)
    (local $n i32)
    (local $lastNode i32)
    (local $lastF f64)
    (local $idx i32)
    (local $half i32)
    (local $child i32)
    (local $childF f64)
    (local $right i32)
    (local $rightF f64)

    (local.set $top (i32.load offset=328704 (i32.const 0)))
    (local.set $n (i32.sub (global.get $heapSize) (i32.const 1)))
    (global.set $heapSize (local.get $n))
    (if (i32.gt_s (local.get $n) (i32.const 0))
      (then
        (local.set $lastNode (i32.load offset=328704 (i32.shl (local.get $n) (i32.const 2))))
        (local.set $lastF (f64.load offset=459776 (i32.shl (local.get $n) (i32.const 3))))
        (local.set $idx (i32.const 0))
        (local.set $half (i32.shr_s (local.get $n) (i32.const 1)))
        (block $done
          (loop $lp
            (br_if $done (i32.ge_s (local.get $idx) (local.get $half)))
            (local.set $child (i32.add (i32.shl (local.get $idx) (i32.const 1)) (i32.const 1)))
            (local.set $childF (f64.load offset=459776 (i32.shl (local.get $child) (i32.const 3))))
            (local.set $right (i32.add (local.get $child) (i32.const 1)))
            (if (i32.lt_s (local.get $right) (local.get $n))
              (then
                (local.set $rightF (f64.load offset=459776 (i32.shl (local.get $right) (i32.const 3))))
                (if (f64.lt (local.get $rightF) (local.get $childF))
                  (then
                    (local.set $child (local.get $right))
                    (local.set $childF (local.get $rightF))))))
            (br_if $done (f64.le (local.get $lastF) (local.get $childF)))
            (i32.store offset=328704 (i32.shl (local.get $idx) (i32.const 2))
              (i32.load offset=328704 (i32.shl (local.get $child) (i32.const 2))))
            (f64.store offset=459776 (i32.shl (local.get $idx) (i32.const 3)) (local.get $childF))
            (local.set $idx (local.get $child))
            (br $lp)))
        (i32.store offset=328704 (i32.shl (local.get $idx) (i32.const 2)) (local.get $lastNode))
        (f64.store offset=459776 (i32.shl (local.get $idx) (i32.const 3)) (local.get $lastF))))
    (local.get $top))

  ;; Returns 1 if ok, 0 if heap exceeded 32768 cap.
  (func $tryRelax
    (param $stamp i32)
    (param $rows i32)
    (param $circ f64)
    (param $brokenPen f64)
    (param $allowBroken i32)
    (param $goalS f64)
    (param $goalU f64)
    (param $curIdx i32)
    (param $curCol i32)
    (param $curRow i32)
    (param $curS f64)
    (param $curU f64)
    (param $curG f64)
    (param $nCol i32)
    (param $nRow i32)
    (param $lineId i32)
    (result i32)

    (local $nIdx i32)
    (local $nIdx4 i32)
    (local $nIdx8 i32)
    (local $st i32)
    (local $nS f64)
    (local $nU f64)
    (local $ds f64)
    (local $du f64)
    (local $segDist f64)
    (local $weight f64)
    (local $nextG f64)
    (local $hDs f64)
    (local $hDu f64)

    (local.set $nIdx (i32.add (i32.mul (local.get $nCol) (local.get $rows)) (local.get $nRow)))
    (local.set $nIdx4 (i32.shl (local.get $nIdx) (i32.const 2)))
    (if (i32.eq (i32.load offset=164864 (local.get $nIdx4)) (local.get $stamp)) (then (return (i32.const 1))))

    (local.set $st (call $segmentState (local.get $curCol) (local.get $curRow) (local.get $nCol) (local.get $nRow)))
    (if (i32.and (i32.eq (local.get $st) (i32.const 2)) (i32.eqz (local.get $allowBroken))) (then (return (i32.const 1))))

    (local.set $nIdx8 (i32.shl (local.get $nIdx) (i32.const 3)))
    (local.set $nS (f64.load offset=1024 (local.get $nIdx8)))
    (local.set $nU (f64.load offset=66560 (local.get $nIdx8)))
    (local.set $ds (call $shortestDeltaS (local.get $curS) (local.get $nS) (local.get $circ)))
    (local.set $du (f64.sub (local.get $nU) (local.get $curU)))
    (local.set $segDist (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
    (local.set $weight
      (if (result f64) (i32.eq (local.get $st) (i32.const 2))
        (then (f64.add (local.get $brokenPen) (local.get $segDist)))
        (else
          (if (result f64) (i32.eq (local.get $st) (i32.const 1))
            (then (f64.mul (local.get $segDist) (f64.const 1.25)))
            (else (local.get $segDist))))))
    (local.set $nextG (f64.add (local.get $curG) (local.get $weight)))

    (if (i32.or
          (i32.ne (i32.load offset=132096 (local.get $nIdx4)) (local.get $stamp))
          (f64.lt (local.get $nextG) (f64.load offset=197632 (local.get $nIdx8))))
      (then
        (i32.store offset=132096 (local.get $nIdx4) (local.get $stamp))
        (f64.store offset=197632 (local.get $nIdx8) (local.get $nextG))
        (i32.store offset=263168 (local.get $nIdx4) (local.get $curIdx))
        (i32.store offset=295936 (local.get $nIdx4) (local.get $lineId))
        (local.set $hDs (call $shortestDeltaS (local.get $nS) (local.get $goalS) (local.get $circ)))
        (local.set $hDu (f64.sub (local.get $goalU) (local.get $nU)))
        (return
          (call $heapPush (local.get $nIdx)
            (f64.add (local.get $nextG)
              (f64.sqrt (f64.add (f64.mul (local.get $hDs) (local.get $hDs)) (f64.mul (local.get $hDu) (local.get $hDu)))))))))
    (i32.const 1))

  ;; Returns stationCount (>= 2) if path found, 0 if unreachable, -1 if heap cap hit.
  (func (export "solveTransitRoute")
    (param $startIdx i32)
    (param $goalIdx i32)
    (param $allowBroken i32)
    (result i32)

    (local $cols i32) (local $rows i32) (local $totalNodes i32)
    (local $crossStride i32) (local $crossBase i32)
    (local $circ f64) (local $brokenPen f64)
    (local $stamp i32)
    (local $i i32)
    (local $start8 i32) (local $goal8 i32)
    (local $start4 i32)
    (local $goalS f64) (local $goalU f64)
    (local $ds f64) (local $du f64)
    (local $cur i32) (local $cur4 i32) (local $cur8 i32)
    (local $curCol i32) (local $curRow i32)
    (local $curS f64) (local $curU f64) (local $curG f64)
    (local $trunkLine i32)
    (local $nextCol i32) (local $prevCol i32) (local $crossLine i32)
    (local $found i32)
    (local $trace i32) (local $count i32) (local $revIdx i32)
    (local $nodeA i32) (local $nodeB i32)
    (local $colA i32) (local $rowA i32) (local $colB i32) (local $rowB i32)

    (local.set $cols (i32.load (i32.const 48)))
    (local.set $rows (i32.load (i32.const 52)))
    (local.set $totalNodes (i32.mul (local.get $cols) (local.get $rows)))
    (local.set $crossStride (i32.load (i32.const 56)))
    (local.set $crossBase (i32.load (i32.const 60)))
    (local.set $circ (f64.load (i32.const 0)))
    (local.set $brokenPen (f64.add (f64.mul (local.get $circ) (f64.const 64.0)) (f64.const 1000000000.0)))

    (local.set $stamp (i32.add (global.get $stamp) (i32.const 1)))
    (if (i32.ge_s (local.get $stamp) (i32.const 2147418112))
      (then
        (memory.fill (i32.const 132096) (i32.const 0) (i32.shl (local.get $totalNodes) (i32.const 2)))
        (memory.fill (i32.const 164864) (i32.const 0) (i32.shl (local.get $totalNodes) (i32.const 2)))
        (local.set $stamp (i32.const 1))))
    (global.set $stamp (local.get $stamp))
    (global.set $heapSize (i32.const 0))

    (local.set $start8 (i32.shl (local.get $startIdx) (i32.const 3)))
    (local.set $goal8 (i32.shl (local.get $goalIdx) (i32.const 3)))
    (local.set $start4 (i32.shl (local.get $startIdx) (i32.const 2)))
    (local.set $goalS (f64.load offset=1024 (local.get $goal8)))
    (local.set $goalU (f64.load offset=66560 (local.get $goal8)))

    (i32.store offset=132096 (local.get $start4) (local.get $stamp))
    (f64.store offset=197632 (local.get $start8) (f64.const 0.0))
    (i32.store offset=263168 (local.get $start4) (i32.const -1))
    (i32.store offset=295936 (local.get $start4) (i32.const -1))

    (local.set $ds (call $shortestDeltaS (f64.load offset=1024 (local.get $start8)) (local.get $goalS) (local.get $circ)))
    (local.set $du (f64.sub (local.get $goalU) (f64.load offset=66560 (local.get $start8))))
    (drop (call $heapPush (local.get $startIdx)
      (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))))

    (local.set $found (i32.const 0))
    (block $astarDone
      (loop $astarLp
        (br_if $astarDone (i32.le_s (global.get $heapSize) (i32.const 0)))
        (local.set $cur (call $heapPop))
        (local.set $cur4 (i32.shl (local.get $cur) (i32.const 2)))
        (if (i32.eq (i32.load offset=164864 (local.get $cur4)) (local.get $stamp)) (then (br $astarLp)))
        (i32.store offset=164864 (local.get $cur4) (local.get $stamp))
        (if (i32.eq (local.get $cur) (local.get $goalIdx))
          (then
            (local.set $found (i32.const 1))
            (br $astarDone)))

        (local.set $cur8 (i32.shl (local.get $cur) (i32.const 3)))
        (local.set $curCol (i32.div_s (local.get $cur) (local.get $rows)))
        (local.set $curRow (i32.sub (local.get $cur) (i32.mul (local.get $curCol) (local.get $rows))))
        (local.set $curS (f64.load offset=1024 (local.get $cur8)))
        (local.set $curU (f64.load offset=66560 (local.get $cur8)))
        (local.set $curG (f64.load offset=197632 (local.get $cur8)))
        (local.set $trunkLine (i32.load offset=196 (i32.shl (local.get $curRow) (i32.const 2))))

        (local.set $nextCol (i32.add (local.get $curCol) (i32.const 1)))
        (if (i32.ge_s (local.get $nextCol) (local.get $cols)) (then (local.set $nextCol (i32.const 0))))
        (local.set $prevCol
          (if (result i32) (i32.eq (local.get $curCol) (i32.const 0))
            (then (i32.sub (local.get $cols) (i32.const 1)))
            (else (i32.sub (local.get $curCol) (i32.const 1)))))

        (if (i32.eqz (call $tryRelax (local.get $stamp) (local.get $rows) (local.get $circ) (local.get $brokenPen) (local.get $allowBroken)
              (local.get $goalS) (local.get $goalU) (local.get $cur) (local.get $curCol) (local.get $curRow)
              (local.get $curS) (local.get $curU) (local.get $curG) (local.get $nextCol) (local.get $curRow) (local.get $trunkLine)))
          (then (return (i32.const -1))))

        (if (i32.ne (local.get $prevCol) (local.get $nextCol))
          (then
            (if (i32.eqz (call $tryRelax (local.get $stamp) (local.get $rows) (local.get $circ) (local.get $brokenPen) (local.get $allowBroken)
                  (local.get $goalS) (local.get $goalU) (local.get $cur) (local.get $curCol) (local.get $curRow)
                  (local.get $curS) (local.get $curU) (local.get $curG) (local.get $prevCol) (local.get $curRow) (local.get $trunkLine)))
              (then (return (i32.const -1))))))

        (if (i32.eqz (i32.rem_s (local.get $curCol) (local.get $crossStride)))
          (then
            (local.set $crossLine (i32.add (local.get $crossBase) (i32.div_s (local.get $curCol) (local.get $crossStride))))
            (if (i32.lt_s (i32.add (local.get $curRow) (i32.const 1)) (local.get $rows))
              (then
                (if (i32.eqz (call $tryRelax (local.get $stamp) (local.get $rows) (local.get $circ) (local.get $brokenPen) (local.get $allowBroken)
                      (local.get $goalS) (local.get $goalU) (local.get $cur) (local.get $curCol) (local.get $curRow)
                      (local.get $curS) (local.get $curU) (local.get $curG) (local.get $curCol) (i32.add (local.get $curRow) (i32.const 1)) (local.get $crossLine)))
                  (then (return (i32.const -1))))))
            (if (i32.ge_s (i32.sub (local.get $curRow) (i32.const 1)) (i32.const 0))
              (then
                (if (i32.eqz (call $tryRelax (local.get $stamp) (local.get $rows) (local.get $circ) (local.get $brokenPen) (local.get $allowBroken)
                      (local.get $goalS) (local.get $goalU) (local.get $cur) (local.get $curCol) (local.get $curRow)
                      (local.get $curS) (local.get $curU) (local.get $curG) (local.get $curCol) (i32.sub (local.get $curRow) (i32.const 1)) (local.get $crossLine)))
                  (then (return (i32.const -1))))))))

        (br $astarLp)))

    (if (i32.eqz (local.get $found)) (then (return (i32.const 0))))

    ;; First count path nodes, then populate OUT_NODES, OUT_LINES, OUT_STATES forward.
    (local.set $count (i32.const 1))
    (local.set $trace (local.get $goalIdx))
    (block $cntDone
      (loop $cntLp
        (br_if $cntDone (i32.or (i32.eq (local.get $trace) (i32.const -1)) (i32.eq (local.get $trace) (local.get $startIdx))))
        (local.set $trace (i32.load offset=263168 (i32.shl (local.get $trace) (i32.const 2))))
        (local.set $count (i32.add (local.get $count) (i32.const 1)))
        (br $cntLp)))

    (local.set $revIdx (i32.sub (local.get $count) (i32.const 1)))
    (local.set $trace (local.get $goalIdx))
    (i32.store offset=721920 (i32.shl (local.get $revIdx) (i32.const 2)) (local.get $trace))
    (block $revDone
      (loop $revLp
        (br_if $revDone (i32.or (i32.le_s (local.get $revIdx) (i32.const 0)) (i32.eq (local.get $trace) (i32.const -1))))
        (local.set $revIdx (i32.sub (local.get $revIdx) (i32.const 1)))
        (i32.store offset=754688 (i32.shl (local.get $revIdx) (i32.const 2))
          (i32.load offset=295936 (i32.shl (local.get $trace) (i32.const 2))))
        (local.set $trace (i32.load offset=263168 (i32.shl (local.get $trace) (i32.const 2))))
        (i32.store offset=721920 (i32.shl (local.get $revIdx) (i32.const 2)) (local.get $trace))
        (br $revLp)))

    (local.set $i (i32.const 0))
    (block $stDone
      (loop $stLp
        (br_if $stDone (i32.ge_s (local.get $i) (i32.sub (local.get $count) (i32.const 1))))
        (local.set $nodeA (i32.load offset=721920 (i32.shl (local.get $i) (i32.const 2))))
        (local.set $nodeB (i32.load offset=721920 (i32.shl (i32.add (local.get $i) (i32.const 1)) (i32.const 2))))
        (local.set $colA (i32.div_s (local.get $nodeA) (local.get $rows)))
        (local.set $rowA (i32.sub (local.get $nodeA) (i32.mul (local.get $colA) (local.get $rows))))
        (local.set $colB (i32.div_s (local.get $nodeB) (local.get $rows)))
        (local.set $rowB (i32.sub (local.get $nodeB) (i32.mul (local.get $colB) (local.get $rows))))
        (i32.store8 offset=787456 (local.get $i) (call $segmentState (local.get $colA) (local.get $rowA) (local.get $colB) (local.get $rowB)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $stLp)))

    (local.get $count))
)
