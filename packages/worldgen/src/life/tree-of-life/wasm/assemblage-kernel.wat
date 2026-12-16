;; Hand-written WAT kernel 3/3 for @arcward/worldgen tree-of-life (#1456):
;; string FNV-1a/64 element-key hashing + province assemblage seed & fit scoring.
;; Strictly <= 4,096 bytes with zero external imports for synchronous compilation.

(module
  (memory (export "mem") 1 1)

  (global $pcg_s (mut i64) (i64.const 0))
  (global $pcg_inc (mut i64) (i64.const 1))

  (func $mix64 (param $z i64) (result i64)
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $fnv1a64 (param $ptr i32) (param $len i32) (result i64)
    (local $h i64) (local $end i32)
    (local.set $h (i64.const 0xcbf29ce484222325))
    (local.set $end (i32.add (local.get $ptr) (local.get $len)))
    (loop $L
      (if (i32.lt_u (local.get $ptr) (local.get $end))
        (then
          (local.set $h (i64.mul (i64.xor (local.get $h) (i64.load8_u (local.get $ptr))) (i64.const 0x00000100000001b3)))
          (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
          (br $L))))
    (local.get $h)
  )

  (func $derive_key (param $seed i64) (param $key i64) (result i64)
    (call $mix64 (i64.add (i64.add (local.get $seed) (i64.const 0x9e3779b97f4a7c15)) (local.get $key)))
  )

  (func $derive_int (param $seed i64) (param $val i64) (result i64)
    (call $derive_key (local.get $seed) (call $mix64 (i64.xor (local.get $val) (i64.const 0x243f6a8885a308d3))))
  )

  (func $pcg_step
    (global.set $pcg_s (i64.add (i64.mul (global.get $pcg_s) (i64.const 0x5851f42d4c957f2d)) (global.get $pcg_inc)))
  )

  (func $pcg_seed (param $seed i64)
    (local $inc i64)
    (local.set $inc (i64.or (i64.shl (call $mix64 (i64.xor (local.get $seed) (i64.const 0xda942042e4dd58b5))) (i64.const 1)) (i64.const 1)))
    (global.set $pcg_inc (local.get $inc))
    (global.set $pcg_s (i64.add (local.get $inc) (local.get $seed)))
    (call $pcg_step)
  )

  (func $pcg_u32 (result i32)
    (local $old i64) (local $xs i32)
    (local.set $old (global.get $pcg_s))
    (call $pcg_step)
    (local.set $xs (i32.wrap_i64 (i64.shr_u (i64.xor (i64.shr_u (local.get $old) (i64.const 18)) (local.get $old)) (i64.const 27))))
    (i32.rotr (local.get $xs) (i32.wrap_i64 (i64.shr_u (local.get $old) (i64.const 59))))
  )

  ;; Memory layout inside 1 page (65,536 B):
  ;;   0x0000: out/asm seed (i64)
  ;;   0x0008: bioSeed (i64)
  ;;   0x0010: key("assemblage") (i64)
  ;;   0x0100..0x1FFF: string bytes scratch
  ;;   0x2000..0x27FF: spKeyLo (u32[512])
  ;;   0x2800..0x2FFF: spKeyHi (u32[512])
  ;;   0x3000..0x3FFF: baseFit (f64[512])
  ;;   0x4000..0x4FFF: outFit (f64[512])
  (func (export "elemKeyStr") (param $ptr i32) (param $len i32) (param $outPtr i32)
    (i64.store (local.get $outPtr)
      (call $mix64 (i64.xor (call $fnv1a64 (local.get $ptr) (local.get $len)) (i64.const 0x13198a2e03707344))))
  )

  (func (export "deriveAssemblageSeed") (param $seedHi i32) (param $seedLo i32) (param $stylePtr i32) (param $styleLen i32)
    (local $s i64) (local $k i64)
    (local.set $s (call $derive_key (i64.load (i32.const 0x0008)) (i64.load (i32.const 0x0010))))
    (local.set $k (call $mix64 (i64.xor (call $fnv1a64 (local.get $stylePtr) (local.get $styleLen)) (i64.const 0x13198a2e03707344))))
    (local.set $s (call $derive_key (local.get $s) (local.get $k)))
    (local.set $s (call $derive_int (local.get $s) (i64.extend_i32_u (local.get $seedHi))))
    (local.set $s (call $derive_int (local.get $s) (i64.extend_i32_u (local.get $seedLo))))
    (i64.store (i32.const 0x0000) (local.get $s))
  )

  (func $next_fit_u32 (param $asmSeed i64) (param $off4 i32) (result i32)
    (call $pcg_seed
      (call $derive_key (local.get $asmSeed)
        (i64.or (i64.shl (i64.load32_u (i32.add (i32.const 0x2800) (local.get $off4))) (i64.const 32))
                (i64.load32_u (i32.add (i32.const 0x2000) (local.get $off4))))))
    (call $pcg_u32)
  )

  (func (export "evalAssemblageFits") (param $n i32)
    (local $asmSeed i64) (local $i i32) (local $off4 i32) (local $off8 i32) (local $fit f64)
    (local $cScale v128) (local $cAmp v128) (local $cMinFit v128) (local $uvec v128) (local $fit2 v128)
    (local.set $asmSeed (i64.load (i32.const 0x0000)))
    (local.set $cScale (f64x2.splat (f64.const 0x1p-32)))
    (local.set $cAmp (f64x2.splat (f64.const 0.14)))
    (local.set $cMinFit (f64x2.splat (f64.const 0.01)))
    (local.set $i (i32.const 0))
    (loop $L2
      (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $n))
        (then
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $uvec
            (i32x4.replace_lane 1
              (i32x4.splat (call $next_fit_u32 (local.get $asmSeed) (local.get $off4)))
              (call $next_fit_u32 (local.get $asmSeed) (i32.add (local.get $off4) (i32.const 4)))))
          (local.set $fit2
            (f64x2.add
              (v128.load (i32.add (i32.const 0x3000) (local.get $off8)))
              (f64x2.mul (local.get $cAmp) (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $uvec)) (local.get $cScale)))))
          (v128.store (i32.add (i32.const 0x4000) (local.get $off8))
            (v128.bitselect (local.get $fit2) (local.get $cMinFit) (f64x2.gt (local.get $fit2) (local.get $cMinFit))))
          (local.set $i (i32.add (local.get $i) (i32.const 2)))
          (br $L2))))
    (if (i32.lt_s (local.get $i) (local.get $n))
      (then
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $fit
          (f64.add (f64.load (i32.add (i32.const 0x3000) (local.get $off8)))
            (f64.mul (f64.const 0.14) (f64.mul (f64.convert_i32_u (call $next_fit_u32 (local.get $asmSeed) (local.get $off4))) (f64.const 0x1p-32)))))
        (f64.store (i32.add (i32.const 0x4000) (local.get $off8))
          (select (local.get $fit) (f64.const 0.01) (f64.gt (local.get $fit) (f64.const 0.01))))))
  )
)
