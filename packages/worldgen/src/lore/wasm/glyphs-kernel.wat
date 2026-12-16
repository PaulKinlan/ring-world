;; Zero-import synchronous WAT kernel for deterministic 24-glyph builder alphabet generation
;; (`packages/worldgen/src/lore/glyphs.ts`). Replaces BigInt SplitMix64/PCG32 allocations and
;; string-keyed dedup sets with native `i64` arithmetic and bijective `i64` stroke signatures.
;;
;; Memory layout (1 linear page = 65,536 bytes):
;;   0..207      13 x (f64 x, f64 y) LATTICE_POINTS
;;   208..231    24 x u8 CONCEPT_SYMMETRY (0=vertical, 1=horizontal, 2=radial, 3=asymmetric)
;;   256..415    Candidate strokes [5 x 32 B]: (i32 kind, i32 m0..m4, i64 strokeKey)
;;   512..551    Sorted candidate strokeKeys [5 x i64]
;;   1024..4095  Output 24 glyphs [24 x 128 B]:
;;                 +0: i32 count (2..5)
;;                 +8 + k*24: (i32 kind, i32 m0, i32 m1, i32 m2, i32 m3, i32 m4) for k=0..4
;;   5120..6271  Accepted sorted glyph signature keys [24 x 48 B]:
;;                 +0: i32 count, +8 + k*8: i64 key
(module
  (memory (export "memory") 1 1)

  ;; 13 lattice pairs (f64 little-endian): 13 * 16 = 208 bytes at offset 0.
  (data (i32.const 0)
    "\9a\99\99\99\99\99\c9\3f\9a\99\99\99\99\99\c9\3f" ;; 0.2, 0.2
    "\00\00\00\00\00\00\e0\3f\9a\99\99\99\99\99\c9\3f" ;; 0.5, 0.2
    "\9a\99\99\99\99\99\e9\3f\9a\99\99\99\99\99\c9\3f" ;; 0.8, 0.2
    "\9a\99\99\99\99\99\c9\3f\00\00\00\00\00\00\e0\3f" ;; 0.2, 0.5
    "\00\00\00\00\00\00\e0\3f\00\00\00\00\00\00\e0\3f" ;; 0.5, 0.5
    "\9a\99\99\99\99\99\e9\3f\00\00\00\00\00\00\e0\3f" ;; 0.8, 0.5
    "\9a\99\99\99\99\99\c9\3f\9a\99\99\99\99\99\e9\3f" ;; 0.2, 0.8
    "\00\00\00\00\00\00\e0\3f\9a\99\99\99\99\99\e9\3f" ;; 0.5, 0.8
    "\9a\99\99\99\99\99\e9\3f\9a\99\99\99\99\99\e9\3f" ;; 0.8, 0.8
    "\66\66\66\66\66\66\d6\3f\66\66\66\66\66\66\d6\3f" ;; 0.35, 0.35
    "\cd\cc\cc\cc\cc\cc\e4\3f\66\66\66\66\66\66\d6\3f" ;; 0.65, 0.35
    "\66\66\66\66\66\66\d6\3f\cd\cc\cc\cc\cc\cc\e4\3f" ;; 0.35, 0.65
    "\cd\cc\cc\cc\cc\cc\e4\3f\cd\cc\cc\cc\cc\cc\e4\3f" ;; 0.65, 0.65
  )

  ;; CONCEPT_SYMMETRY[0..23] in LORE_CONCEPT_IDS order.
  (data (i32.const 208)
    "\01\02\00\01\02\03\03\03\00\00\00\01\02\03\02\00\01\03\00\00\02\02\03\01"
  )

  (global $pcg_state (mut i64) (i64.const 0))
  (global $pcg_inc (mut i64) (i64.const 1))
  (global $cand_count (mut i32) (i32.const 0))

  (func $mix64 (param $z i64) (result i64)
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30)))
        (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27)))
        (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $pcg_seed (param $seed i64)
    (local $seq i64)
    (local $inc i64)
    (local.set $seq
      (call $mix64 (i64.xor (local.get $seed) (i64.const 0xda942042e4dd58b5))))
    (local.set $inc
      (i64.or (i64.shl (local.get $seq) (i64.const 1)) (i64.const 1)))
    (global.set $pcg_inc (local.get $inc))
    (global.set $pcg_state
      (i64.add
        (i64.mul
          (i64.add (local.get $inc) (local.get $seed))
          (i64.const 0x5851f42d4c957f2d))
        (local.get $inc)))
  )

  (func $next_int (param $n i32) (result i32)
    (local $old i64)
    (local $xs i32)
    (local $rot i32)
    (local $u32 i32)
    (local.set $old (global.get $pcg_state))
    (global.set $pcg_state
      (i64.add
        (i64.mul (local.get $old) (i64.const 0x5851f42d4c957f2d))
        (global.get $pcg_inc)))
    (local.set $xs
      (i32.wrap_i64
        (i64.shr_u
          (i64.xor (i64.shr_u (local.get $old) (i64.const 18)) (local.get $old))
          (i64.const 27))))
    (local.set $rot (i32.wrap_i64 (i64.shr_u (local.get $old) (i64.const 59))))
    (local.set $u32 (i32.rotr (local.get $xs) (local.get $rot)))
    (i32.trunc_f64_s
      (f64.floor
        (f64.mul
          (f64.mul (f64.convert_i32_u (local.get $u32)) (f64.const 2.3283064365386963e-10))
          (f64.convert_i32_s (local.get $n)))))
  )

  (func $quant_i2 (param $v v128) (result v128)
    (local $x v128)
    (local $fl v128)
    (local.set $x (f64x2.mul (local.get $v) (f64x2.splat (f64.const 1000.0))))
    (local.set $fl (f64x2.floor (local.get $x)))
    (i32x4.trunc_sat_f64x2_s_zero
      (f64x2.add
        (local.get $fl)
        (v128.bitselect
          (f64x2.splat (f64.const 1.0))
          (f64x2.splat (f64.const 0.0))
          (f64x2.ge (f64x2.sub (local.get $x) (local.get $fl)) (f64x2.splat (f64.const 0.5))))))
  )

  (func $quant_i (param $v f64) (result i32)
    (i32x4.extract_lane 0 (call $quant_i2 (f64x2.splat (local.get $v))))
  )

  (func $hash2 (param $s i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $s) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h
      (i32.mul
        (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $x) (i32.const 0xc2b2ae3d))) (i32.const 17))
        (i32.const 0x27d4eb2f)))
    (local.set $h
      (i32.mul
        (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d))) (i32.const 17))
        (i32.const 0x27d4eb2f)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $h
      (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Checks whether stroke key exists in cand[0..cand_count-1], appends if unique and cand_count < 5.
  (func $append_unique
    (param $kind i32) (param $m0 i32) (param $m1 i32) (param $m2 i32) (param $m3 i32) (param $m4 i32) (param $key i64)
    (result i32)
    (local $i i32)
    (local $n i32)
    (local $off i32)
    (local.set $n (global.get $cand_count))
    (local.set $i (i32.const 0))
    (block $done
      (loop $chk
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (if (i64.eq (i64.load (i32.add (i32.const 280) (i32.mul (local.get $i) (i32.const 32)))) (local.get $key))
          (then (return (i32.const 0))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $chk)
      )
    )
    (if (i32.ge_u (local.get $n) (i32.const 5))
      (then (return (i32.const 0))))
    (local.set $off (i32.add (i32.const 256) (i32.mul (local.get $n) (i32.const 32))))
    (i32.store (local.get $off) (local.get $kind))
    (i32.store (i32.add (local.get $off) (i32.const 4)) (local.get $m0))
    (i32.store (i32.add (local.get $off) (i32.const 8)) (local.get $m1))
    (i32.store (i32.add (local.get $off) (i32.const 12)) (local.get $m2))
    (i32.store (i32.add (local.get $off) (i32.const 16)) (local.get $m3))
    (i32.store (i32.add (local.get $off) (i32.const 20)) (local.get $m4))
    (i64.store (i32.add (local.get $off) (i32.const 24)) (local.get $key))
    (global.set $cand_count (i32.add (local.get $n) (i32.const 1)))
    (i32.const 1)
  )

  (func $push_line (param $x1 f64) (param $y1 f64) (param $x2 f64) (param $y2 f64) (result i32)
    (local $m0 i32) (local $m1 i32) (local $m2 i32) (local $m3 i32)
    (local $q01 v128) (local $q23 v128) (local $dxy v128) (local $sq v128)
    (local $ax i32) (local $ay i32) (local $bx i32) (local $by i32)
    (local $fwd i32) (local $key i64)
    (local.set $q01 (call $quant_i2 (f64x2.replace_lane 1 (f64x2.splat (local.get $x1)) (local.get $y1))))
    (local.set $q23 (call $quant_i2 (f64x2.replace_lane 1 (f64x2.splat (local.get $x2)) (local.get $y2))))
    (local.set $m0 (i32x4.extract_lane 0 (local.get $q01)))
    (local.set $m1 (i32x4.extract_lane 1 (local.get $q01)))
    (local.set $m2 (i32x4.extract_lane 0 (local.get $q23)))
    (local.set $m3 (i32x4.extract_lane 1 (local.get $q23)))
    (local.set $dxy
      (f64x2.sub
        (f64x2.div (f64x2.convert_low_i32x4_s (local.get $q23)) (f64x2.splat (f64.const 1000.0)))
        (f64x2.div (f64x2.convert_low_i32x4_s (local.get $q01)) (f64x2.splat (f64.const 1000.0)))))
    (local.set $sq (f64x2.mul (local.get $dxy) (local.get $dxy)))
    (if (f64.lt
          (f64.sqrt (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))))
          (f64.const 0.12))
      (then (return (i32.const 0))))
    (local.set $fwd
      (i32.or
        (i32.lt_s (local.get $m0) (local.get $m2))
        (i32.and (i32.eq (local.get $m0) (local.get $m2)) (i32.le_s (local.get $m1) (local.get $m3)))))
    (if (local.get $fwd)
      (then
        (local.set $ax (local.get $m0)) (local.set $ay (local.get $m1))
        (local.set $bx (local.get $m2)) (local.set $by (local.get $m3)))
      (else
        (local.set $ax (local.get $m2)) (local.set $ay (local.get $m3))
        (local.set $bx (local.get $m0)) (local.set $by (local.get $m1))))
    (local.set $key
      (i64.or
        (i64.or
          (i64.shl (i64.extend_i32_u (local.get $ax)) (i64.const 30))
          (i64.shl (i64.extend_i32_u (local.get $ay)) (i64.const 20)))
        (i64.or
          (i64.shl (i64.extend_i32_u (local.get $bx)) (i64.const 10))
          (i64.extend_i32_u (local.get $by)))))
    (call $append_unique (i32.const 0) (local.get $m0) (local.get $m1) (local.get $m2) (local.get $m3) (i32.const 0) (local.get $key))
  )

  (func $push_arc (param $cx f64) (param $cy f64) (param $r f64) (param $sr f64) (param $er f64) (result i32)
    (local $m0 i32) (local $m1 i32) (local $m2 i32) (local $m3 i32) (local $m4 i32)
    (local $key i64)
    (local $q01 v128) (local $q23 v128)
    (local.set $q01 (call $quant_i2 (f64x2.replace_lane 1 (f64x2.splat (local.get $cx)) (local.get $cy))))
    (local.set $q23 (call $quant_i2 (f64x2.replace_lane 1 (f64x2.splat (local.get $r)) (local.get $sr))))
    (local.set $m0 (i32x4.extract_lane 0 (local.get $q01)))
    (local.set $m1 (i32x4.extract_lane 1 (local.get $q01)))
    (local.set $m2 (i32x4.extract_lane 0 (local.get $q23)))
    (local.set $m3 (i32x4.extract_lane 1 (local.get $q23)))
    (local.set $m4 (call $quant_i (local.get $er)))
    (local.set $key
      (i64.or
        (i64.const 0x0400000000000000) ;; tag = 1 << 58
        (i64.or
          (i64.or
            (i64.shl (i64.extend_i32_u (local.get $m0)) (i64.const 48))
            (i64.shl (i64.extend_i32_u (local.get $m1)) (i64.const 38)))
          (i64.or
            (i64.shl (i64.extend_i32_u (local.get $m2)) (i64.const 28))
            (i64.or
              (i64.shl (i64.extend_i32_u (local.get $m3)) (i64.const 14))
              (i64.extend_i32_u (local.get $m4)))))))
    (call $append_unique (i32.const 1) (local.get $m0) (local.get $m1) (local.get $m2) (local.get $m3) (local.get $m4) (local.get $key))
  )

  (func $push_dot (param $cx f64) (param $cy f64) (param $r f64) (result i32)
    (local $m0 i32) (local $m1 i32) (local $m2 i32)
    (local $key i64)
    (local $q01 v128)
    (local.set $q01 (call $quant_i2 (f64x2.replace_lane 1 (f64x2.splat (local.get $cx)) (local.get $cy))))
    (local.set $m0 (i32x4.extract_lane 0 (local.get $q01)))
    (local.set $m1 (i32x4.extract_lane 1 (local.get $q01)))
    (local.set $m2 (call $quant_i (local.get $r)))
    (local.set $key
      (i64.or
        (i64.const 0x0800000000000000) ;; tag = 2 << 58
        (i64.or
          (i64.shl (i64.extend_i32_u (local.get $m0)) (i64.const 20))
          (i64.or
            (i64.shl (i64.extend_i32_u (local.get $m1)) (i64.const 10))
            (i64.extend_i32_u (local.get $m2))))))
    (call $append_unique (i32.const 2) (local.get $m0) (local.get $m1) (local.get $m2) (i32.const 0) (i32.const 0) (local.get $key))
  )

  (func $synthesize (param $style i32) (param $sym i32)
    (local $target i32)
    (local $guard i32)
    (local $roll i32)
    (local $i1 i32) (local $i2 i32)
    (local $x1 f64) (local $y1 f64) (local $x2 f64) (local $y2 f64)
    (local $r f64) (local $sr f64) (local $sp f64)
    (local $k i32) (local $off f64)
    (local $pi f64)
    (local.set $pi (f64.const 3.141592653589793))
    (global.set $cand_count (i32.const 0))

    (if (i32.ne (call $next_int (i32.const 4)) (i32.const 0))
      (then
        (if (i32.eq (local.get $style) (i32.const 1))
          (then
            (if (i32.eq (call $next_int (i32.const 2)) (i32.const 0))
              (then (drop (call $push_line (f64.const 0.2) (f64.const 0.5) (f64.const 0.5) (f64.const 0.2))))
              (else (drop (call $push_line (f64.const 0.5) (f64.const 0.2) (f64.const 0.8) (f64.const 0.5)))))
          )
          (else
            (if (i32.eq (local.get $style) (i32.const 2))
              (then
                (if (i32.eq (call $next_int (i32.const 2)) (i32.const 0))
                  (then (drop (call $push_line (f64.const 0.14) (f64.const 0.78) (f64.const 0.62) (f64.const 0.78))))
                  (else (drop (call $push_line (f64.const 0.38) (f64.const 0.22) (f64.const 0.86) (f64.const 0.22)))))
              )
              (else
                (if (i32.eq (local.get $style) (i32.const 3))
                  (then
                    (local.set $sr (f64.mul (f64.convert_i32_s (call $next_int (i32.const 4))) (f64.mul (local.get $pi) (f64.const 0.5))))
                    (drop (call $push_arc (f64.const 0.5) (f64.const 0.5) (f64.const 0.34) (local.get $sr) (f64.add (local.get $sr) (f64.mul (local.get $pi) (f64.const 0.85)))))
                  )
                  (else
                    (if (i32.eq (call $next_int (i32.const 2)) (i32.const 0))
                      (then (drop (call $push_line (f64.add (f64.const 0.14) (f64.const 0.06)) (f64.const 0.14) (f64.add (f64.const 0.14) (f64.const 0.06)) (f64.const 0.86))))
                      (else (drop (call $push_line (f64.const 0.14) (f64.sub (f64.const 0.86) (f64.const 0.04)) (f64.const 0.86) (f64.sub (f64.const 0.86) (f64.const 0.04))))))
                  )
                )
              )
            )
          )
        )
      )
    )

    (local.set $target (i32.add (i32.const 2) (call $next_int (i32.const 4))))
    (local.set $guard (i32.const 0))
    (block $main_done
      (loop $main_lp
        (br_if $main_done
          (i32.or
            (i32.ge_s (local.get $guard) (i32.const 24))
            (i32.ge_s (global.get $cand_count) (local.get $target))))
        (local.set $guard (i32.add (local.get $guard) (i32.const 1)))
        (local.set $roll (call $next_int (i32.const 10)))

        (if (i32.and (i32.lt_s (local.get $roll) (i32.const 2)) (i32.eq (local.get $style) (i32.const 3)))
          (then
            (local.set $r (f64.add (f64.const 0.14) (f64.mul (f64.convert_i32_s (call $next_int (i32.const 3))) (f64.const 0.08))))
            (local.set $sr (f64.mul (f64.convert_i32_s (call $next_int (i32.const 4))) (f64.mul (local.get $pi) (f64.const 0.5))))
            (local.set $sp (f64.mul (local.get $pi) (f64.add (f64.const 0.65) (f64.mul (f64.convert_i32_s (call $next_int (i32.const 3))) (f64.const 0.35)))))
            (drop (call $push_arc (f64.const 0.5) (f64.const 0.5) (local.get $r) (local.get $sr) (f64.add (local.get $sr) (local.get $sp))))
            (br $main_lp)
          )
        )

        (if (i32.eq (local.get $roll) (i32.const 9))
          (then
            (local.set $i1 (call $next_int (i32.const 13)))
            (local.set $i2 (i32.shl (local.get $i1) (i32.const 4)))
            (drop (call $push_dot (f64.load (local.get $i2)) (f64.load (i32.add (local.get $i2) (i32.const 8))) (f64.const 0.045)))
            (br $main_lp)
          )
        )

        (local.set $i1 (call $next_int (i32.const 13)))
        (local.set $i2
          (i32.rem_u
            (i32.add (i32.add (local.get $i1) (i32.const 1)) (call $next_int (i32.const 12)))
            (i32.const 13)))
        (local.set $x1 (f64.load (i32.shl (local.get $i1) (i32.const 4))))
        (local.set $y1 (f64.load (i32.add (i32.shl (local.get $i1) (i32.const 4)) (i32.const 8))))
        (local.set $x2 (f64.load (i32.shl (local.get $i2) (i32.const 4))))
        (local.set $y2 (f64.load (i32.add (i32.shl (local.get $i2) (i32.const 4)) (i32.const 8))))
        (br_if $main_lp (i32.eqz (call $push_line (local.get $x1) (local.get $y1) (local.get $x2) (local.get $y2))))

        (if (i32.lt_s (global.get $cand_count) (local.get $target))
          (then
            (if (i32.and (i32.eq (local.get $sym) (i32.const 0)) (i32.ne (call $quant_i (f64.add (local.get $x1) (local.get $x2))) (i32.const 1000)))
              (then
                (drop (call $push_line
                  (f64.sub (f64.const 1.0) (local.get $x1)) (local.get $y1)
                  (f64.sub (f64.const 1.0) (local.get $x2)) (local.get $y2)))
              )
              (else
                (if (i32.and (i32.eq (local.get $sym) (i32.const 1)) (i32.ne (call $quant_i (f64.add (local.get $y1) (local.get $y2))) (i32.const 1000)))
                  (then
                    (drop (call $push_line
                      (local.get $x1) (f64.sub (f64.const 1.0) (local.get $y1))
                      (local.get $x2) (f64.sub (f64.const 1.0) (local.get $y2))))
                  )
                )
              )
            )
          )
        )
        (br $main_lp)
      )
    )

    ;; Fallback guarantee: >= 2 distinct strokes.
    (local.set $k (i32.const 0))
    (block $fb_done
      (loop $fb_lp
        (br_if $fb_done
          (i32.or (i32.ge_s (global.get $cand_count) (i32.const 2)) (i32.ge_s (local.get $k) (i32.const 6))))
        (local.set $off (f64.add (f64.const 0.18) (f64.mul (f64.convert_i32_s (local.get $k)) (f64.const 0.1))))
        (drop (call $push_line (local.get $off) (f64.const 0.22) (f64.sub (f64.const 1.0) (local.get $off)) (f64.const 0.78)))
        (if (i32.lt_s (global.get $cand_count) (i32.const 2))
          (then
            (local.set $i1 (call $hash2 (local.get $k) (global.get $cand_count) (i32.const 91)))
            (local.set $y1
              (f64.div
                (f64.convert_i32_s
                  (call $quant_i
                    (f64.add
                      (f64.const 0.2)
                      (f64.mul
                        (f64.mul (f64.convert_i32_u (local.get $i1)) (f64.const 2.3283064365386963e-10))
                        (f64.const 0.6)))))
                (f64.const 1000.0)))
            (drop (call $push_dot (f64.const 0.5) (local.get $y1) (f64.const 0.045)))
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $fb_lp)
      )
    )
  )

  ;; Sorts cand strokeKeys into 512.. and returns 1 if identical sorted key sequence exists in accepted[0..prev_count-1].
  (func $sort_and_check_dup (param $prev_count i32) (result i32)
    (local $n i32) (local $i i32) (local $j i32)
    (local $tmp i64) (local $g i32) (local $base i32) (local $match i32)
    (local.set $n (global.get $cand_count))
    (local.set $i (i32.const 0))
    (block $copy_done
      (loop $copy_lp
        (br_if $copy_done (i32.ge_s (local.get $i) (local.get $n)))
        (i64.store
          (i32.add (i32.const 512) (i32.shl (local.get $i) (i32.const 3)))
          (i64.load (i32.add (i32.const 280) (i32.mul (local.get $i) (i32.const 32)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $copy_lp)
      )
    )
    ;; Insertion sort 512[0..n-1].
    (local.set $i (i32.const 1))
    (block $sort_done
      (loop $sort_outer
        (br_if $sort_done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $tmp (i64.load (i32.add (i32.const 512) (i32.shl (local.get $i) (i32.const 3)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $in_done
          (loop $sort_inner
            (br_if $in_done (i32.lt_s (local.get $j) (i32.const 0)))
            (br_if $in_done
              (i64.le_u
                (i64.load (i32.add (i32.const 512) (i32.shl (local.get $j) (i32.const 3))))
                (local.get $tmp)))
            (i64.store
              (i32.add (i32.const 512) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 3)))
              (i64.load (i32.add (i32.const 512) (i32.shl (local.get $j) (i32.const 3)))))
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $sort_inner)
          )
        )
        (i64.store
          (i32.add (i32.const 512) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 3)))
          (local.get $tmp))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sort_outer)
      )
    )

    ;; Scan previously accepted signatures 5120 + g*48.
    (local.set $g (i32.const 0))
    (block $scan_done
      (loop $scan_lp
        (br_if $scan_done (i32.ge_s (local.get $g) (local.get $prev_count)))
        (local.set $base (i32.add (i32.const 5120) (i32.mul (local.get $g) (i32.const 48))))
        (if (i32.eq (i32.load (local.get $base)) (local.get $n))
          (then
            (local.set $match (i32.const 1))
            (local.set $i (i32.const 0))
            (block $cmp_done
              (loop $cmp2_lp
                (br_if $cmp_done (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $n)))
                (if (i32.eqz
                      (i64x2.all_true
                        (i64x2.eq
                          (v128.load (i32.add (local.get $base) (i32.add (i32.const 8) (i32.shl (local.get $i) (i32.const 3)))))
                          (v128.load (i32.add (i32.const 512) (i32.shl (local.get $i) (i32.const 3)))))))
                  (then
                    (local.set $match (i32.const 0))
                    (br $cmp_done)))
                (local.set $i (i32.add (local.get $i) (i32.const 2)))
                (br $cmp2_lp)
              )
            )
            (if (i32.and (local.get $match) (i32.lt_s (local.get $i) (local.get $n)))
              (then
                (if (i64.ne
                      (i64.load (i32.add (local.get $base) (i32.add (i32.const 8) (i32.shl (local.get $i) (i32.const 3)))))
                      (i64.load (i32.add (i32.const 512) (i32.shl (local.get $i) (i32.const 3)))))
                  (then (local.set $match (i32.const 0))))))
            (if (local.get $match) (then (return (i32.const 1))))
          )
        )
        (local.set $g (i32.add (local.get $g) (i32.const 1)))
        (br $scan_lp)
      )
    )
    (i32.const 0)
  )

  ;; Commits candidate strokes to out[c] (1024 + c*128) and sorted keys to accepted[c] (5120 + c*48).
  (func $commit_glyph (param $c i32)
    (local $n i32) (local $k i32)
    (local $outBase i32) (local $accBase i32)
    (local $src i32) (local $dst i32)
    (local.set $n (global.get $cand_count))
    (local.set $outBase (i32.add (i32.const 1024) (i32.mul (local.get $c) (i32.const 128))))
    (local.set $accBase (i32.add (i32.const 5120) (i32.mul (local.get $c) (i32.const 48))))
    (i32.store (local.get $outBase) (local.get $n))
    (i32.store (local.get $accBase) (local.get $n))
    (local.set $k (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $k) (local.get $n)))
        (local.set $src (i32.add (i32.const 256) (i32.mul (local.get $k) (i32.const 32))))
        (local.set $dst (i32.add (local.get $outBase) (i32.add (i32.const 8) (i32.mul (local.get $k) (i32.const 24)))))
        (v128.store (local.get $dst) (v128.load (local.get $src)))
        (i64.store (i32.add (local.get $dst) (i32.const 16)) (i64.load (i32.add (local.get $src) (i32.const 16))))
        (i64.store
          (i32.add (local.get $accBase) (i32.add (i32.const 8) (i32.shl (local.get $k) (i32.const 3))))
          (i64.load (i32.add (i32.const 512) (i32.shl (local.get $k) (i32.const 3)))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)
      )
    )
  )

  ;; Generates all 24 concepts into linear memory [1024..4095].
  (func (export "generateCultureGlyphs") (param $cultureSeed i32) (param $style i32)
    (local $i i32)
    (local $attempt i32)
    (local $sym i32)
    (local $seedBase i64)
    (local $seed i64)
    (local.set $seedBase (i64.extend_i32_u (local.get $cultureSeed)))
    (local.set $i (i32.const 0))
    (block $concepts_done
      (loop $concept_lp
        (br_if $concepts_done (i32.ge_s (local.get $i) (i32.const 24)))
        (local.set $sym (i32.load8_u (i32.add (i32.const 208) (local.get $i))))
        (local.set $attempt (i32.const 0))
        (block $attempt_done
          (loop $attempt_lp
            (local.set $seed
              (i64.xor
                (i64.xor
                  (local.get $seedBase)
                  (i64.shl (i64.extend_i32_u (i32.add (local.get $i) (i32.const 1))) (i64.const 16)))
                (i64.extend_i32_s (i32.mul (local.get $attempt) (i32.const 977)))))
            (call $pcg_seed (local.get $seed))
            (call $synthesize (local.get $style) (local.get $sym))
            (if (i32.or
                  (i32.eqz (call $sort_and_check_dup (local.get $i)))
                  (i32.ge_s (local.get $attempt) (i32.const 32)))
              (then
                (call $commit_glyph (local.get $i))
                (br $attempt_done)))
            (local.set $attempt (i32.add (local.get $attempt) (i32.const 1)))
            (br $attempt_lp)
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $concept_lp)
      )
    )
  )
)
