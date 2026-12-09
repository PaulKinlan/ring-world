;; Hand-written zero-import WebAssembly SIMD kernel for @arcward/render shadow cascades
;; (`computeCascades` in `cascades.ts`) and batch caster culling (`cullShadowCasterSpheres`
;; / `cullShadowCasterAabbs` in `casters.ts`, #736).
;; Strictly <= 4,096 bytes for synchronous `new WebAssembly.Module` compilation with fixed
;; static linear memory (2 pages = 131,072 bytes, zero `memory.grow`).
(module
  (memory (export "mem") 2 2)
  ;; Exact f64 2^(r/8) table for r = 0..7 at bytes 1920..1983 (0-ULP cascadeRadius parity with JS 2**(step/8)).
  (data (i32.const 1920) "\00\00\00\00\00\00\f0\3f\7b\51\7d\3c\b8\72\f1\3f\15\b7\31\0a\fe\06\f3\3f\27\2a\36\d5\da\bf\f4\3f\cd\3b\7f\66\9e\a0\f6\3f\db\a0\2a\42\e5\ac\f8\3f\ad\d3\5a\99\9f\e8\fa\3f\87\a4\fb\dc\18\58\fd\3f")

  ;; Memory map (131,072 bytes total):
  ;;   0 .. 103       : f64[0..12]  computeCascades inputs
  ;;   128 .. 383     : f32[32..95] cascadeViewProj (4 * 16 f32)
  ;;   384 .. 399     : f32[96..99] cascadeFar (4 f32)
  ;;   400 .. 415     : f32[100..103] cascadeInfo (4 f32)
  ;;   416 .. 447     : f64[52..55] frame.farM (4 f64)
  ;;   448 .. 575     : f64[56..71] frame.sphere (4 * 4 f64)
  ;;   576 .. 607     : f64[72..75] frame.texelM (4 f64)
  ;;   608 .. 639     : f64[76..79] frame.depthRangeM (4 f64)
  ;;   640 .. 663     : f64[80..82] frame.sun (3 f64)
  ;;   672 .. 679     : i32[168..169] count, mapSize
  ;;   1024 .. 1151   : f64 SoA cascade spheres: sx[4] (1024), sy[4] (1056), sz[4] (1088), sr[4] (1120)
  ;;   1152 .. 1183   : f64[144..147] sunX, sunY, sunZ, reachM
  ;;   1184 .. 1191   : i32[296..297] cullCount, activeMask
  ;;   1280 .. 1663   : f64 SoA viewProj cols 0..3 rows 0..2 (12 * 4 * 8 = 384 B; col-major offset c*32 + lane*8)
  ;;   1664 .. 1695   : f64[208..211] clipZMin[0..3]
  ;;   2048 .. 100351 : batch caster inputs (up to 2048 f64 AABBs = 98,304 B)
  ;;   100352 ..      : u32[0..2047] output cascade bitmasks (8,192 B, max addr 108,544 < 131,072)

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  (func $fmod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))))
    (select
      (f64.add (local.get $r) (local.get $m))
      (local.get $r)
      (f64.lt (local.get $r) (f64.const 0.0)))
  )

  (func $hypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $az f64)
    (local $m f64)
    (local $sx f64)
    (local $sy f64)
    (local $sz f64)
    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $az (f64.abs (local.get $z)))
    (if
      (i32.eqz
        (f64.eq
          (f64.add
            (f64.sub (local.get $ax) (local.get $ax))
            (f64.add (f64.sub (local.get $ay) (local.get $ay)) (f64.sub (local.get $az) (local.get $az))))
          (f64.const 0.0)))
      (then (return (f64.add (local.get $ax) (f64.add (local.get $ay) (local.get $az)))))
    )
    (local.set $m (select (local.get $ax) (local.get $ay) (f64.gt (local.get $ax) (local.get $ay))))
    (local.set $m (select (local.get $az) (local.get $m) (f64.gt (local.get $az) (local.get $m))))
    (if (f64.le (local.get $m) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $sx (f64.div (local.get $x) (local.get $m)))
    (local.set $sy (f64.div (local.get $y) (local.get $m)))
    (local.set $sz (f64.div (local.get $z) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.mul (local.get $sx) (local.get $sx))
          (f64.add
            (f64.mul (local.get $sy) (local.get $sy))
            (f64.mul (local.get $sz) (local.get $sz))))))
  )

  ;; log2(x) for x > 0 in full IEEE-754 f64 accuracy (~1e-15).
  (func $log2 (param $x f64) (result f64)
    (local $bits i64)
    (local $exp i32)
    (local $m f64)
    (local $u f64)
    (local $u2 f64)
    (local $p f64)
    (local.set $bits (i64.reinterpret_f64 (local.get $x)))
    (local.set $exp (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $bits) (i64.const 52))) (i32.const 1023)))
    (local.set $m
      (f64.reinterpret_i64
        (i64.or
          (i64.and (local.get $bits) (i64.const 0x000fffffffffffff))
          (i64.const 0x3ff0000000000000))))
    (if (f64.ge (local.get $m) (f64.const 1.4142135623730951))
      (then
        (local.set $m (f64.mul (local.get $m) (f64.const 0.5)))
        (local.set $exp (i32.add (local.get $exp) (i32.const 1)))
      )
    )
    (local.set $u (f64.div (f64.sub (local.get $m) (f64.const 1.0)) (f64.add (local.get $m) (f64.const 1.0))))
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $p (f64.add (f64.const 0.07692307692307693) (f64.mul (local.get $u2) (f64.const 0.06666666666666667))))
    (local.set $p (f64.add (f64.const 0.09090909090909091) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.1111111111111111) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.14285714285714285) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.2) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.3333333333333333) (f64.mul (local.get $u2) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $u2) (local.get $p))))
    (f64.add
      (f64.convert_i32_s (local.get $exp))
      (f64.mul (f64.mul (f64.const 2.0) (local.get $u)) (f64.mul (local.get $p) (f64.const 1.4426950408889634))))
  )

  ;; exp2(x) for normalized shadow scales in full IEEE-754 f64 accuracy (~1e-15).
  (func $exp2 (param $x f64) (result f64)
    (local $k f64)
    (local $u f64)
    (local $p f64)
    (local.set $k (f64.nearest (local.get $x)))
    (local.set $u (f64.mul (f64.sub (local.get $x) (local.get $k)) (f64.const 0.6931471805599453)))
    (local.set $p (f64.add (f64.const 2.7557319223985893e-7) (f64.mul (local.get $u) (f64.const 2.505210838544172e-8))))
    (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $u) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $u) (local.get $p))))
    (if (f64.ge (local.get $k) (f64.const 1024.0))
      (then (return (f64.const inf)))
    )
    (if (f64.lt (local.get $k) (f64.const -1022.0))
      (then (return (f64.const 0.0)))
    )
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64
        (i64.shl (i64.extend_i32_s (i32.add (i32.trunc_f64_s (local.get $k)) (i32.const 1023))) (i64.const 52))))
  )

  ;; Computes (sin(x), cos(x)) using Cody-Waite 3-term pi/2 reduction + degree-15/16 polynomials.
  (func $sincos (param $x f64) (result f64 f64)
    (local $k f64)
    (local $t f64)
    (local $t2 f64)
    (local $s f64)
    (local $c f64)
    (local $q i32)
    (if (f64.gt (f64.abs (local.get $x)) (f64.const 1e6))
      (then
        (local.set $x
          (f64.sub
            (local.get $x)
            (f64.mul (f64.nearest (f64.mul (local.get $x) (f64.const 0.15915494309189535))) (f64.const 6.283185307179586))))
      )
    )
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $t
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963109016418)))
          (f64.mul (local.get $k) (f64.const 1.5893254712295857e-8)))
        (f64.mul (local.get $k) (f64.const 6.123233995736766e-17))))
    (local.set $t2 (f64.mul (local.get $t) (local.get $t)))
    (local.set $s (f64.add (f64.const 1.6059043836821613e-10) (f64.mul (local.get $t2) (f64.const -7.647163731819816e-13))))
    (local.set $s (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $t2) (local.get $s))))
    (local.set $s (f64.mul (local.get $t) (f64.add (f64.const 1.0) (f64.mul (local.get $t2) (local.get $s)))))
    (local.set $c (f64.add (f64.const -1.1470745597729725e-11) (f64.mul (local.get $t2) (f64.const 4.779477332387385e-14))))
    (local.set $c (f64.add (f64.const 2.08767569878681e-9) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const -2.755731922398589e-7) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const -0.5) (f64.mul (local.get $t2) (local.get $c))))
    (local.set $c (f64.add (f64.const 1.0) (f64.mul (local.get $t2) (local.get $c))))

    (local.set $q (i32.and (i32.trunc_f64_s (local.get $k)) (i32.const 3)))
    (if (i32.eq (local.get $q) (i32.const 0)) (then (return (local.get $s) (local.get $c))))
    (if (i32.eq (local.get $q) (i32.const 1)) (then (return (local.get $c) (f64.neg (local.get $s)))))
    (if (i32.eq (local.get $q) (i32.const 2)) (then (return (f64.neg (local.get $s)) (f64.neg (local.get $c)))))
    (return (f64.neg (local.get $c)) (local.get $s))
  )

  ;; computeCascades(): reads inputs from f64[0..12], writes outputs to regions 128..679, returns count.
  (func (export "computeCascades") (result i32)
    (local $sunX f64) (local $sunY f64) (local $sunZ f64)
    (local $camS f64) (local $camU f64) (local $camH f64)
    (local $yaw f64) (local $pitch f64)
    (local $fov f64) (local $aspect f64)
    (local $rawCount f64) (local $rawMap f64) (local $distM f64)
    (local $mapSize i32) (local $count i32) (local $len f64)
    (local $sx f64) (local $sy f64) (local $sz f64)
    (local $a f64) (local $b f64)
    (local $rx f64) (local $ry f64) (local $rz f64)
    (local $ux f64) (local $uy f64) (local $uz f64)
    (local $sp f64) (local $cp f64) (local $syaw f64) (local $cyaw f64)
    (local $fx f64) (local $fy f64) (local $fz f64)
    (local $camR f64) (local $camU2 f64)
    (local $th f64) (local $k f64) (local $k2 f64) (local $narrow i32)
    (local $nearSplit f64) (local $log2Ratio f64) (local $marginDenom f64)
    (local $i i32) (local $f f64) (local $far f64)
    (local $ahead f64) (local $rawR f64) (local $padded f64) (local $step f64) (local $radius f64)
    (local $texel f64) (local $half f64)
    (local $cxFree f64) (local $cyFree f64) (local $cx f64) (local $cy f64) (local $cz f64)
    (local $range f64) (local $nearPlane f64) (local $ir f64) (local $id f64)
    (local $mOff i32) (local $sOff i32) (local $i8 i32)
    (local $mapF f64) (local $poseFinite i32) (local $zero f64) (local $one f64)
    (local $two f64) (local $halfF f64) (local $nid f64) (local $si i32) (local $zf f32)

    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))
    (local.set $halfF (f64.const 0.5))
    (local.set $sunX (f64.load offset=0 (i32.const 0)))
    (local.set $sunY (f64.load offset=8 (i32.const 0)))
    (local.set $sunZ (f64.load offset=16 (i32.const 0)))
    (local.set $camS (f64.load offset=24 (i32.const 0)))
    (local.set $camU (f64.load offset=32 (i32.const 0)))
    (local.set $camH (f64.load offset=40 (i32.const 0)))
    (local.set $yaw (f64.load offset=48 (i32.const 0)))
    (local.set $pitch (f64.load offset=56 (i32.const 0)))
    (local.set $fov (f64.load offset=64 (i32.const 0)))
    (local.set $aspect (f64.load offset=72 (i32.const 0)))
    (local.set $rawCount (f64.load offset=80 (i32.const 0)))
    (local.set $rawMap (f64.load offset=88 (i32.const 0)))
    (local.set $distM (f64.load offset=96 (i32.const 0)))

    (local.set $mapF
      (select
        (f64.min (f64.floor (local.get $rawMap)) (f64.const 65536.0))
        (local.get $one)
        (i32.and (call $isFinite (local.get $rawMap)) (f64.ge (local.get $rawMap) (local.get $one)))))
    (local.set $mapSize (i32.trunc_f64_s (local.get $mapF)))

    (local.set $count
      (if (result i32) (call $isFinite (local.get $rawCount))
        (then
          (i32.trunc_f64_s (f64.min (f64.const 4.0) (f64.max (local.get $zero) (f64.floor (local.get $rawCount))))))
        (else (i32.const 0))
      ))

    (local.set $len (call $hypot3 (local.get $sunX) (local.get $sunY) (local.get $sunZ)))
    (local.set $poseFinite
      (f64.eq
        (f64.add
          (f64.sub (local.get $camS) (local.get $camS))
          (f64.add
            (f64.sub (local.get $camU) (local.get $camU))
            (f64.add
              (f64.sub (local.get $camH) (local.get $camH))
              (f64.add (f64.sub (local.get $yaw) (local.get $yaw)) (f64.sub (local.get $pitch) (local.get $pitch))))))
        (local.get $zero)))

    (if
      (i32.or
        (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.le_s (local.get $mapSize) (i32.const 8)))
        (i32.or
          (i32.or (i32.eqz (f64.gt (local.get $len) (f64.const 1e-9))) (i32.eqz (f64.gt (local.get $sunZ) (local.get $zero))))
          (i32.or
            (i32.eqz (i32.and (f64.gt (local.get $distM) (local.get $zero)) (call $isFinite (local.get $distM))))
            (i32.eqz (i32.and (call $isFinite (local.get $len)) (local.get $poseFinite))))))
      (then (local.set $count (i32.const 0)))
    )

    (v128.store offset=384 (i32.const 0) (v128.const i32x4 0 0 0 0))
    (f32.store offset=400 (i32.const 0) (f32.convert_i32_s (local.get $count)))
    (f32.store offset=404 (i32.const 0) (f32.demote_f64 (local.get $mapF)))
    (f32.store offset=408 (i32.const 0) (f32.demote_f64 (f64.div (local.get $one) (local.get $mapF))))
    (f32.store offset=412 (i32.const 0)
      (f32.demote_f64
        (select (f64.mul (local.get $distM) (f64.const 0.1)) (local.get $zero) (i32.gt_s (local.get $count) (i32.const 0)))))
    (i32.store offset=672 (i32.const 0) (local.get $count))
    (i32.store offset=676 (i32.const 0) (local.get $mapSize))

    (if (i32.eq (local.get $count) (i32.const 0))
      (then (return (i32.const 0)))
    )

    (local.set $sx (f64.div (local.get $sunX) (local.get $len)))
    (local.set $sy (f64.div (local.get $sunY) (local.get $len)))
    (local.set $sz (f64.div (local.get $sunZ) (local.get $len)))
    (f64.store offset=640 (i32.const 0) (local.get $sx))
    (f64.store offset=648 (i32.const 0) (local.get $sy))
    (f64.store offset=656 (i32.const 0) (local.get $sz))

    (local.set $a (f64.div (local.get $one) (f64.add (local.get $one) (local.get $sz))))
    (local.set $b (f64.mul (f64.neg (local.get $sx)) (f64.mul (local.get $sy) (local.get $a))))
    (local.set $rx (local.get $b))
    (local.set $ry (f64.sub (local.get $one) (f64.mul (local.get $sy) (f64.mul (local.get $sy) (local.get $a)))))
    (local.set $rz (f64.neg (local.get $sy)))
    (local.set $ux (f64.sub (local.get $one) (f64.mul (local.get $sx) (f64.mul (local.get $sx) (local.get $a)))))
    (local.set $uy (local.get $b))
    (local.set $uz (f64.neg (local.get $sx)))

    (call $sincos (local.get $pitch))
    (local.set $cp)
    (local.set $sp)
    (call $sincos (local.get $yaw))
    (local.set $cyaw)
    (local.set $syaw)
    (local.set $fx (f64.mul (local.get $cp) (local.get $cyaw)))
    (local.set $fy (f64.mul (local.get $cp) (local.get $syaw)))
    (local.set $fz (local.get $sp))

    (local.set $camR
      (f64.add
        (f64.mul (local.get $rx) (local.get $camS))
        (f64.add (f64.mul (local.get $ry) (local.get $camU)) (f64.mul (local.get $rz) (local.get $camH)))))
    (local.set $camU2
      (f64.add
        (f64.mul (local.get $ux) (local.get $camS))
        (f64.add (f64.mul (local.get $uy) (local.get $camU)) (f64.mul (local.get $uz) (local.get $camH)))))

    (local.set $fov
      (select
        (f64.min (f64.const 3.0) (f64.max (f64.const 0.01) (local.get $fov)))
        (f64.const 1.2)
        (call $isFinite (local.get $fov))))
    (local.set $a
      (select
        (local.get $aspect)
        (local.get $one)
        (i32.and (f64.gt (local.get $aspect) (local.get $zero)) (call $isFinite (local.get $aspect)))))
    (call $sincos (f64.mul (local.get $fov) (local.get $halfF)))
    (local.set $b)
    (local.set $th)
    (local.set $th (f64.div (local.get $th) (local.get $b)))
    (local.set $k2
      (f64.div
        (local.get $one)
        (f64.add
          (local.get $one)
          (f64.mul (f64.mul (local.get $th) (local.get $th)) (f64.add (local.get $one) (f64.mul (local.get $a) (local.get $a)))))))
    (local.set $k (f64.sqrt (local.get $k2)))
    (local.set $narrow (f64.ge (local.get $k2) (local.get $halfF)))

    (local.set $nearSplit (f64.min (local.get $two) (f64.mul (local.get $distM) (local.get $halfF))))
    (local.set $log2Ratio (call $log2 (f64.div (local.get $distM) (local.get $nearSplit))))
    (local.set $marginDenom (f64.sub (local.get $one) (f64.div (f64.const 8.0) (local.get $mapF))))

    (local.set $i (i32.const 0))
    (loop $cLoop
      (local.set $f (f64.div (f64.convert_i32_s (i32.add (local.get $i) (i32.const 1))) (f64.convert_i32_s (local.get $count))))
      (local.set $far
        (if (result f64) (i32.eq (i32.add (local.get $i) (i32.const 1)) (local.get $count))
          (then (local.get $distM))
          (else
            (f64.add
              (f64.mul
                (f64.const 0.85)
                (f64.mul (local.get $nearSplit) (call $exp2 (f64.mul (local.get $log2Ratio) (local.get $f)))))
              (f64.mul
                (f64.const 0.15)
                (f64.add (local.get $nearSplit) (f64.mul (f64.sub (local.get $distM) (local.get $nearSplit)) (local.get $f))))))
        ))

      (if (local.get $narrow)
        (then
          (local.set $ahead (f64.div (local.get $far) (f64.mul (local.get $two) (local.get $k))))
          (local.set $rawR (local.get $ahead))
        )
        (else
          (local.set $ahead (f64.mul (local.get $far) (local.get $k)))
          (local.set $rawR (f64.mul (local.get $far) (f64.sqrt (f64.sub (local.get $one) (local.get $k2)))))
        )
      )

      (local.set $padded (f64.div (f64.max (local.get $rawR) (f64.const 1e-6)) (local.get $marginDenom)))
      (local.set $step
        (f64.ceil (f64.sub (f64.mul (call $log2 (local.get $padded)) (f64.const 8.0)) (f64.const 1e-9))))
      (local.set $si (i32.trunc_f64_s (local.get $step)))
      (local.set $radius
        (f64.mul
          (f64.load offset=1920 (i32.shl (i32.and (local.get $si) (i32.const 7)) (i32.const 3)))
          (f64.reinterpret_i64
            (i64.shl
              (i64.extend_i32_s (i32.add (i32.shr_s (local.get $si) (i32.const 3)) (i32.const 1023)))
              (i64.const 52)))))
      (local.set $texel (f64.div (f64.mul (local.get $two) (local.get $radius)) (local.get $mapF)))
      (local.set $half (f64.mul (local.get $texel) (local.get $halfF)))

      (local.set $cxFree
        (f64.mul
          (f64.add
            (f64.mul (local.get $rx) (local.get $fx))
            (f64.add (f64.mul (local.get $ry) (local.get $fy)) (f64.mul (local.get $rz) (local.get $fz))))
          (local.get $ahead)))
      (local.set $cyFree
        (f64.mul
          (f64.add
            (f64.mul (local.get $ux) (local.get $fx))
            (f64.add (f64.mul (local.get $uy) (local.get $fy)) (f64.mul (local.get $uz) (local.get $fz))))
          (local.get $ahead)))

      (local.set $cx
        (f64.sub
          (local.get $cxFree)
          (f64.sub
            (call $fmod
              (f64.add (call $fmod (local.get $camR) (local.get $texel)) (f64.add (local.get $cxFree) (local.get $half)))
              (local.get $texel))
            (local.get $half))))
      (local.set $cy
        (f64.sub
          (local.get $cyFree)
          (f64.sub
            (call $fmod
              (f64.add (call $fmod (local.get $camU2) (local.get $texel)) (f64.add (local.get $cyFree) (local.get $half)))
              (local.get $texel))
            (local.get $half))))
      (local.set $cz
        (f64.mul
          (f64.neg
            (f64.add
              (f64.mul (local.get $sx) (local.get $fx))
              (f64.add (f64.mul (local.get $sy) (local.get $fy)) (f64.mul (local.get $sz) (local.get $fz)))))
          (local.get $ahead)))

      (local.set $range (f64.add (f64.mul (local.get $two) (local.get $radius)) (f64.const 1000.0)))
      (local.set $nearPlane (f64.sub (f64.sub (local.get $cz) (local.get $radius)) (f64.const 1000.0)))
      (local.set $ir (f64.div (local.get $one) (local.get $radius)))
      (local.set $id (f64.div (local.get $one) (local.get $range)))
      (local.set $nid (f64.neg (local.get $id)))

      ;; Column-major viewProj -> 128 + i * 64
      (local.set $mOff (i32.add (i32.const 128) (i32.shl (local.get $i) (i32.const 6))))
      (f32.store offset=0 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $rx) (local.get $ir))))
      (f32.store offset=4 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $ux) (local.get $ir))))
      (f32.store offset=8 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $sx) (local.get $nid))))
      (f32.store offset=12 (local.get $mOff) (local.get $zf))

      (f32.store offset=16 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $ry) (local.get $ir))))
      (f32.store offset=20 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $uy) (local.get $ir))))
      (f32.store offset=24 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $sy) (local.get $nid))))
      (f32.store offset=28 (local.get $mOff) (local.get $zf))

      (f32.store offset=32 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $rz) (local.get $ir))))
      (f32.store offset=36 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $uz) (local.get $ir))))
      (f32.store offset=40 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $sz) (local.get $nid))))
      (f32.store offset=44 (local.get $mOff) (local.get $zf))

      (f32.store offset=48 (local.get $mOff) (f32.demote_f64 (f64.mul (f64.neg (local.get $cx)) (local.get $ir))))
      (f32.store offset=52 (local.get $mOff) (f32.demote_f64 (f64.mul (f64.neg (local.get $cy)) (local.get $ir))))
      (f32.store offset=56 (local.get $mOff) (f32.demote_f64 (f64.mul (local.get $nearPlane) (local.get $nid))))
      (f32.store offset=60 (local.get $mOff) (f32.const 1.0))

      (local.set $i8 (i32.shl (local.get $i) (i32.const 3)))
      (f32.store offset=384 (i32.shl (local.get $i) (i32.const 2)) (f32.demote_f64 (local.get $far)))
      (f64.store offset=416 (local.get $i8) (local.get $far))

      (local.set $sOff (i32.add (i32.const 448) (i32.shl (local.get $i) (i32.const 5))))
      (f64.store offset=0 (local.get $sOff)
        (f64.sub
          (f64.add (f64.mul (local.get $rx) (local.get $cx)) (f64.mul (local.get $ux) (local.get $cy)))
          (f64.mul (local.get $sx) (local.get $cz))))
      (f64.store offset=8 (local.get $sOff)
        (f64.sub
          (f64.add (f64.mul (local.get $ry) (local.get $cx)) (f64.mul (local.get $uy) (local.get $cy)))
          (f64.mul (local.get $sy) (local.get $cz))))
      (f64.store offset=16 (local.get $sOff)
        (f64.sub
          (f64.add (f64.mul (local.get $rz) (local.get $cx)) (f64.mul (local.get $uz) (local.get $cy)))
          (f64.mul (local.get $sz) (local.get $cz))))
      (f64.store offset=24 (local.get $sOff) (local.get $radius))

      (f64.store offset=576 (local.get $i8) (local.get $texel))
      (f64.store offset=608 (local.get $i8) (local.get $range))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $cLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
    (local.get $count)
  )

  ;; Helper testing all active cascades (0..1, and 2..3 if cCount > 2) for one bounding sphere.
  (func $sphereMaskAll
    (param $cCount i32)
    (param $vx v128) (param $vy v128) (param $vz v128) (param $vr v128)
    (param $vsunX v128) (param $vsunY v128) (param $vsunZ v128) (param $vreach v128)
    (result i32)
    (local $pairOff i32) (local $shift i32) (local $mask i32)
    (local $rx v128) (local $ry v128) (local $rz v128)
    (local $vsr v128) (local $rSum v128) (local $proj v128) (local $perpSq v128)
    (local $vZero v128)
    (local.set $vZero (f64x2.splat (f64.const 0.0)))
    (loop $pLoop
      (local.set $rx (f64x2.sub (local.get $vx) (v128.load offset=1024 (local.get $pairOff))))
      (local.set $ry (f64x2.sub (local.get $vy) (v128.load offset=1056 (local.get $pairOff))))
      (local.set $rz (f64x2.sub (local.get $vz) (v128.load offset=1088 (local.get $pairOff))))
      (local.set $vsr (v128.load offset=1120 (local.get $pairOff)))
      (local.set $rSum (f64x2.add (local.get $vsr) (local.get $vr)))
      (local.set $proj
        (f64x2.add
          (f64x2.mul (local.get $rx) (local.get $vsunX))
          (f64x2.add (f64x2.mul (local.get $ry) (local.get $vsunY)) (f64x2.mul (local.get $rz) (local.get $vsunZ)))))
      (local.set $perpSq
        (f64x2.sub
          (f64x2.add
            (f64x2.mul (local.get $rx) (local.get $rx))
            (f64x2.add (f64x2.mul (local.get $ry) (local.get $ry)) (f64x2.mul (local.get $rz) (local.get $rz))))
          (f64x2.mul (local.get $proj) (local.get $proj))))
      (local.set $mask
        (i32.or
          (local.get $mask)
          (i32.shl
            (i64x2.bitmask
              (v128.and
                (f64x2.gt (local.get $vsr) (local.get $vZero))
                (v128.and
                  (f64x2.ge (local.get $proj) (f64x2.neg (local.get $rSum)))
                  (v128.and
                    (f64x2.le (local.get $proj) (f64x2.add (local.get $rSum) (local.get $vreach)))
                    (f64x2.le (local.get $perpSq) (f64x2.mul (local.get $rSum) (local.get $rSum)))))))
            (local.get $shift))))
      (if (i32.and (i32.gt_s (local.get $cCount) (i32.const 2)) (i32.eqz (local.get $pairOff)))
        (then
          (local.set $pairOff (i32.const 16))
          (local.set $shift (i32.const 2))
          (br $pLoop)
        )
      )
    )
    (local.get $mask)
  )

  ;; cullSpheres(casterCount, isF32): reads spheres at 2048.., writes u32 masks at 100352.., returns active count.
  (func (export "cullSpheres") (param $casterCount i32) (param $isF32 i32) (result i32)
    (local $cCount i32) (local $actMask i32)
    (local $vsunX v128) (local $vsunY v128) (local $vsunZ v128) (local $vreach v128)
    (local $inPtr i32) (local $outPtr i32) (local $i i32) (local $activeCount i32)
    (local $cx f64) (local $cy f64) (local $cz f64) (local $cr f64)
    (local $mask i32) (local $zero f64)

    (if (i32.le_s (local.get $casterCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $cCount (i32.load offset=1184 (i32.const 0)))
    (local.set $actMask (i32.load offset=1188 (i32.const 0)))
    (local.set $vsunX (f64x2.splat (f64.load offset=1152 (i32.const 0))))
    (local.set $vsunY (f64x2.splat (f64.load offset=1160 (i32.const 0))))
    (local.set $vsunZ (f64x2.splat (f64.load offset=1168 (i32.const 0))))
    (local.set $vreach (f64x2.splat (f64.load offset=1176 (i32.const 0))))

    (local.set $inPtr (i32.const 2048))
    (local.set $outPtr (i32.const 100352))
    (loop $loop
      (if (local.get $isF32)
        (then
          (local.set $cx (f64.promote_f32 (f32.load offset=0 (local.get $inPtr))))
          (local.set $cy (f64.promote_f32 (f32.load offset=4 (local.get $inPtr))))
          (local.set $cz (f64.promote_f32 (f32.load offset=8 (local.get $inPtr))))
          (local.set $cr (f64.promote_f32 (f32.load offset=12 (local.get $inPtr))))
          (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 16)))
        )
        (else
          (local.set $cx (f64.load offset=0 (local.get $inPtr)))
          (local.set $cy (f64.load offset=8 (local.get $inPtr)))
          (local.set $cz (f64.load offset=16 (local.get $inPtr)))
          (local.set $cr (f64.load offset=24 (local.get $inPtr)))
          (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 32)))
        )
      )
      (local.set $mask (i32.const 0))
      (if (i32.and
            (i32.gt_s (local.get $cCount) (i32.const 0))
            (i32.and
              (f64.ge (local.get $cr) (local.get $zero))
              (f64.eq
                (f64.add
                  (f64.sub (local.get $cx) (local.get $cx))
                  (f64.add
                    (f64.sub (local.get $cy) (local.get $cy))
                    (f64.add (f64.sub (local.get $cz) (local.get $cz)) (f64.sub (local.get $cr) (local.get $cr)))))
                (local.get $zero))))
        (then
          (local.set $mask
            (i32.and
              (call $sphereMaskAll (local.get $cCount)
                (f64x2.splat (local.get $cx)) (f64x2.splat (local.get $cy))
                (f64x2.splat (local.get $cz)) (f64x2.splat (local.get $cr))
                (local.get $vsunX) (local.get $vsunY) (local.get $vsunZ) (local.get $vreach))
              (local.get $actMask)))
        )
      )
      (i32.store (local.get $outPtr) (local.get $mask))
      (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 4)))
      (if (local.get $mask) (then (local.set $activeCount (i32.add (local.get $activeCount) (i32.const 1)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $loop (i32.lt_s (local.get $i) (local.get $casterCount)))
    )
    (local.get $activeCount)
  )

  ;; Helper testing all active cascades for one AABB (center, half-extents) across axes X, Y, Z.
  (func $aabbMaskAll
    (param $cCount i32)
    (param $px v128) (param $py v128) (param $pz v128)
    (param $ex v128) (param $ey v128) (param $ez v128)
    (param $ones v128) (param $negOnes v128)
    (result i32)
    (local $pairOff i32) (local $shift i32) (local $mask i32)
    (local $axis i32) (local $rowPtr i32)
    (local $m0 v128) (local $m4 v128) (local $m8 v128) (local $c v128) (local $r v128)
    (local $lo v128) (local $cond v128)
    (loop $pLoop
      (local.set $cond (i64x2.splat (i64.const -1)))
      (local.set $axis (i32.const 0))
      (local.set $rowPtr (local.get $pairOff))
      (loop $aLoop
        (local.set $m0 (v128.load offset=1280 (local.get $rowPtr)))
        (local.set $m4 (v128.load offset=1376 (local.get $rowPtr)))
        (local.set $m8 (v128.load offset=1472 (local.get $rowPtr)))
        (local.set $c
          (f64x2.add
            (v128.load offset=1568 (local.get $rowPtr))
            (f64x2.add
              (f64x2.mul (local.get $m0) (local.get $px))
              (f64x2.add (f64x2.mul (local.get $m4) (local.get $py)) (f64x2.mul (local.get $m8) (local.get $pz))))))
        (local.set $r
          (f64x2.add
            (f64x2.mul (f64x2.abs (local.get $m0)) (local.get $ex))
            (f64x2.add (f64x2.mul (f64x2.abs (local.get $m4)) (local.get $ey)) (f64x2.mul (f64x2.abs (local.get $m8)) (local.get $ez)))))
        (local.set $lo
          (select
            (v128.load offset=1664 (local.get $pairOff))
            (local.get $negOnes)
            (i32.eq (local.get $axis) (i32.const 2))))
        (local.set $cond
          (v128.and
            (local.get $cond)
            (v128.and
              (f64x2.ge (f64x2.add (local.get $c) (local.get $r)) (local.get $lo))
              (f64x2.le (f64x2.sub (local.get $c) (local.get $r)) (local.get $ones)))))
        (local.set $rowPtr (i32.add (local.get $rowPtr) (i32.const 32)))
        (local.set $axis (i32.add (local.get $axis) (i32.const 1)))
        (br_if $aLoop (i32.lt_s (local.get $axis) (i32.const 3)))
      )
      (local.set $mask (i32.or (local.get $mask) (i32.shl (i64x2.bitmask (local.get $cond)) (local.get $shift))))
      (if (i32.and (i32.gt_s (local.get $cCount) (i32.const 2)) (i32.eqz (local.get $pairOff)))
        (then
          (local.set $pairOff (i32.const 16))
          (local.set $shift (i32.const 2))
          (br $pLoop)
        )
      )
    )
    (local.get $mask)
  )

  ;; cullAabbs(casterCount, isF32): reads [minX,minY,minZ,maxX,maxY,maxZ] at 2048.., writes u32 masks at 100352..
  (func (export "cullAabbs") (param $casterCount i32) (param $isF32 i32) (result i32)
    (local $cCount i32) (local $actMask i32)
    (local $inPtr i32) (local $outPtr i32) (local $i i32) (local $activeCount i32)
    (local $minX f64) (local $minY f64) (local $minZ f64)
    (local $maxX f64) (local $maxY f64) (local $maxZ f64)
    (local $ones v128) (local $negOnes v128) (local $half v128)
    (local $mask i32) (local $zero f64)

    (if (i32.le_s (local.get $casterCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $cCount (i32.load offset=1184 (i32.const 0)))
    (local.set $actMask (i32.load offset=1188 (i32.const 0)))
    (local.set $ones (f64x2.splat (f64.const 1.0)))
    (local.set $negOnes (f64x2.splat (f64.const -1.0)))
    (local.set $half (f64x2.splat (f64.const 0.5)))
    (local.set $inPtr (i32.const 2048))
    (local.set $outPtr (i32.const 100352))
    (loop $loop
      (if (local.get $isF32)
        (then
          (local.set $minX (f64.promote_f32 (f32.load offset=0 (local.get $inPtr))))
          (local.set $minY (f64.promote_f32 (f32.load offset=4 (local.get $inPtr))))
          (local.set $minZ (f64.promote_f32 (f32.load offset=8 (local.get $inPtr))))
          (local.set $maxX (f64.promote_f32 (f32.load offset=12 (local.get $inPtr))))
          (local.set $maxY (f64.promote_f32 (f32.load offset=16 (local.get $inPtr))))
          (local.set $maxZ (f64.promote_f32 (f32.load offset=20 (local.get $inPtr))))
          (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 24)))
        )
        (else
          (local.set $minX (f64.load offset=0 (local.get $inPtr)))
          (local.set $minY (f64.load offset=8 (local.get $inPtr)))
          (local.set $minZ (f64.load offset=16 (local.get $inPtr)))
          (local.set $maxX (f64.load offset=24 (local.get $inPtr)))
          (local.set $maxY (f64.load offset=32 (local.get $inPtr)))
          (local.set $maxZ (f64.load offset=40 (local.get $inPtr)))
          (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 48)))
        )
      )
      (local.set $mask (i32.const 0))
      (if (i32.and
            (i32.gt_s (local.get $cCount) (i32.const 0))
            (i32.and
              (f64.eq
                (f64.add
                  (f64.add (f64.sub (local.get $minX) (local.get $minX)) (f64.sub (local.get $maxX) (local.get $maxX)))
                  (f64.add
                    (f64.add (f64.sub (local.get $minY) (local.get $minY)) (f64.sub (local.get $maxY) (local.get $maxY)))
                    (f64.add (f64.sub (local.get $minZ) (local.get $minZ)) (f64.sub (local.get $maxZ) (local.get $maxZ)))))
                (local.get $zero))
              (i32.and
                (f64.le (local.get $minX) (local.get $maxX))
                (i32.and (f64.le (local.get $minY) (local.get $maxY)) (f64.le (local.get $minZ) (local.get $maxZ))))))
        (then
          (local.set $mask
            (i32.and
              (call $aabbMaskAll (local.get $cCount)
                (f64x2.mul (local.get $half) (f64x2.splat (f64.add (local.get $minX) (local.get $maxX))))
                (f64x2.mul (local.get $half) (f64x2.splat (f64.add (local.get $minY) (local.get $maxY))))
                (f64x2.mul (local.get $half) (f64x2.splat (f64.add (local.get $minZ) (local.get $maxZ))))
                (f64x2.mul (local.get $half) (f64x2.splat (f64.sub (local.get $maxX) (local.get $minX))))
                (f64x2.mul (local.get $half) (f64x2.splat (f64.sub (local.get $maxY) (local.get $minY))))
                (f64x2.mul (local.get $half) (f64x2.splat (f64.sub (local.get $maxZ) (local.get $minZ))))
                (local.get $ones) (local.get $negOnes))
              (local.get $actMask)))
        )
      )
      (i32.store (local.get $outPtr) (local.get $mask))
      (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 4)))
      (if (local.get $mask) (then (local.set $activeCount (i32.add (local.get $activeCount) (i32.const 1)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $loop (i32.lt_s (local.get $i) (local.get $casterCount)))
    )
    (local.get $activeCount)
  )
)
