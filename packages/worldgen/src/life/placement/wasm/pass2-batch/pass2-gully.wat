;; Hand-written zero-import WebAssembly Pass-2 batch gully + single-province river-segment carver
;; (`Refs #1203`, `packages/worldgen/src/life/placement/wasm/pass2-batch/`).
;;
;; Bit-exact (0-ULP IEEE-754 f64) parity with `streams.ts` (`gullyDepth`) and `valley.ts`
;; (`carveInSet` / `evalSegmentsInBlock`):
;; - `mode = 1`: gully-free (no-op).
;; - `mode = 2`: single gully cell (stencil-safe `S_NO_GULLY` fast-reject).
;; - `mode = 3..4`: 1..2 gully blocks covering up to 8 lattice cells (`S_NO_GULLY` fast-reject).
;; - `mode = 5`: single lake-free province with gullies + up to 16 river segments in exact
;;   per-cell bucket order, computing carved `h` and `OUT_SURF_M` for center points.
;; - Strictly <= 4,096 bytes, 0 imports, static 3-page linear memory (0 `memory.grow`).
;;
;; Memory layout (3 pages = 196,608 bytes, MAX_PTS = 4,096):
;;   0      ..  32767 : IN_BASE_H[4096] (f64, modified in-place to carved height)
;;   32768  ..  65535 : IN_SABS[4096] (f64)
;;   65536  ..  98303 : IN_U[4096] (f64)
;;   98304  .. 131071 : OUT_SURF_M[4096] (f64, filled on center when mode == 5)
;;   131072 .. 133119 : S_NO_GULLY[2048] (u8)
;;   133120 .. 141311 : SURV_IN[2048] (i32)
;;   141312 .. 141375 : CFG (splitU=141312, waterLevelM=141320, mode:i32=141328, cellCnt:i32=141332)
;;   141376 .. 141503 : GULLY_BLOCKS[2] x 64 B (originS, originU, sShift, invCellM, cellM, nx:i32, ny:i32, valid:i32)
;;   141504 .. 142015 : GULLY_CELLS[8] x 64 B (ex, ey, iCellM, jCellM, blkIdx:i32, ci:i32, cj:i32, seed:i32, hasGully:i32, segStart:i32, segEnd:i32)
;;   142016 .. 142143 : CELL_SEGS[32] (i32)
;;   142144 .. 144703 : RIVER_SEGS[16] x 160 B (ax, ay, dx, dy, minXr, maxXr, minYr, maxYr, len2, len, m1, m2, valley, ha, hb, sa, sb, da, db, flags:i32)
;;   144704 .. 145471 : SCR_CUT[32] (144704), SCR_RAISE[32] (144960), SCR_DAMP[32] (145216)

(module
  (memory (export "mem") 3 3)

  (func $hash_lane_vec (param $h v128) (param $v v128) (result v128)
    (local $t v128)
    (local.set $t (i32x4.add (local.get $h) (i32x4.mul (local.get $v) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (i32x4.mul
      (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
      (i32x4.splat (i32.const 0x27d4eb2f))))

  (func $hash2_pair (param $seed i32) (param $x i32) (param $y0 i32) (result v128)
    (local $h v128)
    (local.set $h (call $hash_lane_vec (i32x4.splat (i32.add (local.get $seed) (i32.const 0x165667b9))) (i32x4.splat (local.get $x))))
    (local.set $h (call $hash_lane_vec (local.get $h) (i32x4.add (i32x4.splat (local.get $y0)) (v128.const i32x4 0 1 0 0))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (f64x2.mul
      (f64x2.convert_low_i32x4_u (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))))
      (f64x2.splat (f64.const 2.3283064365386963e-10))))

  (func $ss (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.le (local.get $t) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.ge (local.get $t) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $vnoise (param $seed i32) (param $line i32) (param $x f64) (result f64)
    (local $x0 f64) (local $x0i i32) (local $f f64) (local $a f64) (local $b f64) (local $ab v128)
    (local.set $x0 (f64.floor (local.get $x)))
    (local.set $x0i (i32.wrap_i64 (i64.trunc_f64_s (local.get $x0))))
    (local.set $f (f64.sub (local.get $x) (local.get $x0)))
    (local.set $ab (call $hash2_pair (local.get $seed) (local.get $line) (local.get $x0i)))
    (local.set $a (f64x2.extract_lane 0 (local.get $ab)))
    (local.set $b (f64x2.extract_lane 1 (local.get $ab)))
    (f64.add (local.get $a) (f64.mul (f64.sub (local.get $b) (local.get $a))
      (f64.mul (f64.mul (local.get $f) (local.get $f)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $f)))))))

  (func $gully_depth_cell (param $cp i32) (param $lx f64) (param $ly f64) (param $cM f64) (param $inSt i32) (param $outNoGullyPtr i32) (result f64)
    (local $ex f64) (local $ey f64) (local $a f64) (local $c f64) (local $lineF f64) (local $line i32) (local $cIn f64)
    (local $seed i32) (local $jitter f64) (local $absR f64) (local $edge f64) (local $band f64)
    (local $e f64) (local $mean f64) (local $d f64) (local $run f64) (local $g f64)

    (if (i32.eqz (i32.load offset=48 (local.get $cp)))
      (then
        (if (i32.and (i32.ne (local.get $outNoGullyPtr) (i32.const 0)) (local.get $inSt)) (then (i32.store8 (local.get $outNoGullyPtr) (i32.const 1))))
        (return (f64.const 0.0))))

    (local.set $ex (f64.load offset=0 (local.get $cp)))
    (local.set $ey (f64.load offset=8 (local.get $cp)))
    (local.set $a (f64.add (f64.mul (local.get $lx) (local.get $ex)) (f64.mul (local.get $ly) (local.get $ey))))
    (local.set $c (f64.add (f64.mul (local.get $lx) (f64.neg (local.get $ey))) (f64.mul (local.get $ly) (local.get $ex))))
    (local.set $lineF (f64.floor (f64.div (local.get $c) (f64.const 160.0))))
    (local.set $line (i32.wrap_i64 (i64.trunc_f64_s (local.get $lineF))))
    (local.set $seed (i32.load offset=44 (local.get $cp)))

    (if (i32.and (f64.gt (local.get $c) (f64.const -1e9)) (f64.lt (local.get $c) (f64.const 1e9)))
      (then
        (local.set $cIn (f64.sub (local.get $c) (f64.mul (local.get $lineF) (f64.const 160.0))))
        (if (i32.or (f64.le (local.get $cIn) (f64.const 16.699)) (f64.ge (local.get $cIn) (f64.const 143.301)))
          (then
            (if (i32.and (i32.ne (local.get $outNoGullyPtr) (i32.const 0)) (i32.and (local.get $inSt)
                  (i32.or (f64.le (local.get $cIn) (f64.const 15.68)) (f64.ge (local.get $cIn) (f64.const 144.32)))))
              (then (i32.store8 (local.get $outNoGullyPtr) (i32.const 1))))
            (return (f64.const 0.0))))))

    (local.set $jitter (f64.mul (f64.sub (f64x2.extract_lane 0 (call $hash2_pair (local.get $seed) (local.get $line) (i32.const 7))) (f64.const 0.5)) (f64.const 0.4)))
    (if (i32.and (f64.gt (local.get $c) (f64.const -1e9)) (f64.lt (local.get $c) (f64.const 1e9)))
      (then
        (local.set $absR (f64.abs (f64.sub (local.get $c) (f64.mul (f64.add (f64.add (local.get $lineF) (f64.const 0.5)) (local.get $jitter)) (f64.const 160.0)))))
        (if (f64.ge (local.get $absR) (f64.const 31.301))
          (then
            (if (i32.and (i32.ne (local.get $outNoGullyPtr) (i32.const 0)) (i32.and (local.get $inSt) (f64.ge (local.get $absR) (f64.const 32.311))))
              (then (i32.store8 (local.get $outNoGullyPtr) (i32.const 1))))
            (return (f64.const 0.0))))))

    (local.set $edge (f64.min (f64.min (local.get $lx) (f64.sub (local.get $cM) (local.get $lx)))
                              (f64.min (local.get $ly) (f64.sub (local.get $cM) (local.get $ly)))))
    (local.set $band (f64.min (f64.const 120.0) (f64.mul (f64.const 0.15) (local.get $cM))))
    (if (i32.or (f64.le (local.get $edge) (f64.const 0.0)) (f64.le (local.get $band) (f64.const 0.0))) (then (return (f64.const 0.0))))
    (local.set $e (call $ss (f64.const 0.0) (local.get $band) (local.get $edge)))
    (if (f64.le (local.get $e) (f64.const 0.0)) (then (return (f64.const 0.0))))

    (local.set $mean (f64.mul (f64.mul (f64.sub (call $vnoise (i32.xor (local.get $seed) (i32.const 0x51ed)) (local.get $line) (f64.div (local.get $a) (f64.const 90.0))) (f64.const 0.5)) (f64.const 2.0)) (f64.const 0.18)))
    (local.set $d (f64.abs (f64.sub (local.get $c) (f64.mul (f64.add (f64.add (f64.add (local.get $lineF) (f64.const 0.5)) (local.get $jitter)) (local.get $mean)) (f64.const 160.0)))))
    (if (f64.ge (local.get $d) (f64.const 2.5)) (then (return (f64.const 0.0))))
    (local.set $run (call $ss (f64.const 0.4) (f64.const 0.65) (call $vnoise (i32.xor (local.get $seed) (i32.const 0x2b7e)) (local.get $line) (f64.div (local.get $a) (f64.const 320.0)))))
    (if (f64.le (local.get $run) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $d (f64.div (local.get $d) (f64.const 2.5)))
    (local.set $g (f64.sub (f64.const 1.0) (f64.mul (local.get $d) (local.get $d))))
    (f64.mul (f64.mul (f64.mul (f64.const 0.8) (local.get $e)) (local.get $run)) (f64.mul (local.get $g) (local.get $g))))

  (func $carve_pt (param $m8 i32) (param $outNoGullyPtr i32) (param $wantSurf i32)
    (local $mode i32) (local $sAbs f64) (local $u f64) (local $b f64) (local $out f64)
    (local $blkIdx i32) (local $bp i32) (local $rs f64) (local $ru f64) (local $cM f64)
    (local $ci i32) (local $cj i32) (local $gcCnt i32) (local $i i32) (local $j i32) (local $cp i32)
    (local $lx f64) (local $ly f64) (local $inSt i32) (local $g f64)
    ;; River segment locals
    (local $q i32) (local $qEnd i32) (local $sp i32) (local $px f64) (local $py f64) (local $dx f64) (local $dy f64)
    (local $len2 f64) (local $along f64) (local $t f64) (local $d f64) (local $w f64) (local $qVal f64)
    (local $valley f64) (local $hw f64) (local $plateau f64) (local $S f64) (local $D f64)
    (local $flags i32) (local $fade f64) (local $V f64) (local $r0 f64) (local $tw f64) (local $h f64) (local $x f64) (local $lev f64) (local $bw f64)
    (local $m i32) (local $mPos i32) (local $cut f64) (local $raise f64) (local $rVal f64) (local $cVal f64)
    (local $wetSp i32) (local $wetScore f64) (local $wetT f64) (local $wetFaded i32) (local $surf f64)
    (local $rsu v128) (local $lxy v128) (local $pxy v128) (local $dxy v128) (local $bb0 v128) (local $bb1 v128)
    (local $sd0 v128) (local $sd1 v128) (local $sd v128) (local $cij v128) (local $dotv v128)

    (local.set $mode (i32.load (i32.const 141328)))
    (local.set $b (f64.load (local.get $m8)))
    (if (local.get $wantSurf)
      (then (f64.store (i32.add (i32.const 98304) (local.get $m8)) (f64.const nan))))
    (if (i32.le_s (local.get $mode) (i32.const 1))
      (then
        (if (i32.and (i32.ne (local.get $outNoGullyPtr) (i32.const 0)) (i32.eq (local.get $mode) (i32.const 1)))
          (then (i32.store8 (local.get $outNoGullyPtr) (i32.const 1))))
        (return)))

    (local.set $sAbs (f64.load (i32.add (i32.const 32768) (local.get $m8))))
    (local.set $u (f64.load (i32.add (i32.const 65536) (local.get $m8))))
    (local.set $blkIdx (i32.and (i32.eq (local.get $mode) (i32.const 4)) (f64.ge (local.get $u) (f64.load (i32.const 141312)))))
    (local.set $bp (i32.add (i32.const 141376) (i32.shl (local.get $blkIdx) (i32.const 6))))
    (if (i32.eqz (i32.load offset=48 (local.get $bp)))
      (then
        (if (i32.and (i32.ne (local.get $outNoGullyPtr) (i32.const 0)) (f64.gt (f64.abs (f64.sub (local.get $u) (f64.load (i32.const 141312)))) (f64.const 1.01)))
          (then (i32.store8 (local.get $outNoGullyPtr) (i32.const 1))))
        (return)))

    (local.set $rsu
      (f64x2.add
        (f64x2.sub (f64x2.replace_lane 1 (f64x2.splat (local.get $sAbs)) (local.get $u)) (v128.load offset=0 (local.get $bp)))
        (f64x2.replace_lane 0 (f64x2.splat (f64.const 0.0)) (f64.load offset=16 (local.get $bp)))))
    (local.set $rs (f64x2.extract_lane 0 (local.get $rsu)))
    (local.set $ru (f64x2.extract_lane 1 (local.get $rsu)))
    (local.set $cM (f64.load offset=32 (local.get $bp)))

    (if (i32.eq (local.get $mode) (i32.const 2))
      (then (local.set $cp (i32.const 141504)) (local.set $inSt (i32.const 1)))
      (else
        (local.set $cij (i32x4.trunc_sat_f64x2_s_zero (f64x2.floor (f64x2.mul (local.get $rsu) (f64x2.splat (f64.load offset=24 (local.get $bp)))))))
        (local.set $ci (i32x4.extract_lane 0 (local.get $cij)))
        (local.set $cj (i32x4.extract_lane 1 (local.get $cij)))
        (if (i32.or (i32.or (i32.lt_s (local.get $ci) (i32.const 0)) (i32.lt_s (local.get $cj) (i32.const 0)))
                    (i32.or (i32.ge_s (local.get $ci) (i32.load offset=40 (local.get $bp))) (i32.ge_s (local.get $cj) (i32.load offset=44 (local.get $bp)))))
          (then
            (if (i32.and (local.get $wantSurf) (f64.lt (local.get $b) (f64.load (i32.const 141320))))
              (then (f64.store (i32.add (i32.const 98304) (local.get $m8)) (f64.load (i32.const 141320)))))
            (return)))
        (local.set $gcCnt (i32.load (i32.const 141332)))
        (local.set $i (i32.const 0))
        (loop $fc
          (if (i32.lt_u (local.get $i) (local.get $gcCnt))
            (then
              (local.set $cp (i32.add (i32.const 141504) (i32.shl (local.get $i) (i32.const 6))))
              (if (i32.and (i32.eq (i32.load offset=32 (local.get $cp)) (local.get $blkIdx))
                           (i32.and (i32.eq (i32.load offset=36 (local.get $cp)) (local.get $ci))
                                    (i32.eq (i32.load offset=40 (local.get $cp)) (local.get $cj))))
                (then (local.set $i (local.get $gcCnt)))
                (else (local.set $cp (i32.const 0)) (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $fc))))))
        (if (i32.eqz (local.get $cp))
          (then
            (if (i32.and (local.get $wantSurf) (f64.lt (local.get $b) (f64.load (i32.const 141320))))
              (then (f64.store (i32.add (i32.const 98304) (local.get $m8)) (f64.load (i32.const 141320)))))
            (return)))))

    (local.set $lxy (f64x2.sub (local.get $rsu) (v128.load offset=16 (local.get $cp))))
    (local.set $lx (f64x2.extract_lane 0 (local.get $lxy)))
    (local.set $ly (f64x2.extract_lane 1 (local.get $lxy)))
    (if (i32.ne (local.get $mode) (i32.const 2))
      (then
        (local.set $inSt
          (i64x2.all_true
            (v128.and
              (f64x2.gt (local.get $lxy) (f64x2.splat (f64.const 1.01)))
              (f64x2.lt (local.get $lxy) (f64x2.splat (f64.sub (local.get $cM) (f64.const 1.01)))))))
        (if (i32.and (local.get $inSt) (i32.eq (local.get $mode) (i32.const 4)))
          (then (if (f64.le (f64.abs (f64.sub (local.get $u) (f64.load (i32.const 141312)))) (f64.const 1.01))
            (then (local.set $inSt (i32.const 0))))))))

    ;; Do not set S_NO_GULLY in mode 5 (river segments still apply on dx/dy)
    (local.set $g (call $gully_depth_cell (local.get $cp) (local.get $lx) (local.get $ly) (local.get $cM)
      (local.get $inSt) (if (result i32) (i32.eq (local.get $mode) (i32.const 5)) (then (i32.const 0)) (else (local.get $outNoGullyPtr)))))
    (if (f64.gt (local.get $g) (f64.const 0.0))
      (then (local.set $b (f64.sub (local.get $b) (local.get $g)))))

    (if (i32.ne (local.get $mode) (i32.const 5))
      (then
        (if (f64.gt (local.get $g) (f64.const 0.0)) (then (f64.store (local.get $m8) (local.get $b))))
        (return)))

    ;; Mode 5: evaluate river segments in this cell's exact bucket order
    (local.set $q (i32.load offset=52 (local.get $cp)))
    (local.set $qEnd (i32.load offset=56 (local.get $cp)))
    (local.set $m (i32.const 0))
    (local.set $wetSp (i32.const -1))
    (local.set $wetScore (f64.const inf))
    (loop $seg_lp
      (if (i32.lt_u (local.get $q) (local.get $qEnd))
        (then
          (block $next_seg
            (local.set $sp (i32.add (i32.const 142144) (i32.mul (i32.load (i32.add (i32.const 142016) (i32.shl (local.get $q) (i32.const 2)))) (i32.const 160))))
            (local.set $px (f64.sub (local.get $rs) (f64.load offset=0 (local.get $sp))))
            (br_if $next_seg (f64.lt (local.get $px) (f64.load offset=32 (local.get $sp))))
            (br_if $next_seg (f64.gt (local.get $px) (f64.load offset=40 (local.get $sp))))
            (local.set $py (f64.sub (local.get $ru) (f64.load offset=8 (local.get $sp))))
            (br_if $next_seg (f64.lt (local.get $py) (f64.load offset=48 (local.get $sp))))
            (br_if $next_seg (f64.gt (local.get $py) (f64.load offset=56 (local.get $sp))))
            (local.set $len2 (f64.load offset=64 (local.get $sp)))
            (br_if $next_seg (f64.eq (local.get $len2) (f64.const 0.0)))
            (local.set $dx (f64.load offset=16 (local.get $sp)))
            (local.set $dy (f64.load offset=24 (local.get $sp)))
            (local.set $along (f64.div (f64.add (f64.mul (local.get $px) (local.get $dx)) (f64.mul (local.get $py) (local.get $dy))) (local.get $len2)))
            (if (f64.le (local.get $along) (f64.const 0.0))
              (then
                (local.set $t (f64.const 0.0))
                (local.set $d (f64.sqrt (f64.add (f64.mul (local.get $px) (local.get $px)) (f64.mul (local.get $py) (local.get $py))))))
              (else
                (if (f64.ge (local.get $along) (f64.const 1.0))
                  (then
                    (local.set $t (f64.const 1.0))
                    (local.set $x (f64.sub (local.get $px) (local.get $dx)))
                    (local.set $V (f64.sub (local.get $py) (local.get $dy)))
                    (local.set $d (f64.sqrt (f64.add (f64.mul (local.get $x) (local.get $x)) (f64.mul (local.get $V) (local.get $V))))))
                  (else
                    (local.set $t (local.get $along))
                    (local.set $w (f64.mul (local.get $t) (f64.sub (f64.const 1.0) (local.get $t))))
                    (local.set $qVal (f64.sub (f64.const 1.0) (f64.mul (f64.const 2.0) (local.get $t))))
                    (local.set $d
                      (f64.abs
                        (f64.sub
                          (f64.div (f64.sub (f64.mul (local.get $dx) (local.get $py)) (f64.mul (local.get $dy) (local.get $px))) (f64.load offset=72 (local.get $sp)))
                          (f64.add
                            (f64.mul (f64.mul (f64.load offset=80 (local.get $sp)) (f64.const 4.0)) (local.get $w))
                            (f64.mul (f64.mul (f64.mul (f64.load offset=88 (local.get $sp)) (f64.const 10.392)) (local.get $w)) (local.get $qVal))))))))))

            (local.set $valley (f64.load offset=96 (local.get $sp)))
            (local.set $hw (f64.add (f64.load offset=104 (local.get $sp)) (f64.mul (f64.sub (f64.load offset=112 (local.get $sp)) (f64.load offset=104 (local.get $sp))) (local.get $t))))
            (local.set $plateau (f64.max (f64.mul (local.get $hw) (f64.const 0.5)) (f64.const 1.0)))
            (br_if $next_seg (i32.and (f64.ge (local.get $d) (local.get $valley))
                                      (f64.ge (local.get $d) (f64.add (f64.add (local.get $hw) (local.get $plateau)) (f64.const 20.0)))))

            (local.set $bb0 (v128.load offset=120 (local.get $sp)))
            (local.set $bb1 (v128.load offset=136 (local.get $sp)))
            (local.set $sd0 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $bb0) (local.get $bb1)))
            (local.set $sd1 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $bb0) (local.get $bb1)))
            (local.set $sd (f64x2.add (local.get $sd0) (f64x2.mul (f64x2.sub (local.get $sd1) (local.get $sd0)) (f64x2.splat (local.get $t)))))
            (local.set $S (f64x2.extract_lane 0 (local.get $sd)))
            (local.set $D (f64x2.extract_lane 1 (local.get $sd)))
            (local.set $flags (i32.load offset=152 (local.get $sp)))
            (local.set $fade (f64.const 0.0))
            (if (i32.and (local.get $flags) (i32.const 8))
              (then (local.set $fade (call $ss (f64.const 0.3) (f64.const 0.55) (local.get $t))))
              (else (if (i32.and (local.get $flags) (i32.const 16))
                (then (local.set $fade (f64.sub (f64.const 1.0) (call $ss (f64.const 0.45) (f64.const 0.7) (local.get $t))))))))

            (if (f64.lt (local.get $d) (local.get $hw))
              (then
                (local.set $rVal (f64.div (local.get $d) (local.get $hw)))
                (local.set $V (f64.sub (local.get $S) (f64.mul (local.get $D) (f64.sub (f64.const 1.0) (f64.mul (local.get $rVal) (local.get $rVal)))))))
              (else
                (local.set $V (f64.add (local.get $S) (f64.mul (f64.const 0.08) (f64.sub (local.get $d) (local.get $hw)))))))

            (local.set $r0 (f64.add (local.get $hw) (f64.mul (f64.const 0.15) (f64.sub (local.get $valley) (local.get $hw)))))
            (local.set $tw
              (if (result f64) (f64.gt (local.get $valley) (local.get $r0))
                (then (call $ss (local.get $r0) (local.get $valley) (local.get $d)))
                (else (if (result f64) (f64.ge (local.get $d) (local.get $valley)) (then (f64.const 1.0)) (else (f64.const 0.0))))))
            (local.set $h
              (if (result f64) (f64.ge (local.get $tw) (f64.const 1.0))
                (then (local.get $b))
                (else (f64.add (local.get $V) (f64.mul (f64.sub (local.get $b) (local.get $V)) (local.get $tw))))))
            (if (i32.and (f64.gt (local.get $fade) (f64.const 0.0)) (f64.gt (local.get $h) (local.get $b)))
              (then (local.set $h (f64.sub (local.get $h) (f64.mul (f64.sub (local.get $h) (local.get $b)) (local.get $fade))))))

            (if (f64.gt (local.get $d) (local.get $hw))
              (then
                (local.set $x (f64.sub (local.get $d) (local.get $hw)))
                (local.set $lev
                  (f64.sub
                    (f64.sub
                      (f64.add (local.get $S) (f64.min (f64.mul (f64.const 0.8) (local.get $x)) (f64.const 0.3)))
                      (f64.mul (f64.const 0.6) (if (result f64) (f64.gt (local.get $x) (local.get $plateau)) (then (f64.sub (local.get $x) (local.get $plateau))) (else (f64.const 0.0)))))
                    (f64.mul (f64.const 100000.0) (call $ss (f64.add (local.get $plateau) (f64.const 10.0)) (f64.add (local.get $plateau) (f64.const 20.0)) (local.get $x)))))
                (if (f64.gt (local.get $fade) (f64.const 0.0))
                  (then (local.set $lev (f64.sub (local.get $lev) (f64.mul (f64.const 100000.0) (local.get $fade))))))
                (if (f64.gt (local.get $lev) (local.get $h)) (then (local.set $h (local.get $lev))))))

            (local.set $bw (f64.max (f64.mul (f64.const 0.5) (local.get $hw)) (f64.const 2.0)))
            (local.set $mPos (i32.shl (local.get $m) (i32.const 3)))
            (f64.store (i32.add (i32.const 144704) (local.get $mPos))
              (if (result f64) (f64.lt (local.get $h) (local.get $b)) (then (f64.sub (local.get $b) (local.get $h))) (else (f64.const 0.0))))
            (f64.store (i32.add (i32.const 144960) (local.get $mPos))
              (if (result f64) (f64.gt (local.get $h) (local.get $b)) (then (f64.sub (local.get $h) (local.get $b))) (else (f64.const 0.0))))
            (f64.store (i32.add (i32.const 145216) (local.get $mPos))
              (if (result f64) (f64.lt (local.get $d) (local.get $hw)) (then (f64.const 1.0))
                (else (f64.sub (f64.const 1.0) (call $ss (local.get $hw) (f64.add (local.get $hw) (local.get $bw)) (local.get $d))))))
            (local.set $m (i32.add (local.get $m) (i32.const 1)))

            (if (i32.and (local.get $wantSurf) (i32.and (f64.lt (local.get $d) (local.get $hw)) (i32.eqz (i32.and (local.get $flags) (i32.const 4)))))
              (then
                (local.set $rVal (f64.div (local.get $d) (local.get $hw)))
                (if (f64.lt (local.get $rVal) (local.get $wetScore))
                  (then
                    (local.set $wetScore (local.get $rVal))
                    (local.set $wetSp (local.get $sp))
                    (local.set $wetT (local.get $t))
                    (local.set $wetFaded (f64.ge (local.get $fade) (f64.const 0.5))))))))
          (local.set $q (i32.add (local.get $q) (i32.const 1)))
          (br $seg_lp))))

    (local.set $out (local.get $b))
    (if (i32.gt_s (local.get $m) (i32.const 0))
      (then
        (local.set $cut (f64.const 0.0))
        (local.set $raise (f64.const 0.0))
        (local.set $i (i32.const 0))
        (loop $comb
          (if (i32.lt_s (local.get $i) (local.get $m))
            (then
              (local.set $mPos (i32.shl (local.get $i) (i32.const 3)))
              (local.set $cVal (f64.load (i32.add (i32.const 144704) (local.get $mPos))))
              (if (f64.gt (local.get $cVal) (local.get $cut)) (then (local.set $cut (local.get $cVal))))
              (local.set $rVal (f64.load (i32.add (i32.const 144960) (local.get $mPos))))
              (if (f64.gt (local.get $rVal) (f64.const 0.0))
                (then
                  (local.set $j (i32.const 0))
                  (loop $dmp
                    (if (i32.lt_s (local.get $j) (local.get $m))
                      (then
                        (if (i32.ne (local.get $j) (local.get $i))
                          (then (local.set $rVal (f64.mul (local.get $rVal) (f64.sub (f64.const 1.0) (f64.load (i32.add (i32.const 145216) (i32.shl (local.get $j) (i32.const 3)))))))))
                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                        (br $dmp))))
                  (if (f64.gt (local.get $rVal) (local.get $raise)) (then (local.set $raise (local.get $rVal))))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $comb))))
        (if (i32.or (f64.gt (local.get $cut) (f64.const 0.0)) (f64.gt (local.get $raise) (f64.const 0.0)))
          (then (local.set $out (f64.add (f64.sub (local.get $b) (local.get $cut)) (local.get $raise)))))))

    (f64.store (local.get $m8) (local.get $out))
    (if (local.get $wantSurf)
      (then
        (local.set $surf (f64.const nan))
        (if (i32.and (i32.ge_s (local.get $wetSp) (i32.const 0))
                     (i32.eqz (i32.and (local.get $wetFaded) (f64.lt (local.get $out) (f64.load (i32.const 141320))))))
          (then
            (local.set $S (f64.add (f64.load offset=120 (local.get $wetSp))
              (f64.mul (f64.sub (f64.load offset=128 (local.get $wetSp)) (f64.load offset=120 (local.get $wetSp))) (local.get $wetT))))
            (if (f64.lt (local.get $out) (local.get $S)) (then (local.set $surf (local.get $S))))))
        (if (i32.and (f64.ne (local.get $surf) (local.get $surf)) (f64.lt (local.get $out) (f64.load (i32.const 141320))))
          (then (local.set $surf (f64.load (i32.const 141320)))))
        (f64.store (i32.add (i32.const 98304) (local.get $m8)) (local.get $surf)))))

  (func (export "apply_carve_center") (param $n i32)
    (local $k i32) (local $wantSurf i32)
    (local.set $wantSurf (i32.eq (i32.load (i32.const 141328)) (i32.const 5)))
    (local.set $k (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $k) (local.get $n))
        (then
          (i32.store8 (i32.add (i32.const 131072) (local.get $k)) (i32.const 0))
          (call $carve_pt (i32.shl (local.get $k) (i32.const 3)) (i32.add (i32.const 131072) (local.get $k)) (local.get $wantSurf))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $lp)))))

  (func (export "apply_carve_pairs") (param $sCount i32)
    (local $j i32) (local $k i32) (local $mP8 i32)
    (local.set $j (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $j) (local.get $sCount))
        (then
          (local.set $k (i32.load (i32.add (i32.const 133120) (i32.shl (local.get $j) (i32.const 2)))))
          (if (i32.eqz (i32.load8_u (i32.add (i32.const 131072) (local.get $k))))
            (then
              (local.set $mP8 (i32.shl (local.get $j) (i32.const 4)))
              (call $carve_pt (local.get $mP8) (i32.const 0) (i32.const 0))
              (call $carve_pt (i32.add (local.get $mP8) (i32.const 8)) (i32.const 0) (i32.const 0))))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $lp)))))
)
