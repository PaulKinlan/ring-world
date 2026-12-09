;; Hand-written WebAssembly Text (WAT) GroundCover cell hashing, clump noise, density,
;; outer-25% fade, view-cone cull, sample eval, and batch ring/grid framing kernel
;; for @arcward/render (`packages/render/src/groundcover/cell.ts`, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports so `new WebAssembly.Module(bytes)`
;; and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node. Static 5-page (327,680 B) memory with zero `memory.grow`.
;;
;; Memory layout (5 pages = 327,680 bytes):
;;   0      ..     95 : SCALAR_OUT_F64[12] (f64)
;;   96     ..    107 : SCALAR_OUT_I32[3] (i32)
;;   Cell batch (cap = 2,048):
;;   256    ..  16639 : IN_CS[2048] (f64)
;;   16640  ..  33023 : IN_CU[2048] (f64)
;;   33024  ..  49407 : IN_REL_S[2048] (f64) / distM / toS
;;   49408  ..  65791 : IN_REL_U[2048] (f64) / toU
;;   65792  ..  82175 : IN_SLOPE_TAN[2048] (f64)
;;   82176  ..  98559 : IN_HEIGHT_M[2048] (f64)
;;   98560  .. 100607 : IN_MAT_ALLOWED[2048] (u8)
;;   102400 .. 118783 : OUT_FADE[2048] (f64)
;;   118784 .. 135167 : OUT_EFF_DENS[2048] (f64)
;;   135168 .. 151551 : OUT_CLUMP[2048] (f64)
;;   151552 .. 167935 : OUT_SPAWN_DRAW[2048] (f64)
;;   167936 .. 184319 : OUT_WORLD_S[2048] (f64)
;;   184320 .. 200703 : OUT_WORLD_U[2048] (f64)
;;   200704 .. 217087 : OUT_ANGLE[2048] (f64)
;;   217088 .. 233471 : OUT_HEIGHT_U[2048] (f64)
;;   233472 .. 249855 : OUT_TINT_U[2048] (f64)
;;   249856 .. 266239 : OUT_JITTER_S[2048] (f64)
;;   266240 .. 282623 : OUT_JITTER_U[2048] (f64)
;;   282624 .. 299007 : OUT_SPECIES_U[2048] (f64)
;;   299008 .. 307199 : OUT_CELL_S[2048] / OUT_HASH_I32[2048] (i32)
;;   307200 .. 315391 : OUT_CELL_U[2048] (i32)
;;   315392 .. 317439 : OUT_VISIBLE[2048] (u8)
;;   Frame batch (cap = 512, aliases cell batch storage when active):
;;   256..49919 inputs (12*f64 + 1*u8), 102400..164351 outputs (15*f64 + 1*u8).

(module
  (memory (export "mem") 5)

  ;; Bit-exact WGSL `hashU32`: x ^= x >> 16; x *= 0x7feb352d; x ^= x >> 15; x *= 0x846ca68b; x ^= x >> 16.
  (func $hashU32 (export "hashU32") (param $x i32) (result i32)
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 2146121005)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const -2073254261)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))

  ;; Bit-exact WGSL `hashCell2D`: hashU32((cs * 0x9e3779b1) ^ (cu * 0x85ebca77) ^ (salt * 0xc2b2ae3d)).
  (func $hashCell2D (export "hashCell2D") (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor
          (i32.mul (local.get $cs) (i32.const -1640531535))
          (i32.mul (local.get $cu) (i32.const -2048144777)))
        (i32.mul (local.get $salt) (i32.const -1028477379)))))

  ;; Maps uint32 hash to [0, 1) matching `(h & 0x00ffffff) * (1 / 16777216)`.
  (func $hashToUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 16777215)))
      (f64.const 5.960464477539063e-8)))

  ;; Exact f64 `floorMod(a, pow2)` for positive power-of-two modulus `n`.
  (func $floorModPow2 (param $a f64) (param $n f64) (param $invN f64) (result f64)
    (local $k f64)
    (local $r f64)
    (if (f64.ne (local.get $a) (local.get $a))
      (then (return (local.get $a))))
    (if (i32.and (f64.ge (local.get $a) (f64.const 0.0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (f64.add (local.get $a) (f64.const 0.0)))))
    (local.set $k (f64.floor (f64.mul (local.get $a) (local.get $invN))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (local.get $k) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $n)))))
    (if (f64.ge (local.get $r) (local.get $n))
      (then (local.set $r (f64.sub (local.get $r) (local.get $n)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  ;; General Dekker-exact `fmod(a, n)` matching JS `a % n` on finite `(a, n > 0)`.
  (func $fmodExact (param $a f64) (param $n f64) (result f64)
    (local $q f64)
    (local $k f64)
    (local $p f64)
    (local $kh f64)
    (local $kl f64)
    (local $nh f64)
    (local $nl f64)
    (local $hi f64)
    (local $lo f64)
    (local $r f64)
    (if (i32.and (f64.gt (local.get $a) (f64.neg (local.get $n))) (f64.lt (local.get $a) (local.get $n)))
      (then (return (local.get $a))))
    (local.set $q (f64.div (local.get $a) (local.get $n)))
    (local.set $k (f64.trunc (local.get $q)))
    ;; Dekker/Veltkamp 106-bit product k * n = hi + lo.
    (local.set $p (f64.mul (local.get $k) (f64.const 134217729.0)))
    (local.set $kh (f64.sub (local.get $p) (f64.sub (local.get $p) (local.get $k))))
    (local.set $kl (f64.sub (local.get $k) (local.get $kh)))
    (local.set $p (f64.mul (local.get $n) (f64.const 134217729.0)))
    (local.set $nh (f64.sub (local.get $p) (f64.sub (local.get $p) (local.get $n))))
    (local.set $nl (f64.sub (local.get $n) (local.get $nh)))
    (local.set $hi (f64.mul (local.get $k) (local.get $n)))
    (local.set $lo
      (f64.add
        (f64.add
          (f64.add
            (f64.sub (f64.mul (local.get $kh) (local.get $nh)) (local.get $hi))
            (f64.mul (local.get $kh) (local.get $nl)))
          (f64.mul (local.get $kl) (local.get $nh)))
        (f64.mul (local.get $kl) (local.get $nl))))
    (local.set $r (f64.sub (f64.sub (local.get $a) (local.get $hi)) (local.get $lo)))
    (if (f64.ge (local.get $a) (f64.const 0.0))
      (then
        (block $pDone
          (loop $pLp
            (br_if $pDone (i32.and (f64.ge (local.get $r) (f64.const 0.0)) (f64.lt (local.get $r) (local.get $n))))
            (if (f64.lt (local.get $r) (f64.const 0.0))
              (then (local.set $r (f64.add (local.get $r) (local.get $n))))
              (else (local.set $r (f64.sub (local.get $r) (local.get $n)))))
            (br $pLp))))
      (else
        (block $nDone
          (loop $nLp
            (br_if $nDone (i32.and (f64.le (local.get $r) (f64.const 0.0)) (f64.gt (local.get $r) (f64.neg (local.get $n)))))
            (if (f64.gt (local.get $r) (f64.const 0.0))
              (then (local.set $r (f64.sub (local.get $r) (local.get $n))))
              (else (local.set $r (f64.add (local.get $r) (local.get $n)))))
            (br $nLp)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  ;; General `floorMod(a, n)` for positive finite `n`.
  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local.set $r (call $fmodExact (local.get $a) (local.get $n)))
    (if (i32.and (f64.ne (local.get $r) (f64.const 0.0)) (f64.lt (local.get $r) (f64.const 0.0)))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.eq (local.get $r) (local.get $n))
          (then (return (f64.const 0.0))))))
    (f64.add (local.get $r) (f64.const 0.0)))

  ;; Non-trapping f64 -> i32 (returns 0 on NaN/Inf/out-of-range, matching JS `x | 0` for wrapped coords).
  (func $toTruncI32 (param $x f64) (result i32)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (i32.const 0))))
    (if (f64.ge (f64.abs (local.get $x)) (f64.const 2147483648.0))
      (then (return (i32.wrap_i64 (i64.trunc_f64_s (call $floorMod (local.get $x) (f64.const 4294967296.0)))))))
    (i32.trunc_f64_s (local.get $x)))

  ;; Smooth macro-noise matching cell.ts `cellClumpNoise` (uses wrapped cs in [0, 524288), cu in [0, 16777216)).
  (func $cellClumpNoiseWrapped (param $wcs f64) (param $wcu f64) (result f64)
    (local $ls f64)
    (local $lu f64)
    (local $fx f64)
    (local $fy f64)
    (local $sx f64)
    (local $sy f64)
    (local $ws0 i32)
    (local $ws1 i32)
    (local $wu0 i32)
    (local $wu1 i32)
    (local $n00 f64)
    (local $n10 f64)
    (local $n01 f64)
    (local $n11 f64)
    (local $nx0 f64)
    (local $nx1 f64)

    (if (f64.ne (f64.add (local.get $wcs) (local.get $wcu)) (f64.add (local.get $wcs) (local.get $wcu)))
      (then (return (f64.const nan))))
    (local.set $ls (f64.floor (f64.div (local.get $wcs) (f64.const 16.0))))
    (local.set $lu (f64.floor (f64.div (local.get $wcu) (f64.const 16.0))))
    (local.set $fx (f64.div (f64.sub (local.get $wcs) (f64.mul (local.get $ls) (f64.const 16.0))) (f64.const 16.0)))
    (local.set $fy (f64.div (f64.sub (local.get $wcu) (f64.mul (local.get $lu) (f64.const 16.0))) (f64.const 16.0)))
    (local.set $sx (f64.mul (f64.mul (local.get $fx) (local.get $fx)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fx)))))
    (local.set $sy (f64.mul (f64.mul (local.get $fy) (local.get $fy)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fy)))))

    (local.set $ws0 (i32.and (i32.trunc_f64_s (local.get $ls)) (i32.const 32767)))
    (local.set $ws1 (i32.and (i32.add (local.get $ws0) (i32.const 1)) (i32.const 32767)))
    (local.set $wu0 (i32.and (i32.trunc_f64_s (local.get $lu)) (i32.const 1048575)))
    (local.set $wu1 (i32.and (i32.add (local.get $wu0) (i32.const 1)) (i32.const 1048575)))

    (local.set $n00 (call $hashToUnit (call $hashCell2D (local.get $ws0) (local.get $wu0) (i32.const 71))))
    (local.set $n10 (call $hashToUnit (call $hashCell2D (local.get $ws1) (local.get $wu0) (i32.const 71))))
    (local.set $n01 (call $hashToUnit (call $hashCell2D (local.get $ws0) (local.get $wu1) (i32.const 71))))
    (local.set $n11 (call $hashToUnit (call $hashCell2D (local.get $ws1) (local.get $wu1) (i32.const 71))))
    (local.set $nx0 (f64.add (local.get $n00) (f64.mul (f64.sub (local.get $n10) (local.get $n00)) (local.get $sx))))
    (local.set $nx1 (f64.add (local.get $n01) (f64.mul (f64.sub (local.get $n11) (local.get $n01)) (local.get $sx))))
    (f64.add (local.get $nx0) (f64.mul (f64.sub (local.get $nx1) (local.get $nx0)) (local.get $sy))))

  ;; Public `cellClumpNoise(cs, cu)` handling arbitrary wrap and NaN inputs.
  (func (export "clumpNoise") (param $cs f64) (param $cu f64) (result f64)
    (call $cellClumpNoiseWrapped
      (call $floorModPow2 (local.get $cs) (f64.const 524288.0) (f64.const 1.9073486328125e-6))
      (call $floorModPow2 (local.get $cu) (f64.const 16777216.0) (f64.const 5.960464477539063e-8))))

  ;; Outer-25% fade factor matching cell.ts `computeFadeFactor` bit-for-bit.
  (func $computeFadeFactor (export "fade") (param $distM f64) (param $maxRangeM f64) (result f64)
    (local $fadeStart f64)
    (local $t f64)
    (if (i32.or
          (i32.or
            (f64.ne (f64.sub (local.get $distM) (local.get $distM)) (f64.const 0.0))
            (f64.ne (f64.sub (local.get $maxRangeM) (local.get $maxRangeM)) (f64.const 0.0)))
          (f64.le (local.get $maxRangeM) (f64.const 0.0)))
      (then (return (f64.const 0.0))))
    (if (f64.le (local.get $distM) (f64.const 0.0))
      (then (return (f64.const 1.0))))
    (if (f64.ge (local.get $distM) (local.get $maxRangeM))
      (then (return (f64.const 0.0))))
    (local.set $fadeStart (f64.mul (local.get $maxRangeM) (f64.const 0.75)))
    (if (f64.le (local.get $distM) (local.get $fadeStart))
      (then (return (f64.const 1.0))))
    (local.set $t
      (call $clamp01
        (f64.div
          (f64.sub (local.get $distM) (local.get $fadeStart))
          (f64.sub (local.get $maxRangeM) (local.get $fadeStart)))))
    (f64.sub
      (f64.const 1.0)
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))))

  ;; Clamped [0, 1] helper matching Math.max(0, Math.min(1, x)) on finite values.
  (func $clamp01 (param $x f64) (result f64)
    (if (f64.lt (local.get $x) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $x) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (f64.add (local.get $x) (f64.const 0.0)))

  ;; Mean-preserving clumped density matching cell.ts `effectiveCellDensity`.
  (func $effectiveCellDensity (export "density")
    (param $densityPerHa f64) (param $clumping f64) (param $clumpNoise01 f64) (result f64)
    (local $baseP f64)
    (local $safeClump f64)
    (local $safeNoise f64)
    (local $lim f64)
    (local $maxAmp f64)
    (local $amp f64)
    (local $u f64)
    (if (f64.ne (f64.sub (local.get $densityPerHa) (local.get $densityPerHa)) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $baseP (call $clamp01 (f64.div (local.get $densityPerHa) (f64.const 40000.0))))
    (if (i32.or (f64.le (local.get $baseP) (f64.const 0.0)) (f64.ge (local.get $baseP) (f64.const 1.0)))
      (then (return (local.get $baseP))))
    (local.set $safeClump
      (if (result f64)
        (f64.ne (f64.sub (local.get $clumping) (local.get $clumping)) (f64.const 0.0))
        (then (f64.const 0.0))
        (else (call $clamp01 (local.get $clumping)))))
    (local.set $safeNoise
      (if (result f64)
        (f64.ne (f64.sub (local.get $clumpNoise01) (local.get $clumpNoise01)) (f64.const 0.0))
        (then (f64.const 0.5))
        (else (local.get $clumpNoise01))))
    (local.set $lim (f64.div (f64.sub (f64.const 1.0) (local.get $baseP)) (local.get $baseP)))
    (local.set $maxAmp (select (f64.const 0.85) (local.get $lim) (f64.lt (f64.const 0.85) (local.get $lim))))
    (local.set $amp (f64.mul (local.get $safeClump) (local.get $maxAmp)))
    (local.set $u (f64.sub (f64.mul (local.get $safeNoise) (f64.const 2.0)) (f64.const 1.0)))
    (call $clamp01 (f64.mul (local.get $baseP) (f64.add (f64.const 1.0) (f64.mul (local.get $amp) (local.get $u))))))

  ;; View-cone test matching cell.ts `outsideViewCone`.
  (func $outsideViewCone (export "outCone")
    (param $toS f64) (param $toU f64) (param $fwdS f64) (param $fwdU f64) (param $coneCos f64) (result i32)
    (local $fwd f64)
    (local $lat2 f64)
    (local $sin2 f64)
    (local $lat f64)
    (local $coneSin f64)
    (if (f64.le (local.get $coneCos) (f64.const -1.0))
      (then (return (i32.const 0))))
    (local.set $fwd (f64.add (f64.mul (local.get $toS) (local.get $fwdS)) (f64.mul (local.get $toU) (local.get $fwdU))))
    (local.set $lat2
      (f64.sub
        (f64.add (f64.mul (local.get $toS) (local.get $toS)) (f64.mul (local.get $toU) (local.get $toU)))
        (f64.mul (local.get $fwd) (local.get $fwd))))
    (local.set $lat
      (f64.sqrt (select (local.get $lat2) (f64.const 0.0) (f64.gt (local.get $lat2) (f64.const 0.0)))))
    (local.set $sin2 (f64.sub (f64.const 1.0) (f64.mul (local.get $coneCos) (local.get $coneCos))))
    (local.set $coneSin
      (f64.sqrt (select (local.get $sin2) (f64.const 0.0) (f64.gt (local.get $sin2) (f64.const 0.0)))))
    (f64.gt
      (f64.sub (f64.mul (local.get $lat) (local.get $coneCos)) (f64.mul (local.get $fwd) (local.get $coneSin)))
      (f64.const 0.75)))

  ;; Batch `hashCell2D` over IN_CS/IN_CU -> OUT_CELL_S (offset 299008).
  (func (export "hashBatch") (param $count i32) (param $salt i32) (param $wrapCoords i32)
    (local $i i32)
    (local $off8 i32)
    (local $cs i32)
    (local $cu i32)
    (local $wcs f64)
    (local $wcu f64)
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (if (local.get $wrapCoords)
          (then
            (local.set $wcs (call $floorModPow2 (f64.load offset=256 (local.get $off8)) (f64.const 524288.0) (f64.const 1.9073486328125e-6)))
            (local.set $wcu (call $floorModPow2 (f64.load offset=16640 (local.get $off8)) (f64.const 16777216.0) (f64.const 5.960464477539063e-8)))
            (local.set $cs (call $toTruncI32 (local.get $wcs)))
            (local.set $cu (call $toTruncI32 (local.get $wcu))))
          (else
            (local.set $cs (call $toTruncI32 (f64.load offset=256 (local.get $off8))))
            (local.set $cu (call $toTruncI32 (f64.load offset=16640 (local.get $off8))))))
        (i32.store offset=299008 (i32.shl (local.get $i) (i32.const 2))
          (call $hashCell2D (local.get $cs) (local.get $cu) (local.get $salt)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))

  ;; Batch `outsideViewCone` over IN_CS(toS), IN_CU(toU) -> OUT_VISIBLE (0 or 1).
  (func (export "coneBatch") (param $count i32) (param $fwdS f64) (param $fwdU f64) (param $coneCos f64)
    (local $i i32)
    (local $off8 i32)
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (i32.store8 offset=315392 (local.get $i)
          (call $outsideViewCone
            (f64.load offset=256 (local.get $off8))
            (f64.load offset=16640 (local.get $off8))
            (local.get $fwdS)
            (local.get $fwdU)
            (local.get $coneCos)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))

  ;; Batch clump noise + effectiveCellDensity + spawnDraw + fade over IN_CS, IN_CU, IN_REL_S(distM).
  (func (export "patchBatch")
    (param $count i32) (param $densityPerHa f64) (param $clumping f64) (param $maxRangeM f64)
    (local $i i32)
    (local $off8 i32)
    (local $wcs f64)
    (local $wcu f64)
    (local $cs i32)
    (local $cu i32)
    (local $clump f64)
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $wcs (call $floorModPow2 (f64.load offset=256 (local.get $off8)) (f64.const 524288.0) (f64.const 1.9073486328125e-6)))
        (local.set $wcu (call $floorModPow2 (f64.load offset=16640 (local.get $off8)) (f64.const 16777216.0) (f64.const 5.960464477539063e-8)))
        (local.set $cs (call $toTruncI32 (local.get $wcs)))
        (local.set $cu (call $toTruncI32 (local.get $wcu)))
        (local.set $clump (call $cellClumpNoiseWrapped (local.get $wcs) (local.get $wcu)))
        (f64.store offset=135168 (local.get $off8) (local.get $clump))
        (f64.store offset=118784 (local.get $off8)
          (call $effectiveCellDensity (local.get $densityPerHa) (local.get $clumping) (local.get $clump)))
        (f64.store offset=151552 (local.get $off8)
          (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 37))))
        (f64.store offset=102400 (local.get $off8)
          (call $computeFadeFactor (f64.load offset=33024 (local.get $off8)) (local.get $maxRangeM)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))

  ;; Evaluates up to 2,048 cells in one call using PARAM_F64[0..10] (offset 0..87) & batch arrays.
  (func (export "cellBatch") (param $count i32) (param $hasRelS i32) (param $hasRelU i32)
    (local $tableWrapCellS f64) (local $camDs f64) (local $camDu f64)
    (local $tableOriginDs f64) (local $tableOriginDu f64) (local $maxRangeM f64)
    (local $densityPerHa f64) (local $clumping f64) (local $maxSlopeTan f64)
    (local $altMinM f64) (local $altMaxM f64)
    (local $i i32) (local $off8 i32) (local $off4 i32)
    (local $wcs f64) (local $wcu f64) (local $cs i32) (local $cu i32)
    (local $jx f64) (local $jy f64) (local $spawnDraw f64) (local $heightU f64)
    (local $angleRad f64) (local $tintU f64) (local $speciesU f64)
    (local $clump f64) (local $effDens f64) (local $relS f64) (local $relU f64)
    (local $worldS f64) (local $worldU f64) (local $dx f64) (local $dy f64)
    (local $distM f64) (local $fade f64) (local $slopeTan f64) (local $heightM f64) (local $vis i32)

    (local.set $tableWrapCellS (f64.load offset=0 (i32.const 0)))
    (local.set $camDs (f64.load offset=8 (i32.const 0)))
    (local.set $camDu (f64.load offset=16 (i32.const 0)))
    (local.set $tableOriginDs (f64.load offset=24 (i32.const 0)))
    (local.set $tableOriginDu (f64.load offset=32 (i32.const 0)))
    (local.set $maxRangeM (f64.load offset=40 (i32.const 0)))
    (local.set $densityPerHa (f64.load offset=48 (i32.const 0)))
    (local.set $clumping (f64.load offset=56 (i32.const 0)))
    (local.set $maxSlopeTan (f64.load offset=64 (i32.const 0)))
    (local.set $altMinM (f64.load offset=72 (i32.const 0)))
    (local.set $altMaxM (f64.load offset=80 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))

        (local.set $wcs (call $floorModPow2 (f64.load offset=256 (local.get $off8)) (f64.const 524288.0) (f64.const 1.9073486328125e-6)))
        (local.set $wcu (call $floorModPow2 (f64.load offset=16640 (local.get $off8)) (f64.const 16777216.0) (f64.const 5.960464477539063e-8)))
        (local.set $cs (call $toTruncI32 (local.get $wcs)))
        (local.set $cu (call $toTruncI32 (local.get $wcu)))

        (local.set $jx (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 11))))
        (local.set $jy (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 23))))
        (local.set $spawnDraw (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 37))))
        (local.set $heightU (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 53))))
        (local.set $angleRad (f64.mul (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 67))) (f64.const 6.283185307179586)))
        (local.set $tintU (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 83))))
        (local.set $speciesU (call $hashToUnit (call $hashCell2D (local.get $cs) (local.get $cu) (i32.const 97))))

        (local.set $clump (call $cellClumpNoiseWrapped (local.get $wcs) (local.get $wcu)))
        (local.set $effDens (call $effectiveCellDensity (local.get $densityPerHa) (local.get $clumping) (local.get $clump)))

        (local.set $relS (if (result f64) (local.get $hasRelS) (then (f64.load offset=33024 (local.get $off8))) (else (f64.sub (local.get $wcs) (local.get $tableWrapCellS)))))
        (local.set $relU (if (result f64) (local.get $hasRelU) (then (f64.load offset=49408 (local.get $off8))) (else (f64.const 0.0))))
        (local.set $worldS (f64.add (local.get $tableOriginDs) (f64.mul (f64.add (local.get $relS) (local.get $jx)) (f64.const 0.5))))
        (local.set $worldU (f64.add (local.get $tableOriginDu) (f64.mul (f64.add (local.get $relU) (local.get $jy)) (f64.const 0.5))))
        (local.set $dx (f64.sub (local.get $worldS) (local.get $camDs)))
        (local.set $dy (f64.sub (local.get $worldU) (local.get $camDu)))
        (local.set $distM (f64.sqrt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy)))))
        (local.set $fade (call $computeFadeFactor (local.get $distM) (local.get $maxRangeM)))

        (local.set $slopeTan (f64.load offset=65792 (local.get $off8)))
        (local.set $heightM (f64.load offset=82176 (local.get $off8)))
        (local.set $vis
          (i32.and
            (i32.and
              (i32.ne (i32.load8_u offset=98560 (local.get $i)) (i32.const 0))
              (i32.and
                (f64.le (local.get $slopeTan) (local.get $maxSlopeTan))
                (i32.and (f64.ge (local.get $heightM) (local.get $altMinM)) (f64.le (local.get $heightM) (local.get $altMaxM)))))
            (i32.and (f64.gt (local.get $fade) (f64.const 0.0)) (f64.lt (local.get $spawnDraw) (local.get $effDens)))))

        (f64.store offset=102400 (local.get $off8) (local.get $fade))
        (f64.store offset=118784 (local.get $off8) (local.get $effDens))
        (f64.store offset=135168 (local.get $off8) (local.get $clump))
        (f64.store offset=151552 (local.get $off8) (local.get $spawnDraw))
        (f64.store offset=167936 (local.get $off8) (local.get $worldS))
        (f64.store offset=184320 (local.get $off8) (local.get $worldU))
        (f64.store offset=200704 (local.get $off8) (local.get $angleRad))
        (f64.store offset=217088 (local.get $off8) (local.get $heightU))
        (f64.store offset=233472 (local.get $off8) (local.get $tintU))
        (f64.store offset=249856 (local.get $off8) (local.get $jx))
        (f64.store offset=266240 (local.get $off8) (local.get $jy))
        (f64.store offset=282624 (local.get $off8) (local.get $speciesU))
        (i32.store offset=299008 (local.get $off4) (local.get $cs))
        (i32.store offset=307200 (local.get $off4) (local.get $cu))
        (i32.store8 offset=315392 (local.get $i) (local.get $vis))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))

  ;; Delta along ring matching frame/view.ts `deltaAlong` on valid finite inputs.
  (func $deltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $circM f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $rawDt f64)
    (local $dt f64)
    (local $halfCirc f64)
    (local $rawD f64)
    (local $d f64)
    (local $a f64)
    (local $b f64)
    (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $rawDt (f64.sub (local.get $bts0) (local.get $ats0)))
    (local.set $dt (call $fmodExact (local.get $rawDt) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))
    (local.set $halfCirc (f64.mul (local.get $circM) (f64.const 0.5)))
    (local.set $rawD (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (local.get $as))))
    (local.set $d (call $fmodExact (local.get $rawD) (local.get $circM)))
    (if (f64.gt (local.get $d) (local.get $halfCirc))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfCirc)))
          (then (local.set $d (f64.add (local.get $d) (local.get $circM)))))))
    (local.get $d))

  ;; Batch ring/grid framing for up to 512 frames per call.
  (func (export "frameBatch") (param $count i32)
    (local $i i32) (local $off8 i32)
    (local $camTs0 f64) (local $camS f64) (local $camU f64)
    (local $origAbsS f64) (local $origU f64) (local $circM f64)
    (local $minOffS f64) (local $maxOffS f64) (local $minOffU f64) (local $maxOffU f64)
    (local $carry f64) (local $tiles f64) (local $camTileTs0 f64) (local $camTileTu f64)
    (local $localInTileS f64) (local $tabTs0 f64) (local $tabTu f64)
    (local $origX f64) (local $origTs0 f64) (local $origS f64)
    (local $tabOrigDs f64) (local $tabOrigDu f64) (local $camDs f64) (local $camDu f64)
    (local $camRelS f64) (local $camRelU f64)
    (local $minCS f64) (local $maxCS f64) (local $minCU f64) (local $maxCU f64)
    (local $cols f64) (local $rows f64) (local $inst f64)
    (local $wrapS f64) (local $wrapU f64) (local $en i32)

    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (if (i32.eqz (i32.load8_u offset=49408 (local.get $i)))
          (then
            (f64.store offset=151552 (local.get $off8) (f64.const 0.0))
            (f64.store offset=155648 (local.get $off8) (f64.const 0.0))
            (f64.store offset=159744 (local.get $off8) (f64.const 0.0))
            (i32.store8 offset=163840 (local.get $i) (i32.const 0)))
          (else
            (local.set $camTs0 (f64.load offset=256 (local.get $off8)))
            (local.set $camS (f64.load offset=4352 (local.get $off8)))
            (local.set $camU (f64.load offset=8448 (local.get $off8)))
            (local.set $origAbsS (f64.load offset=12544 (local.get $off8)))
            (local.set $origU (f64.load offset=16640 (local.get $off8)))
            (local.set $circM (f64.load offset=20736 (local.get $off8)))
            (local.set $minOffS (f64.load offset=24832 (local.get $off8)))
            (local.set $maxOffS (f64.load offset=28928 (local.get $off8)))
            (local.set $minOffU (f64.load offset=33024 (local.get $off8)))
            (local.set $maxOffU (f64.load offset=37120 (local.get $off8)))

            (local.set $carry (f64.floor (f64.div (local.get $camS) (f64.const 64.0))))
            (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
            (local.set $camTileTs0 (call $floorMod (f64.add (local.get $camTs0) (local.get $carry)) (local.get $tiles)))
            (local.set $camTileTu (f64.floor (f64.div (local.get $camU) (f64.const 64.0))))
            (local.set $localInTileS (f64.sub (local.get $camS) (f64.mul (local.get $carry) (f64.const 64.0))))

            (local.set $tabTs0 (call $floorMod (f64.sub (local.get $camTileTs0) (f64.const 2.0)) (local.get $tiles)))
            (local.set $tabTu (f64.sub (local.get $camTileTu) (f64.const 2.0)))

            (local.set $origX (call $floorMod (local.get $origAbsS) (local.get $circM)))
            (local.set $origTs0 (f64.floor (f64.div (local.get $origX) (f64.const 64.0))))
            (local.set $origS (f64.sub (local.get $origX) (f64.mul (local.get $origTs0) (f64.const 64.0))))

            (local.set $tabOrigDs (call $deltaAlong (local.get $origTs0) (local.get $origS) (local.get $tabTs0) (f64.const 0.0) (local.get $circM)))
            (local.set $tabOrigDu (f64.sub (f64.mul (local.get $tabTu) (f64.const 64.0)) (local.get $origU)))
            (local.set $camDs (f64.add (f64.add (local.get $tabOrigDs) (f64.const 128.0)) (local.get $localInTileS)))
            (local.set $camDu (f64.sub (local.get $camU) (local.get $origU)))

            (local.set $camRelS (f64.add (f64.const 256.0) (f64.mul (local.get $localInTileS) (f64.const 2.0))))
            (local.set $camRelU (f64.mul (f64.sub (local.get $camU) (f64.mul (local.get $tabTu) (f64.const 64.0))) (f64.const 2.0)))

            (local.set $minCS (f64.max (f64.const 0.0) (f64.sub (f64.floor (f64.add (local.get $camRelS) (f64.mul (local.get $minOffS) (f64.const 2.0)))) (f64.const 1.0))))
            (local.set $maxCS (f64.min (f64.const 640.0) (f64.add (f64.ceil (f64.add (local.get $camRelS) (f64.mul (local.get $maxOffS) (f64.const 2.0)))) (f64.const 1.0))))
            (local.set $minCU (f64.max (f64.const 0.0) (f64.sub (f64.floor (f64.add (local.get $camRelU) (f64.mul (local.get $minOffU) (f64.const 2.0)))) (f64.const 1.0))))
            (local.set $maxCU (f64.min (f64.const 640.0) (f64.add (f64.ceil (f64.add (local.get $camRelU) (f64.mul (local.get $maxOffU) (f64.const 2.0)))) (f64.const 1.0))))

            (local.set $cols (f64.max (f64.const 0.0) (f64.sub (local.get $maxCS) (local.get $minCS))))
            (local.set $rows (f64.max (f64.const 0.0) (f64.sub (local.get $maxCU) (local.get $minCU))))
            (local.set $inst (f64.mul (local.get $cols) (local.get $rows)))
            (local.set $en (i32.and (f64.gt (local.get $cols) (f64.const 0.0)) (f64.gt (local.get $rows) (f64.const 0.0))))

            (local.set $wrapS
              (call $floorModPow2
                (f64.mul (call $floorModPow2 (local.get $tabTs0) (f64.const 4096.0) (f64.const 2.44140625e-4)) (f64.const 128.0))
                (f64.const 524288.0)
                (f64.const 1.9073486328125e-6)))
            (local.set $wrapU
              (call $floorModPow2 (f64.mul (local.get $tabTu) (f64.const 128.0)) (f64.const 16777216.0) (f64.const 5.960464477539063e-8)))

            (f64.store offset=102400 (local.get $off8) (local.get $tabTs0))
            (f64.store offset=106496 (local.get $off8) (local.get $tabTu))
            (f64.store offset=110592 (local.get $off8) (local.get $tabOrigDs))
            (f64.store offset=114688 (local.get $off8) (local.get $tabOrigDu))
            (f64.store offset=118784 (local.get $off8) (local.get $wrapS))
            (f64.store offset=122880 (local.get $off8) (local.get $wrapU))
            (f64.store offset=126976 (local.get $off8) (local.get $camDs))
            (f64.store offset=131072 (local.get $off8) (local.get $camDu))
            (f64.store offset=135168 (local.get $off8) (local.get $minCS))
            (f64.store offset=139264 (local.get $off8) (local.get $maxCS))
            (f64.store offset=143360 (local.get $off8) (local.get $minCU))
            (f64.store offset=147456 (local.get $off8) (local.get $maxCU))
            (f64.store offset=151552 (local.get $off8) (local.get $cols))
            (f64.store offset=155648 (local.get $off8) (local.get $rows))
            (f64.store offset=159744 (local.get $off8) (local.get $inst))
            (i32.store8 offset=163840 (local.get $i) (local.get $en))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))
)
