;; Hand-written WAT kernel 2/2 for @arcward/worldgen tree-of-life (#1456):
;; batched species derivation (`deriveSpecies`) matching species.ts bit-for-bit.
;; Strictly <= 4,096 bytes with zero external imports for synchronous compilation.

(module
  (memory (export "mem") 2 2)

  (global $pcg_s (mut i64) (i64.const 0))
  (global $pcg_inc (mut i64) (i64.const 1))

  (func $mix64 (param $z i64) (result i64)
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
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

  (func $pcg_f64 (result f64)
    (f64.mul (f64.convert_i32_u (call $pcg_u32)) (f64.const 0x1p-32))
  )

  (func $pcg_range (param $lo f64) (param $hi f64) (result f64)
    (f64.add (local.get $lo) (f64.mul (f64.sub (local.get $hi) (local.get $lo)) (call $pcg_f64)))
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x)
  )

  (func $clamp_i (param $x i32) (param $lo i32) (param $hi i32) (result i32)
    (if (i32.lt_s (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (if (i32.gt_s (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x)
  )

  (func $lerp (param $a f64) (param $b f64) (param $t f64) (result f64)
    (local $d f64)
    (local.set $d (f64.sub (local.get $b) (local.get $a)))
    (if (f64.ne (f64.sub (local.get $d) (local.get $d)) (f64.const 0.0))
      (then (return (f64.add (f64.mul (f64.sub (f64.const 1.0) (local.get $t)) (local.get $a)) (f64.mul (local.get $t) (local.get $b))))))
    (if (result f64) (f64.lt (local.get $t) (f64.const 0.5))
      (then (f64.add (local.get $a) (f64.mul (local.get $d) (local.get $t))))
      (else (f64.sub (local.get $b) (f64.mul (local.get $d) (f64.sub (f64.const 1.0) (local.get $t))))))
  )

  (func $clamp2 (param $x v128) (param $lo v128) (param $hi v128) (result v128)
    (v128.bitselect (local.get $lo)
      (v128.bitselect (local.get $hi) (local.get $x) (f64x2.gt (local.get $x) (local.get $hi)))
      (f64x2.lt (local.get $x) (local.get $lo)))
  )

  (func $lerp2 (param $a v128) (param $b v128) (param $t f64) (result v128)
    (local $d v128) (local $t2 v128) (local $resFin v128) (local $resInf v128)
    (local.set $d (f64x2.sub (local.get $b) (local.get $a)))
    (local.set $t2 (f64x2.splat (local.get $t)))
    (local.set $resInf
      (f64x2.add
        (f64x2.mul (f64x2.splat (f64.sub (f64.const 1.0) (local.get $t))) (local.get $a))
        (f64x2.mul (local.get $t2) (local.get $b))))
    (local.set $resFin
      (if (result v128) (f64.lt (local.get $t) (f64.const 0.5))
        (then (f64x2.add (local.get $a) (f64x2.mul (local.get $d) (local.get $t2))))
        (else (f64x2.sub (local.get $b) (f64x2.mul (local.get $d) (f64x2.splat (f64.sub (f64.const 1.0) (local.get $t))))))))
    (v128.bitselect (local.get $resFin) (local.get $resInf)
      (f64x2.eq (f64x2.sub (local.get $d) (local.get $d)) (f64x2.splat (f64.const 0.0))))
  )

  (func $round_pos (param $x f64) (result i32)
    (local $fl f64)
    (local.set $fl (f64.floor (local.get $x)))
    (i32.trunc_f64_s
      (if (result f64) (f64.ge (f64.sub (local.get $x) (local.get $fl)) (f64.const 0.5))
        (then (f64.add (local.get $fl) (f64.const 1.0)))
        (else (local.get $fl))))
  )

  (func $jitter_rgb (param $dst i32) (param $r f64) (param $g f64) (param $b f64) (param $spread f64) (param $minV f64) (param $maxV f64)
    (local $neg f64)
    (local.set $neg (f64.neg (local.get $spread)))
    (f64.store (local.get $dst) (call $clamp (f64.add (local.get $r) (call $pcg_range (local.get $neg) (local.get $spread))) (local.get $minV) (local.get $maxV)))
    (f64.store offset=8 (local.get $dst) (call $clamp (f64.add (local.get $g) (call $pcg_range (local.get $neg) (local.get $spread))) (local.get $minV) (local.get $maxV)))
    (f64.store offset=16 (local.get $dst) (call $clamp (f64.add (local.get $b) (call $pcg_range (local.get $neg) (local.get $spread))) (local.get $minV) (local.get $maxV)))
  )

  (func $mix_rgb (param $dst i32) (param $aPtr i32) (param $bPtr i32) (param $t f64)
    (v128.store (local.get $dst)
      (call $clamp2 (call $lerp2 (v128.load (local.get $aPtr)) (v128.load (local.get $bPtr)) (local.get $t))
        (v128.const f64x2 0.02 0.02) (v128.const f64x2 0.96 0.96)))
    (f64.store offset=16 (local.get $dst) (call $clamp (call $lerp (f64.load offset=16 (local.get $aPtr)) (f64.load offset=16 (local.get $bPtr)) (local.get $t)) (f64.const 0.02) (f64.const 0.96)))
  )

  (func (export "evalSpeciesBatch") (param $reqCount i32)
    (local $strangeness f64) (local $heightScale f64) (local $aquatic f64) (local $diversity f64)
    (local $spRootKey i64)
    (local $i i32) (local $req i32) (local $lin i32) (local $st i32) (local $out i32)
    (local $var i32) (local $hasSt i32)
    (local $seed i64) (local $kingdom i32) (local $habitat i32) (local $role i32)
    (local $rug f64) (local $moist f64) (local $temp f64) (local $mut f64)
    (local $wa f64) (local $mask i32) (local $isTerr i32) (local $isTree i32)
    (local $amp f64) (local $altMin i32) (local $altMax i32) (local $hardy f64)
    (local $lo f64) (local $hi f64) (local $angSpr f64) (local $angLo f64) (local $angHi f64)
    (local $bMin i32) (local $bMax i32) (local $dens i32)

    (local.set $strangeness (call $clamp (f64.load (i32.const 0x0058)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $heightScale (f64.load (i32.const 0x0060)))
    (local.set $aquatic (call $clamp (f64.load (i32.const 0x0068)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $diversity (call $clamp (f64.load (i32.const 0x0070)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $spRootKey (i64.load (i32.const 0x00a0)))

    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $reqCount))
        (then
          (local.set $req (i32.add (i32.const 0x4000) (i32.shl (local.get $i) (i32.const 4))))
          (local.set $lin (i32.add (i32.const 0x0400) (i32.shl (i32.load (local.get $req)) (i32.const 8))))
          (local.set $var (i32.load offset=4 (local.get $req)))
          (local.set $st (i32.add (i32.const 0x3000) (i32.shl (i32.load offset=8 (local.get $req)) (i32.const 6))))
          (local.set $out (i32.add (i32.const 0x4800) (i32.shl (local.get $i) (i32.const 9))))

          (local.set $seed (call $derive_key (i64.load (local.get $lin)) (local.get $spRootKey)))
          (local.set $seed (call $derive_int (local.get $seed) (i64.extend_i32_s (local.get $var))))
          (local.set $seed (call $derive_key (local.get $seed) (i64.load (local.get $st))))
          (i64.store (local.get $out) (local.get $seed))
          (call $pcg_seed (local.get $seed))
          (i32.store offset=8 (local.get $out) (call $pcg_u32))

          (local.set $kingdom (i32.load offset=20 (local.get $lin)))
          (local.set $habitat (i32.load offset=24 (local.get $lin)))
          (if (i32.eq (local.get $kingdom) (i32.const 0))
            (then
              (local.set $role (i32.const 0))
              (if (i32.ge_s (local.get $var) (i32.const 2))
                (then
                  (if (f64.lt (call $pcg_f64) (f64.const 0.25))
                    (then (local.set $role (i32.const 6)))))))
          (else (if (i32.eq (local.get $kingdom) (i32.const 2))
            (then
              (local.set $bMin (i32.rem_s (i32.add (i32.load offset=12 (local.get $req)) (local.get $var)) (i32.const 4)))
              (local.set $role
                (if (result i32) (i32.eq (local.get $bMin) (i32.const 0)) (then (i32.const 7))
                (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 1)) (then (i32.const 0))
                (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 2)) (then (i32.const 5)) (else (i32.const 1)))))))))
          (else
            (local.set $bMax (i32.trunc_f64_s (f64.floor (f64.mul (call $pcg_f64) (f64.const 2.0)))))
            (local.set $bMin (i32.add (i32.add (i32.load offset=12 (local.get $req)) (local.get $var)) (local.get $bMax)))
            (if (i32.eq (local.get $habitat) (i32.const 0))
              (then
                (local.set $bMin (i32.rem_s (local.get $bMin) (i32.const 5)))
                (local.set $role
                  (if (result i32) (i32.eq (local.get $bMin) (i32.const 0)) (then (i32.const 7))
                  (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 1)) (then (i32.const 1))
                  (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 2)) (then (i32.const 3))
                  (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 3)) (then (i32.const 4)) (else (i32.const 6)))))))))))
            (else (if (i32.eq (local.get $habitat) (i32.const 2))
              (then
                (local.set $bMin (i32.rem_s (local.get $bMin) (i32.const 4)))
                (local.set $role
                  (if (result i32) (i32.eq (local.get $bMin) (i32.const 0)) (then (i32.const 5))
                  (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 1)) (then (i32.const 3))
                  (else (if (result i32) (i32.eq (local.get $bMin) (i32.const 2)) (then (i32.const 4)) (else (i32.const 1)))))))))
            (else (local.set $role (i32.add (i32.const 1) (i32.rem_s (local.get $bMin) (i32.const 6))))))))))))
          (i32.store offset=12 (local.get $out) (local.get $role))

          (local.set $hasSt (i32.load offset=8 (local.get $st)))
          (local.set $rug
            (if (result f64) (local.get $hasSt) (then (f64.load offset=16 (local.get $st)))
              (else (call $clamp
                (if (result f64) (i32.eq (local.get $habitat) (i32.const 3))
                  (then (call $pcg_range (f64.const 0.65) (f64.const 0.95)))
                  (else (call $pcg_range (f64.const 0.1) (f64.const 0.65))))
                (f64.const 0.0) (f64.const 1.0)))))
          (local.set $moist
            (call $clamp (f64.sub (f64.add (call $lerp (f64.const 0.22) (f64.const 0.88) (local.get $aquatic)) (call $pcg_range (f64.const -0.22) (f64.const 0.22))) (f64.mul (local.get $rug) (f64.const 0.14))) (f64.const 0.05) (f64.const 0.98)))
          (local.set $temp
            (call $clamp (f64.sub (call $pcg_range (f64.const 0.18) (f64.const 0.88)) (f64.mul (local.get $rug) (f64.const 0.18))) (f64.const 0.05) (f64.const 0.98)))
          (f64.store offset=128 (local.get $out) (local.get $temp))
          (f64.store offset=136 (local.get $out) (local.get $moist))
          (f64.store offset=144 (local.get $out) (local.get $rug))

          (local.set $mut (call $lerp (f64.const 0.015) (f64.const 0.055) (local.get $strangeness)))
          (call $jitter_rgb (i32.add (local.get $out) (i32.const 64))
            (f64.load offset=72 (local.get $lin)) (f64.load offset=80 (local.get $lin)) (f64.load offset=88 (local.get $lin)) (local.get $mut) (f64.const 0.02) (f64.const 0.96))
          (v128.store offset=64 (local.get $out)
            (call $clamp2
              (f64x2.add (v128.load offset=64 (local.get $out)) (f64x2.mul (v128.load offset=32 (local.get $st)) (f64x2.splat (f64.const 0.18))))
              (v128.const f64x2 0.02 0.02) (v128.const f64x2 0.96 0.96)))
          (f64.store offset=80 (local.get $out) (call $clamp (f64.add (f64.load offset=80 (local.get $out)) (f64.mul (f64.load offset=48 (local.get $st)) (f64.const 0.18))) (f64.const 0.02) (f64.const 0.96)))

          (call $jitter_rgb (i32.add (local.get $out) (i32.const 88))
            (f64.load offset=96 (local.get $lin)) (f64.load offset=104 (local.get $lin)) (f64.load offset=112 (local.get $lin)) (local.get $mut) (f64.const 0.02) (f64.const 0.96))
          (v128.store offset=88 (local.get $out)
            (call $clamp2
              (f64x2.add (v128.load offset=88 (local.get $out)) (f64x2.mul (v128.load offset=32 (local.get $st)) (f64x2.splat (f64.const 0.18))))
              (v128.const f64x2 0.02 0.02) (v128.const f64x2 0.96 0.96)))
          (f64.store offset=104 (local.get $out) (call $clamp (f64.add (f64.load offset=104 (local.get $out)) (f64.mul (f64.load offset=48 (local.get $st)) (f64.const 0.18))) (f64.const 0.02) (f64.const 0.96)))

          (local.set $isTerr
            (i32.and (i32.and (i32.eq (local.get $kingdom) (i32.const 0)) (i32.load offset=44 (local.get $lin)))
              (i32.and (i32.eq (local.get $role) (i32.const 0)) (i32.or (i32.eq (local.get $habitat) (i32.const 1)) (i32.eq (local.get $habitat) (i32.const 3))))))
          (i32.store offset=16 (local.get $out) (local.get $isTerr))

          (if (local.get $isTerr)
            (then
              (local.set $isTree (i32.eqz (i32.and (local.get $var) (i32.const 1))))
              (i32.store offset=20 (local.get $out) (local.get $isTree))
              (local.set $wa (call $clamp (f64.sub (f64.mul (local.get $moist) (f64.const 2.0)) (f64.const 1.0)) (f64.const -1.0) (f64.const 1.0)))
              (f64.store offset=152 (local.get $out) (local.get $wa))
              (local.set $mask (i32.const 0))
              (if (f64.lt (local.get $rug) (f64.const 0.72)) (then (local.set $mask (i32.or (local.get $mask) (i32.const 1)))))
              (if (i32.or (f64.ge (local.get $wa) (f64.const -0.15)) (f64.lt (local.get $rug) (f64.const 0.45))) (then (local.set $mask (i32.or (local.get $mask) (i32.const 2)))))
              (if (f64.ge (local.get $rug) (f64.const 0.42)) (then (local.set $mask (i32.or (local.get $mask) (i32.const 4)))))
              (if (f64.ge (local.get $rug) (f64.const 0.78)) (then (local.set $mask (i32.or (local.get $mask) (i32.const 8)))))
              (if (i32.eqz (local.get $mask)) (then (local.set $mask (i32.const 5))))
              (i32.store offset=24 (local.get $out) (local.get $mask))

              (local.set $amp (f64.load offset=24 (local.get $st)))
              (local.set $altMin (if (result i32) (f64.gt (local.get $rug) (f64.const 0.65)) (then (call $round_pos (f64.mul (local.get $amp) (f64.const 0.05)))) (else (i32.const 1))))
              (local.set $altMax (call $round_pos (f64.add (f64.convert_i32_s (local.get $altMin)) (f64.mul (local.get $amp) (call $lerp (f64.const 0.95) (f64.const 1.65) (local.get $rug))))))
              (i32.store offset=32 (local.get $out) (local.get $altMin))
              (i32.store offset=36 (local.get $out) (local.get $altMax))

              (call $jitter_rgb (i32.add (local.get $out) (i32.const 168))
                (f64.load offset=192 (local.get $lin)) (f64.load offset=200 (local.get $lin)) (f64.load offset=208 (local.get $lin)) (f64.const 0.025) (f64.const 0.03) (f64.const 0.8))
              (call $mix_rgb (i32.add (local.get $out) (i32.const 192)) (i32.add (local.get $out) (i32.const 64)) (i32.add (local.get $out) (i32.const 88)) (call $pcg_range (f64.const 0.0) (f64.const 0.18)))
              (call $mix_rgb (i32.add (local.get $out) (i32.const 216)) (i32.add (local.get $out) (i32.const 88)) (i32.add (local.get $out) (i32.const 64)) (call $pcg_range (f64.const 0.0) (f64.const 0.18)))

              (local.set $hardy (call $lerp (f64.const 1.0) (f64.const 0.62) (local.get $rug)))
              (if (local.get $isTree)
                (then
                  (local.set $lo (call $clamp (f64.mul (f64.mul (f64.load offset=120 (local.get $lin)) (local.get $hardy)) (call $pcg_range (f64.const 0.88) (f64.const 1.08))) (f64.const 1.0) (f64.const 56.0)))
                  (local.set $hi (call $clamp (f64.mul (f64.mul (f64.load offset=128 (local.get $lin)) (local.get $hardy)) (call $pcg_range (f64.const 0.92) (f64.const 1.12))) (f64.add (local.get $lo) (f64.const 0.6)) (f64.const 96.0)))
                  (f64.store offset=112 (local.get $out) (local.get $lo))
                  (f64.store offset=120 (local.get $out) (local.get $hi))
                  (local.set $angSpr (call $lerp (f64.const 1.0) (f64.const 0.78) (local.get $rug)))
                  (local.set $angLo (call $clamp (f64.add (f64.mul (f64.load offset=144 (local.get $lin)) (local.get $angSpr)) (call $pcg_range (f64.const -3.0) (f64.const 3.0))) (f64.const 12.0) (f64.const 68.0)))
                  (local.set $angHi (call $clamp (f64.add (f64.mul (f64.load offset=152 (local.get $lin)) (local.get $angSpr)) (call $pcg_range (f64.const -3.0) (f64.const 3.0))) (f64.add (local.get $angLo) (f64.const 4.0)) (f64.const 84.0)))
                  (local.set $bMin (call $clamp_i (i32.load offset=56 (local.get $lin)) (i32.const 1) (i32.const 3)))
                  (local.set $bMax (call $clamp_i (i32.load offset=60 (local.get $lin)) (local.get $bMin) (i32.const 4)))
                  (i32.store offset=44 (local.get $out) (local.get $bMin))
                  (i32.store offset=48 (local.get $out) (local.get $bMax))
                  (i32.store offset=52 (local.get $out) (call $clamp_i (i32.load offset=64 (local.get $lin)) (i32.const 2) (i32.const 4)))
                  (f64.store offset=240 (local.get $out) (call $clamp (f64.add (f64.load offset=136 (local.get $lin)) (call $pcg_range (f64.const -0.04) (f64.const 0.04))) (f64.const 0.15) (f64.const 0.95)))
                  (f64.store offset=248 (local.get $out) (local.get $angLo))
                  (f64.store offset=256 (local.get $out) (local.get $angHi))
                  (f64.store offset=264 (local.get $out) (call $clamp (f64.mul (f64.load offset=160 (local.get $lin)) (call $lerp (f64.const 1.0) (f64.const 0.9) (local.get $rug))) (f64.const 0.3) (f64.const 0.92)))
                  (f64.store offset=272 (local.get $out) (call $clamp (f64.add (f64.add (f64.load offset=168 (local.get $lin)) (f64.mul (local.get $rug) (f64.const 0.1))) (call $pcg_range (f64.const -0.08) (f64.const 0.08))) (f64.const -0.95) (f64.const 0.95)))
                  (v128.store offset=280 (local.get $out)
                    (call $clamp2
                      (f64x2.mul
                        (v128.load offset=176 (local.get $lin))
                        (call $lerp2 (v128.const f64x2 0.75 0.65) (v128.const f64x2 1.18 1.0) (local.get $moist)))
                      (v128.const f64x2 0.2 0.2) (v128.const f64x2 3.2 1.0)))
                  (i32.store offset=28 (local.get $out) (call $clamp_i (call $round_pos (call $lerp (f64.const 22.0) (f64.const 42.0) (local.get $rug))) (i32.const 8) (i32.const 75)))
                  (local.set $dens (call $round_pos (call $lerp (f64.const 18.0) (f64.const 96.0) (f64.mul (local.get $diversity) (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (local.get $moist)))))))
                  (i32.store offset=40 (local.get $out) (if (result i32) (i32.gt_s (local.get $dens) (i32.const 6)) (then (local.get $dens)) (else (i32.const 6))))
                  (f64.store offset=160 (local.get $out) (call $clamp (f64.add (call $pcg_range (f64.const 0.18) (f64.const 0.72)) (f64.mul (f64.sub (f64.const 1.0) (local.get $diversity)) (f64.const 0.18))) (f64.const 0.0) (f64.const 1.0))))
                (else
                  (local.set $lo (call $clamp (f64.mul (call $pcg_range (f64.const 0.14) (f64.const 0.42)) (call $lerp (f64.const 0.8) (f64.const 1.25) (call $clamp (local.get $heightScale) (f64.const 0.5) (f64.const 2.0)))) (f64.const 0.08) (f64.const 1.4)))
                  (local.set $hi (call $clamp (f64.mul (local.get $lo) (call $pcg_range (f64.const 1.6) (f64.const 2.9))) (f64.add (local.get $lo) (f64.const 0.05)) (f64.const 2.8)))
                  (f64.store offset=112 (local.get $out) (local.get $lo))
                  (f64.store offset=120 (local.get $out) (local.get $hi))
                  (i32.store offset=28 (local.get $out) (call $clamp_i (call $round_pos (call $lerp (f64.const 28.0) (f64.const 46.0) (local.get $rug))) (i32.const 10) (i32.const 80)))
                  (local.set $dens (call $round_pos (call $lerp (f64.const 6000.0) (f64.const 26000.0) (f64.mul (local.get $diversity) (f64.add (f64.const 0.4) (f64.mul (f64.const 0.6) (local.get $moist)))))))
                  (i32.store offset=40 (local.get $out) (if (result i32) (i32.gt_s (local.get $dens) (i32.const 250)) (then (local.get $dens)) (else (i32.const 250))))
                  (f64.store offset=160 (local.get $out) (call $clamp (f64.add (call $pcg_range (f64.const 0.2) (f64.const 0.78)) (f64.mul (f64.sub (f64.const 1.0) (local.get $moist)) (f64.const 0.12))) (f64.const 0.0) (f64.const 1.0))))))
            (else
              (local.set $lo (call $clamp (f64.mul (f64.load offset=120 (local.get $lin)) (call $pcg_range (f64.const 0.85) (f64.const 1.12))) (f64.const 0.1) (f64.const 56.0)))
              (local.set $hi (call $clamp (f64.mul (f64.load offset=128 (local.get $lin)) (call $pcg_range (f64.const 0.88) (f64.const 1.15))) (f64.add (local.get $lo) (f64.const 0.1)) (f64.const 96.0)))
              (f64.store offset=112 (local.get $out) (local.get $lo))
              (f64.store offset=120 (local.get $out) (local.get $hi))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L))))
  )
)
