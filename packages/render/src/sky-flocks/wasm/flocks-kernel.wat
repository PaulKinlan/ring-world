;; Zero-import, static-memory (1 page = 64 KiB, 0 memory.grow), <= 4,096 B WAT/WASM kernel
;; for `packSkyFlocksInto` (`packages/render/src/sky-flocks/placement.ts`).
;;
;; Static linear memory map (65,536 B):
;;   0..95         PLUMAGE_PALETTES (4 x 3 f64 RGB linear triples)
;;   128..295      Frame parameters block
;;   512..15,871   Candidate flocks (max 320 x 48 B: cellBase, unused, cTs0, cS, centerU, cDs, cDu)
;;   16,384..18,943 Candidate ground heights groundH[0..319] (f64)
;;   19,456..65,535 Output packed bird instances (max 960 x 48 B = 12 f32/bird)
(module
  (memory (export "memory") 1)

  ;; 4 x 3 exact IEEE-754 f64 plumage RGB triples:
  ;; [0.54, 0.52, 0.48], [0.24, 0.21, 0.19], [0.44, 0.31, 0.2], [0.32, 0.36, 0.42]
  (data (i32.const 0)
    "\48\e1\7a\14\ae\47\e1\3f\a4\70\3d\0a\d7\a3\e0\3f\b8\1e\85\eb\51\b8\de\3f"
    "\b8\1e\85\eb\51\b8\ce\3f\e1\7a\14\ae\47\e1\ca\3f\52\b8\1e\85\eb\51\c8\3f"
    "\29\5c\8f\c2\f5\28\dc\3f\d7\a3\70\3d\0a\d7\d3\3f\9a\99\99\99\99\99\c9\3f"
    "\7b\14\ae\47\e1\7a\d4\3f\0a\d7\a3\70\3d\0a\d7\3f\e1\7a\14\ae\47\e1\da\3f"
  )

  (global $rx (mut f64) (f64.const 0.0))
  (global $ry (mut f64) (f64.const 0.0))
  (global $sinOut (mut f64) (f64.const 0.0))
  (global $cosOut (mut f64) (f64.const 0.0))

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $hashU32 (param $x i32) (result i32)
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashSalt (param $cellBase i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (local.get $cellBase)
        (i32.mul (local.get $salt) (i32.const 0xc2b2ae3d))
      )
    )
  )

  (func $hashToUnit (param $h i32) (result f64)
    ;; (h & 0x00ffffff) * 2^-24
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 0x1p-24)
    )
  )

  (func $hashSaltUnit (param $cellBase i32) (param $salt i32) (result f64)
    (call $hashToUnit (call $hashSalt (local.get $cellBase) (local.get $salt)))
  )

  ;; Exact IEEE-754 f64 remainder matching JS `x % y` bit-for-bit.
  (func $fmod (param $x f64) (param $y f64) (result f64)
    (local $hx i64)
    (local $hy i64)
    (local $sx i64)
    (local $ax i64)
    (local $ay i64)
    (local $ix i32)
    (local $iy i32)
    (local $mx i64)
    (local $my i64)
    (local $lz i32)
    (local $n i32)
    (local $shift i32)
    (local $iyNew i32)
    (local $netLeft i32)

    (local.set $hx (i64.reinterpret_f64 (local.get $x)))
    (local.set $hy (i64.reinterpret_f64 (local.get $y)))
    (local.set $sx (i64.and (local.get $hx) (i64.const 0x8000000000000000)))
    (local.set $ax (i64.and (local.get $hx) (i64.const 0x7fffffffffffffff)))
    (local.set $ay (i64.and (local.get $hy) (i64.const 0x7fffffffffffffff)))

    (if
      (i32.or
        (i32.or (i64.eqz (local.get $ay)) (i64.ge_u (local.get $ax) (i64.const 0x7ff0000000000000)))
        (i64.gt_u (local.get $ay) (i64.const 0x7ff0000000000000))
      )
      (then (return (f64.const nan)))
    )
    (if (i64.eq (local.get $ay) (i64.const 0x7ff0000000000000))
      (then (return (local.get $x)))
    )
    (if (i64.le_u (local.get $ax) (local.get $ay))
      (then
        (if (i64.eq (local.get $ax) (local.get $ay))
          (then (return (f64.reinterpret_i64 (local.get $sx))))
        )
        (return (local.get $x))
      )
    )

    ;; Unpack x
    (if (i64.lt_u (local.get $ax) (i64.const 0x0010000000000000))
      (then
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $ax))) (i32.const 11)))
        (local.set $ix (i32.sub (i32.const -1022) (local.get $lz)))
        (local.set $mx (i64.shl (local.get $ax) (i64.extend_i32_u (local.get $lz))))
      )
      (else
        (local.set $ix (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $ax) (i64.const 52))) (i32.const 1023)))
        (local.set $mx (i64.or (i64.and (local.get $ax) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
      )
    )

    ;; Unpack y
    (if (i64.lt_u (local.get $ay) (i64.const 0x0010000000000000))
      (then
        (local.set $lz (i32.sub (i32.wrap_i64 (i64.clz (local.get $ay))) (i32.const 11)))
        (local.set $iy (i32.sub (i32.const -1022) (local.get $lz)))
        (local.set $my (i64.shl (local.get $ay) (i64.extend_i32_u (local.get $lz))))
      )
      (else
        (local.set $iy (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $ay) (i64.const 52))) (i32.const 1023)))
        (local.set $my (i64.or (i64.and (local.get $ay) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
      )
    )

    (local.set $n (i32.sub (local.get $ix) (local.get $iy)))
    (loop $rem
      (if (i64.ge_u (local.get $mx) (local.get $my))
        (then
          (local.set $mx (i64.sub (local.get $mx) (local.get $my)))
          (if (i64.eqz (local.get $mx))
            (then (return (f64.reinterpret_i64 (local.get $sx))))
          )
        )
      )
      (if (i32.gt_s (local.get $n) (i32.const 0))
        (then
          (local.set $mx (i64.shl (local.get $mx) (i64.const 1)))
          (local.set $n (i32.sub (local.get $n) (i32.const 1)))
          (br $rem)
        )
      )
    )

    (local.set $shift (i32.sub (i32.wrap_i64 (i64.clz (local.get $mx))) (i32.const 11)))
    (local.set $iyNew (i32.sub (local.get $iy) (local.get $shift)))
    (if (i32.ge_s (local.get $iyNew) (i32.const -1022))
      (then
        (local.set $mx
          (i64.and
            (i64.shl (local.get $mx) (i64.extend_i32_u (local.get $shift)))
            (i64.const 0x000fffffffffffff)
          )
        )
        (return
          (f64.reinterpret_i64
            (i64.or
              (local.get $sx)
              (i64.or
                (i64.shl (i64.extend_i32_u (i32.add (local.get $iyNew) (i32.const 1023))) (i64.const 52))
                (local.get $mx)
              )
            )
          )
        )
      )
    )
    ;; Subnormal result
    (local.set $netLeft (i32.add (local.get $iy) (i32.const 1022)))
    (if (i32.ge_s (local.get $netLeft) (i32.const 0))
      (then (local.set $mx (i64.shl (local.get $mx) (i64.extend_i32_u (local.get $netLeft)))))
      (else (local.set $mx (i64.shr_u (local.get $mx) (i64.extend_i32_u (i32.sub (i32.const 0) (local.get $netLeft))))))
    )
    (f64.reinterpret_i64 (i64.or (local.get $sx) (local.get $mx)))
  )

  ;; Exact `@arcward/core` `floorMod(a, n)`
  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local $wrapped f64)
    (local.set $r (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $wrapped (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $wrapped) (local.get $n))
          (then (return (f64.const 0.0)))
        )
        (return (local.get $wrapped))
      )
    )
    (local.get $r)
  )

  ;; JS ToInt32 (`x | 0`) for any finite integer f64 without trapping.
  (func $toInt32 (param $x f64) (result i32)
    (if (f64.lt (f64.abs (local.get $x)) (f64.const 4503599627370496.0))
      (then (return (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))))
    )
    (if (i32.eqz (call $isFinite (local.get $x)))
      (then (return (i32.const 0)))
    )
    (i32.wrap_i64 (i64.trunc_f64_s (call $fmod (f64.trunc (local.get $x)) (f64.const 4294967296.0))))
  )

  ;; Exact `packages/render/src/frame/view.ts` `deltaAlong` for finite coordinates (`|ts0|, |s|, C < 1e100`)
  (func $deltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $dt f64)
    (local $halfCirc f64)
    (local $d f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (call $fmod (f64.sub (local.get $bts0) (local.get $ats0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $halfCirc (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $d
      (call $fmod
        (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (local.get $as)))
        (local.get $C)
      )
    )
    (if (f64.gt (local.get $d) (local.get $halfCirc))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfCirc)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (local.get $d)
  )

  ;; Shared 3-piece Cody-Waite reduction storing (rx, ry) in globals and returning quadrant (n & 3).
  (func $reducePio2 (param $x f64) (result i32)
    (local $n f64)
    (local $t f64)
    (local $w f64)
    (local $r f64)
    (local $c f64)
    (local $x0 f64)

    (local.set $n (f64.nearest (f64.mul (local.get $x) (f64.const 0x1.45f306dc9c883p-1))))
    (local.set $t (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 0x1.921fb544p+0))))
    (local.set $w (f64.mul (local.get $n) (f64.const 0x1.0b4611a6p-34)))
    (local.set $r (f64.sub (local.get $t) (local.get $w)))
    (local.set $c
      (f64.sub
        (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))
        (f64.mul (local.get $n) (f64.const 0x1.3198a2e037073p-69))
      )
    )
    (local.set $x0 (f64.add (local.get $r) (local.get $c)))
    (global.set $rx (local.get $x0))
    (global.set $ry (f64.add (f64.sub (local.get $r) (local.get $x0)) (local.get $c)))
    (i32.and (call $toInt32 (local.get $n)) (i32.const 3))
  )

  ;; fdlibm __kernel_sin(x, y) for |x| <= pi/4 (<= 0.51 ULP)
  (func $ksin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $v f64)
    (local $r f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (local.set $r
      (f64.add (f64.const 0x1.111111110f8a6p-7)
        (f64.mul (local.get $z)
          (f64.add (f64.const -0x1.a01a019c161d5p-13)
            (f64.mul (local.get $z)
              (f64.add (f64.const 0x1.71de357b1fe7dp-19)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -0x1.ae5e68a2b9cebp-26)
                    (f64.mul (local.get $z) (f64.const 0x1.5d93a5acfd57cp-33))
                  )
                )
              )
            )
          )
        )
      )
    )
    (f64.sub (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z)
            (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r)))
          )
          (local.get $y)
        )
        (f64.mul (local.get $v) (f64.const -0x1.5555555555549p-3))
      )
    )
  )

  ;; fdlibm __kernel_cos(x, y) for |x| <= pi/4 (<= 0.51 ULP)
  (func $kcos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $r f64)
    (local $hz f64)
    (local $w f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $r
      (f64.mul (local.get $z)
        (f64.add (f64.const 0x1.555555555554cp-5)
          (f64.mul (local.get $z)
            (f64.add (f64.const -0x1.6c16c16c15177p-10)
              (f64.mul (local.get $z)
                (f64.add (f64.const 0x1.a01a019cb159p-16)
                  (f64.mul (local.get $z)
                    (f64.add (f64.const -0x1.27e4f809c52adp-22)
                      (f64.mul (local.get $z)
                        (f64.add (f64.const 0x1.1ee9ebdb4b1c4p-29)
                          (f64.mul (local.get $z) (f64.const -0x1.8fae9be8838d4p-37))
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
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))
      )
    )
  )

  (func $sincos (param $x f64)
    (local $q i32)
    (local $sv f64)
    (local $cv f64)
    (local.set $q (call $reducePio2 (local.get $x)))
    (local.set $sv (call $ksin (global.get $rx) (global.get $ry)))
    (local.set $cv (call $kcos (global.get $rx) (global.get $ry)))
    (if (i32.eqz (local.get $q))
      (then
        (global.set $sinOut (local.get $sv))
        (global.set $cosOut (local.get $cv))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (global.set $sinOut (local.get $cv))
        (global.set $cosOut (f64.neg (local.get $sv)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (global.set $sinOut (f64.neg (local.get $sv)))
        (global.set $cosOut (f64.neg (local.get $cv)))
        (return)
      )
    )
    (global.set $sinOut (f64.neg (local.get $cv)))
    (global.set $cosOut (local.get $sv))
  )

  (func $sinOnly (param $x f64) (result f64)
    (local $q i32)
    (local.set $q (call $reducePio2 (local.get $x)))
    (if (i32.eqz (local.get $q))
      (then (return (call $ksin (global.get $rx) (global.get $ry))))
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then (return (call $kcos (global.get $rx) (global.get $ry))))
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then (return (f64.neg (call $ksin (global.get $rx) (global.get $ry)))))
    )
    (f64.neg (call $kcos (global.get $rx) (global.get $ry)))
  )

  ;; Phase 1: Scan candidate flock grid cells around camera, apply hash spawn gate,
  ;; rim safety band, Option B window-strip exclusion, range check, and frustum cone cull.
  ;; Writes up to 320 candidate records at byte offset 512 (48 B each) and returns count.
  (func (export "gather_flock_candidates") (result i32)
    (local $C f64)
    (local $halfSafeW f64)
    (local $halfSafeWPad f64)
    (local $maxSearchSq f64)
    (local $cellsAround f64)
    (local $actualCellS f64)
    (local $camTs0 f64)
    (local $camS f64)
    (local $camU f64)
    (local $fwdS f64)
    (local $fwdU f64)
    (local $coneCos f64)
    (local $camCellS f64)
    (local $camCellU f64)
    (local $seedU32 i32)
    (local $windowBandPairs i32)
    (local $radiusS i32)
    (local $radiusU i32)
    (local $evenRingDedup i32)

    (local $duCell i32)
    (local $dsCell i32)
    (local $cu f64)
    (local $cs f64)
    (local $rowBase i32)
    (local $cellBase i32)
    (local $jx f64)
    (local $jy f64)
    (local $centerS f64)
    (local $centerU f64)
    (local $sNorm f64)
    (local $pNorm f64)
    (local $cTs0 f64)
    (local $cS f64)
    (local $cDs f64)
    (local $cDu f64)
    (local $cHorizSq f64)
    (local $candCount i32)
    (local $ptr i32)
    (local $maxSearch f64)

    (local.set $C (f64.load (i32.const 128)))
    (local.set $halfSafeW (f64.load (i32.const 136)))
    (local.set $halfSafeWPad (f64.add (local.get $halfSafeW) (f64.const 320.0)))
    (local.set $maxSearch (f64.add (f64.load (i32.const 144)) (f64.const 160.0)))
    (local.set $maxSearchSq (f64.mul (local.get $maxSearch) (local.get $maxSearch)))
    (local.set $cellsAround (f64.load (i32.const 168)))
    (local.set $actualCellS (f64.load (i32.const 176)))
    (local.set $camTs0 (f64.load (i32.const 200)))
    (local.set $camS (f64.load (i32.const 208)))
    (local.set $camU (f64.load (i32.const 216)))
    (local.set $fwdS (f64.load (i32.const 232)))
    (local.set $fwdU (f64.load (i32.const 240)))
    (local.set $coneCos (f64.load (i32.const 248)))
    (local.set $seedU32 (i32.load (i32.const 256)))
    (local.set $windowBandPairs (i32.load (i32.const 260)))
    (local.set $radiusS (i32.load (i32.const 264)))
    (local.set $radiusU (i32.load (i32.const 268)))
    (local.set $evenRingDedup (i32.load (i32.const 272)))
    (local.set $camCellS (f64.load (i32.const 280)))
    (local.set $camCellU (f64.load (i32.const 288)))

    (local.set $candCount (i32.const 0))
    (local.set $duCell (i32.sub (i32.const 0) (local.get $radiusU)))

    (block $doneU
      (loop $loopU
        (br_if $doneU (i32.gt_s (local.get $duCell) (local.get $radiusU)))
        (br_if $doneU (i32.ge_s (local.get $candCount) (i32.const 320)))

        (local.set $cu (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $duCell))))
        (if
          (f64.le
            (f64.abs (f64.mul (f64.add (local.get $cu) (f64.const 0.5)) (f64.const 640.0)))
            (local.get $halfSafeWPad)
          )
          (then
            (local.set $rowBase
              (i32.xor
                (local.get $seedU32)
                (i32.mul (call $toInt32 (local.get $cu)) (i32.const 0x85ebca77))
              )
            )
            (local.set $dsCell (i32.sub (i32.const 0) (local.get $radiusS)))
            (block $doneS
              (loop $loopS
                (br_if $doneS (i32.gt_s (local.get $dsCell) (local.get $radiusS)))
                (br_if $doneS (i32.ge_s (local.get $candCount) (i32.const 320)))

                (block $nextS
                  ;; Even-ring opposite-seam dedup
                  (br_if $nextS
                    (i32.and
                      (local.get $evenRingDedup)
                      (i32.eq (local.get $dsCell) (local.get $radiusS))
                    )
                  )

                  (local.set $cs
                    (call $floorMod
                      (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dsCell)))
                      (local.get $cellsAround)
                    )
                  )
                  (local.set $cellBase
                    (i32.xor
                      (local.get $rowBase)
                      (i32.mul (call $toInt32 (local.get $cs)) (i32.const 0x9e3779b1))
                    )
                  )

                  ;; ~34% cell spawn gate
                  (br_if $nextS
                    (f64.ge (call $hashSaltUnit (local.get $cellBase) (i32.const 17)) (f64.const 0.34))
                  )

                  (local.set $jx (call $hashSaltUnit (local.get $cellBase) (i32.const 31)))
                  (local.set $jy (call $hashSaltUnit (local.get $cellBase) (i32.const 47)))
                  (local.set $centerS
                    (call $floorMod
                      (f64.mul
                        (f64.add (f64.add (local.get $cs) (f64.const 0.15)) (f64.mul (local.get $jx) (f64.const 0.7)))
                        (local.get $actualCellS)
                      )
                      (local.get $C)
                    )
                  )
                  (local.set $centerU
                    (f64.mul
                      (f64.add (f64.add (local.get $cu) (f64.const 0.15)) (f64.mul (local.get $jy) (f64.const 0.7)))
                      (f64.const 640.0)
                    )
                  )
                  (br_if $nextS (f64.gt (f64.abs (local.get $centerU)) (local.get $halfSafeW)))

                  ;; Option B O'Neill glass window-strip exclusion (`isOneillWindowStrip`)
                  (if (i32.gt_s (local.get $windowBandPairs) (i32.const 0))
                    (then
                      (local.set $sNorm (f64.div (local.get $centerS) (local.get $C)))
                      (if (call $isFinite (local.get $sNorm))
                        (then
                          (local.set $pNorm
                            (call $floorMod
                              (f64.mul
                                (call $floorMod (local.get $sNorm) (f64.const 1.0))
                                (f64.convert_i32_s (local.get $windowBandPairs))
                              )
                              (f64.const 1.0)
                            )
                          )
                          (br_if $nextS (f64.ge (local.get $pNorm) (f64.const 0.5)))
                        )
                      )
                    )
                  )

                  (local.set $cTs0 (f64.floor (f64.div (local.get $centerS) (f64.const 64.0))))
                  (local.set $cS (f64.sub (local.get $centerS) (f64.mul (local.get $cTs0) (f64.const 64.0))))
                  (local.set $cDs
                    (call $deltaAlong (local.get $camTs0) (local.get $camS) (local.get $cTs0) (local.get $cS) (local.get $C))
                  )
                  (local.set $cDu (f64.sub (local.get $centerU) (local.get $camU)))
                  (local.set $cHorizSq
                    (f64.add
                      (f64.mul (local.get $cDs) (local.get $cDs))
                      (f64.mul (local.get $cDu) (local.get $cDu))
                    )
                  )
                  (br_if $nextS (f64.gt (local.get $cHorizSq) (local.get $maxSearchSq)))

                  (if (f64.gt (local.get $cHorizSq) (f64.const 25600.0))
                    (then
                      (br_if $nextS
                        (f64.lt
                          (f64.div
                            (f64.add
                              (f64.mul (local.get $cDs) (local.get $fwdS))
                              (f64.mul (local.get $cDu) (local.get $fwdU))
                            )
                            (f64.sqrt (local.get $cHorizSq))
                          )
                          (local.get $coneCos)
                        )
                      )
                    )
                  )

                  ;; Store surviving candidate at 512 + candCount * 48
                  (local.set $ptr (i32.add (i32.const 512) (i32.mul (local.get $candCount) (i32.const 48))))
                  (i32.store offset=0 (local.get $ptr) (local.get $cellBase))
                  (f64.store offset=8 (local.get $ptr) (local.get $cTs0))
                  (f64.store offset=16 (local.get $ptr) (local.get $cS))
                  (f64.store offset=24 (local.get $ptr) (local.get $centerU))
                  (f64.store offset=32 (local.get $ptr) (local.get $cDs))
                  (f64.store offset=40 (local.get $ptr) (local.get $cDu))
                  (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                )
                (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                (br $loopS)
              )
            )
          )
        )
        (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
        (br $loopU)
      )
    )
    (local.get $candCount)
  )

  ;; Phase 2: Pack circling soaring birds for candidates [startCand, endCand) into
  ;; byte offset 19,456 (48 B / 12 f32 per bird), up to min(maxToWrite, 960) birds.
  (func (export "pack_flock_birds_range") (param $startCand i32) (param $endCand i32) (param $maxToWrite i32) (result i32)
    (local $maxDist f64)
    (local $fadeStart f64)
    (local $fadeSpan f64)
    (local $maxDistSq f64)
    (local $maxFlockAltM f64)
    (local $safeTime f64)
    (local $camH f64)
    (local $limit i32)
    (local $written i32)

    (local $ci i32)
    (local $cPtr i32)
    (local $cellBase i32)
    (local $cDs f64)
    (local $cDu f64)
    (local $rawG f64)
    (local $baseGroundH f64)
    (local $altU f64)
    (local $aglM f64)
    (local $flockH f64)
    (local $flockRadiusM f64)
    (local $orbitDir f64)
    (local $omega f64)
    (local $flockPhase f64)
    (local $palPtr i32)
    (local $palR f64)
    (local $palG f64)
    (local $palB f64)
    (local $birdCount i32)
    (local $yawOff f64)

    (local $b i32)
    (local $saltBase i32)
    (local $hb3 i32)
    (local $u1 f64)
    (local $u2 f64)
    (local $u3 f64)
    (local $theta f64)
    (local $r f64)
    (local $birdDs f64)
    (local $birdDu f64)
    (local $climbWave f64)
    (local $birdH f64)
    (local $dh f64)
    (local $dist3dSq f64)
    (local $dist3d f64)
    (local $t f64)
    (local $distFade f64)
    (local $tone f64)
    (local $outPtr i32)

    (local.set $limit (local.get $maxToWrite))
    (if (i32.le_s (local.get $limit) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $limit) (i32.const 960))
      (then (local.set $limit (i32.const 960)))
    )
    (if (i32.gt_s (local.get $endCand) (i32.const 320))
      (then (local.set $endCand (i32.const 320)))
    )

    (local.set $maxDist (f64.load (i32.const 144)))
    (local.set $fadeStart (f64.load (i32.const 152)))
    (local.set $fadeSpan (f64.sub (local.get $maxDist) (local.get $fadeStart)))
    (local.set $maxDistSq (f64.load (i32.const 160)))
    (local.set $maxFlockAltM (f64.load (i32.const 184)))
    (local.set $safeTime (f64.load (i32.const 192)))
    (local.set $camH (f64.load (i32.const 224)))

    (local.set $written (i32.const 0))
    (local.set $ci (local.get $startCand))

    (block $doneC
      (loop $loopC
        (br_if $doneC (i32.ge_s (local.get $ci) (local.get $endCand)))
        (br_if $doneC (i32.ge_s (local.get $written) (local.get $limit)))

        (local.set $cPtr (i32.add (i32.const 512) (i32.mul (local.get $ci) (i32.const 48))))
        (local.set $cellBase (i32.load offset=0 (local.get $cPtr)))
        (local.set $cDs (f64.load offset=32 (local.get $cPtr)))
        (local.set $cDu (f64.load offset=40 (local.get $cPtr)))

        (local.set $rawG (f64.load (i32.add (i32.const 16384) (i32.shl (local.get $ci) (i32.const 3)))))
        (local.set $baseGroundH
          (if (result f64)
            (i32.and (call $isFinite (local.get $rawG)) (f64.gt (local.get $rawG) (f64.const 0.0)))
            (then (local.get $rawG))
            (else (f64.const 0.0))
          )
        )

        (local.set $altU (call $hashSaltUnit (local.get $cellBase) (i32.const 67)))
        (local.set $aglM
          (f64.add
            (f64.const 45.0)
            (f64.mul
              (f64.mul (local.get $altU) (local.get $altU))
              (f64.max (f64.const 40.0) (f64.sub (local.get $maxFlockAltM) (f64.const 45.0)))
            )
          )
        )
        (local.set $flockH (f64.min (local.get $maxFlockAltM) (f64.add (local.get $baseGroundH) (local.get $aglM))))

        (local.set $flockRadiusM
          (f64.add
            (f64.const 52.0)
            (f64.mul (call $hashSaltUnit (local.get $cellBase) (i32.const 83)) (f64.const 88.0))
          )
        )
        (if (i32.eqz (i32.and (call $hashSalt (local.get $cellBase) (i32.const 97)) (i32.const 1)))
          (then
            (local.set $orbitDir (f64.const 1.0))
            (local.set $yawOff (f64.const 0x1.921fb54442d18p+0))
          )
          (else
            (local.set $orbitDir (f64.const -1.0))
            (local.set $yawOff (f64.const -0x1.921fb54442d18p+0))
          )
        )
        (local.set $omega
          (f64.mul
            (f64.add
              (f64.const 0.14)
              (f64.mul (call $hashSaltUnit (local.get $cellBase) (i32.const 109)) (f64.const 0.13))
            )
            (local.get $orbitDir)
          )
        )
        (local.set $flockPhase
          (f64.mul (call $hashSaltUnit (local.get $cellBase) (i32.const 127)) (f64.const 0x1.921fb54442d18p+2))
        )
        (local.set $palPtr
          (i32.mul
            (i32.and (call $hashSalt (local.get $cellBase) (i32.const 149)) (i32.const 3))
            (i32.const 24)
          )
        )
        (local.set $palR (f64.load offset=0 (local.get $palPtr)))
        (local.set $palG (f64.load offset=8 (local.get $palPtr)))
        (local.set $palB (f64.load offset=16 (local.get $palPtr)))

        (local.set $birdCount
          (i32.add
            (i32.const 8)
            (i32.rem_u (call $hashSalt (local.get $cellBase) (i32.const 163)) (i32.const 9))
          )
        )

        (local.set $b (i32.const 0))
        (block $doneB
          (loop $loopB
            (br_if $doneB (i32.ge_s (local.get $b) (local.get $birdCount)))
            (br_if $doneB (i32.ge_s (local.get $written) (local.get $limit)))

            (block $nextB
              (local.set $saltBase (i32.mul (local.get $b) (i32.const 19)))
              (local.set $u1 (call $hashSaltUnit (local.get $cellBase) (i32.add (i32.const 211) (local.get $saltBase))))
              (local.set $u2 (call $hashSaltUnit (local.get $cellBase) (i32.add (i32.const 223) (local.get $saltBase))))
              (local.set $hb3 (call $hashSalt (local.get $cellBase) (i32.add (i32.const 229) (local.get $saltBase))))
              (local.set $u3 (call $hashToUnit (local.get $hb3)))

              (local.set $theta
                (f64.add
                  (f64.add (local.get $flockPhase) (f64.mul (local.get $u1) (f64.const 0x1.921fb54442d18p+2)))
                  (f64.mul (local.get $safeTime) (local.get $omega))
                )
              )
              (local.set $r
                (f64.mul (local.get $flockRadiusM) (f64.add (f64.const 0.55) (f64.mul (f64.const 0.6) (local.get $u2))))
              )
              (call $sincos (local.get $theta))
              (local.set $birdDs (f64.add (local.get $cDs) (f64.mul (global.get $cosOut) (local.get $r))))
              (local.set $birdDu (f64.add (local.get $cDu) (f64.mul (global.get $sinOut) (local.get $r))))
              (local.set $climbWave
                (f64.mul
                  (call $sinOnly
                    (f64.add
                      (f64.mul (local.get $theta) (f64.const 0.5))
                      (f64.mul (local.get $u3) (f64.const 0x1.921fb53c8d4f1p+2))
                    )
                  )
                  (f64.const 14.0)
                )
              )
              (local.set $birdH
                (f64.min
                  (local.get $maxFlockAltM)
                  (f64.max
                    (f64.add (local.get $baseGroundH) (f64.const 22.0))
                    (f64.add
                      (f64.add
                        (local.get $flockH)
                        (f64.mul (f64.sub (local.get $u3) (f64.const 0.5)) (f64.const 48.0))
                      )
                      (local.get $climbWave)
                    )
                  )
                )
              )

              (local.set $dh (f64.sub (local.get $birdH) (local.get $camH)))
              (local.set $dist3dSq
                (f64.add
                  (f64.add
                    (f64.mul (local.get $birdDs) (local.get $birdDs))
                    (f64.mul (local.get $birdDu) (local.get $birdDu))
                  )
                  (f64.mul (local.get $dh) (local.get $dh))
                )
              )
              (br_if $nextB (f64.gt (local.get $dist3dSq) (local.get $maxDistSq)))

              (local.set $dist3d (f64.sqrt (local.get $dist3dSq)))
              (local.set $t
                (f64.max
                  (f64.const 0.0)
                  (f64.min
                    (f64.const 1.0)
                    (f64.div (f64.sub (local.get $dist3d) (local.get $fadeStart)) (local.get $fadeSpan))
                  )
                )
              )
              (local.set $distFade
                (f64.sub
                  (f64.const 1.0)
                  (f64.mul
                    (f64.mul (local.get $t) (local.get $t))
                    (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
                  )
                )
              )
              (br_if $nextB (f64.le (local.get $distFade) (f64.const 0.015)))

              (local.set $tone (f64.add (f64.const 0.88) (f64.mul (f64.const 0.24) (local.get $u1))))
              (local.set $outPtr (i32.add (i32.const 19456) (i32.mul (local.get $written) (i32.const 48))))

              ;; posSpan: ds, du, absH, wingspanM
              (f32.store offset=0 (local.get $outPtr) (f32.demote_f64 (local.get $birdDs)))
              (f32.store offset=4 (local.get $outPtr) (f32.demote_f64 (local.get $birdDu)))
              (f32.store offset=8 (local.get $outPtr) (f32.demote_f64 (local.get $birdH)))
              (f32.store offset=12 (local.get $outPtr)
                (f32.demote_f64 (f64.add (f64.const 1.65) (f64.mul (local.get $u3) (f64.const 1.55))))
              )

              ;; orientFade: yawRad, bankRollRad, distFade, wingPhase
              (f32.store offset=16 (local.get $outPtr) (f32.demote_f64 (f64.add (local.get $theta) (local.get $yawOff))))
              (f32.store offset=20 (local.get $outPtr)
                (f32.demote_f64
                  (f64.mul
                    (local.get $orbitDir)
                    (f64.add (f64.const 0.24) (f64.mul (f64.const 0.22) (f64.sub (f64.const 1.0) (local.get $u2))))
                  )
                )
              )
              (f32.store offset=24 (local.get $outPtr) (f32.demote_f64 (local.get $distFade)))
              (f32.store offset=28 (local.get $outPtr)
                (f32.demote_f64 (call $hashToUnit (call $hashU32 (i32.xor (local.get $hb3) (i32.const 0x517cc1b7)))))
              )

              ;; plumage: linear RGB + flapRateHz
              (f32.store offset=32 (local.get $outPtr) (f32.demote_f64 (f64.mul (local.get $palR) (local.get $tone))))
              (f32.store offset=36 (local.get $outPtr) (f32.demote_f64 (f64.mul (local.get $palG) (local.get $tone))))
              (f32.store offset=40 (local.get $outPtr) (f32.demote_f64 (f64.mul (local.get $palB) (local.get $tone))))
              (f32.store offset=44 (local.get $outPtr)
                (f32.demote_f64 (f64.add (f64.const 2.6) (f64.mul (f64.sub (f64.const 1.0) (local.get $u3)) (f64.const 1.4))))
              )

              (local.set $written (i32.add (local.get $written) (i32.const 1)))
            )
            (local.set $b (i32.add (local.get $b) (i32.const 1)))
            (br $loopB)
          )
        )

        (local.set $ci (i32.add (local.get $ci) (i32.const 1)))
        (br $loopC)
      )
    )
    (local.get $written)
  )
)
